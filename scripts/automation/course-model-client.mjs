import { execFileSync } from "node:child_process";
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

export function resolveAstraClient({ execute = execFileSync, canonical = realpathSync, timeoutMs = 10_000,
  systemRoot = process.env.SystemRoot, programFiles = process.env.ProgramFiles } = {}) {
  try {
    const shell = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const deadline = Date.now() + Math.min(10_000, timeoutMs);
    const run = (path, args) => execute(path, args, { encoding: "utf8", windowsHide: true,
      timeout: Math.max(1, deadline - Date.now()), maxBuffer: 16_384 }).trim();
    const path = canonical(run(shell, ["-NoProfile", "-NonInteractive", "-Command", locate]));
    const relative = win32.relative(win32.join(programFiles, "WindowsApps"), path);
    if (!/^OpenAI\.Codex_\d+\.\d+\.\d+\.\d+_(?:x64|arm64)__2p2nqsd0c76g0\\app\\resources\\codex\.exe$/iu.test(relative)) throw new Error();
    const version = run(path, ["--version"]);
    if (!/^codex-cli 0\.(?:18\d|19\d|[2-9]\d\d)\.\d+(?:-alpha\.\d+(?:\.\d+)?)?$/u.test(version)) throw new Error();
    return { path, version };
  } catch {
    throw Object.assign(new Error("ASTRA_DESKTOP_CLIENT_REQUIRED"), { code: "ASTRA_DESKTOP_CLIENT_REQUIRED" });
  }
}
