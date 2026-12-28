import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createReaderTemporary } from "../../src/lib/course-discovery/reader-temporary";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Keep the compiled launcher in memory between reads. Never reuse an executable
// from an earlier check or give the compiler the supervisor's credentials.
let compiled: Promise<Buffer> | undefined;

export function simulatorBrowserEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(?:systemroot|windir|temp|tmp|path|programfiles(?:\(x86\))?|userprofile|appdata|localappdata|comspec)$/i.test(k),
    ),
  ) as Record<string, string>;
}

export async function prepareSimulatorRecoveryChrome() {
  const env = simulatorBrowserEnv();
  const launcher = await prepareCalendarBrowser(env);
  if (!launcher.options.executablePath) {
    await launcher.cleanup();
    throw new Error("Isolated Chrome unavailable");
  }
  return { executablePath: launcher.options.executablePath, env, cleanup: launcher.cleanup };
}

async function compileLauncher(output: string, env: Record<string, string>) {
  if (!env.SystemRoot && !env.SYSTEMROOT) throw new Error("Windows directory unavailable");
  const compiler = join(env.SystemRoot ?? env.SYSTEMROOT, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const source = fileURLToPath(new URL("./SimulatorCalendarChrome.cs", import.meta.url));
  await promisify(execFile)(compiler, [
    "/nologo", "/noconfig", "/target:winexe", "/platform:x64", "/out:" + output, source,
  ], { env: { ...env, NODE_ENV: "production" }, windowsHide: true, timeout: 10_000 });
  return readFile(output);
}

export async function prepareCalendarBrowser(env: Record<string, string>) {
  if (process.platform !== "win32") {
    return { options: { channel: "chrome", headless: true }, cleanup: async () => {} };
  }
  const {directory,cleanup} = await createReaderTemporary("calendar");
  const executablePath = join(directory, "SimulatorCalendarChrome.exe");
  try {
    if (compiled) {
      await writeFile(executablePath, await compiled, { flag: "wx" });
    } else {
      compiled = compileLauncher(executablePath, env).catch(error => {
        compiled = undefined;
        throw error;
      });
      await compiled;
    }
    // A minimized Chrome can still show its second window. Require the
    // isolated desktop for every Windows check, including retries.
    return { options: { executablePath, headless: false }, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
