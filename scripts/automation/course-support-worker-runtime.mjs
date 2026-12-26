import { spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { seedLockedNpmCache } from "./course-support-package-cache.mjs";

import {
  approvedCourseSupportResponderCheckouts,
  inspectGeneratedPrismaClient,
  inspectPlaywrightChromiumRuntime,
  playwrightChromiumRuntimeSmokeTimeoutMs
} from "./course-support-preflight.mjs";

export const COURSE_SUPPORT_WORKER_MODEL = "gpt-6.3-astra";

// An already requested Desktop turn retains the original model in its receipt.
// This only verifies provenance for same-owner setup and recovery, never launch.
export function hasDesktopLaunchProvenance(launcher) {
  return launcher?.schemaVersion === 1 && launcher.status === "DESKTOP_REQUESTED" &&
    launcher.executionMode === "DESKTOP" && launcher.authentication === "ChatGPT" &&
    (launcher.model === COURSE_SUPPORT_WORKER_MODEL || launcher.model === "gpt-6.1-sol");
}

// Windows npm.cmd can redirect to the roaming global prefix. Invoke the actual
// CLI with a known Node executable, including when this module runs on bundled Node.
export function resolveCourseSupportWorkerRuntime({
  platform = process.platform,
  execPath = process.execPath,
  environment = process.env,
  exists = existsSync
} = {}) {
  if (platform !== "win32") return { status: "unsupported_platform" };
  const installed = win32.join(environment.ProgramFiles || "C:\\Program Files", "nodejs");
  const npmCliPath = win32.join(installed, "node_modules", "npm", "bin", "npm-cli.js");
  if (!exists(npmCliPath)) return { status: "npm_cli_unavailable" };
  const installedNode = win32.join(installed, "node.exe");
  const nodePath = [installedNode, execPath].find((candidate) => candidate && exists(candidate));
  return nodePath
    ? { status: "available", nodePath, npmCliPath, source: nodePath === installedNode ? "installed_node" : "current_node" }
    : { status: "node_unavailable" };
}

function setupEnvironment(environment) {
  // Windows PowerShell lifecycle guards require this nonsecret host marker.
  // Keep credential and arbitrary configuration propagation excluded.
  const allowed = ["OS", "SystemRoot", "ComSpec", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramFiles", "PATHEXT", "PATH", "CODEX_THREAD_ID"];
  const names = new Map(allowed.map((key) => [key.toLowerCase(), key]));
  const result = {};
  for (const [key, value] of Object.entries(environment)) {
    const name = names.get(key.toLowerCase());
    if (name && typeof value === "string") result[name] = value;
  }
  return result;
}

export function courseSupportWorkerRuntimeEnvironment(runtime, checkout, environment = process.env) {
  if (runtime.status !== "available") throw new Error("WORKER_RUNTIME_UNAVAILABLE");
  const result = setupEnvironment(environment);
  result.PATH = `${win32.dirname(runtime.nodePath)};${result.PATH || ""}`;
  result.npm_config_cache = resolve(checkout, ".codex-artifacts", "npm-cache");
  result.npm_config_prefix = resolve(checkout, ".codex-artifacts", "npm-prefix");
  // The declared CLI shim otherwise searches ancestor directories/user config
  // for a native executable outside this verified private JavaScript runtime.
  result.VERCEL_CLI_USE_NATIVE_BINARY = "0";
  return result;
}

export function courseSupportWorkerNpmCommand(runtime, args) {
  if (runtime.status !== "available") throw new Error("WORKER_RUNTIME_UNAVAILABLE");
  return { command: runtime.nodePath, args: [runtime.npmCliPath, ...args] };
}

export const courseSupportWorkerVercelPackage = "vercel@62.2.0";
const vercelVersion = courseSupportWorkerVercelPackage.slice("vercel@".length);
const productionScripts = new Set(["automation:course-support", "automation:course-dispatch", "automation:simulator-support", "deployment:wait"]);

export function inspectCourseSupportWorkerVercel(checkout) {
  const directory = resolve(checkout, "node_modules", "vercel");
  const dist = resolve(directory, "dist"), manifest = resolve(directory, "package.json"), entry = resolve(dist, "vc.js");
  const leaves = [manifest, entry, resolve(dist, "index.js"), resolve(dist, "version.mjs")];
  if (![directory, dist, ...leaves].every(path => isPrivateWorkerPath(checkout, path))) return { status: "shared_output_rejected" };
  try {
    for (const [path, isDirectory] of [[directory, true], [dist, true], ...leaves.map(path => [path, false])]) {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || (isDirectory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) return { status: "shared_output_rejected" };
    }
    const value = JSON.parse(readFileSync(manifest, "utf8"));
    if (value.name !== "vercel" || !["dist/vc.js", "./dist/vc.js"].includes(value.bin?.vercel)) return { status: "invalid" };
    if (value.version !== vercelVersion) return { status: "version_mismatch" };
    return { status: "current", version: vercelVersion };
  } catch (error) {
    return { status: error?.code === "ENOENT" ? "unavailable" : "invalid" };
  }
}

export function courseSupportWorkerProductionCommand(runtime, script, args = [], checkout = process.cwd()) {
  if (!productionScripts.has(script) || !Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) throw new Error("INVALID_WORKER_PRODUCTION_COMMAND");
  if (runtime.status !== "available") throw new Error("WORKER_RUNTIME_UNAVAILABLE");
  if (inspectCourseSupportWorkerVercel(checkout).status !== "current") throw new Error("WORKER_VERCEL_NOT_READY");
  return { command: runtime.nodePath, args: [
    resolve(checkout, "node_modules", "vercel", "dist", "vc.js"), "env", "run", "-e", "production", "--",
    runtime.nodePath, runtime.npmCliPath, "run", script, "--", ...args
  ] };
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8", windowsHide: true, shell: false,
    stdio: ["ignore", "pipe", "pipe"], timeout: 10_000, ...options
  });
  return { status: result.status, stdout: result.stdout || "", stderr: result.stderr || "",
    errorCode: result.error?.code, signal: result.signal };
}

function canonical(path) {
  try { return realpathSync(path); } catch { return resolve(path); }
}

function samePath(left, right) {
  const a = canonical(left);
  const b = canonical(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function isPrivateWorkerPath(checkout, candidate) {
  const root = canonical(checkout);
  const tail = relative(root, canonical(candidate));
  if (tail === ".." || tail.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(tail)) return false;
  try { return !lstatSync(candidate).isSymbolicLink(); } catch { return !existsSync(candidate); }
}

function parseBinding(bytes) {
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    return typeof value.projectId === "string" && value.projectId && typeof value.orgId === "string" && value.orgId
      ? { projectId: value.projectId, orgId: value.orgId } : null;
  } catch { return null; }
}

function readBinding(checkout) {
  try { return parseBinding(readFileSync(resolve(checkout, ".vercel", "project.json"))); }
  catch { return null; }
}

function privateBindingPath(checkout, allowMissing) {
  for (const [name, directory] of [[".vercel", true], [".vercel/project.json", false]]) {
    const path = resolve(checkout, name);
    if (!isPrivateWorkerPath(checkout, path)) return false;
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) return false;
    } catch (error) {
      if (!allowMissing || error?.code !== "ENOENT") return false;
    }
  }
  return true;
}

function inspectBrowserFiles(checkout) {
  try {
    const require = createRequire(resolve(checkout, "package.json"));
    const playwright = require("@playwright/test");
    return { moduleAvailable: true, executableAvailable: existsSync(playwright.chromium.executablePath()), smoke: "not_run" };
  } catch {
    return { moduleAvailable: false, executableAvailable: false, smoke: "not_run" };
  }
}

function runtimeVersionProbe(run, command, args, settings, pattern) {
  // Version queries are credential-free observations, never an install or a
  // protected product operation. Re-read only a lost/transient observation.
  // Retain closed diagnostics rather than arbitrary process output.
  let attempts = 0;
  let firstFailure;
  for (;;) {
    attempts++;
    // Several isolated workers can be installing dependencies at once. Give
    // only a timed-out version read more startup time, never replay setup.
    const result = run(command, args, {
      ...settings, timeout: firstFailure === "timed_out" ? 45_000 : 10_000,
    });
    const value = typeof result.stdout === "string" ? result.stdout.trim() : "";
    const status = result.errorCode === "EACCES" || result.errorCode === "EPERM" ? "permission_denied"
      : result.errorCode === "ENOENT" ? "unavailable"
      : result.errorCode === "ETIMEDOUT" ? "timed_out"
      : ["EAGAIN", "EBUSY", "EINTR"].includes(result.errorCode) ? "temporarily_unavailable"
      : result.errorCode ? "spawn_failed"
      : result.signal ? "interrupted"
      : result.status === 0 && pattern.test(value) ? "current"
      : (result.status === null || result.status === 0) && !value ? "missing_observation"
      : result.status !== 0 ? "exit_failed" : "invalid_version";
    if (attempts === 1 && ["timed_out", "temporarily_unavailable", "missing_observation"].includes(status)) { firstFailure = status; continue; }
    return { value: status === "current" ? value : null, status, attempts, ...(firstFailure ? { firstFailure } : {}) };
  }
}

// A Desktop message can arrive after another release. Only the exact original
// outdoor child may finish offline setup on its unchanged launch commit.
// Assignment and claim still have independent server-side ownership checks.
function matchesBoundLaunch(path, { checkout, selected, thread, branch, head, originMain, readGit, approved }) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  const suffix = branch?.slice("automation/course-support-".length);
  if (!isAbsolute(path) || !selected || !approved.some(root => samePath(selected, root)) ||
      !uuid.test(thread) || !uuid.test(suffix) || branch !== "automation/course-support-" + suffix ||
      !/^[a-f0-9]{40}$/.test(head) || !/^[a-f0-9]{40}$/.test(originMain)) return false;
  try {
    const dir = resolve(selected, ".codex-artifacts", "course-dispatch-course-assignment-" + suffix, "supervisor");
    if (resolve(path) !== resolve(dir, "supervisor.receipt.private.json") ||
        !isPrivateWorkerPath(selected, dir) || isPrivateWorkerPath(checkout, dir)) return false;
    function local(name, limit) {
      const file = resolve(dir, name);
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || !isPrivateWorkerPath(dir, file)) throw Error("INVALID_RECEIPT");
      return readFileSync(file);
    }
    const record = JSON.parse(local("supervisor.receipt.private.json", 32768).toString("utf8"));
    const launcher = JSON.parse(local("launcher.receipt.private.json", 65536).toString("utf8"));
    const marker = local("launcher.receipt.private.json.first-turn-started", 0);
    const prompt = local("worker.prompt.private.md", 262144);
    if (![record, launcher].every(r => r.schemaVersion === 1 && r.status === "DESKTOP_REQUESTED" &&
          r.executionMode === "DESKTOP" && r.baseSha === head) ||
        record.mode !== "OUTDOOR" || record.assignmentRef !== "course-assignment-" + suffix ||
        !uuid.test(record.parentThreadId) || record.parentThreadId === thread ||
        record.childThreadId !== thread || launcher.threadId !== thread ||
        record.workerBranch !== branch || launcher.branch !== branch ||
        ![record.workerCheckout, launcher.cwd].every(p => isAbsolute(p) && samePath(p, checkout)) ||
        !isAbsolute(record.selectedCheckout) || !samePath(record.selectedCheckout, selected) ||
        !hasDesktopLaunchProvenance(launcher) || launcher.historyMode !== "legacy" ||
        launcher.approvalPolicy !== "never" || launcher.sandbox?.type !== "dangerFullAccess" ||
        launcher.activePermissionProfile?.id !== ":danger-full-access" || launcher.approvalRequests !== 0 ||
        marker.length !== 0 || launcher.promptSha256 !== record.promptSha256 ||
        !prompt.includes(record.assignmentRef) || createHash("sha256").update(prompt).digest("hex") !== record.promptSha256) return false;
    return (originMain === head || readGit(["merge-base", "--is-ancestor", head, originMain]) === "") &&
      readGit(["rev-parse", "HEAD"]) === head && readGit(["branch", "--show-current"]) === branch &&
      readGit(["rev-parse", "origin/main"]) === originMain;
  } catch { return false; }
}

function inspectWorkerRuntimeState(options = {}, dependencies = {}, setupAuthority = null) {
  const checkout = canonical(options.checkout || process.cwd());
  const selectedCheckout = options.selectedCheckout ? canonical(options.selectedCheckout) : null;
  const environment = options.environment || process.env;
  const run = dependencies.runCommand || runCommand;
  const runtime = dependencies.runtime || resolveCourseSupportWorkerRuntime({ environment });
  const inspectionEnv = runtime.status === "available"
    ? courseSupportWorkerRuntimeEnvironment(runtime, checkout, environment)
    : setupEnvironment(environment);
  const readGit = (args, cwd = checkout) => {
    const result = run("git", args, { cwd, env: { ...inspectionEnv, GIT_OPTIONAL_LOCKS: "0" } });
    return result.status === 0 ? result.stdout.trim() : null;
  };
  const linkedWorktree = (() => {
    try { return lstatSync(resolve(checkout, ".git")).isFile(); } catch { return false; }
  })();
  const branch = readGit(["branch", "--show-current"]);
  const head = readGit(["rev-parse", "HEAD"]);
  const originMain = readGit(["rev-parse", "origin/main"]);
  const clean = readGit(["status", "--porcelain"]) === "";
  const common = readGit(["rev-parse", "--git-common-dir"]);
  const selectedCommon = selectedCheckout ? readGit(["rev-parse", "--git-common-dir"], selectedCheckout) : null;
  const binding = readBinding(checkout);
  const selectedBinding = selectedCheckout ? readBinding(selectedCheckout) : null;
  const bindingMatches = Boolean(binding && selectedBinding && binding.projectId === selectedBinding.projectId && binding.orgId === selectedBinding.orgId);
  const privatePaths = ["node_modules", "node_modules/.prisma", "node_modules/.prisma/client", "node_modules/@prisma", "node_modules/@prisma/client", ".codex-artifacts", ".codex-artifacts/npm-cache", ".codex-artifacts/npm-prefix", ".codex-artifacts/browser-tmp"];
  const dependenciesPrivate = privatePaths.every((path) => isPrivateWorkerPath(checkout, resolve(checkout, path)));
  const guards = {
    ownCurrentCheckout: samePath(checkout, options.cwd || process.cwd()),
    nativeIdentityPresent: Boolean(environment.CODEX_THREAD_ID?.trim()),
    linkedWorktree,
    namedWorkerBranch: Boolean(branch && /^automation\/course-support-[a-z0-9][a-z0-9-]*$/.test(branch)),
    atLocalOriginMain: Boolean(head && /^[a-f0-9]{40}$/.test(head) && head === originMain),
    clean,
    selectedCheckoutDistinct: Boolean(selectedCheckout && !samePath(checkout, selectedCheckout)),
    sameRepository: Boolean(common && selectedCommon && samePath(resolve(checkout, common), resolve(selectedCheckout, selectedCommon))),
    bindingMatches,
    dependenciesPrivate
  };
  if (options.boundSupervisor !== undefined) {
    guards.boundLaunchVerified = matchesBoundLaunch(options.boundSupervisor, {
      checkout, selected: selectedCheckout, thread: environment.CODEX_THREAD_ID, branch, head, originMain, readGit,
      approved: dependencies.approvedCheckouts ?? approvedCourseSupportResponderCheckouts
    });
  }
  if (setupAuthority) {
    guards.setupHeadUnchanged = head === setupAuthority.head;
    guards.setupBranchUnchanged = branch === setupAuthority.branch;
  }
  const nodeProbe = runtime.status === "available" ? runtimeVersionProbe(run, runtime.nodePath, ["--version"], { cwd: checkout, env: inspectionEnv }, /^v\d+\.\d+\.\d+$/) : null;
  const npmProbe = runtime.status === "available" ? runtimeVersionProbe(run, runtime.nodePath, [runtime.npmCliPath, "--version"], { cwd: checkout, env: inspectionEnv }, /^\d+\.\d+\.\d+$/) : null;
  const runtimeReceipt = runtime.status === "available" ? {
    status: runtime.status, source: runtime.source,
    nodeVersion: nodeProbe.value, npmVersion: npmProbe.value,
    probes: { node: { status: nodeProbe.status, attempts: nodeProbe.attempts }, npm: { status: npmProbe.status, attempts: npmProbe.attempts } },
    probeRecoveryCount: [nodeProbe, npmProbe].filter(probe => probe.status === "current" && probe.attempts > 1).length,
    probeRecoveries: Object.entries({ node: nodeProbe, npm: npmProbe }).flatMap(([probe, result]) => result.status === "current" && result.firstFailure
      ? [{ probe, failure: result.firstFailure }] : [])
  } : { status: runtime.status };
  const client = dependenciesPrivate ? (dependencies.inspectClient || inspectGeneratedPrismaClient)(checkout) : { status: "shared_output_rejected" };
  const browser = dependenciesPrivate ? (dependencies.inspectBrowser || inspectBrowserFiles)(checkout) : { moduleAvailable: false, executableAvailable: false, smoke: "not_run" };
  const vercel = dependenciesPrivate ? inspectCourseSupportWorkerVercel(checkout) : { status: "shared_output_rejected" };
  const receipt = {
    mode: "inspect", observedAt: new Date().toISOString(), runtime: runtimeReceipt, guards, client, browser, vercel,
    prepareEligible: Object.entries(guards).every(([name, passed]) =>
      ((setupAuthority || guards.boundLaunchVerified) && name === "atLocalOriginMain") || passed) && Boolean(runtimeReceipt.nodeVersion && runtimeReceipt.npmVersion),
    setupRequired: runtime.status !== "available" || !runtimeReceipt.nodeVersion || !runtimeReceipt.npmVersion || !bindingMatches || !dependenciesPrivate || client.status !== "current" || !browser.executableAvailable || vercel.status !== "current"
  };
  return { receipt, authority: { head, branch } };
}

export function inspectCourseSupportWorkerRuntime(options = {}, dependencies = {}) {
  return inspectWorkerRuntimeState(options, dependencies).receipt;
}

/** Establish only a missing private worker binding; equivalent parsed IDs never rewrite a file. */
export function establishCourseSupportWorkerBinding(options = {}, dependencies = {}) {
  const checkout = canonical(options.checkout || process.cwd());
  const selectedCheckout = options.selectedCheckout ? canonical(options.selectedCheckout) : null;
  const environment = options.environment || process.env;
  const inspection = inspectCourseSupportWorkerRuntime(options, dependencies);
  const run = dependencies.runCommand || runCommand;
  const parentPath = selectedCheckout ? resolve(selectedCheckout, ".vercel", "project.json") : null;
  const childPath = resolve(checkout, ".vercel", "project.json");
  let parentBytes;
  try { if (parentPath) parentBytes = readFileSync(parentPath); } catch { /* Receipt exposes validity only. */ }
  const parentBinding = parentBytes ? parseBinding(parentBytes) : null;
  const ignored = run("git", ["check-ignore", "--quiet", "--", ".vercel/project.json"], {
    cwd: checkout, env: { ...setupEnvironment(environment), GIT_OPTIONAL_LOCKS: "0" }
  }).status === 0;
  const guards = { ...inspection.guards,
    runtimeReady: Boolean(inspection.runtime.nodeVersion && inspection.runtime.npmVersion),
    privateChildBindingPath: privateBindingPath(checkout, true),
    privateParentBindingPath: Boolean(selectedCheckout && privateBindingPath(selectedCheckout, false)),
    childBindingIgnored: ignored,
    parentBindingValid: Boolean(parentBinding)
  };
  const receipt = (outcome, exitCode = 2, bindingAction) => ({ mode: "establish_binding", observedAt: new Date().toISOString(), outcome, exitCode, guards,
    ...(bindingAction ? { bindingAction } : {}) });
  if (!Object.entries(guards).every(([name, passed]) => name === "bindingMatches" ||
      (name === "atLocalOriginMain" && guards.boundLaunchVerified) || passed)) return receipt("guard_rejected");
  try {
    if (existsSync(childPath)) {
      const childBinding = parseBinding(readFileSync(childPath));
      if (!childBinding) return receipt("binding_invalid");
      if (childBinding.projectId !== parentBinding.projectId || childBinding.orgId !== parentBinding.orgId) return receipt("binding_mismatch");
      return receipt("binding_ready", 0, "preserved");
    }
    // A target appeared or became shared after inspection must never be overwritten.
    if (!privateBindingPath(checkout, true)) return receipt("guard_changed");
    const directory = resolve(checkout, ".vercel");
    if (!existsSync(directory)) mkdirSync(directory);
    if (!privateBindingPath(checkout, true) || !privateBindingPath(selectedCheckout, false) || !readFileSync(parentPath).equals(parentBytes)) return receipt("guard_changed");
    writeFileSync(childPath, parentBytes, { flag: "wx", mode: 0o600 });
    return receipt("binding_ready", 0, "created");
  } catch (error) {
    return receipt(error?.code === "EEXIST" ? "binding_create_conflict" : "binding_establishment_failed");
  }
}

export function prepareCourseSupportWorkerRuntime(options = {}, dependencies = {}) {
  const checkout = canonical(options.checkout || process.cwd());
  const environment = options.environment || process.env;
  const runtime = dependencies.runtime || resolveCourseSupportWorkerRuntime({ environment });
  const { receipt: initial, authority } = inspectWorkerRuntimeState(options, { ...dependencies, runtime });
  if (!initial.prepareEligible) return { ...initial, mode: "prepare", outcome: "guard_rejected", stages: [] };
  // Generation only. Never borrow live database configuration for installation.
  const localEnv = {
    ...courseSupportWorkerRuntimeEnvironment(runtime, checkout, environment),
    DATABASE_URL: "postgresql://generate:generate@prisma-generate.invalid:5432/generate",
    DATABASE_URL_UNPOOLED: "postgresql://generate:generate@prisma-generate.invalid:5432/generate"
  };
  const run = dependencies.runCommand || runCommand;
  const stages = [];
  const selected = canonical(options.selectedCheckout);
  let seededPackageCount = 0;
  try {
    seededPackageCount = seedLockedNpmCache(resolve(checkout, "package-lock.json"),
      resolve(selected, ".codex-artifacts", "npm-cache"), localEnv.npm_config_cache);
  } catch {
    // The warm store is optional. The locked install remains the readiness gate.
  }
  let fresh = initial;
  const probeRecoveries = [...(initial.runtime.probeRecoveries || [])];
  const reinspection = () => {
    const value = inspectWorkerRuntimeState(options, { ...dependencies, runtime }, authority).receipt;
    probeRecoveries.push(...(value.runtime.probeRecoveries || []));
    value.runtime.probeRecoveryCount = probeRecoveries.length;
    value.runtime.probeRecoveries = [...probeRecoveries];
    return value;
  };
  const failedInspectionOutcome = value => Object.entries(value.guards).some(([name, passed]) => name !== "atLocalOriginMain" && !passed)
    ? "guard_changed" : "readiness_failed";
  for (const [stage, args] of [["dependencies", ["ci", "--prefer-offline", "--no-audit", "--no-fund", "--prefix", checkout]], ["vercel_cli", [resolve(checkout, "node_modules", "vercel", "dist", "vc.js"), "--version"]], ["generated_client", ["run", "prisma:generate", "--prefix", checkout]]]) {
    if (stage === "vercel_cli" && fresh.vercel.status !== "current") return { ...fresh, mode: "prepare", outcome: "readiness_failed", stages };
    const startedAt = new Date().toISOString();
    const started = performance.now();
    const command = stage === "vercel_cli" ? { command: runtime.nodePath, args } : courseSupportWorkerNpmCommand(runtime, args);
    let result = run(command.command, command.args, { cwd: checkout, env: localEnv, timeout: stage === "vercel_cli" ? 10_000 : 600_000 });
    // Do not retry installation. Only repeat the read-only CLI probe when
    // contention exhausted its first deadline.
    if (stage === "vercel_cli" && result.errorCode === "ETIMEDOUT") {
      result = run(command.command, command.args, { cwd: checkout, env: localEnv, timeout: 45_000 });
    }
    const cliVersionVerified = stage !== "vercel_cli" || [result.stdout, result.stderr].some(value => typeof value === "string" && [vercelVersion, `Vercel CLI ${vercelVersion}`].includes(value.trim()));
    stages.push({ stage, startedAt, completedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - started), exitCode: result.status,
      ...(stage === "dependencies" ? { seededPackageCount, ...(result.errorCode === "ETIMEDOUT" ? { timedOut: true } : {}) } : {}),
      ...(stage === "vercel_cli" ? { versionVerified: cliVersionVerified } : {}) });
    if (result.status !== 0 || !cliVersionVerified) return { ...initial, mode: "prepare", outcome: "setup_failed", stages };
    // origin/main is shared by all linked worktrees. A concurrent fetch may
    // advance it during npm ci without changing this validated worker. Pin
    // preparation to its initial HEAD and branch; durable claim/release fences
    // still decide whether this assignment may perform product work.
    fresh = reinspection();
    if (!fresh.prepareEligible) return { ...fresh, mode: "prepare", outcome: failedInspectionOutcome(fresh), stages };
    if (stage !== "dependencies" && fresh.vercel.status !== "current") return { ...fresh, mode: "prepare", outcome: "guard_changed", stages };
  }
  const browserFiles = fresh.browser;
  const browserSmoke = dependencies.browserSmoke || ((directory) => {
    const privateTemp = resolve(directory, ".codex-artifacts", "browser-tmp");
    mkdirSync(privateTemp, { recursive: true });
    return inspectPlaywrightChromiumRuntime(directory, undefined, undefined, () => run(runtime.nodePath,
      [resolve(directory, "scripts", "automation", "course-support-preflight.mjs"), "--internal-playwright-chromium-runtime-smoke", directory],
      { cwd: directory, env: { ...localEnv, TMP: privateTemp, TEMP: privateTemp }, timeout: playwrightChromiumRuntimeSmokeTimeoutMs }
    ).status === 0);
  });
  const browser = browserFiles.executableAvailable
    ? { ...browserFiles, smoke: browserSmoke(checkout).status === "current" ? "passed" : "failed" }
    : browserFiles;
  const final = reinspection();
  if (!final.prepareEligible) return { ...final, mode: "prepare", outcome: failedInspectionOutcome(final), stages };
  const finalBrowser = { ...final.browser, smoke: browser.smoke };
  const ready = final.client.status === "current" && final.vercel.status === "current" && finalBrowser.executableAvailable && finalBrowser.smoke === "passed";
  return { ...final, mode: "prepare", browser: finalBrowser, setupRequired: !ready, outcome: ready ? "prepared" : "readiness_failed", stages };
}

function prepareProductionOutput(checkout) {
  const root = resolve(checkout, ".codex-artifacts", "production-output");
  const opened = [];
  try {
    for (const directory of [resolve(checkout, ".codex-artifacts"), root]) {
      if (!isPrivateWorkerPath(checkout, directory)) throw new Error("PRIVATE_OUTPUT_REJECTED");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const stat = lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("PRIVATE_OUTPUT_REJECTED");
    }
    const directory = mkdtempSync(`${root}/command-`);
    const files = Object.fromEntries(["stdout", "stderr", "payload", "receipt"].map(name => {
      const path = resolve(directory, `${name}.${["payload", "receipt"].includes(name) ? "json" : "log"}`);
      const fd = openSync(path, "wx+", 0o600); opened.push(fd);
      return [name, { path, fd }];
    }));
    const validate = file => {
      const stat = lstatSync(file.path), held = fstatSync(file.fd);
      if (!isPrivateWorkerPath(checkout, file.path) || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
          held.nlink !== 1 || stat.dev !== held.dev || stat.ino !== held.ino) throw new Error("PRIVATE_OUTPUT_REJECTED");
      return held;
    };
    const read = file => {
      const { size } = validate(file);
      // Bound in-memory inspection after terminal exit, never kill or replay
      // a command merely because its retained output is large.
      if (size > 32 * 1024 * 1024) throw new Error("OUTPUT_READ_LIMIT");
      const buffer = Buffer.alloc(size); let offset = 0;
      while (offset < size) {
        const bytes = readSync(file.fd, buffer, offset, size - offset, offset);
        if (!bytes) throw new Error("INCOMPLETE_OUTPUT_READ"); offset += bytes;
      }
      return buffer;
    };
    return { files, validate, read, close: () => { for (const fd of opened) closeSync(fd); } };
  } catch (error) { for (const fd of opened) closeSync(fd); throw error; }
}

function completeJsonOutput(stdout) {
  const candidates = []; const starts = /(?:^|\n)[\t \uFEFF]*[{[]/g; let match;
  let rootCandidate, minimumIndent = Infinity;
  while ((match = starts.exec(stdout))) {
    const start = match.index + match[0].length - 1;
    const indentation = match[0].slice(0, -1).replace(/[\n\uFEFF]/gu, "").length;
    if (indentation <= minimumIndent) { minimumIndent = indentation; rootCandidate = start; }
    candidates.push(start); if (candidates.length > 64) candidates.splice(1, 1);
  }
  for (const start of [...new Set([rootCandidate, ...[...candidates].reverse()])].filter(value => value !== undefined)) {
    try { return { found: true, value: JSON.parse(stdout.slice(start).trim()) }; }
    catch { /* A complete original JSON suffix is required; never repair it. */ }
  }
  return { found: false };
}

export function runCourseSupportWorkerProduction(options = {}, dependencies = {}) {
  const checkout = canonical(options.checkout || process.cwd());
  const environment = options.environment || process.env;
  const runtime = dependencies.runtime || resolveCourseSupportWorkerRuntime({ environment });
  const inspection = inspectCourseSupportWorkerRuntime(options, { ...dependencies, runtime });
  // Code changes and a descendant commit are legitimate after an owned claim.
  // Product commands retain their own owner, lease, cycle, source, and release fences.
  const guards = Object.entries(inspection.guards).filter(([name]) => !["clean", "atLocalOriginMain"].includes(name));
  if (!guards.every(([, passed]) => passed) || inspection.setupRequired) return { ...inspection, mode: "production", outcome: "guard_rejected" };
  const command = courseSupportWorkerProductionCommand(runtime, options.script, options.args || [], checkout);
  const run = dependencies.runCommand || runCommand;
  let capture;
  if (options.captureOutput) {
    try { capture = prepareProductionOutput(checkout); }
    catch { return { mode: "production", outcome: "guard_rejected", exitCode: 2, phase: "production_output", reason: "PRIVATE_OUTPUT_UNAVAILABLE" }; }
  }
  const started = performance.now();
  let result, retainedOutput, outputFailure;
  try {
    result = run(command.command, command.args, {
      cwd: checkout, env: courseSupportWorkerRuntimeEnvironment(runtime, checkout, environment),
      shell: false, stdio: capture ? ["ignore", capture.files.stdout.fd, capture.files.stderr.fd] : "inherit", timeout: undefined
    });
    if (capture) {
      for (const name of ["stdout", "stderr"]) {
        if (result[name] && capture.validate(capture.files[name]).size === 0) writeFileSync(capture.files[name].fd, result[name]);
      }
      const stdoutBytes = capture.read(capture.files.stdout), stderrBytes = capture.read(capture.files.stderr);
      const stdout = stdoutBytes.toString("utf8");
      const payload = completeJsonOutput(stdout);
      capture.validate(capture.files.payload);
      if (payload.found) writeFileSync(capture.files.payload.fd, `${JSON.stringify(payload.value)}\n`);
      retainedOutput = { version: 1, receiptPath: capture.files.receipt.path, stdoutPath: capture.files.stdout.path, stderrPath: capture.files.stderr.path,
        payloadPath: payload.found ? capture.files.payload.path : null, payloadAvailable: payload.found,
        stdoutBytes: stdoutBytes.length, stderrBytes: stderrBytes.length,
        stdoutSha256: createHash("sha256").update(stdoutBytes).digest("hex"), commandExitCode: result.status ?? null };
      capture.validate(capture.files.receipt);
      writeFileSync(capture.files.receipt.fd, `${JSON.stringify({ ...retainedOutput, script: options.script,
        argumentsSha256: createHash("sha256").update(JSON.stringify(options.args || [])).digest("hex"),
        nativeThreadId: environment.CODEX_THREAD_ID, completedAt: new Date().toISOString() })}\n`);
      // Preserve stdout compatibility; the separate bounded index survives a
      // shortened tool display. Private stderr is retained, not reprinted.
      if (result.status === 0) (dependencies.emitStdout || (value => process.stdout.write(value)))(stdout);
      (dependencies.emitStderr || (value => process.stderr.write(value)))(`${JSON.stringify({ workerProductionOutput: retainedOutput })}\n`);
    }
  } catch (error) {
    if (!capture) throw error;
    outputFailure = ["PRIVATE_OUTPUT_REJECTED", "OUTPUT_READ_LIMIT", "INCOMPLETE_OUTPUT_READ"].includes(error?.message) ? error.message : "OUTPUT_CAPTURE_FAILED";
  } finally { capture?.close(); }
  if (outputFailure) return { mode: "production", outcome: "command_failed", exitCode: 2, phase: "production_output",
    reason: outputFailure, commandExitCode: result?.status ?? null };
  return { mode: "production", outcome: result.status === 0 ? "completed" : "command_failed", exitCode: result.status ?? 1,
    ...(retainedOutput ? { retainedOutput } : {}),
    ...(result.status !== 0 ? { phase: "production_wrapper", elapsedMs: Math.round(performance.now() - started),
      spawnError: result.errorCode ? (["ENOENT", "EACCES", "EPERM", "ETIMEDOUT", "EIO", "ENOMEM"].includes(result.errorCode) ? result.errorCode : "UNCLASSIFIED") : null,
      signal: result.signal ? (["SIGTERM", "SIGKILL", "SIGINT", "SIGABRT"].includes(result.signal) ? result.signal : "UNCLASSIFIED") : null } : {}) };
}

export function readWorkerProductionArguments(args) {
  const options = { args: [], captureOutput: true };
  const fields = { "--script": "script", "--checkout": "checkout", "--selected-checkout": "selectedCheckout" };
  let separator = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--") { options.args = args.slice(index + 1); separator = true; break; }
    const field = fields[arg];
    const value = args[++index];
    if (!field || !value || value.startsWith("--") || field in options) throw new Error("INVALID_PRODUCTION_ARGUMENT");
    options[field] = value;
  }
  if (!separator || !options.selectedCheckout || !productionScripts.has(options.script)) throw new Error("INVALID_PRODUCTION_ARGUMENT");
  return options;
}

function main(args) {
  if (args[0] === "production") {
    const receipt = runCourseSupportWorkerProduction(readWorkerProductionArguments(args.slice(1)));
    if (receipt.outcome !== "completed") console.log(JSON.stringify(receipt, null, 2));
    process.exitCode = receipt.exitCode ?? 2;
    return;
  }
  const options = {};
  let prepare = false;
  let establishBinding = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--prepare") { if (establishBinding) throw new Error("INVALID_ARGUMENT"); prepare = true; }
    else if (arg === "--establish-binding") { if (prepare || establishBinding) throw new Error("INVALID_ARGUMENT"); establishBinding = true; }
    else if (arg === "--bound-supervisor" && args[index + 1] && !options.boundSupervisor) options.boundSupervisor = args[++index];
    else if ((arg === "--checkout" || arg === "--selected-checkout") && args[index + 1]) options[arg === "--checkout" ? "checkout" : "selectedCheckout"] = args[++index];
    else throw new Error("INVALID_ARGUMENT");
  }
  if (options.boundSupervisor && !establishBinding && !prepare) throw new Error("INVALID_ARGUMENT");
  const receipt = establishBinding ? establishCourseSupportWorkerBinding(options) : prepare ? prepareCourseSupportWorkerRuntime(options) : inspectCourseSupportWorkerRuntime(options);
  console.log(JSON.stringify(receipt, null, 2));
  process.exitCode = establishBinding ? receipt.exitCode : prepare ? (receipt.outcome === "prepared" ? 0 : 2) : (receipt.setupRequired ? 2 : 0);
}

if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch { console.log(JSON.stringify({ outcome: "runtime_inspection_failed" })); process.exitCode = 2; }
}
