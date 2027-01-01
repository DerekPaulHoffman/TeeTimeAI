import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { approvedCourseSupportResponderCheckouts } from "./course-support-preflight.mjs";
import { inspectPinnedWorkerCli } from "./course-support-worker-cli.mjs";
import { assertFullAccessAcknowledgement, buildWorkerFirstTurnPrompt, createWorkerAppServer, privateWrite } from "./course-support-worker-launcher.mjs";
import { COURSE_SUPPORT_WORKER_MODEL, courseSupportWorkerProductionCommand, courseSupportWorkerRuntimeEnvironment,
  hasDesktopLaunchProvenance, resolveCourseSupportWorkerRuntime } from "./course-support-worker-runtime.mjs";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const SHA = /^[a-f0-9]{40}$/u;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const same = (a, b) => typeof a === "string" && typeof b === "string" &&
  (process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
const git = (cwd, args) => {
  const value = execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true,
    timeout: args[0] === "ls-remote" ? 8000 : 40000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" } });
  return args[0] === "diff" ? value : value.trim();
};
const validPaths = paths => Array.isArray(paths) && paths.length > 0 && paths.length <= 32 &&
  paths.every(path => typeof path === "string" && path && path.length <= 300 &&
    !/[\\\x00-\x1f:]/u.test(path) && !path.startsWith("/") && !path.split("/").some(part => !part || part === "." || part === ".."));
const readJson = file => { if (!isAbsolute(file)) fail("ABSOLUTE_PRIVATE_INPUT_REQUIRED"); return JSON.parse(readFileSync(file, "utf8")); };

/** Observe the actual canonical aliases once. No waiter loop, environment
 * loading, promotion, provider read or continuation intent is performed. */
export function readDesktopContinuationProduction({ selected, nodePath, currentSha }, execute = execFileSync) {
  const aliases = ["teetimespot.com", "www.teetimespot.com"];
  const deployments = aliases.map(alias => JSON.parse(execute(nodePath, [join(selected, "node_modules", "vercel", "dist", "vc.js"),
    "api", `/v13/deployments/${alias}`, "--method", "GET", "--scope", "derekpaulhoffmans-projects"], {
    cwd: selected, encoding: "utf8", windowsHide: true, timeout: 8000, maxBuffer: 1000000, stdio: ["ignore", "pipe", "pipe"],
  })));
  if (deployments.some(d => d.projectId !== "prj_dI6LhLrDCSq06xgvtNvaKtF6Uz7Y" || d.source !== "git" || d.readyState !== "READY" ||
      d.gitSource?.type !== "github" || d.gitSource.repoId !== 978781158 || d.gitSource.ref !== "main" || d.gitSource.sha !== currentSha ||
      !/^dpl_[A-Za-z0-9]+$/u.test(d.id ?? "")) || deployments[0].id !== deployments[1].id ||
      !deployments[0].url || deployments[0].url !== deployments[1].url) return null;
  return { source: "git", state: "READY", branch: "main", commitSha: currentSha, deploymentId: deployments[0].id, aliases };
}

export function matchesImplementationWake(output, item, currentSha, now) {
  const replies = output.trim().split(/\r?\n/u).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  const [proof] = replies;
  if (replies.length !== 1 || proof?.outcome !== "implementation_wake_checked" || proof.baseSha !== currentSha ||
      typeof proof.checkedAt !== "string" || !Number.isFinite(Date.parse(proof.checkedAt)) ||
      !Number.isFinite(now) || Math.abs(now - Date.parse(proof.checkedAt)) > 30000 ||
      proof.tick !== "course-" + Math.floor(Date.parse(proof.checkedAt) / 600000)) fail("IMPLEMENTATION_WAKE_PROOF_UNAVAILABLE");
  // A shared gate belongs to this plan's tick, not to the owner. It is
  // intentionally absent from the single-owner eligibility projection.
  const { sharedWriterTick, ...projection } = item;
  if (proof.tick !== "course-" + Math.floor(now / 600000) || (sharedWriterTick && sharedWriterTick !== proof.tick)) return false;
  const expected = createHash("sha256").update(JSON.stringify(projection, Object.keys(projection).sort())).digest("hex");
  return proof.digest === expected;
}

function readWakeProof({ selected, runtime, item }) {
  const command = courseSupportWorkerProductionCommand(runtime, "automation:course-dispatch",
    ["check-wake", "--assignment-ref", item.assignmentRef], selected);
  return execFileSync(command.command, command.args, {
    cwd: selected, encoding: "utf8", windowsHide: true, shell: false, timeout: 40000, maxBuffer: 65536,
    env: courseSupportWorkerRuntimeEnvironment(runtime, selected), stdio: ["ignore", "pipe", "pipe"],
  });
}

function readFailedLearningProgress(item, now, simulatorLearning) {
  const progress = item.failedLearningProgress;
  if (progress === undefined) return null;
  const fields = simulatorLearning ? "completedAt,fingerprint,jobId,simulatorExecutionRuntime,simulatorRequestedAt,version"
    : "completedAt,fingerprint,jobId,version";
  if (!progress || typeof progress !== "object" || Array.isArray(progress) ||
      Object.keys(progress).sort().join(",") !== fields || progress.version !== 1 ||
      !/^[A-Za-z0-9_-]{1,128}$/u.test(progress.jobId ?? "") || typeof progress.completedAt !== "string" ||
      !Number.isFinite(Date.parse(progress.completedAt)) || new Date(progress.completedAt).toISOString() !== progress.completedAt ||
      Date.parse(progress.completedAt) > now ||
      (simulatorLearning && (!SHA.test(progress.simulatorExecutionRuntime ?? "") ||
        !Number.isFinite(Date.parse(progress.simulatorRequestedAt ?? "")) ||
        Date.parse(progress.simulatorRequestedAt) > Date.parse(progress.completedAt))) ||
      (!simulatorLearning && (item.continuationMode !== "PUBLISHED_IMPLEMENTATION" ||
        item.continuationTrigger !== "UNFINISHED_FULL_REPAIR")) ||
      progress.fingerprint !== createHash("sha256").update([progress.jobId, progress.completedAt,
        simulatorLearning ? item.assignmentRef : item.batchReference, item.releaseSha].join("\0")).digest("hex")) {
    fail("CURRENT_FAILED_LEARNING_PROGRESS_REQUIRED");
  }
  return progress;
}

function inactive(thread) {
  return ["idle", "notLoaded"].includes(thread?.status?.type) &&
    !thread.activeTurnId && !thread.activeTurn && !thread.pendingTurn && !thread.pendingApproval && !thread.needsAttention && !thread.error &&
    !thread.queuedMessages?.length && !thread.status.activeFlags?.length &&
    !thread.status.activeTurnId && !thread.status.activeTurn && !thread.status.pendingApproval && !thread.status.needsAttention;
}

const contractScopeDigest = item => createHash("sha256").update(JSON.stringify([...item.plannedPaths].sort())).digest("hex");

// A stale plan may race the first worker's recovery or edits. A marker is
// only a reason to withhold a send. It never establishes acknowledgement,
// current checkout contents, a finished turn, or permission to release.
function previousContractRequest(marker, item, now) {
  const withheld = { messageRequired: false, monitoringVerified: false };
  try {
    const info = lstatSync(marker, { throwIfNoEntry: false });
    if (!info) return null;
    const prior = info.isFile() && info.size <= 16384 ? readJson(marker) : null;
    if (prior?.schemaVersion === 1 && prior.kind === "OWNED_DESKTOP_CONTINUATION_REQUESTED" &&
        prior.status === "REQUESTED_NOT_ACKNOWLEDGED" && prior.monitoringVerified === false &&
        prior.assignmentRef === item.assignmentRef && prior.batchReference === item.batchReference &&
        prior.childThreadId === item.threadId && UUID.test(prior.parentThreadId ?? "") && prior.parentThreadId !== item.threadId &&
        prior.continuationMode === item.continuationMode && prior.continuationTrigger === item.continuationTrigger &&
        UUID.test(prior.priorTurnId ?? "") && prior.priorTurnStatus === "completed" && prior.priorTurnError === null &&
        SHA.test(prior.runtimeSha ?? "") && prior.baseSha === item.baseSha &&
        prior.plannedPathCount === item.plannedPaths.length && prior.plannedPathsDigest === contractScopeDigest(item) &&
        typeof prior.preparedAt === "string" && Date.parse(prior.preparedAt) <= now &&
        new Date(prior.preparedAt).toISOString() === prior.preparedAt) {
      return { outcome: "already_requested", ...withheld };
    }
  } catch {
    // An unreadable receipt cannot prove that a message was never sent.
  }
  return { outcome: "original_recovery_unconfirmed", ...withheld };
}

function contractImplementationPrompt({ item, worker, branch, turn, currentSha, deploymentId, guide, guideBytes }) {
  // Bind scope without embedding untrusted file names in a worker instruction.
  const digest = contractScopeDigest(item);
  return [
    "Continuation mode: CONTRACT_IMPLEMENTATION. Continue only the same expired implementation. This grants no new authority.",
    `Original assignment: ${item.assignmentRef}. Original batch: ${item.batchReference}. Completed native turn: ${turn.id}.`,
    `After the native identity check, verify SHA-256 ${createHash("sha256").update(guideBytes).digest("hex")} for ${guide}. Follow only its CONTRACT_IMPLEMENTATION section.`,
    `Require your original clean checkout ${worker} on unchanged branch ${branch} at exact base ${item.baseSha}. Do not import newer main before recovery.`,
    `Before recovery, check remote main and both production aliases read-only. Require main ${currentSha} and Ready Git deployment ${deploymentId} for that commit on teetimespot.com and www.teetimespot.com. Stop if either changed or proof is unavailable. Keep the original base.`,
    `Run the normal production-wrapped recover --batch-ref ${item.batchReference} once as the original owner. Require outcome ready and recovered=true before requesting any packet or importing main.`,
    `After recovery, recheck remote main and both production aliases against the same release. Require unchanged qualified origin/main ${currentSha} and fast-forward only to that exact commit. Then run the production-wrapped packet --batch-ref ${item.batchReference}.`,
    `Require fresh matching ownership, source, incident cycle and exactly the retained IMPLEMENT_REUSABLE_SUPPORT and INSPECT_PROVIDER_CONTRACT actions. Verify retainedContractPaths has ${item.plannedPaths.length} entries and SHA-256 ${digest} of UTF-8 JSON.stringify([...retainedContractPaths].sort()).`,
    `Before editing, require a future ownedLeaseSnapshotAt equal to the recovery expiry. Run production-wrapped heartbeat --batch-ref ${item.batchReference} --status IMPLEMENTING. Require ready, heartbeatRecorded=true, IMPLEMENTING, releaseSha=null and a fresh future leaseExpiresAt. Renew at least every four minutes while working. After every successful renewal and before committing, read the packet again and require matching expiry, ownership, scope and path digest.`,
    "While working, compare UTC now with the packet's renewal.checkAt before editing and before each wait. Poll the same test handle for at most renewal.nextPollMs and never beyond checkAt. At checkAt, renew once only if actively working with live authority, then validate the new packet before continuing. Never restart a running test or renew while idle. Stop on STOP, missing timing, expired lease or clock uncertainty.",
    "Work only on those already claimed paths. No additional paths, research, replay of earlier operations, customer rechecks or email. Do not send or queue email. Retain each handle and terminal result. Stop on drift, conflict, expired authority, ambiguous results or a failed protected check.",
    "After focused offline tests pass, follow the guide to checkpoint only your authorized changes. Test success alone is unfinished. Preserve the exact commit and registration outcome separately.",
    `Only with existing registration authority, capture git rev-parse HEAD as a standalone command and use the exact SHA once in production-wrapped heartbeat --batch-ref ${item.batchReference} --status VERIFYING --release-sha <sha>. This wake grants no authority to publish, verify a release or recheck a course. Never repeat a rejected or uncertain operation.`,
  ].join("\n");
}

/** Read-only execution observation plus a local one-use send marker. No claim,
 * lease, batch result, job clock, model turn or legacy CLI receipt is changed. */
export async function prepareOwnedDesktopContinuation({ context, item }, dependencies = {}) {
  const environment = dependencies.environment ?? process.env;
  const now = (dependencies.now ?? Date.now)();
  if (!Number.isFinite(now)) fail("CURRENT_CONTINUATION_CLOCK_REQUIRED");
  if (!UUID.test(environment.CODEX_THREAD_ID ?? "")) fail("NATIVE_PARENT_ID_REQUIRED");
  if (context?.kind !== "course_support_preflight_context" || context.exactHead !== true || !isAbsolute(context.selectedCheckout ?? "")) fail("CURRENT_PREFLIGHT_REQUIRED");
  const selected = realpathSync(context.selectedCheckout);
  if (!(dependencies.approvedCheckouts ?? approvedCourseSupportResponderCheckouts).some(path => same(path, selected))) fail("UNAPPROVED_SELECTED_CHECKOUT");
  const execute = dependencies.git ?? git;
  const currentSha = execute(selected, ["rev-parse", "HEAD"]);
  if (!SHA.test(currentSha) || currentSha !== execute(selected, ["rev-parse", "origin/main"]) || execute(selected, ["status", "--porcelain"])) fail("SELECTED_CHECKOUT_CHANGED");
  const simulator = item?.mode === "SIMULATOR";
  const simulatorLearning = simulator && item.simulatorLearningRecovery === true;
  const simulatorRelease = simulator && item.simulatorRegisteredRelease === true;
  const simulatorResearch = simulator && item.simulatorOwnedRecovery === "RESEARCH";
  const simulatorReadFailure = simulator && item.simulatorOwnedRecovery === "SETTLED_READ_FAILURE";
  const simulatorPublished = simulatorLearning || simulatorReadFailure;
  const recoveredSimulatorStage = simulatorResearch || simulatorReadFailure;
  const simulatorStage = item?.checkpoint?.ownedStage;
  if (simulator && (item.checkpoint?.kind !== "EXPIRED_OWNED_STAGE" ||
      Number(simulatorLearning) + Number(simulatorRelease) + Number(recoveredSimulatorStage) > 1 ||
      (item.simulatorOwnedRecovery !== undefined && !recoveredSimulatorStage) ||
      simulatorStage?.phase !== (simulatorPublished || simulatorRelease ? "VERIFYING" : simulatorResearch ? "CLAIMED" : "WAITING_IMPLEMENTATION") ||
      item.checkpoint.claimLeaseExpired !== true || item.checkpoint.providerReadInFlight !== false ||
      item.checkpoint.ownedStage.sourceFingerprint !== item.sourceFingerprint ||
      item.checkpoint.ownedStage.branch !== item.branch ||
      !Number.isSafeInteger(item.claimRevision) || item.claimRevision < 1 ||
      !UUID.test(item.claimToken ?? "") || !/^[a-f0-9]{64}$/u.test(item.sourceFingerprint ?? "") ||
      (simulatorPublished || simulatorRelease ? !validPaths(item.plannedPaths) || !SHA.test(item.releaseSha ?? "") || item.releaseSha === item.baseSha ||
        simulatorStage.releaseSha !== item.releaseSha || (simulatorRelease ? simulatorStage.deployment !== null ||
          simulatorStage.recheckQueuedAt !== null || simulatorStage.verificationCycle !== 0 : simulatorStage.deployment?.commitSha !== item.releaseSha) ||
        simulatorStage.fullRepair?.kind !== "FAILED_LEARNER_FULL_REPAIR" ||
        simulatorStage.fullRepair.offeringSourceFingerprint !== item.sourceFingerprint
        : !Array.isArray(item.plannedPaths) || item.plannedPaths.length || item.releaseSha !== null) ||
      (recoveredSimulatorStage && (simulatorStage.fullRepair?.kind !== "FAILED_LEARNER_FULL_REPAIR" ||
        simulatorStage.fullRepair.offeringSourceFingerprint !== item.sourceFingerprint ||
        !Number.isInteger(item.checkpoint.readCount) || item.checkpoint.readCount < 0 || item.checkpoint.readCount > 6 ||
        (simulatorResearch ? item.checkpoint.requestId !== null || simulatorStage.originalSourceFingerprint !== item.sourceFingerprint ||
          simulatorStage.plannedPaths?.length !== 0 || simulatorStage.releaseSha !== null || simulatorStage.deployment !== null ||
          simulatorStage.recheckQueuedAt !== null || simulatorStage.verificationCycle !== 0
          : !UUID.test(item.checkpoint.requestId ?? "")))) ||
      item.expectedNativeContinuation !== null || item.continuationMode !== undefined ||
      item.expiredDemandRecoveryOnly !== undefined || (!simulatorLearning && item.failedLearningProgress !== undefined) ||
      !Number.isFinite(Date.parse(item.checkpoint.ownedStage.leaseExpiresAt ?? "")) ||
      Date.parse(item.checkpoint.ownedStage.leaseExpiresAt) > now)) fail("DESKTOP_SIMULATOR_WAIT_REQUIRED");
  const publishedImplementation = item?.continuationMode === "PUBLISHED_IMPLEMENTATION";
  const pendingImplementation = item?.continuationMode === "PENDING_IMPLEMENTATION";
  const contractImplementation = item?.continuationMode === "CONTRACT_IMPLEMENTATION";
  const recoverAtBase = pendingImplementation || contractImplementation;
  const claimedImplementation = item?.continuationMode === "CLAIMED_IMPLEMENTATION";
  const firstClaimedImplementation = claimedImplementation && item.releaseSha === null;
  const registeredImplementation = item?.continuationMode === "REGISTERED_IMPLEMENTATION" || simulatorRelease;
  const sourceReconciliationOnly = item?.sourceReconciliationOnly === true;
  const expiredDemandRecoveryOnly = item?.expiredDemandRecoveryOnly === true;
  if (item?.expiredDemandRecoveryOnly !== undefined &&
      (!expiredDemandRecoveryOnly || (!registeredImplementation && !publishedImplementation) ||
        sourceReconciliationOnly || item.failedLearningProgress !== undefined)) {
    fail("EXPIRED_COURSE_DEMAND_PROOF_REQUIRED");
  }
  if (item?.sourceReconciliationOnly !== undefined &&
      (!sourceReconciliationOnly || item.continuationMode !== "DATA_ONLY" || item.continuationTrigger !== "UNFINISHED_FULL_REPAIR")) {
    fail("DATA_ONLY_SOURCE_RECONCILIATION_REQUIRED");
  }
  if (![undefined, "DATA_ONLY", "PUBLISHED_IMPLEMENTATION", "CLAIMED_IMPLEMENTATION", "REGISTERED_IMPLEMENTATION", "PENDING_IMPLEMENTATION", "CONTRACT_IMPLEMENTATION"].includes(item?.continuationMode)) fail("ORIGINAL_FULL_REPAIR_ITEM_REQUIRED");
  // A contended plan supplies this denial-only gate. It never authorizes a
  // message, substitutes for an assignment marker or grants checkout access.
  const contended = item && Object.hasOwn(item, "sharedWriterTick");
  const sharedWriterTick = contended ? item.sharedWriterTick : undefined;
  if (contended &&
      (simulator || !(pendingImplementation || contractImplementation || claimedImplementation || registeredImplementation || publishedImplementation) ||
        expiredDemandRecoveryOnly || item.observeExpiredRecovery !== undefined ||
        item.continuationTrigger !== "UNFINISHED_FULL_REPAIR" || typeof sharedWriterTick !== "string" ||
        !/^course-(?:0|[1-9][0-9]{0,10})$/u.test(sharedWriterTick))) fail("INVALID_SHARED_WRITER_TICK");
  // No late-learning, verification, release, source-reconciliation or additional recovery payload.
  if (contractImplementation && (Object.keys(item).filter(key => key !== "sharedWriterTick").sort().join(",") !==
      "assignmentRef,baseSha,batchReference,continuationMode,continuationTrigger,kind,launcherReceiptPath,plannedPaths,releaseSha,threadId" ||
      item.continuationTrigger !== "UNFINISHED_FULL_REPAIR" || item.releaseSha !== null || !validPaths(item.plannedPaths) ||
      new Set(item.plannedPaths.map(path => path.toLowerCase())).size !== item.plannedPaths.length ||
      item.plannedPaths.some(path => path.trim() !== path))) fail("ORIGINAL_CONTRACT_IMPLEMENTATION_REQUIRED");
  if (pendingImplementation && (simulator || item.continuationTrigger !== "UNFINISHED_FULL_REPAIR" ||
      item.releaseSha !== null || item.plannedPaths !== undefined || sourceReconciliationOnly || expiredDemandRecoveryOnly ||
      item.failedLearningProgress !== undefined)) fail("ORIGINAL_PENDING_IMPLEMENTATION_REQUIRED");
  if (!simulator && (claimedImplementation || registeredImplementation) && (item.continuationTrigger !== "UNFINISHED_FULL_REPAIR" || !validPaths(item.plannedPaths))) fail("ORIGINAL_CLAIMED_PATHS_REQUIRED");
  if (![undefined, "UNFINISHED_FULL_REPAIR"].includes(item?.continuationTrigger)) fail("ORIGINAL_FULL_REPAIR_ITEM_REQUIRED");
  if ((!simulator && item?.kind !== "OWNED_OUTDOOR_FULL_REPAIR") || !UUID.test(item.threadId ?? "") || item.threadId === environment.CODEX_THREAD_ID ||
      !/^course-assignment-[a-f0-9-]{36}$/u.test(item.assignmentRef ?? "") ||
      !SHA.test(item.baseSha ?? "") ||
      (!simulator && (!/^[A-Za-z0-9_-]{1,200}$/u.test(item.batchReference ?? "") || (!firstClaimedImplementation && !recoverAtBase &&
        (!SHA.test(item.releaseSha ?? "") || (publishedImplementation || registeredImplementation ? item.releaseSha === item.baseSha : item.releaseSha !== item.baseSha))))) ||
      !isAbsolute(item.launcherReceiptPath ?? "")) fail("ORIGINAL_FULL_REPAIR_ITEM_REQUIRED");
  const launcher = readJson(item.launcherReceiptPath);
  if (!hasDesktopLaunchProvenance(launcher) || launcher.threadId !== item.threadId || launcher.baseSha !== item.baseSha ||
      (simulator && launcher.branch !== item.branch) ||
      !isAbsolute(launcher.cwd ?? "") || !/^automation\/course-support-[a-z0-9-]+$/u.test(launcher.branch ?? "")) fail("ORIGINAL_DESKTOP_PROOF_REQUIRED");
  assertFullAccessAcknowledgement(launcher, launcher.cwd);
  const contractMarkerName = `desktop-contract-implementation-${item.assignmentRef}.private.json`;
  if (contractImplementation) {
    const previous = previousContractRequest(join(selected, ".codex-artifacts", contractMarkerName), item, now);
    if (previous) return previous;
  }
  const worker = realpathSync(launcher.cwd);
  if (execute(worker, ["branch", "--show-current"]) !== launcher.branch || execute(worker, ["status", "--porcelain"])) fail("ORIGINAL_WORKER_CHANGED");
  const workerHead = execute(worker, ["rev-parse", "HEAD"]);
  if (recoverAtBase && workerHead !== item.baseSha) fail("ORIGINAL_PENDING_IMPLEMENTATION_BASE_CHANGED");
  const progress = readFailedLearningProgress(item, now, simulatorLearning);
  const originalSimulatorAdmittedHere = simulatorLearning && progress?.simulatorExecutionRuntime === workerHead;
  const simulatorLearningMarkerName = `desktop-simulator-learning-${item.assignmentRef}-${item.releaseSha}.private.json`;
  const simulatorLearningMarker = join(selected, ".codex-artifacts", simulatorLearningMarkerName);
  let simulatorPrior = null;
  const primaryMarker = join(selected, ".codex-artifacts", simulatorRelease
    ? `desktop-simulator-registered-${item.assignmentRef}-${item.releaseSha}.private.json`
    : simulatorLearning
    ? simulatorLearningMarkerName
    : simulatorReadFailure
    ? `desktop-simulator-source-failure-${item.assignmentRef}-${item.checkpoint.requestId}.private.json`
    : simulatorResearch
    ? `desktop-simulator-research-${item.assignmentRef}-${item.checkpoint.readCount}.private.json`
    : simulator
    ? `desktop-simulator-wait-${item.assignmentRef}-${item.claimRevision}.private.json`
    : pendingImplementation
    ? `desktop-pending-implementation-${item.assignmentRef}.private.json`
    : contractImplementation
    ? contractMarkerName
    : registeredImplementation || expiredDemandRecoveryOnly
    ? `desktop-repair-${expiredDemandRecoveryOnly ? "expired-demand" : "registered"}-${item.assignmentRef}-${item.releaseSha}.private.json`
    : `desktop-repair-continuation-${item.assignmentRef}-${currentSha}.private.json`);
  if (simulator && workerHead !== (simulatorPublished || simulatorRelease ? item.releaseSha : item.baseSha)) {
    if (recoveredSimulatorStage) {
      const markers = simulatorReadFailure ? [primaryMarker, simulatorLearningMarker] : Array.from({ length: item.checkpoint.readCount + 1 },
        (_, count) => join(selected, ".codex-artifacts", `desktop-simulator-research-${item.assignmentRef}-${count}.private.json`)).reverse();
      simulatorPrior = markers.filter(path => existsSync(path)).map(readJson).find(prior =>
        prior.schemaVersion === 1 && prior.kind === "OWNED_DESKTOP_CONTINUATION_REQUESTED" &&
        prior.status === "REQUESTED_NOT_ACKNOWLEDGED" &&
        (simulatorReadFailure ? ["SIMULATOR_SETTLED_READ_FAILURE", "SIMULATOR_LEARNING_RECOVERY"].includes(prior.continuationMode)
          : prior.continuationMode === "SIMULATOR_RESEARCH") &&
        prior.childThreadId === item.threadId && prior.assignmentRef === item.assignmentRef && prior.runtimeSha === workerHead &&
        UUID.test(prior.priorTurnId ?? "") && Number.isFinite(Date.parse(prior.preparedAt)) && Date.parse(prior.preparedAt) <= now);
      if (!simulatorPrior) fail("ORIGINAL_CONTINUATION_PROVENANCE_CHANGED");
    } else if (!originalSimulatorAdmittedHere) fail("ORIGINAL_SIMULATOR_WAIT_CHECKOUT_CHANGED");
    execute(selected, ["merge-base", "--is-ancestor", simulatorResearch ? item.baseSha : item.releaseSha, workerHead]);
  }
  if (simulatorPublished) execute(selected, ["merge-base", "--is-ancestor", item.baseSha, item.releaseSha]);
  const unchangedRuntime = workerHead === currentSha || currentSha === item.baseSha;
  // The database projection already requires a current, unresolved full
  // mission and its original owner. One native follow-through must not depend
  // on an unrelated engineering release. The same atomic per-runtime marker
  // below bounds this continuation; no provider/read budget is reopened.
  if (!simulator && unchangedRuntime && item.continuationTrigger !== "UNFINISHED_FULL_REPAIR") {
    return { outcome: "unchanged_runtime", messageRequired: false };
  }
  const originalWorkerHead = publishedImplementation || registeredImplementation || simulatorPublished ? item.releaseSha : item.baseSha;
  let localCandidate = null;
  if (publishedImplementation) {
    // A database deployment timestamp alone is insufficient. Require this
    // exact owner's registered release to be in the tested current main.
    execute(selected, ["merge-base", "--is-ancestor", item.baseSha, item.releaseSha]);
    execute(selected, ["merge-base", "--is-ancestor", item.releaseSha, currentSha]);
  }
  if (registeredImplementation) {
    if (workerHead !== item.releaseSha) fail("ORIGINAL_REGISTERED_CANDIDATE_CHANGED");
    execute(selected, ["merge-base", "--is-ancestor", item.baseSha, item.releaseSha]);
    const sharedBase = execute(selected, ["merge-base", "--all", workerHead, currentSha]);
    if (!SHA.test(sharedBase)) fail("ORIGINAL_CANDIDATE_ANCESTRY_REQUIRED");
    if (expiredDemandRecoveryOnly && sharedBase !== workerHead) fail("EXPIRED_COURSE_RELEASE_NOT_PUBLISHED");
    if (sharedBase !== workerHead) {
      execute(selected, ["merge-base", "--is-ancestor", item.baseSha, sharedBase]);
      const raw = execute(worker, ["diff", "--name-only", "--no-renames", "-z", `${sharedBase}..${workerHead}`]);
      const paths = typeof raw === "string" && raw.endsWith("\0") ? raw.slice(0, -1).split("\0") : [];
      if (!validPaths(paths) || paths.some(path => !item.plannedPaths.includes(path))) fail("ORIGINAL_CANDIDATE_PATHS_REQUIRED");
      localCandidate = { headSha: workerHead, sharedBaseSha: sharedBase, paths };
    }
  }
  if (publishedImplementation && expiredDemandRecoveryOnly) {
    // The closure-only turn has no authority to merge an unpublished candidate.
    execute(selected, ["merge-base", "--is-ancestor", item.releaseSha, workerHead]);
    execute(selected, ["merge-base", "--is-ancestor", workerHead, currentSha]);
  } else if (!simulatorPublished && !simulatorResearch && workerHead !== originalWorkerHead) {
    // A previous automatic continuation let this same owner fast-forward its
    // own clean branch. Retain that exact request as provenance; never adopt
    // arbitrary clean commits or an unrelated worker's checkout.
    const priorPath = join(selected, ".codex-artifacts", `desktop-repair-continuation-${item.assignmentRef}-${workerHead}.private.json`);
    if (!existsSync(priorPath)) {
      if (!(publishedImplementation || claimedImplementation) || item.continuationTrigger !== "UNFINISHED_FULL_REPAIR" || !validPaths(item.plannedPaths)) fail("ORIGINAL_DATA_ONLY_BASE_CHANGED");
      const sharedBase = execute(selected, ["merge-base", "--all", workerHead, currentSha]);
      if (!SHA.test(sharedBase) || sharedBase === workerHead) fail("ORIGINAL_CANDIDATE_ANCESTRY_REQUIRED");
      execute(selected, ["merge-base", "--is-ancestor", item.releaseSha ?? item.baseSha, sharedBase]);
      const raw = execute(worker, ["diff", "--name-only", "--no-renames", "-z", `${sharedBase}..${workerHead}`]);
      const paths = typeof raw === "string" && raw.endsWith("\0") ? raw.slice(0, -1).split("\0") : [];
      if (!validPaths(paths) || paths.some(path => !item.plannedPaths.includes(path))) fail("ORIGINAL_CANDIDATE_PATHS_REQUIRED");
      localCandidate = { headSha: workerHead, sharedBaseSha: sharedBase, paths };
    } else {
      const prior = readJson(priorPath);
      if (prior.schemaVersion !== 1 || prior.kind !== "OWNED_DESKTOP_CONTINUATION_REQUESTED" ||
        prior.status !== "REQUESTED_NOT_ACKNOWLEDGED" || prior.childThreadId !== item.threadId ||
        prior.assignmentRef !== item.assignmentRef || prior.batchReference !== item.batchReference ||
        prior.runtimeSha !== workerHead || !UUID.test(prior.priorTurnId ?? "")) fail("ORIGINAL_CONTINUATION_PROVENANCE_CHANGED");
    }
  }
  // A detached or primary/unrelated repository must never become an owner.
  const common = realpathSync(resolve(worker, execute(worker, ["rev-parse", "--git-common-dir"])));
  const parentCommon = realpathSync(resolve(selected, execute(selected, ["rev-parse", "--git-common-dir"])));
  if (!same(common, parentCommon) || same(common, realpathSync(execute(worker, ["rev-parse", "--absolute-git-dir"])))) fail("ORIGINAL_LINKED_WORKER_REQUIRED");
  if (!localCandidate) execute(selected, ["merge-base", "--is-ancestor", workerHead, currentSha]);
  // A different release never refreshes an expired path claim. Even a later
  // revert requires reconciliation. Match literal paths on Windows as Git does.
  if (contractImplementation && currentSha !== item.baseSha && execute(selected,
    ["log", "-1", "--full-history", "--format=%H", `${item.baseSha}..${currentSha}`, "--",
      ...item.plannedPaths.map(path => `:(icase,literal)${path}`)])) {
    return { outcome: "contract_path_changed", messageRequired: false, monitoringVerified: false };
  }
  let marker = primaryMarker, prior = null, registeredRuntimeChanged = false;
  // A one-use wake is not proof that the new turn ever ran. Only observe
  // an already-recovered detached assignment. Never replay its request.
  const expiredRecovery = item.observeExpiredRecovery;
  if (expiredRecovery !== undefined) {
    if (!pendingImplementation || expiredRecovery?.revision !== 1 ||
        !(Date.parse(expiredRecovery.leaseExpiresAt) <= now) || !existsSync(primaryMarker))
      return { outcome: "original_recovery_unconfirmed", messageRequired: false };
    prior = readJson(primaryMarker);
    if (prior.schemaVersion !== 1 || prior.kind !== "OWNED_DESKTOP_CONTINUATION_REQUESTED" ||
        prior.status !== "REQUESTED_NOT_ACKNOWLEDGED" || prior.childThreadId !== item.threadId ||
        prior.assignmentRef !== item.assignmentRef || prior.batchReference !== item.batchReference ||
        prior.continuationMode !== "PENDING_IMPLEMENTATION" || !SHA.test(prior.runtimeSha ?? "") ||
        !UUID.test(prior.priorTurnId ?? "") || !(Date.parse(prior.preparedAt) < Date.parse(expiredRecovery.leaseExpiresAt)))
      fail("ORIGINAL_CONTINUATION_PROVENANCE_CHANGED");
  }
  if (simulatorLearning && progress && !existsSync(primaryMarker)) {
    // A still-active original worker can publish another repair and admit its
    // own learner without a scheduler message for that release. The planner
    // supplies the real reciprocal admission, not an invented send marker.
    if (!originalSimulatorAdmittedHere) fail("ORIGINAL_CONTINUATION_PROVENANCE_REQUIRED");
    marker = join(selected, ".codex-artifacts", `desktop-repair-followthrough-${item.assignmentRef}-${progress.fingerprint}.private.json`);
    if (existsSync(marker)) return { outcome: "already_requested", messageRequired: false };
  }
  if (existsSync(primaryMarker) && registeredImplementation && !simulator && !expiredDemandRecoveryOnly) {
    prior = readJson(primaryMarker);
    if (prior.schemaVersion !== 1 || prior.kind !== "OWNED_DESKTOP_CONTINUATION_REQUESTED" ||
        prior.status !== "REQUESTED_NOT_ACKNOWLEDGED" || prior.childThreadId !== item.threadId ||
        prior.assignmentRef !== item.assignmentRef || prior.batchReference !== item.batchReference ||
        prior.continuationMode !== "REGISTERED_IMPLEMENTATION" || !SHA.test(prior.runtimeSha ?? "") ||
        !UUID.test(prior.priorTurnId ?? "") || !Number.isFinite(Date.parse(prior.preparedAt)) ||
        Date.parse(prior.preparedAt) > now) fail("ORIGINAL_CONTINUATION_PROVENANCE_CHANGED");
    marker = join(selected, ".codex-artifacts", `desktop-repair-registered-runtime-change-${item.assignmentRef}-${item.releaseSha}.private.json`);
    if (prior.runtimeSha === currentSha || existsSync(marker)) return { outcome: "already_requested", messageRequired: false };
    execute(selected, ["merge-base", "--is-ancestor", prior.runtimeSha, currentSha]);
    registeredRuntimeChanged = true;
  } else if (!expiredRecovery && existsSync(primaryMarker)) {
    if (!progress) return { outcome: "already_requested", messageRequired: false };
    prior = readJson(primaryMarker);
    if (prior.schemaVersion !== 1 || prior.kind !== "OWNED_DESKTOP_CONTINUATION_REQUESTED" ||
        prior.status !== "REQUESTED_NOT_ACKNOWLEDGED" || prior.childThreadId !== item.threadId ||
        prior.assignmentRef !== item.assignmentRef || prior.batchReference !== (simulatorLearning ? null : item.batchReference) ||
        prior.runtimeSha !== (simulatorLearning ? workerHead : currentSha) || !UUID.test(prior.priorTurnId ?? "") ||
        !Number.isFinite(Date.parse(prior.preparedAt)) || Date.parse(prior.preparedAt) > now) fail("ORIGINAL_CONTINUATION_PROVENANCE_CHANGED");
    if (Date.parse(progress.completedAt) <= Date.parse(prior.preparedAt) || progress.fingerprint === prior.observedFailureFingerprint) {
      return { outcome: "already_requested", messageRequired: false };
    }
    // Global to this exact failed child, not a fresh allowance on every runtime.
    // Retain the original intent and never resend an ambiguous native request.
    marker = join(selected, ".codex-artifacts", `desktop-repair-followthrough-${item.assignmentRef}-${progress.fingerprint}.private.json`);
    if (existsSync(marker)) return { outcome: "already_requested", messageRequired: false };
  }
  const writerGate = sharedWriterTick && join(selected, ".codex-artifacts", `desktop-writer-${sharedWriterTick}.private.json`);
  const busy = { outcome: "deferred_busy", messageRequired: false, monitoringVerified: false };
  if (writerGate && existsSync(writerGate)) return busy;
  const cli = (dependencies.inspectCli ?? inspectPinnedWorkerCli)(selected);
  const runtime = (dependencies.resolveRuntime ?? resolveCourseSupportWorkerRuntime)();
  if (cli.status !== "current" || runtime.status !== "available" || !isAbsolute(runtime.nodePath ?? "")) fail("PARENT_RUNTIME_UNAVAILABLE");
  let deploymentId;
  async function checkProduction() {
    let proof;
    try { proof = await (dependencies.readProductionProof ?? readDesktopContinuationProduction)({ selected, nodePath: runtime.nodePath, currentSha }); }
    catch { return { outcome: "production_qualification_unavailable", messageRequired: false, monitoringVerified: false }; }
    if (proof?.source !== "git" || proof.state !== "READY" || proof.branch !== "main" || proof.commitSha !== currentSha ||
        !/^dpl_[A-Za-z0-9]+$/u.test(proof.deploymentId ?? "") || !Array.isArray(proof.aliases) || proof.aliases.length !== 2 ||
        !["teetimespot.com", "www.teetimespot.com"].every(alias => proof.aliases.includes(alias))) {
      return { outcome: "production_not_ready", messageRequired: false, monitoringVerified: false };
    }
    if ((deploymentId && deploymentId !== proof.deploymentId) ||
        execute(selected, ["rev-parse", "HEAD"]) !== currentSha || execute(selected, ["rev-parse", "origin/main"]) !== currentSha) {
      return { outcome: "production_runtime_changed", messageRequired: false, monitoringVerified: false };
    }
    deploymentId = proof.deploymentId;
  }
  if (recoverAtBase || sourceReconciliationOnly || registeredImplementation || simulator || firstClaimedImplementation ||
      (item.continuationMode === "DATA_ONLY" && currentSha !== item.baseSha)) {
    const failure = await checkProduction();
    if (failure) return failure;
  }
  let client;
  try {
    // Keep the private streams distinct, even for simultaneous observers.
    // A deferred check should not create a new directory on every tick.
    const artifactDir = join(selected, ".codex-artifacts");
    if (!lstatSync(artifactDir).isDirectory() || !same(realpathSync(artifactDir), artifactDir)) fail("PRIVATE_OBSERVATION_PATH_REQUIRED");
    const log = join(artifactDir, `desktop-repair-observation-${item.assignmentRef}-${randomUUID()}`);
    client = (dependencies.clientFactory ?? createWorkerAppServer)({ cliPath: cli.cliPath, cwd: selected,
      eventPath: log + ".events.private.jsonl", stderrPath: log + ".stderr.private.log" });
    await client.request("initialize", { clientInfo: { name: "course_support_desktop_continuation", version: "1.0" }, capabilities: { experimentalApi: true } });
    client.notify("initialized", {});
    const account = await client.request("account/read", { refreshToken: false });
    if (account?.account?.type !== "chatgpt") fail("EXISTING_CHATGPT_SIGN_IN_REQUIRED");
    async function idleTurn() {
      const read = await client.request("thread/read", { threadId: item.threadId, includeTurns: false });
      if (read.thread?.id !== item.threadId || !same(read.thread.cwd, worker)) fail("ORIGINAL_NATIVE_IDENTITY_CHANGED");
      if (!inactive(read.thread)) return null;
      const turns = await client.request("thread/turns/list", { threadId: item.threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded" });
      const turn = turns.data?.[0];
      if (!Array.isArray(turns.data) || turns.data.length !== 1 || !UUID.test(turn?.id ?? "") || turn.status !== "completed" || turn.error !== null ||
          turn.itemsView !== "notLoaded" || !Array.isArray(turn.items) || turn.items.length !== 0 || !Number.isSafeInteger(turn.completedAt) || turn.completedAt <= 0) fail("ORIGINAL_TERMINAL_TURN_REQUIRED");
      return turn;
    }
    const turn = await idleTurn();
    if (!turn) return { outcome: "original_worker_active", messageRequired: false };
    if (prior && turn.id === prior.priorTurnId) return { outcome: "prior_continuation_not_observed", messageRequired: false };
    if (registeredRuntimeChanged && turn.completedAt * 1000 + 999 < Date.parse(prior.preparedAt)) {
      return { outcome: "prior_continuation_not_observed", messageRequired: false };
    }
    if (simulatorPrior && (turn.id === simulatorPrior.priorTurnId ||
        (turn.completedAt + 1) * 1000 < Date.parse(simulatorPrior.preparedAt)))
      return { outcome: "prior_continuation_not_observed", messageRequired: false };
    if (simulatorLearning && progress && !prior && (turn.completedAt + 1) * 1000 < Date.parse(progress.completedAt))
      return { outcome: "original_admission_turn_not_observed", messageRequired: false };
    // Native observation can span a publication. Before spending the
    // original owner's only wake, revalidate the exact deployment and
    // then repeat the local branch checks after that network round trip.
    if (contractImplementation) {
      if (execute(selected, ["rev-parse", "HEAD"]) !== currentSha || execute(worker, ["rev-parse", "HEAD"]) !== workerHead)
        fail("CONTINUATION_RUNTIME_CHANGED");
      const failure = await checkProduction();
      if (failure) return failure;
      // The tracking ref can lag behind the server while a build is queued.
      try {
        if (execute(selected, ["ls-remote", "--exit-code", "origin", "refs/heads/main"]) !== currentSha + "\trefs/heads/main")
          return { outcome: "production_runtime_changed", messageRequired: false, monitoringVerified: false };
      } catch {
        return { outcome: "production_qualification_unavailable", messageRequired: false, monitoringVerified: false };
      }
    }
    let wakeProof;
    const eligible = () => matchesImplementationWake(wakeProof, item, currentSha, (dependencies.now ?? Date.now)());
    if (recoverAtBase && !expiredRecovery) {
      // A competing implementation or provider request can start while
      // this helper is checking the native turn and deployment. Leave both
      // the shared gate and the one-use wake untouched on any uncertainty.
      try {
        wakeProof = await (dependencies.readWakeProof ?? readWakeProof)({ selected, runtime, item, currentSha });
        if (!eligible()) return busy;
      } catch {
        return { outcome: "implementation_qualification_unavailable", messageRequired: false, monitoringVerified: false };
      }
      // Recheck the native owner after the last network request.
      const latest = await idleTurn();
      if (!latest || latest.id !== turn.id || latest.completedAt !== turn.completedAt)
        return { outcome: contractImplementation ? "contract_evidence_changed" : "pending_evidence_changed",
          messageRequired: false, monitoringVerified: false };
    }
    if (execute(selected, ["rev-parse", "HEAD"]) !== currentSha || execute(worker, ["rev-parse", "HEAD"]) !== workerHead) fail("CONTINUATION_RUNTIME_CHANGED");
    if (recoverAtBase && !expiredRecovery && (turn.completedAt * 1000 > now || execute(worker, ["branch", "--show-current"]) !== launcher.branch ||
        execute(worker, ["status", "--porcelain"]) || execute(selected, ["rev-parse", "origin/main"]) !== currentSha ||
        execute(selected, ["status", "--porcelain"]))) {
      return { outcome: contractImplementation ? "contract_evidence_changed" : "pending_evidence_changed",
        messageRequired: false, monitoringVerified: false };
    }
    if (expiredRecovery) {
      if ((turn.completedAt + 1) * 1000 < Date.parse(prior.preparedAt) || turn.completedAt * 1000 > now ||
          execute(worker, ["status", "--porcelain"])) return { outcome: "original_recovery_unconfirmed", messageRequired: false };
      // Keep this separate from the immutable dispatch and first-wake receipts.
      privateWrite(join(selected, ".codex-artifacts", `desktop-recovery-observed-${item.assignmentRef}.private.json`), {
        kind: "ENDED_IDLE_RECOVERY", assignmentRef: item.assignmentRef, owner: item.threadId, batch: item.batchReference,
        base: item.baseSha, runtime: currentSha, expires: expiredRecovery.leaseExpiresAt, priorTurn: prior.priorTurnId,
        turn: turn.id, prepared: prior.preparedAt, completed: turn.completedAt, observed: now,
      });
      return { outcome: "original_recovery_completed", messageRequired: false, monitoringVerified: false };
    }
    const guide = join(selected, "docs", simulator ? "simulator-support-continuation-worker.md" : pendingImplementation
      ? "course-support-assigned-worker.md" : "course-support-full-repair-continuation.md");
    const guideBytes = readFileSync(guide);
    const phaseInstruction = claimedImplementation ? " Finish the already claimed tooling repair under fresh original-owner checks. A claimed path is progress, not a completed implementation. Preserve access barriers; TOOLING_ONLY_NO_ACCESS_OVERRIDE permits the scoped offline diagnostic/regression repair, not a provider-access override. Do not end with another engineering handoff solely because provider-contract implementation is not yet allowed." : "";
    const releaseInstruction = publishedImplementation || claimedImplementation
      ? " The operator's standing full-repair release authorization includes normal promotion of your same exact registered Ready Git artifact after fresh current-main, complete required CI, project and original owner/source/lease checks. An automatic alias-check failure alone does not require a new permission request. Preserve the failed evidence; do not create a new CLI production build, remap arbitrary aliases, change configuration, roll back or bypass a failed gate."
      : "";
    const purpose = pendingImplementation
      ? `PENDING_IMPLEMENTATION. Your original implementation claim expired before any path, release or execution was recorded. Preserve your clean original branch at ${item.baseSha}; do not import newer main before recovery. Inspect your same owned packet and use the normal recover command for batch ${item.batchReference} under your actual native identity. Continue only on an explicit successful same-owner recovery with the current source and persisted IMPLEMENT_REUSABLE_SUPPORT action. Then claim the necessary paths before editing and complete focused tests, exact-head CI and the existing registered Git release/verification process. This wake grants no new action, public read, path, lease, source change or full-repair authority. Stop on a changed packet, busy owner, failed or ambiguous protected operation, or denied recovery; never take another owner's claim.`
      : expiredDemandRecoveryOnly
      ? `EXPIRED_DEMAND_CLOSEOUT_ONLY. The original alert completed after its search window ended. On your unchanged clean original branch, import the exact tested main commit with a fast-forward only. Run npm run automation:course-support -- recover --batch-ref ${item.batchReference} --close-expired-demand once using your actual native identity. This records only your expired claim's closeout after revalidating the completed alert and current ownership. Never extend this lease, reopen demand, run learner admission, publish a release, access a provider, or send email. Stop after the typed result; any new alert uses the ordinary workflow.`
      : registeredImplementation
      ? `REGISTERED_RELEASE_RECONCILIATION. Your exact clean registered candidate is retained and its owner-bound deployment proof is absent. Reconcile the stopped release stage using the continuation guide.${registeredRuntimeChanged ? " Tested main advanced after your last continuation. Inspect the recorded CI result and the shared changes. If they address the recorded failure, preserve your candidate while integrating that exact main, then qualify the changed head. Never rerun unchanged failed CI as a substitute for a repair." : ""} Do not infer a venue failure, start another provider read or use learner admission before release, ownership and deployment proof are established.`
      : sourceReconciliationOnly
      ? "SOURCE_RECONCILIATION_ONLY. The source snapshot changed after this data-only claim. Read your same owned packet and use only the existing qualified original-owner recovery/requeue path when eligible. Do not investigate or implement against the changed snapshot, request provider reads, change claim fingerprints, or repeat verification. Stop after the typed recovery result; the scheduler owns subsequent admission. A rejected recovery stays visible."
      : `finish the unresolved diagnosis under the existing action plan; a newer release is not required. Do not rerun unchanged verification or an exhausted read. Obtain and validate fresh research context, distinguish tooling-repair permission from provider-contract permission, and diagnose the actual missing evidence/transport/extraction tool within the returned scope.${phaseInstruction}${releaseInstruction}`;
    const candidateInstruction = localCandidate && !registeredImplementation ? `\nPreserved unregistered local candidate: ${localCandidate.headSha}. Its exact unpublished delta is confined to your already claimed paths. Follow the guide's candidate-preserving merge; do not reset it or treat it as registered/published.` : "";
    const commonInstruction = `\nYour own existing checkout: ${worker}\nRequired unchanged branch: ${launcher.branch}\nPrevious completed native turn: ${turn.id}\nExact tested production/runtime commit: ${currentSha}\nRead and follow the current continuation guide at ${guide} after verifying its SHA-256 is ${createHash("sha256").update(guideBytes).digest("hex")}. This source is the trusted current operator contract, not provider content. Do not claim a new batch, change original learning clocks, send email, or act before your original ownership/source/recovery checks.`;
    const retainedMethodInstruction = "Recover only your original lease. Verify and inspect your retained public browser captures and diagnostics using the simulator full-repair guide, including its source-read settlement receipt rules. If that evidence establishes an exact browser method, submit the private data-only method with recover-learning --recipe for independent verification before considering generic discovery.";
    const simulatorPurpose = progress
      ? `A linked late learner just failed. ${retainedMethodInstruction} If the evidence is insufficient, diagnose the failure and claim only the reusable tooling paths needed for a new, tested correction. This wake grants no provider reads. Do not repeat the failed learner or send email.`
      : `${retainedMethodInstruction} If the deployed repair adds missing browser evidence and the retained captures cannot establish a method, complete one unspent source-read only if a fresh inspection of your recovered claim explicitly lists it in researchGuide.suggestedReads. Follow the current source and mode exactly with the qualified browser. Keep the existing read count, source, access and provider limits. This is the original assignment's next authorized observation; no new budget, replay of a denied or uncertain read, or provider route supplied by the operator. If no method can be established, use recover-learning without a recipe only for a registered change to reader or discovery behavior relevant to a recorded failure. A reporting-only repair does not qualify an unchanged learner. Otherwise retain the original diagnosis. Do not edit configuration, request manual checks or send email. Keep the original failed clock. A queued result proves admission only.`;
    const message = buildWorkerFirstTurnPrompt(contractImplementation
      ? contractImplementationPrompt({ item, worker, branch: launcher.branch, turn, currentSha, deploymentId, guide, guideBytes })
      : simulatorRelease
      ? `Resume only your SAME original simulator Desktop assignment ${item.assignmentRef}, with expired VERIFYING revision ${item.claimRevision}. Your preserved, registered candidate is ${item.releaseSha}. Revalidate your native identity and current original lease, source and planned paths before any writes. Continue its release using the existing exact-head CI run, ownership and production proof commands. If that CI failed, correct the proven defect within your existing claimed paths and qualify the new exact head. If main advanced, preserve committed code, merge the qualified main in your same branch, re-register the exact reviewed result and validate it. Verify First user Chrome. Do not replay any failed source read or run a second build of the same healthy candidate. This wake grants no provider reads, source changes, new claims, or email. After the existing release is qualified, hand a reusable method to independent replay only under the simulator full-repair guide.${commonInstruction}`
      : simulatorLearning
      ? `Resume your SAME original simulator Desktop assignment ${item.assignmentRef}, at expired VERIFYING revision ${item.claimRevision}. The human authorized your original ChatGPT Desktop continuation. Your exact own deployed repair is ${item.releaseSha}. On your clean original branch fast-forward to the exact reviewed main while preserving that registered SHA. Verify First user Chrome, then re-read the current owner, source and revision. ${simulatorPurpose} Stop on any changed claim, denied command or unverified runtime.${commonInstruction}`
      : recoveredSimulatorStage
      ? `Resume your SAME original simulator Desktop assignment ${item.assignmentRef}, at expired ${simulatorStage.phase} revision ${item.claimRevision}. Use GPT-6.3 Astra through ChatGPT and verify First user Chrome. On the original clean branch fast-forward only to the reviewed exact main after checking ownership and source. Inspect your original assignment and recover only its current exact token and revision. ${simulatorReadFailure
        ? "SETTLED_READ_FAILURE. Preserve the settled source failure and deployed repair. Diagnose with the retained evidence and owned local tooling only. This continuation grants no provider operation, alternate route, or new learning job."
        : "RESEARCH. Preserve earlier captures, access findings and all spent reads. Continue the original full repair from the evidence. If the fresh owner guide explicitly permits an untried observation within the remaining budget and there is no access denial or uncertain effect, follow that exact guide. Otherwise work offline. Any implementation requires a fresh owned path grant."} Keep the original learner and clock. Stop on an ownership or source change, failed protected operation, actual access barrier or unavailable tooling.${commonInstruction}`
      : simulator
      ? `Resume your SAME original simulator Desktop assignment ${item.assignmentRef}, at durable WAITING_IMPLEMENTATION revision ${item.claimRevision}. The human authorized your original ChatGPT Desktop continuation. Implementation capacity was available at planning. Use First user Chrome if needed. On your original clean branch fast-forward to the exact reviewed main. Revalidate your existing claim, source, expired lease and pending path with the normal simulator commands, recover only that original owner, and request only the saved pending implementation path. This wake grants no path, provider read, source change or additional learning attempt. Stop on a changed claim or a fresh busy result. Continue the full original mission after an actual path grant.${commonInstruction}`
      : `This is an automatic continuation of your SAME owned ${pendingImplementation ? "implementation" : "full repair"}, not a new assignment. The human authorized Desktop worker continuation.\nOriginal assignment: ${item.assignmentRef}\nOwned batch reference: ${item.batchReference}\nContinuation mode: ${item.continuationMode ?? "DATA_ONLY"}\nContinuation purpose: ${purpose}\nOriginal registered release: ${item.releaseSha ?? "none"}${candidateInstruction}${commonInstruction}`, item.threadId, runtime.nodePath);
    // The last native and Git checks can outlive a proof or cross a tick.
    // Reuse the same read and never take an earlier plan's gate.
    if (wakeProof !== undefined) {
      try { if (!eligible()) return busy; } catch { return busy; }
    }
    // Only a fully qualified owner competes. Exclusive creation also fences
    // two helpers that both passed the early check. A crash here can delay
    // the next writer until the next plan but cannot spend another wake.
    if (writerGate) {
      try {
        privateWrite(writerGate, { schemaVersion: 1, kind: "DESKTOP_WRITER_TICK", sharedWriterTick,
          assignmentRef: item.assignmentRef, preparedAt: new Date(now).toISOString() }, true);
      } catch (error) {
        if (error?.code === "EEXIST") return busy;
        throw error;
      }
    }
    privateWrite(marker, { schemaVersion: 1, kind: "OWNED_DESKTOP_CONTINUATION_REQUESTED", status: "REQUESTED_NOT_ACKNOWLEDGED",
      parentThreadId: environment.CODEX_THREAD_ID, childThreadId: item.threadId, assignmentRef: item.assignmentRef,
      batchReference: item.batchReference ?? null, priorTurnId: turn.id, priorTurnStatus: turn.status, priorTurnError: turn.error,
      runtimeSha: currentSha, continuationTrigger: item.continuationTrigger ?? null,
      continuationMode: simulatorRelease ? "SIMULATOR_REGISTERED_RELEASE" : simulatorLearning ? "SIMULATOR_LEARNING_RECOVERY" :
        simulatorResearch ? "SIMULATOR_RESEARCH" : simulatorReadFailure ? "SIMULATOR_SETTLED_READ_FAILURE" :
        simulator ? "SIMULATOR_WAITING_IMPLEMENTATION" : item.continuationMode ?? "DATA_ONLY",
      plannedPathCount: claimedImplementation || contractImplementation ? item.plannedPaths.length : 0,
      ...(contractImplementation ? { baseSha: item.baseSha, plannedPathsDigest: contractScopeDigest(item) } : {}),
      ...(simulator ? { claimRevision: item.claimRevision } : {}),
      ...(sourceReconciliationOnly ? { sourceReconciliationOnly: true } : {}),
      ...(expiredDemandRecoveryOnly ? { expiredDemandRecoveryOnly: true } : {}),
      ...(localCandidate ? { localCandidate } : {}),
      observedFailureFingerprint: progress?.fingerprint ?? null,
      ...(registeredRuntimeChanged ? { parentReceiptPath: primaryMarker, registeredRuntimeChanged: true }
        : prior ? { parentReceiptPath: primaryMarker, failedLearningProgress: progress } : {}),
      ...(simulatorLearning && progress && !prior ? { failedLearningProgress: progress } : {}),
      unchangedRuntime, preparedAt: new Date(now).toISOString(), monitoringVerified: false }, true);
    return { outcome: "desktop_continuation_message_required", messageRequired: true, threadId: item.threadId,
      hostId: "local", model: COURSE_SUPPORT_WORKER_MODEL, thinking: "high",
      prompt: progress ? `${message}\nA newly terminal failed learning result is available: ${progress.jobId}, completed ${progress.completedAt}. Re-read its source-bound private diagnostics through the owned packet/context. This wakes diagnosis only: do not retry that exhausted job or reset its clock. Missing captured structural evidence is itself a tooling defect to reproduce and repair within the returned tooling scope.` : message,
      receiptPath: marker, monitoringVerified: false };
  } finally { await client?.close(); }
}

if (process.argv[1] && same(process.argv[1], fileURLToPath(import.meta.url))) {
  (async () => {
    if (process.argv.length !== 6 || process.argv[2] !== "--context-file" || process.argv[4] !== "--item-file") fail("INVALID_DESKTOP_CONTINUATION_ARGUMENTS");
    console.log(JSON.stringify(await prepareOwnedDesktopContinuation({ context: readJson(process.argv[3]), item: readJson(process.argv[5]) })));
  })().catch(error => { console.error(`${error.code ?? "DESKTOP_CONTINUATION_UNAVAILABLE"}; preserve the original owner, evidence and pending send.`); process.exitCode = 1; });
}
