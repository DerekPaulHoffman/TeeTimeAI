import { discoveryError } from "./course-discovery-client.mjs";
import { createDiscoveryBrowser, validateDiscoveryRecipe, createDiscoveryAdapterObservation,
  bindDiscoveryRecipeIdentity, inspectedAdapterSourceEvidence, executeDiscoveryRecipe, verifyDiscoveryCandidate, runCourseDiscoveryWorker } from "./course-discovery-worker.mjs";
import { STAGEHAND_SOURCE_BUDGET_MS, stagehandWorkDeadline, publicStagehandJob, publicStagehandSourceUrl,
  validateStagehandSourceReport, createStagehandSourceCheckpoint, readStagehandSourceCheckpoint, stagehandSourceFailureCode } from "./course-discovery-stagehand-source.mjs";
import { inspectStagehandAdapter, currentStagehandPublicRoutingRecovery } from "./course-discovery-stagehand-inspection.mjs";
import { createStagehandGuardedBrowserHost } from "./course-discovery-stagehand-host.mjs";
import { createStagehandFailureCheckpoint, packStagehandCheckpoint, readStagehandFailure } from "./course-discovery-stagehand-failure.mjs";
import { projectSourceDiagnostic } from "./stagehand/source-diagnostic.mjs";
import { isOfficialAdapterJob, inspectOfficialAdapter } from "./course-discovery-official-adapter.mjs";

const defaultSourceDiscover = async args => (await import("./stagehand/source-discovery.mjs")).sourceDiscover(args);
export const GENERIC_RECIPE_FALLBACK_CODES = Object.freeze(["UNSUPPORTED_ADAPTER_SOURCE", "CPS_PUBLIC_BUILD_UNSUPPORTED", "ADAPTER_CONFIGURATION_UNVERIFIED", "ADAPTER_IDENTITY_MISMATCH", "OFFICIAL_PHYSICAL_CONTACT_UNVERIFIED", "OFFICIAL_POSTAL_SOURCE_UNVERIFIED", "CPS_PHONE_BOOKING_SOURCE_UNVERIFIED", "CPS_OFFICIAL_ENTRY_UNVERIFIED"]);
export const PUBLIC_ROUTING_FALLBACK_CODES = Object.freeze(["FRAMEWORK_INSPECTION_PATH_STALE", "FRAMEWORK_INSPECTION_SOURCE_NOT_SETTLED"]);
/** Readiness only; the supervisor performs this before claiming cold demand. */
export async function prepareCourseDiscoveryStagehandWorker({ cwd, prepareSourceDiscovery } = {}) {
  const prepare = prepareSourceDiscovery ?? (await import("./stagehand/source-discovery.mjs")).prepareSourceDiscovery;
  if (typeof prepare !== "function") throw discoveryError("STAGEHAND_SOURCE_READINESS_UNAVAILABLE");
  return prepare({ cwd });
}

function sourceMetrics(report) {
  const calls = Array.isArray(report?.metrics?.localCodexCalls) ? report.metrics.localCodexCalls.filter(call => call?.usage && call.model === "gpt-6.3-astra") : [];
  const tokenUsage = {};
  for (const field of ["totalTokens", "inputTokens", "cachedInputTokens", "outputTokens", "reasoningOutputTokens"])
    tokenUsage[field] = calls.reduce((sum, call) => sum + (Number.isSafeInteger(call.usage[field]) && call.usage[field] >= 0 ? call.usage[field] : 0), 0);
  return { modelCalls: calls.length, tokenUsage };
}

function currentSourceModelFailure(report, job, sourceDeadline, now, invocationStarted) {
  const diagnostic = projectSourceDiagnostic(report?.sourceDiagnostic), started = Date.parse(report?.startedAt),
    finished = Date.parse(report?.finishedAt), supplied = Date.parse(report?.workDeadlineAt);
  if (report?.jobId !== job.id || report.firstPickedUpAt !== job.firstPickedUpAt || report.deadlineAt !== job.deadlineAt ||
      report.browserClosed !== true || report.modelClosed !== true || !Number.isFinite(started) || !Number.isFinite(finished) || !Number.isFinite(supplied) ||
      started < Math.max(Date.parse(job.firstPickedUpAt), invocationStarted) - 5000 || finished < started || finished > Math.min(sourceDeadline, now + 5000) || supplied <= started || supplied > sourceDeadline ||
      !["EXTRACT", "OBSERVE", "ACT"].includes(diagnostic?.phase) || diagnostic?.transportCode !== "LOCAL_MODEL_TURN_FAILED" || diagnostic?.modelTurnFailure?.turnStatus !== "failed" ||
      diagnostic?.cleanup?.browserClosed !== true || diagnostic?.cleanup?.modelClosed !== true || !(diagnostic?.counts?.failedModelCalls >= 1) ||
      !(diagnostic?.counts?.attemptedModelCalls > diagnostic?.counts?.completedModelCalls)) return undefined;
  return structuredClone(diagnostic.modelTurnFailure);
}

/** A clean no-proposal decision permits a new attempt at the ordinary root,
 * never adoption of the report's URLs, identity, inventory or source proof. */
function currentPublicSourceRecovery(report, job, sourceDeadline, now, invocationStarted) {
  const diagnostic = projectSourceDiagnostic(report?.sourceDiagnostic), started = Date.parse(report?.startedAt),
    finished = Date.parse(report?.finishedAt), supplied = Date.parse(report?.workDeadlineAt);
  const cleanFields = new Set(["schemaVersion", "phase", "errorClass", "sourceStop", "sourceDocumentReadiness",
    "nativeIntermediaryPreparation", "elapsedMs", "counts", "completedUsageIsLowerBound", "cleanup", "graph"]);
  const ready = diagnostic?.sourceDocumentReadiness, counts = diagnostic?.counts;
  const code = stagehandSourceFailureCode(report, job);
  const unresolved = code === "STAGEHAND_SOURCE_UNRESOLVED" && diagnostic?.phase === "EXTRACT" && diagnostic.errorClass === "NONE" &&
    diagnostic.sourceStop?.finalDecision === "UNRESOLVED" && diagnostic.sourceStop.condition === "EXPLICIT_UNRESOLVED" &&
    counts?.actionAttempts === counts?.executedActions;
  // A timed-out input is not successful navigation. Close the original browser
  // and investigate the ordinary root again, without adopting any route or fact.
  const timedOutClick = code === "STAGEHAND_SOURCE_DISCOVERY_FAILED" && diagnostic?.phase === "ACT" && diagnostic.errorClass === "TIMEOUT" &&
    diagnostic.sourceStop?.condition === "ERROR" && diagnostic.sourceStop.finalDecision === "CONTINUE" &&
    diagnostic.sourceStop.lastActionKind === "click" && counts?.actionAttempts === counts?.executedActions + 1;
  // A rejected sign-in link is not evidence that the canonical public root
  // requires an account. Keep that link blocked and allow only a fresh typed
  // adapter inspection from the unchanged simulator root, never DOM fallback.
  const guardedSimulatorLink = job.request?.target?.kind === "SIMULATOR" &&
    code === "STAGEHAND_GUARDED_SOURCE_REJECTED" && diagnostic?.phase === "ACT" && diagnostic.errorClass === "STATIC_TRANSPORT" &&
    diagnostic.transportCode === code && diagnostic.hostGuardFailure?.stage === "BEFORE_ACTION" &&
    diagnostic.hostGuardFailure.reason === "HREF_URL_POLICY" && diagnostic.sourceStop?.condition === "ERROR" &&
    diagnostic.sourceStop.finalDecision === "CONTINUE" && diagnostic.sourceStop.lastActionKind === "click" &&
    counts?.actionAttempts === 1 && counts.executedActions === 0 && diagnostic.graph?.pages === 1 && diagnostic.graph.actions === 0;
  if (!unresolved && !timedOutClick && !guardedSimulatorLink) return undefined;
  if (guardedSimulatorLink) { cleanFields.add("transportCode"); cleanFields.add("hostGuardFailure"); }
  const current =
    report.schemaVersion === 1 &&
    report.methodSaved === false && report.methodArtifactSaved === false && report.rootWidgetWitness === undefined &&
    report.decisionOrigin === undefined && report.result === undefined &&
    report.initialNavigation?.requestedUrl === job.request.identity.officialUrl && report.initialNavigation.status === 200 &&
    Number.isFinite(started) && Number.isFinite(finished) && Number.isFinite(supplied) &&
    started >= Math.max(Date.parse(job.firstPickedUpAt), invocationStarted) - 5000 && finished >= started &&
    finished <= Math.min(sourceDeadline, now + 5000) && supplied > started && supplied <= sourceDeadline &&
    Object.keys(diagnostic).every(key => cleanFields.has(key)) &&
    diagnostic.cleanup.browserClosed === true && diagnostic.cleanup.modelClosed === true &&
    ready?.bodyPresent === true && ready.mainDocumentCurrent === true && ready.mainDocumentComplete === true &&
    ready.mainReadPending === false && ready.mainDocumentStatus === 200 && ["interactive", "complete"].includes(ready.readyState) &&
    counts.failedModelCalls === 0 && counts.rejectedActions === 0 &&
    counts.attemptedModelCalls === counts.completedModelCalls && counts.completedModelCalls === report.metrics.localCodexCalls.length;
  return current ? (guardedSimulatorLink ? "SOURCE_PUBLIC_SIMULATOR_LINK_REJECTED" :
    timedOutClick ? "SOURCE_PUBLIC_CLICK_TIMEOUT" : "SOURCE_UNRESOLVED_PUBLIC_DOCUMENT") : undefined;
}

/** Source routing has no customer, provider, identity, inventory, or activation authority.
 * Only fresh native inspection and the existing server-issued verifier can create a method. */
export async function runCourseDiscoveryStagehandWorker({
  job, workDeadlineAt, client, cwd, signal, beforeActivate = async () => {}, afterActivate = async () => {},
  sourceDiscover = defaultSourceDiscover, browserFactory = createDiscoveryBrowser,
  guardedBrowserFactory = args => createStagehandGuardedBrowserHost(args),
  validateRecipe = args => validateDiscoveryRecipe({ cwd, ...args }),
  executeRecipe = args => executeDiscoveryRecipe({ cwd, helperEnvironment: client.helperEnvironment("discovery", job), ...args }),
  genericWorker = runCourseDiscoveryWorker,
  officialAdapterInspector = inspectOfficialAdapter,
  now = Date.now, model = "gpt-6.3-astra", onMetrics = () => {},
}) {
  if (model !== "gpt-6.3-astra") throw discoveryError("DISCOVERY_MODEL_NOT_ALLOWED");
  const deadline = stagehandWorkDeadline(job, workDeadlineAt), started = now();
  const check = () => {
    signal?.throwIfAborted();
    if (now() >= deadline) throw discoveryError("DISCOVERY_WORK_DEADLINE");
  };
  if (!job || !/^[A-Za-z0-9_-]{1,200}$/u.test(job.id ?? "") || typeof job.leaseToken !== "string" || job.leaseToken.length < 16 ||
      ![1, 2].includes(job.attempts) || !publicStagehandSourceUrl(job.request?.identity?.officialUrl) ||
      Date.parse(job.firstPickedUpAt) > now() + 5000) throw discoveryError("DISCOVERY_JOB_INVALID");
  const metrics = { model: "gpt-6.3-astra", reasoningEffort: "medium", framework: "Stagehand", frameworkRole: "SOURCE_DISCOVERY_ONLY",
    modelCalls: 0, tokenUsage: {}, sourceUsageRecordedLowerBound: true, sourceResumed: false, sourceElapsedMs: 0, fixedInspectionModelCalls: 0, replayModelCalls: 0, replayDurationsMs: [] };
  const publishMetrics = () => { try { onMetrics(structuredClone(metrics)); } catch { /* Diagnostic listeners confer no worker authority. */ } };
  let reference, report, lastProgress, checkpointTail = Promise.resolve(), activationAcknowledged = false, checkpointLeaseRetired = false, phase = "SOURCE_RESUME";
  let failureEvidence = readStagehandFailure(job, now());
  const checkpoint = (phase, replay) => {
    const progress = { phase, ...(replay ? { replay } : {}) };
    lastProgress = progress;
    const value = packStagehandCheckpoint({ reference, failure: failureEvidence, progress });
    if (metrics.officialAdapterReceipt) value.officialAdapterReceipt = metrics.officialAdapterReceipt;
    return client.checkpoint(job.id, job.leaseToken, value, signal).catch(error => {
      if (["DISCOVERY_LEASE_REJECTED", "DISCOVERY_LEASE_EXPIRED"].includes(error?.code)) checkpointLeaseRetired = true;
      throw error;
    });
  };
  const runGenericFromFreshRoot = async (trigger, retryPlan) => {
    check();
    phase = "GENERIC_FALLBACK";
    metrics.source = { ...sourceMetrics(report), elapsedMs: metrics.sourceElapsedMs, resumed: metrics.sourceResumed,
      usageRecordedLowerBound: true, usageFromPriorAttempt: metrics.sourceResumed, browserClosed: report?.browserClosed === true, modelClosed: report?.modelClosed === true };
    metrics.modelCallsMeaning = "SOURCE_COMPLETED_CALLS_ONLY_GENERIC_USAGE_SEPARATE";
    metrics.genericFallback = { trigger, startedAt: now(), workDeadlineAt: new Date(deadline).toISOString(), freshOfficialStart: true,
      ...(retryPlan ? { skippedPriorInspection: true } : {}) };
    const provenance = packStagehandCheckpoint({ reference, failure: failureEvidence, progress: { phase: "GENERIC_FALLBACK" } });
    // readStagehandFailure/createStagehandFailureCheckpoint already bind these
    // closed observations to this job, source, request and immutable clocks.
    // Pass the rejection as diagnostic context, never as source/replay proof.
    const inspectionFeedback = failureEvidence?.entries.find(entry => entry.code === trigger && entry.phase === "FIXED_INSPECTION" &&
      entry.cleanup.inspectionBrowserClosed === true && entry.attempt === (retryPlan ? 1 : job.attempts));
    const fallbackStarted = now();
    try {
      const outcome = await genericWorker({ job, workDeadlineAt: new Date(deadline).toISOString(), client, cwd, signal, model,
        freshOfficialStart: true, checkpointProvenance: provenance,
        ...(inspectionFeedback ? { inspectionFeedback } : {}),
        ...(retryPlan ? { retryPlan } : {}),
        // An identity rejection may be a stale route or the wrong public
        // facility. Let Astra investigate again, but never escape that typed
        // identity/scope rejection through generic DOM or JSON extraction.
        ...(["ADAPTER_CONFIGURATION_UNVERIFIED", "ADAPTER_IDENTITY_MISMATCH", "OFFICIAL_PHYSICAL_CONTACT_UNVERIFIED", "SOURCE_PUBLIC_SIMULATOR_LINK_REJECTED"].includes(trigger) ? { recipeEngineConstraint: "EXISTING_ADAPTER" } : {}),
        beforeActivate: async () => { check(); await beforeActivate(); },
        afterActivate: async ({ metrics: genericMetrics } = {}) => {
          activationAcknowledged = true; metrics.genericFallback.worker = genericMetrics; await afterActivate({ metrics });
        } });
      metrics.genericFallback.worker = outcome.metrics;
      if (outcome.outcome !== "activated" || !activationAcknowledged) throw discoveryError("DISCOVERY_NO_VERIFIED_RECIPE");
      return { ...outcome, metrics };
    } catch (failure) {
      if (failure?.discoveryMetrics) metrics.genericFallback.worker = failure.discoveryMetrics;
      throw failure;
    } finally { metrics.genericFallback.elapsedMs = Math.max(0, now() - fallbackStarted); publishMetrics(); }
  };
  try {
    check();
    let prepared;
    const preparedHash = job.result?.learningRecoveryOf?.preparedRecipeHash;
    if (preparedHash !== undefined) {
      prepared = job.result?.preparedLearningRecipe;
      if (!/^[a-f0-9]{64}$/u.test(preparedHash) || !job.result.learningRecoveryOf.simulatorAssignmentRef ||
          job.request?.target?.kind !== "SIMULATOR" || !prepared?.recipe || !prepared.sourceEvidence)
        throw discoveryError("DISCOVERY_PREPARED_METHOD_INVALID");
      metrics.framework = "FixedPublicRoot";
      metrics.frameworkRole = "ORIGINAL_OWNER_PREPARED_REPLAY";
    } else if (isOfficialAdapterJob(job)) {
      phase = "FIXED_INSPECTION";
      metrics.framework = "FixedPublicRoot"; metrics.frameworkRole = "FIXED_PUBLIC_ROOT";
      try {
        prepared = await officialAdapterInspector({ job, cwd, deadlineAt: new Date(deadline).toISOString(),
          helperEnvironment: client.helperEnvironment("discovery", job), signal });
        metrics.officialAdapterReceipt = prepared.receipt;
        if (prepared.receipt?.transport !== "FIXED_PUBLIC_ROOT" || prepared.receipt.helperClosed !== true || prepared.receipt.modelCalls !== 0)
          throw discoveryError("OFFICIAL_ADAPTER_RESULT_INVALID");
      } catch (error) {
        const receipt = error?.officialAdapterReceipt;
        // A rejected HTTP read or unsupported bootstrap is not evidence of a
        // browser login/challenge. Only a closed, owned failed helper can defer
        // to the ordinary source investigation; identity and scope failures stop.
        if (!["ACCESS_REQUIRED", "ADAPTER_CONFIGURATION_UNVERIFIED"].includes(error?.code) ||
            receipt?.transport !== "FIXED_PUBLIC_ROOT" || receipt.outcome !== "FAILED" ||
            receipt.helperClosed !== true || receipt.modelCalls !== 0) throw error;
        metrics.officialAdapterReceipt = { ...receipt, fallbackReason: error.code };
        metrics.framework = "Stagehand"; metrics.frameworkRole = "SOURCE_DISCOVERY_ONLY";
        check();
      }
      publishMetrics();
    }
    if (!prepared) {
    if (job.attempts === 2 && job.checkpoint?.requestRebound === true && Object.keys(job.checkpoint).length === 1) {
      // Start at the official root with no old routes or replay evidence. The
      // original work deadline still applies and the generic worker must verify before activating.
      return await runGenericFromFreshRoot("ALERT_REQUEST_CHANGED");
    }
    reference = readStagehandSourceCheckpoint(job, workDeadlineAt, now());
    if (reference) {
      metrics.sourceResumed = true;
      report = reference.report;
    } else {
      phase = "SOURCE_DISCOVERY";
      // The database clock may be up to the admitted 5s ahead of this host.
      // Narrow the local work allowance; never move either original clock or
      // extend the source ceiling measured from the original first pickup.
      const sourceDeadline = Math.min(deadline, Date.parse(job.firstPickedUpAt) + STAGEHAND_SOURCE_BUDGET_MS, now() + STAGEHAND_SOURCE_BUDGET_MS);
      if (now() >= sourceDeadline) throw discoveryError("STAGEHAND_SOURCE_BUDGET_EXHAUSTED");
      const sourceSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(Math.max(1, sourceDeadline - now()))]);
      report = await sourceDiscover({ job: publicStagehandJob(job), cwd, deadlineAt: new Date(sourceDeadline).toISOString(), signal: sourceSignal,
        createGuardedBrowser: ({ deadlineAt, signal }) => guardedBrowserFactory({ cwd, initialUrl: job.request.identity.officialUrl,
          timeZone: job.request.input.timeZone, deadlineAt, signal, helperEnvironment: client.helperEnvironment("discovery", job) }),
        onMetrics: partial => { Object.assign(metrics, sourceMetrics({ metrics: partial })); publishMetrics(); } });
      Object.assign(metrics, sourceMetrics(report));
      metrics.sourceElapsedMs = Math.max(0, now() - started);
      publishMetrics();
      phase = "SOURCE_VALIDATION";
      check();
      if (sourceSignal.aborted || now() >= sourceDeadline) throw discoveryError("STAGEHAND_SOURCE_BUDGET_EXHAUSTED");
      const sourceFailure = stagehandSourceFailureCode(report, job);
      if (sourceFailure) {
        const sourceRecovery = currentPublicSourceRecovery(report, job, sourceDeadline, now(), started);
        if (sourceRecovery) {
          // Keep a typed negative diagnostic, not a resumable source export.
          const negative = createStagehandFailureCheckpoint({ job, report, error: discoveryError(sourceFailure), phase,
            metrics, previous: failureEvidence, now: now(), startedAt: started });
          failureEvidence = negative.stagehandFailure;
          await checkpoint("GENERIC_FALLBACK");
          return await runGenericFromFreshRoot(sourceRecovery);
        }
        if (sourceFailure === "LOCAL_MODEL_TURN_FAILED") {
          const modelFailure = currentSourceModelFailure(report, job, sourceDeadline, now(), started);
          if (modelFailure) metrics.modelFailure = modelFailure;
        }
        const error = discoveryError(sourceFailure);
        const diagnostic = projectSourceDiagnostic(report.sourceDiagnostic);
        if (sourceFailure === "STAGEHAND_SOURCE_DISCOVERY_FAILED" &&
            diagnostic?.nativeRouterFailure?.code === "NATIVE_REDIRECT_LOADER_MISMATCH") {
          // The owned browser denied the navigation. An identical Stagehand
          // retry cannot qualify its route; retain the guard for support.
          error.retryable = false;
        }
        throw error;
      }
      validateStagehandSourceReport(report, job);
      reference = createStagehandSourceCheckpoint(job, report);
      await checkpoint("SOURCE_EXPORTED");
    }
    check();
    // Checkpoint rows are revalidated as routing evidence before EVERY fresh native inspection.
    const routing = validateStagehandSourceReport(report, job);
    if (routing.kind === "ROOT_PUBLIC_WIDGET") return await runGenericFromFreshRoot("ROOT_PUBLIC_WIDGET");
    const priorInspection = reference?.attempt === 1 && job.attempts === 2 && failureEvidence?.entries.find(entry =>
      entry.attempt === 1 && entry.phase === "FIXED_INSPECTION" && entry.cleanup.inspectionBrowserClosed === true &&
      ["UNSUPPORTED_ADAPTER_SOURCE", "ADAPTER_CONFIGURATION_UNVERIFIED", "ADAPTER_IDENTITY_MISMATCH", "OFFICIAL_PHYSICAL_CONTACT_UNVERIFIED"].includes(entry.code));
    if (priorInspection) {
      const configurationGate = priorInspection.fixedInspectionDiagnostic?.officialSourceDiagnostic?.uscheduleConfigurationGate;
      return await runGenericFromFreshRoot(priorInspection.code, {
        code: priorInspection.code,
        rejectedBookingUrl: report.adapterSourceProposal.bookingUrl,
        ...(configurationGate ? { configurationGate } : {}),
      });
    }
    phase = "FIXED_INSPECTION";
    let fixedInspection;
    try { prepared = await inspectStagehandAdapter({ report, adapterSourceProposal: report.adapterSourceProposal,
      job, client, cwd, workDeadlineAt: new Date(deadline).toISOString(), signal, now,
      worker: { createDiscoveryBrowser: browserFactory, validateDiscoveryRecipe: ({ recipe, signal }) => validateRecipe({ recipe, signal }),
        createDiscoveryAdapterObservation, bindDiscoveryRecipeIdentity, inspectedAdapterSourceEvidence },
      onReceipt: receipt => { fixedInspection = receipt; metrics.inspection = receipt; publishMetrics(); } }); }
    catch (error) {
      const lastAction = fixedInspection?.actions?.at(-1)?.action;
      const typedFallback = GENERIC_RECIPE_FALLBACK_CODES.includes(error?.code) && lastAction === "inspect_adapter";
      // A missing public edge/readiness failure may restart only at the
      // canonical official root. An uploaded receipt or error code cannot
      // manufacture the inspector's current private completed-document proof.
      const recovery = PUBLIC_ROUTING_FALLBACK_CODES.includes(error?.code)
        ? currentStagehandPublicRoutingRecovery(error, job, started, now()) : undefined;
      const read = recovery?.readability?.at(-1);
      const publicRoutingFallback = recovery?.code === error?.code && recovery.lastAction === lastAction &&
        ["open", "observe"].includes(lastAction) && read?.action === lastAction && read.actionIndex === fixedInspection?.actions?.length &&
        read.nativeTransport === true && read.navigationStatusPresent === true && read.navigationStatus === 200 &&
        read.accessRequirementObserved === false && read.nativeFatalPresent === false &&
        Array.isArray(read.failedPredicates) && read.failedPredicates.length === 0;
      if ((!typedFallback && !publicRoutingFallback) || fixedInspection?.browserClosed !== true || fixedInspection.cleanupError ||
          fixedInspection.outcome !== "FAILED") throw error;
      // Preserve this owned closed inspection before the generic worker starts
      // its fresh browser. Later feedback must not erase the original rejection.
      await checkpointTail;
      check();
      const failedInspection = createStagehandFailureCheckpoint({ job, report, error, phase: "FIXED_INSPECTION", metrics,
        reference, progress: { phase: "FIXED_INSPECTION_FAILED" }, previous: failureEvidence, now: now(), startedAt: started });
      failureEvidence = failedInspection.stagehandFailure;
      try {
        await client.checkpoint(job.id, job.leaseToken, failedInspection, signal);
        metrics.inspectionFailureCheckpoint = "SAVED";
      } catch (checkpointError) {
        metrics.inspectionFailureCheckpoint = "NOT_PERSISTED";
        if (["DISCOVERY_LEASE_REJECTED", "DISCOVERY_LEASE_EXPIRED"].includes(checkpointError?.code)) {
          checkpointLeaseRetired = true;
          throw checkpointError;
        }
      }
      return await runGenericFromFreshRoot(error.code);
    }
    }
    check();
    phase = "RECIPE_VALIDATION";
    const validation = await validateRecipe({ recipe: prepared.recipe, signal });
    if (validation.valid !== true) throw discoveryError("DISCOVERY_RECIPE_INVALID");
    await checkpoint(preparedHash ? "INDEPENDENT_REPLAY" : "FIXED_INSPECTION_COMPLETE");
    phase = "REPLAY";
    const publicRentalDurations = prepared.recipe.adapter?.family === "YOUCANBOOKME" ?
      [...new Set(prepared.recipe.adapter.rooms?.map(room => room.durationMinutes))] : [];
    const verificationDurationMinutes = preparedHash ? prepared.verificationDurationMinutes :
      job.request?.target?.kind === "SIMULATOR" && job.request.durationPreference === "ANY" &&
      publicRentalDurations.length === 1 ? publicRentalDurations[0] : undefined;
    const activation = await verifyDiscoveryCandidate({ client, job, recipe: prepared.recipe, sourceEvidence: prepared.sourceEvidence, signal, executeRecipe,
      ...(verificationDurationMinutes === undefined ? {} : { verificationDurationMinutes }),
      onReplay: replay => {
        metrics.replayDurationsMs.push(replay.elapsedMs);
        publishMetrics();
        checkpointTail = checkpointTail.then(() => checkpoint("INDEPENDENT_REPLAY", replay)).catch(() => {});
      },
      beforeActivate: async () => { await checkpointTail; check(); phase = "ACTIVATION"; await beforeActivate(); },
      afterActivate: () => { activationAcknowledged = true; return afterActivate({ metrics }); },
    });
    publishMetrics();
    return { outcome: "activated", activation, metrics };
  } catch (failure) {
    const error = failure instanceof Error ? failure : discoveryError("STAGEHAND_WORKER_FAILED");
    if (error.officialAdapterReceipt) metrics.officialAdapterReceipt = error.officialAdapterReceipt;
    // Finish any queued replay checkpoint first. Diagnostic persistence can
    // neither renew authority nor replace the original failure.
    checkpointTail = checkpointTail.then(async () => {
      if (activationAcknowledged || checkpointLeaseRetired) { metrics.failureCheckpoint = "SKIPPED_RETIRED"; return; }
      if (phase === "GENERIC_FALLBACK") { metrics.failureCheckpoint = "GENERIC_FALLBACK_OWNS_CHECKPOINT"; return; }
      if (signal?.aborted) { metrics.failureCheckpoint = "SKIPPED_ABORTED"; return; }
      if (["DISCOVERY_LEASE_REJECTED", "DISCOVERY_LEASE_EXPIRED"].includes(error.code)) { metrics.failureCheckpoint = "SKIPPED_RETIRED"; return; }
      if (now() >= deadline) { metrics.failureCheckpoint = "SKIPPED_DEADLINE"; return; }
      const value = createStagehandFailureCheckpoint({ job, report, error, phase, metrics, reference, progress: lastProgress, previous: failureEvidence, now: now(), startedAt: started });
      if (metrics.officialAdapterReceipt) value.officialAdapterReceipt = metrics.officialAdapterReceipt;
      await client.checkpoint(job.id, job.leaseToken, value, signal);
      failureEvidence = value.stagehandFailure; metrics.failureCheckpoint = "SAVED";
    }).catch(() => { metrics.failureCheckpoint = "NOT_PERSISTED"; });
    await checkpointTail;
    publishMetrics();
    error.discoveryMetrics = metrics;
    throw error;
  } finally {
    // No diagnostic write is started after the backend retires this lease.
    if (!activationAcknowledged) await checkpointTail;
  }
}
