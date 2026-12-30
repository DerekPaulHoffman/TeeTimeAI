import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { realpathSync } from "node:fs";
import { win32 } from "node:path";

// The older, repository-pinned client is still required for historical
// worker receipts and metadata. It can acknowledge Astra but cannot run it.
// Resolve model turns from the installed, signed package, never from PATH.
const locate = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
Import-Module (Join-Path $PSHOME 'Modules\Appx\Appx.psd1')
$app = @(Get-AppxPackage -Name OpenAI.Codex)
if ($app.Count -ne 1 -or $app[0].PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0' -or
    $app[0].Status -ne 'Ok' -or $app[0].SignatureKind -ne 'Store') { throw 'CODEX_PACKAGE_REQUIRED' }
$file = Join-Path $app[0].InstallLocation 'app\resources\codex.exe'
$sig = Get-AuthenticodeSignature -LiteralPath $file
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -cnotmatch '^CN="OpenAI OpCo, LLC", O="OpenAI OpCo, LLC",') {
  throw 'CODEX_SIGNATURE_REQUIRED'
}
$file
`;

function clientChecks({ canonical = realpathSync, timeoutMs = 10_000,
  systemRoot = process.env.SystemRoot, programFiles = process.env.ProgramFiles } = {}) {
  const shell = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const args = ["-NoProfile", "-NonInteractive", "-Command", locate];
  const deadline = Date.now() + Math.min(10_000, timeoutMs);
  const options = () => {
    const timeout = Math.floor(deadline - Date.now());
    if (!Number.isFinite(timeout) || timeout < 1) throw new Error();
    return { encoding: "utf8", windowsHide: true, timeout, maxBuffer: 16_384 };
  };
  const installedPath = output => {
    const path = canonical(output.trim());
    const relative = win32.relative(win32.join(programFiles, "WindowsApps"), path);
    if (!/^OpenAI\.Codex_\d+\.\d+\.\d+\.\d+_(?:x64|arm64)__2p2nqsd0c76g0\\app\\resources\\codex\.exe$/iu.test(relative)) throw new Error();
    return path;
  };
  const verified = (path, output) => {
    const version = output.trim();
    if (!/^codex-cli 0\.(?:18\d|19\d|[2-9]\d\d)\.\d+(?:-alpha\.\d+(?:\.\d+)?)?$/u.test(version)) throw new Error();
    return { path, version };
  };
  return { shell, args, options, installedPath, verified };
}

const clientRequired = () => Object.assign(new Error("ASTRA_DESKTOP_CLIENT_REQUIRED"), { code: "ASTRA_DESKTOP_CLIENT_REQUIRED" });
export function resolveAstraClient({ execute = execFileSync, ...settings } = {}) {
  try {
    const check = clientChecks(settings);
    const path = check.installedPath(execute(check.shell, check.args, check.options()));
    return check.verified(path, execute(path, ["--version"], check.options()));
  } catch {
    throw clientRequired();
  }
}

// The supervisor also drives live calendars. Waiting synchronously here
// can prevent their browser and lease callbacks from running for ten seconds.
const run = promisify(execFile);
const stdout = async (file, args, options) => (await run(file, args, options)).stdout;
export async function resolveAstraClientAsync({ execute = stdout, ...settings } = {}) {
  try {
    const check = clientChecks(settings);
    const path = check.installedPath(await execute(check.shell, check.args, check.options()));
    return check.verified(path, await execute(path, ["--version"], check.options()));
  } catch {
    throw clientRequired();
  }
}
