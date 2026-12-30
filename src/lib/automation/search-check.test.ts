import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayerCountUnavailableError, ReservationsPausedError } from "@/lib/adapters/fetch-with-timeout";
import { GROUP_SIZE_UNAVAILABLE, ONLINE_BOOKING_PAUSED } from "@/lib/customer-monitoring-status";

const verifiedAccess = vi.hoisted(() => vi.fn());
vi.mock("@/lib/course-discovery/public-access", () => ({ hasVerifiedPublicAccess: verifiedAccess }));

const dbMocks = vi.hoisted(() => ({
  lastSuccessUsedReader: vi.fn(),
  isAutomaticBrowserContinuation: vi.fn(),
  applyBrowserDiscoveryToCourse: vi.fn(),
  commitCurrentCourseTeeTimeMatches: vi.fn(),
  finishAutomationRun: vi.fn(),
  getActiveSearchForAutomation: vi.fn(),
  getCourseMonitoringPlaybookContext: vi.fn(),
  heartbeatSearchCheckLease: vi.fn(),
  isSearchCheckLeaseCurrent: vi.fn(),
  listAvailableMatchAlerts: vi.fn(),
  listPendingMatchAlerts: vi.fn(),
  listSearchCourseVerdictsSince: vi.fn(),
  markCourseBookingWindowChecked: vi.fn(),
  markMatchAlertSent: vi.fn(),
  markMatchAlertSuppressed: vi.fn(),
  markMissingMatchesUnavailable: vi.fn(),
  markSearchStatusEmailSent: vi.fn(),
  recordCourseBookingFacts: vi.fn(),
  recordCourseBookingWindowEvidence: vi.fn(),
  recordBrowserDiscovery: vi.fn(),
  recordCourseProbe: vi.fn(),
  recordCourseProbeIfChanged: vi.fn(),
  recordTeeTimeMatch: vi.fn(),
  runWithSearchCheckLease: vi.fn(),
  startAutomationRun: vi.fn(),
}));

const emailMocks = vi.hoisted(() => ({
  sendSearchStatusEmail: vi.fn(),
  sendTeeTimeAlert: vi.fn(),
}));

const deliveryPolicyMocks = vi.hoisted(() => ({
  areSearchStatusEmailsEnabled: vi.fn(),
  isSearchEmailDeliveryEnabled: vi.fn(),
}));

const deliveryOutboxMocks = vi.hoisted(() => ({
  drainSearchEmailDeliveryGroup: vi.fn(),
  finalizeSearchEmailDeliveryGroup: vi.fn(),
  getPendingStatusEmailReplacement: vi.fn(),
  getSafeOfficialBookingUrl: vi.fn((value: unknown) =>
    typeof value === "string" ? value : undefined,
  ),
  hydrateMatchAlertPayload: vi.fn(),
  hydrateSearchStatusEmailPayload: vi.fn(),
  isExpectedSearchEmailDeliveryControlFlow: vi.fn(),
  listReachedMonitoringFinals: vi.fn(),
  listReachedMonitoringOutages: vi.fn(),
  listReachedMonitoringRecoveries: vi.fn(),
  listRetryableSearchEmailDeliveryGroups: vi.fn(),
  prepareRecipientMatchDeliveryGroups: vi.fn(),
  prepareSearchEmailDeliveryGroup: vi.fn(),
  satisfyPendingDailyStatusReplacementWithMatch: vi.fn(),
  suppressSearchEmailDeliveriesForMatches: vi.fn(),
  toSearchEmailJson: vi.fn(),
  preparedPayload: undefined as unknown,
}));

const adapterMocks = vi.hoisted(() => ({
  fetchCpsTeeSheet: vi.fn(),
  fetchChelseaTeeSheet: vi.fn(),
  fetchChronogolfSlots: vi.fn(),
  fetchClubCaddieTeeSheet: vi.fn(),
  fetchForeupTeeSheet: vi.fn(),
  fetchGolfBackTeeSheet: vi.fn(),
  fetchWebTracTeeSheet: vi.fn(),
  isChelseaMetadata: vi.fn(),
  isCpsMetadata: vi.fn(),
  isChronogolfMetadata: vi.fn(),
  isClubCaddieMetadata: vi.fn(),
  isForeupMetadata: vi.fn(),
  isGolfBackMetadata: vi.fn(),
  isWebTracMetadata: vi.fn(),
}));
const foreupPublicMocks = vi.hoisted(() => ({
  readForeupStandardPublicSchedule: vi.fn(),
}));
const sharedFacilityMocks = vi.hoisted(() => ({
  detectAndSaveFacilityCourses: vi.fn(),
}));
vi.mock("@/lib/automation/foreup-public-configuration", async importOriginal => ({
  ...await importOriginal<typeof import("./foreup-public-configuration")>(),
  readForeupStandardPublicSchedule: foreupPublicMocks.readForeupStandardPublicSchedule,
}));
vi.mock("@/lib/courses/detect-and-save-facility", () => sharedFacilityMocks);

const supportIncidentMocks = vi.hoisted(() => ({
  reportCourseSupportIssue: vi.fn(),
  resolveCourseSupportIncident: vi.fn(),
}));

const monitoringDiscoveryMocks = vi.hoisted(() => ({
  prepareSearchMonitoring: vi.fn(),
}));

const courseMonitoringMocks = vi.hoisted(() => ({
  confirmCourseMonitoringTechnicalFinal: vi.fn(),
  getCourseMonitoringRetryAt: vi.fn(),
  reconcileCourseMonitoringDeadlines: vi.fn(),
  recordCourseMonitoringFinalClassification: vi.fn(),
  recordCourseMonitoringPlaybookTransition: vi.fn(),
  recordCourseMonitoringSuccess: vi.fn(),
  runWithAcceptedCourseIntelligenceEvidence: vi.fn(),
}));

const providerRequestLeaseMocks = vi.hoisted(() => ({
  runWithProviderRequestLease: vi.fn(),
}));

const providerExecutionMarkerMocks = vi.hoisted(() => ({
  beginCourseProviderObservation: vi.fn(),
  markCourseProviderObservationUnreconciled: vi.fn(),
  releaseCourseProviderObservation: vi.fn(),
  releaseCourseProviderObservationInTransaction: vi.fn(),
  renewCourseProviderObservationInTransaction: vi.fn(),
  heartbeatAssertOwned: vi.fn(),
  heartbeatStop: vi.fn(),
  startCourseProviderObservationHeartbeat: vi.fn(),
}));

const localReaderMocks = vi.hoisted(() => ({
  getAppliedLocalReaderObservationWithinCadence: vi.fn(),
  getExpiredUnconsumedLocalReaderObservationForCanonicalResume: vi.fn(),
  getFreshLocalReaderObservation: vi.fn(),
  getLocalReaderCourseKey: vi.fn(),
  markCompletedLocalReaderProviderObservationConsumedInTransaction: vi.fn(),
  queueLocalReaderJob: vi.fn(),
}));

vi.mock("@/lib/automation/db-service", () => dbMocks);
vi.mock("@/lib/email/alerts", () => emailMocks);
vi.mock("@/lib/email/delivery-policy", () => deliveryPolicyMocks);
vi.mock("@/lib/email/search-delivery-outbox", () => deliveryOutboxMocks);
vi.mock("@/lib/adapters/foreup", () => adapterMocks);
vi.mock("@/lib/adapters/cps", () => ({
  fetchCpsTeeSheet: adapterMocks.fetchCpsTeeSheet,
  isCpsMetadata: adapterMocks.isCpsMetadata,
}));
vi.mock("@/lib/adapters/golfback", () => adapterMocks);
vi.mock("@/lib/adapters/webtrac", () => adapterMocks);
vi.mock("@/lib/adapters/chelsea", () => adapterMocks);
vi.mock("@/lib/adapters/chronogolf", () => adapterMocks);
vi.mock("@/lib/adapters/clubcaddie", () => adapterMocks);
vi.mock("@/lib/automation/support-incidents", () => supportIncidentMocks);
vi.mock(
  "@/lib/automation/search-monitoring-discovery",
  () => monitoringDiscoveryMocks,
);
vi.mock("@/lib/automation/course-monitoring", () => ({
  ACTIVE_DEMAND_ESCALATION_MS: 30 * 60 * 1000,
  CUSTOMER_ENDPOINT_DELIVERY_HEADROOM_MS: 2 * 60 * 1000,
  FAILURE_CONFIRMATION_WINDOW_MS: 15 * 60 * 1000,
  FIRST_FAILURE_RETRY_MS: 2 * 60 * 1000,
  ...courseMonitoringMocks,
}));
vi.mock(
  "@/lib/automation/provider-request-lease",
  () => providerRequestLeaseMocks,
);
vi.mock("@/lib/automation/provider-execution-marker", () => ({
  beginCourseProviderObservation:
    providerExecutionMarkerMocks.beginCourseProviderObservation,
  markCourseProviderObservationUnreconciled:
    providerExecutionMarkerMocks.markCourseProviderObservationUnreconciled,
  releaseCourseProviderObservation:
    providerExecutionMarkerMocks.releaseCourseProviderObservation,
  releaseCourseProviderObservationInTransaction:
    providerExecutionMarkerMocks.releaseCourseProviderObservationInTransaction,
  renewCourseProviderObservationInTransaction:
    providerExecutionMarkerMocks.renewCourseProviderObservationInTransaction,
  startCourseProviderObservationHeartbeat:
    providerExecutionMarkerMocks.startCourseProviderObservationHeartbeat,
}));
vi.mock("@/lib/local-reader/service", () => localReaderMocks);

import { applyCustomerMonitoringProjection, buildMatchDeliveryGroupKey, runSearchCheck } from "./search-check";
import {
  appendAutomationPlaybookEvent,
  assessAutomationPlaybook,
  type AutomationPlaybookEventInput,
  type AutomationPlaybookLedger,
} from "./course-monitoring-playbook";
import { preserveAlertGenerationClockInStatusSnapshot } from "@/lib/searches/generation-clock";
import { getLocalReaderCourseKey } from "@/lib/local-reader/course-key";
import { resolveProviderCapability } from "./provider-capabilities";

const search = {
  id: "search-1",
  createdAt: new Date("2026-07-11T12:00:00.000Z"),
  date: new Date("2026-07-12T00:00:00.000Z"),
  startTime: "07:00",
  endTime: "10:00",
  players: 2,
  requestedLayoutHoles: null as 9 | 18 | null,
  userTimeZone: "America/New_York",
  statusEmailSentAt: null as Date | null,
  statusEmailSnapshot: null,
  alertGeneration: 0,
  scheduleVersion: 1,
  additionalEmails: [],
  user: { email: "player@resend.dev" },
  preferences: [
    {
      rank: 1,
      course: {
        id: "course-1",
        name: "Official Site Only Course",
        address: "1 Main Street, Glastonbury, CT 06033",
        timeZone: "America/New_York",
        phone: null,
        bookingPhone: null,
        website: "https://example.com/course",
        detectedBookingUrl: null,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "BLOCKED",
        automationReason: "POLICY_RESTRICTED",
        monitoringMode: "AUTOMATIC",
        intelligenceVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
        intelligenceReviewAt: null,
        intelligenceConfidence: null,
        policyNotes: "Automated retrieval is not allowed.",
        detectedPlatform: "UNKNOWN",
        bookingMetadata: null,
        bookingWindowDaysAhead: null,
        bookingReleaseTimeLocal: null,
        bookingWindowSource: null,
        bookingWindowConfidence: null,
        bookingWindowEvidenceUrl: null,
        bookingWindowCheckedAt: null,
        bookingWindowObservedAt: null,
        layoutHoleCounts: [] as number[],
        layoutHolesVerifiedAt: null as Date | null,
      },
    },
  ],
  matches: [],
};

const pendingMatch = {
  id: "match-1",
  alertStatus: "PENDING",
  availabilityCycle: 0,
  course: {
    id: "course-1",
    name: "Available Course",
    address: "1 Main Street, Glastonbury, CT 06033",
    timeZone: "America/New_York",
  },
  teeSearch: {
    id: "search-1",
    userTimeZone: "America/New_York",
    additionalEmails: [],
    user: { email: "player@resend.dev" },
  },
  startsAt: new Date("2026-07-12T12:00:00.000Z"),
  availableSpots: 4,
  bookingUrl: "https://example.com/book",
  priceCents: null,
  holes: 18,
};

const PLAYBOOK_OBSERVED_AT = new Date("2026-07-11T12:00:00.000Z");

function appendPlaybookEvent(
  ledger: AutomationPlaybookLedger | null,
  input: Omit<
    AutomationPlaybookEventInput,
    "cycle" | "observedAt" | "runtimeVersion"
  >,
) {
  return appendAutomationPlaybookEvent(ledger, {
    ...input,
    cycle: 1,
    observedAt: PLAYBOOK_OBSERVED_AT,
    runtimeVersion: "search-check-test-v1",
  });
}

function buildPlaybookThroughTypedAdapter() {
  let ledger: AutomationPlaybookLedger | null = null;
  ledger = appendPlaybookEvent(ledger, {
    stage: "OFFICIAL_IDENTITY",
    transition: "COMPLETED",
    readPath: "OFFICIAL_IDENTITY",
    evidenceKind: "OFFICIAL_SOURCE",
    failureFingerprint: "OFFICIAL_IDENTITY:CURRENT",
  });
  ledger = appendPlaybookEvent(ledger, {
    stage: "TYPED_ADAPTER",
    transition: "FAILED_TERMINAL",
    readPath: "TYPED_PROVIDER_ADAPTER",
    evidenceKind: "PROVIDER_RESPONSE",
    failureFingerprint: "TYPED_ADAPTER:FAILED",
    failureClass: "CHALLENGE",
  });
  return ledger;
}

function buildPlaybookAwaitingRenderedBrowser() {
  let ledger = buildPlaybookThroughTypedAdapter();
  ledger = appendPlaybookEvent(ledger, {
    stage: "OFFICIAL_HTTP_DISCOVERY",
    transition: "COMPLETED",
    readPath: "OFFICIAL_HTTP",
    evidenceKind: "OFFICIAL_SOURCE",
    failureFingerprint: "OFFICIAL_HTTP:COMPLETE",
  });
  return appendPlaybookEvent(ledger, {
    stage: "HTTP_ADAPTER_RETRY",
    transition: "FAILED_TERMINAL",
    readPath: "TYPED_PROVIDER_ADAPTER",
    evidenceKind: "PROVIDER_RESPONSE",
    failureFingerprint: "HTTP_ADAPTER:FAILED",
    failureClass: "CHALLENGE",
  });
}

function buildPlaybookThroughBrowserRetry() {
  let ledger = buildPlaybookAwaitingRenderedBrowser();
  ledger = appendPlaybookEvent(ledger, {
    stage: "RENDERED_BROWSER_DISCOVERY",
    transition: "COMPLETED",
    readPath: "RENDERED_BROWSER",
    evidenceKind: "RENDERED_PAGE",
    failureFingerprint: "RENDERED_BROWSER:COMPLETE",
  });
  return appendPlaybookEvent(ledger, {
    stage: "BROWSER_ADAPTER_RETRY",
    transition: "FAILED_TERMINAL",
    readPath: "TYPED_PROVIDER_ADAPTER",
    evidenceKind: "PROVIDER_RESPONSE",
    failureFingerprint: "BROWSER_ADAPTER:FAILED",
    failureClass: "CHALLENGE",
  });
}

function buildExhaustedPlaybook() {
  let ledger = buildPlaybookThroughBrowserRetry();
  ledger = appendPlaybookEvent(ledger, {
    stage: "LOCAL_READER",
    transition: "NOT_APPLICABLE",
    readPath: "LOCAL_READER",
    evidenceKind: "TOOLING",
    failureFingerprint: "LOCAL_READER:NOT_APPLICABLE",
    skipReason: "NO_LOCAL_READER_CAPABILITY",
  });
  return appendPlaybookEvent(ledger, {
    stage: "INDEPENDENT_CONFIRMATION",
    transition: "NOT_APPLICABLE",
    readPath: "INDEPENDENT_CONFIRMATION",
    evidenceKind: "TOOLING",
    failureFingerprint: "INDEPENDENT_CONFIRMATION:NOT_APPLICABLE",
    skipReason: "NO_INDEPENDENT_CONFIRMATION",
  });
}

function buildRevalidatingPlaybook() {
  return appendAutomationPlaybookEvent(buildExhaustedPlaybook(), {
    cycle: 2,
    observedAt: new Date("2026-07-11T12:05:00.000Z"),
    runtimeVersion: "search-check-test-v1",
    stage: "OFFICIAL_IDENTITY",
    transition: "COMPLETED",
    readPath: "OFFICIAL_IDENTITY",
    evidenceKind: "OFFICIAL_SOURCE",
    failureFingerprint: "OFFICIAL_IDENTITY:REVALIDATION",
  });
}

function buildIndependentFactualFinalPlaybook() {
  let ledger = buildPlaybookThroughBrowserRetry();
  ledger = appendPlaybookEvent(ledger, {
    stage: "LOCAL_READER",
    transition: "FAILED_TERMINAL",
    readPath: "LOCAL_READER",
    evidenceKind: "LOCAL_READER_RESULT",
    failureFingerprint: "LOCAL_READER:FAILED",
    failureClass: "UNKNOWN",
  });
  return appendPlaybookEvent(ledger, {
    stage: "INDEPENDENT_CONFIRMATION",
    transition: "FACTUAL_FINAL",
    readPath: "INDEPENDENT_CONFIRMATION",
    evidenceKind: "RENDERED_PAGE",
    failureFingerprint: "INDEPENDENT_CONFIRMATION:MANUAL_FINAL",
    factualDisposition: "MANUAL_DIRECT",
  });
}

function installPlaybookPersistence(
  initialLedger: AutomationPlaybookLedger,
  cycle = 1,
) {
  let ledger = initialLedger;
  const context = () => ({
    id: "incident-1",
    cycle,
    status: "AUTO_INVESTIGATING" as const,
    attemptLedger: ledger,
  });
  dbMocks.getCourseMonitoringPlaybookContext.mockImplementation(async () =>
    context(),
  );
  courseMonitoringMocks.recordCourseMonitoringPlaybookTransition.mockImplementation(
    async (input) => {
      ledger = appendAutomationPlaybookEvent(ledger, {
        cycle,
        observedAt: input.now ?? PLAYBOOK_OBSERVED_AT,
        stage: input.stage,
        transition: input.transition,
        readPath: input.readPath,
        evidenceKind: input.evidenceKind,
        failureFingerprint: input.failureFingerprint,
        runtimeVersion: input.runtimeVersion,
        failureClass: input.failureClass,
        skipReason: input.skipReason,
        factualDisposition: input.factualDisposition,
        technicalReason: input.technicalReason,
        note: input.note,
      });
      return {
        replayed: false,
        incidentId: "incident-1",
        incidentRevision: ledger.events.length,
        ledger,
        assessment: assessAutomationPlaybook(ledger, cycle),
      };
    },
  );
  return {
    context,
    getLedger: () => ledger,
  };
}

function buildResolvedLocalReaderCourse() {
  const lastSuccessfulAt = new Date("2026-06-30T12:00:00.000Z");
  const intelligenceVerifiedAt = new Date("2026-06-29T12:00:00.000Z");
  const completedStages = buildPlaybookThroughBrowserRetry();
  const resolvedLedger = appendAutomationPlaybookEvent(
    {
      ...completedStages,
      events: completedStages.events.map((event) => ({
        ...event,
        observedAt: lastSuccessfulAt.toISOString(),
      })),
    },
    {
      cycle: 1,
      observedAt: lastSuccessfulAt,
      runtimeVersion: "prior-reader-runtime",
      stage: "LOCAL_READER",
      transition: "SUCCEEDED",
      readPath: "LOCAL_READER",
      evidenceKind: "LOCAL_READER_RESULT",
      failureFingerprint: "LOCAL_READER:SUCCEEDED",
    },
  );
  return {
    ...search.preferences[0].course,
    name: "Reusable Reader Public Course",
    isPublic: true,
    detectedPlatform: "CUSTOM" as const,
    providerFamilyKey: "CPS",
    detectedBookingUrl:
      "https://steady-state-reader.cps.golf/onlineresweb/search-teetime",
    automationEligibility: "UNKNOWN" as const,
    automationReason: "OTHER" as const,
    monitoringMode: "AUTOMATIC" as const,
    intelligenceVerifiedAt,
    policyNotes: null,
    bookingMetadata: null,
    supportIncident: {
      id: "incident-1",
      cycle: 1,
      status: "RESOLVED" as const,
      resolution: "MONITORING_RESTORED" as const,
      firstSeenAt: intelligenceVerifiedAt,
      attemptLedger: resolvedLedger,
    },
    monitoringStatus: {
      state: "HEALTHY" as const,
      firstDegradedAt: null,
      failureFingerprint: null,
      lastSuccessfulAt,
      lastFailureAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      stateChangedAt: lastSuccessfulAt,
    },
  };
}

function installResolvedLocalReaderMonitoring(
  course = buildResolvedLocalReaderCourse(),
) {
  dbMocks.getActiveSearchForAutomation.mockResolvedValue({
    ...search,
    status: "ACTIVE",
    trafficClass: "PUBLIC",
    syntheticMultiCycle: false,
    preferences: [{ rank: 1, course }],
  });
  dbMocks.getCourseMonitoringPlaybookContext.mockResolvedValue(
    course.supportIncident,
  );
  localReaderMocks.getLocalReaderCourseKey.mockImplementation(
    getLocalReaderCourseKey,
  );
  localReaderMocks.queueLocalReaderJob.mockResolvedValue({
    id: "steady-state-reader-job",
    queueDisposition: "ACTIVE",
  });
  // A new check receipt cannot turn older provider intelligence into a new
  // failure source or reopen this already successful investigation.
  supportIncidentMocks.reportCourseSupportIssue.mockResolvedValue({
    incidentId: course.supportIncident.id,
    status: "RESOLVED",
    ownerAlerted: false,
    sourceEvidenceAccepted: false,
  });
  dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
  dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
  return course;
}

describe("active discovery pending projection", () => {
  it.each(["restored", "new failure", "unresolved", "revalidating", "manual"] as const)(
    "separates a pending course from the history of a closed repair (%s)",
    scenario => {
      const restoredAt = new Date(PLAYBOOK_OBSERVED_AT.getTime() + 1_000);
      const lastSuccessfulAt = new Date(restoredAt.getTime() + 1_000);
      const now = new Date(lastSuccessfulAt.getTime() + 60_000);
      const course = {
        ...search.preferences[0].course,
        monitoringStatus: {
          state: scenario === "unresolved" ? "ENGINEERING_VERIFICATION_NEEDED" : "HEALTHY",
          stateChangedAt: restoredAt, lastSuccessfulAt,
          lastFailureAt: scenario === "new failure" ? now : PLAYBOOK_OBSERVED_AT,
          revalidationRequestedAt: scenario === "revalidating" ? now : null,
        },
        supportIncident: {
          id: "old-incident", cycle: 1, attemptLedger: buildExhaustedPlaybook(),
          humanReviewReason: "OTHER_TECHNICAL_LIMITATION", escalatedAt: PLAYBOOK_OBSERVED_AT,
          status: scenario === "unresolved" ? "NEEDS_HUMAN" : "RESOLVED",
          resolution: scenario === "manual" ? null : "MONITORING_RESTORED",
          resolvedAt: scenario === "unresolved" ? null : restoredAt,
        },
      };
      const current = { ...search, preferences: [{ rank: 1, course }] } as unknown as Parameters<typeof applyCustomerMonitoringProjection>[0];
      const pending: Parameters<typeof applyCustomerMonitoringProjection>[1][number] = {
        courseId: "course-1", courseName: "Course", timeZone: "America/New_York",
        outcome: "NEEDS_ADAPTER", availableMatches: 0, supportStatus: "IN_OPERATOR_QUEUE",
      };
      applyCustomerMonitoringProjection(current, [pending], now);
      expect(pending.automationPlaybookExhausted).toBe(scenario !== "restored");
      expect(pending.outcome).toBe("NEEDS_ADAPTER");
      expect(pending.availableMatches).toBe(0);
      if (scenario === "unresolved") expect(pending.supportStatus).toBe("NEEDS_HUMAN_REVIEW");
      if (scenario === "restored") expect(pending.supportStatus).toBe("IN_OPERATOR_QUEUE");
    },
  );

  it("keeps active learning pending while ordinary legacy escalation remains enforced", () => {
    const oldCourse = { ...search.preferences[0].course, monitoringStatus: { state: "ENGINEERING_VERIFICATION_NEEDED" },
      supportIncident: { id: "old-incident", cycle: 1, status: "NEEDS_HUMAN", attemptLedger: buildExhaustedPlaybook(),
        humanReviewReason: "CAPTCHA_OR_QUEUE", escalatedAt: PLAYBOOK_OBSERVED_AT, escalationDeadlineAt: PLAYBOOK_OBSERVED_AT } };
    const current = { ...search, preferences: [{ rank: 1, course: oldCourse }] } as unknown as Parameters<typeof applyCustomerMonitoringProjection>[0];
    const pending = { courseId: "course-1", courseName: "Course", outcome: "CHECK_PENDING", availableMatches: 0,
      message: "We’re checking this course’s official availability." } as Parameters<typeof applyCustomerMonitoringProjection>[1][number];
    const ordinary = { ...pending };
    applyCustomerMonitoringProjection(current, [ordinary], PLAYBOOK_OBSERVED_AT);
    expect(ordinary.outcome).toBe("NEEDS_ADAPTER");
    for (const message of [ONLINE_BOOKING_PAUSED, GROUP_SIZE_UNAVAILABLE]) {
      const latest = { ...pending, message };
      applyCustomerMonitoringProjection(current, [latest], PLAYBOOK_OBSERVED_AT);
      applyCustomerMonitoringProjection(current, [latest], PLAYBOOK_OBSERVED_AT);
      expect(latest).toMatchObject({ outcome: "CHECK_PENDING", availableMatches: 0, message, supportStatus: "NEEDS_HUMAN_REVIEW" });
    }
    applyCustomerMonitoringProjection(current, [pending], PLAYBOOK_OBSERVED_AT, new Set(["course-1"]));
    expect(pending).toMatchObject({ outcome: "CHECK_PENDING", supportStatus: "IN_OPERATOR_QUEUE",
      message: "We’re checking this course’s official availability." });
    expect(pending.automationPlaybookExhausted).toBeUndefined();
  });
});

describe("buildMatchDeliveryGroupKey", () => {
  it("creates a new idempotency group when the same tee time reopens", () => {
    const initial = buildMatchDeliveryGroupKey([
      { id: "match-1", availabilityCycle: 0 },
    ]);
    const reopened = buildMatchDeliveryGroupKey([
      { id: "match-1", availabilityCycle: 1 },
    ]);

    expect(reopened).not.toBe(initial);
    expect(
      buildMatchDeliveryGroupKey([
        { id: "match-2", availabilityCycle: 4 },
        { id: "match-1", availabilityCycle: 1 },
      ]),
    ).toBe(
      buildMatchDeliveryGroupKey([
        { id: "match-1", availabilityCycle: 1 },
        { id: "match-2", availabilityCycle: 4 },
      ]),
    );
  });
});

describe("runSearchCheck email cadence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-11T12:10:00.000Z"));
    deliveryPolicyMocks.areSearchStatusEmailsEnabled.mockReturnValue(true);
    deliveryPolicyMocks.isSearchEmailDeliveryEnabled.mockReturnValue(true);
    courseMonitoringMocks.getCourseMonitoringRetryAt.mockImplementation(
      async (_courseIds, options) =>
        options?.transientRetryCourseIds?.length
          ? new Date(Date.now() + 2 * 60 * 1000)
          : null,
    );
    courseMonitoringMocks.reconcileCourseMonitoringDeadlines.mockResolvedValue({
      checked: 0,
      escalated: 0,
      retrying: 0,
      humanReviewIncidentIds: [],
    });
    courseMonitoringMocks.recordCourseMonitoringFinalClassification.mockImplementation(
      async (input) => {
        await input.onSourceAccepted?.({}, input.evidence.observedAt);
        return { sourceEvidenceAccepted: true };
      },
    );
    courseMonitoringMocks.runWithAcceptedCourseIntelligenceEvidence.mockImplementation(
      async (input) => {
        await input.onSourceAccepted?.({}, input.evidenceObservedAt);
        return { sourceEvidenceAccepted: true };
      },
    );
    courseMonitoringMocks.recordCourseMonitoringPlaybookTransition.mockResolvedValue(
      null,
    );
    courseMonitoringMocks.recordCourseMonitoringSuccess.mockImplementation(
      async (input) => {
        await input.onBeforeSourceWrite?.({});
        await input.onSourceAccepted?.({});
        return { sourceEvidenceAccepted: true };
      },
    );
    dbMocks.startAutomationRun.mockResolvedValue({ id: "run-1" });
    dbMocks.finishAutomationRun.mockResolvedValue(undefined);
    dbMocks.heartbeatSearchCheckLease.mockResolvedValue(true);
    dbMocks.isSearchCheckLeaseCurrent.mockResolvedValue(true);
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({ ...search });
    dbMocks.listSearchCourseVerdictsSince.mockResolvedValue([]);
    dbMocks.getCourseMonitoringPlaybookContext.mockResolvedValue(null);
    dbMocks.runWithSearchCheckLease.mockImplementation(
      async (_searchId, worker) => ({
        acquired: true,
        value: await worker({
          searchId: "search-1",
          scheduleVersion: 1,
          token: "check-lease",
          expiresAt: new Date("2026-07-11T12:25:00.000Z"),
        }),
      }),
    );
    providerRequestLeaseMocks.runWithProviderRequestLease.mockImplementation(
      async (_providerFamily, worker) => ({
        acquired: true,
        value: await worker(),
      }),
    );
    providerExecutionMarkerMocks.beginCourseProviderObservation.mockResolvedValue(
      {
        courseId: "course-1",
        leaseToken: "provider-observation",
        observationStartedAt: new Date("2026-07-11T12:00:00.000Z"),
        leaseExpiresAt: new Date("2026-07-11T12:30:00.000Z"),
        ttlMs: 20 * 60_000,
        supersededUnresolvedObservationStartedAt: null,
      },
    );
    providerExecutionMarkerMocks.markCourseProviderObservationUnreconciled.mockResolvedValue(
      true,
    );
    providerExecutionMarkerMocks.releaseCourseProviderObservation.mockResolvedValue(
      undefined,
    );
    providerExecutionMarkerMocks.releaseCourseProviderObservationInTransaction.mockResolvedValue(
      undefined,
    );
    providerExecutionMarkerMocks.renewCourseProviderObservationInTransaction.mockResolvedValue(
      true,
    );
    providerExecutionMarkerMocks.heartbeatAssertOwned.mockReturnValue(
      undefined,
    );
    providerExecutionMarkerMocks.heartbeatStop.mockResolvedValue(undefined);
    providerExecutionMarkerMocks.startCourseProviderObservationHeartbeat.mockReturnValue(
      {
        assertOwned: providerExecutionMarkerMocks.heartbeatAssertOwned,
        stop: providerExecutionMarkerMocks.heartbeatStop,
      },
    );
    localReaderMocks.getFreshLocalReaderObservation.mockResolvedValue(null);
    localReaderMocks.getAppliedLocalReaderObservationWithinCadence.mockResolvedValue(null);
    localReaderMocks.getExpiredUnconsumedLocalReaderObservationForCanonicalResume.mockResolvedValue(
      null,
    );
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(null);
    localReaderMocks.markCompletedLocalReaderProviderObservationConsumedInTransaction.mockResolvedValue(
      true,
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue(null);
    dbMocks.recordCourseProbeIfChanged.mockImplementation(async () => ({
      observedAt: new Date(),
    }));
    dbMocks.recordTeeTimeMatch.mockImplementation(async (input) => ({
      id: String(input.sourceId).replace(/^slot-/, "match-"),
      alertStatus: "PENDING",
      availabilityCycle: 0,
    }));
    dbMocks.commitCurrentCourseTeeTimeMatches.mockImplementation(
      async (input) => {
        if (
          input.providerObservation &&
          !(await providerExecutionMarkerMocks.renewCourseProviderObservationInTransaction(
            {},
            input.providerObservation,
          ))
        ) {
          throw new Error(
            "Provider observation ownership expired before course match persistence completed",
          );
        }
        if (input.bookingWindowEvidence) {
          await dbMocks.recordCourseBookingWindowEvidence({
            courseId: input.courseId,
            evidence: input.bookingWindowEvidence,
            observedAt: input.providerObservedAt,
          });
        } else if (input.markBookingWindowChecked) {
          await dbMocks.markCourseBookingWindowChecked(
            input.courseId,
            input.providerObservedAt,
          );
        }
        if (input.bookableHoleCounts !== undefined) {
          await dbMocks.recordCourseBookingFacts({
            courseId: input.courseId,
            pricing: input.pricing,
            bookableHoleCounts: input.bookableHoleCounts,
            observedAt: input.providerObservedAt,
          });
        }
        const persistedMatchStates: Array<{
          matchId?: string;
          isPending: boolean;
        }> = [];
        for (const match of input.matches) {
          const persisted = await dbMocks.recordTeeTimeMatch({
            ...match,
            searchId: input.searchId,
            courseId: input.courseId,
            observedAt: input.providerObservedAt,
          });
          persistedMatchStates.push({
            matchId: persisted?.id,
            isPending: persisted?.alertStatus === "PENDING",
          });
        }
        if (input.reconcileMatches !== false) {
          await dbMocks.markMissingMatchesUnavailable({
            searchId: input.searchId,
            alertGeneration: input.alertGeneration,
            checkLeaseToken: input.checkLeaseToken,
            courseId: input.courseId,
            date: input.date,
            timeZone: input.timeZone,
            confirmedMatches: input.matches.map((match) => ({
              sourceId: match.sourceId,
              startsAt: match.startsAt,
            })),
            observedAt: input.providerObservedAt,
          });
        }
        if (input.providerObservation) {
          await providerExecutionMarkerMocks.releaseCourseProviderObservationInTransaction(
            {},
            input.providerObservation,
          );
        }
        return { sourceEvidenceAccepted: true, persistedMatchStates };
      },
    );
    dbMocks.listPendingMatchAlerts.mockResolvedValue([pendingMatch]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([pendingMatch]);
    dbMocks.markMatchAlertSent.mockResolvedValue(undefined);
    dbMocks.markMatchAlertSuppressed.mockResolvedValue(undefined);
    dbMocks.markSearchStatusEmailSent.mockResolvedValue(undefined);
    emailMocks.sendSearchStatusEmail.mockResolvedValue({
      id: "status-email-1",
      deliveryStatus: "sent",
    });
    emailMocks.sendTeeTimeAlert.mockResolvedValue({
      id: "match-email-1",
      deliveryStatus: "sent",
    });
    deliveryOutboxMocks.toSearchEmailJson.mockImplementation((value) =>
      JSON.parse(JSON.stringify(value)),
    );
    deliveryOutboxMocks.isExpectedSearchEmailDeliveryControlFlow.mockReturnValue(
      false,
    );
    deliveryOutboxMocks.getSafeOfficialBookingUrl.mockImplementation(
      (value: unknown) => (typeof value === "string" ? value : undefined),
    );
    deliveryOutboxMocks.listRetryableSearchEmailDeliveryGroups.mockResolvedValue(
      [],
    );
    deliveryOutboxMocks.listReachedMonitoringOutages.mockResolvedValue([]);
    deliveryOutboxMocks.listReachedMonitoringRecoveries.mockResolvedValue([]);
    deliveryOutboxMocks.listReachedMonitoringFinals.mockResolvedValue([]);
    deliveryOutboxMocks.getPendingStatusEmailReplacement.mockResolvedValue(
      null,
    );
    deliveryOutboxMocks.satisfyPendingDailyStatusReplacementWithMatch.mockResolvedValue(
      {
        current: true,
        count: 1,
      },
    );
    deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mockImplementation(
      async (input) => {
        deliveryOutboxMocks.preparedPayload = input.payload;
        return { prepared: true, deliveries: [], continuationGroups: [] };
      },
    );
    deliveryOutboxMocks.prepareRecipientMatchDeliveryGroups.mockImplementation(
      async (input) => {
        deliveryOutboxMocks.preparedPayload = input.payload;
        return {
          prepared: true,
          groups: [
            {
              groupKey: `recipient-${input.sourceGroupKey}`,
              recipient: "player@resend.dev",
            },
          ],
        };
      },
    );
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockImplementation(
      async (input) => {
        await input.send({
          recipient: "player@resend.dev",
          idempotencyKey: "tee-search-delivery-delivery-1",
          payload: deliveryOutboxMocks.preparedPayload,
          assertCurrentDelivery: vi.fn().mockResolvedValue(undefined),
        });
        return [{ id: "delivery-1", status: "SENT" }];
      },
    );
    deliveryOutboxMocks.hydrateSearchStatusEmailPayload.mockImplementation(
      async (payload) => ({
        ...payload.statusReport,
        checkedAt: new Date(payload.checkedAt),
      }),
    );
    deliveryOutboxMocks.hydrateMatchAlertPayload.mockResolvedValue({
      matches: [
        {
          courseId: "course-1",
          courseName: "Available Course",
          courseRank: 1,
          courseAddress: "1 Main Street, Glastonbury, CT 06033",
          courseTimeZone: "America/New_York",
          startsAt: new Date("2026-07-12T12:00:00.000Z"),
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
          priceCents: null,
          holes: 18,
          bookableHoleCounts: [9, 18],
          isNew: true,
        },
      ],
      userTimeZone: "America/New_York",
      targetDate: "2026-07-12",
      startTime: "07:00",
      endTime: "10:00",
      players: 2,
      requestedLayoutHoles: null,
      checkedAt: new Date("2026-07-11T12:10:00.000Z"),
    });
    deliveryOutboxMocks.suppressSearchEmailDeliveriesForMatches.mockResolvedValue(
      {
        count: 0,
      },
    );
    deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup.mockResolvedValue({
      finalized: true,
      status: "SENT",
      ownerSent: true,
      retainedMatchCount: 1,
      sentMatchCount: 1,
    });
    adapterMocks.isForeupMetadata.mockReturnValue(true);
    adapterMocks.isCpsMetadata.mockReturnValue(false);
    adapterMocks.fetchCpsTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValue({
      bookingClassId: 4931, bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/19021/792#/teetimes"
    });
    adapterMocks.isGolfBackMetadata.mockReturnValue(false);
    adapterMocks.fetchGolfBackTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    adapterMocks.isWebTracMetadata.mockReturnValue(false);
    adapterMocks.fetchWebTracTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    adapterMocks.isChronogolfMetadata.mockReturnValue(true);
    adapterMocks.fetchChronogolfSlots.mockResolvedValue([]);
    adapterMocks.isClubCaddieMetadata.mockReturnValue(false);
    adapterMocks.fetchClubCaddieTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    adapterMocks.isChelseaMetadata.mockReturnValue(true);
    adapterMocks.fetchChelseaTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    supportIncidentMocks.reportCourseSupportIssue.mockImplementation(
      async (input) => {
        await input.onBeforeSourceWrite?.({});
        await input.onSourceAccepted?.({});
        return {
          incidentId: "incident-1",
          status: "AUTO_INVESTIGATING",
          ownerAlerted: true,
          sourceEvidenceAccepted: true,
        };
      },
    );
    supportIncidentMocks.resolveCourseSupportIncident.mockResolvedValue(null);
    monitoringDiscoveryMocks.prepareSearchMonitoring.mockResolvedValue({
      attemptedCourseIds: [],
      appliedCourseIds: [],
      failedCourseIds: [],
      deferredCourseIds: [],
      retryCourseIds: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const verification = {
    ...search,
    mode: "OUTDOOR",
    trafficClass: "TEST",
    syntheticMultiCycle: true,
    alertEmail: "outdoor-verification@example.org",
    user: { clerkUserId: "synthetic-outdoor-verification-v1", email: "outdoor-verification@example.org" },
  };

  it.each([null, new Date("2026-07-10T10:00:00Z")])(
    "records responder checks without creating or retrying any delivery (last notice %s)",
    async (statusEmailSentAt) => {
      dbMocks.getActiveSearchForAutomation.mockResolvedValue({ ...verification, statusEmailSentAt });
      const result = await runSearchCheck("search-1", "test");
      expect(result).toMatchObject({ outcome: "success", newlyAlertedMatches: 0, statusEmailOutcome: "skipped" });
      expect(result.courseResults).toHaveLength(1);
      expect(deliveryOutboxMocks.listRetryableSearchEmailDeliveryGroups).not.toHaveBeenCalled();
      expect(deliveryOutboxMocks.prepareSearchEmailDeliveryGroup).not.toHaveBeenCalled();
      expect(deliveryOutboxMocks.prepareRecipientMatchDeliveryGroups).not.toHaveBeenCalled();
      expect(deliveryOutboxMocks.drainSearchEmailDeliveryGroup).not.toHaveBeenCalled();
      expect(dbMocks.markSearchStatusEmailSent).not.toHaveBeenCalled();
    },
  );

  it.each([
    { trafficClass: "PUBLIC" }, { syntheticMultiCycle: false },
    { user: { ...verification.user, clerkUserId: "another-owner" } },
    { user: { ...verification.user, email: "another@example.org" } },
    { alertEmail: null }, { additionalEmails: ["extra@example.org"] },
  ])("preserves ordinary delivery handling for a different search %o", async (change) => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({ ...verification, ...change });
    await runSearchCheck("search-1", "test");
    expect(deliveryOutboxMocks.listRetryableSearchEmailDeliveryGroups).toHaveBeenCalled();
  });

  it("records a paused responder calendar without restoring monitoring or clearing inventory", async () => {
    const bookingBaseUrl = "https://foreupsoftware.com/index.php/booking/19021/792#teetimes";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...verification, preferences: [{ rank: 1, course: {
        ...search.preferences[0].course, detectedPlatform: "FOREUP", providerFamilyKey: "FOREUP",
        detectedBookingUrl: bookingBaseUrl, bookingMetadata: { scheduleId: 792, bookingBaseUrl },
        automationEligibility: "ALLOWED", automationReason: "NONE", policyNotes: null,
      } }],
    });
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValueOnce({
      bookingBaseUrl, bookingClassId: 1, calendarOnly: true,
    });
    const result = await runSearchCheck("search-1", "test");
    expect(result.courseResults[0]).toMatchObject({ outcome: "CHECK_PENDING", message: ONLINE_BOOKING_PAUSED });
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(expect.objectContaining({
      rawSummary: expect.objectContaining({ reservationsPaused: true }),
    }));
    expect(courseMonitoringMocks.recordCourseMonitoringSuccess).not.toHaveBeenCalled();
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
    expect(deliveryOutboxMocks.prepareSearchEmailDeliveryGroup).not.toHaveBeenCalled();
  });

  it("records the claimed schedule version in the completed search-check audit", async () => {
    const claimedScheduleVersion = 7;

    await runSearchCheck("search-1", "test", {
      searchId: "search-1",
      scheduleVersion: claimedScheduleVersion,
      token: "claimed-check-lease",
      expiresAt: new Date("2026-07-11T12:25:00.000Z"),
    });

    const completedRun = dbMocks.finishAutomationRun.mock.calls.at(-1)?.[1];
    const audit = JSON.parse(completedRun?.notes ?? "null");
    expect(audit).toEqual(
      expect.objectContaining({ scheduleVersion: claimedScheduleVersion }),
    );
    expect(Number.isInteger(audit.scheduleVersion)).toBe(true);
    expect(audit.scheduleVersion).toBeGreaterThanOrEqual(0);
  });

  it.each([{ scheduleVersion: 2 }, { alertGeneration: 1 }])("stops staged discovery before provider work when its refreshed search changes %j", async changed => {
    const course = { ...search.preferences[0].course, isPublic: true, policyNotes: null,
      automationEligibility: "ALLOWED", automationReason: "NONE", bookingAccessMode: "PUBLIC_SIGNED_OUT",
      detectedPlatform: "FOREUP", providerFamilyKey: "FOREUP",
      detectedBookingUrl: "https://foreupsoftware.com/index.php/booking/1/1#/teetimes",
      bookingMetadata: { scheduleId: 1, bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/1/1#/teetimes" } };
    const active = { ...search, mode: "OUTDOOR", checkLeaseToken: "check-lease", preferences: [
      { rank: 1, course }, { rank: 2, course: { ...course, id: "course-2", name: "Same-family sibling" } },
    ] };
    dbMocks.getActiveSearchForAutomation.mockResolvedValueOnce(active).mockResolvedValueOnce({ ...active, ...changed });
    monitoringDiscoveryMocks.prepareSearchMonitoring.mockResolvedValueOnce({ attemptedCourseIds: [course.id],
      appliedCourseIds: [course.id], failedCourseIds: [], deferredCourseIds: [], retryCourseIds: [] });

    await expect(runSearchCheck("search-1", "test")).rejects.toThrow("Search check lease is no longer current");

    expect(monitoringDiscoveryMocks.prepareSearchMonitoring).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ preferences: [{ rank: 1, course }] }), undefined, expect.any(Date),
      expect.objectContaining({ onSharedFacilityDetected: expect.any(Function) }));
    expect(providerRequestLeaseMocks.runWithProviderRequestLease).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbeIfChanged).not.toHaveBeenCalled();
  });

  it("logs a typed status delivery deferral as pending rather than failed", async () => {
    const deferred = new Error("delivery is waiting on durable reconciliation");
    deliveryOutboxMocks.isExpectedSearchEmailDeliveryControlFlow.mockImplementation(
      (error) => error === deferred,
    );
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockRejectedValue(
      deferred,
    );
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const failure = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      await expect(runSearchCheck("search-1", "test")).resolves.toEqual(
        expect.objectContaining({ statusEmailOutcome: "failed" }),
      );
      expect(warning).toHaveBeenCalledWith(
        "[email:status-pending]",
        expect.objectContaining({
          message: "delivery is waiting on durable reconciliation",
        }),
      );
      expect(failure).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
      failure.mockRestore();
    }
  });

  it("retains error severity for a genuine status delivery failure", async () => {
    const rejected = new Error("provider rejected delivery");
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockRejectedValue(
      rejected,
    );
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const failure = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      await expect(runSearchCheck("search-1", "test")).resolves.toEqual(
        expect.objectContaining({ statusEmailOutcome: "failed" }),
      );
      expect(failure).toHaveBeenCalledWith(
        "[email:status-failed]",
        expect.objectContaining({ message: "provider rejected delivery" }),
      );
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
      failure.mockRestore();
    }
  });

  it("does not swallow a status delivery lease loss", async () => {
    deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mockResolvedValue({
      prepared: false,
      deliveries: [],
      continuationGroups: [],
    });

    await expect(runSearchCheck("search-1", "test")).rejects.toThrow(
      "Search check lease is no longer current",
    );
    expect(dbMocks.finishAutomationRun).toHaveBeenLastCalledWith(
      "run-1",
      expect.objectContaining({ outcome: "failed" }),
    );
  });

  it("does not cover or count a pending match omitted from the setup report", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      requestedLayoutHoles: 18,
    });

    const result = await runSearchCheck("search-1", "test");

    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "setup", requestedLayoutHoles: 18 }),
    );
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(expect.objectContaining({ kind: "SETUP" }));
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "SETUP",
        payload: expect.objectContaining({ matchIds: [] }),
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        newlyAlertedMatches: 0,
        statusEmailOutcome: "sent",
      }),
    );
  });

  it("replaces a stale attempted setup with current content and a distinct logical key", async () => {
    deliveryOutboxMocks.getPendingStatusEmailReplacement.mockResolvedValue({
      kind: "SETUP",
      groups: [
        { kind: "SETUP", groupKey: "stale-setup-group" },
        { kind: "DAILY", groupKey: "stale-daily-group" },
      ],
      anyRecipientReached: false,
      ownerSent: false,
    });

    const result = await runSearchCheck("search-1", "test");

    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "SETUP",
        groupKey: expect.stringMatching(
          /^setup-[a-f0-9]+-replacement-[a-f0-9]+$/,
        ),
        supersededStatusGroups: [
          { kind: "SETUP", groupKey: "stale-setup-group" },
          { kind: "DAILY", groupKey: "stale-daily-group" },
        ],
      }),
    );
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledOnce();
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ statusEmailOutcome: "sent" }),
    );
  });

  it("flows the persisted pending state into setup-report NEW rows", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Monitored Course",
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-1",
          courseId: "course-1",
          startsAt: "2026-07-12T08:10:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
          priceCents: 6200,
          bookableHoleCounts: [9, 18],
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    dbMocks.recordTeeTimeMatch.mockResolvedValue({
      id: "match-1",
      alertStatus: "PENDING",
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([
      {
        ...pendingMatch,
        startsAt: new Date("2026-07-12T12:10:00.000Z"),
      },
    ]);

    const result = await runSearchCheck("search-1", "test");

    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "setup",
        courses: [
          expect.objectContaining({
            rank: 1,
            courseAddress: "1 Main Street, Glastonbury, CT 06033",
            matchingTimes: [
              expect.objectContaining({
                startsAt: "2026-07-12T08:10:00-04:00",
                bookableHoleCounts: [9, 18],
                isNew: true,
              }),
            ],
          }),
        ],
      }),
    );
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "SETUP",
        payload: expect.objectContaining({ matchIds: ["match-1"] }),
      }),
    );
    expect(result.newlyAlertedMatches).toBe(1);
  });

  it("does not persist or alert matches when source acceptance is rejected", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Monitored Course",
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-stale",
          courseId: "course-1",
          startsAt: "2026-07-12T08:10:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
          priceCents: 6200,
          bookableHoleCounts: [18],
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    courseMonitoringMocks.recordCourseMonitoringSuccess.mockResolvedValueOnce({
      sourceEvidenceAccepted: false,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({
      outcome: "CHECK_PENDING",
      availableMatches: 0,
      message: expect.stringContaining("superseded"),
    });
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
    expect(dbMocks.recordTeeTimeMatch).not.toHaveBeenCalled();
    expect(dbMocks.markMissingMatchesUnavailable).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseBookingFacts).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
  });

  it("does not persist or alert matches when a newer source wins after acceptance", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Monitored Course",
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-raced",
          courseId: "course-1",
          startsAt: "2026-07-12T08:10:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    dbMocks.commitCurrentCourseTeeTimeMatches.mockResolvedValueOnce({
      sourceEvidenceAccepted: false,
      persistedMatchStates: [],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      courseMonitoringMocks.recordCourseMonitoringSuccess,
    ).toHaveBeenCalled();
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "CHECK_PENDING",
      availableMatches: 0,
      message: expect.stringContaining("before customer updates"),
    });
    expect(dbMocks.recordTeeTimeMatch).not.toHaveBeenCalled();
    expect(dbMocks.markMissingMatchesUnavailable).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
  });

  it("fails closed without a match alert when provider output mixes safe and unsafe booking URLs", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Mixed Output Course",
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-safe",
          courseId: "course-1",
          startsAt: "2026-07-12T08:10:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
        },
        {
          sourceId: "slot-unsafe",
          courseId: "course-1",
          startsAt: "2026-07-12T08:20:00-04:00",
          availableSpots: 4,
          bookingUrl: "javascript:alert(1)",
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    deliveryOutboxMocks.getSafeOfficialBookingUrl.mockImplementation(
      (value: unknown) =>
        typeof value === "string" && value.startsWith("https://")
          ? value
          : undefined,
    );
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({
      outcome: "FETCH_FAILED",
      availableMatches: 0,
      message: expect.stringContaining("unsafe booking destination"),
    });
    expect(result.courseResults[0]).not.toHaveProperty("matchingTimes");
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceKind: "FAILURE",
        reconcileMatches: false,
        matches: [],
      }),
    );
    expect(dbMocks.recordTeeTimeMatch).not.toHaveBeenCalled();
    expect(dbMocks.markMissingMatchesUnavailable).not.toHaveBeenCalled();
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
  });

  it("covers every pending match in the setup email even beyond the visible pill limit", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    const localStartsAt = Array.from({ length: 17 }, (_, index) => {
      const totalMinutes = 7 * 60 + index * 10;
      const hours = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
      const minutes = String(totalMinutes % 60).padStart(2, "0");
      return `2026-07-12T${hours}:${minutes}:00-04:00`;
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: localStartsAt.map((startsAt, index) => ({
        sourceId: `slot-${index + 1}`,
        courseId: "course-1",
        startsAt,
        availableSpots: 4,
        bookingUrl: "https://example.com/book",
        priceCents: 6200,
        bookableHoleCounts: [9, 18],
      })),
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue(
      localStartsAt.map((startsAt, index) => ({
        ...pendingMatch,
        id: `match-${index + 1}`,
        startsAt: new Date(startsAt),
      })),
    );

    const result = await runSearchCheck("search-1", "test");

    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "SETUP",
        payload: expect.objectContaining({
          matchIds: localStartsAt.map((_, index) => `match-${index + 1}`),
          displayMatchIds: localStartsAt.map(
            (_, index) => `match-${index + 1}`,
          ),
        }),
      }),
    );
    expect(result.newlyAlertedMatches).toBe(17);
  });

  it("sends only a new-opening alert when status emails are disabled", async () => {
    deliveryPolicyMocks.areSearchStatusEmailsEnabled.mockReturnValue(false);
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-10T13:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Available Course",
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-1",
          courseId: "course-1",
          startsAt: "2026-07-12T08:00:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
          priceCents: 6100,
          bookableHoleCounts: [9, 18],
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });

    const result = await runSearchCheck("search-1", "test");

    expect(emailMocks.sendTeeTimeAlert).toHaveBeenCalledOnce();
    expect(emailMocks.sendTeeTimeAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        targetDate: "2026-07-12",
        startTime: "07:00",
        endTime: "10:00",
        players: 2,
        matches: [
          expect.objectContaining({
            courseId: "course-1",
            courseRank: 1,
            courseAddress: "1 Main Street, Glastonbury, CT 06033",
            bookableHoleCounts: [9, 18],
            isNew: true,
          }),
        ],
      }),
    );
    expect(emailMocks.sendSearchStatusEmail).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.prepareRecipientMatchDeliveryGroups,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          satisfiesStatusReport: false,
          statusSnapshot: expect.any(Array),
        }),
      }),
    );
    expect(
      deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(expect.objectContaining({ kind: "MATCH" }));
    expect(result).toEqual(
      expect.objectContaining({
        newlyAlertedMatches: 1,
        statusEmailOutcome: "skipped",
      }),
    );
  });

  it("uses the persisted match id when two rows share one course and tee time", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-10T13:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Available Course",
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-current",
          courseId: "course-1",
          startsAt: "2026-07-12T08:00:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
          priceCents: 6100,
          bookableHoleCounts: [9, 18],
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    dbMocks.recordTeeTimeMatch.mockResolvedValue({
      id: "match-current",
      alertStatus: "PENDING",
      availabilityCycle: 2,
    });
    const sharedStart = new Date("2026-07-12T12:00:00.000Z");
    const stale = {
      ...pendingMatch,
      id: "match-stale",
      availabilityCycle: 1,
      startsAt: sharedStart,
    };
    const current = {
      ...pendingMatch,
      id: "match-current",
      availabilityCycle: 2,
      startsAt: sharedStart,
    };
    dbMocks.listPendingMatchAlerts.mockResolvedValue([stale, current]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([stale, current]);

    await runSearchCheck("search-1", "test");

    expect(
      deliveryOutboxMocks.prepareRecipientMatchDeliveryGroups,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          matchIds: ["match-current"],
          matchRefs: [{ matchId: "match-current", availabilityCycle: 2 }],
          displayMatchIds: ["match-current"],
        }),
      }),
    );
  });

  it("covers every same-course opening in one MATCH delivery even when the email renders a concise subset", async () => {
    const localStartsAt = Array.from({ length: 9 }, (_, index) => {
      const totalMinutes = 7 * 60 + index * 20;
      const hours = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
      const minutes = String(totalMinutes % 60).padStart(2, "0");
      return `2026-07-12T${hours}:${minutes}:00-04:00`;
    });
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-10T13:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Available Course",
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: localStartsAt.map((startsAt, index) => ({
        sourceId: `slot-${index + 1}`,
        courseId: "course-1",
        startsAt,
        availableSpots: 4,
        bookingUrl: "https://example.com/book",
        priceCents: 6100,
        bookableHoleCounts: [9, 18],
      })),
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    const matches = localStartsAt.map((startsAt, index) => ({
      ...pendingMatch,
      id: `match-${index + 1}`,
      startsAt: new Date(startsAt),
    }));
    dbMocks.listPendingMatchAlerts.mockResolvedValue(matches);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue(matches);
    deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup.mockResolvedValue({
      finalized: true,
      status: "SENT",
      ownerSent: true,
      retainedMatchCount: 9,
      sentMatchCount: 9,
    });

    const result = await runSearchCheck("search-1", "test");

    const coveredIds = localStartsAt.map((_, index) => `match-${index + 1}`);
    expect(
      deliveryOutboxMocks.prepareRecipientMatchDeliveryGroups,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          matchIds: coveredIds,
          displayMatchIds: coveredIds,
          matchReport: expect.objectContaining({
            matches: expect.arrayContaining(
              coveredIds.map((matchId) => expect.objectContaining({ matchId })),
            ),
          }),
        }),
      }),
    );
    const preparedPayload =
      deliveryOutboxMocks.prepareRecipientMatchDeliveryGroups.mock.calls[0]?.[0]
        .payload;
    expect(preparedPayload.matchReport.matches).toHaveLength(9);
    expect(preparedPayload.matchIds).toContain("match-9");
    expect(result).toEqual(
      expect.objectContaining({
        newlyAlertedMatches: 9,
        statusEmailOutcome: "covered_by_match_alert",
      }),
    );
  });

  it("sends the daily update when a prepared MATCH group sends no valid match email", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-10T13:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-1",
          courseId: "course-1",
          startsAt: "2026-07-12T08:00:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
          priceCents: 6100,
          bookableHoleCounts: [9, 18],
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    dbMocks.recordTeeTimeMatch.mockResolvedValue({
      id: "match-1",
      alertStatus: "PENDING",
    });
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockImplementation(
      async (input) => {
        if (input.kind === "MATCH") {
          return [{ id: "delivery-1", status: "SUPPRESSED" }];
        }
        await input.send({
          recipient: "player@resend.dev",
          idempotencyKey: "tee-search-delivery-daily",
          payload: deliveryOutboxMocks.preparedPayload,
          assertCurrentDelivery: vi.fn().mockResolvedValue(undefined),
        });
        return [{ id: "daily-delivery", status: "SENT" }];
      },
    );
    deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup.mockImplementation(
      async (input) =>
        input.kind === "MATCH"
          ? {
              finalized: true,
              status: "SUPPRESSED",
              ownerSent: false,
              retainedMatchCount: 0,
              sentMatchCount: 0,
            }
          : {
              finalized: true,
              status: "SENT",
              ownerSent: true,
              retainedMatchCount: 0,
              sentMatchCount: 0,
            },
    );

    const result = await runSearchCheck("search-1", "test");

    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledOnce();
    expect(result).toEqual(
      expect.objectContaining({
        newlyAlertedMatches: 0,
        statusEmailOutcome: "sent",
      }),
    );
  });

  it("does not duplicate a daily update while an owner match obligation is still retryable", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-10T13:00:00.000Z"),
      additionalEmails: ["friend@resend.dev"],
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-1",
          courseId: "course-1",
          startsAt: "2026-07-12T08:00:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
          priceCents: 6100,
          bookableHoleCounts: [18],
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    deliveryOutboxMocks.prepareRecipientMatchDeliveryGroups.mockImplementation(
      async (input) => {
        deliveryOutboxMocks.preparedPayload = input.payload;
        return {
          prepared: true,
          hasExistingObligation: false,
          groups: [
            { groupKey: "owner-match", recipient: "player@resend.dev" },
            { groupKey: "friend-match", recipient: "friend@resend.dev" },
          ],
        };
      },
    );
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockImplementation(
      async (input) => {
        if (input.groupKey === "owner-match") {
          throw new Error("owner delivery pending");
        }
        await input.send({
          recipient: "friend@resend.dev",
          idempotencyKey: "friend-match-key",
          payload: deliveryOutboxMocks.preparedPayload,
          assertCurrentDelivery: vi.fn().mockResolvedValue(undefined),
        });
        return [{ id: "friend-delivery", status: "SENT" }];
      },
    );
    deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup.mockResolvedValue({
      finalized: true,
      status: "SENT",
      ownerSent: false,
      retainedMatchCount: 1,
      sentMatchCount: 0,
    });

    const result = await runSearchCheck("search-1", "test");

    expect(emailMocks.sendTeeTimeAlert).toHaveBeenCalledOnce();
    expect(emailMocks.sendSearchStatusEmail).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        newlyAlertedMatches: 0,
        statusEmailOutcome: "covered_by_match_alert",
      }),
    );
  });

  it("lets a freshly sent owner MATCH retry satisfy and retire the pending daily replacement", async () => {
    dbMocks.getActiveSearchForAutomation
      .mockResolvedValueOnce({
        ...search,
        statusEmailSentAt: new Date("2026-07-10T13:00:00.000Z"),
      })
      .mockResolvedValue({
        ...search,
        statusEmailSentAt: new Date("2026-07-11T12:10:00.000Z"),
      });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    deliveryOutboxMocks.listRetryableSearchEmailDeliveryGroups
      .mockResolvedValueOnce([
        {
          kind: "MATCH",
          groupKey: "owner-retry",
          createdAt: new Date("2026-07-11T11:00:00.000Z"),
          ownerRetryable: true,
        },
      ])
      .mockResolvedValue([]);
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockImplementation(
      async (input) => {
        await input.send({
          recipient: "player@resend.dev",
          idempotencyKey: "owner-retry-key",
          payload: { schemaVersion: 2, checkedAt: "2026-07-11T12:10:00.000Z" },
          assertCurrentDelivery: vi.fn().mockResolvedValue(undefined),
        });
        return [{ id: "owner-retry", status: "SENT" }];
      },
    );
    deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup.mockResolvedValue({
      finalized: true,
      status: "SENT",
      ownerSent: true,
      retainedMatchCount: 1,
      sentMatchCount: 1,
    });
    deliveryOutboxMocks.getPendingStatusEmailReplacement.mockResolvedValue({
      kind: "DAILY",
      groups: [{ kind: "DAILY", groupKey: "stale-daily" }],
      anyRecipientReached: false,
      ownerSent: false,
    });
    dbMocks.markSearchStatusEmailSent.mockResolvedValue({ count: 1 });

    const result = await runSearchCheck("search-1", "test");

    expect(emailMocks.sendTeeTimeAlert).toHaveBeenCalledOnce();
    expect(emailMocks.sendSearchStatusEmail).not.toHaveBeenCalled();
    expect(dbMocks.markSearchStatusEmailSent).toHaveBeenCalledWith(
      expect.objectContaining({
        searchId: "search-1",
        alertGeneration: 0,
        checkLeaseToken: "check-lease",
        snapshot: expect.any(Array),
      }),
    );
    expect(
      deliveryOutboxMocks.satisfyPendingDailyStatusReplacementWithMatch,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        groups: [{ kind: "DAILY", groupKey: "stale-daily" }],
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        newlyAlertedMatches: 1,
        statusEmailOutcome: "covered_by_match_alert",
      }),
    );
  });

  it("does not treat an already-sent owner as newly delivered when only a friend retry runs", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-10T13:00:00.000Z"),
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    deliveryOutboxMocks.listRetryableSearchEmailDeliveryGroups
      .mockResolvedValueOnce([
        {
          kind: "MATCH",
          groupKey: "friend-retry",
          createdAt: new Date("2026-07-11T11:00:00.000Z"),
          ownerRetryable: false,
        },
      ])
      .mockResolvedValue([]);
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockImplementation(
      async (input) => {
        await input.send({
          recipient:
            input.kind === "MATCH" ? "friend@resend.dev" : "player@resend.dev",
          idempotencyKey: `${input.kind.toLowerCase()}-retry-key`,
          payload:
            input.kind === "MATCH"
              ? { schemaVersion: 2, checkedAt: "2026-07-11T12:10:00.000Z" }
              : deliveryOutboxMocks.preparedPayload,
          assertCurrentDelivery: vi.fn().mockResolvedValue(undefined),
        });
        return [{ id: `${input.kind.toLowerCase()}-delivery`, status: "SENT" }];
      },
    );
    deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup.mockImplementation(
      async (input) =>
        input.kind === "MATCH"
          ? {
              finalized: true,
              status: "SENT",
              ownerSent: true,
              retainedMatchCount: 1,
              sentMatchCount: 1,
            }
          : {
              finalized: true,
              status: "SENT",
              ownerSent: true,
              retainedMatchCount: 0,
              sentMatchCount: 0,
            },
    );

    const result = await runSearchCheck("search-1", "test");

    expect(emailMocks.sendTeeTimeAlert).toHaveBeenCalledOnce();
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledOnce();
    expect(dbMocks.markSearchStatusEmailSent).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        newlyAlertedMatches: 0,
        statusEmailOutcome: "sent",
      }),
    );
  });

  it("records an unchanged unsupported course probe only once", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            bookingMethod: "UNKNOWN",
            automationEligibility: "UNKNOWN",
            automationReason: "NONE",
            policyNotes: null,
          },
        },
      ],
    });

    await runSearchCheck("search-1", "test");

    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "course-1",
        outcome: "NEEDS_ADAPTER",
        message: expect.stringContaining("Official booking surface inspected"),
      }),
    );
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
  });

  it("falls back to a safe official homepage when the detected booking URL is restricted", async () => {
    const restrictedBookingUrl = "https://example.com/checkout?session=private";
    const officialHomepage = "https://example.com/course";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedBookingUrl: restrictedBookingUrl,
            website: officialHomepage,
          },
        },
      ],
    });
    deliveryOutboxMocks.getSafeOfficialBookingUrl.mockImplementation(
      (value: unknown) =>
        typeof value === "string" && value !== restrictedBookingUrl
          ? value
          : undefined,
    );

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toEqual(
      expect.objectContaining({
        bookingUrl: officialHomepage,
        bookingAccess: "OFFICIAL_SITE",
      }),
    );
    expect(deliveryOutboxMocks.getSafeOfficialBookingUrl).toHaveBeenCalledWith(
      restrictedBookingUrl,
    );
    expect(deliveryOutboxMocks.getSafeOfficialBookingUrl).toHaveBeenCalledWith(
      officialHomepage,
    );
  });

  it("defers for provider capacity without suppressing a pending available match", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-11T12:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    providerRequestLeaseMocks.runWithProviderRequestLease.mockResolvedValue({
      acquired: false,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([pendingMatch]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([pendingMatch]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.supportRetryNeeded).toBe(true);
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.suppressSearchEmailDeliveriesForMatches,
    ).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).not.toHaveBeenCalled();
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
  });

  it.each([
    [new ReservationsPausedError(), "Online booking is paused"],
    [new PlayerCountUnavailableError(), "Change the player count"],
  ] as const)("keeps a saved search pending without claiming availability or opening a repair for %s", async (error, message) => {
    const bookingBaseUrl = "https://foreupsoftware.com/index.php/booking/19021/792#teetimes";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search, statusEmailSentAt: new Date("2026-07-11T12:00:00.000Z"),
      preferences: [{ rank: 1, course: {
        ...search.preferences[0].course, detectedPlatform: "FOREUP", providerFamilyKey: "FOREUP",
        detectedBookingUrl: bookingBaseUrl, bookingMetadata: { scheduleId: 792, bookingBaseUrl },
        automationEligibility: "ALLOWED", automationReason: "NONE", policyNotes: null,
      } }],
    });
    foreupPublicMocks.readForeupStandardPublicSchedule.mockRejectedValueOnce(error);
    const result = await runSearchCheck("search-1", "test");
    expect(result.courseResults[0]).toMatchObject({ outcome: "CHECK_PENDING", availableMatches: 0,
      message: expect.stringContaining(message) });
    expect(result.supportRetryNeeded).toBeFalsy();
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalledWith(expect.objectContaining({ outcome: "FETCH_FAILED" }));
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
  });

  it("retries a transient provider failure without suppressing a pending available match", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-11T12:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            detectedBookingUrl: "https://foreupsoftware.com/booking/course-1",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockRejectedValue(
      new Error("fetch failed"),
    );
    dbMocks.listPendingMatchAlerts.mockResolvedValue([pendingMatch]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([pendingMatch]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.supportRetryNeeded).toBe(true);
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "FETCH_FAILED",
        rawSummary: {
          providerExecution: "RUNNABLE_PROVIDER_CHECK",
          providerObservedAt: "2026-07-11T12:00:00.000Z",
        },
      }),
    );
    expect(
      dbMocks.recordCourseProbe.mock.calls.filter(
        ([input]) => input.outcome === "FETCH_FAILED",
      ),
    ).toHaveLength(1);
    expect(
      dbMocks.recordCourseProbeIfChanged.mock.calls.filter(
        ([input]) => input.outcome === "FETCH_FAILED",
      ),
    ).toHaveLength(0);
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "FETCH_FAILED",
        providerObservedAt: new Date("2026-07-11T12:00:00.000Z"),
      }),
    );
    expect(
      deliveryOutboxMocks.suppressSearchEmailDeliveriesForMatches,
    ).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).not.toHaveBeenCalled();
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
  });

  it("does not emit a match when the ordinary ForeUP Public class is unverified", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-11T12:00:00.000Z"),
      preferences: [{ rank: 1, course: {
        ...search.preferences[0].course,
        detectedPlatform: "FOREUP",
        providerFamilyKey: "FOREUP",
        detectedBookingUrl: "https://foreupsoftware.com/index.php/booking/19021#/teetimes",
        bookingMetadata: { scheduleId: 792, bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/19021#/teetimes" },
        automationEligibility: "ALLOWED", automationReason: "NONE", policyNotes: null,
      } }, { rank: 2, course: {
        ...search.preferences[0].course,
        id: "course-2",
        name: "Second Public Course",
        detectedPlatform: "FOREUP",
        providerFamilyKey: "FOREUP",
        detectedBookingUrl: "https://foreupsoftware.com/index.php/booking/19022#/teetimes",
        bookingMetadata: { scheduleId: 793, bookingBaseUrl: "https://foreupsoftware.com/index.php/booking/19022#/teetimes" },
        automationEligibility: "ALLOWED", automationReason: "NONE", policyNotes: null,
      } }],
    });
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValueOnce(null);
    const result = await runSearchCheck("search-1", "test");
    expect(result.supportRetryNeeded).toBe(true);
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(expect.objectContaining({ outcome: "FETCH_FAILED" }));
    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledOnce();
    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledWith(expect.objectContaining({ courseId: "course-2" }));
    expect(result.courseResults).toEqual(expect.arrayContaining([
      expect.objectContaining({ courseId: "course-1", outcome: "FETCH_FAILED" }),
      expect.objectContaining({ courseId: "course-2" }),
    ]));
    expect(dbMocks.recordTeeTimeMatch).not.toHaveBeenCalled();
    expect(deliveryOutboxMocks.prepareSearchEmailDeliveryGroup).not.toHaveBeenCalled();
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
  });

  it("keeps a failed provider observation unresolved when support persistence is not accepted", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl: "https://foreupsoftware.com/booking/course-1",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockRejectedValue(
      new Error("provider failed"),
    );
    supportIncidentMocks.reportCourseSupportIssue.mockResolvedValueOnce({
      incidentId: null,
      status: null,
      ownerAlerted: false,
      sourceEvidenceAccepted: null,
    });

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({ outcome: "CHECK_PENDING" });
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(
      providerExecutionMarkerMocks.markCourseProviderObservationUnreconciled,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: "provider-observation" }),
    );
    expect(
      providerExecutionMarkerMocks.releaseCourseProviderObservation,
    ).not.toHaveBeenCalled();
  });

  it("fails closed without provider evidence when observation ownership is lost", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl: "https://foreupsoftware.com/booking/course-1",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    providerExecutionMarkerMocks.heartbeatAssertOwned.mockImplementation(() => {
      throw new Error("provider observation ownership expired");
    });

    await expect(runSearchCheck("search-1", "test")).rejects.toThrow(
      "provider observation ownership expired",
    );

    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.recordCourseMonitoringSuccess,
    ).not.toHaveBeenCalled();
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(
      providerExecutionMarkerMocks.markCourseProviderObservationUnreconciled,
    ).toHaveBeenCalledOnce();
  });

  it("rejects a provider result when a successor takes the observation lease before the source transaction", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl: "https://foreupsoftware.com/booking/course-1",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    providerExecutionMarkerMocks.renewCourseProviderObservationInTransaction.mockResolvedValue(
      false,
    );

    await expect(runSearchCheck("search-1", "test")).rejects.toThrow(
      "Provider observation ownership expired",
    );

    expect(
      providerExecutionMarkerMocks.renewCourseProviderObservationInTransaction,
    ).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ leaseToken: "provider-observation" }),
    );
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(
      providerExecutionMarkerMocks.releaseCourseProviderObservationInTransaction,
    ).not.toHaveBeenCalled();
    expect(
      providerExecutionMarkerMocks.markCourseProviderObservationUnreconciled,
    ).toHaveBeenCalledOnce();
  });

  it("does not recreate an observation marker when work crashes after the canonical commit released it", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl: "https://foreupsoftware.com/booking/course-1",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: { courseId: "course-1" },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    providerExecutionMarkerMocks.renewCourseProviderObservationInTransaction
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);
    dbMocks.recordCourseProbe.mockRejectedValueOnce(
      new Error("simulated crash after canonical commit"),
    );

    await expect(runSearchCheck("search-1", "test")).rejects.toThrow(
      "simulated crash after canonical commit",
    );

    expect(
      providerExecutionMarkerMocks.releaseCourseProviderObservationInTransaction,
    ).toHaveBeenCalledOnce();
    expect(
      providerExecutionMarkerMocks.releaseCourseProviderObservationInTransaction
        .mock.invocationCallOrder[0],
    ).toBeLessThan(dbMocks.recordCourseProbe.mock.invocationCallOrder[0]);
    expect(
      providerExecutionMarkerMocks.markCourseProviderObservationUnreconciled,
    ).not.toHaveBeenCalled();
    expect(
      providerExecutionMarkerMocks.releaseCourseProviderObservation,
    ).not.toHaveBeenCalled();
  });

  it("keeps a confirmed provider outage in the operator queue without email", async () => {
    const firstDegradedAt = new Date("2026-07-11T12:00:00.000Z");
    const base = {
      ...search,
      statusEmailSentAt: new Date("2026-07-11T12:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "CHRONOGOLF",
            providerFamilyKey: "CHRONOGOLF",
            detectedBookingUrl:
              "https://www.chronogolf.com/club/blue-rock-golf-course",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              clubId: 7221,
              courseIds: ["course-1"],
              bookingBaseUrl:
                "https://www.chronogolf.com/club/blue-rock-golf-course",
            },
            monitoringStatus: {
              state: "DEGRADED_RETRYING",
              firstDegradedAt,
              failureFingerprint: "chronogolf-network",
              nextAutomaticAttemptAt: firstDegradedAt,
              revalidationRequestedAt: null,
            },
          },
        },
      ],
    };
    const confirmed = {
      ...base,
      preferences: [
        {
          ...base.preferences[0],
          course: {
            ...base.preferences[0].course,
            monitoringStatus: {
              ...base.preferences[0].course.monitoringStatus,
              state: "AUTO_INVESTIGATING",
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation
      .mockResolvedValueOnce(base)
      .mockResolvedValue(confirmed);
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isChronogolfMetadata.mockReturnValue(true);
    adapterMocks.fetchChronogolfSlots.mockRejectedValue(
      new Error("Chronogolf tee times returned 503"),
    );
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    await runSearchCheck("search-1", "test");

    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "MONITORING_OUTAGE" }),
    );
    expect(emailMocks.sendSearchStatusEmail).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "outage" }),
    );
  });

  it.each(["already notified", "earlier failure", "different recipient"] as const)(
    "uses the confirmed return of monitoring when the repair closes later (%s)",
    async scenario => {
      const bookingBaseUrl = "https://foreupsoftware.com/index.php/booking/19021/792#/teetimes";
      const restored = new Date("2026-07-11T12:01:00.000Z");
      const failed = new Date("2026-07-11T12:00:15.000Z");
      vi.setSystemTime(new Date("2026-07-11T12:07:00.000Z"));
      dbMocks.getActiveSearchForAutomation.mockResolvedValue({
        ...search, statusEmailSentAt: search.createdAt,
        preferences: [{ rank: 1, course: {
          ...search.preferences[0].course, isPublic: true, detectedPlatform: "FOREUP",
          providerFamilyKey: "FOREUP", detectedBookingUrl: bookingBaseUrl,
          bookingMetadata: { scheduleId: 792, bookingBaseUrl },
          automationEligibility: "ALLOWED", automationReason: "NONE", policyNotes: null,
          monitoringStatus: { state: "HEALTHY", lastFailureAt: failed, lastSuccessfulAt: restored,
            nextAutomaticAttemptAt: null, revalidationRequestedAt: null, stateChangedAt: restored },
          supportIncident: { status: "RESOLVED", resolution: "MONITORING_RESTORED", cycle: 1,
            id: "incident", firstSeenAt: failed, resolvedAt: new Date("2026-07-11T12:01:48.000Z") },
        } }],
      });
      deliveryOutboxMocks.listReachedMonitoringRecoveries.mockResolvedValue([{
        courseId: "course-1", recipient: scenario === "different recipient" ? "other@example.org" : search.user.email,
        sentAt: new Date(scenario === "earlier failure" ? "2026-07-11T12:00:01.000Z" : "2026-07-11T12:01:01.000Z"),
      }]);
      dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
      dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
      await runSearchCheck("search-1", "test");
      expect(deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mock.calls.filter(
        ([group]) => group.kind === "MONITORING_RECOVERY",
      )).toHaveLength(scenario === "already notified" ? 0 : 1);
    },
  );

  it("sends recovery to current recipients without requiring a reached outage", async () => {
    const firstDegradedAt = new Date("2026-07-11T11:30:00.000Z");
    const degraded = {
      ...search,
      additionalEmails: ["friend@resend.dev", "new@resend.dev"],
      statusEmailSentAt: new Date("2026-07-11T11:45:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "CHRONOGOLF",
            providerFamilyKey: "CHRONOGOLF",
            detectedBookingUrl:
              "https://www.chronogolf.com/club/blue-rock-golf-course",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              clubId: 7221,
              courseIds: ["course-1"],
              bookingBaseUrl:
                "https://www.chronogolf.com/club/blue-rock-golf-course",
            },
            monitoringStatus: {
              state: "AUTO_INVESTIGATING",
              firstDegradedAt,
              failureFingerprint: "chronogolf-network",
              nextAutomaticAttemptAt: new Date("2026-07-11T12:00:00.000Z"),
              revalidationRequestedAt: null,
            },
          },
        },
      ],
    };
    const healthy = {
      ...degraded,
      statusEmailSentAt: new Date("2026-07-11T11:45:00.000Z"),
      preferences: [
        {
          ...degraded.preferences[0],
          course: {
            ...degraded.preferences[0].course,
            monitoringStatus: {
              state: "HEALTHY",
              firstDegradedAt: null,
              failureFingerprint: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation
      .mockResolvedValueOnce(degraded)
      .mockResolvedValue(healthy);
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isChronogolfMetadata.mockReturnValue(true);
    adapterMocks.fetchChronogolfSlots.mockResolvedValue([]);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    await runSearchCheck("search-1", "test");

    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "MONITORING_RECOVERY", recipients: ["friend@resend.dev", "new@resend.dev", "player@resend.dev"] }),
    );
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "recovery" }),
    );
  });

  it("delivers a consolidated factual-final status update to every alert recipient", async () => {
    const finalizedSearch = {
      ...search,
      statusEmailSentAt: new Date("2026-07-11T11:00:00.000Z"),
      additionalEmails: ["friend@resend.dev"],
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedBookingUrl: null,
            website: "https://example.com/course",
            bookingMethod: "PHONE_ONLY",
            bookingPhone: "203-555-0100",
            automationEligibility: "BLOCKED",
            automationReason: "NO_ONLINE_BOOKING",
            intelligenceVerifiedAt: new Date("2026-07-11T11:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T11:00:00.000Z"),
            intelligenceConfidence: 0.99,
            monitoringStatus: {
              state: "FINAL_MANUAL",
              firstDegradedAt: null,
              failureFingerprint: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: new Date("2026-07-11T12:10:00.000Z"),
            },
            supportIncident: {
              id: "incident-final-1",
              cycle: 1,
              status: "RESOLVED",
              attemptLedger: null,
              firstSeenAt: new Date("2026-07-11T11:39:00.000Z"),
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(finalizedSearch);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    await runSearchCheck("search-1", "test");

    expect(
      deliveryOutboxMocks.listReachedMonitoringFinals,
    ).toHaveBeenCalledWith({
      searchId: "search-1",
      alertGeneration: 0,
    });
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "MONITORING_STATUS_UPDATE",
        recipients: ["player@resend.dev", "friend@resend.dev"],
        payload: expect.objectContaining({
          statusReport: expect.objectContaining({
            kind: "status-update",
            courses: [
              expect.objectContaining({
                courseId: "course-1",
                outcome: "MANUAL_DIRECT",
              }),
            ],
          }),
        }),
      }),
    );
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "status-update",
        courses: [expect.objectContaining({ outcome: "MANUAL_DIRECT" })],
      }),
    );
  });

  it("combines due factual-final and human-review courses into one status update", async () => {
    const episodeStartedAt = new Date("2026-07-11T11:39:00.000Z");
    const mixedSearch = {
      ...search,
      statusEmailSentAt: new Date("2026-07-11T11:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            id: "course-final",
            name: "Phone Course",
            detectedBookingUrl: null,
            bookingMethod: "PHONE_ONLY",
            bookingPhone: "203-555-0100",
            automationEligibility: "BLOCKED",
            automationReason: "NO_ONLINE_BOOKING",
            intelligenceVerifiedAt: new Date("2026-07-11T11:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T11:00:00.000Z"),
            intelligenceConfidence: 0.99,
            monitoringStatus: {
              state: "FINAL_MANUAL",
              firstDegradedAt: null,
              failureFingerprint: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: new Date("2026-07-11T12:10:00.000Z"),
            },
            supportIncident: {
              id: "incident-final",
              cycle: 1,
              status: "RESOLVED",
              attemptLedger: null,
              firstSeenAt: episodeStartedAt,
            },
          },
        },
        {
          rank: 2,
          course: {
            ...search.preferences[0].course,
            id: "course-human",
            name: "Human Review Course",
            detectedBookingUrl: "https://example.com/human-review",
            automationEligibility: "NEEDS_REVIEW",
            automationReason: "OTHER",
            monitoringStatus: {
              state: "ENGINEERING_VERIFICATION_NEEDED",
              firstDegradedAt: episodeStartedAt,
              failureFingerprint: "human-review",
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: episodeStartedAt,
            },
            supportIncident: {
              id: "incident-human",
              cycle: 1,
              status: "NEEDS_HUMAN",
              attemptLedger: buildExhaustedPlaybook(),
              humanReviewReason: "OTHER_TECHNICAL_LIMITATION",
              escalatedAt: episodeStartedAt,
              escalationDeadlineAt: episodeStartedAt,
              firstSeenAt: episodeStartedAt,
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(mixedSearch);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    await runSearchCheck("search-1", "test");

    const statusDeliveries =
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mock.calls.filter(
        ([input]) =>
          input.kind === "MONITORING_STATUS_UPDATE" ||
          input.kind === "MONITORING_OUTAGE",
      );
    expect(statusDeliveries).toHaveLength(1);
    expect(statusDeliveries[0]?.[0]).toEqual(
      expect.objectContaining({
        kind: "MONITORING_STATUS_UPDATE",
        payload: expect.objectContaining({
          statusReport: expect.objectContaining({
            kind: "status-update",
            courses: expect.arrayContaining([
              expect.objectContaining({ courseId: "course-final" }),
              expect.objectContaining({ courseId: "course-human" }),
            ]),
          }),
        }),
      }),
    );
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledOnce();
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "status-update",
        courses: expect.arrayContaining([
          expect.objectContaining({ courseId: "course-final" }),
          expect.objectContaining({ courseId: "course-human" }),
        ]),
      }),
    );
  });

  it("keeps a CPS access failure in engineering instead of creating a policy block", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: "https://policy-blocked.cps.golf/",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              provider: "CPS",
              siteName: "policy-blocked",
              bookingBaseUrl: "https://policy-blocked.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    adapterMocks.fetchCpsTeeSheet.mockRejectedValue(
      new Error("CPS configuration returned 403"),
    );
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults).toEqual([
      expect.objectContaining({
        outcome: "FETCH_FAILED",
        bookingUrl: "https://policy-blocked.cps.golf/",
      }),
    ]);
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "FETCH_FAILED",
        message: "CPS configuration returned 403",
        rawSummary: {
          providerExecution: "RUNNABLE_PROVIDER_CHECK",
          providerObservedAt: "2026-07-11T12:00:00.000Z",
        },
      }),
    );
    expect(dbMocks.recordBrowserDiscovery).not.toHaveBeenCalled();
    expect(dbMocks.applyBrowserDiscoveryToCourse).not.toHaveBeenCalled();
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        course: expect.objectContaining({ id: "course-1" }),
        kind: "FETCH_FAILED",
        providerObservedAt: new Date("2026-07-11T12:00:00.000Z"),
      }),
    );
    expect(
      supportIncidentMocks.resolveCourseSupportIncident,
    ).not.toHaveBeenCalled();
  });

  it("checks five mixed courses independently in one alert cycle", async () => {
    const baseCourse = {
      ...search.preferences[0].course,
      isPublic: true,
      phone: null,
      bookingPhone: null,
      policyNotes: null,
      monitoringStatus: null,
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...baseCourse,
            id: "course-success",
            name: "Working ForeUP Course",
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/1/1#/teetimes",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            bookingAccessMode: "PUBLIC_SIGNED_OUT",
            bookingMetadata: {
              scheduleId: 1,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/1/1#/teetimes",
            },
          },
        },
        {
          rank: 2,
          course: {
            ...baseCourse,
            id: "course-captcha",
            name: "Challenge Course",
            detectedPlatform: "CHRONOGOLF",
            providerFamilyKey: "CHRONOGOLF",
            detectedBookingUrl:
              "https://www.chronogolf.com/club/challenge-course",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            bookingAccessMode: "PUBLIC_SIGNED_OUT",
            bookingMetadata: {
              provider: "CHRONOGOLF",
              clubSlug: "challenge-course",
            },
          },
        },
        {
          rank: 3,
          course: {
            ...baseCourse,
            id: "course-phone",
            name: "Phone Booking Course",
            detectedPlatform: "UNKNOWN",
            providerFamilyKey: "MANUAL",
            detectedBookingUrl: null,
            bookingMethod: "PHONE_ONLY",
            bookingPhone: "203-555-0100",
            automationEligibility: "BLOCKED",
            automationReason: "NO_ONLINE_BOOKING",
            bookingAccessMode: "PHONE_ONLY",
            intelligenceVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            bookingMetadata: null,
          },
        },
        {
          rank: 4,
          course: {
            ...baseCourse,
            id: "course-reader",
            name: "Reader Candidate Course",
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl:
              "https://grassyhill.cps.golf/onlineresweb/search-teetime",
            automationEligibility: "NEEDS_REVIEW",
            automationReason: "OTHER",
            bookingAccessMode: "UNKNOWN",
            bookingMetadata: null,
          },
        },
        {
          rank: 5,
          course: {
            ...baseCourse,
            id: "course-technical",
            name: "Unverified Technical Course",
            detectedPlatform: "UNKNOWN",
            providerFamilyKey: "SOURCE_MISSING",
            detectedBookingUrl: "https://technical.example/book",
            automationEligibility: "NEEDS_REVIEW",
            automationReason: "OTHER",
            bookingAccessMode: "UNKNOWN",
            bookingMetadata: null,
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(true);
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    adapterMocks.fetchChronogolfSlots.mockRejectedValue(
      new Error("Public captcha challenge"),
    );
    localReaderMocks.getLocalReaderCourseKey.mockImplementation(
      (bookingUrl: string | null) =>
        bookingUrl?.includes("grassyhill") ? "cps:grassyhill.cps.golf" : null,
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "reader-job-1",
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");
    const outcomes = Object.fromEntries(
      result.courseResults.map((courseResult) => [
        courseResult.courseId,
        courseResult.outcome,
      ]),
    );

    expect(outcomes).toMatchObject({
      "course-success": "NO_MATCH",
      "course-captcha": "FETCH_FAILED",
      "course-phone": "MANUAL_DIRECT",
      "course-reader": "NEEDS_ADAPTER",
      "course-technical": "NEEDS_ADAPTER",
    });
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "course-reader",
      }),
    );
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        course: expect.objectContaining({ id: "course-reader" }),
        kind: "NEEDS_ADAPTER",
      }),
    );
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        course: expect.objectContaining({ id: "course-captcha" }),
        kind: "FETCH_FAILED",
      }),
    );
    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledOnce();
  });

  it("does not queue Grassy Hill for the local reader before browser discovery", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const grassyHillSearch = {
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Grassy Hill Country Club",
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(grassyHillSearch);
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    adapterMocks.fetchCpsTeeSheet.mockRejectedValue(
      new Error("CPS configuration returned 403"),
    );
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-1",
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "FETCH_FAILED",
      message: expect.stringContaining("403"),
    });
    expect(result.statusEmailOutcome).toBe("sent");
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledOnce();
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "setup",
        courses: [expect.objectContaining({ outcome: "FETCH_FAILED" })],
      }),
    );
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        course: expect.objectContaining({ id: "course-1" }),
        kind: "FETCH_FAILED",
        readPath: "TYPED_PROVIDER_ADAPTER",
      }),
    );
  });

  it("delivers a same-check recovery match once to every current recipient", async () => {
    const firstDegradedAt = new Date("2026-07-11T11:30:00.000Z");
    const monitoredCourse = {
      ...search.preferences[0].course,
      name: "Recovered Course",
      detectedPlatform: "FOREUP",
      providerFamilyKey: "FOREUP",
      detectedBookingUrl:
        "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
      automationEligibility: "ALLOWED",
      automationReason: "NONE",
      policyNotes: null,
      bookingMetadata: { courseId: "course-1" },
    };
    const degradedSearch = {
      ...search,
      additionalEmails: ["friend@example.com"],
      statusEmailSentAt: new Date("2026-07-11T11:40:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...monitoredCourse,
            monitoringStatus: {
              state: "DEGRADED_RETRYING",
              firstDegradedAt,
              failureFingerprint: "foreup-timeout",
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
            },
          },
        },
      ],
    };
    const healthySearch = {
      ...degradedSearch,
      preferences: [
        {
          rank: 1,
          course: {
            ...monitoredCourse,
            monitoringStatus: {
              state: "HEALTHY",
              firstDegradedAt: null,
              failureFingerprint: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation
      .mockResolvedValueOnce(degradedSearch)
      .mockResolvedValue(healthySearch);
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [
        {
          sourceId: "slot-1",
          courseId: "course-1",
          startsAt: "2026-07-12T08:10:00-04:00",
          availableSpots: 4,
          bookingUrl: "https://example.com/book",
          priceCents: 6200,
          bookableHoleCounts: [18],
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    dbMocks.recordTeeTimeMatch.mockResolvedValue({
      id: "match-1",
      alertStatus: "PENDING",
      availabilityCycle: 0,
    });
    dbMocks.listPendingMatchAlerts
      .mockResolvedValueOnce([pendingMatch])
      .mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([pendingMatch]);
    deliveryOutboxMocks.listReachedMonitoringOutages.mockResolvedValue([
      {
        courseId: "course-1",
        recipient: "player@resend.dev",
        sentAt: new Date("2026-07-11T11:40:00.000Z"),
        customerStatus: "RETRYING_AUTOMATICALLY",
      },
    ]);
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockImplementationOnce(
      async (input) => {
        const deliveries = [];
        for (const recipient of ["player@resend.dev", "friend@example.com"]) {
          await input.send({
            recipient,
            idempotencyKey: `tee-search-delivery-${recipient}`,
            payload: deliveryOutboxMocks.preparedPayload,
            assertCurrentDelivery: vi.fn().mockResolvedValue(undefined),
          });
          deliveries.push({ id: `delivery-${recipient}`, status: "SENT" });
        }
        return deliveries;
      },
    );

    const result = await runSearchCheck("search-1", "test");

    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledTimes(2);
    expect(
      emailMocks.sendSearchStatusEmail.mock.calls
        .map(([input]) => input.to)
        .sort(),
    ).toEqual(["friend@example.com", "player@resend.dev"]);
    for (const [input] of emailMocks.sendSearchStatusEmail.mock.calls) {
      expect(input).toEqual(
        expect.objectContaining({
          kind: "recovery",
          courses: [expect.objectContaining({ outcome: "MATCH_FOUND" })],
        }),
      );
    }
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "MONITORING_RECOVERY",
        recipients: ["player@resend.dev", "friend@example.com"],
        payload: expect.objectContaining({
          matchIds: ["match-1"],
          matchRefs: [{ matchId: "match-1", availabilityCycle: 0 }],
        }),
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        newlyAlertedMatches: 1,
        statusEmailOutcome: "sent",
      }),
    );
  });

  it("does not queue a Chronogolf reader before browser discovery", async () => {
    const bookingUrl = "https://www.chronogolf.com/club/hyde-park-golf-club";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Hyde Park Golf Club",
            detectedPlatform: "CHRONOGOLF",
            providerFamilyKey: "CHRONOGOLF",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              provider: "CHRONOGOLF",
              clubId: 4006,
              courseIds: ["5d8f129e-e7b8-4855-970c-bd3bc39879a3"],
              bookingBaseUrl: bookingUrl,
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isChronogolfMetadata.mockReturnValue(true);
    adapterMocks.fetchChronogolfSlots.mockRejectedValue(
      new Error("Chronogolf tee times returned 403"),
    );
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "chronogolf:hyde-park-golf-club",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-hyde-park",
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "FETCH_FAILED",
      message: expect.stringContaining("403"),
    });
    expect(dbMocks.recordCourseProbe).toHaveBeenCalled();
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "FETCH_FAILED",
        readPath: "TYPED_PROVIDER_ADAPTER",
      }),
    );
  });

  it("does not queue Grassy Hill for the local reader after an initial challenge", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Grassy Hill Country Club",
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    adapterMocks.fetchCpsTeeSheet.mockRejectedValue(
      Object.assign(new Error("Provider challenge detected"), {
        failureClass: "CHALLENGE",
      }),
    );
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-1",
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "FETCH_FAILED",
      message: expect.stringContaining("challenge"),
    });
    expect(dbMocks.recordCourseProbe).toHaveBeenCalled();
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "FETCH_FAILED",
        readPath: "TYPED_PROVIDER_ADAPTER",
      }),
    );
  });

  it("records the first typed-adapter failure in the newly opened incident cycle", async () => {
    const playbook = installPlaybookPersistence({
      version: 1,
      events: [],
    });
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockRejectedValue(
      new Error("ForeUp tee times returned 503"),
    );
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(
      playbook
        .getLedger()
        .events.map((event) => [event.stage, event.transition]),
    ).toEqual([
      ["OFFICIAL_IDENTITY", "STARTED"],
      ["OFFICIAL_IDENTITY", "COMPLETED"],
      ["TYPED_ADAPTER", "STARTED"],
      ["TYPED_ADAPTER", "FAILED_RETRYABLE"],
    ]);
    expect(assessAutomationPlaybook(playbook.getLedger(), 1)).toMatchObject({
      conclusion: "INCOMPLETE",
      nextStage: "TYPED_ADAPTER",
      stages: expect.arrayContaining([
        expect.objectContaining({
          stage: "TYPED_ADAPTER",
          attemptCount: 1,
          status: "FAILED_RETRYABLE",
        }),
      ]),
    });
    expect(result).toMatchObject({
      supportRetryNeeded: true,
      supportRetryAt: new Date("2026-07-11T12:12:00.000Z"),
    });
  });

  it("retries a typed adapter learned during official HTTP discovery and closes the current cycle before resolution", async () => {
    const playbook = installPlaybookPersistence(
      buildPlaybookThroughTypedAdapter(),
    );
    const initialSearch = {
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "UNKNOWN",
            providerFamilyKey: "SOURCE_MISSING",
            detectedBookingUrl: "https://learned.example/tee-times",
            automationEligibility: "UNKNOWN",
            automationReason: "OTHER",
            policyNotes: null,
            bookingMetadata: null,
            supportIncident: playbook.context(),
          },
        },
      ],
    };
    const refreshedSearch = {
      ...initialSearch,
      preferences: [
        {
          rank: 1,
          course: {
            ...initialSearch.preferences[0].course,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation
      .mockResolvedValueOnce(initialSearch)
      .mockResolvedValue(refreshedSearch);
    monitoringDiscoveryMocks.prepareSearchMonitoring.mockResolvedValue({
      attemptedCourseIds: ["course-1"],
      appliedCourseIds: ["course-1"],
      failedCourseIds: [],
      deferredCourseIds: [],
      retryCourseIds: [],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      monitoringDiscoveryMocks.prepareSearchMonitoring,
    ).toHaveBeenCalledWith(
      initialSearch,
      undefined,
      new Date("2026-07-11T12:10:00.000Z"),
      {
        includeCourseIds: ["course-1"],
        forceFreshCourseIds: ["course-1"],
      },
    );
    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledOnce();
    const transitions =
      courseMonitoringMocks.recordCourseMonitoringPlaybookTransition.mock.calls.map(
        ([input]) => ({
          stage: input.stage,
          transition: input.transition,
        }),
      );
    expect(transitions).toEqual([
      { stage: "OFFICIAL_HTTP_DISCOVERY", transition: "STARTED" },
      { stage: "OFFICIAL_HTTP_DISCOVERY", transition: "COMPLETED" },
      { stage: "HTTP_ADAPTER_RETRY", transition: "STARTED" },
      { stage: "HTTP_ADAPTER_RETRY", transition: "SUCCEEDED" },
    ]);
    expect(transitions).not.toContainEqual({
      stage: "HTTP_ADAPTER_RETRY",
      transition: "NOT_APPLICABLE",
    });
    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
    expect(assessAutomationPlaybook(playbook.getLedger(), 1)).toMatchObject({
      cycle: 1,
      conclusion: "MONITORING_RESTORED",
      nextStage: null,
    });
    const successTransitionIndex = transitions.findIndex(
      (transition) => transition.transition === "SUCCEEDED",
    );
    expect(
      courseMonitoringMocks.recordCourseMonitoringPlaybookTransition.mock
        .invocationCallOrder[successTransitionIndex],
    ).toBeGreaterThan(
      courseMonitoringMocks.recordCourseMonitoringSuccess.mock
        .invocationCallOrder[0]!,
    );
    expect(
      courseMonitoringMocks.recordCourseMonitoringSuccess,
    ).toHaveBeenCalled();
    expect(
      supportIncidentMocks.resolveCourseSupportIncident,
    ).not.toHaveBeenCalled();
  });

  it("reports a completed reader challenge without returning to CHECK_PENDING", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const readerObservedAt = new Date("2026-07-11T12:08:00.000Z");
    const playbook = installPlaybookPersistence(
      buildPlaybookThroughBrowserRetry(),
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Grassy Hill Country Club",
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            supportIncident: playbook.context(),
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    adapterMocks.fetchCpsTeeSheet.mockRejectedValue(
      Object.assign(new Error("Provider challenge detected"), {
        failureClass: "CHALLENGE",
      }),
    );
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-terminal",
      queueDisposition: "TERMINAL",
      readerResultStatus: "ACCESS_CHALLENGE",
      providerObservedAt: readerObservedAt,
      failureObservedAt: readerObservedAt,
      completedAt: new Date("2026-07-11T12:10:00.000Z"),
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({
      outcome: "FETCH_FAILED",
      message: expect.stringContaining("stopped safely"),
    });
    expect(result.courseResults[0]?.outcome).not.toBe("CHECK_PENDING");
    expect(result.statusEmailOutcome).toBe("sent");
    expect(adapterMocks.fetchCpsTeeSheet).not.toHaveBeenCalled();
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "READER_CANDIDATE",
        readPath: "LOCAL_READER_TERMINAL",
        providerObservedAt: readerObservedAt,
        failureObservedAt: readerObservedAt,
      }),
    );
    const assessment = assessAutomationPlaybook(playbook.getLedger(), 1);
    expect(assessment).toMatchObject({
      conclusion: "INCOMPLETE",
      nextStage: "INDEPENDENT_CONFIRMATION",
      technicalObservationCount: 1,
    });
    expect(playbook.getLedger().events.at(-1)).toMatchObject({
      stage: "LOCAL_READER",
      transition: "TECHNICAL_LIMITATION",
      technicalReason: "CAPTCHA_OR_QUEUE",
    });
  });

  it("queues an immediate retry when a reader success lands between reads", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const playbook = installPlaybookPersistence(
      buildPlaybookThroughBrowserRetry(),
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Reader Only Public Course",
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            monitoringMode: "LOCAL_READER_ONLY",
            supportIncident: playbook.context(),
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-success",
      status: "COMPLETED",
      queueDisposition: "SUCCESS",
      readerResultStatus: "NO_AVAILABILITY",
      providerObservedAt: new Date("2026-07-11T12:09:00.000Z"),
      failureObservedAt: null,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({
      outcome: "CHECK_PENDING",
      message: expect.stringContaining("ready"),
    });
    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(result.supportRetryNeeded).toBe(true);
  });

  it("does not let a reader expiry boundary fence a delayed valid provider success", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const readerClaimedAt = new Date("2026-07-11T12:05:00.000Z");
    const delayedSuccessObservedAt = new Date("2026-07-11T12:07:00.000Z");
    const expiredAt = new Date("2026-07-11T12:08:00.000Z");
    const receiptAt = new Date("2026-07-11T12:10:00.000Z");
    vi.setSystemTime(receiptAt);
    const playbook = installPlaybookPersistence(
      buildPlaybookThroughBrowserRetry(),
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Reader Only Public Course",
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            monitoringMode: "LOCAL_READER_ONLY",
            supportIncident: playbook.context(),
            monitoringStatus: {
              state: "HEALTHY",
              firstDegradedAt: null,
              failureFingerprint: null,
              lastSuccessfulAt: delayedSuccessObservedAt,
              lastFailureAt: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: delayedSuccessObservedAt,
            },
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-expired",
      status: "EXPIRED",
      queueDisposition: "TERMINAL",
      readerResultStatus: "EXPIRED",
      providerObservedAt: null,
      failureObservedAt: null,
    });
    supportIncidentMocks.reportCourseSupportIssue.mockResolvedValueOnce({
      incidentId: "incident-1",
      status: "AUTO_INVESTIGATING",
      ownerAlerted: false,
      sourceEvidenceAccepted: false,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "READER_CANDIDATE",
        readPath: "LOCAL_READER_TERMINAL",
        failureObservedAt: delayedSuccessObservedAt,
        now: receiptAt,
      }),
    );
    const issue =
      supportIncidentMocks.reportCourseSupportIssue.mock.calls.at(-1)?.[0];
    expect(issue).not.toHaveProperty("providerObservedAt");
    expect(result.courseResults[0]).toMatchObject({ outcome: "CHECK_PENDING" });
    expect(readerClaimedAt.getTime()).toBeLessThan(
      delayedSuccessObservedAt.getTime(),
    );
    expect(delayedSuccessObservedAt.getTime()).toBeLessThan(
      expiredAt.getTime(),
    );
    expect(expiredAt.getTime()).toBeLessThan(receiptAt.getTime());
  });

  it("does not let a t2 local-reader configuration receipt outrank a delayed t1 reader result", async () => {
    const priorMonitoringAt = new Date("2026-07-11T12:00:00.000Z");
    const readerClaimedAt = new Date("2026-07-11T12:05:00.000Z");
    const configurationReceiptAt = new Date("2026-07-11T12:10:00.000Z");
    const readerConsumedAt = new Date("2026-07-11T12:12:00.000Z");
    vi.setSystemTime(configurationReceiptAt);
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Reader Only Public Course",
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CUSTOM",
            detectedBookingUrl: "https://unapproved.example/tee-times",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            monitoringMode: "LOCAL_READER_ONLY",
            bookingMetadata: null,
            monitoringStatus: {
              state: "HEALTHY",
              firstDegradedAt: null,
              failureFingerprint: null,
              lastSuccessfulAt: priorMonitoringAt,
              lastFailureAt: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: priorMonitoringAt,
            },
          },
        },
      ],
    });
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(null);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({ outcome: "NEEDS_ADAPTER" });
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        course: expect.objectContaining({ id: "course-1" }),
        kind: "BLOCKED_TOOLING",
        readPath: "LOCAL_READER_CONFIGURATION",
        failureObservedAt: priorMonitoringAt,
        now: configurationReceiptAt,
      }),
    );
    const issue =
      supportIncidentMocks.reportCourseSupportIssue.mock.calls.at(-1)?.[0];
    expect(issue).not.toHaveProperty("providerObservedAt");
    expect(issue.failureObservedAt).not.toEqual(configurationReceiptAt);
    expect(readerClaimedAt.getTime()).toBeGreaterThan(
      issue.failureObservedAt.getTime(),
    );
    expect(readerConsumedAt.getTime()).toBeGreaterThan(
      configurationReceiptAt.getTime(),
    );
  });

  it("uses durable provider-intelligence source time for unsupported coverage instead of receipt time", async () => {
    const priorMonitoringAt = new Date("2026-07-11T12:00:00.000Z");
    const providerIntelligenceAt = new Date("2026-07-11T12:05:00.000Z");
    const receiptAt = new Date("2026-07-11T12:10:00.000Z");
    vi.setSystemTime(receiptAt);
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            automationReason: "OTHER",
            intelligenceVerifiedAt: providerIntelligenceAt,
            intelligenceReviewAt: null,
            intelligenceConfidence: null,
            policyNotes: null,
            monitoringStatus: {
              state: "HEALTHY",
              firstDegradedAt: null,
              failureFingerprint: null,
              lastSuccessfulAt: priorMonitoringAt,
              lastFailureAt: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: priorMonitoringAt,
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    await runSearchCheck("search-1", "test");

    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        course: expect.objectContaining({ id: "course-1" }),
        kind: "NEEDS_ADAPTER",
        providerObservedAt: providerIntelligenceAt,
        failureObservedAt: providerIntelligenceAt,
        now: receiptAt,
      }),
    );
    expect(
      supportIncidentMocks.reportCourseSupportIssue.mock.calls.at(-1)?.[0]
        .failureObservedAt,
    ).not.toEqual(receiptAt);
  });

  it.each([false, true])("queues ordinary local-reader monitoring after a successful investigation is resolved (superseded challenge: %s)", async (supersededChallenge) => {
    const course = installResolvedLocalReaderMonitoring();
    if (supersededChallenge) {
      Object.assign(course, {
        automationEligibility: "NEEDS_REVIEW",
        automationReason: "CAPTCHA_OR_QUEUE",
        intelligenceConfidence: 0.95,
        intelligenceReviewAt: new Date("2026-07-31T12:00:00.000Z"),
      });
    }
    const bookingUrl = course.detectedBookingUrl;
    const resolvedIncident = course.supportIncident;
    const lastSuccessfulAt = course.monitoringStatus.lastSuccessfulAt;
    const incidentBeforeCheck = structuredClone(resolvedIncident);
    expect(
      assessAutomationPlaybook(resolvedIncident.attemptLedger, 1).conclusion,
    ).toBe("MONITORING_RESTORED");
    expect(getLocalReaderCourseKey(bookingUrl)).not.toBeNull();
    expect(resolveProviderCapability(course).isRunnable).toBe(false);

    const result = await runSearchCheck("search-1", "test");

    expect.soft(result.courseResults[0]).toMatchObject({
      outcome: "CHECK_PENDING",
      availableMatches: 0,
    });
    expect
      .soft(localReaderMocks.getFreshLocalReaderObservation)
      .toHaveBeenCalledOnce();
    expect
      .soft(localReaderMocks.queueLocalReaderJob)
      .toHaveBeenCalledExactlyOnceWith({
        searchId: "search-1",
        courseId: "course-1",
        scheduleVersion: 1,
        targetDate: "2026-07-12",
        players: 2,
        bookingUrl,
      });
    expect
      .soft(supportIncidentMocks.reportCourseSupportIssue)
      .not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.recordCourseMonitoringPlaybookTransition,
    ).not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.recordCourseMonitoringSuccess,
    ).not.toHaveBeenCalled();
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(resolvedIncident).toEqual(incidentBeforeCheck);
    expect(course.monitoringStatus.lastSuccessfulAt).toEqual(lastSuccessfulAt);
  });

  it.each([true, false])("uses a recovered browser method over a runnable adapter only with current proof (%s)", async (proven) => {
    const course = buildResolvedLocalReaderCourse();
    const bookingUrl = "https://www.chronogolf.com/club/arizona-biltmore-golf-club-arizona-phoenix";
    Object.assign(course, {
      providerFamilyKey: "CHRONOGOLF", detectedPlatform: "CHRONOGOLF",
      detectedBookingUrl: bookingUrl, automationEligibility: "ALLOWED", automationReason: "NONE",
      bookingMetadata: { clubId: 123, courseIds: ["test"], bookingBaseUrl: bookingUrl },
    });
    installResolvedLocalReaderMonitoring(course);
    dbMocks.lastSuccessUsedReader.mockResolvedValue(proven);
    await runSearchCheck("search-1", "test");
    expect(dbMocks.lastSuccessUsedReader).toHaveBeenCalledWith(course.id, bookingUrl, course.monitoringStatus.lastSuccessfulAt);
    expect(localReaderMocks.getFreshLocalReaderObservation).toHaveBeenCalledTimes(proven ? 1 : 0);
    expect(providerRequestLeaseMocks.runWithProviderRequestLease).toHaveBeenCalledTimes(proven ? 0 : 1);
  });

  it.each(["NO_AVAILABILITY", "AVAILABLE"] as const)(
    "consumes %s through ordinary local-reader monitoring without rewriting a resolved investigation",
    async (readerStatus) => {
      const course = installResolvedLocalReaderMonitoring();
      const incidentBeforeCheck = structuredClone(course.supportIncident);
      const providerObservedAt = new Date("2026-07-11T12:09:00.000Z");
      const outcome = readerStatus === "AVAILABLE" ? "MATCH_FOUND" : "NO_MATCH";
      localReaderMocks.getFreshLocalReaderObservation.mockResolvedValue({
        jobId: "steady-state-reader-job",
        status: readerStatus,
        observedAt: providerObservedAt,
        readerVersion: "cps-rendered-v1",
        teeSheet: {
          slots:
            readerStatus === "AVAILABLE"
              ? [
                  {
                    sourceId: "steady-state-reader-slot",
                    courseId: course.id,
                    startsAt: "2026-07-12T08:10:00",
                    availableSpots: 4,
                    bookingUrl: course.detectedBookingUrl,
                    priceCents: 6200,
                    holes: 18,
                    bookableHoleCounts: [18],
                  },
                ]
              : [],
          targetDateStatus: "OPEN",
          bookingWindowEvidence: null,
        },
      });

      const result = await runSearchCheck("search-1", "test");

      expect(result.courseResults[0]).toMatchObject({
        outcome,
        availableMatches: readerStatus === "AVAILABLE" ? 1 : 0,
      });
      expect(localReaderMocks.getFreshLocalReaderObservation)
        .toHaveBeenCalledExactlyOnceWith({
          searchId: "search-1",
          courseId: "course-1",
          scheduleVersion: 1,
          targetDate: "2026-07-12",
          players: 2,
          bookingUrl: course.detectedBookingUrl,
        });
      expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
      expect(
        courseMonitoringMocks.recordCourseMonitoringSuccess,
      ).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          courseId: course.id,
          outcome,
          providerObservedAt,
          localReaderSource: {
            jobId: "steady-state-reader-job",
            searchId: "search-1",
            scheduleVersion: 1,
            resultStatus: readerStatus,
          },
        }),
      );
      expect(dbMocks.commitCurrentCourseTeeTimeMatches)
        .toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            searchId: "search-1",
            courseId: course.id,
            checkLeaseToken: "check-lease",
            providerObservedAt,
            sourceKind: "SUCCESS",
            localReaderObservation: {
              jobId: "steady-state-reader-job",
              scheduleVersion: 1,
              resultStatus: readerStatus,
              monitoringOutcome: outcome,
            },
          }),
        );
      expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome,
          rawSummary: expect.objectContaining({
            providerExecution: "LOCAL_BROWSER_READER",
            providerObservedAt: providerObservedAt.toISOString(),
          }),
        }),
      );
      expect(supportIncidentMocks.reportCourseSupportIssue).not.toHaveBeenCalled();
      expect(
        courseMonitoringMocks.recordCourseMonitoringPlaybookTransition,
      ).not.toHaveBeenCalled();
      expect(
        providerRequestLeaseMocks.runWithProviderRequestLease,
      ).not.toHaveBeenCalled();
      expect(course.supportIncident).toEqual(incidentBeforeCheck);
    },
  );

  it.each([
    {
      reason: "newer provider intelligence",
      coursePatch: { intelligenceVerifiedAt: new Date("2026-07-01T12:00:00Z") },
    },
    {
      reason: "newer accepted CAPTCHA intelligence",
      coursePatch: {
        automationEligibility: "NEEDS_REVIEW",
        automationReason: "CAPTCHA_OR_QUEUE",
        intelligenceVerifiedAt: new Date("2026-07-01T12:00:00Z"),
        intelligenceReviewAt: new Date("2026-07-31T12:00:00Z"),
        intelligenceConfidence: 0.95,
      },
    },
    {
      reason: "a current technical-final state",
      coursePatch: {
        automationEligibility: "NEEDS_REVIEW",
        automationReason: "CAPTCHA_OR_QUEUE",
        intelligenceVerifiedAt: new Date("2026-07-01T12:00:00Z"),
        intelligenceReviewAt: new Date("2026-07-31T12:00:00Z"),
        intelligenceConfidence: 0.95,
      },
      monitoringPatch: { state: "FINAL_TECHNICAL" },
      incidentPatch: { resolution: "HUMAN_VERIFIED_TECHNICAL_LIMITATION" },
    },
    {
      reason: "missing provider intelligence time",
      coursePatch: { intelligenceVerifiedAt: null },
    },
    {
      reason: "newer failure evidence",
      monitoringPatch: { lastFailureAt: new Date("2026-07-01T12:00:00Z") },
    },
    {
      reason: "pending revalidation",
      monitoringPatch: {
        revalidationRequestedAt: new Date("2026-07-01T12:00:00Z"),
      },
    },
    {
      reason: "a non-restored resolution",
      incidentPatch: { resolution: "TECHNICAL_LIMITATION_CLASSIFIED" },
    },
    {
      reason: "missing resolution proof",
      incidentPatch: { resolution: null },
    },
    {
      reason: "non-healthy monitoring",
      monitoringPatch: { state: "DEGRADED_RETRYING" },
    },
    {
      reason: "missing past success",
      monitoringPatch: { lastSuccessfulAt: null },
    },
    {
      reason: "a future success timestamp",
      monitoringPatch: { lastSuccessfulAt: new Date("2026-07-12T12:00:00Z") },
    },
    {
      reason: "an unresolved investigation before browser discovery",
      incidentPatch: {
        status: "AUTO_INVESTIGATING",
        resolution: null,
        attemptLedger: buildPlaybookThroughTypedAdapter(),
      },
    },
  ])(
    "does not reuse ordinary local-reader monitoring with $reason",
    async ({ coursePatch, monitoringPatch, incidentPatch }) => {
      const previousCourse = installResolvedLocalReaderMonitoring();
      const course = {
        ...previousCourse,
        ...coursePatch,
        monitoringStatus: {
          ...previousCourse.monitoringStatus,
          ...monitoringPatch,
        },
        supportIncident: {
          ...previousCourse.supportIncident,
          ...incidentPatch,
        },
      };
      dbMocks.getActiveSearchForAutomation.mockResolvedValue({
        ...search,
        status: "ACTIVE",
        trafficClass: "PUBLIC",
        syntheticMultiCycle: false,
        preferences: [{ rank: 1, course }],
      });
      dbMocks.getCourseMonitoringPlaybookContext.mockResolvedValue(
        course.supportIncident,
      );

      await runSearchCheck("search-1", "test");

      expect(
        localReaderMocks.getFreshLocalReaderObservation,
      ).not.toHaveBeenCalled();
      expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
      expect(
        courseMonitoringMocks.recordCourseMonitoringSuccess,
      ).not.toHaveBeenCalled();
      expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
      expect(
        providerRequestLeaseMocks.runWithProviderRequestLease,
      ).not.toHaveBeenCalled();
    },
  );

  it.each(["failed", "deferred"])(
    "does not reuse ordinary local-reader monitoring when preparation is %s",
    async (preparation) => {
      installResolvedLocalReaderMonitoring();
      if (preparation === "failed") {
        monitoringDiscoveryMocks.prepareSearchMonitoring.mockRejectedValue(
          new Error("Monitoring preparation is unavailable"),
        );
      } else {
        monitoringDiscoveryMocks.prepareSearchMonitoring.mockResolvedValue({
          attemptedCourseIds: [],
          appliedCourseIds: [],
          failedCourseIds: [],
          deferredCourseIds: ["course-1"],
          retryCourseIds: ["course-1"],
        });
      }

      await runSearchCheck("search-1", "test");

      expect(
        localReaderMocks.getFreshLocalReaderObservation,
      ).not.toHaveBeenCalled();
      expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
      expect(
        courseMonitoringMocks.recordCourseMonitoringSuccess,
      ).not.toHaveBeenCalled();
      expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
      expect(
        courseMonitoringMocks.recordCourseMonitoringPlaybookTransition,
      ).not.toHaveBeenCalled();
    },
  );

  it.each(["AUTOMATIC", "LOCAL_READER_ONLY"] as const)(
    "keeps %s routing authoritative during ordinary local-reader monitoring with a runnable server adapter",
    async (monitoringMode) => {
      const priorCourse = installResolvedLocalReaderMonitoring();
      const course = {
        ...priorCourse,
        monitoringMode,
        bookingMetadata: {
          provider: "CPS",
          siteName: "steady-state-reader",
          bookingBaseUrl: "https://steady-state-reader.cps.golf/",
          courseIds: [1],
        },
      };
      adapterMocks.isForeupMetadata.mockReturnValue(false);
      adapterMocks.isCpsMetadata.mockReturnValue(true);
      expect(resolveProviderCapability(course).isRunnable).toBe(true);
      dbMocks.getActiveSearchForAutomation.mockResolvedValue({
        ...search,
        status: "ACTIVE",
        trafficClass: "PUBLIC",
        syntheticMultiCycle: false,
        preferences: [{ rank: 1, course }],
      });
      const result = await runSearchCheck("search-1", "test");

      if (monitoringMode === "AUTOMATIC") {
        expect(
          localReaderMocks.getFreshLocalReaderObservation,
        ).not.toHaveBeenCalled();
        expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
        expect(adapterMocks.fetchCpsTeeSheet).toHaveBeenCalledOnce();
        expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
      } else {
        expect(localReaderMocks.getFreshLocalReaderObservation)
          .toHaveBeenCalledOnce();
        expect(localReaderMocks.queueLocalReaderJob).toHaveBeenCalledOnce();
        expect(adapterMocks.fetchCpsTeeSheet).not.toHaveBeenCalled();
        expect(result.courseResults[0]).toMatchObject({ outcome: "CHECK_PENDING" });
      }
      expect(
        courseMonitoringMocks.recordCourseMonitoringPlaybookTransition,
      ).not.toHaveBeenCalled();
    },
  );

  it("keeps an operator-selected reader after recovery without typed-provider intelligence", async () => {
    const priorCourse = installResolvedLocalReaderMonitoring();
    const course = {...priorCourse, monitoringMode: "LOCAL_READER_ONLY", intelligenceVerifiedAt: null,
      bookingMetadata: {provider: "CPS", siteName: "steady-state-reader",
        bookingBaseUrl: "https://steady-state-reader.cps.golf/", courseIds: [1]}};
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({...search,
      preferences: [{rank: 1, course}]});
    const result = await runSearchCheck("search-1", "test");
    expect(result.courseResults[0].outcome).toBe("CHECK_PENDING");
    expect(localReaderMocks.queueLocalReaderJob).toHaveBeenCalledOnce();
    expect(adapterMocks.fetchCpsTeeSheet).not.toHaveBeenCalled();
    expect(providerRequestLeaseMocks.runWithProviderRequestLease).not.toHaveBeenCalled();
  });

  it.each(["ACCESS_CHALLENGE", "PAGE_MISMATCH", "READER_ERROR"] as const)("consumes a fresh ordinary-reader %s without requeueing or rewriting its closed playbook", async (readerStatus) => {
    const course = installResolvedLocalReaderMonitoring();
    const incidentBeforeCheck = structuredClone(course.supportIncident);
    const providerObservedAt = new Date("2026-07-11T12:09:00.000Z");
    const sourceTransaction = { transaction: "accepted-reader-source" };
    localReaderMocks.getFreshLocalReaderObservation.mockResolvedValue({
      jobId: "steady-state-reader-job",
      status: readerStatus,
      observedAt: providerObservedAt,
      readerVersion: "cps-rendered-v1",
      teeSheet: null,
    });
    supportIncidentMocks.reportCourseSupportIssue.mockImplementation(
      async (input) => {
        await input.onSourceAccepted?.(sourceTransaction);
        return {
          incidentId: course.supportIncident.id,
          status: "AUTO_INVESTIGATING",
          ownerAlerted: false,
          sourceEvidenceAccepted: true,
        };
      },
    );

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({ outcome: "FETCH_FAILED" });
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(supportIncidentMocks.reportCourseSupportIssue)
      .toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: "READER_CANDIDATE",
          readPath: "LOCAL_READER_TERMINAL",
          providerObservedAt,
          failureObservedAt: providerObservedAt,
          onSourceAccepted: expect.any(Function),
        }),
      );
    expect(
      localReaderMocks.markCompletedLocalReaderProviderObservationConsumedInTransaction,
    ).toHaveBeenCalledExactlyOnceWith(sourceTransaction, {
      courseId: "course-1",
      searchId: "search-1",
      scheduleVersion: 1,
      checkLeaseToken: "check-lease",
      jobId: "steady-state-reader-job",
      providerObservedAt,
      resultStatus: readerStatus,
    });
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "FETCH_FAILED",
        rawSummary: expect.objectContaining({
          providerExecution: "LOCAL_BROWSER_READER",
          providerObservedAt: providerObservedAt.toISOString(),
          readerStatus,
          playbookConclusion: null,
        }),
      }),
    );
    expect(
      courseMonitoringMocks.recordCourseMonitoringPlaybookTransition,
    ).not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.confirmCourseMonitoringTechnicalFinal,
    ).not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.recordCourseMonitoringFinalClassification,
    ).not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.recordCourseMonitoringSuccess,
    ).not.toHaveBeenCalled();
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(course.supportIncident).toEqual(incidentBeforeCheck);
  });

  it.each([false, true])("does not invent playbook execution after ordinary-reader terminal handling (anchored result: %s)", async (anchoredResult) => {
    const course = installResolvedLocalReaderMonitoring();
    const closedIncident = structuredClone(course.supportIncident);
    let newCycleLedger: AutomationPlaybookLedger = { version: 1, events: [] };
    dbMocks.getCourseMonitoringPlaybookContext.mockImplementation(async () => ({
      id: course.supportIncident.id,
      cycle: 2,
      status: "AUTO_INVESTIGATING",
      attemptLedger: newCycleLedger,
    }));
    courseMonitoringMocks.recordCourseMonitoringPlaybookTransition.mockImplementation(
      async (input) => {
        newCycleLedger = appendAutomationPlaybookEvent(newCycleLedger, {
          cycle: 2,
          observedAt: new Date(),
          stage: input.stage,
          transition: input.transition,
          readPath: input.readPath,
          evidenceKind: input.evidenceKind,
          failureFingerprint: input.failureFingerprint,
          runtimeVersion: input.runtimeVersion,
          failureClass: input.failureClass,
          skipReason: input.skipReason,
          factualDisposition: input.factualDisposition,
          technicalReason: input.technicalReason,
          note: input.note,
        });
        return {
          replayed: false,
          incidentId: course.supportIncident.id,
          incidentRevision: newCycleLedger.events.length,
          ledger: newCycleLedger,
          assessment: assessAutomationPlaybook(newCycleLedger, 2),
        };
      },
    );
    // A result can finish between the first observation lookup and queue
    // lookup. That anchored failure can legitimately open a new cycle. The
    // null-source variant is a defensive callee-boundary control, not proof
    // that an expired job may override the existing successful source.
    const terminalObservedAt = anchoredResult
      ? new Date("2026-07-11T12:09:00.000Z")
      : null;
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "expired-ordinary-reader-job",
      status: anchoredResult ? "COMPLETED" : "EXPIRED",
      queueDisposition: "TERMINAL",
      readerResultStatus: anchoredResult ? "READER_ERROR" : "EXPIRED",
      failureObservedAt: terminalObservedAt,
      providerObservedAt: terminalObservedAt,
    });
    supportIncidentMocks.reportCourseSupportIssue.mockResolvedValue({
      incidentId: course.supportIncident.id,
      status: "AUTO_INVESTIGATING",
      ownerAlerted: false,
      sourceEvidenceAccepted: true,
    });

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({
      outcome: "FETCH_FAILED",
      supportStatus: "IN_OPERATOR_QUEUE",
    });
    expect(localReaderMocks.queueLocalReaderJob).toHaveBeenCalledOnce();
    expect(supportIncidentMocks.reportCourseSupportIssue)
      .toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: "READER_CANDIDATE",
          readPath: "LOCAL_READER_TERMINAL",
          failureObservedAt: terminalObservedAt ?? course.monitoringStatus.lastSuccessfulAt,
        }),
      );
    expect(
      supportIncidentMocks.reportCourseSupportIssue.mock.calls[0][0]
        .providerObservedAt,
    ).toEqual(terminalObservedAt ?? undefined);
    const recordedProbes = [
      ...dbMocks.recordCourseProbe.mock.calls,
      ...dbMocks.recordCourseProbeIfChanged.mock.calls,
    ];
    expect(recordedProbes.some(([probe]) => probe.outcome === "FETCH_FAILED")).toBe(true);
    for (const [probe] of [
      ...dbMocks.recordCourseProbe.mock.calls,
      ...dbMocks.recordCourseProbeIfChanged.mock.calls,
    ]) {
      expect(probe.rawSummary?.providerExecution).toBeUndefined();
    }
    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(
      localReaderMocks.markCompletedLocalReaderProviderObservationConsumedInTransaction,
    ).not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.recordCourseMonitoringSuccess,
    ).not.toHaveBeenCalled();
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).not.toHaveBeenCalled();
    expect
      .soft(courseMonitoringMocks.recordCourseMonitoringPlaybookTransition)
      .not.toHaveBeenCalled();
    expect.soft(newCycleLedger.events).toHaveLength(0);
    expect(course.supportIncident).toEqual(closedIncident);
  });

  it("does not let a local reader bypass browser stages for a stored technical block", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Grassy Hill Country Club",
            isPublic: true,
            detectedPlatform: "UNKNOWN",
            providerFamilyKey: "UNKNOWN",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            intelligenceVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            policyNotes: null,
            bookingMetadata: null,
          },
        },
      ],
    });
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-1",
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      localReaderMocks.getFreshLocalReaderObservation,
    ).not.toHaveBeenCalled();
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NEEDS_ADAPTER",
    });
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "NEEDS_ADAPTER" }),
    );
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalled();
  });

  it("requires independent confirmation after a fresh reader challenge", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const playbook = installPlaybookPersistence(
      buildPlaybookThroughBrowserRetry(),
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Grassy Hill Country Club",
            isPublic: true,
            detectedPlatform: "UNKNOWN",
            providerFamilyKey: "UNKNOWN",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            monitoringStatus: {
              state: "REVALIDATING_FINAL",
              firstDegradedAt: new Date("2026-07-11T11:00:00.000Z"),
              failureFingerprint: "reader-challenge",
              nextAutomaticAttemptAt: new Date("2026-07-11T12:00:00.000Z"),
              revalidationRequestedAt: new Date("2026-07-11T12:00:00.000Z"),
              stateChangedAt: new Date("2026-07-11T12:00:00.000Z"),
            },
            supportIncident: playbook.context(),
            bookingMetadata: null,
          },
        },
      ],
    });
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.getFreshLocalReaderObservation.mockResolvedValue({
      jobId: "reader-job-challenge",
      status: "ACCESS_CHALLENGE",
      observedAt: new Date("2026-07-11T12:01:00.000Z"),
      readerVersion: "cps-rendered-v1",
      teeSheet: null,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      courseMonitoringMocks.confirmCourseMonitoringTechnicalFinal,
    ).not.toHaveBeenCalled();
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(
      localReaderMocks.getFreshLocalReaderObservation,
    ).toHaveBeenCalledWith({
      searchId: "search-1",
      courseId: "course-1",
      scheduleVersion: 1,
      targetDate: "2026-07-12",
      players: 2,
      bookingUrl,
      notBefore: PLAYBOOK_OBSERVED_AT,
    });
    expect(
      courseMonitoringMocks.recordCourseMonitoringPlaybookTransition,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "LOCAL_READER",
        transition: "TECHNICAL_LIMITATION",
        now: new Date("2026-07-11T12:01:00.000Z"),
      }),
    );
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "READER_CANDIDATE",
        readerStatus: "ACCESS_CHALLENGE",
        providerObservedAt: new Date("2026-07-11T12:01:00.000Z"),
        failureObservedAt: new Date("2026-07-11T12:01:00.000Z"),
        readPath: "LOCAL_READER_TERMINAL",
      }),
    );
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "FETCH_FAILED",
        rawSummary: {
          providerExecution: "LOCAL_BROWSER_READER",
          providerObservedAt: "2026-07-11T12:01:00.000Z",
          readerStatus: "ACCESS_CHALLENGE",
          playbookConclusion: "INCOMPLETE",
        },
      }),
    );
    expect(result.courseResults[0]).toMatchObject({
      outcome: "FETCH_FAILED",
      message: expect.stringContaining("independent signed-out confirmation"),
    });
    expect(
      localReaderMocks.markCompletedLocalReaderProviderObservationConsumedInTransaction,
    ).toHaveBeenCalledWith(
      {},
      {
        courseId: "course-1",
        searchId: "search-1",
        scheduleVersion: 1,
        checkLeaseToken: "check-lease",
        jobId: "reader-job-challenge",
        providerObservedAt: new Date("2026-07-11T12:01:00.000Z"),
        resultStatus: "ACCESS_CHALLENGE",
      },
    );
    expect(
      localReaderMocks
        .markCompletedLocalReaderProviderObservationConsumedInTransaction.mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      courseMonitoringMocks.recordCourseMonitoringPlaybookTransition.mock
        .invocationCallOrder[0],
    );
    expect(assessAutomationPlaybook(playbook.getLedger(), 1)).toMatchObject({
      conclusion: "INCOMPLETE",
      nextStage: "INDEPENDENT_CONFIRMATION",
      technicalObservationCount: 1,
    });
    expect(
      courseMonitoringMocks.recordCourseMonitoringFinalClassification,
    ).not.toHaveBeenCalled();
    expect(
      supportIncidentMocks.resolveCourseSupportIncident,
    ).not.toHaveBeenCalled();
  });

  it("applies independent factual proof before the human-review short circuit", async () => {
    const attemptLedger = buildIndependentFactualFinalPlaybook();
    let freshCycleStatus = "NOT_OPEN";
    courseMonitoringMocks.recordCourseMonitoringFinalClassification.mockImplementationOnce(
      async (input) => {
        freshCycleStatus = "AUTO_INVESTIGATING";
        await input.onSourceAccepted?.({}, input.evidence.observedAt);
        return { sourceEvidenceAccepted: true };
      },
    );
    supportIncidentMocks.resolveCourseSupportIncident.mockImplementationOnce(
      async () => {
        freshCycleStatus = "RESOLVED";
        return null;
      },
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            bookingMethod: "PHONE_ONLY",
            bookingPhone: "203-555-0100",
            monitoringStatus: {
              state: "ENGINEERING_VERIFICATION_NEEDED",
              firstDegradedAt: new Date("2026-07-11T11:00:00.000Z"),
              failureFingerprint: "reader-review",
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: new Date("2026-07-11T11:30:00.000Z"),
            },
            supportIncident: {
              id: "incident-independent-final",
              cycle: 1,
              status: "NEEDS_HUMAN",
              attemptLedger,
              firstSeenAt: new Date("2026-07-11T11:00:00.000Z"),
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({
      outcome: "MANUAL_DIRECT",
      monitoringDisposition: "MANUAL_FINAL",
    });
    expect(result.courseResults[0]?.supportStatus).toBeUndefined();
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.recordCourseMonitoringFinalClassification,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "course-1",
        state: "FINAL_MANUAL",
        outcome: "MANUAL_DIRECT",
      }),
    );
    expect(freshCycleStatus).toBe("AUTO_INVESTIGATING");
    expect(
      supportIncidentMocks.resolveCourseSupportIncident,
    ).not.toHaveBeenCalled();
  });

  it("falls through to a provider check when stale factual-final evidence loses to a newer monitoring source", async () => {
    const attemptLedger = buildIndependentFactualFinalPlaybook();
    const staleFinalAt = new Date("2026-07-11T12:00:00.000Z");
    const newerSuccessAt = new Date("2026-07-11T12:05:00.000Z");
    courseMonitoringMocks.recordCourseMonitoringFinalClassification.mockResolvedValue(
      { sourceEvidenceAccepted: false },
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            bookingMethod: "PHONE_ONLY",
            bookingPhone: "203-555-0100",
            automationEligibility: "BLOCKED",
            automationReason: "NO_ONLINE_BOOKING",
            intelligenceVerifiedAt: staleFinalAt,
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
            monitoringStatus: {
              state: "HEALTHY",
              firstDegradedAt: null,
              failureFingerprint: null,
              lastSuccessfulAt: newerSuccessAt,
              lastFailureAt: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: newerSuccessAt,
            },
            supportIncident: {
              id: "incident-stale-final",
              cycle: 1,
              status: "AUTO_INVESTIGATING",
              attemptLedger,
              firstSeenAt: staleFinalAt,
            },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      courseMonitoringMocks.recordCourseMonitoringFinalClassification,
    ).toHaveBeenCalledTimes(2);
    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledOnce();
    expect(dbMocks.markMissingMatchesUnavailable).toHaveBeenCalledOnce();
    expect(
      dbMocks.markMissingMatchesUnavailable.mock.calls[0]?.[0].transaction,
    ).toBeUndefined();
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).toHaveBeenCalledOnce();
    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
  });

  it("falls through to a provider check when a stale technical-final snapshot loses source acceptance", async () => {
    const staleTechnicalAt = new Date("2026-07-11T12:00:00.000Z");
    const newerSuccessAt = new Date("2026-07-11T12:05:00.000Z");
    courseMonitoringMocks.runWithAcceptedCourseIntelligenceEvidence.mockResolvedValue(
      { sourceEvidenceAccepted: false },
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            automationEligibility: "BLOCKED",
            automationReason: "ACCOUNT_REQUIRED",
            intelligenceVerifiedAt: staleTechnicalAt,
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
            monitoringStatus: {
              state: "FINAL_TECHNICAL",
              firstDegradedAt: null,
              failureFingerprint: null,
              lastSuccessfulAt: newerSuccessAt,
              lastFailureAt: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: newerSuccessAt,
            },
          },
        },
      ],
    });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({
      slots: [],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: null,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      courseMonitoringMocks.runWithAcceptedCourseIntelligenceEvidence,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        evidenceObservedAt: staleTechnicalAt,
        expectedDisposition: "TECHNICAL_FINAL",
      }),
    );
    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledOnce();
    expect(dbMocks.markMissingMatchesUnavailable).toHaveBeenCalledOnce();
    expect(
      dbMocks.markMissingMatchesUnavailable.mock.calls[0]?.[0].transaction,
    ).toBeUndefined();
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).toHaveBeenCalledOnce();
    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
  });

  it("uses only the local reader when the persisted monitoring mode requires it", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const playbook = installPlaybookPersistence({ version: 1, events: [] });
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Reader Only Public Course",
            isPublic: true,
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            monitoringMode: "LOCAL_READER_ONLY",
            intelligenceVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            policyNotes: null,
            supportIncident: {
              ...playbook.context(),
              firstSeenAt: new Date("2026-07-11T12:00:00.000Z"),
            },
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-only",
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      localReaderMocks.getFreshLocalReaderObservation,
    ).toHaveBeenCalledWith({
      searchId: "search-1",
      courseId: "course-1",
      scheduleVersion: 1,
      targetDate: "2026-07-12",
      players: 2,
      bookingUrl,
      notBefore: PLAYBOOK_OBSERVED_AT,
    });
    expect(localReaderMocks.queueLocalReaderJob).toHaveBeenCalledWith({
      searchId: "search-1",
      courseId: "course-1",
      scheduleVersion: 1,
      targetDate: "2026-07-12",
      players: 2,
      bookingUrl,
      notBefore: PLAYBOOK_OBSERVED_AT,
    });
    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(adapterMocks.fetchCpsTeeSheet).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "CHECK_PENDING",
      message: expect.stringContaining("in progress"),
    });
  });

  it("persists one failure probe when a local-reader precheck has no source timestamp", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const playbook = installPlaybookPersistence({ version: 1, events: [] });
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Reader Only Public Course",
            isPublic: true,
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            monitoringMode: "LOCAL_READER_ONLY",
            intelligenceVerifiedAt: null,
            monitoringStatus: null,
            policyNotes: null,
            supportIncident: {
              ...playbook.context(),
              firstSeenAt: new Date("2026-07-11T12:00:00.000Z"),
            },
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.getFreshLocalReaderObservation.mockRejectedValue(
      new Error("reader precheck unavailable"),
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue(null);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({ outcome: "FETCH_FAILED" });
    expect(
      dbMocks.recordCourseProbeIfChanged.mock.calls.filter(
        ([input]) => input.outcome === "FETCH_FAILED",
      ),
    ).toHaveLength(1);
    expect(
      dbMocks.recordCourseProbe.mock.calls.filter(
        ([input]) => input.outcome === "FETCH_FAILED",
      ),
    ).toHaveLength(0);
    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "READER_CANDIDATE",
        readPath: "LOCAL_READER_ONLY",
        failureObservedAt: new Date("2026-07-11T12:10:00.000Z"),
      }),
    );
  });

  it("resumes an equal accepted local-reader source and atomically clears its booking-window fence", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const playbook = installPlaybookPersistence({ version: 1, events: [] });
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      date: new Date("2026-07-29T00:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Reader Only Public Course",
            isPublic: true,
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            monitoringMode: "LOCAL_READER_ONLY",
            intelligenceVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            policyNotes: null,
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "05:00",
            bookingWindowSource: "PROVIDER_CONFIG",
            bookingWindowConfidence: 1,
            bookingWindowEvidenceUrl: bookingUrl,
            bookingWindowCheckedAt: new Date("2026-07-01T12:00:00.000Z"),
            bookingWindowObservedAt: new Date("2026-06-01T12:00:00.000Z"),
            supportIncident: {
              ...playbook.context(),
              firstSeenAt: new Date("2026-07-11T12:00:00.000Z"),
            },
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.getFreshLocalReaderObservation.mockResolvedValue({
      jobId: "reader-job-booking-window",
      status: "NO_AVAILABILITY",
      observedAt: new Date("2026-07-11T12:09:00.000Z"),
      readerVersion: "cps-rendered-v1",
      teeSheet: {
        slots: [],
        targetDateStatus: "UNKNOWN",
        bookingWindowEvidence: null,
      },
    });
    courseMonitoringMocks.recordCourseMonitoringSuccess.mockResolvedValueOnce({
      sourceEvidenceAccepted: false,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "course-1",
        outcome: "NO_MATCH",
        rawSummary: expect.objectContaining({
          providerExecution: "LOCAL_BROWSER_READER",
          providerObservedAt: "2026-07-11T12:09:00.000Z",
          bookingWindow: expect.objectContaining({
            releaseDate: "2026-07-15",
          }),
        }),
      }),
    );
    expect(
      courseMonitoringMocks.recordCourseMonitoringSuccess,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "course-1",
        outcome: "NO_MATCH",
        providerObservedAt: new Date("2026-07-11T12:09:00.000Z"),
        localReaderSource: {
          jobId: "reader-job-booking-window",
          searchId: "search-1",
          scheduleVersion: 1,
          resultStatus: "NO_AVAILABILITY",
        },
      }),
    );
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NO_MATCH",
      bookingWindow: {
        releaseDate: "2026-07-15",
        exactTime: true,
      },
    });
    expect(dbMocks.commitCurrentCourseTeeTimeMatches).toHaveBeenCalledWith(
      expect.objectContaining({
        localReaderObservation: {
          jobId: "reader-job-booking-window",
          scheduleVersion: 1,
          resultStatus: "NO_AVAILABILITY",
          monitoringOutcome: "NO_MATCH",
          resumePreviouslyAcceptedSource: true,
        },
      }),
    );
  });

  it.each(["fresh", "queued"])("keeps a %s browser booking pause pending without inventing inventory or a repair", async (path) => {
    const playbook = installPlaybookPersistence(buildPlaybookThroughBrowserRetry());
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search, statusEmailSentAt: new Date("2026-07-11T12:00:00.000Z"),
      preferences: [{ rank: 1, course: {
        ...search.preferences[0].course, isPublic: true, detectedPlatform: "CUSTOM",
        providerFamilyKey: "TENFORE", detectedBookingUrl: "https://fox.tenfore.golf/public-course",
        automationEligibility: "BLOCKED", automationReason: "CAPTCHA_OR_QUEUE",
        monitoringMode: "LOCAL_READER_ONLY", supportIncident: playbook.context(), bookingMetadata: null,
      } }],
    });
    const observedAt = new Date("2026-07-11T12:09:00.000Z");
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue("tenfore:public-course");
    localReaderMocks.getFreshLocalReaderObservation.mockResolvedValue(path === "fresh" ? {
      status: "BOOKING_PAUSED", observedAt, readerVersion: "tenfore-rendered-v5", teeSheet: null,
    } : null);
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-paused", status: "COMPLETED", queueDisposition: "PAUSED",
      readerResultStatus: "BOOKING_PAUSED", providerObservedAt: observedAt, failureObservedAt: null,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    const result = await runSearchCheck("search-1", "test");
    expect(result.courseResults[0]).toMatchObject({
      outcome: "CHECK_PENDING", availableMatches: 0, message: ONLINE_BOOKING_PAUSED,
    });
    expect(localReaderMocks.queueLocalReaderJob).toHaveBeenCalledTimes(path === "fresh" ? 0 : 1);
    expect(result.supportRetryNeeded).toBeFalsy();
    expect(supportIncidentMocks.reportCourseSupportIssue).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).not.toHaveBeenCalled();
    expect(emailMocks.sendTeeTimeAlert).not.toHaveBeenCalled();
  });

  it("does not reopen a reader-only job after its cycle advances to independent confirmation", async () => {
    const bookingUrl =
      "https://grassyhill.cps.golf/onlineresweb/search-teetime";
    const playbook = installPlaybookPersistence(
      buildPlaybookThroughBrowserRetry(),
    );
    const buildReaderOnlySearch = () => ({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Reader Only Public Course",
            isPublic: true,
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl: bookingUrl,
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            monitoringMode: "LOCAL_READER_ONLY",
            intelligenceVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            policyNotes: null,
            supportIncident: {
              ...playbook.context(),
              firstSeenAt: new Date("2026-07-11T12:00:00.000Z"),
            },
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    dbMocks.getActiveSearchForAutomation.mockImplementation(async () =>
      buildReaderOnlySearch(),
    );
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.queueLocalReaderJob.mockResolvedValue({
      id: "local-job-terminal",
      status: "COMPLETED",
      queueDisposition: "TERMINAL",
      readerResultStatus: "PAGE_MISMATCH",
      providerObservedAt: new Date("2026-07-11T12:09:00.000Z"),
      failureObservedAt: new Date("2026-07-11T12:09:00.000Z"),
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const first = await runSearchCheck("search-1", "test");
    expect(first.courseResults[0]).toMatchObject({ outcome: "FETCH_FAILED" });
    expect(first.courseResults[0]?.outcome).not.toBe("CHECK_PENDING");
    expect(assessAutomationPlaybook(playbook.getLedger(), 1)).toMatchObject({
      conclusion: "INCOMPLETE",
      nextStage: "INDEPENDENT_CONFIRMATION",
    });
    expect(localReaderMocks.queueLocalReaderJob).toHaveBeenCalledOnce();

    vi.setSystemTime(new Date("2026-07-11T12:16:00.000Z"));
    const second = await runSearchCheck("search-1", "test");

    expect(second.courseResults[0]).toMatchObject({
      outcome: "NEEDS_ADAPTER",
      message: expect.stringContaining("independent signed-out confirmation"),
    });
    expect(second.courseResults[0]?.outcome).not.toBe("CHECK_PENDING");
    expect(localReaderMocks.queueLocalReaderJob).toHaveBeenCalledOnce();
    expect(
      localReaderMocks.getFreshLocalReaderObservation,
    ).toHaveBeenCalledOnce();
    expect(assessAutomationPlaybook(playbook.getLedger(), 1)).toMatchObject({
      conclusion: "INCOMPLETE",
      nextStage: "INDEPENDENT_CONFIRMATION",
    });
  });

  it("retains public slots outside the alert window without turning them into alert matches", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({ ...search, preferences: [{ rank: 1, course: {
      ...search.preferences[0].course, detectedPlatform: "FOREUP", automationEligibility: "ALLOWED", automationReason: "NONE",
      bookingMetadata: { courseId: "course-1" },
    } }] });
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({ slots: [{ sourceId: "outside-window", courseId: "course-1",
      startsAt: "2026-07-12T17:10:00-04:00", availableSpots: 1, holes: 18, bookingUrl: "https://example.com/book", priceCents: 6200,
    }], targetDateStatus: "OPEN", bookingWindowEvidence: null });
    const result = await runSearchCheck("search-1", "test");
    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH", availableMatches: 0 });
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(expect.objectContaining({ rawSummary: expect.objectContaining({
      publicAvailability: expect.objectContaining({ date: "2026-07-12", times: [{ startsAt: "2026-07-12T21:10:00.000Z",
        availableSpots: 1, holes: 18, priceCents: 6200, bookingUrl: "https://example.com/book" }] }),
    }) }));
  });

  it("uses the CPS server adapter before an available local-reader result", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            detectedPlatform: "CUSTOM",
            providerFamilyKey: "CPS",
            detectedBookingUrl:
              "https://grassyhill.cps.golf/onlineresweb/search-teetime",
            bookingMetadata: {
              provider: "CPS",
              siteName: "grassyhill",
              bookingBaseUrl: "https://grassyhill.cps.golf/",
              courseIds: [1],
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    localReaderMocks.getFreshLocalReaderObservation.mockResolvedValue({
      status: "AVAILABLE",
      observedAt: new Date("2026-07-11T12:01:00.000Z"),
      readerVersion: "cps-rendered-v1",
      teeSheet: {
        slots: [
          {
            sourceId: "local-grassy-hill-2026-07-12T08:10:00-18",
            courseId: "course-1",
            startsAt: "2026-07-12T08:10:00",
            availableSpots: 4,
            bookingUrl:
              "https://grassyhill.cps.golf/onlineresweb/search-teetime",
            priceCents: 8200,
            holes: 18,
            bookableHoleCounts: [9, 18],
          },
        ],
        targetDateStatus: "OPEN",
        bookingWindowEvidence: null,
      },
    });

    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchCpsTeeSheet).toHaveBeenCalledOnce();
    expect(
      localReaderMocks.getFreshLocalReaderObservation,
    ).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NO_MATCH",
      availableMatches: 0,
    });
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeVersion: "local",
        rawSummary: expect.objectContaining({
          providerExecution: "RUNNABLE_PROVIDER_CHECK",
          publicAvailability: expect.objectContaining({
            times: [],
          }),
        }),
      }),
    );
  });

  it("honors server-only monitoring when an open investigation is waiting for the local reader", async () => {
    const playbook = installPlaybookPersistence(buildPlaybookThroughBrowserRetry());
    const course = {
      ...search.preferences[0].course,
      automationEligibility: "ALLOWED" as const,
      automationReason: "NONE" as const,
      monitoringMode: "SERVER_ONLY" as const,
      policyNotes: null,
      detectedPlatform: "CUSTOM" as const,
      providerFamilyKey: "CPS",
      detectedBookingUrl:
        "https://grassyhill.cps.golf/onlineresweb/search-teetime",
      bookingMetadata: {
        provider: "CPS",
        siteName: "grassyhill",
        bookingBaseUrl: "https://grassyhill.cps.golf/",
        courseIds: [1],
      },
      supportIncident: {
        ...playbook.context(),
        firstSeenAt: PLAYBOOK_OBSERVED_AT,
      },
    };
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isCpsMetadata.mockReturnValue(true);
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [{ rank: 1, course }],
    });

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
    expect(adapterMocks.fetchCpsTeeSheet).toHaveBeenCalledOnce();
    expect(localReaderMocks.getFreshLocalReaderObservation).not.toHaveBeenCalled();
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        rawSummary: expect.objectContaining({
          providerExecution: "RUNNABLE_PROVIDER_CHECK",
        }),
      }),
    );
    expect(courseMonitoringMocks.recordCourseMonitoringPlaybookTransition)
      .not.toHaveBeenCalled();
    expect(assessAutomationPlaybook(playbook.getLedger(), 1).nextStage)
      .toBe("LOCAL_READER");
  });

  it("uses the Chronogolf server adapter before an available local-reader result", async () => {
    const bookingUrl = "https://www.chronogolf.com/club/hyde-park-golf-club";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Hyde Park Golf Club",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            monitoringMode: "AUTOMATIC",
            policyNotes: null,
            detectedPlatform: "CHRONOGOLF",
            providerFamilyKey: "CHRONOGOLF",
            detectedBookingUrl: bookingUrl,
            bookingMetadata: {
              provider: "CHRONOGOLF",
              clubId: 4006,
              courseIds: ["5d8f129e-e7b8-4855-970c-bd3bc39879a3"],
              bookingBaseUrl: bookingUrl,
            },
          },
        },
      ],
    });
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isChronogolfMetadata.mockReturnValue(true);
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "chronogolf:hyde-park-golf-club",
    );
    localReaderMocks.getFreshLocalReaderObservation.mockResolvedValue({
      status: "AVAILABLE",
      observedAt: new Date("2026-07-11T12:01:00.000Z"),
      readerVersion: "chronogolf-rendered-v1",
      teeSheet: {
        slots: [
          {
            sourceId: "local-hyde-park-2026-07-12T09:10:00",
            courseId: "course-1",
            startsAt: "2026-07-12T09:10:00",
            availableSpots: 4,
            bookingUrl,
            priceCents: 3900,
            holes: 18,
            bookableHoleCounts: [9, 18],
          },
        ],
        targetDateStatus: "OPEN",
        bookingWindowEvidence: null,
        readerVersion: "chronogolf-rendered-v1",
      },
    });

    const result = await runSearchCheck("search-1", "test");

    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).toHaveBeenCalledOnce();
    expect(adapterMocks.fetchChronogolfSlots).toHaveBeenCalledOnce();
    expect(
      localReaderMocks.getFreshLocalReaderObservation,
    ).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NO_MATCH",
      availableMatches: 0,
    });
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeVersion: "local",
        rawSummary: expect.objectContaining({
          providerExecution: "RUNNABLE_PROVIDER_CHECK",
        }),
      }),
    );
  });

  it("retries a persisted match delivery group even after no match remains globally pending", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      statusEmailSentAt: new Date("2026-07-11T12:00:00.000Z"),
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    deliveryOutboxMocks.listRetryableSearchEmailDeliveryGroups.mockResolvedValue(
      [
        {
          kind: "MATCH",
          groupKey: "persisted-match-group",
          createdAt: new Date("2026-07-11T12:00:00.000Z"),
        },
      ],
    );

    await runSearchCheck("search-1", "test");

    expect(
      deliveryOutboxMocks.drainSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "MATCH",
        groupKey: "persisted-match-group",
      }),
    );
    expect(emailMocks.sendTeeTimeAlert).toHaveBeenCalledOnce();
  });

  it("continues to newer owner delivery when an old group only has an additional-recipient retry pending", async () => {
    deliveryOutboxMocks.listRetryableSearchEmailDeliveryGroups.mockResolvedValue(
      [
        {
          kind: "MATCH",
          groupKey: "old-match-group",
          createdAt: new Date("2026-07-11T11:00:00.000Z"),
        },
        {
          kind: "DAILY",
          groupKey: "old-daily-group",
          createdAt: new Date("2026-07-11T11:30:00.000Z"),
        },
      ],
    );
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockImplementation(
      async (input) => {
        if (input.groupKey === "old-match-group") {
          throw new Error("additional recipient delivery failed");
        }
        if (input.groupKey === "old-daily-group") {
          return [{ id: "old-daily-delivery", status: "SENT" }];
        }
        await input.send({
          recipient: "player@resend.dev",
          idempotencyKey: "tee-search-delivery-delivery-1",
          payload: deliveryOutboxMocks.preparedPayload,
          assertCurrentDelivery: vi.fn().mockResolvedValue(undefined),
        });
        return [{ id: "delivery-1", status: "SENT" }];
      },
    );
    deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup.mockImplementation(
      async (input) =>
        input.groupKey === "old-match-group"
          ? {
              finalized: false,
              reason: "not_terminal",
              ownerFinalized: true,
            }
          : {
              finalized: true,
              status: "SENT",
              ownerSent: true,
              retainedMatchCount: 0,
              sentMatchCount: 0,
            },
    );
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    try {
      const result = await runSearchCheck("search-1", "test");

      expect(
        deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mock.calls.map(
          ([input]) => input.groupKey,
        ),
      ).toEqual([
        "old-match-group",
        "old-daily-group",
        expect.stringMatching(/^setup-/),
      ]);
      expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledOnce();
      expect(result).toEqual(
        expect.objectContaining({
          newlyAlertedMatches: 0,
          statusEmailOutcome: "sent",
        }),
      );
      expect(warning).toHaveBeenCalledWith(
        "[email:additional-recipient-retry-pending]",
        expect.objectContaining({ kind: "MATCH" }),
      );
    } finally {
      warning.mockRestore();
    }
  });

  it("tries every old delivery group without blocking newer delivery on one unresolved owner", async () => {
    deliveryOutboxMocks.listRetryableSearchEmailDeliveryGroups.mockResolvedValue(
      [
        {
          kind: "MATCH",
          groupKey: "unresolved-owner-group",
          createdAt: new Date("2026-07-11T11:00:00.000Z"),
        },
        {
          kind: "DAILY",
          groupKey: "independent-retry-group",
          createdAt: new Date("2026-07-11T11:30:00.000Z"),
        },
      ],
    );
    deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mockImplementation(
      async (input) => {
        if (input.groupKey === "unresolved-owner-group") {
          throw new Error("owner delivery failed");
        }
        return [{ id: "delivery-1", status: "SENT" }];
      },
    );
    deliveryOutboxMocks.finalizeSearchEmailDeliveryGroup.mockImplementation(
      async (input) =>
        input.groupKey === "unresolved-owner-group"
          ? {
              finalized: false,
              reason: "not_terminal",
              ownerFinalized: false,
            }
          : {
              finalized: true,
              status: "SENT",
              ownerSent: true,
              retainedMatchCount: 0,
              sentMatchCount: 0,
            },
    );

    const result = await runSearchCheck("search-1", "test");

    expect(
      deliveryOutboxMocks.drainSearchEmailDeliveryGroup.mock.calls.map(
        ([input]) => input.groupKey,
      ),
    ).toEqual([
      "unresolved-owner-group",
      "independent-retry-group",
      expect.stringMatching(/^setup-/),
    ]);
    expect(result).toEqual(
      expect.objectContaining({
        outcome: "success",
        statusEmailOutcome: "sent",
      }),
    );
  });

  it("does not fetch or alert a legacy course with a verified incompatible layout", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      requestedLayoutHoles: 18,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            id: "woodhaven",
            name: "Woodhaven Country Club",
            detectedPlatform: "FOREUP",
            automationEligibility: "ALLOWED",
            policyNotes: null,
            bookingMetadata: { courseId: "woodhaven" },
            layoutHoleCounts: [9],
            layoutHolesVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(dbMocks.recordTeeTimeMatch).not.toHaveBeenCalled();
    expect(dbMocks.markMissingMatchesUnavailable).toHaveBeenCalledWith({
      searchId: "search-1",
      alertGeneration: 0,
      checkLeaseToken: "check-lease",
      courseId: "woodhaven",
      date: "2026-07-12",
      timeZone: "America/New_York",
      confirmedMatches: [],
    });
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "woodhaven",
        outcome: "NO_MATCH",
        message: expect.stringContaining(
          "requested 18-hole physical course layout",
        ),
      }),
    );
    expect(result.courseResults).toEqual([
      expect.objectContaining({
        courseId: "woodhaven",
        outcome: "NO_MATCH",
        availableMatches: 0,
      }),
    ]);
  });

  it("admits first-check multi-cycle support from the persisted current-generation probe", async () => {
    const createdAt = new Date("2026-07-11T12:04:00.000Z");
    const probeObservedAt = new Date("2026-07-11T12:10:00.000Z");
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      createdAt,
      trafficClass: "TEST",
      syntheticMultiCycle: true,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            createdAt,
            automationEligibility: "UNKNOWN",
            intelligenceVerifiedAt: null,
            monitoringStatus: null,
            policyNotes: null,
          },
        },
      ],
    });
    dbMocks.recordCourseProbeIfChanged.mockResolvedValue({
      observedAt: probeObservedAt,
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        searchId: "search-1",
        kind: "NEEDS_ADAPTER",
        episodeStartedAt: createdAt,
        failureObservedAt: probeObservedAt,
      }),
    );
    expect(
      dbMocks.recordCourseProbeIfChanged.mock.invocationCallOrder[0],
    ).toBeLessThan(
      supportIncidentMocks.reportCourseSupportIssue.mock.invocationCallOrder[0]!,
    );
    expect(result.courseResults[0]).toEqual(
      expect.objectContaining({
        outcome: "NEEDS_ADAPTER",
        supportStatus: "IN_OPERATOR_QUEUE",
        firstTimeLookup: true,
      }),
    );
    expect(result.supportRetryNeeded).toBe(false);
  });

  it("does not admit a stale probe from before the current alert generation", async () => {
    const generationStartedAt = new Date("2026-07-11T12:04:00.000Z");
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      createdAt: generationStartedAt,
      trafficClass: "TEST",
      syntheticMultiCycle: true,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            createdAt: generationStartedAt,
            automationEligibility: "UNKNOWN",
            intelligenceVerifiedAt: null,
            monitoringStatus: null,
            policyNotes: null,
          },
        },
      ],
    });
    dbMocks.recordCourseProbeIfChanged.mockResolvedValue({
      observedAt: new Date(generationStartedAt.getTime() - 1),
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "NEEDS_ADAPTER",
        observedAtOrAfter: generationStartedAt,
      }),
    );
    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toEqual(
      expect.objectContaining({
        outcome: "NEEDS_ADAPTER",
      }),
    );
  });

  it("anchors a delayed edited generation to its durable generation marker", async () => {
    const generationStartedAt = new Date("2026-07-11T12:04:00.000Z");
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      alertGeneration: 3,
      statusEmailSentAt: null,
      statusEmailSnapshot: {
        schemaVersion: 1,
        kind: "ALERT_GENERATION_START",
        alertGeneration: 3,
        generationStartedAt: generationStartedAt.toISOString(),
      },
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            policyNotes: null,
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    await runSearchCheck("search-1", "test");

    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        searchId: "search-1",
        kind: "NEEDS_ADAPTER",
        episodeStartedAt: generationStartedAt,
      }),
    );
  });

  it("keeps generation zero anchored after unrecorded setup delivery", async () => {
    const createdAt = new Date("2026-07-11T12:00:00.000Z");
    const initialSearch = {
      ...search,
      createdAt,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            policyNotes: null,
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(initialSearch);
    dbMocks.listSearchCourseVerdictsSince
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        {
          courseId: "course-1",
          outcome: "NEEDS_ADAPTER",
          observedAt: new Date("2026-07-11T12:10:00.000Z"),
        },
      ]);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    supportIncidentMocks.reportCourseSupportIssue.mockResolvedValue({
      incidentId: null,
      status: "UNRECORDED",
      ownerAlerted: false,
    });

    const first = await runSearchCheck("search-1", "test");
    const setupPayload = deliveryOutboxMocks.preparedPayload as {
      statusSnapshot: unknown;
    };
    expect(first.statusEmailOutcome).toBe("sent");

    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...initialSearch,
      statusEmailSentAt: new Date("2026-07-11T12:10:00.000Z"),
      statusEmailSnapshot: setupPayload.statusSnapshot,
    });
    await runSearchCheck("search-1", "test");

    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledTimes(
      2,
    );
    for (const [issue] of supportIncidentMocks.reportCourseSupportIssue.mock
      .calls) {
      expect(issue).toEqual(
        expect.objectContaining({ episodeStartedAt: createdAt }),
      );
    }
  });

  it("keeps an edited generation anchored after unrecorded setup delivery", async () => {
    const generationStartedAt = new Date("2026-07-11T12:04:00.000Z");
    const generationMarker = {
      schemaVersion: 1,
      kind: "ALERT_GENERATION_START",
      alertGeneration: 3,
      generationStartedAt: generationStartedAt.toISOString(),
    };
    const initialSearch = {
      ...search,
      alertGeneration: 3,
      statusEmailSentAt: null,
      statusEmailSnapshot: generationMarker,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            policyNotes: null,
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(initialSearch);
    dbMocks.listSearchCourseVerdictsSince
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        {
          courseId: "course-1",
          outcome: "NEEDS_ADAPTER",
          observedAt: new Date("2026-07-11T12:10:00.000Z"),
        },
      ]);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    supportIncidentMocks.reportCourseSupportIssue.mockResolvedValue({
      incidentId: null,
      status: "UNRECORDED",
      ownerAlerted: false,
    });

    const first = await runSearchCheck("search-1", "test");
    const setupPayload = deliveryOutboxMocks.preparedPayload as {
      statusSnapshot: unknown;
    };
    expect(first.statusEmailOutcome).toBe("sent");
    const persistedSnapshot = preserveAlertGenerationClockInStatusSnapshot({
      alertGeneration: 3,
      currentStatusEmailSnapshot: generationMarker,
      courseSnapshot: setupPayload.statusSnapshot as never,
    });

    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...initialSearch,
      statusEmailSentAt: new Date("2026-07-11T12:10:00.000Z"),
      statusEmailSnapshot: persistedSnapshot,
    });
    await runSearchCheck("search-1", "test");

    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledTimes(
      2,
    );
    for (const [issue] of supportIncidentMocks.reportCourseSupportIssue.mock
      .calls) {
      expect(issue).toEqual(
        expect.objectContaining({ episodeStartedAt: generationStartedAt }),
      );
    }
  });

  it("keeps an unrecorded post-success failure on its first failure timestamp", async () => {
    const createdAt = new Date("2026-07-01T12:00:00.000Z");
    const failureObservedAt = new Date("2026-07-11T12:10:00.000Z");
    const retryObservedAt = new Date("2026-07-11T12:12:00.000Z");
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      createdAt,
      statusEmailSentAt: new Date("2026-07-01T12:00:10.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            policyNotes: null,
            monitoringStatus: {
              state: "HEALTHY",
              firstDegradedAt: null,
              failureFingerprint: null,
              stateChangedAt: new Date("2026-07-01T12:00:05.000Z"),
            },
          },
        },
      ],
    });
    dbMocks.listSearchCourseVerdictsSince
      .mockResolvedValueOnce([
        {
          courseId: "course-1",
          outcome: "NO_MATCH",
          observedAt: new Date("2026-07-10T12:00:00.000Z"),
          failureEpisodeStartedAt: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          courseId: "course-1",
          outcome: "NEEDS_ADAPTER",
          observedAt: failureObservedAt,
          failureEpisodeStartedAt: failureObservedAt,
        },
      ]);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    supportIncidentMocks.reportCourseSupportIssue.mockResolvedValue({
      incidentId: null,
      status: "UNRECORDED",
      ownerAlerted: false,
    });

    await runSearchCheck("search-1", "test");
    vi.setSystemTime(retryObservedAt);
    await runSearchCheck("search-1", "test");

    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledTimes(
      2,
    );
    for (const [issue] of supportIncidentMocks.reportCourseSupportIssue.mock
      .calls) {
      expect(issue).toEqual(
        expect.objectContaining({
          searchId: "search-1",
          kind: "NEEDS_ADAPTER",
          episodeStartedAt: failureObservedAt,
        }),
      );
    }
  });

  it("runs a runnable public adapter despite legacy policy-only evidence", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            automationEligibility: "BLOCKED",
            automationReason: "AUTOMATION_PROHIBITED",
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledTimes(1);
    expect(
      providerExecutionMarkerMocks.beginCourseProviderObservation.mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      adapterMocks.fetchForeupTeeSheet.mock.invocationCallOrder[0],
    );
    expect(
      providerExecutionMarkerMocks.releaseCourseProviderObservationInTransaction
        .mock.invocationCallOrder[0],
    ).toBeGreaterThan(
      dbMocks.commitCurrentCourseTeeTimeMatches.mock.invocationCallOrder[0],
    );
    expect(
      providerExecutionMarkerMocks.releaseCourseProviderObservation,
    ).not.toHaveBeenCalled();
    expect(
      providerExecutionMarkerMocks.startCourseProviderObservationHeartbeat,
    ).toHaveBeenCalledOnce();
    expect(
      providerExecutionMarkerMocks.heartbeatAssertOwned,
    ).toHaveBeenCalled();
    expect(providerExecutionMarkerMocks.heartbeatStop).toHaveBeenCalledOnce();
    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
  });

  it.each(["released", "two earlier checks", "busy", "stale search"] as const)(
    "handles overlapping healthy checks without sharing a course read (%s)", async scenario => {
      const bookingBaseUrl = "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes";
      dbMocks.getActiveSearchForAutomation.mockResolvedValue({
        ...search,
        preferences: [{ rank: 1, course: {
          ...search.preferences[0].course, isPublic: true,
          detectedPlatform: "FOREUP", providerFamilyKey: "FOREUP",
          detectedBookingUrl: bookingBaseUrl, bookingMetadata: { scheduleId: 6123, bookingBaseUrl },
          monitoringStatus: { state: "HEALTHY", revalidationRequestedAt: null },
        } }],
      });
      const claim = providerExecutionMarkerMocks.beginCourseProviderObservation;
      if (scenario === "busy") claim.mockResolvedValue(null);
      else if (scenario === "two earlier checks") claim.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      else claim.mockResolvedValueOnce(null);
      const check = runSearchCheck("search-1", "workflow").catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);
      expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
      if (scenario === "stale search") {
        dbMocks.heartbeatSearchCheckLease.mockResolvedValue(false);
        dbMocks.isSearchCheckLeaseCurrent.mockResolvedValue(false);
      }
      await vi.advanceTimersByTimeAsync(3_500);
      const result = await check;
      if (scenario === "stale search") {
        expect(result).toMatchObject({ name: "SearchCheckLeaseLostError" });
      } else {
        expect(result).toMatchObject({
          courseResults: [{ outcome: scenario === "busy" ? "CHECK_PENDING" : "NO_MATCH" }],
        });
      }
      expect(claim).toHaveBeenCalledTimes(scenario === "stale search" ? 1 : scenario === "released" ? 2 : 4);
      expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledTimes(scenario === "released" || scenario === "two earlier checks" ? 1 : 0);
    },
  );

  it("defers without provider I/O when another course observation owns the fence", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });
    providerExecutionMarkerMocks.beginCourseProviderObservation.mockResolvedValue(
      null,
    );

    const result = await runSearchCheck("search-1", "test");

    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(
      providerExecutionMarkerMocks.releaseCourseProviderObservation,
    ).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "CHECK_PENDING",
      availableMatches: 0,
      message: expect.stringContaining("already in progress"),
    });
  });

  it("reconciles a pending match before reporting a current technical final", async () => {
    localReaderMocks.getLocalReaderCourseKey.mockReturnValue(
      "cps:grassyhill.cps.golf",
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            automationEligibility: "BLOCKED",
            automationReason: "CAPTCHA_OR_QUEUE",
            intelligenceVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            monitoringStatus: {
              state: "FINAL_TECHNICAL",
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
            },
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });
    const result = await runSearchCheck("search-1", "test");

    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(
      localReaderMocks.getFreshLocalReaderObservation,
    ).not.toHaveBeenCalled();
    expect(dbMocks.markMissingMatchesUnavailable).toHaveBeenCalledWith(
      expect.objectContaining({
        searchId: "search-1",
        alertGeneration: 0,
        checkLeaseToken: "check-lease",
        courseId: "course-1",
        date: "2026-07-12",
        timeZone: "America/New_York",
        confirmedMatches: [],
      }),
    );
    expect(dbMocks.listPendingMatchAlerts).toHaveBeenCalledWith("search-1", []);
    expect(dbMocks.markMatchAlertSuppressed).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "SETUP",
        payload: expect.objectContaining({ matchIds: [] }),
      }),
    );
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "BLOCKED_AUTH",
        rawSummary: expect.objectContaining({
          automationReason: "CAPTCHA_OR_QUEUE",
        }),
      }),
    );
    expect(result.courseResults[0]).toMatchObject({
      outcome: "BLOCKED_AUTH",
      automationReason: "CAPTCHA_OR_QUEUE",
      monitoringDisposition: "TECHNICAL_FINAL",
    });
    expect(result.newlyAlertedMatches).toBe(0);
  });

  it.each(["updated", "continuation", "other review", "same build", "owned", "challenge", "already checked",
    "verified public", "missing review", "escalated review", "customer review"] as const)(
    "checks a new alert against an updated public reader while browser review waits (%s)",
    async (scenario) => {
      const prior = "a".repeat(40);
      const current = "b".repeat(40);
      const ledger = buildPlaybookAwaitingRenderedBrowser();
      const last = ledger.events.at(-1)!;
      last.runtimeVersion = scenario === "same build" ? current : prior;
      last.failureClass = scenario === "challenge" ? "CHALLENGE" : "UNKNOWN";
      const bookingBaseUrl = "https://foreupsoftware.com/index.php/booking/19021/792#/teetimes";
      const createdAt = new Date("2026-07-11T12:20:00.000Z");
      vi.setSystemTime(createdAt);
      vi.stubEnv("VERCEL_GIT_COMMIT_SHA", current);
      try {
        const reviewed = ["verified public", "missing review", "escalated review", "customer review"].includes(scenario);
        verifiedAccess.mockResolvedValue(scenario !== "missing review");
        const requested = scenario === "continuation" || scenario === "other review" || scenario === "verified public";
        dbMocks.isAutomaticBrowserContinuation.mockResolvedValue(scenario !== "other review");
        dbMocks.getActiveSearchForAutomation.mockResolvedValue({
          ...search, createdAt, preferences: [{ rank: 1, course: {
            ...search.preferences[0].course, isPublic: reviewed ? null : true, detectedPlatform: "FOREUP",
            bookingAccessMode: "PUBLIC_SIGNED_OUT",
            providerFamilyKey: "FOREUP", detectedBookingUrl: bookingBaseUrl,
            bookingMetadata: { scheduleId: 792, bookingBaseUrl },
            automationEligibility: "ALLOWED", automationReason: "NONE", policyNotes: null,
            monitoringStatus: { state: "AUTO_INVESTIGATING", revalidationRequestedAt: requested ? PLAYBOOK_OBSERVED_AT : null,
              nextAutomaticAttemptAt: PLAYBOOK_OBSERVED_AT, stateChangedAt: PLAYBOOK_OBSERVED_AT },
            supportIncident: { id: "old-incident", cycle: 1, status: "AUTO_INVESTIGATING",
              engineeringOnly: scenario !== "customer review", escalatedAt: scenario === "escalated review" ? createdAt : null,
              activeBatchId: scenario === "owned" ? "batch" : null, attemptLedger: ledger,
              humanReviewReason: null, firstSeenAt: PLAYBOOK_OBSERVED_AT },
          } }],
        });
        if (scenario === "already checked") {
          dbMocks.listSearchCourseVerdictsSince.mockResolvedValue([{ courseId: "course-1",
            outcome: "NEEDS_ADAPTER", observedAt: createdAt }]);
        }
        const result = await runSearchCheck("search-1", "test");
        const updated = scenario === "updated" || scenario === "continuation" || scenario === "verified public";
        if (requested) expect(dbMocks.isAutomaticBrowserContinuation)
          .toHaveBeenCalledWith("course-1", "old-incident", 1, PLAYBOOK_OBSERVED_AT);
        expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledTimes(updated ? 1 : 0);
        expect(result.courseResults[0]?.outcome).toBe(updated ? "NO_MATCH" : "NEEDS_ADAPTER");
        expect(courseMonitoringMocks.recordCourseMonitoringPlaybookTransition).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("continues to rendered-browser discovery after an unexhausted deadline", async () => {
    const deadline = new Date("2026-07-11T12:10:00.000Z");
    const attemptLedger = buildPlaybookAwaitingRenderedBrowser();
    expect(assessAutomationPlaybook(attemptLedger, 1)).toMatchObject({
      conclusion: "INCOMPLETE",
      nextStage: "RENDERED_BROWSER_DISCOVERY",
    });
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            automationEligibility: "NEEDS_REVIEW",
            automationReason: "OTHER",
            monitoringStatus: {
              state: "ENGINEERING_VERIFICATION_NEEDED",
              firstDegradedAt: new Date("2026-07-11T11:40:00.000Z"),
              failureFingerprint: "FOREUP:UNKNOWN",
              nextAutomaticAttemptAt: deadline,
              revalidationRequestedAt: null,
              stateChangedAt: deadline,
            },
            supportIncident: {
              id: "incident-browser-pending",
              cycle: 1,
              status: "AUTO_INVESTIGATING",
              attemptLedger,
              humanReviewReason: "AUTOMATION_STALLED",
              escalatedAt: deadline,
              escalationDeadlineAt: deadline,
              firstSeenAt: new Date("2026-07-11T11:40:00.000Z"),
            },
          },
        },
      ],
    });

    const result = await runSearchCheck("search-1", "test");

    expect(result.courseResults[0]).toMatchObject({
      outcome: "NEEDS_ADAPTER",
      message: expect.stringContaining("rendered-browser"),
    });
    expect(result.courseResults[0]?.supportStatus).toBe("IN_OPERATOR_QUEUE");
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(expect.objectContaining({
      searchId: "search-1",
      courseId: result.courseResults[0]?.courseId,
      outcome: "NEEDS_ADAPTER",
      message: result.courseResults[0]?.message,
      rawSummary: { nextAction: "RENDERED_BROWSER_DISCOVERY" },
    }));
    expect(dbMocks.recordCourseProbeIfChanged.mock.invocationCallOrder[0]).toBeLessThan(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mock.invocationCallOrder[0],
    );
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mock.calls.some(
        ([input]) =>
          input.kind === "SETUP" &&
          input.payload.statusReport?.courses?.some(
            (course: { outcome?: string }) =>
              course.outcome === "NEEDS_ADAPTER",
          ),
      ),
    ).toBe(true);
    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mock.calls.some(
        ([input]) =>
          input.payload.statusSnapshot?.some(
            (course: { customerStatus?: string }) =>
              course.customerStatus === "NEEDS_HUMAN_REVIEW",
          ) ||
          input.payload.statusReport?.courses?.some(
            (course: { supportStatus?: string }) =>
              course.supportStatus === "NEEDS_HUMAN_REVIEW",
          ),
      ),
    ).toBe(false);
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mock.calls.some(
        ([input]) =>
          input.payload.statusSnapshot?.some(
            (course: { customerStatus?: string }) =>
              course.customerStatus === "RETRYING_AUTOMATICALLY",
          ),
      ),
    ).toBe(true);
  });

  it("does not re-run a provider while the course is waiting for human review", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            automationEligibility: "NEEDS_REVIEW",
            automationReason: "CAPTCHA_OR_QUEUE",
            monitoringStatus: {
              state: "ENGINEERING_VERIFICATION_NEEDED",
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
            },
            supportIncident: {
              id: "incident-human-review",
              cycle: 1,
              status: "NEEDS_HUMAN",
              attemptLedger: buildExhaustedPlaybook(),
              humanReviewReason: "CAPTCHA_OR_QUEUE",
              escalatedAt: new Date("2026-07-11T12:00:00.000Z"),
              escalationDeadlineAt: new Date("2026-07-11T12:00:00.000Z"),
              firstSeenAt: new Date("2026-07-11T11:30:00.000Z"),
            },
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });

    const result = await runSearchCheck("search-1", "test");

    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(dbMocks.markMissingMatchesUnavailable).toHaveBeenCalledWith(
      expect.objectContaining({
        searchId: "search-1",
        alertGeneration: 0,
        checkLeaseToken: "check-lease",
        courseId: "course-1",
        date: "2026-07-12",
        timeZone: "America/New_York",
        confirmedMatches: [],
      }),
    );
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "NEEDS_ADAPTER",
        rawSummary: {
          monitoringDisposition: "HUMAN_REVIEW_PENDING",
        },
      }),
    );
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NEEDS_ADAPTER",
      supportStatus: "NEEDS_HUMAN_REVIEW",
    });
  });

  it("revalidates an escalated incident while keeping the customer status in human review", async () => {
    const firstDegradedAt = new Date("2026-07-11T11:00:00.000Z");
    const escalatedAt = new Date("2026-07-11T11:30:00.000Z");
    const revalidating = {
      ...search,
      statusEmailSentAt: new Date("2026-07-11T11:05:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            monitoringStatus: {
              state: "AUTO_INVESTIGATING",
              firstDegradedAt,
              failureFingerprint: "FOREUP:NETWORK",
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: new Date("2026-07-11T12:00:00.000Z"),
              stateChangedAt: firstDegradedAt,
            },
            supportIncident: {
              id: "incident-escalated",
              cycle: 2,
              status: "AUTO_INVESTIGATING",
              attemptLedger: buildRevalidatingPlaybook(),
              humanReviewReason: "OTHER_TECHNICAL_LIMITATION",
              escalatedAt,
              escalationDeadlineAt: new Date("2026-07-11T13:00:00.000Z"),
              firstSeenAt: firstDegradedAt,
            },
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(revalidating);
    adapterMocks.fetchForeupTeeSheet.mockRejectedValue(
      new Error("Temporary public tee-sheet failure"),
    );
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledTimes(1);
    expect(result.courseResults[0]).toMatchObject({
      outcome: "FETCH_FAILED",
      supportStatus: "NEEDS_HUMAN_REVIEW",
    });
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "MONITORING_STATUS_UPDATE",
        payload: expect.objectContaining({
          statusSnapshot: [
            expect.objectContaining({
              customerStatus: "NEEDS_HUMAN_REVIEW",
            }),
          ],
        }),
      }),
    );
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mock.calls.some(
        ([input]) =>
          input.payload.statusSnapshot?.some(
            (course: { customerStatus?: string }) =>
              course.customerStatus === "RETRYING_AUTOMATICALLY",
          ),
      ),
    ).toBe(false);
  });

  it("sends monitored recovery after escalated revalidation succeeds durably", async () => {
    const firstDegradedAt = new Date("2026-07-11T11:00:00.000Z");
    const escalatedAt = new Date("2026-07-11T11:30:00.000Z");
    const supportIncident = {
      id: "incident-escalated",
      cycle: 1,
      status: "AUTO_INVESTIGATING" as const,
      attemptLedger: null,
      humanReviewReason: null,
      escalatedAt,
      escalationDeadlineAt: new Date("2026-07-11T13:00:00.000Z"),
      firstSeenAt: firstDegradedAt,
    };
    const revalidating = {
      ...search,
      statusEmailSentAt: new Date("2026-07-11T11:05:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            monitoringStatus: {
              state: "AUTO_INVESTIGATING",
              firstDegradedAt,
              failureFingerprint: "FOREUP:NETWORK",
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: new Date("2026-07-11T12:00:00.000Z"),
              stateChangedAt: firstDegradedAt,
            },
            supportIncident,
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    };
    const healthy = {
      ...revalidating,
      preferences: [
        {
          ...revalidating.preferences[0],
          course: {
            ...revalidating.preferences[0].course,
            monitoringStatus: {
              state: "HEALTHY",
              firstDegradedAt: null,
              failureFingerprint: null,
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: new Date("2026-07-11T12:10:00.000Z"),
            },
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation
      .mockResolvedValueOnce(revalidating)
      .mockResolvedValue(healthy);
    deliveryOutboxMocks.listReachedMonitoringOutages.mockResolvedValue([
      {
        courseId: "course-1",
        recipient: "player@resend.dev",
        sentAt: escalatedAt,
        customerStatus: "NEEDS_HUMAN_REVIEW",
      },
    ]);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledTimes(1);
    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
    expect(result.courseResults[0]?.supportStatus).toBeUndefined();
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "MONITORING_RECOVERY" }),
    );
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "recovery" }),
    );
  });

  it("persists and sends one human-review status update at the endpoint deadline", async () => {
    const firstDegradedAt = new Date("2026-07-11T11:40:00.000Z");
    const escalationDeadlineAt = new Date("2026-07-11T12:10:00.000Z");
    const buildDeadlineSearch = (automationStalled: boolean) => ({
      ...search,
      statusEmailSentAt: new Date("2026-07-11T11:45:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            automationEligibility: "NEEDS_REVIEW",
            automationReason: "OTHER",
            monitoringStatus: {
              state: automationStalled
                ? "ENGINEERING_VERIFICATION_NEEDED"
                : "AUTO_INVESTIGATING",
              firstDegradedAt,
              failureFingerprint: "FOREUP:UNKNOWN",
              nextAutomaticAttemptAt: null,
              revalidationRequestedAt: null,
              stateChangedAt: automationStalled
                ? escalationDeadlineAt
                : firstDegradedAt,
            },
            supportIncident: {
              id: "incident-1",
              cycle: 1,
              status: "AUTO_INVESTIGATING",
              attemptLedger: buildPlaybookAwaitingRenderedBrowser(),
              humanReviewReason: automationStalled
                ? "AUTOMATION_STALLED"
                : null,
              escalatedAt: automationStalled ? escalationDeadlineAt : null,
              escalationDeadlineAt,
              firstSeenAt: firstDegradedAt,
              monitoringEvents: automationStalled
                ? [
                    {
                      incidentId: "incident-1",
                      eventType: "HUMAN_REVIEW_REQUESTED",
                      occurredAt: escalationDeadlineAt,
                      audit: {
                        cycle: 1,
                        customerState: "NEEDS_HUMAN_REVIEW",
                        automationStalled: true,
                        playbookExhausted: false,
                        escalationDeadlineAt:
                          escalationDeadlineAt.toISOString(),
                      },
                    },
                  ]
                : [],
            },
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });

    dbMocks.getActiveSearchForAutomation
      .mockResolvedValueOnce(buildDeadlineSearch(false))
      .mockResolvedValue(buildDeadlineSearch(true));
    courseMonitoringMocks.reconcileCourseMonitoringDeadlines
      .mockResolvedValueOnce({
        checked: 1,
        escalated: 0,
        retrying: 0,
        humanReviewIncidentIds: [],
      })
      .mockResolvedValueOnce({
        checked: 1,
        escalated: 1,
        retrying: 0,
        humanReviewIncidentIds: [],
      });
    const first = await runSearchCheck("search-1", "test");

    expect(first.courseResults[0]).toMatchObject({
      outcome: "NEEDS_ADAPTER",
      supportStatus: "NEEDS_HUMAN_REVIEW",
    });
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledTimes(1);
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "status-update",
        courses: [
          expect.objectContaining({
            supportStatus: "NEEDS_HUMAN_REVIEW",
          }),
        ],
      }),
    );
    expect(
      deliveryOutboxMocks.prepareSearchEmailDeliveryGroup.mock.calls[0]?.[0]
        .payload.statusSnapshot[0],
    ).toMatchObject({ customerStatus: "NEEDS_HUMAN_REVIEW" });

    deliveryOutboxMocks.listReachedMonitoringOutages.mockResolvedValue([
      {
        courseId: "course-1",
        recipient: "player@resend.dev",
        sentAt: escalationDeadlineAt,
        customerStatus: "NEEDS_HUMAN_REVIEW",
      },
    ]);
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(
      buildDeadlineSearch(true),
    );
    courseMonitoringMocks.reconcileCourseMonitoringDeadlines.mockResolvedValue({
      checked: 0,
      escalated: 0,
      retrying: 0,
      humanReviewIncidentIds: [],
    });

    const replay = await runSearchCheck("search-1", "test");
    expect(replay.courseResults[0]).toMatchObject({
      supportStatus: "NEEDS_HUMAN_REVIEW",
    });
    expect(emailMocks.sendSearchStatusEmail).toHaveBeenCalledTimes(1);
  });

  it("reconciles historical matches gone when a course is identity final", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: false,
            automationEligibility: "BLOCKED",
            automationReason: "OTHER",
            bookingMethod: "CONTACT_COURSE",
          },
        },
      ],
    });

    const result = await runSearchCheck("search-1", "test");

    expect(dbMocks.markMissingMatchesUnavailable).toHaveBeenCalledWith(
      expect.objectContaining({
        searchId: "search-1",
        alertGeneration: 0,
        checkLeaseToken: "check-lease",
        courseId: "course-1",
        date: "2026-07-12",
        timeZone: "America/New_York",
        confirmedMatches: [],
        observedAt: new Date("2026-07-11T12:00:00.000Z"),
      }),
    );
    expect(result.courseResults[0]).toMatchObject({
      monitoringDisposition: "IDENTITY_FINAL",
      availableMatches: 0,
      bookingUrl: undefined,
      phone: undefined,
      bookingAccess: undefined,
    });
    expect(
      courseMonitoringMocks.recordCourseMonitoringFinalClassification,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ state: "FINAL_IDENTITY" }),
    );
    expect(
      supportIncidentMocks.resolveCourseSupportIncident,
    ).not.toHaveBeenCalled();
  });

  it("keeps an expired private identity paused without closing its support incident", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: false,
            automationEligibility: "BLOCKED",
            automationReason: "OTHER",
            bookingMethod: "CONTACT_COURSE",
            bookingPhone: "+1 (203) 555-0100",
            detectedBookingUrl: "https://private.example/book",
            intelligenceVerifiedAt: new Date("2026-01-01T00:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-07-10T00:00:00.000Z"),
            intelligenceConfidence: 0.98,
          },
        },
      ],
    });

    const result = await runSearchCheck("search-1", "test");

    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(
      supportIncidentMocks.resolveCourseSupportIncident,
    ).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "IDENTITY_RECHECK",
        message: expect.stringContaining("identity review is due"),
        rawSummary: expect.objectContaining({
          monitoringDisposition: "IDENTITY_RECHECK",
        }),
      }),
    );
    expect(result.courseResults[0]).toMatchObject({
      outcome: "IDENTITY_RECHECK",
      monitoringDisposition: "IDENTITY_RECHECK",
      availableMatches: 0,
      bookingUrl: undefined,
      phone: undefined,
      bookingAccess: undefined,
      message: expect.stringContaining("monitoring remains paused"),
    });
  });

  it("revalidates a stale technical reason by running the public adapter", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            automationEligibility: "BLOCKED",
            automationReason: "ACCOUNT_REQUIRED",
            intelligenceVerifiedAt: new Date("2025-01-01T00:00:00.000Z"),
            intelligenceReviewAt: new Date("2025-02-01T00:00:00.000Z"),
            intelligenceConfidence: 0.95,
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledTimes(1);
    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
  });

  function installOfficialContactOnlySource(input: {
    cycle?: number;
    sourceAt?: Date | null;
    confirmedAt?: Date | null;
    lastSeenAt?: Date;
    lastSuccessfulAt?: Date | null;
    lastFailureAt?: Date | null;
    alreadyFinal?: boolean;
    ledger?: AutomationPlaybookLedger;
  } = {}) {
    const cycle = input.cycle ?? 2;
    const sourceAt = input.sourceAt === undefined
      ? new Date("2026-07-11T12:04:00.000Z") : input.sourceAt;
    const confirmedAt = input.confirmedAt === undefined
      ? new Date("2026-07-11T12:02:00.000Z") : input.confirmedAt;
    const firstSeenAt = new Date("2026-07-11T12:01:00.000Z");
    const playbook = installPlaybookPersistence(
      input.ledger ?? { version: 1, events: [] }, cycle,
    );
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [{
        rank: 1,
        course: {
          ...search.preferences[0].course,
          isPublic: true,
          website: "https://official-contact-course.example/",
          detectedBookingUrl: "https://official-contact-course.example/contact",
          detectedPlatform: "UNKNOWN",
          providerFamilyKey: "official-contact-course.example",
          monitoringMode: "CONTACT_ONLY",
          bookingMethod: "PHONE_ONLY",
          bookingPhone: "203-555-0100",
          automationEligibility: "BLOCKED",
          automationReason: "NO_ONLINE_BOOKING",
          policyNotes: "Current official course facts confirm telephone booking only.",
          intelligenceVerifiedAt: sourceAt,
          intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
          intelligenceConfidence: 0.95,
          monitoringStatus: {
            state: input.alreadyFinal ? "FINAL_MANUAL" : "AUTO_INVESTIGATING",
            firstDegradedAt: firstSeenAt,
            lastSuccessfulAt: input.lastSuccessfulAt ?? null,
            lastFailureAt: input.lastFailureAt ?? firstSeenAt,
            failureFingerprint: "OFFICIAL_CONTACT_ONLY",
            stateChangedAt: firstSeenAt,
            nextAutomaticAttemptAt: null,
            revalidationRequestedAt: null,
          },
          supportIncident: {
            ...playbook.context(),
            firstSeenAt,
            confirmedAt,
            lastSeenAt: input.lastSeenAt ?? firstSeenAt,
            humanReviewReason: null,
          },
        },
      }],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    return { playbook, sourceAt, cycle };
  }

  it.each([
    { label: "confirmed current cycle", cycle: 2 },
    { label: "unconfirmed first cycle", cycle: 1, confirmedAt: null },
    { label: "equal incident last-seen time", cycle: 2, lastSeenAt: new Date("2026-07-11T12:04:00.000Z") },
  ])("preserves the actual official factual source time for a $label", async (input) => {
    const { playbook, sourceAt, cycle } = installOfficialContactOnlySource(input);

    const result = await runSearchCheck("search-1", "test");

    expect(courseMonitoringMocks.recordCourseMonitoringPlaybookTransition)
      .toHaveBeenCalledWith(expect.objectContaining({
        stage: "OFFICIAL_IDENTITY",
        transition: "FACTUAL_FINAL",
        factualDisposition: "MANUAL_DIRECT",
        now: sourceAt,
      }));
    expect(playbook.getLedger().events.at(-1)).toMatchObject({
      cycle,
      transition: "FACTUAL_FINAL",
      observedAt: sourceAt!.toISOString(),
    });
    expect(courseMonitoringMocks.recordCourseMonitoringFinalClassification)
      .toHaveBeenCalledWith(expect.objectContaining({
        state: "FINAL_MANUAL",
        outcome: "MANUAL_DIRECT",
        evidence: { kind: "COURSE_INTELLIGENCE", observedAt: sourceAt },
      }));
    expect(sourceAt?.getTime()).toBeLessThan(Date.now());
    expect(result.courseResults[0]).toMatchObject({ outcome: "MANUAL_DIRECT" });
    expect(providerRequestLeaseMocks.runWithProviderRequestLease).not.toHaveBeenCalled();
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
  });

  it.each([
    { label: "missing source behind retained manual state", sourceAt: null, alreadyFinal: true },
    { label: "future source inside the generic intelligence grace", sourceAt: new Date("2026-07-11T12:10:30.000Z") },
    { label: "source older than current-cycle confirmation", sourceAt: new Date("2026-07-11T12:01:30.000Z") },
    { label: "later cycle without confirmation", confirmedAt: null },
    { label: "source older than incident last-seen evidence", lastSeenAt: new Date("2026-07-11T12:04:00.001Z") },
    { label: "source equal to monitoring success", lastSuccessfulAt: new Date("2026-07-11T12:04:00.000Z") },
    { label: "source older than monitoring success", lastSuccessfulAt: new Date("2026-07-11T12:04:00.001Z") },
    { label: "source equal to monitoring failure", lastFailureAt: new Date("2026-07-11T12:04:00.000Z") },
    { label: "source older than monitoring failure", lastFailureAt: new Date("2026-07-11T12:04:00.001Z") },
    {
      label: "source preceding the full prior-cycle ledger tail",
      ledger: appendAutomationPlaybookEvent(null, {
        cycle: 1,
        observedAt: new Date("2026-07-11T12:06:00.000Z"),
        runtimeVersion: "prior-source-runtime",
        stage: "OFFICIAL_IDENTITY",
        transition: "COMPLETED",
        readPath: "OFFICIAL_IDENTITY",
        evidenceKind: "OFFICIAL_SOURCE",
        failureFingerprint: "PRIOR_CYCLE:OFFICIAL_IDENTITY",
      }),
    },
  ])("does not consume the official factual stage with $label", async (input) => {
    const { playbook, cycle } = installOfficialContactOnlySource(input);
    const before = structuredClone(playbook.getLedger());

    const result = await runSearchCheck("search-1", "test");

    expect(courseMonitoringMocks.recordCourseMonitoringPlaybookTransition)
      .not.toHaveBeenCalled();
    expect(playbook.getLedger()).toEqual(before);
    expect(assessAutomationPlaybook(playbook.getLedger(), cycle)).toMatchObject({
      conclusion: "INCOMPLETE", nextStage: "OFFICIAL_IDENTITY",
    });
    expect(courseMonitoringMocks.recordCourseMonitoringFinalClassification)
      .not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({ outcome: "IDENTITY_RECHECK" });
    expect(providerRequestLeaseMocks.runWithProviderRequestLease).not.toHaveBeenCalled();
    expect(localReaderMocks.queueLocalReaderJob).not.toHaveBeenCalled();
  });

  it("records a manual final without calling an adapter", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            bookingMethod: "PHONE_ONLY",
            bookingPhone: "(860) 555-0102",
            automationEligibility: "BLOCKED",
            automationReason: "NO_ONLINE_BOOKING",
            intelligenceVerifiedAt: new Date("2026-07-11T11:00:00.000Z"),
            intelligenceReviewAt: new Date("2026-08-11T12:00:00.000Z"),
            intelligenceConfidence: 0.95,
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(dbMocks.markMissingMatchesUnavailable).toHaveBeenCalledWith(
      expect.objectContaining({
        searchId: "search-1",
        courseId: "course-1",
        confirmedMatches: [],
      }),
    );
    expect(result.courseResults[0]).toMatchObject({
      outcome: "MANUAL_DIRECT",
      automationReason: "NO_ONLINE_BOOKING",
      bookingAccess: "PHONE_ONLY",
      monitoringDisposition: "MANUAL_FINAL",
    });
  });

  it("does not reuse a durable manual state after its factual source is unavailable", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "UNKNOWN",
            providerFamilyKey: "SOURCE_MISSING",
            bookingMethod: "PHONE_ONLY",
            bookingPhone: "(860) 555-0102",
            automationEligibility: "BLOCKED",
            automationReason: "NO_ONLINE_BOOKING",
            intelligenceVerifiedAt: null,
            intelligenceReviewAt: null,
            intelligenceConfidence: null,
            monitoringStatus: { state: "FINAL_MANUAL" },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      providerRequestLeaseMocks.runWithProviderRequestLease,
    ).not.toHaveBeenCalled();
    expect(
      courseMonitoringMocks.recordCourseMonitoringFinalClassification,
    ).not.toHaveBeenCalled();
    expect(dbMocks.markMissingMatchesUnavailable).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NEEDS_ADAPTER",
      bookingAccess: "PHONE_ONLY",
    });
  });

  it("revalidates stale raw manual metadata through the runnable adapter", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            isPublic: true,
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            bookingMethod: "WALK_IN",
            automationEligibility: "BLOCKED",
            automationReason: "NO_ONLINE_BOOKING",
            intelligenceVerifiedAt: new Date("2025-01-01T00:00:00.000Z"),
            intelligenceReviewAt: new Date("2025-02-01T00:00:00.000Z"),
            intelligenceConfidence: 0.95,
            bookingMetadata: {
              scheduleId: 6123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/22518/6123#/teetimes",
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledTimes(1);
    expect(result.courseResults[0]).toMatchObject({ outcome: "NO_MATCH" });
  });

  it("runs official-site discovery before classifying an unsupported course", async () => {
    const unsupportedSearch = {
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            policyNotes: null,
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(unsupportedSearch);
    monitoringDiscoveryMocks.prepareSearchMonitoring.mockResolvedValue({
      attemptedCourseIds: ["course-1"],
      appliedCourseIds: [],
      failedCourseIds: [],
      deferredCourseIds: [],
      retryCourseIds: ["course-1"],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      monitoringDiscoveryMocks.prepareSearchMonitoring,
    ).toHaveBeenCalledWith(
      unsupportedSearch,
      undefined,
      new Date("2026-07-11T12:10:00.000Z"),
      undefined,
    );
    expect(
      monitoringDiscoveryMocks.prepareSearchMonitoring.mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      supportIncidentMocks.reportCourseSupportIssue.mock.invocationCallOrder[0],
    );
    expect(result.supportRetryNeeded).toBe(true);
  });

  it.each(["discovery", "failed reconciliation"] as const)(
    "persists a known course result while an unrelated course awaits %s", async (slowStage) => {
    const originalDiscoveryEnabled = process.env.COURSE_DISCOVERY_ENABLED;
    vi.stubEnv("COURSE_DISCOVERY_ENABLED", "false");
    const originalCourse = search.preferences[0].course;
    const slowCourse = { ...originalCourse, id: "slow-course", name: "Unfamiliar Links",
      website: "https://unfamiliar.example/", providerFamilyKey: "UNKNOWN", automationEligibility: "UNKNOWN", automationReason: "NONE", policyNotes: null };
    const bookingBaseUrl = "https://foreupsoftware.com/index.php/booking/19021/792";
    const knownCourse = { ...originalCourse, name: "Known Links", isPublic: true, automationEligibility: "ALLOWED", automationReason: "NONE",
      detectedPlatform: "FOREUP", providerFamilyKey: "FOREUP", detectedBookingUrl: bookingBaseUrl, policyNotes: null,
      bookingMetadata: { scheduleId: 792, bookingClassId: 4931, bookingBaseUrl } };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({ ...search, mode: "OUTDOOR", preferences: [
      { rank: 1, courseId: slowCourse.id, course: slowCourse }, { rank: 2, courseId: knownCourse.id, course: knownCourse },
    ] });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    adapterMocks.fetchForeupTeeSheet.mockResolvedValue({ targetDateStatus: "OPEN", bookingWindowEvidence: null, slots: [
      { sourceId: "known-slot", courseId: knownCourse.id, startsAt: "2026-07-12T08:10:00-04:00", availableSpots: 4, bookingUrl: bookingBaseUrl },
    ] });
    const secondBookingUrl = "https://foreupsoftware.com/index.php/booking/19021/793";
    const detection = {
      method: "FOREUP_PUBLIC_CATALOG" as const, sourceUrl: bookingBaseUrl, observedAt: new Date().toISOString(), primaryKey: "792",
      courses: [
        { key: "792", name: knownCourse.name, url: bookingBaseUrl, publicAccess: "PUBLIC" as const,
          foreup: { scheduleId: 792, bookingClassId: 4931, bookingBaseUrl } },
        { key: "793", name: "Second Physical Course", url: secondBookingUrl, publicAccess: "PUBLIC" as const,
          foreup: { scheduleId: 793, bookingClassId: 4932, bookingBaseUrl: secondBookingUrl } },
      ],
    };
    foreupPublicMocks.readForeupStandardPublicSchedule.mockResolvedValue({ bookingClassId: 4931, bookingBaseUrl, detectedFacility: detection });
    const emptyPreparation = { attemptedCourseIds: [], appliedCourseIds: [], failedCourseIds: [], deferredCourseIds: [], retryCourseIds: [] };
    const slowPreparation = { ...emptyPreparation, deferredCourseIds: [slowCourse.id], retryCourseIds: [slowCourse.id] };
    let releaseSlow: () => void = () => {};
    const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
    let slowStarted = false;
    monitoringDiscoveryMocks.prepareSearchMonitoring.mockImplementation(async (requested) => {
      if (!requested.preferences.some(({ course }: { course: { id: string } }) => course.id === slowCourse.id)) return emptyPreparation;
      slowStarted = true;
      await slowGate;
      return slowPreparation;
    });
    if (slowStage === "failed reconciliation") {
      courseMonitoringMocks.reconcileCourseMonitoringDeadlines.mockImplementation(async ({ courseIds }) => {
        if (courseIds.length === 1 && courseIds[0] === slowCourse.id) {
          slowStarted = true;
          await slowGate;
          throw new Error("Isolated course reconciliation failure");
        }
        return { checked: 0, escalated: 0, retrying: 0, humanReviewIncidentIds: [] };
      });
    }

    const pendingCheck = runSearchCheck(search.id, "test");
    try {
      await vi.waitFor(() => {
        expect(slowStarted).toBe(true);
        expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(expect.objectContaining({ courseId: knownCourse.id, outcome: "MATCH_FOUND" }));
      }, { timeout: 500, interval: 5 });
      expect(dbMocks.recordCourseProbeIfChanged).not.toHaveBeenCalledWith(expect.objectContaining({ courseId: slowCourse.id }));
      expect(sharedFacilityMocks.detectAndSaveFacilityCourses).not.toHaveBeenCalled();
      releaseSlow();
      const result = await pendingCheck;
      expect(result.courseResults).toMatchObject([
        { courseId: slowCourse.id, outcome: slowStage === "discovery" ? "NEEDS_ADAPTER" : "CHECK_PENDING" },
        { courseId: knownCourse.id, outcome: "MATCH_FOUND", availableMatches: 1 },
      ]);
      expect(sharedFacilityMocks.detectAndSaveFacilityCourses).toHaveBeenCalledExactlyOnceWith(knownCourse.id, detection);
      const slowProbeIndex = dbMocks.recordCourseProbeIfChanged.mock.calls.findIndex(([input]) => input.courseId === slowCourse.id);
      if (slowStage === "discovery") {
        expect(slowProbeIndex).toBeGreaterThanOrEqual(0);
        expect(dbMocks.recordCourseProbeIfChanged.mock.invocationCallOrder[slowProbeIndex]).toBeLessThan(
          sharedFacilityMocks.detectAndSaveFacilityCourses.mock.invocationCallOrder[0],
        );
      } else {
        expect(slowProbeIndex).toBe(-1);
        expect(result.supportRetryNeeded).toBe(true);
      }
    } finally {
      releaseSlow();
      await pendingCheck.catch(() => undefined);
      vi.stubEnv("COURSE_DISCOVERY_ENABLED", originalDiscoveryEnabled);
    }
  });

  it("defers an unsupported incident until official-site discovery acquires capacity", async () => {
    const unsupportedSearch = {
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            policyNotes: null,
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(unsupportedSearch);
    monitoringDiscoveryMocks.prepareSearchMonitoring.mockResolvedValue({
      attemptedCourseIds: [],
      appliedCourseIds: [],
      failedCourseIds: [],
      deferredCourseIds: ["course-1"],
      retryCourseIds: ["course-1"],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(result.courseResults[0]).toEqual(
      expect.objectContaining({
        outcome: "NEEDS_ADAPTER",
        message: expect.stringContaining("will retry shortly"),
      }),
    );
    expect(result.supportRetryNeeded).toBe(true);
  });

  it("advances to rendered-browser discovery after one deferred official HTTP retry", async () => {
    let ledger = buildPlaybookThroughTypedAdapter();
    ledger = appendPlaybookEvent(ledger, {
      stage: "OFFICIAL_HTTP_DISCOVERY",
      transition: "STARTED",
      readPath: "OFFICIAL_HTTP",
      evidenceKind: "OFFICIAL_SOURCE",
      failureFingerprint: "OFFICIAL_HTTP:DISCOVERY",
    });
    ledger = appendPlaybookEvent(ledger, {
      stage: "OFFICIAL_HTTP_DISCOVERY",
      transition: "FAILED_RETRYABLE",
      readPath: "OFFICIAL_HTTP",
      evidenceKind: "OFFICIAL_SOURCE",
      failureFingerprint: "OFFICIAL_HTTP:DISCOVERY",
      failureClass: "UNKNOWN",
    });
    const playbook = installPlaybookPersistence(ledger);
    const unsupportedSearch = {
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            automationReason: "OTHER",
            policyNotes: null,
            supportIncident: playbook.context(),
          },
        },
      ],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(unsupportedSearch);
    monitoringDiscoveryMocks.prepareSearchMonitoring.mockResolvedValue({
      attemptedCourseIds: [],
      appliedCourseIds: [],
      failedCourseIds: [],
      deferredCourseIds: ["course-1"],
      retryCourseIds: ["course-1"],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      playbook
        .getLedger()
        .events.slice(-3)
        .map((event) => [event.stage, event.transition]),
    ).toEqual([
      ["OFFICIAL_HTTP_DISCOVERY", "STARTED"],
      ["OFFICIAL_HTTP_DISCOVERY", "FAILED_TERMINAL"],
      ["HTTP_ADAPTER_RETRY", "NOT_APPLICABLE"],
    ]);
    expect(assessAutomationPlaybook(playbook.getLedger(), 1)).toMatchObject({
      conclusion: "INCOMPLETE",
      nextStage: "RENDERED_BROWSER_DISCOVERY",
    });
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NEEDS_ADAPTER",
      message: expect.stringContaining("rendered-browser"),
    });
  });

  it("does not open an unsupported incident when discovery preparation fails", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            automationEligibility: "UNKNOWN",
            policyNotes: null,
          },
        },
      ],
    });
    monitoringDiscoveryMocks.prepareSearchMonitoring.mockRejectedValue(
      new Error("discovery state unavailable"),
    );
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(
      supportIncidentMocks.reportCourseSupportIssue,
    ).not.toHaveBeenCalled();
    expect(result.supportRetryNeeded).toBe(true);
  });

  it("waits until a fresh course-specific booking release without hitting the tee sheet", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      date: new Date("2026-07-29T00:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            name: "Weekend Golf Course",
            detectedPlatform: "FOREUP",
            providerFamilyKey: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/123#/teetimes",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              scheduleId: 123,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/123#/teetimes",
            },
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "05:00",
            bookingWindowSource: "PROVIDER_CONFIG",
            bookingWindowConfidence: 1,
            bookingWindowEvidenceUrl:
              "https://foreupsoftware.com/index.php/booking/123#/teetimes",
            bookingWindowCheckedAt: new Date("2026-07-10T12:00:00.000Z"),
            bookingWindowObservedAt: new Date("2026-07-10T12:00:00.000Z"),
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchForeupTeeSheet).not.toHaveBeenCalled();
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "NO_MATCH",
        message: expect.stringContaining("2026-07-15T09:00:00.000Z"),
      }),
    );
    expect(
      dbMocks.recordCourseProbeIfChanged.mock.calls[0]?.[0].rawSummary,
    ).not.toHaveProperty("providerExecution");
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NO_MATCH",
      bookingWindow: {
        releaseDate: "2026-07-15",
        releaseTimeLocal: "05:00",
        opensAt: "2026-07-15T09:00:00.000Z",
        exactTime: true,
      },
    });
  });

  it("keeps an edited generation fresh through unchanged booking-window success and later failure", async () => {
    const generationStartedAt = new Date("2026-07-11T12:04:00.000Z");
    const failureObservedAt = new Date("2026-07-11T12:12:00.000Z");
    const generationMarker = {
      schemaVersion: 1,
      kind: "ALERT_GENERATION_START",
      alertGeneration: 3,
      generationStartedAt: generationStartedAt.toISOString(),
    };
    const bookingWindowCourse = {
      ...search.preferences[0].course,
      name: "Weekend Golf Course",
      detectedPlatform: "FOREUP",
      providerFamilyKey: "FOREUP",
      detectedBookingUrl:
        "https://foreupsoftware.com/index.php/booking/123#/teetimes",
      automationEligibility: "ALLOWED",
      automationReason: "NONE",
      policyNotes: null,
      bookingMetadata: {
        scheduleId: 123,
        bookingBaseUrl:
          "https://foreupsoftware.com/index.php/booking/123#/teetimes",
      },
      bookingWindowDaysAhead: 14,
      bookingReleaseTimeLocal: "05:00",
      bookingWindowSource: "PROVIDER_CONFIG",
      bookingWindowConfidence: 1,
      bookingWindowEvidenceUrl:
        "https://foreupsoftware.com/index.php/booking/123#/teetimes",
      bookingWindowCheckedAt: new Date("2026-07-10T12:00:00.000Z"),
      bookingWindowObservedAt: new Date("2026-07-10T12:00:00.000Z"),
    };
    const editedSearch = {
      ...search,
      alertGeneration: 3,
      statusEmailSnapshot: generationMarker,
      date: new Date("2026-07-29T00:00:00.000Z"),
      preferences: [{ rank: 1, course: bookingWindowCourse }],
    };
    dbMocks.getActiveSearchForAutomation.mockResolvedValue(editedSearch);
    dbMocks.listSearchCourseVerdictsSince
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          courseId: "course-1",
          outcome: "NO_MATCH",
          observedAt: new Date("2026-07-11T12:10:00.000Z"),
          failureEpisodeStartedAt: null,
        },
      ]);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    await runSearchCheck("search-1", "test");

    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "course-1",
        outcome: "NO_MATCH",
        observedAtOrAfter: generationStartedAt,
      }),
    );

    const persistedSnapshot = preserveAlertGenerationClockInStatusSnapshot({
      alertGeneration: 3,
      currentStatusEmailSnapshot: generationMarker,
      courseSnapshot: [],
    });
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...editedSearch,
      statusEmailSentAt: new Date("2026-07-11T12:10:00.000Z"),
      statusEmailSnapshot: persistedSnapshot,
      preferences: [
        {
          rank: 1,
          course: {
            ...bookingWindowCourse,
            detectedPlatform: "UNKNOWN",
            providerFamilyKey: "UNKNOWN",
            detectedBookingUrl: null,
            automationEligibility: "UNKNOWN",
            policyNotes: null,
            bookingMetadata: null,
            bookingWindowDaysAhead: null,
            bookingReleaseTimeLocal: null,
            bookingWindowSource: null,
            bookingWindowConfidence: null,
            bookingWindowEvidenceUrl: null,
            bookingWindowCheckedAt: null,
            bookingWindowObservedAt: null,
          },
        },
      ],
    });
    vi.setSystemTime(failureObservedAt);

    await runSearchCheck("search-1", "test");

    expect(supportIncidentMocks.reportCourseSupportIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        course: expect.objectContaining({ id: "course-1" }),
        episodeStartedAt: failureObservedAt,
        kind: "NEEDS_ADAPTER",
      }),
    );
  });

  it("passes a stored official rule page to ForeUP when refreshing booking-window evidence", async () => {
    const evidenceUrl =
      "https://www.tashuaknolls.com/tee-times-fees/reservations/";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            detectedPlatform: "FOREUP",
            detectedBookingUrl:
              "https://foreupsoftware.com/index.php/booking/21017#/teetimes",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: null,
            bookingMetadata: {
              scheduleId: 6654,
              bookingBaseUrl:
                "https://foreupsoftware.com/index.php/booking/21017#/teetimes",
            },
            bookingWindowEvidenceUrl: evidenceUrl,
            bookingWindowCheckedAt: new Date("2026-05-01T12:00:00.000Z"),
            bookingWindowObservedAt: new Date("2026-05-01T12:00:00.000Z"),
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchForeupTeeSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        discoverBookingWindow: true,
        metadata: expect.objectContaining({
          bookingWindowEvidenceUrl: evidenceUrl,
        }),
      }),
    );
  });

  it("uses learned Chronogolf metadata for public availability checks", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            id: "blue-rock",
            name: "Blue Rock Golf Course",
            detectedPlatform: "CHRONOGOLF",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: "Public Chronogolf marketplace availability.",
            bookingMetadata: {
              clubId: 7221,
              courseIds: ["course-public-uuid"],
              bookingBaseUrl:
                "https://www.chronogolf.com/club/blue-rock-golf-course",
            },
          },
        },
      ],
    });
    adapterMocks.fetchChronogolfSlots.mockResolvedValueOnce([
      {
        sourceId: "blue-rock-2026-07-12-0800",
        startsAt: "2026-07-12T08:00",
        availableSpots: 4,
        bookingUrl: "https://www.chronogolf.com/club/blue-rock-golf-course",
        bookableHoleCounts: [9, 18],
      },
    ]);
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);

    await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchChronogolfSlots).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "blue-rock",
        players: 2,
      }),
    );
    expect(dbMocks.recordCourseProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "blue-rock",
        outcome: "NO_MATCH",
        rawSummary: expect.objectContaining({ bookableHoleCounts: [9, 18] }),
      }),
    );
    expect(dbMocks.recordCourseBookingFacts).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "blue-rock",
        bookableHoleCounts: [9, 18],
      }),
    );
    expect(
      courseMonitoringMocks.recordCourseMonitoringSuccess,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "blue-rock",
        outcome: "NO_MATCH",
      }),
    );
    expect(
      supportIncidentMocks.resolveCourseSupportIncident,
    ).not.toHaveBeenCalled();
  });

  it("persists a booking window and ignores provider-visible slots until public release", async () => {
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      date: new Date("2026-08-15T00:00:00.000Z"),
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            id: "dennis-highland",
            name: "Dennis Highland Course",
            detectedPlatform: "CUSTOM",
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes: "Public Chelsea non-member availability.",
            bookingMetadata: {
              provider: "CHELSEA",
              bookingBaseUrl: "https://dennis.chelseareservations.com/",
              courseCode: 2,
              courseLabel: "Highland",
              bookingWindowDaysAhead: 7,
              bookingWindowEvidenceUrl: "https://www.dennisgolf.com/policy.pdf",
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    adapterMocks.fetchChelseaTeeSheet.mockResolvedValue({
      slots: [
        {
          courseId: "dennis-highland",
          sourceId: "provider-visible-before-release",
          startsAt: "2026-08-15T08:00",
          availableSpots: 4,
          bookingUrl: "https://dennis.chelseareservations.com/",
        },
      ],
      targetDateStatus: "OPEN",
      bookingWindowEvidence: {
        daysAhead: 7,
        releaseTimeLocal: null,
        source: "OFFICIAL_BOOKING_PAGE",
        confidence: 0.98,
        evidenceUrl: "https://www.dennisgolf.com/policy.pdf",
      },
    });

    const result = await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchChelseaTeeSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "dennis-highland",
        players: 2,
        timeZone: "America/New_York",
      }),
    );
    expect(dbMocks.recordCourseBookingWindowEvidence).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "dennis-highland",
        evidence: expect.objectContaining({ daysAhead: 7 }),
      }),
    );
    expect(dbMocks.recordCourseProbeIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "dennis-highland",
        outcome: "NO_MATCH",
        message: expect.stringContaining("2026-08-08"),
        rawSummary: expect.objectContaining({
          providerExecution: "RUNNABLE_PROVIDER_CHECK",
        }),
      }),
    );
    expect(result.courseResults[0]).toMatchObject({
      outcome: "NO_MATCH",
      bookingWindow: { releaseDate: "2026-08-08", exactTime: false },
    });
    expect(dbMocks.recordTeeTimeMatch).not.toHaveBeenCalled();
  });

  it("dispatches reusable GolfBack metadata to the public adapter", async () => {
    const bookingBaseUrl =
      "https://golfback.com/#/course/5a90fb0c-b928-43f0-9486-d5d43c03d25d";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            id: "windsor-parke",
            name: "Windsor Parke Golf Club",
            detectedPlatform: "CUSTOM",
            detectedBookingUrl: bookingBaseUrl,
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes:
              "Public availability is exposed without login; booking stays on GolfBack.",
            bookingMetadata: {
              provider: "GOLFBACK",
              courseId: "5a90fb0c-b928-43f0-9486-d5d43c03d25d",
              bookingBaseUrl,
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isChronogolfMetadata.mockReturnValue(false);
    adapterMocks.isChelseaMetadata.mockReturnValue(false);
    adapterMocks.isGolfBackMetadata.mockReturnValue(true);

    await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchGolfBackTeeSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "windsor-parke",
        players: 2,
        timeZone: "America/New_York",
        metadata: expect.objectContaining({
          provider: "GOLFBACK",
          bookingBaseUrl,
        }),
      }),
    );
  });

  it("dispatches reusable WebTrac metadata to the signed-out search adapter", async () => {
    const bookingBaseUrl =
      "https://myffr.navyaims.com/navyeast/webtrac/web/search.html?module=GR&secondarycode=25";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            id: "casa-linda",
            name: "Casa Linda Oaks Golf Club",
            detectedPlatform: "CUSTOM",
            detectedBookingUrl: bookingBaseUrl,
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes:
              "Read-only signed-out search; booking remains on WebTrac.",
            bookingMetadata: {
              provider: "WEBTRAC",
              courseCode: "25",
              bookingBaseUrl,
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isChronogolfMetadata.mockReturnValue(false);
    adapterMocks.isChelseaMetadata.mockReturnValue(false);
    adapterMocks.isGolfBackMetadata.mockReturnValue(false);
    adapterMocks.isWebTracMetadata.mockReturnValue(true);

    await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchWebTracTeeSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "casa-linda",
        players: 2,
        metadata: expect.objectContaining({
          provider: "WEBTRAC",
          courseCode: "25",
        }),
      }),
    );
  });

  it("dispatches reusable Club Caddie metadata to the anonymous public adapter", async () => {
    const bookingBaseUrl =
      "https://apimanager-cc28.clubcaddie.com/webapi/view/public-course/slots";
    dbMocks.getActiveSearchForAutomation.mockResolvedValue({
      ...search,
      preferences: [
        {
          rank: 1,
          course: {
            ...search.preferences[0].course,
            id: "ponemah",
            name: "Ponemah Green Family Golf Center",
            detectedPlatform: "CLUB_CADDIE",
            detectedBookingUrl: bookingBaseUrl,
            automationEligibility: "ALLOWED",
            automationReason: "NONE",
            policyNotes:
              "Read-only signed-out availability; booking remains on Club Caddie.",
            bookingMetadata: {
              provider: "CLUB_CADDIE",
              bookingBaseUrl,
            },
          },
        },
      ],
    });
    dbMocks.listPendingMatchAlerts.mockResolvedValue([]);
    dbMocks.listAvailableMatchAlerts.mockResolvedValue([]);
    adapterMocks.isForeupMetadata.mockReturnValue(false);
    adapterMocks.isChronogolfMetadata.mockReturnValue(false);
    adapterMocks.isChelseaMetadata.mockReturnValue(false);
    adapterMocks.isGolfBackMetadata.mockReturnValue(false);
    adapterMocks.isWebTracMetadata.mockReturnValue(false);
    adapterMocks.isClubCaddieMetadata.mockReturnValue(true);

    await runSearchCheck("search-1", "test");

    expect(adapterMocks.fetchClubCaddieTeeSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        courseId: "ponemah",
        players: 2,
        metadata: { provider: "CLUB_CADDIE", bookingBaseUrl },
      }),
    );
  });
});
