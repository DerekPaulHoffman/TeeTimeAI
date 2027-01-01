import "./load-local-env";
import { cityReviewLeads } from "@/lib/automation/outdoor-directory-recovery";
import { outdoorReviewLeads } from "@/lib/automation/outdoor-review-leads";
import { endedOwnerSchema, matchesEndedOwner } from "@/lib/automation/course-support-ended-owner";
import { completedDispatch, saveDispatchCompletion } from "@/lib/automation/responder-dispatch-evidence";

import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  beginCourseSupportCourseDispatch,
  bindCourseSupportCourseDispatch,
  cancelCourseSupportCourseDispatch,
  getCourseSupportCourseDispatchAssignment,
  readImplementationWake,
  planCourseSupportCourseDispatch,
  recordCourseSupportContinuationSent,
  reserveCourseSupportContinuation,
} from "@/lib/automation/course-support-course-dispatch";
import {
  courseSupportContinuationRequestSchema,
  courseSupportContinuationSentRequestSchema,
} from "@/lib/automation/course-support-continuation";
import { classifySimulatorSupportFailure } from "@/lib/automation/simulator-support-failure";
import { inspectCourseSupportQueue, recoverCourseSupportBatch } from "@/lib/automation/course-support-batches";
import { findExpiredOutdoorAssignment, retireStaleOutdoorVerification, scheduleOutdoorReviews } from "@/lib/automation/outdoor-responder-maintenance";
import { refreshPendingCustomerRecoveries } from "@/lib/automation/course-support-customer-recovery";
import {
  AUTOMATION_WORKERS,
  completeAutomationWorker,
  getNextExpectedWorkerRun,
  startAutomationWorker,
} from "@/lib/automation/worker-state";
import { prisma } from "@/lib/prisma";
import { isGeneralDiscoveryEnabled } from "@/lib/course-discovery/config";
import { resolveCodexOwnerThreadId } from "./git-output";

export function readDispatchOption(args: readonly string[], name: string) {
  const indices = args.flatMap((value, index) => value === name ? [index] : []);
  if (indices.length > 1) throw new Error(`${name} may be provided only once.`);
  if (indices.length === 0) return undefined;
  const value = args[indices[0] + 1]?.trim();
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value.`);
  return value;
}

export function readDispatchArguments(args: readonly string[]) {
  const [command, ...options] = args;
  const commands = new Set(["plan", "start", "bind", "cancel", "assignment", "continue", "continued", "check-wake"]);
  if (!command || !commands.has(command)) throw new Error("Use plan, start, bind, cancel, assignment, continue, continued, or check-wake.");
  const allowedValues = new Set(["--assignment-ref", "--child-thread", "--max-starts", "--receipt-file", "--launcher-receipt", "--retry-sports-haus-once"]);
  const allowedFlags = new Set(["--scheduled-cycle", "--confirmed-not-started", "--outdoor-background", "--outdoor-alerts", "--all-courses"]);
  const outdoorBackground = options.includes("--outdoor-background");
  const outdoorAlerts = options.includes("--outdoor-alerts");
  const allCourses = options.includes("--all-courses");
  if ([outdoorBackground, outdoorAlerts, allCourses].filter(Boolean).length > 1) throw new Error("Choose one outdoor scope.");
  if ((outdoorBackground || outdoorAlerts || allCourses) && (command !== "plan" || !options.includes("--scheduled-cycle"))) {
    throw new Error("Outdoor scope requires scheduled dispatch.");
  }
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (allowedFlags.has(option)) continue;
    if (!allowedValues.has(option)) throw new Error("Unknown course-dispatch option.");
    index += 1;
    if (!options[index] || options[index].startsWith("--")) throw new Error(`${option} requires a value.`);
  }
  for (const flag of allowedFlags) {
    if (options.filter(value => value === flag).length > 1) throw new Error(`${flag} may be provided only once.`);
  }
  const assignmentRef = readDispatchOption(options, "--assignment-ref");
  if (command === "check-wake" && (options.length !== 2 || !/^course-assignment-[a-f0-9-]{36}$/u.test(assignmentRef ?? "")))
    throw new Error("A wake check requires only the original assignment reference.");
  const childThreadId = readDispatchOption(options, "--child-thread");
  const controlledRetryOf = readDispatchOption(options, "--retry-sports-haus-once");
  if (controlledRetryOf && (command !== "plan" || options.includes("--scheduled-cycle") || options.includes("--max-starts") ||
      !/^course-assignment-[a-f0-9-]{36}$/u.test(controlledRetryOf))) throw new Error("Sports Haus retry requires an original assignment reference and an unscheduled plan.");
  const maxStartsValue = readDispatchOption(options, "--max-starts");
  const receiptFile = readDispatchOption(options, "--receipt-file");
  const launcherReceiptPath = readDispatchOption(options, "--launcher-receipt");
  const maxStarts = maxStartsValue === undefined ? undefined : Number(maxStartsValue);
  if (maxStarts !== undefined && (!Number.isSafeInteger(maxStarts) || maxStarts < 1 || maxStarts > 15)) {
    throw new Error("--max-starts must be an integer from 1 to 15.");
  }
  if (command === "plan" && (assignmentRef || childThreadId || options.includes("--confirmed-not-started"))) {
    throw new Error("Plan accepts only a start limit and the scheduled-cycle flag.");
  }
  if (command !== "plan" && (!assignmentRef || maxStarts !== undefined || options.includes("--scheduled-cycle"))) {
    throw new Error("This command requires one assignment reference and no plan flags.");
  }
  if ((command === "bind") !== Boolean(childThreadId)) throw new Error("Only bind requires --child-thread.");
  if (launcherReceiptPath && command !== "bind") throw new Error("The original launcher receipt belongs to binding.");
  if (["continue", "continued"].includes(command) !== Boolean(receiptFile)) {
    throw new Error("Only same-worker continuation commands require --receipt-file.");
  }
  if (options.includes("--confirmed-not-started") && command !== "cancel") {
    throw new Error("--confirmed-not-started is reserved for cancellation.");
  }
  if (command === "cancel" && !options.includes("--confirmed-not-started")) {
    throw new Error("Cancellation requires proof that no native worker was started.");
  }
  return { command, assignmentRef, childThreadId, launcherReceiptPath, maxStarts, ...(controlledRetryOf ? { controlledRetryOf } : {}),
    receiptFile, scheduledCycle: options.includes("--scheduled-cycle"), ...(outdoorBackground ? { outdoorBackground } : {}),
    ...(allCourses ? { allCourses } : {}),
    ...(outdoorAlerts ? { outdoorAlerts } : {}) };
}

async function findEndedOwner(head:string) {
  const now=new Date();
  const rows=await prisma.courseSupportBatch.findMany({
    where:{status:"CLAIMED",revision:1,leaseExpiresAt:{lte:now},completedAt:null,releaseSha:null,deployedAt:null,
      incidents:{some:{result:"PENDING",incident:{engineeringOnly:true,activeRealSearchCount:0,status:"AUTO_INVESTIGATING"}}}},
    orderBy:[{leaseExpiresAt:"asc"},{id:"asc"}],take:20,
    select:{id:true,reference:true,baseSha:true,revision:true,summary:true,heartbeatAt:true,
      ownerThreadId:true,ownerAutomationRunId:true,leaseExpiresAt:true},
  });
  for (const row of rows) {
    const assignment=(row.summary as {dispatchAssignmentRef?:unknown}|null)?.dispatchAssignmentRef;
    if (typeof assignment!=="string" || !/^course-assignment-[a-f0-9-]{36}$/.test(assignment)) continue;
    try {
      const path=resolve(".codex-artifacts","desktop-recovery-observed-"+assignment+".private.json");
      const info=lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size>4096) continue;
      const receipt=endedOwnerSchema.safeParse(JSON.parse(readFileSync(path,"utf8")));
      if (receipt.success && matchesEndedOwner(row,receipt.data,head,now)) return {id:row.id,receipt:receipt.data};
    } catch { /* Incomplete observations cannot authorize cleanup. */ }
  }
}

export function readDispatchGitState(requireCurrentMain = true) {
  const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", windowsHide: true }).trim();
  const baseSha = git(["rev-parse", "HEAD"]);
  const currentMain = git(["rev-parse", "origin/main"]);
  const branch = git(["branch", "--show-current"]);
  if (!branch || branch === "main" || git(["status", "--porcelain"]) || (requireCurrentMain && baseSha !== currentMain) || !/^[a-f0-9]{40}$/.test(baseSha)) {
    throw new Error("Course dispatch requires a clean named task branch at current origin/main.");
  }
  return { baseSha, branch };
}

type DispatchPlan = Awaited<ReturnType<typeof planCourseSupportCourseDispatch>>;
type LegacyInspection = Awaited<ReturnType<typeof inspectCourseSupportQueue>>;

export function courseDispatchMayInspectLegacy(plan: DispatchPlan) {
  if (!plan.acquired) return false;
  return plan.value.launchItems.length === 0 && plan.value.reservedCount === 0 &&
    plan.value.eligibleCount === 0 && plan.value.attention.startingCount === 0 &&
    plan.value.attention.boundCount === 0 && (plan.value.continuationItems?.length ?? 0) === 0 &&
    (plan.value.attention.expiredRecoveredImplementationCount ?? 0) === 0 &&
    (plan.value.attention.unconfirmedLaunchCount ?? 0) === 0 &&
    (plan.value.fullRepairContinuationItems?.length ?? 0) === 0 &&
    (plan.value.continuationAttentionCount ?? 0) === 0;
}

export function readCourseDispatchContinuationReceipt(path: string) {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > 16_384) {
    throw new Error("Continuation requires one bounded private JSON receipt file.");
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

export function formatCourseDispatchFailure(error: unknown) {
  const failure = classifySimulatorSupportFailure(error, "COMMAND");
  return `${JSON.stringify({ outcome: "course_dispatch_failed", failure, preserveAssignment: true })}\n` +
    "Course dispatch failed; preserve assignment state and stop this launch.\n";
}

export function selectCourseDispatchLegacyHandoff(inspection: LegacyInspection) {
  const { handoff } = inspection;
  if (handoff.action === "RESUME" && inspection.ownedByCurrentTask && inspection.activeWriter?.batchRef) {
    return { ...handoff, batchRef: inspection.activeWriter.batchRef };
  }
  if (handoff.action === "RECOVER" && inspection.expiredBatch?.batchRef &&
      !inspection.expiredBatch.dispatchAssigned) {
    return { ...handoff, batchRef: inspection.expiredBatch.batchRef };
  }
  if (handoff.action === "CLAIM" && inspection.dueRealCount === 0 &&
      handoff.maxCourses === 1 &&
      ["COMPLETE", "PER_INCIDENT_BOUND_EXCEEDED"].includes(inspection.candidateHistoryEvidenceStatus) &&
      ["ORDINARY_DISPATCH", "PARKED_CAMPAIGN"].includes(handoff.source)) {
    // A complete aggregate read removes only overflowing incidents. The owned
    // claim independently revalidates the retained selection under its writer lease.
    return handoff;
  }
  return null;
}

export async function planCourseDispatchCycle(
  input: { ownerThreadId: string; baseSha: string; maxStarts?: number; scheduledCycle: boolean; controlledRetryOf?: string; outdoorBackground?: boolean; outdoorAlerts?: boolean; allCourses?: boolean },
  dependencies = {
    plan: planCourseSupportCourseDispatch,
    refresh: refreshPendingCustomerRecoveries,
    inspect: inspectCourseSupportQueue,
  },
) {
  if ((input.outdoorAlerts || input.allCourses) && !input.scheduledCycle) throw new Error("Outdoor alerts require scheduled dispatch.");
  if ((input.outdoorAlerts || input.allCourses) && !isGeneralDiscoveryEnabled()) {
    throw new Error("Outdoor alert repair requires general course discovery.");
  }
  const plan = await dependencies.plan({
    ...(input.outdoorBackground ? { outdoorBackground: true } : {}),
    ...(input.allCourses ? { allCourses: true } : {}),
    ...(input.outdoorAlerts ? { outdoorAlerts: true } : {}),
    ownerThreadId: input.ownerThreadId, baseSha: input.baseSha, maxStarts: input.maxStarts, ...(input.controlledRetryOf ? { controlledRetryOf: input.controlledRetryOf } : {}),
  });
  if (input.outdoorBackground || input.outdoorAlerts || input.allCourses || input.controlledRetryOf || !plan.acquired || !courseDispatchMayInspectLegacy(plan)) return plan;
  // The plan's writer transition has committed before this legacy read.
  // Native reservations and pending active-future courses fence fallback.
  const customerRecovery = await dependencies.refresh();
  const inspection = await dependencies.inspect({
    requestingThreadId: input.ownerThreadId,
    completeParkedCampaignIfDone: input.scheduledCycle,
    admissionRuntimeVersion: input.baseSha,
  });
  return {
    ...plan,
    value: { ...plan.value, legacyInspection: {
      outcome: inspection.outcome,
      handoff: selectCourseDispatchLegacyHandoff(inspection),
      customerRecovery: {
        inspectedCount: customerRecovery.inspectedCount,
        completedCount: customerRecovery.completedCount,
        pendingCount: customerRecovery.pendingCount,
      },
      dueRealCount: inspection.dueRealCount,
      dueEngineeringCount: inspection.dueEngineeringCount,
      candidateHistoryEvidenceStatus: inspection.candidateHistoryEvidenceStatus,
    } },
  };
}

type DispatchStart = Pick<Awaited<ReturnType<typeof startAutomationWorker>>["worker"],
  "lastStartedAt" | "lastCompletedAt" | "lastOutcome" | "runnerVersion">;

async function recordFailedDispatch(start: DispatchStart, outcome: "course_dispatch_failed" | "course_dispatch_writer_busy_failed") {
  const config = AUTOMATION_WORKERS.COURSE_SUPPORT;
  const tick = config.cadenceSeconds * 1000;
  // A second parent may have finished either before our start or while we
  // waited. A losing writer owns neither that receipt nor the newer run.
  if (!start.lastStartedAt || (start.lastOutcome === completedDispatch && start.lastCompletedAt &&
      Math.floor(+start.lastCompletedAt / tick) >= Math.floor(+start.lastStartedAt / tick))) return;
  const now = new Date();
  await prisma.automationWorkerState.updateMany({
    where: { workerKey: config.workerKey, desiredState: "ACTIVE", runnerVersion: start.runnerVersion,
      lastStartedAt: start.lastStartedAt, lastCompletedAt: start.lastCompletedAt, lastOutcome: start.lastOutcome },
    data: { lastOutcome: outcome, lastHeartbeatAt: now, lastCompletedAt: now, nextExpectedAt: getNextExpectedWorkerRun(now, config) },
  }).catch(() => console.warn("Could not record the unsuccessful dispatch."));
}

export async function finishScheduledDispatch(plan: DispatchPlan, start: DispatchStart,
  input: { allCourses?: boolean; outdoorAlerts?: boolean; baseSha: string; ownerThreadId: string }) {
  if (plan.acquired === false && Object.keys(plan).length === 1) {
    await recordFailedDispatch(start, "course_dispatch_writer_busy_failed");
    return;
  }
  if (plan.acquired !== true || !Array.isArray(plan.value?.launchItems) ||
      (input.allCourses && plan.value.scope !== "ALL_COURSES")) {
    throw new Error("Course dispatch returned an ambiguous plan.");
  }
  // A committed plan still needs its launcher if recording the completion
  // fails. Do not repeat reservations or suppress the scheduled JSON result.
  const worker = await completeAutomationWorker(AUTOMATION_WORKERS.COURSE_SUPPORT,
    input.allCourses ? completedDispatch : input.outdoorAlerts ? "outdoor_alert_dispatch_complete" : "course_dispatch_complete")
    .catch(() => null);
  if (!worker) {
    console.warn("Dispatch completion unavailable. Preserving the completed plan.");
    return;
  }
  if (input.allCourses) await saveDispatchCompletion(prisma, worker, input.baseSha, input.ownerThreadId)
    .catch(() => console.warn("Dispatch history unavailable. Preserving the completed plan."));
}

async function main() {
  const input = readDispatchArguments(process.argv.slice(2));
  if (!process.env.DATABASE_URL?.trim() || !/^postgres(?:ql)?:\/\//.test(process.env.DATABASE_URL.trim())) {
    throw new Error("Course dispatch requires the explicit database environment.");
  }
  const ownerThreadId = resolveCodexOwnerThreadId({ environmentOwnerThreadId: process.env.CODEX_THREAD_ID });
  // Binding an already-created child must survive another worker's legitimate
  // main advance. The durable assignment still supplies its own exact fences.
  const { baseSha, branch } = readDispatchGitState(["plan", "start", "continue", "check-wake"].includes(input.command));
  let scheduled: DispatchStart | undefined;
  try {
    if (input.scheduledCycle) {
      const worker = await startAutomationWorker(AUTOMATION_WORKERS.COURSE_SUPPORT, { runnerVersion: baseSha });
      if (!worker.allowed) {
        process.stdout.write(`${JSON.stringify({ outcome: "paused_by_control_plane", launchItems: [] })}\n`);
        return;
      }
      scheduled = worker.worker;
    }
    let result: unknown;
    if (input.command === "plan") {
      if (scheduled && !input.controlledRetryOf) {
        // Legacy inspection is skipped whenever there is other work. Do not
        // let a steady stream of new launches strand expired background jobs.
        try {
          const retired = await retireStaleOutdoorVerification(true);
          const stopped = retired ? undefined : await findEndedOwner(baseSha).catch(()=>undefined);
          const batchId = retired ? undefined : stopped?.id ?? await findExpiredOutdoorAssignment();
          if (batchId) {
            await recoverCourseSupportBatch({
              batchId, requestingThreadId: ownerThreadId, currentBranch: branch,
              currentHeadSha: baseSha, dirtyPaths: [], releaseIsPublished: false, idleAssignmentOnly: true,
              ...(stopped?{endedOwner:stopped.receipt}:{}),
            });
          }
        } catch {
          console.warn("Outdoor assignment cleanup deferred. Recheck on the next scheduled cycle.");
        }
        try {
          let leads: ReturnType<typeof outdoorReviewLeads> = [];
          if (input.allCourses || input.outdoorAlerts || input.outdoorBackground) {
            try {
              if (process.env.USERPROFILE) {
                const report: unknown = JSON.parse(readFileSync(
                  resolve(process.env.USERPROFILE, ".codex", "automations",
                    "tee-time-spot-course-support-responder", "outdoor-sources.json"), "utf8"));
                leads = outdoorReviewLeads(report);
                const city = await cityReviewLeads(prisma, report);
                // Let validation reject conflicting candidates for the same course.
                leads.push(...city.filter(c => !leads.some(l => l.id === c.id && l.url === c.url)));
              }
            } catch { /* Optional hints cannot block scheduled work. */ }
          }
          await scheduleOutdoorReviews(true, leads, Boolean(input.allCourses || input.outdoorBackground));
        } catch {
          console.warn("Outdoor review admission deferred. Existing work keeps priority.");
        }
      }
      const plan = await planCourseDispatchCycle({
        ownerThreadId, baseSha, maxStarts: input.maxStarts, controlledRetryOf: input.controlledRetryOf, scheduledCycle: input.scheduledCycle,
        outdoorBackground: input.outdoorBackground,
        outdoorAlerts: input.outdoorAlerts,
        allCourses: input.allCourses,
      });
      result = plan;
      if (scheduled) await finishScheduledDispatch(plan, scheduled, { ...input, baseSha, ownerThreadId });
    } else if (input.command === "check-wake") {
      result = await readImplementationWake(input.assignmentRef!, baseSha);
    } else if (input.command === "start") {
      result = await beginCourseSupportCourseDispatch({ ownerThreadId, assignmentRef: input.assignmentRef!, baseSha });
    } else if (input.command === "bind") {
      result = await bindCourseSupportCourseDispatch({ ownerThreadId, assignmentRef: input.assignmentRef!, childThreadId: input.childThreadId!, launcherReceiptPath: input.launcherReceiptPath });
    } else if (input.command === "cancel") {
      result = await cancelCourseSupportCourseDispatch({ ownerThreadId, assignmentRef: input.assignmentRef!, confirmedNotCreated: true });
    } else if (input.command === "continue") {
      const receipt = courseSupportContinuationRequestSchema.parse(readCourseDispatchContinuationReceipt(input.receiptFile!));
      result = await reserveCourseSupportContinuation({ ownerThreadId, assignmentRef: input.assignmentRef!,
        currentMainSha: baseSha, ...receipt });
    } else if (input.command === "continued") {
      const receipt = courseSupportContinuationSentRequestSchema.parse(readCourseDispatchContinuationReceipt(input.receiptFile!));
      result = await recordCourseSupportContinuationSent({ ownerThreadId, assignmentRef: input.assignmentRef!, ...receipt });
    } else {
      result = await getCourseSupportCourseDispatchAssignment({ assignmentRef: input.assignmentRef!, childThreadId: ownerThreadId });
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    if (scheduled) await recordFailedDispatch(scheduled, "course_dispatch_failed");
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(formatCourseDispatchFailure(error));
    process.exitCode = 1;
  });
}
