import "./load-local-env";

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { refreshPendingCustomerRecoveries } from "@/lib/automation/course-support-customer-recovery";
import { closeExpiredCourseSupportDemand } from "@/lib/automation/course-support-course-dispatch";
import { shouldContinueOwnedFullRepair } from "@/lib/automation/course-support-full-repair";
import { CourseSupportRuntimeUpdateFailure, prepareCourseSupportRuntime } from "@/lib/automation/course-support-runtime-update";
import { settleCourseSupportRecoveryFence } from "@/lib/automation/course-support-recovery-progress";
import { waitForCourseSupportPathAdmission } from "@/lib/automation/course-support-path-admission";
import { promisify } from "node:util";

import {
  normalizeGitCommandOutput,
  parseGitNulPaths,
  parseGitPorcelainV1ZPaths,
  resolveCodexOwnerThreadId
} from "./git-output";

import {
  appendCourseSupportBatchPath,
  backfillCourseSupportResponderState,
  claimCourseSupportBatch,
  CourseSupportClaimReplanRequired,
  chooseCourseSupportReleaseDiffBase,
  closeoutCourseSupportBatch,
  canVerifyUnchangedCourseSupportRuntime,
  getCourseSupportBatchPacket,
  getCourseSupportBatchRecoveryProvenance,
  grantOwnedCourseSupportVerificationStageDeadline,
  getOwnedCourseSupportLeaseToken,
  getOwnedGenericCourseSourceResearchInput,
  getOwnedCourseSupportSourceSearchContext,
  heartbeatCourseSupportBatch,
  holdOwnedCourseSupportVerificationRuntime,
  inspectCourseSupportQueue,
  markCourseSupportBatchNeedsHuman,
  recordOwnedCourseSupportSourceSearchResult,
  recoverCourseSupportBatch,
  recordCourseSupportClaimStateChurn,
  renewCourseSupportBatchOperationLease,
  resumeOwnedCourseSupportVerificationRuntime,
  resolveCourseSupportBatchReference,
  verifyCourseSupportBatch,
  type CourseSupportReleaseAdvanceProof
} from "@/lib/automation/course-support-batches";
import { getAutomationRuntimeVersion } from "@/lib/automation/runtime-version";
import { createAddressPinnedPublicFetch, researchGenericCourseIdentity } from "@/lib/automation/search-monitoring-discovery";
import { runWithProviderRequestLease } from "@/lib/automation/provider-request-lease";
import {
  AUTOMATION_WORKERS,
  completeAutomationWorker,
  isAutomationWorkerExecutionAllowed,
  runWithAutomationWorkerHeartbeat,
  shouldRecordAutomationWorkerCycle,
  startAutomationWorker
} from "@/lib/automation/worker-state";
import { contractRenewalTiming, runCourseSupportLeaseWatch } from "@/lib/automation/course-support-lease-watch";
import type { CourseSupportEvidenceRefreshReason } from "@/lib/automation/course-support-closeout-errors";
import {
  assertCourseSupportVerificationWatchFlags,
  closeoutSettledCourseSupportVerification,
  createBoundedCourseSupportRenewal,
  runWithBoundedCourseSupportHeartbeat,
  runCourseSupportVerificationPass,
  runCourseSupportVerificationWatch,
  selectCourseSupportVerificationEndpointDeadline,
  selectCourseSupportVerificationStopMode,
  type CourseSupportVerificationWatchFailureCode
} from "@/lib/automation/course-support-verification-watch";
import { getProviderCoverageDashboard } from "@/lib/automation/provider-coverage";
import {
  buildCourseSupportAcceptanceHistoryMachineRecord,
  CourseSupportReleaseLineageError,
  getCourseSupportAcceptanceHistory,
  parseCourseSupportAcceptanceHistoryOptions,
  type CourseSupportAcceptanceHistoryOptions
} from "@/lib/automation/course-support-acceptance-history";
import { persistOwnedCourseSupportBrowserPlaybookStages } from "@/lib/automation/course-support-browser-stages";
import { attachCourseSupportAcceptanceProjectionFromWorker } from "@/lib/operator/course-support-acceptance-process";
import {
  getResponderThreadPolicy,
  sanitizeResponderText,
  sanitizeResponderValue,
  type ResponderFailureDomain,
  type ResponderOutcome
} from "@/lib/automation/course-support-responder-policy";
import { inspectOwnedCourseSupportProviderContract } from "@/lib/automation/provider-contract-inspection";
import {
  getOwnedCourseSupportResearchContext,
  registerOwnedCourseSupportResearchSpecialist,
  validateOwnedCourseSupportResearchContext,
} from "@/lib/automation/course-support-research-context";
import { isCourseSupportLineageThreadRef } from "@/lib/automation/course-support-lineage";
import type {
  VercelDeploymentInspection,
  VercelDeploymentList,
} from "@/lib/deployments/vercel-git";
import { GitDeploymentReadOnlyFailure, waitForGitDeployment, type GitDeploymentPromotionInspection } from "@/lib/deployments/wait-for-git-deployment";

import {
  getPersistableBrowserOperationFailure,
  runBrowserProbe
} from "./browser-probe-needed-adapters";

export {
  buildCourseSupportAcceptanceHistoryMachineRecord,
  COURSE_SUPPORT_ACCEPTANCE_HISTORY_MACHINE_RECORD_TYPE,
  COURSE_SUPPORT_RELEASE_LINEAGE_FAILURE_CLASS,
  CourseSupportReleaseLineageError,
  parseCourseSupportAcceptanceHistoryOptions
} from "@/lib/automation/course-support-acceptance-history";

const RESPONDER_OUTCOMES = new Set<ResponderOutcome>([
  "success",
  "classification_only",
  "partial",
  "retryable_failed",
  "needs_human",
  "blocked_auth",
  "blocked_env",
  "blocked_git",
  "migration_failed",
  "deploy_failed",
  "production_verification_failed",
  "privacy_incident",
  "delivery_incident",
  "unsafe_provider",
  "repeated_sla_failure",
  "command_failed"
]);
const FAILURE_DOMAINS = new Set<ResponderFailureDomain>([
  "NONE",
  "PRIVACY",
  "DELIVERY",
  "UNSAFE_PROVIDER",
  "MIGRATION",
  "DEPLOYMENT",
  "PRODUCTION_VERIFICATION",
  "AUTH",
  "ENV",
  "GIT",
  "SLA"
]);
const COURSE_SUPPORT_OPERATION_HEARTBEAT_INTERVAL_MS = 4 * 60 * 1_000;
const execFileAsync = promisify(execFile);

type CourseSupportDatabaseEnvironment = {
  [key: string]: string | undefined;
  DATABASE_URL?: string;
};

export const COURSE_SUPPORT_DATABASE_URL_FAILURE_CLASS =
  "DATABASE_URL_MISSING";
export const COURSE_SUPPORT_COVERAGE_MACHINE_RECORD_TYPE =
  "course_support_coverage";
export const COURSE_SUPPORT_COVERAGE_MACHINE_SCHEMA_VERSION = 1;
const COURSE_SUPPORT_COVERAGE_MACHINE_OUTCOMES = new Set<string>([
  ...RESPONDER_OUTCOMES,
  "ready",
  "paused_by_control_plane"
]);

type CourseSupportCoverageOptions = {
  machine: boolean;
};

export type CourseSupportCoverageMachineFailure = {
  failureDomain: ResponderFailureDomain | null;
  failureClass: typeof COURSE_SUPPORT_DATABASE_URL_FAILURE_CLASS | null;
  durableCloseoutRecorded: boolean | null;
  threadDisposition: "ARCHIVE" | "KEEP_VISIBLE" | null;
};

const COURSE_SUPPORT_COVERAGE_MACHINE_CATEGORIES = [
  "MONITORED",
  "SUPPORTED_READY",
  "SUPPORTED_DEGRADED",
  "TECHNICAL_CONSTRAINT",
  "PHONE_OR_WALK_IN",
  "UNSUPPORTED_FAMILY",
  "SOURCE_UNVERIFIED",
  "PRIVATE_OR_INVALID"
] as const;
const COURSE_SUPPORT_COVERAGE_MACHINE_RECOMMENDED_ACTIONS = [
  "RUN_TYPED_ADAPTER",
  "DISCOVER_WITH_HTTP",
  "DISCOVER_WITH_BROWSER",
  "VERIFY_TECHNICAL_CONSTRAINT",
  "RETRY_PROVIDER",
  "REPAIR_PROVIDER_ADAPTER",
  "FINAL_TECHNICAL_CONSTRAINT",
  "FINAL_MANUAL_BOOKING",
  "FINAL_PRIVATE_OR_INVALID"
] as const;
const COURSE_SUPPORT_COVERAGE_MACHINE_CLAIM_ACTIONS = [
  "VERIFY_CURRENT_RUNTIME",
  "SEARCH_FOR_OFFICIAL_SOURCE",
  "INSPECT_PROVIDER_CONTRACT",
  "IMPLEMENT_REUSABLE_SUPPORT",
  "COMPLETE_CLASSIFICATION",
  "WAIT_FOR_MATERIAL_CHANGE"
] as const;

type CourseSupportCoverageMachineActionMetric = {
  selectedCount: number | null;
  confirmedExecutedCount: number | null;
  executionUnavailableCount: number | null;
  zeroExecutionCount: number | null;
  nonzeroExecutionCount: number | null;
  zeroExecutionUnavailableCount: number | null;
  executedCount: number | null;
  executionAvailability: "available" | "partial" | "unavailable" | null;
  zeroExecutionTotal: number | null;
};

type CourseSupportCoverageMachineActionTelemetry = {
  schemaVersion: 1 | null;
  windowDays: number | null;
  windowStartedAt: string | null;
  windowEndedAt: string | null;
  completedBatchCount: number | null;
  completedEntryCount: number | null;
  selectedActionCount: number | null;
  selectedActionUnavailableCount: number | null;
  confirmedExecutedActionCount: number | null;
  executedActionCount: number | null;
  executionUnavailableCount: number | null;
  zeroExecutionCount: number | null;
  nonzeroExecutionCount: number | null;
  zeroExecutionTotal: number | null;
  zeroExecutionUnavailableCount: number | null;
  actions: Record<
    (typeof COURSE_SUPPORT_COVERAGE_MACHINE_CLAIM_ACTIONS)[number],
    CourseSupportCoverageMachineActionMetric
  >;
};

export type CourseSupportCoverageMachineValue = {
  schemaVersion: 3 | null;
  observedAt: string | null;
  totalCourseCount: number | null;
  eligibleCourseCount: number | null;
  effectiveMonitoredCourseCount: number | null;
  effectiveCoveragePercent: number | null;
  categories: Record<
    (typeof COURSE_SUPPORT_COVERAGE_MACHINE_CATEGORIES)[number],
    number | null
  >;
  recommendedActions: Record<
    (typeof COURSE_SUPPORT_COVERAGE_MACHINE_RECOMMENDED_ACTIONS)[number],
    number | null
  >;
  sourceUnverifiedFinalCandidateCount: number | null;
  actionTelemetry: CourseSupportCoverageMachineActionTelemetry | null;
  providerGroupCount: number | null;
  providerGroupLimit: number | null;
  omittedProviderGroupCount: number | null;
};

export function parseCourseSupportCoverageOptions(
  args: readonly string[]
): CourseSupportCoverageOptions {
  const unknownArguments = args.filter((argument) => argument !== "--machine");
  if (unknownArguments.length > 0) {
    throw new Error("Unknown coverage option. Only --machine is supported.");
  }
  if (args.filter((argument) => argument === "--machine").length > 1) {
    throw new Error("--machine may be provided only once.");
  }
  return { machine: args.includes("--machine") };
}

export function buildCourseSupportCoverageMachineRecord(input: {
  outcome: string;
  coverage?: unknown;
  failure?: unknown;
}) {
  return {
    outcome: COURSE_SUPPORT_COVERAGE_MACHINE_OUTCOMES.has(input.outcome)
      ? input.outcome
      : "command_failed",
    recordType: COURSE_SUPPORT_COVERAGE_MACHINE_RECORD_TYPE,
    schemaVersion: COURSE_SUPPORT_COVERAGE_MACHINE_SCHEMA_VERSION,
    coverage:
      input.coverage === undefined
        ? null
        : projectCourseSupportCoverageMachineValue(input.coverage),
    failure:
      input.failure === undefined || input.failure === null
        ? null
        : projectCourseSupportCoverageMachineFailure(input.failure)
  };
}

function projectCourseSupportCoverageMachineFailure(
  value: unknown
): CourseSupportCoverageMachineFailure {
  const failure =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    failureDomain:
      typeof failure.failureDomain === "string" &&
      FAILURE_DOMAINS.has(failure.failureDomain as ResponderFailureDomain)
        ? (failure.failureDomain as ResponderFailureDomain)
        : null,
    failureClass:
      failure.failureClass === COURSE_SUPPORT_DATABASE_URL_FAILURE_CLASS
        ? COURSE_SUPPORT_DATABASE_URL_FAILURE_CLASS
        : null,
    durableCloseoutRecorded:
      typeof failure.durableCloseoutRecorded === "boolean"
        ? failure.durableCloseoutRecorded
        : null,
    threadDisposition:
      failure.threadDisposition === "ARCHIVE" ||
      failure.threadDisposition === "KEEP_VISIBLE"
        ? failure.threadDisposition
        : null
  };
}

function projectCourseSupportCoverageMachineValue(
  value: unknown
): CourseSupportCoverageMachineValue {
  const coverage = courseSupportCoverageMachineRecord(value);
  return {
    schemaVersion: coverage.schemaVersion === 3 ? 3 : null,
    observedAt: courseSupportCoverageMachineTimestamp(coverage.observedAt),
    totalCourseCount: courseSupportCoverageMachineCount(
      coverage.totalCourseCount
    ),
    eligibleCourseCount: courseSupportCoverageMachineCount(
      coverage.eligibleCourseCount
    ),
    effectiveMonitoredCourseCount: courseSupportCoverageMachineCount(
      coverage.effectiveMonitoredCourseCount
    ),
    effectiveCoveragePercent: courseSupportCoverageMachineFiniteNumber(
      coverage.effectiveCoveragePercent
    ),
    categories: projectCourseSupportCoverageMachineCounts(
      coverage.categories,
      COURSE_SUPPORT_COVERAGE_MACHINE_CATEGORIES
    ),
    recommendedActions: projectCourseSupportCoverageMachineCounts(
      coverage.recommendedActions,
      COURSE_SUPPORT_COVERAGE_MACHINE_RECOMMENDED_ACTIONS
    ),
    sourceUnverifiedFinalCandidateCount: courseSupportCoverageMachineCount(
      coverage.sourceUnverifiedFinalCandidateCount
    ),
    actionTelemetry: projectCourseSupportCoverageMachineActionTelemetry(
      coverage.actionTelemetry
    ),
    providerGroupCount: courseSupportCoverageMachineCount(
      coverage.providerGroupCount
    ),
    providerGroupLimit: courseSupportCoverageMachineCount(
      coverage.providerGroupLimit
    ),
    omittedProviderGroupCount: courseSupportCoverageMachineCount(
      coverage.omittedProviderGroupCount
    )
  };
}

function projectCourseSupportCoverageMachineActionTelemetry(
  value: unknown
): CourseSupportCoverageMachineActionTelemetry | null {
  if (!courseSupportCoverageMachineIsRecord(value)) return null;
  const telemetry = value;
  const actions = courseSupportCoverageMachineRecord(telemetry.actions);
  return {
    schemaVersion: telemetry.schemaVersion === 1 ? 1 : null,
    windowDays: courseSupportCoverageMachineCount(telemetry.windowDays),
    windowStartedAt: courseSupportCoverageMachineTimestamp(
      telemetry.windowStartedAt
    ),
    windowEndedAt: courseSupportCoverageMachineTimestamp(telemetry.windowEndedAt),
    completedBatchCount: courseSupportCoverageMachineCount(
      telemetry.completedBatchCount
    ),
    completedEntryCount: courseSupportCoverageMachineCount(
      telemetry.completedEntryCount
    ),
    selectedActionCount: courseSupportCoverageMachineCount(
      telemetry.selectedActionCount
    ),
    selectedActionUnavailableCount: courseSupportCoverageMachineCount(
      telemetry.selectedActionUnavailableCount
    ),
    confirmedExecutedActionCount: courseSupportCoverageMachineCount(
      telemetry.confirmedExecutedActionCount
    ),
    executedActionCount: courseSupportCoverageMachineCount(
      telemetry.executedActionCount
    ),
    executionUnavailableCount: courseSupportCoverageMachineCount(
      telemetry.executionUnavailableCount
    ),
    zeroExecutionCount: courseSupportCoverageMachineCount(
      telemetry.zeroExecutionCount
    ),
    nonzeroExecutionCount: courseSupportCoverageMachineCount(
      telemetry.nonzeroExecutionCount
    ),
    zeroExecutionTotal: courseSupportCoverageMachineCount(
      telemetry.zeroExecutionTotal
    ),
    zeroExecutionUnavailableCount: courseSupportCoverageMachineCount(
      telemetry.zeroExecutionUnavailableCount
    ),
    actions: Object.fromEntries(
      COURSE_SUPPORT_COVERAGE_MACHINE_CLAIM_ACTIONS.map((action) => [
        action,
        projectCourseSupportCoverageMachineActionMetric(actions[action])
      ])
    ) as CourseSupportCoverageMachineActionTelemetry["actions"]
  };
}

function projectCourseSupportCoverageMachineActionMetric(
  value: unknown
): CourseSupportCoverageMachineActionMetric {
  const metric = courseSupportCoverageMachineRecord(value);
  const executionAvailability = metric.executionAvailability;
  return {
    selectedCount: courseSupportCoverageMachineCount(metric.selectedCount),
    confirmedExecutedCount: courseSupportCoverageMachineCount(
      metric.confirmedExecutedCount
    ),
    executionUnavailableCount: courseSupportCoverageMachineCount(
      metric.executionUnavailableCount
    ),
    zeroExecutionCount: courseSupportCoverageMachineCount(
      metric.zeroExecutionCount
    ),
    nonzeroExecutionCount: courseSupportCoverageMachineCount(
      metric.nonzeroExecutionCount
    ),
    zeroExecutionUnavailableCount: courseSupportCoverageMachineCount(
      metric.zeroExecutionUnavailableCount
    ),
    executedCount: courseSupportCoverageMachineCount(metric.executedCount),
    executionAvailability:
      executionAvailability === "available" ||
      executionAvailability === "partial" ||
      executionAvailability === "unavailable"
        ? executionAvailability
        : null,
    zeroExecutionTotal: courseSupportCoverageMachineCount(
      metric.zeroExecutionTotal
    )
  };
}

function projectCourseSupportCoverageMachineCounts<Key extends string>(
  value: unknown,
  keys: readonly Key[]
) {
  const source = courseSupportCoverageMachineRecord(value);
  return Object.fromEntries(
    keys.map((key) => [key, courseSupportCoverageMachineCount(source[key])])
  ) as Record<Key, number | null>;
}

function courseSupportCoverageMachineCount(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

function courseSupportCoverageMachineFiniteNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function courseSupportCoverageMachineTimestamp(value: unknown) {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value
    ? value
    : null;
}

function courseSupportCoverageMachineRecord(
  value: unknown
): Record<string, unknown> {
  return courseSupportCoverageMachineIsRecord(value) ? value : {};
}

function courseSupportCoverageMachineIsRecord(
  value: unknown
): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export class CourseSupportDatabaseEnvironmentError extends Error {
  readonly outcome: ResponderOutcome = "blocked_env";
  readonly failureDomain: ResponderFailureDomain = "ENV";
  readonly failureClass = COURSE_SUPPORT_DATABASE_URL_FAILURE_CLASS;

  constructor() {
    super(
      "Course-support database access requires an explicit DATABASE_URL; run the command through the configured environment wrapper."
    );
    this.name = "CourseSupportDatabaseEnvironmentError";
  }
}

export function requireExplicitCourseSupportDatabaseUrl(
  environment: CourseSupportDatabaseEnvironment
) {
  const databaseUrl = environment.DATABASE_URL?.replace(/^\uFEFF/, "").trim();
  if (!databaseUrl) {
    throw new CourseSupportDatabaseEnvironmentError();
  }
  return databaseUrl;
}

export async function runWithExplicitCourseSupportDatabaseUrl<T>(
  environment: CourseSupportDatabaseEnvironment,
  operation: () => Promise<T> | T
) {
  requireExplicitCourseSupportDatabaseUrl(environment);
  return operation();
}

async function main() {
  await runWithExplicitCourseSupportDatabaseUrl(
    process.env,
    runConfiguredCommand
  );
}

type CourseSupportVerificationCommandDependencies = {
  write?: typeof writeResult;
  verify?: (args: string[]) => Promise<unknown>;
  verifyRelease?: (args: string[]) => Promise<unknown>;
  recoverLearning?: (args: string[]) => Promise<unknown>;
};

export async function runConfiguredCommand(input?: {
  argv?: string[];
  isWorkerExecutionAllowed?: typeof isAutomationWorkerExecutionAllowed;
} & CourseSupportVerificationCommandDependencies) {
  const [command = "inspect", ...args] =
    input?.argv ?? process.argv.slice(2);
  const checkWorkerExecutionAllowed =
    input?.isWorkerExecutionAllowed ?? isAutomationWorkerExecutionAllowed;
  const write = input?.write ?? writeResult;
  const coverageOptions =
    command === "coverage" ? parseCourseSupportCoverageOptions(args) : null;
  const acceptanceHistoryOptions =
    command === "acceptance-history"
      ? parseCourseSupportAcceptanceHistoryOptions(args)
      : null;
  const scheduledCycle = shouldRecordAutomationWorkerCycle({ command, args });
  if (!scheduledCycle) {
    if (!(await checkWorkerExecutionAllowed(AUTOMATION_WORKERS.COURSE_SUPPORT))) {
      const pausedResult = { outcome: "paused_by_control_plane" };
      write(
        acceptanceHistoryOptions
          ? buildCourseSupportAcceptanceHistoryMachineRecord({
              outcome: pausedResult.outcome
            })
          : coverageOptions?.machine
          ? buildCourseSupportCoverageMachineRecord({
              outcome: pausedResult.outcome
            })
          : pausedResult,
        { machine: Boolean(acceptanceHistoryOptions || coverageOptions?.machine) }
      );
      return;
    }
    await runCommand(
      command,
      args,
      coverageOptions,
      acceptanceHistoryOptions,
      input
    );
    return;
  }
  const worker = await startAutomationWorker(AUTOMATION_WORKERS.COURSE_SUPPORT, {
    runnerVersion: "course-support-v3"
  });
  if (!worker.allowed) {
    write({ outcome: "paused_by_control_plane" });
    return;
  }
  try {
    await runWithAutomationWorkerHeartbeat(
      AUTOMATION_WORKERS.COURSE_SUPPORT,
      () =>
        runCommand(
          command,
          args,
          coverageOptions,
          acceptanceHistoryOptions,
          input
        ),
      { intervalMs: COURSE_SUPPORT_OPERATION_HEARTBEAT_INTERVAL_MS }
    );
    await completeAutomationWorker(
      AUTOMATION_WORKERS.COURSE_SUPPORT,
      `${command}_completed`
    );
  } catch (error) {
    await completeAutomationWorker(
      AUTOMATION_WORKERS.COURSE_SUPPORT,
      `${command}_failed`
    );
    throw error;
  }
}

async function runCommand(
  command: string,
  args: string[],
  coverageOptions: CourseSupportCoverageOptions | null,
  acceptanceHistoryOptions: CourseSupportAcceptanceHistoryOptions | null,
  verificationCommands?: CourseSupportVerificationCommandDependencies
) {
  switch (command) {
    case "inspect": {
      const admissionRuntimeVersion = resolveInspectionAdmissionRuntimeVersion();
      const customerRecovery = await refreshPendingCustomerRecoveries();
      writeResult(
        await attachCourseSupportAcceptanceProjectionFromWorker(
          { ...await inspectCourseSupportQueue({
            requestingThreadId: optionalOwnerThread(args),
            completeParkedCampaignIfDone:
              shouldCompleteParkedCampaignForInspection(args),
            ...(admissionRuntimeVersion ? { admissionRuntimeVersion } : {})
          }), customerRecovery, ...(customerRecovery.pendingCount > 0 ? {
            threadDisposition: "KEEP_VISIBLE" as const,
            archiveReason: "Customer recovery remains open after provider repair.",
          } : {}) }
        )
      );
      return;
    }
    case "coverage": {
      const options =
        coverageOptions ?? parseCourseSupportCoverageOptions(args);
      const coverage = await getProviderCoverageDashboard();
      writeResult(
        options.machine
          ? buildCourseSupportCoverageMachineRecord({
              outcome: "ready",
              coverage
            })
          : coverage,
        { machine: options.machine }
      );
      return;
    }
    case "acceptance-history": {
      const options =
        acceptanceHistoryOptions ??
        parseCourseSupportAcceptanceHistoryOptions(args);
      const acceptanceHistory = await getCourseSupportAcceptanceHistory({
        releaseSha: options.releaseSha,
        deployedAt: options.deployedAt,
        windowStartedAt: options.windowStartedAt,
        windowEndedAt: options.windowEndedAt
      });
      writeResult(
        buildCourseSupportAcceptanceHistoryMachineRecord({
          outcome: "ready",
          acceptanceHistory
        }),
        { machine: true }
      );
      return;
    }
    case "claim":
      writeResult(await claim(args));
      return;
    case "packet":
      writeResult(await packet(args));
      return;
    case "extend-investigation": {
      if(!process.env.CODEX_THREAD_ID?.trim())throw Error("An investigation requires the assigned worker's native identity.");
      const {batchRef,firstExpiry}=parseFirstInvestigation(args, Date.now());
      const ownerThreadId=requireOwnerThread(args);
      const batchId=await resolveCourseSupportBatchReference(batchRef);
      const leaseToken=await getOwnedCourseSupportLeaseToken({batchId,ownerThreadId});
      writeResult(await renewCourseSupportBatchOperationLease({
        batchId,ownerThreadId,leaseToken,firstExpiry,signal:AbortSignal.timeout(30_000)
      }));
      return;
    }
    case "inspect-provider-contract":
      writeResult(await inspectProviderContract(args));
      return;
    case "research-context":
      (verificationCommands?.write ?? writePrivateResearchResult)(await researchContext(args));
      return;
    case "validate-research-context":
      (verificationCommands?.write ?? writeResult)(await validateResearchContext(args));
      return;
    case "register-research-specialist":
      (verificationCommands?.write ?? writeResult)(await registerResearchSpecialist(args));
      return;
    case "claim-path":
      writeResult(await claimPath(args));
      return;
    case "source-search-context":
      (verificationCommands?.write ?? writeResult)(await sourceSearchContext(args));
      return;
    case "record-source-search":
      (verificationCommands?.write ?? writeResult)(await recordSourceSearch(args));
      return;
    case "mark-needs-human":
      writeResult(await markNeedsHuman(args));
      return;
    case "heartbeat":
      writeResult(await heartbeat(args));
      return;
    case "recover-learning":
      (verificationCommands?.write ?? writeResult)(await (verificationCommands?.recoverLearning ?? recoverLearning)(args));
      return;
    case "verify":
    case "verify-release": {
      const result = await (command === "verify"
        ? verificationCommands?.verify ?? verify
        : verificationCommands?.verifyRelease ?? verifyRelease)(args);
      const failed = isCourseSupportVerificationCommandFailure(result);
      (verificationCommands?.write ?? writeResult)(
        command === "verify-release" && failed && isVerificationResultRecord(result)
          ? { ...result, outcome: "release_verification_failed" }
          : result
      );
      // Releasing ownership is independent from successful verification. Keep
      // the durable cleanup evidence, but do not report a failed watch as a
      // successful command merely because its cleanup promise resolved.
      if (failed) process.exitCode = 1;
      return;
    }
    case "closeout":
      writeResult(await closeout(args));
      return;
    case "recover":
      writeResult(await recover(args));
      return;
    case "backfill":
      writeResult(
        await backfillCourseSupportResponderState({ apply: args.includes("--apply") })
      );
      return;
    default:
      throw new Error(
        "Unknown course-support command. Use inspect, coverage, acceptance-history, claim, packet, extend-investigation, research-context, validate-research-context, register-research-specialist, inspect-provider-contract, claim-path, source-search-context, record-source-search, mark-needs-human, heartbeat, verify-release, recover-learning, verify, closeout, recover, or backfill."
      );
  }
}

// The batch transaction independently requires the bound native child and exact launch SHA.
export function acceptsCourseClaimBase(head: string, main: string, assigned: boolean, ancestor = isGitAncestor) {
  return head === main || (assigned && ancestor(head, main));
}

async function claim(args: string[]) {
  const git = readGitState();
  if (git.dirtyPaths.length > 0) {
    throw new Error(
      `Course-support claim requires a clean checkout; dirty paths: ${git.dirtyPaths.join(", ")}`
    );
  }
  const dispatchAssignmentRef = readSingleOption(args, "--dispatch-assignment");
  if (!acceptsCourseClaimBase(git.headSha, git.originMainSha, Boolean(dispatchAssignmentRef))) {
    throw new Error(
      "Course-support claim requires HEAD to match current origin/main."
    );
  }
  const plannedPaths = readRepeatedOption(args, "--path");
  const retryBatchRef = readSingleOption(args, "--retry-batch-ref");
  const retryOrdinal = readSingleIntegerOption(args, "--retry-ordinal");
  const maxCourses = readSingleIntegerOption(args, "--max-courses");
  if (dispatchAssignmentRef && (retryBatchRef || retryOrdinal !== undefined || maxCourses !== 1)) {
    throw new Error("An assigned course worker must claim exactly one course without a retry selector.");
  }
  if (dispatchAssignmentRef && !process.env.CODEX_THREAD_ID?.trim()) {
    throw new Error("An assigned course worker requires its native CODEX_THREAD_ID.");
  }
  if (retryOrdinal !== undefined && !retryBatchRef) {
    throw new Error("--retry-ordinal requires --retry-batch-ref.");
  }
  const claimInput = {
    ownerThreadId: requireOwnerThread(args),
    branch: git.branch,
    baseSha: git.headSha,
    plannedPaths,
    maxCourses,
    retryBatchId: retryBatchRef
      ? await resolveCourseSupportBatchReference(retryBatchRef)
      : undefined,
    retryOrdinal,
    dispatchAssignmentRef
  };
  const result = await runCourseSupportClaimWithImmediateReplan(
    () => claimCourseSupportBatch(claimInput),
    () => recordCourseSupportClaimStateChurn()
  );
  return withFirstPacket(result,Boolean(dispatchAssignmentRef) && !plannedPaths.length,Date.now());
}

// A claim only selects a course. Its summary never grants a provider action.
export function withFirstPacket<T extends {outcome:string;incidentCount?:number;batchRef?:string;leaseExpiresAt?:string}>(
  result:T, assignedWithoutPaths:boolean, now:number
) {
  if (!assignedWithoutPaths || result.outcome!=="ready" || result.incidentCount!==1) return result;
  const timing=contractRenewalTiming(result.leaseExpiresAt??null,now);
  if(!/^support-\d{14}-[a-f0-9]{10}$/.test(result.batchRef??"") || timing.action==="STOP")
    return {...result,firstPacket:{action:"STOP"}};
  return {...result,firstPacket:{action:"READ_OWNED_PACKET_NOW",checkAt:timing.checkAt,
    nextPollMs:timing.nextPollMs,expiresAt:result.leaseExpiresAt}};
}

export function parseFirstInvestigation(args:string[],now:number) {
  const [ref,batchRef,expiry,value]=args;
  if(args.length!==4 || ref!=="--batch-ref" || !/^support-\d{14}-[a-f0-9]{10}$/.test(batchRef) ||
      expiry!=="--lease-expires-at" || contractRenewalTiming(value,now).action!=="RENEW_IF_ACTIVE")
    throw Error("Expected an active first investigation at its scheduled checkpoint.");
  return {batchRef,firstExpiry:new Date(value)};
}

export function isCourseSupportClaimReplanRequired(error: unknown) {
  return error instanceof CourseSupportClaimReplanRequired;
}

export async function runCourseSupportClaimWithImmediateReplan<T, U>(
  operation: () => Promise<T>,
  recordRepeatedChurn: () => Promise<U>
) {
  try {
    return await operation();
  } catch (error) {
    if (!isCourseSupportClaimReplanRequired(error)) throw error;
    try {
      return await operation();
    } catch (retryError) {
      if (!isCourseSupportClaimReplanRequired(retryError)) throw retryError;
      return recordRepeatedChurn();
    }
  }
}

async function packet(args: string[]) {
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveBatchId(args);
  const result = await getCourseSupportBatchPacket({
    batchId,
    leaseToken: await getOwnedCourseSupportLeaseToken({ batchId, ownerThreadId }),
    ownerThreadId
  });
  return result.outcome === "ready" && result.retainedContractPaths?.length
    ? { ...result, renewal: contractRenewalTiming(result.ownedLeaseSnapshotAt, Date.now()) }
    : result;
}

async function inspectProviderContract(args: string[]) {
  const options = parseCourseSupportProviderContractInspectionOptions(args);
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveCourseSupportBatchReference(options.batchRef);
  return inspectOwnedCourseSupportProviderContract({
    batchId,
    leaseToken: await getOwnedCourseSupportLeaseToken({
      batchId,
      ownerThreadId
    }),
    ownerThreadId,
    ordinal: options.ordinal
  });
}

async function researchContext(args: string[]) {
  const options = parseCourseSupportResearchOptions(args, false);
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveCourseSupportBatchReference(options.batchRef);
  return getOwnedCourseSupportResearchContext({
    batchId,
    leaseToken: await getOwnedCourseSupportLeaseToken({ batchId, ownerThreadId }),
    ownerThreadId,
    ordinal: options.ordinal,
  });
}

async function validateResearchContext(args: string[]) {
  const options = parseCourseSupportResearchOptions(args, true);
  if (!options.contextDigest) throw new Error("Missing required --context-digest value.");
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveCourseSupportBatchReference(options.batchRef);
  return validateOwnedCourseSupportResearchContext({
    batchId,
    leaseToken: await getOwnedCourseSupportLeaseToken({ batchId, ownerThreadId }),
    ownerThreadId,
    ordinal: options.ordinal,
    contextDigest: options.contextDigest,
  });
}

async function registerResearchSpecialist(args: string[]) {
  const options = parseCourseSupportResearchSpecialistOptions(args);
  // This command records a declaration by the currently executing owner. An
  // explicit argument alone does not provide that native owner agreement.
  if (!process.env.CODEX_THREAD_ID?.trim()) {
    throw new Error("Research specialist registration requires the current native CODEX_THREAD_ID.");
  }
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveCourseSupportBatchReference(options.batchRef);
  return registerOwnedCourseSupportResearchSpecialist({
    batchId,
    leaseToken: await getOwnedCourseSupportLeaseToken({ batchId, ownerThreadId }),
    ownerThreadId,
    ordinal: options.ordinal,
    contextDigest: options.contextDigest,
    specialistThreadId: options.specialistThreadId,
  });
}

export function parseCourseSupportResearchSpecialistOptions(args: readonly string[]) {
  const parsed = parseCourseSupportResearchOptions(args, true, true);
  if (!readSingleOption([...args], "--owner-thread")) {
    throw new Error("Research specialist registration requires an explicit --owner-thread matching native context.");
  }
  if (!parsed.contextDigest || !parsed.specialistThreadId) {
    throw new Error("Research specialist registration requires its exact context digest and specialist thread.");
  }
  return { ...parsed, contextDigest: parsed.contextDigest, specialistThreadId: parsed.specialistThreadId };
}

export function parseCourseSupportResearchOptions(
  args: readonly string[], requireDigest: boolean, registerSpecialist = false,
) {
  const command = registerSpecialist ? "register-research-specialist" :
    requireDigest ? "validate-research-context" : "research-context";
  const allowed = new Set([
    "--batch-ref", "--ordinal", "--owner-thread",
    ...(requireDigest ? ["--context-digest"] : []),
    ...(registerSpecialist ? ["--specialist-thread"] : []),
  ]);
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index += 2) {
    const option = args[index];
    const value = args[index + 1];
    if (!option || !allowed.has(option)) {
      throw new Error(`${command} accepts only ${[...allowed].join(", ")}.`);
    }
    if (seen.has(option)) throw new Error(`${option} may be provided only once.`);
    if (!value || value.startsWith("--")) throw new Error(`${option} requires a value.`);
    seen.add(option);
  }
  const batchRef = readSingleOption([...args], "--batch-ref");
  const rawOrdinal = readSingleOption([...args], "--ordinal");
  const contextDigest = readSingleOption([...args], "--context-digest");
  if (!batchRef) throw new Error("Missing required --batch-ref value.");
  if (!rawOrdinal || !/^\d{1,2}$/u.test(rawOrdinal) ||
      Number(rawOrdinal) < 1 || Number(rawOrdinal) > 20) {
    throw new Error(`${command} requires --ordinal from 01 through 20.`);
  }
  if (requireDigest && (!contextDigest || !/^[a-f0-9]{64}$/u.test(contextDigest))) {
    throw new Error(`${command} requires a 64-character lowercase --context-digest.`);
  }
  const specialistThreadId = registerSpecialist ? readSingleOption([...args], "--specialist-thread") : undefined;
  if (registerSpecialist && (!specialistThreadId ||
      !isCourseSupportLineageThreadRef(specialistThreadId))) {
    throw new Error(`${command} requires a bounded native --specialist-thread reference.`);
  }
  return {
    batchRef, ordinal: Number(rawOrdinal), contextDigest,
    ...(registerSpecialist ? { specialistThreadId } : {}),
  };
}

export function parseCourseSupportProviderContractInspectionOptions(
  args: readonly string[]
) {
  const allowed = new Set(["--batch-ref", "--ordinal", "--owner-thread"]);
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index += 2) {
    const option = args[index];
    const value = args[index + 1];
    if (!option || !allowed.has(option)) {
      throw new Error(
        "inspect-provider-contract accepts only --batch-ref, --ordinal, and --owner-thread."
      );
    }
    if (seen.has(option)) {
      throw new Error(`${option} may be provided only once.`);
    }
    if (!value || value.startsWith("--")) {
      throw new Error(`${option} requires a value.`);
    }
    seen.add(option);
  }
  const batchRef = readSingleOption([...args], "--batch-ref");
  if (!batchRef) {
    throw new Error("Missing required --batch-ref value.");
  }
  const rawOrdinal = readSingleOption([...args], "--ordinal");
  if (!rawOrdinal || !/^\d{1,2}$/u.test(rawOrdinal)) {
    throw new Error(
      "inspect-provider-contract requires --ordinal from 01 through 20."
    );
  }
  const ordinal = Number(rawOrdinal);
  if (!Number.isInteger(ordinal) || ordinal < 1 || ordinal > 20) {
    throw new Error(
      "inspect-provider-contract requires --ordinal from 01 through 20."
    );
  }
  return { batchRef, ordinal };
}

async function claimPath(args: string[]) {
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveBatchId(args);
  const path = requireOption(args, "--path");
  const { leaseToken, renewWithSignal } = await courseSupportOperationLease({ batchId, ownerThreadId });
  return waitForCourseSupportPathAdmission(
    () => appendCourseSupportBatchPath({ batchId, leaseToken, ownerThreadId, path }),
    { heartbeat: {
      intervalMs: COURSE_SUPPORT_OPERATION_HEARTBEAT_INTERVAL_MS,
      renew: createBoundedCourseSupportRenewal({ renew: renewWithSignal })
    } }
  );
}

export function shouldCompleteParkedCampaignForInspection(args: readonly string[]) {
  return args.includes("--scheduled-cycle");
}

async function sourceSearchContext(args: string[]) {
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveBatchId(args);
  const ordinal = readSingleIntegerOption(args, "--ordinal");
  if (!ordinal || ordinal < 1) {
    throw new Error("source-search-context requires a positive --ordinal.");
  }
  const leaseToken = await getOwnedCourseSupportLeaseToken({ batchId, ownerThreadId });
  await resolveSourceSearchRuntimeVersion(batchId);
  return getOwnedCourseSupportSourceSearchContext({
    batchId,
    leaseToken,
    ownerThreadId,
    ordinal
  });
}

async function recordSourceSearch(args: string[]) {
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveBatchId(args);
  const options = parseCourseSupportSourceSearchResultOptions(args);
  const leaseToken = await getOwnedCourseSupportLeaseToken({ batchId, ownerThreadId });
  const runtimeVersion = await resolveSourceSearchRuntimeVersion(batchId);
  let candidateUrl = options.candidateUrl;
  let noUnique = options.noUnique;
  if (noUnique) {
    const course = await getOwnedGenericCourseSourceResearchInput({
      batchId, leaseToken, ownerThreadId, ordinal: options.ordinal,
      attemptRef: options.attemptRef,
    });
    if (course) {
      // The exact web search may be ambiguous even when the reviewed nearby
      // Places pass and the candidate's first-party page agree on one source.
      // This only records a candidate; the owned browser stage verifies it.
      try {
        const research = await runWithProviderRequestLease("SOURCE_MISSING", () =>
          researchGenericCourseIdentity(course, createAddressPinnedPublicFetch()));
        if (!research.acquired) {
          return {outcome: "deferred_busy" as const, durableCloseoutRecorded: false,
            threadDisposition: "KEEP_VISIBLE" as const,
            archiveReason: "Nearby source research is deferred by provider concurrency."};
        }
        if (research.value) {
          candidateUrl = research.value.website;
          noUnique = false;
        }
      } catch {
        // The explicit web search still has a valid no-unique result. A
        // transient provider failure cannot turn it into a trusted source.
      }
    }
  }
  return recordOwnedCourseSupportSourceSearchResult({
    batchId,
    leaseToken,
    ownerThreadId,
    ordinal: options.ordinal,
    attemptRef: options.attemptRef,
    candidateUrl,
    noUnique,
    runtimeVersion
  });
}

async function resolveSourceSearchRuntimeVersion(batchId: string) {
  const provenance = await getCourseSupportBatchRecoveryProvenance(batchId);
  const git = readGitState();
  const expectedRuntimeVersion = provenance.releaseSha ?? provenance.baseSha;
  if (git.dirtyPaths.length > 0) {
    throw new Error("Source research requires a clean responder checkout.");
  }
  if (!provenance.branch || git.branch !== provenance.branch) {
    throw new Error("Source research checkout branch does not match the claimed batch.");
  }
  if (
    !/^[a-f0-9]{40}$/u.test(git.headSha) ||
    git.headSha !== expectedRuntimeVersion
  ) {
    throw new Error("Source research requires the exact claimed runtime checkout.");
  }
  // The local environment wrapper does not supply Vercel runtime variables.
  // Identify the executing CLI from fenced Git, without claiming provider or
  // deployment execution. The native result writer still fences current state.
  return git.headSha;
}

export function parseCourseSupportSourceSearchResultOptions(args: string[]) {
  const ordinal = readSingleIntegerOption(args, "--ordinal");
  if (!ordinal || ordinal < 1) {
    throw new Error("record-source-search requires a positive --ordinal.");
  }
  if (args.filter((argument) => argument === "--no-unique").length > 1) {
    throw new Error("--no-unique may be provided only once.");
  }
  const attemptRef = readSingleOption(args, "--attempt-ref");
  if (!attemptRef) {
    throw new Error("--attempt-ref requires a value.");
  }
  return {
    ordinal,
    attemptRef,
    candidateUrl: readSingleOption(args, "--candidate-url"),
    noUnique: args.includes("--no-unique")
  };
}

async function markNeedsHuman(args: string[]) {
  const ownerThreadId = requireOwnerThread(args);
  const batchId = await resolveBatchId(args);
  const ordinal = readIntegerOption(args, "--ordinal");
  if (!ordinal) {
    throw new Error("mark-needs-human requires a positive --ordinal.");
  }
  return markCourseSupportBatchNeedsHuman({
    batchId,
    leaseToken: await getOwnedCourseSupportLeaseToken({ batchId, ownerThreadId }),
    ownerThreadId,
    ordinal,
    evidence: requireOption(args, "--evidence"),
    nextAction: requireOption(args, "--next-action")
  });
}

async function heartbeat(args: string[]) {
  const requestedStatus = readOption(args, "--status");
  if (
    requestedStatus &&
    requestedStatus !== "IMPLEMENTING" &&
    requestedStatus !== "VERIFYING"
  ) {
    throw new Error("Heartbeat status must be IMPLEMENTING or VERIFYING.");
  }
  const batchId = await resolveBatchId(args);
  const ownerThreadId = requireOwnerThread(args);
  const currentRuntime = args.includes("--current-runtime");
  const requestedReleaseSha = readOption(args, "--release-sha");
  const watch = args.includes("--watch");
  if (watch && (currentRuntime || requestedReleaseSha)) {
    throw new Error(
      "--watch cannot be combined with --current-runtime or --release-sha."
    );
  }
  if (currentRuntime && requestedReleaseSha) {
    throw new Error("--current-runtime cannot be combined with --release-sha.");
  }
  const provenance = currentRuntime
    ? await getCourseSupportBatchRecoveryProvenance(batchId)
    : null;
  const releaseSha = currentRuntime ? provenance!.baseSha : requestedReleaseSha;
  let releaseAdvanceProof: CourseSupportReleaseAdvanceProof | undefined;
  if (releaseSha) {
    ({ releaseAdvanceProof } = await assertReleaseGitProvenance(
      batchId,
      releaseSha,
      { allowUnchangedRuntime: currentRuntime }
    ));
  }
  const leaseToken = await getOwnedCourseSupportLeaseToken({
    batchId,
    ownerThreadId
  });
  const transition = async (signal?: AbortSignal) =>
    heartbeatCourseSupportBatch({
      batchId,
      leaseToken,
      ownerThreadId,
      signal,
      status: requestedStatus as "IMPLEMENTING" | "VERIFYING" | undefined,
      releaseSha,
      releaseAdvanceProof
    });
  if (!watch) {
    return transition();
  }

  let statusRecorded = !requestedStatus;
  const renew = async (signal: AbortSignal) => {
    if (!statusRecorded) {
      const result = await transition(signal);
      statusRecorded = result.heartbeatRecorded;
      return result;
    }
    return renewCourseSupportBatchOperationLease({
      batchId,
      leaseToken,
      ownerThreadId,
      signal
    });
  };

  const intervalSeconds =
    readIntegerOption(args, "--interval-seconds") ?? 4 * 60;
  return runCourseSupportLeaseWatch({
    maxMinutes: readIntegerOption(args, "--max-minutes"),
    intervalMs: intervalSeconds * 1_000,
    renew,
    onRenewed: ({ renewalCount, leaseExpiresAt }) =>
      writeResult({
        outcome: "lease_watch_heartbeat",
        renewalCount,
        leaseExpiresAt
      })
  });
}

async function verify(
  args: string[],
  options?: { allowOwnerBoundChangedReleaseProof?: boolean }
) {
  const deployedAt = parseCanonicalCourseSupportDeployedAt(args);
  const batchId = await resolveBatchId(args);
  const ownerThreadId = requireOwnerThread(args);
  const watch = args.includes("--watch");
  const closeoutAfterWatch = args.includes("--closeout");
  const maxMinutes = readSingleIntegerOption(args, "--max-minutes");
  const pollSeconds = readSingleIntegerOption(args, "--poll-seconds");
  assertCourseSupportVerificationWatchFlags({
    watch,
    closeout: closeoutAfterWatch
  });
  if (!watch && (maxMinutes !== undefined || pollSeconds !== undefined)) {
    throw new Error("Verification watch timing options require --watch.");
  }
  const currentRuntime = args.includes("--current-runtime");
  const requestedReleaseSha = readOption(args, "--release-sha");
  assertCourseSupportVerificationReleaseLane({
    currentRuntime,
    requestedReleaseSha,
    deployedAt,
    allowOwnerBoundChangedReleaseProof:
      options?.allowOwnerBoundChangedReleaseProof === true
  });
  const provenance = currentRuntime
    ? await getCourseSupportBatchRecoveryProvenance(batchId)
    : null;
  const releaseSha = currentRuntime ? provenance!.baseSha : requestedReleaseSha;
  if (releaseSha) {
    await assertReleaseGitProvenance(batchId, releaseSha, {
      allowUnchangedRuntime: currentRuntime
    });
  }
  return runWithCourseSupportOperationHeartbeat(
    {
      batchId,
      ownerThreadId,
      allowDurableCloseout: closeoutAfterWatch
    },
    async (leaseToken, operationSignal) => {
      operationSignal.throwIfAborted();
      if (deployedAt) {
        const deploymentProof = await heartbeatCourseSupportBatch({
          batchId,
          leaseToken,
          ownerThreadId,
          status: "VERIFYING",
          releaseSha,
          deployedAt
        });
        if (!deploymentProof.heartbeatRecorded) {
          throw new Error(
            "Course-support deployment proof could not be persisted before browser verification."
          );
        }
        operationSignal.throwIfAborted();
      }
      const runPass = (
        signal?: AbortSignal,
        verificationAttemptSnapshot?: {
          capturedAt: Date;
          deadlineAt: Date;
          eligibleBatchIncidentIds: string[];
        }
      ) =>
        runCourseSupportVerificationPass({
          signal,
          classifyBrowserStageFailure: getPersistableBrowserOperationFailure,
          persistBrowserStages: () =>
            persistOwnedCourseSupportBrowserPlaybookStages(
              {
                batchId,
                leaseToken,
                ownerThreadId,
                requestedReleaseSha: releaseSha,
                requestedDeployedAt: deployedAt
              },
              {
                validateReleaseFence: async (fence) => {
                  await assertReleaseGitProvenance(batchId, fence.releaseSha, {
                    allowUnchangedRuntime: currentRuntime
                  });
                },
                runBrowserProbe: ({
                  courseId,
                  beforePersist,
                  persistenceFence,
                  deferTerminalCloseout,
                  persistSearchProbe
                }) =>
                  runBrowserProbe({
                    courseName: undefined,
                    courseId,
                    dryRun: false,
                    expectedDisposition: undefined,
                    limit: 1,
                    traceJson: false,
                    persistenceFence,
                    deferTerminalCloseout,
                    persistSearchProbe,
                    signal,
                    beforePersist: ({ requireCurrentStage }) =>
                      signal?.aborted
                        ? Promise.reject(signal.reason)
                        : beforePersist({ requireCurrentStage })
                  })
              }
            ),
          verifyBatch: (verificationSignal) =>
            verifyCourseSupportBatch({
              batchId,
              leaseToken,
              ownerThreadId,
              releaseSha,
              deployedAt,
              verificationAttemptSnapshot,
              signal: verificationSignal
            })
        });

      if (!watch) {
        const pass = await runPass();
        return { ...pass.verification, browserStages: pass.browserStages };
      }

      const deadlineGrant =
        await grantOwnedCourseSupportVerificationStageDeadline({
          batchId,
          leaseToken,
          ownerThreadId
        });
      operationSignal.throwIfAborted();
      const initialPacket = await getCourseSupportBatchPacket({
        batchId,
        leaseToken,
        ownerThreadId
      });
      operationSignal.throwIfAborted();
      if (initialPacket.outcome !== "ready") {
        throw new Error(
          "Course-support verification watch lost ownership before it started."
        );
      }
      const verificationAttemptSnapshot = {
        capturedAt: new Date(initialPacket.verificationLeaseCapturedAt),
        deadlineAt: new Date(initialPacket.ownedLeaseSnapshotAt),
        eligibleBatchIncidentIds:
          initialPacket.verificationLeaseEligibleBatchIncidentIds
      };
      const endpointDeadlineAt =
        selectCourseSupportVerificationEndpointDeadline(
          initialPacket.courses,
          initialPacket.ownedLeaseSnapshotAt,
          verificationAttemptSnapshot.capturedAt
        );

      type CloseoutResult = Awaited<ReturnType<typeof closeoutSettledCourseSupportBatch>> |
        Awaited<ReturnType<typeof closeoutStoppedCourseSupportBatch>>;
      const watchResult = await runCourseSupportVerificationWatch<Awaited<ReturnType<typeof runPass>>["verification"], CloseoutResult>({
        pass: (signal) => runPass(signal, verificationAttemptSnapshot),
        maxMinutes,
        pollMs: pollSeconds === undefined ? undefined : pollSeconds * 1_000,
        deadlineAt: endpointDeadlineAt,
        signal: operationSignal,
        closeout: closeoutAfterWatch
          ? async ({ passCount, evidenceRefreshRetryCount, lastEvidenceRefreshReason, signal }) =>
              closeoutSettledCourseSupportBatch({
                batchId,
                leaseToken,
                ownerThreadId,
                passCount,
                evidenceRefreshRetryCount,
                lastEvidenceRefreshReason,
                signal
              })
          : undefined,
        onStopped: closeoutAfterWatch
          ? ({
              reason,
              failureCode,
              passCount,
              evidenceRefreshRetryCount,
              lastEvidenceRefreshReason,
              signal
            }) =>
              closeoutStoppedCourseSupportBatch({
                batchId,
                leaseToken,
                ownerThreadId,
                passCount,
                evidenceRefreshRetryCount,
                lastEvidenceRefreshReason,
                signal,
                failureCode,
                runtimeVersion: releaseSha ?? getAutomationRuntimeVersion(),
                mode: selectCourseSupportVerificationStopMode({
                  reason,
                  passCount,
                  endpointDeadlineAt
                })
              })
          : undefined
      });
      return closeoutAfterWatch
        ? {
            ...watchResult,
            ...(watchResult.closeout?.outcome === "repair_required" ? { outcome: "repair_required" as const } : {}),
            verificationStageDeadlineGrant: deadlineGrant,
            durableCloseoutRecorded:
              watchResult.closeout?.durableCloseoutRecorded === true
          }
        : {
            ...watchResult,
            verificationStageDeadlineGrant: deadlineGrant
          };
    }
  );
}

async function verifyRelease(args: string[]) {
  assertCourseSupportVerifyReleaseOptions(args);
  const batchRef = requireOption(args, "--batch-ref");
  const batchId = await resolveCourseSupportBatchReference(batchRef);
  const ownerThreadId = requireOwnerThread(args);
  const releaseSha = requireOption(args, "--release-sha");
  const deploymentTimeoutSeconds =
    readSingleIntegerOption(args, "--deployment-timeout-seconds") ?? 900;
  const deploymentPollSeconds =
    readSingleIntegerOption(args, "--deployment-poll-seconds") ?? 10;
  if (deploymentTimeoutSeconds < 1 || deploymentTimeoutSeconds > 1_800) {
    throw new Error(
      "--deployment-timeout-seconds must be an integer from 1 through 1800."
    );
  }
  if (deploymentPollSeconds < 1 || deploymentPollSeconds > 60) {
    throw new Error(
      "--deployment-poll-seconds must be an integer from 1 through 60."
    );
  }
  const releaseProvenance = await getCourseSupportBatchRecoveryProvenance(batchId);
  assertCourseSupportPersistedReleaseFence({
    persistedReleaseSha: releaseProvenance.releaseSha,
    requestedReleaseSha: releaseSha
  });
  if (releaseProvenance.verificationRuntimeHeld) {
    // The registered release is already deployed. Resume the original learning
    // verification using the separately qualified published runtime checkout.
    const verification = await recoverPublishedLearning({ batchId, ownerThreadId, releaseSha }, { heldOnly: true });
    if (!verification) throw new Error("OWNED_OUTDOOR_LEARNING_REPAIR_REQUIRED");
    if ("verificationRuntimeHold" in verification) return verification;
    return { outcome: "release_learning_recovery" as const, verification };
  }
  await assertReleaseGitProvenance(batchId, releaseSha);

  const deploymentProof = await runWithCourseSupportOperationHeartbeat(
    { batchId, ownerThreadId },
    async (leaseToken, signal) => {
      signal.throwIfAborted();
      const releaseHeartbeat = await heartbeatCourseSupportBatch({
        batchId,
        leaseToken,
        ownerThreadId,
        status: "VERIFYING",
        releaseSha
      });
      if (!releaseHeartbeat.heartbeatRecorded) {
        throw new Error(
          "Course-support release verification lost durable batch ownership."
        );
      }
      signal.throwIfAborted();
      try {
        const proof = await waitForGitDeployment(
          {
            commitSha: releaseSha,
            timeoutSeconds: deploymentTimeoutSeconds,
            pollSeconds: deploymentPollSeconds,
            signal
          },
          {
            listDeployments: ({ signal: deploymentSignal }) =>
              runCourseSupportVercelJson<VercelDeploymentList>([
                "ls",
                "--environment",
                "production",
                "--meta",
                `githubCommitSha=${releaseSha}`,
                "--format",
                "json",
                "--limit",
                "20"
              ], deploymentSignal),
            inspectDeployment: (url, { signal: deploymentSignal } = {}) =>
              runCourseSupportVercelJson<GitDeploymentPromotionInspection>([
                "api", `/v13/deployments/${url}`, "--method", "GET"
              ], deploymentSignal),
            inspectAlias: (alias, { signal: deploymentSignal } = {}) =>
              runCourseSupportVercelJson<VercelDeploymentInspection>([
                "inspect",
                alias,
                "--format",
                "json"
              ], deploymentSignal),
            onStatus: (status) =>
              writeResult({ outcome: "deployment_wait", status })
          }
        );
        signal.throwIfAborted();
        const deploymentHeartbeat = await heartbeatCourseSupportBatch({
          batchId,
          leaseToken,
          ownerThreadId,
          status: "VERIFYING",
          releaseSha,
          deployedAt: new Date(proof.deployedAt)
        });
        if (!deploymentHeartbeat.heartbeatRecorded) {
          throw new Error(
            "Course-support deployment proof could not be persisted."
          );
        }
        signal.throwIfAborted();
        return proof;
      } catch (error) {
        signal.throwIfAborted();
        const diagnosis = await retainOwnedReleaseDiagnosis({ error, releaseSha, signal }, {
          reconfirmAuthority: async () => {
            const packet = await getCourseSupportBatchPacket({ batchId, leaseToken, ownerThreadId });
            if (packet.outcome !== "ready" || !shouldContinueOwnedFullRepair(packet)) return false;
            const provenance = await getCourseSupportBatchRecoveryProvenance(batchId);
            if (provenance.releaseSha !== releaseSha) return false;
            const ordinal = Number(packet.courses[0].ordinal);
            const context = await getOwnedCourseSupportResearchContext({ batchId, leaseToken, ownerThreadId, ordinal });
            if (context.outcome !== "ready") return false;
            const validation = await validateOwnedCourseSupportResearchContext({ batchId, leaseToken, ownerThreadId, ordinal,
              contextDigest: context.researchContextV1.contextDigest });
            return validation.outcome === "valid" && validation.discoveryToolingRepairMayProceed;
          },
          checkpoint: async () => {
            const checkpoint = await heartbeatCourseSupportBatch({ batchId, leaseToken, ownerThreadId,
              releaseSha, status: "VERIFYING", ownerFailureCheckpoint: { stage: "DEPLOYMENT_WAIT",
                failureDomain: "DEPLOYMENT", reasonCode: "DEPLOYMENT_FAILED" } });
            return checkpoint.heartbeatRecorded;
          }
        });
        if (diagnosis) return diagnosis;
        try {
          await recordCourseSupportOwnerFailureCheckpoint({
            batchId,
            leaseToken,
            ownerThreadId,
            stage: "DEPLOYMENT_WAIT",
            failureDomain: "DEPLOYMENT",
            reasonCode: classifyCourseSupportDeploymentWaitFailure(error)
          });
        } catch {
          // Preserve the original deployment failure when ownership or the
          // database prevents the resumable checkpoint from being written.
        }
        throw error;
      }
    }
  );

  if ("outcome" in deploymentProof) return deploymentProof;

  const verificationArgs = [
    "--batch-ref",
    batchRef,
    "--release-sha",
    releaseSha,
    "--deployed-at",
    deploymentProof.deployedAt,
    "--watch",
    "--closeout"
  ];
  const explicitOwnerThread = readSingleOption(args, "--owner-thread");
  if (explicitOwnerThread) {
    verificationArgs.push("--owner-thread", explicitOwnerThread);
  }
  try {
    const learning = await recoverPublishedLearning({ batchId, ownerThreadId, releaseSha });
    if (learning && "verificationRuntimeHold" in learning) return learning;
    if (learning) return { outcome: "release_learning_recovery" as const,
      deployment: { source: deploymentProof.source, state: deploymentProof.state,
        deployedAt: deploymentProof.deployedAt, verifiedAliasCount: deploymentProof.aliases.length },
      verification: learning };
    const verification = await verify(verificationArgs, {
      allowOwnerBoundChangedReleaseProof: true
    });
    return {
      outcome: "release_verification_completed" as const,
      deployment: {
        source: deploymentProof.source,
        state: deploymentProof.state,
        deployedAt: deploymentProof.deployedAt,
        verifiedAliasCount: deploymentProof.aliases.length
      },
      verification
    };
  } catch (error) {
    await recordCourseSupportOwnerFailureCheckpointIfOwned({
      batchId,
      ownerThreadId,
      stage: "VERIFICATION",
      failureDomain: "PRODUCTION_VERIFICATION",
      reasonCode: "VERIFICATION_TOOLING_FAILED"
    });
    throw error;
  }
}

export async function retainOwnedReleaseDiagnosis(input: { error: unknown; releaseSha: string; signal: AbortSignal },
  dependencies: { reconfirmAuthority: () => Promise<boolean>; checkpoint: () => Promise<boolean> }) {
  if (!(input.error instanceof GitDeploymentReadOnlyFailure) || input.error.commitSha !== input.releaseSha) return null;
  input.signal.throwIfAborted();
  if (!await dependencies.reconfirmAuthority()) return null;
  input.signal.throwIfAborted();
  if (!await dependencies.checkpoint()) throw Error("Release diagnosis lost durable batch ownership.");
  input.signal.throwIfAborted();
  return { outcome: "repair_required" as const, repairPhase: "RELEASE_DIAGNOSIS" as const,
    failureCode: input.error.reasonCode, releaseCheckOutcome: "failed" as const,
    ownershipRetained: true, durableCloseoutRecorded: false,
    deploymentVerified: false, monitoringVerified: false, deliveryVerified: false,
    threadDisposition: "KEEP_VISIBLE" as const,
    nextAction: "Preserve the failed release receipt and continue this same owned mission with CI and platform diagnosis. Make a different authorized correction before verification. Do not replay the unchanged failed operation, promote through failed CI, enter provider or learner work, reset budgets, or claim another batch." };
}

export async function recoverLearning(args: string[], dependencies = {
  resolveBatch: resolveCourseSupportBatchReference,
  provenance: getCourseSupportBatchRecoveryProvenance,
  ownedLease: getOwnedCourseSupportLeaseToken,
  packet: getCourseSupportBatchPacket,
  recover: recoverPublishedLearning,
}) {
  for (let index = 0; index < args.length; index += 2) {
    if (!["--batch-ref", "--owner-thread"].includes(args[index]) || !args[index + 1] || args[index + 1].startsWith("--") ||
        args.indexOf(args[index]) !== index) throw Error("recover-learning accepts only one batch reference and optional original owner.");
  }
  const batchId = await dependencies.resolveBatch(requireOption(args, "--batch-ref"));
  const ownerThreadId = requireOwnerThread(args);
  const provenance = await dependencies.provenance(batchId);
  if (!provenance.releaseSha) throw Error("REGISTERED_IMPLEMENTATION_REQUIRED");
  // Promotion is not the owner's persisted deployment proof. Diagnose this
  // known no-operation prerequisite before the generic learning eligibility
  // failure, without renewing a lease or starting/retrying any learner work.
  if (provenance.deployedAt === null && provenance.releaseSha !== provenance.baseSha &&
      /^[a-f0-9]{40}$/u.test(provenance.releaseSha) && provenance.plannedPaths.length > 0) {
    const leaseToken = await dependencies.ownedLease({ batchId, ownerThreadId });
    const packet = await dependencies.packet({ batchId, ownerThreadId, leaseToken });
    if (packet.outcome !== "ready" || !shouldContinueOwnedFullRepair(packet))
      throw Error("OWNED_OUTDOOR_LEARNING_REPAIR_REQUIRED");
    return { outcome: "release_verification_required" as const, stateChanged: false,
      requiredAction: "VERIFY_REGISTERED_RELEASE" as const, releaseSha: provenance.releaseSha,
      deploymentVerified: false, monitoringVerified: false, deliveryVerified: false,
      durableCloseoutRecorded: false, threadDisposition: "KEEP_VISIBLE" as const,
      nextAction: "Learning did not run: this registered implementation has no owner-bound deployment proof. Preserve the release receipt. For an interrupted deployment wait, first reconcile the original process and current-release database/runtime effects against the implementation's ordered proof boundary. A conclusively stopped read-only wait before that boundary may continue through normal verify-release after fresh exact-head CI/Ready/both-alias and original owner/source/lease qualification. A different authorized correction may also permit that normal verification. An empty transport receipt alone is not a venue failure. Active processes, persisted proof, downstream activity or genuinely unknown effects retain their existing recovery/stop. Do not repeat an unchanged failed operation, write deployment state manually, start a learner job, reset clocks or send email." };
  }
  const result = await dependencies.recover({ batchId, ownerThreadId, releaseSha: provenance.releaseSha });
  if (!result) throw Error("OWNED_OUTDOOR_LEARNING_REPAIR_REQUIRED");
  return result;
}

export async function inspectHeldCourseSupportLearningRuntime(input: { runtimeVersion: string; ownerThreadId: string }, dependencies: {
  platform: NodeJS.Platform;
  nativeOwnerThreadId: string | undefined;
  execute: (file: string, args: string[], options: {
    encoding: "utf8"; windowsHide: true; timeout: number; maxBuffer: number;
  }) => Promise<{ stdout: string }>;
} = { platform: process.platform, nativeOwnerThreadId: process.env.CODEX_THREAD_ID, execute: execFileAsync }) {
  const { isQualifiedCourseSupportLearningRuntime, readCourseSupportLearningRuntimeReadyReceipt } =
    await import("@/lib/automation/course-support-learning-recovery");
  if (dependencies.platform !== "win32" || dependencies.nativeOwnerThreadId !== input.ownerThreadId) return null;
  const executable = resolve(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const baseArgs = ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-File"];
  const execOptions = { encoding: "utf8", maxBuffer: 128 * 1024, windowsHide: true } as const;
  try {
    const qualification = await dependencies.execute(executable, [...baseArgs,
      resolve("scripts/automation/update-course-discovery-runtime.ps1"), "-RuntimeVersion", input.runtimeVersion,
      "-OwnerThreadId", input.ownerThreadId], { ...execOptions, timeout: 36 * 60_000 });
    if (!isQualifiedCourseSupportLearningRuntime(qualification.stdout, input.runtimeVersion)) return null;
    const inspection = await dependencies.execute(executable, [...baseArgs,
      resolve("scripts/automation/manage-course-discovery-task.ps1"), "-Action", "Inspect"], { ...execOptions, timeout: 20_000 });
    return readCourseSupportLearningRuntimeReadyReceipt(inspection.stdout, input.runtimeVersion);
  } catch {
    return null;
  }
}

function learningRuntimeHoldResult(runtimeVersion: string, state: "held" | "already_held" | "not_ready" | "busy" | "capacity_full", failureCode: string) {
  return { outcome: "repair_required" as const, repairPhase: "LEARNING_RUNTIME" as const, failureCode,
    verificationRuntimeHold: state, runtimeVersion, stateChanged: state === "held", ownershipRetained: true,
    durableCloseoutRecorded: false, monitoringVerified: false, deliveryVerified: false, threadDisposition: "KEEP_VISIBLE" as const };
}

/** Executes shared, tested runtime P without registering P as this owner's
 * implementation R. Existing terminal learner jobs and budgets stay intact. */
async function recoverPublishedLearning(input: { batchId: string; ownerThreadId: string; releaseSha: string },
  options?: { heldOnly?: boolean }) {
  const { prisma } = await import("@/lib/prisma");
  const { loadOwnedOutdoorRepairBatch, readLearningRecipeHandoff } = await import("@/lib/course-discovery/learning-repair-recovery");
  const provenance = await getCourseSupportBatchRecoveryProvenance(input.batchId);
  if (options?.heldOnly && !provenance.verificationRuntimeHeld) return null;
  const eligible = await loadOwnedOutdoorRepairBatch(prisma, { batchId: input.batchId, now: new Date(),
    allowVerificationRuntimeHeld: provenance.verificationRuntimeHeld });
  if (!eligible) return null;
  if (eligible.batch.ownerThreadId !== input.ownerThreadId || eligible.batch.releaseSha !== input.releaseSha)
    throw Error("ORIGINAL_NATIVE_OWNER_REQUIRED");
  runGit(["fetch", "origin", "main"]);
  const git = readGitState();
  if (git.dirtyPaths.length || git.branch !== provenance.branch || git.headSha !== git.originMainSha ||
      !isGitAncestor(provenance.baseSha, git.headSha) || !isGitAncestor(input.releaseSha, git.headSha))
    throw Error("CLEAN_PUBLISHED_DESCENDANT_RUNTIME_REQUIRED");
  const runtimeVersion = git.headSha;
  const readiness = provenance.verificationRuntimeHeld
    ? await inspectHeldCourseSupportLearningRuntime({ runtimeVersion, ownerThreadId: input.ownerThreadId }) : null;
  if (provenance.verificationRuntimeHeld) {
    if (!readiness) return learningRuntimeHoldResult(runtimeVersion, "not_ready", "EXACT_WINDOWS_RUNTIME_NOT_READY");
    const resumed = await resumeOwnedCourseSupportVerificationRuntime({ ...input, evidence: readiness });
    if (resumed.outcome === "not_eligible") throw new Error("OWNED_VERIFICATION_RUNTIME_RESUME_NOT_ELIGIBLE");
    if (resumed.outcome !== "resumed") return learningRuntimeHoldResult(runtimeVersion, resumed.outcome, "VERIFICATION_RUNTIME_RESUME_DEFERRED");
  }
  const { watchOwnedLearningRecovery } = await import("@/lib/automation/course-support-learning-recovery");
  const { requestOwnedOutdoorLearningRecovery, ownedOutdoorLearningRecoveryProgress, DiscoveryConflictError } = await import("@/lib/course-discovery/service");
  const operation = await runWithCourseSupportOperationHeartbeat({ ...input, allowDurableCloseout: true }, async (leaseToken, signal) => {
    const result = await watchOwnedLearningRecovery({ signal, runtimeVersion,
      prepareRuntime: async () => {
        if (readiness) {
          const heartbeatAge = Date.now() - readiness.heartbeatAt.getTime();
          if (heartbeatAge < 0 || heartbeatAge > 60_000) throw new Error("EXACT_WINDOWS_RUNTIME_READINESS_EXPIRED");
          return;
        }
        if (process.platform !== "win32") throw Error("LOCAL_WINDOWS_RUNTIME_REQUIRED");
        const executable = resolve(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
        await prepareCourseSupportRuntime({ executable, scriptPath: resolve("scripts/automation/update-course-discovery-runtime.ps1"),
          runtimeVersion, ownerThreadId: input.ownerThreadId });
      },
      admit: () => requestOwnedOutdoorLearningRecovery({ ...input, leaseToken, runtimeVersion }),
      read: job => ownedOutdoorLearningRecoveryProgress({ ...input, leaseToken, jobId: job.jobId, originalJobId: job.originalJobId }),
      isStateConflict: error => error instanceof DiscoveryConflictError,
      readHandoff: async job => {
        const row = await prisma.courseSupportBatch.findUnique({ where: { id: input.batchId },
          select: { ownerThreadId: true, leaseToken: true, status: true, completedAt: true, summary: true } });
        const handoff = readLearningRecipeHandoff(row?.summary);
        const durableCloseoutRecorded = row?.status === "PARTIAL" && row.ownerThreadId === input.ownerThreadId &&
          row.leaseToken === leaseToken && row.completedAt?.toISOString() === handoff?.handedOffAt &&
          handoff?.recovery.jobId === job.jobId && handoff.recovery.originalJobId === job.originalJobId &&
          handoff.recovery.releaseSha === input.releaseSha && handoff.recovery.runtimeVersion === job.runtimeVersion;
        // These are facts from the exact already-completed coding phase, not
        // current monitoring, delivery, renewed ownership or read authority.
        return { durableCloseoutRecorded, ...(durableCloseoutRecorded && handoff ? { method: {
          state: "METHOD_SAVED" as const, recipeId: handoff.recipeId, recipeHash: handoff.recipeHash,
          runtimeVersion: handoff.recovery.runtimeVersion,
          originalFirstPickedUpAt: handoff.recovery.originalFirstPickedUpAt,
          originalDeadlineAt: handoff.recovery.originalDeadlineAt,
        } } : {}) };
      },
    });
    return result.outcome === "runtime_blocked_before_admission" ? { ...result, leaseToken } : result;
  });
  if (operation.outcome !== "runtime_blocked_before_admission") return operation;
  // Stop the normal heartbeat before placing the original owner in a hold.
  const held = await holdOwnedCourseSupportVerificationRuntime({ ...input, leaseToken: operation.leaseToken, evidence: operation.blocker });
  if (held.outcome !== "held" && held.outcome !== "already_held") throw operation.error;
  return learningRuntimeHoldResult(runtimeVersion, held.outcome, operation.blocker.diagnostic.reasonCode);
}

export function assertCourseSupportVerificationReleaseLane(input: {
  currentRuntime: boolean;
  requestedReleaseSha?: string | null;
  deployedAt?: Date | null;
  allowOwnerBoundChangedReleaseProof?: boolean;
}) {
  if (input.currentRuntime && input.requestedReleaseSha) {
    throw new Error("--current-runtime cannot be combined with --release-sha.");
  }
  const changedReleaseProofRequested = Boolean(
    input.requestedReleaseSha || (input.deployedAt && !input.currentRuntime)
  );
  if (
    changedReleaseProofRequested &&
    input.allowOwnerBoundChangedReleaseProof !== true
  ) {
    throw new Error(
      "Changed-release verification requires the owner-bound verify-release command."
    );
  }
  if (
    input.allowOwnerBoundChangedReleaseProof === true &&
    !input.requestedReleaseSha
  ) {
    throw new Error(
      "Owner-bound changed-release verification requires an exact release SHA."
    );
  }
}

export function assertCourseSupportPersistedReleaseFence(input: {
  persistedReleaseSha?: string | null;
  requestedReleaseSha: string;
}) {
  if (input.persistedReleaseSha !== input.requestedReleaseSha) {
    throw new Error(
      "verify-release requires the exact release SHA to be persisted by the pre-push heartbeat."
    );
  }
}

export function assertCourseSupportVerifyReleaseOptions(args: readonly string[]) {
  const valuedOptions = new Set([
    "--batch-ref",
    "--release-sha",
    "--owner-thread",
    "--deployment-timeout-seconds",
    "--deployment-poll-seconds"
  ]);
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index += 2) {
    const option = args[index];
    const value = args[index + 1];
    if (!option || !valuedOptions.has(option)) {
      throw new Error(
        "verify-release accepts only batch, release, owner, and deployment timing options."
      );
    }
    if (seen.has(option)) {
      throw new Error(`${option} may be provided only once.`);
    }
    if (!value || value.startsWith("--")) {
      throw new Error(`${option} requires a value.`);
    }
    seen.add(option);
  }
}

export function classifyCourseSupportDeploymentWaitFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("Timed out after")) {
    return "DEPLOYMENT_TIMEOUT" as const;
  }
  if (message.startsWith("Git deployment")) {
    return "DEPLOYMENT_FAILED" as const;
  }
  return "DEPLOYMENT_TOOLING_FAILED" as const;
}

async function recordCourseSupportOwnerFailureCheckpoint(input: {
  batchId: string;
  leaseToken: string;
  ownerThreadId: string;
  stage: "DEPLOYMENT_WAIT" | "VERIFICATION";
  failureDomain: "DEPLOYMENT" | "PRODUCTION_VERIFICATION" | "SLA";
  reasonCode:
    | "DEPLOYMENT_FAILED"
    | "DEPLOYMENT_TIMEOUT"
    | "DEPLOYMENT_TOOLING_FAILED"
    | "VERIFICATION_TOOLING_FAILED";
}) {
  const result = await heartbeatCourseSupportBatch({
    batchId: input.batchId,
    leaseToken: input.leaseToken,
    ownerThreadId: input.ownerThreadId,
    status: "VERIFYING",
    ownerFailureCheckpoint: {
      stage: input.stage,
      failureDomain: input.failureDomain,
      reasonCode: input.reasonCode
    }
  });
  if (!result.heartbeatRecorded) {
    throw new Error(
      "Course-support owner failure checkpoint lost durable batch ownership."
    );
  }
}

async function recordCourseSupportOwnerFailureCheckpointIfOwned(input: {
  batchId: string;
  ownerThreadId: string;
  stage: "DEPLOYMENT_WAIT" | "VERIFICATION";
  failureDomain: "DEPLOYMENT" | "PRODUCTION_VERIFICATION" | "SLA";
  reasonCode:
    | "DEPLOYMENT_FAILED"
    | "DEPLOYMENT_TIMEOUT"
    | "DEPLOYMENT_TOOLING_FAILED"
    | "VERIFICATION_TOOLING_FAILED";
}) {
  try {
    const leaseToken = await getOwnedCourseSupportLeaseToken(input);
    await recordCourseSupportOwnerFailureCheckpoint({
      ...input,
      leaseToken
    });
  } catch {
    // The original verification failure remains authoritative. A batch that
    // already closed or lost ownership cannot accept another checkpoint.
  }
}

async function runCourseSupportVercelJson<T>(
  commandArgs: string[],
  signal?: AbortSignal
) {
  const isWindows = process.platform === "win32";
  const executable = isWindows ? (process.env.ComSpec ?? "cmd.exe") : "npx";
  const executableArgs = isWindows
    ? [
        "/d",
        "/s",
        "/c",
        ["npx", "vercel", ...commandArgs]
          .map(quoteCourseSupportVercelToken)
          .join(" ")
      ]
    : ["vercel", ...commandArgs];
  signal?.throwIfAborted();
  try {
    const { stdout } = await execFileAsync(executable, executableArgs, {
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
      signal,
      windowsHide: true
    });
    signal?.throwIfAborted();
    return JSON.parse(stdout) as T;
  } catch (error) {
    signal?.throwIfAborted();
    const code =
      typeof error === "object" && error
        ? "status" in error && error.status !== null
          ? String(error.status)
          : "code" in error
            ? String(error.code)
            : "unknown"
        : "unknown";
    throw new Error(`Vercel CLI command failed with exit code ${code}.`);
  }
}

function quoteCourseSupportVercelToken(value: string) {
  if (!/^[A-Za-z0-9_./:=,-]+$/u.test(value)) {
    throw new Error("Vercel CLI argument contains unsupported characters.");
  }
  return value;
}

async function closeoutSettledCourseSupportBatch(input: {
  batchId: string;
  leaseToken: string;
  ownerThreadId: string;
  passCount: number;
  evidenceRefreshRetryCount: number;
  lastEvidenceRefreshReason: CourseSupportEvidenceRefreshReason | null;
  signal?: AbortSignal;
}) {
  input.signal?.throwIfAborted();
  const packet = await getCourseSupportBatchPacket({
    batchId: input.batchId,
    leaseToken: input.leaseToken,
    ownerThreadId: input.ownerThreadId
  });
  input.signal?.throwIfAborted();
  if (packet.outcome !== "ready") {
    throw new Error(
      "Course-support verification watch lost ownership before closeout."
    );
  }

  if (shouldContinueOwnedFullRepair(packet)) {
    return {
      outcome: "repair_required" as const,
      durableCloseoutRecorded: false,
      ownershipRetained: true,
      verificationWatchPassCount: input.passCount,
      preCloseoutExplicitHumanCount: packet.courses.filter(course => course.result === "NEEDS_HUMAN").length,
      nextAction: "Read the persisted failed verification, diagnose a different approach, and continue this same owned repair. Do not close or claim another batch, retry unchanged discovery, or classify tooling failure as unavailable inventory.",
    };
  }

  const settled = await closeoutSettledCourseSupportVerification({
    courses: packet.courses,
    closeout: (preCloseoutExplicitHumanCount) =>
       closeoutCourseSupportBatch({
         batchId: input.batchId,
         leaseToken: input.leaseToken,
         ownerThreadId: input.ownerThreadId,
         signal: input.signal,
         verificationWatchMode: "WATCH_SETTLED",
        summary: {
          verificationWatch: {
            settled: true,
            passCount: input.passCount,
            evidenceRefreshRetryCount: input.evidenceRefreshRetryCount,
            lastEvidenceRefreshReason: input.lastEvidenceRefreshReason,
            preCloseoutExplicitHumanCount
          }
        }
      })
  });
  input.signal?.throwIfAborted();
  const result = settled.closeout;
  if (!result.durableCloseoutRecorded) {
    throw new Error(
      "Course-support verification watch did not record durable closeout."
    );
  }
  return {
    ...result,
    verificationWatchPassCount: input.passCount,
    preCloseoutExplicitHumanCount: settled.preCloseoutExplicitHumanCount
  };
}

async function closeoutStoppedCourseSupportBatch(input: {
  batchId: string;
  leaseToken: string;
  ownerThreadId: string;
  passCount: number;
  mode: "EARLY_RETRY" | "ENDPOINT";
  failureCode: CourseSupportVerificationWatchFailureCode | null;
  evidenceRefreshRetryCount: number;
  lastEvidenceRefreshReason: CourseSupportEvidenceRefreshReason | null;
  runtimeVersion: string;
  signal?: AbortSignal;
}) {
  input.signal?.throwIfAborted();
  const packet = await getCourseSupportBatchPacket({ batchId: input.batchId,
    leaseToken: input.leaseToken, ownerThreadId: input.ownerThreadId });
  input.signal?.throwIfAborted();
  if (packet.outcome === "ready" && shouldContinueOwnedFullRepair(packet)) {
    const checkpoint = await heartbeatCourseSupportBatch({ batchId: input.batchId,
      leaseToken: input.leaseToken, ownerThreadId: input.ownerThreadId,
      ownerFailureCheckpoint: { stage: "VERIFICATION", failureDomain: "PRODUCTION_VERIFICATION",
        reasonCode: "VERIFICATION_TOOLING_FAILED" } });
    if (!checkpoint.heartbeatRecorded) throw new Error("Full repair lost ownership while retaining verification failure.");
    return { outcome: "repair_required" as const, durableCloseoutRecorded: false,
      ownershipRetained: true, verificationWatchPassCount: input.passCount,
      verificationFailureCode: input.failureCode ?? null,
      nextAction: "Inspect the retained verification failure and fresh owned research context. Continue the same repair with a different tested approach; source, access and ownership fences still apply." };
  }
  const result = await closeoutCourseSupportBatch({
    batchId: input.batchId,
    leaseToken: input.leaseToken,
    ownerThreadId: input.ownerThreadId,
    signal: input.signal,
    requestedOutcome:
      input.mode === "EARLY_RETRY" ? "command_failed" : undefined,
    failureDomain: "SLA",
    verificationWatchMode: input.mode,
    summary: {
      verificationWatch: {
        settled: false,
        stopped: true,
        stopMode: input.mode,
        passCount: input.passCount,
        evidenceRefreshRetryCount: input.evidenceRefreshRetryCount,
        lastEvidenceRefreshReason: input.lastEvidenceRefreshReason,
        ...(input.failureCode
          ? {
              failureCode: input.failureCode,
              toolingFailureFingerprint:
                buildCourseSupportVerificationWatchToolingFingerprint({
                  failureCode: input.failureCode,
                  runtimeVersion: input.runtimeVersion
                })
            }
          : {})
      }
    }
  });
  input.signal?.throwIfAborted();
  if (!result.durableCloseoutRecorded) {
    throw new Error(
      "Course-support verification watch could not release durable batch ownership."
    );
  }
  return result;
}

export function buildCourseSupportVerificationWatchToolingFingerprint(input: {
  failureCode: CourseSupportVerificationWatchFailureCode;
  runtimeVersion: string;
}) {
  return createHash("sha256")
    .update(
      [
        "course-support-verification-watch-tooling",
        "v1",
        input.failureCode,
        input.runtimeVersion
      ].join(":"),
      "utf8"
    )
    .digest("hex");
}

async function closeout(args: string[]) {
  const payload = args.includes("--stdin-json")
    ? readJsonPayload()
    : ({} as Record<string, unknown>);
  const requestedOutcome =
    readOption(args, "--outcome") ?? stringValue(payload.requestedOutcome);
  const failureDomain =
    readOption(args, "--failure-domain") ?? stringValue(payload.failureDomain);
  if (requestedOutcome && !RESPONDER_OUTCOMES.has(requestedOutcome as ResponderOutcome)) {
    throw new Error("Unsupported course-support closeout outcome.");
  }
  if (failureDomain && !FAILURE_DOMAINS.has(failureDomain as ResponderFailureDomain)) {
    throw new Error("Unsupported course-support failure domain.");
  }
  const batchId = await resolveBatchId(args);
  const ownerThreadId = requireOwnerThread(args);
  return runWithCourseSupportOperationHeartbeat(
    { batchId, ownerThreadId, allowDurableCloseout: true },
    (leaseToken, signal) =>
      closeoutCourseSupportBatch({
        batchId,
        leaseToken,
        ownerThreadId,
        signal,
        requestedOutcome: requestedOutcome as ResponderOutcome | undefined,
        failureDomain: failureDomain as ResponderFailureDomain | undefined,
        retryAfterSeconds:
          readIntegerOption(args, "--retry-after-seconds") ??
          numberValue(payload.retryAfterSeconds),
        summary: payload.summary ?? payload
      })
  );
}

async function courseSupportOperationLease(input: { batchId: string; ownerThreadId: string }) {
  const leaseToken = await getOwnedCourseSupportLeaseToken(input);
  const renewWithSignal = async (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const result = await renewCourseSupportBatchOperationLease({
      batchId: input.batchId,
      leaseToken,
      ownerThreadId: input.ownerThreadId,
      signal
    });
    signal?.throwIfAborted();
    if (!result.heartbeatRecorded) {
      if (result.outcome === "writer_busy") {
        throw new Error("Course-support operation heartbeat writer admission remained busy; ownership is unconfirmed.");
      }
      throw new Error("Course-support operation heartbeat lost durable batch ownership.");
    }
  };
  return { leaseToken, renewWithSignal };
}

async function runWithCourseSupportOperationHeartbeat<T>(
  input: {
    batchId: string;
    ownerThreadId: string;
    allowDurableCloseout?: boolean;
  },
  operation: (leaseToken: string, signal: AbortSignal) => Promise<T>
) {
  const { leaseToken, renewWithSignal } = await courseSupportOperationLease(input);
  return runWithBoundedCourseSupportHeartbeat({
    renew: renewWithSignal,
    operation: (signal) => operation(leaseToken, signal),
    intervalMs: COURSE_SUPPORT_OPERATION_HEARTBEAT_INTERVAL_MS,
    allowDurableCloseout: input.allowDurableCloseout
  });
}

async function recover(args: string[]) {
  runGit(["fetch", "origin", "main"]);
  const git = readGitState();
  const batchId = await resolveBatchId(args);
  const provenance = await getCourseSupportBatchRecoveryProvenance(batchId);
  const ownerThreadId = requireOwnerThread(args);
  if (args.includes("--close-expired-demand")) {
    const batchRef = readSingleOption(args, "--batch-ref");
    if (!batchRef || args.includes("--requeue-superseded-runtime") || args.includes("--resume-superseded-runtime") ||
        process.env.CODEX_THREAD_ID?.trim() !== ownerThreadId ||
        git.dirtyPaths.length || git.branch !== provenance.branch ||
        git.headSha !== git.originMainSha || !provenance.releaseSha ||
        !isGitAncestor(provenance.releaseSha, git.originMainSha)) {
      throw new Error("Expired-demand closeout requires the original clean branch and its published release.");
    }
    return closeExpiredCourseSupportDemand({ ownerThreadId, batchRef, registeredReleaseSha: provenance.releaseSha });
  }
  const baseIsAncestor = isGitAncestor(provenance.baseSha, git.headSha);
  const committedPaths = baseIsAncestor
    ? readCommittedPaths(provenance.baseSha, git.headSha)
    : [];
  const releaseIsAncestor = provenance.releaseSha
    ? isGitAncestor(provenance.releaseSha, git.headSha)
    : undefined;
  const releaseIsPublished = provenance.releaseSha
    ? isGitAncestor(provenance.releaseSha, git.originMainSha)
    : false;
  const releaseCommittedPaths =
    provenance.releaseSha && releaseIsAncestor
      ? readCommittedPaths(provenance.releaseSha, git.headSha)
      : [];
  const resumeOriginal = args.includes("--resume-superseded-runtime");
  const requeueOriginal = args.includes("--requeue-superseded-runtime");
  if (resumeOriginal && requeueOriginal) throw new Error("Choose either same-owner continuation or source reconciliation.");
  let supersedingDeployment: { commitSha: string; deploymentId: string; resumeOriginal?: true } | undefined;
  if (resumeOriginal || requeueOriginal) {
    if (git.dirtyPaths.length || git.branch !== provenance.branch ||
        git.headSha !== git.originMainSha || provenance.releaseSha !== provenance.baseSha ||
        git.originMainSha === provenance.baseSha || !isGitAncestor(provenance.baseSha, git.originMainSha) ||
        provenance.plannedPaths.length || provenance.remediationDirective?.allowUnchangedRuntime !== true) {
      throw new Error("Superseded-runtime recovery requires the clean original branch at the newer main release.");
    }
    const commitSha = git.originMainSha;
    const proof = await waitForGitDeployment({ commitSha, timeoutSeconds: 35, pollSeconds: 5 }, {
      listDeployments: ({ signal }) => runCourseSupportVercelJson<VercelDeploymentList>([
        "ls", "--environment", "production", "--meta", `githubCommitSha=${commitSha}`, "--format", "json", "--limit", "20",
      ], signal),
      inspectAlias: (alias, { signal } = {}) => runCourseSupportVercelJson<VercelDeploymentInspection>([
        "inspect", alias, "--format", "json",
      ], signal),
    });
    runGit(["fetch", "origin", "main"]);
    if (readGitState().originMainSha !== commitSha) throw new Error("Production main changed during superseded-runtime recovery.");
    supersedingDeployment = { commitSha: proof.commitSha, deploymentId: proof.deploymentId, ...(resumeOriginal ? { resumeOriginal: true } : {}) };
  }
  return settleCourseSupportRecoveryFence(() => recoverCourseSupportBatch({
    batchId,
    requestingThreadId: ownerThreadId,
    currentBranch: git.branch,
    currentHeadSha: git.headSha,
    dirtyPaths: git.dirtyPaths,
    releaseIsPublished,
    baseIsAncestor,
    committedPaths,
    releaseIsAncestor,
    releaseCommittedPaths,
    currentHeadIsPublished: isGitAncestor(git.headSha, git.originMainSha),
    unpublishedCandidate: {
      publishedMainSha: git.originMainSha,
      containsRelease: provenance.releaseSha ? releaseIsPublished : isGitAncestor(provenance.baseSha, git.originMainSha),
      isAncestorOfHead: isGitAncestor(git.originMainSha, git.headSha),
      paths: isGitAncestor(git.originMainSha, git.headSha)
        ? readCommittedPaths(git.originMainSha, git.headSha) : []
    },
    supersedingDeployment
  }), () => {
    const current = readGitState();
    if (current.branch !== git.branch || current.headSha !== git.headSha ||
        current.originMainSha !== git.originMainSha || current.dirtyPaths.length ||
        process.env.CODEX_THREAD_ID !== ownerThreadId) {
      throw new Error("Responder recovery authority changed after committed fence adoption.");
    }
  });
}

async function resolveBatchId(args: string[]) {
  return resolveCourseSupportBatchReference(requireOption(args, "--batch-ref"));
}

async function assertReleaseGitProvenance(
  batchId: string,
  releaseSha: string,
  options?: { allowUnchangedRuntime?: boolean }
) {
  if (!/^[a-f0-9]{40}$/i.test(releaseSha)) {
    throw new Error("--release-sha must be a full 40-character Git commit SHA.");
  }
  const git = readGitState();
  if (git.dirtyPaths.length > 0) {
    throw new Error("Release verification requires a clean responder checkout.");
  }
  if (git.headSha !== releaseSha) {
    throw new Error("--release-sha must equal the checked-out responder HEAD.");
  }
  const provenance = await getCourseSupportBatchRecoveryProvenance(batchId);
  if (
    options?.allowUnchangedRuntime === true &&
    provenance.remediationDirective?.allowUnchangedRuntime !== true
  ) {
    throw new Error(
      "This remediation route requires a reusable implementation or material change; unchanged-runtime verification is not allowed."
    );
  }
  if (provenance.branch && git.branch !== provenance.branch) {
    throw new Error("Release verification branch does not match the claimed batch.");
  }
  if (!isGitAncestor(provenance.baseSha, git.headSha)) {
    throw new Error("The claimed base SHA is not an ancestor of the responder release.");
  }
  const releaseDiffBase = chooseCourseSupportReleaseDiffBase({
    baseSha: provenance.baseSha,
    persistedReleaseSha: provenance.releaseSha,
    requestedReleaseSha: releaseSha,
    originMainSha: git.originMainSha,
    claimedBaseIsAncestorOfOriginMain: isGitAncestor(
      provenance.baseSha,
      git.originMainSha
    ),
    originMainIsAncestorOfRequestedRelease: isGitAncestor(
      git.originMainSha,
      releaseSha
    )
  });
  if (!releaseDiffBase) {
    return { releaseAdvanceProof: undefined };
  }
  const plannedPaths = new Set(provenance.plannedPaths);
  const committedPaths = readCommittedPaths(releaseDiffBase, git.headSha);
  if (committedPaths.length === 0) {
    if (
      !canVerifyUnchangedCourseSupportRuntime({
        allowUnchangedRuntime: options?.allowUnchangedRuntime === true,
        remediationAllowsUnchangedRuntime:
          provenance.remediationDirective?.allowUnchangedRuntime === true,
        baseSha: provenance.baseSha,
        persistedReleaseSha: provenance.releaseSha,
        requestedReleaseSha: releaseSha,
        plannedPaths: provenance.plannedPaths
      })
    ) {
      throw new Error("Responder release must contain a committed planned change.");
    }
    return { releaseAdvanceProof: undefined };
  }
  const unplannedPaths = committedPaths.filter((path) => !plannedPaths.has(path));
  if (unplannedPaths.length > 0) {
    throw new Error(
      `Release contains paths not claimed by the responder: ${unplannedPaths.join(", ")}`
    );
  }
  if (provenance.releaseSha && !isGitAncestor(provenance.releaseSha, releaseSha)) {
    throw new Error(
      "A follow-up responder release must descend from the persisted release."
    );
  }
  if (!provenance.branch) {
    throw new Error("The responder batch is missing its claimed branch provenance.");
  }
  return {
    releaseAdvanceProof: {
      fromSha: provenance.releaseSha ?? releaseDiffBase,
      toSha: releaseSha,
      branch: provenance.branch,
      committedPaths,
      descendantVerified: true as const
    }
  };
}

function readCommittedPaths(fromSha: string, toSha: string) {
  return parseGitNulPaths(
    runGit([
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      `${fromSha}..${toSha}`
    ])
  );
}

/** Local selection identity only; never deployed provider-execution proof. */
function resolveInspectionAdmissionRuntimeVersion() {
  try {
    const git = readGitState();
    const prefix = "automation/course-support-";
    return git.branch.startsWith(prefix) &&
      git.branch.length > prefix.length &&
      /^[a-f0-9]{40}$/.test(git.headSha) &&
      git.headSha === git.originMainSha &&
      git.dirtyPaths.length === 0
      ? git.headSha
      : undefined;
  } catch {
    // Manual diagnosis remains available outside a claim-eligible checkout.
    return undefined;
  }
}

function readGitState() {
  const branch = runGit(["branch", "--show-current"]);
  if (!branch) {
    throw new Error("Course-support responder checkout is detached.");
  }
  const headSha = runGit(["rev-parse", "HEAD"]);
  const originMainSha = runGit(["rev-parse", "origin/main"]);
  const dirtyPaths = parseGitPorcelainV1ZPaths(
    runGit(["status", "--porcelain=v1", "-z"])
  );
  return { branch, headSha, originMainSha, dirtyPaths };
}

function runGit(args: string[]) {
  return normalizeGitCommandOutput(
    execFileSync("git", args, {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    })
  );
}

function isGitAncestor(baseSha: string, headSha: string) {
  try {
    runGit(["merge-base", "--is-ancestor", baseSha, headSha]);
    return true;
  } catch {
    return false;
  }
}

function readJsonPayload() {
  const raw = readFileSync(0, "utf8").trim();
  if (!raw) {
    throw new Error("--stdin-json requires one JSON object on stdin.");
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Course-support closeout payload must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function requireOwnerThread(args: string[]) {
  return resolveCodexOwnerThreadId({
    environmentOwnerThreadId: process.env.CODEX_THREAD_ID,
    requestedOwnerThreadId: readOption(args, "--owner-thread")
  });
}

function optionalOwnerThread(args: string[]) {
  const environmentOwnerThreadId = process.env.CODEX_THREAD_ID?.trim();
  const requestedOwnerThreadId = readOption(args, "--owner-thread");
  if (!environmentOwnerThreadId && !requestedOwnerThreadId) {
    return undefined;
  }
  return resolveCodexOwnerThreadId({
    environmentOwnerThreadId,
    requestedOwnerThreadId
  });
}

function requireOption(args: string[], name: string) {
  const value = readOption(args, name);
  if (!value) {
    throw new Error(`Missing required ${name} value.`);
  }
  return value;
}

function readOption(args: string[], name: string) {
  const index = args.indexOf(name);
  if (index < 0) {
    return undefined;
  }
  const value = args[index + 1]?.trim();
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value.`);
  }
  return value;
}

function readRepeatedOption(args: string[], name: string) {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name) {
      const value = args[index + 1]?.trim();
      if (!value || value.startsWith("--")) {
        throw new Error(`${name} requires a value.`);
      }
      values.push(value);
      index += 1;
    }
  }
  return values;
}

function readIntegerOption(args: string[], name: string) {
  const raw = readOption(args, name);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw new Error(`${name} must be an integer.`);
  }
  return parsed;
}

function readSingleOption(args: string[], name: string) {
  if (args.filter((argument) => argument === name).length > 1) {
    throw new Error(`${name} may be provided only once.`);
  }
  return readOption(args, name);
}

function readSingleIntegerOption(args: string[], name: string) {
  const raw = readSingleOption(args, name);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw new Error(`${name} must be an integer.`);
  }
  return parsed;
}

export function parseCanonicalCourseSupportDeployedAt(args: readonly string[]) {
  const optionIndexes = args.flatMap((argument, index) =>
    argument === "--deployed-at" ? [index] : []
  );
  if (optionIndexes.length > 1) {
    throw new Error("--deployed-at may be provided only once.");
  }
  if (optionIndexes.length === 0) {
    return null;
  }
  const raw = args[optionIndexes[0] + 1];
  if (raw === undefined || raw.startsWith("--")) {
    throw new Error("--deployed-at requires a value.");
  }
  const deployedAt = new Date(raw);
  if (
    !Number.isFinite(deployedAt.getTime()) ||
    raw !== deployedAt.toISOString()
  ) {
    throw new Error(
      "--deployed-at must be an exact canonical UTC ISO timestamp."
    );
  }
  return deployedAt;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isVerificationResultRecord(
  value: unknown
): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function isCourseSupportVerificationCommandFailure(value: unknown) {
  if (!isVerificationResultRecord(value)) return false;
  const verification =
    value.outcome === "release_verification_completed" ||
    value.outcome === "release_verification_failed"
      ? value.verification
      : value;
  if (value.outcome === "release_verification_failed") return true;
  if (!isVerificationResultRecord(verification)) return false;
  if (
    verification.outcome === "command_failed" ||
    verification.outcome === "production_verification_failed"
  ) {
    return true;
  }
  return (
    verification.outcome === "verification_watch_closed" &&
    (verification.stoppedReason === "error" ||
      (isVerificationResultRecord(verification.closeout) &&
        verification.closeout.outcome === "command_failed"))
  );
}

export function serializeCourseSupportResult(
  value: unknown,
  options?: { machine?: boolean }
) {
  return `${JSON.stringify(
    sanitizeResponderValue(value),
    null,
    options?.machine ? undefined : 2
  )}\n`;
}

function writeResult(value: unknown, options?: { machine?: boolean }) {
  process.stdout.write(serializeCourseSupportResult(value, options));
}

// This command is an explicitly owner-gated private research channel. Its
// projection has already reduced URLs to safe public evidence and deliberately
// omits raw bodies, credentials, recipients, and screenshots. The aggregate
// serializer would erase the exact identity and link chain needed for research.
function writePrivateResearchResult(value: unknown) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

const directEntry = process.argv[1]
  ? resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (directEntry) {
  main().catch((error) => {
    const failure = buildCourseSupportCommandFailure(error);
    const [command = "inspect", ...args] = process.argv.slice(2);
    const machineCoverage =
      command === "coverage" && args.includes("--machine");
    const machineAcceptanceHistory = command === "acceptance-history";
    writeResult(
      machineAcceptanceHistory
        ? buildCourseSupportAcceptanceHistoryMachineRecord({
            outcome: failure.outcome,
            failure
          })
        : machineCoverage
        ? buildCourseSupportCoverageMachineRecord({
            outcome: failure.outcome,
            failure
          })
        : failure,
      { machine: machineAcceptanceHistory || machineCoverage }
    );
    process.exitCode = 1;
  });
}

export function buildCourseSupportCommandFailure(error: unknown) {
  const message = sanitizeResponderText(
    error instanceof Error ? error.message : "Unknown course-support command failure."
  );
  const outcome = error instanceof CourseSupportDatabaseEnvironmentError
    ? error.outcome
    : error instanceof CourseSupportReleaseLineageError
      ? "command_failed"
      : classifyCommandFailure(message);
  const failureDomain =
    error instanceof CourseSupportReleaseLineageError
      ? error.failureDomain
      : commandFailureDomain(outcome);
  const policy = getResponderThreadPolicy({
    outcome,
    failureDomain,
    durableCloseoutRecorded: false
  });
  return {
    outcome,
    ...(failureDomain ? { failureDomain } : {}),
    ...((error instanceof CourseSupportDatabaseEnvironmentError ||
      error instanceof CourseSupportReleaseLineageError)
      ? { failureClass: error.failureClass }
      : {}),
    error: message,
    ...(error instanceof CourseSupportRuntimeUpdateFailure ? { runtimeUpdate: error.diagnostic } : {}),
    durableCloseoutRecorded: false,
    ...policy
  };
}

export function classifyCommandFailure(message: string): ResponderOutcome {
  const normalized = message.toLowerCase();
  if (normalized.includes("git") || normalized.includes("checkout")) {
    return "blocked_git";
  }
  if (normalized.includes("auth") || normalized.includes("credential")) {
    return "blocked_auth";
  }
  if (
    normalized.includes("database") ||
    normalized.includes("environment") ||
    normalized.includes("missing required")
  ) {
    return "blocked_env";
  }
  return "command_failed";
}

function commandFailureDomain(
  outcome: ResponderOutcome
): ResponderFailureDomain | undefined {
  return outcome === "blocked_env" ? "ENV" : undefined;
}
