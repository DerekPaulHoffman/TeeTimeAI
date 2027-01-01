import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectPinnedWorkerCli, pinnedWorkerCliSetupRequiredResult } from "./course-support-worker-cli.mjs";

const baseResponderArgs = [
  "vercel",
  "env",
  "run",
  "-e",
  "production",
  "--",
  "npm",
  "run",
  "automation:course-support",
  "--",
  "inspect"
];

export const approvedCourseSupportResponderCheckout =
  "C:\\dev\\TeeTimeAI-course-support-clean";
export const approvedCourseSupportResponderCheckouts = Object.freeze([
  approvedCourseSupportResponderCheckout,
  "C:\\dev\\TeeTimeAI-responder-self-healing"
]);
export const playwrightChromiumRuntimeSmokeTimeoutMs = 30_000;

const playwrightChromiumLaunchTimeoutMs = 20_000;
const playwrightChromiumRuntimeSmokeFlag =
  "--internal-playwright-chromium-runtime-smoke";

export const requiredCourseSupportIncidentScalarFields = Object.freeze([
  "attemptLedger",
  "cycle",
  "status"
]);

export function inspectGeneratedPrismaClient(
  checkout,
  loadScalarFields = loadPrismaScalarFieldsFromCheckout,
  readSchema = readFileSync
) {
  try {
    const scalarFields = loadScalarFields(checkout);
    const missingScalarFieldCount = requiredCourseSupportIncidentScalarFields.filter(
      (field) => scalarFields?.[field] !== field
    ).length;
    const sourceSchema = readSchema(resolve(checkout, "prisma", "schema.prisma"));
    const generatedSchema = readSchema(resolve(checkout, "node_modules", ".prisma", "client", "schema.prisma"));
    const schemaMatches = normalizePrismaSchema(sourceSchema) === normalizePrismaSchema(generatedSchema);

    return {
      status: missingScalarFieldCount === 0 && schemaMatches ? "current" : "stale",
      schemaMatches,
      requiredScalarFieldCount: requiredCourseSupportIncidentScalarFields.length,
      missingScalarFieldCount
    };
  } catch {
    return {
      status: "unavailable",
      requiredScalarFieldCount: requiredCourseSupportIncidentScalarFields.length
    };
  }
}

function normalizePrismaSchema(schema) {
  // Prisma aligns columns during generation. Keep quoted values, comments, and
  // token boundaries intact so the full schema comparison still catches drift.
  return schema.toString().replace(/\r\n/g, "\n").trim()
    .replace(/("(?:[^"\\\n]|\\.)*"|\/\/[^\n]*)|[ \t]+/gu, (_match, preserved) => preserved ?? " ");
}

export function generatedPrismaSetupRequiredResult(inspection) {
  if (inspection.status === "current") {
    return null;
  }

  return {
    outcome: "setup_required",
    reason:
      inspection.status === "stale"
        ? "The responder checkout's generated Prisma client is stale for required course-support fields."
        : "The responder checkout's generated Prisma client could not be inspected.",
    failureClass:
      inspection.status === "stale"
        ? "STALE_GENERATED_PRISMA_CLIENT"
        : "GENERATED_PRISMA_CLIENT_UNAVAILABLE",
    requiredScalarFieldCount: inspection.requiredScalarFieldCount,
    ...(inspection.status === "stale"
      ? { missingScalarFieldCount: inspection.missingScalarFieldCount }
      : {}),
    nextAction:
      "Run npm run prisma:generate in the dedicated responder checkout, confirm it remains clean, then rerun the preflight."
  };
}

export function prepareGeneratedPrismaClient(
  checkout,
  inspect = inspectGeneratedPrismaClient,
  generate = (directory) => runNpm(["run", "prisma:generate"], directory)
) {
  const inspection = inspect(checkout);
  // npm ci may remove the generated client entirely. Missing output needs the
  // same one-shot rebuild as stale output; neither is provider failure evidence.
  if (inspection.status !== "current" && generate(checkout)) {
    return inspect(checkout);
  }
  return inspection;
}

export function inspectPlaywrightChromiumRuntime(
  checkout,
  loadPlaywright = loadPlaywrightFromCheckout,
  executableExists = existsSync,
  runRuntimeSmoke = runPlaywrightChromiumRuntimeSmokeProcess
) {
  let playwright;
  try {
    playwright = loadPlaywright(checkout);
  } catch {
    return { status: "module_unavailable" };
  }

  try {
    const executablePath = playwright?.chromium?.executablePath?.();
    if (
      typeof executablePath !== "string" ||
      executablePath.trim().length === 0 ||
      !executableExists(executablePath)
    ) {
      return { status: "executable_unavailable" };
    }
  } catch {
    return { status: "executable_unavailable" };
  }

  try {
    return runRuntimeSmoke(checkout)
      ? { status: "current" }
      : { status: "runtime_smoke_failed" };
  } catch {
    return { status: "runtime_smoke_failed" };
  }
}

export async function runPlaywrightChromiumRuntimeSmoke(playwright) {
  let browser;
  try {
    browser = await playwright?.chromium?.launch?.({
      headless: true,
      timeout: playwrightChromiumLaunchTimeoutMs
    });
    if (!browser) return false;

    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      await context.route("**/*", (route) => route.abort());
      const page = await context.newPage();
      try {
        if (page.url() !== "about:blank") return false;
      } finally {
        await page.close();
      }
    } finally {
      await context.close();
    }

    await browser.close();
    browser = undefined;
    return true;
  } catch {
    return false;
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // The parent process applies the hard timeout and reports only a safe class.
      }
    }
  }
}

export function runPlaywrightChromiumRuntimeSmokeProcess(
  checkout,
  spawn = spawnSync,
  timeoutMs = playwrightChromiumRuntimeSmokeTimeoutMs
) {
  try {
    const command = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), playwrightChromiumRuntimeSmokeFlag, checkout],
      {
        cwd: checkout,
        timeout: timeoutMs,
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "ignore", "ignore"]
      }
    );
    return !command.error && command.status === 0;
  } catch {
    return false;
  }
}

export function playwrightChromiumSetupRequiredResult(inspection) {
  if (inspection.status === "current") {
    return null;
  }

  if (inspection.status === "runtime_smoke_failed") {
    return {
      outcome: "setup_required",
      reason:
        "The responder checkout's Chromium runtime could not complete its private headless readiness check.",
      failureClass: "PLAYWRIGHT_CHROMIUM_RUNTIME_SMOKE_FAILED",
      nextAction:
        "Repair the responder checkout's headless Chromium runtime, then rerun the preflight."
    };
  }

  return {
    outcome: "setup_required",
    reason:
      inspection.status === "module_unavailable"
        ? "The responder checkout's Playwright runtime could not be loaded."
        : "The responder checkout's configured Chromium executable is unavailable.",
    failureClass:
      inspection.status === "module_unavailable"
        ? "PLAYWRIGHT_MODULE_UNAVAILABLE"
        : "PLAYWRIGHT_CHROMIUM_EXECUTABLE_UNAVAILABLE",
    nextAction:
      inspection.status === "module_unavailable"
        ? "Restore the responder checkout's installed dependencies, then rerun the preflight."
        : "Install the responder checkout's configured Playwright Chromium browser, then rerun the preflight."
  };
}

export function responderInvocation(
  platform = process.platform,
  commandInterpreter = process.env.ComSpec,
  scheduledCycle = false,
  courseDispatch = false,
  outdoorBackground = false,
  outdoorAlerts = false,
  allCourses = false
) {
  if ([outdoorBackground, outdoorAlerts, allCourses].filter(Boolean).length > 1) throw new Error("Choose one outdoor scope.");
  if ((outdoorBackground || outdoorAlerts || allCourses) && !(scheduledCycle && courseDispatch)) throw new Error("Outdoor scope requires scheduled dispatch.");
  const commandArgs = courseDispatch
    ? ["vercel", "env", "run", "-e", "production", "--", "npm", "run", "automation:course-dispatch", "--", "plan"]
    : baseResponderArgs;
  const responderArgs = scheduledCycle
    ? [...commandArgs, "--scheduled-cycle", ...(outdoorBackground ? ["--outdoor-background"] : outdoorAlerts ? ["--outdoor-alerts"] : allCourses ? ["--all-courses"] : [])]
    : commandArgs;
  if (platform === "win32") {
    return {
      command: commandInterpreter?.trim() || "cmd.exe",
      // Windows cannot execute the npx.cmd shim directly with shell: false.
      // This command is entirely static; no checkout or user value is interpolated.
      args: ["/d", "/s", "/c", ["npx", ...responderArgs].join(" ")]
    };
  }

  return {
    command: "npx",
    args: [...responderArgs]
  };
}

export function launchFailureResult(command) {
  if (!command.error && command.status !== null) {
    return null;
  }

  const rawErrorCode = command.error?.code;
  const errorCode =
    typeof rawErrorCode === "string" && /^[A-Z0-9_]{1,32}$/u.test(rawErrorCode)
      ? rawErrorCode
      : undefined;

  return {
    outcome: "setup_required",
    reason: "The production course-support inspection process could not be started.",
    failureClass: command.error ? "PROCESS_LAUNCH_FAILED" : "MISSING_EXIT_STATUS",
    ...(errorCode ? { errorCode } : {}),
    nextAction:
      "Verify Node.js, npm/npx, and the Vercel CLI are available, then rerun the preflight."
  };
}

export function selectedResponderCheckoutContext(checkout, failover, workerCli) {
  return {
    kind: "course_support_preflight_context",
    selectedCheckout: checkout,
    failover: failover === true,
    exactHead: true,
    ...(workerCli ? { workerCli } : {})
  };
}

export function launchWithPinnedWorkerCli(workerCli, launch) {
  if (pinnedWorkerCliSetupRequiredResult(workerCli)) throw new Error("PINNED_WORKER_CLI_UNAVAILABLE");
  return launch();
}

export function responderChildLaunchOptions(checkout) {
  return {
    cwd: checkout,
    stdio: "inherit",
    shell: false
  };
}

export function isApprovedCourseSupportResponderBranch(branch) {
  return (
    typeof branch === "string" &&
    branch.startsWith("automation/course-support-") &&
    branch.length > "automation/course-support-".length
  );
}

export function selectApprovedCourseSupportResponderCheckout(input) {
  const normalize = (value) =>
    input.platform === "win32" ? value.toLowerCase() : value;
  const approvedCheckouts = (
    input.approvedCheckouts ?? [input.approvedCheckout]
  ).filter(Boolean);
  const normalizedApprovedCheckouts = approvedCheckouts.map(normalize);
  if (
    input.requestedCheckout &&
    !normalizedApprovedCheckouts.includes(normalize(input.requestedCheckout))
  ) {
    return { outcome: "rejected_requested_checkout" };
  }

  const eligibleCheckouts = input.requestedCheckout
    ? [input.requestedCheckout]
    : approvedCheckouts;
  let failure;
  for (const checkout of eligibleCheckouts) {
    if (!input.currentMain || !input.preparedCheckouts.some(candidate => normalize(candidate) === normalize(checkout)) ||
        input.readHead(checkout) !== input.currentMain) continue;
    // Fail over only before launching anything with production access.
    // Runtime preparation can take long enough for a checkout to change.
    const runtime = input.inspectRuntime?.(checkout);
    if (runtime?.failure) {
      failure ??= runtime.failure;
      continue;
    }
    if (input.inspectRuntime && (!runtime?.workerCli || input.readHead(checkout) !== input.currentMain)) continue;
    return {
      outcome: "selected", checkout,
      failover: normalize(checkout) !== normalizedApprovedCheckouts[0],
      ...(runtime ? { workerCli: runtime.workerCli } : {})
    };
  }
  return { outcome: "unavailable", ...(failure ? { failure } : {}) };
}

function inspectPreparedRuntime(checkout) {
  const workerCli = inspectPinnedWorkerCli(checkout);
  const failure = pinnedWorkerCliSetupRequiredResult(workerCli) ??
    generatedPrismaSetupRequiredResult(prepareGeneratedPrismaClient(checkout)) ??
    playwrightChromiumSetupRequiredResult(inspectPlaywrightChromiumRuntime(checkout));
  return { workerCli, failure };
}

export function getResponderCheckoutRefreshPlan(input) {
  if (!input.prepared || !input.clean || !input.currentMain || !input.head) {
    return { outcome: "unavailable" };
  }
  if (input.head === input.currentMain) {
    return { outcome: "ready", refreshDependencies: false };
  }
  if (input.aheadCount === 0 && input.behindCount > 0) {
    return {
      outcome: "fast_forward",
      refreshDependencies: input.lockfileChanged === true
    };
  }
  return { outcome: "unavailable" };
}

// Keep the approved standby (which hosts the stable preflight) synchronized
// even when the primary is healthy. A pin excludes all other checkouts from
// setup. A local checkout failure cannot grant access to a different path.
export function prepareResponderPool(approvedCheckouts, requestedCheckout, {
  fetchMain = checkout => existsSync(resolve(checkout, ".git")) && git(["fetch", "origin", "main"], checkout) !== null
    ? git(["rev-parse", "origin/main"], checkout) : null,
  prepare = prepareApprovedResponderCheckout,
  platform = process.platform
} = {}) {
  const normalize = path => platform === "win32" ? path.toLowerCase() : path;
  const eligible = approvedCheckouts.filter(path => !requestedCheckout || normalize(requestedCheckout) === normalize(path));
  let currentMain = null;
  for (const path of eligible) {
    const head = fetchMain(path);
    if (/^[a-f0-9]{40}$/u.test(head ?? "")) {
      currentMain = head;
      break;
    }
  }
  const preparedCheckouts = currentMain ? eligible.filter(path => {
    try {
      return prepare(path, currentMain);
    } catch (error) {
      if (!["EACCES", "EBUSY", "EEXIST", "ENOENT", "ENOSPC", "ENOTDIR", "EPERM", "EISDIR"].includes(error?.code)) throw error;
      return false;
    }
  }) : [];
  return { currentMain, preparedCheckouts };
}

function main() {
  const requestedCheckoutValue =
    process.env.TEE_TIME_SPOT_RESPONDER_CHECKOUT?.trim();
  const approvedCheckouts = approvedCourseSupportResponderCheckouts.map(
    resolveCheckoutPath
  );
  const requestedCheckout = requestedCheckoutValue
    ? resolveCheckoutPath(requestedCheckoutValue)
    : undefined;
  const { currentMain, preparedCheckouts } = prepareResponderPool(approvedCheckouts, requestedCheckout);
  const selection = selectApprovedCourseSupportResponderCheckout({
    approvedCheckouts,
    requestedCheckout,
    preparedCheckouts,
    currentMain,
    readHead: (checkout) => git(["status", "--porcelain"], checkout) === "" &&
      isApprovedCourseSupportResponderBranch(git(["rev-parse", "--abbrev-ref", "HEAD"], checkout)) &&
      git(["rev-parse", "origin/main"], checkout) === currentMain ? git(["rev-parse", "HEAD"], checkout) : null,
    inspectRuntime: inspectPreparedRuntime,
    platform: process.platform
  });
  const checkout = selection.outcome === "selected" ? selection.checkout : null;

  if (selection.failure) {
    process.stdout.write(JSON.stringify(selection.failure) + "\n");
    process.exitCode = 2;
  } else if (!checkout) {
    process.stdout.write(
      `${JSON.stringify({
        outcome: "setup_required",
        reason:
          selection.outcome === "rejected_requested_checkout"
            ? "The configured responder checkout is not in the approved responder pool."
            : "No approved responder checkout is clean, prepared, and safely synchronized with origin/main.",
        failureClass:
          selection.outcome === "rejected_requested_checkout"
            ? "UNAPPROVED_RESPONDER_CHECKOUT"
            : "APPROVED_RESPONDER_CHECKOUT_UNAVAILABLE",
        nextAction:
          "Keep at least one approved responder checkout clean and prepared; preserve dirty checkouts for their owner."
      })}\n`
    );
    process.exitCode = 2;
  } else {
    const resolvedCheckout = realpathSync(checkout);
    const checkoutHead = git(["rev-parse", "HEAD"], resolvedCheckout);
    const workerCli = selection.workerCli;

    if (!currentMain || checkoutHead !== currentMain) {
      process.stdout.write(
        `${JSON.stringify({
          outcome: "setup_required",
          reason: "The prepared responder checkout is not exactly current origin/main.",
          nextAction: "Refresh the dedicated responder checkout before running production inspection."
        })}\n`
      );
      process.exitCode = 2;
    } else if (process.argv.includes("--context-only")) {
      process.stdout.write(JSON.stringify(selectedResponderCheckoutContext(resolvedCheckout, selection.failover, workerCli)) + "\n");
    } else if (!process.argv.includes("--run")) {
      process.stdout.write(
        `${JSON.stringify({
          outcome: "ready",
          checkout: resolvedCheckout,
          exactHead: true,
          workerCli,
          failover: selection.failover,
          command: "npm run automation:course-support:preflight -- --run"
        })}\n`
      );
    } else {
      const invocation = responderInvocation(
        process.platform,
        process.env.ComSpec,
        process.argv.includes("--scheduled-cycle"),
        process.argv.includes("--course-dispatch"),
        process.argv.includes("--outdoor-background"),
        process.argv.includes("--outdoor-alerts"),
        process.argv.includes("--all-courses")
      );
      process.stdout.write(
        `${JSON.stringify(
          selectedResponderCheckoutContext(resolvedCheckout, selection.failover, workerCli)
        )}\n`
      );
      const command = launchWithPinnedWorkerCli(workerCli, () => spawnSync(
        invocation.command,
        invocation.args,
        responderChildLaunchOptions(resolvedCheckout)
      ));
      const launchFailure = launchFailureResult(command);

      if (launchFailure) {
        process.stdout.write(`${JSON.stringify(launchFailure)}\n`);
        process.exitCode = 1;
      } else {
        process.exitCode = command.status;
      }
    }
  }
}

// Named pipes (abstract sockets in Linux tests) release their name when
// the process exits. A pending refresh by itself cannot prove that npm
// stopped. Never time out a live installer or block a different checkout.
export function checkoutSetupGuard(checkout, phase) {
  const path = process.platform === "win32" ? checkout.toLowerCase() : checkout;
  const key = createHash("sha256").update(path).digest("hex").slice(0, 32);
  const prefix = process.platform === "win32" ? "\\\\.\\pipe\\" : "\0";
  const guard = createServer(socket => socket.destroy());
  // Local pipe binding is synchronous. Node reports a failed bind again
  // through the error event on the next turn.
  guard.on("error", () => {});
  guard.listen(prefix + "tts-setup-" + phase + "-" + key);
  if (!guard.listening) return null;
  return guard.unref();
}

export function prepareApprovedResponderCheckout(candidate, currentMain, options) {
  if (
    !existsSync(resolve(candidate, "package.json")) ||
    !existsSync(resolve(candidate, "node_modules")) ||
    !existsSync(resolve(candidate, ".vercel", "project.json"))
  ) {
    return false;
  }
  const checkout = realpathSync(candidate);
  const guard = checkoutSetupGuard(checkout, "prepare");
  if (!guard) return false;
  try {
    const idle = checkoutSetupGuard(checkout, "install");
    if (!idle) return false;
    idle.close();
    return refreshApprovedCheckout(checkout, currentMain, options);
  } finally {
    guard.close();
  }
}

function refreshApprovedCheckout(checkout, currentMain, { runGit = git, npm = runNpm, inspect } = {}) {
  const clean = runGit(["status", "--porcelain"], checkout) === "";
  const branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"], checkout);
  const head = runGit(["rev-parse", "HEAD"], checkout);
  if (!head || !currentMain || runGit(["rev-parse", "origin/main"], checkout) !== currentMain) return false;
  const counts = runGit(["rev-list", "--left-right", "--count", `${head}...${currentMain}`], checkout)
    ?.split(/\s+/u)
    .map(Number);
  const diff = head === currentMain ? "" :
    runGit(["diff", "--name-only", `${head}..${currentMain}`, "--", "package-lock.json"], checkout);
  if (diff === null) return false;
  const plan = getResponderCheckoutRefreshPlan({
    prepared: isApprovedCourseSupportResponderBranch(branch),
    clean,
    currentMain,
    head,
    aheadCount: counts?.[0],
    behindCount: counts?.[1],
    lockfileChanged: diff !== ""
  });
  if (plan.outcome === "unavailable") {
    return false;
  }
  // npm ci clears node_modules. Retain intent outside it, before advancing
  // HEAD loses the diff that identified a new lockfile. The scheduled
  // dispatcher serializes preparation. This file grants no ownership.
  const dir = resolve(checkout, ".codex-artifacts");
  const pending = resolve(dir, "responder-dependency-refresh.pending");
  const parent = lstatSync(dir, { throwIfNoEntry: false });
  if (parent && !parent.isDirectory()) return false;
  const interrupted = lstatSync(pending, { throwIfNoEntry: false });
  if (interrupted && !interrupted.isFile()) return false;
  function markPending() {
    if (!parent) mkdirSync(dir, { recursive: true });
    writeFileSync(pending, "refresh-required\n", { flag: "wx", flush: true });
  }
  if (plan.refreshDependencies && !interrupted) markPending();
  if (plan.outcome === "fast_forward" && runGit(["merge", "--ff-only", currentMain], checkout) === null) return false;
  const current = () =>
    runGit(["status", "--porcelain"], checkout) === "" &&
    runGit(["rev-parse", "--abbrev-ref", "HEAD"], checkout) === branch &&
    runGit(["rev-parse", "origin/main"], checkout) === currentMain &&
    runGit(["rev-parse", "HEAD"], checkout) === currentMain;
  if (!current()) return false;
  if (!interrupted && !dependenciesNeedRefresh(checkout, plan.refreshDependencies, { inspect })) return true;
  if (!interrupted && !plan.refreshDependencies) markPending();
  const hash = packageLockHash(checkout);
  if (!npm(["ci", "--include=dev", "--include=optional"], checkout) ||
      !current() || packageLockHash(checkout) !== hash) return false;
  writeFileSync(dependencyMarkerPath(checkout), `${hash}\n`, { flush: true });
  unlinkSync(pending);
  return true;
}

export function dependenciesNeedRefresh(checkout, forced, {
  exists = existsSync, read = readFileSync, lockHash = packageLockHash,
  inspect = directory => inspectPinnedWorkerCli(directory, { verifyExecutable: false }),
} = {}) {
  if (forced) return true;
  const marker = dependencyMarkerPath(checkout);
  if (exists(marker) && read(marker, "utf8").trim() !== lockHash(checkout)) return true;
  // A missing lockfile dependency can strand every future scheduled tick even
  // when the source and marker are current. Restore only positively absent
  // owned package artifacts; version, path, permission and runtime failures
  // retain the later setup stop. This never launches a model or provider read.
  return ["PACKAGE", "NATIVE_PACKAGE", "NATIVE_EXECUTABLE"].includes(inspect(checkout).missingLockedArtifact);
}

function dependencyMarkerPath(checkout) {
  return resolve(checkout, "node_modules", ".tee-time-spot-package-lock.sha256");
}

function packageLockHash(checkout) {
  return createHash("sha256")
    .update(readFileSync(resolve(checkout, "package-lock.json")))
    .digest("hex");
}

function runNpm(args, cwd) {
  // Keep the install guard in the npm process itself. If its parent
  // disappears during ci, a new preflight will still leave this tree alone.
  const invocation = args[0] === "ci" && process.platform === "win32"
    ? { command: process.execPath, args: ["--import",
        new URL("./course-support-install-lock.mjs", import.meta.url).href,
        resolve(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), ...args] }
    : npmInvocation(args);
  return spawnSync(invocation.command, invocation.args, {
    cwd,
    windowsHide: true,
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "ignore"]
  }).status === 0;
}

function npmInvocation(args, platform = process.platform, commandInterpreter = process.env.ComSpec) {
  if (platform === "win32") {
    return {
      command: commandInterpreter?.trim() || "cmd.exe",
      args: ["/d", "/s", "/c", ["npm", ...args].join(" ")]
    };
  }
  return { command: "npm", args };
}

function loadPrismaScalarFieldsFromCheckout(checkout) {
  // Inspect each build in a fresh process so a repair cannot reuse a stale
  // generated module from Node's require cache.
  const result = spawnSync(process.execPath, [
    "-e",
    `const { createRequire } = require("node:module");
     const { Prisma } = createRequire(process.argv[1])("@prisma/client");
     process.stdout.write(JSON.stringify(Prisma?.CourseSupportIncidentScalarFieldEnum ?? {}));`,
    resolve(checkout, "package.json")
  ], {
    cwd: checkout,
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
    shell: false,
    stdio: ["ignore", "pipe", "ignore"]
  });

  if (result.error || result.status !== 0) throw new Error("Generated Prisma client inspection failed.");
  return JSON.parse(result.stdout);
}

function loadPlaywrightFromCheckout(checkout) {
  const requireFromCheckout = createRequire(resolve(checkout, "package.json"));
  const playwrightModulePath = requireFromCheckout.resolve("@playwright/test");
  return requireFromCheckout(playwrightModulePath);
}

async function runInternalPlaywrightChromiumRuntimeSmoke(checkout) {
  if (typeof checkout !== "string" || checkout.trim().length === 0) {
    return false;
  }
  try {
    return await runPlaywrightChromiumRuntimeSmoke(
      loadPlaywrightFromCheckout(checkout)
    );
  } catch {
    return false;
  }
}

function resolveCheckoutPath(checkout) {
  try {
    return realpathSync(checkout);
  } catch {
    return resolve(checkout);
  }
}

function git(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "ignore"]
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === playwrightChromiumRuntimeSmokeFlag) {
    void runInternalPlaywrightChromiumRuntimeSmoke(process.argv[3]).then(
      (ready) => {
        process.exitCode = ready ? 0 : 1;
      },
      () => {
        process.exitCode = 1;
      }
    );
  } else {
    main();
  }
}
