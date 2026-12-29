[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{40}$')][string]$RuntimeVersion,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9-]{36}$')][string]$OwnerThreadId,
  [ValidateRange(1,16)][int]$DrainMinutes = 15,
  [string]$ProductionSchemaEnvFile,
  [switch]$ReviewedSearchPackages,
  [ValidatePattern('^\d+\.\d+\.\d+$')][string]$InstalledReaderVersion,
  [switch]$ScheduledMaintenance,
  [switch]$UpgradeToAstra,
  [switch]$Apply
)
$ErrorActionPreference = 'Stop'
$changed = $false; $stoppedByUs = $false; $drainOwned = $false; $lockStream = $null
$phase='VALIDATE_NATIVE_OWNER';$mutationAttempted=$false;$drainAttempted=$false
$taskStopAttempted=$false;$runtimeUpdateAttempted=$false;$taskStartAttempted=$false;$activationWriteAttempted=$false
$taskStartRequests=0;$startupRequestedAt=$null;$firstStoppedTaskResult=$null
$nonce = [Guid]::NewGuid().ToString()
$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$ps5 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$manager = Join-Path $PSScriptRoot 'manage-course-discovery-task.ps1'
function AssertInstalledReader([string]$source,[string]$installed,[string]$version,[string[]]$changes) {
  # This check verifies an already released Chrome reader. It
  # never installs files or changes extension identity, permissions or setup.
  if(-not $version){throw 'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED'}
  $manifest = Get-Content -LiteralPath (Join-Path $source 'manifest.json') -Raw | ConvertFrom-Json
  if($manifest.name -cne 'Tee Time Spot Local Reader' -or $manifest.version -cne $version){throw 'READER_RELEASE_MISMATCH'}
  $files = @('manifest.json', $manifest.background.service_worker) + @($manifest.content_scripts | ForEach-Object { $_.js })
  foreach($path in $changes){
    if($path -cne 'tools/local-chrome-reader/README.md' -and
       ($path -cnotmatch '^tools/local-chrome-reader/([^/]+)$' -or $Matches[1] -cnotin $files)){throw 'READER_RELEASE_MISMATCH'}
  }
  foreach($file in ($files | Sort-Object -Unique)){
    if($file -cnotmatch '^(?:manifest\.json|[a-z0-9-]+\.js)$'){throw 'READER_RELEASE_MISMATCH'}
    $expected = [IO.File]::ReadAllText((Join-Path $source $file)).Replace("`r`n","`n")
    $active = [IO.File]::ReadAllText((Join-Path $installed $file)).Replace("`r`n","`n")
    if(-not $expected -or $expected -cne $active){throw 'READER_RELEASE_MISMATCH'}
  }
}
function NativeText([string]$Program,[string[]]$Arguments,[switch]$ReleaseProof) {
  $priorPreference=$ErrorActionPreference
  try { $ErrorActionPreference='Continue'; $value=& $Program @Arguments 2>$null; $code=$LASTEXITCODE }
  finally { $ErrorActionPreference=$priorPreference }
  if($code -ne 0){
    $releaseCode=$null
    if($ReleaseProof){
      try {
        $outputText=($value -join [Environment]::NewLine).Trim()
        if($outputText.Length -le 4096){
          $child=$outputText|ConvertFrom-Json
          $names=@($child.PSObject.Properties.Name|Sort-Object)
          if(($names -join ',') -ceq 'outcome,reasonCode,schemaVersion' -and $child.schemaVersion -eq 1 -and $child.outcome -ceq 'blocked' -and
            $child.reasonCode -cin @('INVALID_RUNTIME_VERSION','RUNTIME_CI_REQUIRED','RUNTIME_CI_PENDING_TIMEOUT',
              'RUNTIME_GIT_DEPLOYMENT_REQUIRED','RUNTIME_CANONICAL_ALIASES_REQUIRED','INVALID_RUNTIME_PROOF_ARGUMENT','RUNTIME_RELEASE_PROOF_UNAVAILABLE')){
            $releaseCode=$child.reasonCode
          }
        }
      }catch{ }
    }
    if($releaseCode){throw $releaseCode}
    throw 'RUNTIME_PROOF_COMMAND_FAILED'
  }
  return ($value -join [Environment]::NewLine).Trim()
}
function GitText([string]$Workspace,[string[]]$Arguments) { NativeText 'git.exe' (@('-C',$Workspace)+$Arguments) }
function InspectRuntime { (NativeText $ps5 @('-NoProfile','-NonInteractive','-File',$manager,'-Action','Inspect')) | ConvertFrom-Json }
function TaskDigest { $xml=Export-ScheduledTask -TaskName 'Tee Time Spot Course Discovery' -TaskPath '\TeeTimeSpot\';
  $sha=[Security.Cryptography.SHA256]::Create(); try { ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($xml)))).Replace('-','') } finally {$sha.Dispose()} }
function Supervisors { @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and
  $_.CommandLine.Replace('/','\').IndexOf((Join-Path $runtimeRoot 'scripts\automation\course-discovery-supervisor.mjs'),[StringComparison]::OrdinalIgnoreCase) -ge 0 }) }
function AtomicJson([string]$Path,$Value) {
  $temp=Join-Path ([IO.Path]::GetDirectoryName($Path)) ([Guid]::NewGuid().ToString()+'.tmp')
  try { [IO.File]::WriteAllText($temp,($Value|ConvertTo-Json -Depth 30),[Text.UTF8Encoding]::new($false))
    if(Test-Path -LiteralPath $Path){[IO.File]::Replace($temp,$Path,[NullString]::Value)}else{[IO.File]::Move($temp,$Path)}
  } finally {if(Test-Path -LiteralPath $temp){Remove-Item -LiteralPath $temp}}
}
function RefreshDrain {
  $script:phase='VALIDATE_DRAIN_CONTROL'
  if(Test-Path -LiteralPath $drainPath){
    $priorFile=Get-Item -LiteralPath $drainPath
    if(($priorFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $priorFile.Length -gt 4096){throw 'INVALID_DRAIN_CONTROL'}
    $prior=Get-Content -LiteralPath $drainPath -Raw|ConvertFrom-Json
    if($prior.purpose -cne 'UPGRADE_READER_RUNTIME'){throw 'DRAIN_CONTROL_CHANGED'}
    if($prior.nonce -cne $nonce){
      $issued=[DateTimeOffset]::Parse($prior.issuedAt);$expires=[DateTimeOffset]::Parse($prior.expiresAt)
      if($drainOwned -or $expires -gt [DateTimeOffset]::UtcNow -or $expires -le $issued -or
         ($expires-$issued).TotalSeconds -gt 180){throw 'DRAIN_CONTROL_CHANGED'}
    }
  }
  $at=[DateTimeOffset]::UtcNow
  $script:phase='WRITE_DRAIN_CONTROL';$script:mutationAttempted=$true;$script:drainAttempted=$true
  AtomicJson $drainPath @{schemaVersion=1;purpose='UPGRADE_READER_RUNTIME';nonce=$nonce;fromRuntimeVersion=$oldHead;
    targetRuntimeVersion=$RuntimeVersion;issuedAt=$at.ToString('o');expiresAt=$at.AddMinutes(3).ToString('o')}
  $script:drainOwned=$true
}
function AssertReaderModel {
  # STAGEHAND_SOL is the existing transport name. Only a manual migration
  # can accept a previous model, and only from the installed clean release.
  if($UpgradeToAstra){
    if($ScheduledMaintenance -or $activation.model -cne 'gpt-6.1-sol' -or $activation.headSha -cne $oldHead -or
       $oldHead -ceq $RuntimeVersion -or $activation.productionOrigin -cne 'https://teetimespot.com' -or
       $activation.taskName -cne $task.TaskName -or $activation.taskPath -cne $task.TaskPath -or
       -not (Select-String -LiteralPath (Join-Path $runtimeRoot 'scripts\automation\course-discovery-worker.mjs') -CaseSensitive -Pattern '^export const DISCOVERY_MODEL = "gpt-6\.1-sol";$')){
      throw 'ACTIVE_ASTRA_READER_SCOPE_REQUIRED'
    }
    $catalog=Get-Content -LiteralPath (Join-Path $env:USERPROFILE '.codex\models_cache.json') -Raw|ConvertFrom-Json
    if(@($catalog.models|Where-Object {$_.slug -ceq 'gpt-6.3-astra'}).Count -ne 1){throw 'ACTIVE_ASTRA_READER_SCOPE_REQUIRED'}
  }elseif($activation.model -cne 'gpt-6.3-astra'){throw 'ACTIVE_ASTRA_READER_SCOPE_REQUIRED'}
}
function WaitIdle([string]$Expected,[DateTimeOffset]$Since,[int]$Seconds) {
  $until=[DateTimeOffset]::UtcNow.AddSeconds($Seconds); $seen=[Collections.Generic.HashSet[string]]::new()
  do {
    RefreshDrain
    $script:phase='WAIT_DRAIN_ACKNOWLEDGEMENT'
    $state=InspectRuntime
    if($state.ready -and $state.runtimeVersion -ceq $Expected -and $state.drainNonce -ceq $nonce -and
       ($Expected -cne $RuntimeVersion -or ($state.model -ceq 'gpt-6.3-astra' -and $state.workerMode -ceq 'STAGEHAND_SOL')) -and
       $state.drained -eq $true -and $state.activeOperations -eq 0 -and $state.lastHeartbeatAt -and
       [DateTimeOffset]$state.lastHeartbeatAt -ge $Since){[void]$seen.Add([string]$state.lastHeartbeatAt)}
    if($seen.Count -ge 2){return $state}
    Start-Sleep -Seconds 2
  }while([DateTimeOffset]::UtcNow -lt $until)
  throw 'RUNTIME_DRAIN_OR_STARTUP_NOT_PROVED'
}

function AssertScheduledReader($State) {
  if($State.action -cne 'Inspect' -or $State.apply -ne $false -or $State.exists -ne $true -or
     $State.taskName -cne 'Tee Time Spot Course Discovery' -or $State.taskPath -cne '\TeeTimeSpot\' -or
     $State.state -cne 'Running' -or $State.restartPrerequisites -cne 'PRESENT' -or $State.ready -ne $true -or
     $State.runtimeVersion -cne $oldHead -or $State.workerMode -cne 'STAGEHAND_SOL' -or
     $State.heartbeatStatus -cne 'fresh' -or $State.pollStatus -cne 'completed' -or $State.model -cne 'gpt-6.3-astra' -or
     ($State.activeOperations -isnot [int] -and $State.activeOperations -isnot [long]) -or
     $State.activeOperations -notin @(0,1) -or
     $State.drained -eq $true -or $State.PSObject.Properties['drainNonce'] -or -not $State.lastHeartbeatAt){
    throw 'MAINTENANCE_READER_BUSY'
  }
  $age=([DateTimeOffset]::UtcNow-[DateTimeOffset]$State.lastHeartbeatAt).TotalSeconds
  if($age -lt 0 -or $age -gt 60){throw 'MAINTENANCE_READER_BUSY'}
}
function AssertScheduledIdle($State) {
  AssertScheduledReader $State
  if($State.activeOperations -ne 0){throw 'MAINTENANCE_READER_BUSY'}
}
function ConfirmScheduledIdleWindow($State) {
  AssertScheduledReader $State
  if($State.activeOperations -eq 0){
    AssertScheduledWindow 'before'
    return
  }
  # A public calendar can start during release qualification. The read-only
  # window must identify a managed calendar lease, then observe it clear.
  # Require a newer idle heartbeat before even attempting the update lock.
  AssertScheduledWindow 'calendar'
  $fresh=InspectRuntime
  AssertScheduledIdle $fresh
  if(([DateTimeOffset]$fresh.lastHeartbeatAt) -le ([DateTimeOffset]$State.lastHeartbeatAt)){
    throw 'MAINTENANCE_READER_BUSY'
  }
}
function AssertScheduledWindow([string]$Stage) {
  $script:phase='CHECK_MAINTENANCE_WINDOW'
  $currentReceipt=Get-Content -LiteralPath $activationPath -Raw|ConvertFrom-Json
  if($currentReceipt.headSha -cne $oldHead -or $currentReceipt.workspacePath -ine $runtimeRoot -or
    $currentReceipt.enabled -ne $true -or $currentReceipt.productionOrigin -cne 'https://teetimespot.com' -or
    $currentReceipt.taskName -cne $task.TaskName -or $currentReceipt.taskPath -cne $task.TaskPath -or
    $currentReceipt.model -cne 'gpt-6.3-astra' -or $currentReceipt.authentication -cne 'ChatGPT sign-in' -or
    $currentReceipt.runtimeMode -cne 'STAGEHAND_SOL' -or (GitText $sourceRoot @('rev-parse','HEAD')) -cne $RuntimeVersion -or
    (GitText $sourceRoot @('status','--porcelain'))){throw 'ACTIVE_ASTRA_READER_SCOPE_REQUIRED'}
  $window=NativeText $node @('--import','tsx',(Join-Path $PSScriptRoot 'reader-update-window.ts'),$Stage,$oldHead,$RuntimeVersion)
  if($window -cin @('DISPATCH_REQUIRED','CHROME_REQUIRED','WAIT_FOR_CALENDARS','WORK_ACTIVE','PAUSED')){
    throw ('MAINTENANCE_'+$window)
  }
  if($window -cne 'IDLE'){throw 'MAINTENANCE_INSPECTION_FAILED'}
}
function WaitUpdatedRuntimeStartup([DateTimeOffset]$Since) {
  try { return (WaitIdle $RuntimeVersion $Since 90) }
  catch {
    if($_.Exception.Message -cne 'RUNTIME_DRAIN_OR_STARTUP_NOT_PROVED'){throw}
    $startupFailure=$_
    $script:phase='RECONCILE_STOPPED_UPDATED_RUNTIME'
    $taskNow=Get-ScheduledTask -TaskName 'Tee Time Spot Course Discovery' -TaskPath '\TeeTimeSpot\'
    $taskInfo=Get-ScheduledTaskInfo -InputObject $taskNow
    $lastRun=([DateTimeOffset]$taskInfo.LastRunTime).ToUniversalTime()
    $clock=[DateTimeOffset]::UtcNow
    if($script:taskStartRequests -ne 1 -or -not $lockStream -or -not $lockStream.CanWrite -or
      -not $startupRequestedAt -or $taskNow.State -ne 'Ready' -or $taskInfo.LastTaskResult -ne 1 -or
      $lastRun -lt $startupRequestedAt.AddSeconds(-1) -or $lastRun -gt $clock.AddSeconds(5) -or
      ($clock-$lastRun).TotalSeconds -gt 180 -or @(Supervisors).Count -ne 0 -or
      (GitText $runtimeRoot @('rev-parse','HEAD')) -cne $RuntimeVersion -or
      (GitText $runtimeRoot @('status','--porcelain')) -or
      (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -cne $configHash -or (TaskDigest) -cne $taskHash){throw $startupFailure}
    # The first start is conclusively stopped. Keep the same qualified files,
    # task, config, held update lock and owned drain; never repeat the update.
    RefreshDrain
    $script:phase='RESTART_STOPPED_UPDATED_TASK';$script:firstStoppedTaskResult=1;$script:taskStartRequests=2
    $retrySince=[DateTimeOffset]::UtcNow
    [void](NativeText $ps5 @('-NoProfile','-NonInteractive','-File',$manager,'-Action','Start','-Apply'))
    return (WaitIdle $RuntimeVersion $retrySince 90)
  }
}
try {
  if($env:OS -ne 'Windows_NT' -or $env:CODEX_THREAD_ID -cne $OwnerThreadId){throw 'ORIGINAL_NATIVE_OWNER_REQUIRED'}
  $phase='VALIDATE_MANAGED_TASK'
  $systemModules=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
  # The native worker can inherit PowerShell 7 paths. Load inbox modules from
  # this Windows PowerShell host, matching the existing managed-task wrapper.
  $env:PSModulePath=(Join-Path $PSHOME 'Modules')+[IO.Path]::PathSeparator+$systemModules
  Import-Module (Join-Path $systemModules 'ScheduledTasks\ScheduledTasks.psd1') -ErrorAction Stop
  $task=Get-ScheduledTask -TaskName 'Tee Time Spot Course Discovery' -TaskPath '\TeeTimeSpot\'
  if($task.Description -cne 'Tee Time Spot course discovery supervisor; managed lifecycle v1' -or @($task.Actions).Count -ne 1 -or
     $task.Actions[0].Execute -ine $ps5 -or $task.State -ne 'Running'){throw 'EXPECTED_RUNNING_MANAGED_TASK_REQUIRED'}
  $argsPattern='^-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "([^"]+)" -WorkspacePath "([^"]+)" -ConfigPath "([^"]+)" -NodePath "([^"]+)" -LogDirectory "([^"]+)"$'
  if($task.Actions[0].Arguments -cnotmatch $argsPattern){throw 'MANAGED_TASK_ACTION_CHANGED'}
  $wrapper=$Matches[1];$runtimeRoot=$Matches[2];$config=$Matches[3];$node=$Matches[4];$logs=$Matches[5]
  if($wrapper -ine (Join-Path $runtimeRoot 'scripts\automation\run-course-discovery-supervisor.ps1') -or
     $task.Actions[0].WorkingDirectory -ine $runtimeRoot){throw 'MANAGED_TASK_PATHS_CHANGED'}
  $private=[IO.Path]::GetDirectoryName($config);$activationPath=Join-Path $private 'activation-receipt.json';$drainPath=Join-Path $private 'drain-request.json'
  $activation=Get-Content -LiteralPath $activationPath -Raw|ConvertFrom-Json
  $phase='VALIDATE_ACTIVATION'
  if($activation.enabled -ne $true -or $activation.workspacePath -ine $runtimeRoot -or
     $activation.authentication -cne 'ChatGPT sign-in' -or $activation.runtimeMode -cne 'STAGEHAND_SOL'){throw 'ACTIVE_ASTRA_READER_SCOPE_REQUIRED'}
  $phase='VALIDATE_MANAGED_CHECKOUT'
  if(-not (Test-Path -LiteralPath (Join-Path $runtimeRoot '.git')) -or
     -not (Test-Path -LiteralPath $wrapper -PathType Leaf) -or
     -not (Test-Path -LiteralPath (Join-Path $runtimeRoot 'scripts\automation\course-discovery-supervisor.mjs') -PathType Leaf)){
    throw 'MANAGED_RUNTIME_CHECKOUT_MISSING'
  }
  $phase='VALIDATE_SOURCE'
  if((GitText $sourceRoot @('rev-parse','HEAD')) -cne $RuntimeVersion -or (GitText $sourceRoot @('status','--porcelain'))){throw 'CLEAN_COMMITTED_SOURCE_REQUIRED'}
  if((GitText $sourceRoot @('branch','--show-current')) -in @('main','')){throw 'OWNED_SOURCE_BRANCH_REQUIRED'}
  [void](GitText $sourceRoot @('fetch','origin','main'))
  if((GitText $sourceRoot @('rev-parse','origin/main')) -cne $RuntimeVersion){throw 'CURRENT_PUBLISHED_RUNTIME_REQUIRED'}
  if((GitText $sourceRoot @('remote','get-url','origin')) -cne (GitText $runtimeRoot @('remote','get-url','origin'))){throw 'RUNTIME_REPOSITORY_CHANGED'}
  if((GitText $runtimeRoot @('status','--porcelain'))){throw 'DIRTY_MANAGED_RUNTIME'}
  $oldHead=GitText $runtimeRoot @('rev-parse','HEAD')
  AssertReaderModel
  if($ScheduledMaintenance){
    $managed=Join-Path $env:USERPROFILE '.codex\worktrees\learn-course-availability\TeeTimeAI'
    if(-not $Apply -or $ProductionSchemaEnvFile -or $ReviewedSearchPackages -or $InstalledReaderVersion -or
       $runtimeRoot -ine $managed -or $private -ine (Join-Path $env:USERPROFILE '.codex\private\course-discovery') -or
       $activation.headSha -cne $oldHead -or $sourceRoot -ine 'C:\dev\TeeTimeAI-responder-self-healing' -or
       (Get-Location).Path -ine $sourceRoot){throw 'ACTIVE_ASTRA_READER_SCOPE_REQUIRED'}
    $DrainMinutes=1
  }
  [void](GitText $runtimeRoot @('fetch','origin','main'))
  [void](GitText $runtimeRoot @('merge-base','--is-ancestor',$oldHead,$RuntimeVersion))
  $differences=GitText $runtimeRoot @('diff','--name-only',$oldHead,$RuntimeVersion)
  $prepareClient=$false
  $readerChanges=@($differences -split '\r?\n'|Where-Object{$_ -match '^tools/local-chrome-reader/'})
  if($readerChanges.Count){
    $phase='VERIFY_INSTALLED_READER'
    if($ScheduledMaintenance){
      $InstalledReaderVersion=(Get-Content -LiteralPath 'C:\dev\TeeTimeAI\tools\local-chrome-reader\manifest.json' -Raw|ConvertFrom-Json).version
    }
    AssertInstalledReader (Join-Path $sourceRoot 'tools\local-chrome-reader') 'C:\dev\TeeTimeAI\tools\local-chrome-reader' $InstalledReaderVersion $readerChanges
  }
  $packageChanges=@($differences -split '\r?\n'|Where-Object{$_ -match '^(?:package(?:-lock)?\.json|prisma/)'})
  if($ReviewedSearchPackages -and $packageChanges.Count){
    # This is a one-time operator rollout. No unattended caller sets the flag.
    $phase='VERIFY_REVIEWED_SEARCH_PACKAGES'
    if($ProductionSchemaEnvFile -or $readerChanges.Count){throw 'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED'}
    $packageInstaller=Join-Path $PSScriptRoot 'install-reviewed-search-packages.mjs'
    if((NativeText $node @($packageInstaller,$oldHead,$RuntimeVersion,$runtimeRoot,'--inspect')) -cne 'REVIEWED_PACKAGE_TREE_READY'){
      throw 'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED'
    }
  } elseif($packageChanges.Count -eq 1 -and $packageChanges[0] -ceq 'package.json'){
    $phase='VERIFY_ADDED_COMMANDS'
    Push-Location -LiteralPath $sourceRoot
    try {
      $verified=NativeText $node @((Join-Path $PSScriptRoot 'verify-discovery-runtime-schema.mjs'),$oldHead,$RuntimeVersion,'--commands-only')
      if($verified -cne 'COMMANDS_VERIFIED'){throw 'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED'}
    } finally { Pop-Location }
  } elseif($packageChanges.Count){
    if(-not $ProductionSchemaEnvFile){throw 'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED'}
    $phase='VERIFY_APPLIED_SCHEMA'
    $prismaCli=Join-Path $runtimeRoot 'node_modules\prisma\build\index.js'
    if(-not (Test-Path -LiteralPath $prismaCli -PathType Leaf)){throw 'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED'}
    Push-Location -LiteralPath $sourceRoot
    try {
      $verified=NativeText $node @((Join-Path $PSScriptRoot 'verify-discovery-runtime-schema.mjs'),$oldHead,$RuntimeVersion,$ProductionSchemaEnvFile)
      if($verified -cne 'MIGRATIONS_VERIFIED'){throw 'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED'}
      $prepareClient=$true
    } finally { Pop-Location }
  }
  $phase='QUALIFY_RELEASE'
  $proofArgs=@((Join-Path $PSScriptRoot 'course-discovery-runtime-release.mjs'),'--runtime-sha',$RuntimeVersion)
  if($ScheduledMaintenance){$proofArgs+='--no-wait'}
  $proof=(NativeText $node $proofArgs -ReleaseProof)|ConvertFrom-Json
  if($proof.runtimeVersion -cne $RuntimeVersion -or $proof.ciConclusion -cne 'success'){throw 'EXACT_RELEASE_PROOF_REQUIRED'}
  $phase='VALIDATE_READER'
  $validation=(NativeText $ps5 @('-NoProfile','-NonInteractive','-File',$wrapper,'-WorkspacePath',$runtimeRoot,'-ConfigPath',$config,'-NodePath',$node,'-ValidateOnly'))|ConvertFrom-Json
  if($validation.valid -ne $true){throw 'RUNTIME_VALIDATION_FAILED'}
  if(-not $validation.runtimeVersion){throw 'NATIVE_DRAIN_PROTOCOL_BOOTSTRAP_REQUIRED'}
  if($validation.runtimeVersion -cne $oldHead){throw 'RUNTIME_VALIDATION_FAILED'}
  $state=InspectRuntime
  if(-not $state.ready -or $state.runtimeVersion -cne $oldHead){throw 'NATIVE_DRAIN_PROTOCOL_BOOTSTRAP_REQUIRED'}
  if($state.workerMode -cne 'STAGEHAND_SOL'){throw 'CURRENT_STAGEHAND_MODE_REQUIRED'}
  if(-not $UpgradeToAstra -and $state.model -cne 'gpt-6.3-astra'){throw 'ACTIVE_ASTRA_READER_SCOPE_REQUIRED'}
  if($oldHead -ceq $RuntimeVersion){@{outcome='already_current';runtimeVersion=$RuntimeVersion;acceptanceRestartProof=$false}|ConvertTo-Json -Compress;exit 0}
  if(-not $Apply){@{outcome='ready_to_update';fromRuntimeVersion=$oldHead;runtimeVersion=$RuntimeVersion;apply=$false;acceptanceRestartProof=$false}|ConvertTo-Json -Compress;exit 0}
  if($ScheduledMaintenance){
    ConfirmScheduledIdleWindow $state
  }
  $phase='ACQUIRE_UPDATE_LOCK';$mutationAttempted=$true
  $lockStream=[IO.File]::Open((Join-Path $private 'runtime-update.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  $phase='CAPTURE_CONFIGURATION'
  $configHash=(Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash;$taskHash=TaskDigest
  $phase='VALIDATE_SINGLETON'
  $oldProcesses=@(Supervisors);if($oldProcesses.Count -ne 1){throw 'SINGLE_MANAGED_SUPERVISOR_REQUIRED'}
  if($ScheduledMaintenance){
    AssertScheduledIdle (InspectRuntime)
    if((GitText $runtimeRoot @('rev-parse','HEAD')) -cne $oldHead){throw 'MANAGED_RUNTIME_CHANGED_DURING_DRAIN'}
  }
  $requestedAt=[DateTimeOffset]::UtcNow
  [void](WaitIdle $oldHead $requestedAt ($DrainMinutes*60))
  RefreshDrain
  $phase='REVALIDATE_DRAINED_RUNTIME'
  if((GitText $runtimeRoot @('rev-parse','HEAD')) -cne $oldHead -or (GitText $runtimeRoot @('status','--porcelain'))){throw 'MANAGED_RUNTIME_CHANGED_DURING_DRAIN'}
  if($ScheduledMaintenance){
    if((GitText $sourceRoot @('ls-remote','origin','refs/heads/main')).Split()[0] -cne $RuntimeVersion){
      throw 'CURRENT_PUBLISHED_RUNTIME_REQUIRED'
    }
    AssertScheduledWindow 'drained'
    $confirmed=InspectRuntime
    $liveProcesses=@(Supervisors)
    if(-not $confirmed.ready -or $confirmed.drainNonce -cne $nonce -or $confirmed.drained -ne $true -or
      $confirmed.activeOperations -ne 0 -or $confirmed.runtimeVersion -cne $oldHead -or
      (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -cne $configHash -or (TaskDigest) -cne $taskHash -or
      $liveProcesses.Count -ne 1 -or $liveProcesses[0].ProcessId -ne $oldProcesses[0].ProcessId){
      throw 'MANAGED_RUNTIME_CHANGED_DURING_DRAIN'
    }
  }
  $phase='STOP_MANAGED_TASK';$taskStopAttempted=$true
  [void](NativeText $ps5 @('-NoProfile','-NonInteractive','-File',$manager,'-Action','Stop','-Apply'));$stoppedByUs=$true
  try {
    $phase='WAIT_SUPERVISOR_STOP'
    $until=[DateTimeOffset]::UtcNow.AddSeconds(30)
    while(@(Supervisors).Count -and [DateTimeOffset]::UtcNow -lt $until){Start-Sleep -Milliseconds 500}
    if(@(Supervisors).Count){throw 'OLD_SUPERVISOR_STILL_RUNNING'}
    if($ReviewedSearchPackages -and $packageChanges.Count){
      $phase='INSTALL_REVIEWED_SEARCH_PACKAGES'
      if((NativeText $node @($packageInstaller,$oldHead,$RuntimeVersion,$runtimeRoot,'--apply')) -cne 'REVIEWED_PACKAGE_TREE_READY'){
        throw 'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED'
      }
    }
    $phase='UPDATE_RUNTIME';$runtimeUpdateAttempted=$true
    [void](GitText $runtimeRoot @('merge','--ff-only',$RuntimeVersion));$changed=$true
    if((GitText $runtimeRoot @('rev-parse','HEAD')) -cne $RuntimeVersion -or (GitText $runtimeRoot @('status','--porcelain'))){throw 'EXACT_RUNTIME_UPDATE_FAILED'}
    if($prepareClient){
      $phase='GENERATE_MIGRATED_CLIENT'
      Push-Location -LiteralPath $runtimeRoot
      try { [void](NativeText $node @($prismaCli,'generate')) } finally { Pop-Location }
      if(GitText $runtimeRoot @('status','--porcelain')){throw 'EXACT_RUNTIME_UPDATE_FAILED'}
    }
    $phase='VALIDATE_UPDATED_RUNTIME'
    [void](NativeText $ps5 @('-NoProfile','-NonInteractive','-File',$wrapper,'-WorkspacePath',$runtimeRoot,'-ConfigPath',$config,'-NodePath',$node,'-ValidateOnly'))
  } finally {
    if((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -cne $configHash -or (TaskDigest) -cne $taskHash){throw 'RUNTIME_CONFIGURATION_CHANGED'}
    if($stoppedByUs){RefreshDrain;$phase='START_MANAGED_TASK';$taskStartAttempted=$true;$startupRequestedAt=[DateTimeOffset]::UtcNow;$taskStartRequests=1;[void](NativeText $ps5 @('-NoProfile','-NonInteractive','-File',$manager,'-Action','Start','-Apply'));$stoppedByUs=$false}
  }
  $restartedAt=[DateTimeOffset]::UtcNow
  $healthy=WaitUpdatedRuntimeStartup $restartedAt
  $phase='VERIFY_UPDATED_SINGLETON'
  $newProcesses=@(Supervisors)
  if($newProcesses.Count -ne 1 -or $newProcesses[0].ProcessId -eq $oldProcesses[0].ProcessId){throw 'NEW_SINGLETON_RUNTIME_NOT_PROVED'}
  if((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -cne $configHash -or (TaskDigest) -cne $taskHash){throw 'RUNTIME_CONFIGURATION_CHANGED'}
  foreach($item in @{headSha=$RuntimeVersion;model=$healthy.model;deploymentId=$proof.deployment.deploymentId;preparedAt=[DateTimeOffset]::UtcNow.ToString('o');
    startupVerified=$true;firstHealthyPollAt=$healthy.lastHeartbeatAt;acceptanceComplete=$false;
    releaseEvidence=@{sha=$RuntimeVersion;ciRunId=$proof.ciRunId;ciConclusion='success';deploymentProof=$proof.deployment};
    currentRecoveryEvidence=@{processId=$newProcesses[0].ProcessId;freshHeartbeatAt=$healthy.lastHeartbeatAt;taskStartRequests=$taskStartRequests;firstStoppedTaskResult=$firstStoppedTaskResult;acceptanceRestartProof=$false;liveAcceptance='PENDING'}}.GetEnumerator()){
    $activation|Add-Member -NotePropertyName $item.Key -NotePropertyValue $item.Value -Force
  }
  $phase='WRITE_ACTIVATION_RECEIPT';$activationWriteAttempted=$true
  AtomicJson $activationPath $activation
  @{outcome='runtime_updated';fromRuntimeVersion=$oldHead;runtimeVersion=$RuntimeVersion;processId=$newProcesses[0].ProcessId;
    freshHeartbeatAt=$healthy.lastHeartbeatAt;taskStartRequests=$taskStartRequests;firstStoppedTaskResult=$firstStoppedTaskResult;configurationChanged=$false;acceptanceRestartProof=$false}|ConvertTo-Json -Compress
} catch {
  # Closed codes only: exception text, stderr, paths, config and task XML never
  # cross the diagnostic boundary. Attempt flags precede potentially mutating
  # calls; stateChanged=false alone is not proof that no mutation occurred.
  $codes=@('ORIGINAL_NATIVE_OWNER_REQUIRED','EXPECTED_RUNNING_MANAGED_TASK_REQUIRED','MANAGED_TASK_ACTION_CHANGED',
    'MAINTENANCE_READER_BUSY','MAINTENANCE_DISPATCH_REQUIRED','MAINTENANCE_CHROME_REQUIRED','MAINTENANCE_WAIT_FOR_CALENDARS',
    'MAINTENANCE_WORK_ACTIVE','MAINTENANCE_PAUSED','MAINTENANCE_INSPECTION_FAILED',
    'MANAGED_TASK_PATHS_CHANGED','ACTIVE_ASTRA_READER_SCOPE_REQUIRED','CLEAN_COMMITTED_SOURCE_REQUIRED','OWNED_SOURCE_BRANCH_REQUIRED',
    'CURRENT_PUBLISHED_RUNTIME_REQUIRED','RUNTIME_REPOSITORY_CHANGED','DIRTY_MANAGED_RUNTIME','MANAGED_RUNTIME_CHECKOUT_MISSING',
    'DEPENDENCY_SCHEMA_OR_INSTALLED_READER_ROLLOUT_REQUIRED','EXACT_RELEASE_PROOF_REQUIRED','RUNTIME_VALIDATION_FAILED',
    'NATIVE_DRAIN_PROTOCOL_BOOTSTRAP_REQUIRED','CURRENT_STAGEHAND_MODE_REQUIRED','SINGLE_MANAGED_SUPERVISOR_REQUIRED',
    'INVALID_DRAIN_CONTROL','DRAIN_CONTROL_CHANGED','RUNTIME_DRAIN_OR_STARTUP_NOT_PROVED','MANAGED_RUNTIME_CHANGED_DURING_DRAIN',
    'OLD_SUPERVISOR_STILL_RUNNING','EXACT_RUNTIME_UPDATE_FAILED','RUNTIME_CONFIGURATION_CHANGED','NEW_SINGLETON_RUNTIME_NOT_PROVED',
    'RUNTIME_PROOF_COMMAND_FAILED','RUNTIME_UPDATE_FAILED','INVALID_RUNTIME_VERSION','RUNTIME_CI_REQUIRED','RUNTIME_CI_PENDING_TIMEOUT',
    'RUNTIME_GIT_DEPLOYMENT_REQUIRED','RUNTIME_CANONICAL_ALIASES_REQUIRED','INVALID_RUNTIME_PROOF_ARGUMENT','RUNTIME_RELEASE_PROOF_UNAVAILABLE')
  $reason=if($codes -ccontains $_.Exception.Message){$_.Exception.Message}else{'RUNTIME_UPDATE_FAILED'}
  @{schemaVersion=1;outcome='blocked';reasonCode=$reason;phase=$phase;apply=[bool]$Apply;stateChanged=[bool]$changed;
    mutationAttempted=[bool]$mutationAttempted;drainAttempted=[bool]$drainAttempted;taskStopAttempted=[bool]$taskStopAttempted;
    runtimeUpdateAttempted=[bool]$runtimeUpdateAttempted;taskStartAttempted=[bool]$taskStartAttempted;
    taskStartRequests=$taskStartRequests;firstStoppedTaskResult=$firstStoppedTaskResult;
    activationWriteAttempted=[bool]$activationWriteAttempted;acceptanceRestartProof=$false}|ConvertTo-Json -Compress
  exit 1
} finally {
  if($drainOwned -and (Test-Path -LiteralPath $drainPath)){
    try {$current=Get-Content -LiteralPath $drainPath -Raw|ConvertFrom-Json;if($current.nonce -ceq $nonce){Remove-Item -LiteralPath $drainPath}}catch{}
  }
  if($lockStream){$lockStream.Dispose()}
}
