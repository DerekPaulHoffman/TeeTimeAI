import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { recordDateConfirmation } from "@/lib/searches/date-confirmations";

import {
  Prisma,
  type AutomationEligibility,
  type AutomationReason,
  type AutomationRunKind,
  type AutomationRunStatus,
  type BookingMethod,
  type CourseMonitoringMode,
  type CourseSupportBatchIncidentResult,
  type CourseSupportBatchStatus,
  type CourseSupportFailureClass,
  type CourseSupportIncidentKind,
  type CourseSupportIncidentStatus,
  type CourseSupportResolution,
  type CourseSupportVerificationStatus,
  type CourseHumanReviewReason,
  type CourseMonitoringEventSource,
  type CourseMonitoringState,
  type DetectedPlatform,
  type ProbeOutcome,
} from "@prisma/client";

import {
  hasDurableAutomationStalledEndpointProof,
  hasDurableWaitForMaterialChangeProof,
} from "@/lib/customer-monitoring-status";
import { syntheticWebsiteTrafficClasses } from "@/lib/engagement/traffic-class";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { prisma } from "@/lib/prisma";
import { assertCurrentSearchCheckWrite } from "@/lib/automation/search-check-write-context";
import { isGenericCourseName } from "@/lib/places/course-identity";
import { courseMonitoringPreferenceTarget } from "@/lib/searches/course-monitoring-target";
import { readCourseSetupStartedAt } from "@/lib/searches/course-setup-deadline";

import { sanitizeResponderText } from "./course-support-responder-policy";
import { appendCourseSupportLineage } from "./course-support-lineage";
import { readCourseSupportRemediationClaimAttempt } from "./course-support-claim-evidence";
import { interruptedClaimedFullRepairPaths, interruptedRegisteredFullRepairPaths } from "./course-support-full-repair";
import { revalidateCoursesForSourceQueryChange as revalidateSourceQueries } from "./course-support-source-query-revalidation";
import {
  runCourseSupportBrowserPersistenceWrite,
  type CourseSupportBrowserPersistenceFence,
} from "./course-support-browser-stages";
import {
  AUTOMATION_PLAYBOOK_STAGES,
  appendAutomationPlaybookEvent,
  assessAutomationPlaybook,
  getAutomationPlaybookFactualFinalEvidence,
  isAutomationHumanReviewProofCurrentOrPrior,
  isAutomationPlaybookExhausted,
  parseAutomationPlaybookLedger,
  serializeAutomationPlaybookLedger,
  type AutomationPlaybookEventInput,
} from "./course-monitoring-playbook";
import {
  courseSupportActionPlanMatchesRoute,
  parseCourseSupportClaimActionPlan,
} from "./course-support-action-plan";
import { buildCourseSupportActionExecution } from "./course-support-action-execution";
import {
  isTransientCourseSupportFailure,
  routeCourseSupportRemediation,
} from "./course-support-remediation-routing";
import { MONITORING_STRATEGY_ACTIONS } from "./monitoring-strategy";
import { evaluateMonitoringGate } from "./policy";
import { getAutomationRuntimeVersion } from "./runtime-version";
import { getCourseLocalDateStorageBoundary, isSearchWindowActive } from "./date-boundary";
import {
  COURSE_PROVIDER_EXECUTION_EVIDENCE_FIELDS,
  canonicalizeCourseProviderExecutionEvidence,
  stableCourseProviderExecutionEvidenceValue,
  type CourseProviderExecutionEvidenceField,
  type CourseProviderExecutionEvidenceInput,
} from "./course-provider-execution-evidence";
import {
  buildProviderFailureFingerprint,
  normalizeProviderFamilyKey,
} from "./provider-capabilities";
import { getProviderExecutionEvidenceObservedAt } from "./provider-execution-evidence";
import {
  buildCourseSupportProviderSnapshotFingerprint,
  COURSE_SUPPORT_VERIFICATION_ENDPOINT_DELIVERY_MARGIN_MS,
  COURSE_SUPPORT_VERIFICATION_REQUEST_HORIZON_MS,
} from "./course-support-verification";
import {
  createDeferredFailureHandoffAdmission,
  createDeferredFailureHandoffBatchIncidentDigest,
  createDeferredFailureHandoffLegacySourceRecordDigest,
  createDeferredFailureHandoffSignal,
  createDeferredFailureHandoffSourceProofDigest,
  parseDeferredFailureHandoffAdmission,
  parseDeferredFailureHandoffSignal,
} from "./course-support-deferred-failure-handoff";
import {
  courseSupportFailureFingerprintsMatch,
  normalizeCourseSupportFailureFingerprint,
} from "./course-support-failure-fingerprint";
import {
  buildCourseSupportExecutionEverSummary,
  areCourseSupportCompletedAttemptsOrchestrationOnly,
  assessCourseSupportZeroExecutionHistory,
  countCourseSupportCompletedOrchestrationOnlyAttempts,
  getCourseSupportOrchestrationRetrySchedule,
  isCourseSupportVerificationRequestUnstarted,
  readCourseSupportReleaseExecutionEvidence,
} from "./course-support-zero-execution";
import {
  canAdvanceCourseSupportSearchExecutionFence,
  CourseSupportEvidenceOverflowError,
  courseSupportSearchExecutionFenceMatches,
  createCourseSupportSearchExecutionFenceInput,
  getCourseSupportSearchExecutionMayHaveStartedCourseRefs,
  lockCourseSupportSearchExecutionFenceRows,
  persistCourseSupportSearchExecutionFence,
  readCourseSupportSearchExecutionFence,
  readPersistedCourseSupportSearchExecutionFence,
} from "./course-support-search-execution-fence";
import {
  assessParkedCourseCampaignDescendantIncompletePlaybookRecovery,
  assessParkedCourseCampaignExactRuntimeSourceCycleRecovery,
  assessParkedCourseCampaignFailureRefinementIncompletePlaybookRecovery,
  assessParkedCourseCampaignPostMarkerIncompletePlaybookRecovery,
  assessParkedCourseCampaignSameIdentityMaterialChangeIncompletePlaybookRecovery,
  assessParkedCourseCampaignRequestlessStaleOwnershipRecovery,
  assessParkedCourseCampaignSameCycleRecoveryHistory,
  assessParkedCourseStartedLocalReaderContinuation,
  assessParkedCourseIncompleteStageContinuation,
  hasConsumedIncompletePlaybookContinuation,
  assessParkedCourseStartedLocalReaderReadiness,
  isParkedCourseStartedLocalReaderContinuationReceipt,
  readParkedCourseStartedLocalReaderReadiness,
  readParkedCourseStartedLocalReaderRenewalJobs,
  findParkedCourseCampaignCurrentCycleOrchestrationLineage,
  isParkedCourseCampaignPostMarkerRecoveryStageShape,
  PARKED_COURSE_CAMPAIGN_MAX_DESCENDANT_HANDOFFS,
  PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
  parseParkedCourseCampaignAudit,
} from "./course-support-campaign";

export const FAILURE_CONFIRMATION_WINDOW_MS = 15 * 60 * 1000;
export const FIRST_FAILURE_RETRY_MS = 2 * 60 * 1000;
export const ACTIVE_DEMAND_ESCALATION_MS = 30 * 60 * 1000;
export const CUSTOMER_ENDPOINT_DELIVERY_HEADROOM_MS = 2 * 60 * 1000;
export const INACTIVE_INVESTIGATION_MS = 30 * 60 * 1000;
export const ACTIVE_HUMAN_RETRY_MS = 6 * 60 * 60 * 1000;
export const INACTIVE_HUMAN_RETRY_MS = 6 * 60 * 60 * 1000;
export const ACTIVE_REMINDER_MS = 24 * 60 * 60 * 1000;
export const INACTIVE_REMINDER_MS = 7 * 24 * 60 * 60 * 1000;
// Allow two normal ten-minute scheduler ticks to wake the original owner of
// unfinished implementation before the watchdog can close its expired lease.
const REPAIR_OWNER_GRACE_MS = 20 * 60 * 1000;
const DEPLOYMENT_REVALIDATION_PROMPT_VERSION =
  "course-monitoring-deployment-revalidation-v1";

const AUTOMATED_STATES: CourseMonitoringState[] = [
  "DEGRADED_RETRYING",
  "AUTO_INVESTIGATING",
  "ENGINEERING_VERIFICATION_NEEDED",
  "REVALIDATING_FINAL",
];
const REVALIDATABLE_FINAL_RESOLUTIONS = new Set<CourseSupportResolution>([
  "TECHNICAL_LIMITATION_CLASSIFIED",
  "SOURCE_UNVERIFIED",
  "HUMAN_VERIFIED_TECHNICAL_LIMITATION",
]);
const COURSE_MONITORING_WRITE_ATTEMPTS = 3;
const COURSE_MONITORING_WRITE_TIMEOUT_MS = 15_000;
const PROVIDER_EVIDENCE_REVALIDATION_CAS_ATTEMPTS = 3;
const MAX_COURSE_SUPPORT_BATCH_INCIDENTS = 20;
const STALE_BATCH_RELEASE_RETRY_MS = 60 * 1000;
const COURSE_SUPPORT_FAILURE_ONLY_HANDOFF_COOLDOWN_MS = Math.min(
  ACTIVE_DEMAND_ESCALATION_MS,
  INACTIVE_INVESTIGATION_MS,
);
const COURSE_SUPPORT_FAILURE_CLASSES = new Set<CourseSupportFailureClass>([
  "MISSING_SOURCE",
  "MISSING_METADATA",
  "UNSUPPORTED_FAMILY",
  "READER_PARSER_MISSING",
  "AUTH",
  "RATE_LIMIT",
  "CHALLENGE",
  "NOT_FOUND",
  "HTTP_5XX",
  "TIMEOUT",
  "NETWORK",
  "SCHEMA",
  "UNKNOWN",
]);
const ACTIVE_COURSE_SUPPORT_BATCH_STATUSES = new Set([
  "CLAIMED",
  "IMPLEMENTING",
  "VERIFYING",
]);

type FailureObservation = {
  readPath: string | null;
  failureFingerprint: string | null;
};

type DeadlineMonitoringStatusSnapshot = {
  state: CourseMonitoringState;
  stateChangedAt: Date;
  lastSuccessfulAt?: Date | null;
  lastFailureAt?: Date | null;
  failureFingerprint?: string | null;
  nextAutomaticAttemptAt: Date | null;
  revalidationRequestedAt: Date | null;
  revision: number;
};

type DeadlineIncidentSnapshot = {
  id: string;
  courseId: string;
  cycle: number;
  confirmedAt: Date | null;
  revision: number;
  updatedAt: Date;
  status: CourseSupportIncidentStatus;
  kind: string;
  providerFamilyKey: string;
  failureClass: string;
  attemptLedger: Prisma.JsonValue | null;
  failureFingerprint: string;
  humanReviewReason: CourseHumanReviewReason | null;
  escalatedAt: Date | null;
  escalationDeadlineAt: Date | null;
  activeRealSearchCount: number;
  attemptCount?: number;
  activeBatchId: string | null;
  nextAttemptAt: Date | null;
  nextReminderAt: Date | null;
  lastSeenAt: Date;
  resolvedAt: Date | null;
  resolution: CourseSupportResolution | null;
  _count?: { batchIncidents: number };
  batchIncidents?: Array<{
    id?: string;
    incidentId?: string;
    courseId?: string;
    cycle: number;
    result?: CourseSupportBatchIncidentResult;
    proofSnapshot?: Prisma.JsonValue | null;
    verifiedAt?: Date | null;
    createdAt?: Date;
    updatedAt?: Date;
    verificationRequests?: Array<{
      id: string;
      batchIncidentId?: string;
      releaseSha: string;
      runtimeVersion?: string | null;
      status: CourseSupportVerificationStatus;
      revision: number;
      attemptCount: number;
      startedAt: Date | null;
      outcome?: ProbeOutcome | null;
      failureClass?: CourseSupportFailureClass | null;
      evidence?: Prisma.JsonValue | null;
      lastError?: string | null;
      providerSnapshotFingerprint?: string | null;
      nextAttemptAt?: Date | null;
      completedAt?: Date | null;
      createdAt?: Date;
      updatedAt: Date;
    }>;
    batch: {
      id?: string;
      status?: CourseSupportBatchStatus;
      providerFamilyKey?: string;
      failureFingerprint?: string;
      baseSha?: string;
      releaseSha?: string | null;
      deployedAt?: Date | null;
      createdAt?: Date;
      completedAt?: Date | null;
      revision?: number;
      updatedAt?: Date;
      summary: Prisma.JsonValue | null;
      _count?: { incidents: number };
    };
  }>;
  monitoringEvents?: Array<{
    id: string;
    eventType: string;
    occurredAt: Date;
    failureFingerprint: string | null;
    audit: Prisma.JsonValue | null;
  }>;
};

type DeadlineBatchIncidentSnapshot = {
  id: string;
  createdAt: Date;
  incidentId: string;
  courseId: string;
  cycle: number;
  result: CourseSupportBatchIncidentResult;
  proofSnapshot: Prisma.JsonValue | null;
  updatedAt: Date;
  verificationRequests: Array<{
    id: string;
    batchIncidentId: string;
    releaseSha: string;
    runtimeVersion: string | null;
    status: CourseSupportVerificationStatus;
    revision: number;
    attemptCount: number;
    startedAt: Date | null;
    providerSnapshotAt: Date;
    discoveryAttemptedAt: Date | null;
    discoveryVerifiedAt: Date | null;
    outcome: ProbeOutcome | null;
    failureClass: CourseSupportFailureClass | null;
    evidence: Prisma.JsonValue | null;
    lastError: string | null;
    providerSnapshotFingerprint: string;
    nextAttemptAt: Date | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }>;
  incident: DeadlineIncidentSnapshot;
  course: {
    id: string;
    name: string;
    bookingAccessMode: string | null;
    automationReason: AutomationReason;
    timeZone?: string | null;
    website?: string | null;
    detectedBookingUrl?: string | null;
    detectedPlatform?: DetectedPlatform;
    providerFamilyKey?: string | null;
    bookingMethod?: BookingMethod;
    bookingWindowDaysAhead?: number | null;
    bookingReleaseTimeLocal?: string | null;
    bookingWindowSource?: string | null;
    bookingWindowConfidence?: number | null;
    bookingWindowEvidenceUrl?: string | null;
    automationEligibility?: AutomationEligibility;
    monitoringMode?: CourseMonitoringMode;
    isPublic?: boolean | null;
    intelligenceVerifiedAt?: Date | null;
    intelligenceReviewAt?: Date | null;
    intelligenceConfidence?: number | null;
    bookingMetadata?: Prisma.JsonValue | null;
    layoutHoleCounts?: number[];
    layoutHolesVerifiedAt?: Date | null;
    monitoringStatus: DeadlineMonitoringStatusSnapshot | null;
    probes: Array<{
      outcome: ProbeOutcome;
      observedAt: Date;
      runtimeVersion: string | null;
    }>;
  };
};

type DeadlineBatchSnapshot = {
  id: string;
  providerFamilyKey: string;
  failureFingerprint: string;
  baseSha: string;
  releaseSha: string | null;
  status: CourseSupportBatchStatus;
  leaseExpiresAt: Date;
  heartbeatAt: Date;
  completedAt: Date | null;
  deployedAt: Date | null;
  recheckDispatchKey: string | null;
  recheckDispatchStartedAt: Date | null;
  recheckDispatchedAt: Date | null;
  revision: number;
  ownerAutomationRunId: string | null;
  ownerThreadId: string | null;
  ownerAutomationRun: {
    id: string;
    kind: AutomationRunKind;
    status: AutomationRunStatus;
    completedAt: Date | null;
    outcome: string | null;
    notes: string | null;
  } | null;
  summary: Prisma.JsonValue | null;
  activeIncidents: Array<{ id: string }>;
  incidents: DeadlineBatchIncidentSnapshot[];
};

export type MonitoringFailureDecision = {
  confirmed: boolean;
  independentPathCount: number;
  samePathCount: number;
  state: "DEGRADED_RETRYING" | "AUTO_INVESTIGATING";
};

export function decideMonitoringFailureState(
  previousFailures: FailureObservation[],
  current: Required<FailureObservation>,
): MonitoringFailureDecision {
  const currentFingerprint = normalizeCourseSupportFailureFingerprint(
    current.failureFingerprint ?? "",
  );
  const observations = [
    ...previousFailures.filter(
      (observation) =>
        observation.failureFingerprint !== null &&
        normalizeCourseSupportFailureFingerprint(
          observation.failureFingerprint,
        ) === currentFingerprint,
    ),
    { ...current, failureFingerprint: currentFingerprint },
  ];
  const independentPathCount = new Set(
    observations.map((observation) => observation.readPath).filter(Boolean),
  ).size;
  const samePathCount = observations.filter(
    (observation) => observation.readPath === current.readPath,
  ).length;
  const confirmed = independentPathCount >= 2 || samePathCount >= 2;
  return {
    confirmed,
    independentPathCount,
    samePathCount,
    state: confirmed ? "AUTO_INVESTIGATING" : "DEGRADED_RETRYING",
  };
}

export function getCourseMonitoringEscalationDeadline(
  episodeStartedAt: Date,
  activeRealSearchCount: number,
) {
  const escalationMs =
    activeRealSearchCount > 0
      ? ACTIVE_DEMAND_ESCALATION_MS - CUSTOMER_ENDPOINT_DELIVERY_HEADROOM_MS
      : INACTIVE_INVESTIGATION_MS;
  return new Date(episodeStartedAt.getTime() + escalationMs);
}

export function getDeferredFailureHandoffEscalationDeadline(
  dueAt: Date,
  activeRealSearchCount: number,
) {
  const ordinaryDeadline = getCourseMonitoringEscalationDeadline(
    dueAt,
    activeRealSearchCount,
  );
  const confirmationSafeDeadline = new Date(
    dueAt.getTime() +
      COURSE_SUPPORT_VERIFICATION_REQUEST_HORIZON_MS +
      COURSE_SUPPORT_VERIFICATION_ENDPOINT_DELIVERY_MARGIN_MS +
      CUSTOMER_ENDPOINT_DELIVERY_HEADROOM_MS,
  );
  return ordinaryDeadline.getTime() >= confirmationSafeDeadline.getTime()
    ? ordinaryDeadline
    : confirmationSafeDeadline;
}

export function getFirstFailureRetryAt(
  observedAt: Date,
  episodeStartedAt: Date = observedAt,
) {
  const requestedAnchor = episodeStartedAt.getTime();
  const observedTime = observedAt.getTime();
  const anchor =
    Number.isFinite(requestedAnchor) && requestedAnchor <= observedTime
      ? requestedAnchor
      : observedTime;
  return new Date(anchor + FIRST_FAILURE_RETRY_MS);
}

export function getHumanReviewRetryAt(
  now: Date,
  activeRealSearchCount: number,
) {
  const retryMs =
    activeRealSearchCount > 0 ? ACTIVE_HUMAN_RETRY_MS : INACTIVE_HUMAN_RETRY_MS;
  return new Date(now.getTime() + retryMs);
}

export function getHumanReviewReminderAt(
  now: Date,
  activeRealSearchCount: number,
) {
  return new Date(
    now.getTime() +
      (activeRealSearchCount > 0 ? ACTIVE_REMINDER_MS : INACTIVE_REMINDER_MS),
  );
}

export async function recordCourseMonitoringFailure(input: {
  courseId: string;
  outcome: Extract<
    ProbeOutcome,
    "FETCH_FAILED" | "NEEDS_ADAPTER" | "BLOCKED_AUTH" | "BLOCKED_TOOLING"
  >;
  failureFingerprint: string;
  failureClass?: CourseSupportFailureClass;
  providerFamilyKey?: string;
  readPath: string;
  message?: string;
  source?: CourseMonitoringEventSource;
  activeRealSearchCount: number;
  now?: Date;
  failureObservedAt: Date;
  providerObservedAt?: Date;
  episodeStartedAt?: Date;
  runtimeVersion?: string | null;
  materialEvidenceChanged?: boolean;
  onBeforeSourceWrite?: (
    transaction: Prisma.TransactionClient,
  ) => Promise<void>;
  onSourceAccepted?: (transaction: Prisma.TransactionClient) => Promise<void>;
}) {
  const now = input.now ?? new Date();
  const failureObservedAt = input.failureObservedAt;
  if (
    !(failureObservedAt instanceof Date) ||
    !Number.isFinite(failureObservedAt.getTime()) ||
    failureObservedAt > now
  ) {
    throw new Error(
      "Monitoring failure requires a valid causal observation time",
    );
  }
  const providerObservedAt = input.providerObservedAt ?? null;
  if (
    providerObservedAt !== null &&
    (!(providerObservedAt instanceof Date) ||
      !Number.isFinite(providerObservedAt.getTime()) ||
      providerObservedAt > now ||
      providerObservedAt.getTime() !== failureObservedAt.getTime())
  ) {
    throw new Error(
      "Monitoring failure provider proof must match its causal observation time",
    );
  }
  const safeMessage = sanitizeMonitoringMessage(input.message);
  const readPath = normalizeReadPath(input.readPath);
  const failureFingerprint = normalizeCourseSupportFailureFingerprint(
    input.failureFingerprint,
  );
  const source = input.source ?? "SEARCH_WORKFLOW";
  if (!hasMonitoringModels(prisma)) {
    const decision = decideMonitoringFailureState([], {
      readPath,
      failureFingerprint,
    });
    return {
      status: null,
      confirmed: decision.confirmed,
      retainedHumanFinal: false,
      sourceEvidenceAccepted: null,
      independentPathCount: decision.independentPathCount,
      samePathCount: decision.samePathCount,
      nextAttemptAt: getFirstFailureRetryAt(now, input.episodeStartedAt),
    };
  }

  return runSerializedCourseMonitoringWrite(
    input.courseId,
    async (transaction) => {
      await input.onBeforeSourceWrite?.(transaction);
      const current = await ensureMonitoringStatus(
        transaction,
        input.courseId,
        now,
      );
      const incident = await transaction.courseSupportIncident.findUnique({
        where: { courseId: input.courseId },
        select: {
          id: true,
          cycle: true,
          status: true,
          resolution: true,
          failureFingerprint: true,
          humanReviewReason: true,
          escalatedAt: true,
          escalationDeadlineAt: true,
          activeBatchId: true,
          nextAttemptAt: true,
          revision: true,
          activeRealSearchCount: true,
          lastSeenAt: true,
        },
      });
      const currentFailureIdentityAudit = {
        cycle: incident?.cycle ?? null,
        failureClass: input.failureClass ?? null,
        providerFamilyKey: input.providerFamilyKey ?? null,
      };
      const newerMonitoringFenceAt = [
        current.lastSuccessfulAt,
        current.lastFailureAt,
        incident?.status === "RESOLVED" &&
        incident.resolution === "MONITORING_RESTORED"
          ? incident.lastSeenAt
          : null,
      ].reduce<Date | null>((latest, value) => {
        if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
          return latest;
        }
        return !latest || value > latest ? value : latest;
      }, null);
      if (
        newerMonitoringFenceAt &&
        failureObservedAt <= newerMonitoringFenceAt
      ) {
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident?.id ?? null,
          eventType: "AUTOMATION_ATTEMPTED",
          source,
          fromState: current.state,
          toState: current.state,
          outcome: input.outcome,
          failureFingerprint,
          readPath,
          message:
            "An older monitoring failure was retained as audit evidence without superseding newer monitoring evidence.",
          runtimeVersion: input.runtimeVersion,
          occurredAt: now,
          audit: {
            ...currentFailureIdentityAudit,
            ignoredForMonitoringState: true,
            failureObservedAt: failureObservedAt.toISOString(),
            ...(providerObservedAt
              ? { providerObservedAt: providerObservedAt.toISOString() }
              : {}),
            consumedAt: now.toISOString(),
            newerMonitoringFenceAt: newerMonitoringFenceAt.toISOString(),
            customerDataIncluded: false,
          },
        });
        return {
          status: current,
          confirmed: false,
          retainedHumanFinal: false,
          sourceEvidenceAccepted: false as const,
          independentPathCount: 0,
          samePathCount: 0,
          nextAttemptAt: current.nextAutomaticAttemptAt,
        };
      }

      const incidentFactualFinalState =
        incident?.status === "RESOLVED" &&
        incident.resolution === "DIRECT_BOOKING_CLASSIFIED"
          ? ("FINAL_MANUAL" as const)
          : incident?.status === "RESOLVED" &&
              incident.resolution === "IDENTITY_CLASSIFIED"
            ? ("FINAL_IDENTITY" as const)
            : null;
      const currentFactualFinalState =
        current.state === "FINAL_MANUAL" || current.state === "FINAL_IDENTITY"
          ? current.state
          : null;
      const retainedTechnicalFinalState =
        incident?.status === "RESOLVED" &&
        incident.resolution &&
        incident.resolution !== "MONITORING_RESTORED" &&
        !incidentFactualFinalState &&
        !input.materialEvidenceChanged &&
        [
          "FINAL_MANUAL",
          "FINAL_TECHNICAL",
          "FINAL_IDENTITY",
          "REVALIDATING_FINAL",
        ].includes(current.state)
          ? ("FINAL_TECHNICAL" as const)
          : null;
      const retainedFinalState =
        incidentFactualFinalState ??
        currentFactualFinalState ??
        retainedTechnicalFinalState;
      if (retainedFinalState) {
        const status = await transaction.courseMonitoringStatus.update({
          where: {
            courseId: input.courseId,
            revision: current.revision,
          },
          data: {
            state: retainedFinalState,
            lastFailureAt: failureObservedAt,
            consecutiveFailures: { increment: 1 },
            failureFingerprint,
            nextAutomaticAttemptAt: null,
            revalidationRequestedAt: null,
            stateChangedAt: now,
            revision: { increment: 1 },
          },
        });
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident?.id,
          eventType: "CHECK_FAILED",
          source,
          fromState: current.state,
          toState: status.state,
          outcome: input.outcome,
          failureFingerprint,
          readPath,
          message:
            safeMessage ??
            "The existing final monitoring decision was reconfirmed.",
          runtimeVersion: input.runtimeVersion,
          occurredAt: failureObservedAt,
          audit: {
            ...currentFailureIdentityAudit,
            retainedFinalDecision: true,
            resolution: incident?.resolution ?? null,
            customerDataIncluded: false,
          },
        });
        await input.onSourceAccepted?.(transaction);
        return {
          status,
          confirmed: true,
          retainedHumanFinal: true,
          sourceEvidenceAccepted: true as const,
          independentPathCount: 1,
          samePathCount: 1,
          nextAttemptAt: null,
        };
      }

      if (
        current.state === "ENGINEERING_VERIFICATION_NEEDED" &&
        !input.materialEvidenceChanged
      ) {
        const potentiallyParkedUntilMaterialChange =
          incident?.status === "NEEDS_HUMAN" &&
          Boolean(incident.humanReviewReason) &&
          incident.activeBatchId === null &&
          incident.nextAttemptAt === null &&
          courseSupportFailureFingerprintsMatch(
            incident.failureFingerprint,
            failureFingerprint,
          ) &&
          current.failureFingerprint !== null &&
          courseSupportFailureFingerprintsMatch(
            current.failureFingerprint,
            failureFingerprint,
          ) &&
          current.nextAutomaticAttemptAt === null &&
          current.revalidationRequestedAt === null;
        const parkedEvent = potentiallyParkedUntilMaterialChange
          ? await transaction.courseMonitoringEvent.findFirst({
              where: {
                incidentId: incident.id,
                eventType: "HUMAN_REVIEW_REQUESTED",
              },
              orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
              select: {
                incidentId: true,
                eventType: true,
                occurredAt: true,
                audit: true,
              },
            })
          : null;
        const parkedUntilMaterialChange =
          potentiallyParkedUntilMaterialChange &&
          hasDurableWaitForMaterialChangeProof({
            incidentId: incident.id,
            incidentCycle: incident.cycle,
            incidentStatus: incident.status,
            humanReviewReason: incident.humanReviewReason,
            incidentEscalatedAt: incident.escalatedAt,
            escalationDeadlineAt: incident.escalationDeadlineAt,
            monitoringState: current.state,
            endpointEvents: parkedEvent ? [parkedEvent] : [],
          });
        const retryAt = getHumanReviewRetryAt(
          now,
          incident?.activeRealSearchCount ?? input.activeRealSearchCount,
        );
        const nextAttemptAt = parkedUntilMaterialChange ? null : retryAt;
        const status = await transaction.courseMonitoringStatus.update({
          where: {
            courseId: input.courseId,
            revision: current.revision,
          },
          data: {
            lastFailureAt: failureObservedAt,
            consecutiveFailures:
              current.failureFingerprint !== null &&
              courseSupportFailureFingerprintsMatch(
                current.failureFingerprint,
                failureFingerprint,
              )
                ? { increment: 1 }
                : 1,
            failureFingerprint,
            nextAutomaticAttemptAt: nextAttemptAt,
            revision: { increment: 1 },
          },
        });
        if (incident?.status === "NEEDS_HUMAN") {
          await transaction.courseSupportIncident.updateMany({
            where: {
              id: incident.id,
              revision: incident.revision,
              status: "NEEDS_HUMAN",
            },
            data: {
              nextAttemptAt,
              lastSeenAt: failureObservedAt,
              revision: { increment: 1 },
            },
          });
        }
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident?.id,
          eventType: "CHECK_FAILED",
          source,
          fromState: current.state,
          toState: current.state,
          outcome: input.outcome,
          failureFingerprint,
          readPath,
          message:
            safeMessage ??
            "A safe recheck reconfirmed the limitation while human review remains open.",
          runtimeVersion: input.runtimeVersion,
          occurredAt: failureObservedAt,
          audit: {
            ...currentFailureIdentityAudit,
            retainedHumanReview: true,
            parkedUntilMaterialChange,
            activeDemand: input.activeRealSearchCount > 0,
            customerDataIncluded: false,
          },
        });
        await input.onSourceAccepted?.(transaction);
        return {
          status,
          confirmed: true,
          retainedHumanFinal: false,
          sourceEvidenceAccepted: true as const,
          independentPathCount: 1,
          samePathCount: Math.max(status.consecutiveFailures, 1),
          nextAttemptAt,
        };
      }

      const recentFailures = await transaction.courseMonitoringEvent.findMany({
        where: {
          courseId: input.courseId,
          eventType: "CHECK_FAILED",
          occurredAt: {
            gte: new Date(
              failureObservedAt.getTime() - FAILURE_CONFIRMATION_WINDOW_MS,
            ),
            lte: failureObservedAt,
          },
        },
        orderBy: { occurredAt: "desc" },
        select: {
          readPath: true,
          failureFingerprint: true,
        },
      });
      const decision = decideMonitoringFailureState(recentFailures, {
        readPath,
        failureFingerprint,
      });
      const continuingFailureEpisode =
        !input.materialEvidenceChanged &&
        current.failureFingerprint !== null &&
        courseSupportFailureFingerprintsMatch(
          current.failureFingerprint,
          failureFingerprint,
        );
      const firstDegradedAt = continuingFailureEpisode
        ? (current.firstDegradedAt ?? failureObservedAt)
        : failureObservedAt;
      const nextAttemptAt = decision.confirmed
        ? now
        : getFirstFailureRetryAt(now, input.episodeStartedAt);
      const stateChanged = current.state !== decision.state;
      const status = await transaction.courseMonitoringStatus.update({
        where: {
          courseId: input.courseId,
          revision: current.revision,
        },
        data: {
          state: decision.state,
          lastFailureAt: failureObservedAt,
          consecutiveFailures:
            current.failureFingerprint !== null &&
            courseSupportFailureFingerprintsMatch(
              current.failureFingerprint,
              failureFingerprint,
            )
              ? { increment: 1 }
              : 1,
          failureFingerprint,
          firstDegradedAt,
          nextAutomaticAttemptAt: nextAttemptAt,
          revalidationRequestedAt: null,
          ...(stateChanged ? { stateChangedAt: now } : {}),
          revision: { increment: 1 },
        },
      });

      await appendMonitoringEvent(transaction, {
        courseId: input.courseId,
        incidentId: incident?.id,
        eventType: "CHECK_FAILED",
        source,
        fromState: current.state,
        toState: status.state,
        outcome: input.outcome,
        failureFingerprint,
        readPath,
        message: safeMessage,
        runtimeVersion: input.runtimeVersion,
        occurredAt: failureObservedAt,
        audit: {
          ...currentFailureIdentityAudit,
          confirmationWindowMinutes: 15,
          independentPathCount: decision.independentPathCount,
          samePathCount: decision.samePathCount,
          confirmed: decision.confirmed,
          customerDataIncluded: false,
        },
      });
      if (stateChanged) {
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident?.id,
          eventType: "STATE_CHANGED",
          source,
          fromState: current.state,
          toState: status.state,
          failureFingerprint,
          message: decision.confirmed
            ? "Repeated independent evidence confirmed an automated investigation."
            : "A failure was recorded and a fresh public retry was scheduled.",
          occurredAt: failureObservedAt,
        });
      }

      await input.onSourceAccepted?.(transaction);

      return {
        status,
        confirmed: decision.confirmed,
        retainedHumanFinal: false,
        sourceEvidenceAccepted: true as const,
        independentPathCount: decision.independentPathCount,
        samePathCount: decision.samePathCount,
        nextAttemptAt,
      };
    },
  );
}

export async function recordCourseMonitoringSuccess(input: {
  courseId: string;
  // A scheduled no-send repair may require an independent prior result.
  // Retain each accepted source for the normal commit and replay fences.
  confirmIndependentRead?: (tx:Prisma.TransactionClient, lastSuccessfulAt:Date|null)=>Promise<boolean>;
  alertDate?: string;
  outcome: Extract<ProbeOutcome, "MATCH_FOUND" | "NO_MATCH">;
  source?: CourseMonitoringEventSource;
  message?: string;
  now?: Date;
  providerObservedAt: Date;
  runtimeVersion?: string | null;
  localReaderSource?: {
    jobId: string;
    searchId: string;
    scheduleVersion: number;
    resultStatus: "AVAILABLE" | "NO_AVAILABILITY";
  };
  onBeforeSourceWrite?: (
    transaction: Prisma.TransactionClient,
  ) => Promise<void>;
  onSourceAccepted?: (transaction: Prisma.TransactionClient) => Promise<void>;
}) {
  const now = input.now ?? new Date();
  const providerObservedAt = input.providerObservedAt;
  if (
    !(providerObservedAt instanceof Date) ||
    !Number.isFinite(providerObservedAt.getTime()) ||
    providerObservedAt > now
  ) {
    throw new Error(
      "Monitoring success requires a valid provider observation time",
    );
  }
  const source = input.source ?? "SEARCH_WORKFLOW";
  if (
    input.localReaderSource &&
    (source !== "SEARCH_WORKFLOW" ||
      !input.localReaderSource.jobId.trim() ||
      !input.localReaderSource.searchId.trim() ||
      !Number.isSafeInteger(input.localReaderSource.scheduleVersion) ||
      input.localReaderSource.scheduleVersion < 0)
  ) {
    throw new Error(
      "Monitoring success local-reader evidence requires an exact search source",
    );
  }
  if (!hasMonitoringModels(prisma)) {
    return null;
  }
  return runSerializedCourseMonitoringWrite(
    input.courseId,
    async (transaction) => {
      await input.onBeforeSourceWrite?.(transaction);
      const current = await ensureMonitoringStatus(
        transaction,
        input.courseId,
        now,
      );
      const recovered = current.state !== "HEALTHY";
      const incident = await transaction.courseSupportIncident.findUnique({
        where: { courseId: input.courseId },
        select: {
          id: true,
          cycle: true,
          confirmedAt: true,
          lastSeenAt: true,
          status: true,
          resolution: true,
          decisionAt: true,
          activeBatchId: true,
          revision: true,
        },
      });
      const recoveryFenceAt = [
        current.lastSuccessfulAt,
        current.lastFailureAt,
        incident?.confirmedAt,
        incident?.lastSeenAt,
      ].reduce<Date | null>((latest, value) => {
        if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
          return latest;
        }
        return !latest || value > latest ? value : latest;
      }, null);
      if (recoveryFenceAt && providerObservedAt <= recoveryFenceAt) {
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident?.id ?? null,
          eventType: "CHECK_SUCCEEDED",
          source,
          fromState: current.state,
          toState: current.state,
          outcome: input.outcome,
          message:
            "A successful observation was retained but was too old to supersede the current failure.",
          runtimeVersion: input.runtimeVersion,
          occurredAt: providerObservedAt,
          audit: {
            ignoredForRecovery: true,
            providerObservedAt: providerObservedAt.toISOString(),
            recoveryFenceAt: recoveryFenceAt.toISOString(),
            customerDataIncluded: false,
          },
        });
        return { ...current, sourceEvidenceAccepted: false as const };
      }
      const retainedFactualFinalState =
        current.state === "FINAL_MANUAL"
          ? ("FINAL_MANUAL" as const)
          : current.state === "FINAL_IDENTITY"
            ? ("FINAL_IDENTITY" as const)
            : incident?.status === "RESOLVED" &&
                incident.resolution === "DIRECT_BOOKING_CLASSIFIED"
              ? ("FINAL_MANUAL" as const)
              : incident?.status === "RESOLVED" &&
                  incident.resolution === "IDENTITY_CLASSIFIED"
                ? ("FINAL_IDENTITY" as const)
                : null;
      if (retainedFactualFinalState) {
        const status = await transaction.courseMonitoringStatus.update({
          where: {
            courseId: input.courseId,
            revision: current.revision,
          },
          data: {
            state: retainedFactualFinalState,
            nextAutomaticAttemptAt: null,
            revalidationRequestedAt: null,
            ...(current.state !== retainedFactualFinalState
              ? { stateChangedAt: now }
              : {}),
            revision: { increment: 1 },
          },
        });
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident?.id ?? null,
          eventType: "CHECK_SUCCEEDED",
          source,
          fromState: current.state,
          toState: retainedFactualFinalState,
          outcome: input.outcome,
          message:
            "A successful observation was recorded without overriding the authoritative factual final.",
          runtimeVersion: input.runtimeVersion,
          occurredAt: providerObservedAt,
        });
        await input.onSourceAccepted?.(transaction);
        return { ...status, sourceEvidenceAccepted: true as const };
      }
      if(input.confirmIndependentRead && input.localReaderSource && current.state==="AUTO_INVESTIGATING" &&
          incident?.status==="AUTO_INVESTIGATING" && !incident.activeBatchId &&
          !await input.confirmIndependentRead(transaction,current.lastSuccessfulAt)) {
        const pending=await transaction.courseMonitoringStatus.update({
          where:{courseId:input.courseId,revision:current.revision},
          data:{lastSuccessfulAt:providerObservedAt,revision:{increment:1}},
        });
        await appendMonitoringEvent(transaction,{
          courseId:input.courseId,incidentId:incident.id,eventType:"CHECK_SUCCEEDED",source,
          fromState:current.state,toState:current.state,outcome:input.outcome,
          message:"The reader completed a check. Independent confirmation is still pending.",
          runtimeVersion:input.runtimeVersion,occurredAt:providerObservedAt,
          audit:{localReaderCanonicalSource:{...input.localReaderSource,providerObservedAt:providerObservedAt.toISOString()},
            awaitingIndependentRead:true,customerDataIncluded:false},
        });
        await input.onSourceAccepted?.(transaction);
        return {...pending,sourceEvidenceAccepted:true as const};
      }
      let status = await transaction.courseMonitoringStatus.update({
        where: {
          courseId: input.courseId,
          revision: current.revision,
        },
        data: {
          state: "HEALTHY",
          lastSuccessfulAt: providerObservedAt,
          ...(input.alertDate ? {
            successfulAlertDates: recordDateConfirmation(current, input.alertDate, providerObservedAt),
          } : {}),
          consecutiveFailures: 0,
          failureFingerprint: null,
          firstDegradedAt: null,
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
          ...(recovered ? { stateChangedAt: now } : {}),
          revision: { increment: 1 },
        },
      });
      if (
        incident &&
        (incident.status === "AUTO_INVESTIGATING" ||
          incident.status === "NEEDS_HUMAN" ||
          (current.state === "REVALIDATING_FINAL" &&
            incident.status === "RESOLVED" &&
            incident.resolution !== null &&
            REVALIDATABLE_FINAL_RESOLUTIONS.has(incident.resolution))) &&
        !incident.activeBatchId
      ) {
        const resolutionData = {
          status: "RESOLVED" as const,
          resolvedAt: now,
          resolution: "MONITORING_RESTORED" as const,
          resolutionMessage:
            "Fresh public signed-out monitoring succeeded and restored the course.",
          nextAction: null,
          nextAttemptAt: null,
          nextReminderAt: null,
          lastSeenAt: providerObservedAt,
          revision: { increment: 1 },
        };
        const resolved = await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            status: incident.status,
            ...(incident.status === "RESOLVED"
              ? { resolution: incident.resolution }
              : {}),
            activeBatchId: null,
            revision: incident.revision,
          },
          data: resolutionData,
        });
        if (resolved.count === 0) {
          const latestIncident =
            await transaction.courseSupportIncident.findUnique({
              where: { courseId: input.courseId },
              select: {
                id: true,
                status: true,
                resolution: true,
                activeBatchId: true,
                revision: true,
              },
            });
          const racedFactualFinalState =
            latestIncident?.status === "RESOLVED" &&
            latestIncident.resolution === "DIRECT_BOOKING_CLASSIFIED"
              ? ("FINAL_MANUAL" as const)
              : latestIncident?.status === "RESOLVED" &&
                  latestIncident.resolution === "IDENTITY_CLASSIFIED"
                ? ("FINAL_IDENTITY" as const)
                : null;
          if (racedFactualFinalState && !latestIncident?.activeBatchId) {
            status = await transaction.courseMonitoringStatus.update({
              where: {
                courseId: input.courseId,
                revision: status.revision,
              },
              data: {
                state: racedFactualFinalState,
                nextAutomaticAttemptAt: null,
                revalidationRequestedAt: null,
                stateChangedAt: now,
                revision: { increment: 1 },
              },
            });
            await appendMonitoringEvent(transaction, {
              courseId: input.courseId,
              incidentId: latestIncident?.id ?? null,
              eventType: "CHECK_SUCCEEDED",
              source,
              fromState: current.state,
              toState: racedFactualFinalState,
              outcome: input.outcome,
              message:
                "A successful observation lost a concurrent race to an authoritative factual final.",
              runtimeVersion: input.runtimeVersion,
              occurredAt: providerObservedAt,
            });
            await input.onSourceAccepted?.(transaction);
            return { ...status, sourceEvidenceAccepted: true as const };
          }
          if (
            latestIncident &&
            (latestIncident.status !== "RESOLVED" ||
              (current.state === "REVALIDATING_FINAL" &&
                latestIncident.resolution !== null &&
                REVALIDATABLE_FINAL_RESOLUTIONS.has(
                  latestIncident.resolution,
                ))) &&
            !latestIncident.activeBatchId
          ) {
            const retried = await transaction.courseSupportIncident.updateMany({
              where: {
                id: latestIncident.id,
                status: latestIncident.status,
                ...(latestIncident.status === "RESOLVED"
                  ? { resolution: latestIncident.resolution }
                  : {}),
                activeBatchId: null,
                revision: latestIncident.revision,
              },
              data: resolutionData,
            });
            if (retried.count !== 1) {
              throw new Error(
                "Course monitoring incident write conflict while reconciling success.",
              );
            }
          }
        }
      }
      await appendMonitoringEvent(transaction, {
        courseId: input.courseId,
        incidentId: incident?.id,
        eventType: "CHECK_SUCCEEDED",
        source,
        fromState: current.state,
        toState: "HEALTHY",
        outcome: input.outcome,
        message: sanitizeMonitoringMessage(input.message),
        runtimeVersion: input.runtimeVersion,
        occurredAt: providerObservedAt,
        ...(input.localReaderSource
          ? {
              audit: {
                localReaderCanonicalSource: {
                  jobId: input.localReaderSource.jobId,
                  searchId: input.localReaderSource.searchId,
                  scheduleVersion: input.localReaderSource.scheduleVersion,
                  resultStatus: input.localReaderSource.resultStatus,
                  providerObservedAt: providerObservedAt.toISOString(),
                },
                customerDataIncluded: false,
              },
            }
          : {}),
      });
      if (recovered) {
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident?.id,
          eventType: "RECOVERED",
          source,
          fromState: current.state,
          toState: "HEALTHY",
          outcome: input.outcome,
          message:
            "Fresh public signed-out monitoring succeeded and restored the course.",
          runtimeVersion: input.runtimeVersion,
          deploymentSha: getAutomaticDeploymentSha(
            source,
            input.runtimeVersion,
          ),
          occurredAt: providerObservedAt,
          audit: {
            ...(incident ? { cycle: incident.cycle } : {}),
            confirmedAt: incident?.confirmedAt?.toISOString() ?? null,
            automatedFinal: true,
            customerDataIncluded: false,
          },
        });
        if (source !== "SEARCH_WORKFLOW") {
          await queueActiveRealSearchesForCourse(
            transaction,
            input.courseId,
            now,
          );
        }
      }
      await input.onSourceAccepted?.(transaction);
      return { ...status, sourceEvidenceAccepted: true as const };
    },
  );
}

export type CourseMonitoringFinalClassificationEvidence =
  | {
      kind: "PLAYBOOK_FACTUAL_FINAL";
      cycle: number;
      observedAt: Date;
    }
  | {
      kind: "COURSE_INTELLIGENCE";
      observedAt: Date;
    };

export type CourseMonitoringFinalClassificationCourseIntelligenceUpdate = {
  isPublic?: boolean;
  bookingMethod?: BookingMethod;
  automationEligibility?: AutomationEligibility;
  automationReason?: AutomationReason;
  policyNotes?: string | null;
  intelligenceVerifiedAt: Date;
  intelligenceReviewAt?: Date | null;
  intelligenceConfidence?: number | null;
};

const FINAL_CLASSIFICATION_PROVIDER_OBSERVATION_KEY_PREFIX =
  "__COURSE_PROVIDER_OBSERVATION__:";
const FINAL_CLASSIFICATION_PROVIDER_OBSERVATION_SLOT = 0;

// Provider-execution-marker imports this module's course-lock primitive. Keep
// the small persisted key projection here so final classification can inspect
// that source without introducing a module cycle.

type FinalClassificationProviderSourceSnapshot = {
  providerObservation: {
    providerFamilyKey: string;
    observationStartedAt: Date;
  } | null;
  localReaderObservations: Array<{
    id: string;
    providerObservedAt: Date;
    completedAt: Date;
    resultExpiresAt: Date;
  }>;
};

function getFinalClassificationProviderObservationKey(courseId: string) {
  return `${FINAL_CLASSIFICATION_PROVIDER_OBSERVATION_KEY_PREFIX}${createHash(
    "sha256",
  )
    .update(courseId)
    .digest("hex")}`;
}

async function getFinalClassificationProviderSourceSnapshot(
  transaction: Prisma.TransactionClient,
  courseId: string,
): Promise<FinalClassificationProviderSourceSnapshot> {
  const providerFamilyKey =
    getFinalClassificationProviderObservationKey(courseId);
  const [providerObservation, localReaderJobs] = await Promise.all([
    transaction.providerRequestLease.findUnique({
      where: {
        providerFamilyKey_slot: {
          providerFamilyKey,
          slot: FINAL_CLASSIFICATION_PROVIDER_OBSERVATION_SLOT,
        },
      },
      select: { updatedAt: true },
    }),
    transaction.localReaderJob.findMany({
      where: {
        courseId,
        status: "COMPLETED",
        claimedAt: { not: null },
        completedAt: { not: null },
        resultExpiresAt: { not: null },
      },
      orderBy: [{ claimedAt: "desc" }, { completedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        result: true,
        claimedAt: true,
        completedAt: true,
        resultExpiresAt: true,
      },
    }),
  ]);
  if (
    providerObservation &&
    (!(providerObservation.updatedAt instanceof Date) ||
      !Number.isFinite(providerObservation.updatedAt.getTime()))
  ) {
    throw new Error("The provider observation source time is invalid.");
  }
  const localReaderObservations = localReaderJobs.flatMap((job) => {
    const parsedResult = localReaderResultSchema.safeParse(job.result);
    if (
      !parsedResult.success ||
      parsedResult.data.evidenceAnchor !== "SERVER_CLAIM" ||
      !(job.claimedAt instanceof Date) ||
      !Number.isFinite(job.claimedAt.getTime()) ||
      !(job.completedAt instanceof Date) ||
      !Number.isFinite(job.completedAt.getTime()) ||
      !(job.resultExpiresAt instanceof Date) ||
      !Number.isFinite(job.resultExpiresAt.getTime()) ||
      job.claimedAt > job.completedAt ||
      job.resultExpiresAt <= job.completedAt ||
      Date.parse(parsedResult.data.observedAt) !== job.claimedAt.getTime()
    ) {
      return [];
    }
    return [
      {
        id: job.id,
        providerObservedAt: job.claimedAt,
        completedAt: job.completedAt,
        resultExpiresAt: job.resultExpiresAt,
      },
    ];
  });
  return {
    providerObservation: providerObservation
      ? {
          providerFamilyKey,
          observationStartedAt: providerObservation.updatedAt,
        }
      : null,
    localReaderObservations,
  };
}

function hasNewerOrEqualFinalClassificationProviderSource(
  snapshot: FinalClassificationProviderSourceSnapshot,
  evidenceObservedAt: Date,
) {
  return Boolean(
    (snapshot.providerObservation &&
      snapshot.providerObservation.observationStartedAt >=
        evidenceObservedAt) ||
    snapshot.localReaderObservations.some(
      (observation) => observation.providerObservedAt >= evidenceObservedAt,
    ),
  );
}

async function supersedeOlderFinalClassificationProviderSources(
  transaction: Prisma.TransactionClient,
  snapshot: FinalClassificationProviderSourceSnapshot,
  evidenceObservedAt: Date,
) {
  if (
    snapshot.providerObservation &&
    snapshot.providerObservation.observationStartedAt < evidenceObservedAt
  ) {
    const deleted = await transaction.providerRequestLease.deleteMany({
      where: {
        providerFamilyKey: snapshot.providerObservation.providerFamilyKey,
        slot: FINAL_CLASSIFICATION_PROVIDER_OBSERVATION_SLOT,
        updatedAt: snapshot.providerObservation.observationStartedAt,
      },
    });
    if (deleted.count !== 1) {
      throw new Error(
        "The provider observation changed while applying a factual final classification.",
      );
    }
  }
  for (const observation of snapshot.localReaderObservations) {
    if (observation.providerObservedAt >= evidenceObservedAt) continue;
    const superseded = await transaction.localReaderJob.updateMany({
      where: {
        id: observation.id,
        status: "COMPLETED",
        claimedAt: observation.providerObservedAt,
        completedAt: observation.completedAt,
        resultExpiresAt: observation.resultExpiresAt,
      },
      data: { resultExpiresAt: observation.completedAt },
    });
    if (superseded.count !== 1) {
      throw new Error(
        "The local-reader observation changed while applying a factual final classification.",
      );
    }
  }
}

function finalCourseIntelligenceUpdateMatchesCurrent(
  course: {
    isPublic: boolean | null;
    bookingMethod: BookingMethod;
    automationEligibility: AutomationEligibility;
    automationReason: AutomationReason;
    policyNotes: string | null;
    intelligenceVerifiedAt: Date | null;
    intelligenceReviewAt: Date | null;
    intelligenceConfidence: number | null;
  },
  update: CourseMonitoringFinalClassificationCourseIntelligenceUpdate,
) {
  const datesMatch = (left: Date | null, right: Date | null) =>
    left === right ||
    (left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime());
  return (
    (update.isPublic === undefined || update.isPublic === course.isPublic) &&
    (update.bookingMethod === undefined ||
      update.bookingMethod === course.bookingMethod) &&
    (update.automationEligibility === undefined ||
      update.automationEligibility === course.automationEligibility) &&
    (update.automationReason === undefined ||
      update.automationReason === course.automationReason) &&
    (update.policyNotes === undefined ||
      update.policyNotes === course.policyNotes) &&
    datesMatch(update.intelligenceVerifiedAt, course.intelligenceVerifiedAt) &&
    (update.intelligenceReviewAt === undefined ||
      datesMatch(update.intelligenceReviewAt, course.intelligenceReviewAt)) &&
    (update.intelligenceConfidence === undefined ||
      update.intelligenceConfidence === course.intelligenceConfidence)
  );
}

function getFreshAutomaticFactualFinalProof(input: {
  incident: {
    id: string;
    cycle: number;
    confirmedAt: Date | null;
    lastSeenAt: Date;
    decisionAt: Date | null;
    decisionActorId: string | null;
    decisionNote: string | null;
    decisionEvidenceUrl: string | null;
    decisionIdempotencyKey: string | null;
    attemptLedger: Prisma.JsonValue | null;
  };
  evidence: CourseMonitoringFinalClassificationEvidence;
  disposition: "MANUAL_DIRECT" | "IDENTITY_FINAL";
  source: CourseMonitoringEventSource;
  runtimeVersion: string | null | undefined;
  now: Date;
}) {
  const { incident } = input;
  const runtimeVersion = getAutomationRuntimeVersion();
  if (
    !["SEARCH_WORKFLOW", "RECOVERY_CRON"].includes(input.source) ||
    !/^[a-f0-9]{40}$/u.test(runtimeVersion) ||
    normalizeRuntimeVersion(input.runtimeVersion) !== runtimeVersion ||
    getAutomaticDeploymentSha(input.source, input.runtimeVersion) !== runtimeVersion ||
    incident.decisionAt !== null ||
    incident.decisionActorId !== null ||
    incident.decisionNote !== null ||
    incident.decisionEvidenceUrl !== null ||
    incident.decisionIdempotencyKey !== null ||
    !(incident.confirmedAt instanceof Date) ||
    !Number.isFinite(incident.confirmedAt.getTime()) ||
    (input.evidence.kind === "PLAYBOOK_FACTUAL_FINAL" &&
      input.evidence.cycle !== incident.cycle)
  ) {
    return null;
  }
  const ledger = parseAutomationPlaybookLedger(incident.attemptLedger);
  const assessment = assessAutomationPlaybook(ledger, incident.cycle);
  const event = ledger?.events.find(
    (candidate) =>
      candidate.cycle === incident.cycle &&
      candidate.transition === "FACTUAL_FINAL",
  );
  if (
    !assessment.valid || assessment.cycle !== incident.cycle ||
    assessment.conclusion !== "FACTUAL_FINAL" ||
    assessment.factualDisposition !== input.disposition ||
    ledger?.events.at(-1)?.cycle !== incident.cycle ||
    !event || event.factualDisposition !== input.disposition ||
    event.runtimeVersion !== runtimeVersion ||
    !["OFFICIAL_SOURCE", "RENDERED_PAGE"].includes(event.evidenceKind) ||
    Date.parse(event.observedAt) !== input.evidence.observedAt.getTime() ||
    input.evidence.observedAt < incident.confirmedAt ||
    incident.lastSeenAt > input.evidence.observedAt ||
    input.evidence.observedAt > input.now
  ) {
    return null;
  }
  return {
    runtimeVersion,
    sourceSequence: event.sequence,
    idempotencyKey: `course-factual-terminal:${createHash("sha256")
      .update(JSON.stringify([
        incident.id, incident.cycle, event.sequence, event.observedAt,
        input.disposition, runtimeVersion,
      ]))
      .digest("hex")}`,
  };
}

export async function recordCourseMonitoringFinalClassification(input: {
  courseId: string;
  state: "FINAL_MANUAL" | "FINAL_IDENTITY";
  outcome: "MANUAL_DIRECT" | "IDENTITY_FINAL";
  evidence: CourseMonitoringFinalClassificationEvidence;
  source?: CourseMonitoringEventSource;
  message: string;
  evidenceUrl?: string | null;
  now?: Date;
  runtimeVersion?: string | null;
  courseIntelligenceUpdate?: CourseMonitoringFinalClassificationCourseIntelligenceUpdate;
  onSourceAccepted?: (
    transaction: Prisma.TransactionClient,
    evidenceObservedAt: Date,
  ) => Promise<void>;
}) {
  const now = input.now ?? new Date();
  const source = input.source ?? "SEARCH_WORKFLOW";
  const evidenceObservedAt = input.evidence.observedAt;
  if (
    !(evidenceObservedAt instanceof Date) ||
    !Number.isFinite(evidenceObservedAt.getTime()) ||
    evidenceObservedAt.getTime() > now.getTime() + 60_000
  ) {
    throw new Error(
      "A factual final classification requires a valid non-future evidence source time.",
    );
  }
  if (
    input.courseIntelligenceUpdate &&
    (input.evidence.kind !== "COURSE_INTELLIGENCE" ||
      input.courseIntelligenceUpdate.intelligenceVerifiedAt.getTime() !==
        evidenceObservedAt.getTime())
  ) {
    throw new Error(
      "A factual final course-intelligence update must match its evidence source time.",
    );
  }
  if (!hasMonitoringModels(prisma)) {
    return null;
  }
  return runSerializedCourseMonitoringWrite(
    input.courseId,
    async (transaction) => {
      const current = await ensureMonitoringStatus(
        transaction,
        input.courseId,
        now,
      );
      const [course, incident, providerSources] = await Promise.all([
        transaction.course.findUnique({
          where: { id: input.courseId },
          select: {
            isPublic: true,
            bookingMethod: true,
            automationEligibility: true,
            automationReason: true,
            policyNotes: true,
            intelligenceVerifiedAt: true,
            intelligenceReviewAt: true,
            intelligenceConfidence: true,
          },
        }),
        transaction.courseSupportIncident.findUnique({
          where: { courseId: input.courseId },
          select: {
            id: true,
            cycle: true,
            confirmedAt: true,
            lastSeenAt: true,
            status: true,
            resolution: true,
            decisionAt: true,
            decisionActorId: true,
            decisionNote: true,
            decisionEvidenceUrl: true,
            decisionIdempotencyKey: true,
            activeBatchId: true,
            revision: true,
            attemptLedger: true,
          },
        }),
        getFinalClassificationProviderSourceSnapshot(
          transaction,
          input.courseId,
        ),
      ]);
      const requestedDisposition =
        input.outcome === "IDENTITY_FINAL"
          ? ("IDENTITY_FINAL" as const)
          : ("MANUAL_DIRECT" as const);
      const effectiveCourse =
        course && input.courseIntelligenceUpdate
          ? { ...course, ...input.courseIntelligenceUpdate }
          : course;
      const sourceMatchesCurrentFacts =
        input.evidence.kind === "PLAYBOOK_FACTUAL_FINAL"
          ? (() => {
              if (!incident || incident.cycle !== input.evidence.cycle) {
                return false;
              }
              const factualEvidence = getAutomationPlaybookFactualFinalEvidence(
                incident.attemptLedger,
                incident.cycle,
              );
              return Boolean(
                factualEvidence &&
                factualEvidence.disposition === requestedDisposition &&
                factualEvidence.observedAt.getTime() ===
                  evidenceObservedAt.getTime(),
              );
            })()
          : Boolean(
              effectiveCourse?.intelligenceVerifiedAt &&
              effectiveCourse.intelligenceVerifiedAt.getTime() ===
                evidenceObservedAt.getTime() &&
              evaluateMonitoringGate({ ...effectiveCourse, now })
                .disposition ===
                (input.state === "FINAL_IDENTITY"
                  ? "IDENTITY_FINAL"
                  : "MANUAL_FINAL"),
            );
      const newestMonitoringEvidenceAt = [
        current.lastSuccessfulAt,
        current.lastFailureAt,
      ].reduce<Date | null>((latest, value) => {
        if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
          return latest;
        }
        return !latest || value.getTime() > latest.getTime() ? value : latest;
      }, null);
      const incidentHasNewerEvidence = [
        incident?.confirmedAt,
        incident?.lastSeenAt,
      ].some(
        (value) =>
          value instanceof Date &&
          Number.isFinite(value.getTime()) &&
          value.getTime() > evidenceObservedAt.getTime(),
      );
      const courseHasNewerIntelligence = Boolean(
        input.evidence.kind === "COURSE_INTELLIGENCE" &&
        course?.intelligenceVerifiedAt instanceof Date &&
        Number.isFinite(course.intelligenceVerifiedAt.getTime()) &&
        course.intelligenceVerifiedAt.getTime() > evidenceObservedAt.getTime(),
      );
      const courseHasConflictingEqualIntelligence = Boolean(
        input.evidence.kind === "COURSE_INTELLIGENCE" &&
        input.courseIntelligenceUpdate &&
        course?.intelligenceVerifiedAt instanceof Date &&
        course.intelligenceVerifiedAt.getTime() ===
          evidenceObservedAt.getTime() &&
        !finalCourseIntelligenceUpdateMatchesCurrent(
          course,
          input.courseIntelligenceUpdate,
        ),
      );
      if (
        !sourceMatchesCurrentFacts ||
        (newestMonitoringEvidenceAt &&
          newestMonitoringEvidenceAt.getTime() >=
            evidenceObservedAt.getTime()) ||
        incidentHasNewerEvidence ||
        courseHasNewerIntelligence ||
        courseHasConflictingEqualIntelligence ||
        hasNewerOrEqualFinalClassificationProviderSource(
          providerSources,
          evidenceObservedAt,
        )
      ) {
        return { ...current, sourceEvidenceAccepted: false as const };
      }
      await supersedeOlderFinalClassificationProviderSources(
        transaction,
        providerSources,
        evidenceObservedAt,
      );
      if (input.courseIntelligenceUpdate) {
        await transaction.course.update({
          where: { id: input.courseId },
          data: input.courseIntelligenceUpdate,
        });
      }
      await transaction.teeTimeMatch.updateMany({
        where: {
          courseId: input.courseId,
          teeSearch: { mode: "OUTDOOR" },
          availabilityStatus: "AVAILABLE",
          alertStatus: "PENDING",
        },
        data: {
          alertStatus: "SUPPRESSED",
          availabilityStatus: "GONE",
          sentAt: null,
          unavailableAt: now,
        },
      });
      await transaction.teeTimeMatch.updateMany({
        where: {
          courseId: input.courseId,
          teeSearch: { mode: "OUTDOOR" },
          availabilityStatus: "AVAILABLE",
          alertStatus: { not: "PENDING" },
        },
        data: {
          availabilityStatus: "GONE",
          unavailableAt: now,
        },
      });
      await input.onSourceAccepted?.(transaction, evidenceObservedAt);
      const stateChanged = current.state !== input.state;
      const snapshotNeedsRepair =
        current.consecutiveFailures !== 0 ||
        current.failureFingerprint !== null ||
        current.firstDegradedAt !== null ||
        current.nextAutomaticAttemptAt !== null ||
        current.revalidationRequestedAt !== null;
      const status =
        stateChanged || snapshotNeedsRepair
          ? await transaction.courseMonitoringStatus.update({
              where: {
                courseId: input.courseId,
                revision: current.revision,
              },
              data: {
                state: input.state,
                consecutiveFailures: 0,
                failureFingerprint: null,
                firstDegradedAt: null,
                nextAutomaticAttemptAt: null,
                revalidationRequestedAt: null,
                ...(stateChanged ? { stateChangedAt: now } : {}),
                revision: { increment: 1 },
              },
            })
          : current;
      const revalidatableTechnicalResolution =
        incident?.status === "RESOLVED" &&
        (incident.resolution === "TECHNICAL_LIMITATION_CLASSIFIED" ||
          incident.resolution === "SOURCE_UNVERIFIED" ||
          incident.resolution === "HUMAN_VERIFIED_TECHNICAL_LIMITATION");
      const factualResolution =
        input.state === "FINAL_IDENTITY"
          ? ("IDENTITY_CLASSIFIED" as const)
          : ("DIRECT_BOOKING_CLASSIFIED" as const);
      const factualResolutionData = {
        status: "RESOLVED" as const,
        resolvedAt: now,
        resolution: factualResolution,
        resolutionMessage:
          sanitizeMonitoringMessage(input.message) ??
          "Current official evidence confirmed the factual final state.",
        nextAction: null,
        nextAttemptAt: null,
        nextReminderAt: null,
        lastSeenAt: evidenceObservedAt,
        revision: { increment: 1 },
      };
      let resolvedFactualIncident: typeof incident = null;
      if (
        incident &&
        !incident.activeBatchId &&
        (incident.status !== "RESOLVED" || revalidatableTechnicalResolution)
      ) {
        const resolvedIncident =
          await transaction.courseSupportIncident.updateMany({
            where: {
              id: incident.id,
              status: incident.status,
              activeBatchId: null,
              revision: incident.revision,
              ...(incident.status === "RESOLVED"
                ? { resolution: incident.resolution }
                : {}),
            },
            data: factualResolutionData,
          });
        if (resolvedIncident.count === 1) {
          resolvedFactualIncident = incident;
        }
        if (resolvedIncident.count === 0) {
          const latestIncident =
            await transaction.courseSupportIncident.findUnique({
              where: { courseId: input.courseId },
              select: {
                id: true,
                cycle: true,
                confirmedAt: true,
                lastSeenAt: true,
                status: true,
                resolution: true,
                decisionAt: true,
                decisionActorId: true,
                decisionNote: true,
                decisionEvidenceUrl: true,
                decisionIdempotencyKey: true,
                activeBatchId: true,
                revision: true,
                attemptLedger: true,
              },
            });
          const latestRevalidatableTechnicalResolution =
            latestIncident?.status === "RESOLVED" &&
            (latestIncident.resolution === "TECHNICAL_LIMITATION_CLASSIFIED" ||
              latestIncident.resolution === "SOURCE_UNVERIFIED" ||
              latestIncident.resolution ===
                "HUMAN_VERIFIED_TECHNICAL_LIMITATION");
          if (
            latestIncident &&
            // A revision-only retry may reuse the accepted source. A changed
            // cycle, source ledger, decision, or endpoint must be assessed anew.
            isDeepStrictEqual(
              { ...incident, revision: 0 },
              { ...latestIncident, revision: 0 },
            ) &&
            !latestIncident.activeBatchId &&
            (latestIncident.status !== "RESOLVED" ||
              latestRevalidatableTechnicalResolution)
          ) {
            const retriedResolution = await transaction.courseSupportIncident.updateMany({
              where: {
                id: latestIncident.id,
                status: latestIncident.status,
                activeBatchId: null,
                revision: latestIncident.revision,
                ...(latestIncident.status === "RESOLVED"
                  ? { resolution: latestIncident.resolution }
                  : {}),
              },
              data: factualResolutionData,
            });
            if (retriedResolution.count === 1) {
              resolvedFactualIncident = latestIncident;
            }
          }
        }
      }
      const freshFactualProof = resolvedFactualIncident &&
        (input.state === "FINAL_IDENTITY") === (input.outcome === "IDENTITY_FINAL")
        ? getFreshAutomaticFactualFinalProof({
            incident: resolvedFactualIncident,
            evidence: input.evidence,
            disposition: requestedDisposition,
            source,
            runtimeVersion: input.runtimeVersion,
            now,
          })
        : null;
      const eventIncident = resolvedFactualIncident ?? incident;
      if (stateChanged || freshFactualProof) {
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: eventIncident?.id,
          eventType: "STATE_CHANGED",
          source,
          fromState: current.state,
          toState: input.state,
          outcome: input.outcome,
          message: sanitizeMonitoringMessage(input.message),
          evidenceUrl: sanitizeEvidenceUrl(input.evidenceUrl),
          runtimeVersion: input.runtimeVersion,
          deploymentSha: getAutomaticDeploymentSha(
            source,
            input.runtimeVersion,
          ),
          ...(freshFactualProof
            ? { idempotencyKey: freshFactualProof.idempotencyKey }
            : {}),
          occurredAt: evidenceObservedAt,
          ...(eventIncident
            ? {
                audit: {
                  cycle: eventIncident.cycle,
                  confirmedAt: eventIncident.confirmedAt?.toISOString() ?? null,
                  automatedFinal:
                    eventIncident.decisionAt === null &&
                    eventIncident.decisionActorId === null &&
                    eventIncident.decisionNote === null &&
                    eventIncident.decisionEvidenceUrl === null &&
                    eventIncident.decisionIdempotencyKey === null &&
                    source !== "OPERATOR_DASHBOARD" &&
                    source !== "OPERATOR_CLI" &&
                    source !== "MAINTENANCE",
                  ...(freshFactualProof
                    ? {
                        freshRuntimeProof: true,
                        factualSourceSequence: freshFactualProof.sourceSequence,
                      }
                    : {}),
                  customerDataIncluded: false,
                },
              }
            : {}),
        });
        if (stateChanged && source !== "SEARCH_WORKFLOW") {
          await queueActiveRealSearchesForCourse(
            transaction,
            input.courseId,
            now,
          );
        }
      }
      return { ...status, sourceEvidenceAccepted: true as const };
    },
  );
}

export async function invalidateReviewDerivedIdentityFinal(input: {
  courseId: string;
  expectedReview: {
    observedAt: Date;
    policyNotes: string;
  };
  correction:
    | {
        kind: "VERIFIED_PUBLIC";
        observedAt: Date;
        policyNotes: string;
      }
    | { kind: "DEACTIVATED" };
  now?: Date;
  onReviewAccepted: (transaction: Prisma.TransactionClient) => Promise<void>;
}) {
  const now = input.now ?? new Date();
  const expectedObservedAt = input.expectedReview.observedAt;
  if (
    !(expectedObservedAt instanceof Date) ||
    !Number.isFinite(expectedObservedAt.getTime()) ||
    expectedObservedAt.getTime() > now.getTime() + 60_000
  ) {
    throw new Error(
      "Review-final invalidation requires a valid prior evidence time.",
    );
  }
  if (
    input.correction.kind === "VERIFIED_PUBLIC" &&
    (!(input.correction.observedAt instanceof Date) ||
      !Number.isFinite(input.correction.observedAt.getTime()) ||
      input.correction.observedAt.getTime() > now.getTime() + 60_000 ||
      input.correction.observedAt.getTime() <= expectedObservedAt.getTime())
  ) {
    throw new Error(
      "A verified-public correction must be sourced strictly after the review-derived final.",
    );
  }
  if (!hasMonitoringModels(prisma)) {
    throw new Error(
      "Review-derived final invalidation requires course monitoring persistence.",
    );
  }

  return runSerializedCourseMonitoringWrite(
    input.courseId,
    async (transaction) => {
      const [course, status, incident] = await Promise.all([
        transaction.course.findUnique({
          where: { id: input.courseId },
          select: {
            isPublic: true,
            automationEligibility: true,
            automationReason: true,
            policyNotes: true,
            intelligenceVerifiedAt: true,
            intelligenceReviewAt: true,
            intelligenceConfidence: true,
          },
        }),
        transaction.courseMonitoringStatus.findUnique({
          where: { courseId: input.courseId },
        }),
        transaction.courseSupportIncident.findUnique({
          where: { courseId: input.courseId },
          select: {
            id: true,
            cycle: true,
            status: true,
            resolution: true,
            activeBatchId: true,
            confirmedAt: true,
            lastSeenAt: true,
            activeRealSearchCount: true,
            revision: true,
          },
        }),
      ]);
      if (!course) {
        return {
          reviewAccepted: false as const,
          finalInvalidated: false as const,
          reason: "course_missing" as const,
          searchesQueued: 0,
        };
      }

      const exactReviewDerivedCourseFinal =
        status?.state === "FINAL_IDENTITY" &&
        course.isPublic === false &&
        course.automationEligibility === "BLOCKED" &&
        course.automationReason === "OTHER" &&
        course.policyNotes === input.expectedReview.policyNotes &&
        course.intelligenceVerifiedAt instanceof Date &&
        course.intelligenceVerifiedAt.getTime() ===
          expectedObservedAt.getTime() &&
        course.intelligenceConfidence === 1;
      const incidentMatchesReviewFinal =
        !incident ||
        (incident.status === "RESOLVED" &&
          incident.resolution === "IDENTITY_CLASSIFIED" &&
          incident.activeBatchId === null &&
          incident.lastSeenAt instanceof Date &&
          incident.lastSeenAt.getTime() === expectedObservedAt.getTime() &&
          (!(incident.confirmedAt instanceof Date) ||
            incident.confirmedAt.getTime() <= expectedObservedAt.getTime()));

      await input.onReviewAccepted(transaction);
      if (!exactReviewDerivedCourseFinal || !incidentMatchesReviewFinal) {
        return {
          reviewAccepted: true as const,
          finalInvalidated: false as const,
          reason: "unrelated_or_stronger_final" as const,
          searchesQueued: 0,
        };
      }

      const correctionEvidenceAt =
        input.correction.kind === "VERIFIED_PUBLIC"
          ? input.correction.observedAt
          : now;

      const courseUpdated = await transaction.course.updateMany({
        where: {
          id: input.courseId,
          isPublic: false,
          automationEligibility: "BLOCKED",
          automationReason: "OTHER",
          policyNotes: input.expectedReview.policyNotes,
          intelligenceVerifiedAt: expectedObservedAt,
          intelligenceConfidence: 1,
        },
        data:
          input.correction.kind === "VERIFIED_PUBLIC"
            ? {
                isPublic: true,
                automationEligibility: "NEEDS_REVIEW",
                automationReason: "NONE",
                policyNotes: input.correction.policyNotes,
                intelligenceVerifiedAt: input.correction.observedAt,
                intelligenceReviewAt: null,
                intelligenceConfidence: 1,
              }
            : {
                isPublic: null,
                automationEligibility: "NEEDS_REVIEW",
                automationReason: "NONE",
                policyNotes: null,
                intelligenceVerifiedAt: null,
                intelligenceReviewAt: null,
                intelligenceConfidence: null,
              },
      });
      if (courseUpdated.count !== 1) {
        throw new Error(
          "The course intelligence changed while invalidating its review-derived final.",
        );
      }

      const statusUpdated = await transaction.courseMonitoringStatus.updateMany(
        {
          where: {
            courseId: input.courseId,
            state: "FINAL_IDENTITY",
            revision: status.revision,
          },
          data: {
            state: "AUTO_INVESTIGATING",
            consecutiveFailures: 0,
            failureFingerprint: null,
            firstDegradedAt: null,
            nextAutomaticAttemptAt: now,
            revalidationRequestedAt: now,
            stateChangedAt: now,
            revision: { increment: 1 },
          },
        },
      );
      if (statusUpdated.count !== 1) {
        throw new Error(
          "The monitoring final changed while review revalidation was queued.",
        );
      }

      if (incident) {
        const incidentUpdated =
          await transaction.courseSupportIncident.updateMany({
            where: {
              id: incident.id,
              cycle: incident.cycle,
              revision: incident.revision,
              status: "RESOLVED",
              resolution: "IDENTITY_CLASSIFIED",
              activeBatchId: null,
              lastSeenAt: expectedObservedAt,
            },
            data: {
              cycle: { increment: 1 },
              status: "AUTO_INVESTIGATING",
              occurrenceCount: 1,
              lastAttemptAt: null,
              attemptCount: 0,
              firstSeenAt: correctionEvidenceAt,
              confirmedAt: correctionEvidenceAt,
              lastSeenAt: correctionEvidenceAt,
              escalationDeadlineAt: getCourseMonitoringEscalationDeadline(
                now,
                incident.activeRealSearchCount,
              ),
              humanReviewReason: null,
              nextReminderAt: null,
              nextAttemptAt: now,
              nextAction:
                "Run a fresh automatic check because the exact identity review was corrected.",
              ownerNotifiedAt: null,
              escalatedAt: null,
              escalationNotifiedAt: null,
              resolvedAt: null,
              resolution: null,
              resolutionMessage: null,
              resolutionNotifiedAt: null,
              decisionActorId: null,
              decisionAt: null,
              decisionNote: null,
              decisionEvidenceUrl: null,
              decisionIdempotencyKey: null,
              revision: { increment: 1 },
            },
          });
        if (incidentUpdated.count !== 1) {
          throw new Error(
            "The identity incident changed while review revalidation was queued.",
          );
        }
      }

      const queued = await queueActiveRealSearchesForCourse(
        transaction,
        input.courseId,
        now,
      );
      await appendMonitoringEvent(transaction, {
        courseId: input.courseId,
        incidentId: incident?.id,
        eventType: "REVALIDATION_REQUESTED",
        source: "MAINTENANCE",
        fromState: "FINAL_IDENTITY",
        toState: "AUTO_INVESTIGATING",
        message:
          input.correction.kind === "VERIFIED_PUBLIC"
            ? "A newer verified-public place review invalidated the exact review-derived identity final and queued a fresh check."
            : "Deactivating the exact place review invalidated its identity final and queued a fresh check.",
        occurredAt: now,
        audit: {
          priorEvidenceObservedAt: expectedObservedAt.toISOString(),
          correctionKind: input.correction.kind,
          providerEvidenceAdvanced: false,
          customerDataIncluded: false,
        },
      });
      return {
        reviewAccepted: true as const,
        finalInvalidated: true as const,
        reason: "automatic_revalidation_queued" as const,
        searchesQueued: queued.count,
      };
    },
  );
}

export async function runWithAcceptedCourseIntelligenceEvidence(input: {
  courseId: string;
  expectedDisposition: "TECHNICAL_FINAL" | "IDENTITY_RECHECK";
  evidenceObservedAt: Date;
  now?: Date;
  onSourceAccepted: (
    transaction: Prisma.TransactionClient,
    evidenceObservedAt: Date,
  ) => Promise<void>;
}) {
  const now = input.now ?? new Date();
  if (
    !(input.evidenceObservedAt instanceof Date) ||
    !Number.isFinite(input.evidenceObservedAt.getTime()) ||
    input.evidenceObservedAt.getTime() > now.getTime() + 60_000
  ) {
    throw new Error(
      "A course-intelligence consequence requires a valid non-future evidence source time.",
    );
  }
  if (!hasMonitoringModels(prisma)) {
    return null;
  }
  return runSerializedCourseMonitoringWrite(
    input.courseId,
    async (transaction) => {
      const current = await ensureMonitoringStatus(
        transaction,
        input.courseId,
        now,
      );
      const [course, incident] = await Promise.all([
        transaction.course.findUnique({
          where: { id: input.courseId },
          select: {
            isPublic: true,
            bookingMethod: true,
            automationEligibility: true,
            automationReason: true,
            intelligenceVerifiedAt: true,
            intelligenceReviewAt: true,
            intelligenceConfidence: true,
          },
        }),
        transaction.courseSupportIncident.findUnique({
          where: { courseId: input.courseId },
          select: { confirmedAt: true, lastSeenAt: true },
        }),
      ]);
      const sourceMatchesCurrentFacts = Boolean(
        course?.intelligenceVerifiedAt &&
        course.intelligenceVerifiedAt.getTime() ===
          input.evidenceObservedAt.getTime() &&
        evaluateMonitoringGate({ ...course, now }).disposition ===
          input.expectedDisposition,
      );
      const monitoringHasNewerOrEqualEvidence = [
        current.lastSuccessfulAt,
        current.lastFailureAt,
      ].some(
        (value) =>
          value instanceof Date &&
          Number.isFinite(value.getTime()) &&
          value.getTime() >= input.evidenceObservedAt.getTime(),
      );
      const incidentHasNewerEvidence = [
        incident?.confirmedAt,
        incident?.lastSeenAt,
      ].some(
        (value) =>
          value instanceof Date &&
          Number.isFinite(value.getTime()) &&
          value.getTime() > input.evidenceObservedAt.getTime(),
      );
      if (
        !sourceMatchesCurrentFacts ||
        monitoringHasNewerOrEqualEvidence ||
        incidentHasNewerEvidence
      ) {
        return { sourceEvidenceAccepted: false as const };
      }
      await input.onSourceAccepted(transaction, input.evidenceObservedAt);
      return { sourceEvidenceAccepted: true as const };
    },
  );
}

export async function confirmCourseMonitoringTechnicalFinal(input: {
  courseId: string;
  message: string;
  source?: CourseMonitoringEventSource;
  now?: Date;
  runtimeVersion?: string | null;
}) {
  const now = input.now ?? new Date();
  const source = input.source ?? "LOCAL_READER";
  if (!hasMonitoringModels(prisma)) {
    return null;
  }
  return runSerializedCourseMonitoringWrite(
    input.courseId,
    async (transaction) => {
      const current = await ensureMonitoringStatus(
        transaction,
        input.courseId,
        now,
      );
      if (
        current.state !== "REVALIDATING_FINAL" &&
        current.state !== "AUTO_INVESTIGATING"
      ) {
        return current;
      }
      const incident = await transaction.courseSupportIncident.findUnique({
        where: { courseId: input.courseId },
        select: {
          id: true,
          cycle: true,
          confirmedAt: true,
          decisionAt: true,
          attemptLedger: true,
        },
      });
      if (
        !incident ||
        assessAutomationPlaybook(incident.attemptLedger, incident.cycle)
          .conclusion !== "TECHNICAL_FINAL"
      ) {
        throw new Error(
          "Automatic technical finality requires current-cycle local-reader and independent confirmation proof.",
        );
      }
      const status = await transaction.courseMonitoringStatus.update({
        where: {
          courseId: input.courseId,
          revision: current.revision,
        },
        data: {
          state: "FINAL_TECHNICAL",
          consecutiveFailures: 0,
          failureFingerprint: null,
          firstDegradedAt: null,
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
          stateChangedAt: now,
          revision: { increment: 1 },
        },
      });
      await appendMonitoringEvent(transaction, {
        courseId: input.courseId,
        incidentId: incident?.id,
        eventType: "STATE_CHANGED",
        source,
        fromState: current.state,
        toState: "FINAL_TECHNICAL",
        outcome: "BLOCKED_AUTH",
        message: sanitizeMonitoringMessage(input.message),
        runtimeVersion: input.runtimeVersion,
        deploymentSha: getAutomaticDeploymentSha(source, input.runtimeVersion),
        occurredAt: now,
        audit: {
          cycle: incident.cycle,
          confirmedAt: incident.confirmedAt?.toISOString() ?? null,
          automatedFinal: incident.decisionAt === null,
          customerDataIncluded: false,
        },
      });
      if (source !== "SEARCH_WORKFLOW") {
        await queueActiveRealSearchesForCourse(
          transaction,
          input.courseId,
          now,
        );
      }
      return status;
    },
  );
}

export async function requestTechnicalFinalRevalidationForDemand(input: {
  courseIds: string[];
  source?: CourseMonitoringEventSource;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const uniqueCourseIds = [...new Set(input.courseIds)];
  if (uniqueCourseIds.length === 0 || !hasMonitoringModels(prisma)) {
    return { requestedCourseIds: [] as string[] };
  }

  const requestedCourseIds: string[] = [];
  for (const courseId of uniqueCourseIds) {
    const result = await runSerializedCourseMonitoringWrite(
      courseId,
      async (transaction) => {
        const current = await transaction.courseMonitoringStatus.findUnique({
          where: { courseId },
        });
        if (!current || current.state !== "FINAL_TECHNICAL") {
          return false;
        }
        const updated = await transaction.courseMonitoringStatus.updateMany({
          where: {
            courseId,
            revision: current.revision,
            state: "FINAL_TECHNICAL",
          },
          data: {
            state: "REVALIDATING_FINAL",
            revalidationRequestedAt: now,
            nextAutomaticAttemptAt: now,
            stateChangedAt: now,
            revision: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          return false;
        }
        const incident = await transaction.courseSupportIncident.findUnique({
          where: { courseId },
          select: { id: true },
        });
        await appendMonitoringEvent(transaction, {
          courseId,
          incidentId: incident?.id,
          eventType: "REVALIDATION_REQUESTED",
          source: input.source ?? "SEARCH_WORKFLOW",
          fromState: "FINAL_TECHNICAL",
          toState: "REVALIDATING_FINAL",
          message:
            "New real demand requested one safe revalidation of the engineer-approved limitation.",
          occurredAt: now,
        });
        return true;
      },
    );
    if (result) {
      requestedCourseIds.push(courseId);
    }
  }
  return { requestedCourseIds };
}

type MaterialProviderEvidenceField = CourseProviderExecutionEvidenceField;

export type CourseProviderEvidenceSnapshot =
  CourseProviderExecutionEvidenceInput & Record<string, unknown>;

export type ProviderEvidenceRevalidationOutcome =
  | "IMMATERIAL"
  | "NOT_ACTIONABLE"
  | "REPLAYED"
  | "RECHECK_QUEUED"
  | "HUMAN_REVIEW_PRESERVED"
  | "AUTHORITATIVE_FINAL_PRESERVED"
  | "REQUEUED";

type ProviderEvidenceRevalidationResult = {
  outcome: ProviderEvidenceRevalidationOutcome;
  changedFields: MaterialProviderEvidenceField[];
  searchesQueued: number;
};

export function shouldOpenFreshPlaybookCycleForProviderEvidence(input: {
  status: string;
  humanReviewReason?: string | null;
  resolution?: CourseSupportResolution | null;
}) {
  return (
    input.status === "NEEDS_HUMAN" ||
    (input.status === "AUTO_INVESTIGATING" &&
      input.humanReviewReason === "AUTOMATION_STALLED") ||
    (input.status === "RESOLVED" &&
      input.resolution !== null &&
      input.resolution !== undefined &&
      REVALIDATABLE_FINAL_RESOLUTIONS.has(input.resolution))
  );
}

export function getMaterialProviderEvidenceChanges(
  before: CourseProviderEvidenceSnapshot,
  after: CourseProviderEvidenceSnapshot,
) {
  const canonicalBefore = canonicalizeCourseProviderExecutionEvidence(before);
  const canonicalAfter = canonicalizeCourseProviderExecutionEvidence(after);
  return COURSE_PROVIDER_EXECUTION_EVIDENCE_FIELDS.filter(
    (field) =>
      stableCourseProviderExecutionEvidenceValue(canonicalBefore[field]) !==
      stableCourseProviderExecutionEvidenceValue(canonicalAfter[field]),
  );
}

export async function revalidateCourseMonitoringForProviderEvidenceChange(input: {
  courseId: string;
  before: CourseProviderEvidenceSnapshot;
  after: CourseProviderEvidenceSnapshot;
  providerSnapshotFingerprint?: string;
  source: CourseMonitoringEventSource;
  now?: Date;
}) {
  const changedFields = getMaterialProviderEvidenceChanges(
    input.before,
    input.after,
  );
  if (changedFields.length === 0 || !hasMonitoringModels(prisma)) {
    return {
      outcome: "IMMATERIAL" as const,
      changedFields,
      searchesQueued: 0,
    };
  }
  return runSerializedCourseMonitoringWrite(input.courseId, (transaction) =>
    revalidateCourseMonitoringForProviderEvidenceChangeInTransaction(
      transaction,
      {
        ...input,
        changedFields,
        now: input.now ?? new Date(),
      },
    ),
  );
}

export async function revalidateCourseMonitoringForProviderEvidenceChangeInTransaction(
  transaction: Prisma.TransactionClient,
  input: {
    courseId: string;
    before: CourseProviderEvidenceSnapshot;
    after: CourseProviderEvidenceSnapshot;
    providerSnapshotFingerprint?: string;
    source: CourseMonitoringEventSource;
    changedFields?: MaterialProviderEvidenceField[];
    now: Date;
  },
) {
  const changedFields =
    input.changedFields ??
    getMaterialProviderEvidenceChanges(input.before, input.after);
  if (changedFields.length === 0) {
    return {
      outcome: "IMMATERIAL" as const,
      changedFields,
      searchesQueued: 0,
    };
  }

  // A material provider-evidence change makes any availability observation at
  // or before that source ambiguous. Advance the match generation while the
  // course lock is held so an already-created delivery cannot validate the old
  // generation after this transaction commits. Keep a never-sent match pending:
  // a later provider check can confirm it again and enqueue the new generation.
  await transaction.teeTimeMatch.updateMany({
    where: {
      courseId: input.courseId,
      teeSearch: { mode: "OUTDOOR" },
      availabilityStatus: "AVAILABLE",
      lastConfirmedAt: { lte: input.now },
    },
    data: {
      availabilityStatus: "UNKNOWN",
      availabilityCycle: { increment: 1 },
    },
  });

  const attemptRevalidation = async (
    attempt: number,
  ): Promise<ProviderEvidenceRevalidationResult> => {
    const [incident, status] = await Promise.all([
      transaction.courseSupportIncident.findUnique({
        where: { courseId: input.courseId },
        select: {
          id: true,
          cycle: true,
          revision: true,
          status: true,
          activeBatchId: true,
          activeRealSearchCount: true,
          kind: true,
          providerFamilyKey: true,
          failureClass: true,
          failureFingerprint: true,
          humanReviewReason: true,
          resolution: true,
          activeBatch: {
            select: {
              status: true,
              releaseSha: true,
              deployedAt: true,
              recheckDispatchedAt: true,
            },
          },
        },
      }),
      transaction.courseMonitoringStatus.findUnique({
        where: { courseId: input.courseId },
        select: {
          state: true,
          revision: true,
        },
      }),
    ]);
    if (!incident) {
      const queued = await queueActiveRealSearchesForCourse(
        transaction,
        input.courseId,
        input.now,
      );
      return {
        outcome: "NOT_ACTIONABLE" as const,
        changedFields,
        searchesQueued: queued.count,
      };
    }

    if (incident.activeBatchId) {
      const freshnessUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            cycle: incident.cycle,
            revision: incident.revision,
            status: incident.status,
            activeBatchId: incident.activeBatchId,
          },
          data: {
            lastSeenAt: input.now,
            revision: { increment: 1 },
          },
        });
      if (freshnessUpdated.count !== 1) {
        if (attempt >= PROVIDER_EVIDENCE_REVALIDATION_CAS_ATTEMPTS) {
          throw new Error(
            "Course provider-evidence revalidation write conflict while preserving active ownership.",
          );
        }
        return attemptRevalidation(attempt + 1);
      }
      const providerSnapshotFingerprint = input.providerSnapshotFingerprint;
      const timeZone = input.after.timeZone;
      if (
        !incident.activeBatch ||
        !["CLAIMED", "IMPLEMENTING", "VERIFYING"].includes(
          incident.activeBatch.status,
        ) ||
        !incident.activeBatch.releaseSha ||
        !incident.activeBatch.deployedAt ||
        !incident.activeBatch.recheckDispatchedAt ||
        typeof providerSnapshotFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/iu.test(providerSnapshotFingerprint) ||
        typeof timeZone !== "string" ||
        !timeZone.trim()
      ) {
        return {
          outcome: "NOT_ACTIONABLE" as const,
          changedFields,
          searchesQueued: 0,
        };
      }

      const idempotencyKey = `course-provider-evidence-recheck:${createHash(
        "sha256",
      )
        .update(
          `${input.courseId}:${incident.id}:${incident.cycle}:${providerSnapshotFingerprint}`,
        )
        .digest("hex")}`;
      const replay = await transaction.courseMonitoringEvent.findUnique({
        where: { idempotencyKey },
        select: { id: true },
      });
      if (replay) {
        return {
          outcome: "REPLAYED" as const,
          changedFields,
          searchesQueued: 0,
        };
      }

      const queued = await queueImmediateActiveRealSearchSchedulesForCourse(
        transaction,
        input.courseId,
        input.now,
        getCourseLocalDateStorageBoundary(timeZone, input.now),
      );
      await transaction.courseMonitoringEvent.create({
        data: {
          courseId: input.courseId,
          incidentId: incident.id,
          eventType: "REVALIDATION_REQUESTED",
          source: input.source,
          fromState: status?.state ?? null,
          toState: status?.state ?? null,
          failureFingerprint: incident.failureFingerprint,
          message:
            "Material provider evidence changed after the batch recheck dispatch, so current searches were queued again.",
          idempotencyKey,
          occurredAt: input.now,
          audit: {
            cycle: incident.cycle,
            changedFields,
            providerSnapshotFingerprint,
            exactReleaseProgression: true,
            postDispatchRecheck: true,
            customerDataIncluded: false,
          },
        },
      });
      return {
        outcome: "RECHECK_QUEUED" as const,
        changedFields,
        searchesQueued: queued.count,
      };
    }

    const providerFamilyWasSupplied = Object.prototype.hasOwnProperty.call(
      input.after,
      "providerFamilyKey",
    );
    const nextProviderFamilyKey = providerFamilyWasSupplied
      ? normalizeProviderFamilyKey(
          typeof input.after.providerFamilyKey === "string"
            ? input.after.providerFamilyKey
            : null,
        )
      : incident.providerFamilyKey;
    const providerFamilyChanged =
      nextProviderFamilyKey !== incident.providerFamilyKey;
    const nextFailureFingerprint = providerFamilyChanged
      ? buildProviderFailureFingerprint({
          providerFamilyKey: nextProviderFamilyKey,
          failureClass: incident.failureClass,
          operation:
            incident.kind === "NEEDS_ADAPTER" ? "METADATA" : "AVAILABILITY",
          httpStatus: null,
        })
      : incident.failureFingerprint;
    const evidenceFingerprint = createHash("sha256")
      .update(
        stableCourseProviderExecutionEvidenceValue(
          canonicalizeCourseProviderExecutionEvidence(input.after),
        ),
      )
      .digest("hex");
    const revalidationKeyForCycle = (cycle: number) =>
      `course-provider-evidence-revalidate:${createHash("sha256")
        .update(
          `${input.courseId}:${incident.id}:${cycle}:${evidenceFingerprint}`,
        )
        .digest("hex")}`;
    const idempotencyKey = revalidationKeyForCycle(incident.cycle);
    const replayKeys = [idempotencyKey];
    if (incident.cycle > 1) {
      replayKeys.push(revalidationKeyForCycle(incident.cycle - 1));
    }
    let replay: { id: string } | null = null;
    for (const replayKey of replayKeys) {
      replay = await transaction.courseMonitoringEvent.findUnique({
        where: { idempotencyKey: replayKey },
        select: { id: true },
      });
      if (replay) break;
    }
    if (replay) {
      return {
        outcome: "REPLAYED" as const,
        changedFields,
        searchesQueued: 0,
      };
    }

    const authoritativeFinal = Boolean(
      status?.state === "FINAL_MANUAL" ||
      status?.state === "FINAL_IDENTITY" ||
      incident.resolution === "DIRECT_BOOKING_CLASSIFIED" ||
      incident.resolution === "IDENTITY_CLASSIFIED",
    );
    if (authoritativeFinal) {
      await transaction.courseMonitoringEvent.create({
        data: {
          courseId: input.courseId,
          incidentId: incident.id,
          eventType: "REVALIDATION_REQUESTED",
          source: input.source,
          fromState: status?.state ?? null,
          toState: status?.state ?? null,
          failureFingerprint: incident.failureFingerprint,
          message:
            "Changed provider evidence was recorded without reopening an authoritative factual final.",
          idempotencyKey,
          occurredAt: input.now,
          audit: {
            cycle: incident.cycle,
            changedFields,
            evidenceFingerprint,
            authoritativeFinalRetained: true,
            customerDataIncluded: false,
          },
        },
      });
      return {
        outcome: "AUTHORITATIVE_FINAL_PRESERVED" as const,
        changedFields,
        searchesQueued: 0,
      };
    }

    if (
      incident.status !== "RESOLVED" &&
      isAccountRequiredProviderEvidence(input.after)
    ) {
      const accountFailureFingerprint = buildProviderFailureFingerprint({
        providerFamilyKey: nextProviderFamilyKey,
        failureClass: "AUTH",
        operation:
          incident.kind === "NEEDS_ADAPTER" ? "METADATA" : "AVAILABILITY",
        httpStatus: null,
      });
      const incidentUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            cycle: incident.cycle,
            revision: incident.revision,
            activeBatchId: null,
            status: incident.status,
          },
          data: {
            status: "NEEDS_HUMAN",
            providerFamilyKey: nextProviderFamilyKey,
            failureClass: "AUTH",
            failureFingerprint: accountFailureFingerprint,
            humanReviewReason: "ACCOUNT_REQUIRED",
            latestMessage:
              "Verified official course evidence indicates an account is required to view tee times.",
            nextAction:
              "Confirm the account-required technical limitation; retry only after the official site exposes signed-out tee-time availability.",
            nextAttemptAt: null,
            escalatedAt: input.now,
            nextReminderAt: input.now,
            confirmedAt: input.now,
            lastSeenAt: input.now,
            revision: { increment: 1 },
          },
        });
      if (incidentUpdated.count !== 1) {
        if (attempt >= PROVIDER_EVIDENCE_REVALIDATION_CAS_ATTEMPTS) {
          throw new Error(
            "Course provider-evidence revalidation write conflict while preserving account-required human review.",
          );
        }
        return attemptRevalidation(attempt + 1);
      }

      if (status) {
        const statusUpdated =
          await transaction.courseMonitoringStatus.updateMany({
            where: {
              courseId: input.courseId,
              revision: status.revision,
              state: status.state,
            },
            data: {
              state: "ENGINEERING_VERIFICATION_NEEDED",
              failureFingerprint: accountFailureFingerprint,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: input.now,
              revision: { increment: 1 },
            },
          });
        if (statusUpdated.count !== 1) {
          throw new Error(
            "The monitoring state changed while account-required human review was preserved.",
          );
        }
      } else {
        await transaction.courseMonitoringStatus.create({
          data: {
            courseId: input.courseId,
            reference: createMonitoringReference(),
            state: "ENGINEERING_VERIFICATION_NEEDED",
            failureFingerprint: accountFailureFingerprint,
            nextAutomaticAttemptAt: null,
            revalidationRequestedAt: null,
            stateChangedAt: input.now,
            updatedAt: input.now,
          },
        });
      }

      await transaction.courseMonitoringEvent.create({
        data: {
          courseId: input.courseId,
          incidentId: incident.id,
          eventType: "HUMAN_REVIEW_REQUESTED",
          source: input.source,
          fromState: status?.state ?? null,
          toState: "ENGINEERING_VERIFICATION_NEEDED",
          failureFingerprint: accountFailureFingerprint,
          message:
            "Material provider evidence confirmed an account-required booking surface, so engineering review remained parked without another automatic attempt.",
          idempotencyKey,
          occurredAt: input.now,
          audit: {
            cycle: incident.cycle,
            customerState: "NEEDS_HUMAN_REVIEW",
            changedFields,
            evidenceFingerprint,
            humanReviewReason: "ACCOUNT_REQUIRED",
            parkedUntilMaterialChange: true,
            automaticRetrySuppressed: true,
            customerDataIncluded: false,
          },
        },
      });
      return {
        outcome: "HUMAN_REVIEW_PRESERVED" as const,
        changedFields,
        searchesQueued: 0,
      };
    }

    const automationStalled =
      incident.humanReviewReason === "AUTOMATION_STALLED";
    if (!shouldOpenFreshPlaybookCycleForProviderEvidence(incident)) {
      return {
        outcome: "NOT_ACTIONABLE" as const,
        changedFields,
        searchesQueued: 0,
      };
    }

    const nextCycle = incident.cycle + 1;
    const incidentUpdated = await transaction.courseSupportIncident.updateMany({
      where: {
        id: incident.id,
        cycle: incident.cycle,
        revision: incident.revision,
        activeBatchId: null,
        status: incident.status,
        ...(incident.status === "AUTO_INVESTIGATING"
          ? { humanReviewReason: "AUTOMATION_STALLED" as const }
          : {}),
        ...(incident.status === "RESOLVED"
          ? { resolution: incident.resolution }
          : {}),
      },
      data: {
        cycle: { increment: 1 },
        status: "AUTO_INVESTIGATING",
        providerFamilyKey: nextProviderFamilyKey,
        failureFingerprint: nextFailureFingerprint,
        occurrenceCount: 1,
        lastAttemptAt: null,
        attemptCount: 0,
        firstSeenAt: input.now,
        confirmedAt: input.now,
        escalationDeadlineAt: getCourseMonitoringEscalationDeadline(
          input.now,
          incident.activeRealSearchCount,
        ),
        humanReviewReason: null,
        nextReminderAt: null,
        nextAttemptAt: input.now,
        nextAction:
          "Run a fresh ordered playbook because material provider evidence changed.",
        ownerNotifiedAt: null,
        escalatedAt: null,
        escalationNotifiedAt: null,
        resolvedAt: null,
        resolution: null,
        resolutionMessage: null,
        resolutionNotifiedAt: null,
        decisionActorId: null,
        decisionAt: null,
        decisionNote: null,
        decisionEvidenceUrl: null,
        decisionIdempotencyKey: null,
        lastSeenAt: input.now,
        revision: { increment: 1 },
      },
    });
    if (incidentUpdated.count !== 1) {
      if (attempt >= PROVIDER_EVIDENCE_REVALIDATION_CAS_ATTEMPTS) {
        throw new Error(
          "Course provider-evidence revalidation write conflict while opening a fresh cycle.",
        );
      }
      return attemptRevalidation(attempt + 1);
    }

    if (status) {
      const statusUpdated = await transaction.courseMonitoringStatus.updateMany(
        {
          where: {
            courseId: input.courseId,
            revision: status.revision,
            state: status.state,
          },
          data: {
            state: "AUTO_INVESTIGATING",
            failureFingerprint: nextFailureFingerprint,
            firstDegradedAt: input.now,
            nextAutomaticAttemptAt: input.now,
            revalidationRequestedAt: input.now,
            stateChangedAt: input.now,
            revision: { increment: 1 },
          },
        },
      );
      if (statusUpdated.count !== 1) {
        throw new Error(
          "The monitoring state changed while provider-evidence revalidation was queued.",
        );
      }
    } else {
      await transaction.courseMonitoringStatus.create({
        data: {
          courseId: input.courseId,
          reference: createMonitoringReference(),
          state: "AUTO_INVESTIGATING",
          failureFingerprint: nextFailureFingerprint,
          firstDegradedAt: input.now,
          nextAutomaticAttemptAt: input.now,
          revalidationRequestedAt: input.now,
          stateChangedAt: input.now,
          updatedAt: input.now,
        },
      });
    }

    const queued = await queueActiveRealSearchesForCourse(
      transaction,
      input.courseId,
      input.now,
    );
    await transaction.courseMonitoringEvent.create({
      data: {
        courseId: input.courseId,
        incidentId: incident.id,
        eventType: "REVALIDATION_REQUESTED",
        source: input.source,
        fromState: status?.state ?? null,
        toState: "AUTO_INVESTIGATING",
        failureFingerprint: nextFailureFingerprint,
        message:
          "Material provider evidence changed, so a fresh ordered-playbook cycle was queued.",
        idempotencyKey,
        occurredAt: input.now,
        audit: {
          priorCycle: incident.cycle,
          cycle: nextCycle,
          reason: automationStalled
            ? "AUTOMATION_STALLED_PROVIDER_EVIDENCE_CHANGED"
            : incident.status === "RESOLVED"
              ? "TECHNICAL_FINAL_PROVIDER_EVIDENCE_CHANGED"
              : "HUMAN_REVIEW_PROVIDER_EVIDENCE_CHANGED",
          priorProviderFamilyKey: incident.providerFamilyKey,
          providerFamilyKey: nextProviderFamilyKey,
          providerFamilyChanged,
          changedFields,
          evidenceFingerprint,
          preservesPriorAttemptEvents: true,
          customerDataIncluded: false,
        },
      },
    });
    return {
      outcome: "REQUEUED" as const,
      changedFields,
      searchesQueued: queued.count,
    };
  };

  return attemptRevalidation(1);
}

function isAccountRequiredProviderEvidence(
  evidence: CourseProviderEvidenceSnapshot,
) {
  return Boolean(
    evidence.automationReason === "ACCOUNT_REQUIRED" ||
    [
      "ACCOUNT_REQUIRED",
      "ACCOUNT_SELF_SERVICE",
      "ACCOUNT_STAFF_PROVISIONED",
    ].includes(
      typeof evidence.bookingAccessMode === "string"
        ? evidence.bookingAccessMode
        : "",
    ),
  );
}

export function getNextMonitoringWakeAt(
  courses: Array<{
    monitoringStatus?: {
      state: CourseMonitoringState;
      nextAutomaticAttemptAt: Date | null;
      revalidationRequestedAt: Date | null;
    } | null;
  }>,
) {
  const values = courses
    .flatMap((course) => {
      const status = course.monitoringStatus;
      if (!status || !AUTOMATED_STATES.includes(status.state)) {
        return [];
      }
      return status.nextAutomaticAttemptAt
        ? [status.nextAutomaticAttemptAt]
        : [];
    })
    .sort((left, right) => left.getTime() - right.getTime());
  return values[0] ?? null;
}

export function shouldSleepTechnicalFinalSearch(
  courses: Array<{
    monitoringStatus?: {
      state: CourseMonitoringState;
      revalidationRequestedAt: Date | null;
      nextAutomaticAttemptAt?: Date | null;
    } | null;
  }>,
) {
  return Boolean(
    courses.length > 0 &&
    courses.every((course) => {
      const state = course.monitoringStatus?.state;
      return (
        (state === "ENGINEERING_VERIFICATION_NEEDED" ||
          state === "FINAL_TECHNICAL" ||
          state === "FINAL_MANUAL" ||
          state === "FINAL_IDENTITY") &&
        !course.monitoringStatus?.nextAutomaticAttemptAt &&
        !course.monitoringStatus?.revalidationRequestedAt
      );
    }),
  );
}

export async function recordCourseMonitoringAutomationAttempt(input: {
  courseId: string;
  incidentId?: string | null;
  message: string;
  source?: CourseMonitoringEventSource;
  runtimeVersion?: string | null;
  deploymentSha?: string | null;
  audit?: Prisma.InputJsonObject;
  now?: Date;
}) {
  if (!hasMonitoringModels(prisma)) {
    return null;
  }
  return prisma.courseMonitoringEvent.create({
    data: {
      courseId: input.courseId,
      incidentId: input.incidentId,
      eventType: input.deploymentSha
        ? "DEPLOYMENT_VERIFIED"
        : "AUTOMATION_ATTEMPTED",
      source: input.source ?? "COURSE_SUPPORT_RESPONDER",
      message: sanitizeMonitoringMessage(input.message),
      runtimeVersion: normalizeRuntimeVersion(input.runtimeVersion),
      deploymentSha: normalizeDeploymentSha(input.deploymentSha),
      audit: input.audit,
      occurredAt: input.now ?? new Date(),
    },
  });
}

export async function recordCourseMonitoringPlaybookTransition(
  input: Omit<AutomationPlaybookEventInput, "cycle" | "observedAt"> & {
    courseId: string;
    incidentId?: string | null;
    source?: CourseMonitoringEventSource;
    idempotencyKey?: string | null;
    now?: Date;
    browserPersistenceFence?: CourseSupportBrowserPersistenceFence;
    expectedProviderSnapshotFingerprint?: string;
    expectedIncidentCycle?: number;
    onBeforeSourceWrite?: (
      transaction: Prisma.TransactionClient,
    ) => Promise<void>;
  },
) {
  if (!hasMonitoringModels(prisma)) {
    return null;
  }
  const now = input.now ?? new Date();
  const idempotencyKey = normalizeMonitoringIdempotencyKey(
    input.idempotencyKey,
  );
  return runSerializedCourseMonitoringWrite(
    input.courseId,
    async (transaction) => {
      await input.onBeforeSourceWrite?.(transaction);
      if (input.browserPersistenceFence) {
        await runCourseSupportBrowserPersistenceWrite({
          transaction,
          fence: input.browserPersistenceFence,
          runtimeVersion: input.runtimeVersion,
          mutate: async () => undefined,
        });
      }
      if (input.expectedProviderSnapshotFingerprint !== undefined) {
        if (
          !/^[a-f0-9]{64}$/u.test(input.expectedProviderSnapshotFingerprint)
        ) {
          return null;
        }
        await transaction.$queryRaw(
          Prisma.sql`SELECT "id"
                     FROM "Course"
                     WHERE "id" = ${input.courseId}
                     FOR UPDATE`,
        );
        const currentCourse = await transaction.course.findUnique({
          where: { id: input.courseId },
        });
        if (
          !currentCourse ||
          buildCourseSupportProviderSnapshotFingerprint(currentCourse) !==
            input.expectedProviderSnapshotFingerprint
        ) {
          return null;
        }
      }
      const incident = await transaction.courseSupportIncident.findUnique({
        where: { courseId: input.courseId },
        select: {
          id: true,
          cycle: true,
          revision: true,
          status: true,
          resolution: true,
          attemptLedger: true,
          confirmedAt: true,
          firstSeenAt: true,
          lastSeenAt: true,
        },
      });
      if (!incident || (input.incidentId && input.incidentId !== incident.id)) {
        throw new Error(
          "A current durable course incident is required to record playbook proof.",
        );
      }
      // A result can reopen an incident before its caller records the stage.
      // Never append an old attempt to the newly opened cycle's ledger.
      if (input.expectedIncidentCycle !== undefined &&
          input.expectedIncidentCycle !== incident.cycle) {
        return null;
      }
      if (input.transition === "SUCCEEDED") {
        const monitoringStatus =
          await transaction.courseMonitoringStatus.findUnique({
            where: { courseId: input.courseId },
            select: { lastFailureAt: true },
          });
        const recoveryFenceAt = [
          monitoringStatus?.lastFailureAt,
          incident.confirmedAt,
          incident.lastSeenAt,
        ].reduce<Date | null>((latest, value) => {
          if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
            return latest;
          }
          return !latest || value > latest ? value : latest;
        }, null);
        if (recoveryFenceAt && now <= recoveryFenceAt) {
          return null;
        }
      }
      if (input.transition === "FACTUAL_FINAL") {
        const confirmationAt = incident.confirmedAt ??
          (incident.cycle === 1 ? incident.firstSeenAt : null);
        const currentLedger = parseAutomationPlaybookLedger(incident.attemptLedger);
        const latestLedgerAt = currentLedger?.events.at(-1)?.observedAt;
        if (
          !Number.isSafeInteger(input.expectedIncidentCycle) ||
          (input.expectedIncidentCycle ?? 0) <= 0 ||
          input.expectedIncidentCycle !== incident.cycle ||
          !Number.isFinite(now.getTime()) ||
          now.getTime() > Date.now() ||
          !(confirmationAt instanceof Date) ||
          !Number.isFinite(confirmationAt.getTime()) ||
          !(incident.lastSeenAt instanceof Date) ||
          !Number.isFinite(incident.lastSeenAt.getTime()) ||
          now < confirmationAt || now < incident.lastSeenAt ||
          (incident.attemptLedger !== null && !currentLedger) ||
          (latestLedgerAt && now.getTime() < Date.parse(latestLedgerAt))
        ) {
          return null;
        }
        const monitoringStatus =
          await transaction.courseMonitoringStatus.findUnique({
            where: { courseId: input.courseId },
            select: { lastSuccessfulAt: true, lastFailureAt: true },
          });
        if (
          [monitoringStatus?.lastSuccessfulAt, monitoringStatus?.lastFailureAt]
            .some((observedAt) => observedAt instanceof Date && now <= observedAt)
        ) {
          return null;
        }
      }
      if (idempotencyKey) {
        const replay = await transaction.courseMonitoringEvent.findUnique({
          where: { idempotencyKey },
          select: { courseId: true },
        });
        if (replay) {
          if (replay.courseId !== input.courseId) {
            throw new Error(
              "The playbook idempotency key belongs to another course.",
            );
          }
          const assessment = assessAutomationPlaybook(
            incident.attemptLedger,
            incident.cycle,
          );
          return {
            replayed: true,
            incidentId: incident.id,
            incidentRevision: incident.revision,
            ledger: incident.attemptLedger,
            assessment,
          };
        }
      }
      if (incident.status === "RESOLVED") {
        // A successful search check can restore monitoring and resolve this
        // incident before its optional playbook result is appended. The
        // monitoring resolution is stronger evidence, so the stale success
        // transition has nothing left to write. Other resolved incidents
        // remain a hard fence.
        if (
          incident.resolution === "MONITORING_RESTORED" &&
          input.source === "SEARCH_WORKFLOW" &&
          input.incidentId === incident.id &&
          input.expectedIncidentCycle === incident.cycle &&
          (input.transition === "STARTED" || input.transition === "SUCCEEDED") &&
          ((input.readPath === "TYPED_PROVIDER_ADAPTER" &&
            input.evidenceKind === "PROVIDER_RESPONSE") ||
            (input.readPath === "LOCAL_READER" &&
              input.evidenceKind === "LOCAL_READER_RESULT"))
        ) {
          return null;
        }
        throw new Error(
          "A resolved incident cannot receive automated playbook proof.",
        );
      }

      const ledger = appendAutomationPlaybookEvent(incident.attemptLedger, {
        stage: input.stage,
        transition: input.transition,
        readPath: input.readPath,
        evidenceKind: input.evidenceKind,
        failureFingerprint: input.failureFingerprint,
        runtimeVersion: input.runtimeVersion,
        failureClass: input.failureClass,
        providerExecution: input.providerExecution,
        skipReason: input.skipReason,
        factualDisposition: input.factualDisposition,
        technicalReason: input.technicalReason,
        note: input.note,
        cycle: incident.cycle,
        observedAt: now,
      });
      const assessment = assessAutomationPlaybook(ledger, incident.cycle);
      const updated = await transaction.courseSupportIncident.updateMany({
        where: {
          id: incident.id,
          cycle: incident.cycle,
          revision: incident.revision,
          status: { not: "RESOLVED" },
        },
        data: {
          attemptLedger: serializeAutomationPlaybookLedger(ledger),
          revision: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new Error(
          "The course incident changed while playbook proof was appended.",
        );
      }
      await transaction.courseMonitoringEvent.create({
        data: {
          courseId: input.courseId,
          incidentId: incident.id,
          eventType: "AUTOMATION_ATTEMPTED",
          source: input.source ?? "COURSE_SUPPORT_RESPONDER",
          failureFingerprint: input.failureFingerprint,
          readPath: input.readPath,
          message: sanitizeMonitoringMessage(input.note),
          runtimeVersion: normalizeRuntimeVersion(input.runtimeVersion),
          idempotencyKey,
          occurredAt: now,
          audit: {
            playbookVersion: ledger.version,
            cycle: incident.cycle,
            stage: input.stage,
            transition: input.transition,
            providerExecution: input.providerExecution ?? null,
            conclusion: assessment.conclusion,
            exhausted: isAutomationPlaybookExhausted(ledger, incident.cycle),
            customerDataIncluded: false,
          },
        },
      });
      return {
        replayed: false,
        incidentId: incident.id,
        incidentRevision: incident.revision + 1,
        ledger,
        assessment,
      };
    },
  );
}

const RENDERED_VENUE_IDENTITY_REVALIDATION = "rendered-venue-identity-v1";
const GENERIC_COURSE_NEARBY_IDENTITY_REVALIDATION = "generic-course-google-transport-source-search-v6";
const PRIOR_GENERIC_COURSE_NEARBY_IDENTITY_REVALIDATION = "generic-course-published-source-search-v5";
const SHARED_FOREUP_CONFIGURATION_REVALIDATION = "shared-foreup-schedules-v1";
const genericIdentityRevalidationInclude = {
  course: { include: { monitoringStatus: true } },
} as const;
type GenericIdentityRevalidationIncident = Prisma.CourseSupportIncidentGetPayload<{
  include: typeof genericIdentityRevalidationInclude;
}>;

export function canRevalidateGenericCourseNearbyIdentity(incident: GenericIdentityRevalidationIncident) {
  const course = incident.course;
  const sourceUnverifiedFinal = incident.status === "RESOLVED" &&
    incident.resolution === "SOURCE_UNVERIFIED" && incident.resolvedAt !== null &&
    incident.decisionAt === null && course?.providerFamilyKey === "SOURCE_MISSING" &&
    !course.website && !course.detectedBookingUrl;
  const expectedState = sourceUnverifiedFinal ? "FINAL_TECHNICAL" : incident.status === "NEEDS_HUMAN"
    ? "ENGINEERING_VERIFICATION_NEEDED" : incident.status === "AUTO_INVESTIGATING"
      ? "AUTO_INVESTIGATING" : null;
  if (!course || !expectedState || incident.activeBatchId !== null ||
      incident.decisionAt !== null ||
      (!sourceUnverifiedFinal && (incident.resolvedAt !== null || incident.resolution !== null)) ||
      incident.confirmedAt === null || !["MISSING_SOURCE", "MISSING_METADATA"].includes(incident.failureClass) ||
      course.monitoringStatus?.state !== expectedState ||
      course.isPublic !== true || course.monitoringMode !== "AUTOMATIC" ||
      !isGenericCourseName(course.name) || !course.googlePlaceId || !course.stateCode ||
      !Number.isFinite(course.latitude) || !Number.isFinite(course.longitude) ||
      (!course.city && !/\b\d{5}(?:-\d{4})?\b/u.test(course.address ?? "")) ||
      (!sourceUnverifiedFinal &&
        assessAutomationPlaybook(incident.attemptLedger, incident.cycle).conclusion !== "UNRESOLVED_EXHAUSTED")) {
    return false;
  }
  if (!course.website) return true;
  try {
    const website = new URL(course.website);
    return website.protocol === "https:" && !website.username && !website.password;
  } catch { return false; }
}

async function revalidateGenericCourseNearbyIdentityForDeployment(deploymentSha: string) {
  const candidates = await prisma.courseSupportIncident.findMany({
    where: {status: {in: ["NEEDS_HUMAN", "AUTO_INVESTIGATING", "RESOLVED"]}, activeBatchId: null, decisionAt: null,
      OR: [{resolvedAt: null, resolution: null},
        {status: "RESOLVED", resolution: "SOURCE_UNVERIFIED", resolvedAt: {not: null}}],
      failureClass: {in: ["MISSING_SOURCE", "MISSING_METADATA"]},
      course: {is: {isPublic: true, monitoringMode: "AUTOMATIC",
        name: {in: ["Golf Course", "Golf Club"]}}},
      monitoringEvents: {
        some: {eventType: "REVALIDATION_REQUESTED",
          readPath: PRIOR_GENERIC_COURSE_NEARBY_IDENTITY_REVALIDATION},
        none: {eventType: "REVALIDATION_REQUESTED",
          readPath: GENERIC_COURSE_NEARBY_IDENTITY_REVALIDATION},
      },
    }, include: genericIdentityRevalidationInclude,
    orderBy: [{activeRealSearchCount: "desc"}, {createdAt: "asc"}], take: 30,
  });
  const eligible = candidates.filter(canRevalidateGenericCourseNearbyIdentity);
  let requeued = 0;
  for (const candidate of eligible) {
    const changed = await runSerializedCourseMonitoringWrite(candidate.courseId, async transaction => {
      await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "Course" WHERE "id" = ${candidate.courseId} FOR UPDATE`);
      const incident = await transaction.courseSupportIncident.findUnique({where: {id: candidate.id},
        include: genericIdentityRevalidationInclude});
      if (!incident || !canRevalidateGenericCourseNearbyIdentity(incident)) return false;
      const idempotencyKey = `${GENERIC_COURSE_NEARBY_IDENTITY_REVALIDATION}:${incident.courseId}`;
      if (await transaction.courseMonitoringEvent.findUnique({where: {idempotencyKey}, select: {id: true}})) return false;
      const [clock] = await transaction.$queryRaw<Array<{now: Date}>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
      if (!(clock?.now instanceof Date) || !Number.isFinite(clock.now.getTime()))
        throw new Error("Generic course revalidation database clock unavailable");
      const now = clock.now;
      const status = incident.course.monitoringStatus!;
      const updated = await transaction.courseSupportIncident.updateMany({where: {
        id: incident.id, cycle: incident.cycle, revision: incident.revision, status: incident.status,
        activeBatchId: null, decisionAt: null, resolvedAt: incident.resolvedAt,
        resolution: incident.resolution,
      }, data: {cycle: {increment: 1}, revision: {increment: 1}, status: "AUTO_INVESTIGATING",
        resolvedAt: null, resolution: null,
        confirmedAt: now, humanReviewReason: null, nextReminderAt: null, nextAttemptAt: now,
        escalationDeadlineAt: getCourseMonitoringEscalationDeadline(now, incident.activeRealSearchCount),
        latestMessage: "The corrected public place lookup can now check the official source; discovery is queued.",
      }});
      if (updated.count !== 1) return false;
      const updatedStatus = await transaction.courseMonitoringStatus.updateMany({where: {
        courseId: incident.courseId, revision: status.revision, state: status.state,
      }, data: {state: "AUTO_INVESTIGATING", stateChangedAt: now, nextAutomaticAttemptAt: now,
        revalidationRequestedAt: now, revision: {increment: 1}}});
      if (updatedStatus.count !== 1) throw new Error("Generic course revalidation lost monitoring ownership");
      await transaction.courseMonitoringEvent.create({data: {
        courseId: incident.courseId, incidentId: incident.id, eventType: "REVALIDATION_REQUESTED",
        source: "RECOVERY_CRON", readPath: GENERIC_COURSE_NEARBY_IDENTITY_REVALIDATION,
        idempotencyKey, failureFingerprint: incident.failureFingerprint,
        fromState: status.state, toState: "AUTO_INVESTIGATING", occurredAt: now,
        message: "The corrected public place lookup can now corroborate a nearby official course source.",
        audit: {action: "relevant_discovery_implementation_changed",
          implementation: GENERIC_COURSE_NEARBY_IDENTITY_REVALIDATION, deploymentSha,
          priorCycle: incident.cycle, cycle: incident.cycle + 1,
          preservesPriorAttemptEvents: true, customerDataIncluded: false},
      }});
      return true;
    });
    if (changed) requeued += 1;
  }
  return {considered: eligible.length, requeued, retainedAuthoritativeFinals: 0};
}
const renderedIdentityRevalidationInclude = {
  course: { include: {
    monitoringStatus: true,
    automationDiscoveries: { orderBy: { createdAt: "desc" }, take: 1 },
  } },
} as const;
type RenderedIdentityRevalidationIncident = Prisma.CourseSupportIncidentGetPayload<{
  include: typeof renderedIdentityRevalidationInclude;
}>;

export function canRevalidateRenderedVenueIdentity(incident: RenderedIdentityRevalidationIncident) {
  if (!incident.course) return false;
  const course = incident.course;
  const state = course.monitoringStatus;
  const discovery = course.automationDiscoveries[0];
  const evidence = asMonitoringJsonRecord(discovery?.evidence);
  const browser = asMonitoringJsonRecord(evidence?.browserInvestigation);
  const pages = browser?.sameOriginPages;
  if (incident.status !== "NEEDS_HUMAN" || incident.activeBatchId !== null ||
    incident.decisionAt !== null || incident.resolvedAt !== null || incident.resolution !== null ||
    incident.confirmedAt === null || course.isPublic !== true || course.monitoringMode !== "AUTOMATIC" ||
    !course.address || !course.city || !course.stateCode || !course.timeZone ||
    !/golf\s+(?:club|course)\s+(?:and|&)\s+event\s+(?:center|centre|venue)$/iu.test(course.name) ||
    state?.state !== "ENGINEERING_VERIFICATION_NEEDED" ||
    !["MISSING_SOURCE", "MISSING_METADATA"].includes(incident.failureClass) ||
    !discovery || discovery.createdAt < incident.confirmedAt || discovery.status !== "INSPECTED" ||
    discovery.detectedPlatform !== "UNKNOWN" || discovery.apiMetadata !== null ||
    browser?.mode !== "RENDERED" || browser.incidentCycle !== incident.cycle ||
    browser.providerSnapshotFingerprint !== buildCourseSupportProviderSnapshotFingerprint(course) ||
    !Array.isArray(pages) || pages.length === 0 ||
    !pages.every((page) => {
      const item = asMonitoringJsonRecord(page);
      return item?.identityStatus === "CONFLICT" && item.localityCorroborated === true &&
        item.trustedForCourse === false && item.interactionBlocked === false;
    }) ||
    assessAutomationPlaybook(incident.attemptLedger, incident.cycle).conclusion !== "UNRESOLVED_EXHAUSTED") {
    return false;
  }
  try {
    const website = new URL(course.website ?? "");
    const observed = new URL(String(evidence?.finalUrl ?? ""));
    return website.protocol === "https:" && observed.origin === website.origin &&
      !website.username && !website.password && !observed.username && !observed.password;
  } catch { return false; }
}

async function revalidateRenderedVenueIdentityForDeployment(deploymentSha: string) {
  const candidates = await prisma.courseSupportIncident.findMany({
    where: { status: "NEEDS_HUMAN", activeBatchId: null, decisionAt: null, resolvedAt: null, resolution: null,
      failureClass: { in: ["MISSING_SOURCE", "MISSING_METADATA"] },
      course: { is: { isPublic: true, monitoringMode: "AUTOMATIC", OR:
        ["Event Center", "Event Centre", "Event Venue"].map(suffix => ({ name: { endsWith: suffix, mode: "insensitive" as const } })),
      } },
      monitoringEvents: { none: { eventType: "REVALIDATION_REQUESTED", readPath: RENDERED_VENUE_IDENTITY_REVALIDATION } },
    },
    include: renderedIdentityRevalidationInclude,
    orderBy: [{ activeRealSearchCount: "desc" }, { createdAt: "asc" }], take: 5,
  });
  let requeued = 0;
  const eligible = candidates.filter(canRevalidateRenderedVenueIdentity);
  for (const candidate of eligible) {
    const changed = await runSerializedCourseMonitoringWrite(candidate.courseId, async transaction => {
      await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "Course" WHERE "id" = ${candidate.courseId} FOR UPDATE`);
      const incident = await transaction.courseSupportIncident.findUnique({where: {id: candidate.id}, include: renderedIdentityRevalidationInclude});
      if (!incident || !canRevalidateRenderedVenueIdentity(incident)) return false;
      const idempotencyKey = `${RENDERED_VENUE_IDENTITY_REVALIDATION}:${incident.courseId}`;
      if (await transaction.courseMonitoringEvent.findUnique({where: {idempotencyKey}, select: {id: true}})) return false;
      const [clock] = await transaction.$queryRaw<Array<{now: Date}>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
      if (!(clock?.now instanceof Date) || !Number.isFinite(clock.now.getTime())) throw new Error("Discovery revalidation database clock unavailable");
      const now = clock.now;
      const status = incident.course.monitoringStatus!;
      const updated = await transaction.courseSupportIncident.updateMany({where: {
        id: incident.id, cycle: incident.cycle, revision: incident.revision, status: "NEEDS_HUMAN",
        activeBatchId: null, decisionAt: null, resolvedAt: null, resolution: null,
      }, data: {cycle: {increment: 1}, revision: {increment: 1}, status: "AUTO_INVESTIGATING", confirmedAt: now,
        humanReviewReason: null, nextReminderAt: null, nextAttemptAt: now,
        escalationDeadlineAt: getCourseMonitoringEscalationDeadline(now, incident.activeRealSearchCount),
        latestMessage: "An improved official course identity check is available; normal discovery is queued.",
      }});
      if (updated.count !== 1) return false;
      const updatedStatus = await transaction.courseMonitoringStatus.updateMany({where: {
        courseId: incident.courseId, revision: status.revision, state: status.state,
      }, data: {state: "AUTO_INVESTIGATING", stateChangedAt: now, nextAutomaticAttemptAt: now,
        revalidationRequestedAt: now, revision: {increment: 1},
      }});
      if (updatedStatus.count !== 1) throw new Error("Discovery revalidation lost monitoring ownership");
      await transaction.courseMonitoringEvent.create({data: {
        courseId: incident.courseId, incidentId: incident.id, eventType: "REVALIDATION_REQUESTED", source: "RECOVERY_CRON",
        readPath: RENDERED_VENUE_IDENTITY_REVALIDATION, idempotencyKey, failureFingerprint: incident.failureFingerprint,
        fromState: status.state, toState: "AUTO_INVESTIGATING", occurredAt: now,
        message: "The deployed identity parser now handles locally corroborated event-venue course names.",
        audit: {action: "relevant_discovery_implementation_changed", implementation: RENDERED_VENUE_IDENTITY_REVALIDATION,
          deploymentSha, discoveryId: incident.course.automationDiscoveries[0]!.id,
          priorCycle: incident.cycle, cycle: incident.cycle + 1, preservesPriorAttemptEvents: true, customerDataIncluded: false},
      }});
      return true;
    });
    if (changed) requeued += 1;
  }
  return {considered: eligible.length, requeued, retainedAuthoritativeFinals: 0};
}

export function canRevalidateSharedForeupConfiguration(incident: RenderedIdentityRevalidationIncident) {
  const course = incident.course;
  const status = course?.monitoringStatus;
  const discovery = course?.automationDiscoveries[0];
  const evidence = asMonitoringJsonRecord(discovery?.evidence);
  const browser = asMonitoringJsonRecord(evidence?.browserInvestigation);
  if (!course || incident.status !== "NEEDS_HUMAN" || incident.kind !== "NEEDS_ADAPTER" ||
    incident.failureClass !== "MISSING_SOURCE" || incident.humanReviewReason !== "SOURCE_UNVERIFIED" ||
    incident.activeBatchId !== null || incident.decisionAt !== null ||
    incident.resolvedAt !== null || incident.resolution !== null || incident.confirmedAt === null ||
    course.name !== "Columbia Bridges" || course.isPublic !== true ||
    course.monitoringMode !== "AUTOMATIC" || course.providerFamilyKey !== "SOURCE_MISSING" ||
    course.detectedBookingUrl !== null || !course.googlePlaceId ||
    course.stateCode !== "IL" || !/\b62236\b/u.test(course.address ?? "") ||
    status?.state !== "ENGINEERING_VERIFICATION_NEEDED" ||
    !discovery || discovery.createdAt < incident.confirmedAt ||
    discovery.status !== "INSPECTED" || discovery.detectedPlatform !== "UNKNOWN" ||
    discovery.apiMetadata !== null || evidence?.learnedFrom !== "browser-visible-links" ||
    browser?.mode !== "INDEPENDENT" || browser.incidentCycle !== incident.cycle ||
    browser.providerSnapshotFingerprint !== buildCourseSupportProviderSnapshotFingerprint(course) ||
    !Array.isArray(browser.sameOriginPages) || browser.sameOriginPages.length < 1 ||
    !Array.isArray(browser.bookingDestinations) || browser.bookingDestinations.length !== 0 ||
    assessAutomationPlaybook(incident.attemptLedger, incident.cycle).conclusion !== "UNRESOLVED_EXHAUSTED") {
    return false;
  }
  try {
    const website = new URL(course.website ?? "");
    return website.protocol === "https:" && website.hostname === "www.columbiagolfclub.net" &&
      website.pathname === "/" && !website.search && !website.hash &&
      !website.username && !website.password;
  } catch { return false; }
}

async function revalidateSharedForeupConfigurationForDeployment(deploymentSha: string) {
  const candidates = await prisma.courseSupportIncident.findMany({
    where: { status: "NEEDS_HUMAN", kind: "NEEDS_ADAPTER", failureClass: "MISSING_SOURCE",
      humanReviewReason: "SOURCE_UNVERIFIED", activeBatchId: null, decisionAt: null,
      resolvedAt: null, resolution: null,
      course: { is: { name: "Columbia Bridges", monitoringMode: "AUTOMATIC" } },
      monitoringEvents: { none: { eventType: "REVALIDATION_REQUESTED",
        readPath: SHARED_FOREUP_CONFIGURATION_REVALIDATION } },
    }, include: renderedIdentityRevalidationInclude, take: 1,
  });
  let requeued = 0;
  const eligible = candidates.filter(canRevalidateSharedForeupConfiguration);
  for (const candidate of eligible) {
    const changed = await runSerializedCourseMonitoringWrite(candidate.courseId, async transaction => {
      await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "Course" WHERE "id" = ${candidate.courseId} FOR UPDATE`);
      const incident = await transaction.courseSupportIncident.findUnique({
        where: { id: candidate.id }, include: renderedIdentityRevalidationInclude,
      });
      if (!incident || !canRevalidateSharedForeupConfiguration(incident)) return false;
      const idempotencyKey = `${SHARED_FOREUP_CONFIGURATION_REVALIDATION}:${incident.courseId}`;
      if (await transaction.courseMonitoringEvent.findUnique({ where: { idempotencyKey }, select: { id: true } })) return false;
      const [clock] = await transaction.$queryRaw<Array<{now: Date}>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
      if (!(clock?.now instanceof Date) || !Number.isFinite(clock.now.getTime()))
        throw new Error("Shared ForeUp revalidation database clock unavailable");
      const now = clock.now;
      const state = incident.course.monitoringStatus!;
      const updated = await transaction.courseSupportIncident.updateMany({ where: {
        id: incident.id, cycle: incident.cycle, revision: incident.revision, status: "NEEDS_HUMAN",
        activeBatchId: null, decisionAt: null, resolvedAt: null, resolution: null,
      }, data: { cycle: { increment: 1 }, revision: { increment: 1 }, status: "AUTO_INVESTIGATING",
        confirmedAt: now, humanReviewReason: null, nextReminderAt: null, nextAttemptAt: now,
        escalationDeadlineAt: getCourseMonitoringEscalationDeadline(now, incident.activeRealSearchCount),
        latestMessage: "A new public shared-course schedule reader is available; verification is queued.",
      } });
      if (updated.count !== 1) return false;
      const updatedStatus = await transaction.courseMonitoringStatus.updateMany({ where: {
        courseId: incident.courseId, revision: state.revision, state: state.state,
      }, data: { state: "AUTO_INVESTIGATING", stateChangedAt: now,
        nextAutomaticAttemptAt: now, revalidationRequestedAt: now, revision: { increment: 1 },
      } });
      if (updatedStatus.count !== 1) throw new Error("Shared ForeUp revalidation lost monitoring ownership");
      await transaction.courseMonitoringEvent.create({ data: {
        courseId: incident.courseId, incidentId: incident.id, eventType: "REVALIDATION_REQUESTED",
        source: "RECOVERY_CRON", readPath: SHARED_FOREUP_CONFIGURATION_REVALIDATION,
        idempotencyKey, failureFingerprint: incident.failureFingerprint,
        fromState: state.state, toState: "AUTO_INVESTIGATING", occurredAt: now,
        message: "The deployed responder can now read a distinct public schedule from the retained official booking link.",
        audit: { action: "relevant_discovery_implementation_changed",
          implementation: SHARED_FOREUP_CONFIGURATION_REVALIDATION, deploymentSha,
          discoveryId: incident.course.automationDiscoveries[0]!.id,
          priorCycle: incident.cycle, cycle: incident.cycle + 1,
          preservesPriorAttemptEvents: true, customerDataIncluded: false },
      } });
      return true;
    });
    if (changed) requeued += 1;
  }
  return { considered: eligible.length, requeued, retainedAuthoritativeFinals: 0 };
}

export async function revalidateCoursesForSourceQueryChange(deploymentSha: string) {
  return revalidateSourceQueries(deploymentSha, {
    getCourseMonitoringEscalationDeadline, runSerializedCourseMonitoringWrite,
  });
}

export async function revalidateHumanReviewCoursesForDeployment(input: {
  deploymentSha?: string | null;
  now?: Date;
}) {
  const deploymentSha = normalizeDeploymentSha(input.deploymentSha);
  if (!deploymentSha || !hasMonitoringModels(prisma)) {
    return {
      considered: 0,
      requeued: 0,
      retainedAuthoritativeFinals: 0,
    };
  }

  const now = input.now ?? new Date();
  await prisma.automationRun.upsert({
    where: { id: `cm_deploy_${deploymentSha}` },
    create: {
      id: `cm_deploy_${deploymentSha}`,
      promptVersion: DEPLOYMENT_REVALIDATION_PROMPT_VERSION,
      kind: "MAINTENANCE",
      status: "COMPLETED",
      runtimeVersion: deploymentSha,
      auditSchemaVersion: 1,
      audit: {
        customerDataIncluded: false,
      },
      startedAt: now,
      completedAt: now,
      outcome: "deployment_observed",
      notes:
        "Recorded the deployed runtime boundary without reopening unchanged course investigations.",
    },
    update: {},
    select: { id: true },
  });
  const identity = await revalidateRenderedVenueIdentityForDeployment(deploymentSha);
  const genericIdentity = await revalidateGenericCourseNearbyIdentityForDeployment(deploymentSha);
  const sharedForeup = await revalidateSharedForeupConfigurationForDeployment(deploymentSha);
  const sourceQuery = await revalidateCoursesForSourceQueryChange(deploymentSha);
  return {
    considered: identity.considered + genericIdentity.considered + sharedForeup.considered + sourceQuery.considered,
    requeued: identity.requeued + genericIdentity.requeued + sharedForeup.requeued + sourceQuery.requeued,
    retainedAuthoritativeFinals: identity.retainedAuthoritativeFinals + genericIdentity.retainedAuthoritativeFinals + sharedForeup.retainedAuthoritativeFinals + sourceQuery.retainedAuthoritativeFinals,
  };
}

/** Called under the course writer lock after the original owner's closeout proof. */
export async function parkCourseSupportIncidentAfterEndedDemand(
  transaction: Prisma.TransactionClient,
  input: { incidentId: string; courseId: string; cycle: number; batchId: string; now: Date },
) {
  const [incident, status] = await Promise.all([
    transaction.courseSupportIncident.findFirst({
      where: {
        id: input.incidentId, courseId: input.courseId, cycle: input.cycle,
        activeBatchId: input.batchId, status: { in: ["AUTO_INVESTIGATING", "NEEDS_HUMAN"] },
        resolution: null, resolvedAt: null, decisionAt: null,
      },
      select: { status: true, revision: true, failureFingerprint: true },
    }),
    transaction.courseMonitoringStatus.findUnique({
      where: { courseId: input.courseId },
      select: { state: true, revision: true },
    }),
  ]);
  if (!incident || !status ||
      !["UNKNOWN", "DEGRADED_RETRYING", "AUTO_INVESTIGATING", "ENGINEERING_VERIFICATION_NEEDED"].includes(status.state)) return false;

  const parked = await transaction.courseSupportIncident.updateMany({
    where: {
      id: input.incidentId, revision: incident.revision, cycle: input.cycle,
      status: incident.status, activeBatchId: input.batchId,
    },
    data: {
      status: "NEEDS_HUMAN", humanReviewReason: "AUTOMATION_STALLED", activeBatchId: null,
      activeRealSearchCount: 0, earliestTargetDate: null,
      escalatedAt: input.now, nextReminderAt: null, nextAttemptAt: null,
      nextAction: "Wait for a new saved alert or materially changed provider evidence before starting another repair.",
      revision: { increment: 1 },
    },
  });
  if (parked.count !== 1) return false;
  const monitoringParked = await transaction.courseMonitoringStatus.updateMany({
    where: { courseId: input.courseId, revision: status.revision, state: status.state },
    data: {
      state: "ENGINEERING_VERIFICATION_NEEDED", stateChangedAt: input.now,
      nextAutomaticAttemptAt: null, revalidationRequestedAt: null, revision: { increment: 1 },
    },
  });
  if (monitoringParked.count !== 1) throw new Error("Monitoring changed while ended demand was closed.");
  await appendMonitoringEvent(transaction, {
    courseId: input.courseId, incidentId: input.incidentId, eventType: "HUMAN_REVIEW_REQUESTED",
    source: "COURSE_SUPPORT_RESPONDER", fromState: status.state, toState: "ENGINEERING_VERIFICATION_NEEDED",
    failureFingerprint: incident.failureFingerprint, occurredAt: input.now,
    message: "The original alert completed without a verified repair result. No active alert remains for this course.",
    idempotencyKey: `ended-demand:${input.batchId}:${input.cycle}`,
    audit: {
      reason: "ORIGINAL_DEMAND_ENDED", batchId: input.batchId, cycle: input.cycle,
      activeDemand: false, customerState: "NEEDS_HUMAN_REVIEW", automationStalled: true,
      parkedUntilMaterialChange: true, customerDataIncluded: false,
    },
  });
  return true;
}

async function reopenCourseSupportForNewDemand(
  transaction: Prisma.TransactionClient,
  input: {
    incident: DeadlineIncidentSnapshot & { decisionAt: Date | null }; status: DeadlineMonitoringStatusSnapshot;
    courseTimeZone: string; searchId: string; parkedAt: Date; now: Date;
  },
) {
  const { incident, status } = input;
  if (incident.activeBatchId || incident.decisionAt || incident.resolvedAt || incident.resolution) return false;
  const preferenceScope = courseMonitoringPreferenceTarget({ courseId: incident.courseId });
  const search = await transaction.teeSearch.findFirst({
    where: {
      id: input.searchId, status: "ACTIVE", mode: "OUTDOOR",
      trafficClass: { notIn: [...syntheticWebsiteTrafficClasses] },
      preferences: { some: preferenceScope },
    },
    select: {
      id: true, createdAt: true, setupStartedAt: true, date: true, endTime: true,
      preferences: { where: preferenceScope, take: 1, select: { id: true, offeringId: true } },
    },
  });
  const preference = search?.preferences[0];
  if (!search || !preference) return false;
  const startedAt = readCourseSetupStartedAt(search);
  if (startedAt <= input.parkedAt || startedAt > input.now || !isSearchWindowActive({
    date: search.date, endTime: search.endTime, courseTimeZones: [input.courseTimeZone],
    fallbackTimeZone: input.courseTimeZone, now: input.now,
  })) return false;
  const receipt = await transaction.courseSetupReceipt.findFirst({
    where: {
      preferenceId: preference.id, courseId: incident.courseId, offeringId: preference.offeringId, startedAt, legacy: false,
      OR: [{ outcome: null }, { outcome: "UNCONFIRMED" }],
    },
    select: { id: true },
  });
  if (!receipt) return false;

  const incidentUpdated = await transaction.courseSupportIncident.updateMany({
    where: {
      id: incident.id, cycle: incident.cycle, revision: incident.revision,
      status: "NEEDS_HUMAN", activeBatchId: null, humanReviewReason: "AUTOMATION_STALLED", nextAttemptAt: null,
    },
    data: {
      cycle: { increment: 1 }, status: "AUTO_INVESTIGATING", humanReviewReason: null,
      firstAffectedSearchId: search.id, firstSeenAt: startedAt, lastSeenAt: input.now,
      escalatedAt: null, nextReminderAt: null, nextAttemptAt: input.now,
      escalationDeadlineAt: getCourseMonitoringEscalationDeadline(startedAt, 1),
      ownerNotifiedAt: null, escalationNotifiedAt: null, confirmedAt: null, lastAttemptAt: null, attemptCount: 0,
      engineeringOnly: false, activeRealSearchCount: 1, earliestTargetDate: search.date,
      nextAction: "Check the current saved request with the bounded public-reader playbook.",
      revision: { increment: 1 },
    },
  });
  if (incidentUpdated.count !== 1) return false;
  const monitoringUpdated = await transaction.courseMonitoringStatus.updateMany({
    where: { courseId: incident.courseId, revision: status.revision, state: status.state },
    data: {
      state: "AUTO_INVESTIGATING", stateChangedAt: input.now, firstDegradedAt: startedAt,
      nextAutomaticAttemptAt: input.now, revalidationRequestedAt: null, revision: { increment: 1 },
    },
  });
  if (monitoringUpdated.count !== 1) throw new Error("Monitoring changed while fresh course demand was opened.");
  await appendMonitoringEvent(transaction, {
    courseId: incident.courseId, incidentId: incident.id, eventType: "REVALIDATION_REQUESTED",
    source: "SEARCH_WORKFLOW", fromState: status.state, toState: "AUTO_INVESTIGATING",
    failureFingerprint: incident.failureFingerprint, occurredAt: input.now,
    message: "A newly saved, still-open course request started a fresh repair cycle.",
    idempotencyKey: `fresh-demand:${receipt.id}`,
    audit: { reason: "NEW_SAVED_DEMAND", priorCycle: incident.cycle, cycle: incident.cycle + 1, customerDataIncluded: false },
  });
  return true;
}

export async function reconcileCourseMonitoringDeadlines(input: {
  courseIds?: string[];
  demandSearchId?: string;
  onEvidenceOverflow?: (courseId: string) => void;
  now?: Date;
  source?: Extract<
    CourseMonitoringEventSource,
    "SEARCH_WORKFLOW" | "RECOVERY_CRON"
  >;
}) {
  const now = input.now ?? new Date();
  if (!hasMonitoringModels(prisma)) {
    return {
      checked: 0,
      escalated: 0,
      retrying: 0,
      humanReviewIncidentIds: [] as string[],
      parkedIncidentIds: [] as string[],
    };
  }
  const courseIds = [...new Set(input.courseIds?.filter(Boolean) ?? [])];
  if (input.courseIds && courseIds.length === 0) {
    return {
      checked: 0,
      escalated: 0,
      retrying: 0,
      humanReviewIncidentIds: [] as string[],
      parkedIncidentIds: [] as string[],
    };
  }
  const candidates = await prisma.courseSupportIncident.findMany({
    where: {
      OR: [
        {
          status: "AUTO_INVESTIGATING",
          OR: [
            {
              humanReviewReason: null,
              escalationDeadlineAt: { lte: now },
            },
            { humanReviewReason: { not: null } },
            {
              course: {
                monitoringStatus: {
                  is: { state: "ENGINEERING_VERIFICATION_NEEDED" },
                },
              },
            },
          ],
        },
        {
          status: "NEEDS_HUMAN",
        },
      ],
      /*
       * NEEDS_HUMAN rows are included so stale pre-fence writes cannot wait
       * six hours before their missing current/prior playbook proof is healed.
       */
      AND: [
        {
          OR: [
            { escalationDeadlineAt: { lte: now } },
            { status: "NEEDS_HUMAN" },
            { humanReviewReason: { not: null } },
            {
              course: {
                monitoringStatus: {
                  is: { state: "ENGINEERING_VERIFICATION_NEEDED" },
                },
              },
            },
          ],
        },
      ],
      ...(courseIds.length > 0 ? { courseId: { in: courseIds } } : {}),
    },
    select: { courseId: true },
  });
  let escalated = 0;
  let retrying = 0;
  const humanReviewIncidentIds: string[] = [];
  const parkedIncidentIds: string[] = [];
  for (const candidate of candidates) {
    const outcome = await reconcileCourseMonitoringDeadline({
      courseId: candidate.courseId,
      demandSearchId: input.demandSearchId,
      now,
      source: input.source ?? "RECOVERY_CRON",
    }).catch((error: unknown) => {
      // The ownership transaction rolled back. Keep the batch fenced and
      // leave all evidence intact. A historical repair must not abort the
      // new alert or prevent independent courses from being checked.
      if (!(error instanceof CourseSupportEvidenceOverflowError) ||
          (input.source !== "SEARCH_WORKFLOW" && !input.onEvidenceOverflow)) {
        throw error;
      }
      input.onEvidenceOverflow?.(candidate.courseId);
      console.warn("[monitoring:repair-history-overflow]", { courseId: candidate.courseId });
      return null;
    });
    if (!outcome) continue;
    if (outcome.outcome === "NEEDS_HUMAN") {
      escalated += 1;
    }
    if (outcome.outcome === "RETRYING") {
      retrying += 1;
    }
    if (
      outcome.outcome === "RETAINED_PARKED" ||
      ("parkedUntilMaterialChange" in outcome &&
        outcome.parkedUntilMaterialChange === true)
    ) {
      parkedIncidentIds.push(outcome.incidentId);
    }
    if (
      (outcome.outcome === "NEEDS_HUMAN" ||
        outcome.outcome === "RETAINED_HUMAN" ||
        outcome.outcome === "RETAINED_PARKED") &&
      outcome.incidentId
    ) {
      humanReviewIncidentIds.push(outcome.incidentId);
    }
  }
  return {
    checked: candidates.length,
    escalated,
    retrying,
    humanReviewIncidentIds,
    parkedIncidentIds,
  };
}

export async function reconcileCourseMonitoringDeadline(input: {
  courseId: string;
  demandSearchId?: string;
  now: Date;
  source: Extract<
    CourseMonitoringEventSource,
    "SEARCH_WORKFLOW" | "RECOVERY_CRON"
  >;
}) {
  return runSerializedCourseMonitoringWrite(
    input.courseId,
    async (transaction) => {
      const [incident, status, course] = await Promise.all([
        transaction.courseSupportIncident.findUnique({
          where: { courseId: input.courseId },
          select: {
            id: true,
            courseId: true,
            cycle: true,
            confirmedAt: true,
            status: true,
            attemptLedger: true,
            kind: true,
            providerFamilyKey: true,
            failureClass: true,
            failureFingerprint: true,
            humanReviewReason: true,
            escalatedAt: true,
            escalationDeadlineAt: true,
            activeRealSearchCount: true,
            activeBatchId: true,
            activeBatch: {
              select: {
                id: true,
                providerFamilyKey: true,
                failureFingerprint: true,
                baseSha: true,
                releaseSha: true,
                status: true,
                leaseExpiresAt: true,
                heartbeatAt: true,
                completedAt: true,
                deployedAt: true,
                verificationRuntimeHold: true,
                recheckDispatchKey: true,
                recheckDispatchStartedAt: true,
                recheckDispatchedAt: true,
                revision: true,
                ownerAutomationRunId: true,
                ownerThreadId: true,
                ownerAutomationRun: {
                  select: {
                    id: true,
                    kind: true,
                    status: true,
                    completedAt: true,
                    outcome: true,
                    notes: true,
                  },
                },
                summary: true,
                activeIncidents: {
                  orderBy: { id: "asc" },
                  take: MAX_COURSE_SUPPORT_BATCH_INCIDENTS + 1,
                  select: { id: true },
                },
                incidents: {
                  orderBy: [
                    { course: { name: "asc" } },
                    { createdAt: "asc" },
                    { id: "asc" },
                  ],
                  take: MAX_COURSE_SUPPORT_BATCH_INCIDENTS + 1,
                  select: {
                    id: true,
                    createdAt: true,
                    incidentId: true,
                    courseId: true,
                    cycle: true,
                    result: true,
                    proofSnapshot: true,
                    updatedAt: true,
                    verificationRequests: {
                      select: {
                        id: true,
                        batchIncidentId: true,
                        releaseSha: true,
                        runtimeVersion: true,
                        status: true,
                        revision: true,
                        attemptCount: true,
                        startedAt: true,
                        providerSnapshotAt: true,
                        discoveryAttemptedAt: true,
                        discoveryVerifiedAt: true,
                        outcome: true,
                        failureClass: true,
                        evidence: true,
                        lastError: true,
                        providerSnapshotFingerprint: true,
                        nextAttemptAt: true,
                        completedAt: true,
                        createdAt: true,
                        updatedAt: true,
                      },
                    },
                    incident: {
                      select: {
                        id: true,
                        courseId: true,
                        cycle: true,
                        confirmedAt: true,
                        revision: true,
                        updatedAt: true,
                        status: true,
                        kind: true,
                        providerFamilyKey: true,
                        failureClass: true,
                        attemptLedger: true,
                        failureFingerprint: true,
                        humanReviewReason: true,
                        escalatedAt: true,
                        escalationDeadlineAt: true,
                        activeRealSearchCount: true,
                        attemptCount: true,
                        activeBatchId: true,
                        nextAttemptAt: true,
                        nextReminderAt: true,
                        lastSeenAt: true,
                        resolvedAt: true,
                        resolution: true,
                        batchIncidents: {
                          where: { batch: { completedAt: { not: null } } },
                          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                          take: 21,
                          select: {
                            id: true,
                            incidentId: true,
                            courseId: true,
                            cycle: true,
                            batch: {
                              select: {
                                id: true,
                                completedAt: true,
                                summary: true,
                              },
                            },
                          },
                        },
                        _count: {
                          select: {
                            batchIncidents: {
                              where: { batch: { completedAt: { not: null } } },
                            },
                          },
                        },
                      },
                    },
                    course: {
                      select: {
                        id: true,
                        name: true,
                        timeZone: true,
                        website: true,
                        detectedBookingUrl: true,
                        detectedPlatform: true,
                        providerFamilyKey: true,
                        bookingMethod: true,
                        bookingWindowDaysAhead: true,
                        bookingReleaseTimeLocal: true,
                        bookingWindowSource: true,
                        bookingWindowConfidence: true,
                        bookingWindowEvidenceUrl: true,
                        automationEligibility: true,
                        bookingAccessMode: true,
                        automationReason: true,
                        monitoringMode: true,
                        isPublic: true,
                        intelligenceVerifiedAt: true,
                        intelligenceReviewAt: true,
                        intelligenceConfidence: true,
                        bookingMetadata: true,
                        layoutHoleCounts: true,
                        layoutHolesVerifiedAt: true,
                        probes: {
                          where: {
                            outcome: { in: ["MATCH_FOUND", "NO_MATCH"] },
                            observedAt: { lte: input.now },
                            teeSearch: {
                              status: "ACTIVE",
                              mode: "OUTDOOR",
                              trafficClass: {
                                notIn: [...syntheticWebsiteTrafficClasses],
                              },
                            },
                          },
                          orderBy: [{ observedAt: "desc" }, { id: "desc" }],
                          take: 1,
                          select: {
                            outcome: true,
                            observedAt: true,
                            runtimeVersion: true,
                          },
                        },
                        monitoringStatus: {
                          select: {
                            state: true,
                            stateChangedAt: true,
                            lastSuccessfulAt: true,
                            lastFailureAt: true,
                            failureFingerprint: true,
                            nextAutomaticAttemptAt: true,
                            revalidationRequestedAt: true,
                            revision: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            monitoringEvents: {
              where: { eventType: "REVALIDATION_REQUESTED" },
              orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
              take: 20,
              select: {
                id: true,
                eventType: true,
                occurredAt: true,
                failureFingerprint: true,
                audit: true,
              },
            },
            batchIncidents: {
              where: { batch: { completedAt: { not: null } } },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              take: 21,
              select: {
                id: true,
                incidentId: true,
                courseId: true,
                cycle: true,
                result: true,
                proofSnapshot: true,
                verifiedAt: true,
                createdAt: true,
                updatedAt: true,
                verificationRequests: {
                  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                  take: 21,
                  select: {
                    id: true,
                    batchIncidentId: true,
                    releaseSha: true,
                    runtimeVersion: true,
                    status: true,
                    revision: true,
                    attemptCount: true,
                    startedAt: true,
                    outcome: true,
                    failureClass: true,
                    evidence: true,
                    lastError: true,
                    providerSnapshotFingerprint: true,
                    nextAttemptAt: true,
                    completedAt: true,
                    createdAt: true,
                    updatedAt: true,
                  },
                },
                batch: {
                  select: {
                    id: true,
                    status: true,
                    providerFamilyKey: true,
                    failureFingerprint: true,
                    baseSha: true,
                    releaseSha: true,
                    deployedAt: true,
                    createdAt: true,
                    completedAt: true,
                    revision: true,
                    updatedAt: true,
                    summary: true,
                    _count: { select: { incidents: true } },
                  },
                },
              },
            },
            nextAttemptAt: true,
            nextReminderAt: true,
            resolution: true,
            resolvedAt: true,
            decisionAt: true,
            decisionActorId: true,
            decisionNote: true,
            decisionEvidenceUrl: true,
            decisionIdempotencyKey: true,
            lastSeenAt: true,
            revision: true,
            updatedAt: true,
          },
        }),
        transaction.courseMonitoringStatus.findUnique({
          where: { courseId: input.courseId },
          select: {
            state: true,
            stateChangedAt: true,
            lastSuccessfulAt: true,
            lastFailureAt: true,
            failureFingerprint: true,
            nextAutomaticAttemptAt: true,
            revalidationRequestedAt: true,
            revision: true,
          },
        }),
        transaction.course.findUnique({
          where: { id: input.courseId },
          select: {
            timeZone: true,
            website: true,
            detectedBookingUrl: true,
            detectedPlatform: true,
            providerFamilyKey: true,
            bookingMethod: true,
            bookingWindowDaysAhead: true,
            bookingReleaseTimeLocal: true,
            bookingWindowSource: true,
            bookingWindowConfidence: true,
            bookingWindowEvidenceUrl: true,
            automationEligibility: true,
            bookingAccessMode: true,
            automationReason: true,
            monitoringMode: true,
            isPublic: true,
            intelligenceVerifiedAt: true,
            intelligenceReviewAt: true,
            intelligenceConfidence: true,
            bookingMetadata: true,
            layoutHoleCounts: true,
            layoutHolesVerifiedAt: true,
          },
        }),
      ]);
      if (
        !incident ||
        !status ||
        !course ||
        (incident.status !== "AUTO_INVESTIGATING" &&
          incident.status !== "NEEDS_HUMAN")
      ) {
        return {
          outcome: "UNCHANGED" as const,
          incidentId: incident?.id ?? null,
        };
      }
      const currentCycleExhausted = isAutomationPlaybookExhausted(
        incident.attemptLedger,
        incident.cycle,
      );
      const humanReviewProofEstablished =
        isAutomationHumanReviewProofCurrentOrPrior(
          incident.attemptLedger,
          incident.cycle,
        );
      const needsImmediateAutomationRepair =
        status.state === "ENGINEERING_VERIFICATION_NEEDED" &&
        !humanReviewProofEstablished;
      if (
        incident.status === "AUTO_INVESTIGATING" &&
        incident.humanReviewReason === null &&
        (!incident.escalationDeadlineAt ||
          incident.escalationDeadlineAt > input.now) &&
        !needsImmediateAutomationRepair
      ) {
        return { outcome: "UNCHANGED" as const, incidentId: incident.id };
      }

      const playbookAssessment = assessAutomationPlaybook(
        incident.attemptLedger,
        incident.cycle,
      );
      const escalationDeadlineReached = Boolean(
        incident.escalationDeadlineAt &&
        incident.escalationDeadlineAt <= input.now,
      );
      const activeBatch = incident.activeBatch;
      if (activeBatch?.verificationRuntimeHold != null && activeBatch.status === "VERIFYING" && activeBatch.completedAt === null) {
        return { outcome: "OWNED" as const, incidentId: incident.id };
      }
      const liveBatchOwner = Boolean(
        activeBatch &&
        ACTIVE_COURSE_SUPPORT_BATCH_STATUSES.has(activeBatch.status) &&
        activeBatch.completedAt === null &&
        activeBatch.leaseExpiresAt >= input.now,
      );
      const staleBatchNeedsEndpointReconcile = Boolean(
        incident.activeBatchId &&
        activeBatch &&
        !liveBatchOwner &&
        (escalationDeadlineReached ||
          incident.status === "NEEDS_HUMAN" ||
          incident.humanReviewReason !== null ||
          needsImmediateAutomationRepair),
      );
      if (staleBatchNeedsEndpointReconcile && activeBatch) {
        return reconcileStaleBatchOwnershipAtEndpoint(transaction, {
          batch: activeBatch,
          currentCourseId: input.courseId,
          currentIncidentId: incident.id,
          now: input.now,
          source: input.source,
        });
      }

      const recoveryFenceAt = [
        incident.lastSeenAt,
        incident.confirmedAt,
        status.lastSuccessfulAt,
        status.lastFailureAt,
      ].reduce<Date | null>((latest, value) => {
        if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
          return latest;
        }
        return !latest || value > latest ? value : latest;
      }, null);
      const authoritativeResolution =
        status.state === "HEALTHY" &&
        status.lastSuccessfulAt &&
        status.lastSuccessfulAt <= input.now &&
        status.lastSuccessfulAt > incident.lastSeenAt &&
        (!incident.confirmedAt || status.lastSuccessfulAt > incident.confirmedAt) &&
        (!status.lastFailureAt || status.lastSuccessfulAt > status.lastFailureAt)
          ? ("MONITORING_RESTORED" as const)
          : status.state === "FINAL_MANUAL"
            ? ("DIRECT_BOOKING_CLASSIFIED" as const)
            : status.state === "FINAL_IDENTITY"
              ? ("IDENTITY_CLASSIFIED" as const)
              : status.state === "FINAL_TECHNICAL"
                ? ("TECHNICAL_LIMITATION_CLASSIFIED" as const)
                : null;
      if (authoritativeResolution) {
        if (staleBatchNeedsEndpointReconcile && activeBatch) {
          return reconcileStaleBatchOwnershipAtEndpoint(transaction, {
            batch: activeBatch,
            currentCourseId: input.courseId,
            currentIncidentId: incident.id,
            now: input.now,
            source: input.source,
          });
        }
        if (!incident.activeBatchId) {
          const authoritativeEvidenceAt =
            status.state === "HEALTHY" && status.lastSuccessfulAt
              ? status.lastSuccessfulAt
              : incident.lastSeenAt;
          const incidentUpdated =
            await transaction.courseSupportIncident.updateMany({
              where: {
                id: incident.id,
                revision: incident.revision,
                status: incident.status,
                activeBatchId: null,
              },
              data: {
                status: "RESOLVED",
                resolvedAt: input.now,
                resolution: authoritativeResolution,
                resolutionMessage:
                  "Reconciled to the newer authoritative course monitoring state.",
                nextAction: null,
                nextAttemptAt: null,
                nextReminderAt: null,
                lastSeenAt: authoritativeEvidenceAt,
                revision: { increment: 1 },
              },
            });
          if (incidentUpdated.count !== 1) {
            throw new Error(
              "The course incident changed while an authoritative monitoring state was reconciled.",
            );
          }
        }
        return {
          outcome: "AUTHORITATIVE_STATE" as const,
          incidentId: incident.id,
        };
      }

      const freshSuccessProbe = await transaction.courseProbe.findFirst({
        where: {
          courseId: input.courseId,
          outcome: { in: ["MATCH_FOUND", "NO_MATCH"] },
          observedAt: {
            gt: recoveryFenceAt ?? incident.lastSeenAt,
            lte: input.now,
          },
          teeSearch: {
            status: "ACTIVE",
            mode: "OUTDOOR",
            trafficClass: { notIn: [...syntheticWebsiteTrafficClasses] },
          },
        },
        orderBy: [{ observedAt: "desc" }, { id: "desc" }],
        select: {
          outcome: true,
          observedAt: true,
          runtimeVersion: true,
          rawSummary: true,
        },
      });
      const freshSuccessProviderObservedAt = freshSuccessProbe
        ? getProviderExecutionEvidenceObservedAt({
            rawSummary: freshSuccessProbe.rawSummary,
            probeObservedAt: freshSuccessProbe.observedAt,
          })
        : null;
      if (
        freshSuccessProbe &&
        freshSuccessProviderObservedAt &&
        recoveryFenceAt &&
        freshSuccessProviderObservedAt > recoveryFenceAt &&
        freshSuccessProbe.observedAt <= input.now
      ) {
        if (staleBatchNeedsEndpointReconcile && activeBatch) {
          return reconcileStaleBatchOwnershipAtEndpoint(transaction, {
            batch: activeBatch,
            currentCourseId: input.courseId,
            currentIncidentId: incident.id,
            now: input.now,
            source: input.source,
          });
        }
        const statusUpdated =
          await transaction.courseMonitoringStatus.updateMany({
            where: {
              courseId: input.courseId,
              revision: status.revision,
            },
            data: {
              state: "HEALTHY",
              lastSuccessfulAt: freshSuccessProviderObservedAt,
              consecutiveFailures: 0,
              failureFingerprint: null,
              firstDegradedAt: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: freshSuccessProviderObservedAt,
              revision: { increment: 1 },
            },
          });
        if (statusUpdated.count !== 1) {
          throw new Error(
            "The course monitoring status changed while a fresh probe was reconciled.",
          );
        }
        if (!incident.activeBatchId) {
          const incidentUpdated =
            await transaction.courseSupportIncident.updateMany({
              where: {
                id: incident.id,
                revision: incident.revision,
                status: incident.status,
                activeBatchId: null,
              },
              data: {
                status: "RESOLVED",
                resolvedAt: freshSuccessProviderObservedAt,
                resolution: "MONITORING_RESTORED",
                resolutionMessage:
                  "Reconciled from a fresh successful customer monitoring probe.",
                nextAction: null,
                nextAttemptAt: null,
                nextReminderAt: null,
                lastSeenAt: freshSuccessProviderObservedAt,
                revision: { increment: 1 },
              },
            });
          if (incidentUpdated.count !== 1) {
            throw new Error(
              "The course incident changed while a fresh monitoring probe was reconciled.",
            );
          }
        }
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident.id,
          eventType: "CHECK_SUCCEEDED",
          source: input.source,
          fromState: status.state,
          toState: "HEALTHY",
          outcome: freshSuccessProbe.outcome,
          message:
            "A durable fresh probe was adopted after monitoring closeout was interrupted.",
          runtimeVersion: freshSuccessProbe.runtimeVersion,
          occurredAt: freshSuccessProviderObservedAt,
          audit: {
            recoveredFromProbeCrashBoundary: true,
            customerDataIncluded: false,
          },
        });
        await appendMonitoringEvent(transaction, {
          courseId: input.courseId,
          incidentId: incident.id,
          eventType: "RECOVERED",
          source: input.source,
          fromState: status.state,
          toState: "HEALTHY",
          outcome: freshSuccessProbe.outcome,
          message:
            "Fresh public monitoring proof prevented stale deadline escalation.",
          runtimeVersion: freshSuccessProbe.runtimeVersion,
          deploymentSha: getAutomaticDeploymentSha(
            input.source,
            freshSuccessProbe.runtimeVersion,
          ),
          occurredAt: freshSuccessProviderObservedAt,
          audit: {
            cycle: incident.cycle,
            confirmedAt: incident.confirmedAt?.toISOString() ?? null,
            automatedFinal: true,
            customerDataIncluded: false,
          },
        });
        if (incident.activeRealSearchCount > 0) {
          await queueActiveRealSearchesForCourse(
            transaction,
            input.courseId,
            input.now,
          );
        }
        return {
          outcome: "AUTHORITATIVE_PROBE" as const,
          incidentId: incident.id,
        };
      }

      const humanReviewEndpointEvent =
        incident.status === "NEEDS_HUMAN" && incident.humanReviewReason
          ? await transaction.courseMonitoringEvent.findFirst({
              where: {
                incidentId: incident.id,
                eventType: "HUMAN_REVIEW_REQUESTED",
              },
              orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
              select: {
                incidentId: true,
                eventType: true,
                source: true,
                fromState: true,
                toState: true,
                failureFingerprint: true,
                operatorActorId: true,
                occurredAt: true,
                audit: true,
              },
            })
          : null;
      const endpointProofInput = {
        incidentId: incident.id,
        incidentCycle: incident.cycle,
        incidentStatus: incident.status,
        humanReviewReason: incident.humanReviewReason,
        incidentEscalatedAt: incident.escalatedAt,
        escalationDeadlineAt: incident.escalationDeadlineAt,
        monitoringState: status.state,
        endpointEvents: humanReviewEndpointEvent
          ? [humanReviewEndpointEvent]
          : [],
      } as const;
      const durableMaterialChangeParking =
        hasDurableWaitForMaterialChangeProof(endpointProofInput);
      const durableAutomationStalledEndpoint =
        hasDurableAutomationStalledEndpointProof(endpointProofInput);
      const parkedWithoutNewMaterial =
        incident.status === "NEEDS_HUMAN" &&
        Boolean(incident.humanReviewReason) &&
        incident.nextAttemptAt === null &&
        status.state === "ENGINEERING_VERIFICATION_NEEDED" &&
        status.nextAutomaticAttemptAt === null &&
        status.revalidationRequestedAt === null;
      if (parkedWithoutNewMaterial && durableMaterialChangeParking &&
          asMonitoringJsonRecord(humanReviewEndpointEvent?.audit).reason === "ORCHESTRATION_RETRY_BUDGET_EXHAUSTED" &&
          asMonitoringJsonRecord(humanReviewEndpointEvent?.audit).stoppedBackgroundImplementation !== true) {
        return { outcome: "RETAINED_PARKED" as const, incidentId: incident.id };
      }
      if (parkedWithoutNewMaterial && durableMaterialChangeParking &&
          humanReviewEndpointEvent?.occurredAt &&
          (asMonitoringJsonRecord(humanReviewEndpointEvent.audit).reason === "ORIGINAL_DEMAND_ENDED" ||
            (asMonitoringJsonRecord(humanReviewEndpointEvent.audit).reason === "ORCHESTRATION_RETRY_BUDGET_EXHAUSTED" &&
              asMonitoringJsonRecord(humanReviewEndpointEvent.audit).stoppedBackgroundImplementation === true))) {
        // A background-only no-progress stop cannot consume a later customer's
        // setup attempt. The audit flag alone grants nothing: durable parking
        // proof above and the exact fresh real-demand receipt below are required.
        const resumed = input.source === "SEARCH_WORKFLOW" && input.demandSearchId
          ? await reopenCourseSupportForNewDemand(transaction, {
              incident, status, courseTimeZone: course.timeZone, searchId: input.demandSearchId,
              parkedAt: humanReviewEndpointEvent.occurredAt, now: input.now,
            })
          : false;
        return { outcome: resumed ? "RETRYING" as const : "RETAINED_PARKED" as const, incidentId: incident.id };
      }
      if (
        parkedWithoutNewMaterial &&
        durableAutomationStalledEndpoint &&
        humanReviewEndpointEvent &&
        currentCycleExhausted
      ) {
        const recoveredLegacyDeferredFailure =
          await recoverLegacyDeferredFailureHandoff(transaction, {
            courseId: input.courseId,
            incident,
            monitoringStatus: status,
            course,
            endpointEvent: humanReviewEndpointEvent,
            now: input.now,
            source: input.source,
          });
        if (recoveredLegacyDeferredFailure) {
          return {
            outcome: "RETRYING" as const,
            incidentId: incident.id,
          };
        }
      }
      if (
        parkedWithoutNewMaterial &&
        durableAutomationStalledEndpoint &&
        playbookAssessment.valid === true &&
        playbookAssessment.cycle === incident.cycle &&
        playbookAssessment.conclusion === "INCOMPLETE" &&
        playbookAssessment.nextStage !== null
      ) {
        const ownedByActiveCampaign = await isOwnedByActiveParkedCourseCampaign(
          transaction,
          {
            courseId: input.courseId,
            incidentId: incident.id,
          },
        );
        if (ownedByActiveCampaign) {
          return {
            outcome: "RETAINED_PARKED" as const,
            incidentId: incident.id,
            parkedUntilMaterialChange: true as const,
          };
        }
        const resumed = await resumeIncompleteAutomationStalledPlaybook(
          transaction,
          {
            courseId: input.courseId,
            incident,
            monitoringStatus: status,
            playbookAssessment,
            endpointEvent: humanReviewEndpointEvent!,
            now: input.now,
            source: input.source,
          },
        );
        if (resumed) {
          return {
            outcome: "RETRYING" as const,
            incidentId: incident.id,
          };
        }
      }
      if (parkedWithoutNewMaterial && durableMaterialChangeParking) {
        return {
          outcome: "RETAINED_PARKED" as const,
          incidentId: incident.id,
        };
      }

      /*
       * Older endpoint events predate the explicit material-change marker.
       * Their deadline/cycle/timestamp proof is still strong enough to retain
       * the factual human-review endpoint, but the row must first be upgraded
       * atomically so the watchdog cannot turn it back into six-hour work.
       */
      if (
        !incident.activeBatchId &&
        durableAutomationStalledEndpoint &&
        (!parkedWithoutNewMaterial || !durableMaterialChangeParking)
      ) {
        await persistAutomationStalledEndpoint(transaction, {
          courseId: input.courseId,
          incident,
          monitoringStatus: status,
          playbookAssessment,
          expectedActiveBatchId: null,
          endpointAt: incident.escalatedAt!,
          existingDurableParkingProof: durableMaterialChangeParking,
          source: input.source,
        });
        return {
          outcome: "RETAINED_PARKED" as const,
          incidentId: incident.id,
          parkedUntilMaterialChange: true as const,
        };
      }

      // A live responder lease owns remaining non-authoritative work. Missing
      // or not-yet-due ownership fails closed instead of being stolen.
      if (incident.activeBatchId) {
        if (!staleBatchNeedsEndpointReconcile || !activeBatch) {
          return {
            outcome: "OWNED" as const,
            incidentId: incident.id,
          };
        }
        return reconcileStaleBatchOwnershipAtEndpoint(transaction, {
          batch: activeBatch,
          currentCourseId: input.courseId,
          currentIncidentId: incident.id,
          now: input.now,
          source: input.source,
        });
      }

      // Exhausting discovery does not consume a different, proven-unused
      // implementation action. Keep that native handoff ahead of deadline
      // escalation, including recovery of this exact automatic endpoint only.
      const endpointAudit = asMonitoringJsonRecord(humanReviewEndpointEvent?.audit);
      const automaticDiscoveryDeadlineEndpoint = Boolean(
        incident.status === "NEEDS_HUMAN" &&
        status.state === "ENGINEERING_VERIFICATION_NEEDED" &&
        incident.humanReviewReason === inferHumanReviewReason({
          kind: incident.kind,
          failureClass: incident.failureClass,
          bookingAccessMode: course.bookingAccessMode,
          automationReason: course.automationReason,
        }) &&
        humanReviewEndpointEvent?.incidentId === incident.id &&
        humanReviewEndpointEvent.eventType === "HUMAN_REVIEW_REQUESTED" &&
        ["RECOVERY_CRON", "SEARCH_WORKFLOW"].includes(humanReviewEndpointEvent.source) &&
        humanReviewEndpointEvent.fromState === "AUTO_INVESTIGATING" &&
        humanReviewEndpointEvent.toState === "ENGINEERING_VERIFICATION_NEEDED" &&
        humanReviewEndpointEvent.operatorActorId === null &&
        humanReviewEndpointEvent.failureFingerprint === incident.failureFingerprint &&
        endpointAudit.action === undefined &&
        endpointAudit.operatorAction === undefined &&
        endpointAudit.operatorActorId === undefined &&
        endpointAudit.cycle === incident.cycle &&
        endpointAudit.playbookVersion === playbookAssessment.version &&
        endpointAudit.playbookConclusion === "UNRESOLVED_EXHAUSTED" &&
        endpointAudit.playbookExhausted === true &&
        endpointAudit.automationStalled === false &&
        endpointAudit.nextStage === null &&
        endpointAudit.automaticRecheckHours === 6 &&
        endpointAudit.escalationDeadlineAt === incident.escalationDeadlineAt?.toISOString() &&
        // The native deadline writer preserves the first escalation timestamp.
        // The current event and state clock, not that historical scalar, prove freshness.
        incident.escalatedAt !== null &&
        Number.isFinite(incident.escalatedAt.getTime()) &&
        incident.escalatedAt <= humanReviewEndpointEvent.occurredAt &&
        status.stateChangedAt.getTime() === humanReviewEndpointEvent.occurredAt.getTime() &&
        humanReviewEndpointEvent.occurredAt <= input.now &&
        status.revalidationRequestedAt === null &&
        incident.nextAttemptAt?.getTime() ===
          getHumanReviewRetryAt(humanReviewEndpointEvent.occurredAt, incident.activeRealSearchCount).getTime() &&
        status.nextAutomaticAttemptAt?.getTime() === incident.nextAttemptAt?.getTime(),
      );
      const automaticUnusedHandoffCandidate =
        currentCycleExhausted &&
        playbookAssessment.valid === true &&
        playbookAssessment.cycle === incident.cycle &&
        playbookAssessment.conclusion === "UNRESOLVED_EXHAUSTED" &&
        incident.resolution === null && incident.resolvedAt === null &&
        incident.decisionAt === null && incident.decisionActorId === null &&
        incident.decisionNote === null && incident.decisionEvidenceUrl === null &&
        incident.decisionIdempotencyKey === null &&
        ((incident.status === "AUTO_INVESTIGATING" &&
          incident.humanReviewReason === null && status.state === "AUTO_INVESTIGATING") ||
          automaticDiscoveryDeadlineEndpoint);
      if (automaticUnusedHandoffCandidate) {
        const { readUnusedCompletedDiscoveryImplementationHandoff } =
          await import("./course-support-batches");
        const handoff = await readUnusedCompletedDiscoveryImplementationHandoff(transaction, {
          courseId: input.courseId,
          incidentId: incident.id,
          incidentRevision: incident.revision,
          cycle: incident.cycle,
          now: input.now,
        });
        if (
          handoff.available && handoff.sourceCompletedAt &&
          Number.isFinite(handoff.sourceCompletedAt.getTime()) &&
          handoff.sourceCompletedAt <= input.now &&
          (!automaticDiscoveryDeadlineEndpoint ||
            (humanReviewEndpointEvent &&
              humanReviewEndpointEvent.occurredAt >= handoff.sourceCompletedAt))
        ) {
          const idempotencyKey = `course-unused-implementation-deadline:${createHash("sha256")
            .update(`${incident.id}:${incident.cycle}:${handoff.sourceCompletedAt.toISOString()}:${createAutomationPlaybookAttemptLedgerFingerprint(incident.attemptLedger)}`)
            .digest("hex")}`;
          const priorContinuation = await transaction.courseMonitoringEvent.findUnique({
            where: { idempotencyKey },
            select: {
              courseId: true, incidentId: true, eventType: true, source: true,
              fromState: true, toState: true, failureFingerprint: true,
              operatorActorId: true, occurredAt: true, audit: true,
            },
          });
          // Native closeout intentionally leaves revalidationRequestedAt null:
          // the two persisted due clocks still describe the same scheduled retry.
          const coherentRetryAt = incident.nextAttemptAt &&
            status.nextAutomaticAttemptAt?.getTime() === incident.nextAttemptAt.getTime() &&
            (status.revalidationRequestedAt === null ||
              status.revalidationRequestedAt?.getTime() === incident.nextAttemptAt.getTime())
            ? incident.nextAttemptAt : null;
          if (priorContinuation) {
            const continuationAudit = asMonitoringJsonRecord(priorContinuation.audit);
            const priorRecoveredEndpoint = continuationAudit.recoveredAutomaticDeadlineEndpoint;
            const continuationStillCoherent =
              !automaticDiscoveryDeadlineEndpoint &&
              incident.status === "AUTO_INVESTIGATING" &&
              incident.humanReviewReason === null &&
              status.state === "AUTO_INVESTIGATING" &&
              coherentRetryAt !== null &&
              incident.escalatedAt === null &&
              priorContinuation.courseId === input.courseId &&
              priorContinuation.incidentId === incident.id &&
              priorContinuation.eventType === "REVALIDATION_REQUESTED" &&
              ["RECOVERY_CRON", "SEARCH_WORKFLOW"].includes(priorContinuation.source) &&
              priorContinuation.fromState ===
                (priorRecoveredEndpoint === true ? "ENGINEERING_VERIFICATION_NEEDED" : "AUTO_INVESTIGATING") &&
              priorContinuation.toState === "AUTO_INVESTIGATING" &&
              priorContinuation.operatorActorId === null &&
              priorContinuation.failureFingerprint === incident.failureFingerprint &&
              priorContinuation.occurredAt >= handoff.sourceCompletedAt &&
              priorContinuation.occurredAt <= input.now &&
              continuationAudit.action === "unused_completed_discovery_implementation_deadline_continuation" &&
              continuationAudit.cycle === incident.cycle &&
              continuationAudit.sourceCompletedAt === handoff.sourceCompletedAt.toISOString() &&
              typeof priorRecoveredEndpoint === "boolean" &&
              continuationAudit.continuationAt === coherentRetryAt.toISOString() &&
              continuationAudit.escalationDeadlineAt === incident.escalationDeadlineAt?.toISOString() &&
              continuationAudit.playbookExhausted === true &&
              continuationAudit.nextStage === null &&
              continuationAudit.oneShot === true &&
              continuationAudit.providerExecution === false &&
              continuationAudit.implementationExecuted === false &&
              continuationAudit.customerDataIncluded === false;
            if (!continuationStillCoherent) {
              throw new Error("The recorded unused implementation continuation no longer matches its automatic state.");
            }
            // The one-shot marker bounds writes, not the lifetime of a genuinely
            // unused action. Time passing alone must not erase that next action.
            return { outcome: "UNCHANGED" as const, incidentId: incident.id };
          }
          if (!priorContinuation) {
            const priorEscalatedAt = incident.escalatedAt?.toISOString() ?? null;
            const continuationAt = !automaticDiscoveryDeadlineEndpoint && coherentRetryAt
              ? coherentRetryAt : input.now;
            const nextDeadlineAt = getCourseMonitoringEscalationDeadline(
              continuationAt > input.now ? continuationAt : input.now,
              incident.activeRealSearchCount,
            );
            const updated = await transaction.courseSupportIncident.updateMany({
              where: {
                id: incident.id, courseId: input.courseId, cycle: incident.cycle,
                revision: incident.revision, status: incident.status, activeBatchId: null,
                decisionAt: null, decisionActorId: null, decisionNote: null,
                decisionEvidenceUrl: null, decisionIdempotencyKey: null,
              },
              data: {
                status: "AUTO_INVESTIGATING", humanReviewReason: null,
                escalatedAt: null, nextReminderAt: null,
                nextAttemptAt: continuationAt, escalationDeadlineAt: nextDeadlineAt,
                nextAction: "Claim the proven unused reusable implementation handoff without replaying discovery.",
                revision: { increment: 1 },
              },
            });
            if (updated.count !== 1) {
              throw new Error("The course incident changed while its unused implementation handoff was continued.");
            }
            const statusUpdated = await transaction.courseMonitoringStatus.updateMany({
              where: { courseId: input.courseId, revision: status.revision, state: status.state },
              data: {
                state: "AUTO_INVESTIGATING", nextAutomaticAttemptAt: continuationAt,
                revalidationRequestedAt: continuationAt,
                ...(status.state !== "AUTO_INVESTIGATING" ? { stateChangedAt: input.now } : {}),
                revision: { increment: 1 },
              },
            });
            if (statusUpdated.count !== 1) {
              throw new Error("The monitoring state changed while its unused implementation handoff was continued.");
            }
            await appendMonitoringEvent(transaction, {
              courseId: input.courseId, incidentId: incident.id,
              eventType: "REVALIDATION_REQUESTED", source: input.source,
              fromState: status.state, toState: "AUTO_INVESTIGATING",
              failureFingerprint: incident.failureFingerprint,
              message: "Completed discovery retained its proven unused implementation handoff before human review.",
              idempotencyKey, occurredAt: input.now,
              audit: {
                action: "unused_completed_discovery_implementation_deadline_continuation",
                cycle: incident.cycle, sourceCompletedAt: handoff.sourceCompletedAt.toISOString(),
                recoveredAutomaticDeadlineEndpoint: automaticDiscoveryDeadlineEndpoint,
                priorEscalatedAt,
                continuationAt: continuationAt.toISOString(),
                escalationDeadlineAt: nextDeadlineAt.toISOString(),
                playbookExhausted: true, nextStage: null, oneShot: true,
                providerExecution: false, implementationExecuted: false,
                customerDataIncluded: false,
              },
            });
            return { outcome: "RETRYING" as const, incidentId: incident.id };
          }
        }
      }

      if (!currentCycleExhausted) {
        const attemptLedgerFingerprint =
          createAutomationPlaybookAttemptLedgerFingerprint(
            incident.attemptLedger,
          );
        const idempotencyKey = createDeadlineContinuationIdempotencyKey({
          courseId: input.courseId,
          incidentId: incident.id,
          cycle: incident.cycle,
          escalationDeadlineAt: incident.escalationDeadlineAt,
          nextStage: playbookAssessment.nextStage,
          attemptLedgerFingerprint,
        });
        const priorContinuation =
          await transaction.courseMonitoringEvent.findUnique({
            where: { idempotencyKey },
            select: { id: true },
          });
        const coherentAutomaticRetryAt = getCoherentAutomaticRetryAt({
          incidentNextAttemptAt: incident.nextAttemptAt,
          statusNextAutomaticAttemptAt: status.nextAutomaticAttemptAt,
          statusRevalidationRequestedAt: status.revalidationRequestedAt,
        });
        const continuationAt =
          coherentAutomaticRetryAt && coherentAutomaticRetryAt > input.now
            ? coherentAutomaticRetryAt
            : input.now;
        const continuationAlreadyApplied =
          incident.status === "AUTO_INVESTIGATING" &&
          incident.humanReviewReason === null &&
          status.state === "AUTO_INVESTIGATING" &&
          coherentAutomaticRetryAt !== null;
        if (priorContinuation && continuationAlreadyApplied) {
          return {
            outcome: "UNCHANGED" as const,
            incidentId: incident.id,
          };
        }
        const incidentUpdated =
          await transaction.courseSupportIncident.updateMany({
            where: {
              id: incident.id,
              revision: incident.revision,
              status: incident.status,
              activeBatchId: null,
            },
            data: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalatedAt: humanReviewProofEstablished
                ? incident.escalatedAt
                : null,
              nextReminderAt: null,
              nextAttemptAt: continuationAt,
              nextAction:
                "Continue the current-cycle ordered playbook before requesting human review.",
              revision: { increment: 1 },
            },
          });
        if (incidentUpdated.count !== 1) {
          throw new Error(
            "The course incident changed while automatic deadline continuation was reconciled.",
          );
        }
        const statusUpdated =
          await transaction.courseMonitoringStatus.updateMany({
            where: { courseId: input.courseId, revision: status.revision },
            data: {
              state: "AUTO_INVESTIGATING",
              nextAutomaticAttemptAt: continuationAt,
              revalidationRequestedAt: continuationAt,
              stateChangedAt: input.now,
              revision: { increment: 1 },
            },
          });
        if (statusUpdated.count !== 1) {
          throw new Error(
            "The course monitoring status changed while automatic deadline continuation was reconciled.",
          );
        }
        if (incident.activeRealSearchCount > 0) {
          await queueActiveRealSearchesForCourse(
            transaction,
            input.courseId,
            continuationAt,
          );
        }
        if (!priorContinuation) {
          await appendMonitoringEvent(transaction, {
            courseId: input.courseId,
            incidentId: incident.id,
            eventType: "REVALIDATION_REQUESTED",
            source: input.source,
            fromState: status.state,
            toState: "AUTO_INVESTIGATING",
            failureFingerprint: incident.failureFingerprint,
            message:
              "The automation deadline queued the next safe current-cycle playbook stage.",
            idempotencyKey,
            occurredAt: input.now,
            audit: {
              action: "playbook_deadline_continuation",
              cycle: incident.cycle,
              attemptLedgerFingerprint,
              activeDemand: incident.activeRealSearchCount > 0,
              customerState: "RETRYING_AUTOMATICALLY",
              playbookVersion: playbookAssessment.version,
              playbookConclusion: playbookAssessment.conclusion,
              playbookExhausted: currentCycleExhausted,
              priorCycleHumanReviewProof:
                humanReviewProofEstablished && !currentCycleExhausted,
              nextStage: playbookAssessment.nextStage,
              continuationAt: continuationAt.toISOString(),
              escalationDeadlineAt:
                incident.escalationDeadlineAt?.toISOString() ?? null,
              customerDataIncluded: false,
            },
          });
        }
        return {
          outcome: "RETRYING" as const,
          incidentId: incident.id,
        };
      }
      if (incident.status === "NEEDS_HUMAN") {
        return {
          outcome: "RETAINED_HUMAN" as const,
          incidentId: incident.id,
        };
      }
      const retryAt = getHumanReviewRetryAt(
        input.now,
        incident.activeRealSearchCount,
      );
      const humanReviewReason = inferHumanReviewReason({
        kind: incident.kind,
        failureClass: incident.failureClass,
        bookingAccessMode: course.bookingAccessMode,
        automationReason: course.automationReason,
      });
      const incidentUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            revision: incident.revision,
            status: "AUTO_INVESTIGATING",
            activeBatchId: null,
          },
          data: {
            status: "NEEDS_HUMAN",
            humanReviewReason,
            escalatedAt: incident.escalatedAt ?? input.now,
            nextReminderAt: input.now,
            nextAttemptAt: retryAt,
            revision: { increment: 1 },
          },
        });
      if (incidentUpdated.count !== 1) {
        throw new Error(
          "The course incident changed while human-review escalation was reconciled.",
        );
      }
      const statusUpdated = await transaction.courseMonitoringStatus.updateMany(
        {
          where: { courseId: input.courseId, revision: status.revision },
          data: {
            state: "ENGINEERING_VERIFICATION_NEEDED",
            nextAutomaticAttemptAt: retryAt,
            revalidationRequestedAt: null,
            stateChangedAt: input.now,
            revision: { increment: 1 },
          },
        },
      );
      if (statusUpdated.count !== 1) {
        throw new Error(
          "The course monitoring status changed while human-review escalation was reconciled.",
        );
      }
      if (incident.activeRealSearchCount > 0) {
        await queueActiveRealSearchesForCourse(
          transaction,
          input.courseId,
          input.now,
        );
      }
      await appendMonitoringEvent(transaction, {
        courseId: input.courseId,
        incidentId: incident.id,
        eventType: "HUMAN_REVIEW_REQUESTED",
        source: input.source,
        fromState: status.state,
        toState: "ENGINEERING_VERIFICATION_NEEDED",
        failureFingerprint: incident.failureFingerprint,
        message:
          "The bounded automated playbook ended without fresh runnable proof.",
        occurredAt: input.now,
        audit: {
          cycle: incident.cycle,
          activeDemand: incident.activeRealSearchCount > 0,
          customerState: "NEEDS_HUMAN_REVIEW",
          playbookVersion: playbookAssessment.version,
          playbookConclusion: playbookAssessment.conclusion,
          playbookExhausted: currentCycleExhausted,
          automationStalled: false,
          nextStage: playbookAssessment.nextStage,
          escalationDeadlineAt:
            incident.escalationDeadlineAt?.toISOString() ?? null,
          automaticRecheckHours: 6,
          customerDataIncluded: false,
        },
      });
      return {
        outcome: "NEEDS_HUMAN" as const,
        incidentId: incident.id,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

async function isOwnedByActiveParkedCourseCampaign(
  transaction: Prisma.TransactionClient,
  input: { courseId: string; incidentId: string },
) {
  const campaigns = await transaction.automationRun.findMany({
    where: {
      promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
      status: "RUNNING",
      completedAt: null,
    },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: MAX_COURSE_SUPPORT_BATCH_INCIDENTS + 1,
    select: { audit: true },
  });
  if (campaigns.length === 0) {
    return false;
  }
  if (campaigns.length > MAX_COURSE_SUPPORT_BATCH_INCIDENTS) {
    return true;
  }
  for (const campaign of campaigns) {
    const audit = parseParkedCourseCampaignAudit(campaign.audit);
    if (!audit) {
      // Any active but unreadable immutable campaign must fail closed.
      // Reopening through the generic watchdog could bypass its cycle and
      // provenance fences and make the member impossible to close.
      return true;
    }
    if (
      audit.members.some(
        (member) =>
          member.courseId === input.courseId ||
          member.incidentId === input.incidentId,
      )
    ) {
      return true;
    }
  }
  return false;
}

function parseStrictMonitoringIso(value: unknown) {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value
    ? parsed
    : null;
}

async function getCourseMonitoringDatabaseNow(
  transaction: Prisma.TransactionClient,
) {
  const [row] = await transaction.$queryRaw<Array<{ now: Date }>>(
    Prisma.sql`SELECT clock_timestamp() AS "now"`,
  );
  if (
    !row ||
    !(row.now instanceof Date) ||
    !Number.isFinite(row.now.getTime())
  ) {
    throw new Error("The course-monitoring database clock is unavailable.");
  }
  return row.now;
}

async function recoverLegacyDeferredFailureHandoff(
  transaction: Prisma.TransactionClient,
  input: {
    courseId: string;
    incident: DeadlineIncidentSnapshot;
    monitoringStatus: DeadlineMonitoringStatusSnapshot;
    course: Parameters<typeof buildCourseSupportProviderSnapshotFingerprint>[0];
    endpointEvent: {
      incidentId: string | null;
      eventType: string;
      occurredAt: Date;
      audit: Prisma.JsonValue | null;
    };
    now: Date;
    source: Extract<
      CourseMonitoringEventSource,
      "SEARCH_WORKFLOW" | "RECOVERY_CRON"
    >;
  },
) {
  const playbook = assessAutomationPlaybook(
    input.incident.attemptLedger,
    input.incident.cycle,
  );
  const history = input.incident.batchIncidents ?? [];
  const monitoringEvents = input.incident.monitoringEvents ?? [];
  const endpointAudit = asMonitoringJsonRecord(input.endpointEvent.audit);
  if (
    input.incident.status !== "NEEDS_HUMAN" ||
    input.incident.humanReviewReason !== "AUTOMATION_STALLED" ||
    input.incident.activeBatchId !== null ||
    input.incident.nextAttemptAt !== null ||
    !input.incident.nextReminderAt ||
    input.monitoringStatus.state !== "ENGINEERING_VERIFICATION_NEEDED" ||
    !input.monitoringStatus.failureFingerprint ||
    !courseSupportFailureFingerprintsMatch(
      input.monitoringStatus.failureFingerprint,
      input.incident.failureFingerprint,
    ) ||
    input.monitoringStatus.nextAutomaticAttemptAt !== null ||
    input.monitoringStatus.revalidationRequestedAt !== null ||
    playbook.valid !== true ||
    playbook.cycle !== input.incident.cycle ||
    playbook.conclusion !== "UNRESOLVED_EXHAUSTED" ||
    playbook.nextStage !== null ||
    input.endpointEvent.incidentId !== input.incident.id ||
    input.endpointEvent.eventType !== "HUMAN_REVIEW_REQUESTED" ||
    endpointAudit.humanReviewReason !== "AUTOMATION_STALLED" ||
    endpointAudit.cycle !== input.incident.cycle ||
    endpointAudit.customerState !== "NEEDS_HUMAN_REVIEW" ||
    endpointAudit.automationStalled !== true ||
    endpointAudit.parkedUntilMaterialChange !== true ||
    endpointAudit.endpointStalled !== true ||
    endpointAudit.operationalRetryBudgetExhausted !== false ||
    endpointAudit.reason !== null ||
    endpointAudit.playbookExhausted !== true ||
    typeof endpointAudit.activeDemand !== "boolean" ||
    endpointAudit.customerDataIncluded !== false ||
    history.length === 0 ||
    history.length >= 21 ||
    monitoringEvents.length >= 20 ||
    !/^[a-f0-9]{64}$/u.test(input.incident.failureFingerprint) ||
    input.incident.kind !== "FETCH_FAILED" ||
    input.incident.failureClass !== "HTTP_5XX" ||
    normalizeProviderFamilyKey(input.incident.providerFamilyKey) !==
      "CHRONOGOLF" ||
    normalizeProviderFamilyKey(input.course.providerFamilyKey) !== "CHRONOGOLF"
  ) {
    return false;
  }
  if (
    await isOwnedByActiveParkedCourseCampaign(transaction, {
      courseId: input.courseId,
      incidentId: input.incident.id,
    })
  ) {
    return false;
  }

  const currentCycleHistory = history.filter(
    (entry) => entry.cycle === input.incident.cycle,
  );
  const sourceEntry = currentCycleHistory[0];
  if (
    !sourceEntry ||
    !sourceEntry.id ||
    !sourceEntry.incidentId ||
    !sourceEntry.courseId ||
    !sourceEntry.createdAt ||
    !sourceEntry.updatedAt ||
    !sourceEntry.batch.id ||
    !sourceEntry.batch.createdAt ||
    !sourceEntry.batch.completedAt ||
    !sourceEntry.batch.updatedAt ||
    sourceEntry.batch._count?.incidents !== 1 ||
    sourceEntry.incidentId !== input.incident.id ||
    sourceEntry.courseId !== input.courseId ||
    sourceEntry.result !== "NEEDS_HUMAN" ||
    sourceEntry.batch.status !== "PARTIAL" ||
    sourceEntry.batch.providerFamilyKey !== input.incident.providerFamilyKey ||
    sourceEntry.batch.failureFingerprint !==
      input.incident.failureFingerprint ||
    sourceEntry.batch.createdAt.getTime() > sourceEntry.createdAt.getTime() ||
    sourceEntry.createdAt.getTime() > sourceEntry.updatedAt.getTime() ||
    sourceEntry.updatedAt.getTime() > input.incident.updatedAt.getTime() ||
    sourceEntry.batch.completedAt.getTime() >
      sourceEntry.batch.updatedAt.getTime() ||
    sourceEntry.batch.updatedAt.getTime() >
      input.incident.updatedAt.getTime() ||
    !sourceEntry.verifiedAt ||
    sourceEntry.verifiedAt.getTime() >
      sourceEntry.batch.completedAt.getTime() ||
    currentCycleHistory.some(
      (entry) =>
        !entry.createdAt || !entry.batch.createdAt || !entry.batch.completedAt,
    ) ||
    (currentCycleHistory[1]?.createdAt?.getTime() ?? -1) ===
      sourceEntry.createdAt.getTime()
  ) {
    return false;
  }
  const effectiveRuntime =
    sourceEntry.batch.releaseSha ?? sourceEntry.batch.baseSha;
  if (!effectiveRuntime || !/^[a-f0-9]{40}$/u.test(effectiveRuntime)) {
    return false;
  }

  const summary = asMonitoringJsonRecord(sourceEntry.batch.summary);
  const closeout = asMonitoringJsonRecord(summary.closeout);
  const rawAttempts = closeout.remediationAttempts;
  const courseRef = createHash("sha256")
    .update(input.courseId)
    .digest("hex")
    .slice(0, 24);
  if (
    closeout.verificationWatchMode !== "WATCH_SETTLED" ||
    closeout.outcome !== "needs_human" ||
    closeout.derivedOutcome !== "needs_human" ||
    closeout.terminalCount !== 0 ||
    closeout.reusableFamilyRestoredCount !== 0 ||
    closeout.retryCount !== 0 ||
    closeout.needsHumanCount !== 1 ||
    closeout.automationStalledCount !== 1 ||
    closeout.operationalRetryBudgetExhaustedCount !== 0 ||
    closeout.orchestrationOnlyCount !== 0 ||
    closeout.providerFamilyHandoffCount !== 0 ||
    !Array.isArray(rawAttempts) ||
    rawAttempts.length !== 1
  ) {
    return false;
  }
  const matchingAttempts = rawAttempts.filter(
    (candidate) => asMonitoringJsonRecord(candidate).courseRef === courseRef,
  );
  if (matchingAttempts.length !== 1) return false;
  const attempt = asMonitoringJsonRecord(matchingAttempts[0]);
  const executionEvidence = asMonitoringJsonRecord(attempt.executionEvidence);
  const executionEvidenceKeys = Object.keys(executionEvidence);
  const historicalActiveRealSearchCount = attempt.activeRealSearchCount;
  const playbookAttemptRecorded =
    executionEvidence.playbookAttemptRecorded === true;
  const exactLegacyExecutionEvidence = Boolean(
    executionEvidenceKeys.length === 9 &&
    [
      "claimedImplementationPaths",
      "newReleaseRecorded",
      "deploymentRecorded",
      "postProbeRecorded",
      "providerAttemptRecorded",
      "providerExecutionAttemptRecorded",
      "playbookAttemptRecorded",
      "terminalResultRecorded",
      "providerExecutionStarted",
    ].every((key) => executionEvidenceKeys.includes(key)) &&
    executionEvidence.claimedImplementationPaths === false &&
    executionEvidence.newReleaseRecorded === false &&
    executionEvidence.deploymentRecorded === false &&
    executionEvidence.postProbeRecorded === false &&
    executionEvidence.providerAttemptRecorded === false &&
    executionEvidence.providerExecutionAttemptRecorded === false &&
    typeof executionEvidence.playbookAttemptRecorded === "boolean" &&
    executionEvidence.terminalResultRecorded === false &&
    executionEvidence.providerExecutionStarted === true,
  );
  const cooldownExpiresAt = parseStrictMonitoringIso(
    attempt.failureOnlyHandoffCooldownUntil,
  );
  const currentProviderSnapshotFingerprint =
    buildCourseSupportProviderSnapshotFingerprint(input.course);
  if (
    !exactLegacyExecutionEvidence ||
    attempt.consumed !== playbookAttemptRecorded ||
    closeout.remediationAttemptConsumed !== playbookAttemptRecorded ||
    attempt.countsTowardOperationalNoProgress !== true ||
    typeof historicalActiveRealSearchCount !== "number" ||
    !Number.isInteger(historicalActiveRealSearchCount) ||
    historicalActiveRealSearchCount < 0 ||
    endpointAudit.activeDemand !== historicalActiveRealSearchCount > 0 ||
    attempt.operationalRetry !== null ||
    attempt.orchestrationRetry !== null ||
    attempt.deferredFailureHandoff !== undefined ||
    attempt.deferredFailureHandoffAdmission !== undefined ||
    attempt.failureFingerprint !== input.incident.failureFingerprint ||
    typeof attempt.observedFailureFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/u.test(attempt.observedFailureFingerprint) ||
    attempt.observedFailureFingerprint === input.incident.failureFingerprint ||
    attempt.providerSnapshotFingerprint !==
      currentProviderSnapshotFingerprint ||
    attempt.observedProviderSnapshotFingerprint !==
      currentProviderSnapshotFingerprint ||
    attempt.runtimeVersion !== effectiveRuntime ||
    !cooldownExpiresAt
  ) {
    return false;
  }

  const proof = asMonitoringJsonRecord(sourceEntry.proofSnapshot);
  const proofObservedAt = parseStrictMonitoringIso(proof.observedAt);
  const proofNextAttemptAt =
    proof.nextAttemptAt === null
      ? null
      : parseStrictMonitoringIso(proof.nextAttemptAt);
  const proofProviderNotBeforeAt =
    proof.providerRetryNotBeforeAt === null
      ? null
      : parseStrictMonitoringIso(proof.providerRetryNotBeforeAt);
  const proofCompletedAt =
    proof.completedAt === null
      ? null
      : parseStrictMonitoringIso(proof.completedAt);
  if (
    proof.kind !== "PROVIDER_VERIFICATION_FAILURE" ||
    (proof.status !== "RETRYABLE_FAILED" && proof.status !== "STALE") ||
    proof.outcome !== "FETCH_FAILED" ||
    proof.failureClass !== "MISSING_SOURCE" ||
    !COURSE_SUPPORT_FAILURE_CLASSES.has(
      proof.failureClass as CourseSupportFailureClass,
    ) ||
    proof.providerExecution !== false ||
    proof.runtimeVersion !== effectiveRuntime ||
    proof.providerSnapshotFingerprint !== currentProviderSnapshotFingerprint ||
    !proofObservedAt ||
    proofObservedAt.getTime() > sourceEntry.batch.completedAt.getTime() ||
    sourceEntry.verifiedAt?.getTime() !== proofObservedAt.getTime() ||
    (proof.completedAt !== null && !proofCompletedAt) ||
    (proof.nextAttemptAt !== null && !proofNextAttemptAt) ||
    (proof.providerRetryNotBeforeAt !== null && !proofProviderNotBeforeAt)
  ) {
    return false;
  }
  const observedFailureFingerprint = buildProviderFailureFingerprint({
    providerFamilyKey: input.incident.providerFamilyKey,
    failureClass: "MISSING_SOURCE",
    operation: "AVAILABILITY",
    httpStatus:
      typeof proof.httpStatus === "number" && Number.isInteger(proof.httpStatus)
        ? proof.httpStatus
        : null,
  });
  if (attempt.observedFailureFingerprint !== observedFailureFingerprint) {
    return false;
  }
  const requests = sourceEntry.verificationRequests ?? [];
  const sourceRequest = requests[0];
  const sourceRequestEvidence = asMonitoringJsonRecord(sourceRequest?.evidence);
  const evidenceProviderNotBeforeAt =
    sourceRequestEvidence.providerRetryNotBeforeAt === undefined
      ? null
      : parseStrictMonitoringIso(
          sourceRequestEvidence.providerRetryNotBeforeAt,
        );
  const proofHttpStatus =
    typeof proof.httpStatus === "number" && Number.isInteger(proof.httpStatus)
      ? proof.httpStatus
      : null;
  const evidenceHttpStatus =
    typeof sourceRequestEvidence.httpStatus === "number" &&
    Number.isInteger(sourceRequestEvidence.httpStatus)
      ? sourceRequestEvidence.httpStatus
      : null;
  const sourceRequestWasClosedFromRetryable = Boolean(
    sourceRequest &&
    proof.status === "RETRYABLE_FAILED" &&
    sourceRequest.status === "STALE" &&
    sourceRequest.nextAttemptAt === null &&
    sourceRequest.completedAt?.getTime() ===
      sourceEntry.batch.completedAt.getTime() &&
    sourceRequest.updatedAt.getTime() ===
      sourceEntry.batch.completedAt.getTime() &&
    sourceRequest.lastError === "batch_closed",
  );
  const sourceRequestAlreadyStale = Boolean(
    sourceRequest &&
    proof.status === "STALE" &&
    sourceRequest.status === "STALE" &&
    (sourceRequest.nextAttemptAt?.toISOString() ?? null) ===
      (proofNextAttemptAt?.toISOString() ?? null) &&
    (sourceRequest.completedAt?.toISOString() ?? null) ===
      (proofCompletedAt?.toISOString() ?? null),
  );
  if (
    requests.length !== 1 ||
    !sourceRequest ||
    sourceRequest.batchIncidentId !== sourceEntry.id ||
    sourceRequest.releaseSha !== effectiveRuntime ||
    sourceRequest.runtimeVersion !== effectiveRuntime ||
    (!sourceRequestWasClosedFromRetryable && !sourceRequestAlreadyStale) ||
    sourceRequest.outcome !== proof.outcome ||
    sourceRequest.failureClass !== "MISSING_SOURCE" ||
    sourceRequest.providerSnapshotFingerprint !==
      currentProviderSnapshotFingerprint ||
    sourceRequest.startedAt === null ||
    sourceRequest.startedAt.getTime() > proofObservedAt.getTime() ||
    !sourceRequest.createdAt ||
    sourceRequest.createdAt.getTime() < sourceEntry.batch.createdAt.getTime() ||
    sourceRequest.createdAt.getTime() > sourceRequest.startedAt.getTime() ||
    sourceRequest.createdAt.getTime() > sourceRequest.updatedAt.getTime() ||
    sourceRequest.updatedAt.getTime() > input.incident.updatedAt.getTime() ||
    sourceRequestEvidence.schemaVersion !== 1 ||
    sourceRequestEvidence.kind !== "PROVIDER_VERIFICATION" ||
    sourceRequestEvidence.releaseSha !== effectiveRuntime ||
    sourceRequestEvidence.runtimeVersion !== effectiveRuntime ||
    sourceRequestEvidence.observedAt !== proofObservedAt.toISOString() ||
    sourceRequestEvidence.outcome !== proof.outcome ||
    sourceRequestEvidence.failureClass !== "MISSING_SOURCE" ||
    sourceRequestEvidence.providerExecution !== false ||
    sourceRequestEvidence.providerFamilyKey !==
      input.incident.providerFamilyKey ||
    sourceRequestEvidence.providerSnapshotFingerprint !==
      currentProviderSnapshotFingerprint ||
    (sourceRequestEvidence.providerRetryNotBeforeAt !== undefined &&
      !evidenceProviderNotBeforeAt) ||
    evidenceProviderNotBeforeAt?.toISOString() !==
      proofProviderNotBeforeAt?.toISOString() ||
    evidenceHttpStatus !== proofHttpStatus
  ) {
    return false;
  }

  const lineage = monitoringEvents.filter((event) => {
    const audit = asMonitoringJsonRecord(event.audit);
    return (
      audit.providerFamilyHandoff === true &&
      audit.providerFamilyChanged === false &&
      audit.providerSnapshotChanged === false &&
      audit.priorCycle === input.incident.cycle - 1 &&
      audit.cycle === input.incident.cycle &&
      audit.priorProviderFamilyKey === input.incident.providerFamilyKey &&
      audit.providerFamilyKey === input.incident.providerFamilyKey &&
      audit.failureFingerprint === input.incident.failureFingerprint &&
      audit.claimedProviderSnapshotFingerprint ===
        currentProviderSnapshotFingerprint &&
      audit.observedProviderSnapshotFingerprint ===
        currentProviderSnapshotFingerprint &&
      typeof audit.priorFailureFingerprint === "string" &&
      /^[a-f0-9]{64}$/u.test(audit.priorFailureFingerprint) &&
      audit.priorFailureFingerprint !== input.incident.failureFingerprint
    );
  });
  const canonicalLineage = lineage[0];
  if (
    lineage.length !== 1 ||
    !canonicalLineage ||
    canonicalLineage.occurredAt.getTime() >
      sourceEntry.batch.createdAt.getTime() ||
    monitoringEvents.some((event) => {
      const audit = asMonitoringJsonRecord(event.audit);
      return (
        audit.action === "deferred_failure_handoff_legacy_recovery" ||
        event.occurredAt.getTime() > sourceEntry.batch.completedAt!.getTime()
      );
    })
  ) {
    return false;
  }
  const firstCurrentCycleBatchAt = currentCycleHistory.reduce(
    (earliest, entry) =>
      entry.batch.createdAt!.getTime() < earliest.getTime()
        ? entry.batch.createdAt!
        : earliest,
    sourceEntry.batch.createdAt,
  );
  const cooldownAnchor =
    firstCurrentCycleBatchAt.getTime() > canonicalLineage.occurredAt.getTime()
      ? firstCurrentCycleBatchAt
      : canonicalLineage.occurredAt;
  const expectedCooldownExpiresAt = new Date(
    cooldownAnchor.getTime() + COURSE_SUPPORT_FAILURE_ONLY_HANDOFF_COOLDOWN_MS,
  );
  if (
    cooldownExpiresAt.getTime() !== expectedCooldownExpiresAt.getTime() ||
    sourceEntry.batch.completedAt.getTime() >= cooldownExpiresAt.getTime() ||
    input.endpointEvent.occurredAt.getTime() !==
      sourceEntry.batch.completedAt.getTime() ||
    input.incident.escalatedAt?.getTime() !==
      sourceEntry.batch.completedAt.getTime() ||
    input.incident.nextReminderAt.getTime() !==
      sourceEntry.batch.completedAt.getTime() ||
    input.incident.lastSeenAt.getTime() !==
      sourceEntry.batch.completedAt.getTime() ||
    input.monitoringStatus.stateChangedAt.getTime() !==
      sourceEntry.batch.completedAt.getTime() ||
    endpointAudit.escalationDeadlineAt !==
      input.incident.escalationDeadlineAt?.toISOString()
  ) {
    return false;
  }

  const databaseNow = await getCourseMonitoringDatabaseNow(transaction);
  const detachedNotBeforeAt = [proofNextAttemptAt, proofProviderNotBeforeAt]
    .filter(
      (candidate): candidate is Date =>
        candidate !== null &&
        candidate.getTime() > sourceEntry.batch.completedAt!.getTime(),
    )
    .reduce<Date | null>(
      (latest, candidate) =>
        !latest || candidate.getTime() > latest.getTime() ? candidate : latest,
      null,
    );
  const eligibleFloor = detachedNotBeforeAt
    ? Math.max(cooldownExpiresAt.getTime(), detachedNotBeforeAt.getTime())
    : cooldownExpiresAt.getTime();
  if (databaseNow.getTime() < eligibleFloor) return false;
  const eligibleAt = databaseNow;
  const sourceBatchIncidentDigest =
    createDeferredFailureHandoffBatchIncidentDigest(sourceEntry.id);
  const sourceProofDigest = createDeferredFailureHandoffSourceProofDigest({
    kind: "PROVIDER_VERIFICATION_FAILURE",
    status: proof.status as string,
    outcome: "FETCH_FAILED",
    failureClass: "MISSING_SOURCE",
    observedAt: proofObservedAt.toISOString(),
    runtimeVersion: effectiveRuntime,
    providerExecution: false,
    providerSnapshotFingerprint: currentProviderSnapshotFingerprint,
    completedAt: proofCompletedAt?.toISOString() ?? null,
    nextAttemptAt: proofNextAttemptAt?.toISOString() ?? null,
    providerRetryNotBeforeAt: proofProviderNotBeforeAt?.toISOString() ?? null,
  });
  const signal = createDeferredFailureHandoffSignal({
    state: "AVAILABLE",
    sourceBatchIncidentDigest,
    sourceProofDigest,
    providerFamilyKey: input.incident.providerFamilyKey,
    canonicalFailureFingerprint: input.incident.failureFingerprint,
    observedFailureFingerprint,
    claimedProviderSnapshotFingerprint: currentProviderSnapshotFingerprint,
    observedProviderSnapshotFingerprint: currentProviderSnapshotFingerprint,
    runtimeVersion: effectiveRuntime,
    cooldownExpiresAt: cooldownExpiresAt.toISOString(),
    providerNotBeforeAt: detachedNotBeforeAt?.toISOString() ?? null,
    eligibleAt: eligibleAt.toISOString(),
    sourceVerificationWatchMode: "WATCH_SETTLED",
    sourceResult: "NEEDS_HUMAN",
    sourceAttemptConsumed: true,
    confirmationStarted: false,
  });
  if (!parseDeferredFailureHandoffSignal(signal)) return false;
  const legacySourceRecordDigest =
    createDeferredFailureHandoffLegacySourceRecordDigest({
      sourceBatchIncidentDigest,
      sourceProofDigest,
      courseRef,
      providerFamilyKey: input.incident.providerFamilyKey,
      canonicalFailureFingerprint: input.incident.failureFingerprint,
      observedFailureFingerprint,
      providerSnapshotFingerprint: currentProviderSnapshotFingerprint,
      runtimeVersion: effectiveRuntime,
      cooldownExpiresAt: cooldownExpiresAt.toISOString(),
      providerNotBeforeAt: detachedNotBeforeAt?.toISOString() ?? null,
      sourceVerificationWatchMode: "WATCH_SETTLED",
      sourceResult: "NEEDS_HUMAN",
      sourceBatchStatus: "PARTIAL",
      sourceDerivedOutcome: "needs_human",
      sourceAttemptConsumed: true,
    });
  const idempotencyKey = `course-monitoring-deferred-failure-recovery:${input.incident.id}:${input.incident.cycle}:${signal.signalDigest}`;
  const priorRecovery = await transaction.courseMonitoringEvent.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  if (priorRecovery) return false;

  const sourceBatchFenced = await transaction.courseSupportBatch.updateMany({
    where: {
      id: sourceEntry.batch.id,
      status: "PARTIAL",
      providerFamilyKey: input.incident.providerFamilyKey,
      failureFingerprint: input.incident.failureFingerprint,
      baseSha: sourceEntry.batch.baseSha,
      releaseSha: sourceEntry.batch.releaseSha,
      deployedAt: sourceEntry.batch.deployedAt,
      completedAt: sourceEntry.batch.completedAt,
      revision: sourceEntry.batch.revision,
      updatedAt: sourceEntry.batch.updatedAt,
      summary: { equals: sourceEntry.batch.summary as Prisma.InputJsonValue },
    },
    data: {
      revision: { increment: 0 },
      updatedAt: sourceEntry.batch.updatedAt,
    },
  });
  const sourceEntryFenced =
    await transaction.courseSupportBatchIncident.updateMany({
      where: {
        id: sourceEntry.id,
        batchId: sourceEntry.batch.id,
        incidentId: input.incident.id,
        courseId: input.courseId,
        cycle: input.incident.cycle,
        result: "NEEDS_HUMAN",
        proofSnapshot: {
          equals: sourceEntry.proofSnapshot as Prisma.InputJsonValue,
        },
        verifiedAt: sourceEntry.verifiedAt,
        createdAt: sourceEntry.createdAt,
        updatedAt: sourceEntry.updatedAt,
      },
      data: { updatedAt: sourceEntry.updatedAt },
    });
  const sourceRequestFenced =
    await transaction.courseSupportVerificationRequest.updateMany({
      where: {
        id: sourceRequest.id,
        batchIncidentId: sourceEntry.id,
        releaseSha: sourceRequest.releaseSha,
        runtimeVersion: sourceRequest.runtimeVersion,
        status: sourceRequest.status,
        revision: sourceRequest.revision,
        attemptCount: sourceRequest.attemptCount,
        startedAt: sourceRequest.startedAt,
        outcome: sourceRequest.outcome,
        failureClass: sourceRequest.failureClass,
        evidence: {
          equals: sourceRequest.evidence as Prisma.InputJsonValue,
        },
        lastError: sourceRequest.lastError,
        providerSnapshotFingerprint: sourceRequest.providerSnapshotFingerprint,
        nextAttemptAt: sourceRequest.nextAttemptAt,
        completedAt: sourceRequest.completedAt,
        createdAt: sourceRequest.createdAt,
        updatedAt: sourceRequest.updatedAt,
      },
      data: {
        revision: { increment: 0 },
        updatedAt: sourceRequest.updatedAt,
      },
    });
  if (
    sourceBatchFenced.count !== 1 ||
    sourceEntryFenced.count !== 1 ||
    sourceRequestFenced.count !== 1
  ) {
    throw new Error(
      "The legacy deferred-failure source changed during watchdog recovery.",
    );
  }

  const nextDeadlineAt = getDeferredFailureHandoffEscalationDeadline(
    eligibleAt,
    input.incident.activeRealSearchCount,
  );
  const incidentUpdated = await transaction.courseSupportIncident.updateMany({
    where: {
      id: input.incident.id,
      courseId: input.courseId,
      cycle: input.incident.cycle,
      revision: input.incident.revision,
      status: "NEEDS_HUMAN",
      kind: "FETCH_FAILED",
      providerFamilyKey: input.incident.providerFamilyKey,
      failureClass: "HTTP_5XX",
      failureFingerprint: input.incident.failureFingerprint,
      humanReviewReason: "AUTOMATION_STALLED",
      activeBatchId: null,
      nextAttemptAt: null,
      nextReminderAt: input.incident.nextReminderAt,
      escalationDeadlineAt: input.incident.escalationDeadlineAt,
      escalatedAt: input.incident.escalatedAt,
      lastSeenAt: input.incident.lastSeenAt,
    },
    data: {
      status: "AUTO_INVESTIGATING",
      humanReviewReason: null,
      escalationDeadlineAt: nextDeadlineAt,
      nextReminderAt: null,
      nextAttemptAt: eligibleAt,
      nextAction:
        "Run one exact verifier-only confirmation after the failure-only cooldown.",
      revision: { increment: 1 },
    },
  });
  if (incidentUpdated.count !== 1) {
    throw new Error(
      "The parked course incident changed during legacy deferred-failure recovery.",
    );
  }
  const statusUpdated = await transaction.courseMonitoringStatus.updateMany({
    where: {
      courseId: input.courseId,
      state: "ENGINEERING_VERIFICATION_NEEDED",
      stateChangedAt: input.monitoringStatus.stateChangedAt,
      revision: input.monitoringStatus.revision,
      failureFingerprint: input.monitoringStatus.failureFingerprint,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
    },
    data: {
      state: "AUTO_INVESTIGATING",
      failureFingerprint: input.incident.failureFingerprint,
      nextAutomaticAttemptAt: eligibleAt,
      revalidationRequestedAt: eligibleAt,
      stateChangedAt: eligibleAt,
      revision: { increment: 1 },
    },
  });
  if (statusUpdated.count !== 1) {
    throw new Error(
      "The parked monitoring state changed during legacy deferred-failure recovery.",
    );
  }
  await appendMonitoringEvent(transaction, {
    courseId: input.courseId,
    incidentId: input.incident.id,
    eventType: "REVALIDATION_REQUESTED",
    source: input.source,
    fromState: input.monitoringStatus.state,
    toState: "AUTO_INVESTIGATING",
    failureFingerprint: input.incident.failureFingerprint,
    runtimeVersion: effectiveRuntime,
    message:
      "The watchdog restored one verifier-only failure confirmation from exact durable cooldown evidence.",
    idempotencyKey,
    occurredAt: eligibleAt,
    audit: {
      schemaVersion: 1,
      action: "deferred_failure_handoff_legacy_recovery",
      cycle: input.incident.cycle,
      deferredFailureHandoff: signal,
      legacySourceRecordDigest,
      sourceBatchIncidentDigest,
      sourceProofDigest,
      sourceResult: "NEEDS_HUMAN",
      sourceBatchStatus: "PARTIAL",
      sourceDerivedOutcome: "needs_human",
      sourceVerificationWatchMode: "WATCH_SETTLED",
      sourceAttemptConsumed: true,
      eligibleAt: eligibleAt.toISOString(),
      nextEscalationDeadlineAt: nextDeadlineAt.toISOString(),
      sameCycleRecovery: true,
      oneShotPerEvidenceSnapshot: true,
      preservesCanonicalFailureFingerprint: true,
      preservesAttemptLedger: true,
      preservesAttemptCount: true,
      customerDataIncluded: false,
    },
  });
  return true;
}

async function resumeIncompleteAutomationStalledPlaybook(
  transaction: Prisma.TransactionClient,
  input: {
    courseId: string;
    incident: DeadlineIncidentSnapshot;
    monitoringStatus: DeadlineMonitoringStatusSnapshot;
    playbookAssessment: ReturnType<typeof assessAutomationPlaybook>;
    endpointEvent: {
      incidentId: string | null;
      eventType: string;
      occurredAt: Date;
      audit: Prisma.JsonValue | null;
    };
    now: Date;
    source: Extract<
      CourseMonitoringEventSource,
      "SEARCH_WORKFLOW" | "RECOVERY_CRON"
    >;
  },
) {
  const attemptLedgerFingerprint = createHash("sha256")
    .update(
      stableCourseProviderExecutionEvidenceValue(
        input.incident.attemptLedger ?? null,
      ),
    )
    .digest("hex");
  const idempotencyKey = `course-monitoring-incomplete-endpoint-retry:${input.incident.id}:${input.incident.cycle}:${attemptLedgerFingerprint}:${input.playbookAssessment.nextStage}`;
  const priorRecovery = await transaction.courseMonitoringEvent.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  if (priorRecovery) return false;

  const nextDeadlineAt = getCourseMonitoringEscalationDeadline(
    input.now,
    input.incident.activeRealSearchCount,
  );
  const incidentUpdated = await transaction.courseSupportIncident.updateMany({
    where: {
      id: input.incident.id,
      courseId: input.courseId,
      cycle: input.incident.cycle,
      revision: input.incident.revision,
      status: "NEEDS_HUMAN",
      humanReviewReason: "AUTOMATION_STALLED",
      activeBatchId: null,
      nextAttemptAt: null,
      escalationDeadlineAt: input.incident.escalationDeadlineAt,
      escalatedAt: input.incident.escalatedAt,
    },
    data: {
      status: "AUTO_INVESTIGATING",
      humanReviewReason: null,
      escalationDeadlineAt: nextDeadlineAt,
      nextReminderAt: null,
      nextAttemptAt: input.now,
      nextAction:
        "Continue the next incomplete current-cycle playbook stage before requesting human review.",
      revision: { increment: 1 },
    },
  });
  if (incidentUpdated.count !== 1) {
    throw new Error(
      "The incomplete course incident changed while its automatic endpoint continuation was reopened.",
    );
  }
  const statusUpdated = await transaction.courseMonitoringStatus.updateMany({
    where: {
      courseId: input.courseId,
      state: "ENGINEERING_VERIFICATION_NEEDED",
      stateChangedAt: input.monitoringStatus.stateChangedAt,
      revision: input.monitoringStatus.revision,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
    },
    data: {
      state: "AUTO_INVESTIGATING",
      nextAutomaticAttemptAt: input.now,
      revalidationRequestedAt: input.now,
      stateChangedAt: input.now,
      revision: { increment: 1 },
    },
  });
  if (statusUpdated.count !== 1) {
    throw new Error(
      "The incomplete course monitoring state changed while its automatic endpoint continuation was reopened.",
    );
  }
  if (input.incident.activeRealSearchCount > 0) {
    await queueActiveRealSearchesForCourse(
      transaction,
      input.courseId,
      input.now,
    );
  }
  await appendMonitoringEvent(transaction, {
    courseId: input.courseId,
    incidentId: input.incident.id,
    eventType: "REVALIDATION_REQUESTED",
    source: input.source,
    fromState: input.monitoringStatus.state,
    toState: "AUTO_INVESTIGATING",
    failureFingerprint: input.incident.failureFingerprint,
    message:
      "The watchdog resumed the next incomplete current-cycle playbook stage from durable evidence.",
    idempotencyKey,
    occurredAt: input.now,
    audit: {
      action: "resume_incomplete_automation_stalled_playbook",
      cycle: input.incident.cycle,
      playbookVersion: input.playbookAssessment.version,
      playbookConclusion: input.playbookAssessment.conclusion,
      playbookCompletedStageCount:
        input.playbookAssessment.completedStages.length,
      nextStage: input.playbookAssessment.nextStage,
      attemptLedgerFingerprint,
      priorEndpointAt: input.endpointEvent.occurredAt.toISOString(),
      nextEscalationDeadlineAt: nextDeadlineAt.toISOString(),
      sameCycleRecovery: true,
      oneShotPerEvidenceSnapshot: true,
      preservesAttemptLedger: true,
      preservesAttemptCount: true,
      preservesOperatorEvidence: true,
      customerDataIncluded: false,
    },
  });
  return true;
}

async function persistAutomationStalledEndpoint(
  transaction: Prisma.TransactionClient,
  input: {
    courseId: string;
    incident: DeadlineIncidentSnapshot;
    monitoringStatus: DeadlineMonitoringStatusSnapshot;
    playbookAssessment: ReturnType<typeof assessAutomationPlaybook>;
    expectedActiveBatchId: string | null;
    endpointAt: Date;
    existingDurableParkingProof?: boolean;
    source: Extract<
      CourseMonitoringEventSource,
      "SEARCH_WORKFLOW" | "RECOVERY_CRON"
    >;
  },
) {
  const idempotencyKey = createDeadlineStallIdempotencyKey({
    courseId: input.courseId,
    incidentId: input.incident.id,
    cycle: input.incident.cycle,
    escalationDeadlineAt: input.incident.escalationDeadlineAt,
  });
  const parkingIdempotencyKey = `${idempotencyKey}:parked`;
  const endpointEventSelect = {
    id: true,
    incidentId: true,
    eventType: true,
    occurredAt: true,
    audit: true,
  } as const;
  const [priorEndpoint, priorParkingUpgrade] = await Promise.all([
    transaction.courseMonitoringEvent.findUnique({
      where: { idempotencyKey },
      select: endpointEventSelect,
    }),
    transaction.courseMonitoringEvent.findUnique({
      where: { idempotencyKey: parkingIdempotencyKey },
      select: endpointEventSelect,
    }),
  ]);
  const endpointAt =
    priorEndpoint?.occurredAt ??
    priorParkingUpgrade?.occurredAt ??
    input.endpointAt;
  const priorEndpointHasDurableParking = hasDurableWaitForMaterialChangeProof({
    incidentId: input.incident.id,
    incidentCycle: input.incident.cycle,
    incidentStatus: input.incident.status,
    humanReviewReason: input.incident.humanReviewReason,
    incidentEscalatedAt: input.incident.escalatedAt,
    escalationDeadlineAt: input.incident.escalationDeadlineAt,
    monitoringState: input.monitoringStatus.state,
    endpointEvents: [priorEndpoint, priorParkingUpgrade].filter(
      (event) => event !== null,
    ),
  });
  const durableParkingProofExists = Boolean(
    input.existingDurableParkingProof || priorEndpointHasDurableParking,
  );
  const endpointAlreadyApplied = Boolean(
    durableParkingProofExists &&
    input.expectedActiveBatchId === null &&
    input.incident.activeBatchId === null &&
    input.incident.status === "NEEDS_HUMAN" &&
    input.incident.humanReviewReason === "AUTOMATION_STALLED" &&
    input.incident.nextAttemptAt === null &&
    input.incident.escalatedAt?.getTime() === endpointAt.getTime() &&
    input.monitoringStatus.state === "ENGINEERING_VERIFICATION_NEEDED" &&
    input.monitoringStatus.nextAutomaticAttemptAt === null &&
    input.monitoringStatus.revalidationRequestedAt === null &&
    input.monitoringStatus.stateChangedAt?.getTime() === endpointAt.getTime(),
  );
  if (endpointAlreadyApplied) {
    return { endpointAt, alreadyApplied: true };
  }

  const incidentUpdated = await transaction.courseSupportIncident.updateMany({
    where: {
      id: input.incident.id,
      courseId: input.courseId,
      cycle: input.incident.cycle,
      revision: input.incident.revision,
      status: input.incident.status,
      activeBatchId: input.expectedActiveBatchId,
    },
    data: {
      status: "NEEDS_HUMAN",
      activeBatchId: null,
      humanReviewReason: "AUTOMATION_STALLED",
      escalatedAt: endpointAt,
      nextReminderAt: endpointAt,
      nextAttemptAt: null,
      nextAction:
        "Wait for a material provider, failure, reader-capability, relevant implementation, or operator change before retrying.",
      revision: { increment: 1 },
    },
  });
  if (incidentUpdated.count !== 1) {
    throw new Error(
      "The course incident changed while its automation-stalled endpoint was reconciled.",
    );
  }
  const statusUpdated = await transaction.courseMonitoringStatus.updateMany({
    where: {
      courseId: input.courseId,
      state: input.monitoringStatus.state,
      stateChangedAt: input.monitoringStatus.stateChangedAt,
      revision: input.monitoringStatus.revision,
    },
    data: {
      state: "ENGINEERING_VERIFICATION_NEEDED",
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      stateChangedAt: endpointAt,
      revision: { increment: 1 },
    },
  });
  if (statusUpdated.count !== 1) {
    throw new Error(
      "The course monitoring status changed while its automation-stalled endpoint was reconciled.",
    );
  }
  if (!durableParkingProofExists) {
    await appendMonitoringEvent(transaction, {
      courseId: input.courseId,
      incidentId: input.incident.id,
      eventType: "HUMAN_REVIEW_REQUESTED",
      source: input.source,
      fromState: input.monitoringStatus.state,
      toState: "ENGINEERING_VERIFICATION_NEEDED",
      failureFingerprint: input.incident.failureFingerprint,
      message:
        "The endpoint deadline arrived before the bounded automated playbook could finish.",
      idempotencyKey: priorEndpoint ? parkingIdempotencyKey : idempotencyKey,
      occurredAt: endpointAt,
      audit: {
        cycle: input.incident.cycle,
        activeDemand: input.incident.activeRealSearchCount > 0,
        customerState: "NEEDS_HUMAN_REVIEW",
        playbookVersion: input.playbookAssessment.version,
        playbookConclusion: input.playbookAssessment.conclusion,
        playbookExhausted: false,
        automationStalled: true,
        parkedUntilMaterialChange: true,
        nextStage: input.playbookAssessment.nextStage,
        escalationDeadlineAt:
          input.incident.escalationDeadlineAt?.toISOString() ?? null,
        customerDataIncluded: false,
      },
    });
  }
  return { endpointAt, alreadyApplied: false };
}

async function persistExhaustedHumanReviewEndpoint(
  transaction: Prisma.TransactionClient,
  input: {
    courseId: string;
    incident: DeadlineIncidentSnapshot;
    monitoringStatus: DeadlineMonitoringStatusSnapshot;
    bookingAccessMode?: string | null;
    automationReason?: string | null;
    expectedActiveBatchId: string;
    endpointAt: Date;
    source: Extract<
      CourseMonitoringEventSource,
      "SEARCH_WORKFLOW" | "RECOVERY_CRON"
    >;
  },
) {
  const humanReviewReason = inferHumanReviewReason({
    kind: input.incident.kind,
    failureClass: input.incident.failureClass,
    bookingAccessMode: input.bookingAccessMode,
    automationReason: input.automationReason,
  });
  const retryAt = getHumanReviewRetryAt(
    input.endpointAt,
    input.incident.activeRealSearchCount,
  );
  const incidentUpdated = await transaction.courseSupportIncident.updateMany({
    where: {
      id: input.incident.id,
      courseId: input.courseId,
      cycle: input.incident.cycle,
      revision: input.incident.revision,
      status: input.incident.status,
      activeBatchId: input.expectedActiveBatchId,
    },
    data: {
      status: "NEEDS_HUMAN",
      activeBatchId: null,
      humanReviewReason,
      escalatedAt: input.incident.escalatedAt ?? input.endpointAt,
      nextReminderAt: input.endpointAt,
      nextAttemptAt: retryAt,
      revision: { increment: 1 },
    },
  });
  if (incidentUpdated.count !== 1) {
    throw new Error(
      "The exhausted course incident changed during stale batch endpoint reconciliation.",
    );
  }
  const statusUpdated = await transaction.courseMonitoringStatus.updateMany({
    where: {
      courseId: input.courseId,
      state: input.monitoringStatus.state,
      stateChangedAt: input.monitoringStatus.stateChangedAt,
      revision: input.monitoringStatus.revision,
    },
    data: {
      state: "ENGINEERING_VERIFICATION_NEEDED",
      nextAutomaticAttemptAt: retryAt,
      revalidationRequestedAt: null,
      stateChangedAt: input.endpointAt,
      revision: { increment: 1 },
    },
  });
  if (statusUpdated.count !== 1) {
    throw new Error(
      "The exhausted course monitoring state changed during stale batch endpoint reconciliation.",
    );
  }
  if (input.incident.activeRealSearchCount > 0) {
    await queueActiveRealSearchesForCourse(
      transaction,
      input.courseId,
      input.endpointAt,
    );
  }
  const playbookAssessment = assessAutomationPlaybook(
    input.incident.attemptLedger,
    input.incident.cycle,
  );
  await appendMonitoringEvent(transaction, {
    courseId: input.courseId,
    incidentId: input.incident.id,
    eventType: "HUMAN_REVIEW_REQUESTED",
    source: input.source,
    fromState: input.monitoringStatus.state,
    toState: "ENGINEERING_VERIFICATION_NEEDED",
    failureFingerprint: input.incident.failureFingerprint,
    message:
      "The bounded automated playbook ended without fresh runnable proof.",
    occurredAt: input.endpointAt,
    audit: {
      cycle: input.incident.cycle,
      activeDemand: input.incident.activeRealSearchCount > 0,
      customerState: "NEEDS_HUMAN_REVIEW",
      playbookVersion: playbookAssessment.version,
      playbookConclusion: playbookAssessment.conclusion,
      playbookExhausted: true,
      automationStalled: false,
      nextStage: playbookAssessment.nextStage,
      escalationDeadlineAt:
        input.incident.escalationDeadlineAt?.toISOString() ?? null,
      automaticRecheckHours: 6,
      customerDataIncluded: false,
    },
  });
}

async function fenceAndLoadFreshBatchSuccessProbes(
  transaction: Prisma.TransactionClient,
  input: {
    batch: DeadlineBatchSnapshot;
    now: Date;
  },
) {
  const courseIds = [
    ...new Set(input.batch.incidents.map((entry) => entry.courseId)),
  ].sort();

  /*
   * CourseProbe inserts take a foreign-key KEY SHARE lock on the referenced
   * Course row. Taking the stronger row lock in stable order therefore waits
   * for an in-flight insert and prevents a new insert until this transaction
   * commits. The reads below are consequently the final pre-closeout view:
   * a success that began before this fence is adopted, while a later success
   * serializes after the endpoint decision and repairs it normally.
   */
  await transaction.$queryRaw(
    Prisma.sql`SELECT "id"
               FROM "Course"
               WHERE "id" IN (${Prisma.join(courseIds)})
               ORDER BY "id"
               FOR UPDATE`,
  );

  const probes = await Promise.all(
    input.batch.incidents.map(async (entry) => {
      const probe = await transaction.courseProbe.findFirst({
        where: {
          courseId: entry.courseId,
          outcome: { in: ["MATCH_FOUND", "NO_MATCH"] },
          observedAt: {
            gt: entry.incident.lastSeenAt,
            lte: input.now,
          },
          teeSearch: {
            status: "ACTIVE",
            mode: "OUTDOOR",
            trafficClass: {
              notIn: [...syntheticWebsiteTrafficClasses],
            },
          },
        },
        orderBy: [{ observedAt: "desc" }, { id: "desc" }],
        select: {
          outcome: true,
          observedAt: true,
          runtimeVersion: true,
        },
      });
      return [entry.incidentId, probe] as const;
    }),
  );

  const probeByIncidentId = new Map<
    string,
    DeadlineBatchIncidentSnapshot["course"]["probes"][number]
  >();
  for (const [incidentId, probe] of probes) {
    if (probe) {
      probeByIncidentId.set(incidentId, probe);
    }
  }
  return probeByIncidentId;
}

function getDeadlineProviderSnapshotFingerprint(
  course: DeadlineBatchIncidentSnapshot["course"],
) {
  if (
    !course.detectedPlatform ||
    !course.bookingMethod ||
    !course.automationEligibility
  ) {
    return null;
  }
  return buildCourseSupportProviderSnapshotFingerprint({
    ...course,
    detectedPlatform: course.detectedPlatform,
    bookingMethod: course.bookingMethod,
    automationEligibility: course.automationEligibility,
  });
}

function awaitingImplementationRepairOwner(batch: DeadlineBatchSnapshot, entry: DeadlineBatchIncidentSnapshot, now: Date) {
  const summary = asMonitoringJsonRecord(batch.summary);
  const remediation = asMonitoringJsonRecord(summary.remediation);
  const progress = { ...batch, result: entry.result, summary, now };
  if (now.getTime() - batch.leaseExpiresAt.getTime() >= REPAIR_OWNER_GRACE_MS || !batch.ownerThreadId ||
      batch.incidents.length !== 1 || entry.incident.status !== "AUTO_INVESTIGATING" ||
      entry.course.monitoringStatus?.state !== "AUTO_INVESTIGATING" ||
      typeof summary.dispatchAssignmentRef !== "string" || !/^course-assignment-[a-f0-9-]{36}$/u.test(summary.dispatchAssignmentRef) ||
      remediation.reason !== "FAILED_LEARNER_IMPLEMENTATION_HANDOFF" || remediation.workMode !== "IMPLEMENT_REUSABLE_SUPPORT" ||
      !(interruptedClaimedFullRepairPaths(progress) || interruptedRegisteredFullRepairPaths(progress)) ||
      entry.verificationRequests.some(request => ["QUEUED", "CHECKING", "RETRYABLE_FAILED"].includes(request.status))) return false;

  const claim = readCourseSupportRemediationClaimAttempt({ summary, courseId: entry.courseId, expectedAttemptCount: 1 });
  return Boolean(claim?.actionPlan?.primaryAction === "IMPLEMENT_REUSABLE_SUPPORT" &&
    claim.actionPlan.allowedActions.includes("INVESTIGATE_PUBLIC_SOURCE") &&
    courseSupportFailureFingerprintsMatch(claim.failureFingerprint, entry.incident.failureFingerprint) &&
    claim.providerSnapshotFingerprint === getDeadlineProviderSnapshotFingerprint(entry.course));
}

function assessStaleDiscoveryImplementationHandoff(input: {
  batch: DeadlineBatchSnapshot;
  entry: DeadlineBatchIncidentSnapshot;
  now: Date;
}): "NOT_APPLICABLE" | "UNPROVEN" | "AVAILABLE" | "CONSUMED" {
  const { batch, entry, now } = input;
  const incident = entry.incident;
  const summary = asMonitoringJsonRecord(batch.summary);
  const remediation = asMonitoringJsonRecord(summary.remediation);
  // Recover only the crash gap after this exact owned discovery action. This
  // is not an admission path for old, unowned, or already-human incidents.
  if (
    remediation.workMode !== "ADVANCE_DISCOVERY" ||
    remediation.playbookStage !== "INDEPENDENT_CONFIRMATION" ||
    incident.activeBatchId !== batch.id ||
    incident.status !== "AUTO_INVESTIGATING" ||
    entry.course.monitoringStatus?.state !== "AUTO_INVESTIGATING" ||
    incident.humanReviewReason !== null ||
    incident.escalatedAt !== null ||
    incident.resolvedAt !== null ||
    incident.resolution !== null ||
    !["PENDING", "STALE_EVIDENCE", "RETRY_SCHEDULED"].includes(entry.result)
  ) {
    return "NOT_APPLICABLE";
  }
  const assessment = assessAutomationPlaybook(
    incident.attemptLedger,
    incident.cycle,
  );
  if (!assessment.valid || assessment.cycle !== incident.cycle) {
    return "UNPROVEN";
  }
  if (assessment.conclusion !== "UNRESOLVED_EXHAUSTED") {
    return "NOT_APPLICABLE";
  }
  if (
    !COURSE_SUPPORT_FAILURE_CLASSES.has(
      incident.failureClass as CourseSupportFailureClass,
    )
  ) {
    return "UNPROVEN";
  }
  const proof = asMonitoringJsonRecord(entry.proofSnapshot);
  const observedFailureClass = proof.failureClass;
  if (
    observedFailureClass !== undefined &&
    observedFailureClass !== null &&
    !COURSE_SUPPORT_FAILURE_CLASSES.has(
      observedFailureClass as CourseSupportFailureClass,
    )
  ) {
    return "UNPROVEN";
  }
  if (
    (observedFailureClass ?? incident.failureClass) === "MISSING_SOURCE" &&
    isTransientCourseSupportFailure(incident.failureClass as CourseSupportFailureClass)
  ) {
    // This refinement belongs to the existing one-shot deferred failure
    // confirmation lane, not to a new reusable implementation handoff.
    return "NOT_APPLICABLE";
  }
  const route = routeCourseSupportRemediation({
    ...entry.course,
    failureClass: (observedFailureClass ??
      incident.failureClass) as CourseSupportFailureClass,
    discoveryAttempt: "HTTP_INCONCLUSIVE",
    attemptCount: 0,
    playbookAssessment: assessment,
    now,
  });
  if (
    route.reason !== "EXHAUSTED_DISCOVERY_IMPLEMENTATION_HANDOFF" ||
    route.workMode !== "IMPLEMENT_REUSABLE_SUPPORT" ||
    route.allowUnchangedRuntime ||
    !route.requiresImplementationPath
  ) {
    return "NOT_APPLICABLE";
  }
  const courseRef = createHash("sha256")
    .update(entry.courseId)
    .digest("hex")
    .slice(0, 24);
  const attempts = remediation.attempts;
  if (
    !Array.isArray(attempts) ||
    attempts.length !== batch.incidents.length ||
    new Set(
      attempts.map((attempt) => asMonitoringJsonRecord(attempt).courseRef),
    ).size !== attempts.length ||
    !attempts.every((attempt) =>
      batch.incidents.some((member) =>
        createHash("sha256").update(member.courseId).digest("hex").slice(0, 24) ===
        asMonitoringJsonRecord(attempt).courseRef,
      ),
    )
  ) {
    return "UNPROVEN";
  }
  const attempt = asMonitoringJsonRecord(
    attempts.find(
      (candidate) => asMonitoringJsonRecord(candidate).courseRef === courseRef,
    ),
  );
  const plan = parseCourseSupportClaimActionPlan(attempt.actionPlan);
  const approach = asMonitoringJsonRecord(attempt.approach);
  const ledger = parseAutomationPlaybookLedger(incident.attemptLedger);
  const currentCycleEvents = ledger?.events.filter(
    (event) => event.cycle === incident.cycle,
  ) ?? [];
  const claimEventCount = attempt.playbookEventCountAtClaim;
  const snapshot = getDeadlineProviderSnapshotFingerprint(entry.course);
  if (
    !snapshot ||
    !plan ||
    plan.primaryAction !== "VERIFY_CURRENT_RUNTIME" ||
    plan.allowedActions.length !== 1 ||
    plan.route.workMode !== "ADVANCE_DISCOVERY" ||
    plan.route.playbookStage !== "INDEPENDENT_CONFIRMATION" ||
    !courseSupportActionPlanMatchesRoute({
      plan,
      workMode: "ADVANCE_DISCOVERY",
      strategyAction: plan.route.strategyAction,
      playbookStage: "INDEPENDENT_CONFIRMATION",
    }) ||
    approach.workMode !== plan.route.workMode ||
    approach.strategyAction !== plan.route.strategyAction ||
    approach.playbookStage !== plan.route.playbookStage ||
    Object.keys(approach).length !== 3 ||
    remediation.strategyAction !== plan.route.strategyAction ||
    remediation.allowUnchangedRuntime !== true ||
    remediation.requiresImplementationPath !== false ||
    remediation.retryBudget !== null ||
    !Array.isArray(summary.plannedPaths) ||
    summary.plannedPaths.length !== 0 ||
    attempt.providerSnapshotFingerprint !== snapshot ||
    attempt.failureFingerprint !== incident.failureFingerprint ||
    batch.failureFingerprint !== incident.failureFingerprint ||
    batch.providerFamilyKey !== incident.providerFamilyKey ||
    entry.course.monitoringStatus.failureFingerprint !== incident.failureFingerprint ||
    batch.releaseSha !== batch.baseSha ||
    !/^[a-f0-9]{40}$/u.test(batch.baseSha) ||
    attempt.runtimeVersion !== batch.baseSha ||
    !(batch.deployedAt instanceof Date) ||
    !ledger ||
    ledger.events.at(-1)?.cycle !== incident.cycle ||
    !Number.isSafeInteger(claimEventCount) ||
    (claimEventCount as number) < 1 ||
    (claimEventCount as number) >= currentCycleEvents.length
  ) {
    return "UNPROVEN";
  }
  const atClaim = assessAutomationPlaybook(
    {
      ...ledger,
      events: ledger.events.slice(
        0,
        currentCycleEvents[(claimEventCount as number) - 1].sequence,
      ),
    },
    incident.cycle,
  );
  const afterClaim = currentCycleEvents.slice(claimEventCount as number);
  if (
    !atClaim.valid ||
    atClaim.cycle !== incident.cycle ||
    atClaim.conclusion !== "INCOMPLETE" ||
    atClaim.nextStage !== "INDEPENDENT_CONFIRMATION" ||
    !afterClaim.every((event) =>
      event.cycle === incident.cycle &&
      event.stage === "INDEPENDENT_CONFIRMATION" &&
      event.runtimeVersion === batch.baseSha &&
      // Runtime playbook events identify the stage result, not the incident
      // grouping failure. The claimed snapshot and incident CAS bind the latter.
      event.failureFingerprint === `PLAYBOOK:${event.stage}:${
        event.technicalReason ?? event.factualDisposition ?? event.skipReason ??
        event.failureClass ?? event.transition
      }` &&
      new Date(event.observedAt).getTime() >= entry.createdAt.getTime() &&
      new Date(event.observedAt).getTime() >= batch.deployedAt!.getTime() &&
      new Date(event.observedAt).getTime() <= now.getTime(),
    ) ||
    !afterClaim.some((event) =>
      event.transition === "COMPLETED" &&
      event.providerExecution === true &&
      event.evidenceKind === "RENDERED_PAGE",
    )
  ) {
    return "UNPROVEN";
  }
  // A capped array alone cannot establish that implementation was never
  // claimed. The filtered count must prove that this is the complete history.
  const history = incident.batchIncidents;
  if (
    !Array.isArray(history) ||
    history.length > 20 ||
    incident._count?.batchIncidents !== history.length ||
    new Set(history.map((prior) => prior.id)).size !== history.length
  ) {
    return "UNPROVEN";
  }
  for (const prior of history) {
    if (
      !prior.id ||
      prior.incidentId !== incident.id ||
      prior.courseId !== entry.courseId ||
      !Number.isSafeInteger(prior.cycle) ||
      prior.cycle < 1 ||
      prior.cycle > incident.cycle ||
      !prior.batch.id ||
      prior.batch.id === batch.id ||
      !(prior.batch.completedAt instanceof Date) ||
      prior.batch.completedAt > now
    ) {
      return "UNPROVEN";
    }
    if (prior.cycle !== incident.cycle) continue;
    const priorSummary = asMonitoringJsonRecord(prior.batch.summary);
    for (const [index, records] of [
      asMonitoringJsonRecord(priorSummary.remediation).attempts,
      asMonitoringJsonRecord(priorSummary.closeout).remediationAttempts,
    ].entries()) {
      if (!Array.isArray(records)) return "UNPROVEN";
      const matches = records.filter((record) => asMonitoringJsonRecord(record).courseRef === courseRef);
      if (matches.length !== 1) return "UNPROVEN";
      const record = asMonitoringJsonRecord(matches[0]);
      const priorApproach = asMonitoringJsonRecord(record.approach);
      const priorPlan = parseCourseSupportClaimActionPlan(record.actionPlan);
      if (
        typeof record.providerSnapshotFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(record.providerSnapshotFingerprint) ||
        typeof record.failureFingerprint !== "string" ||
        !record.failureFingerprint ||
        !["ADVANCE_DISCOVERY", "VERIFY_TRANSIENT", "IMPLEMENT_REUSABLE_SUPPORT", "COMPLETE_CLASSIFICATION"].includes(String(priorApproach.workMode)) ||
        Object.keys(priorApproach).length !== 3 ||
        !MONITORING_STRATEGY_ACTIONS.includes(
          priorApproach.strategyAction as typeof MONITORING_STRATEGY_ACTIONS[number],
        ) ||
        !(priorApproach.playbookStage === null ||
          AUTOMATION_PLAYBOOK_STAGES.includes(priorApproach.playbookStage as typeof AUTOMATION_PLAYBOOK_STAGES[number])) ||
        (index === 0 && (
          !priorPlan ||
          priorPlan.route.workMode !== priorApproach.workMode ||
          priorPlan.route.strategyAction !== priorApproach.strategyAction ||
          priorPlan.route.playbookStage !== priorApproach.playbookStage ||
          !Number.isSafeInteger(record.playbookEventCountAtClaim) ||
          (record.playbookEventCountAtClaim as number) < 0
        )) ||
        (index === 1 && (
          typeof record.consumed !== "boolean" ||
          typeof record.runtimeVersion !== "string" ||
          !/^[a-f0-9]{40}$/u.test(record.runtimeVersion) ||
          !Number.isSafeInteger(record.activeRealSearchCount) ||
          (record.activeRealSearchCount as number) < 0
        ))
      ) return "UNPROVEN";
      if (
        record.providerSnapshotFingerprint === snapshot &&
        record.failureFingerprint === incident.failureFingerprint &&
        priorApproach.workMode === "IMPLEMENT_REUSABLE_SUPPORT"
      ) return "CONSUMED";
    }
  }
  return "AVAILABLE";
}

async function reconcileStaleBatchOwnershipAtEndpoint(
  transaction: Prisma.TransactionClient,
  input: {
    batch: DeadlineBatchSnapshot;
    currentCourseId: string;
    currentIncidentId: string;
    now: Date;
    source: Extract<
      CourseMonitoringEventSource,
      "SEARCH_WORKFLOW" | "RECOVERY_CRON"
    >;
  },
) {
  const { batch } = input;
  const activeIncidentIds = new Set(
    batch.activeIncidents.map((incident) => incident.id),
  );
  const activeEntries = batch.incidents.filter((entry) =>
    activeIncidentIds.has(entry.incidentId),
  );
  const currentEntry = activeEntries.find(
    (entry) =>
      entry.incidentId === input.currentIncidentId &&
      entry.courseId === input.currentCourseId,
  );
  const batchHasUniqueEntryIdentity =
    new Set(batch.incidents.map((entry) => entry.id)).size ===
      batch.incidents.length &&
    new Set(batch.incidents.map((entry) => entry.incidentId)).size ===
      batch.incidents.length &&
    new Set(batch.incidents.map((entry) => entry.courseId)).size ===
      batch.incidents.length;
  const boundedAndComplete =
    batch.incidents.length > 0 &&
    batch.activeIncidents.length > 0 &&
    batch.activeIncidents.length <= MAX_COURSE_SUPPORT_BATCH_INCIDENTS &&
    batch.incidents.length <= MAX_COURSE_SUPPORT_BATCH_INCIDENTS &&
    activeIncidentIds.size === batch.activeIncidents.length &&
    batchHasUniqueEntryIdentity &&
    batch.incidents.every(
      (entry) =>
        entry.incident.id === entry.incidentId &&
        entry.incident.courseId === entry.courseId &&
        entry.incident.cycle === entry.cycle &&
        (entry.incident.activeBatchId === batch.id ||
          entry.incident.activeBatchId === null) &&
        entry.course.monitoringStatus !== null,
    ) &&
    activeEntries.length === batch.activeIncidents.length &&
    activeEntries.every(
      (entry) =>
        entry.incident.id === entry.incidentId &&
        entry.incident.courseId === entry.courseId &&
        entry.incident.cycle === entry.cycle &&
        entry.incident.activeBatchId === batch.id,
    );
  if (!boundedAndComplete || !currentEntry) {
    return {
      outcome: "OWNED" as const,
      incidentId: input.currentIncidentId,
    };
  }

  const batchWasActive = ACTIVE_COURSE_SUPPORT_BATCH_STATUSES.has(batch.status);
  const batchLifecycleIsCoherent = batchWasActive
    ? batch.completedAt === null
    : batch.completedAt !== null;
  if (!batchLifecycleIsCoherent) {
    return {
      outcome: "OWNED" as const,
      incidentId: input.currentIncidentId,
    };
  }
  const shouldCloseBatch = batchWasActive && batch.completedAt === null;
  if (shouldCloseBatch && batch.leaseExpiresAt >= input.now) {
    return {
      outcome: "OWNED" as const,
      incidentId: input.currentIncidentId,
    };
  }

  const searchExecutionFenceInput =
    createCourseSupportSearchExecutionFenceInput({
      batchId: batch.id,
      courseIds: batch.incidents.map((entry) => entry.courseId),
      summary: batch.summary,
      recheckDispatchKey: batch.recheckDispatchKey,
      recheckDispatchStartedAt: batch.recheckDispatchStartedAt,
      recheckDispatchedAt: batch.recheckDispatchedAt,
      now: input.now,
    });
  await lockCourseSupportSearchExecutionFenceRows(
    transaction,
    searchExecutionFenceInput,
  );
  const freshSuccessProbeByIncidentId =
    await fenceAndLoadFreshBatchSuccessProbes(transaction, {
      batch,
      now: input.now,
    });
  if (shouldCloseBatch && freshSuccessProbeByIncidentId.size === 0 && awaitingImplementationRepairOwner(batch, currentEntry, input.now)) {
    return { outcome: "OWNED" as const, incidentId: input.currentIncidentId };
  }
  const currentSearchExecutionFence =
    await readCourseSupportSearchExecutionFence(
      transaction,
      searchExecutionFenceInput,
    );
  const persistedSearchExecutionFence =
    readPersistedCourseSupportSearchExecutionFence(
      asMonitoringJsonRecord(batch.summary).searchExecutionFence,
    );
  const searchExecutionFenceMatches = Boolean(
    persistedSearchExecutionFence &&
    courseSupportSearchExecutionFenceMatches(
      persistedSearchExecutionFence,
      currentSearchExecutionFence,
    ),
  );
  const firstPostDispatchSearchExecutionFence = Boolean(
    persistedSearchExecutionFence &&
    persistedSearchExecutionFence.batchSearchCount === 0 &&
    persistedSearchExecutionFence.memberships.length === 0,
  );
  const searchExecutionFenceCanAdvance = Boolean(
    persistedSearchExecutionFence &&
    currentSearchExecutionFence.settled &&
    (firstPostDispatchSearchExecutionFence ||
      canAdvanceCourseSupportSearchExecutionFence(
        persistedSearchExecutionFence,
        currentSearchExecutionFence,
      )),
  );
  const searchExecutionMayHaveStartedCourseRefs = new Set(
    getCourseSupportSearchExecutionMayHaveStartedCourseRefs(
      persistedSearchExecutionFence,
      currentSearchExecutionFence,
    ),
  );
  const searchExecutionAttemptRequiresPersistence = batch.incidents.some(
    (entry) => {
      const courseRef = createHash("sha256")
        .update(entry.courseId)
        .digest("hex")
        .slice(0, 24);
      return (
        searchExecutionMayHaveStartedCourseRefs.has(courseRef) &&
        !readCourseSupportReleaseExecutionEvidence({
          summary: batch.summary,
          baseSha: batch.baseSha,
          courseRef,
        }).providerExecutionAttemptEverForCourse
      );
    },
  );
  const searchExecutionFenceRequiresAdvancement =
    !searchExecutionFenceMatches && searchExecutionFenceCanAdvance;
  if (
    shouldCloseBatch &&
    (searchExecutionAttemptRequiresPersistence ||
      searchExecutionFenceRequiresAdvancement) &&
    (searchExecutionFenceMatches || searchExecutionFenceCanAdvance)
  ) {
    const summary = asMonitoringJsonRecord(batch.summary);
    const executionEver = buildCourseSupportExecutionEverSummary({
      summary: batch.summary,
      baseSha: batch.baseSha,
      previousReleaseSha: batch.releaseSha ?? batch.baseSha,
      previousDeployedAt: batch.deployedAt,
      previousIncidentVerifications: batch.incidents.map((entry, index) => ({
        ordinal: index + 1,
        courseRef: createHash("sha256")
          .update(entry.courseId)
          .digest("hex")
          .slice(0, 24),
        providerExecutionRecorded: false,
        providerExecutionAttemptRecorded:
          searchExecutionMayHaveStartedCourseRefs.has(
            createHash("sha256")
              .update(entry.courseId)
              .digest("hex")
              .slice(0, 24),
          ),
        terminalExecutionRecorded: false,
      })),
    });
    const executionPersisted = await transaction.courseSupportBatch.updateMany({
      where: {
        id: batch.id,
        status: batch.status,
        revision: batch.revision,
        heartbeatAt: batch.heartbeatAt,
        leaseExpiresAt: batch.leaseExpiresAt,
        completedAt: null,
        AND: [{ leaseExpiresAt: { lt: input.now } }],
      },
      data: {
        summary: {
          ...summary,
          executionEver,
          searchExecutionFence: persistCourseSupportSearchExecutionFence(
            {
              ...currentSearchExecutionFence,
              searchExecutionMayHaveStartedCourseRefs: [
                ...searchExecutionMayHaveStartedCourseRefs,
              ].sort(),
            },
            input.now,
          ),
        } as Prisma.InputJsonValue,
        revision: { increment: 1 },
      },
    });
    return {
      outcome: "OWNED" as const,
      incidentId: input.currentIncidentId,
      executionAttemptPersisted: executionPersisted.count === 1,
    };
  }
  if (shouldCloseBatch && !searchExecutionFenceMatches) {
    return {
      outcome: "OWNED" as const,
      incidentId: input.currentIncidentId,
    };
  }

  type StaleDeferredFailureCarrier = {
    courseRef: string;
    source: NonNullable<ReturnType<typeof parseDeferredFailureHandoffSignal>>;
    admission: NonNullable<
      ReturnType<typeof parseDeferredFailureHandoffAdmission>
    >;
    plannedAttempt: Record<string, unknown>;
    confirmationStarted: boolean;
    invalidatedByCurrentState: boolean;
    preserveAvailable: boolean;
    materialFailureHandoff: {
      failureClass: CourseSupportFailureClass;
      failureFingerprint: string;
      observedAt: Date;
      nextAttemptAt: Date;
    } | null;
    confirmedSuccess: {
      outcome: Extract<ProbeOutcome, "MATCH_FOUND" | "NO_MATCH">;
      observedAt: Date;
      runtimeVersion: string;
    } | null;
  };
  const deferredFailureCarrierByIncidentId = new Map<
    string,
    StaleDeferredFailureCarrier
  >();
  const summary = asMonitoringJsonRecord(batch.summary);
  const plannedRemediation = asMonitoringJsonRecord(summary.remediation);
  const plannedRemediationAttempts = Array.isArray(plannedRemediation.attempts)
    ? plannedRemediation.attempts
    : [];
  const effectiveReleaseSha = batch.releaseSha ?? batch.baseSha;
  for (const entry of batch.incidents) {
    const courseRef = createHash("sha256")
      .update(entry.courseId)
      .digest("hex")
      .slice(0, 24);
    const matchingAttempts = plannedRemediationAttempts.filter(
      (attempt) => asMonitoringJsonRecord(attempt).courseRef === courseRef,
    );
    const deferredAttempts = matchingAttempts.filter((attempt) => {
      const record = asMonitoringJsonRecord(attempt);
      return (
        "deferredFailureHandoffSource" in record ||
        "deferredFailureHandoffAdmission" in record
      );
    });
    if (deferredAttempts.length === 0) {
      continue;
    }
    if (matchingAttempts.length !== 1 || deferredAttempts.length !== 1) {
      return {
        outcome: "OWNED" as const,
        incidentId: input.currentIncidentId,
      };
    }

    const plannedAttempt = asMonitoringJsonRecord(deferredAttempts[0]);
    const source = parseDeferredFailureHandoffSignal(
      plannedAttempt.deferredFailureHandoffSource,
    );
    const admission = parseDeferredFailureHandoffAdmission(
      plannedAttempt.deferredFailureHandoffAdmission,
    );
    const [confirmationRequest] = entry.verificationRequests;
    const confirmationStarted = Boolean(
      confirmationRequest?.startedAt instanceof Date,
    );
    const monitoringStatus = entry.course.monitoringStatus;
    const hasProviderSnapshot = Boolean(
      entry.course.detectedPlatform &&
      entry.course.bookingMethod &&
      entry.course.automationEligibility,
    );
    const currentProviderSnapshotFingerprint = hasProviderSnapshot
      ? buildCourseSupportProviderSnapshotFingerprint({
          timeZone: entry.course.timeZone,
          website: entry.course.website,
          detectedBookingUrl: entry.course.detectedBookingUrl,
          detectedPlatform: entry.course.detectedPlatform!,
          providerFamilyKey: entry.course.providerFamilyKey,
          bookingMethod: entry.course.bookingMethod!,
          bookingWindowDaysAhead: entry.course.bookingWindowDaysAhead,
          bookingWindowEvidenceUrl: entry.course.bookingWindowEvidenceUrl,
          bookingReleaseTimeLocal: entry.course.bookingReleaseTimeLocal,
          bookingWindowSource: entry.course.bookingWindowSource,
          bookingWindowConfidence: entry.course.bookingWindowConfidence,
          automationEligibility: entry.course.automationEligibility!,
          automationReason: entry.course.automationReason,
          monitoringMode: entry.course.monitoringMode,
          bookingAccessMode: entry.course.bookingAccessMode,
          isPublic: entry.course.isPublic,
          intelligenceVerifiedAt: entry.course.intelligenceVerifiedAt,
          intelligenceReviewAt: entry.course.intelligenceReviewAt,
          intelligenceConfidence: entry.course.intelligenceConfidence,
          bookingMetadata: entry.course.bookingMetadata,
          layoutHoleCounts: entry.course.layoutHoleCounts,
          layoutHolesVerifiedAt: entry.course.layoutHolesVerifiedAt,
        })
      : null;
    if (
      !source ||
      !admission ||
      source.state !== "AVAILABLE" ||
      source.confirmationStarted ||
      admission.signalDigest !== source.signalDigest ||
      admission.sourceRecordDigest !== source.recordDigest ||
      admission.sourceBatchIncidentDigest !==
        source.sourceBatchIncidentDigest ||
      source.providerFamilyKey !== batch.providerFamilyKey ||
      source.canonicalFailureFingerprint !== batch.failureFingerprint ||
      source.claimedProviderSnapshotFingerprint !==
        source.observedProviderSnapshotFingerprint ||
      plannedAttempt.providerSnapshotFingerprint !==
        source.claimedProviderSnapshotFingerprint ||
      plannedAttempt.failureFingerprint !==
        source.canonicalFailureFingerprint ||
      plannedAttempt.runtimeVersion !== effectiveReleaseSha ||
      entry.verificationRequests.length > 1 ||
      (confirmationRequest &&
        (confirmationRequest.batchIncidentId !== entry.id ||
          confirmationRequest.releaseSha !== effectiveReleaseSha ||
          ![
            "QUEUED",
            "CHECKING",
            "SUCCEEDED",
            "RETRYABLE_FAILED",
            "STALE",
          ].includes(confirmationRequest.status))) ||
      new Date(source.eligibleAt).getTime() > input.now.getTime()
    ) {
      return {
        outcome: "OWNED" as const,
        incidentId: input.currentIncidentId,
      };
    }

    const mutableCurrentStateChanged = Boolean(
      source.providerFamilyKey !== entry.incident.providerFamilyKey ||
      source.canonicalFailureFingerprint !==
        entry.incident.failureFingerprint ||
      source.claimedProviderSnapshotFingerprint !==
        currentProviderSnapshotFingerprint ||
      normalizeProviderFamilyKey(entry.course.providerFamilyKey) !==
        source.providerFamilyKey ||
      !monitoringStatus?.failureFingerprint ||
      !courseSupportFailureFingerprintsMatch(
        monitoringStatus.failureFingerprint,
        source.canonicalFailureFingerprint,
      ),
    );
    if (mutableCurrentStateChanged) {
      deferredFailureCarrierByIncidentId.set(entry.incidentId, {
        courseRef,
        source,
        admission,
        plannedAttempt,
        confirmationStarted,
        invalidatedByCurrentState: true,
        preserveAvailable: false,
        materialFailureHandoff: null,
        confirmedSuccess: null,
      });
      continue;
    }

    const proof = asMonitoringJsonRecord(entry.proofSnapshot);
    const confirmationEvidence = asMonitoringJsonRecord(
      confirmationRequest?.evidence,
    );
    const confirmationObservedAt = parseStrictMonitoringIso(
      confirmationEvidence.observedAt,
    );
    const evidenceProviderNotBeforeAt =
      confirmationEvidence.providerRetryNotBeforeAt === undefined
        ? null
        : parseStrictMonitoringIso(
            confirmationEvidence.providerRetryNotBeforeAt,
          );
    const evidenceHttpStatus =
      confirmationEvidence.httpStatus === undefined ||
      confirmationEvidence.httpStatus === null
        ? null
        : typeof confirmationEvidence.httpStatus === "number" &&
            Number.isInteger(confirmationEvidence.httpStatus)
          ? confirmationEvidence.httpStatus
          : undefined;
    const coherentProviderExecutedRequest = Boolean(
      confirmationStarted &&
      confirmationRequest &&
      confirmationObservedAt &&
      confirmationRequest.runtimeVersion === effectiveReleaseSha &&
      confirmationRequest.providerSnapshotFingerprint ===
        currentProviderSnapshotFingerprint &&
      confirmationRequest.providerSnapshotAt instanceof Date &&
      confirmationRequest.createdAt.getTime() <=
        confirmationRequest.providerSnapshotAt.getTime() &&
      confirmationRequest.providerSnapshotAt.getTime() <=
        confirmationRequest.startedAt!.getTime() &&
      confirmationRequest.createdAt.getTime() <=
        confirmationRequest.startedAt!.getTime() &&
      confirmationRequest.startedAt!.getTime() <=
        confirmationObservedAt.getTime() &&
      confirmationObservedAt.getTime() <= input.now.getTime() &&
      confirmationRequest.createdAt.getTime() <=
        confirmationRequest.updatedAt.getTime() &&
      confirmationRequest.updatedAt.getTime() <= input.now.getTime() &&
      confirmationEvidence.schemaVersion === 1 &&
      confirmationEvidence.kind === "PROVIDER_VERIFICATION" &&
      confirmationEvidence.releaseSha === effectiveReleaseSha &&
      confirmationEvidence.runtimeVersion === effectiveReleaseSha &&
      confirmationEvidence.outcome === confirmationRequest.outcome &&
      confirmationEvidence.failureClass ===
        (confirmationRequest.failureClass ?? undefined) &&
      confirmationEvidence.providerExecution === true &&
      confirmationEvidence.providerFamilyKey === source.providerFamilyKey &&
      confirmationEvidence.providerSnapshotFingerprint ===
        currentProviderSnapshotFingerprint &&
      evidenceHttpStatus !== undefined &&
      (confirmationEvidence.providerRetryNotBeforeAt === undefined ||
        evidenceProviderNotBeforeAt),
    );
    const coherentProviderExecutedSuccess = Boolean(
      coherentProviderExecutedRequest &&
      confirmationRequest &&
      confirmationObservedAt &&
      confirmationRequest.status === "SUCCEEDED" &&
      (confirmationRequest.outcome === "MATCH_FOUND" ||
        confirmationRequest.outcome === "NO_MATCH") &&
      confirmationRequest.failureClass === null &&
      confirmationRequest.lastError === null &&
      confirmationRequest.nextAttemptAt === null &&
      confirmationRequest.completedAt instanceof Date &&
      confirmationObservedAt.getTime() <=
        confirmationRequest.completedAt.getTime() &&
      confirmationRequest.completedAt.getTime() <=
        confirmationRequest.updatedAt.getTime() &&
      confirmationRequest.discoveryAttemptedAt instanceof Date &&
      confirmationRequest.discoveryVerifiedAt instanceof Date &&
      confirmationRequest.providerSnapshotAt!.getTime() <=
        confirmationRequest.discoveryAttemptedAt.getTime() &&
      confirmationRequest.discoveryAttemptedAt.getTime() <=
        confirmationRequest.discoveryVerifiedAt.getTime() &&
      confirmationRequest.discoveryVerifiedAt.getTime() <=
        confirmationRequest.completedAt.getTime(),
    );
    const requestFailureClass =
      confirmationRequest?.failureClass &&
      COURSE_SUPPORT_FAILURE_CLASSES.has(confirmationRequest.failureClass)
        ? confirmationRequest.failureClass
        : null;
    const requestFailureFingerprint =
      requestFailureClass &&
      evidenceHttpStatus !== undefined &&
      (entry.incident.kind === "NEEDS_ADAPTER" ||
        entry.incident.kind === "FETCH_FAILED")
        ? buildProviderFailureFingerprint({
            providerFamilyKey: source.providerFamilyKey,
            failureClass: requestFailureClass,
            operation:
              entry.incident.kind === "NEEDS_ADAPTER"
                ? "METADATA"
                : "AVAILABILITY",
            httpStatus: evidenceHttpStatus,
          })
        : null;
    const proofNextAttemptAt =
      proof.nextAttemptAt === null
        ? null
        : parseStrictMonitoringIso(proof.nextAttemptAt);
    const proofProviderNotBeforeAt =
      proof.providerRetryNotBeforeAt === null
        ? null
        : parseStrictMonitoringIso(proof.providerRetryNotBeforeAt);
    const proofCompletedAt =
      proof.completedAt === null
        ? null
        : parseStrictMonitoringIso(proof.completedAt);
    const proofHttpStatus =
      proof.httpStatus === undefined || proof.httpStatus === null
        ? null
        : typeof proof.httpStatus === "number" &&
            Number.isInteger(proof.httpStatus)
          ? proof.httpStatus
          : undefined;
    const reflectedFailureProofIsCoherent = Boolean(
      entry.proofSnapshot === null ||
      (confirmationRequest &&
        confirmationObservedAt &&
        proof.kind === "PROVIDER_VERIFICATION_FAILURE" &&
        proof.providerExecution === true &&
        proof.status === confirmationRequest.status &&
        proof.outcome === confirmationRequest.outcome &&
        proof.failureClass === confirmationRequest.failureClass &&
        proof.observedAt === confirmationObservedAt.toISOString() &&
        proof.runtimeVersion === effectiveReleaseSha &&
        proof.providerSnapshotFingerprint ===
          currentProviderSnapshotFingerprint &&
        (proof.nextAttemptAt === null || proofNextAttemptAt) &&
        (proof.providerRetryNotBeforeAt === null || proofProviderNotBeforeAt) &&
        (proof.completedAt === null || proofCompletedAt) &&
        proofHttpStatus !== undefined &&
        (confirmationRequest.nextAttemptAt?.toISOString() ?? null) ===
          (proofNextAttemptAt?.toISOString() ?? null) &&
        (confirmationRequest.completedAt?.toISOString() ?? null) ===
          (proofCompletedAt?.toISOString() ?? null) &&
        (evidenceProviderNotBeforeAt?.toISOString() ?? null) ===
          (proofProviderNotBeforeAt?.toISOString() ?? null) &&
        evidenceHttpStatus === proofHttpStatus),
    );
    const coherentProviderExecutedFailure = Boolean(
      coherentProviderExecutedRequest &&
      confirmationRequest &&
      confirmationObservedAt &&
      (confirmationRequest.status === "RETRYABLE_FAILED" ||
        confirmationRequest.status === "STALE") &&
      confirmationRequest.outcome === "FETCH_FAILED" &&
      requestFailureClass &&
      reflectedFailureProofIsCoherent,
    );
    if (coherentProviderExecutedSuccess) {
      deferredFailureCarrierByIncidentId.set(entry.incidentId, {
        courseRef,
        source,
        admission,
        plannedAttempt,
        confirmationStarted: true,
        invalidatedByCurrentState: false,
        preserveAvailable: false,
        materialFailureHandoff: null,
        confirmedSuccess: {
          outcome: confirmationRequest!.outcome as Extract<
            ProbeOutcome,
            "MATCH_FOUND" | "NO_MATCH"
          >,
          observedAt: confirmationObservedAt!,
          runtimeVersion: effectiveReleaseSha,
        },
      });
      continue;
    }
    if (
      coherentProviderExecutedFailure &&
      requestFailureFingerprint &&
      requestFailureFingerprint !== source.canonicalFailureFingerprint
    ) {
      const nextAttemptAt = [
        input.now,
        ...(confirmationRequest!.nextAttemptAt &&
        confirmationRequest!.nextAttemptAt.getTime() > input.now.getTime()
          ? [confirmationRequest!.nextAttemptAt]
          : []),
        ...(evidenceProviderNotBeforeAt &&
        evidenceProviderNotBeforeAt.getTime() > input.now.getTime()
          ? [evidenceProviderNotBeforeAt]
          : []),
      ].reduce((latest, candidate) =>
        candidate.getTime() > latest.getTime() ? candidate : latest,
      );
      deferredFailureCarrierByIncidentId.set(entry.incidentId, {
        courseRef,
        source,
        admission,
        plannedAttempt,
        confirmationStarted: true,
        invalidatedByCurrentState: false,
        preserveAvailable: false,
        materialFailureHandoff: {
          failureClass: requestFailureClass!,
          failureFingerprint: requestFailureFingerprint,
          observedAt: confirmationObservedAt!,
          nextAttemptAt,
        },
        confirmedSuccess: null,
      });
      continue;
    }

    const historicalExecution = readCourseSupportReleaseExecutionEvidence({
      summary: batch.summary,
      baseSha: batch.baseSha,
      courseRef,
    });
    const preserveAvailable = Boolean(
      !confirmationStarted &&
      batch.deployedAt === null &&
      (batch.releaseSha === null || batch.releaseSha === batch.baseSha) &&
      !historicalExecution.changedReleaseDeploymentEver &&
      !historicalExecution.providerExecutionEverForCourse &&
      !historicalExecution.providerExecutionAttemptEverForCourse &&
      !historicalExecution.terminalExecutionEverForCourse &&
      entry.proofSnapshot === null &&
      proof.providerExecution !== true &&
      entry.verificationRequests.every((request) =>
        isCourseSupportVerificationRequestUnstarted(request),
      ) &&
      !searchExecutionMayHaveStartedCourseRefs.has(courseRef) &&
      Array.isArray(summary.plannedPaths) &&
      summary.plannedPaths.length === 0,
    );
    if (!confirmationStarted && !preserveAvailable) {
      return {
        outcome: "OWNED" as const,
        incidentId: input.currentIncidentId,
      };
    }
    deferredFailureCarrierByIncidentId.set(entry.incidentId, {
      courseRef,
      source,
      admission,
      plannedAttempt,
      confirmationStarted,
      invalidatedByCurrentState: false,
      preserveAvailable,
      materialFailureHandoff: null,
      confirmedSuccess: null,
    });
  }

  type StaleOwnerDisposition =
    | "STALLED_ENDPOINT"
    | "EXHAUSTED_ENDPOINT"
    | "AUTHORITATIVE_STATE"
    | "AUTHORITATIVE_PROBE"
    | "TERMINAL_HUMAN"
    | "TERMINAL_RESOLVED"
    | "MATERIAL_HANDOFF"
    | "RETRY";
  const dispositionByIncidentId = new Map<
    string,
    {
      disposition: StaleOwnerDisposition;
      result: CourseSupportBatchIncidentResult;
      orchestrationOnly?: boolean;
      incompletePlaybook?: boolean;
      exhaustedDiscoveryImplementationHandoff?: boolean;
      deferredFailureCarrier?: "AVAILABLE" | "CONSUMED";
      materialFailureHandoff?: NonNullable<
        StaleDeferredFailureCarrier["materialFailureHandoff"]
      >;
      resolution?: CourseSupportResolution;
      successProbe?: DeadlineBatchIncidentSnapshot["course"]["probes"][number];
    }
  >();
  const releaseHistoryOrdinalByBatchIncidentId = new Map(
    batch.incidents.map((entry, index) => [entry.id, index + 1]),
  );
  for (const entry of batch.incidents) {
    const incident = entry.incident;
    // The bounded gate above requires this snapshot. Keeping the local guard
    // makes the evidence ordering explicit to TypeScript and future readers.
    const monitoringStatus = entry.course.monitoringStatus;
    if (!monitoringStatus) {
      return {
        outcome: "OWNED" as const,
        incidentId: input.currentIncidentId,
      };
    }
    const authoritativeResolution =
      monitoringStatus?.state === "HEALTHY"
        ? ("MONITORING_RESTORED" as const)
        : monitoringStatus?.state === "FINAL_MANUAL"
          ? ("DIRECT_BOOKING_CLASSIFIED" as const)
          : monitoringStatus?.state === "FINAL_IDENTITY"
            ? ("IDENTITY_CLASSIFIED" as const)
            : monitoringStatus?.state === "FINAL_TECHNICAL"
              ? ("TECHNICAL_LIMITATION_CLASSIFIED" as const)
              : null;
    if (authoritativeResolution) {
      dispositionByIncidentId.set(incident.id, {
        disposition: "AUTHORITATIVE_STATE",
        result:
          authoritativeResolution === "MONITORING_RESTORED"
            ? "RESTORED"
            : "FINAL_DISPOSITION",
        resolution: authoritativeResolution,
      });
      continue;
    }
    const successProbe = freshSuccessProbeByIncidentId.get(incident.id);
    if (successProbe) {
      dispositionByIncidentId.set(incident.id, {
        disposition: "AUTHORITATIVE_PROBE",
        result: "RESTORED",
        resolution: "MONITORING_RESTORED",
        successProbe,
      });
      continue;
    }
    if (
      incident.status === "RESOLVED" &&
      incident.resolvedAt &&
      incident.resolution
    ) {
      dispositionByIncidentId.set(incident.id, {
        disposition: "TERMINAL_RESOLVED",
        result:
          incident.resolution === "MONITORING_RESTORED"
            ? "RESTORED"
            : "FINAL_DISPOSITION",
      });
      continue;
    }
    if (
      incident.status === "NEEDS_HUMAN" &&
      incident.humanReviewReason !== null &&
      incident.escalatedAt !== null &&
      isAutomationHumanReviewProofCurrentOrPrior(
        incident.attemptLedger,
        incident.cycle,
      )
    ) {
      dispositionByIncidentId.set(incident.id, {
        disposition: "TERMINAL_HUMAN",
        result: "NEEDS_HUMAN",
      });
      continue;
    }
    const deferredFailureCarrier = deferredFailureCarrierByIncidentId.get(
      incident.id,
    );
    if (deferredFailureCarrier?.confirmedSuccess) {
      dispositionByIncidentId.set(incident.id, {
        disposition: "AUTHORITATIVE_PROBE",
        result: "RESTORED",
        deferredFailureCarrier: "CONSUMED",
        resolution: "MONITORING_RESTORED",
        successProbe: deferredFailureCarrier.confirmedSuccess,
      });
      continue;
    }
    if (deferredFailureCarrier?.materialFailureHandoff) {
      dispositionByIncidentId.set(incident.id, {
        disposition: "MATERIAL_HANDOFF",
        result: "RETRY_SCHEDULED",
        deferredFailureCarrier: "CONSUMED",
        materialFailureHandoff: deferredFailureCarrier.materialFailureHandoff,
      });
      continue;
    }
    if (deferredFailureCarrier) {
      dispositionByIncidentId.set(incident.id, {
        disposition: "RETRY",
        result: "RETRY_SCHEDULED",
        orchestrationOnly: deferredFailureCarrier.preserveAvailable,
        deferredFailureCarrier:
          deferredFailureCarrier.confirmationStarted ||
          deferredFailureCarrier.invalidatedByCurrentState
            ? "CONSUMED"
            : "AVAILABLE",
      });
      continue;
    }
    const dueEndpoint = Boolean(
      incident.activeBatchId === batch.id &&
      shouldCloseBatch &&
      incident.escalationDeadlineAt &&
      incident.escalationDeadlineAt <= input.now,
    );
    if (dueEndpoint) {
      const playbookAssessment = assessAutomationPlaybook(
        incident.attemptLedger,
        incident.cycle,
      );
      const historicalExecution = readCourseSupportReleaseExecutionEvidence({
        summary: batch.summary,
        baseSha: batch.baseSha,
        courseRef: createHash("sha256")
          .update(entry.courseId)
          .digest("hex")
          .slice(0, 24),
        legacyOrdinal: releaseHistoryOrdinalByBatchIncidentId.get(entry.id),
      });
      const orchestrationOnly = Boolean(
        batch.deployedAt === null &&
        !historicalExecution.changedReleaseDeploymentEver &&
        !historicalExecution.providerExecutionEverForCourse &&
        !historicalExecution.providerExecutionAttemptEverForCourse &&
        !historicalExecution.terminalExecutionEverForCourse &&
        asMonitoringJsonRecord(entry.proofSnapshot).providerExecution !==
          true &&
        entry.verificationRequests.every((request) =>
          isCourseSupportVerificationRequestUnstarted(request),
        ) &&
        playbookAssessment.completedStages.length === 0 &&
        areCourseSupportCompletedAttemptsOrchestrationOnly({
          courseId: entry.courseId,
          cycle: incident.cycle,
          entries: incident.batchIncidents ?? [],
          allowEmpty: true,
        }),
      );
      const implementationHandoff = assessStaleDiscoveryImplementationHandoff({
        batch,
        entry,
        now: input.now,
      });
      if (implementationHandoff === "UNPROVEN") {
        return { outcome: "OWNED" as const, incidentId: input.currentIncidentId };
      }
      if (
        playbookAssessment.valid === true &&
        playbookAssessment.cycle === incident.cycle &&
        playbookAssessment.conclusion === "INCOMPLETE" &&
        playbookAssessment.nextStage !== null
      ) {
        dispositionByIncidentId.set(incident.id, {
          disposition: "RETRY",
          result: "RETRY_SCHEDULED",
          orchestrationOnly,
          incompletePlaybook: true,
        });
        continue;
      }
      if (orchestrationOnly) {
        dispositionByIncidentId.set(incident.id, {
          disposition: "RETRY",
          result: "RETRY_SCHEDULED",
          orchestrationOnly: true,
        });
        continue;
      }
      if (implementationHandoff === "AVAILABLE") {
        dispositionByIncidentId.set(incident.id, {
          disposition: "RETRY",
          result: "RETRY_SCHEDULED",
          exhaustedDiscoveryImplementationHandoff: true,
        });
        continue;
      }
      dispositionByIncidentId.set(incident.id, {
        disposition: isAutomationPlaybookExhausted(
          incident.attemptLedger,
          incident.cycle,
        )
          ? "EXHAUSTED_ENDPOINT"
          : "STALLED_ENDPOINT",
        result: "NEEDS_HUMAN",
      });
      continue;
    }
    dispositionByIncidentId.set(incident.id, {
      disposition: "RETRY",
      result: "RETRY_SCHEDULED",
    });
  }

  const finalResultByEntryId = new Map(
    batch.incidents.map((entry) => [
      entry.id,
      shouldCloseBatch
        ? dispositionByIncidentId.get(entry.incidentId)!.result
        : entry.result,
    ]),
  );
  const implementationHandoffEntries = batch.incidents.filter((entry) =>
    dispositionByIncidentId.get(entry.incidentId)?.exhaustedDiscoveryImplementationHandoff,
  );
  for (const entry of implementationHandoffEntries) {
    const lockedCourse = await transaction.course.findUnique({
      where: { id: entry.courseId },
    });
    if (
      !lockedCourse ||
      buildCourseSupportProviderSnapshotFingerprint(lockedCourse) !==
        getDeadlineProviderSnapshotFingerprint(entry.course)
    ) {
      return { outcome: "OWNED" as const, incidentId: input.currentIncidentId };
    }
    // The incident parent lock prevents new history memberships; the bounded
    // batch/history locks also catch a formerly unfinished older owner that
    // completed after the initial filtered history read.
    await transaction.$queryRaw(Prisma.sql`
      SELECT "id" FROM "CourseSupportIncident"
      WHERE "id" = ${entry.incidentId} FOR UPDATE
    `);
    const lockedHistory = await transaction.$queryRaw<Array<{
      id: string;
      incidentId: string;
      courseId: string;
      cycle: number;
      batchId: string;
      completedAt: Date | null;
      summary: Prisma.JsonValue | null;
    }>>(Prisma.sql`
      /* course_support_exhausted_handoff_history */
      SELECT history."id", history."incidentId", history."courseId", history."cycle",
             batch."id" AS "batchId", batch."completedAt", batch."summary"
      FROM "CourseSupportBatchIncident" AS history
      JOIN "CourseSupportBatch" AS batch ON batch."id" = history."batchId"
      WHERE history."incidentId" = ${entry.incidentId}
      ORDER BY batch."id", history."id"
      LIMIT 22
      FOR UPDATE OF batch, history
    `);
    const expectedHistory = [
      ...entry.incident.batchIncidents!.map((prior) => ({
        id: prior.id,
        incidentId: prior.incidentId,
        courseId: prior.courseId,
        cycle: prior.cycle,
        batchId: prior.batch.id,
        completedAt: prior.batch.completedAt,
        summary: prior.batch.summary,
      })),
      {
        id: entry.id,
        incidentId: entry.incidentId,
        courseId: entry.courseId,
        cycle: entry.cycle,
        batchId: batch.id,
        completedAt: batch.completedAt,
        summary: batch.summary,
      },
    ];
    if (
      lockedHistory.length !== expectedHistory.length ||
      lockedHistory.length > 21 ||
      new Set(lockedHistory.map((row) => row.id)).size !== lockedHistory.length ||
      !lockedHistory.every((row) => expectedHistory.some((expected) =>
        row.id === expected.id && row.incidentId === expected.incidentId &&
        row.courseId === expected.courseId && row.cycle === expected.cycle &&
        row.batchId === expected.batchId &&
        (row.completedAt?.getTime() ?? null) === (expected.completedAt?.getTime() ?? null) &&
        JSON.stringify(row.summary) === JSON.stringify(expected.summary),
      ))
    ) {
      return { outcome: "OWNED" as const, incidentId: input.currentIncidentId };
    }
  }
  const finalResults = [...finalResultByEntryId.values()];
  if (
    finalResults.some(
      (result) => result === "PENDING" || result === "STALE_EVIDENCE",
    )
  ) {
    return {
      outcome: "OWNED" as const,
      incidentId: input.currentIncidentId,
    };
  }
  const orchestrationOnlyEntries = shouldCloseBatch
    ? batch.incidents.filter(
        (entry) =>
          dispositionByIncidentId.get(entry.incidentId)?.orchestrationOnly ===
            true && !deferredFailureCarrierByIncidentId.has(entry.incidentId),
      )
    : [];
  if (shouldCloseBatch) {
    const deferredCarrierBatchIncidentIds = batch.incidents.flatMap((entry) =>
      deferredFailureCarrierByIncidentId.has(entry.incidentId) ||
      dispositionByIncidentId.get(entry.incidentId)?.exhaustedDiscoveryImplementationHandoff
        ? [entry.id]
        : [],
    );
    if (deferredCarrierBatchIncidentIds.length > 0) {
      // Verification-request creation takes a foreign-key KEY SHARE lock on
      // its batch-incident parent. Holding the parent rows FOR UPDATE makes
      // the snapshot/late-request check a complete fence: a scheduler that
      // read the old batch state can only insert after this closeout commits,
      // when request claiming will observe the terminal batch.
      await transaction.$queryRaw(
        Prisma.sql`SELECT "id"
                   FROM "CourseSupportBatchIncident"
                   WHERE "id" IN (${Prisma.join(
                     deferredCarrierBatchIncidentIds,
                   )})
                   ORDER BY "id"
                   FOR UPDATE`,
      );
    }
    for (const entry of batch.incidents) {
      if (
        !deferredFailureCarrierByIncidentId.has(entry.incidentId) &&
        !dispositionByIncidentId.get(entry.incidentId)?.exhaustedDiscoveryImplementationHandoff
      ) {
        continue;
      }
      if (
        entry.verificationRequests.some(
          (request) =>
            request.batchIncidentId !== entry.id ||
            request.releaseSha !== effectiveReleaseSha,
        )
      ) {
        return {
          outcome: "OWNED" as const,
          incidentId: input.currentIncidentId,
        };
      }
      for (const request of entry.verificationRequests) {
        const requestUnchanged =
          await transaction.courseSupportVerificationRequest.updateMany({
            where: {
              id: request.id,
              batchIncidentId: request.batchIncidentId,
              releaseSha: request.releaseSha,
              status: request.status,
              revision: request.revision,
              attemptCount: request.attemptCount,
              startedAt: request.startedAt,
              providerSnapshotAt: request.providerSnapshotAt,
              discoveryAttemptedAt: request.discoveryAttemptedAt,
              discoveryVerifiedAt: request.discoveryVerifiedAt,
              outcome: request.outcome,
              failureClass: request.failureClass,
              evidence:
                request.evidence === null
                  ? { equals: Prisma.AnyNull }
                  : { equals: request.evidence as Prisma.InputJsonValue },
              lastError: request.lastError,
              runtimeVersion: request.runtimeVersion,
              providerSnapshotFingerprint: request.providerSnapshotFingerprint,
              nextAttemptAt: request.nextAttemptAt,
              completedAt: request.completedAt,
              createdAt: request.createdAt,
              updatedAt: request.updatedAt,
            },
            data: {
              revision: { increment: 0 },
              updatedAt: request.updatedAt,
            },
          });
        if (requestUnchanged.count !== 1) {
          return {
            outcome: "OWNED" as const,
            incidentId: input.currentIncidentId,
          };
        }
      }
      const snapshottedRequestIds = entry.verificationRequests.map(
        (request) => request.id,
      );
      const lateRequest =
        await transaction.courseSupportVerificationRequest.findFirst({
          where: {
            batchIncidentId: entry.id,
            ...(snapshottedRequestIds.length > 0
              ? { id: { notIn: snapshottedRequestIds } }
              : {}),
          },
          select: { id: true },
        });
      if (lateRequest) {
        return {
          outcome: "OWNED" as const,
          incidentId: input.currentIncidentId,
        };
      }
    }
  }
  for (const entry of orchestrationOnlyEntries) {
    for (const request of entry.verificationRequests) {
      const requestUnchanged =
        await transaction.courseSupportVerificationRequest.updateMany({
          where: {
            id: request.id,
            batchIncidentId: request.batchIncidentId,
            releaseSha: request.releaseSha,
            status: request.status,
            revision: request.revision,
            attemptCount: request.attemptCount,
            startedAt: null,
            providerSnapshotAt: request.providerSnapshotAt,
            discoveryAttemptedAt: request.discoveryAttemptedAt,
            discoveryVerifiedAt: request.discoveryVerifiedAt,
            outcome: request.outcome,
            failureClass: request.failureClass,
            evidence:
              request.evidence === null
                ? { equals: Prisma.AnyNull }
                : { equals: request.evidence as Prisma.InputJsonValue },
            lastError: request.lastError,
            runtimeVersion: request.runtimeVersion,
            providerSnapshotFingerprint: request.providerSnapshotFingerprint,
            nextAttemptAt: request.nextAttemptAt,
            completedAt: request.completedAt,
            createdAt: request.createdAt,
            updatedAt: request.updatedAt,
          },
          data: {
            revision: { increment: 0 },
            updatedAt: request.updatedAt,
          },
        });
      if (requestUnchanged.count !== 1) {
        return {
          outcome: "OWNED" as const,
          incidentId: input.currentIncidentId,
        };
      }
    }
    if (
      !entry.verificationRequests.some(
        (request) => request.releaseSha === effectiveReleaseSha,
      )
    ) {
      const lateRequest =
        await transaction.courseSupportVerificationRequest.findFirst({
          where: {
            batchIncidentId: entry.id,
            releaseSha: effectiveReleaseSha,
          },
          select: { id: true },
        });
      if (lateRequest) {
        return {
          outcome: "OWNED" as const,
          incidentId: input.currentIncidentId,
        };
      }
    }
  }
  const deferredFailureCarrierRetryByIncidentId = new Map(
    batch.incidents.flatMap((entry) => {
      const carrier = deferredFailureCarrierByIncidentId.get(entry.incidentId);
      if (!carrier) return [];
      const schedule = carrier.materialFailureHandoff
        ? {
            attemptNumber: 0,
            delayMs: Math.max(
              0,
              carrier.materialFailureHandoff.nextAttemptAt.getTime() -
                input.now.getTime(),
            ),
            retryAt: carrier.materialFailureHandoff.nextAttemptAt,
          }
        : carrier.preserveAvailable
          ? getCourseSupportOrchestrationRetrySchedule({
              now: input.now,
              priorAttemptCount:
                countCourseSupportCompletedOrchestrationOnlyAttempts({
                  courseId: entry.courseId,
                  cycle: entry.incident.cycle,
                  entries: entry.incident.batchIncidents ?? [],
                }),
            })
          : {
              attemptNumber: 0,
              delayMs: STALE_BATCH_RELEASE_RETRY_MS,
              retryAt: new Date(
                input.now.getTime() + STALE_BATCH_RELEASE_RETRY_MS,
              ),
            };
      return [[entry.incidentId, schedule] as const];
    }),
  );
  const deferredFailureCloseoutAttempts = shouldCloseBatch
    ? batch.incidents.flatMap((entry) => {
        const carrier = deferredFailureCarrierByIncidentId.get(
          entry.incidentId,
        );
        const retrySchedule = deferredFailureCarrierRetryByIncidentId.get(
          entry.incidentId,
        );
        if (!carrier || !retrySchedule) return [];
        const eligibleAt = carrier.preserveAvailable
          ? new Date(
              Math.max(
                new Date(carrier.source.eligibleAt).getTime(),
                retrySchedule.retryAt.getTime(),
              ),
            ).toISOString()
          : carrier.source.eligibleAt;
        const persistedSignal = createDeferredFailureHandoffSignal({
          state:
            carrier.confirmationStarted || carrier.invalidatedByCurrentState
              ? "CONSUMED"
              : "AVAILABLE",
          sourceBatchIncidentDigest:
            createDeferredFailureHandoffBatchIncidentDigest(entry.id),
          sourceProofDigest: carrier.source.sourceProofDigest,
          providerFamilyKey: carrier.source.providerFamilyKey,
          canonicalFailureFingerprint:
            carrier.source.canonicalFailureFingerprint,
          observedFailureFingerprint: carrier.source.observedFailureFingerprint,
          claimedProviderSnapshotFingerprint:
            carrier.source.claimedProviderSnapshotFingerprint,
          observedProviderSnapshotFingerprint:
            carrier.source.observedProviderSnapshotFingerprint,
          runtimeVersion: carrier.source.runtimeVersion,
          cooldownExpiresAt: carrier.source.cooldownExpiresAt,
          providerNotBeforeAt: carrier.source.providerNotBeforeAt,
          eligibleAt,
          sourceVerificationWatchMode: "WATCH_SETTLED",
          sourceResult: carrier.source.sourceResult,
          sourceAttemptConsumed: true,
          confirmationStarted: carrier.confirmationStarted,
        });
        return [
          {
            courseRef: carrier.courseRef,
            providerSnapshotFingerprint:
              carrier.source.claimedProviderSnapshotFingerprint,
            observedProviderSnapshotFingerprint:
              carrier.source.observedProviderSnapshotFingerprint,
            failureFingerprint: carrier.source.canonicalFailureFingerprint,
            observedFailureFingerprint:
              carrier.source.observedFailureFingerprint,
            failureOnlyHandoffCooldownUntil: carrier.source.cooldownExpiresAt,
            runtimeVersion: effectiveReleaseSha,
            activeRealSearchCount: entry.incident.activeRealSearchCount,
            consumed: false,
            countsTowardOperationalNoProgress: carrier.confirmationStarted,
            executionEvidence: {
              claimedImplementationPaths: false,
              newReleaseRecorded: false,
              deploymentRecorded: false,
              postProbeRecorded: false,
              providerAttemptRecorded: false,
              providerExecutionAttemptRecorded: false,
              playbookAttemptRecorded: false,
              terminalResultRecorded: false,
              providerExecutionStarted: carrier.confirmationStarted,
            },
            deferredFailureHandoff: persistedSignal,
            deferredFailureHandoffAdmission:
              createDeferredFailureHandoffAdmission({
                signal: persistedSignal,
                admittedAt: new Date(carrier.admission.admittedAt),
              }),
            ...(carrier.invalidatedByCurrentState
              ? {
                  deferredFailureHandoffInvalidation: {
                    schemaVersion: 1,
                    reason: "MUTABLE_CURRENT_STATE_CHANGED",
                    signalDigest: persistedSignal.signalDigest,
                    customerDataIncluded: false,
                  },
                }
              : {}),
            approach: carrier.plannedAttempt.approach ?? null,
            operationalRetry: null,
            orchestrationRetry: carrier.preserveAvailable
              ? {
                  attemptNumber: retrySchedule.attemptNumber,
                  delaySeconds: Math.floor(retrySchedule.delayMs / 1000),
                  retryAt: retrySchedule.retryAt.toISOString(),
                }
              : null,
          },
        ];
      })
    : [];
  const discoveryHandoffCloseoutAttempts = implementationHandoffEntries.map(
    (entry) => {
      const courseRef = createHash("sha256")
        .update(entry.courseId)
        .digest("hex")
        .slice(0, 24);
      const plannedAttempt = asMonitoringJsonRecord(
        plannedRemediationAttempts.find(
          (attempt) => asMonitoringJsonRecord(attempt).courseRef === courseRef,
        ),
      );
      const plan = parseCourseSupportClaimActionPlan(plannedAttempt.actionPlan)!;
      const historicalExecution = readCourseSupportReleaseExecutionEvidence({
        summary: batch.summary,
        baseSha: batch.baseSha,
        courseRef,
        legacyOrdinal: releaseHistoryOrdinalByBatchIncidentId.get(entry.id),
      });
      // Record the completed discovery action so the next selector compares
      // against this exact source, not an older consumed attempt. This receipt
      // does not claim implementation, release, or monitoring success.
      return {
        courseRef,
        providerSnapshotFingerprint: plannedAttempt.providerSnapshotFingerprint,
        observedProviderSnapshotFingerprint: getDeadlineProviderSnapshotFingerprint(entry.course),
        failureFingerprint: entry.incident.failureFingerprint,
        observedFailureFingerprint: entry.incident.failureFingerprint,
        failureOnlyHandoffCooldownUntil: null,
        runtimeVersion: effectiveReleaseSha,
        activeRealSearchCount: entry.incident.activeRealSearchCount,
        consumed: true,
        countsTowardOperationalNoProgress: true,
        approach: plan.route,
        retryBudget: null,
        operationalRetry: null,
        orchestrationRetry: null,
        executionEvidence: {
          claimedImplementationPaths: false,
          newReleaseRecorded: false,
          deploymentRecorded: historicalExecution.changedReleaseDeploymentEver,
          postProbeRecorded: false,
          providerAttemptRecorded: historicalExecution.providerExecutionEverForCourse,
          providerExecutionAttemptRecorded: true,
          playbookAttemptRecorded: true,
          terminalResultRecorded: historicalExecution.terminalExecutionEverForCourse,
          // This legacy key records PRE_EXECUTION request attachment, not I/O.
          providerExecutionStarted: entry.verificationRequests.some(
            (request) => request.startedAt !== null,
          ),
        },
        actionExecution: buildCourseSupportActionExecution({
          action: plan.primaryAction,
          strictImplementationProofRecorded: false,
          authoritativeSuccessSuperseded: false,
          materialChangeSuperseded: false,
          authoritativeTerminalResultSuperseded: false,
          currentRuntimeProofRecorded: true,
          currentClassificationProofRecorded: false,
        }),
      };
    },
  );
  const staleOwnershipCloseoutAttempts = [
    ...deferredFailureCloseoutAttempts,
    ...discoveryHandoffCloseoutAttempts,
  ];
  const needsHumanCount = finalResults.filter(
    (result) => result === "NEEDS_HUMAN",
  ).length;
  const retryCount = finalResults.filter(
    (result) => result === "RETRY_SCHEDULED",
  ).length;
  const restoredCount = finalResults.filter(
    (result) => result === "RESTORED",
  ).length;
  const finalDispositionCount = finalResults.filter(
    (result) => result === "FINAL_DISPOSITION",
  ).length;
  const terminalCount = restoredCount + finalDispositionCount;
  const endpointCount = [...dispositionByIncidentId.values()].filter(
    (entry) =>
      entry.disposition === "STALLED_ENDPOINT" ||
      entry.disposition === "EXHAUSTED_ENDPOINT",
  ).length;
  const automationStalledCount = [...dispositionByIncidentId.values()].filter(
    (entry) => entry.disposition === "STALLED_ENDPOINT",
  ).length;
  const exhaustedEndpointCount = [...dispositionByIncidentId.values()].filter(
    (entry) => entry.disposition === "EXHAUSTED_ENDPOINT",
  ).length;
  const orchestrationRetryCount = [...dispositionByIncidentId.values()].filter(
    (entry) =>
      entry.disposition === "RETRY" && entry.orchestrationOnly === true,
  ).length;
  const batchStatus: CourseSupportBatchStatus =
    needsHumanCount > 0 || (retryCount > 0 && terminalCount > 0)
      ? "PARTIAL"
      : retryCount === finalResults.length
        ? "RETRYABLE_FAILED"
        : "SUCCEEDED";
  const derivedOutcome =
    needsHumanCount > 0
      ? ("needs_human" as const)
      : retryCount === finalResults.length
        ? ("retryable_failed" as const)
        : retryCount > 0
          ? ("partial" as const)
          : finalDispositionCount === finalResults.length
            ? ("classification_only" as const)
            : ("success" as const);
  if (!shouldCloseBatch) {
    const closeout = asMonitoringJsonRecord(
      asMonitoringJsonRecord(batch.summary).closeout,
    );
    const closeoutOutcome =
      typeof closeout.outcome === "string" && closeout.outcome.length > 0
        ? closeout.outcome
        : null;
    const terminalBatchIsCoherent =
      batch.status === batchStatus &&
      batch.incidents.every(
        (entry) =>
          dispositionByIncidentId.get(entry.incidentId)?.result ===
          entry.result,
      ) &&
      closeoutOutcome !== null &&
      closeout.derivedOutcome === derivedOutcome &&
      closeout.terminalCount === terminalCount &&
      closeout.retryCount === retryCount &&
      closeout.needsHumanCount === needsHumanCount &&
      closeout.automationStalledCount === automationStalledCount &&
      typeof closeout.failureDomain === "string" &&
      closeout.failureDomain.length > 0 &&
      typeof closeout.verificationWatchMode === "string" &&
      closeout.verificationWatchMode.length > 0;
    if (!terminalBatchIsCoherent) {
      return {
        outcome: "OWNED" as const,
        incidentId: input.currentIncidentId,
      };
    }
    if (batch.ownerAutomationRunId) {
      const ownerRun = batch.ownerAutomationRun;
      const ownerRunNotes = parseMonitoringAutomationRunNotes(ownerRun?.notes);
      const ownerRunIsCoherent = Boolean(
        ownerRun &&
        ownerRun.id === batch.ownerAutomationRunId &&
        (ownerRun.kind === "COURSE_SUPPORT" || ownerRun.kind === "OTHER") &&
        (ownerRun.status === "COMPLETED" ||
          ownerRun.status === "FAILED" ||
          ownerRun.status === "RUNNING") &&
        ownerRun.completedAt?.getTime() === batch.completedAt?.getTime() &&
        ownerRun.outcome === closeoutOutcome &&
        ownerRunNotes.schemaVersion === 1 &&
        ownerRunNotes.lifecycle === "closeout" &&
        ownerRunNotes.status === batch.status &&
        ownerRunNotes.outcome === closeoutOutcome &&
        ownerRunNotes.derivedOutcome === derivedOutcome &&
        ownerRunNotes.terminalCount === terminalCount &&
        ownerRunNotes.retryCount === retryCount &&
        ownerRunNotes.automationStalledCount === automationStalledCount &&
        ownerRunNotes.failureDomain === closeout.failureDomain &&
        ownerRunNotes.verificationWatchMode === closeout.verificationWatchMode,
      );
      if (!ownerRunIsCoherent || !ownerRun) {
        return {
          outcome: "OWNED" as const,
          incidentId: input.currentIncidentId,
        };
      }
      const ownerRunConfirmed = await transaction.automationRun.updateMany({
        where: {
          id: ownerRun.id,
          kind: ownerRun.kind,
          status: ownerRun.status,
          completedAt: ownerRun.completedAt,
          outcome: ownerRun.outcome,
          notes: ownerRun.notes,
        },
        data: {
          kind: "COURSE_SUPPORT",
          status: ownerRun.status === "FAILED" ? "FAILED" : "COMPLETED",
          outcome: ownerRun.outcome,
        },
      });
      if (ownerRunConfirmed.count !== 1) {
        return {
          outcome: "OWNED" as const,
          incidentId: input.currentIncidentId,
        };
      }
    } else if (batch.ownerAutomationRun) {
      return {
        outcome: "OWNED" as const,
        incidentId: input.currentIncidentId,
      };
    }
  }
  if (shouldCloseBatch) {
    const summary = asMonitoringJsonRecord(batch.summary);
    const batchUpdated = await transaction.courseSupportBatch.updateMany({
      where: {
        id: batch.id,
        status: batch.status,
        revision: batch.revision,
        heartbeatAt: batch.heartbeatAt,
        leaseExpiresAt: batch.leaseExpiresAt,
        completedAt: null,
        AND: [{ leaseExpiresAt: { lt: input.now } }],
      },
      data: {
        status: batchStatus,
        completedAt: input.now,
        heartbeatAt: input.now,
        leaseExpiresAt: input.now,
        summary: {
          ...appendCourseSupportLineage(summary, {
            kind: "SYSTEM_CLOSEOUT",
            actorThreadId: null,
            ownerThreadId: batch.ownerThreadId,
          }, input.now),
          closeout: {
            outcome: derivedOutcome,
            derivedOutcome,
            terminalCount,
            restoredCount,
            finalDispositionCount,
            retryCount,
            needsHumanCount,
            endpointCount,
            automationStalledCount,
            exhaustedEndpointCount,
            ...(implementationHandoffEntries.length > 0
              ? { exhaustedDiscoveryImplementationHandoffCount: implementationHandoffEntries.length }
              : {}),
            orchestrationRetryCount,
            orchestrationOnlyCourseRefs: batch.incidents.flatMap((entry) => {
              const disposition = dispositionByIncidentId.get(entry.incidentId);
              return disposition?.orchestrationOnly
                ? [
                    createHash("sha256")
                      .update(entry.courseId)
                      .digest("hex")
                      .slice(0, 24),
                  ]
                : [];
            }),
            ...(staleOwnershipCloseoutAttempts.length > 0
              ? {
                  remediationAttemptConsumed: discoveryHandoffCloseoutAttempts.length > 0,
                  remediationAttempts: staleOwnershipCloseoutAttempts,
                }
              : {}),
            ...(deferredFailureCloseoutAttempts.length > 0
              ? {
                  deferredFailureHandoffAvailableCount:
                    deferredFailureCloseoutAttempts.filter((attempt) => {
                      const signal = parseDeferredFailureHandoffSignal(
                        attempt.deferredFailureHandoff,
                      );
                      return signal?.state === "AVAILABLE";
                    }).length,
                  deferredFailureHandoffConsumedCount:
                    deferredFailureCloseoutAttempts.filter((attempt) => {
                      const signal = parseDeferredFailureHandoffSignal(
                        attempt.deferredFailureHandoff,
                      );
                      return signal?.state === "CONSUMED";
                    }).length,
                  deferredFailureMaterialHandoffCount: batch.incidents.filter(
                    (entry) =>
                      deferredFailureCarrierByIncidentId.get(entry.incidentId)
                        ?.materialFailureHandoff !== null &&
                      deferredFailureCarrierByIncidentId.get(entry.incidentId)
                        ?.materialFailureHandoff !== undefined,
                  ).length,
                }
              : {}),
            failureDomain: "SLA",
            verificationWatchMode: "ENDPOINT",
            reason: "stale_endpoint_ownership_released",
          },
        } as Prisma.InputJsonValue,
        revision: { increment: 1 },
      },
    });
    if (batchUpdated.count !== 1) {
      return {
        outcome: "OWNED" as const,
        incidentId: input.currentIncidentId,
      };
    }
  }

  const retryScheduleByIncidentId = new Map(
    batch.incidents.flatMap((entry) => {
      const planned = dispositionByIncidentId.get(entry.incidentId);
      if (planned?.disposition !== "RETRY") return [];
      const deferredFailureCarrierRetry =
        deferredFailureCarrierRetryByIncidentId.get(entry.incidentId);
      if (deferredFailureCarrierRetry) {
        return [[entry.incidentId, deferredFailureCarrierRetry] as const];
      }
      if (!planned.orchestrationOnly) {
        return [
          [
            entry.incidentId,
            {
              attemptNumber: 0,
              delayMs: STALE_BATCH_RELEASE_RETRY_MS,
              retryAt: new Date(
                input.now.getTime() + STALE_BATCH_RELEASE_RETRY_MS,
              ),
            },
          ] as const,
        ];
      }
      return [
        [
          entry.incidentId,
          getCourseSupportOrchestrationRetrySchedule({
            now: input.now,
            priorAttemptCount:
              countCourseSupportCompletedOrchestrationOnlyAttempts({
                courseId: entry.courseId,
                cycle: entry.incident.cycle,
                entries: entry.incident.batchIncidents ?? [],
              }),
          }),
        ] as const,
      ];
    }),
  );
  for (const entry of activeEntries) {
    const incident = entry.incident;
    const monitoringStatus = entry.course.monitoringStatus;
    const planned = dispositionByIncidentId.get(incident.id)!;
    if (planned.disposition === "STALLED_ENDPOINT" && monitoringStatus) {
      await persistAutomationStalledEndpoint(transaction, {
        courseId: entry.courseId,
        incident,
        monitoringStatus,
        playbookAssessment: assessAutomationPlaybook(
          incident.attemptLedger,
          incident.cycle,
        ),
        expectedActiveBatchId: batch.id,
        endpointAt: input.now,
        source: input.source,
      });
    } else if (
      planned.disposition === "EXHAUSTED_ENDPOINT" &&
      monitoringStatus
    ) {
      await persistExhaustedHumanReviewEndpoint(transaction, {
        courseId: entry.courseId,
        incident,
        monitoringStatus,
        bookingAccessMode: entry.course.bookingAccessMode,
        automationReason: entry.course.automationReason,
        expectedActiveBatchId: batch.id,
        endpointAt: input.now,
        source: input.source,
      });
    } else if (
      (planned.disposition === "AUTHORITATIVE_STATE" ||
        planned.disposition === "AUTHORITATIVE_PROBE") &&
      planned.resolution
    ) {
      const providerEvidenceAt =
        planned.successProbe?.observedAt ??
        (planned.resolution === "MONITORING_RESTORED"
          ? monitoringStatus?.lastSuccessfulAt
          : null) ??
        incident.lastSeenAt;
      const resolvedAt = input.now;
      if (planned.disposition === "AUTHORITATIVE_PROBE" && monitoringStatus) {
        const monitoringUpdated =
          await transaction.courseMonitoringStatus.updateMany({
            where: {
              courseId: entry.courseId,
              state: monitoringStatus.state,
              stateChangedAt: monitoringStatus.stateChangedAt,
              revision: monitoringStatus.revision,
            },
            data: {
              state: "HEALTHY",
              lastSuccessfulAt: providerEvidenceAt,
              consecutiveFailures: 0,
              failureFingerprint: null,
              firstDegradedAt: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: resolvedAt,
              revision: { increment: 1 },
            },
          });
        if (monitoringUpdated.count !== 1) {
          throw new Error(
            "A fresh success changed during stale batch ownership release.",
          );
        }
      } else if (
        planned.disposition === "AUTHORITATIVE_STATE" &&
        monitoringStatus
      ) {
        const monitoringConfirmed =
          await transaction.courseMonitoringStatus.updateMany({
            where: {
              courseId: entry.courseId,
              state: monitoringStatus.state,
              stateChangedAt: monitoringStatus.stateChangedAt,
              revision: monitoringStatus.revision,
            },
            data: { revision: { increment: 0 } },
          });
        if (monitoringConfirmed.count !== 1) {
          throw new Error(
            "Authoritative course monitoring state changed during stale batch ownership release.",
          );
        }
      }
      const incidentUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            courseId: entry.courseId,
            cycle: entry.cycle,
            revision: incident.revision,
            status: incident.status,
            activeBatchId: batch.id,
          },
          data: {
            status: "RESOLVED",
            activeBatchId: null,
            resolvedAt,
            resolution: planned.resolution,
            resolutionMessage:
              planned.disposition === "AUTHORITATIVE_PROBE"
                ? "Reconciled from a fresh successful customer monitoring probe."
                : "Reconciled to the newer authoritative course monitoring state.",
            nextAction: null,
            nextAttemptAt: null,
            nextReminderAt: null,
            lastSeenAt: providerEvidenceAt,
            revision: { increment: 1 },
          },
        });
      if (incidentUpdated.count !== 1) {
        throw new Error(
          "Authoritative monitoring evidence changed during stale batch ownership release.",
        );
      }
      if (planned.disposition === "AUTHORITATIVE_PROBE") {
        await appendMonitoringEvent(transaction, {
          courseId: entry.courseId,
          incidentId: incident.id,
          eventType: "CHECK_SUCCEEDED",
          source: input.source,
          fromState: monitoringStatus?.state ?? null,
          toState: "HEALTHY",
          outcome: planned.successProbe?.outcome,
          message:
            "A durable fresh probe was adopted while stale responder ownership was released.",
          runtimeVersion: planned.successProbe?.runtimeVersion,
          occurredAt: providerEvidenceAt,
          audit: {
            recoveredFromProbeCrashBoundary: true,
            customerDataIncluded: false,
          },
        });
        await appendMonitoringEvent(transaction, {
          courseId: entry.courseId,
          incidentId: incident.id,
          eventType: "RECOVERED",
          source: input.source,
          fromState: monitoringStatus?.state ?? null,
          toState: "HEALTHY",
          outcome: planned.successProbe?.outcome,
          message:
            "Fresh public monitoring proof prevented stale deadline escalation.",
          runtimeVersion: planned.successProbe?.runtimeVersion,
          deploymentSha: getAutomaticDeploymentSha(
            input.source,
            planned.successProbe?.runtimeVersion,
          ),
          occurredAt: providerEvidenceAt,
          audit: {
            cycle: incident.cycle,
            confirmedAt: incident.confirmedAt?.toISOString() ?? null,
            automatedFinal: true,
            customerDataIncluded: false,
          },
        });
      }
      if (incident.activeRealSearchCount > 0) {
        await queueActiveRealSearchesForCourse(
          transaction,
          entry.courseId,
          input.now,
        );
      }
    } else if (
      planned.disposition === "MATERIAL_HANDOFF" &&
      planned.materialFailureHandoff &&
      monitoringStatus
    ) {
      const handoff = planned.materialFailureHandoff;
      const freshCycleDeadlineAnchor = new Date(
        Math.max(input.now.getTime(), handoff.nextAttemptAt.getTime()),
      );
      const incidentUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            courseId: entry.courseId,
            cycle: entry.cycle,
            revision: incident.revision,
            status: "AUTO_INVESTIGATING",
            activeBatchId: batch.id,
            providerFamilyKey: incident.providerFamilyKey,
            failureFingerprint: incident.failureFingerprint,
          },
          data: {
            cycle: { increment: 1 },
            status: "AUTO_INVESTIGATING",
            activeBatchId: null,
            failureClass: handoff.failureClass,
            failureFingerprint: handoff.failureFingerprint,
            lastAttemptAt: null,
            attemptCount: 0,
            occurrenceCount: 1,
            firstSeenAt: handoff.observedAt,
            confirmedAt: handoff.observedAt,
            escalationDeadlineAt: getCourseMonitoringEscalationDeadline(
              freshCycleDeadlineAnchor,
              incident.activeRealSearchCount,
            ),
            humanReviewReason: null,
            nextReminderAt: null,
            nextAttemptAt: handoff.nextAttemptAt,
            nextAction:
              "Run a fresh ordered playbook for the newly confirmed failure identity.",
            ownerNotifiedAt: null,
            escalatedAt: null,
            escalationNotifiedAt: null,
            latestMessage:
              "A provider-executed confirmation established a new failure identity while stale responder ownership was released.",
            lastSeenAt: handoff.observedAt,
            revision: { increment: 1 },
          },
        });
      if (incidentUpdated.count !== 1) {
        throw new Error(
          "Deferred failure evidence changed during stale material handoff.",
        );
      }
      const monitoringUpdated =
        await transaction.courseMonitoringStatus.updateMany({
          where: {
            courseId: entry.courseId,
            state: monitoringStatus.state,
            stateChangedAt: monitoringStatus.stateChangedAt,
            revision: monitoringStatus.revision,
            failureFingerprint: monitoringStatus.failureFingerprint,
          },
          data: {
            state: "AUTO_INVESTIGATING",
            lastFailureAt: handoff.observedAt,
            failureFingerprint: handoff.failureFingerprint,
            nextAutomaticAttemptAt: handoff.nextAttemptAt,
            revalidationRequestedAt: handoff.nextAttemptAt,
            stateChangedAt: input.now,
            revision: { increment: 1 },
          },
        });
      if (monitoringUpdated.count !== 1) {
        throw new Error(
          "Deferred monitoring evidence changed during stale material handoff.",
        );
      }
      await appendMonitoringEvent(transaction, {
        courseId: entry.courseId,
        incidentId: incident.id,
        eventType: "REVALIDATION_REQUESTED",
        source: input.source,
        fromState: monitoringStatus.state,
        toState: "AUTO_INVESTIGATING",
        failureFingerprint: handoff.failureFingerprint,
        runtimeVersion: batch.releaseSha ?? batch.baseSha,
        deploymentSha: batch.deployedAt ? batch.releaseSha : null,
        message:
          "A provider-executed confirmation established a new failure identity, so a fresh remediation cycle was queued.",
        idempotencyKey: `course-support-stale-deferred-material-handoff:${batch.id}:${entry.id}`,
        occurredAt: handoff.observedAt,
        audit: {
          priorCycle: entry.cycle,
          cycle: entry.cycle + 1,
          providerFamilyHandoff: true,
          providerFamilyChanged: false,
          providerSnapshotChanged: false,
          priorProviderFamilyKey: incident.providerFamilyKey,
          providerFamilyKey: incident.providerFamilyKey,
          claimedProviderSnapshotFingerprint:
            deferredFailureCarrierByIncidentId.get(incident.id)?.source
              .claimedProviderSnapshotFingerprint ?? null,
          observedProviderSnapshotFingerprint:
            deferredFailureCarrierByIncidentId.get(incident.id)?.source
              .observedProviderSnapshotFingerprint ?? null,
          priorFailureFingerprint: incident.failureFingerprint,
          failureFingerprint: handoff.failureFingerprint,
          staleOwnershipRecovery: true,
          confirmationStarted: true,
          customerDataIncluded: false,
        },
      });
      if (incident.activeRealSearchCount > 0) {
        await queueActiveRealSearchesForCourse(
          transaction,
          entry.courseId,
          handoff.nextAttemptAt,
        );
      }
    } else {
      const retryable = planned.disposition === "RETRY";
      const retrySchedule = retryScheduleByIncidentId.get(incident.id);
      const retryAt =
        retrySchedule?.retryAt ??
        new Date(input.now.getTime() + STALE_BATCH_RELEASE_RETRY_MS);
      const repairsUnprovenHuman =
        retryable &&
        (planned.incompletePlaybook === true ||
          !isAutomationHumanReviewProofCurrentOrPrior(
            incident.attemptLedger,
            incident.cycle,
          )) &&
        (incident.status === "NEEDS_HUMAN" ||
          incident.humanReviewReason !== null ||
          incident.escalatedAt !== null ||
          incident.nextReminderAt !== null ||
          monitoringStatus?.state === "ENGINEERING_VERIFICATION_NEEDED");
      const incidentUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            courseId: entry.courseId,
            cycle: entry.cycle,
            revision: incident.revision,
            status: incident.status,
            activeBatchId: batch.id,
          },
          data: {
            activeBatchId: null,
            ...(retryable
              ? {
                  ...(repairsUnprovenHuman
                    ? {
                        status: "AUTO_INVESTIGATING" as const,
                        humanReviewReason: null,
                        escalatedAt: null,
                        nextReminderAt: null,
                      }
                    : {}),
                  nextAttemptAt: retryAt,
                  escalationDeadlineAt:
                    planned.deferredFailureCarrier === "CONSUMED"
                      ? getCourseMonitoringEscalationDeadline(
                          input.now,
                          incident.activeRealSearchCount,
                        )
                      : planned.incompletePlaybook || planned.exhaustedDiscoveryImplementationHandoff
                        ? getCourseMonitoringEscalationDeadline(
                            input.now,
                            incident.activeRealSearchCount,
                          )
                        : planned.orchestrationOnly
                          ? null
                          : incident.escalationDeadlineAt,
                  nextAction:
                    planned.deferredFailureCarrier === "CONSUMED"
                      ? deferredFailureCarrierByIncidentId.get(incident.id)
                          ?.invalidatedByCurrentState
                        ? "Retry from current monitoring and provider evidence after invalidating the superseded deferred confirmation."
                        : "Retry the unchanged failure after the deferred confirmation started without durable current-failure proof."
                      : planned.exhaustedDiscoveryImplementationHandoff
                        ? "Implement reusable public monitoring support after the exhausted discovery watch lost ownership."
                      : planned.incompletePlaybook
                        ? "Continue the next incomplete current-cycle playbook stage after stale responder ownership was released."
                        : planned.orchestrationOnly
                          ? "Retry provider verification because the prior responder ownership expired before execution began."
                          : "Retry the ordered playbook after stale responder ownership was released.",
                }
              : {}),
            revision: { increment: 1 },
          },
        });
      if (incidentUpdated.count !== 1) {
        throw new Error(
          "A responder incident changed during stale batch ownership release.",
        );
      }
      if (
        retryable &&
        monitoringStatus &&
        (["UNKNOWN", "DEGRADED_RETRYING", "AUTO_INVESTIGATING"].includes(
          monitoringStatus.state,
        ) ||
          (repairsUnprovenHuman &&
            monitoringStatus.state === "ENGINEERING_VERIFICATION_NEEDED"))
      ) {
        const monitoringUpdated =
          await transaction.courseMonitoringStatus.updateMany({
            where: {
              courseId: entry.courseId,
              state: monitoringStatus.state,
              stateChangedAt: monitoringStatus.stateChangedAt,
              revision: monitoringStatus.revision,
            },
            data: {
              state: "AUTO_INVESTIGATING",
              nextAutomaticAttemptAt: retryAt,
              revalidationRequestedAt: retryAt,
              stateChangedAt: input.now,
              revision: { increment: 1 },
            },
          });
        if (monitoringUpdated.count !== 1) {
          throw new Error(
            "A course monitoring state changed during stale batch ownership release.",
          );
        }
      }
      if (retryable && incident.activeRealSearchCount > 0) {
        await queueActiveRealSearchesForCourse(
          transaction,
          entry.courseId,
          retryAt,
        );
      }
      if (
        retryable &&
        (planned.orchestrationOnly || planned.incompletePlaybook || planned.exhaustedDiscoveryImplementationHandoff)
      ) {
        const nextDeadlineAt = planned.incompletePlaybook || planned.exhaustedDiscoveryImplementationHandoff
          ? getCourseMonitoringEscalationDeadline(
              input.now,
              incident.activeRealSearchCount,
            )
          : null;
        await appendMonitoringEvent(transaction, {
          courseId: entry.courseId,
          incidentId: incident.id,
          eventType: "REVALIDATION_REQUESTED",
          source: input.source,
          fromState: monitoringStatus?.state ?? null,
          toState: "AUTO_INVESTIGATING",
          failureFingerprint: incident.failureFingerprint,
          message: planned.exhaustedDiscoveryImplementationHandoff
            ? "The exhausted discovery watch handed the public source to its unused reusable implementation action after stale ownership was released."
          : planned.incompletePlaybook
            ? "The next incomplete playbook stage was rescheduled after stale responder ownership was released."
            : "Provider verification was rescheduled because the prior responder ownership expired before execution began.",
          idempotencyKey: planned.exhaustedDiscoveryImplementationHandoff
            ? `course-support-exhausted-implementation-handoff:${batch.id}:${entry.id}`
          : planned.incompletePlaybook
            ? `course-support-incomplete-playbook-retry:${batch.id}:${entry.id}`
            : `course-support-orchestration-retry:${batch.id}:${entry.id}`,
          occurredAt: input.now,
          audit: {
            action: planned.exhaustedDiscoveryImplementationHandoff
              ? "exhausted_discovery_implementation_handoff_after_stale_ownership"
            : planned.incompletePlaybook
              ? "continue_incomplete_playbook_after_stale_ownership"
              : "course_support_orchestration_retry",
            cycle: incident.cycle,
            ...(planned.exhaustedDiscoveryImplementationHandoff
              ? {
                  reason: "EXHAUSTED_DISCOVERY_IMPLEMENTATION_HANDOFF",
                  implementationExecuted: false,
                  executionEvidenceSource: "PERSISTED_INDEPENDENT_CONFIRMATION",
                }
              : {}),
            executionStarted: planned.orchestrationOnly ? false : true,
            countsTowardOperationalNoProgress: planned.orchestrationOnly
              ? false
              : true,
            orchestrationAttemptNumber: retrySchedule?.attemptNumber ?? 1,
            retryDelaySeconds: Math.floor(
              (retrySchedule?.delayMs ?? 15 * 60 * 1000) / 1000,
            ),
            retryAt: retryAt.toISOString(),
            playbookConclusion: planned.exhaustedDiscoveryImplementationHandoff
              ? "UNRESOLVED_EXHAUSTED"
            : planned.incompletePlaybook
              ? "INCOMPLETE"
              : null,
            nextStage: planned.incompletePlaybook
              ? assessAutomationPlaybook(incident.attemptLedger, incident.cycle)
                  .nextStage
              : null,
            nextEscalationDeadlineAt: nextDeadlineAt?.toISOString() ?? null,
            preservesAttemptLedger: planned.incompletePlaybook === true || planned.exhaustedDiscoveryImplementationHandoff === true,
            preservesOperatorEvidence: planned.incompletePlaybook === true || planned.exhaustedDiscoveryImplementationHandoff === true,
            customerDataIncluded: false,
          },
        });
      }
    }

    if (!shouldCloseBatch) {
      continue;
    }
    const batchEntryUpdated =
      await transaction.courseSupportBatchIncident.updateMany({
        where: {
          id: entry.id,
          incidentId: entry.incidentId,
          courseId: entry.courseId,
          cycle: entry.cycle,
          result: entry.result,
          updatedAt: entry.updatedAt,
          ...(planned.disposition === "MATERIAL_HANDOFF" || planned.exhaustedDiscoveryImplementationHandoff
            ? {
                proofSnapshot: {
                  equals:
                    entry.proofSnapshot === null
                      ? Prisma.AnyNull
                      : (entry.proofSnapshot as Prisma.InputJsonValue),
                },
              }
            : {}),
        },
        data: {
          result: planned.result,
          updatedAt: input.now,
          message:
            planned.disposition === "STALLED_ENDPOINT"
              ? "The responder lease expired before the bounded automation endpoint completed."
              : planned.disposition === "EXHAUSTED_ENDPOINT"
                ? "The responder lease expired after the bounded automation playbook was exhausted."
                : planned.disposition === "RETRY"
                  ? planned.exhaustedDiscoveryImplementationHandoff
                    ? "Expired discovery ownership handed the trusted public source to its unused reusable implementation action."
                  : planned.orchestrationOnly
                    ? "Expired responder ownership was released because provider verification never began execution."
                    : "Expired responder ownership was released for a safe automatic retry."
                  : planned.disposition === "MATERIAL_HANDOFF"
                    ? "Expired responder ownership was released after a provider-executed confirmation established a new failure identity."
                    : "Expired responder ownership was superseded by authoritative course evidence.",
        },
      });
    if (batchEntryUpdated.count !== 1) {
      throw new Error(
        "Responder batch evidence changed during stale ownership release.",
      );
    }
  }

  if (shouldCloseBatch) {
    for (const entry of batch.incidents) {
      if (activeIncidentIds.has(entry.incidentId)) {
        continue;
      }
      const targetResult = finalResultByEntryId.get(entry.id)!;
      const planned = dispositionByIncidentId.get(entry.incidentId)!;
      const retrySchedule = retryScheduleByIncidentId.get(entry.incidentId);
      const retryAt =
        retrySchedule?.retryAt ??
        new Date(input.now.getTime() + STALE_BATCH_RELEASE_RETRY_MS);
      const repairsUnprovenHuman =
        planned.disposition === "RETRY" &&
        !isAutomationHumanReviewProofCurrentOrPrior(
          entry.incident.attemptLedger,
          entry.incident.cycle,
        ) &&
        (entry.incident.status === "NEEDS_HUMAN" ||
          entry.incident.humanReviewReason !== null ||
          entry.incident.escalatedAt !== null ||
          entry.incident.nextReminderAt !== null ||
          entry.course.monitoringStatus?.state ===
            "ENGINEERING_VERIFICATION_NEEDED");
      if (repairsUnprovenHuman) {
        const incidentUpdated =
          await transaction.courseSupportIncident.updateMany({
            where: {
              id: entry.incidentId,
              courseId: entry.courseId,
              cycle: entry.cycle,
              revision: entry.incident.revision,
              status: entry.incident.status,
              activeBatchId: null,
            },
            data: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalatedAt: null,
              nextReminderAt: null,
              nextAttemptAt: retryAt,
              escalationDeadlineAt: planned.orchestrationOnly
                ? null
                : entry.incident.escalationDeadlineAt,
              nextAction: planned.orchestrationOnly
                ? "Retry provider verification because the prior responder ownership expired before execution began."
                : "Retry the ordered playbook after stale responder ownership was released.",
              revision: { increment: 1 },
            },
          });
        if (incidentUpdated.count !== 1) {
          throw new Error(
            "Detached human-review evidence changed during stale ownership repair.",
          );
        }
        const monitoringStatus = entry.course.monitoringStatus!;
        const monitoringUpdated =
          await transaction.courseMonitoringStatus.updateMany({
            where: {
              courseId: entry.courseId,
              state: monitoringStatus.state,
              stateChangedAt: monitoringStatus.stateChangedAt,
              revision: monitoringStatus.revision,
            },
            data: {
              state: "AUTO_INVESTIGATING",
              nextAutomaticAttemptAt: retryAt,
              revalidationRequestedAt: retryAt,
              stateChangedAt: input.now,
              revision: { increment: 1 },
            },
          });
        if (monitoringUpdated.count !== 1) {
          throw new Error(
            "Detached course monitoring changed during stale human-review repair.",
          );
        }
        if (entry.incident.activeRealSearchCount > 0) {
          await queueActiveRealSearchesForCourse(
            transaction,
            entry.courseId,
            retryAt,
          );
        }
        if (planned.orchestrationOnly) {
          await appendMonitoringEvent(transaction, {
            courseId: entry.courseId,
            incidentId: entry.incidentId,
            eventType: "REVALIDATION_REQUESTED",
            source: input.source,
            fromState: monitoringStatus.state,
            toState: "AUTO_INVESTIGATING",
            failureFingerprint: entry.incident.failureFingerprint,
            message:
              "Provider verification was rescheduled because the prior responder ownership expired before execution began.",
            idempotencyKey: `course-support-orchestration-retry:${batch.id}:${entry.id}`,
            occurredAt: input.now,
            audit: {
              action: "course_support_orchestration_retry",
              cycle: entry.incident.cycle,
              executionStarted: false,
              countsTowardOperationalNoProgress: false,
              orchestrationAttemptNumber: retrySchedule?.attemptNumber ?? 1,
              retryDelaySeconds: Math.floor(
                (retrySchedule?.delayMs ?? 15 * 60 * 1000) / 1000,
              ),
              retryAt: retryAt.toISOString(),
              customerDataIncluded: false,
            },
          });
        }
      }
      if (targetResult === entry.result) {
        continue;
      }
      const batchEntryUpdated =
        await transaction.courseSupportBatchIncident.updateMany({
          where: {
            id: entry.id,
            incidentId: entry.incidentId,
            courseId: entry.courseId,
            cycle: entry.cycle,
            result: entry.result,
            updatedAt: entry.updatedAt,
          },
          data: {
            result: targetResult,
            updatedAt: input.now,
            message:
              "Detached responder evidence was reconciled from its durable course decision.",
          },
        });
      if (batchEntryUpdated.count !== 1) {
        throw new Error(
          "Detached responder evidence changed during stale ownership reconciliation.",
        );
      }
    }
  }

  if (shouldCloseBatch) {
    const deferredFailureCarrierRequestIds = batch.incidents
      .filter((entry) =>
        deferredFailureCarrierByIncidentId.has(entry.incidentId),
      )
      .flatMap((entry) =>
        entry.verificationRequests.map((request) => request.id),
      );
    await transaction.courseSupportVerificationRequest.updateMany({
      where: {
        batchIncident: { batchId: batch.id },
        status: { in: ["QUEUED", "CHECKING", "RETRYABLE_FAILED"] },
        ...(deferredFailureCarrierRequestIds.length > 0
          ? { id: { notIn: deferredFailureCarrierRequestIds } }
          : {}),
      },
      data: {
        status: "STALE",
        revision: { increment: 1 },
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: null,
        completedAt: input.now,
        lastError: "batch_endpoint_ownership_expired",
        updatedAt: input.now,
      },
    });
  }
  if (shouldCloseBatch && batch.ownerAutomationRunId) {
    const ownerRunUpdated = await transaction.automationRun.updateMany({
      where: { id: batch.ownerAutomationRunId, completedAt: null },
      data: {
        kind: "COURSE_SUPPORT",
        status: orchestrationRetryCount > 0 ? "FAILED" : "COMPLETED",
        completedAt: input.now,
        outcome: derivedOutcome,
        notes: JSON.stringify({
          schemaVersion: 1,
          lifecycle: "closeout",
          status: batchStatus,
          outcome: derivedOutcome,
          derivedOutcome,
          reason: "stale_endpoint_ownership_released",
          endpointCount,
          automationStalledCount,
          exhaustedEndpointCount,
          orchestrationRetryCount,
          failureDomain: "SLA",
          verificationWatchMode: "ENDPOINT",
          terminalCount,
          restoredCount,
          finalDispositionCount,
          retryCount,
          needsHumanCount,
        }),
      },
    });
    if (ownerRunUpdated.count !== 1) {
      throw new Error(
        "The responder automation run changed during stale endpoint closeout.",
      );
    }
  }

  const currentDisposition = dispositionByIncidentId.get(
    input.currentIncidentId,
  )?.disposition;
  if (currentDisposition === "STALLED_ENDPOINT") {
    return {
      outcome: "NEEDS_HUMAN" as const,
      incidentId: input.currentIncidentId,
      parkedUntilMaterialChange: true as const,
    };
  }
  if (currentDisposition === "EXHAUSTED_ENDPOINT") {
    return {
      outcome: "NEEDS_HUMAN" as const,
      incidentId: input.currentIncidentId,
    };
  }
  if (currentDisposition === "TERMINAL_HUMAN") {
    return {
      outcome: "RETAINED_HUMAN" as const,
      incidentId: input.currentIncidentId,
    };
  }
  if (
    currentDisposition === "AUTHORITATIVE_STATE" ||
    currentDisposition === "AUTHORITATIVE_PROBE" ||
    currentDisposition === "TERMINAL_RESOLVED"
  ) {
    return {
      outcome: "AUTHORITATIVE_STATE" as const,
      incidentId: input.currentIncidentId,
    };
  }
  return {
    outcome: "RETRYING" as const,
    incidentId: input.currentIncidentId,
  };
}

export async function runCourseMonitoringWatchdog(now = new Date()) {
  if (!hasMonitoringModels(prisma)) {
    return {
      checked: 0,
      scheduled: 0,
      escalated: 0,
      remindersSent: 0,
    };
  }
  const deferredCourseIds = new Set<string>();
  const deadlineReconciliation = await reconcileCourseMonitoringDeadlines({
    now,
    source: "RECOVERY_CRON",
    onEvidenceOverflow: (courseId) => deferredCourseIds.add(courseId),
  });
  const statuses = await prisma.courseMonitoringStatus.findMany({
    where: {
      state: { in: [...AUTOMATED_STATES, "FINAL_TECHNICAL"] },
    },
    include: {
      course: {
        select: {
          id: true,
          name: true,
          detectedPlatform: true,
          providerFamilyKey: true,
          detectedBookingUrl: true,
          website: true,
          bookingAccessMode: true,
          automationReason: true,
          timeZone: true,
          supportIncident: true,
          preferences: {
            where: {
              teeSearch: {
                status: "ACTIVE",
                mode: "OUTDOOR",
                trafficClass: {
                  notIn: [...syntheticWebsiteTrafficClasses],
                },
              },
            },
            select: {
              teeSearch: {
                select: {
                  date: true,
                  createdAt: true,
                },
              },
            },
          },
        },
      },
    },
  });

  let scheduled = deadlineReconciliation.retrying;
  const escalated = deadlineReconciliation.escalated;
  const humanReviewIds: string[] = [
    ...deadlineReconciliation.humanReviewIncidentIds,
  ];
  const parkedIncidentIds = new Set(deadlineReconciliation.parkedIncidentIds);

  for (const status of statuses) {
    // The unresolved owner still controls this course. Other courses
    // must keep their normal retry and escalation schedules.
    if (deferredCourseIds.has(status.courseId)) continue;
    let incident = status.course.supportIncident;
    const localBoundary = getCourseLocalDateStorageBoundary(
      status.course.timeZone,
      now,
    );
    const realDemandDates = status.course.preferences
      .map((preference) => preference.teeSearch.date)
      .filter((date) => date >= localBoundary)
      .sort((left, right) => left.getTime() - right.getTime());
    const activeRealSearchCount = realDemandDates.length;
    const hasDemandCreatedAfterFinal = status.course.preferences.some(
      (preference) =>
        preference.teeSearch.date >= localBoundary &&
        preference.teeSearch.createdAt > status.stateChangedAt,
    );
    if (
      incident &&
      (incident.activeRealSearchCount !== activeRealSearchCount ||
        (incident.earliestTargetDate?.getTime() ?? null) !==
          (realDemandDates[0]?.getTime() ?? null))
    ) {
      const promotedToRealDemand =
        incident.activeRealSearchCount === 0 && activeRealSearchCount > 0;
      const parkedUntilMaterialChange = parkedIncidentIds.has(incident.id);
      const refreshed = await prisma.courseSupportIncident.updateMany({
        where: {
          id: incident.id,
          revision: incident.revision,
        },
        data: {
          activeRealSearchCount,
          earliestTargetDate: realDemandDates[0] ?? null,
          engineeringOnly:
            activeRealSearchCount > 0 ? false : incident.engineeringOnly,
          ...(promotedToRealDemand
            ? parkedUntilMaterialChange
              ? {
                  nextReminderAt:
                    incident.status === "NEEDS_HUMAN" ? now : undefined,
                }
              : {
                  nextAttemptAt: now,
                  nextReminderAt:
                    incident.status === "NEEDS_HUMAN" ? now : undefined,
                }
            : {}),
          revision: { increment: 1 },
        },
      });
      if (refreshed.count === 1) {
        incident = {
          ...incident,
          activeRealSearchCount,
          earliestTargetDate: realDemandDates[0] ?? null,
          engineeringOnly:
            activeRealSearchCount > 0 ? false : incident.engineeringOnly,
          nextAttemptAt:
            promotedToRealDemand && !parkedUntilMaterialChange
              ? now
              : incident.nextAttemptAt,
          nextReminderAt:
            promotedToRealDemand && incident.status === "NEEDS_HUMAN"
              ? now
              : incident.nextReminderAt,
          revision: incident.revision + 1,
        };
      }
    }

    if (
      status.state === "FINAL_TECHNICAL" &&
      activeRealSearchCount > 0 &&
      hasDemandCreatedAfterFinal &&
      !status.revalidationRequestedAt
    ) {
      const requested = await prisma.$transaction(
        async (transaction) => {
          const statusUpdated =
            await transaction.courseMonitoringStatus.updateMany({
              where: {
                courseId: status.courseId,
                revision: status.revision,
                state: "FINAL_TECHNICAL",
                revalidationRequestedAt: null,
              },
              data: {
                state: "REVALIDATING_FINAL",
                revalidationRequestedAt: now,
                nextAutomaticAttemptAt: now,
                stateChangedAt: now,
                revision: { increment: 1 },
              },
            });
          if (statusUpdated.count !== 1) {
            return false;
          }
          await transaction.teeSearch.updateMany({
            where: {
              status: "ACTIVE",
              mode: "OUTDOOR",
              trafficClass: {
                notIn: [...syntheticWebsiteTrafficClasses],
              },
              preferences: {
                some: { courseId: status.courseId },
              },
            },
            data: {
              nextCheckAt: now,
              recheckRequestedAt: now,
            },
          });
          await appendMonitoringEvent(transaction, {
            courseId: status.courseId,
            incidentId: incident?.id,
            eventType: "REVALIDATION_REQUESTED",
            source: "RECOVERY_CRON",
            fromState: "FINAL_TECHNICAL",
            toState: "REVALIDATING_FINAL",
            message:
              "The invariant watchdog recovered a revalidation request for new real demand.",
            occurredAt: now,
          });
          return true;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        },
      );
      if (requested) {
        scheduled += 1;
      }
      continue;
    }

    if (
      ["FINAL_MANUAL", "FINAL_TECHNICAL", "FINAL_IDENTITY"].includes(
        status.state,
      )
    ) {
      continue;
    }

    if (status.state === "ENGINEERING_VERIFICATION_NEEDED" && !incident) {
      const repaired = await prisma.$transaction(
        async (transaction) => {
          const statusUpdated =
            await transaction.courseMonitoringStatus.updateMany({
              where: {
                courseId: status.courseId,
                revision: status.revision,
                state: "ENGINEERING_VERIFICATION_NEEDED",
              },
              data: {
                state: "AUTO_INVESTIGATING",
                nextAutomaticAttemptAt: now,
                revalidationRequestedAt: now,
                stateChangedAt: now,
                revision: { increment: 1 },
              },
            });
          if (statusUpdated.count !== 1) {
            return false;
          }
          await queueActiveRealSearchesForCourse(
            transaction,
            status.courseId,
            now,
          );
          await appendMonitoringEvent(transaction, {
            courseId: status.courseId,
            eventType: "REVALIDATION_REQUESTED",
            source: "RECOVERY_CRON",
            fromState: "ENGINEERING_VERIFICATION_NEEDED",
            toState: "AUTO_INVESTIGATING",
            failureFingerprint: status.failureFingerprint,
            message:
              "Missing human-review proof returned the course to automatic investigation.",
            occurredAt: now,
            audit: {
              missingIncidentProof: true,
              customerState: "RETRYING_AUTOMATICALLY",
              customerDataIncluded: false,
            },
          });
          return true;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      if (repaired) {
        scheduled += 1;
      }
      continue;
    }

    if (
      status.state === "DEGRADED_RETRYING" &&
      status.firstDegradedAt &&
      status.firstDegradedAt.getTime() + FAILURE_CONFIRMATION_WINDOW_MS <=
        now.getTime() &&
      !incident?.activeBatchId
    ) {
      const episodeStartedAt =
        status.firstDegradedAt ?? incident?.firstSeenAt ?? now;
      const providerEvidenceFenceAt = [
        status.lastSuccessfulAt,
        status.lastFailureAt,
        status.firstDegradedAt,
        incident?.confirmedAt,
        incident?.lastSeenAt,
        incident?.firstSeenAt,
      ].reduce<Date | null>((latest, value) => {
        if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
          return latest;
        }
        return !latest || value > latest ? value : latest;
      }, null);
      if (!providerEvidenceFenceAt) {
        throw new Error(
          "Tooling escalation requires a prior provider-evidence timestamp.",
        );
      }
      const escalationDeadlineAt = getCourseMonitoringEscalationDeadline(
        episodeStartedAt,
        activeRealSearchCount,
      );
      const toolingEscalated = await prisma.$transaction(
        async (transaction) => {
          const statusUpdated =
            await transaction.courseMonitoringStatus.updateMany({
              where: {
                courseId: status.courseId,
                revision: status.revision,
                state: "DEGRADED_RETRYING",
              },
              data: {
                state: "AUTO_INVESTIGATING",
                nextAutomaticAttemptAt: now,
                stateChangedAt: now,
                revision: { increment: 1 },
              },
            });
          if (statusUpdated.count !== 1) {
            return false;
          }
          let incidentId = incident?.id ?? null;
          if (incident) {
            const incidentUpdated =
              await transaction.courseSupportIncident.updateMany({
                where: {
                  id: incident.id,
                  revision: incident.revision,
                  activeBatchId: null,
                },
                data: {
                  kind: "BLOCKED_TOOLING",
                  confirmedAt: incident.confirmedAt ?? providerEvidenceFenceAt,
                  escalationDeadlineAt:
                    incident.escalationDeadlineAt ?? escalationDeadlineAt,
                  nextAttemptAt: now,
                  latestMessage:
                    "The first-failure verification window ended without enough independent observations.",
                  nextAction:
                    "Repair the verification path, then run the bounded public signed-out playbook.",
                  activeRealSearchCount,
                  earliestTargetDate: realDemandDates[0] ?? null,
                  revision: { increment: 1 },
                },
              });
            if (incidentUpdated.count !== 1) {
              throw new Error(
                "The course incident changed during tooling escalation.",
              );
            }
          } else {
            const created = await transaction.courseSupportIncident.create({
              data: {
                reference: createIncidentReference(),
                courseId: status.courseId,
                kind: "BLOCKED_TOOLING",
                providerFamilyKey: status.course.providerFamilyKey,
                failureClass: "UNKNOWN",
                failureFingerprint:
                  status.failureFingerprint ?? "TOOLING:UNCONFIRMED",
                courseNameSnapshot: status.course.name,
                platformSnapshot: status.course.detectedPlatform,
                bookingUrlSnapshot:
                  status.course.detectedBookingUrl ?? status.course.website,
                initialMessage:
                  "The first-failure verification window ended without enough independent observations.",
                latestMessage:
                  "The first-failure verification window ended without enough independent observations.",
                nextAction:
                  "Repair the verification path, then run the bounded public signed-out playbook.",
                affectedSearchCount: Math.max(activeRealSearchCount, 1),
                engineeringOnly: activeRealSearchCount === 0,
                nextAttemptAt: now,
                confirmedAt: providerEvidenceFenceAt,
                escalationDeadlineAt,
                activeRealSearchCount,
                earliestTargetDate: realDemandDates[0] ?? null,
                firstSeenAt: status.firstDegradedAt ?? providerEvidenceFenceAt,
                lastSeenAt: providerEvidenceFenceAt,
              },
            });
            incidentId = created.id;
          }
          await transaction.courseMonitoringEvent.create({
            data: {
              courseId: status.courseId,
              incidentId,
              eventType: "TOOLING_INCIDENT",
              source: "RECOVERY_CRON",
              fromState: "DEGRADED_RETRYING",
              toState: "AUTO_INVESTIGATING",
              failureFingerprint: status.failureFingerprint,
              message:
                "Confirmation machinery could not complete within fifteen minutes, so the gap became explicit responder work.",
              occurredAt: now,
              audit: {
                confirmationWindowMinutes: 15,
                customerDataIncluded: false,
              },
            },
          });
          return true;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        },
      );
      if (toolingEscalated) {
        scheduled += 1;
      }
      continue;
    }

    if (
      incident?.status === "NEEDS_HUMAN" &&
      !incident.activeBatchId &&
      isAutomationHumanReviewProofCurrentOrPrior(
        incident.attemptLedger,
        incident.cycle,
      )
    ) {
      humanReviewIds.push(incident.id);
    }

    const ownsAutomatedAttempt = Boolean(
      incident?.activeBatchId ||
      status.nextAutomaticAttemptAt ||
      (incident?.humanReviewReason && incident.nextReminderAt),
    );
    if (!ownsAutomatedAttempt) {
      if (status.state === "ENGINEERING_VERIFICATION_NEEDED") {
        continue;
      }
      const retryAt = now;
      await prisma.courseMonitoringStatus.updateMany({
        where: {
          courseId: status.courseId,
          revision: status.revision,
          nextAutomaticAttemptAt: null,
        },
        data: {
          nextAutomaticAttemptAt: retryAt,
          revision: { increment: 1 },
        },
      });
      if (incident && !incident.activeBatchId) {
        await prisma.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            revision: incident.revision,
            nextAttemptAt: null,
          },
          data: {
            nextAttemptAt: retryAt,
            revision: { increment: 1 },
          },
        });
      }
      scheduled += 1;
    }
  }

  const humanReview = await advanceHumanReviewVisibility(
    humanReviewIds,
    parkedIncidentIds,
    now,
  );
  scheduled += humanReview.rechecksQueued;
  return {
    checked: statuses.filter(status => !deferredCourseIds.has(status.courseId)).length,
    ...(deferredCourseIds.size ? { deferred: deferredCourseIds.size } : {}),
    scheduled,
    escalated,
    remindersSent: 0,
  };
}

async function advanceHumanReviewVisibility(
  incidentIds: string[],
  parkedIncidentIds: ReadonlySet<string>,
  now: Date,
) {
  const uniqueIds = [...new Set(incidentIds)];
  if (uniqueIds.length === 0) {
    return { rechecksQueued: 0 };
  }
  const incidents = await prisma.courseSupportIncident.findMany({
    where: {
      id: { in: uniqueIds },
      status: "NEEDS_HUMAN",
    },
    orderBy: [{ activeRealSearchCount: "desc" }, { firstSeenAt: "asc" }],
  });
  if (incidents.length === 0) {
    return { rechecksQueued: 0 };
  }

  const rechecksQueued = 0;
  const outdoorCandidates = incidents.filter(incident =>
    !parkedIncidentIds.has(incident.id) && incident.activeRealSearchCount === 0 &&
    !incident.activeBatchId && (!incident.nextAttemptAt || incident.nextAttemptAt <= now) &&
    ["AUTOMATION_STALLED", "SOURCE_UNVERIFIED", "OTHER_TECHNICAL_LIMITATION"].includes(incident.humanReviewReason ?? ""));
  const dispatcherOwned = new Set(outdoorCandidates.length ? (await prisma.courseOffering.findMany({
    where: { courseId: { in: outdoorCandidates.map(row => row.courseId) }, kind: "OUTDOOR",
      active: true, publicAccessStatus: "PUBLIC", course: { isPublic: true } },
    select: { courseId: true },
  })).map(row => row.courseId) : []);
  for (const incident of incidents) {
    if (parkedIncidentIds.has(incident.id)) {
      if (!incident.nextReminderAt || incident.nextReminderAt <= now) {
        await prisma.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            cycle: incident.cycle,
            revision: incident.revision,
            status: "NEEDS_HUMAN",
            activeBatchId: null,
            nextAttemptAt: null,
          },
          data: {
            nextReminderAt: getHumanReviewReminderAt(
              now,
              incident.activeRealSearchCount,
            ),
            revision: { increment: 1 },
          },
        });
      }
      continue;
    }
    if (!incident.nextAttemptAt || incident.nextAttemptAt <= now) {
      // A visibility pass does not run a provider check. Keep due outdoor
      // work visible to the ten-minute dispatcher, even if cron gets here first.
      if (dispatcherOwned.has(incident.courseId)) continue;
      const nextAttemptAt = getHumanReviewRetryAt(
        now,
        incident.activeRealSearchCount,
      );
      const nextReminderAt =
        !incident.nextReminderAt || incident.nextReminderAt <= now
          ? getHumanReviewReminderAt(now, incident.activeRealSearchCount)
          : incident.nextReminderAt;
      await prisma.$transaction(
        async (transaction) => {
          const incidentUpdated =
            await transaction.courseSupportIncident.updateMany({
              where: {
                id: incident.id,
                cycle: incident.cycle,
                revision: incident.revision,
                status: "NEEDS_HUMAN",
                activeBatchId: null,
              },
              data: {
                nextAttemptAt,
                nextReminderAt,
                revision: { increment: 1 },
              },
            });
          if (incidentUpdated.count !== 1) {
            return false;
          }
          const statusUpdated =
            await transaction.courseMonitoringStatus.updateMany({
              where: {
                courseId: incident.courseId,
                state: "ENGINEERING_VERIFICATION_NEEDED",
              },
              data: {
                nextAutomaticAttemptAt: nextAttemptAt,
                revalidationRequestedAt: null,
                revision: { increment: 1 },
              },
            });
          if (statusUpdated.count !== 1) {
            throw new Error(
              "The monitoring state changed while human-review timing was advanced.",
            );
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      continue;
    }
    if (!incident.nextReminderAt || incident.nextReminderAt > now) {
      continue;
    }
    const nextReminderAt = getHumanReviewReminderAt(
      now,
      incident.activeRealSearchCount,
    );
    await prisma.courseSupportIncident.updateMany({
      where: {
        id: incident.id,
        status: "NEEDS_HUMAN",
        revision: incident.revision,
      },
      data: {
        nextReminderAt,
        revision: { increment: 1 },
      },
    });
  }
  return { rechecksQueued };
}

export function inferHumanReviewReason(input: {
  kind: string;
  failureClass: string;
  bookingAccessMode?: string | null;
  automationReason?: string | null;
}): CourseHumanReviewReason {
  if (input.kind === "BLOCKED_TOOLING") {
    return "AUTOMATION_STALLED";
  }
  // A signed access denial takes precedence over the generic reader route.
  if (input.failureClass === "CHALLENGE") return "CAPTCHA_OR_QUEUE";
  if (
    input.kind === "READER_CANDIDATE" ||
    input.failureClass === "READER_PARSER_MISSING"
  ) {
    return "READER_RELOAD_REQUIRED";
  }
  if (
    input.bookingAccessMode === "CAPTCHA_OR_QUEUE" ||
    input.automationReason === "CAPTCHA_OR_QUEUE"
  ) {
    return "CAPTCHA_OR_QUEUE";
  }
  if (
    input.failureClass === "AUTH" ||
    input.bookingAccessMode?.startsWith("ACCOUNT") ||
    input.automationReason === "ACCOUNT_REQUIRED"
  ) {
    return "ACCOUNT_REQUIRED";
  }
  if (input.failureClass === "MISSING_SOURCE") {
    return "SOURCE_UNVERIFIED";
  }
  if (input.failureClass === "NOT_FOUND") {
    return "OFFICIAL_LINK_VERIFICATION_FAILED";
  }
  return "OTHER_TECHNICAL_LIMITATION";
}

async function ensureMonitoringStatus(
  transaction: Prisma.TransactionClient,
  courseId: string,
  now: Date,
) {
  return transaction.courseMonitoringStatus.upsert({
    where: { courseId },
    create: {
      courseId,
      reference: createMonitoringReference(),
      state: "UNKNOWN",
      stateChangedAt: now,
      updatedAt: now,
    },
    update: {},
  });
}

async function queueActiveRealSearchesForCourse(
  transaction: Prisma.TransactionClient,
  courseId: string,
  now: Date,
) {
  return transaction.teeSearch.updateMany({
    where: {
      status: "ACTIVE",
      mode: "OUTDOOR",
      trafficClass: { notIn: [...syntheticWebsiteTrafficClasses] },
      preferences: { some: { courseId } },
    },
    data: {
      nextCheckAt: now,
      recheckRequestedAt: now,
    },
  });
}

async function queueImmediateActiveRealSearchSchedulesForCourse(
  transaction: Prisma.TransactionClient,
  courseId: string,
  now: Date,
  currentDateBoundary: Date,
) {
  return transaction.teeSearch.updateMany({
    where: {
      status: "ACTIVE",
      mode: "OUTDOOR",
      trafficClass: { notIn: [...syntheticWebsiteTrafficClasses] },
      date: { gte: currentDateBoundary },
      preferences: { some: { courseId } },
    },
    data: {
      scheduleVersion: { increment: 1 },
      checkStatus: "QUEUED",
      nextCheckAt: now,
      lastCheckOutcome: null,
      workflowRunId: null,
      checkLeaseToken: null,
      checkLeaseExpiresAt: null,
      recheckRequestedAt: null,
    },
  });
}

async function appendMonitoringEvent(
  transaction: Prisma.TransactionClient,
  input: {
    courseId: string;
    incidentId?: string | null;
    eventType:
      | "CHECK_SUCCEEDED"
      | "CHECK_FAILED"
      | "AUTOMATION_ATTEMPTED"
      | "STATE_CHANGED"
      | "HUMAN_REVIEW_REQUESTED"
      | "REVALIDATION_REQUESTED"
      | "RECOVERED";
    source: CourseMonitoringEventSource;
    fromState?: CourseMonitoringState | null;
    toState?: CourseMonitoringState | null;
    outcome?: ProbeOutcome;
    failureFingerprint?: string | null;
    readPath?: string | null;
    message?: string | null;
    evidenceUrl?: string | null;
    runtimeVersion?: string | null;
    deploymentSha?: string | null;
    idempotencyKey?: string | null;
    occurredAt: Date;
    audit?: Prisma.InputJsonObject;
  },
) {
  const audit = await attachParkedCampaignToMonitoringAudit(transaction, input);
  return transaction.courseMonitoringEvent.create({
    data: {
      courseId: input.courseId,
      incidentId: input.incidentId,
      eventType: input.eventType,
      source: input.source,
      fromState: input.fromState,
      toState: input.toState,
      outcome: input.outcome,
      failureFingerprint: input.failureFingerprint,
      readPath: input.readPath,
      message: input.message,
      evidenceUrl: input.evidenceUrl,
      runtimeVersion: normalizeRuntimeVersion(input.runtimeVersion),
      deploymentSha: normalizeDeploymentSha(input.deploymentSha),
      idempotencyKey: input.idempotencyKey,
      occurredAt: input.occurredAt,
      audit,
    },
  });
}

async function attachParkedCampaignToMonitoringAudit(
  transaction: Prisma.TransactionClient,
  input: {
    incidentId?: string | null;
    occurredAt: Date;
    audit?: Prisma.InputJsonObject;
  },
) {
  const audit = input.audit;
  const rawCycle = asMonitoringJsonRecord(audit).cycle;
  if (
    !input.incidentId ||
    !Number.isInteger(rawCycle) ||
    Number(rawCycle) < 1
  ) {
    return audit;
  }
  const cycle = Number(rawCycle);
  const campaignEvent = await transaction.courseMonitoringEvent.findFirst({
    where: {
      incidentId: input.incidentId,
      eventType: "REVALIDATION_REQUESTED",
      source: "COURSE_SUPPORT_RESPONDER",
      occurredAt: { lte: input.occurredAt },
      AND: [{ audit: { path: ["cycle"], equals: cycle } }],
      OR: [
        { audit: { path: ["action"], equals: "parked_cohort_admission" } },
        {
          audit: {
            path: ["action"],
            equals: "parked_cohort_started_local_reader_continuation",
          },
        },
        {
          audit: {
            path: ["action"],
            equals: "parked_cohort_post_marker_incomplete_playbook_recovery",
          },
        },
        {
          audit: {
            path: ["action"],
            equals: "parked_cohort_descendant_incomplete_playbook_recovery",
          },
        },
        {
          audit: {
            path: ["action"],
            equals:
              "parked_cohort_failure_refinement_incomplete_playbook_recovery",
          },
        },
        {
          audit: {
            path: ["action"],
            equals: "parked_cohort_requestless_stale_ownership_recovery",
          },
        },
        {
          audit: {
            path: ["action"],
            equals:
              "parked_cohort_same_identity_material_change_incomplete_playbook_recovery",
          },
        },
      ],
    },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    select: { audit: true, occurredAt: true },
  });
  const admissionAudit = asMonitoringJsonRecord(campaignEvent?.audit);
  if (
    admissionAudit.action === "parked_cohort_started_local_reader_continuation"
  ) {
    if (
      !campaignEvent ||
      typeof admissionAudit.campaignRunId !== "string" ||
      typeof admissionAudit.campaignMembershipDigest !== "string" ||
      !isParkedCourseStartedLocalReaderContinuationReceipt({
        event: {
          ...campaignEvent,
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
        },
        cycle,
        campaignRunId: admissionAudit.campaignRunId,
        campaignMembershipDigest: admissionAudit.campaignMembershipDigest,
      })
    ) {
      return audit;
    }
    return {
      ...(audit ?? {}),
      campaign: {
        kind: "PARKED_COHORT",
        runId: admissionAudit.campaignRunId,
        membershipDigest: admissionAudit.campaignMembershipDigest,
        cycle,
      },
      customerDataIncluded: false,
    } satisfies Prisma.InputJsonObject;
  }
  const descendantRecovery =
    admissionAudit.action ===
    "parked_cohort_descendant_incomplete_playbook_recovery";
  const failureRefinementIncompleteRecovery =
    admissionAudit.action ===
    "parked_cohort_failure_refinement_incomplete_playbook_recovery";
  const postMarkerIncompleteRecovery =
    admissionAudit.action ===
    "parked_cohort_post_marker_incomplete_playbook_recovery";
  const requestlessStaleOwnershipRecovery =
    admissionAudit.action ===
    "parked_cohort_requestless_stale_ownership_recovery";
  const sameIdentityMaterialChangeIncompleteRecovery =
    admissionAudit.action ===
    "parked_cohort_same_identity_material_change_incomplete_playbook_recovery";
  const descendantProgressedShape =
    Number.isInteger(admissionAudit.playbookCompletedStageCount) &&
    Number(admissionAudit.playbookCompletedStageCount) > 0 &&
    typeof admissionAudit.playbookNextStage === "string" &&
    admissionAudit.playbookNextStage.trim().length > 0 &&
    (admissionAudit.startedRequestCount === null ||
      (Number.isInteger(admissionAudit.startedRequestCount) &&
        Number(admissionAudit.startedRequestCount) >= 1));
  const descendantZeroProgressShape =
    admissionAudit.playbookCompletedStageCount === 0 &&
    admissionAudit.playbookNextStage === "OFFICIAL_IDENTITY" &&
    admissionAudit.requestCount === 0 &&
    admissionAudit.startedRequestCount === 0 &&
    admissionAudit.zeroProgressOrchestrationOnly === true &&
    admissionAudit.releaseEvidenceAbsent === true &&
    admissionAudit.executionEvidenceAbsent === true;
  if (
    (admissionAudit.action !== "parked_cohort_admission" &&
      admissionAudit.action !==
        "parked_cohort_post_marker_incomplete_playbook_recovery" &&
      admissionAudit.action !==
        "parked_cohort_descendant_incomplete_playbook_recovery" &&
      admissionAudit.action !==
        "parked_cohort_failure_refinement_incomplete_playbook_recovery" &&
      admissionAudit.action !==
        "parked_cohort_requestless_stale_ownership_recovery" &&
      admissionAudit.action !==
        "parked_cohort_same_identity_material_change_incomplete_playbook_recovery") ||
    admissionAudit.cycle !== cycle ||
    typeof admissionAudit.campaignRunId !== "string" ||
    !admissionAudit.campaignRunId.trim() ||
    typeof admissionAudit.campaignMembershipDigest !== "string" ||
    !/^[a-f0-9]{64}$/u.test(admissionAudit.campaignMembershipDigest) ||
    (failureRefinementIncompleteRecovery &&
      (admissionAudit.admissionMode !==
        "FAILURE_REFINEMENT_INCOMPLETE_PLAYBOOK_RECOVERY" ||
        typeof admissionAudit.failureRefinementLineageDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(
          admissionAudit.failureRefinementLineageDigest,
        ) ||
        !Number.isInteger(admissionAudit.failureRefinementEventCount) ||
        Number(admissionAudit.failureRefinementEventCount) < 1 ||
        typeof admissionAudit.sameCycleRecoveryHistoryDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(
          admissionAudit.sameCycleRecoveryHistoryDigest,
        ) ||
        !Number.isInteger(admissionAudit.startedRequestCount) ||
        Number(admissionAudit.startedRequestCount) < 1 ||
        !Number.isInteger(admissionAudit.batchCount) ||
        Number(admissionAudit.batchCount) < 1 ||
        !Number.isInteger(admissionAudit.playbookCompletedStageCount) ||
        Number(admissionAudit.playbookCompletedStageCount) < 1 ||
        typeof admissionAudit.playbookNextStage !== "string" ||
        !admissionAudit.playbookNextStage.trim() ||
        typeof admissionAudit.providerSnapshotFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.providerSnapshotFingerprint) ||
        typeof admissionAudit.attemptLedgerFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.attemptLedgerFingerprint) ||
        admissionAudit.customerDataIncluded !== false ||
        admissionAudit.preservesOperatorEvidence !== true ||
        asMonitoringJsonRecord(admissionAudit.campaign).kind !==
          "PARKED_COHORT" ||
        asMonitoringJsonRecord(admissionAudit.campaign).runId !==
          admissionAudit.campaignRunId ||
        asMonitoringJsonRecord(admissionAudit.campaign).membershipDigest !==
          admissionAudit.campaignMembershipDigest ||
        asMonitoringJsonRecord(admissionAudit.campaign).cycle !== cycle ||
        admissionAudit.sameCycleRecovery !== true ||
        admissionAudit.oneShot !== true ||
        admissionAudit.preservesAttemptLedger !== true ||
        admissionAudit.preservesAttemptCounts !== true ||
        admissionAudit.preservesAttemptTimestamps !== true ||
        admissionAudit.preservesImmutableCampaignAudit !== true)) ||
    (postMarkerIncompleteRecovery &&
      (admissionAudit.admissionMode !==
        "POST_MARKER_INCOMPLETE_PLAYBOOK_RECOVERY" ||
        typeof admissionAudit.sameCycleRecoveryHistoryDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(
          admissionAudit.sameCycleRecoveryHistoryDigest,
        ) ||
        typeof admissionAudit.priorRecoveryMarkerDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.priorRecoveryMarkerDigest) ||
        typeof admissionAudit.recoveryRuntimeVersion !== "string" ||
        !/^[a-f0-9]{40}$/u.test(admissionAudit.recoveryRuntimeVersion) ||
        typeof admissionAudit.priorRecoveryRuntimeVersion !== "string" ||
        !/^[a-f0-9]{40}$/u.test(admissionAudit.priorRecoveryRuntimeVersion) ||
        admissionAudit.recoveryRuntimeVersion ===
          admissionAudit.priorRecoveryRuntimeVersion ||
        !Array.isArray(admissionAudit.failedRuntimeVersions) ||
        admissionAudit.failedRuntimeVersions.length !== 1 ||
        admissionAudit.failedRuntimeVersions[0] !==
          admissionAudit.priorRecoveryRuntimeVersion ||
        typeof admissionAudit.postMarkerHistoryDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.postMarkerHistoryDigest) ||
        admissionAudit.postMarkerBatchCount !== 1 ||
        admissionAudit.postMarkerRequestCount !== 0 ||
        !Number.isInteger(admissionAudit.startedRequestCount) ||
        Number(admissionAudit.startedRequestCount) < 1 ||
        !Number.isInteger(admissionAudit.batchCount) ||
        Number(admissionAudit.batchCount) < 1 ||
        !isParkedCourseCampaignPostMarkerRecoveryStageShape({
          completedStageCount: Number(
            admissionAudit.playbookCompletedStageCount,
          ),
          nextStage:
            typeof admissionAudit.playbookNextStage === "string"
              ? admissionAudit.playbookNextStage
              : null,
        }) ||
        typeof admissionAudit.supersededEndpointId !== "string" ||
        !admissionAudit.supersededEndpointId.trim() ||
        typeof admissionAudit.supersededEndpointAt !== "string" ||
        !Number.isFinite(
          new Date(admissionAudit.supersededEndpointAt).getTime(),
        ) ||
        !campaignEvent ||
        new Date(admissionAudit.supersededEndpointAt).getTime() >=
          campaignEvent.occurredAt.getTime() ||
        typeof admissionAudit.providerSnapshotFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.providerSnapshotFingerprint) ||
        typeof admissionAudit.attemptLedgerFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.attemptLedgerFingerprint) ||
        admissionAudit.customerDataIncluded !== false ||
        admissionAudit.preservesOperatorEvidence !== true ||
        asMonitoringJsonRecord(admissionAudit.campaign).kind !==
          "PARKED_COHORT" ||
        asMonitoringJsonRecord(admissionAudit.campaign).runId !==
          admissionAudit.campaignRunId ||
        asMonitoringJsonRecord(admissionAudit.campaign).membershipDigest !==
          admissionAudit.campaignMembershipDigest ||
        asMonitoringJsonRecord(admissionAudit.campaign).cycle !== cycle ||
        admissionAudit.sameCycleRecovery !== true ||
        admissionAudit.oneShot !== true ||
        admissionAudit.preservesAttemptLedger !== true ||
        admissionAudit.preservesAttemptCounts !== true ||
        admissionAudit.preservesAttemptTimestamps !== true ||
        admissionAudit.preservesImmutableCampaignAudit !== true)) ||
    (descendantRecovery &&
      (admissionAudit.admissionMode !==
        "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY" ||
        typeof admissionAudit.descendantLineageDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.descendantLineageDigest) ||
        !Number.isInteger(admissionAudit.descendantHandoffCount) ||
        Number(admissionAudit.descendantHandoffCount) < 1 ||
        Number(admissionAudit.descendantHandoffCount) >
          PARKED_COURSE_CAMPAIGN_MAX_DESCENDANT_HANDOFFS ||
        typeof admissionAudit.sameCycleRecoveryHistoryDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(
          admissionAudit.sameCycleRecoveryHistoryDigest,
        ) ||
        !Number.isInteger(admissionAudit.batchCount) ||
        Number(admissionAudit.batchCount) < 1 ||
        (!descendantProgressedShape && !descendantZeroProgressShape) ||
        typeof admissionAudit.providerSnapshotFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.providerSnapshotFingerprint) ||
        typeof admissionAudit.attemptLedgerFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.attemptLedgerFingerprint) ||
        admissionAudit.customerDataIncluded !== false ||
        admissionAudit.preservesOperatorEvidence !== true ||
        asMonitoringJsonRecord(admissionAudit.campaign).kind !==
          "PARKED_COHORT" ||
        asMonitoringJsonRecord(admissionAudit.campaign).runId !==
          admissionAudit.campaignRunId ||
        asMonitoringJsonRecord(admissionAudit.campaign).membershipDigest !==
          admissionAudit.campaignMembershipDigest ||
        asMonitoringJsonRecord(admissionAudit.campaign).cycle !== cycle ||
        admissionAudit.sameCycleRecovery !== true ||
        admissionAudit.oneShot !== true ||
        admissionAudit.preservesAttemptLedger !== true ||
        admissionAudit.preservesAttemptCounts !== true ||
        admissionAudit.preservesAttemptTimestamps !== true ||
        admissionAudit.preservesImmutableCampaignAudit !== true)) ||
    (requestlessStaleOwnershipRecovery &&
      (admissionAudit.admissionMode !==
        "PARKED_COHORT_REQUESTLESS_STALE_OWNERSHIP_RECOVERY" ||
        typeof admissionAudit.sameCycleRecoveryHistoryDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(
          admissionAudit.sameCycleRecoveryHistoryDigest,
        ) ||
        typeof admissionAudit.abandonedBaseRuntime !== "string" ||
        !admissionAudit.abandonedBaseRuntime.trim() ||
        typeof admissionAudit.recoveryRuntimeVersion !== "string" ||
        !admissionAudit.recoveryRuntimeVersion.trim() ||
        admissionAudit.abandonedBaseRuntime ===
          admissionAudit.recoveryRuntimeVersion ||
        admissionAudit.requestCount !== 0 ||
        admissionAudit.releaseEvidenceAbsent !== true ||
        admissionAudit.executionEvidenceAbsent !== true ||
        admissionAudit.sameCycleRecovery !== true ||
        admissionAudit.oneShot !== true ||
        admissionAudit.preservesAttemptLedger !== true ||
        admissionAudit.preservesAttemptCounts !== true ||
        admissionAudit.preservesAttemptTimestamps !== true ||
        admissionAudit.preservesImmutableCampaignAudit !== true)) ||
    (sameIdentityMaterialChangeIncompleteRecovery &&
      (admissionAudit.admissionMode !==
        "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY" ||
        typeof admissionAudit.sameCycleRecoveryHistoryDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(
          admissionAudit.sameCycleRecoveryHistoryDigest,
        ) ||
        typeof admissionAudit.materialChangeLineageDigest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.materialChangeLineageDigest) ||
        !Number.isInteger(admissionAudit.startedRequestCount) ||
        Number(admissionAudit.startedRequestCount) < 1 ||
        !Number.isInteger(admissionAudit.batchCount) ||
        Number(admissionAudit.batchCount) < 1 ||
        !Number.isInteger(admissionAudit.playbookCompletedStageCount) ||
        Number(admissionAudit.playbookCompletedStageCount) < 1 ||
        typeof admissionAudit.playbookNextStage !== "string" ||
        !admissionAudit.playbookNextStage.trim() ||
        typeof admissionAudit.supersededEndpointId !== "string" ||
        !admissionAudit.supersededEndpointId.trim() ||
        typeof admissionAudit.supersededEndpointAt !== "string" ||
        !Number.isFinite(
          new Date(admissionAudit.supersededEndpointAt).getTime(),
        ) ||
        !campaignEvent ||
        new Date(admissionAudit.supersededEndpointAt).getTime() >=
          campaignEvent.occurredAt.getTime() ||
        typeof admissionAudit.providerSnapshotFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.providerSnapshotFingerprint) ||
        typeof admissionAudit.attemptLedgerFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/u.test(admissionAudit.attemptLedgerFingerprint) ||
        admissionAudit.customerDataIncluded !== false ||
        admissionAudit.preservesOperatorEvidence !== true ||
        asMonitoringJsonRecord(admissionAudit.campaign).kind !==
          "PARKED_COHORT" ||
        asMonitoringJsonRecord(admissionAudit.campaign).runId !==
          admissionAudit.campaignRunId ||
        asMonitoringJsonRecord(admissionAudit.campaign).membershipDigest !==
          admissionAudit.campaignMembershipDigest ||
        asMonitoringJsonRecord(admissionAudit.campaign).cycle !== cycle ||
        admissionAudit.sameCycleRecovery !== true ||
        admissionAudit.oneShot !== true ||
        admissionAudit.preservesAttemptLedger !== true ||
        admissionAudit.preservesAttemptCounts !== true ||
        admissionAudit.preservesAttemptTimestamps !== true ||
        admissionAudit.preservesImmutableCampaignAudit !== true))
  ) {
    return audit;
  }
  return {
    ...(audit ?? {}),
    campaign: {
      kind: "PARKED_COHORT",
      runId: admissionAudit.campaignRunId,
      membershipDigest: admissionAudit.campaignMembershipDigest,
      cycle,
    },
    customerDataIncluded: false,
  } satisfies Prisma.InputJsonObject;
}

export type ParkedCourseResponderCampaignReopenInput = {
  courseId: string;
  incidentId: string;
  expectedCycle: number;
  expectedRevision: number;
  expectedMonitoringRevision: number;
  capturedRevision: number;
  capturedMonitoringRevision: number;
  expectedKind: CourseSupportIncidentKind;
  expectedFailureClass: CourseSupportFailureClass;
  expectedLatestProbeAt: string | null;
  expectedLatestDiscoveryAt: string | null;
  expectedLatestProbeId?: string | null;
  expectedLatestDiscoveryId?: string | null;
  expectedProviderFamilyKey: string;
  expectedFailureFingerprint: string;
  expectedMonitoringFailureFingerprint: string | null;
  expectedProviderSnapshotFingerprint: string;
  expectedAttemptLedgerFingerprint: string;
  expectedPlaybookConclusion: string;
  campaignRunId: string;
  campaignMembershipDigest: string;
  admissionMode?:
    | "FRESH_CYCLE"
    | "ZERO_EXECUTION_RECOVERY"
    | "INCOMPLETE_PLAYBOOK_RECOVERY"
    | "FAILURE_REFINEMENT_INCOMPLETE_PLAYBOOK_RECOVERY"
    | "EXACT_RUNTIME_SOURCE_CYCLE_RECOVERY"
    | "POST_MARKER_INCOMPLETE_PLAYBOOK_RECOVERY"
    | "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY"
    | "PARKED_COHORT_REQUESTLESS_STALE_OWNERSHIP_RECOVERY"
    | "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY"
    | "STARTED_LOCAL_READER_CONTINUATION"
    | "UNFINISHED_STAGE_CONTINUATION"
    | "CURRENT_CYCLE_ORCHESTRATION_RECOVERY";
  capturedCycle?: number;
  capturedKind?: string;
  capturedProviderFamilyKey?: string;
  campaignCapturedAt?: string;
  expectedZeroExecutionHistoryDigest?: string | null;
  expectedSameCycleRecoveryHistoryDigest?: string | null;
  expectedPlaybookNextStage?: string | null;
  expectedPlaybookCompletedStageCount?: number;
  currentRuntimeVersion?: string;
  now?: Date;
};

// Evidence rows are retained append-only. Lock and compare them without using a
// no-op write, which would violate that contract even when the value is equal.
async function lockExactCourseProbeEvidence(
  transaction: Prisma.TransactionClient,
  expected: { id: string; courseId: string; observedAt: Date },
) {
  const rows = await transaction.$queryRaw<
    Array<{ id: string; courseId: string; observedAt: Date }>
  >(Prisma.sql`
    WITH "expected" AS (SELECT ${expected.id}::text AS "id")
    SELECT "CourseProbe"."id", "courseId", "observedAt"
    FROM "CourseProbe", "expected"
    WHERE "courseId" = ${expected.courseId}
      AND "observedAt" = ${expected.observedAt}
    ORDER BY "CourseProbe"."id"
    FOR UPDATE OF "CourseProbe"
  `);
  const [row] = rows;
  return (
    rows.length === 1 &&
    row.id === expected.id &&
    row.courseId === expected.courseId &&
    row.observedAt instanceof Date &&
    row.observedAt.getTime() === expected.observedAt.getTime()
  );
}

async function lockExactCourseAutomationDiscoveryEvidence(
  transaction: Prisma.TransactionClient,
  expected: { id: string; courseId: string; createdAt: Date },
) {
  const rows = await transaction.$queryRaw<
    Array<{ id: string; courseId: string; createdAt: Date }>
  >(Prisma.sql`
    WITH "expected" AS (SELECT ${expected.id}::text AS "id")
    SELECT "CourseAutomationDiscovery"."id", "courseId", "createdAt"
    FROM "CourseAutomationDiscovery", "expected"
    WHERE "courseId" = ${expected.courseId}
      AND "createdAt" >= ${expected.createdAt}
    ORDER BY "CourseAutomationDiscovery"."id"
    FOR UPDATE OF "CourseAutomationDiscovery"
  `);
  const [row] = rows;
  return (
    rows.length === 1 &&
    row.id === expected.id &&
    row.courseId === expected.courseId &&
    row.createdAt instanceof Date &&
    row.createdAt.getTime() === expected.createdAt.getTime()
  );
}

type ExactParkedCourseCampaignHistoryRowIds = {
  batchIds: readonly string[];
  ownerAutomationRunIds: readonly string[];
  batchIncidentIds: readonly string[];
  verificationRequestIds: readonly string[];
};

function lockedIdsMatchExpected(
  rows: readonly { id: string }[],
  expectedIds: readonly string[],
) {
  const remaining = new Set(expectedIds);
  if (rows.length !== remaining.size) return false;
  for (const row of rows) {
    if (!remaining.delete(row.id)) return false;
  }
  return remaining.size === 0;
}

async function lockExactParkedCourseCampaignHistoryRows(
  transaction: Prisma.TransactionClient,
  input: ExactParkedCourseCampaignHistoryRowIds,
) {
  const batchIds = [...new Set(input.batchIds)].sort((left, right) =>
    left.localeCompare(right),
  );
  const ownerAutomationRunIds = [...new Set(input.ownerAutomationRunIds)].sort(
    (left, right) => left.localeCompare(right),
  );
  const batchIncidentIds = [...new Set(input.batchIncidentIds)].sort(
    (left, right) => left.localeCompare(right),
  );
  const verificationRequestIds = [
    ...new Set(input.verificationRequestIds),
  ].sort((left, right) => left.localeCompare(right));

  // The caller has already loaded and validated the exact history inside a
  // Serializable transaction. Lock each static table as one deterministic
  // set: a post-snapshot row change raises a serialization failure, while a
  // missing row fails the cardinality fence without one CAS round trip per
  // historical batch/request.
  const lockedBatches =
    batchIds.length === 0
      ? []
      : await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "CourseSupportBatch"
          WHERE "id" IN (${Prisma.join(batchIds)})
          ORDER BY "id"
          FOR UPDATE
        `);
  if (!lockedIdsMatchExpected(lockedBatches, batchIds)) return false;

  const lockedOwnerRuns =
    ownerAutomationRunIds.length === 0
      ? []
      : await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "AutomationRun"
          WHERE "id" IN (${Prisma.join(ownerAutomationRunIds)})
          ORDER BY "id"
          FOR UPDATE
        `);
  if (!lockedIdsMatchExpected(lockedOwnerRuns, ownerAutomationRunIds)) {
    return false;
  }

  const lockedBatchIncidents =
    batchIncidentIds.length === 0
      ? []
      : await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "CourseSupportBatchIncident"
          WHERE "id" IN (${Prisma.join(batchIncidentIds)})
          ORDER BY "id"
          FOR UPDATE
        `);
  if (!lockedIdsMatchExpected(lockedBatchIncidents, batchIncidentIds)) {
    return false;
  }

  const lockedVerificationRequests =
    verificationRequestIds.length === 0
      ? []
      : await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "CourseSupportVerificationRequest"
          WHERE "id" IN (${Prisma.join(verificationRequestIds)})
          ORDER BY "id"
          FOR UPDATE
        `);
  return lockedIdsMatchExpected(
    lockedVerificationRequests,
    verificationRequestIds,
  );
}

export async function reopenParkedCourseForResponderCampaign(
  input: ParkedCourseResponderCampaignReopenInput,
) {
  return runSerializedCourseMonitoringWrite(
    input.courseId,
    (transaction) =>
      reopenParkedCourseForResponderCampaignInTransaction(transaction, input),
    input.admissionMode ===
      "PARKED_COHORT_REQUESTLESS_STALE_OWNERSHIP_RECOVERY" ||
      input.admissionMode === "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY" ||
      input.admissionMode ===
        "FAILURE_REFINEMENT_INCOMPLETE_PLAYBOOK_RECOVERY" ||
      input.admissionMode === "EXACT_RUNTIME_SOURCE_CYCLE_RECOVERY" ||
      input.admissionMode ===
        "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY" ||
      input.admissionMode === "POST_MARKER_INCOMPLETE_PLAYBOOK_RECOVERY" ||
      input.admissionMode === "STARTED_LOCAL_READER_CONTINUATION" ||
      input.admissionMode === "UNFINISHED_STAGE_CONTINUATION"
      ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      : undefined,
  );
}

export async function reopenParkedCourseForResponderCampaignInTransaction(
  transaction: Prisma.TransactionClient,
  input: ParkedCourseResponderCampaignReopenInput,
) {
  const now = input.now ?? new Date();
  const startedLocalReaderContinuationRequested =
    input.admissionMode === "STARTED_LOCAL_READER_CONTINUATION";
  const stageContinuationRequested = input.admissionMode === "UNFINISHED_STAGE_CONTINUATION";
  const sameIdentityMaterialChangeIncompleteRecoveryRequested =
    input.admissionMode ===
    "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY";
  const failureRefinementIncompletePlaybookRecoveryRequested =
    input.admissionMode === "FAILURE_REFINEMENT_INCOMPLETE_PLAYBOOK_RECOVERY";
  const exactRuntimeSourceCycleRecoveryRequested =
    input.admissionMode === "EXACT_RUNTIME_SOURCE_CYCLE_RECOVERY";
  const postMarkerIncompletePlaybookRecoveryRequested =
    input.admissionMode === "POST_MARKER_INCOMPLETE_PLAYBOOK_RECOVERY";
  const exactEvidenceRecoveryRequested =
    stageContinuationRequested ||
    input.admissionMode === "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY" ||
    exactRuntimeSourceCycleRecoveryRequested ||
    failureRefinementIncompletePlaybookRecoveryRequested ||
    sameIdentityMaterialChangeIncompleteRecoveryRequested ||
    postMarkerIncompletePlaybookRecoveryRequested ||
    startedLocalReaderContinuationRequested;
  const campaignCapturedAt = input.campaignCapturedAt
    ? new Date(input.campaignCapturedAt)
    : null;
  const completeCampaignHistorySince =
    exactEvidenceRecoveryRequested &&
    campaignCapturedAt &&
    Number.isFinite(campaignCapturedAt.getTime())
      ? campaignCapturedAt
      : null;
  return (async () => {
    const incident = await transaction.courseSupportIncident.findUnique({
      where: { id: input.incidentId },
      select: {
        id: true,
        courseId: true,
        cycle: true,
        revision: true,
        status: true,
        kind: true,
        providerFamilyKey: true,
        failureClass: true,
        failureFingerprint: true,
        attemptLedger: true,
        humanReviewReason: true,
        activeRealSearchCount: true,
        activeBatchId: true,
        nextAttemptAt: true,
        escalatedAt: true,
        resolution: true,
        resolvedAt: true,
        resolutionMessage: true,
        resolutionNotifiedAt: true,
        decisionActorId: true,
        decisionAt: true,
        decisionNote: true,
        decisionEvidenceUrl: true,
        decisionIdempotencyKey: true,
        monitoringEvents: {
          ...(completeCampaignHistorySince
            ? {
                where: {
                  occurredAt: { gte: completeCampaignHistorySince },
                },
              }
            : { take: 50 }),
          orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
          select: {
            id: true,
            incidentId: true,
            eventType: true,
            source: true,
            failureFingerprint: true,
            readPath: true,
            occurredAt: true,
            audit: true,
          },
        },
        batchIncidents: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 20,
          select: {
            id: true,
            batchId: true,
            incidentId: true,
            courseId: true,
            cycle: true,
            result: true,
            preProbeId: true,
            postProbeId: true,
            proofSnapshot: true,
            verifiedIncidentUpdatedAt: true,
            verifiedAt: true,
            createdAt: true,
            updatedAt: true,
            batch: {
              select: {
                id: true,
                status: true,
                revision: true,
                ownerAutomationRunId: true,
                baseSha: true,
                releaseSha: true,
                deployedAt: true,
                createdAt: true,
                updatedAt: true,
                recheckDispatchKey: true,
                recheckDispatchStartedAt: true,
                recheckDispatchedAt: true,
                completedAt: true,
                summary: true,
                ownerAutomationRun: {
                  select: {
                    id: true,
                    promptVersion: true,
                    kind: true,
                    status: true,
                    runtimeVersion: true,
                    completedAt: true,
                    outcome: true,
                    notes: true,
                  },
                },
              },
            },
            verificationRequests: {
              select: {
                id: true,
                courseId: true,
                releaseSha: true,
                providerSnapshotFingerprint: true,
                providerSnapshotAt: true,
                discoveryAttemptedAt: true,
                discoveryVerifiedAt: true,
                createdAt: true,
                updatedAt: true,
                status: true,
                revision: true,
                attemptCount: true,
                workflowRunId: true,
                startedAt: true,
                outcome: true,
                failureClass: true,
                evidence: true,
                lastError: true,
              },
            },
          },
        },
        course: {
          select: {
            name: true,
            updatedAt: true,
            timeZone: true,
            isPublic: true,
            website: true,
            detectedBookingUrl: true,
            detectedPlatform: true,
            providerFamilyKey: true,
            bookingMethod: true,
            bookingWindowDaysAhead: true,
            bookingReleaseTimeLocal: true,
            bookingWindowSource: true,
            bookingWindowConfidence: true,
            bookingWindowEvidenceUrl: true,
            automationEligibility: true,
            automationReason: true,
            monitoringMode: true,
            bookingAccessMode: true,
            intelligenceVerifiedAt: true,
            intelligenceReviewAt: true,
            intelligenceConfidence: true,
            bookingMetadata: true,
            layoutHoleCounts: true,
            layoutHolesVerifiedAt: true,
            probes: {
              where: { teeSearch: { mode: "OUTDOOR" } },
              orderBy: [{ observedAt: "desc" }, { id: "desc" }],
              take: 2,
              select: { id: true, courseId: true, observedAt: true },
            },
            automationDiscoveries: {
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              take: 2,
              select: { id: true, courseId: true, createdAt: true },
            },
            preferences: {
              where: {
                teeSearch: {
                  status: "ACTIVE",
                  mode: "OUTDOOR",
                  ...(startedLocalReaderContinuationRequested
                    ? {}
                    : {
                        trafficClass: {
                          notIn: [...syntheticWebsiteTrafficClasses],
                        },
                      }),
                },
              },
              take: 1,
              select: { id: true },
            },
            monitoringStatus: {
              select: {
                state: true,
                revision: true,
                failureFingerprint: true,
                nextAutomaticAttemptAt: true,
                revalidationRequestedAt: true,
              },
            },
          },
        },
      },
    });
    const exactCurrentCycleBatchIncidents =
      exactEvidenceRecoveryRequested && incident
        ? await transaction.courseSupportBatchIncident.findMany({
            where: { incidentId: incident.id, cycle: incident.cycle },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 21,
            select: {
              id: true,
              batchId: true,
              incidentId: true,
              courseId: true,
              cycle: true,
              result: true,
              preProbeId: true,
              postProbeId: true,
              proofSnapshot: true,
              verifiedIncidentUpdatedAt: true,
              verifiedAt: true,
              createdAt: true,
              updatedAt: true,
              batch: {
                select: {
                  id: true,
                  status: true,
                  revision: true,
                  ownerAutomationRunId: true,
                  ...(startedLocalReaderContinuationRequested || stageContinuationRequested
                    ? { _count: { select: { incidents: true } } }
                    : {}),
                  baseSha: true,
                  releaseSha: true,
                  deployedAt: true,
                  createdAt: true,
                  updatedAt: true,
                  recheckDispatchKey: true,
                  recheckDispatchStartedAt: true,
                  recheckDispatchedAt: true,
                  completedAt: true,
                  summary: true,
                  ownerAutomationRun: {
                    select: {
                      id: true,
                      promptVersion: true,
                      kind: true,
                      status: true,
                      runtimeVersion: true,
                      completedAt: true,
                      outcome: true,
                      notes: true,
                    },
                  },
                },
              },
              verificationRequests: {
                select: {
                  id: true,
                  courseId: true,
                  releaseSha: true,
                  targetDateLocal: true,
                  players: true,
                  providerSnapshotFingerprint: true,
                  providerSnapshotAt: true,
                  discoveryAttemptedAt: true,
                  discoveryVerifiedAt: true,
                  createdAt: true,
                  updatedAt: true,
                  status: true,
                  revision: true,
                  attemptCount: true,
                  workflowRunId: true,
                  startedAt: true,
                  outcome: true,
                  failureClass: true,
                  evidence: true,
                  lastError: true,
                },
              },
            },
          })
        : null;
    const status = incident?.course.monitoringStatus;
    const activeRealSearchCount = incident
      ? Math.max(
          incident.activeRealSearchCount,
          incident.course.preferences.length,
        )
      : 0;
    const zeroExecutionRecoveryRequested =
      input.admissionMode === "ZERO_EXECUTION_RECOVERY";
    const incompletePlaybookRecoveryRequested =
      input.admissionMode === "INCOMPLETE_PLAYBOOK_RECOVERY";
    const descendantIncompletePlaybookRecoveryRequested =
      input.admissionMode === "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY";
    const requestlessStaleOwnershipRecoveryRequested =
      input.admissionMode ===
      "PARKED_COHORT_REQUESTLESS_STALE_OWNERSHIP_RECOVERY";
    const currentCycleOrchestrationRecoveryRequested =
      input.admissionMode === "CURRENT_CYCLE_ORCHESTRATION_RECOVERY";
    const sameCycleRecoveryRequested =
      stageContinuationRequested ||
      incompletePlaybookRecoveryRequested ||
      postMarkerIncompletePlaybookRecoveryRequested ||
      descendantIncompletePlaybookRecoveryRequested ||
      failureRefinementIncompletePlaybookRecoveryRequested ||
      requestlessStaleOwnershipRecoveryRequested ||
      sameIdentityMaterialChangeIncompleteRecoveryRequested ||
      currentCycleOrchestrationRecoveryRequested ||
      startedLocalReaderContinuationRequested;
    const originalAdmission =
      zeroExecutionRecoveryRequested || incompletePlaybookRecoveryRequested
        ? incident?.monitoringEvents.find((event) => {
            const audit = asMonitoringJsonRecord(event.audit);
            return (
              event.eventType === "REVALIDATION_REQUESTED" &&
              audit.action === "parked_cohort_admission" &&
              audit.campaignRunId === input.campaignRunId &&
              audit.campaignMembershipDigest ===
                input.campaignMembershipDigest &&
              audit.priorCycle === input.capturedCycle &&
              audit.cycle === incident.cycle
            );
          })
        : null;
    const automationStalledEndpoint =
      zeroExecutionRecoveryRequested ||
      sameCycleRecoveryRequested ||
      exactRuntimeSourceCycleRecoveryRequested
        ? incident?.monitoringEvents.find((event) => {
            const audit = asMonitoringJsonRecord(event.audit);
            const campaign = asMonitoringJsonRecord(audit.campaign);
            return (
              event.eventType === "HUMAN_REVIEW_REQUESTED" &&
              event.failureFingerprint !== null &&
              courseSupportFailureFingerprintsMatch(
                event.failureFingerprint,
                incident.failureFingerprint,
              ) &&
              audit.cycle === incident.cycle &&
              audit.automationStalled === true &&
              audit.parkedUntilMaterialChange === true &&
              audit.customerState === "NEEDS_HUMAN_REVIEW" &&
              (audit.playbookExhausted === false ||
                (startedLocalReaderContinuationRequested &&
                  audit.playbookExhausted === undefined &&
                  event.source === "COURSE_SUPPORT_RESPONDER") ||
                (exactRuntimeSourceCycleRecoveryRequested &&
                  audit.playbookExhausted === true)) &&
              (!sameCycleRecoveryRequested ||
                (event.source !== "OPERATOR_CLI" &&
                  event.source !== "OPERATOR_DASHBOARD")) &&
              (sameCycleRecoveryRequested ||
                audit.endpointStalled === true ||
                audit.operationalRetryBudgetExhausted === true ||
                (event.source === "RECOVERY_CRON" &&
                  campaign.runId === input.campaignRunId &&
                  campaign.membershipDigest ===
                    input.campaignMembershipDigest &&
                  campaign.cycle === incident.cycle))
            );
          })
        : null;
    const zeroExecutionRecoveryAlreadyRecorded = Boolean(
      zeroExecutionRecoveryRequested &&
      incident?.monitoringEvents.some((event) => {
        const audit = asMonitoringJsonRecord(event.audit);
        return (
          event.eventType === "REVALIDATION_REQUESTED" &&
          audit.action === "parked_cohort_zero_execution_recovery" &&
          audit.campaignRunId === input.campaignRunId &&
          audit.cycle === incident.cycle
        );
      }),
    );
    const zeroExecutionHistory =
      zeroExecutionRecoveryRequested && incident && input.currentRuntimeVersion
        ? assessCourseSupportZeroExecutionHistory({
            courseId: input.courseId,
            cycle: incident.cycle,
            campaignRunId: input.campaignRunId,
            campaignMembershipDigest: input.campaignMembershipDigest,
            currentRuntimeVersion: input.currentRuntimeVersion,
            entries: incident.batchIncidents,
          })
        : null;
    const currentPlaybookAssessment = incident
      ? assessAutomationPlaybook(incident.attemptLedger, incident.cycle)
      : null;
    const currentCampaignMember =
      incident && status && currentPlaybookAssessment
        ? {
            courseId: incident.courseId,
            incidentId: incident.id,
            cycle: incident.cycle,
            revision: incident.revision,
            monitoringRevision: status.revision,
            monitoringFailureFingerprint: status.failureFingerprint,
            kind: incident.kind,
            providerFamilyKey: incident.providerFamilyKey,
            failureClass: incident.failureClass,
            failureFingerprint: incident.failureFingerprint,
            providerSnapshotFingerprint:
              buildCourseSupportProviderSnapshotFingerprint(incident.course),
            attemptLedgerFingerprint: createHash("sha256")
              .update(
                stableCourseProviderExecutionEvidenceValue(
                  incident.attemptLedger ?? null,
                ),
              )
              .digest("hex"),
            playbookConclusion: currentPlaybookAssessment.conclusion,
            readerCourse: incident.course,
            latestProbeAt:
              incident.course.probes[0]?.observedAt.toISOString() ?? null,
            latestDiscoveryAt:
              incident.course.automationDiscoveries[0]?.createdAt.toISOString() ??
              null,
            activeRealSearchCount,
            zeroExecutionEvidence: {
              attemptLedger: incident.attemptLedger,
              latestProbe: incident.course.probes[0] ?? null,
              latestDiscovery: incident.course.automationDiscoveries[0] ?? null,
              latestProbeTimestampRowCount: incident.course.probes[0]
                ? incident.course.probes.filter(
                    (probe) =>
                      probe.observedAt.getTime() ===
                      incident.course.probes[0]!.observedAt.getTime(),
                  ).length
                : 0,
              latestDiscoveryTimestampRowCount: incident.course
                .automationDiscoveries[0]
                ? incident.course.automationDiscoveries.filter(
                    (discovery) =>
                      discovery.createdAt.getTime() ===
                      incident.course.automationDiscoveries[0]!.createdAt.getTime(),
                  ).length
                : 0,
              monitoringHistoryCompleteSince: completeCampaignHistorySince,
              monitoringEvents: incident.monitoringEvents,
              batchIncidents:
                exactCurrentCycleBatchIncidents ?? incident.batchIncidents,
              playbookAssessment: currentPlaybookAssessment,
            },
          }
        : null;
    const sameCycleRecoveryAction = stageContinuationRequested
      ? "parked_cohort_unfinished_stage_continuation"
      : startedLocalReaderContinuationRequested
      ? "parked_cohort_started_local_reader_continuation"
      : incompletePlaybookRecoveryRequested
        ? "parked_cohort_incomplete_playbook_recovery"
      : failureRefinementIncompletePlaybookRecoveryRequested
        ? "parked_cohort_failure_refinement_incomplete_playbook_recovery"
        : postMarkerIncompletePlaybookRecoveryRequested
          ? "parked_cohort_post_marker_incomplete_playbook_recovery"
          : descendantIncompletePlaybookRecoveryRequested
            ? "parked_cohort_descendant_incomplete_playbook_recovery"
            : requestlessStaleOwnershipRecoveryRequested
              ? "parked_cohort_requestless_stale_ownership_recovery"
              : sameIdentityMaterialChangeIncompleteRecoveryRequested
                ? "parked_cohort_same_identity_material_change_incomplete_playbook_recovery"
                : currentCycleOrchestrationRecoveryRequested
                  ? "parked_cohort_current_cycle_orchestration_recovery"
                  : null;
    const sameCycleRecoveryAlreadyRecorded = stageContinuationRequested && currentPlaybookAssessment
      ? hasConsumedIncompletePlaybookContinuation({
          events: incident?.monitoringEvents ?? [],
          campaignRunId: input.campaignRunId,
          cycle: input.expectedCycle,
          stage: currentPlaybookAssessment.nextStage ?? "",
          attemptCount: currentPlaybookAssessment.stages.find(stage => stage.stage === currentPlaybookAssessment.nextStage)?.attemptCount ?? -1,
        })
      : Boolean(
      sameCycleRecoveryAction &&
      incident?.monitoringEvents.some((event) => {
        const audit = asMonitoringJsonRecord(event.audit);
        return (
          event.eventType === "REVALIDATION_REQUESTED" &&
          audit.action === sameCycleRecoveryAction &&
          (startedLocalReaderContinuationRequested ||
            audit.campaignRunId === input.campaignRunId) &&
          audit.cycle === incident.cycle
        );
      }),
    );
    const descendantCampaignRun =
      stageContinuationRequested ||
      descendantIncompletePlaybookRecoveryRequested ||
      failureRefinementIncompletePlaybookRecoveryRequested ||
      exactRuntimeSourceCycleRecoveryRequested ||
      requestlessStaleOwnershipRecoveryRequested ||
      postMarkerIncompletePlaybookRecoveryRequested ||
      sameIdentityMaterialChangeIncompleteRecoveryRequested ||
      startedLocalReaderContinuationRequested
        ? await transaction.automationRun.findUnique({
            where: { id: input.campaignRunId },
            select: {
              promptVersion: true,
              status: true,
              completedAt: true,
              audit: true,
            },
          })
        : null;
    const descendantCampaignAudit = descendantCampaignRun
      ? parseParkedCourseCampaignAudit(descendantCampaignRun.audit)
      : null;
    const descendantCapturedMember = descendantCampaignAudit?.members.find(
      (member) =>
        member.courseId === input.courseId &&
        member.incidentId === input.incidentId,
    );
    const descendantIncompletePlaybookRecovery =
      descendantIncompletePlaybookRecoveryRequested &&
      currentCampaignMember &&
      descendantCampaignRun?.promptVersion ===
        PARKED_COURSE_CAMPAIGN_PROMPT_VERSION &&
      descendantCampaignRun.status === "RUNNING" &&
      descendantCampaignRun.completedAt === null &&
      descendantCampaignAudit &&
      descendantCampaignAudit.membershipDigest ===
        input.campaignMembershipDigest &&
      descendantCapturedMember &&
      campaignCapturedAt !== null &&
      Number.isFinite(campaignCapturedAt.getTime()) &&
      descendantCampaignAudit.capturedAt === input.campaignCapturedAt
        ? assessParkedCourseCampaignDescendantIncompletePlaybookRecovery({
            captured: descendantCapturedMember,
            current: currentCampaignMember,
            capturedAt: campaignCapturedAt,
            campaignRunId: input.campaignRunId,
            campaignMembershipDigest: input.campaignMembershipDigest,
          })
        : null;
    const descendantLineage =
      descendantIncompletePlaybookRecovery?.lineage ?? null;
    const failureRefinementIncompletePlaybookRecovery =
      failureRefinementIncompletePlaybookRecoveryRequested &&
      currentCampaignMember &&
      descendantCampaignRun?.promptVersion ===
        PARKED_COURSE_CAMPAIGN_PROMPT_VERSION &&
      descendantCampaignRun.status === "RUNNING" &&
      descendantCampaignRun.completedAt === null &&
      descendantCampaignAudit &&
      descendantCampaignAudit.membershipDigest ===
        input.campaignMembershipDigest &&
      descendantCapturedMember &&
      campaignCapturedAt !== null &&
      Number.isFinite(campaignCapturedAt.getTime()) &&
      descendantCampaignAudit.capturedAt === input.campaignCapturedAt
        ? assessParkedCourseCampaignFailureRefinementIncompletePlaybookRecovery(
            {
              captured: descendantCapturedMember,
              current: currentCampaignMember,
              capturedAt: campaignCapturedAt,
              campaignRunId: input.campaignRunId,
              campaignMembershipDigest: input.campaignMembershipDigest,
            },
          )
        : null;
    const exactRuntimeSourceCycleRecovery =
      exactRuntimeSourceCycleRecoveryRequested &&
      currentCampaignMember &&
      descendantCampaignRun?.promptVersion ===
        PARKED_COURSE_CAMPAIGN_PROMPT_VERSION &&
      descendantCampaignRun.status === "RUNNING" &&
      descendantCampaignRun.completedAt === null &&
      descendantCampaignAudit &&
      descendantCampaignAudit.membershipDigest ===
        input.campaignMembershipDigest &&
      descendantCapturedMember &&
      campaignCapturedAt !== null &&
      Number.isFinite(campaignCapturedAt.getTime()) &&
      descendantCampaignAudit.capturedAt === input.campaignCapturedAt &&
      input.currentRuntimeVersion
        ? assessParkedCourseCampaignExactRuntimeSourceCycleRecovery({
            captured: descendantCapturedMember,
            current: currentCampaignMember,
            capturedAt: campaignCapturedAt,
            campaignRunId: input.campaignRunId,
            campaignMembershipDigest: input.campaignMembershipDigest,
            currentRuntimeVersion: input.currentRuntimeVersion,
          })
        : null;
    const requestlessStaleOwnershipRecovery =
      requestlessStaleOwnershipRecoveryRequested &&
      currentCampaignMember &&
      descendantCampaignRun?.promptVersion ===
        PARKED_COURSE_CAMPAIGN_PROMPT_VERSION &&
      descendantCampaignRun.status === "RUNNING" &&
      descendantCampaignRun.completedAt === null &&
      descendantCampaignAudit &&
      descendantCampaignAudit.membershipDigest ===
        input.campaignMembershipDigest &&
      descendantCapturedMember &&
      campaignCapturedAt !== null &&
      Number.isFinite(campaignCapturedAt.getTime()) &&
      descendantCampaignAudit.capturedAt === input.campaignCapturedAt &&
      input.currentRuntimeVersion
        ? assessParkedCourseCampaignRequestlessStaleOwnershipRecovery({
            captured: descendantCapturedMember,
            current: currentCampaignMember,
            capturedAt: campaignCapturedAt,
            campaignRunId: input.campaignRunId,
            campaignMembershipDigest: input.campaignMembershipDigest,
            currentRuntimeVersion: input.currentRuntimeVersion,
          })
        : null;
    const currentCycleOrchestrationLineage =
      currentCycleOrchestrationRecoveryRequested &&
      incident &&
      Number.isInteger(input.capturedCycle) &&
      typeof input.capturedKind === "string" &&
      typeof input.capturedProviderFamilyKey === "string" &&
      campaignCapturedAt !== null &&
      Number.isFinite(campaignCapturedAt.getTime())
        ? findParkedCourseCampaignCurrentCycleOrchestrationLineage({
            captured: {
              courseId: input.courseId,
              incidentId: incident.id,
              cycle: input.capturedCycle!,
              kind: input.capturedKind,
              providerFamilyKey: input.capturedProviderFamilyKey,
            },
            current: {
              courseId: incident.courseId,
              incidentId: incident.id,
              cycle: incident.cycle,
              kind: incident.kind,
              providerFamilyKey: incident.providerFamilyKey,
              failureFingerprint: incident.failureFingerprint,
              providerSnapshotFingerprint:
                buildCourseSupportProviderSnapshotFingerprint(incident.course),
            },
            capturedAt: campaignCapturedAt,
            events: incident.monitoringEvents,
          })
        : null;
    const sameIdentityMaterialChangeIncompleteRecovery =
      sameIdentityMaterialChangeIncompleteRecoveryRequested &&
      currentCampaignMember &&
      descendantCampaignRun?.promptVersion ===
        PARKED_COURSE_CAMPAIGN_PROMPT_VERSION &&
      descendantCampaignRun.status === "RUNNING" &&
      descendantCampaignRun.completedAt === null &&
      descendantCampaignAudit &&
      descendantCampaignAudit.membershipDigest ===
        input.campaignMembershipDigest &&
      descendantCapturedMember &&
      campaignCapturedAt !== null &&
      Number.isFinite(campaignCapturedAt.getTime()) &&
      descendantCampaignAudit.capturedAt === input.campaignCapturedAt
        ? assessParkedCourseCampaignSameIdentityMaterialChangeIncompletePlaybookRecovery(
            {
              captured: descendantCapturedMember,
              current: currentCampaignMember,
              capturedAt: campaignCapturedAt,
              campaignRunId: input.campaignRunId,
              campaignMembershipDigest: input.campaignMembershipDigest,
            },
          )
        : null;
    const postMarkerIncompletePlaybookRecovery =
      postMarkerIncompletePlaybookRecoveryRequested &&
      currentCampaignMember &&
      descendantCampaignRun?.promptVersion ===
        PARKED_COURSE_CAMPAIGN_PROMPT_VERSION &&
      descendantCampaignRun.status === "RUNNING" &&
      descendantCampaignRun.completedAt === null &&
      descendantCampaignAudit &&
      descendantCampaignAudit.membershipDigest ===
        input.campaignMembershipDigest &&
      descendantCapturedMember &&
      campaignCapturedAt !== null &&
      Number.isFinite(campaignCapturedAt.getTime()) &&
      descendantCampaignAudit.capturedAt === input.campaignCapturedAt &&
      input.currentRuntimeVersion
        ? assessParkedCourseCampaignPostMarkerIncompletePlaybookRecovery({
            captured: descendantCapturedMember,
            current: currentCampaignMember,
            capturedAt: campaignCapturedAt,
            campaignRunId: input.campaignRunId,
            campaignMembershipDigest: input.campaignMembershipDigest,
            currentRuntimeVersion: input.currentRuntimeVersion,
          })
        : null;
    const readerReadiness =
      startedLocalReaderContinuationRequested && incident
        ? await readParkedCourseStartedLocalReaderReadiness(transaction, {
            course: incident.course,
            now: await getCourseMonitoringDatabaseNow(transaction),
          })
        : null;
    const startedLocalReaderContinuation =
      startedLocalReaderContinuationRequested &&
      currentCampaignMember &&
      descendantCampaignRun?.promptVersion ===
        PARKED_COURSE_CAMPAIGN_PROMPT_VERSION &&
      descendantCampaignRun.status === "RUNNING" &&
      descendantCampaignRun.completedAt === null &&
      descendantCampaignAudit &&
      descendantCampaignAudit.membershipDigest ===
        input.campaignMembershipDigest &&
      descendantCapturedMember &&
      campaignCapturedAt !== null &&
      Number.isFinite(campaignCapturedAt.getTime()) &&
      descendantCampaignAudit.capturedAt === input.campaignCapturedAt &&
      input.currentRuntimeVersion &&
      readerReadiness
        ? assessParkedCourseStartedLocalReaderContinuation({
            captured: descendantCapturedMember,
            current: currentCampaignMember,
            capturedAt: campaignCapturedAt,
            campaignRunId: input.campaignRunId,
            campaignMembershipDigest: input.campaignMembershipDigest,
            currentRuntimeVersion: input.currentRuntimeVersion,
            now: await getCourseMonitoringDatabaseNow(transaction),
            activeSearchCount: activeRealSearchCount,
            readerReadiness,
            readerRenewalJobs: await readParkedCourseStartedLocalReaderRenewalJobs(transaction, currentCampaignMember),
          })
        : null;
    const incompletePlaybookRecovery = stageContinuationRequested && currentCampaignMember &&
      descendantCampaignRun?.promptVersion === PARKED_COURSE_CAMPAIGN_PROMPT_VERSION &&
      descendantCampaignRun.status === "RUNNING" && descendantCampaignRun.completedAt === null &&
      descendantCampaignAudit?.membershipDigest === input.campaignMembershipDigest &&
      descendantCampaignAudit.capturedAt === input.campaignCapturedAt &&
      descendantCapturedMember && campaignCapturedAt &&
      descendantCapturedMember.revision === input.capturedRevision &&
      descendantCapturedMember.monitoringRevision === input.capturedMonitoringRevision &&
      descendantCapturedMember.cycle === input.capturedCycle &&
      descendantCapturedMember.kind === input.capturedKind &&
      descendantCapturedMember.providerFamilyKey === input.capturedProviderFamilyKey
      ? assessParkedCourseIncompleteStageContinuation({
          captured: descendantCapturedMember, current: currentCampaignMember,
          capturedAt: campaignCapturedAt, campaignRunId: input.campaignRunId,
          campaignMembershipDigest: input.campaignMembershipDigest,
        }) : null;
    const sameCycleRecoveryHistory =
      sameCycleRecoveryRequested && incident
        ? stageContinuationRequested
          ? incompletePlaybookRecovery
          : startedLocalReaderContinuationRequested
          ? (startedLocalReaderContinuation?.history ?? null)
          : requestlessStaleOwnershipRecoveryRequested
          ? requestlessStaleOwnershipRecovery
          : failureRefinementIncompletePlaybookRecoveryRequested
            ? (failureRefinementIncompletePlaybookRecovery?.history ?? null)
            : postMarkerIncompletePlaybookRecoveryRequested
              ? (postMarkerIncompletePlaybookRecovery?.history ?? null)
              : sameIdentityMaterialChangeIncompleteRecoveryRequested
                ? (sameIdentityMaterialChangeIncompleteRecovery?.history ??
                  null)
                : descendantIncompletePlaybookRecoveryRequested
                  ? (descendantIncompletePlaybookRecovery?.history ?? null)
                  : assessParkedCourseCampaignSameCycleRecoveryHistory({
                      courseId: input.courseId,
                      cycle: incident.cycle,
                      entries: incident.batchIncidents,
                      requireOrchestrationOnly:
                        currentCycleOrchestrationRecoveryRequested,
                      requireStartedRequest:
                        sameIdentityMaterialChangeIncompleteRecoveryRequested,
                    })
        : null;
    if (
      exactRuntimeSourceCycleRecoveryRequested &&
      (!descendantCampaignRun ||
        descendantCampaignRun.promptVersion !==
          PARKED_COURSE_CAMPAIGN_PROMPT_VERSION ||
        descendantCampaignRun.status !== "RUNNING" ||
        descendantCampaignRun.completedAt !== null ||
        !descendantCampaignAudit ||
        descendantCampaignAudit.membershipDigest !==
          input.campaignMembershipDigest ||
        descendantCampaignAudit.capturedAt !== input.campaignCapturedAt ||
        !descendantCapturedMember ||
        descendantCapturedMember.revision !== input.capturedRevision ||
        descendantCapturedMember.monitoringRevision !==
          input.capturedMonitoringRevision ||
        descendantCapturedMember.cycle !== input.capturedCycle ||
        descendantCapturedMember.kind !== input.capturedKind ||
        descendantCapturedMember.providerFamilyKey !==
          input.capturedProviderFamilyKey ||
        input.expectedCycle !== (input.capturedCycle ?? 0) + 1 ||
        input.expectedPlaybookNextStage !== null ||
        input.expectedPlaybookCompletedStageCount !==
          AUTOMATION_PLAYBOOK_STAGES.length ||
        input.expectedLatestProbeId === undefined ||
        input.expectedLatestDiscoveryId === undefined ||
        (incident?.course.probes[0]?.id ?? null) !==
          input.expectedLatestProbeId ||
        (incident?.course.automationDiscoveries[0]?.id ?? null) !==
          input.expectedLatestDiscoveryId ||
        !/^[a-f0-9]{64}$/u.test(
          input.expectedSameCycleRecoveryHistoryDigest ?? "",
        ) ||
        !input.currentRuntimeVersion ||
        !/^[a-f0-9]{40}$/u.test(input.currentRuntimeVersion) ||
        !exactRuntimeSourceCycleRecovery ||
        exactRuntimeSourceCycleRecovery.history.historyDigest !==
          input.expectedSameCycleRecoveryHistoryDigest ||
        !automationStalledEndpoint ||
        automationStalledEndpoint.id !==
          exactRuntimeSourceCycleRecovery.supersededEndpointId ||
        automationStalledEndpoint.occurredAt.getTime() !==
          exactRuntimeSourceCycleRecovery.supersededEndpointAt.getTime())
    ) {
      return { admitted: false as const };
    }
    if (
      !incident ||
      !status ||
      incident.courseId !== input.courseId ||
      incident.cycle !== input.expectedCycle ||
      incident.revision !== input.expectedRevision ||
      status.revision !== input.expectedMonitoringRevision ||
      !Number.isInteger(input.capturedRevision) ||
      input.capturedRevision < 0 ||
      input.capturedRevision > incident.revision ||
      !Number.isInteger(input.capturedMonitoringRevision) ||
      input.capturedMonitoringRevision < 0 ||
      input.capturedMonitoringRevision > status.revision ||
      !input.campaignRunId.trim() ||
      !/^[a-f0-9]{64}$/u.test(input.campaignMembershipDigest) ||
      !/^[a-f0-9]{64}$/u.test(input.expectedProviderSnapshotFingerprint) ||
      !/^[a-f0-9]{64}$/u.test(input.expectedAttemptLedgerFingerprint) ||
      (zeroExecutionRecoveryRequested &&
        (!Number.isInteger(input.capturedCycle) ||
          input.expectedCycle !== (input.capturedCycle ?? 0) + 1 ||
          !input.currentRuntimeVersion ||
          !/^[a-f0-9]{64}$/u.test(
            input.expectedZeroExecutionHistoryDigest ?? "",
          ) ||
          !originalAdmission ||
          !automationStalledEndpoint ||
          automationStalledEndpoint.occurredAt < originalAdmission.occurredAt ||
          zeroExecutionRecoveryAlreadyRecorded ||
          !zeroExecutionHistory ||
          zeroExecutionHistory.historyDigest !==
            input.expectedZeroExecutionHistoryDigest)) ||
      (sameCycleRecoveryRequested &&
        (!Number.isInteger(input.capturedCycle) ||
          !/^[a-f0-9]{64}$/u.test(
            input.expectedSameCycleRecoveryHistoryDigest ?? "",
          ) ||
          !automationStalledEndpoint ||
          sameCycleRecoveryAlreadyRecorded ||
          !currentPlaybookAssessment ||
          currentPlaybookAssessment.valid !== true ||
          currentPlaybookAssessment.cycle !== incident.cycle ||
          currentPlaybookAssessment.conclusion !== "INCOMPLETE" ||
          currentPlaybookAssessment.nextStage === null ||
          currentPlaybookAssessment.nextStage !==
            input.expectedPlaybookNextStage ||
          currentPlaybookAssessment.completedStages.length !==
            input.expectedPlaybookCompletedStageCount ||
          !sameCycleRecoveryHistory ||
          sameCycleRecoveryHistory.historyDigest !==
            input.expectedSameCycleRecoveryHistoryDigest ||
          (startedLocalReaderContinuationRequested &&
            (!startedLocalReaderContinuation ||
              !descendantCapturedMember ||
              descendantCapturedMember.revision !== input.capturedRevision ||
              descendantCapturedMember.monitoringRevision !==
                input.capturedMonitoringRevision ||
              descendantCapturedMember.cycle !== input.capturedCycle ||
              descendantCapturedMember.kind !== input.capturedKind ||
              descendantCapturedMember.providerFamilyKey !==
                input.capturedProviderFamilyKey ||
              input.expectedLatestProbeId === undefined ||
              input.expectedLatestDiscoveryId === undefined ||
              automationStalledEndpoint.id !==
                startedLocalReaderContinuation.parkedEventId)) ||
          (stageContinuationRequested &&
            (!incompletePlaybookRecovery ||
              input.expectedLatestProbeId === undefined ||
              input.expectedLatestDiscoveryId === undefined ||
              (incident.course.probes[0]?.id ?? null) !== input.expectedLatestProbeId ||
              (incident.course.automationDiscoveries[0]?.id ?? null) !== input.expectedLatestDiscoveryId)) ||
          (incompletePlaybookRecoveryRequested &&
            (input.expectedCycle !== (input.capturedCycle ?? 0) + 1 ||
              !originalAdmission || automationStalledEndpoint.occurredAt < originalAdmission.occurredAt ||
              currentPlaybookAssessment.completedStages.length === 0)) ||
          (failureRefinementIncompletePlaybookRecoveryRequested &&
            (!descendantCampaignRun ||
              descendantCampaignRun.promptVersion !==
                PARKED_COURSE_CAMPAIGN_PROMPT_VERSION ||
              descendantCampaignRun.status !== "RUNNING" ||
              descendantCampaignRun.completedAt !== null ||
              !descendantCampaignAudit ||
              descendantCampaignAudit.membershipDigest !==
                input.campaignMembershipDigest ||
              descendantCampaignAudit.capturedAt !== input.campaignCapturedAt ||
              !descendantCapturedMember ||
              descendantCapturedMember.revision !== input.capturedRevision ||
              descendantCapturedMember.monitoringRevision !==
                input.capturedMonitoringRevision ||
              descendantCapturedMember.cycle !== input.capturedCycle ||
              descendantCapturedMember.kind !== input.capturedKind ||
              descendantCapturedMember.providerFamilyKey !==
                input.capturedProviderFamilyKey ||
              descendantCapturedMember.failureClass ===
                input.expectedFailureClass ||
              descendantCapturedMember.failureFingerprint ===
                input.expectedFailureFingerprint ||
              input.expectedLatestProbeId === undefined ||
              input.expectedLatestDiscoveryId === undefined ||
              (incident.course.probes[0]?.id ?? null) !==
                input.expectedLatestProbeId ||
              (incident.course.automationDiscoveries[0]?.id ?? null) !==
                input.expectedLatestDiscoveryId ||
              input.expectedCycle !== (input.capturedCycle ?? 0) + 1 ||
              !failureRefinementIncompletePlaybookRecovery ||
              failureRefinementIncompletePlaybookRecovery.history
                .historyDigest !==
                input.expectedSameCycleRecoveryHistoryDigest ||
              failureRefinementIncompletePlaybookRecovery.history
                .startedRequestCount < 1 ||
              automationStalledEndpoint.occurredAt <
                failureRefinementIncompletePlaybookRecovery.refinementAt)) ||
          (postMarkerIncompletePlaybookRecoveryRequested &&
            (!descendantCampaignRun ||
              descendantCampaignRun.promptVersion !==
                PARKED_COURSE_CAMPAIGN_PROMPT_VERSION ||
              descendantCampaignRun.status !== "RUNNING" ||
              descendantCampaignRun.completedAt !== null ||
              !descendantCampaignAudit ||
              descendantCampaignAudit.membershipDigest !==
                input.campaignMembershipDigest ||
              descendantCampaignAudit.capturedAt !== input.campaignCapturedAt ||
              !descendantCapturedMember ||
              descendantCapturedMember.revision !== input.capturedRevision ||
              descendantCapturedMember.monitoringRevision !==
                input.capturedMonitoringRevision ||
              descendantCapturedMember.cycle !== input.capturedCycle ||
              descendantCapturedMember.kind !== input.capturedKind ||
              descendantCapturedMember.providerFamilyKey !==
                input.capturedProviderFamilyKey ||
              descendantCapturedMember.failureClass !==
                input.expectedFailureClass ||
              descendantCapturedMember.failureFingerprint !==
                input.expectedFailureFingerprint ||
              descendantCapturedMember.providerSnapshotFingerprint !==
                input.expectedProviderSnapshotFingerprint ||
              input.expectedLatestProbeId === undefined ||
              input.expectedLatestDiscoveryId === undefined ||
              (incident.course.probes[0]?.id ?? null) !==
                input.expectedLatestProbeId ||
              (incident.course.automationDiscoveries[0]?.id ?? null) !==
                input.expectedLatestDiscoveryId ||
              input.expectedCycle !== (input.capturedCycle ?? 0) + 1 ||
              !input.currentRuntimeVersion ||
              !/^[a-f0-9]{40}$/u.test(input.currentRuntimeVersion) ||
              !isParkedCourseCampaignPostMarkerRecoveryStageShape({
                completedStageCount:
                  currentPlaybookAssessment.completedStages.length,
                nextStage: currentPlaybookAssessment.nextStage,
              }) ||
              !postMarkerIncompletePlaybookRecovery ||
              postMarkerIncompletePlaybookRecovery.history.historyDigest !==
                input.expectedSameCycleRecoveryHistoryDigest ||
              automationStalledEndpoint.id !==
                postMarkerIncompletePlaybookRecovery.supersededEndpointId ||
              automationStalledEndpoint.occurredAt.getTime() !==
                postMarkerIncompletePlaybookRecovery.supersededEndpointAt.getTime())) ||
          (descendantIncompletePlaybookRecoveryRequested &&
            (!descendantCapturedMember ||
              descendantCapturedMember.revision !== input.capturedRevision ||
              descendantCapturedMember.monitoringRevision !==
                input.capturedMonitoringRevision ||
              descendantCapturedMember.cycle !== input.capturedCycle ||
              descendantCapturedMember.kind !== input.capturedKind ||
              descendantCapturedMember.providerFamilyKey !==
                input.capturedProviderFamilyKey ||
              input.expectedLatestProbeId === undefined ||
              input.expectedLatestDiscoveryId === undefined ||
              !descendantIncompletePlaybookRecovery ||
              !descendantLineage ||
              automationStalledEndpoint.occurredAt <
                descendantLineage.lastHandoffAt ||
              (currentPlaybookAssessment.completedStages.length === 0
                ? currentPlaybookAssessment.nextStage !== "OFFICIAL_IDENTITY" ||
                  sameCycleRecoveryHistory.requestCount !== 0 ||
                  sameCycleRecoveryHistory.startedRequestCount !== 0
                : sameCycleRecoveryHistory.startedRequestCount === 0))) ||
          (requestlessStaleOwnershipRecoveryRequested &&
            (!descendantCampaignAudit ||
              descendantCampaignAudit.membershipDigest !==
                input.campaignMembershipDigest ||
              descendantCampaignAudit.capturedAt !== input.campaignCapturedAt ||
              !descendantCapturedMember ||
              descendantCapturedMember.revision !== input.capturedRevision ||
              descendantCapturedMember.monitoringRevision !==
                input.capturedMonitoringRevision ||
              descendantCapturedMember.cycle !== input.capturedCycle ||
              descendantCapturedMember.kind !== input.capturedKind ||
              descendantCapturedMember.providerFamilyKey !==
                input.capturedProviderFamilyKey ||
              descendantCapturedMember.failureClass !==
                input.expectedFailureClass ||
              descendantCapturedMember.failureFingerprint !==
                input.expectedFailureFingerprint ||
              descendantCapturedMember.monitoringFailureFingerprint !==
                input.expectedMonitoringFailureFingerprint ||
              descendantCapturedMember.providerSnapshotFingerprint !==
                input.expectedProviderSnapshotFingerprint ||
              descendantCapturedMember.attemptLedgerFingerprint !==
                input.expectedAttemptLedgerFingerprint ||
              descendantCapturedMember.playbookConclusion !==
                input.expectedPlaybookConclusion ||
              descendantCapturedMember.latestProbeAt !==
                input.expectedLatestProbeAt ||
              descendantCapturedMember.latestDiscoveryAt !==
                input.expectedLatestDiscoveryAt ||
              input.expectedLatestProbeId === undefined ||
              input.expectedLatestDiscoveryId === undefined ||
              !requestlessStaleOwnershipRecovery ||
              (requestlessStaleOwnershipRecovery.probeFence?.id ?? null) !==
                input.expectedLatestProbeId ||
              (requestlessStaleOwnershipRecovery.discoveryFence?.id ?? null) !==
                input.expectedLatestDiscoveryId ||
              input.expectedCycle !== (input.capturedCycle ?? 0) + 1 ||
              currentPlaybookAssessment.completedStages.length !== 0 ||
              currentPlaybookAssessment.nextStage !== "OFFICIAL_IDENTITY" ||
              requestlessStaleOwnershipRecovery.historyDigest !==
                input.expectedSameCycleRecoveryHistoryDigest ||
              !input.currentRuntimeVersion ||
              requestlessStaleOwnershipRecovery.abandonedBaseRuntime ===
                input.currentRuntimeVersion)) ||
          (sameIdentityMaterialChangeIncompleteRecoveryRequested &&
            (!descendantCampaignRun ||
              descendantCampaignRun.promptVersion !==
                PARKED_COURSE_CAMPAIGN_PROMPT_VERSION ||
              descendantCampaignRun.status !== "RUNNING" ||
              descendantCampaignRun.completedAt !== null ||
              !descendantCampaignAudit ||
              descendantCampaignAudit.membershipDigest !==
                input.campaignMembershipDigest ||
              descendantCampaignAudit.capturedAt !== input.campaignCapturedAt ||
              !descendantCapturedMember ||
              descendantCapturedMember.revision !== input.capturedRevision ||
              descendantCapturedMember.monitoringRevision !==
                input.capturedMonitoringRevision ||
              descendantCapturedMember.cycle !== input.capturedCycle ||
              descendantCapturedMember.kind !== input.capturedKind ||
              descendantCapturedMember.providerFamilyKey !==
                input.capturedProviderFamilyKey ||
              descendantCapturedMember.failureClass !==
                input.expectedFailureClass ||
              descendantCapturedMember.failureFingerprint !==
                input.expectedFailureFingerprint ||
              input.expectedLatestProbeId === undefined ||
              input.expectedLatestDiscoveryId === undefined ||
              (incident.course.probes[0]?.id ?? null) !==
                input.expectedLatestProbeId ||
              (incident.course.automationDiscoveries[0]?.id ?? null) !==
                input.expectedLatestDiscoveryId ||
              input.expectedCycle !== (input.capturedCycle ?? 0) + 2 ||
              !sameIdentityMaterialChangeIncompleteRecovery ||
              sameIdentityMaterialChangeIncompleteRecovery.history
                .historyDigest !==
                input.expectedSameCycleRecoveryHistoryDigest ||
              sameIdentityMaterialChangeIncompleteRecovery.history
                .startedRequestCount < 1 ||
              automationStalledEndpoint.id !==
                sameIdentityMaterialChangeIncompleteRecovery.supersededEndpointId ||
              automationStalledEndpoint.occurredAt <
                sameIdentityMaterialChangeIncompleteRecovery.lineage
                  .materialChangeAt)) ||
          (currentCycleOrchestrationRecoveryRequested &&
            (input.expectedCycle !== (input.capturedCycle ?? 0) + 2 ||
              currentPlaybookAssessment.completedStages.length !== 0 ||
              !currentCycleOrchestrationLineage ||
              automationStalledEndpoint.occurredAt <
                currentCycleOrchestrationLineage.providerFamilyHandoffAt)))) ||
      incident.status !== "NEEDS_HUMAN" ||
      incident.humanReviewReason !== "AUTOMATION_STALLED" ||
      incident.kind !== input.expectedKind ||
      incident.providerFamilyKey !== input.expectedProviderFamilyKey ||
      incident.failureClass !== input.expectedFailureClass ||
      incident.failureFingerprint !== input.expectedFailureFingerprint ||
      status.failureFingerprint !==
        input.expectedMonitoringFailureFingerprint ||
      buildCourseSupportProviderSnapshotFingerprint(incident.course) !==
        input.expectedProviderSnapshotFingerprint ||
      createHash("sha256")
        .update(
          stableCourseProviderExecutionEvidenceValue(
            incident.attemptLedger ?? null,
          ),
        )
        .digest("hex") !== input.expectedAttemptLedgerFingerprint ||
      assessAutomationPlaybook(incident.attemptLedger, incident.cycle)
        .conclusion !== input.expectedPlaybookConclusion ||
      (incident.course.probes[0]?.observedAt.toISOString() ?? null) !==
        input.expectedLatestProbeAt ||
      (incident.course.automationDiscoveries[0]?.createdAt.toISOString() ??
        null) !== input.expectedLatestDiscoveryAt ||
      incident.activeBatchId !== null ||
      incident.nextAttemptAt !== null ||
      incident.resolution !== null ||
      incident.resolvedAt !== null ||
      incident.resolutionMessage !== null ||
      incident.resolutionNotifiedAt !== null ||
      incident.decisionActorId !== null ||
      incident.decisionAt !== null ||
      incident.decisionNote !== null ||
      incident.decisionEvidenceUrl !== null ||
      incident.decisionIdempotencyKey !== null ||
      status.state !== "ENGINEERING_VERIFICATION_NEEDED" ||
      status.nextAutomaticAttemptAt !== null ||
      status.revalidationRequestedAt !== null ||
      !hasDurableWaitForMaterialChangeProof({
        incidentId: incident.id,
        incidentCycle: incident.cycle,
        incidentStatus: incident.status,
        humanReviewReason: incident.humanReviewReason,
        incidentEscalatedAt: incident.escalatedAt,
        monitoringState: status.state,
        endpointEvents: incident.monitoringEvents.filter(
          (event) =>
            event.failureFingerprint !== null &&
            courseSupportFailureFingerprintsMatch(
              event.failureFingerprint,
              incident.failureFingerprint,
            ),
        ),
      })
    ) {
      return { admitted: false as const };
    }

    if (exactRuntimeSourceCycleRecoveryRequested) {
      const campaignAuditUnchanged =
        await transaction.automationRun.updateMany({
          where: {
            id: input.campaignRunId,
            promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
            status: "RUNNING",
            completedAt: null,
            audit: {
              equals: descendantCampaignRun!.audit as Prisma.InputJsonValue,
            },
          },
          data: { status: "RUNNING" },
        });
      if (campaignAuditUnchanged.count !== 1) {
        return { admitted: false as const };
      }
      const courseEvidenceUnchanged = await transaction.course.updateMany({
        where: {
          id: input.courseId,
          updatedAt: incident.course.updatedAt,
        },
        data: { updatedAt: incident.course.updatedAt },
      });
      if (courseEvidenceUnchanged.count !== 1) {
        return { admitted: false as const };
      }

      const currentCycleEntries =
        currentCampaignMember!.zeroExecutionEvidence.batchIncidents.filter(
          (entry) => entry.cycle === incident.cycle,
        );
      const currentCycleEntryIds = currentCycleEntries.map(
        (entry) => entry.id,
      );
      const currentCycleRequestIds =
        exactRuntimeSourceCycleRecovery!.history.requestFences.map(
          (request) => request.id,
        );
      const exactHistoryRowsLocked =
        await lockExactParkedCourseCampaignHistoryRows(transaction, {
          batchIds: currentCycleEntries.map((entry) => entry.batch.id),
          ownerAutomationRunIds: currentCycleEntries.flatMap((entry) =>
            entry.batch.ownerAutomationRun
              ? [entry.batch.ownerAutomationRun.id]
              : [],
          ),
          batchIncidentIds: currentCycleEntryIds,
          verificationRequestIds: currentCycleRequestIds,
        });
      if (!exactHistoryRowsLocked) {
        return { admitted: false as const };
      }

      const currentMonitoringEvents =
        currentCampaignMember!.zeroExecutionEvidence.monitoringEvents;
      if (
        currentMonitoringEvents.some(
          (event) => typeof event.id !== "string" || !event.id.trim(),
        )
      ) {
        return { admitted: false as const };
      }
      const currentMonitoringEventIds = currentMonitoringEvents.map(
        (event) => event.id!,
      );
      const [
        latestProbe,
        latestDiscovery,
        unexpectedCurrentCycleEntry,
        unexpectedCurrentCycleRequest,
        unexpectedMonitoringEvent,
      ] = await Promise.all([
        transaction.courseProbe.findFirst({
          where: { courseId: input.courseId, teeSearch: { mode: "OUTDOOR" } },
          orderBy: [{ observedAt: "desc" }, { id: "desc" }],
          select: { id: true, courseId: true, observedAt: true },
        }),
        transaction.courseAutomationDiscovery.findFirst({
          where: { courseId: input.courseId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true, courseId: true, createdAt: true },
        }),
        transaction.courseSupportBatchIncident.findFirst({
          where: {
            incidentId: incident.id,
            cycle: incident.cycle,
            id: { notIn: currentCycleEntryIds },
          },
          select: { id: true },
        }),
        transaction.courseSupportVerificationRequest.findFirst({
          where: {
            batchIncidentId: { in: currentCycleEntryIds },
            id: { notIn: currentCycleRequestIds },
          },
          select: { id: true },
        }),
        transaction.courseMonitoringEvent.findFirst({
          where: {
            incidentId: incident.id,
            occurredAt: { gte: new Date(input.campaignCapturedAt!) },
            id: { notIn: currentMonitoringEventIds },
          },
          select: { id: true },
        }),
      ]);
      if (
        (latestProbe?.id ?? null) !== input.expectedLatestProbeId ||
        (latestProbe?.observedAt.toISOString() ?? null) !==
          input.expectedLatestProbeAt ||
        (latestDiscovery?.id ?? null) !== input.expectedLatestDiscoveryId ||
        (latestDiscovery?.createdAt.toISOString() ?? null) !==
          input.expectedLatestDiscoveryAt ||
        unexpectedCurrentCycleEntry ||
        unexpectedCurrentCycleRequest ||
        unexpectedMonitoringEvent
      ) {
        return { admitted: false as const };
      }
      if (
        latestProbe &&
        !(await lockExactCourseProbeEvidence(transaction, latestProbe))
      ) {
        return { admitted: false as const };
      }
      if (
        latestDiscovery &&
        !(await lockExactCourseAutomationDiscoveryEvidence(
          transaction,
          latestDiscovery,
        ))
      ) {
        return { admitted: false as const };
      }
    }

    if (sameCycleRecoveryRequested) {
      if (exactEvidenceRecoveryRequested) {
        const campaignAuditUnchanged =
          await transaction.automationRun.updateMany({
            where: {
              id: input.campaignRunId,
              promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
              status: "RUNNING",
              completedAt: null,
              audit: {
                equals: descendantCampaignRun!.audit as Prisma.InputJsonValue,
              },
            },
            data: { status: "RUNNING" },
          });
        if (campaignAuditUnchanged.count !== 1) {
          return { admitted: false as const };
        }

        const courseEvidenceUnchanged = await transaction.course.updateMany({
          where: {
            id: input.courseId,
            updatedAt: incident.course.updatedAt,
          },
          data: { updatedAt: incident.course.updatedAt },
        });
        if (courseEvidenceUnchanged.count !== 1) {
          return { admitted: false as const };
        }

        const currentCycleEntries =
          currentCampaignMember!.zeroExecutionEvidence.batchIncidents.filter(
            (entry) => entry.cycle === incident.cycle,
          );
        const currentCycleEntryIds = currentCycleEntries.map(
          (entry) => entry.id,
        );
        const currentCycleRequestIds =
          sameCycleRecoveryHistory!.requestFences.map((request) => request.id);
        const exactHistoryRowsLocked =
          await lockExactParkedCourseCampaignHistoryRows(transaction, {
            batchIds: currentCycleEntries.map((entry) => entry.batch.id),
            ownerAutomationRunIds: currentCycleEntries.flatMap((entry) =>
              entry.batch.ownerAutomationRun
                ? [entry.batch.ownerAutomationRun.id]
                : [],
            ),
            batchIncidentIds: currentCycleEntryIds,
            verificationRequestIds: currentCycleRequestIds,
          });
        if (!exactHistoryRowsLocked) {
          return { admitted: false as const };
        }
        const currentMonitoringEvents =
          currentCampaignMember!.zeroExecutionEvidence.monitoringEvents;
        if (
          currentMonitoringEvents.some(
            (event) => typeof event.id !== "string" || !event.id.trim(),
          )
        ) {
          return { admitted: false as const };
        }
        const currentMonitoringEventIds = currentMonitoringEvents.map(
          (event) => event.id!,
        );
        const [
          latestProbe,
          latestDiscovery,
          unexpectedCurrentCycleEntry,
          unexpectedCurrentCycleRequest,
          unexpectedMonitoringEvent,
        ] = await Promise.all([
          transaction.courseProbe.findFirst({
            where: { courseId: input.courseId, teeSearch: { mode: "OUTDOOR" } },
            orderBy: [{ observedAt: "desc" }, { id: "desc" }],
            select: { id: true, courseId: true, observedAt: true },
          }),
          transaction.courseAutomationDiscovery.findFirst({
            where: { courseId: input.courseId },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, courseId: true, createdAt: true },
          }),
          transaction.courseSupportBatchIncident.findFirst({
            where: {
              incidentId: incident.id,
              cycle: incident.cycle,
              id: { notIn: currentCycleEntryIds },
            },
            select: { id: true },
          }),
          transaction.courseSupportVerificationRequest.findFirst({
            where: {
              batchIncidentId: { in: currentCycleEntryIds },
              id: { notIn: currentCycleRequestIds },
            },
            select: { id: true },
          }),
          transaction.courseMonitoringEvent.findFirst({
            where: {
              incidentId: incident.id,
              occurredAt: { gte: new Date(input.campaignCapturedAt!) },
              id: { notIn: currentMonitoringEventIds },
            },
            select: { id: true },
          }),
        ]);
        if (
          (latestProbe?.observedAt.toISOString() ?? null) !==
            input.expectedLatestProbeAt ||
          (latestDiscovery
            ? `${latestDiscovery.id}:${latestDiscovery.createdAt.toISOString()}`
            : null) !==
            (incident.course.automationDiscoveries[0]
              ? `${incident.course.automationDiscoveries[0].id}:${incident.course.automationDiscoveries[0].createdAt.toISOString()}`
              : null) ||
          (latestDiscovery?.createdAt.toISOString() ?? null) !==
            input.expectedLatestDiscoveryAt ||
          (exactEvidenceRecoveryRequested &&
            ((latestProbe?.id ?? null) !== input.expectedLatestProbeId ||
              (latestDiscovery?.id ?? null) !==
                input.expectedLatestDiscoveryId)) ||
          unexpectedCurrentCycleEntry ||
          unexpectedCurrentCycleRequest ||
          unexpectedMonitoringEvent
        ) {
          return { admitted: false as const };
        }
        if (
          latestProbe &&
          !(await lockExactCourseProbeEvidence(transaction, latestProbe))
        ) {
          return { admitted: false as const };
        }
        if (
          latestDiscovery &&
          !(await lockExactCourseAutomationDiscoveryEvidence(
            transaction,
            latestDiscovery,
          ))
        ) {
          return { admitted: false as const };
        }
      }

      if (requestlessStaleOwnershipRecoveryRequested) {
        const staleRecovery = requestlessStaleOwnershipRecovery!;
        const campaignAuditUnchanged =
          await transaction.automationRun.updateMany({
            where: {
              id: input.campaignRunId,
              promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
              status: "RUNNING",
              completedAt: null,
              audit: {
                equals: descendantCampaignRun!.audit as Prisma.InputJsonValue,
              },
            },
            data: { status: "RUNNING" },
          });
        if (campaignAuditUnchanged.count !== 1) {
          return { admitted: false as const };
        }
        const batchUnchanged = await transaction.courseSupportBatch.updateMany({
          where: {
            id: staleRecovery.batchFence.id,
            status: staleRecovery.batchFence.status as CourseSupportBatchStatus,
            revision: staleRecovery.batchFence.revision,
            ownerAutomationRunId: staleRecovery.batchFence.ownerAutomationRunId,
            baseSha: staleRecovery.batchFence.baseSha,
            releaseSha: null,
            deployedAt: null,
            recheckDispatchKey: null,
            recheckDispatchStartedAt: null,
            recheckDispatchedAt: null,
            completedAt: staleRecovery.batchFence.completedAt,
            updatedAt: staleRecovery.batchFence.updatedAt,
            summary: {
              equals: staleRecovery.batchFence.summary as Prisma.InputJsonValue,
            },
          },
          data: {
            revision: { increment: 0 },
            updatedAt: staleRecovery.batchFence.updatedAt,
          },
        });
        if (batchUnchanged.count !== 1) {
          return { admitted: false as const };
        }
        const batchIncidentUnchanged =
          await transaction.courseSupportBatchIncident.updateMany({
            where: {
              id: staleRecovery.batchIncidentFence.id,
              batchId: staleRecovery.batchIncidentFence.batchId,
              incidentId: staleRecovery.batchIncidentFence.incidentId,
              courseId: staleRecovery.batchIncidentFence.courseId,
              cycle: staleRecovery.batchIncidentFence.cycle,
              result: staleRecovery.batchIncidentFence
                .result as CourseSupportBatchIncidentResult,
              preProbeId: staleRecovery.probeFence?.id ?? null,
              postProbeId: null,
              proofSnapshot: { equals: Prisma.DbNull },
              verifiedIncidentUpdatedAt: null,
              verifiedAt: null,
              createdAt: staleRecovery.batchIncidentFence.createdAt,
              updatedAt: staleRecovery.batchIncidentFence.updatedAt,
            },
            data: { updatedAt: staleRecovery.batchIncidentFence.updatedAt },
          });
        if (batchIncidentUnchanged.count !== 1) {
          return { admitted: false as const };
        }
        const ownerRunUnchanged = await transaction.automationRun.updateMany({
          where: {
            id: staleRecovery.ownerRunFence.id,
            promptVersion: staleRecovery.ownerRunFence.promptVersion,
            kind: "COURSE_SUPPORT",
            status: "COMPLETED",
            runtimeVersion: staleRecovery.ownerRunFence.runtimeVersion,
            completedAt: staleRecovery.ownerRunFence.completedAt,
            outcome: staleRecovery.ownerRunFence.outcome,
            notes: staleRecovery.ownerRunFence.notes,
          },
          data: {
            status: "COMPLETED",
            outcome: staleRecovery.ownerRunFence.outcome,
          },
        });
        if (ownerRunUnchanged.count !== 1) {
          return { admitted: false as const };
        }
        const [
          unexpectedCurrentCycleEntry,
          lateRecoveryMarker,
          lateProbe,
          lateDiscovery,
        ] = await Promise.all([
          transaction.courseSupportBatchIncident.findFirst({
            where: {
              incidentId: incident.id,
              cycle: incident.cycle,
              id: { not: staleRecovery.batchIncidentFence.id },
            },
            select: { id: true },
          }),
          transaction.courseMonitoringEvent.findFirst({
            where: {
              incidentId: incident.id,
              eventType: "REVALIDATION_REQUESTED",
              source: "COURSE_SUPPORT_RESPONDER",
              AND: [
                {
                  audit: {
                    path: ["action"],
                    equals:
                      "parked_cohort_requestless_stale_ownership_recovery",
                  },
                },
                { audit: { path: ["cycle"], equals: incident.cycle } },
              ],
            },
            select: { id: true },
          }),
          transaction.courseProbe.findFirst({
            where: { courseId: input.courseId, teeSearch: { mode: "OUTDOOR" } },
            orderBy: [{ observedAt: "desc" }, { id: "desc" }],
            select: { id: true, courseId: true, observedAt: true },
          }),
          transaction.courseAutomationDiscovery.findFirst({
            where: { courseId: input.courseId },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, courseId: true, createdAt: true },
          }),
        ]);
        if (
          unexpectedCurrentCycleEntry ||
          lateRecoveryMarker ||
          (staleRecovery.probeFence
            ? !lateProbe ||
              lateProbe.id !== staleRecovery.probeFence.id ||
              lateProbe.courseId !== staleRecovery.probeFence.courseId ||
              lateProbe.observedAt.getTime() !==
                staleRecovery.probeFence.observedAt.getTime()
            : lateProbe !== null) ||
          (staleRecovery.discoveryFence
            ? !lateDiscovery ||
              lateDiscovery.id !== staleRecovery.discoveryFence.id ||
              lateDiscovery.courseId !==
                staleRecovery.discoveryFence.courseId ||
              lateDiscovery.createdAt.getTime() !==
                staleRecovery.discoveryFence.createdAt.getTime()
            : lateDiscovery !== null)
        ) {
          return { admitted: false as const };
        }
        if (
          staleRecovery.probeFence &&
          !(await lockExactCourseProbeEvidence(
            transaction,
            staleRecovery.probeFence,
          ))
        ) {
          return { admitted: false as const };
        }
        if (
          staleRecovery.discoveryFence &&
          !(await lockExactCourseAutomationDiscoveryEvidence(
            transaction,
            staleRecovery.discoveryFence,
          ))
        ) {
          return { admitted: false as const };
        }
      }
      if (!exactEvidenceRecoveryRequested) {
        for (const request of sameCycleRecoveryHistory!.requestFences) {
          const requestUnchanged =
            await transaction.courseSupportVerificationRequest.updateMany({
              where: {
                id: request.id,
                batchIncidentId: request.batchIncidentId,
                courseId: request.courseId,
                releaseSha: request.releaseSha,
                providerSnapshotFingerprint:
                  request.providerSnapshotFingerprint,
                providerSnapshotAt: request.providerSnapshotAt,
                discoveryAttemptedAt: request.discoveryAttemptedAt,
                discoveryVerifiedAt: request.discoveryVerifiedAt,
                createdAt: request.createdAt,
                updatedAt: request.updatedAt,
                status: request.status,
                revision: request.revision,
                attemptCount: request.attemptCount,
                workflowRunId: request.workflowRunId,
                startedAt: request.startedAt,
                outcome: request.outcome,
                failureClass: request.failureClass,
                evidence:
                  request.evidence === null
                    ? // Prisma reads both database NULL (new requests) and JSON
                      // null (claimed/reset requests) as JavaScript null. Both
                      // mean no material evidence in the campaign digest.
                      { equals: Prisma.AnyNull }
                    : { equals: request.evidence as Prisma.InputJsonValue },
                lastError: request.lastError,
              },
              data: { updatedAt: request.updatedAt },
            });
          if (requestUnchanged.count !== 1) {
            return { admitted: false as const };
          }
        }
        for (const absentRequest of sameCycleRecoveryHistory!
          .absentRequestFences) {
          const lateRequest =
            await transaction.courseSupportVerificationRequest.findFirst({
              where: { batchIncidentId: absentRequest.batchIncidentId },
              select: { id: true },
            });
          if (lateRequest) {
            return { admitted: false as const };
          }
        }
      }

      const action = sameCycleRecoveryAction!;
      if (startedLocalReaderContinuationRequested) {
        const expectedReader = readerReadiness!;
        const lockedAgents = await transaction.$queryRaw<
          Array<{
            deviceId: string;
            readerVersion: string;
            buildId: string;
            capabilities: unknown;
            lastSeenAt: Date;
          }>
        >(Prisma.sql`
          SELECT "deviceId", "readerVersion", "buildId", "capabilities", "lastSeenAt"
          FROM "LocalReaderAgent"
          WHERE "deviceId" = ${expectedReader.deviceId}
          FOR SHARE
        `);
        const currentReader = assessParkedCourseStartedLocalReaderReadiness({
          course: incident.course,
          agents: lockedAgents,
          now: await getCourseMonitoringDatabaseNow(transaction),
        });
        // Heartbeat timestamps may advance, but the authorized capability and
        // parser must remain identical and fresh under database time.
        if (
          !currentReader ||
          currentReader.deviceId !== expectedReader.deviceId ||
          currentReader.readerVersion !== expectedReader.readerVersion ||
          currentReader.buildId !== expectedReader.buildId ||
          currentReader.capabilitiesFingerprint !==
            expectedReader.capabilitiesFingerprint ||
          currentReader.requiredCapabilityKey !==
            expectedReader.requiredCapabilityKey ||
          currentReader.requiredParserVersion !==
            expectedReader.requiredParserVersion
        ) {
          return { admitted: false as const };
        }
        const finalEligibilityAt = await getCourseMonitoringDatabaseNow(transaction);
        const [activeSearch, activeRequest, activeReaderJob] = await Promise.all([
          transaction.coursePreference.findFirst({
            where: { courseId: input.courseId, teeSearch: { status: "ACTIVE", mode: "OUTDOOR" } },
            select: { id: true },
          }),
          transaction.courseSupportVerificationRequest.findFirst({
            where: {
              courseId: input.courseId,
              OR: [
                { status: { in: ["QUEUED", "CHECKING"] } },
                {
                  status: "RETRYABLE_FAILED",
                  batchIncident: { batch: { completedAt: null } },
                },
              ],
            },
            select: { id: true },
          }),
          transaction.localReaderJob.findFirst({
            where: {
              courseId: input.courseId,
              status: { in: ["PENDING", "LEASED"] },
              jobExpiresAt: { gt: finalEligibilityAt },
            },
            select: { id: true },
          }),
        ]);
        if (activeSearch || activeRequest || activeReaderJob) {
          return { admitted: false as const };
        }
        if (startedLocalReaderContinuation?.readerEvidenceRenewal) {
          const proof = startedLocalReaderContinuation.readerEvidenceRenewal;
          const lockedJobs = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id" FROM "LocalReaderJob" WHERE "id" = ${proof.historicalJobId} FOR UPDATE
          `);
          if (lockedJobs.length !== 1 || lockedJobs[0]!.id !== proof.historicalJobId) return { admitted: false as const };
          const rederived = assessParkedCourseStartedLocalReaderContinuation({
            captured: descendantCapturedMember!, current: currentCampaignMember!, capturedAt: campaignCapturedAt!,
            campaignRunId: input.campaignRunId, campaignMembershipDigest: input.campaignMembershipDigest,
            currentRuntimeVersion: input.currentRuntimeVersion!, now: await getCourseMonitoringDatabaseNow(transaction),
            activeSearchCount: activeRealSearchCount, readerReadiness: currentReader,
            readerRenewalJobs: await readParkedCourseStartedLocalReaderRenewalJobs(transaction, currentCampaignMember!),
          });
          if (!rederived || rederived.continuationDigest !== startedLocalReaderContinuation.continuationDigest) return { admitted: false as const };
        }
      }
      // This permission belongs to one unfinished stage, not one deployment or
      // campaign label. A new release must never mint another continuation.
      const idempotencyKey = startedLocalReaderContinuationRequested
        ? `course-support-started-local-reader-continuation:${incident.id}:${incident.cycle}:LOCAL_READER`
        : stageContinuationRequested
          ? `course-support-incomplete-stage:${input.campaignRunId}:${incident.id}:${incident.cycle}:${currentPlaybookAssessment!.nextStage}:${currentPlaybookAssessment!.stages.find(stage => stage.stage === currentPlaybookAssessment!.nextStage)!.attemptCount}`
        : `course-support-${action.replaceAll("_", "-")}:${input.campaignRunId}:${incident.id}:${incident.cycle}`;
      const incidentUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            courseId: input.courseId,
            cycle: incident.cycle,
            revision: incident.revision,
            status: "NEEDS_HUMAN",
            humanReviewReason: "AUTOMATION_STALLED",
            kind: input.expectedKind,
            providerFamilyKey: input.expectedProviderFamilyKey,
            failureClass: input.expectedFailureClass,
            failureFingerprint: input.expectedFailureFingerprint,
            activeBatchId: null,
            nextAttemptAt: null,
            resolution: null,
            resolvedAt: null,
            resolutionMessage: null,
            resolutionNotifiedAt: null,
            decisionActorId: null,
            decisionAt: null,
            decisionNote: null,
            decisionEvidenceUrl: null,
            decisionIdempotencyKey: null,
          },
          data: {
            status: "AUTO_INVESTIGATING",
            escalationDeadlineAt: getCourseMonitoringEscalationDeadline(
              now,
              activeRealSearchCount,
            ),
            humanReviewReason: null,
            nextReminderAt: null,
            nextAttemptAt: now,
            nextAction: stageContinuationRequested
              ? "Continue the unfinished stage once without resetting the current cycle or retained attempts."
              : startedLocalReaderContinuationRequested
              ? "Continue the unfinished signed local-reader stage once, preserving the current cycle and all earlier evidence."
              : incompletePlaybookRecoveryRequested
              ? "Continue the current campaign cycle at the next incomplete ordered-playbook stage."
              : failureRefinementIncompletePlaybookRecoveryRequested
                ? "Continue the first campaign cycle at the next incomplete stage after preserving its refined failure evidence."
                : postMarkerIncompletePlaybookRecoveryRequested
                  ? "Continue the unfinished rendered-browser stage on the newer exact runtime without discarding current-cycle evidence."
                  : descendantIncompletePlaybookRecoveryRequested
                    ? "Continue the material-handoff descendant at its next incomplete ordered-playbook stage."
                    : requestlessStaleOwnershipRecoveryRequested
                      ? "Resume the current campaign cycle because stale endpoint ownership parked before any provider request or execution evidence existed."
                      : sameIdentityMaterialChangeIncompleteRecoveryRequested
                        ? "Continue the exact same-identity material-change cycle at its next incomplete ordered-playbook stage."
                        : "Retry provider verification in the current material-change cycle because prior orchestration never began execution.",
            revision: { increment: 1 },
          },
        });
      if (incidentUpdated.count !== 1) {
        return { admitted: false as const };
      }
      const statusUpdated = await transaction.courseMonitoringStatus.updateMany(
        {
          where: {
            courseId: input.courseId,
            revision: status.revision,
            state: "ENGINEERING_VERIFICATION_NEEDED",
            failureFingerprint: input.expectedMonitoringFailureFingerprint,
            nextAutomaticAttemptAt: null,
            revalidationRequestedAt: null,
          },
          data: {
            state: "AUTO_INVESTIGATING",
            failureFingerprint: input.expectedFailureFingerprint,
            firstDegradedAt: now,
            nextAutomaticAttemptAt: now,
            revalidationRequestedAt: now,
            stateChangedAt: now,
            revision: { increment: 1 },
          },
        },
      );
      if (statusUpdated.count !== 1) {
        throw new Error(
          "The monitoring state changed during same-cycle campaign recovery.",
        );
      }
      await transaction.courseMonitoringEvent.create({
        data: {
          courseId: input.courseId,
          incidentId: incident.id,
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          fromState: "ENGINEERING_VERIFICATION_NEEDED",
          toState: "AUTO_INVESTIGATING",
          failureFingerprint: input.expectedFailureFingerprint,
          message: startedLocalReaderContinuationRequested
            ? "The responder continued one unfinished local-reader stage with a currently compatible reader; fresh course-specific execution is still required."
            : incompletePlaybookRecoveryRequested
            ? "The responder resumed the next incomplete playbook stage without discarding current-cycle evidence."
            : failureRefinementIncompletePlaybookRecoveryRequested
              ? "The responder resumed the next incomplete stage after preserving the first campaign cycle's refined failure evidence."
              : postMarkerIncompletePlaybookRecoveryRequested
                ? "The responder resumed the unfinished rendered-browser stage once on a newer exact runtime."
                : descendantIncompletePlaybookRecoveryRequested
                  ? "The responder resumed the next incomplete playbook stage in the exact campaign material-handoff descendant."
                  : requestlessStaleOwnershipRecoveryRequested
                    ? "The responder resumed the exact requestless campaign member after stale endpoint ownership parked it without execution."
                    : sameIdentityMaterialChangeIncompleteRecoveryRequested
                      ? "The responder resumed the next incomplete playbook stage in the exact same-identity operator material-change cycle."
                      : "The responder retried current-cycle orchestration without discarding the operator material-change evidence.",
          idempotencyKey,
          occurredAt: now,
          audit: {
            action,
            admissionMode: input.admissionMode,
            ...(stageContinuationRequested ? {
              playbookStageAttemptCount: currentPlaybookAssessment!.stages.find(stage => stage.stage === currentPlaybookAssessment!.nextStage)!.attemptCount,
            } : {}),
            campaignRunId: input.campaignRunId,
            campaignMembershipDigest: input.campaignMembershipDigest,
            capturedCycle: input.capturedCycle,
            cycle: incident.cycle,
            sameCycleRecoveryHistoryDigest:
              input.expectedSameCycleRecoveryHistoryDigest,
            ...(startedLocalReaderContinuation
              ? {
                  continuationDigest:
                    startedLocalReaderContinuation.continuationDigest,
                  priorCycle: incident.cycle,
                  playbookStageStatus: "STARTED",
                  proofBasis: startedLocalReaderContinuation.proofBasis,
                  priorRequestOutcome: startedLocalReaderContinuation.priorRequestOutcome,
                  priorRequestProviderExecution: startedLocalReaderContinuation.priorRequestProviderExecution,
                  ...(startedLocalReaderContinuation.readerEvidenceRenewal
                    ? { readerEvidenceRenewal: startedLocalReaderContinuation.readerEvidenceRenewal } : {}),
                }
              : {}),
            descendantLineageDigest: descendantLineage?.lineageDigest ?? null,
            descendantHandoffCount: descendantLineage?.handoffCount ?? null,
            failureRefinementLineageDigest:
              failureRefinementIncompletePlaybookRecovery?.lineageDigest ??
              null,
            failureRefinementEventCount:
              failureRefinementIncompletePlaybookRecovery?.refinementEventCount ??
              null,
            materialChangeLineageDigest:
              sameIdentityMaterialChangeIncompleteRecovery?.lineage
                .lineageDigest ?? null,
            batchCount: sameCycleRecoveryHistory!.batchCount,
            startedRequestCount:
              failureRefinementIncompletePlaybookRecoveryRequested ||
              sameIdentityMaterialChangeIncompleteRecoveryRequested ||
              postMarkerIncompletePlaybookRecoveryRequested ||
              startedLocalReaderContinuationRequested ||
              descendantIncompletePlaybookRecoveryRequested
                ? sameCycleRecoveryHistory!.startedRequestCount
                : null,
            priorRecoveryMarkerDigest:
              postMarkerIncompletePlaybookRecovery?.priorRecoveryMarkerDigest ??
              null,
            priorRecoveryRuntimeVersion:
              postMarkerIncompletePlaybookRecovery?.priorRecoveryRuntimeVersion ??
              null,
            failedRuntimeVersions:
              postMarkerIncompletePlaybookRecovery?.failedRuntimeVersions ??
              null,
            postMarkerHistoryDigest:
              postMarkerIncompletePlaybookRecovery?.postMarkerHistoryDigest ??
              null,
            postMarkerBatchCount:
              postMarkerIncompletePlaybookRecovery?.postMarkerBatchCount ??
              null,
            postMarkerRequestCount:
              postMarkerIncompletePlaybookRecovery?.postMarkerRequestCount ??
              null,
            providerSnapshotFingerprint:
              input.expectedProviderSnapshotFingerprint,
            attemptLedgerFingerprint: input.expectedAttemptLedgerFingerprint,
            latestProbeAt: input.expectedLatestProbeAt,
            latestDiscoveryAt: input.expectedLatestDiscoveryAt,
            latestProbeId: input.expectedLatestProbeId ?? null,
            latestDiscoveryId: input.expectedLatestDiscoveryId ?? null,
            playbookNextStage: input.expectedPlaybookNextStage,
            playbookCompletedStageCount:
              input.expectedPlaybookCompletedStageCount,
            supersededEndpointId:
              sameIdentityMaterialChangeIncompleteRecoveryRequested ||
              startedLocalReaderContinuationRequested ||
              postMarkerIncompletePlaybookRecoveryRequested
                ? automationStalledEndpoint!.id
                : null,
            supersededEndpointAt:
              sameIdentityMaterialChangeIncompleteRecoveryRequested ||
              startedLocalReaderContinuationRequested ||
              postMarkerIncompletePlaybookRecoveryRequested
                ? automationStalledEndpoint!.occurredAt.toISOString()
                : null,
            recoveryRuntimeVersion: input.currentRuntimeVersion ?? null,
            abandonedBaseRuntime:
              requestlessStaleOwnershipRecovery?.abandonedBaseRuntime ?? null,
            requestCount:
              requestlessStaleOwnershipRecoveryRequested ||
              startedLocalReaderContinuationRequested ||
              descendantIncompletePlaybookRecoveryRequested
                ? sameCycleRecoveryHistory!.requestCount
                : null,
            zeroProgressOrchestrationOnly:
              descendantIncompletePlaybookRecoveryRequested &&
              currentPlaybookAssessment!.completedStages.length === 0
                ? true
                : null,
            releaseEvidenceAbsent:
              requestlessStaleOwnershipRecoveryRequested ||
              (descendantIncompletePlaybookRecoveryRequested &&
                currentPlaybookAssessment!.completedStages.length === 0)
                ? true
                : null,
            executionEvidenceAbsent:
              requestlessStaleOwnershipRecoveryRequested ||
              (descendantIncompletePlaybookRecoveryRequested &&
                currentPlaybookAssessment!.completedStages.length === 0)
                ? true
                : null,
            capturedIncidentRevision: input.capturedRevision,
            capturedMonitoringRevision: input.capturedMonitoringRevision,
            recoveredIncidentRevision: incident.revision,
            recoveredMonitoringRevision: status.revision,
            activeDemandAtRecovery: activeRealSearchCount > 0,
            sameCycleRecovery: true,
            oneShot: true,
            preservesAttemptLedger: true,
            preservesAttemptCounts: true,
            preservesAttemptTimestamps: true,
            preservesOperatorEvidence: true,
            preservesImmutableCampaignAudit: true,
            campaign: {
              kind: "PARKED_COHORT",
              runId: input.campaignRunId,
              membershipDigest: input.campaignMembershipDigest,
              cycle: incident.cycle,
            },
            customerDataIncluded: false,
          },
        },
      });
      return {
        admitted: true as const,
        incidentId: incident.id,
        courseId: input.courseId,
        cycle: incident.cycle,
      };
    }

    if (zeroExecutionRecoveryRequested) {
      for (const request of zeroExecutionHistory!.requestFences) {
        const requestUnchanged =
          await transaction.courseSupportVerificationRequest.updateMany({
            where: {
              id: request.id,
              batchIncidentId: request.batchIncidentId,
              releaseSha: request.releaseSha,
              status: request.status,
              revision: request.revision,
              attemptCount: request.attemptCount,
              startedAt: null,
              outcome: request.outcome,
              failureClass: request.failureClass,
              lastError: request.lastError,
            },
            data: { revision: { increment: 0 } },
          });
        if (requestUnchanged.count !== 1) {
          return { admitted: false as const };
        }
      }
      for (const absentRequest of zeroExecutionHistory!.absentRequestFences) {
        const lateRequest =
          await transaction.courseSupportVerificationRequest.findFirst({
            where: {
              batchIncidentId: absentRequest.batchIncidentId,
              releaseSha: absentRequest.releaseSha,
            },
            select: { id: true },
          });
        if (lateRequest) {
          return { admitted: false as const };
        }
      }
      const idempotencyKey = `course-support-parked-cohort-zero-execution:${input.campaignRunId}:${incident.id}:${incident.cycle}`;
      const incidentUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            courseId: input.courseId,
            cycle: incident.cycle,
            revision: incident.revision,
            status: "NEEDS_HUMAN",
            humanReviewReason: "AUTOMATION_STALLED",
            kind: input.expectedKind,
            providerFamilyKey: input.expectedProviderFamilyKey,
            failureClass: input.expectedFailureClass,
            failureFingerprint: input.expectedFailureFingerprint,
            activeBatchId: null,
            nextAttemptAt: null,
            resolution: null,
            resolvedAt: null,
            resolutionMessage: null,
            resolutionNotifiedAt: null,
            decisionActorId: null,
            decisionAt: null,
            decisionNote: null,
            decisionEvidenceUrl: null,
            decisionIdempotencyKey: null,
          },
          data: {
            status: "AUTO_INVESTIGATING",
            lastAttemptAt: null,
            attemptCount: 0,
            escalationDeadlineAt: getCourseMonitoringEscalationDeadline(
              now,
              activeRealSearchCount,
            ),
            humanReviewReason: null,
            nextReminderAt: null,
            nextAttemptAt: now,
            nextAction:
              "Resume the current campaign cycle because its prior provider verification never began execution.",
            ownerNotifiedAt: null,
            escalatedAt: null,
            escalationNotifiedAt: null,
            revision: { increment: 1 },
          },
        });
      if (incidentUpdated.count !== 1) {
        return { admitted: false as const };
      }
      const statusUpdated = await transaction.courseMonitoringStatus.updateMany(
        {
          where: {
            courseId: input.courseId,
            revision: status.revision,
            state: "ENGINEERING_VERIFICATION_NEEDED",
            failureFingerprint: input.expectedMonitoringFailureFingerprint,
            nextAutomaticAttemptAt: null,
            revalidationRequestedAt: null,
          },
          data: {
            state: "AUTO_INVESTIGATING",
            failureFingerprint: input.expectedFailureFingerprint,
            firstDegradedAt: now,
            nextAutomaticAttemptAt: now,
            revalidationRequestedAt: now,
            stateChangedAt: now,
            revision: { increment: 1 },
          },
        },
      );
      if (statusUpdated.count !== 1) {
        throw new Error(
          "The monitoring state changed during zero-execution campaign recovery.",
        );
      }
      await transaction.courseMonitoringEvent.create({
        data: {
          courseId: input.courseId,
          incidentId: incident.id,
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          fromState: "ENGINEERING_VERIFICATION_NEEDED",
          toState: "AUTO_INVESTIGATING",
          failureFingerprint: input.expectedFailureFingerprint,
          message:
            "The responder resumed one campaign member whose prior provider verification never began execution.",
          idempotencyKey,
          occurredAt: now,
          audit: {
            action: "parked_cohort_zero_execution_recovery",
            campaignRunId: input.campaignRunId,
            campaignMembershipDigest: input.campaignMembershipDigest,
            capturedCycle: input.capturedCycle,
            cycle: incident.cycle,
            zeroExecutionHistoryDigest:
              input.expectedZeroExecutionHistoryDigest,
            recoveryRuntimeVersion: input.currentRuntimeVersion,
            capturedIncidentRevision: input.capturedRevision,
            capturedMonitoringRevision: input.capturedMonitoringRevision,
            recoveredIncidentRevision: incident.revision,
            recoveredMonitoringRevision: status.revision,
            activeDemandAtRecovery: activeRealSearchCount > 0,
            sameCycleRecovery: true,
            oneShot: true,
            customerDataIncluded: false,
          },
        },
      });
      return {
        admitted: true as const,
        incidentId: incident.id,
        courseId: input.courseId,
        cycle: incident.cycle,
      };
    }

    const nextCycle = incident.cycle + 1;
    const idempotencyKey = exactRuntimeSourceCycleRecoveryRequested
      ? `course-support-parked-cohort-exact-runtime-source-cycle:${input.campaignRunId}:${incident.id}:${nextCycle}:${input.currentRuntimeVersion}`
      : `course-support-parked-cohort:${input.campaignRunId}:${incident.id}:${nextCycle}`;
    const incidentUpdated = await transaction.courseSupportIncident.updateMany({
      where: {
        id: incident.id,
        courseId: input.courseId,
        cycle: incident.cycle,
        revision: incident.revision,
        status: "NEEDS_HUMAN",
        humanReviewReason: "AUTOMATION_STALLED",
        kind: input.expectedKind,
        providerFamilyKey: input.expectedProviderFamilyKey,
        failureClass: input.expectedFailureClass,
        failureFingerprint: input.expectedFailureFingerprint,
        activeBatchId: null,
        nextAttemptAt: null,
        resolution: null,
        resolvedAt: null,
        resolutionMessage: null,
        resolutionNotifiedAt: null,
        decisionActorId: null,
        decisionAt: null,
        decisionNote: null,
        decisionEvidenceUrl: null,
        decisionIdempotencyKey: null,
      },
      data: {
        cycle: { increment: 1 },
        status: "AUTO_INVESTIGATING",
        ...(exactRuntimeSourceCycleRecoveryRequested
          ? {
              occurrenceCount: 1,
              firstSeenAt: now,
              confirmedAt: now,
              lastSeenAt: now,
            }
          : {}),
        lastAttemptAt: null,
        attemptCount: 0,
        escalationDeadlineAt: getCourseMonitoringEscalationDeadline(
          now,
          activeRealSearchCount,
        ),
        humanReviewReason: null,
        nextReminderAt: null,
        nextAttemptAt: now,
        nextAction: exactRuntimeSourceCycleRecoveryRequested
          ? "Run every ordered source and reader stage on one exact deployed runtime."
          : "Run the fresh ordered playbook from official identity through independent confirmation.",
        ownerNotifiedAt: null,
        escalatedAt: null,
        escalationNotifiedAt: null,
        revision: { increment: 1 },
      },
    });
    if (incidentUpdated.count !== 1) {
      return { admitted: false as const };
    }
    const statusUpdated = await transaction.courseMonitoringStatus.updateMany({
      where: {
        courseId: input.courseId,
        revision: status.revision,
        state: "ENGINEERING_VERIFICATION_NEEDED",
        failureFingerprint: input.expectedMonitoringFailureFingerprint,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
      },
      data: {
        state: "AUTO_INVESTIGATING",
        failureFingerprint: input.expectedFailureFingerprint,
        firstDegradedAt: now,
        nextAutomaticAttemptAt: now,
        revalidationRequestedAt: now,
        stateChangedAt: now,
        revision: { increment: 1 },
      },
    });
    if (statusUpdated.count !== 1) {
      throw new Error(
        "The monitoring state changed while a parked-course campaign member was admitted.",
      );
    }
    await transaction.courseMonitoringEvent.create({
      data: {
        courseId: input.courseId,
        incidentId: incident.id,
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        fromState: "ENGINEERING_VERIFICATION_NEEDED",
        toState: "AUTO_INVESTIGATING",
        failureFingerprint: input.expectedFailureFingerprint,
        message: exactRuntimeSourceCycleRecoveryRequested
          ? "The responder opened one fresh campaign cycle so every source and reader stage can execute on one exact deployed runtime."
          : "The responder admitted one parked campaign member to a fresh ordered-playbook cycle.",
        idempotencyKey,
        occurredAt: now,
        audit: exactRuntimeSourceCycleRecoveryRequested
          ? {
              action: "parked_cohort_exact_runtime_source_cycle_recovery",
              admissionMode: input.admissionMode,
              campaignRunId: input.campaignRunId,
              campaignMembershipDigest: input.campaignMembershipDigest,
              capturedCycle: input.capturedCycle,
              priorCycle: incident.cycle,
              cycle: nextCycle,
              exactRuntimeLineageDigest:
                exactRuntimeSourceCycleRecovery!.lineageDigest,
              sameCycleRecoveryHistoryDigest:
                input.expectedSameCycleRecoveryHistoryDigest,
              sourceRuntimeVersion:
                exactRuntimeSourceCycleRecovery!.sourceRuntimeVersion,
              recoveryRuntimeVersion: input.currentRuntimeVersion,
              supersededEndpointId:
                exactRuntimeSourceCycleRecovery!.supersededEndpointId,
              supersededEndpointAt:
                exactRuntimeSourceCycleRecovery!.supersededEndpointAt.toISOString(),
              providerSnapshotFingerprint:
                input.expectedProviderSnapshotFingerprint,
              attemptLedgerFingerprint: input.expectedAttemptLedgerFingerprint,
              latestProbeAt: input.expectedLatestProbeAt,
              latestDiscoveryAt: input.expectedLatestDiscoveryAt,
              latestProbeId: input.expectedLatestProbeId ?? null,
              latestDiscoveryId: input.expectedLatestDiscoveryId ?? null,
              playbookNextStage: input.expectedPlaybookNextStage,
              playbookCompletedStageCount:
                input.expectedPlaybookCompletedStageCount,
              capturedIncidentRevision: input.capturedRevision,
              capturedMonitoringRevision: input.capturedMonitoringRevision,
              recoveredIncidentRevision: incident.revision,
              recoveredMonitoringRevision: status.revision,
              activeDemandAtRecovery: activeRealSearchCount > 0,
              exactRuntimeRequired: true,
              freshCycleRecovery: true,
              sameCycleRecovery: false,
              oneShot: true,
              preservesAttemptLedger: true,
              preservesOperatorEvidence: true,
              preservesImmutableCampaignAudit: true,
              resetsCycleAttemptCounters: true,
              campaign: {
                kind: "PARKED_COHORT",
                runId: input.campaignRunId,
                membershipDigest: input.campaignMembershipDigest,
                cycle: nextCycle,
              },
              customerDataIncluded: false,
            }
          : {
              action: "parked_cohort_admission",
              campaignRunId: input.campaignRunId,
              campaignMembershipDigest: input.campaignMembershipDigest,
              admissionRuntimeVersion: input.currentRuntimeVersion ?? null,
              priorCycle: incident.cycle,
              cycle: nextCycle,
              capturedIncidentRevision: input.capturedRevision,
              capturedMonitoringRevision: input.capturedMonitoringRevision,
              admittedIncidentRevision: incident.revision,
              admittedMonitoringRevision: status.revision,
              activeDemandAtAdmission: activeRealSearchCount > 0,
              preservesPriorAttemptEvents: true,
              customerDataIncluded: false,
            },
      },
    });
    return {
      admitted: true as const,
      incidentId: incident.id,
      courseId: input.courseId,
      cycle: nextCycle,
    };
  })();
}

export async function runSerializedCourseMonitoringWrite<T>(
  courseId: string,
  worker: (transaction: Prisma.TransactionClient) => Promise<T>,
  options?: {
    isolationLevel?: Prisma.TransactionIsolationLevel;
    timeoutMs?: number;
  },
) {
  let lastError: unknown;
  for (
    let attempt = 1;
    attempt <= COURSE_MONITORING_WRITE_ATTEMPTS;
    attempt += 1
  ) {
    try {
      return await prisma.$transaction(
        async (transaction) => {
          await acquireCourseMonitoringWriteLockInTransaction(
            transaction,
            courseId,
          );
          await assertCurrentSearchCheckWrite(transaction);
          const result = await worker(transaction);
          await assertCurrentSearchCheckWrite(transaction);
          return result;
        },
        {
          isolationLevel:
            options?.isolationLevel ??
            Prisma.TransactionIsolationLevel.ReadCommitted,
          timeout: options?.timeoutMs ?? COURSE_MONITORING_WRITE_TIMEOUT_MS,
        },
      );
    } catch (error) {
      lastError = error;
      if (
        !isRetryableCourseMonitoringWriteError(error) ||
        attempt === COURSE_MONITORING_WRITE_ATTEMPTS
      ) {
        throw error;
      }
      await delayCourseMonitoringRetry(attempt * 20);
    }
  }
  throw lastError;
}

export async function runSerializedCourseMonitoringWrites<T>(
  courseIds: readonly string[],
  worker: (transaction: Prisma.TransactionClient) => Promise<T>,
  options?: {
    isolationLevel?: Prisma.TransactionIsolationLevel;
    timeoutMs?: number;
    retryWorker?: boolean;
    skipSearchCheckWriteFence?: boolean;
  },
) {
  const uniqueCourseIds = [...new Set(courseIds)].sort();
  if (uniqueCourseIds.length === 0) {
    throw new Error(
      "At least one course is required for a serialized monitoring write",
    );
  }
  let lastError: unknown;
  for (
    let attempt = 1;
    attempt <= COURSE_MONITORING_WRITE_ATTEMPTS;
    attempt += 1
  ) {
    let workerStarted = false;
    try {
      return await prisma.$transaction(
        async (transaction) => {
          for (const courseId of uniqueCourseIds) {
            await acquireCourseMonitoringWriteLockInTransaction(
              transaction,
              courseId,
            );
          }
          if (!options?.skipSearchCheckWriteFence) {
            await assertCurrentSearchCheckWrite(transaction);
          }
          workerStarted = true;
          const result = await worker(transaction);
          if (!options?.skipSearchCheckWriteFence) {
            await assertCurrentSearchCheckWrite(transaction);
          }
          return result;
        },
        {
          isolationLevel:
            options?.isolationLevel ??
            Prisma.TransactionIsolationLevel.ReadCommitted,
          timeout: options?.timeoutMs ?? COURSE_MONITORING_WRITE_TIMEOUT_MS,
        },
      );
    } catch (error) {
      lastError = error;
      if (
        (workerStarted && options?.retryWorker === false) ||
        !isRetryableCourseMonitoringWriteError(error) ||
        attempt === COURSE_MONITORING_WRITE_ATTEMPTS
      ) {
        throw error;
      }
      await delayCourseMonitoringRetry(attempt * 20);
    }
  }
  throw lastError;
}

export async function acquireCourseMonitoringWriteLockInTransaction(
  transaction: Prisma.TransactionClient,
  courseId: string,
) {
  const query = (
    transaction as Prisma.TransactionClient & {
      $queryRawUnsafe?: <T = unknown>(
        sql: string,
        ...values: unknown[]
      ) => Promise<T>;
    }
  ).$queryRawUnsafe;
  if (!query) {
    return;
  }
  await query.call(
    transaction,
    `WITH acquired AS MATERIALIZED (
       SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))
     )
     SELECT true AS locked FROM acquired`,
    `course-monitoring:${courseId}`,
  );
}

function isRetryableCourseMonitoringWriteError(error: unknown) {
  const code =
    typeof error === "object" && error && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (["P2025", "P2028", "P2034"].includes(code)) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /write conflict|deadlock|transaction.*closed/i.test(message);
}

function delayCourseMonitoringRetry(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

export function createMonitoringReference() {
  return `cm_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

export function createIncidentReference() {
  return `csi_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

export function createCourseMonitoringSafeReference(courseId: string) {
  return `course_${createHash("sha256").update(courseId).digest("hex").slice(0, 12)}`;
}

export function createDeadlineContinuationIdempotencyKey(input: {
  courseId: string;
  incidentId: string;
  cycle: number;
  escalationDeadlineAt: Date | null;
  nextStage: string | null;
  attemptLedgerFingerprint: string;
}) {
  return `course-deadline-continue:${createHash("sha256")
    .update(
      `${input.courseId}:${input.incidentId}:${input.cycle}:${
        input.escalationDeadlineAt?.toISOString() ?? "missing"
      }:${input.nextStage ?? "complete"}:${input.attemptLedgerFingerprint}`,
    )
    .digest("hex")}`;
}

function createAutomationPlaybookAttemptLedgerFingerprint(
  attemptLedger: Prisma.JsonValue | null,
) {
  return createHash("sha256")
    .update(stableCourseProviderExecutionEvidenceValue(attemptLedger))
    .digest("hex");
}

function getCoherentAutomaticRetryAt(input: {
  incidentNextAttemptAt: Date | null;
  statusNextAutomaticAttemptAt: Date | null;
  statusRevalidationRequestedAt: Date | null;
}) {
  const retryAt = input.incidentNextAttemptAt;
  if (
    !retryAt ||
    !input.statusNextAutomaticAttemptAt ||
    !input.statusRevalidationRequestedAt ||
    retryAt.getTime() !== input.statusNextAutomaticAttemptAt.getTime() ||
    retryAt.getTime() !== input.statusRevalidationRequestedAt.getTime()
  ) {
    return null;
  }
  return retryAt;
}

function createDeadlineStallIdempotencyKey(input: {
  courseId: string;
  incidentId: string;
  cycle: number;
  escalationDeadlineAt: Date | null;
}) {
  return `course-deadline-stalled:${createHash("sha256")
    .update(
      `${input.courseId}:${input.incidentId}:${input.cycle}:${
        input.escalationDeadlineAt?.toISOString() ?? "missing"
      }`,
    )
    .digest("hex")}`;
}

function asMonitoringJsonRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseMonitoringAutomationRunNotes(value: string | null | undefined) {
  if (!value) {
    return {} as Record<string, unknown>;
  }
  try {
    return asMonitoringJsonRecord(JSON.parse(value) as unknown);
  } catch {
    return {} as Record<string, unknown>;
  }
}

function normalizeReadPath(value: string) {
  const normalized = value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9:_-]/gu, "_")
    .slice(0, 80);
  return normalized || "UNKNOWN_PUBLIC_READ";
}

function sanitizeMonitoringMessage(value: string | null | undefined) {
  if (!value?.trim()) {
    return undefined;
  }
  return sanitizeResponderText(value).slice(0, 500);
}

const SAFE_EXACT_EVIDENCE_FRAGMENT = /^#[a-z][a-z0-9_.:-]{0,199}$/iu;
const SENSITIVE_EXACT_EVIDENCE_FRAGMENT =
  /(?:^|[#_.:-])(?:access[-_]?token|api[-_]?key|auth(?:orization)?[-_]?code|credential|id[-_]?token|password|recipient|secret|session|signature)(?:$|[#_.:-])/iu;

export function sanitizeEvidenceUrl(value: string | null | undefined) {
  return sanitizeEvidenceUrlWithFragmentPolicy(value, false);
}

export function sanitizeExactEvidenceUrl(value: string | null | undefined) {
  return sanitizeEvidenceUrlWithFragmentPolicy(value, true);
}

function sanitizeEvidenceUrlWithFragmentPolicy(
  value: string | null | undefined,
  preserveSafeFragment: boolean,
) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) {
      return null;
    }
    if (
      [...url.searchParams.keys()].some((key) =>
        /(?:token|secret|signature|credential|password|authorization|session|email|recipient|api[_-]?key|code)/iu.test(
          key,
        ),
      )
    ) {
      return null;
    }
    if (preserveSafeFragment && url.hash) {
      if (
        !SAFE_EXACT_EVIDENCE_FRAGMENT.test(url.hash) ||
        SENSITIVE_EXACT_EVIDENCE_FRAGMENT.test(url.hash)
      ) {
        return null;
      }
    } else {
      url.hash = "";
    }
    const serialized = url.toString();
    return serialized.length <= 1000 ? serialized : null;
  } catch {
    return null;
  }
}

function normalizeRuntimeVersion(value: string | null | undefined) {
  const normalized = value?.trim();
  return normalized ? normalized.slice(0, 100) : null;
}

function getAutomaticDeploymentSha(
  source: CourseMonitoringEventSource,
  runtimeVersion: string | null | undefined,
) {
  return source === "SEARCH_WORKFLOW" || source === "RECOVERY_CRON"
    ? normalizeDeploymentSha(runtimeVersion)
    : null;
}

function normalizeDeploymentSha(value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase();
  return normalized && /^[a-f0-9]{7,40}$/u.test(normalized) ? normalized : null;
}

function normalizeMonitoringIdempotencyKey(value: string | null | undefined) {
  const normalized = value?.trim();
  if (!normalized) {
    return null;
  }
  if (
    normalized.length < 16 ||
    normalized.length > 100 ||
    !/^[A-Za-z0-9:_-]+$/u.test(normalized)
  ) {
    throw new Error("The playbook idempotency key is invalid.");
  }
  return normalized;
}

type SearchWorkflowMonitoringRetryStatus = {
  courseId: string;
  state: CourseMonitoringState;
  nextAutomaticAttemptAt: Date | null;
};

type SearchWorkflowMonitoringRetryIncident = {
  courseId: string;
  status: "AUTO_INVESTIGATING" | "NEEDS_HUMAN" | "RESOLVED";
  humanReviewReason: CourseHumanReviewReason | null;
  escalationDeadlineAt: Date | null;
};

export function selectSearchWorkflowMonitoringRetryAt(input: {
  statuses: SearchWorkflowMonitoringRetryStatus[];
  incidents?: SearchWorkflowMonitoringRetryIncident[];
  transientRetryCourseIds: string[];
  now: Date;
}) {
  const statusByCourseId = new Map(
    input.statuses.map((status) => [status.courseId, status] as const),
  );
  const candidates = input.statuses.flatMap((status) => {
    if (
      !status.nextAutomaticAttemptAt ||
      ![
        "DEGRADED_RETRYING",
        "ENGINEERING_VERIFICATION_NEEDED",
        "REVALIDATING_FINAL",
      ].includes(status.state)
    ) {
      return [];
    }
    return [
      status.nextAutomaticAttemptAt > input.now
        ? status.nextAutomaticAttemptAt
        : status.state === "DEGRADED_RETRYING"
          ? input.now
          : new Date(input.now.getTime() + FIRST_FAILURE_RETRY_MS),
    ];
  });
  for (const incident of input.incidents ?? []) {
    if (
      incident.status === "AUTO_INVESTIGATING" &&
      !incident.humanReviewReason &&
      incident.escalationDeadlineAt &&
      incident.escalationDeadlineAt > input.now
    ) {
      candidates.push(incident.escalationDeadlineAt);
    }
  }

  const needsTransientRetry = input.transientRetryCourseIds.some((courseId) => {
    const status = statusByCourseId.get(courseId);
    return (
      !status ||
      status.state === "UNKNOWN" ||
      status.state === "HEALTHY" ||
      (status.state === "DEGRADED_RETRYING" && !status.nextAutomaticAttemptAt)
    );
  });
  if (needsTransientRetry) {
    candidates.push(new Date(input.now.getTime() + FIRST_FAILURE_RETRY_MS));
  }

  candidates.sort((left, right) => left.getTime() - right.getTime());
  return candidates[0] ?? null;
}

export async function getCourseMonitoringRetryAt(
  courseIds: string[],
  options?: {
    transientRetryCourseIds?: string[];
    now?: Date;
  },
) {
  const transientRetryCourseIds = [
    ...new Set(options?.transientRetryCourseIds ?? []),
  ];
  const uniqueCourseIds = [
    ...new Set([...courseIds, ...transientRetryCourseIds]),
  ];
  if (uniqueCourseIds.length === 0 || !hasMonitoringModels(prisma)) {
    return null;
  }
  const [statuses, incidents] = await Promise.all([
    prisma.courseMonitoringStatus.findMany({
      where: {
        courseId: { in: uniqueCourseIds },
      },
      select: {
        courseId: true,
        state: true,
        nextAutomaticAttemptAt: true,
      },
    }),
    prisma.courseSupportIncident.findMany({
      where: {
        courseId: { in: uniqueCourseIds },
        status: "AUTO_INVESTIGATING",
        humanReviewReason: null,
        escalationDeadlineAt: { not: null },
      },
      select: {
        courseId: true,
        status: true,
        humanReviewReason: true,
        escalationDeadlineAt: true,
      },
    }),
  ]);
  return selectSearchWorkflowMonitoringRetryAt({
    statuses,
    incidents,
    transientRetryCourseIds,
    now: options?.now ?? new Date(),
  });
}

function hasMonitoringModels(client: typeof prisma) {
  const partial = client as unknown as {
    courseMonitoringStatus?: unknown;
    courseMonitoringEvent?: unknown;
  };
  return Boolean(
    partial.courseMonitoringStatus && partial.courseMonitoringEvent,
  );
}
