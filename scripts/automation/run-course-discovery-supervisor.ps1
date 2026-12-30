[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$WorkspacePath,
  [Parameter(Mandatory = $true)][string]$ConfigPath,
  [Parameter(Mandatory = $true)][string]$NodePath,
  [string]$LogDirectory,
  [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
# The launching shell may be PowerShell 7. Load this Windows PowerShell
# process's own system modules, not incompatible inherited module paths.
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$startupPhase='VALIDATE_CONFIGURATION'

function Write-CourseDiscoveryStartupFailure([string]$Phase,[string]$Reason,[Nullable[int]]$ChildExitCode=$null) {
  $known=@('INVALID_RUNTIME_PATHS','STABLE_GIT_WORKSPACE_REQUIRED','COMMITTED_DISCOVERY_RUNTIME_REQUIRED',
    'CLEAN_DISCOVERY_RUNTIME_REQUIRED','CONFIG_MUST_BE_OUTSIDE_REPOSITORIES','CONFIG_ACL_MUST_BE_PROTECTED',
    'CONFIG_ACL_TOO_BROAD','INVALID_RUNTIME_CONFIG','LOGS_MUST_BE_EXTERNAL','SUPERVISOR_EXITED_NONZERO')
  $reasonCode=if($known -ccontains $Reason){$Reason}else{'STARTUP_FAILURE_REDACTED'}
  $safePhase=if($Phase -cin @('VALIDATE_CONFIGURATION','LOAD_ENVIRONMENT','PREPARE_LOG_DIRECTORY','RUN_SUPERVISOR','WRITE_SUPERVISOR_LOG','SUPERVISOR_EXIT')){$Phase}else{'UNKNOWN'}
  $record=[ordered]@{event='runtime_start_failed';observedAt=[DateTimeOffset]::UtcNow.ToString('o');phase=$safePhase;reasonCode=$reasonCode}
  if($null -ne $ChildExitCode){$record.childExitCode=[int]$ChildExitCode}
  $line=$record|ConvertTo-Json -Compress
  # Only append closed facts to an existing external log directory. Never echo
  # exception text, config values, paths or credentials, including on bad JSON.
  try {
    $privateDir=[IO.Path]::GetFullPath([IO.Path]::GetDirectoryName($ConfigPath)).TrimEnd('\')
    $folder=if($LogDirectory){[IO.Path]::GetFullPath($LogDirectory)}else{Join-Path $privateDir 'logs'}
    $workspaceFull=[IO.Path]::GetFullPath($WorkspacePath).TrimEnd('\')
    $info=Get-Item -LiteralPath $folder
    if($info.PSIsContainer -and -not($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
      $folder.StartsWith($privateDir+'\',[StringComparison]::OrdinalIgnoreCase) -and
      -not $folder.StartsWith($workspaceFull+'\',[StringComparison]::OrdinalIgnoreCase)){
      $file=Join-Path $folder ([DateTimeOffset]::UtcNow.ToString('yyyy-MM-dd')+'.jsonl')
      $prior=if(Test-Path -LiteralPath $file){Get-Item -LiteralPath $file}else{$null}
      if(-not $prior -or (-not($prior.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $prior.Length -lt 8388608)){
        Add-Content -LiteralPath $file -Value $line -Encoding UTF8
      }
    }
  }catch{ }
  [Console]::Error.WriteLine($line)
}

function Get-CourseDiscoveryRuntimeConfig {
  param([string]$Workspace, [string]$Configuration, [string]$Node)
  $root = (Resolve-Path -LiteralPath $Workspace).Path.TrimEnd('\')
  $configFile = Get-Item -LiteralPath $Configuration
  $nodeFile = Get-Item -LiteralPath $Node
  if ($configFile.PSIsContainer -or $nodeFile.PSIsContainer -or
      ($configFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $configFile.Length -gt 16384 -or $configFile.Extension -ne '.json' -or
      $configFile.FullName.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) -or
      -not (Test-Path -LiteralPath (Join-Path $root 'scripts\automation\course-discovery-supervisor.mjs') -PathType Leaf) -or
      -not (Test-Path -LiteralPath (Join-Path $root 'node_modules\@openai\codex\package.json') -PathType Leaf)) {
    throw 'INVALID_RUNTIME_PATHS'
  }
  $gitRoot = & git -C $root rev-parse --show-toplevel 2>$null
  if ($LASTEXITCODE -ne 0 -or [IO.Path]::GetFullPath([string]$gitRoot).TrimEnd('\') -ne $root) { throw 'STABLE_GIT_WORKSPACE_REQUIRED' }
  $runtimeHead = [string](& git -C $root rev-parse HEAD 2>$null)
  if ($LASTEXITCODE -ne 0 -or $runtimeHead.Trim() -cnotmatch '^[a-f0-9]{40}$') { throw 'COMMITTED_DISCOVERY_RUNTIME_REQUIRED' }
  $runtimeDirty = & git -C $root status --porcelain 2>$null
  if ($LASTEXITCODE -ne 0 -or $runtimeDirty) { throw 'CLEAN_DISCOVERY_RUNTIME_REQUIRED' }
  $ancestor = $configFile.Directory
  while ($ancestor) {
    if (Test-Path -LiteralPath (Join-Path $ancestor.FullName '.git')) { throw 'CONFIG_MUST_BE_OUTSIDE_REPOSITORIES' }
    $ancestor = $ancestor.Parent
  }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $allowed = @($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544')
  $acl = Get-Acl -LiteralPath $configFile.FullName
  if (-not $acl.AreAccessRulesProtected) { throw 'CONFIG_ACL_MUST_BE_PROTECTED' }
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and $allowed -notcontains $rule.IdentityReference.Value) { throw 'CONFIG_ACL_TOO_BROAD' }
  }
  $data = Get-Content -LiteralPath $configFile.FullName -Raw | ConvertFrom-Json
  $keys = @($data.PSObject.Properties.Name)
  if ($keys.Count -ne 3 -or @($keys | Where-Object { $_ -notin @('COURSE_DISCOVERY_API_ORIGIN', 'LOCAL_READER_DEVICE_TOKEN', 'COURSE_DISCOVERY_BROWSER_TRANSPORT') }).Count) { throw 'INVALID_RUNTIME_CONFIG' }
  $origin = [Uri]$data.COURSE_DISCOVERY_API_ORIGIN
  if (-not $origin.IsAbsoluteUri -or $origin.Scheme -ne 'https' -or $origin.UserInfo -or
      $origin.AbsolutePath -ne '/' -or $origin.Query -or $origin.Fragment -or
      [string]$data.LOCAL_READER_DEVICE_TOKEN -notmatch '^\S{16,4096}$' -or
      $data.COURSE_DISCOVERY_BROWSER_TRANSPORT -notin @('PINNED_HTTP', 'NATIVE_CHROME')) { throw 'INVALID_RUNTIME_CONFIG' }
  return @{ WorkspacePath = $root; ConfigPath = $configFile.FullName; NodePath = $nodeFile.FullName;
    Environment = $data; RuntimeVersion = $runtimeHead.Trim() }
}

function ConvertTo-SafeDiscoveryToolTrace {
  param([object]$Trace)
  if (-not $Trace -or $Trace.entries -isnot [array]) { return $null }
  $actions = @('BROWSER_OPEN', 'BROWSER_OBSERVE', 'BROWSER_CLICK', 'BROWSER_SELECT', 'BROWSER_FILL', 'BROWSER_SCROLL', 'BROWSER_INSPECT_ADAPTER', 'BROWSER_INSPECT', 'BROWSER_FINISH', 'BROWSER_UNKNOWN', 'SCHEMA', 'CHECKPOINT', 'PROPOSE_RECIPE', 'UNKNOWN_TOOL')
  $codes = @('UNSUPPORTED_ADAPTER_SOURCE', 'STALE_OR_UNKNOWN_ELEMENT', 'STALE_OR_UNKNOWN_CONTROL', 'UNOBSERVED_NAVIGATION', 'BROWSER_SESSION_CLOSED', 'BROWSER_UNAVAILABLE', 'BROWSER_NAVIGATION_FAILED', 'DISCOVERY_SOURCE_NOT_OBSERVED', 'DISCOVERY_RECIPE_INVALID', 'DISCOVERY_REPLAY_INCOMPLETE', 'DISCOVERY_PROPOSAL_INVALID', 'DISCOVERY_RECIPE_ENGINE_NOT_ALLOWED', 'DISCOVERY_BROWSER_ACTION_INVALID', 'DISCOVERY_CHECKPOINT_INVALID', 'DISCOVERY_ACCESS_NOT_CONFIRMED', 'DISCOVERY_NO_BROWSER_PROGRESS', 'DISCOVERY_GENERIC_BUDGET_EXHAUSTED', 'DISCOVERY_NATIVE_TRANSPORT_FATAL', 'DISCOVERY_WORK_DEADLINE', 'DISCOVERY_CANCELLED', 'DISCOVERY_LEASE_REJECTED', 'DISCOVERY_TRANSPORT_FALLBACK_FAILED', 'OTHER_TOOL_ERROR')
  if ($null -eq $Trace.lostEntries -or ([string]$Trace.lostEntries) -cnotmatch '^(0|[1-9]\d{0,5})$') { return $null }
  $lost = [int]$Trace.lostEntries
  $entries = @()
  foreach ($entry in $Trace.entries) {
    if ($entries.Count -ge 8 -or $entry.status -cnotin @('SUCCESS', 'ERROR', 'NO_REPLY') -or $entry.previewOmitted -isnot [bool] -or
        $null -eq $entry.modelPreviewBytes -or ([string]$entry.modelPreviewBytes) -cnotmatch '^(0|[1-9]\d{0,7})$') {
      $lost = [Math]::Min(999999, $lost + 1); continue
    }
    $action = 'UNKNOWN_TOOL'
    if ($entry.action -cin $actions) { $action = $entry.action }
    $safe = [ordered]@{ action = $action; status = $entry.status; modelPreviewBytes = [long]$entry.modelPreviewBytes; previewOmitted = $entry.previewOmitted }
    if ($entry.status -cne 'SUCCESS') {
      $safe.errorCode = 'OTHER_TOOL_ERROR'
      if ($entry.errorCode -cin $codes) { $safe.errorCode = $entry.errorCode }
    }
    if ($action -ceq 'SCHEMA' -and $entry.schemaEngine -cin @('HTTP_JSON', 'BROWSER_DOM', 'BROWSER_JSON', 'EXISTING_ADAPTER')) { $safe.schemaEngine = $entry.schemaEngine }
    $entries += $safe
  }
  return [ordered]@{ entries = @($entries); lostEntries = $lost }
}

function ConvertTo-SafeGenericFallbackUsage {
  param([object]$Worker)
  if (-not $Worker) { return $null }
  $safe = [ordered]@{}
  foreach ($key in @('attemptedModelTurns', 'completedModelTurns')) {
    $value = $Worker.$key
    if ($null -ne $value -and ([string]$value) -cmatch '^(0|[1-9]\d{0,5})$' -and [long]$value -le 100000) {
      $safe[$key] = [long]$value
    }
  }
  $tokens = [ordered]@{}
  foreach ($key in @('totalTokens', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens')) {
    $value = $Worker.tokenUsage.$key
    if ($null -ne $value -and ([string]$value) -cmatch '^(0|[1-9]\d{0,14})$') {
      $tokens[$key] = [long]$value
    }
  }
  if ($tokens.Count) { $safe.tokenUsage = $tokens }
  if ($Worker.genericBudget) {
    $budget = [ordered]@{}
    $operations = $Worker.genericBudget.toolOperations
    if ($null -ne $operations -and ([string]$operations) -cmatch '^(0|[1-9]\d{0,5})$' -and [long]$operations -le 100000) {
      $budget.toolOperations = [long]$operations
    }
    if ($Worker.genericBudget.usageMayIncludeInFlightResponse -is [bool]) {
      $budget.usageMayIncludeInFlightResponse = $Worker.genericBudget.usageMayIncludeInFlightResponse
    }
    if ($Worker.genericBudget.stop.code -cin @('DISCOVERY_NATIVE_TRANSPORT_FATAL', 'DISCOVERY_GENERIC_BUDGET_EXHAUSTED')) {
      $stop = [ordered]@{ code = $Worker.genericBudget.stop.code }
      if ($stop.code -ceq 'DISCOVERY_GENERIC_BUDGET_EXHAUSTED' -and $Worker.genericBudget.stop.limit -cin @('toolOperations', 'totalTokens', 'uncachedInputTokens', 'outputTokens')) {
        $stop.limit = $Worker.genericBudget.stop.limit
      }
      $budget.stop = $stop
    }
    if ($budget.Count) { $safe.genericBudget = $budget }
  }
  $trace = ConvertTo-SafeDiscoveryToolTrace -Trace $Worker.genericToolTrace
  if ($trace) { $safe.genericToolTrace = $trace }
  if (-not $safe.Count) { return $null }
  $safe.usageLowerBound = [bool]($tokens.Count -gt 0 -or $safe.Contains('completedModelTurns'))
  return $safe
}

function ConvertTo-SafeDiscoveryLogLine {
  param([string]$Line)
    # Only the supervisor's bounded structured event stream is retained.
    try {
      $record = $line | ConvertFrom-Json
      if (-not $record.event -or $line.Length -gt 16384) { throw 'INVALID_LOG_RECORD' }
      $safe = [ordered]@{}
      foreach ($key in @('event', 'active', 'kind', 'code', 'diagnosticCode', 'diagnosticReason', 'jobId', 'firstPickedUpAt', 'startedAt', 'deadlineAt', 'completedAt', 'observedAt', 'activationAcknowledgedAt')) {
        $value = $record.$key
        if ($key -in @('firstPickedUpAt', 'startedAt', 'deadlineAt', 'completedAt', 'observedAt', 'activationAcknowledgedAt')) {
          # PowerShell 7 materializes JSON instants as DateTime. Preserve the
          # actual instant rather than culture-formatting and dropping it.
          if ($value -is [DateTimeOffset]) { $value = $value.ToUniversalTime().ToString('o') }
          elseif ($value -is [DateTime] -and $value.Kind -ne [DateTimeKind]::Unspecified) { $value = $value.ToUniversalTime().ToString('o') }
        }
        if ($null -ne $value -and ([string]$value) -match '^[A-Za-z0-9_.:+-]{1,200}$') { $safe[$key] = $value }
      }
      if ($record.workerMode -cin @('STAGEHAND_SOL', 'NATIVE_SOL', 'REUSE_ONLY')) { $safe.workerMode = $record.workerMode }
      if ($record.event -ceq 'poll_completed' -and $record.model -is [string] -and $record.model -ceq 'gpt-6.3-astra') { $safe.model = $record.model }
      if ($record.event -ceq 'calendar_reported') {
        if ($record.calendar -is [string] -and $record.calendar -cin @('anthony','shattuck','mullys','berlin','concord','unknown')) { $safe.calendar = $record.calendar }
        if ($record.outcome -is [string] -and $record.outcome -cin @('PAGE','TIMEOUT','IDENTITY','CALENDAR','READ','UNKNOWN')) { $safe.outcome = $record.outcome }
        $stages = @('LAUNCH','RELAUNCH','NAVIGATION','IDENTITY','CALENDAR')
        if ($record.phase -is [string] -and ($record.phase -ceq 'START' -or $record.phase -cin $stages)) { $safe.phase = $record.phase }
        $durations = [ordered]@{}
        foreach ($stage in @('elapsedMs') + $stages) {
          $duration = if ($stage -eq 'elapsedMs') { $record.elapsedMs } else { $record.times.$stage }
          if (($duration -is [int] -or $duration -is [long]) -and $duration -ge 0 -and $duration -le 180000) {
            if ($stage -eq 'elapsedMs') { $safe.elapsedMs = $duration } else { $durations[$stage] = $duration }
          }
        }
        if ($durations.Count) { $safe.times = $durations }
      }
      if ([string]$record.runtimeVersion -cmatch '^[a-f0-9]{40}$') { $safe.runtimeVersion = [string]$record.runtimeVersion }
      if ([string]$record.drainNonce -cmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$' -and $record.drained -is [bool]) {
        $safe.drainNonce = [string]$record.drainNonce; $safe.drained = [bool]$record.drained
      }
      if ($record.metrics) {
        $metrics = [ordered]@{}
        foreach ($key in @('model', 'framework', 'frameworkRole', 'reasoningEffort', 'modelCalls', 'sourceElapsedMs', 'fixedInspectionModelCalls', 'replayModelCalls', 'browserActions', 'browserStartedAt', 'firstBrowserStartupMs', 'firstOpenStartedAt', 'firstOpenCompletedAt', 'firstOpenElapsedMs', 'providerRequestsObserved', 'responseBytesObserved')) {
          $value = $record.metrics.$key
          if ($key -in @('browserStartedAt', 'firstOpenStartedAt', 'firstOpenCompletedAt')) {
            if ($value -is [DateTimeOffset]) { $value = $value.ToUniversalTime().ToString('o') }
            elseif ($value -is [DateTime] -and $value.Kind -ne [DateTimeKind]::Unspecified) { $value = $value.ToUniversalTime().ToString('o') }
          }
          if ($null -ne $value -and ([string]$value) -match '^[A-Za-z0-9_.:+-]{1,120}$') { $metrics[$key] = $value }
        }
        if ($record.metrics.tokenUsage) {
          $tokens = [ordered]@{}
          foreach ($property in $record.metrics.tokenUsage.PSObject.Properties) {
            if ($property.Name -match '^[a-zA-Z_]{1,40}$' -and ([string]$property.Value) -match '^\d{1,15}$') { $tokens[$property.Name] = $property.Value }
          }
          $metrics.tokenUsage = $tokens
        }
        if ($record.metrics.replayDurationsMs -is [array] -and $record.metrics.replayDurationsMs.Count -le 32) {
          $durations = @($record.metrics.replayDurationsMs | Where-Object { ([string]$_) -match '^\d{1,6}$' -and [int]$_ -le 180000 })
          if ($durations.Count -eq $record.metrics.replayDurationsMs.Count) { $metrics.replayDurationsMs = $durations }
        }
        if ($record.metrics.metricsFinal -is [bool]) { $metrics.metricsFinal = $record.metrics.metricsFinal }
        if ($record.metrics.sourceResumed -is [bool]) { $metrics.sourceResumed = $record.metrics.sourceResumed }
        if ($record.metrics.sourceUsageRecordedLowerBound -is [bool]) { $metrics.sourceUsageRecordedLowerBound = $record.metrics.sourceUsageRecordedLowerBound }
        $trace = ConvertTo-SafeDiscoveryToolTrace -Trace $record.metrics.genericToolTrace
        if ($trace) { $metrics.genericToolTrace = $trace }
        $genericUsage = ConvertTo-SafeGenericFallbackUsage -Worker $record.metrics.genericFallback.worker
        if ($genericUsage) { $metrics.genericFallback = $genericUsage }
        if ($record.metrics.cleanupWarning -in @('TEMP_DIRECTORY_RETAINED_WITHOUT_AUTH', 'TEMP_CREDENTIAL_CLEANUP_FAILED', 'POST_ACTIVATION_CLEANUP_PENDING')) {
          $metrics.cleanupWarning = $record.metrics.cleanupWarning
        }
        $safe.metrics = $metrics
      }
      $line = $safe | ConvertTo-Json -Compress -Depth 6
    } catch { $line = '{"event":"supervisor_diagnostic_redacted"}' }
  return $line
}

try {
  $runtime = Get-CourseDiscoveryRuntimeConfig -Workspace $WorkspacePath -Configuration $ConfigPath -Node $NodePath
  if ($ValidateOnly) {
    [pscustomobject]@{ valid = $true; workspace = $runtime.WorkspacePath; config = $runtime.ConfigPath; node = $runtime.NodePath;
      runtimeVersion = $runtime.RuntimeVersion; credentialsPrinted = $false } | ConvertTo-Json -Compress
    exit 0
  }
  # Credentials are inherited only by the supervisor process. The existing
  # worker strips them before starting the model subprocess.
  $startupPhase='LOAD_ENVIRONMENT'
  foreach ($property in $runtime.Environment.PSObject.Properties) {
    [Environment]::SetEnvironmentVariable($property.Name, [string]$property.Value, 'Process')
  }
  [Environment]::SetEnvironmentVariable('COURSE_DISCOVERY_RUNTIME_SHA', $runtime.RuntimeVersion, 'Process')
  [Environment]::SetEnvironmentVariable('COURSE_DISCOVERY_DRAIN_PATH',
    (Join-Path ([IO.Path]::GetDirectoryName($runtime.ConfigPath)) 'drain-request.json'), 'Process')
  Set-Location -LiteralPath $runtime.WorkspacePath
  $startupPhase='PREPARE_LOG_DIRECTORY'
  if (-not $LogDirectory) { $LogDirectory = Join-Path ([IO.Path]::GetDirectoryName($runtime.ConfigPath)) 'logs' }
  $logs = [IO.Path]::GetFullPath($LogDirectory)
  if ($logs.StartsWith($runtime.WorkspacePath + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'LOGS_MUST_BE_EXTERNAL' }
  $null = New-Item -Path $logs -ItemType Directory -Force
  $supervisorResult = @{ ExitCode = 1 }
  $startupPhase='RUN_SUPERVISOR'
  & {
    # Windows PowerShell turns native stderr into ErrorRecords. Continue only
    # inside the child invocation so a Node warning cannot stop supervision.
    $ErrorActionPreference = 'Continue'
    $PSNativeCommandUseErrorActionPreference = $false
    & $runtime.NodePath (Join-Path $runtime.WorkspacePath 'scripts\automation\course-discovery-supervisor.mjs') 2>&1
    $supervisorResult.ExitCode = $LASTEXITCODE
  } | ForEach-Object {
    # Keep file/path/logger failures terminating in both PowerShell versions.
    $ErrorActionPreference = 'Stop'
    $startupPhase='WRITE_SUPERVISOR_LOG'
    $line = ConvertTo-SafeDiscoveryLogLine -Line ([string]$_)
    $log = Join-Path $logs ((Get-Date).ToUniversalTime().ToString('yyyy-MM-dd') + '.jsonl')
    if (-not (Test-Path -LiteralPath $log) -or (Get-Item -LiteralPath $log).Length -lt 8388608) {
      # Windows PowerShell Add-Content can collide with a heartbeat reader.
      # Share with readers and retry brief sharing conflicts only on open,
      # before any bytes can be written. A persistent failure remains fatal.
      for ($attempt = 0; ; $attempt++) {
        try {
          $stream = [IO.File]::Open($log, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::Read)
          break
        } catch [IO.IOException] {
          if ($attempt -ge 5 -or ($_.Exception.GetBaseException().HResult -band 65535) -notin @(32,33)) { throw }
          Start-Sleep -Milliseconds (50 * ($attempt + 1))
        }
      }
      try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($line + [Environment]::NewLine)
        $stream.Write($bytes, 0, $bytes.Length)
      } finally { $stream.Dispose() }
    }
  }
  if($supervisorResult.ExitCode -ne 0){Write-CourseDiscoveryStartupFailure 'SUPERVISOR_EXIT' 'SUPERVISOR_EXITED_NONZERO' $supervisorResult.ExitCode}
  exit $supervisorResult.ExitCode
} catch {
  # Do not echo exception messages: JSON/parser/path errors can contain secrets.
  [Console]::Error.WriteLine('COURSE_DISCOVERY_RUNTIME_START_FAILED')
  Write-CourseDiscoveryStartupFailure $startupPhase $_.Exception.Message
  exit 1
}
