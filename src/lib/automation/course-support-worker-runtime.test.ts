// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, ftruncateSync, linkSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  courseSupportWorkerNpmCommand,
  courseSupportWorkerProductionCommand,
  courseSupportWorkerRuntimeEnvironment,
  establishCourseSupportWorkerBinding,
  inspectCourseSupportWorkerRuntime,
  inspectCourseSupportWorkerVercel,
  isPrivateWorkerPath,
  prepareCourseSupportWorkerRuntime,
  readWorkerProductionArguments,
  runCourseSupportWorkerProduction,
  resolveCourseSupportWorkerRuntime
} from "../../../scripts/automation/course-support-worker-runtime.mjs";
import { seedLockedNpmCache } from "../../../scripts/automation/course-support-package-cache.mjs";

const fixtures: string[] = [];
const productionKeys = ["DATABASE_URL", "DATABASE_URL_UNPOOLED", "RESEND_API_KEY", "AUTOMATION_API_KEY", "VERCEL_TOKEN", "GOOGLE_PLACES_API_KEY", "CLERK_SECRET_KEY", "EMAIL_ACTION_SECRET"];
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("private worker binding bootstrap", () => {
  it("compares only case-sensitive parsed project and organization IDs and preserves matching bytes", () => {
    const { checkout, selectedCheckout, options, dependencies } = fixture();
    const childPath = join(checkout, ".vercel/project.json"), parentPath = join(selectedCheckout, ".vercel/project.json");
    const parentBytes = Buffer.from('{"projectId":"private-project","orgId":"private-team","projectName":"parent-name"}\n');
    const childBytes = Buffer.from('{\r\n  "orgId": "private-team",\r\n  "projectName": "different-optional-name",\r\n  "projectId": "private-project"\r\n}');
    writeFileSync(parentPath, parentBytes); writeFileSync(childPath, childBytes);
    const receipt = establishCourseSupportWorkerBinding(options, dependencies);
    expect(receipt).toMatchObject({ mode: "establish_binding", outcome: "binding_ready", bindingAction: "preserved", exitCode: 0 });
    expect(readFileSync(childPath)).toEqual(childBytes); expect(readFileSync(parentPath)).toEqual(parentBytes);
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
    const serialized = JSON.stringify(receipt);
    for (const secret of ["private-project", "private-team", "parent-name", "different-optional-name", options.environment.CODEX_THREAD_ID, checkout, selectedCheckout]) expect(serialized).not.toContain(secret);
    const calls = dependencies.runCommand.mock.calls as unknown as [string, string[], { env: Record<string, string> }][];
    expect(calls.every(([command, args]) => command === "git" || args.includes("--version"))).toBe(true);
    for (const [, , settings] of calls) for (const key of productionKeys) expect(settings.env[key]).toBeUndefined();
  });

  it("exclusively establishes a missing binding in the child's ignored directory and never changes the parent", () => {
    const { checkout, selectedCheckout, options, dependencies } = fixture();
    const childPath = join(checkout, ".vercel/project.json"), parentPath = join(selectedCheckout, ".vercel/project.json");
    const parentBytes = readFileSync(parentPath);
    unlinkSync(childPath); rmdirSync(join(checkout, ".vercel"));
    const receipt = establishCourseSupportWorkerBinding(options, dependencies);
    expect(receipt).toMatchObject({ outcome: "binding_ready", bindingAction: "created", exitCode: 0, guards: { bindingMatches: false, childBindingIgnored: true } });
    expect(readFileSync(childPath)).toEqual(parentBytes); expect(readFileSync(parentPath)).toEqual(parentBytes);
    expect(inspectCourseSupportWorkerRuntime(options, dependencies).prepareEligible).toBe(true);
    expect(establishCourseSupportWorkerBinding(options, dependencies).bindingAction).toBe("preserved");
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("ci") || args.includes("exec"))).toBe(false);
  });

  it.each([
    ["project", '{"projectId":"PRIVATE-project","orgId":"private-team"}', "binding_mismatch"],
    ["organization", '{"projectId":"private-project","orgId":"PRIVATE-team"}', "binding_mismatch"],
    ["malformed JSON", "{invalid-json", "binding_invalid"],
    ["missing ID", '{"projectId":"private-project"}', "binding_invalid"],
  ])("preserves an existing %s mismatch or invalid file rather than repairing it", (_label, body, outcome) => {
    const { checkout, selectedCheckout, options, dependencies } = fixture();
    const childPath = join(checkout, ".vercel/project.json"), parentPath = join(selectedCheckout, ".vercel/project.json");
    const parentBytes = readFileSync(parentPath), childBytes = Buffer.from(body);
    writeFileSync(childPath, childBytes);
    expect(establishCourseSupportWorkerBinding(options, dependencies)).toMatchObject({ outcome, exitCode: 2 });
    expect(readFileSync(childPath)).toEqual(childBytes); expect(readFileSync(parentPath)).toEqual(parentBytes);
  });

  it.each(["identity", "cwd", "branch", "base", "clean", "linked", "distinct", "repository", "ignored"])("preserves both bindings when the %s bootstrap guard fails", failure => {
    const { root, checkout, selectedCheckout, options, dependencies } = fixture();
    const childPath = join(checkout, ".vercel/project.json"), parentPath = join(selectedCheckout, ".vercel/project.json");
    const parentBytes = readFileSync(parentPath), childBytes = readFileSync(childPath);
    if (failure === "identity") delete options.environment.CODEX_THREAD_ID;
    if (failure === "cwd") options.cwd = selectedCheckout;
    if (failure === "linked") { unlinkSync(join(checkout, ".git")); mkdirSync(join(checkout, ".git")); }
    if (failure === "distinct") options.selectedCheckout = checkout;
    let commonReads = 0;
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => {
      const key = args.join(" ");
      if (command === "git" && failure === "branch" && key === "branch --show-current") return { status: 0, stdout: "main" };
      if (command === "git" && failure === "base" && key === "rev-parse origin/main") return { status: 0, stdout: "b".repeat(40) };
      if (command === "git" && failure === "clean" && key === "status --porcelain") return { status: 0, stdout: " M src/unowned-change.ts" };
      if (command === "git" && failure === "repository" && key === "rev-parse --git-common-dir" && ++commonReads === 2) return { status: 0, stdout: join(root, "other-repository") };
      if (command === "git" && failure === "ignored" && args.includes("check-ignore")) return { status: 1, stdout: "" };
      return original(command, args);
    });
    expect(establishCourseSupportWorkerBinding(options, dependencies)).toMatchObject({ outcome: "guard_rejected", exitCode: 2 });
    expect(readFileSync(childPath)).toEqual(childBytes); expect(readFileSync(parentPath)).toEqual(parentBytes);
  });

  it.each(["child", "parent"])("rejects a shared %s binding directory junction without changing its target", target => {
    const { root, checkout, selectedCheckout, options, dependencies } = fixture();
    const directory = join(target === "child" ? checkout : selectedCheckout, ".vercel");
    const shared = join(root, "shared-binding"); mkdirSync(shared);
    const bytes = readFileSync(join(directory, "project.json"));
    writeFileSync(join(shared, "project.json"), bytes);
    unlinkSync(join(directory, "project.json")); rmdirSync(directory);
    symlinkSync(shared, directory, process.platform === "win32" ? "junction" : "dir");
    expect(establishCourseSupportWorkerBinding(options, dependencies)).toMatchObject({ outcome: "guard_rejected", exitCode: 2 });
    expect(readFileSync(join(shared, "project.json"))).toEqual(bytes);
  });

  it("rejects a shared hard-linked binding file even when its IDs match", () => {
    const { checkout, selectedCheckout, options, dependencies } = fixture();
    const parentPath = join(selectedCheckout, ".vercel/project.json"), childPath = join(checkout, ".vercel/project.json");
    const bytes = readFileSync(parentPath);
    unlinkSync(childPath); linkSync(parentPath, childPath);
    expect(establishCourseSupportWorkerBinding(options, dependencies)).toMatchObject({ outcome: "guard_rejected", exitCode: 2 });
    expect(readFileSync(parentPath)).toEqual(bytes); expect(readFileSync(childPath)).toEqual(bytes);
  });

  it("never creates a child binding from an invalid parent binding", () => {
    const { checkout, selectedCheckout, options, dependencies } = fixture();
    const childPath = join(checkout, ".vercel/project.json"), parentPath = join(selectedCheckout, ".vercel/project.json");
    unlinkSync(childPath); writeFileSync(parentPath, "not-json");
    expect(establishCourseSupportWorkerBinding(options, dependencies)).toMatchObject({ outcome: "guard_rejected", exitCode: 2, guards: { parentBindingValid: false } });
    expect(existsSync(childPath)).toBe(false); expect(readFileSync(parentPath, "utf8")).toBe("not-json");
  });

  it("does not create an unignored missing child binding", () => {
    const { checkout, options, dependencies } = fixture();
    const childPath = join(checkout, ".vercel/project.json");
    unlinkSync(childPath); rmdirSync(join(checkout, ".vercel"));
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => command === "git" && args.includes("check-ignore") ? { status: 1, stdout: "" } : original(command, args));
    expect(establishCourseSupportWorkerBinding(options, dependencies)).toMatchObject({ outcome: "guard_rejected", exitCode: 2 });
    expect(existsSync(join(checkout, ".vercel"))).toBe(false);
  });

  it("recognizes the standalone CLI stage with a structured nonzero guard receipt and rejects combining preparation", () => {
    const { checkout, selectedCheckout, options } = fixture();
    const childPath = join(checkout, ".vercel/project.json"), parentPath = join(selectedCheckout, ".vercel/project.json");
    const childBytes = readFileSync(childPath), parentBytes = readFileSync(parentPath);
    const helper = resolve("scripts/automation/course-support-worker-runtime.mjs");
    const settings = { cwd: checkout, env: { ...options.environment, CODEX_THREAD_ID: "" }, encoding: "utf8" as const, windowsHide: true, timeout: 15_000 };
    const result = spawnSync(process.execPath, [helper, "--establish-binding", "--selected-checkout", selectedCheckout], settings);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "establish_binding", outcome: "guard_rejected", exitCode: 2, guards: { nativeIdentityPresent: false } });
    expect(result.stdout).not.toContain("private-project"); expect(result.stdout).not.toContain("private-team");
    const combined = spawnSync(process.execPath, [helper, "--establish-binding", "--prepare", "--selected-checkout", selectedCheckout], settings);
    expect(combined.status).toBe(2); expect(JSON.parse(combined.stdout)).toEqual({ outcome: "runtime_inspection_failed" });
    expect(readFileSync(childPath)).toEqual(childBytes); expect(readFileSync(parentPath)).toEqual(parentBytes);
  });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "course-worker-runtime-"));
  fixtures.push(root);
  const checkout = join(root, "worker");
  const selectedCheckout = join(root, "selected");
  for (const directory of [checkout, selectedCheckout]) {
    mkdirSync(join(directory, ".vercel"), { recursive: true });
    writeFileSync(join(directory, ".git"), "gitdir: ../repository/worktrees/worker");
    writeFileSync(join(directory, ".vercel", "project.json"), JSON.stringify({ projectId: "private-project", orgId: "private-team" }));
    writeVercelFixture(directory);
  }
  const runtime = { status: "available", source: "installed_node", nodePath: "C:\\Program Files\\nodejs\\node.exe", npmCliPath: "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js" };
  const environment: Record<string, string> = { CODEX_THREAD_ID: "private-native-identity", PATH: "roaming-shims", SystemRoot: "C:\\Windows", APPDATA: "private-appdata" };
  for (const key of productionKeys) environment[key] = `private-${key}`;
  const runCommand = vi.fn((command: string, args: string[], runOptions?: import("node:child_process").SpawnSyncOptions) => {
    void runOptions;
    if (command !== "git") {
      if (args[0]?.endsWith("vercel" + (process.platform === "win32" ? "\\" : "/") + "dist" + (process.platform === "win32" ? "\\" : "/") + "vc.js") && args.at(-1) === "--version") return { status: 0, stdout: "", stderr: "Vercel CLI 62.2.0\n" };
      if (args.at(-1) === "--version") return { status: 0, stdout: args.length === 1 ? "v22.22.2\n" : "10.9.7\n" };
      return { status: 0, stdout: "private-install-output" };
    }
    const key = args.join(" ");
    const outputs: Record<string, string> = {
      "branch --show-current": "automation/course-support-worker",
      "rev-parse HEAD": "a".repeat(40),
      "rev-parse origin/main": "a".repeat(40),
      "status --porcelain": "",
      "rev-parse --git-common-dir": join(root, "repository")
    };
    return { status: 0, stdout: outputs[key] ?? "" };
  });
  const dependencies = {
    runtime, runCommand,
    inspectClient: vi.fn(() => ({ status: "current" })),
    inspectBrowser: vi.fn(() => ({ moduleAvailable: true, executableAvailable: true, smoke: "not_run" })),
    browserSmoke: vi.fn(() => ({ status: "current" }))
  };
  return { root, checkout, selectedCheckout, options: { checkout, selectedCheckout, cwd: checkout, environment }, dependencies };
}

function boundOutdoorFixture(model = "gpt-6.3-astra") {
  const { checkout, selectedCheckout, options: initial, dependencies: deps } = fixture();
  const child = "aaaaaaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee";
  const suffix = "11111111-2222-7333-8444-555555555555";
  const assignmentRef = "course-assignment-" + suffix, branch = "automation/course-support-" + suffix;
  const dir = join(selectedCheckout, ".codex-artifacts", "course-dispatch-" + assignmentRef, "supervisor");
  mkdirSync(dir, { recursive: true });
  const boundSupervisor = join(dir, "supervisor.receipt.private.json");
  const prompt = "Original " + assignmentRef;
  const shared = { schemaVersion: 1, status: "DESKTOP_REQUESTED", executionMode: "DESKTOP",
    baseSha: "a".repeat(40), promptSha256: createHash("sha256").update(prompt).digest("hex") };
  const worker = { ...shared, mode:"OUTDOOR", assignmentRef, parentThreadId:"bbbbbbbb-bbbb-7ccc-8ddd-eeeeeeeeeeee",
    childThreadId:child, workerCheckout:checkout, selectedCheckout, workerBranch:branch };
  writeFileSync(boundSupervisor, JSON.stringify(worker));
  const launcher = join(dir, "launcher.receipt.private.json");
  writeFileSync(launcher, JSON.stringify({...shared, threadId:child, cwd:checkout, branch, model,
    authentication:"ChatGPT", historyMode:"legacy", approvalPolicy:"never", sandbox:{type:"dangerFullAccess"},
    activePermissionProfile:{id:":danger-full-access"}, approvalRequests:0}));
  writeFileSync(launcher + ".first-turn-started", "");
  writeFileSync(join(dir, "worker.prompt.private.md"), prompt);
  const options = {...initial, boundSupervisor, environment:{...initial.environment, CODEX_THREAD_ID:child}};
  const dependencies = {...deps, approvedCheckouts:[selectedCheckout]};
  const original = dependencies.runCommand.getMockImplementation()!;
  const git = {branch,ancestor:true};
  dependencies.runCommand.mockImplementation((command,args)=>{
    if (command==="git") {
      if(args.join(" ")==="branch --show-current") return {status:0,stdout:git.branch};
      if(args.join(" ")==="rev-parse origin/main") return {status:0,stdout:"b".repeat(40)};
      if(args[0]==="merge-base") return {status:git.ancestor?0:1,stdout:""};
    }
    return original(command,args);
  });
  const project = join(checkout,".vercel","project.json");
  unlinkSync(project);
  return {options,dependencies,dir,project,git,worker,launcher};
}

it.each(["gpt-6.3-astra", "gpt-6.1-sol"])("completes offline setup on the original %s Desktop receipt after main advances", model=>{
  const {options,dependencies,project}=boundOutdoorFixture(model);
  const binding=establishCourseSupportWorkerBinding(options,dependencies);
  expect(binding).toMatchObject({outcome:"binding_ready",bindingAction:"created",
    guards:{boundLaunchVerified:true,atLocalOriginMain:false,bindingMatches:false}});
  expect(existsSync(project)).toBe(true);
  expect(prepareCourseSupportWorkerRuntime(options,dependencies)).toMatchObject({outcome:"prepared",
    guards:{atLocalOriginMain:false,boundLaunchVerified:true,setupHeadUnchanged:true,setupBranchUnchanged:true}});
  expect(JSON.stringify(binding)).not.toContain(options.boundSupervisor);
  writeFileSync(project,JSON.stringify({projectId:"other",orgId:"private-team"}));
  expect(establishCourseSupportWorkerBinding(options,dependencies)).toMatchObject({outcome:"binding_mismatch"});
  expect(prepareCourseSupportWorkerRuntime(options,dependencies)).toMatchObject({outcome:"guard_rejected"});
});

it.each(["legacy","other child","other checkout","other branch","different base","simulator","diverged",
  "unknown model","missing marker","changed prompt","unbound","wrong path","shared receipt"])("refuses stale setup for %s",reason=>{
  const {options,dependencies,project,git,dir,worker,launcher}=boundOutdoorFixture(reason === "unknown model" ? "gpt-6-sol" : undefined);
  if(reason==="other child") options.environment.CODEX_THREAD_ID=worker.parentThreadId;
  if(reason==="other branch") git.branch="automation/course-support-other";
  if(reason==="other checkout") dependencies.approvedCheckouts=[];
  if(reason==="different base") worker.baseSha="c".repeat(40);
  if(reason==="simulator") worker.mode="SIMULATOR";
  if(reason==="diverged") git.ancestor=false;
  if(reason==="missing marker") unlinkSync(launcher+".first-turn-started");
  if(reason==="changed prompt") writeFileSync(join(dir,"worker.prompt.private.md"),"changed");
  if(reason==="unbound") worker.status="DESKTOP_READY";
  writeFileSync(options.boundSupervisor,JSON.stringify(worker));
  if(reason==="wrong path") options.boundSupervisor=launcher;
  if(reason==="shared receipt") linkSync(launcher,join(dir,"duplicate"));
  const input=reason==="legacy"?{...options,boundSupervisor:undefined}:options;
  expect(establishCourseSupportWorkerBinding(input,dependencies)).toMatchObject({outcome:"guard_rejected"});
  expect(existsSync(project)).toBe(false);
  writeFileSync(project,readFileSync(join(options.selectedCheckout,".vercel/project.json")));
  expect(prepareCourseSupportWorkerRuntime(input,dependencies)).toMatchObject({outcome:"guard_rejected",stages:[]});
});

function writeVercelFixture(checkout: string, version = "62.2.0") {
  const directory = join(checkout, "node_modules", "vercel");
  mkdirSync(join(directory, "dist"), { recursive: true });
  writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "vercel", version, bin: { vercel: "./dist/vc.js" } }));
  writeFileSync(join(directory, "dist", "vc.js"), "process.stdout.write('62.2.0\\n');");
  writeFileSync(join(directory, "dist", "index.js"), "fixture");
  writeFileSync(join(directory, "dist", "version.mjs"), "export const version = '62.2.0';");
}

describe("private Windows worker runtime", () => {
  it("seeds only locked content without overwriting an existing entry", () => {
    const { checkout, selectedCheckout } = fixture();
    const lockfile = join(checkout, "package-lock.json");
    const source = join(selectedCheckout, ".codex-artifacts", "npm-cache");
    const destination = join(checkout, ".codex-artifacts", "npm-cache");
    const cacheEntry = (body: string) => {
      const digest = createHash("sha512").update(body);
      const encoded = digest.digest();
      const hex = encoded.toString("hex");
      const bucket = join("_cacache", "content-v2", "sha512", hex.slice(0, 2), hex.slice(2, 4));
      mkdirSync(join(source, bucket), { recursive: true });
      const path = join(bucket, hex.slice(4));
      writeFileSync(join(source, path), body);
      return { path, integrity: `sha512-${encoded.toString("base64")}` };
    };
    const locked = cacheEntry("locked content");
    const unrelated = cacheEntry("unrelated content");
    writeFileSync(lockfile, JSON.stringify({ packages: { "node_modules/example": { integrity: locked.integrity } } }));
    expect(seedLockedNpmCache(lockfile, source, destination)).toBe(1);
    expect(readFileSync(join(destination, locked.path), "utf8")).toBe("locked content");
    expect(existsSync(join(destination, unrelated.path))).toBe(false);
    writeFileSync(join(destination, locked.path), "existing content");
    expect(seedLockedNpmCache(lockfile, source, destination)).toBe(0);
    expect(readFileSync(join(destination, locked.path), "utf8")).toBe("existing content");
    const shared = join(selectedCheckout, "shared-cache");
    mkdirSync(shared);
    const linkedDestination = join(checkout, "linked-cache");
    symlinkSync(shared, linkedDestination, "junction");
    expect(seedLockedNpmCache(lockfile, source, linkedDestination)).toBe(0);
    expect(readdirSync(shared)).toEqual([]);
  });

  it("recognizes the real locked installed CLI and its declared entry without executing it", () => {
    const checkout = process.cwd();
    const manifest = JSON.parse(readFileSync(join(checkout, "node_modules", "vercel", "package.json"), "utf8"));
    expect(manifest).toMatchObject({ name: "vercel", version: "62.2.0", bin: { vercel: "./dist/vc.js" } });
    expect(inspectCourseSupportWorkerVercel(checkout)).toEqual({ status: "current", version: "62.2.0" });
    const { dependencies } = fixture();
    expect(courseSupportWorkerProductionCommand(dependencies.runtime, "automation:course-dispatch", ["assignment"], checkout).args[0]).toBe(resolve(checkout, "node_modules", "vercel", manifest.bin.vercel));
  });

  it("bypasses roaming npm and removes conflicting Windows Path keys", () => {
    const installedNode = "C:\\Program Files\\nodejs\\node.exe";
    const installedNpm = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
    const runtime = resolveCourseSupportWorkerRuntime({ platform: "win32", execPath: "C:\\bundled\\node.exe", environment: {}, exists: (path: string) => [installedNode, installedNpm].includes(path) });
    expect(runtime).toMatchObject({ status: "available", nodePath: installedNode, npmCliPath: installedNpm });
    const environment = courseSupportWorkerRuntimeEnvironment(runtime, resolve("private-worker"), { Path: "roaming-shims", NPM_CONFIG_CACHE: "shared-cache", NPM_CONFIG_PREFIX: "roaming-prefix", API_KEY: "secret", VERCEL_CLI_USE_NATIVE_BINARY: "1", vercel_cli_use_native_binary: "1" });
    expect(environment.Path).toBeUndefined();
    expect(environment.NPM_CONFIG_CACHE).toBeUndefined();
    expect(environment.NPM_CONFIG_PREFIX).toBeUndefined();
    expect(environment.API_KEY).toBeUndefined();
    expect(environment.VERCEL_CLI_USE_NATIVE_BINARY).toBe("0");
    expect(environment.vercel_cli_use_native_binary).toBeUndefined();
    expect(environment.PATH).toBe("C:\\Program Files\\nodejs;roaming-shims");
    expect(environment.npm_config_cache).toBe(resolve("private-worker", ".codex-artifacts/npm-cache"));
    expect(environment.npm_config_prefix).toBe(resolve("private-worker", ".codex-artifacts/npm-prefix"));
    expect(courseSupportWorkerNpmCommand(runtime, ["ci"])).toEqual({ command: installedNode, args: [installedNpm, "ci"] });
  });

  it("never substitutes an arbitrary roaming npm CLI when the installed CLI is absent", () => {
    expect(resolveCourseSupportWorkerRuntime({ platform: "win32", exists: () => false })).toEqual({ status: "npm_cli_unavailable" });
  });

  it("default inspection does not prepare dependencies, launch a browser, or emit private metadata", () => {
    const { options, dependencies } = fixture();
    const receipt = inspectCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.prepareEligible).toBe(true);
    expect(receipt.browser.smoke).toBe("not_run");
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
    expect(dependencies.runCommand.mock.calls.filter(([command, args]) => command !== "git" && !args.includes("--version"))).toEqual([]);
    const calls = dependencies.runCommand.mock.calls as unknown as [string, string[], { env: Record<string, string> }][];
    for (const [command, , settings] of calls) {
      if (command === "git") expect(settings.env.GIT_OPTIONAL_LOCKS).toBe("0");
      for (const key of productionKeys) expect(settings.env[key]).toBeUndefined();
    }
    const serialized = JSON.stringify(receipt);
    for (const value of ["private-project", "private-team", "private-native-identity", "private-live-database", "private-key", options.checkout]) expect(serialized).not.toContain(value);
  });

  it.each(["main", "", "fix/another-task"])("rejects preparation on branch %s before any install", (branch) => {
    const { options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => command === "git" && args.join(" ") === "branch --show-current" ? { status: 0, stdout: branch } : original(command, args));
    expect(prepareCourseSupportWorkerRuntime(options, dependencies).outcome).toBe("guard_rejected");
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("ci"))).toBe(false);
  });

  it("rejects wrong cwd, stale source, and mismatching selected project before installing", () => {
    const first = fixture();
    expect(prepareCourseSupportWorkerRuntime({ ...first.options, cwd: first.selectedCheckout }, first.dependencies).outcome).toBe("guard_rejected");
    const second = fixture();
    const original = second.dependencies.runCommand.getMockImplementation()!;
    second.dependencies.runCommand.mockImplementation((command, args) => command === "git" && args.join(" ") === "rev-parse origin/main" ? { status: 0, stdout: "b".repeat(40) } : original(command, args));
    expect(prepareCourseSupportWorkerRuntime(second.options, second.dependencies).outcome).toBe("guard_rejected");
    const third = fixture();
    writeFileSync(join(third.selectedCheckout, ".vercel/project.json"), JSON.stringify({ projectId: "other-project", orgId: "private-team" }));
    expect(prepareCourseSupportWorkerRuntime(third.options, third.dependencies).outcome).toBe("guard_rejected");
  });

  it("rejects shared dependency junctions without importing their client or installing", () => {
    const { root, checkout, options, dependencies } = fixture();
    const shared = join(root, "shared-dependencies");
    mkdirSync(shared);
    unlinkSync(join(checkout, "node_modules", "vercel", "dist", "vc.js"));
    unlinkSync(join(checkout, "node_modules", "vercel", "dist", "index.js"));
    unlinkSync(join(checkout, "node_modules", "vercel", "dist", "version.mjs"));
    rmdirSync(join(checkout, "node_modules", "vercel", "dist"));
    unlinkSync(join(checkout, "node_modules", "vercel", "package.json"));
    rmdirSync(join(checkout, "node_modules", "vercel"));
    rmdirSync(join(checkout, "node_modules"));
    symlinkSync(shared, join(checkout, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    expect(isPrivateWorkerPath(checkout, join(checkout, "node_modules"))).toBe(false);
    expect(prepareCourseSupportWorkerRuntime(options, dependencies).outcome).toBe("guard_rejected");
    expect(dependencies.inspectClient).not.toHaveBeenCalled();
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("ci"))).toBe(false);
  });

  it("prepares only with direct npm CLI, private cache, generation-only URLs, and redacted stage timings", () => {
    const { checkout, options, dependencies } = fixture();
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe("prepared");
    const setup = dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("ci") || args.includes("prisma:generate"));
    expect(setup).toHaveLength(2);
    expect(setup.map(([, args]) => args.slice(1))).toEqual([["ci", "--prefer-offline", "--no-audit", "--no-fund", "--prefix", checkout], ["run", "prisma:generate", "--prefix", checkout]]);
    for (const [command, args, settings] of setup as unknown as [string, string[], { cwd: string; env: Record<string, string> }][]) {
      expect(command).toBe(dependencies.runtime.nodePath);
      expect(args[0]).toBe(dependencies.runtime.npmCliPath);
      expect(settings.cwd).toBe(checkout);
      expect(settings.env.npm_config_cache).toBe(resolve(checkout, ".codex-artifacts/npm-cache"));
      expect(settings.env.DATABASE_URL).toContain("prisma-generate.invalid");
      expect(settings.env.DATABASE_URL_UNPOOLED).toContain("prisma-generate.invalid");
      for (const key of productionKeys.filter((key) => !key.startsWith("DATABASE_URL"))) expect(settings.env[key]).toBeUndefined();
      expect(settings.env.SystemRoot).toBe("C:\\Windows");
    }
    expect(receipt.stages.map(stage => stage.stage)).toEqual(["dependencies", "vercel_cli", "generated_client"]);
    expect(receipt.stages[1]).toMatchObject({ exitCode: 0, versionVerified: true });
    expect(dependencies.browserSmoke).toHaveBeenCalledOnce();
    expect(JSON.stringify(receipt)).not.toContain("private-install-output");
  });

  it("stops on installation failure without generation or browser execution", () => {
    const { options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => args.includes("ci") ? { status: 1, stdout: "private-token" } : original(command, args));
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe("setup_failed");
    expect(receipt.stages).toHaveLength(1);
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("prisma:generate"))).toBe(false);
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
    expect(JSON.stringify(receipt)).not.toContain("private-token");
  });

  it.each(["node", "npm"])("recovers one lost %s version observation after successful generation without repeating setup", (probe) => {
    const { options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    let generated = false, lost = false;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (args.includes("prisma:generate")) generated = true;
      if (generated && !lost && args.at(-1) === "--version" && (probe === "node" ? args.length === 1 : args[0] === dependencies.runtime.npmCliPath)) {
        lost = true;
        return { status: null, stdout: "", errorCode: "ETIMEDOUT", stderr: "private-spawn-diagnostic" };
      }
      return original(command, args);
    });
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe("prepared");
    expect(receipt.stages.map(stage => stage.stage)).toEqual(["dependencies", "vercel_cli", "generated_client"]);
    expect(dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("ci"))).toHaveLength(1);
    expect(dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("prisma:generate"))).toHaveLength(1);
    expect(dependencies.browserSmoke).toHaveBeenCalledOnce();
    expect(receipt.runtime.probeRecoveryCount).toBe(1);
    expect(receipt.runtime.probeRecoveries).toEqual([{ probe, failure: "timed_out" }]);
    const calls = dependencies.runCommand.mock.calls as unknown as [string, string[], { timeout: number }][];
    const versions = calls.filter(([, args]) => args.at(-1) === "--version" &&
      (probe === "node" ? args.length === 1 : args[0] === dependencies.runtime.npmCliPath));
    // A later independent readiness check starts with the normal budget.
    expect(versions.slice(-3).map(([, , options]) => options.timeout)).toEqual([10000, 45000, 10000]);
    expect(JSON.stringify(receipt)).not.toContain("private-spawn-diagnostic");
  });

  it.each([null, 0])("re-reads one empty version observation with exit %s without inventing a timeout", status => {
    const { options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    let reads = 0;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (args.length === 1 && args[0] === "--version" && ++reads === 1) return { status, stdout: "" };
      return original(command, args);
    });
    expect(inspectCourseSupportWorkerRuntime(options, dependencies)).toMatchObject({ prepareEligible: true,
      runtime: { nodeVersion: "v22.22.2", probes: { node: { status: "current", attempts: 2 } },
        probeRecoveries: [{ probe: "node", failure: "missing_observation" }] } });
    expect(reads).toBe(2);
  });

  it("bounds lost version probes and reports readiness failure separately from authority drift", () => {
    const { options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    let installed = false, failedReads = 0;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (args.includes("ci")) installed = true;
      if (installed && args.length === 1 && args[0] === "--version") {
        failedReads++;
        return { status: null, stdout: "", errorCode: "ETIMEDOUT", stderr: "private-error" };
      }
      return original(command, args);
    });
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt).toMatchObject({ outcome: "readiness_failed", prepareEligible: false,
      runtime: { probes: { node: { status: "timed_out", attempts: 2 } } } });
    expect(Object.values(receipt.guards).every(Boolean)).toBe(true);
    expect(failedReads).toBe(2);
    expect(receipt.stages).toHaveLength(1);
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
    expect(JSON.stringify(receipt)).not.toContain("private-error");
  });

  it.each([
    ["EACCES", null, "", "permission_denied"],
    ["EPERM", null, "", "permission_denied"],
    ["ENOENT", null, "", "unavailable"],
    [undefined, 1, "private-error", "exit_failed"],
    [undefined, 0, "private-malformed-version", "invalid_version"],
  ])("never retries a permanent runtime probe failure %s/%s", (errorCode, status, stdout, expected) => {
    const { options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    let probes = 0;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (args.length === 1 && args[0] === "--version") { probes++; return { status, stdout, errorCode }; }
      return original(command, args);
    });
    const receipt = inspectCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt).toMatchObject({ prepareEligible: false, runtime: { probes: { node: { status: expected, attempts: 1 } } } });
    expect(probes).toBe(1);
    expect(JSON.stringify(receipt)).not.toContain("private-error");
    expect(JSON.stringify(receipt)).not.toContain("private-malformed-version");
  });

  it.each(["dependencies", "browser"])("keeps the validated setup head when another worktree fetches during %s", (stage) => {
    const { options, dependencies } = fixture();
    let advanced = false;
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (stage === "dependencies" && args.includes("ci")) advanced = true;
      if (advanced && command === "git" && args.join(" ") === "rev-parse origin/main") return { status: 0, stdout: "b".repeat(40) };
      return original(command, args);
    });
    if (stage === "browser") dependencies.browserSmoke.mockImplementation(() => { advanced = true; return { status: "current" }; });
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt).toMatchObject({ outcome: "prepared", guards: { atLocalOriginMain: false, setupHeadUnchanged: true, setupBranchUnchanged: true } });
    // A new setup invocation still requires the current base; authority is
    // private to the already validated preparation, never a CLI bypass.
    expect(prepareCourseSupportWorkerRuntime(options, dependencies).outcome).toBe("guard_rejected");
  });

  it.each(["HEAD", "branch"])("rejects a different otherwise-valid worker %s during installation", (drift) => {
    const { options, dependencies } = fixture();
    let installed = false;
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (args.includes("ci")) installed = true;
      if (installed && command === "git" && args.join(" ") === (drift === "HEAD" ? "rev-parse HEAD" : "branch --show-current")) {
        return { status: 0, stdout: drift === "HEAD" ? "b".repeat(40) : "automation/course-support-another-worker" };
      }
      return original(command, args);
    });
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe("guard_changed");
    expect(receipt.stages).toHaveLength(1);
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
  });

  it.each(["branch", "binding", "native_identity", "version"])("stops on %s drift after npm ci, before generation or browser execution", (drift) => {
    const { checkout, options, dependencies } = fixture();
    let installed = false;
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (args.includes("ci")) {
        installed = true;
        if (drift === "binding") writeFileSync(join(checkout, ".vercel/project.json"), JSON.stringify({ projectId: "changed-project", orgId: "private-team" }));
        if (drift === "native_identity") delete options.environment.CODEX_THREAD_ID;
      }
      if (installed && drift === "branch" && command === "git" && args.join(" ") === "branch --show-current") return { status: 0, stdout: "main" };
      if (installed && drift === "version" && args.includes("--version")) return { status: 1, stdout: "private-runtime-error" };
      return original(command, args);
    });
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe(drift === "version" ? "readiness_failed" : "guard_changed");
    expect(receipt.prepareEligible).toBe(false);
    expect(receipt.stages).toHaveLength(1);
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("prisma:generate"))).toBe(false);
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
  });

  it("does not return prepared when checkout authority changes during the browser smoke", () => {
    const { checkout, options, dependencies } = fixture();
    dependencies.browserSmoke.mockImplementation(() => {
      writeFileSync(join(checkout, ".vercel/project.json"), JSON.stringify({ projectId: "changed-project", orgId: "private-team" }));
      return { status: "current" };
    });
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe("guard_changed");
    expect(receipt.prepareEligible).toBe(false);
  });

  it("uses the exact private installed CLI without npm exec or a PATH lookup", () => {
    const { checkout, dependencies } = fixture();
    const runtime = dependencies.runtime;
    const exactArgs = ["assignment", "--assignment-ref", "private value&unchanged"];
    expect(courseSupportWorkerProductionCommand(runtime, "automation:course-dispatch", exactArgs, checkout)).toEqual({
      command: runtime.nodePath,
      args: [join(checkout, "node_modules", "vercel", "dist", "vc.js"), "env", "run", "-e", "production", "--", runtime.nodePath, runtime.npmCliPath, "run", "automation:course-dispatch", "--", ...exactArgs]
    });
    expect(() => courseSupportWorkerProductionCommand(runtime, "seed:foreup", [])).toThrow("INVALID_WORKER_PRODUCTION_COMMAND");
    expect(() => courseSupportWorkerProductionCommand(runtime, "automation:course-support", ["bad\0argument"])).toThrow("INVALID_WORKER_PRODUCTION_COMMAND");
  });

  it("requires the exact selected checkout and strict script/separator on the production CLI", () => {
    const parsed = readWorkerProductionArguments(["--selected-checkout", "private selected path", "--script", "automation:course-support", "--", "claim", "--max-courses", "1"]);
    expect(parsed).toEqual({ selectedCheckout: "private selected path", script: "automation:course-support", args: ["claim", "--max-courses", "1"], captureOutput: true });
    expect(readWorkerProductionArguments(["--selected-checkout", "private selected path", "--script", "automation:simulator-support", "--", "claim", "--assignment-ref", "private-assignment"]))
      .toEqual({ selectedCheckout: "private selected path", script: "automation:simulator-support", args: ["claim", "--assignment-ref", "private-assignment"], captureOutput: true });
    for (const invalid of [
      ["--script", "automation:course-support", "--", "claim"],
      ["--selected-checkout", "path", "--script", "automation:course-support"],
      ["--selected-checkout", "path", "--script", "seed:foreup", "--"],
      ["--selected-checkout", "path", "--selected-checkout", "other", "--script", "automation:course-support", "--"]
    ]) expect(() => readWorkerProductionArguments(invalid)).toThrow();
  });

  it("permits later dirty descendant worker commands while preserving exact native identity and stripping product keys", () => {
    const { checkout, options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (command === "git" && args.join(" ") === "rev-parse HEAD") return { status: 0, stdout: "b".repeat(40) };
      if (command === "git" && args.join(" ") === "status --porcelain") return { status: 0, stdout: " M src/owned-change.ts" };
      return original(command, args);
    });
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:course-support", args: ["inspect-owned"] }, dependencies);
    expect(receipt).toEqual({ mode: "production", outcome: "completed", exitCode: 0 });
    const calls = dependencies.runCommand.mock.calls as unknown as [string, string[], { cwd: string; shell: boolean; stdio: string; env: Record<string, string> }][];
    const production = calls.find(([, args]) => args.includes("env") && args.includes("production"))!;
    expect(production[0]).toBe(dependencies.runtime.nodePath);
    expect(production[2]).toMatchObject({ cwd: checkout, shell: false, stdio: "inherit" });
    expect(production[2].env.CODEX_THREAD_ID).toBe(options.environment.CODEX_THREAD_ID);
    expect(production[2].env.PATH.startsWith("C:\\Program Files\\nodejs;")).toBe(true);
    for (const key of productionKeys) expect(production[2].env[key]).toBeUndefined();
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
  });

  it("retains the complete original inspection payload when its console display is truncated", () => {
    const { checkout, options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    const payload = { acquired: true, value: { revision: 4, researchGuide: { evidence: "private-result-".repeat(2000) } } };
    const raw = `npm command banner\n${JSON.stringify(payload)}\n`;
    dependencies.runCommand.mockImplementation((command, args) => args.includes("env")
      ? { status: 0, stdout: raw, stderr: "private-runtime-diagnostic" } : original(command, args));
    const stdout: string[] = [], stderr: string[] = [];
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:simulator-support", args: ["inspect"], captureOutput: true },
      { ...dependencies, emitStdout: (value: string) => stdout.push(value), emitStderr: (value: string) => stderr.push(value) });
    expect(receipt).toMatchObject({ outcome: "completed", exitCode: 0, retainedOutput: { payloadAvailable: true } });
    expect(isPrivateWorkerPath(checkout, receipt.retainedOutput!.payloadPath!)).toBe(true);
    expect(JSON.parse(readFileSync(receipt.retainedOutput!.payloadPath!, "utf8"))).toEqual(payload);
    expect(readFileSync(receipt.retainedOutput!.stdoutPath, "utf8")).toBe(raw);
    expect(readFileSync(receipt.retainedOutput!.stderrPath, "utf8")).toBe("private-runtime-diagnostic");
    expect(stdout.join("")).toBe(raw);
    expect(() => JSON.parse(stdout.join("").slice(0, 1000))).toThrow();
    expect(stderr.join("")).not.toMatch(/private-result|private-runtime-diagnostic/u);
    expect(JSON.parse(stderr.join("").trim()).workerProductionOutput.payloadAvailable).toBe(true);
    expect(dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("env"))).toHaveLength(1);
  });
  it("captures actual child file-descriptor output and a pretty JSON result without another execution", () => {
    const { options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    const payload = { acquired: true, value: { note: "unicode ✓", rows: "private-data-".repeat(3000), nested: Array.from({ length: 100 }, (_, index) => ({ index })) } };
    const raw = `{"progress":"starting"}\nnpm banner\n\uFEFF${JSON.stringify(payload, null, 2)}\n`;
    const emitter = join(options.checkout, "emit-output.cjs");
    writeFileSync(emitter, `process.stdout.write(${JSON.stringify(raw)});process.stderr.write('private-child-stderr')`);
    dependencies.runCommand.mockImplementation((command, args, runOptions) => {
      if (!args.includes("env")) return original(command, args);
      return spawnSync(process.execPath, [emitter],
        { ...runOptions, encoding: "utf8" });
    });
    const emitted: string[] = [];
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:simulator-support", args: ["inspect"], captureOutput: true },
      { ...dependencies, emitStdout: (text: string) => emitted.push(text), emitStderr: () => undefined });
    expect(receipt).toMatchObject({ outcome: "completed", retainedOutput: { payloadAvailable: true, stdoutBytes: Buffer.byteLength(raw) } });
    expect(emitted.join("")).toBe(raw);
    expect(JSON.parse(readFileSync(receipt.retainedOutput!.payloadPath!, "utf8"))).toEqual(payload);
    expect(readFileSync(receipt.retainedOutput!.stderrPath, "utf8")).toBe("private-child-stderr");
    const index = JSON.parse(readFileSync(receipt.retainedOutput!.receiptPath, "utf8"));
    expect(index).toMatchObject({ script: "automation:simulator-support", nativeThreadId: options.environment.CODEX_THREAD_ID, commandExitCode: 0 });
    expect(index.argumentsSha256).toBe(createHash("sha256").update(JSON.stringify(["inspect"])).digest("hex"));
    expect(index.stdoutSha256).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("env"))).toHaveLength(1);
  });
  it.each(["file", "symlink"])("refuses a %s capture destination before production runs", kind => {
    const { root, checkout, options, dependencies } = fixture();
    const directory = join(checkout, ".codex-artifacts"); mkdirSync(directory, { recursive: true });
    const destination = join(directory, "production-output");
    if (kind === "file") writeFileSync(destination, "unrelated");
    else { const shared = join(root, "shared-output"); mkdirSync(shared); symlinkSync(shared, destination, "junction"); }
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:simulator-support", args: ["inspect"], captureOutput: true }, dependencies);
    expect(receipt).toMatchObject({ outcome: "guard_rejected", phase: "production_output", reason: "PRIVATE_OUTPUT_UNAVAILABLE" });
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("env"))).toBe(false);
  });
  it("retains failed-command evidence privately, emits no private text and never replays", () => {
    const { options, dependencies } = fixture(), original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => args.includes("env")
      ? { status: 2, stdout: "private-output", stderr: "private-error" } : original(command, args));
    const stdout: string[] = [], stderr: string[] = [];
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:simulator-support", args: ["inspect", "--token", "private-argument-token"], captureOutput: true },
      { ...dependencies, emitStdout: (text: string) => stdout.push(text), emitStderr: (text: string) => stderr.push(text) });
    expect(receipt).toMatchObject({ outcome: "command_failed", exitCode: 2, retainedOutput: { payloadAvailable: false, payloadPath: null, commandExitCode: 2 } });
    expect(readFileSync(receipt.retainedOutput!.stdoutPath, "utf8")).toBe("private-output");
    expect(readFileSync(receipt.retainedOutput!.stderrPath, "utf8")).toBe("private-error");
    expect(stdout).toEqual([]); expect(JSON.stringify(receipt) + stderr.join("")).not.toMatch(/private-output|private-error|private-argument-token/u);
    expect(dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("env"))).toHaveLength(1);
  });
  it("detects a shared output file after execution without writing private buffered output or replaying", () => {
    const { root, checkout, options, dependencies } = fixture(), original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (!args.includes("env")) return original(command, args);
      const directory = join(checkout, ".codex-artifacts/production-output");
      linkSync(join(directory, readdirSync(directory)[0], "stdout.log"), join(root, "shared-stream"));
      return { status: 0, stdout: "private-buffered-data", stderr: "" };
    });
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:simulator-support", args: ["inspect"], captureOutput: true },
      { ...dependencies, emitStdout: () => undefined, emitStderr: () => undefined });
    expect(receipt).toMatchObject({ outcome: "command_failed", phase: "production_output", reason: "PRIVATE_OUTPUT_REJECTED", commandExitCode: 0 });
    expect(readFileSync(join(root, "shared-stream"), "utf8")).toBe("");
    expect(dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("env"))).toHaveLength(1);
  });
  it("bounds output inspection after a completed command without killing or replaying it", () => {
    const { options, dependencies } = fixture(), original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args, runOptions) => {
      if (!args.includes("env")) return original(command, args);
      if (!Array.isArray(runOptions?.stdio) || typeof runOptions.stdio[1] !== "number") throw new Error("Captured descriptor missing.");
      ftruncateSync(runOptions.stdio[1], 32 * 1024 * 1024 + 1);
      return { status: 0, stdout: "", stderr: "" };
    });
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:simulator-support", args: ["inspect"], captureOutput: true },
      { ...dependencies, emitStdout: () => undefined, emitStderr: () => undefined });
    expect(receipt).toMatchObject({ outcome: "command_failed", phase: "production_output", reason: "OUTPUT_READ_LIMIT", commandExitCode: 0 });
    expect(dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("env"))).toHaveLength(1);
  });

  it.each(["binding", "identity", "checkout"])("blocks a production wrapper with wrong %s without any live execution", (failure) => {
    const { checkout, selectedCheckout, options, dependencies } = fixture();
    if (failure === "binding") writeFileSync(join(checkout, ".vercel/project.json"), JSON.stringify({ projectId: "wrong-project", orgId: "private-team" }));
    if (failure === "identity") delete options.environment.CODEX_THREAD_ID;
    if (failure === "checkout") options.cwd = selectedCheckout;
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:course-support", args: ["claim"] }, dependencies);
    expect(receipt.outcome).toBe("guard_rejected");
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("env"))).toBe(false);
  });

  it.each(["missing", "wrong_version", "invalid_manifest", "missing_entry", "missing_index", "missing_version", "shared_entry", "shared_manifest", "shared_index", "shared_version"])("blocks %s CLI readiness before any production execution", failure => {
    const { root, checkout, options, dependencies } = fixture();
    const directory = join(checkout, "node_modules", "vercel"), manifest = join(directory, "package.json"), entry = join(directory, "dist", "vc.js");
    if (failure === "missing") unlinkSync(manifest);
    if (failure === "wrong_version") writeVercelFixture(checkout, "62.2.1");
    if (failure === "invalid_manifest") writeFileSync(manifest, JSON.stringify({ name: "vercel", version: "62.2.0", bin: { vercel: "../../unowned.js" } }));
    if (failure === "missing_entry") unlinkSync(entry);
    if (failure === "missing_index") unlinkSync(join(directory, "dist", "index.js"));
    if (failure === "missing_version") unlinkSync(join(directory, "dist", "version.mjs"));
    if (failure.startsWith("shared_")) {
      const file = failure === "shared_entry" ? entry : failure === "shared_index" ? join(directory, "dist", "index.js") : failure === "shared_version" ? join(directory, "dist", "version.mjs") : manifest;
      linkSync(file, join(root, "shared-cli-file"));
    }
    const inspection = inspectCourseSupportWorkerRuntime(options, dependencies);
    expect(inspection.prepareEligible).toBe(true);
    expect(inspection.setupRequired).toBe(true);
    expect(inspection.vercel.status).not.toBe("current");
    expect(runCourseSupportWorkerProduction({ ...options, script: "automation:course-dispatch", args: ["assignment"] }, dependencies).outcome).toBe("guard_rejected");
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("env") || args.includes("exec"))).toBe(false);
    expect(() => courseSupportWorkerProductionCommand(dependencies.runtime, "automation:course-dispatch", [], checkout)).toThrow("WORKER_VERCEL_NOT_READY");
  });

  it("rejects a CLI directory junction even when its version is correct", () => {
    const { root, checkout } = fixture();
    const directory = join(checkout, "node_modules", "vercel");
    unlinkSync(join(directory, "dist", "vc.js"));
    unlinkSync(join(directory, "dist", "index.js")); unlinkSync(join(directory, "dist", "version.mjs"));
    rmdirSync(join(directory, "dist"));
    unlinkSync(join(directory, "package.json")); rmdirSync(directory);
    const shared = join(root, "shared-cli"); writeVercelFixture(shared);
    symlinkSync(join(shared, "node_modules", "vercel"), directory, process.platform === "win32" ? "junction" : "dir");
    expect(inspectCourseSupportWorkerVercel(checkout)).toEqual({ status: "shared_output_rejected" });
  });

  it("rejects a dist junction even when its target stays inside this checkout", () => {
    const { checkout } = fixture();
    const dist = join(checkout, "node_modules", "vercel", "dist"), target = join(checkout, "other-dist");
    mkdirSync(target); writeFileSync(join(target, "vc.js"), "fixture");
    unlinkSync(join(dist, "vc.js")); unlinkSync(join(dist, "index.js")); unlinkSync(join(dist, "version.mjs")); rmdirSync(dist);
    symlinkSync(target, dist, process.platform === "win32" ? "junction" : "dir");
    expect(inspectCourseSupportWorkerVercel(checkout)).toEqual({ status: "shared_output_rejected" });
  });

  it("stops immediately if CLI metadata changes during its successful version smoke", () => {
    const { checkout, options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => {
      const result = original(command, args);
      if (args[0] === join(checkout, "node_modules", "vercel", "dist", "vc.js")) writeVercelFixture(checkout, "62.2.1");
      return result;
    });
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe("guard_changed");
    expect(receipt.stages).toHaveLength(2);
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("prisma:generate"))).toBe(false);
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
  });

  it("keeps first-turn preparation strict while an older owned candidate gains only private CLI readiness", () => {
    const { checkout, options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => command === "git" && args.join(" ") === "rev-parse HEAD"
      ? { status: 0, stdout: "b".repeat(40) } : original(command, args));
    unlinkSync(join(checkout, "node_modules", "vercel", "package.json"));
    expect(prepareCourseSupportWorkerRuntime(options, dependencies).outcome).toBe("guard_rejected");
    expect(runCourseSupportWorkerProduction({ ...options, script: "automation:simulator-support", args: ["inspect"] }, dependencies).outcome).toBe("guard_rejected");
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("ci") || args.includes("env"))).toBe(false);
    writeVercelFixture(checkout);
    expect(runCourseSupportWorkerProduction({ ...options, script: "automation:simulator-support", args: ["inspect"] }, dependencies).outcome).toBe("completed");
    expect(options.environment.CODEX_THREAD_ID).toBe("private-native-identity");
  });

  it("retries a timed out CLI probe without a second installation", () => {
    const { checkout, options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    const cli = join(checkout,"node_modules","vercel","dist","vc.js");
    let probes = 0;
    dependencies.runCommand.mockImplementation((command,args) =>
      args[0] === cli && ++probes === 1 ? {status:null,errorCode:"ETIMEDOUT",stdout:""} : original(command,args));
    expect(prepareCourseSupportWorkerRuntime(options, dependencies).outcome).toBe("prepared");
    expect(probes).toBe(2);
    expect(dependencies.runCommand.mock.calls.filter(([,args])=>args.includes("ci"))).toHaveLength(1);
  });

  it("installs a missing CLI during credential-free setup and verifies it before generation", () => {
    const { checkout, options, dependencies } = fixture();
    unlinkSync(join(checkout, "node_modules", "vercel", "package.json"));
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => {
      if (args.includes("ci")) writeVercelFixture(checkout);
      return original(command, args);
    });
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe("prepared");
    const call = dependencies.runCommand.mock.calls.find(([, args]) => args[0] === join(checkout, "node_modules", "vercel", "dist", "vc.js"))!;
    expect(call[1]).toEqual([join(checkout, "node_modules", "vercel", "dist", "vc.js"), "--version"]);
    expect(call[2]).toMatchObject({ timeout: 10_000 });
    for (const key of productionKeys.filter(key => !key.startsWith("DATABASE_URL"))) expect(call[2].env[key]).toBeUndefined();
    expect(receipt.stages.map(stage => stage.stage)).toEqual(["dependencies", "vercel_cli", "generated_client"]);
  });

  it.each(["nonzero", "wrong_version", "malformed"])("stops on a %s CLI smoke before generation or browser launch", failure => {
    const { checkout, options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => args[0] === join(checkout, "node_modules", "vercel", "dist", "vc.js")
      ? { status: failure === "nonzero" ? 1 : 0, stdout: failure === "wrong_version" ? "62.2.1" : "private-invalid-output" } : original(command, args));
    const receipt = prepareCourseSupportWorkerRuntime(options, dependencies);
    expect(receipt.outcome).toBe("setup_failed");
    expect(receipt.stages).toHaveLength(2);
    expect(dependencies.runCommand.mock.calls.some(([, args]) => args.includes("prisma:generate"))).toBe(false);
    expect(dependencies.browserSmoke).not.toHaveBeenCalled();
    expect(JSON.stringify(receipt)).not.toContain("private-invalid-output");
  });

  it.each([1, null])("returns a closed failure receipt for exit %s without replay or private output", status => {
    const { options, dependencies } = fixture();
    const original = dependencies.runCommand.getMockImplementation()!;
    dependencies.runCommand.mockImplementation((command, args) => args.includes("env")
      ? { status, stdout: "private-live-database", stderr: "private-token", errorCode: "private-error", signal: "private-signal" } : original(command, args));
    const receipt = runCourseSupportWorkerProduction({ ...options, script: "automation:course-dispatch", args: ["assignment", "private-assignment"] }, dependencies);
    expect(receipt).toMatchObject({ mode: "production", outcome: "command_failed", exitCode: 1, phase: "production_wrapper", spawnError: "UNCLASSIFIED", signal: "UNCLASSIFIED" });
    expect(receipt.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(dependencies.runCommand.mock.calls.filter(([, args]) => args.includes("env"))).toHaveLength(1);
    for (const secret of ["private-live-database", "private-token", "private-error", "private-signal", "private-assignment"]) expect(JSON.stringify(receipt)).not.toContain(secret);
  });
});
