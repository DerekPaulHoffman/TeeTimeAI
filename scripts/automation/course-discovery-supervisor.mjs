import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCourseDiscoveryClient, discoveryError } from "./course-discovery-client.mjs";
import { DISCOVERY_MODEL, noVerifiedRecipeDiagnostic, DISCOVERY_NONRETRYABLE_GUARD_CODES } from "./course-discovery-worker.mjs";
import { createCourseDiscoveryHandlers, DISCOVERY_WORKER_MODES } from "./course-discovery-handlers.mjs";
import { STAGEHAND_SOURCE_BUDGET_MS } from "./course-discovery-stagehand-source.mjs";
import { createRuntimeDrainReader } from "./course-discovery-runtime-drain.mjs";
import { makeWorkerTerminalDiagnostic } from "./course-discovery-terminal-diagnostic.mjs";

export const DISCOVERY_POLL_MS = 15_000;
export const DISCOVERY_HEARTBEAT_MS = 15_000;
export const DISCOVERY_CONCURRENCY = 3;
export const DISCOVERY_WORK_BUDGET_MS = 12 * 60_000;
export const DISCOVERY_CLOCK_SKEW_MS = 5_000;
export const DISCOVERY_MODEL_OVERLOAD_COOLDOWN_MS = 45_000;
export const DISCOVERY_SUPERVISOR_WATCHDOG_MS = 90_000;
function transientModelFailure(error) {
  const failure = error?.discoveryMetrics?.modelFailure;
  const stagehand = error?.code === "LOCAL_MODEL_TURN_FAILED" && error.discoveryMetrics?.framework === "Stagehand" &&
    error.discoveryMetrics.frameworkRole === "SOURCE_DISCOVERY_ONLY" && error.discoveryMetrics.sourceResumed === false;
  if (error?.code !== "DISCOVERY_TURN_FAILED" && !stagehand) return false;
  return (!stagehand || failure?.turnStatus === "failed") && (failure?.errorCategory === "serverOverloaded" ||
    failure?.turnStatus === "failed" && failure.errorCategory === "responseTooManyFailedAttempts" && failure.httpStatusCode === 429);
}
export function discoveryWorkDeadline(job) {
  const firstPickup = Date.parse(job.firstPickedUpAt);
  const absolute = Date.parse(job.deadlineAt);
  const setupCutoff = job.setupDeadlineAt == null ? Infinity : Date.parse(job.setupDeadlineAt);
  return Math.min(absolute, setupCutoff, (Number.isFinite(firstPickup) ? firstPickup : absolute - 15 * 60_000) + DISCOVERY_WORK_BUDGET_MS);
}

export function validateClaimedDiscoveryJob(job, now = Date.now()) {
  const firstPickup = Date.parse(job?.firstPickedUpAt);
  const deadline = Date.parse(job?.deadlineAt);
  const setupCutoff = job?.setupDeadlineAt == null ? deadline : Date.parse(job.setupDeadlineAt);
  if (!job || typeof job.id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/u.test(job.id) ||
      typeof job.leaseToken !== "string" || job.leaseToken.length < 16 ||
      !Number.isInteger(job.attempts) || job.attempts < 1 || job.attempts > 2 ||
      !Number.isFinite(firstPickup) || !Number.isFinite(deadline) || deadline <= now ||
      deadline <= firstPickup || deadline - firstPickup > 15 * 60_000 || firstPickup > now + DISCOVERY_CLOCK_SKEW_MS ||
      !Number.isFinite(setupCutoff) || setupCutoff <= Math.max(firstPickup, now) ||
      !job.request?.identity || !job.request?.target || !job.request?.input) {
    throw discoveryError("DISCOVERY_JOB_INVALID");
  }
  return job;
}

export function validateClaimedRecipeExecution(job, now = Date.now()) {
  // The server owns the exact three-minute expiry. Allow only a bounded
  // cross-machine clock offset here; never change the received deadline.
  if (!job || typeof job.id !== "string" || typeof job.leaseToken !== "string" || !job.recipe || !job.input ||
      !(Date.parse(job.deadlineAt) > now) || Date.parse(job.deadlineAt) - now > 3 * 60_000 + DISCOVERY_CLOCK_SKEW_MS)
    throw discoveryError("DISCOVERY_EXECUTION_INVALID");
  return job;
}

/** Polling, leases and deadlines are controller-owned, independent of inference. */
export function createCourseDiscoverySupervisor({ client, startWorker, executeRecipe, prepareWorker, readCalendar, mode, workerId = `discovery-${randomUUID()}`,
  now = Date.now, onEvent = () => {}, onFatal = () => {}, readDrain = () => null, runtimeVersion,
  timers = { setInterval, clearInterval, setTimeout, clearTimeout } }) {
  if (mode !== undefined && !DISCOVERY_WORKER_MODES.includes(mode)) throw discoveryError("DISCOVERY_WORKER_MODE_INVALID");
  const active = new Map();
  let stopped = false;
  let polling = false;
  let pollTimer;
  let executionTimer;
  let calendarTimer;
  let drainTimer;
  let lastDrainNonce;
  let pollPromise;
  let pollController;
  let workerPrepared = false;
  let preparation;
  const ensureWorkerPrepared = async () => {
    if (workerPrepared) return;
    try {
      preparation ??= Promise.resolve().then(() => prepareWorker?.());
      await preparation;
      workerPrepared = true;
    } catch (error) {
      preparation = undefined;
      throw error;
    }
  };
  const emit = (event, detail = {}) => onEvent({ event, active: active.size, ...detail });
  const drainRequest = () => { try { return readDrain(); } catch { return null; } };
  function cancelDrainPoll() {
    if (drainTimer !== undefined) timers.clearTimeout(drainTimer);
    drainTimer = undefined;
  }
  // Two normal 15s polls can miss the maintenance window. After the first
  // idle poll, run one more local check for that same request. Never move
  // the normal interval or admit work from this timer, even if drain ends.
  function scheduleDrainPoll(nonce) {
    if (stopped || pollTimer === undefined || active.size || lastDrainNonce === nonce ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(nonce)) return;
    lastDrainNonce = nonce;
    const timer = timers.setTimeout(() => {
      if (drainTimer !== timer) return;
      drainTimer = undefined;
      if (!stopped && !polling && !active.size) pollPromise = tick(false, false, nonce);
    }, 5_000);
    drainTimer = timer;
  }

  // A transport or browser may ignore cancellation. Never free its slot and
  // admit overlapping work: stop this process and let its existing owner retry.
  const fatalWatchdog = code => {
    if (stopped) return;
    stopped = true;
    timers.clearInterval(pollTimer);
    cancelDrainPoll();
    if (executionTimer !== undefined) timers.clearTimeout(executionTimer);
    if (calendarTimer !== undefined) timers.clearTimeout(calendarTimer);
    const error = discoveryError(code);
    pollController?.abort(error);
    for (const entry of active.values()) entry.controller.abort(error);
    emit("supervisor_watchdog_failed", { code, observedAt: new Date(now()).toISOString() });
    onFatal(error);
  };
  const watched = async (operation, controller, code) => {
    let timeout;
    let rejectCancelled;
    const cancelled = new Promise((_, reject) => { rejectCancelled = reject; });
    const abort = () => rejectCancelled(controller.signal.reason ?? discoveryError("DISCOVERY_CANCELLED"));
    controller.signal.addEventListener("abort", abort, { once: true });
    if (controller.signal.aborted) abort();
    timeout = timers.setTimeout(() => fatalWatchdog(code), DISCOVERY_SUPERVISOR_WATCHDOG_MS);
    try { return await Promise.race([Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return operation(controller.signal);
    }), cancelled]); }
    finally {
      timers.clearTimeout(timeout);
      controller.signal.removeEventListener("abort", abort);
    }
  };

  // The server separates browser starts by five seconds. Ask once after
  // that window, or when a slot frees up. Keep idle polling unchanged and
  // never start new discovery work on these extra checks.
  function checkWaitingExecutions(delay) {
    if (stopped || pollTimer === undefined || executionTimer !== undefined || active.size >= DISCOVERY_CONCURRENCY) return;
    executionTimer = timers.setTimeout(() => {
      executionTimer = undefined;
      if (!stopped && !polling) pollPromise = tick(true);
    }, delay);
  }

  function launch(job, execution = false) {
    const controller = new AbortController();
    const entry = { controller, promise: null, settled: false, heartbeatPending: false,
      heartbeatPromise: null, activationPreparing: false, activationReady: false };
    const key = `${execution ? "execution" : "discovery"}:${job.id}`;
    const jobEvent = { jobId: job.id, kind: execution ? "execution" : "discovery",
      firstPickedUpAt: job.firstPickedUpAt ?? null, startedAt: new Date(now()).toISOString(), deadlineAt: job.deadlineAt,
      ...(!execution ? { workDeadlineAt: new Date(discoveryWorkDeadline(job)).toISOString() } : {}),
      ...(job.coldStart ? { coldStart: job.coldStart } : {}) };
    active.set(key, entry);
    let failureReason = "TOOL_FAILURE";
    const deadlineTimer = timers.setTimeout(() => {
      failureReason = "DEADLINE";
      controller.abort(discoveryError("DISCOVERY_DEADLINE"));
    }, Math.max(0, (execution ? Date.parse(job.deadlineAt) : discoveryWorkDeadline(job)) - now()));
    let leaseTimer;
    const renewLocalLease = expiresAt => {
      if (execution) return;
      timers.clearTimeout(leaseTimer);
      const parsed = Date.parse(expiresAt);
      const setupCutoff = job.setupDeadlineAt == null ? Infinity : Date.parse(job.setupDeadlineAt);
      entry.leaseExpiresAt = Math.min(Date.parse(job.deadlineAt), setupCutoff, Number.isFinite(parsed) ? parsed : now() + 90_000);
      leaseTimer = timers.setTimeout(() => controller.abort(discoveryError("DISCOVERY_LEASE_EXPIRED")), Math.max(1, entry.leaseExpiresAt - now()));
    };
    renewLocalLease(job.leaseExpiresAt);
    const heartbeatTimer = timers.setInterval(() => {
      if (execution || entry.settled || entry.activationPreparing || entry.heartbeatPending || controller.signal.aborted) return;
      entry.heartbeatPending = true;
      entry.heartbeatPromise = (async () => {
        try {
          const acknowledged = await client.heartbeat(job.id, job.leaseToken, controller.signal);
          if (!controller.signal.aborted) renewLocalLease(acknowledged?.job?.leaseExpiresAt);
        } catch (error) {
          if (controller.signal.aborted || entry.settled) return;
          if (error?.code === "DISCOVERY_LEASE_REJECTED" || error?.status === 409) controller.abort(discoveryError("DISCOVERY_LEASE_REJECTED"));
          else if (now() >= entry.leaseExpiresAt) controller.abort(discoveryError("DISCOVERY_LEASE_EXPIRED"));
          else emit("heartbeat_retry_pending", { ...jobEvent });
        }
        finally { entry.heartbeatPending = false; }
      })();
    }, DISCOVERY_HEARTBEAT_MS);
    const cancelled = new Promise((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason ?? discoveryError("DISCOVERY_CANCELLED")), { once: true }));
    cancelled.catch(() => {});
    let activationAcknowledgedAt;
    let activationAcknowledgedMs;
    let acknowledgedMetrics;
    let postActivationTimer;
    let postActivationBudgetExpired = false;
    let rejectPostActivationCleanup;
    const postActivationCleanup = new Promise((_, reject) => { rejectPostActivationCleanup = reject; });
    postActivationCleanup.catch(() => {});
    const assertLiveActivationFences = () => {
      if (!controller.signal.aborted && now() >= entry.leaseExpiresAt) controller.abort(discoveryError("DISCOVERY_LEASE_EXPIRED"));
      if (!controller.signal.aborted && discoveryWorkDeadline(job) <= now()) {
        failureReason = "DEADLINE";
        controller.abort(discoveryError("DISCOVERY_DEADLINE"));
      }
      controller.signal.throwIfAborted();
    };
    const beforeActivate = async () => {
      // Activation retires the server lease. Stop new heartbeats and drain the
      // existing request before its final CAS; expiry/deadline timers stay live.
      if (activationAcknowledgedAt) throw discoveryError("DISCOVERY_ALREADY_ACTIVATED");
      entry.activationPreparing = true;
      timers.clearInterval(heartbeatTimer);
      if (entry.heartbeatPromise) await Promise.race([entry.heartbeatPromise, cancelled]);
      assertLiveActivationFences();
      entry.activationReady = true;
    };
    const afterActivate = ({ metrics } = {}) => {
      // Only the trusted worker calls this after the server activation ACK.
      // A late ACK cannot resurrect a pre-existing lease/deadline cancellation.
      if (!entry.activationReady || entry.heartbeatPending || activationAcknowledgedAt ||
          !metrics || typeof metrics !== "object" || Array.isArray(metrics)) throw discoveryError("DISCOVERY_ACTIVATION_ACK_INVALID");
      assertLiveActivationFences();
      acknowledgedMetrics = structuredClone(metrics);
      activationAcknowledgedMs = now();
      activationAcknowledgedAt = new Date(activationAcknowledgedMs).toISOString();
      timers.clearTimeout(deadlineTimer);
      timers.clearTimeout(leaseTimer);
      postActivationTimer = timers.setTimeout(() => {
        postActivationBudgetExpired = true;
        rejectPostActivationCleanup(discoveryError("DISCOVERY_POST_ACTIVATION_CLEANUP_PENDING"));
      }, 5_000);
    };
    let running;
    let workerSettled = false;
    let settledWorkerOutcome;
    let settledWorkerMetrics;
    let endedEvent;
    let activatedEvent;
    entry.promise = (async () => {
      try {
        if (execution) {
          running = Promise.resolve().then(() => executeRecipe({ recipe: job.recipe, input: job.input, trustedContext: job.trustedContext, deadlineAt: job.deadlineAt,
            helperEnvironment: client.helperEnvironment?.("execution", job), signal: controller.signal }));
          const result = await Promise.race([running, cancelled]);
          await client.executionResult(job.id, job.leaseToken, result, controller.signal);
          emit("execution_completed", { ...jobEvent, completedAt: new Date(now()).toISOString() });
        } else {
          if (discoveryWorkDeadline(job) <= now()) { failureReason = "DEADLINE"; throw discoveryError("DISCOVERY_WORK_DEADLINE"); }
          running = Promise.resolve().then(() => startWorker({ job, workDeadlineAt: new Date(discoveryWorkDeadline(job)).toISOString(), signal: controller.signal, beforeActivate, afterActivate }));
          // Cancellation can win the outer race while the worker is collecting
          // final usage during cleanup. Retain that result without changing the
          // supervisor's lease outcome or claiming activation from a 409.
          running.then(outcome => { workerSettled = true; settledWorkerOutcome = outcome; settledWorkerMetrics = outcome?.metrics; },
            error => { workerSettled = true; settledWorkerMetrics = error?.discoveryMetrics; });
          const outcome = await Promise.race([running, cancelled, postActivationCleanup]);
          if (outcome?.outcome !== "activated") throw discoveryError("DISCOVERY_NO_VERIFIED_RECIPE");
          activatedEvent = { ...jobEvent, completedAt: new Date(now()).toISOString(), metrics: outcome.metrics };
        }
      } catch (error) {
        // Let the existing Desktop repair handoff investigate on Astra. An
        // account/model refusal is a tool failure, never venue evidence.
        const modelFailure = error?.discoveryMetrics?.modelFailure;
        const unavailable = ["DISCOVERY_TURN_FAILED", "LOCAL_MODEL_TURN_FAILED"].includes(error?.code) &&
          modelFailure?.turnStatus === "failed" && modelFailure.errorCategory === "modelUnavailable" && modelFailure.httpStatusCode === 400;
        let retryableFailure = !unavailable && error?.retryable !== false && error?.code !== "STAGEHAND_SOURCE_BUDGET_EXHAUSTED" &&
          !DISCOVERY_NONRETRYABLE_GUARD_CODES.includes(error?.code);
        if (!execution && !activationAcknowledgedAt && job.attempts === 1 && transientModelFailure(error)) {
          // Delay only the existing retry. Keep this owned lease and heartbeat
          // live; cancellation and the original work deadline still win.
          let cooldownTimer;
          try {
            assertLiveActivationFences();
            const cooldownDeadline = error.code === "LOCAL_MODEL_TURN_FAILED" ?
              Math.min(discoveryWorkDeadline(job), Date.parse(job.firstPickedUpAt) + STAGEHAND_SOURCE_BUDGET_MS) : discoveryWorkDeadline(job);
            await Promise.race([
              new Promise(done => { cooldownTimer = timers.setTimeout(done,
                Math.max(0, Math.min(DISCOVERY_MODEL_OVERLOAD_COOLDOWN_MS, cooldownDeadline - now()))); }),
              cancelled, postActivationCleanup,
            ]);
            if (!activationAcknowledgedAt) assertLiveActivationFences();
            if (!activationAcknowledgedAt && now() >= cooldownDeadline && error.code === "LOCAL_MODEL_TURN_FAILED") {
              retryableFailure = false;
              error = Object.assign(discoveryError("STAGEHAND_SOURCE_BUDGET_EXHAUSTED"), { discoveryMetrics: error.discoveryMetrics });
            }
          } catch (cooldownError) { error = cooldownError; }
          finally { timers.clearTimeout(cooldownTimer); }
        }
        if (activationAcknowledgedAt) {
          // The backend activation is durable even if local cleanup fails or
          // exceeds its own budget. Never send fail after its acknowledged CAS.
          activatedEvent = { ...jobEvent, completedAt: new Date(now()).toISOString() };
        } else {
          if (!execution && !stopped && !["DISCOVERY_LEASE_REJECTED", "DISCOVERY_LEASE_EXPIRED"].includes(error?.code)) {
            if (error?.code === "DISCOVERY_ACCESS_REQUIRED") failureReason = "ACCESS_REQUIRED";
            else if (error?.code === "DISCOVERY_UNSUPPORTED") failureReason = "UNSUPPORTED";
            try {
              const retryable = failureReason === "TOOL_FAILURE" && retryableFailure;
              if (typeof client.failWithDiagnostic === "function")
                await client.failWithDiagnostic(job.id, job.leaseToken, failureReason, retryable, makeWorkerTerminalDiagnostic(error));
              else await client.fail(job.id, job.leaseToken, failureReason, retryable);
            }
            catch { /* A stale lease must never be rebound or retried locally. */ }
          }
          endedEvent = { ...jobEvent, completedAt: new Date(now()).toISOString(),
            ...(error?.discoveryMetrics ? { metrics: error.discoveryMetrics } : {}),
            ...(error?.code === "DISCOVERY_NO_VERIFIED_RECIPE" ? {
              diagnosticCode: "NO_VERIFIED_RECIPE", diagnosticReason: noVerifiedRecipeDiagnostic(error.discoveryDiagnostic?.evidence).reason,
            } : {}),
            code: /^[A-Z_]+$/u.test(error?.code ?? "") ? error.code : "DISCOVERY_WORKER_FAILED" };
        }
      } finally {
        entry.settled = true;
        timers.clearInterval(heartbeatTimer);
        timers.clearTimeout(deadlineTimer);
        timers.clearTimeout(leaseTimer);
        timers.clearTimeout(postActivationTimer);
        if (!controller.signal.aborted) controller.abort(discoveryError("DISCOVERY_ATTEMPT_FINISHED"));
        // Keep the slot until cooperative process cleanup completes, bounded if a worker wedges.
        let cleanupTimer;
        const cleanupMs = activationAcknowledgedAt ? Math.max(0, 5_000 - (now() - activationAcknowledgedMs)) : 5_000;
        if (!postActivationBudgetExpired && cleanupMs > 0) {
          await Promise.race([running?.catch(() => {}), new Promise(done => { cleanupTimer = timers.setTimeout(done, cleanupMs); })]);
        }
        timers.clearTimeout(cleanupTimer);
        if (activatedEvent) {
          if (activationAcknowledgedAt) {
            const finalMetrics = !postActivationBudgetExpired && workerSettled && settledWorkerOutcome?.outcome === "activated" &&
              settledWorkerMetrics && typeof settledWorkerMetrics === "object" && !Array.isArray(settledWorkerMetrics);
            emit("activated", { ...activatedEvent, activationAcknowledgedAt, metrics: finalMetrics
              ? { ...structuredClone(settledWorkerMetrics), metricsFinal: true }
              : { ...acknowledgedMetrics, metricsFinal: false, cleanupWarning: "POST_ACTIVATION_CLEANUP_PENDING" } });
          } else emit("activated", activatedEvent);
        }
        if (endedEvent) emit("attempt_ended", { ...endedEvent,
          ...(endedEvent.metrics ?? settledWorkerMetrics ? { metrics: endedEvent.metrics ?? settledWorkerMetrics } : {}) });
        active.delete(key);
        if (execution) checkWaitingExecutions(500);
      }
    })();
  }

  let nextCalendarPoll = 0;
  let calendarRetries = 0;
  // A calendar and an outdoor history read share one background slot. A
  // collision is different from an empty queue. Retry briefly off the usual
  // 15s boundary without starting cold discovery or skipping active alerts.
  function wakeCalendars(delay) {
    if (stopped || pollTimer === undefined || drainRequest()) return;
    if (calendarTimer !== undefined) timers.clearTimeout(calendarTimer);
    nextCalendarPoll = now() + delay;
    calendarTimer = timers.setTimeout(() => {
      calendarTimer = undefined;
      if (!stopped && !polling && !drainRequest()) pollPromise = tick(false, true);
    }, delay);
  }
  async function pollCalendars(signal) {
    const key = "public-calendar";
    if (!readCalendar || !runtimeVersion || active.has(key) || now() < nextCalendarPoll || drainRequest()) return;
    nextCalendarPoll = now() + DISCOVERY_POLL_MS;
    const started = now();
    const { job, retryCalendar, calendarDueInMs } = await client.nextCalendar(signal);
    if (stopped) return;
    if (!job) {
      if (retryCalendar === true && calendarRetries < 2) {
        calendarRetries++;
        wakeCalendars(6_250);
      } else {
        calendarRetries = 0;
        nextCalendarPoll = now() + (retryCalendar === true ? DISCOVERY_POLL_MS : 30_000);
        // A hint is not a claim. Recheck alerts first and honor any drain
        // or in-flight read. Never let a hint create a tight retry loop.
        if (retryCalendar === undefined && Number.isSafeInteger(calendarDueInMs) &&
            calendarDueInMs > 0 && calendarDueInMs <= 45_000) {
          wakeCalendars(Math.max(5_250, calendarDueInMs));
        }
      }
      return;
    }
    // Drain may have arrived while the server was granting this lease.
    // Finish the already reserved read. The next poll will honor the drain.
    calendarRetries = 0;
    const controller = new AbortController();
    const promise = watched(async () => {
      const began = now();
      let phase = "START";
      const times = {};
      const result = await readCalendar(job, controller.signal, stage => {
        if (["LAUNCH","RELAUNCH","NAVIGATION","IDENTITY","CALENDAR"].includes(stage)) {
          phase = stage;
          times[stage] = Math.max(0, now() - began);
        }
      });
      if (!controller.signal.aborted) {
        const elapsedMs = Math.max(0, now() - began);
        await client.calendarResult(job, result, controller.signal);
        // Only closed status values and timings. Never log a URL, token, payload or page error.
        emit("calendar_reported", {
          runtimeVersion,
          calendar: ["anthony","shattuck","mullys","berlin","concord"].includes(job.key) ? job.key : "unknown",
          outcome: ["PAGE","TIMEOUT","IDENTITY","CALENDAR"].includes(result?.failure) ? result.failure
            : Array.isArray(result?.days) && result.days.length ? "READ" : "UNKNOWN",
          phase, times, elapsedMs, observedAt: new Date(now()).toISOString(),
        });
      }
    }, controller, "DISCOVERY_CALENDAR_WATCHDOG_EXPIRED")
      .catch(() => emit("calendar_refresh_failed")).finally(() => {
        active.delete(key);
        wakeCalendars(Math.max(1_000, started + 5_250 - now()));
      });
    active.set(key, { controller, promise });
  }

  async function tick(executionsOnly = false, calendarsOnly = false, drainOnlyNonce) {
    if (stopped || polling) return;
    cancelDrainPoll();
    polling = true;
    let confirmedDrain = false;
    const controller = new AbortController();
    pollController = controller;
    try {
      await watched(async signal => {
        if (drainOnlyNonce) {
          confirmedDrain = !active.size && drainRequest()?.nonce === drainOnlyNonce;
          return;
        }
        while (!stopped && active.size < DISCOVERY_CONCURRENCY) {
          if (drainRequest()) break;
          if (client.nextExecution && executeRecipe) {
            const { job: execution } = await client.nextExecution(workerId, signal);
            if (stopped) break;
            if (execution) {
              validateClaimedRecipeExecution(execution, now());
              if (active.has(`execution:${execution.id}`)) { emit("duplicate_claim_rejected"); break; }
              launch(execution, true);
              checkWaitingExecutions(5_250);
              continue;
            }
          }
          if (executionsOnly) break;
          if (calendarsOnly) {
            await pollCalendars(signal);
            break;
          }
          // Warm recipes need no model catalog. Prepare cold-worker capability
          // before claiming a job so a local prerequisite cannot consume an attempt.
          try {
            await ensureWorkerPrepared();
          } catch (error) {
            // Signed-out calendar refreshes do not use the model. Keep them
            // running while cold discovery waits for Desktop readiness.
            if (!stopped && !signal.aborted && !drainRequest()) await pollCalendars(signal);
            throw error;
          }
          if (stopped || drainRequest()) break;
          const { job } = await client.next(workerId, signal);
          if (stopped) break;
          if (!job) {
            await pollCalendars(signal);
            break;
          }
          validateClaimedDiscoveryJob(job, now());
          if (active.has(`discovery:${job.id}`)) { emit("duplicate_claim_rejected"); break; }
          launch(job);
        }
      }, controller, "DISCOVERY_POLL_WATCHDOG_EXPIRED");
    } catch (error) {
      emit("poll_failed", { code: /^[A-Z_]+$/u.test(error?.code ?? "") ? error.code : "DISCOVERY_API_UNAVAILABLE" });
    } finally {
      polling = false;
      if (pollController === controller) pollController = undefined;
      const drain = drainRequest();
      if (!drainOnlyNonce || (confirmedDrain && !stopped && !active.size && drain?.nonce === drainOnlyNonce)) {
        emit("poll_completed", { observedAt: new Date(now()).toISOString(),
          ...(mode ? { workerMode: mode } : {}),
          ...(mode === "STAGEHAND_SOL" || mode === "NATIVE_SOL" ? { model: DISCOVERY_MODEL } : {}),
          ...(runtimeVersion ? { runtimeVersion } : {}),
          ...(drain ? { drainNonce: drain.nonce, drained: active.size === 0 } : {}) });
        if (drain && !drainOnlyNonce) scheduleDrainPoll(drain.nonce);
      }
    }
  }
  return {
    get activeCount() { return active.size; },
    tick() { pollPromise = tick(); return pollPromise; },
    start() {
      if (stopped || pollTimer) throw discoveryError("DISCOVERY_SUPERVISOR_ALREADY_STARTED");
      emit("supervisor_started", { observedAt: new Date(now()).toISOString(), ...(mode ? { workerMode: mode } : {}) });
      pollTimer = timers.setInterval(() => { if (!polling) pollPromise = tick(); }, DISCOVERY_POLL_MS);
      pollPromise = tick();
      return pollPromise;
    },
    async stop() {
      stopped = true;
      pollController?.abort(discoveryError("DISCOVERY_CANCELLED"));
      timers.clearInterval(pollTimer);
      cancelDrainPoll();
      if (executionTimer !== undefined) timers.clearTimeout(executionTimer);
      if (calendarTimer !== undefined) timers.clearTimeout(calendarTimer);
      for (const entry of active.values()) entry.controller.abort(discoveryError("DISCOVERY_CANCELLED"));
      await pollPromise;
      await Promise.allSettled([...active.values()].map(entry => entry.promise));
    },
  };
}

async function main() {
  const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const client = createCourseDiscoveryClient({
    baseUrl: process.env.COURSE_DISCOVERY_API_ORIGIN,
    deviceToken: process.env.LOCAL_READER_DEVICE_TOKEN,
    browserTransport: process.env.COURSE_DISCOVERY_BROWSER_TRANSPORT ?? "PINNED_HTTP",
    runtimeVersion: process.env.COURSE_DISCOVERY_RUNTIME_SHA,
  });
  const handlers = createCourseDiscoveryHandlers({ client, cwd, mode: process.env.COURSE_DISCOVERY_WORKER_MODE ?? "STAGEHAND_SOL" });
  const supervisor = createCourseDiscoverySupervisor({ ...handlers,
    onFatal() {
      // Abort listeners get a bounded cleanup window. A hung transport cannot
      // keep Task Scheduler's existing nonzero-exit recovery from running.
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 5_000);
    },
    async readCalendar(job, signal, progress) {
      const { require: load } = await import("tsx/cjs/api");
      return load("./simulator-calendar-reader.ts", import.meta.url).readCalendar(job, signal, progress);
    },
    runtimeVersion: process.env.COURSE_DISCOVERY_RUNTIME_SHA,
    readDrain: createRuntimeDrainReader({ path: process.env.COURSE_DISCOVERY_DRAIN_PATH,
      runtimeVersion: process.env.COURSE_DISCOVERY_RUNTIME_SHA }),
    onEvent: event => process.stdout.write(`${JSON.stringify(event)}\n`),
  });
  const stop = () => { void supervisor.stop().then(() => { process.exitCode = 0; }); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await supervisor.start();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { process.stderr.write(`${error.code ?? "DISCOVERY_SUPERVISOR_FAILED"}\n`); process.exitCode = 1; });
}
