import {
  inspectLatestParkedCourseCampaign,
  parseParkedCourseCampaignAudit,
  type ParkedCourseCampaignDatabase,
} from "@/lib/automation/course-support-campaign";
import { prisma } from "@/lib/prisma";

const ROLLING_HUMAN_REVIEW_DAYS = 30;
const HUMAN_REVIEW_TARGET_PERCENT = 5;
const AUTOMATIC_RESOLUTION_TARGET_PERCENT = 95;
const CAMPAIGN_RESOLUTION_DEADLINE_MS = 24 * 60 * 60 * 1000;
const FUTURE_UNFAMILIAR_COURSE_WINDOW_DAYS = 30;

export type CampaignInspection = NonNullable<
  Awaited<ReturnType<typeof inspectLatestParkedCourseCampaign>>
>;

export type RollingEndpointEvent = {
  incidentId: string | null;
  eventType: string;
  toState: string | null;
  source: string | null;
  operatorActorId: string | null;
  runtimeVersion: string | null;
  deploymentSha: string | null;
  occurredAt: Date | null;
  countsAsEndpoint: boolean;
  audit: unknown;
};

type FutureTerminalEvent = {
  eventType: string;
  toState: string | null;
  source: string;
  operatorActorId: string | null;
  runtimeVersion: string | null;
  deploymentSha: string | null;
  occurredAt: Date;
  audit: unknown;
};

type FutureCampaignAdmissionEvent = {
  eventType: string;
  source: string;
  occurredAt: Date;
  audit: unknown;
};

type FutureUnfamiliarIncident = {
  id: string;
  courseId: string;
  cycle: number;
  status: string;
  resolution: string | null;
  confirmedAt: Date | null;
  lastSeenAt: Date;
  resolvedAt: Date | null;
  decisionAt: Date | null;
  decisionActorId: string | null;
  campaignAdmissionEvents: FutureCampaignAdmissionEvent[];
  terminalEvents: FutureTerminalEvent[];
};

type ImplementationBatch = {
  providerFamilyKey: string;
  failureFingerprint: string;
  baseSha: string;
  releaseSha: string | null;
  deployedAt: Date | null;
  summary: unknown;
};

export const COURSE_SUPPORT_ACCEPTANCE_PRIMARY_REASONS = [
  "CONFIRMATION_UNAVAILABLE",
  "CYCLE_UNAVAILABLE",
  "CONFIRMATION_CONFLICT",
  "TIMELINE_INVALID",
  "EXACT_TERMINAL_UNAVAILABLE",
  "AUTOMATED_FINAL_UNAVAILABLE",
  "AUTOMATIC_SOURCE_UNPROVEN",
  "RELEASE_PROOF_UNAVAILABLE_OR_CONFLICTING",
  "IN_WINDOW_CYCLE_UNSCOPED",
  "OLDER_HISTORY_CYCLE_UNSCOPED",
] as const;
export type CourseSupportAcceptancePrimaryReason =
  (typeof COURSE_SUPPORT_ACCEPTANCE_PRIMARY_REASONS)[number];
export type CourseSupportAcceptancePrimaryReasonCounts =
  Partial<Record<CourseSupportAcceptancePrimaryReason, number>>;

export type OperatorRollingHumanReview = {
  windowDays: 30;
  humanReviewCount: number;
  endpointCount: number;
  ratePercent: number | null;
  targetPercent: 5;
  ambiguousEndpointCount: number;
  status: "PASS" | "FAIL" | "NO_DATA" | "UNKNOWN";
};

export type OperatorRepeatImplementations = {
  repeatImplementationCount: number;
  implementationBatchCount: number;
  implementationGroupCount: number;
  status: "PASS" | "FAIL" | "UNKNOWN";
};

export type OperatorFutureAutomaticResolution = {
  windowDays: 30;
  eligibleCount: number;
  automaticCount: number;
  nonAutomaticCount: number;
  pendingCount: number;
  unknownCount: number;
  ratePercent: number | null;
  targetPercent: 95;
  status: "PASS" | "FAIL" | "IN_PROGRESS" | "NO_DATA" | "UNKNOWN";
};

export type OperatorCourseSupportCampaign = {
  status: "RUNNING" | "COMPLETED" | "FAILED";
  capturedAt: Date;
  expectedCount: number;
  progress: {
    terminalCount: number;
    totalCount: number;
    pendingCount: number;
    remainingGlobalParkedCount: number;
    status: "COMPLETE" | "IN_PROGRESS" | "UNKNOWN";
  };
  currentResults: {
    resultCount: number;
    accountedCount: number;
    totalCount: number;
    missingCount: number;
    monitoredCount: number;
    bookingNotOpenCount: number;
    factualLimitationCount: number;
    technicalLimitationCount: number;
    sourceUnverifiedCount: number;
    readyCount: number;
    activeCount: number;
    engineeringBlockerCount: number;
    campaignHumanReviewCount: number;
    bucketInvariantStatus: "PASS" | "UNKNOWN";
    status: "PASS" | "UNKNOWN";
  };
  automaticWithin24Hours: {
    automaticCount: number;
    totalCount: number;
    deadlineAt: Date;
    targetPercent: 95;
    status: "PASS" | "FAIL" | "IN_PROGRESS" | "UNKNOWN";
  };
  futureAutomaticWithin24Hours: OperatorFutureAutomaticResolution;
  rollingHumanReview: OperatorRollingHumanReview;
  repeatImplementations: OperatorRepeatImplementations;
};

export type OperatorCourseSupportCampaignDependencies = {
  inspectLatestCampaign: () => Promise<CampaignInspection | null>;
  loadCampaignAudit: (runId: string) => Promise<unknown | null>;
  loadRollingEndpointEvents: (input: {
    since: Date;
    until: Date;
  }) => Promise<RollingEndpointEvent[]>;
  loadFutureUnfamiliarIncidents: (input: {
    since: Date;
    until: Date;
  }) => Promise<FutureUnfamiliarIncident[]>;
  loadImplementationBatches: (input: {
    capturedAt: Date;
    until: Date;
  }) => Promise<ImplementationBatch[]>;
};

export type OperatorCourseSupportCampaignReadClient =
  ParkedCourseCampaignDatabase & Pick<typeof prisma, "courseSupportBatch">;
export type OperatorCourseSupportCampaignInspectionContext =
  NonNullable<Parameters<typeof inspectLatestParkedCourseCampaign>[1]>;

export async function loadOperatorCourseSupportCampaign(
  input: {
    now?: Date;
    campaignInspection?: CampaignInspection | null;
    campaignAudit?: unknown | null;
  } = {},
  dependencies: OperatorCourseSupportCampaignDependencies = defaultDependencies
): Promise<OperatorCourseSupportCampaign | null> {
  const now = input.now ?? new Date();
  const campaign =
    input.campaignInspection !== undefined
      ? input.campaignInspection
      : await dependencies.inspectLatestCampaign();
  if (!campaign) return null;

  const rollingSince = new Date(
    now.getTime() - ROLLING_HUMAN_REVIEW_DAYS * 24 * 60 * 60 * 1000
  );
  const campaignCapturedAt = new Date(campaign.capturedAt);
  const [storedAudit, rollingEvents, implementationBatches] = await Promise.all([
    input.campaignAudit !== undefined
      ? Promise.resolve(input.campaignAudit)
      : dependencies.loadCampaignAudit(campaign.runId),
    dependencies.loadRollingEndpointEvents({ since: rollingSince, until: now }),
    dependencies.loadImplementationBatches({ capturedAt: campaignCapturedAt, until: now })
  ]);
  const audit = parseParkedCourseCampaignAudit(storedAudit);
  const auditMatchesInspection = Boolean(
    audit &&
      audit.capturedAt === campaign.capturedAt &&
      audit.expectedCount === campaign.expectedCount &&
      audit.membershipDigest === campaign.membershipDigest
  );
  const futureSince = new Date(
    Math.max(campaignCapturedAt.getTime(), rollingSince.getTime())
  );
  const futureIncidents = audit && auditMatchesInspection
    ? await dependencies.loadFutureUnfamiliarIncidents({ since: futureSince, until: now })
    : null;
  const futureAutomaticWithin24Hours = futureIncidents
    ? summarizeFutureAutomaticResolution({
        campaignCapturedAt,
        campaignRunId: campaign.runId,
        campaignMembershipDigest: campaign.membershipDigest,
        campaignIncidentCycles:
          audit?.members.map((member) => ({
            incidentId: member.incidentId,
            cycle: member.cycle
          })) ?? [],
        incidents: futureIncidents,
        now
      })
    : unknownFutureAutomaticResolution();
  const repeatImplementations = summarizeRepeatProviderImplementations({
    batches: implementationBatches
  });

  return buildOperatorCourseSupportCampaignSummary({
    campaign,
    futureAutomaticWithin24Hours,
    now,
    repeatImplementations,
    rollingHumanReview: summarizeRollingHumanReview(rollingEvents)
  });
}

export function summarizeRollingHumanReview(
  events: readonly RollingEndpointEvent[]
): OperatorRollingHumanReview {
  return assessRollingHumanReview(events).summary;
}

export function assessRollingHumanReview(
  events: readonly RollingEndpointEvent[]
): {
  summary: OperatorRollingHumanReview;
  primaryReasonCounts: CourseSupportAcceptancePrimaryReasonCounts;
} {
  const endpointsByIncident = new Map<
    string,
    Array<{
      countsAsEndpoint: boolean;
      cycle: number | null;
      kind: "AUTOMATIC" | "HUMAN" | "UNKNOWN";
      primaryReason: CourseSupportAcceptancePrimaryReason | null;
    }>
  >();
  for (const event of events) {
    if (!event.incidentId) continue;
    const assessment = assessEndpointKind(event);
    if (!assessment) continue;
    const incidentEndpoints = endpointsByIncident.get(event.incidentId) ?? [];
    incidentEndpoints.push({
      countsAsEndpoint: event.countsAsEndpoint,
      cycle: readPositiveCycle(event.audit),
      kind: assessment.kind,
      primaryReason: assessment.primaryReason,
    });
    endpointsByIncident.set(event.incidentId, incidentEndpoints);
  }

  const endpoints = new Map<string, "AUTOMATIC" | "HUMAN" | "UNKNOWN">();
  const ambiguousEndpointKeys = new Set<string>();
  const primaryReasonByEndpointKey = new Map<string, CourseSupportAcceptancePrimaryReason>();
  for (const [incidentId, incidentEndpoints] of endpointsByIncident) {
    const inWindowEndpoints = incidentEndpoints.filter(
      (endpoint) => endpoint.countsAsEndpoint
    );
    if (inWindowEndpoints.length === 0) continue;
    if (inWindowEndpoints.some((endpoint) => endpoint.cycle === null)) {
      const key = `${incidentId}\u0000legacy`;
      ambiguousEndpointKeys.add(key);
      primaryReasonByEndpointKey.set(key, "IN_WINDOW_CYCLE_UNSCOPED");
      endpoints.set(
        key,
        incidentEndpoints.some((endpoint) => endpoint.kind === "HUMAN") ? "HUMAN" : "UNKNOWN"
      );
      continue;
    }
    const hasUnscopedCycleEvidence = incidentEndpoints.some(
      (endpoint) => endpoint.cycle === null
    );
    for (const cycle of new Set(inWindowEndpoints.map((endpoint) => endpoint.cycle))) {
      const cycleEndpoints = incidentEndpoints.filter(
        (endpoint) => endpoint.cycle === cycle
      );
      const key = `${incidentId}\u0000cycle:${cycle}`;
      if (hasUnscopedCycleEvidence) {
        ambiguousEndpointKeys.add(key);
        primaryReasonByEndpointKey.set(key, "OLDER_HISTORY_CYCLE_UNSCOPED");
      } else if (!cycleEndpoints.some((endpoint) => endpoint.kind === "HUMAN")) {
        // Unknown event provenance contributes a reason only when HUMAN has
        // not already resolved this scoped endpoint. Unscoped evidence above
        // retains the native ambiguity even for a HUMAN endpoint.
        const reason = COURSE_SUPPORT_ACCEPTANCE_PRIMARY_REASONS.find((reason) =>
          cycleEndpoints.some((endpoint) => endpoint.kind === "UNKNOWN" && endpoint.primaryReason === reason),
        );
        if (reason) primaryReasonByEndpointKey.set(key, reason);
      }
      endpoints.set(
        key,
        cycleEndpoints.some((endpoint) => endpoint.kind === "HUMAN")
          ? "HUMAN"
          : hasUnscopedCycleEvidence
            ? "UNKNOWN"
            : cycleEndpoints.some((endpoint) => endpoint.kind === "UNKNOWN")
              ? "UNKNOWN"
              : "AUTOMATIC"
      );
    }
  }

  const endpointCount = endpoints.size;
  const humanReviewCount = [...endpoints.values()].filter(
    (endpoint) => endpoint === "HUMAN"
  ).length;
  for (const [key, endpoint] of endpoints) {
    if (endpoint === "UNKNOWN") ambiguousEndpointKeys.add(key);
  }
  const ambiguousEndpointCount = ambiguousEndpointKeys.size;
  const primaryReasonCounts: CourseSupportAcceptancePrimaryReasonCounts = {};
  for (const key of ambiguousEndpointKeys) {
    const reason = primaryReasonByEndpointKey.get(key);
    if (reason) incrementPrimaryReason(primaryReasonCounts, reason);
  }
  if (endpointCount === 0) {
    return {
      summary: {
        windowDays: ROLLING_HUMAN_REVIEW_DAYS,
        humanReviewCount: 0,
        endpointCount: 0,
        ratePercent: null,
        targetPercent: HUMAN_REVIEW_TARGET_PERCENT,
        ambiguousEndpointCount: 0,
        status: "NO_DATA"
      },
      primaryReasonCounts,
    };
  }

  const exactRatePercent = (humanReviewCount / endpointCount) * 100;
  return {
    summary: {
      windowDays: ROLLING_HUMAN_REVIEW_DAYS,
      humanReviewCount,
      endpointCount,
      ratePercent:
        ambiguousEndpointCount > 0 ? null : Math.round(exactRatePercent * 10) / 10,
      targetPercent: HUMAN_REVIEW_TARGET_PERCENT,
      ambiguousEndpointCount,
      status:
        ambiguousEndpointCount > 0
          ? "UNKNOWN"
          : exactRatePercent <= HUMAN_REVIEW_TARGET_PERCENT
            ? "PASS"
            : "FAIL"
    },
    primaryReasonCounts,
  };
}

export type FutureAutomaticResolutionInput = {
  campaignCapturedAt: Date;
  campaignRunId: string;
  campaignMembershipDigest: string;
  campaignIncidentCycles: readonly { incidentId: string; cycle: number }[];
  incidents: readonly FutureUnfamiliarIncident[];
  now: Date;
};

export function summarizeFutureAutomaticResolution(
  input: FutureAutomaticResolutionInput,
): OperatorFutureAutomaticResolution {
  return assessFutureAutomaticResolution(input).summary;
}

export function assessFutureAutomaticResolution(input: FutureAutomaticResolutionInput): {
  summary: OperatorFutureAutomaticResolution;
  primaryReasonCounts: CourseSupportAcceptancePrimaryReasonCounts;
} {
  const windowStart = new Date(
    Math.max(
      input.campaignCapturedAt.getTime(),
      input.now.getTime() - FUTURE_UNFAMILIAR_COURSE_WINDOW_DAYS * 24 * 60 * 60 * 1000
    )
  );
  const candidates = new Map<
    string,
    {
      confirmedAt: Date | null;
      confirmedAtConflict: boolean;
      cycle: number;
      currentIncident: FutureUnfamiliarIncident | null;
      events: FutureTerminalEvent[];
      incidentId: string;
    }
  >();
  const campaignAdmissionCycleKeys = collectCampaignAdmissionCycleKeys(input);
  const eligibleIncidents = input.incidents;

  for (const incident of eligibleIncidents) {
    for (const event of incident.terminalEvents) {
      const seedsCompletedCycle =
        event.eventType === "RECOVERED" ||
        (event.eventType === "STATE_CHANGED" &&
          isTerminalRollingEndpointState(event.toState)) ||
        (event.eventType === "HUMAN_DECISION" && isHumanCycleEvent(event));
      if (!seedsCompletedCycle) continue;
      const cycle = readPositiveCycle(event.audit);
      const confirmedAt = readAuditDate(event.audit, "confirmedAt");
      if (!cycle || !isFutureWindowDate(confirmedAt, input, windowStart)) continue;
      const key = futureIncidentCycleKey(incident.id, cycle);
      if (campaignAdmissionCycleKeys.has(key)) continue;
      const existing = candidates.get(key);
      if (existing) {
        existing.confirmedAtConflict ||=
          existing.confirmedAt?.getTime() !== confirmedAt.getTime();
      } else {
        candidates.set(key, {
          confirmedAt,
          confirmedAtConflict: false,
          cycle,
          currentIncident: null,
          events: [],
          incidentId: incident.id
        });
      }
    }
  }

  for (const incident of eligibleIncidents) {
    for (const candidate of candidates.values()) {
      if (candidate.incidentId !== incident.id) continue;
      candidate.events.push(
        ...incident.terminalEvents.filter(
          (event) => readPositiveCycle(event.audit) === candidate.cycle
        )
      );
    }
    const confirmedAt = incident.confirmedAt;
    const confirmedAtIsEligible = isFutureWindowDate(confirmedAt, input, windowStart);
    const missingConfirmationRequiresAccounting =
      incident.status === "NEEDS_HUMAN" ||
      (incident.status === "RESOLVED" && incident.resolution !== "MONITORING_RESTORED");
    const missingConfirmationCouldBeFuture =
      !isValidDate(confirmedAt) &&
      missingConfirmationRequiresAccounting &&
      isValidDate(incident.lastSeenAt) &&
      incident.lastSeenAt.getTime() > input.campaignCapturedAt.getTime() &&
      incident.lastSeenAt.getTime() >= windowStart.getTime() &&
      incident.lastSeenAt.getTime() <= input.now.getTime();
    if (!confirmedAtIsEligible && !missingConfirmationCouldBeFuture) continue;
    const cycle = isPositiveInteger(incident.cycle) ? incident.cycle : 0;
    const key = futureIncidentCycleKey(incident.id, cycle || "unknown");
    if (campaignAdmissionCycleKeys.has(key)) continue;
    const existing = candidates.get(key);
    if (existing) {
      existing.currentIncident = incident;
      existing.confirmedAtConflict ||=
        !isValidDate(confirmedAt) ||
        existing.confirmedAt?.getTime() !== confirmedAt.getTime();
    } else {
      candidates.set(key, {
        confirmedAt: confirmedAtIsEligible ? confirmedAt : null,
        confirmedAtConflict: false,
        cycle,
        currentIncident: incident,
        events: incident.terminalEvents.filter(
          (event) => readPositiveCycle(event.audit) === cycle
        ),
        incidentId: incident.id
      });
    }
  }

  if (candidates.size === 0) {
    return {
      summary: {
        windowDays: FUTURE_UNFAMILIAR_COURSE_WINDOW_DAYS,
        eligibleCount: 0,
        automaticCount: 0,
        nonAutomaticCount: 0,
        pendingCount: 0,
        unknownCount: 0,
        ratePercent: null,
        targetPercent: AUTOMATIC_RESOLUTION_TARGET_PERCENT,
        status: "NO_DATA"
      },
      primaryReasonCounts: {},
    };
  }

  const counts = {
    AUTOMATIC: 0,
    NON_AUTOMATIC: 0,
    PENDING: 0,
    UNKNOWN: 0
  };
  const primaryReasonCounts: CourseSupportAcceptancePrimaryReasonCounts = {};
  for (const candidate of candidates.values()) {
    const assessment = classifyFutureUnfamiliarCycle(candidate, input.now);
    counts[assessment.kind] += 1;
    if (assessment.kind === "UNKNOWN") incrementPrimaryReason(primaryReasonCounts, assessment.primaryReason);
  }

  const eligibleCount = candidates.size;
  const ratePercent =
    counts.UNKNOWN > 0
      ? null
      : Math.round((counts.AUTOMATIC / eligibleCount) * 1000) / 10;
  const maximumPossibleAutomaticCount = counts.AUTOMATIC + counts.PENDING;
  const status =
    counts.UNKNOWN > 0
      ? ("UNKNOWN" as const)
      : counts.AUTOMATIC * 100 >=
          eligibleCount * AUTOMATIC_RESOLUTION_TARGET_PERCENT
        ? ("PASS" as const)
        : maximumPossibleAutomaticCount * 100 <
            eligibleCount * AUTOMATIC_RESOLUTION_TARGET_PERCENT
          ? ("FAIL" as const)
          : counts.PENDING > 0
            ? ("IN_PROGRESS" as const)
            : ("FAIL" as const);

  return {
    summary: {
      windowDays: FUTURE_UNFAMILIAR_COURSE_WINDOW_DAYS,
      eligibleCount,
      automaticCount: counts.AUTOMATIC,
      nonAutomaticCount: counts.NON_AUTOMATIC,
      pendingCount: counts.PENDING,
      unknownCount: counts.UNKNOWN,
      ratePercent,
      targetPercent: AUTOMATIC_RESOLUTION_TARGET_PERCENT,
      status
    },
    primaryReasonCounts,
  };
}

function incrementPrimaryReason(
  counts: CourseSupportAcceptancePrimaryReasonCounts,
  reason: CourseSupportAcceptancePrimaryReason,
) {
  counts[reason] = (counts[reason] ?? 0) + 1;
}

function futureIncidentCycleKey(incidentId: string, cycle: number | "unknown") {
  return `${incidentId}\u0000cycle:${cycle}`;
}

function collectCampaignAdmissionCycleKeys(input: {
  campaignCapturedAt: Date;
  campaignRunId: string;
  campaignMembershipDigest: string;
  campaignIncidentCycles: readonly { incidentId: string; cycle: number }[];
  incidents: readonly FutureUnfamiliarIncident[];
  now: Date;
}) {
  const capturedCycleByIncident = new Map(
    input.campaignIncidentCycles.map(({ incidentId, cycle }) => [incidentId, cycle])
  );
  const keys = new Set<string>();
  if (
    !input.campaignRunId.trim() ||
    !/^[a-f0-9]{64}$/u.test(input.campaignMembershipDigest)
  ) {
    return keys;
  }

  for (const incident of input.incidents) {
    const capturedCycle = capturedCycleByIncident.get(incident.id);
    if (!isPositiveInteger(capturedCycle)) continue;
    for (const event of incident.campaignAdmissionEvents) {
      const audit = asRecord(event.audit);
      const cycle = readPositiveCycle(event.audit);
      if (
        event.eventType !== "REVALIDATION_REQUESTED" ||
        event.source !== "COURSE_SUPPORT_RESPONDER" ||
        !isValidDate(event.occurredAt) ||
        event.occurredAt.getTime() < input.campaignCapturedAt.getTime() ||
        event.occurredAt.getTime() > input.now.getTime() ||
        !cycle ||
        audit.action !== "parked_cohort_admission" ||
        audit.campaignRunId !== input.campaignRunId ||
        audit.campaignMembershipDigest !== input.campaignMembershipDigest ||
        audit.priorCycle !== capturedCycle ||
        cycle !== capturedCycle + 1 ||
        audit.customerDataIncluded !== false
      ) {
        continue;
      }
      keys.add(futureIncidentCycleKey(incident.id, cycle));
    }
  }
  return keys;
}

function classifyFutureUnfamiliarCycle(
  candidate: {
    confirmedAt: Date | null;
    confirmedAtConflict: boolean;
    cycle: number;
    currentIncident: FutureUnfamiliarIncident | null;
    events: FutureTerminalEvent[];
    incidentId: string;
  },
  now: Date
):
  | { kind: "AUTOMATIC" | "NON_AUTOMATIC" | "PENDING"; primaryReason: null }
  | { kind: "UNKNOWN"; primaryReason: CourseSupportAcceptancePrimaryReason } {
  if (!isValidDate(candidate.confirmedAt)) {
    return { kind: "UNKNOWN", primaryReason: "CONFIRMATION_UNAVAILABLE" };
  }
  if (!isPositiveInteger(candidate.cycle)) {
    return { kind: "UNKNOWN", primaryReason: "CYCLE_UNAVAILABLE" };
  }
  if (candidate.confirmedAtConflict) {
    return { kind: "UNKNOWN", primaryReason: "CONFIRMATION_CONFLICT" };
  }
  const confirmedAt = candidate.confirmedAt;
  const elapsedMs = now.getTime() - confirmedAt.getTime();
  if (elapsedMs < 0) return { kind: "UNKNOWN", primaryReason: "TIMELINE_INVALID" };

  const incident = candidate.currentIncident;
  const humanFinal = Boolean(
    incident?.decisionAt ||
      incident?.decisionActorId ||
      incident?.resolution === "HUMAN_VERIFIED_TECHNICAL_LIMITATION" ||
      candidate.events.some((event) => isHumanCycleEvent(event))
  );
  if (humanFinal) return { kind: "NON_AUTOMATIC", primaryReason: null };

  const exactCycleEvents = candidate.events
    .filter(
      (event) =>
        (event.eventType === "RECOVERED" ||
          (event.eventType === "STATE_CHANGED" &&
            isTerminalRollingEndpointState(event.toState))) &&
        isValidDate(event.occurredAt) &&
        event.occurredAt.getTime() >= confirmedAt.getTime() &&
        event.occurredAt.getTime() <= now.getTime() &&
        readPositiveCycle(event.audit) === candidate.cycle &&
        readAuditDate(event.audit, "confirmedAt")?.getTime() === confirmedAt.getTime()
    )
    .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  const terminalEvent = exactCycleEvents[0];
  if (!terminalEvent) {
    if (incident && incident.status !== "RESOLVED") {
      return { kind: elapsedMs >= CAMPAIGN_RESOLUTION_DEADLINE_MS ? "NON_AUTOMATIC" : "PENDING", primaryReason: null };
    }
    return { kind: "UNKNOWN", primaryReason: "EXACT_TERMINAL_UNAVAILABLE" };
  }

  const automatedFinal = asRecord(terminalEvent.audit).automatedFinal;
  if (typeof automatedFinal !== "boolean") return { kind: "UNKNOWN", primaryReason: "AUTOMATED_FINAL_UNAVAILABLE" };
  if (
    automatedFinal === false ||
    terminalEvent.operatorActorId ||
    isOperatorMonitoringSource(terminalEvent.source)
  ) {
    return { kind: "NON_AUTOMATIC", primaryReason: null };
  }
  if (!isAutomaticMonitoringSource(terminalEvent.source)) return { kind: "UNKNOWN", primaryReason: "AUTOMATIC_SOURCE_UNPROVEN" };
  if (
    !isDeploymentSha(terminalEvent.runtimeVersion) ||
    !isDeploymentSha(terminalEvent.deploymentSha) ||
    terminalEvent.runtimeVersion.toLowerCase() !== terminalEvent.deploymentSha.toLowerCase()
  ) {
    return { kind: "UNKNOWN", primaryReason: "RELEASE_PROOF_UNAVAILABLE_OR_CONFLICTING" };
  }
  return {
    kind: terminalEvent.occurredAt.getTime() - confirmedAt.getTime() <=
      CAMPAIGN_RESOLUTION_DEADLINE_MS ? "AUTOMATIC" : "NON_AUTOMATIC",
    primaryReason: null,
  };
}

function isFutureWindowDate(
  value: unknown,
  input: { campaignCapturedAt: Date; now: Date },
  windowStart: Date
): value is Date {
  return Boolean(
    isValidDate(value) &&
      value.getTime() > input.campaignCapturedAt.getTime() &&
      value.getTime() >= windowStart.getTime() &&
      value.getTime() <= input.now.getTime()
  );
}

function isHumanCycleEvent(event: FutureTerminalEvent) {
  const audit = asRecord(event.audit);
  return Boolean(
    event.eventType === "HUMAN_REVIEW_REQUESTED" ||
      event.eventType === "HUMAN_DECISION" ||
      audit.automatedFinal === false ||
      audit.resolution === "HUMAN_VERIFIED_TECHNICAL_LIMITATION" ||
      audit.decisionAt != null ||
      audit.decisionActorId != null ||
      event.operatorActorId ||
      isOperatorMonitoringSource(event.source)
  );
}

export function summarizeRepeatProviderImplementations(input: {
  batches: readonly ImplementationBatch[];
}): OperatorRepeatImplementations {
  const implementationCountsByGroup = new Map<string, number>();
  let implementationBatchCount = 0;
  let incompleteEvidence = false;

  for (const batch of input.batches) {
    if (!batch.deployedAt) continue;

    const summary = asRecord(batch.summary);
    const remediation = asRecord(summary.remediation);
    const requiresImplementationPath = remediation.requiresImplementationPath === true;
    const releaseChanged = Boolean(
      batch.releaseSha && batch.releaseSha !== batch.baseSha
    );

    if (!releaseChanged && !requiresImplementationPath) continue;
    if (
      !requiresImplementationPath ||
      !batch.releaseSha ||
      batch.releaseSha === batch.baseSha ||
      !hasValidImplementationProvenance(summary.releaseProvenance, batch.releaseSha)
    ) {
      incompleteEvidence = true;
      continue;
    }

    implementationBatchCount += 1;
    const groupKey = `${batch.providerFamilyKey}\u0000${batch.failureFingerprint}`;
    implementationCountsByGroup.set(
      groupKey,
      (implementationCountsByGroup.get(groupKey) ?? 0) + 1
    );
  }

  const repeatImplementationCount = [...implementationCountsByGroup.values()].reduce(
    (total, count) => total + Math.max(0, count - 1),
    0
  );
  return {
    repeatImplementationCount,
    implementationBatchCount,
    implementationGroupCount: implementationCountsByGroup.size,
    status:
      repeatImplementationCount > 0 ? "FAIL" : incompleteEvidence ? "UNKNOWN" : "PASS"
  };
}

export function buildOperatorCourseSupportCampaignSummary(input: {
  campaign: CampaignInspection;
  futureAutomaticWithin24Hours?: OperatorFutureAutomaticResolution;
  now: Date;
  repeatImplementations: OperatorRepeatImplementations;
  rollingHumanReview: OperatorRollingHumanReview;
}): OperatorCourseSupportCampaign {
  const campaign = input.campaign;
  const capturedAt = new Date(campaign.capturedAt);
  const deadlineAt = new Date(capturedAt.getTime() + CAMPAIGN_RESOLUTION_DEADLINE_MS);
  const totalCount = safeCount(campaign.totalCount);
  const expectedCount = safeCount(campaign.expectedCount);
  const terminalCount = safeCount(campaign.terminalCount);
  const pendingCount = safeCount(campaign.pendingCount);
  const readyCount = safeCount(campaign.readyCount);
  const activeCount = safeCount(campaign.activeCount);
  const monitoredCount = safeCount(campaign.monitoredCount);
  const bookingNotOpenCount = safeCount(campaign.bookingNotOpenCount);
  const factualLimitationCount = safeCount(campaign.factualLimitationCount);
  const technicalLimitationCount = safeCount(campaign.technicalLimitationCount);
  const sourceUnverifiedCount = safeCount(campaign.sourceUnverifiedCount);
  const engineeringBlockerCount = safeCount(campaign.engineeringBlockerCount);
  const missingCount = safeCount(campaign.currentResultMissingCount);
  const remainingGlobalParkedCount = safeCount(campaign.remainingGlobalParkedCount);
  const automaticCount = safeCount(campaign.automaticWithin24HoursCount);
  const terminalWithin24HoursCount = safeCount(campaign.terminalWithin24HoursCount);
  const currentResultCount = terminalCount + readyCount + activeCount + engineeringBlockerCount;
  const accountedCount = currentResultCount + missingCount;
  const allCountsAreValid =
    Number.isFinite(capturedAt.getTime()) &&
    [
      campaign.totalCount,
      campaign.expectedCount,
      campaign.terminalCount,
      campaign.pendingCount,
      campaign.readyCount,
      campaign.activeCount,
      campaign.monitoredCount,
      campaign.bookingNotOpenCount,
      campaign.factualLimitationCount,
      campaign.technicalLimitationCount,
      campaign.sourceUnverifiedCount,
      campaign.engineeringBlockerCount,
      campaign.currentResultMissingCount,
      campaign.humanReviewCount,
      campaign.terminalWithin24HoursCount,
      campaign.automaticWithin24HoursCount,
      campaign.remainingGlobalParkedCount
    ].every(isNonnegativeInteger);
  const bucketInvariantHolds =
    allCountsAreValid &&
    monitoredCount +
      bookingNotOpenCount +
      factualLimitationCount +
      technicalLimitationCount +
      sourceUnverifiedCount ===
      terminalCount &&
    accountedCount === totalCount;
  const countsAreCoherent =
    bucketInvariantHolds &&
    totalCount === expectedCount &&
    terminalCount + pendingCount === totalCount &&
    automaticCount <= terminalWithin24HoursCount &&
    terminalWithin24HoursCount <= terminalCount;

  return {
    status: campaign.status,
    capturedAt,
    expectedCount,
    progress: {
      terminalCount,
      totalCount,
      pendingCount,
      remainingGlobalParkedCount,
      status: !countsAreCoherent
        ? "UNKNOWN"
        : terminalCount === totalCount && remainingGlobalParkedCount === 0
          ? "COMPLETE"
          : "IN_PROGRESS"
    },
    currentResults: {
      resultCount: currentResultCount,
      accountedCount,
      totalCount,
      missingCount,
      monitoredCount,
      bookingNotOpenCount,
      factualLimitationCount,
      technicalLimitationCount,
      sourceUnverifiedCount,
      readyCount,
      activeCount,
      engineeringBlockerCount,
      campaignHumanReviewCount: safeCount(campaign.humanReviewCount),
      bucketInvariantStatus: bucketInvariantHolds ? "PASS" : "UNKNOWN",
      status: countsAreCoherent && missingCount === 0 ? "PASS" : "UNKNOWN"
    },
    automaticWithin24Hours: {
      automaticCount,
      totalCount,
      deadlineAt,
      targetPercent: AUTOMATIC_RESOLUTION_TARGET_PERCENT,
      status: getAutomaticWithin24HoursStatus({
        automaticCount,
        campaignStatus: campaign.status,
        countsAreCoherent,
        deadlineAt,
        now: input.now,
        terminalCount,
        totalCount
      })
    },
    futureAutomaticWithin24Hours:
      input.futureAutomaticWithin24Hours ?? unknownFutureAutomaticResolution(),
    rollingHumanReview: input.rollingHumanReview,
    repeatImplementations: input.repeatImplementations
  };
}

function getAutomaticWithin24HoursStatus(input: {
  automaticCount: number;
  campaignStatus: CampaignInspection["status"];
  countsAreCoherent: boolean;
  deadlineAt: Date;
  now: Date;
  terminalCount: number;
  totalCount: number;
}) {
  if (!input.countsAreCoherent || input.totalCount === 0) return "UNKNOWN" as const;
  if (
    input.automaticCount * 100 >=
    input.totalCount * AUTOMATIC_RESOLUTION_TARGET_PERCENT
  ) {
    return "PASS" as const;
  }
  const nonAutomaticTerminalCount = input.terminalCount - input.automaticCount;
  const maximumPossibleAutomaticCount = input.totalCount - nonAutomaticTerminalCount;
  if (
    input.campaignStatus === "FAILED" ||
    input.campaignStatus === "COMPLETED" ||
    maximumPossibleAutomaticCount * 100 <
      input.totalCount * AUTOMATIC_RESOLUTION_TARGET_PERCENT ||
    input.now.getTime() >= input.deadlineAt.getTime()
  ) {
    return "FAIL" as const;
  }
  return "IN_PROGRESS" as const;
}

function assessEndpointKind(event: RollingEndpointEvent):
  | { kind: "AUTOMATIC" | "HUMAN"; primaryReason: null }
  | { kind: "UNKNOWN"; primaryReason: CourseSupportAcceptancePrimaryReason }
  | null {
  const audit = asRecord(event.audit);
  if (
    event.eventType === "STATE_CHANGED" &&
    !isTerminalRollingEndpointState(event.toState)
  ) {
    return null;
  }
  if (
    event.eventType === "HUMAN_REVIEW_REQUESTED" ||
    event.eventType === "HUMAN_DECISION" ||
    audit.automatedFinal === false ||
    audit.resolution === "HUMAN_VERIFIED_TECHNICAL_LIMITATION" ||
    audit.decisionAt != null ||
    audit.decisionActorId != null ||
    event.operatorActorId ||
    (event.source && isOperatorMonitoringSource(event.source))
  ) {
    return { kind: "HUMAN", primaryReason: null };
  }
  if (event.eventType !== "RECOVERED" && event.eventType !== "STATE_CHANGED") return null;
  if (audit.automatedFinal !== true) {
    return { kind: "UNKNOWN", primaryReason: "AUTOMATED_FINAL_UNAVAILABLE" };
  }
  if (!isAutomaticMonitoringSource(event.source)) {
    return { kind: "UNKNOWN", primaryReason: "AUTOMATIC_SOURCE_UNPROVEN" };
  }
  if (
    !isDeploymentSha(event.runtimeVersion) ||
    !isDeploymentSha(event.deploymentSha) ||
    event.runtimeVersion.toLowerCase() !== event.deploymentSha.toLowerCase()
  ) {
    return { kind: "UNKNOWN", primaryReason: "RELEASE_PROOF_UNAVAILABLE_OR_CONFLICTING" };
  }
  return { kind: "AUTOMATIC", primaryReason: null };
}

function readPositiveCycle(value: unknown) {
  const cycle = asRecord(value).cycle;
  return typeof cycle === "number" && Number.isInteger(cycle) && cycle > 0 ? cycle : null;
}

function readAuditDate(value: unknown, key: string) {
  const raw = asRecord(value)[key];
  if (raw instanceof Date && Number.isFinite(raw.getTime())) return raw;
  if (typeof raw !== "string") return null;
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function hasValidImplementationProvenance(value: unknown, releaseSha: string) {
  const provenance = asRecord(value);
  return Boolean(
    provenance.schemaVersion === 1 &&
      typeof provenance.fromSha === "string" &&
      provenance.fromSha.length > 0 &&
      provenance.toSha === releaseSha &&
      typeof provenance.branch === "string" &&
      provenance.branch.length > 0 &&
      provenance.descendantVerified === true &&
      Array.isArray(provenance.committedPaths) &&
      provenance.committedPaths.length > 0 &&
      provenance.committedPaths.every((path) => typeof path === "string") &&
      provenance.committedPaths.some(
        (path) => typeof path === "string" && isRuntimeBearingPath(path)
      )
  );
}

function isRuntimeBearingPath(value: string) {
  const normalized = value.trim().replaceAll("\\", "/").replace(/^\.\//u, "").toLowerCase();
  if (!normalized) return false;
  const segments = normalized.split("/");
  const fileName = segments.at(-1) ?? "";
  return !(
    segments.some((segment) =>
      ["doc", "docs", "test", "tests", "__tests__", "note", "notes"].includes(segment)
    ) ||
    /(?:^|\.)(?:test|spec)\.[^.]+$/u.test(fileName) ||
    /\.(?:md|mdx|txt|rst|adoc)$/u.test(fileName) ||
    /^(?:readme|changelog|license)(?:\.|$)/u.test(fileName)
  );
}

function isOperatorMonitoringSource(value: string) {
  return value === "OPERATOR_DASHBOARD" || value === "OPERATOR_CLI" || value === "MAINTENANCE";
}

function isAutomaticMonitoringSource(value: string | null) {
  return (
    value === "SEARCH_WORKFLOW" ||
    value === "COURSE_SUPPORT_RESPONDER" ||
    value === "LOCAL_READER" ||
    value === "RECOVERY_CRON" ||
    value === "DEPLOYMENT"
  );
}

function isTerminalRollingEndpointState(value: string | null) {
  return (
    value === "FINAL_MANUAL" ||
    value === "FINAL_IDENTITY" ||
    value === "FINAL_TECHNICAL"
  );
}

function isDeploymentSha(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{7,40}$/iu.test(value);
}

function unknownFutureAutomaticResolution(): OperatorFutureAutomaticResolution {
  return {
    windowDays: FUTURE_UNFAMILIAR_COURSE_WINDOW_DAYS,
    eligibleCount: 0,
    automaticCount: 0,
    nonAutomaticCount: 0,
    pendingCount: 0,
    unknownCount: 0,
    ratePercent: null,
    targetPercent: AUTOMATIC_RESOLUTION_TARGET_PERCENT,
    status: "UNKNOWN"
  };
}

function safeCount(value: number) {
  return isNonnegativeInteger(value) ? value : 0;
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Load candidate cycles broadly; the unchanged native classifier grants credit. */
export async function loadFutureUnfamiliarIncidentsForAcceptance(
  { since, until }: { since: Date; until: Date },
  database: Pick<typeof prisma, "courseSupportIncident"> = prisma,
) {
  const statuses = ["AUTO_INVESTIGATING", "NEEDS_HUMAN", "RESOLVED"] as const;
  const partitions = await Promise.all(
    statuses.map((status) =>
      database.courseSupportIncident.findMany({
        where: {
          status,
          // Material-change confirmation need not update the last observed
          // failure. Completed event cycles also survive a later row reopen.
          OR: [
            { lastSeenAt: { gte: since, lte: until } },
            { confirmedAt: { gte: since, lte: until } },
            {
              monitoringEvents: {
                some: {
                  occurredAt: { gte: since, lte: until },
                  OR: [
                    { eventType: "RECOVERED" },
                    {
                      eventType: "STATE_CHANGED",
                      toState: { in: ["FINAL_MANUAL", "FINAL_IDENTITY", "FINAL_TECHNICAL"] },
                    },
                    { eventType: "HUMAN_DECISION" },
                  ],
                },
              },
            },
          ],
        },
        select: {
          id: true,
          courseId: true,
          cycle: true,
          status: true,
          resolution: true,
          confirmedAt: true,
          lastSeenAt: true,
          resolvedAt: true,
          decisionAt: true,
          decisionActorId: true,
          monitoringEvents: {
            where: {
              occurredAt: { gte: since, lte: until },
              eventType: {
                in: [
                  "HUMAN_REVIEW_REQUESTED",
                  "HUMAN_DECISION",
                  "RECOVERED",
                  "REVALIDATION_REQUESTED",
                  "STATE_CHANGED",
                ],
              },
            },
            select: {
              eventType: true,
              toState: true,
              source: true,
              operatorActorId: true,
              runtimeVersion: true,
              deploymentSha: true,
              occurredAt: true,
              audit: true,
            },
          },
        },
      }),
    ),
  );
  return partitions.flat().map(({ monitoringEvents, ...incident }) => ({
    ...incident,
    campaignAdmissionEvents: monitoringEvents.filter(
      (event) => event.eventType === "REVALIDATION_REQUESTED",
    ),
    terminalEvents: monitoringEvents.filter(
      (event) => event.eventType !== "REVALIDATION_REQUESTED",
    ),
  }));
}

export async function loadCampaignAuditForAcceptance(
  runId: string,
  database: Pick<typeof prisma, "automationRun"> = prisma,
) {
    const run = await database.automationRun.findUnique({
      where: { id: runId },
      select: { audit: true }
    });
    return run?.audit ?? null;
}

export async function loadRollingEndpointEventsForAcceptance(
  { since, until }: { since: Date; until: Date },
  database: Pick<typeof prisma, "courseMonitoringEvent"> = prisma,
) {
    const endpointEvents = await database.courseMonitoringEvent.findMany({
      where: {
        incidentId: { not: null },
        occurredAt: { gte: since, lte: until },
        eventType: {
          in: ["HUMAN_REVIEW_REQUESTED", "HUMAN_DECISION", "RECOVERED", "STATE_CHANGED"]
        }
      },
      select: {
        incidentId: true
      }
    });
    const incidentIds = [
      ...new Set(
        endpointEvents
          .map((event) => event.incidentId)
          .filter((incidentId): incidentId is string => Boolean(incidentId))
      )
    ];
    if (incidentIds.length === 0) return [];
    const fullCycleEvidence = await database.courseMonitoringEvent.findMany({
      where: {
        incidentId: { in: incidentIds },
        occurredAt: { lte: until },
        eventType: {
          in: ["HUMAN_REVIEW_REQUESTED", "HUMAN_DECISION", "RECOVERED", "STATE_CHANGED"]
        }
      },
      select: {
        incidentId: true,
        eventType: true,
        toState: true,
        source: true,
        operatorActorId: true,
        runtimeVersion: true,
        deploymentSha: true,
        occurredAt: true,
        audit: true
      }
    });
    return fullCycleEvidence.map((event) => ({
      ...event,
      countsAsEndpoint: event.occurredAt.getTime() >= since.getTime()
    }));
}

export function loadImplementationBatchesForAcceptance(
  { capturedAt, until }: { capturedAt: Date; until: Date },
  database: Pick<typeof prisma, "courseSupportBatch"> = prisma,
) {
  return database.courseSupportBatch.findMany({
      where: {
        deployedAt: { gte: capturedAt, lte: until }
      },
      select: {
        providerFamilyKey: true,
        failureFingerprint: true,
        baseSha: true,
        releaseSha: true,
        deployedAt: true,
        summary: true
      }
    });
}

export function createOperatorCourseSupportCampaignDependencies(
  database: OperatorCourseSupportCampaignReadClient = prisma,
  context: OperatorCourseSupportCampaignInspectionContext = {},
): OperatorCourseSupportCampaignDependencies {
  return {
    inspectLatestCampaign: () => inspectLatestParkedCourseCampaign(database, context),
    loadCampaignAudit: (runId) => loadCampaignAuditForAcceptance(runId, database),
    loadRollingEndpointEvents: (input) => loadRollingEndpointEventsForAcceptance(input, database),
    loadFutureUnfamiliarIncidents: (input) => loadFutureUnfamiliarIncidentsForAcceptance(input, database),
    loadImplementationBatches: (input) => loadImplementationBatchesForAcceptance(input, database),
  };
}

// The live page needs only the two summary fields used by the classifier.
// Keep inconsistent releases and every duplicate so UNKNOWN and FAIL retain
// exactly the same meaning as the full acceptance inspection.
export function loadOperatorImplementationBatches(
  { capturedAt, until }: { capturedAt: Date; until: Date },
  database: Pick<typeof prisma, "$queryRaw"> = prisma,
) {
  return database.$queryRaw<ImplementationBatch[]>`
    SELECT "providerFamilyKey", "failureFingerprint", "baseSha", "releaseSha", "deployedAt",
      jsonb_build_object(
        'remediation', jsonb_build_object('requiresImplementationPath',
          summary #> '{remediation,requiresImplementationPath}'),
        'releaseProvenance', summary -> 'releaseProvenance'
      ) AS summary
    FROM "CourseSupportBatch"
    WHERE "deployedAt" BETWEEN ${capturedAt} AND ${until}
      AND (("releaseSha" <> '' AND "releaseSha" <> "baseSha")
        OR summary #> '{remediation,requiresImplementationPath}' = 'true'::jsonb)
  `;
}

const defaultDependencies = {
  ...createOperatorCourseSupportCampaignDependencies(prisma, { batchHistoryReads: true }),
  loadImplementationBatches: loadOperatorImplementationBatches,
};
