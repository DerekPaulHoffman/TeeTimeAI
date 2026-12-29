import { createHash } from "node:crypto";
import { Prisma, type LocalReaderJob } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const transactionMocks = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $queryRawUnsafe: vi.fn(),
  courseMonitoringEvent: {
    create: vi.fn(),
    createMany: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  courseMonitoringStatus: {
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
  },
  courseSupportIncident: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  courseSupportVerificationRequest: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
  courseSupportBatch: {
    updateMany: vi.fn(),
  },
  courseSupportBatchIncident: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  course: {
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  courseProbe: {
    findFirst: vi.fn(),
  },
  courseAutomationDiscovery: {
    findFirst: vi.fn(),
  },
  coursePreference: { findFirst: vi.fn() },
  localReaderAgent: { findMany: vi.fn() },
  automationRun: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  teeSearch: {
    updateMany: vi.fn(),
  },
  teeTimeMatch: {
    updateMany: vi.fn(),
  },
  providerRequestLease: {
    findUnique: vi.fn(),
    deleteMany: vi.fn(),
  },
  localReaderJob: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
}));

const prismaMocks = vi.hoisted(() => ({
  $transaction: vi.fn(),
  courseMonitoringEvent: {},
  courseMonitoringStatus: {},
  courseSupportIncident: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  automationRun: {
    upsert: vi.fn(),
  },
  teeSearch: {},
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMocks }));

import {
  canRevalidateRenderedVenueIdentity,
  canRevalidateGenericCourseNearbyIdentity,
  canRevalidateSharedForeupConfiguration,
  getMaterialProviderEvidenceChanges,
  invalidateReviewDerivedIdentityFinal,
  recordCourseMonitoringFailure,
  recordCourseMonitoringFinalClassification,
  recordCourseMonitoringPlaybookTransition,
  recordCourseMonitoringSuccess,
  reconcileCourseMonitoringDeadline,
  reopenParkedCourseForResponderCampaign,
  reopenParkedCourseForResponderCampaignInTransaction,
  revalidateCourseMonitoringForProviderEvidenceChange,
  revalidateCourseMonitoringForProviderEvidenceChangeInTransaction,
  revalidateHumanReviewCoursesForDeployment,
  runWithAcceptedCourseIntelligenceEvidence,
} from "./course-monitoring";
import { parkCourseSupportCandidatesForMaterialChange } from "./course-support-batches";
import {
  assessParkedCourseCampaignDescendantIncompletePlaybookRecovery,
  assessParkedCourseCampaignFailureRefinementIncompletePlaybookRecovery,
  assessParkedCourseCampaignPostMarkerIncompletePlaybookRecovery,
  assessParkedCourseCampaignSameIdentityMaterialChangeIncompletePlaybookRecovery,
  assessParkedCourseCampaignSameCycleRecoveryHistory,
  assessParkedCourseCampaignRequestlessStaleOwnershipRecovery,
  createParkedCourseCampaignAttemptLedgerFingerprint,
  createParkedCourseCampaignAudit,
  loadParkedCourseCampaignAdmissionMembers,
  PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
} from "./course-support-campaign";
import { persistCourseSupportSearchExecutionFence } from "./course-support-search-execution-fence";
import {
  appendAutomationPlaybookEvent,
  assessAutomationPlaybook,
} from "./course-monitoring-playbook";
import { buildCourseSupportProviderSnapshotFingerprint } from "./course-support-verification";
import { COURSE_SUPPORT_RESPONDER_PROMPT_VERSION } from "./course-support-responder-policy";
import { assessCourseSupportZeroExecutionHistory } from "./course-support-zero-execution";
import type { CourseSupportCandidate } from "./course-support-selection";
import { buildProviderFailureFingerprint } from "./provider-capabilities";
import { loadCourseMonitoringPlaybookRuntime } from "./course-monitoring-playbook-runtime";
import { routeCourseSupportRemediation } from "./course-support-remediation-routing";
import { buildCourseSupportClaimActionPlan } from "./course-support-action-plan";
import { createLocalReaderCourseVerificationKey } from "../local-reader/course-verification-key";
import { getLocalReaderJobUrl } from "../local-reader/course-key";

function mockCourseIntelligenceFinalEvidence(
  state: "FINAL_MANUAL" | "FINAL_IDENTITY",
  observedAt: Date,
) {
  transactionMocks.course.findUnique.mockResolvedValue({
    isPublic: state === "FINAL_IDENTITY" ? false : true,
    bookingMethod: state === "FINAL_MANUAL" ? "PHONE_ONLY" : "UNKNOWN",
    automationEligibility: "BLOCKED",
    automationReason: state === "FINAL_MANUAL" ? "NO_ONLINE_BOOKING" : "OTHER",
    intelligenceVerifiedAt: observedAt,
    intelligenceReviewAt: new Date("2100-01-01T00:00:00.000Z"),
    intelligenceConfidence: 1,
  });
  return {
    kind: "COURSE_INTELLIGENCE" as const,
    observedAt,
  };
}

function createHybridMatchFixture(lastConfirmedAt: Date) {
  const rows = ["OUTDOOR", "SIMULATOR"].flatMap((mode) =>
    ["PENDING", "SENT"].map((alertStatus) => ({
      id: `${mode}-${alertStatus}`,
      courseId: "course-1",
      mode,
      alertStatus,
      availabilityStatus: "AVAILABLE",
      availabilityCycle: 3,
      lastConfirmedAt,
      sentAt: alertStatus === "SENT" ? lastConfirmedAt : null,
      unavailableAt: null as Date | null,
    })),
  );
  const simulatorBefore = structuredClone(
    rows.filter((row) => row.mode === "SIMULATOR"),
  );
  transactionMocks.teeTimeMatch.updateMany.mockImplementation(
    async (input: {
      where: {
        courseId: string;
        teeSearch?: { mode: string };
        availabilityStatus: string;
        alertStatus?: string | { not: string };
        lastConfirmedAt?: { lte: Date };
      };
      data: Record<string, unknown>;
    }) => {
      const { where, data } = input;
      const affected = rows.filter((row) =>
        row.courseId === where.courseId &&
        row.availabilityStatus === where.availabilityStatus &&
        (!where.teeSearch || row.mode === where.teeSearch.mode) &&
        (!where.alertStatus || (typeof where.alertStatus === "string"
          ? row.alertStatus === where.alertStatus
          : row.alertStatus !== where.alertStatus.not)) &&
        (!where.lastConfirmedAt || row.lastConfirmedAt <= where.lastConfirmedAt.lte),
      );
      for (const row of affected) {
        const { availabilityCycle, ...remainingData } = data;
        Object.assign(row, remainingData);
        if (availabilityCycle && typeof availabilityCycle === "object" && "increment" in availabilityCycle) {
          row.availabilityCycle += Number(availabilityCycle.increment);
        }
      }
      return { count: affected.length };
    },
  );
  return { rows, simulatorBefore };
}

function mockUnconsumedLocalReaderProviderSource(providerObservedAt: Date) {
  const completedAt = new Date(providerObservedAt.getTime() + 1_000);
  return {
    id: "reader-job-1",
    claimedAt: providerObservedAt,
    completedAt,
    resultExpiresAt: new Date(completedAt.getTime() + 10 * 60_000),
    result: {
      jobId: "reader-job-1",
      courseKey: "cps:grassyhill.cps.golf",
      status: "NO_AVAILABILITY",
      evidenceAnchor: "SERVER_CLAIM",
      observedAt: providerObservedAt.toISOString(),
      pageUrl: "https://grassyhill.cps.golf/onlineresweb/search-teetime",
      pageTitle: "Tee times",
      slots: [],
      readerVersion: "reader-test-1",
    },
  };
}

describe("course monitoring write serialization", () => {
  describe("started local-reader continuation", () => {
    async function arrangeContinuation(deadlineSource?: "RECOVERY_CRON" | "SEARCH_WORKFLOW" | "COURSE_SUPPORT_RESPONDER") {
      const capturedAt = new Date("2026-08-20T10:00:00.000Z");
      const batchAt = new Date("2026-08-22T10:00:00.000Z");
      const completedAt = new Date("2026-08-22T10:20:00.000Z");
      const parkedAt = new Date("2026-08-22T10:30:00.000Z");
      const now = new Date("2026-09-08T17:00:00.000Z");
      const oldRuntime = "a".repeat(40);
      const currentRuntime = "b".repeat(40);
      const course = {
        name: "Standalone reader fixture", timeZone: "America/New_York", isPublic: true,
        website: "https://fixture.invalid",
        detectedBookingUrl: "https://fixture.cps.golf/onlineresweb/search-teetime",
        detectedPlatform: "CUSTOM" as const, providerFamilyKey: "CPS", bookingMethod: "PUBLIC_ONLINE" as const,
        bookingWindowDaysAhead: null, bookingReleaseTimeLocal: null, bookingWindowSource: null,
        bookingWindowConfidence: null, bookingWindowEvidenceUrl: null,
        automationEligibility: "ALLOWED" as const, automationReason: "NONE" as const,
        monitoringMode: "AUTOMATIC" as const, bookingAccessMode: "PUBLIC_SIGNED_OUT" as const,
        intelligenceVerifiedAt: null, intelligenceReviewAt: null, intelligenceConfidence: null,
        bookingMetadata: { provider: "CPS", siteName: "fixture", bookingBaseUrl: "https://fixture.cps.golf/", courseIds: [1] },
        layoutHoleCounts: [], layoutHolesVerifiedAt: null,
      };
      const agent = {
        deviceId: "fixture-device", readerVersion: "2.0.0", buildId: "fixture-build",
        capabilities: [{ key: "CPS_RENDERED", parserVersion: 1 }], lastSeenAt: now,
      };
      const stages = [
        ["OFFICIAL_IDENTITY", "OFFICIAL_IDENTITY"], ["TYPED_ADAPTER", "TYPED_PROVIDER_ADAPTER"],
        ["OFFICIAL_HTTP_DISCOVERY", "OFFICIAL_HTTP"], ["HTTP_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
        ["RENDERED_BROWSER_DISCOVERY", "RENDERED_BROWSER"], ["BROWSER_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
        ["LOCAL_READER", "LOCAL_READER"],
      ] as const;
      const attemptLedger = {
        version: 1,
        events: stages.map(([stage, readPath], index) => ({
          sequence: index + 1, cycle: 8, stage, readPath,
          transition: index === 6 ? "STARTED" : "COMPLETED", evidenceKind: "TOOLING",
          observedAt: new Date(batchAt.getTime() + index * 1000).toISOString(),
          failureFingerprint: "HTTP:FETCH_FAILED", runtimeVersion: oldRuntime,
        })),
      };
      const providerSnapshotFingerprint = buildCourseSupportProviderSnapshotFingerprint(course);
      const attemptLedgerFingerprint = createParkedCourseCampaignAttemptLedgerFingerprint(attemptLedger);
      const latestDiscovery = {
        id: "fixture-discovery", courseId: "fixture-course", createdAt: new Date(batchAt.getTime() - 60_000),
      };
      const request = {
        id: "fixture-request", courseId: "fixture-course", releaseSha: oldRuntime,
        providerSnapshotFingerprint, providerSnapshotAt: batchAt,
        discoveryAttemptedAt: null, discoveryVerifiedAt: null,
        createdAt: new Date(batchAt.getTime() + 10_000), updatedAt: completedAt,
        status: "STALE", revision: 4, attemptCount: 1, workflowRunId: null,
        startedAt: new Date(batchAt.getTime() + 20_000), outcome: "FETCH_FAILED", failureClass: "HTTP_5XX",
        evidence: { providerExecution: false }, lastError: null,
      };
      const entry = {
        id: "fixture-entry", batchId: "fixture-batch", incidentId: "fixture-incident",
        courseId: "fixture-course", cycle: 8, result: "RETRY_SCHEDULED",
        preProbeId: null, postProbeId: null, proofSnapshot: null,
        verifiedIncidentUpdatedAt: completedAt, verifiedAt: completedAt,
        createdAt: new Date(batchAt.getTime() + 8000), updatedAt: completedAt,
        batch: {
          id: "fixture-batch", _count: { incidents: 1 }, status: "RETRYABLE_FAILED", revision: 3,
          ownerAutomationRunId: null, ownerAutomationRun: null,
          baseSha: oldRuntime, releaseSha: oldRuntime, createdAt: batchAt, updatedAt: completedAt,
          completedAt, deployedAt: batchAt, recheckDispatchKey: null,
          recheckDispatchStartedAt: null, recheckDispatchedAt: null,
          summary: { remediation: { attempts: [{
            courseRef: createHash("sha256").update("fixture-course").digest("hex").slice(0, 24),
            providerSnapshotFingerprint, failureFingerprint: "HTTP:FETCH_FAILED", playbookEventCountAtClaim: 7,
            approach: { workMode: "VERIFY_TRANSIENT", strategyAction: "RUN_TYPED_ADAPTER", playbookStage: "LOCAL_READER" },
          }] } },
        },
        verificationRequests: [request],
      };
      const endpoint = {
        id: "fixture-endpoint", incidentId: "fixture-incident", eventType: "HUMAN_REVIEW_REQUESTED",
        source: deadlineSource ?? "COURSE_SUPPORT_RESPONDER", failureFingerprint: "HTTP:FETCH_FAILED", readPath: null,
        occurredAt: parkedAt, audit: { cycle: 8, automationStalled: true,
          parkedUntilMaterialChange: true, customerState: "NEEDS_HUMAN_REVIEW",
          ...(deadlineSource ? { playbookExhausted: false, playbookVersion: 1,
            playbookConclusion: "INCOMPLETE", nextStage: "LOCAL_READER",
            escalationDeadlineAt: parkedAt.toISOString(), customerDataIncluded: false } : {}) },
      };
      const captured = {
        courseId: "fixture-course", incidentId: "fixture-incident", cycle: 1, revision: 1,
        monitoringRevision: 1, monitoringFailureFingerprint: "HTTP:FETCH_FAILED",
        kind: "FETCH_FAILED" as const, providerFamilyKey: "CPS", failureClass: "HTTP_5XX" as const,
        failureFingerprint: "HTTP:FETCH_FAILED", providerSnapshotFingerprint, attemptLedgerFingerprint,
        playbookConclusion: "UNRESOLVED_EXHAUSTED" as const, latestProbeAt: null,
        latestDiscoveryAt: latestDiscovery.createdAt.toISOString(),
      };
      const audit = createParkedCourseCampaignAudit({ expectedCount: 1, capturedAt, members: [captured] });
      const incident = {
        id: captured.incidentId, courseId: captured.courseId, cycle: 8, revision: 12,
        status: "NEEDS_HUMAN", kind: captured.kind, providerFamilyKey: "CPS", failureClass: "HTTP_5XX",
        failureFingerprint: captured.failureFingerprint, attemptLedger, humanReviewReason: "AUTOMATION_STALLED",
        activeRealSearchCount: 0, attemptCount: 6, lastAttemptAt: batchAt, confirmedAt: batchAt,
        activeBatchId: null as string | null, nextAttemptAt: null, escalatedAt: parkedAt,
        resolution: null, resolvedAt: null, resolutionMessage: null, resolutionNotifiedAt: null,
        decisionActorId: null, decisionAt: null, decisionNote: null, decisionEvidenceUrl: null,
        decisionIdempotencyKey: null, monitoringEvents: [endpoint], batchIncidents: [entry],
        course: { ...course, updatedAt: batchAt, probes: [], automationDiscoveries: [latestDiscovery],
          preferences: [] as { id: string }[], monitoringStatus: {
            state: "ENGINEERING_VERIFICATION_NEEDED", revision: 16, failureFingerprint: captured.failureFingerprint,
            nextAutomaticAttemptAt: null, revalidationRequestedAt: null,
          } },
      };
      const campaignRun = { promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
        status: "RUNNING", completedAt: null, audit };
      const plannerDatabase = {
        courseSupportIncident: { findMany: vi.fn().mockResolvedValue([incident]) },
        teeSearch: { count: vi.fn().mockResolvedValue(0) },
        localReaderAgent: { findMany: vi.fn().mockResolvedValue([agent]) },
      };
      const members = await loadParkedCourseCampaignAdmissionMembers(
        audit, plannerDatabase as never, "fixture-campaign", currentRuntime, now,
      );
      expect(members).toEqual([expect.objectContaining({
        admissionMode: "STARTED_LOCAL_READER_CONTINUATION", playbookNextStage: "LOCAL_READER",
        playbookCompletedStageCount: 6,
      })]);
      expect(plannerDatabase.teeSearch.count).toHaveBeenCalledWith({
        where: { status: "ACTIVE", mode: "OUTDOOR", preferences: { some: { courseId: captured.courseId } } },
      });
      const planned = members[0]!;
      if (planned.kind !== "FETCH_FAILED" || planned.failureClass !== "HTTP_5XX") {
        throw new Error("The native planner changed the fixture failure contract.");
      }
      const input: Parameters<typeof reopenParkedCourseForResponderCampaignInTransaction>[1] = {
        courseId: planned.courseId, incidentId: planned.incidentId,
        expectedCycle: planned.cycle, expectedRevision: planned.revision,
        expectedMonitoringRevision: planned.monitoringRevision,
        capturedRevision: planned.capturedRevision, capturedMonitoringRevision: planned.capturedMonitoringRevision,
        capturedCycle: planned.capturedCycle, campaignCapturedAt: planned.campaignCapturedAt,
        admissionMode: planned.admissionMode,
        expectedSameCycleRecoveryHistoryDigest: planned.sameCycleRecoveryHistoryDigest,
        expectedPlaybookNextStage: planned.playbookNextStage,
        expectedPlaybookCompletedStageCount: planned.playbookCompletedStageCount,
        currentRuntimeVersion: currentRuntime, capturedKind: planned.capturedKind,
        capturedProviderFamilyKey: planned.capturedProviderFamilyKey,
        expectedKind: planned.kind, expectedFailureClass: planned.failureClass,
        expectedLatestProbeAt: planned.latestProbeAt, expectedLatestDiscoveryAt: planned.latestDiscoveryAt,
        expectedLatestProbeId: planned.latestProbeId, expectedLatestDiscoveryId: planned.latestDiscoveryId,
        expectedProviderFamilyKey: planned.providerFamilyKey, expectedFailureFingerprint: planned.failureFingerprint,
        expectedMonitoringFailureFingerprint: planned.monitoringFailureFingerprint,
        expectedProviderSnapshotFingerprint: planned.providerSnapshotFingerprint,
        expectedAttemptLedgerFingerprint: planned.attemptLedgerFingerprint,
        expectedPlaybookConclusion: planned.playbookConclusion,
        campaignRunId: "fixture-campaign", campaignMembershipDigest: audit.membershipDigest, now,
      };
      const fallbackQuery = transactionMocks.$queryRaw.getMockImplementation()!;
      transactionMocks.$queryRaw.mockImplementation((query: { strings?: string[]; values?: unknown[] }) => {
        const sql = query.strings?.join(" ") ?? "";
        if (sql.includes('clock_timestamp() AS "now"')) return Promise.resolve([{ now }]);
        if (sql.includes('FROM "LocalReaderAgent"')) return Promise.resolve([agent]);
        return fallbackQuery(query);
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(incident);
      transactionMocks.automationRun.findUnique.mockResolvedValue(campaignRun);
      transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue([entry]);
      transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValue(null);
      transactionMocks.courseMonitoringEvent.findMany.mockResolvedValue([endpoint]);
      transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue(null);
      transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValue(null);
      transactionMocks.courseProbe.findFirst.mockResolvedValue(null);
      transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(latestDiscovery);
      transactionMocks.localReaderAgent.findMany.mockResolvedValue([agent]);
      transactionMocks.automationRun.updateMany.mockResolvedValue({ count: 1 });
      transactionMocks.course.updateMany.mockResolvedValue({ count: 1 });
      transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({ count: 1 });
      transactionMocks.courseMonitoringStatus.updateMany.mockResolvedValue({ count: 1 });
      return { input, course, incident, entry, request, endpoint, agent, plannerDatabase, audit, currentRuntime, now };
    }

    async function arrangeLegacyReaderRenewal(deadlineSource?: "RECOVERY_CRON" | "SEARCH_WORKFLOW" | "COURSE_SUPPORT_RESPONDER") {
      const fixture = await arrangeContinuation(deadlineSource);
      const batchAt = fixture.entry.batch.createdAt;
      const at = (seconds: number) => new Date(batchAt.getTime() + seconds * 1000);
      const request = { ...fixture.request, outcome: null, evidence: null,
        targetDateLocal: "2026-08-22", players: 1 };
      const attemptLedger = { ...fixture.incident.attemptLedger,
        events: fixture.incident.attemptLedger.events.map((event, index) => index < 5 ? event : {
          ...event, observedAt: at(index === 5 ? 20 : 21).toISOString(),
          transition: index === 5 ? "NOT_APPLICABLE" : "STARTED",
          ...(index === 5 ? { skipReason: "NO_RUNNABLE_ADAPTER" } : {}),
        }),
      };
      const entry = { ...fixture.entry, verificationRequests: [request], batch: {
        ...fixture.entry.batch, summary: { remediation: { attempts: [{
          ...fixture.entry.batch.summary.remediation.attempts[0], playbookEventCountAtClaim: 5,
          approach: { workMode: "ADVANCE_DISCOVERY", strategyAction: "DISCOVER_WITH_BROWSER",
            playbookStage: "BROWSER_ADAPTER_RETRY" },
        }] } },
      } };
      const incident = { ...fixture.incident, attemptLedger, batchIncidents: [entry] };
      const oldJob: LocalReaderJob = {
        id: "fixture-historical-reader-job", courseId: incident.courseId, teeSearchId: null,
        scheduleVersion: null, purpose: "COURSE_VERIFICATION", courseKey: "cps:fixture.cps.golf",
        targetDate: request.targetDateLocal, players: request.players,
        verificationKey: createLocalReaderCourseVerificationKey(incident.courseId, request.targetDateLocal, request.players),
        bookingUrl: getLocalReaderJobUrl("cps:fixture.cps.golf", request.targetDateLocal, request.players),
        status: "COMPLETED", leaseToken: null,
        leaseExpiresAt: null, claimedAt: at(30), deviceId: "fixture-historical-device",
        createdAt: at(22), updatedAt: at(40), completedAt: at(40), jobExpiresAt: at(600),
        resultExpiresAt: at(640), readerVersion: "cps-rendered-v1",
        requiredCapabilityKey: "CPS_RENDERED", requiredParserVersion: 1,
        resumeFromScheduleVersion: null, resumeScheduleVersion: null,
        result: { jobId: "fixture-historical-reader-job", courseKey: "cps:fixture.cps.golf",
          status: "NO_AVAILABILITY", observedAt: at(35).toISOString(),
          pageUrl: fixture.course.detectedBookingUrl, pageTitle: fixture.course.name,
          slots: [], readerVersion: "cps-rendered-v1" },
      };
      fixture.plannerDatabase.courseSupportIncident.findMany.mockResolvedValue([incident] as never);
      const plannerDatabase = { ...fixture.plannerDatabase,
        localReaderJob: { findMany: vi.fn().mockResolvedValue([oldJob]) } };
      const members = await loadParkedCourseCampaignAdmissionMembers(
        fixture.audit, plannerDatabase as never, "fixture-campaign", fixture.currentRuntime, fixture.now,
      );
      expect(members).toEqual([expect.objectContaining({ admissionMode: "STARTED_LOCAL_READER_CONTINUATION" })]);
      const planned = members[0]!;
      const input = { ...fixture.input,
        expectedAttemptLedgerFingerprint: planned.attemptLedgerFingerprint,
        expectedSameCycleRecoveryHistoryDigest: planned.sameCycleRecoveryHistoryDigest,
      };
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(incident);
      transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue([entry]);
      transactionMocks.localReaderJob.findMany.mockResolvedValue([oldJob]);
      const fallbackQuery = transactionMocks.$queryRaw.getMockImplementation()!;
      transactionMocks.$queryRaw.mockImplementation((query: { strings?: string[]; values?: unknown[] }) => {
        if (query.strings?.join(" ").includes('FROM "LocalReaderJob"')) return Promise.resolve([oldJob]);
        return fallbackQuery(query);
      });
      return { ...fixture, input, incident, entry, request, oldJob };
    }

    it.each([undefined, "RECOVERY_CRON", "SEARCH_WORKFLOW", "COURSE_SUPPORT_RESPONDER"] as const)(
      "renews after native deadline %s while preserving the unanchored legacy result and UNKNOWN execution", async (source) => {
      const fixture = await arrangeLegacyReaderRenewal(source);
      const before = structuredClone({ incident: fixture.incident, job: fixture.oldJob });
      await expect(reopenParkedCourseForResponderCampaignInTransaction(transactionMocks as never, fixture.input))
        .resolves.toMatchObject({ admitted: true, cycle: 8 });
      const receipt = transactionMocks.courseMonitoringEvent.create.mock.calls[0]![0].data.audit;
      expect(receipt).toMatchObject({
        proofBasis: "LEGACY_UNANCHORED_READER_EVIDENCE_RENEWAL", priorRequestOutcome: null,
        priorRequestProviderExecution: "UNKNOWN", oneShot: true, cycle: 8, priorCycle: 8,
        readerEvidenceRenewal: { historicalJobId: fixture.oldJob.id,
          historicalVerificationKey: fixture.oldJob.verificationKey,
          historicalTargetDate: fixture.oldJob.targetDate, historicalPlayers: fixture.oldJob.players },
      });
      expect(receipt.readerEvidenceRenewal.historicalJobFingerprint).toMatch(/^[a-f0-9]{64}$/u);
      for (const field of ["cycle", "attemptLedger", "attemptCount", "lastAttemptAt", "confirmedAt"]) {
        expect(transactionMocks.courseSupportIncident.updateMany.mock.calls[0]![0].data).not.toHaveProperty(field);
      }
      expect(transactionMocks.localReaderJob.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseSupportVerificationRequest.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseSupportBatchIncident.updateMany).not.toHaveBeenCalled();
      expect({ incident: fixture.incident, job: fixture.oldJob }).toEqual(before);
    });

    it.each(["missing-old-job", "changed-old-result", "anchored-late-result", "different-old-key",
      "second-historical-job", "changed-at-old-job-lock", "missing-old-job-lock",
      "claim-prefix-changed", "suffix-runtime-changed", "request-evidence-object", "reader-before-request",
      "active-reader-job", "late-request", "source-changed", "already-used"])(
      "rejects renewal after %s without overwriting any historical row", async (fault) => {
        const fixture = await arrangeLegacyReaderRenewal();
        const changed = structuredClone(fixture.oldJob);
        switch (fault) {
          case "missing-old-job": transactionMocks.localReaderJob.findMany.mockResolvedValue([]); break;
          case "changed-old-result": {
            changed.result = { ...(changed.result as Record<string, Prisma.JsonValue>), pageTitle: "Changed historical title" };
            transactionMocks.localReaderJob.findMany.mockResolvedValue([changed]); break;
          }
          case "anchored-late-result": {
            changed.result = { ...(changed.result as Record<string, Prisma.JsonValue>), evidenceAnchor: "SERVER_CLAIM",
              observedAt: changed.claimedAt!.toISOString() };
            transactionMocks.localReaderJob.findMany.mockResolvedValue([changed]); break;
          }
          case "different-old-key": changed.verificationKey = "f".repeat(64);
            transactionMocks.localReaderJob.findMany.mockResolvedValue([changed]); break;
          case "claim-prefix-changed": fixture.entry.batch.summary.remediation.attempts[0]!.playbookEventCountAtClaim = 6; break;
          case "suffix-runtime-changed": fixture.incident.attemptLedger.events[6]!.runtimeVersion = "c".repeat(40); break;
          case "reader-before-request": fixture.incident.attemptLedger.events[6]!.observedAt =
            new Date(fixture.request.startedAt.getTime() - 1).toISOString(); break;
          case "request-evidence-object": {
            const entry = { ...fixture.entry, verificationRequests: [{ ...fixture.request, evidence: {} }] };
            transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue([entry]);
            transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({ ...fixture.incident, batchIncidents: [entry] });
            break;
          }
          case "second-historical-job": transactionMocks.localReaderJob.findMany.mockResolvedValue([
            fixture.oldJob, { ...fixture.oldJob, id: "second-job" }]); break;
          case "changed-at-old-job-lock":
          case "missing-old-job-lock": {
            const prior = transactionMocks.$queryRaw.getMockImplementation()!;
            transactionMocks.$queryRaw.mockImplementation((query: { strings?: string[]; values?: unknown[] }) => {
              if (query.strings?.join(" ").includes('FROM "LocalReaderJob"')) {
                if (fault === "missing-old-job-lock") return Promise.resolve([]);
                changed.updatedAt = new Date(changed.updatedAt.getTime() + 1);
                transactionMocks.localReaderJob.findMany.mockResolvedValue([changed]);
              }
              return prior(query);
            });
            break;
          }
          case "active-reader-job": transactionMocks.localReaderJob.findFirst.mockResolvedValue({ id: "new-live-job" }); break;
          case "late-request": transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValue({ id: "new-request" }); break;
          case "source-changed": transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({ ...fixture.incident,
            course: { ...fixture.incident.course, detectedBookingUrl: fixture.course.detectedBookingUrl + "?changed=1" } }); break;
          case "already-used": transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue({ id: "existing-receipt" }); break;
        }
        await expect(reopenParkedCourseForResponderCampaignInTransaction(transactionMocks as never, fixture.input))
          .resolves.toEqual({ admitted: false });
        expect(transactionMocks.courseMonitoringEvent.create).not.toHaveBeenCalled();
        expect(transactionMocks.courseSupportIncident.updateMany).not.toHaveBeenCalled();
        expect(transactionMocks.localReaderJob.updateMany).not.toHaveBeenCalled();
        expect(transactionMocks.courseSupportVerificationRequest.updateMany).not.toHaveBeenCalled();
        expect(transactionMocks.courseSupportBatchIncident.updateMany).not.toHaveBeenCalled();
      },
    );

    it.each(["exhausted", "operator", "later-evidence"])(
      "rejects native deadline drift after planning: %s", async (fault) => {
        const fixture = await arrangeLegacyReaderRenewal("RECOVERY_CRON");
        if (fault === "exhausted") Object.assign(fixture.endpoint.audit, { playbookExhausted: true });
        if (fault === "operator") fixture.endpoint.source = "OPERATOR_CLI";
        if (fault === "later-evidence") fixture.incident.monitoringEvents.push({
          ...fixture.endpoint, id: "later-evidence", eventType: "STATE_CHANGED",
          occurredAt: new Date(fixture.endpoint.occurredAt.getTime() + 1),
        });
        await expect(reopenParkedCourseForResponderCampaignInTransaction(transactionMocks as never, fixture.input))
          .resolves.toEqual({ admitted: false });
        expect(transactionMocks.courseMonitoringEvent.create).not.toHaveBeenCalled();
        expect(transactionMocks.courseSupportIncident.updateMany).not.toHaveBeenCalled();
        expect(transactionMocks.localReaderJob.updateMany).not.toHaveBeenCalled();
      },
    );

    it("loads and atomically admits a prior-release started reader without replaying completed stages", async () => {
      const fixture = await arrangeContinuation();
      const before = structuredClone(fixture.incident);
      await expect(reopenParkedCourseForResponderCampaignInTransaction(transactionMocks as never, fixture.input))
        .resolves.toMatchObject({ admitted: true, cycle: 8 });
      const incidentWrite = transactionMocks.courseSupportIncident.updateMany.mock.calls[0]![0];
      expect(incidentWrite.data).toMatchObject({ status: "AUTO_INVESTIGATING", revision: { increment: 1 } });
      for (const field of ["cycle", "attemptLedger", "attemptCount", "confirmedAt", "lastAttemptAt"]) {
        expect(incidentWrite.data).not.toHaveProperty(field);
      }
      expect(transactionMocks.course.updateMany).toHaveBeenCalledWith({
        where: { id: fixture.incident.courseId, updatedAt: fixture.incident.course.updatedAt },
        data: { updatedAt: fixture.incident.course.updatedAt },
      });
      expect(transactionMocks.courseSupportBatch.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseSupportBatchIncident.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseSupportVerificationRequest.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledTimes(1);
      const receipt = transactionMocks.courseMonitoringEvent.create.mock.calls[0]![0].data;
      expect(receipt.audit).toMatchObject({
        action: "parked_cohort_started_local_reader_continuation", admissionMode: "STARTED_LOCAL_READER_CONTINUATION",
        cycle: 8, priorCycle: 8, playbookNextStage: "LOCAL_READER", playbookCompletedStageCount: 6,
        playbookStageStatus: "STARTED", sameCycleRecovery: true, oneShot: true,
        preservesAttemptLedger: true, preservesAttemptCounts: true, preservesAttemptTimestamps: true,
        preservesOperatorEvidence: true, preservesImmutableCampaignAudit: true, customerDataIncluded: false,
      });
      expect(fixture.incident).toEqual(before);
      const sql = transactionMocks.$queryRaw.mock.calls.map(([query]) => query.strings.join(" ")).join("\n");
      for (const table of ["CourseSupportBatch", "CourseSupportBatchIncident", "CourseSupportVerificationRequest", "CourseAutomationDiscovery", "LocalReaderAgent"]) {
        expect(sql).toContain(`FROM "${table}"`);
      }
      expect(transactionMocks.coursePreference.findFirst).toHaveBeenCalledWith({
        where: { courseId: fixture.incident.courseId, teeSearch: { status: "ACTIVE", mode: "OUTDOOR" } }, select: { id: true },
      });
      prismaMocks.courseSupportIncident.findUnique.mockResolvedValue({ ...fixture.incident, status: "AUTO_INVESTIGATING" });
      const runtime = await loadCourseMonitoringPlaybookRuntime(fixture.incident.courseId);
      expect(runtime).toMatchObject({ cycle: 8, assessment: { conclusion: "INCOMPLETE", nextStage: "LOCAL_READER" } });
      expect(runtime!.assessment.completedStages).toHaveLength(6);
      expect(runtime!.assessment.stages.find((stage) => stage.stage === "LOCAL_READER")?.status).toBe("STARTED");
      // Current-cycle stage history is independent of unchanged remediation retry accounting.
      const route = routeCourseSupportRemediation({
        ...fixture.incident.course, failureClass: "HTTP_5XX", attemptCount: 0,
        playbookAssessment: runtime!.assessment, now: fixture.now,
      });
      expect(route).toMatchObject({ workMode: "VERIFY_TRANSIENT", strategy: { action: "RETRY_PROVIDER" },
        allowUnchangedRuntime: true, requiresImplementationPath: false });
      expect(buildCourseSupportClaimActionPlan({ route, incidentKind: "FETCH_FAILED",
        incidentProviderFamilyKey: "CPS", course: fixture.course, now: fixture.now }))
        .toMatchObject({ primaryAction: "VERIFY_CURRENT_RUNTIME" });
    });

    it.each([
      "owner", "source", "request-evidence-unavailable", "request-executed", "terminal-stage",
      "active-synthetic-demand", "late-demand", "late-request", "late-reader-job", "late-source",
      "missing-reader", "reader-changed-after-selection", "reader-changed-at-lock", "missing-history-lock",
      "duplicate-receipt", "incident-cas",
    ])("rejects %s without changing incident history or appending a continuation receipt", async (fault) => {
      const fixture = await arrangeContinuation();
      const clone = structuredClone(fixture.incident);
      switch (fault) {
        case "owner": clone.activeBatchId = "other-owner"; break;
        case "source": clone.course.detectedBookingUrl += "?changed=1"; break;
        case "request-evidence-unavailable": delete (clone.batchIncidents[0]!.verificationRequests[0]!.evidence as Partial<{ providerExecution: boolean }>).providerExecution; break;
        case "request-executed": clone.batchIncidents[0]!.verificationRequests[0]!.evidence.providerExecution = true; break;
        case "terminal-stage": clone.attemptLedger.events[6]!.transition = "COMPLETED"; break;
        case "active-synthetic-demand": clone.course.preferences.push({ id: "synthetic-preference" }); break;
        case "late-demand": transactionMocks.coursePreference.findFirst.mockResolvedValue({ id: "new-active-preference" }); break;
        case "late-request": transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValue({ id: "new-request" }); break;
        case "late-reader-job": transactionMocks.localReaderJob.findFirst.mockResolvedValue({ id: "new-reader-job" }); break;
        case "late-source": transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue({ ...clone.course.automationDiscoveries[0], id: "new-source" }); break;
        case "missing-reader": transactionMocks.localReaderAgent.findMany.mockResolvedValue([]); break;
        case "reader-changed-after-selection": transactionMocks.localReaderAgent.findMany.mockResolvedValue([{ ...fixture.agent, buildId: "other-build" }]); break;
        case "reader-changed-at-lock": {
          const prior = transactionMocks.$queryRaw.getMockImplementation()!;
          transactionMocks.$queryRaw.mockImplementation((query) => query.strings.join(" ").includes('FROM "LocalReaderAgent"')
            ? Promise.resolve([{ ...fixture.agent, buildId: "other-build" }]) : prior(query));
          break;
        }
        case "missing-history-lock": {
          const prior = transactionMocks.$queryRaw.getMockImplementation()!;
          transactionMocks.$queryRaw.mockImplementation((query) => query.strings.join(" ").includes('FROM "CourseSupportVerificationRequest"')
            ? Promise.resolve([]) : prior(query));
          break;
        }
        case "duplicate-receipt": transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue({ id: "existing-receipt" }); break;
        case "incident-cas": transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({ count: 0 }); break;
      }
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(clone);
      transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue(clone.batchIncidents);
      await expect(reopenParkedCourseForResponderCampaignInTransaction(transactionMocks as never, fixture.input))
        .resolves.toEqual({ admitted: false });
      expect(transactionMocks.courseMonitoringEvent.create).not.toHaveBeenCalled();
      if (fault !== "incident-cas") expect(transactionMocks.courseSupportIncident.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseSupportBatch.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseSupportBatchIncident.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseSupportVerificationRequest.updateMany).not.toHaveBeenCalled();
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    transactionMocks.$queryRaw.mockImplementation(
      async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        const sql = query.strings?.join("") ?? "";
        const [id, courseId, timestamp] = query.values ?? [];
        if (sql.includes('FROM "CourseProbe"')) {
          return [{ id, courseId, observedAt: timestamp }];
        }
        if (sql.includes('FROM "CourseAutomationDiscovery"')) {
          return [{ id, courseId, createdAt: timestamp }];
        }
        if (
          sql.includes("FOR UPDATE") &&
          [
            'FROM "CourseSupportBatch"',
            'FROM "AutomationRun"',
            'FROM "CourseSupportBatchIncident"',
            'FROM "CourseSupportVerificationRequest"',
          ].some((table) => sql.includes(table))
        ) {
          return [...new Set(query.values ?? [])]
            .filter((value): value is string => typeof value === "string")
            .sort((left, right) => left.localeCompare(right))
            .map((rowId) => ({ id: rowId }));
        }
        return [];
      },
    );
    prismaMocks.$transaction
      .mockRejectedValueOnce(
        Object.assign(new Error("Transaction failed due to a write conflict"), {
          code: "P2034",
        }),
      )
      .mockImplementation(async (worker) => worker(transactionMocks));
    transactionMocks.$queryRawUnsafe.mockResolvedValue([]);
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      revision: 7,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(null);
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue(null);
    transactionMocks.courseMonitoringStatus.create.mockResolvedValue({
      courseId: "course-1",
    });
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      revision: 8,
    });
    transactionMocks.courseMonitoringEvent.create.mockResolvedValue({
      id: "event-1",
    });
    transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue(null);
    transactionMocks.courseMonitoringEvent.findMany.mockResolvedValue([]);
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    transactionMocks.courseMonitoringStatus.updateMany.mockResolvedValue({
      count: 1,
    });
    transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({
      count: 1,
    });
    transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValue(
      null,
    );
    transactionMocks.courseSupportVerificationRequest.updateMany.mockResolvedValue(
      {
        count: 1,
      },
    );
    transactionMocks.courseSupportBatch.updateMany.mockResolvedValue({
      count: 1,
    });
    transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValue(
      null,
    );
    transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue([]);
    transactionMocks.courseSupportBatchIncident.updateMany.mockResolvedValue({
      count: 1,
    });
    transactionMocks.course.findUnique.mockResolvedValue(null);
    transactionMocks.course.update.mockResolvedValue({});
    transactionMocks.course.updateMany.mockResolvedValue({ count: 1 });
    transactionMocks.courseProbe.findFirst.mockResolvedValue(null);
    transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(
      null,
    );
    transactionMocks.coursePreference.findFirst.mockResolvedValue(null);
    transactionMocks.localReaderAgent.findMany.mockResolvedValue([]);
    transactionMocks.localReaderJob.findFirst.mockResolvedValue(null);
    prismaMocks.courseSupportIncident.findUnique.mockResolvedValue(null);
    transactionMocks.automationRun.findFirst.mockResolvedValue(null);
    transactionMocks.automationRun.findMany.mockResolvedValue([]);
    transactionMocks.automationRun.findUnique.mockResolvedValue(null);
    transactionMocks.automationRun.updateMany.mockResolvedValue({ count: 1 });
    transactionMocks.teeSearch.updateMany.mockResolvedValue({ count: 1 });
    transactionMocks.teeTimeMatch.updateMany.mockResolvedValue({ count: 1 });
    transactionMocks.providerRequestLease.findUnique.mockResolvedValue(null);
    transactionMocks.providerRequestLease.deleteMany.mockResolvedValue({
      count: 1,
    });
    transactionMocks.localReaderJob.findMany.mockResolvedValue([]);
    transactionMocks.localReaderJob.updateMany.mockResolvedValue({ count: 1 });
  });

  async function expectQueuedLocalReaderSuccessRemainsCausallyFresh(input: {
    failureObservedAt: Date;
    successObservedAt: Date;
    consumedAt: Date;
    cycle: number;
    incidentRevision: number;
    monitoringRevision: number;
  }) {
    const investigatingStatus = {
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      lastSuccessfulAt: null,
      lastFailureAt: input.failureObservedAt,
      consecutiveFailures: 2,
      failureFingerprint: "SOURCE:MISSING",
      firstDegradedAt: input.failureObservedAt,
      nextAutomaticAttemptAt: input.consumedAt,
      revalidationRequestedAt: input.consumedAt,
      revision: input.monitoringRevision,
    };
    const healthyStatus = {
      ...investigatingStatus,
      state: "HEALTHY",
      lastSuccessfulAt: input.successObservedAt,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: input.monitoringRevision + 1,
    };
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue(
      investigatingStatus,
    );
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue(
      healthyStatus,
    );
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-campaign",
      cycle: input.cycle,
      confirmedAt: input.failureObservedAt,
      lastSeenAt: input.failureObservedAt,
      status: "AUTO_INVESTIGATING",
      resolution: null,
      decisionAt: null,
      activeBatchId: null,
      revision: input.incidentRevision,
    });
    transactionMocks.courseMonitoringStatus.update.mockClear();
    transactionMocks.courseSupportIncident.updateMany.mockClear();
    transactionMocks.courseMonitoringEvent.create.mockClear();

    await expect(
      recordCourseMonitoringSuccess({
        courseId: "course-1",
        outcome: "NO_MATCH",
        source: "LOCAL_READER",
        providerObservedAt: input.successObservedAt,
        now: input.consumedAt,
        runtimeVersion: "reader-runtime",
      }),
    ).resolves.toMatchObject({
      sourceEvidenceAccepted: true,
      state: "HEALTHY",
      lastSuccessfulAt: input.successObservedAt,
    });
    expect(transactionMocks.courseMonitoringStatus.update).toHaveBeenCalledWith(
      {
        where: {
          courseId: "course-1",
          revision: input.monitoringRevision,
        },
        data: expect.objectContaining({
          state: "HEALTHY",
          lastSuccessfulAt: input.successObservedAt,
        }),
      },
    );
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "RESOLVED",
          resolution: "MONITORING_RESTORED",
          lastSeenAt: input.successObservedAt,
        }),
      }),
    );
  }

  it("admits revision-only parked campaign churn without erasing durable history", async () => {
    prismaMocks.$transaction.mockReset();
    const admittedAt = new Date("2026-08-20T12:00:00.000Z");
    const escalatedAt = new Date("2026-08-19T12:00:00.000Z");
    const successObservedAt = new Date("2026-08-20T11:59:00.000Z");
    const successConsumedAt = new Date("2026-08-20T12:01:00.000Z");
    const latestProbeAt = new Date("2026-08-19T13:00:00.000Z");
    const latestDiscoveryAt = new Date("2026-08-19T14:00:00.000Z");
    const providerCourse = {
      timeZone: "America/New_York",
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 3,
      revision: 7,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger: null,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt,
      confirmedAt: escalatedAt,
      lastSeenAt: escalatedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents: [
        {
          incidentId: "incident-campaign",
          eventType: "HUMAN_REVIEW_REQUESTED",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: escalatedAt,
          audit: {
            cycle: 3,
            customerState: "NEEDS_HUMAN_REVIEW",
            parkedUntilMaterialChange: true,
            automationStalled: true,
          },
        },
      ],
      course: {
        ...providerCourse,
        probes: [{ observedAt: latestProbeAt }],
        automationDiscoveries: [{ createdAt: latestDiscoveryAt }],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 11,
          failureFingerprint: "SOURCE:LEGACY",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    });

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        {
          courseId: "course-1",
          incidentId: "incident-campaign",
          expectedCycle: 3,
          expectedRevision: 7,
          expectedMonitoringRevision: 11,
          capturedRevision: 5,
          capturedMonitoringRevision: 9,
          expectedKind: "NEEDS_ADAPTER",
          expectedFailureClass: "MISSING_SOURCE",
          expectedLatestProbeAt: latestProbeAt.toISOString(),
          expectedLatestDiscoveryAt: latestDiscoveryAt.toISOString(),
          expectedProviderFamilyKey: "SOURCE_MISSING",
          expectedFailureFingerprint: "SOURCE:MISSING",
          expectedMonitoringFailureFingerprint: "SOURCE:LEGACY",
          expectedProviderSnapshotFingerprint:
            buildCourseSupportProviderSnapshotFingerprint(providerCourse),
          expectedAttemptLedgerFingerprint:
            createParkedCourseCampaignAttemptLedgerFingerprint(null),
          expectedPlaybookConclusion: "INCOMPLETE",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: "a".repeat(64),
          now: admittedAt,
        },
      ),
    ).resolves.toEqual({
      admitted: true,
      incidentId: "incident-campaign",
      courseId: "course-1",
      cycle: 4,
    });

    const incidentUpdate =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(incidentUpdate.where).toMatchObject({
      id: "incident-campaign",
      cycle: 3,
      revision: 7,
    });
    expect(incidentUpdate.data).toMatchObject({
      cycle: { increment: 1 },
      status: "AUTO_INVESTIGATING",
      attemptCount: 0,
      nextAttemptAt: admittedAt,
    });
    expect(incidentUpdate.data).not.toHaveProperty("firstSeenAt");
    expect(incidentUpdate.data).not.toHaveProperty("occurrenceCount");
    expect(incidentUpdate.data).not.toHaveProperty("confirmedAt");
    expect(incidentUpdate.data).not.toHaveProperty("lastSeenAt");
    expect(incidentUpdate.data).not.toHaveProperty("decisionAt");
    expect(incidentUpdate.data).not.toHaveProperty("decisionActorId");
    expect(incidentUpdate.data).not.toHaveProperty("decisionNote");
    expect(incidentUpdate.data).not.toHaveProperty("decisionEvidenceUrl");
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          revision: 11,
          failureFingerprint: "SOURCE:LEGACY",
        }),
        data: expect.objectContaining({
          failureFingerprint: "SOURCE:MISSING",
        }),
      }),
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: "REVALIDATION_REQUESTED",
          audit: expect.objectContaining({
            action: "parked_cohort_admission",
            campaignRunId: "campaign-run-1",
            cycle: 4,
            capturedIncidentRevision: 5,
            capturedMonitoringRevision: 9,
            admittedIncidentRevision: 7,
            admittedMonitoringRevision: 11,
            activeDemandAtAdmission: false,
          }),
        }),
      }),
    );

    await expectQueuedLocalReaderSuccessRemainsCausallyFresh({
      failureObservedAt: escalatedAt,
      successObservedAt,
      consumedAt: successConsumedAt,
      cycle: 4,
      incidentRevision: 8,
      monitoringRevision: 12,
    });
  });

  it("recovers a campaign member once in the admitted cycle when provider execution never began", async () => {
    prismaMocks.$transaction.mockReset();
    const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
    const admittedAt = new Date("2026-08-20T12:00:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const successObservedAt = new Date("2026-08-20T12:45:00.000Z");
    const successConsumedAt = new Date("2026-08-20T13:01:00.000Z");
    const oldRuntime = "a".repeat(40);
    const currentRuntime = "b".repeat(40);
    const membershipDigest = "c".repeat(64);
    const courseRef = createHash("sha256")
      .update("course-1")
      .digest("hex")
      .slice(0, 24);
    const providerCourse = {
      timeZone: "America/New_York",
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const historyEntry = {
      id: "batch-entry-1",
      cycle: 4,
      result: "RETRY_SCHEDULED",
      batch: {
        baseSha: oldRuntime,
        releaseSha: oldRuntime,
        completedAt: parkedAt,
        summary: {
          campaign: {
            kind: "PARKED_COHORT",
            attempts: [
              {
                courseRef,
                runId: "campaign-run-1",
                membershipDigest,
                cycle: 4,
              },
            ],
          },
          closeout: {
            remediationAttempts: [
              {
                courseRef,
                runtimeVersion: oldRuntime,
                consumed: false,
                executionEvidence: {
                  deploymentRecorded: false,
                  providerAttemptRecorded: false,
                  playbookAttemptRecorded: false,
                  terminalResultRecorded: false,
                },
                operationalRetry: {
                  attemptsCompleted: 1,
                  exhausted: false,
                  reason: "OPERATIONAL_RETRY_AVAILABLE",
                },
              },
            ],
          },
        },
      },
      verificationRequests: [
        {
          id: "request-1",
          releaseSha: oldRuntime,
          status: "STALE",
          revision: 2,
          attemptCount: 0,
          workflowRunId: null,
          startedAt: null,
          outcome: null,
          failureClass: null,
          evidence: null,
        },
      ],
    };
    const requestlessHistoryEntry = {
      id: "batch-entry-2",
      cycle: 4,
      result: "NEEDS_HUMAN",
      batch: {
        baseSha: oldRuntime,
        releaseSha: oldRuntime,
        completedAt: new Date("2026-08-20T12:25:00.000Z"),
        summary: {
          closeout: {
            remediationAttempts: [
              {
                courseRef,
                runtimeVersion: oldRuntime,
                consumed: false,
                executionEvidence: {
                  deploymentRecorded: false,
                  providerAttemptRecorded: false,
                  playbookAttemptRecorded: false,
                  terminalResultRecorded: false,
                },
                operationalRetry: {
                  attemptsCompleted: 2,
                  exhausted: true,
                  reason: "OPERATIONAL_RETRY_BUDGET_EXHAUSTED",
                },
              },
            ],
          },
        },
      },
      verificationRequests: [],
    };
    const history = assessCourseSupportZeroExecutionHistory({
      courseId: "course-1",
      cycle: 4,
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: membershipDigest,
      currentRuntimeVersion: currentRuntime,
      entries: [historyEntry, requestlessHistoryEntry],
    });
    expect(history).not.toBeNull();
    const baseIncident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 4,
      revision: 9,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger: null,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      confirmedAt: parkedAt,
      lastSeenAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents: [
        {
          incidentId: "incident-campaign",
          eventType: "HUMAN_REVIEW_REQUESTED",
          source: "RECOVERY_CRON",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: parkedAt,
          audit: {
            cycle: 4,
            customerState: "NEEDS_HUMAN_REVIEW",
            parkedUntilMaterialChange: true,
            automationStalled: true,
            playbookExhausted: false,
            campaign: {
              runId: "campaign-run-1",
              membershipDigest,
              cycle: 4,
            },
          },
        },
        {
          incidentId: "incident-campaign",
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: admittedAt,
          audit: {
            action: "parked_cohort_admission",
            campaignRunId: "campaign-run-1",
            campaignMembershipDigest: membershipDigest,
            priorCycle: 3,
            cycle: 4,
          },
        },
      ],
      batchIncidents: [historyEntry, requestlessHistoryEntry],
      course: {
        ...providerCourse,
        probes: [],
        automationDiscoveries: [],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 13,
          failureFingerprint: "SOURCE:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: 4,
      expectedRevision: 9,
      expectedMonitoringRevision: 13,
      capturedRevision: 5,
      capturedMonitoringRevision: 9,
      capturedCycle: 3,
      admissionMode: "ZERO_EXECUTION_RECOVERY" as const,
      expectedZeroExecutionHistoryDigest: history!.historyDigest,
      currentRuntimeVersion: currentRuntime,
      expectedKind: "NEEDS_ADAPTER" as const,
      expectedFailureClass: "MISSING_SOURCE" as const,
      expectedLatestProbeAt: null,
      expectedLatestDiscoveryAt: null,
      expectedProviderFamilyKey: "SOURCE_MISSING",
      expectedFailureFingerprint: "SOURCE:MISSING",
      expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
      expectedProviderSnapshotFingerprint:
        buildCourseSupportProviderSnapshotFingerprint(providerCourse),
      expectedAttemptLedgerFingerprint:
        createParkedCourseCampaignAttemptLedgerFingerprint(null),
      expectedPlaybookConclusion: "INCOMPLETE",
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: membershipDigest,
      now: recoveredAt,
    };

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({
      admitted: true,
      incidentId: "incident-campaign",
      courseId: "course-1",
      cycle: 4,
    });
    const update =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(update.where).toMatchObject({ cycle: 4, revision: 9 });
    expect(update.data).toMatchObject({
      status: "AUTO_INVESTIGATING",
      attemptCount: 0,
      nextAttemptAt: recoveredAt,
    });
    expect(update.data).not.toHaveProperty("cycle");
    expect(update.data).not.toHaveProperty("confirmedAt");
    expect(update.data).not.toHaveProperty("lastSeenAt");
    expect(
      transactionMocks.courseSupportVerificationRequest.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "request-1",
          batchIncidentId: "batch-entry-1",
          startedAt: null,
        }),
      }),
    );
    expect(
      transactionMocks.courseSupportVerificationRequest.findFirst,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          batchIncidentId: "batch-entry-2",
          releaseSha: oldRuntime,
        },
      }),
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: "REVALIDATION_REQUESTED",
          audit: expect.objectContaining({
            action: "parked_cohort_zero_execution_recovery",
            cycle: 4,
            sameCycleRecovery: true,
            oneShot: true,
            zeroExecutionHistoryDigest: history!.historyDigest,
          }),
        }),
      }),
    );
    transactionMocks.courseSupportIncident.updateMany.mockClear();
    transactionMocks.courseMonitoringEvent.create.mockClear();
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      ...baseIncident,
      monitoringEvents: [
        {
          incidentId: "incident-campaign",
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: recoveredAt,
          audit: {
            action: "parked_cohort_zero_execution_recovery",
            campaignRunId: "campaign-run-1",
            cycle: 4,
          },
        },
        ...baseIncident.monitoringEvents,
      ],
    });
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    transactionMocks.courseSupportVerificationRequest.updateMany.mockResolvedValueOnce(
      {
        count: 0,
      },
    );
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    transactionMocks.courseSupportVerificationRequest.updateMany.mockResolvedValueOnce(
      {
        count: 1,
      },
    );
    transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValueOnce(
      {
        id: "late-request",
      },
    );
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    await expectQueuedLocalReaderSuccessRemainsCausallyFresh({
      failureObservedAt: parkedAt,
      successObservedAt,
      consumedAt: successConsumedAt,
      cycle: 4,
      incidentRevision: 10,
      monitoringRevision: 14,
    });
  });

  it("resumes a partially completed campaign playbook in the same cycle with exact evidence fences", async () => {
    prismaMocks.$transaction.mockReset();
    const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
    const admittedAt = new Date("2026-08-20T12:05:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const successObservedAt = new Date("2026-08-20T12:45:00.000Z");
    const successConsumedAt = new Date("2026-08-20T13:01:00.000Z");
    const stages = [
      ["OFFICIAL_IDENTITY", "OFFICIAL_IDENTITY"],
      ["TYPED_ADAPTER", "TYPED_PROVIDER_ADAPTER"],
      ["OFFICIAL_HTTP_DISCOVERY", "OFFICIAL_HTTP"],
      ["HTTP_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
    ] as const;
    const attemptLedger = {
      version: 1,
      events: stages.map(([stage, readPath], index) => ({
        sequence: index + 1,
        cycle: 4,
        stage,
        transition: "NOT_APPLICABLE",
        readPath,
        evidenceKind: "TOOLING",
        observedAt: new Date(
          admittedAt.getTime() + index * 1_000,
        ).toISOString(),
        failureFingerprint: "SOURCE:MISSING",
        runtimeVersion: "release-old",
        skipReason: "NO_PROVIDER_METADATA",
      })),
    };
    const providerCourse = {
      timeZone: "America/New_York",
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const batchIncidents = [
      {
        id: "batch-entry-partial",
        cycle: 4,
        result: "NEEDS_HUMAN",
        batch: {
          baseSha: "release-old",
          releaseSha: "release-old",
          completedAt: new Date("2026-08-20T12:25:00.000Z"),
          summary: { closeout: { providerExecutionStarted: true } },
        },
        verificationRequests: [
          {
            id: "request-partial",
            releaseSha: "release-old",
            status: "SUCCEEDED" as const,
            revision: 3,
            attemptCount: 1,
            workflowRunId: "workflow-partial",
            startedAt: new Date("2026-08-20T12:20:00.000Z"),
            outcome: "FETCH_FAILED" as const,
            failureClass: "MISSING_METADATA" as const,
            evidence: { providerExecution: true },
            lastError: "missing metadata",
          },
        ],
      },
    ];
    const history = assessParkedCourseCampaignSameCycleRecoveryHistory({
      courseId: "course-1",
      cycle: 4,
      entries: batchIncidents,
      requireOrchestrationOnly: false,
    });
    expect(history).not.toBeNull();
    const baseIncident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 4,
      revision: 9,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      confirmedAt: parkedAt,
      lastSeenAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents: [
        {
          incidentId: "incident-campaign",
          eventType: "HUMAN_REVIEW_REQUESTED",
          source: "RECOVERY_CRON",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: parkedAt,
          audit: {
            cycle: 4,
            customerState: "NEEDS_HUMAN_REVIEW",
            parkedUntilMaterialChange: true,
            automationStalled: true,
            playbookExhausted: false,
            endpointStalled: true,
          },
        },
        {
          incidentId: "incident-campaign",
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: admittedAt,
          audit: {
            action: "parked_cohort_admission",
            campaignRunId: "campaign-run-1",
            campaignMembershipDigest: "a".repeat(64),
            priorCycle: 3,
            cycle: 4,
          },
        },
      ],
      batchIncidents,
      course: {
        ...providerCourse,
        probes: [],
        automationDiscoveries: [],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 13,
          failureFingerprint: "SOURCE:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: 4,
      expectedRevision: 9,
      expectedMonitoringRevision: 13,
      capturedRevision: 5,
      capturedMonitoringRevision: 9,
      capturedCycle: 3,
      admissionMode: "INCOMPLETE_PLAYBOOK_RECOVERY" as const,
      expectedSameCycleRecoveryHistoryDigest: history!.historyDigest,
      expectedPlaybookNextStage: "RENDERED_BROWSER_DISCOVERY",
      expectedPlaybookCompletedStageCount: 4,
      currentRuntimeVersion: "release-current",
      expectedKind: "NEEDS_ADAPTER" as const,
      expectedFailureClass: "MISSING_SOURCE" as const,
      expectedLatestProbeAt: null,
      expectedLatestDiscoveryAt: null,
      expectedProviderFamilyKey: "SOURCE_MISSING",
      expectedFailureFingerprint: "SOURCE:MISSING",
      expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
      expectedProviderSnapshotFingerprint:
        buildCourseSupportProviderSnapshotFingerprint(providerCourse),
      expectedAttemptLedgerFingerprint:
        createParkedCourseCampaignAttemptLedgerFingerprint(attemptLedger),
      expectedPlaybookConclusion: "INCOMPLETE",
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: "a".repeat(64),
      now: recoveredAt,
    };
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toMatchObject({ admitted: true, cycle: 4 });
    const update =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(update.data).toMatchObject({
      status: "AUTO_INVESTIGATING",
      nextAttemptAt: recoveredAt,
    });
    for (const preserved of [
      "cycle",
      "attemptLedger",
      "attemptCount",
      "confirmedAt",
      "lastSeenAt",
      "lastAttemptAt",
    ]) {
      expect(update.data).not.toHaveProperty(preserved);
    }
    expect(
      transactionMocks.courseSupportVerificationRequest.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "request-partial",
          workflowRunId: "workflow-partial",
          startedAt: new Date("2026-08-20T12:20:00.000Z"),
          evidence: { equals: { providerExecution: true } },
        }),
      }),
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          audit: expect.objectContaining({
            action: "parked_cohort_incomplete_playbook_recovery",
            admissionMode: "INCOMPLETE_PLAYBOOK_RECOVERY",
            sameCycleRecovery: true,
            oneShot: true,
            sameCycleRecoveryHistoryDigest: history!.historyDigest,
          }),
        }),
      }),
    );

    const changedIncidents = [
      { ...baseIncident, revision: 10 },
      {
        ...baseIncident,
        course: {
          ...baseIncident.course,
          website: "https://changed.example",
        },
      },
      {
        ...baseIncident,
        failureFingerprint: "SOURCE:CHANGED",
      },
      { ...baseIncident, attemptLedger: { version: 1, events: [] } },
      {
        ...baseIncident,
        monitoringEvents: [
          {
            incidentId: "incident-campaign",
            eventType: "REVALIDATION_REQUESTED",
            source: "COURSE_SUPPORT_RESPONDER",
            failureFingerprint: "SOURCE:MISSING",
            occurredAt: recoveredAt,
            audit: {
              action: "parked_cohort_incomplete_playbook_recovery",
              campaignRunId: "campaign-run-1",
              cycle: 4,
            },
          },
          ...baseIncident.monitoringEvents,
        ],
      },
    ];
    transactionMocks.courseSupportIncident.updateMany.mockClear();
    for (const changed of changedIncidents) {
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValueOnce(
        changed,
      );
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
    }

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    batchIncidents[0]!.verificationRequests[0]!.evidence = null;
    const nullEvidenceHistory =
      assessParkedCourseCampaignSameCycleRecoveryHistory({
        courseId: "course-1",
        cycle: 4,
        entries: batchIncidents,
        requireOrchestrationOnly: false,
      });
    expect(nullEvidenceHistory).not.toBeNull();
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    transactionMocks.courseSupportVerificationRequest.updateMany.mockResolvedValueOnce(
      { count: 1 },
    );
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        {
          ...input,
          expectedSameCycleRecoveryHistoryDigest:
            nullEvidenceHistory!.historyDigest,
        },
      ),
    ).resolves.toMatchObject({ admitted: true, cycle: 4 });
    expect(
      transactionMocks.courseSupportVerificationRequest.updateMany,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "request-partial",
          // Prisma returns both database NULL and JSON null as JavaScript
          // null, so the semantic null fence must admit either representation.
          evidence: { equals: Prisma.AnyNull },
        }),
      }),
    );

    transactionMocks.courseSupportIncident.updateMany.mockClear();
    transactionMocks.courseSupportVerificationRequest.updateMany.mockResolvedValueOnce(
      { count: 0 },
    );
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        {
          ...input,
          expectedSameCycleRecoveryHistoryDigest:
            nullEvidenceHistory!.historyDigest,
        },
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    batchIncidents[0]!.verificationRequests[0]!.evidence = {
      providerExecution: true,
    };
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    transactionMocks.courseSupportVerificationRequest.updateMany.mockResolvedValueOnce(
      {
        count: 0,
      },
    );
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    await expectQueuedLocalReaderSuccessRemainsCausallyFresh({
      failureObservedAt: parkedAt,
      successObservedAt,
      consumedAt: successConsumedAt,
      cycle: 4,
      incidentRevision: 10,
      monitoringRevision: 14,
    });
  });

  it("atomically resumes the exact started-request campaign handoff descendant without resetting progress", async () => {
    prismaMocks.$transaction.mockReset();
    const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
    const admittedAt = new Date("2026-08-20T12:05:00.000Z");
    const handoffAt = new Date("2026-08-20T12:15:00.000Z");
    const startedAt = new Date("2026-08-20T12:20:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const latestProbe = {
      id: "probe-descendant-planned",
      courseId: "course-1",
      observedAt: new Date("2026-08-20T12:26:00.000Z"),
    };
    const latestDiscovery = {
      id: "discovery-descendant-planned",
      courseId: "course-1",
      createdAt: new Date("2026-08-20T12:27:00.000Z"),
    };
    const stages = [
      ["OFFICIAL_IDENTITY", "OFFICIAL_IDENTITY"],
      ["TYPED_ADAPTER", "TYPED_PROVIDER_ADAPTER"],
      ["OFFICIAL_HTTP_DISCOVERY", "OFFICIAL_HTTP"],
      ["HTTP_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
      ["RENDERED_BROWSER_DISCOVERY", "RENDERED_BROWSER"],
    ] as const;
    const attemptLedger = {
      version: 1,
      events: stages.map(([stage, readPath], index) => ({
        sequence: index + 1,
        cycle: 5,
        stage,
        transition: "NOT_APPLICABLE",
        readPath,
        evidenceKind: "TOOLING",
        observedAt: new Date(
          admittedAt.getTime() + index * 1_000,
        ).toISOString(),
        failureFingerprint: "METADATA:MISSING",
        runtimeVersion: "release-old",
        skipReason: "NO_PROVIDER_METADATA",
      })),
    };
    const capturedProviderCourse = {
      timeZone: "America/New_York",
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const currentProviderCourse = {
      ...capturedProviderCourse,
      updatedAt: new Date("2026-08-20T12:14:00.000Z"),
      website: "https://official.example",
      providerFamilyKey: "GENERIC_HTTP",
    };
    const capturedProviderSnapshotFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(capturedProviderCourse);
    const currentProviderSnapshotFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(currentProviderCourse);
    const campaignAudit = createParkedCourseCampaignAudit({
      expectedCount: 1,
      capturedAt: new Date("2026-08-20T12:00:00.000Z"),
      members: [
        {
          courseId: "course-1",
          incidentId: "incident-campaign",
          cycle: 3,
          revision: 5,
          monitoringRevision: 9,
          monitoringFailureFingerprint: "SOURCE:MISSING",
          kind: "NEEDS_ADAPTER",
          providerFamilyKey: "SOURCE_MISSING",
          failureClass: "MISSING_SOURCE",
          failureFingerprint: "SOURCE:MISSING",
          providerSnapshotFingerprint: capturedProviderSnapshotFingerprint,
          attemptLedgerFingerprint:
            createParkedCourseCampaignAttemptLedgerFingerprint(null),
          playbookConclusion: "INCOMPLETE",
          latestProbeAt: null,
          latestDiscoveryAt: null,
        },
      ],
    });
    const batchIncidents = Array.from({ length: 20 }, (_, index) => {
      const suffix = String(index + 1).padStart(2, "0");
      const createdAt = new Date(
        new Date("2026-08-20T12:19:00.000Z").getTime() + index,
      );
      const completedAt = new Date(
        new Date("2026-08-20T12:25:00.000Z").getTime() + index,
      );
      return {
        id: `batch-entry-descendant-${suffix}`,
        batchId: `batch-descendant-${suffix}`,
        incidentId: "incident-campaign",
        courseId: "course-1",
        cycle: 5,
        result: "NEEDS_HUMAN",
        preProbeId: null,
        postProbeId: null,
        proofSnapshot: { providerExecution: true },
        verifiedIncidentUpdatedAt: null,
        verifiedAt: null,
        createdAt,
        updatedAt: completedAt,
        batch: {
          id: `batch-descendant-${suffix}`,
          status: "PARTIAL",
          revision: 3,
          ownerAutomationRunId: `owner-descendant-${suffix}`,
          baseSha: "release-old",
          releaseSha: "release-old",
          deployedAt: new Date("2026-08-20T12:17:00.000Z"),
          createdAt,
          updatedAt: completedAt,
          recheckDispatchKey: `dispatch-descendant-${suffix}`,
          recheckDispatchStartedAt: new Date("2026-08-20T12:18:30.000Z"),
          recheckDispatchedAt: new Date("2026-08-20T12:18:45.000Z"),
          completedAt,
          summary: { closeout: { providerExecutionStarted: true } },
          ownerAutomationRun: {
            id: `owner-descendant-${suffix}`,
            promptVersion: COURSE_SUPPORT_RESPONDER_PROMPT_VERSION,
            kind: "COURSE_SUPPORT",
            status: "COMPLETED",
            runtimeVersion: "release-old",
            completedAt,
            outcome: "needs_human",
            notes: `closed descendant ${suffix}`,
          },
        },
        verificationRequests: [
          {
            id: `request-descendant-${suffix}`,
            courseId: "course-1",
            releaseSha: "release-old",
            providerSnapshotFingerprint: currentProviderSnapshotFingerprint,
            providerSnapshotAt: startedAt,
            discoveryAttemptedAt: null,
            discoveryVerifiedAt: null,
            createdAt,
            updatedAt: completedAt,
            status: "SUCCEEDED" as const,
            revision: 3,
            attemptCount: 1,
            workflowRunId: `workflow-descendant-${suffix}`,
            startedAt,
            outcome: "FETCH_FAILED" as const,
            failureClass: "MISSING_METADATA" as const,
            evidence: { providerExecution: true },
            lastError: "metadata remained incomplete",
          },
        ],
      };
    });
    const history = assessParkedCourseCampaignSameCycleRecoveryHistory({
      courseId: "course-1",
      cycle: 5,
      entries: batchIncidents,
      requireOrchestrationOnly: false,
      requireStartedRequest: true,
    });
    expect(history).not.toBeNull();
    const monitoringEvents = [
      {
        id: "endpoint-descendant",
        incidentId: "incident-campaign",
        eventType: "HUMAN_REVIEW_REQUESTED",
        source: "RECOVERY_CRON",
        failureFingerprint: "METADATA:MISSING",
        occurredAt: parkedAt,
        audit: {
          cycle: 5,
          customerState: "NEEDS_HUMAN_REVIEW",
          parkedUntilMaterialChange: true,
          automationStalled: true,
          playbookExhausted: false,
          endpointStalled: true,
        },
      },
      {
        id: "handoff-descendant",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "METADATA:MISSING",
        occurredAt: handoffAt,
        audit: {
          providerFamilyHandoff: true,
          providerFamilyChanged: true,
          providerSnapshotChanged: true,
          priorCycle: 4,
          cycle: 5,
          claimedProviderSnapshotFingerprint:
            capturedProviderSnapshotFingerprint,
          observedProviderSnapshotFingerprint:
            currentProviderSnapshotFingerprint,
          priorProviderFamilyKey: "SOURCE_MISSING",
          providerFamilyKey: "GENERIC_HTTP",
          priorFailureFingerprint: "SOURCE:MISSING",
          failureFingerprint: "METADATA:MISSING",
          customerDataIncluded: false,
        },
      },
      {
        id: "admission-descendant",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "SOURCE:MISSING",
        occurredAt: admittedAt,
        audit: {
          action: "parked_cohort_admission",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          priorCycle: 3,
          cycle: 4,
          preservesPriorAttemptEvents: true,
          customerDataIncluded: false,
        },
      },
    ];
    const baseIncident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 5,
      revision: 12,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "GENERIC_HTTP",
      failureClass: "MISSING_METADATA",
      failureFingerprint: "METADATA:MISSING",
      attemptLedger,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      attemptCount: 7,
      lastAttemptAt: new Date("2026-08-20T12:25:00.000Z"),
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents,
      batchIncidents,
      course: {
        ...currentProviderCourse,
        probes: [latestProbe],
        automationDiscoveries: [latestDiscovery],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 16,
          failureFingerprint: "METADATA:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    const plannerFindMany = vi
      .fn()
      .mockResolvedValueOnce([baseIncident])
      .mockResolvedValueOnce([{ ...baseIncident, batchIncidents }]);
    const plannedMembers = await loadParkedCourseCampaignAdmissionMembers(
      campaignAudit,
      {
        courseSupportIncident: { findMany: plannerFindMany },
      } as never,
      "campaign-run-1",
      "release-current",
    );
    expect(plannedMembers).toEqual([
      expect.objectContaining({
        admissionMode: "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY",
        latestProbeId: latestProbe.id,
        latestDiscoveryId: latestDiscovery.id,
      }),
    ]);
    const planned = plannedMembers[0]!;
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: planned.cycle,
      expectedRevision: planned.revision,
      expectedMonitoringRevision: planned.monitoringRevision,
      capturedRevision: planned.capturedRevision,
      capturedMonitoringRevision: planned.capturedMonitoringRevision,
      capturedCycle: planned.capturedCycle,
      campaignCapturedAt: planned.campaignCapturedAt,
      admissionMode: planned.admissionMode,
      expectedSameCycleRecoveryHistoryDigest:
        planned.sameCycleRecoveryHistoryDigest,
      expectedPlaybookNextStage: planned.playbookNextStage,
      expectedPlaybookCompletedStageCount: planned.playbookCompletedStageCount,
      currentRuntimeVersion: "release-current",
      capturedKind: planned.capturedKind,
      capturedProviderFamilyKey: planned.capturedProviderFamilyKey,
      expectedKind: planned.kind,
      expectedFailureClass: planned.failureClass,
      expectedLatestProbeAt: planned.latestProbeAt,
      expectedLatestDiscoveryAt: planned.latestDiscoveryAt,
      expectedLatestProbeId: planned.latestProbeId,
      expectedLatestDiscoveryId: planned.latestDiscoveryId,
      expectedProviderFamilyKey: planned.providerFamilyKey,
      expectedFailureFingerprint: planned.failureFingerprint,
      expectedMonitoringFailureFingerprint:
        planned.monitoringFailureFingerprint,
      expectedProviderSnapshotFingerprint: planned.providerSnapshotFingerprint,
      expectedAttemptLedgerFingerprint: planned.attemptLedgerFingerprint,
      expectedPlaybookConclusion: planned.playbookConclusion,
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: campaignAudit.membershipDigest,
      now: recoveredAt,
    };
    transactionMocks.automationRun.findUnique.mockResolvedValue({
      promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
      status: "RUNNING",
      completedAt: null,
      audit: campaignAudit,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue(
      batchIncidents,
    );
    transactionMocks.courseProbe.findFirst.mockResolvedValue(latestProbe);
    transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(
      latestDiscovery,
    );

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toMatchObject({ admitted: true, cycle: 5 });
    const update =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(update.data).toMatchObject({
      status: "AUTO_INVESTIGATING",
      nextAttemptAt: recoveredAt,
    });
    for (const preserved of [
      "cycle",
      "attemptLedger",
      "attemptCount",
      "confirmedAt",
      "lastAttemptAt",
    ]) {
      expect(update.data).not.toHaveProperty(preserved);
    }
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          audit: expect.objectContaining({
            action: "parked_cohort_descendant_incomplete_playbook_recovery",
            admissionMode: "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY",
            descendantHandoffCount: 1,
            descendantLineageDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
            preservesAttemptCounts: true,
            preservesImmutableCampaignAudit: true,
            campaign: {
              kind: "PARKED_COHORT",
              runId: "campaign-run-1",
              membershipDigest: campaignAudit.membershipDigest,
              cycle: 5,
            },
          }),
        }),
      }),
    );
    const historyLockQueries = transactionMocks.$queryRaw.mock.calls.filter(
      ([query]) => {
        const sql = (query as { strings?: readonly string[] }).strings?.join(
          "",
        );
        return (
          sql?.includes("FOR UPDATE") &&
          [
            'FROM "CourseSupportBatch"',
            'FROM "AutomationRun"',
            'FROM "CourseSupportBatchIncident"',
            'FROM "CourseSupportVerificationRequest"',
          ].some((table) => sql.includes(table))
        );
      },
    );
    expect(historyLockQueries).toHaveLength(4);
    expect(
      historyLockQueries.map(
        ([query]) => (query as { values?: unknown[] }).values?.length,
      ),
    ).toEqual([20, 20, 20, 20]);
    expect(transactionMocks.automationRun.updateMany).toHaveBeenCalledTimes(1);
    expect(
      transactionMocks.courseSupportBatch.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportBatchIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportVerificationRequest.updateMany,
    ).not.toHaveBeenCalled();

    transactionMocks.courseSupportIncident.updateMany.mockClear();
    transactionMocks.courseMonitoringEvent.create.mockClear();
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      ...baseIncident,
      monitoringEvents: [
        ...monitoringEvents,
        {
          ...monitoringEvents[1],
          occurredAt: new Date("2026-08-20T12:16:00.000Z"),
        },
      ],
    });
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    for (const changedCourseEvidence of [
      {
        ...baseIncident.course,
        probes: [
          latestProbe,
          { ...latestProbe, id: "probe-descendant-same-time-sibling" },
        ],
      },
      {
        ...baseIncident.course,
        automationDiscoveries: [
          latestDiscovery,
          {
            ...latestDiscovery,
            id: "discovery-descendant-same-time-sibling",
          },
        ],
      },
    ]) {
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        ...baseIncident,
        course: changedCourseEvidence,
      });
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
    }

    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    const defaultQueryRaw = transactionMocks.$queryRaw.getMockImplementation()!;
    transactionMocks.$queryRaw.mockImplementation(
      async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        const sql = query.strings?.join("") ?? "";
        if (sql.includes('FROM "CourseProbe"')) {
          return [
            latestProbe,
            { ...latestProbe, id: "probe-descendant-late-sibling" },
          ];
        }
        return defaultQueryRaw(query);
      },
    );
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    transactionMocks.$queryRaw.mockImplementation(
      async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        const sql = query.strings?.join("") ?? "";
        if (sql.includes('FROM "CourseAutomationDiscovery"')) {
          return [
            latestDiscovery,
            {
              ...latestDiscovery,
              id: "discovery-descendant-late-sibling",
            },
          ];
        }
        return defaultQueryRaw(query);
      },
    );
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    for (const arrangeLockedHistoryRace of [
      () =>
        transactionMocks.$queryRaw.mockImplementation(
          async (query: {
            strings?: readonly string[];
            values?: unknown[];
          }) => {
            const sql = query.strings?.join("") ?? "";
            if (sql.includes('FROM "CourseSupportVerificationRequest"')) {
              return [];
            }
            return defaultQueryRaw(query);
          },
        ),
      () =>
        transactionMocks.$queryRaw.mockImplementation(
          async (query: {
            strings?: readonly string[];
            values?: unknown[];
          }) => {
            const sql = query.strings?.join("") ?? "";
            if (sql.includes('FROM "CourseSupportBatchIncident"')) {
              const expectedIds = [...new Set(query.values ?? [])]
                .filter((value): value is string => typeof value === "string")
                .sort((left, right) => left.localeCompare(right));
              return expectedIds.map((id, index) => ({
                id: index === 0 ? "batch-entry-descendant-substituted" : id,
              }));
            }
            return defaultQueryRaw(query);
          },
        ),
    ]) {
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
        baseIncident,
      );
      arrangeLockedHistoryRace();
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
    }
  });

  it("atomically resumes only the exact requestless zero-stage +3 descendant", async () => {
    const capturedAt = new Date("2026-08-20T12:00:00.000Z");
    const admittedAt = new Date("2026-08-20T12:05:00.000Z");
    const firstHandoffAt = new Date("2026-08-20T12:10:00.000Z");
    const finalHandoffAt = new Date("2026-08-20T12:15:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
    const capturedCourse = {
      timeZone: "America/New_York",
      isPublic: true,
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      bookingWindowEvidenceUrl: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const intermediateCourse = {
      ...capturedCourse,
      website: "https://first.example/tee-times",
      providerFamilyKey: "GENERIC_HTTP",
    };
    const currentCourse = {
      ...intermediateCourse,
      updatedAt: new Date("2026-08-20T12:18:00.000Z"),
      website: "https://second.example/tee-times",
    };
    const capturedFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(capturedCourse);
    const intermediateFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(intermediateCourse);
    const currentFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(currentCourse);
    const emptyLedger = { version: 1, events: [] };
    const campaignAudit = createParkedCourseCampaignAudit({
      expectedCount: 1,
      capturedAt,
      members: [
        {
          courseId: "course-1",
          incidentId: "incident-campaign",
          cycle: 3,
          revision: 5,
          monitoringRevision: 9,
          monitoringFailureFingerprint: "SOURCE:MISSING",
          kind: "NEEDS_ADAPTER",
          providerFamilyKey: "SOURCE_MISSING",
          failureClass: "MISSING_SOURCE",
          failureFingerprint: "SOURCE:MISSING",
          providerSnapshotFingerprint: capturedFingerprint,
          attemptLedgerFingerprint:
            createParkedCourseCampaignAttemptLedgerFingerprint(null),
          playbookConclusion: "INCOMPLETE",
          latestProbeAt: null,
          latestDiscoveryAt: null,
        },
      ],
    });
    const courseRef = createHash("sha256")
      .update("course-1")
      .digest("hex")
      .slice(0, 24);
    const noExecution = {
      claimedImplementationPaths: true,
      newReleaseRecorded: false,
      deploymentRecorded: false,
      postProbeRecorded: false,
      providerAttemptRecorded: false,
      playbookAttemptRecorded: false,
      terminalResultRecorded: false,
      providerExecutionStarted: false,
    };
    const searchExecutionFence = persistCourseSupportSearchExecutionFence(
      {
        schemaVersion: 1,
        digest: "1".repeat(64),
        searchStateDigest: "2".repeat(64),
        probeEvidenceRefs: [],
        settled: true,
        reasons: [],
        batchSearchCount: 0,
        teeSearchCount: 0,
        preferenceCount: 0,
        probeCount: 0,
        deletedSearchRefs: [],
        probeEvidenceBySearch: [],
        memberships: [],
        providerExecutionAttemptCourseIds: [],
        providerExecutionAttemptCourseRefs: [],
        searchExecutionMayHaveStartedCourseRefs: [],
      },
      new Date("2026-08-20T12:24:00.000Z"),
    );
    const batchEntry = {
      id: "zero-entry",
      batchId: "zero-batch",
      incidentId: "incident-campaign",
      courseId: "course-1",
      cycle: 6,
      result: "NEEDS_HUMAN",
      preProbeId: null,
      postProbeId: null,
      proofSnapshot: null,
      verifiedIncidentUpdatedAt: null,
      verifiedAt: null,
      createdAt: new Date("2026-08-20T12:20:00.000Z"),
      updatedAt: new Date("2026-08-20T12:25:00.000Z"),
      batch: {
        id: "zero-batch",
        status: "PARTIAL",
        revision: 1,
        ownerAutomationRunId: null,
        baseSha: "release-old",
        releaseSha: null,
        deployedAt: null,
        createdAt: new Date("2026-08-20T12:19:00.000Z"),
        updatedAt: new Date("2026-08-20T12:25:00.000Z"),
        recheckDispatchKey: null,
        recheckDispatchStartedAt: null,
        recheckDispatchedAt: null,
        completedAt: new Date("2026-08-20T12:25:00.000Z"),
        summary: {
          campaign: {
            kind: "PARKED_COHORT",
            attempts: [
              {
                courseRef,
                runId: "campaign-run-1",
                membershipDigest: campaignAudit.membershipDigest,
                cycle: 6,
              },
            ],
          },
          searchExecutionFence,
          closeout: {
            orchestrationOnlyCourseRefs: [courseRef],
            remediationAttempts: [
              {
                courseRef,
                providerSnapshotFingerprint: currentFingerprint,
                failureFingerprint: "SOURCE:MISSING",
                runtimeVersion: "release-old",
                consumed: false,
                countsTowardOperationalNoProgress: false,
                executionEvidence: noExecution,
              },
            ],
          },
        },
        ownerAutomationRun: null,
      },
      verificationRequests: [],
    };
    const monitoringEvents = [
      {
        id: "zero-endpoint",
        incidentId: "incident-campaign",
        eventType: "HUMAN_REVIEW_REQUESTED",
        source: "RECOVERY_CRON",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: parkedAt,
        audit: {
          cycle: 6,
          customerState: "NEEDS_HUMAN_REVIEW",
          parkedUntilMaterialChange: true,
          automationStalled: true,
          playbookExhausted: false,
          endpointStalled: true,
        },
      },
      {
        id: "zero-handoff-2",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: finalHandoffAt,
        audit: {
          providerFamilyHandoff: true,
          priorCycle: 5,
          cycle: 6,
          priorProviderFamilyKey: "GENERIC_HTTP",
          providerFamilyKey: "GENERIC_HTTP",
          priorFailureFingerprint: "HTTP:MISSING",
          failureFingerprint: "SOURCE:MISSING",
          claimedProviderSnapshotFingerprint: intermediateFingerprint,
          observedProviderSnapshotFingerprint: currentFingerprint,
          providerFamilyChanged: false,
          providerSnapshotChanged: true,
          customerDataIncluded: false,
        },
      },
      {
        id: "zero-handoff-1",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "HTTP:MISSING",
        readPath: null,
        occurredAt: firstHandoffAt,
        audit: {
          providerFamilyHandoff: true,
          priorCycle: 4,
          cycle: 5,
          priorProviderFamilyKey: "SOURCE_MISSING",
          providerFamilyKey: "GENERIC_HTTP",
          priorFailureFingerprint: "SOURCE:MISSING",
          failureFingerprint: "HTTP:MISSING",
          claimedProviderSnapshotFingerprint: capturedFingerprint,
          observedProviderSnapshotFingerprint: intermediateFingerprint,
          providerFamilyChanged: true,
          providerSnapshotChanged: true,
          customerDataIncluded: false,
        },
      },
      {
        id: "zero-admission",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: admittedAt,
        audit: {
          action: "parked_cohort_admission",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          priorCycle: 3,
          cycle: 4,
          preservesPriorAttemptEvents: true,
          customerDataIncluded: false,
        },
      },
    ];
    const baseIncident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 6,
      revision: 12,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "GENERIC_HTTP",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger: emptyLedger,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      attemptCount: 7,
      lastAttemptAt: batchEntry.batch.completedAt,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents,
      batchIncidents: [batchEntry],
      course: {
        ...currentCourse,
        probes: [],
        automationDiscoveries: [],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 16,
          failureFingerprint: "SOURCE:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    const assessment =
      assessParkedCourseCampaignDescendantIncompletePlaybookRecovery({
        captured: campaignAudit.members[0]!,
        current: {
          courseId: "course-1",
          incidentId: "incident-campaign",
          cycle: 6,
          revision: 12,
          monitoringRevision: 16,
          monitoringFailureFingerprint: "SOURCE:MISSING",
          kind: "NEEDS_ADAPTER",
          providerFamilyKey: "GENERIC_HTTP",
          failureClass: "MISSING_SOURCE",
          failureFingerprint: "SOURCE:MISSING",
          providerSnapshotFingerprint: currentFingerprint,
          attemptLedgerFingerprint:
            createParkedCourseCampaignAttemptLedgerFingerprint(emptyLedger),
          playbookConclusion: "INCOMPLETE",
          latestProbeAt: null,
          latestDiscoveryAt: null,
          activeRealSearchCount: 0,
          zeroExecutionEvidence: {
            latestProbe: null,
            latestDiscovery: null,
            latestProbeTimestampRowCount: 0,
            latestDiscoveryTimestampRowCount: 0,
            monitoringEvents,
            batchIncidents: [batchEntry],
            playbookAssessment: assessAutomationPlaybook(emptyLedger, 6),
          },
        },
        capturedAt,
        campaignRunId: "campaign-run-1",
        campaignMembershipDigest: campaignAudit.membershipDigest,
      });
    expect(assessment).not.toBeNull();
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: 6,
      expectedRevision: 12,
      expectedMonitoringRevision: 16,
      capturedRevision: 5,
      capturedMonitoringRevision: 9,
      capturedCycle: 3,
      campaignCapturedAt: campaignAudit.capturedAt,
      admissionMode: "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY" as const,
      expectedSameCycleRecoveryHistoryDigest: assessment!.history.historyDigest,
      expectedPlaybookNextStage: "OFFICIAL_IDENTITY",
      expectedPlaybookCompletedStageCount: 0,
      currentRuntimeVersion: "release-current",
      capturedKind: "NEEDS_ADAPTER" as const,
      capturedProviderFamilyKey: "SOURCE_MISSING",
      expectedKind: "NEEDS_ADAPTER" as const,
      expectedFailureClass: "MISSING_SOURCE" as const,
      expectedLatestProbeAt: null,
      expectedLatestDiscoveryAt: null,
      expectedLatestProbeId: null,
      expectedLatestDiscoveryId: null,
      expectedProviderFamilyKey: "GENERIC_HTTP",
      expectedFailureFingerprint: "SOURCE:MISSING",
      expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
      expectedProviderSnapshotFingerprint: currentFingerprint,
      expectedAttemptLedgerFingerprint:
        createParkedCourseCampaignAttemptLedgerFingerprint(emptyLedger),
      expectedPlaybookConclusion: "INCOMPLETE",
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: campaignAudit.membershipDigest,
      now: recoveredAt,
    };
    const defaultQueryRaw = transactionMocks.$queryRaw.getMockImplementation()!;
    const arrangeBase = () => {
      vi.clearAllMocks();
      transactionMocks.$queryRaw.mockImplementation(defaultQueryRaw);
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
        baseIncident,
      );
      transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue([
        batchEntry,
      ]);
      transactionMocks.automationRun.findUnique.mockResolvedValue({
        promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
        status: "RUNNING",
        completedAt: null,
        audit: campaignAudit,
      });
      transactionMocks.automationRun.updateMany.mockResolvedValue({ count: 1 });
      transactionMocks.course.updateMany.mockResolvedValue({ count: 1 });
      transactionMocks.courseSupportBatch.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseSupportBatchIncident.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValue(
        null,
      );
      transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValue(
        null,
      );
      transactionMocks.courseProbe.findFirst.mockResolvedValue(null);
      transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(
        null,
      );
      transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue(null);
      transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseMonitoringStatus.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseMonitoringEvent.create.mockResolvedValue({
        id: "zero-recovery-marker",
      });
    };

    arrangeBase();
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toMatchObject({ admitted: true, cycle: 6 });
    expect(
      transactionMocks.courseSupportVerificationRequest.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          audit: expect.objectContaining({
            admissionMode: "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY",
            descendantHandoffCount: 2,
            batchCount: 1,
            requestCount: 0,
            startedRequestCount: 0,
            playbookCompletedStageCount: 0,
            playbookNextStage: "OFFICIAL_IDENTITY",
            zeroProgressOrchestrationOnly: true,
            releaseEvidenceAbsent: true,
            executionEvidenceAbsent: true,
          }),
        }),
      }),
    );

    for (const arrangeRace of [
      () =>
        transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValueOnce(
          { id: "late-entry" },
        ),
      () =>
        transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValueOnce(
          { id: "late-request" },
        ),
      () => {
        const changed = structuredClone(batchEntry);
        changed.batch.summary.searchExecutionFence.searchExecutionMayHaveStartedCourseRefs =
          [courseRef];
        transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValueOnce(
          [changed],
        );
      },
      () =>
        transactionMocks.courseSupportIncident.findUnique.mockResolvedValueOnce(
          {
            ...baseIncident,
            course: {
              ...baseIncident.course,
              probes: [
                {
                  id: "post-handoff-probe",
                  courseId: "course-1",
                  observedAt: new Date(finalHandoffAt.getTime() + 1),
                },
              ],
            },
          },
        ),
      () =>
        transactionMocks.courseSupportIncident.findUnique.mockResolvedValueOnce(
          {
            ...baseIncident,
            course: {
              ...baseIncident.course,
              automationDiscoveries: [
                {
                  id: "post-handoff-discovery",
                  courseId: "course-1",
                  createdAt: new Date(finalHandoffAt.getTime() + 1),
                },
              ],
            },
          },
        ),
      () => {
        const changed = structuredClone(batchEntry);
        changed.verificationRequests.push({
          id: "late-request-row",
          releaseSha: "release-old",
          status: "STALE",
          revision: 1,
          attemptCount: 0,
          workflowRunId: null,
          startedAt: null,
          outcome: null,
          failureClass: null,
          evidence: null,
          lastError: null,
        });
        transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValueOnce(
          [changed],
        );
      },
    ]) {
      arrangeBase();
      arrangeRace();
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
    }
  });

  it("atomically resumes the exact same-identity +2 depth-4 campaign member and fences every evidence layer", async () => {
    const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
    const admittedAt = new Date("2026-08-20T12:05:00.000Z");
    const materialChangeAt = new Date("2026-08-20T12:10:00.000Z");
    const parkedAt = new Date("2026-08-20T12:45:00.000Z");
    const latestProbe = {
      id: "probe-planned",
      courseId: "course-1",
      observedAt: new Date("2026-08-20T12:41:00.000Z"),
    };
    const latestDiscovery = {
      id: "discovery-planned",
      courseId: "course-1",
      createdAt: new Date("2026-08-20T12:42:00.000Z"),
    };
    const capturedProviderCourse = {
      updatedAt: new Date("2026-08-20T12:09:00.000Z"),
      timeZone: "America/New_York",
      isPublic: true,
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      bookingWindowEvidenceUrl: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const providerCourse = {
      ...capturedProviderCourse,
      website: "https://official.example/tee-times",
    };
    const capturedProviderSnapshotFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(capturedProviderCourse);
    const providerSnapshotFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(providerCourse);
    const courseRef = createHash("sha256")
      .update("course-1")
      .digest("hex")
      .slice(0, 24);
    const attemptLedger = {
      version: 1,
      events: [
        ["OFFICIAL_IDENTITY", "OFFICIAL_IDENTITY"],
        ["TYPED_ADAPTER", "TYPED_PROVIDER_ADAPTER"],
        ["OFFICIAL_HTTP_DISCOVERY", "OFFICIAL_HTTP"],
        ["HTTP_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
      ].map(([stage, readPath], index) => ({
        sequence: index + 1,
        cycle: 5,
        stage,
        transition: "NOT_APPLICABLE",
        readPath,
        evidenceKind: "TOOLING",
        observedAt: new Date(
          materialChangeAt.getTime() + index * 1_000,
        ).toISOString(),
        failureFingerprint: "SOURCE:MISSING",
        runtimeVersion: "release-old",
        skipReason: "NO_PROVIDER_METADATA",
      })),
    };
    const campaignAudit = createParkedCourseCampaignAudit({
      expectedCount: 1,
      capturedAt: new Date("2026-08-20T12:00:00.000Z"),
      members: [
        {
          courseId: "course-1",
          incidentId: "incident-campaign",
          cycle: 3,
          revision: 5,
          monitoringRevision: 9,
          monitoringFailureFingerprint: "SOURCE:LEGACY",
          kind: "NEEDS_ADAPTER",
          providerFamilyKey: "SOURCE_MISSING",
          failureClass: "MISSING_SOURCE",
          failureFingerprint: "SOURCE:MISSING",
          providerSnapshotFingerprint: capturedProviderSnapshotFingerprint,
          attemptLedgerFingerprint:
            createParkedCourseCampaignAttemptLedgerFingerprint(null),
          playbookConclusion: "INCOMPLETE",
          latestProbeAt: null,
          latestDiscoveryAt: null,
        },
      ],
    });
    const makeEntry = (ordinal: number) => {
      const createdAt = new Date(
        `2026-08-20T12:${String(ordinal * 10 + 1).padStart(2, "0")}:00.000Z`,
      );
      const completedAt = new Date(
        `2026-08-20T12:${String(ordinal * 10 + 9).padStart(2, "0")}:00.000Z`,
      );
      return {
        id: `batch-entry-${ordinal}`,
        batchId: `batch-${ordinal}`,
        incidentId: "incident-campaign",
        courseId: "course-1",
        cycle: 5,
        result: ordinal === 3 ? "NEEDS_HUMAN" : "RETRY_SCHEDULED",
        preProbeId: null,
        postProbeId: null,
        proofSnapshot: { ordinal, providerExecution: true },
        verifiedIncidentUpdatedAt: null,
        verifiedAt: null,
        createdAt,
        updatedAt: completedAt,
        batch: {
          id: `batch-${ordinal}`,
          status: ordinal === 3 ? "PARTIAL" : "RETRYABLE_FAILED",
          revision: ordinal,
          ownerAutomationRunId: `owner-${ordinal}`,
          baseSha: "release-old",
          releaseSha: "release-old",
          deployedAt: new Date("2026-08-20T12:09:00.000Z"),
          createdAt: new Date(createdAt.getTime() - 30_000),
          updatedAt: completedAt,
          recheckDispatchKey: `dispatch-${ordinal}`,
          recheckDispatchStartedAt: createdAt,
          recheckDispatchedAt: createdAt,
          completedAt,
          summary: {
            remediation: {
              attempts: [{ courseRef, providerSnapshotFingerprint }],
            },
            closeout: {
              ordinal,
              remediationAttempts: [
                {
                  courseRef,
                  providerSnapshotFingerprint,
                  observedProviderSnapshotFingerprint:
                    providerSnapshotFingerprint,
                  failureFingerprint: "SOURCE:MISSING",
                  observedFailureFingerprint: "SOURCE:MISSING",
                  runtimeVersion: "release-old",
                  providerSnapshotChanged: false,
                },
              ],
            },
          },
          ownerAutomationRun: {
            id: `owner-${ordinal}`,
            promptVersion: COURSE_SUPPORT_RESPONDER_PROMPT_VERSION,
            kind: "COURSE_SUPPORT",
            status: "COMPLETED",
            runtimeVersion: "release-old",
            completedAt,
            outcome: "needs_human",
            notes: `closed ordinal ${ordinal}`,
          },
        },
        verificationRequests: [
          {
            id: `request-${ordinal}`,
            courseId: "course-1",
            releaseSha: "release-old",
            providerSnapshotFingerprint,
            providerSnapshotAt: new Date(createdAt.getTime() + 20_000),
            discoveryAttemptedAt: new Date(createdAt.getTime() + 10_000),
            discoveryVerifiedAt: new Date(createdAt.getTime() + 30_000),
            createdAt: materialChangeAt,
            updatedAt: completedAt,
            status: "SUCCEEDED" as const,
            revision: ordinal + 1,
            attemptCount: 1,
            workflowRunId: `workflow-${ordinal}`,
            startedAt: createdAt,
            outcome: "FETCH_FAILED" as const,
            failureClass: "MISSING_SOURCE" as const,
            evidence: { ordinal, providerExecution: true },
            lastError: "source remained unavailable",
          },
        ],
      };
    };
    const batchIncidents = [makeEntry(1), makeEntry(2), makeEntry(3)];
    const history = assessParkedCourseCampaignSameCycleRecoveryHistory({
      courseId: "course-1",
      cycle: 5,
      entries: batchIncidents,
      requireOrchestrationOnly: false,
      requireStartedRequest: true,
    });
    expect(history).not.toBeNull();
    const monitoringEvents = [
      {
        id: "endpoint-material-change",
        incidentId: "incident-campaign",
        eventType: "HUMAN_REVIEW_REQUESTED",
        source: "RECOVERY_CRON",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: parkedAt,
        audit: {
          cycle: 5,
          customerState: "NEEDS_HUMAN_REVIEW",
          parkedUntilMaterialChange: true,
          automationStalled: true,
          playbookExhausted: false,
          endpointStalled: true,
        },
      },
      {
        id: "operator-material-change",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "OPERATOR_CLI",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: materialChangeAt,
        audit: {
          reason: "AUTOMATION_STALLED_PROVIDER_EVIDENCE_CHANGED",
          priorCycle: 4,
          cycle: 5,
          priorProviderFamilyKey: "SOURCE_MISSING",
          providerFamilyKey: "SOURCE_MISSING",
          providerFamilyChanged: false,
          changedFields: ["website"],
          evidenceFingerprint: providerSnapshotFingerprint,
          preservesPriorAttemptEvents: true,
          customerDataIncluded: false,
        },
      },
      {
        id: "campaign-admission-material-change",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: admittedAt,
        audit: {
          action: "parked_cohort_admission",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          priorCycle: 3,
          cycle: 4,
          preservesPriorAttemptEvents: true,
          customerDataIncluded: false,
        },
      },
    ];
    const baseIncident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 5,
      revision: 12,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      attemptCount: 8,
      lastAttemptAt: new Date("2026-08-20T12:40:00.000Z"),
      confirmedAt: admittedAt,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents,
      batchIncidents,
      course: {
        ...providerCourse,
        probes: [latestProbe],
        automationDiscoveries: [latestDiscovery],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 16,
          failureFingerprint: "SOURCE:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    const campaignRun = {
      promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
      status: "RUNNING",
      completedAt: null,
      audit: campaignAudit,
    };
    const recoveryAssessment =
      assessParkedCourseCampaignSameIdentityMaterialChangeIncompletePlaybookRecovery(
        {
          captured: campaignAudit.members[0]!,
          current: {
            courseId: "course-1",
            incidentId: "incident-campaign",
            cycle: 5,
            revision: 12,
            monitoringRevision: 16,
            monitoringFailureFingerprint: "SOURCE:MISSING",
            kind: "NEEDS_ADAPTER",
            providerFamilyKey: "SOURCE_MISSING",
            failureClass: "MISSING_SOURCE",
            failureFingerprint: "SOURCE:MISSING",
            providerSnapshotFingerprint,
            attemptLedgerFingerprint:
              createParkedCourseCampaignAttemptLedgerFingerprint(attemptLedger),
            playbookConclusion: "INCOMPLETE",
            latestProbeAt: latestProbe.observedAt.toISOString(),
            latestDiscoveryAt: latestDiscovery.createdAt.toISOString(),
            activeRealSearchCount: 0,
            zeroExecutionEvidence: {
              latestProbe,
              latestDiscovery,
              latestProbeTimestampRowCount: 1,
              latestDiscoveryTimestampRowCount: 1,
              monitoringEvents,
              batchIncidents,
              playbookAssessment: assessAutomationPlaybook(attemptLedger, 5),
            },
          },
          capturedAt: new Date(campaignAudit.capturedAt),
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
        },
      );
    expect(recoveryAssessment).not.toBeNull();
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: 5,
      expectedRevision: 12,
      expectedMonitoringRevision: 16,
      capturedRevision: 5,
      capturedMonitoringRevision: 9,
      capturedCycle: 3,
      campaignCapturedAt: campaignAudit.capturedAt,
      admissionMode:
        "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY" as const,
      expectedSameCycleRecoveryHistoryDigest:
        recoveryAssessment!.history.historyDigest,
      expectedPlaybookNextStage: "RENDERED_BROWSER_DISCOVERY",
      expectedPlaybookCompletedStageCount: 4,
      currentRuntimeVersion: "release-current",
      capturedKind: "NEEDS_ADAPTER" as const,
      capturedProviderFamilyKey: "SOURCE_MISSING",
      expectedKind: "NEEDS_ADAPTER" as const,
      expectedFailureClass: "MISSING_SOURCE" as const,
      expectedLatestProbeAt: latestProbe.observedAt.toISOString(),
      expectedLatestDiscoveryAt: latestDiscovery.createdAt.toISOString(),
      expectedLatestProbeId: latestProbe.id,
      expectedLatestDiscoveryId: latestDiscovery.id,
      expectedProviderFamilyKey: "SOURCE_MISSING",
      expectedFailureFingerprint: "SOURCE:MISSING",
      expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
      expectedProviderSnapshotFingerprint: providerSnapshotFingerprint,
      expectedAttemptLedgerFingerprint:
        createParkedCourseCampaignAttemptLedgerFingerprint(attemptLedger),
      expectedPlaybookConclusion: "INCOMPLETE",
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: campaignAudit.membershipDigest,
      now: recoveredAt,
    };
    const defaultQueryRaw = transactionMocks.$queryRaw.getMockImplementation()!;
    const failLockedTable = (table: string) =>
      transactionMocks.$queryRaw.mockImplementation(
        async (query: { strings?: readonly string[]; values?: unknown[] }) => {
          const sql = query.strings?.join("") ?? "";
          if (sql.includes(table)) return [];
          return defaultQueryRaw(query);
        },
      );
    const arrangeBase = () => {
      vi.clearAllMocks();
      transactionMocks.$queryRaw.mockImplementation(defaultQueryRaw);
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
        baseIncident,
      );
      transactionMocks.automationRun.findUnique.mockResolvedValue(campaignRun);
      transactionMocks.automationRun.updateMany.mockResolvedValue({ count: 1 });
      transactionMocks.course.updateMany.mockResolvedValue({ count: 1 });
      transactionMocks.courseSupportBatch.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue(
        batchIncidents,
      );
      transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValue(
        null,
      );
      transactionMocks.courseSupportBatchIncident.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseSupportVerificationRequest.updateMany.mockResolvedValue(
        { count: 1 },
      );
      transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValue(
        null,
      );
      transactionMocks.courseProbe.findFirst.mockResolvedValue(latestProbe);
      transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(
        latestDiscovery,
      );
      transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue(null);
      transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseMonitoringStatus.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseMonitoringEvent.create.mockResolvedValue({
        id: "recovery-marker",
      });
    };

    arrangeBase();
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toMatchObject({ admitted: true, cycle: 5 });
    const incidentUpdate =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(incidentUpdate.data).toMatchObject({
      status: "AUTO_INVESTIGATING",
      nextAttemptAt: recoveredAt,
    });
    expect(incidentUpdate.data.escalationDeadlineAt.getTime()).toBeGreaterThan(
      recoveredAt.getTime(),
    );
    for (const preserved of [
      "cycle",
      "attemptLedger",
      "attemptCount",
      "confirmedAt",
      "lastAttemptAt",
    ]) {
      expect(incidentUpdate.data).not.toHaveProperty(preserved);
    }
    expect(transactionMocks.automationRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "campaign-run-1",
          audit: { equals: campaignAudit },
        }),
      }),
    );
    expect(transactionMocks.course.updateMany).toHaveBeenCalledWith({
      where: {
        id: "course-1",
        updatedAt: providerCourse.updatedAt,
      },
      data: { updatedAt: providerCourse.updatedAt },
    });
    expect(transactionMocks.courseProbe.findFirst).toHaveBeenCalledWith({
      where: { courseId: "course-1", teeSearch: { mode: "OUTDOOR" } },
      orderBy: [{ observedAt: "desc" }, { id: "desc" }],
      select: { id: true, courseId: true, observedAt: true },
    });
    expect(
      transactionMocks.courseAutomationDiscovery.findFirst,
    ).toHaveBeenCalledWith({
      where: { courseId: "course-1" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, courseId: true, createdAt: true },
    });
    const evidenceLockQueries = transactionMocks.$queryRaw.mock.calls
      .map(
        ([query]) => query as { strings: readonly string[]; values: unknown[] },
      )
      .filter((query) => {
        const sql = query.strings.join("");
        return (
          sql.includes('FROM "CourseProbe"') ||
          sql.includes('FROM "CourseAutomationDiscovery"')
        );
      });
    expect(evidenceLockQueries).toHaveLength(2);
    expect(evidenceLockQueries[0]!.strings.join("")).toContain(
      'FROM "CourseProbe"',
    );
    expect(evidenceLockQueries[0]!.strings.join("")).toContain("FOR UPDATE");
    expect(evidenceLockQueries[0]!.values).toEqual([
      latestProbe.id,
      latestProbe.courseId,
      latestProbe.observedAt,
    ]);
    expect(evidenceLockQueries[1]!.strings.join("")).toContain(
      'FROM "CourseAutomationDiscovery"',
    );
    expect(evidenceLockQueries[1]!.strings.join("")).toContain("FOR UPDATE");
    expect(evidenceLockQueries[1]!.values).toEqual([
      latestDiscovery.id,
      latestDiscovery.courseId,
      latestDiscovery.createdAt,
    ]);
    const historyLockQueries = transactionMocks.$queryRaw.mock.calls
      .map(
        ([query]) => query as { strings: readonly string[]; values: unknown[] },
      )
      .filter((query) => {
        const sql = query.strings.join("");
        return [
          'FROM "CourseSupportBatch"',
          'FROM "AutomationRun"',
          'FROM "CourseSupportBatchIncident"',
          'FROM "CourseSupportVerificationRequest"',
        ].some((table) => sql.includes(table));
      });
    expect(historyLockQueries).toHaveLength(4);
    expect(historyLockQueries.map((query) => query.values.length)).toEqual([
      3, 3, 3, 3,
    ]);
    expect(
      transactionMocks.courseSupportBatch.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportBatchIncident.findMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { incidentId: "incident-campaign", cycle: 5 },
        take: 21,
      }),
    );
    expect(
      transactionMocks.courseSupportBatchIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportVerificationRequest.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          idempotencyKey: expect.stringContaining(
            "parked-cohort-same-identity-material-change-incomplete-playbook-recovery",
          ),
          audit: expect.objectContaining({
            admissionMode:
              "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY",
            materialChangeLineageDigest:
              expect.stringMatching(/^[a-f0-9]{64}$/u),
            sameCycleRecoveryHistoryDigest:
              recoveryAssessment!.history.historyDigest,
            batchCount: 3,
            startedRequestCount: 3,
            playbookCompletedStageCount: 4,
            playbookNextStage: "RENDERED_BROWSER_DISCOVERY",
            supersededEndpointId: "endpoint-material-change",
            supersededEndpointAt: parkedAt.toISOString(),
            sameCycleRecovery: true,
            oneShot: true,
            preservesAttemptLedger: true,
            preservesAttemptCounts: true,
            preservesAttemptTimestamps: true,
            preservesOperatorEvidence: true,
            preservesImmutableCampaignAudit: true,
            customerDataIncluded: false,
            campaign: {
              kind: "PARKED_COHORT",
              runId: "campaign-run-1",
              membershipDigest: campaignAudit.membershipDigest,
              cycle: 5,
            },
          }),
        }),
      }),
    );

    const raceControls = [
      () =>
        transactionMocks.automationRun.updateMany.mockResolvedValueOnce({
          count: 0,
        }),
      () => failLockedTable('FROM "AutomationRun"'),
      () =>
        transactionMocks.course.updateMany.mockResolvedValueOnce({ count: 0 }),
      () => failLockedTable('FROM "CourseSupportBatch"'),
      () => failLockedTable('FROM "CourseSupportBatchIncident"'),
      () => failLockedTable('FROM "CourseSupportVerificationRequest"'),
      () => {
        const timestampDrift = batchIncidents.map((entry, index) =>
          index === 0
            ? {
                ...entry,
                verificationRequests: [
                  {
                    ...entry.verificationRequests[0]!,
                    discoveryVerifiedAt: new Date(
                      entry.verificationRequests[0]!.discoveryVerifiedAt!.getTime() +
                        1,
                    ),
                  },
                ],
              }
            : entry,
        );
        transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValueOnce(
          timestampDrift,
        );
      },
      () =>
        transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValueOnce(
          { id: "late-current-cycle-entry" },
        ),
      () =>
        transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValueOnce(
          { id: "late-current-cycle-request" },
        ),
      () =>
        transactionMocks.courseProbe.findFirst.mockResolvedValueOnce({
          ...latestProbe,
          id: "probe-appended-at-same-timestamp",
        }),
      () =>
        transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValueOnce(
          {
            ...latestDiscovery,
            id: "discovery-appended-at-same-timestamp",
          },
        ),
      () => failLockedTable('FROM "CourseProbe"'),
      () => failLockedTable('FROM "CourseAutomationDiscovery"'),
      () =>
        transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValueOnce({
          id: "late-recovery-marker",
        }),
    ];
    for (const [raceIndex, arrangeRace] of raceControls.entries()) {
      arrangeBase();
      arrangeRace();
      const raceResult =
        await reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        );
      expect(raceResult, `race control ${raceIndex}`).toEqual({
        admitted: false,
      });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
    }

    const committedSameTimestampIdentityChanges = [
      {
        ...baseIncident,
        course: {
          ...baseIncident.course,
          probes: [{ ...latestProbe, id: "probe-committed-at-same-timestamp" }],
        },
      },
      {
        ...baseIncident,
        course: {
          ...baseIncident.course,
          automationDiscoveries: [
            {
              ...latestDiscovery,
              id: "discovery-committed-at-same-timestamp",
            },
          ],
        },
      },
    ];
    for (const changedIncident of committedSameTimestampIdentityChanges) {
      arrangeBase();
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
        changedIncident,
      );
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
    }

    arrangeBase();
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      ...baseIncident,
      activeBatchId: "active-batch",
    });
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
  });

  it("keeps t1 success authoritative when a t0 provider failure is consumed at t2", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const failureObservedAt = new Date("2026-07-27T15:40:00.000Z");
    const successObservedAt = new Date("2026-07-27T15:41:00.000Z");
    const failureConsumedAt = new Date("2026-07-27T15:42:00.000Z");
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      lastSuccessfulAt: successObservedAt,
      lastFailureAt: null,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-restored",
      cycle: 3,
      status: "RESOLVED",
      resolution: "MONITORING_RESTORED",
      failureFingerprint: "prior-fingerprint",
      humanReviewReason: null,
      escalatedAt: null,
      escalationDeadlineAt: null,
      activeBatchId: null,
      nextAttemptAt: null,
      revision: 6,
      activeRealSearchCount: 1,
      lastSeenAt: successObservedAt,
    });

    const result = await recordCourseMonitoringFailure({
      courseId: "course-1",
      outcome: "FETCH_FAILED",
      failureFingerprint: "older-provider-failure",
      readPath: "TYPED_PROVIDER_ADAPTER",
      activeRealSearchCount: 1,
      providerObservedAt: failureObservedAt,
      failureObservedAt: failureObservedAt,
      now: failureConsumedAt,
    });

    expect(result).toMatchObject({
      sourceEvidenceAccepted: false,
      confirmed: false,
      status: {
        state: "HEALTHY",
        lastSuccessfulAt: successObservedAt,
      },
    });
    expect(
      transactionMocks.courseMonitoringStatus.update,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "AUTOMATION_ATTEMPTED",
        occurredAt: failureConsumedAt,
        audit: expect.objectContaining({
          ignoredForMonitoringState: true,
          failureObservedAt: failureObservedAt.toISOString(),
          providerObservedAt: failureObservedAt.toISOString(),
          consumedAt: failureConsumedAt.toISOString(),
          newerMonitoringFenceAt: successObservedAt.toISOString(),
          customerDataIncluded: false,
        }),
      }),
    });
  });

  it("keeps S2 authoritative when delayed S0 and F1 observations arrive later", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const olderSuccessAt = new Date("2026-07-27T15:40:00.000Z");
    const interveningFailureAt = new Date("2026-07-27T15:41:00.000Z");
    const newerSuccessAt = new Date("2026-07-27T15:42:00.000Z");
    const consumedAt = new Date("2026-07-27T15:45:00.000Z");
    const current = {
      courseId: "course-1",
      state: "HEALTHY",
      lastSuccessfulAt: newerSuccessAt,
      lastFailureAt: null,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    };
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue(current);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(null);

    await expect(
      recordCourseMonitoringSuccess({
        courseId: "course-1",
        outcome: "NO_MATCH",
        providerObservedAt: olderSuccessAt,
        now: consumedAt,
      }),
    ).resolves.toMatchObject({
      ...current,
      sourceEvidenceAccepted: false,
    });

    await expect(
      recordCourseMonitoringFailure({
        courseId: "course-1",
        outcome: "FETCH_FAILED",
        failureFingerprint: "intervening-failure",
        readPath: "TYPED_PROVIDER_ADAPTER",
        activeRealSearchCount: 1,
        failureObservedAt: interveningFailureAt,
        now: consumedAt,
      }),
    ).resolves.toMatchObject({
      status: current,
      sourceEvidenceAccepted: false,
    });

    expect(
      transactionMocks.courseMonitoringStatus.update,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledTimes(
      2,
    );
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        eventType: "CHECK_SUCCEEDED",
        occurredAt: olderSuccessAt,
        audit: expect.objectContaining({
          ignoredForRecovery: true,
          providerObservedAt: olderSuccessAt.toISOString(),
          recoveryFenceAt: newerSuccessAt.toISOString(),
        }),
      }),
    });
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        eventType: "AUTOMATION_ATTEMPTED",
        occurredAt: consumedAt,
        failureFingerprint: "INTERVENING-FAILURE",
        audit: expect.objectContaining({
          ignoredForMonitoringState: true,
          failureObservedAt: interveningFailureAt.toISOString(),
          consumedAt: consumedAt.toISOString(),
          newerMonitoringFenceAt: newerSuccessAt.toISOString(),
        }),
      }),
    });
  });

  it("accepts a causally newer failure and persists its generic source time", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const priorFailureAt = new Date("2026-07-27T15:40:00.000Z");
    const newerFailureAt = new Date("2026-07-27T15:41:00.000Z");
    const consumedAt = new Date("2026-07-27T15:45:00.000Z");
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "DEGRADED_RETRYING",
      lastSuccessfulAt: null,
      lastFailureAt: priorFailureAt,
      consecutiveFailures: 1,
      failureFingerprint: "prior-failure",
      firstDegradedAt: priorFailureAt,
      nextAutomaticAttemptAt: new Date("2026-07-27T15:43:00.000Z"),
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
      courseId: "course-1",
      state: "DEGRADED_RETRYING",
      lastSuccessfulAt: null,
      lastFailureAt: newerFailureAt,
      consecutiveFailures: 1,
      failureFingerprint: "NEWER-FAILURE",
      firstDegradedAt: newerFailureAt,
      nextAutomaticAttemptAt: new Date("2026-07-27T15:50:00.000Z"),
      revalidationRequestedAt: null,
      revision: 9,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(null);
    await expect(
      recordCourseMonitoringFailure({
        courseId: "course-1",
        outcome: "FETCH_FAILED",
        failureFingerprint: "NEWER-FAILURE",
        readPath: "LOCAL_BROWSER_READER",
        activeRealSearchCount: 1,
        failureObservedAt: newerFailureAt,
        now: consumedAt,
      }),
    ).resolves.toMatchObject({
      sourceEvidenceAccepted: true,
      status: {
        lastFailureAt: newerFailureAt,
        failureFingerprint: "NEWER-FAILURE",
      },
    });

    expect(transactionMocks.courseMonitoringStatus.update).toHaveBeenCalledWith(
      {
        where: { courseId: "course-1", revision: 8 },
        data: expect.objectContaining({
          lastFailureAt: newerFailureAt,
          failureFingerprint: "NEWER-FAILURE",
          firstDegradedAt: newerFailureAt,
        }),
      },
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "CHECK_FAILED",
        occurredAt: newerFailureAt,
      }),
    });
  });

  it("retains an older same-kind failure only as audit evidence", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const olderFailureAt = new Date("2026-07-27T15:40:00.000Z");
    const newerFailureAt = new Date("2026-07-27T15:42:00.000Z");
    const consumedAt = new Date("2026-07-27T15:45:00.000Z");
    const current = {
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      lastSuccessfulAt: null,
      lastFailureAt: newerFailureAt,
      consecutiveFailures: 3,
      failureFingerprint: "newer-failure",
      firstDegradedAt: new Date("2026-07-27T15:39:00.000Z"),
      nextAutomaticAttemptAt: new Date("2026-07-27T15:46:00.000Z"),
      revalidationRequestedAt: null,
      revision: 8,
    };
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue(current);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(null);

    await expect(
      recordCourseMonitoringFailure({
        courseId: "course-1",
        outcome: "FETCH_FAILED",
        failureFingerprint: "OLDER-FAILURE",
        readPath: "LOCAL_BROWSER_READER",
        activeRealSearchCount: 1,
        failureObservedAt: olderFailureAt,
        now: consumedAt,
      }),
    ).resolves.toMatchObject({
      status: current,
      sourceEvidenceAccepted: false,
    });

    expect(
      transactionMocks.courseMonitoringStatus.update,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "AUTOMATION_ATTEMPTED",
        occurredAt: consumedAt,
        failureFingerprint: "OLDER-FAILURE",
        audit: expect.objectContaining({
          ignoredForMonitoringState: true,
          failureObservedAt: olderFailureAt.toISOString(),
          newerMonitoringFenceAt: newerFailureAt.toISOString(),
        }),
      }),
    });
  });

  it("retains an equal-source failure replay only as audit evidence", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const failureObservedAt = new Date("2026-07-27T15:42:00.000Z");
    const consumedAt = new Date("2026-07-27T15:45:00.000Z");
    const current = {
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      lastSuccessfulAt: null,
      lastFailureAt: failureObservedAt,
      consecutiveFailures: 3,
      failureFingerprint: "ORIGINAL-FAILURE",
      firstDegradedAt: new Date("2026-07-27T15:39:00.000Z"),
      nextAutomaticAttemptAt: new Date("2026-07-27T15:46:00.000Z"),
      revalidationRequestedAt: null,
      revision: 8,
    };
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue(current);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(null);

    await expect(
      recordCourseMonitoringFailure({
        courseId: "course-1",
        outcome: "FETCH_FAILED",
        failureFingerprint: "replayed-failure",
        readPath: "LOCAL_BROWSER_READER",
        activeRealSearchCount: 1,
        failureObservedAt,
        now: consumedAt,
      }),
    ).resolves.toMatchObject({
      status: current,
      sourceEvidenceAccepted: false,
    });

    expect(
      transactionMocks.courseMonitoringStatus.update,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "AUTOMATION_ATTEMPTED",
        occurredAt: consumedAt,
        failureFingerprint: "REPLAYED-FAILURE",
        audit: expect.objectContaining({
          ignoredForMonitoringState: true,
          failureObservedAt: failureObservedAt.toISOString(),
          newerMonitoringFenceAt: failureObservedAt.toISOString(),
        }),
      }),
    });
  });

  it("keeps a parked human-review failure fence at t0 so a waiting t1 success can recover after t2 consumption", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const failureObservedAt = new Date("2026-07-27T15:40:00.000Z");
    const successObservedAt = new Date("2026-07-27T15:41:00.000Z");
    const failureConsumedAt = new Date("2026-07-27T15:42:00.000Z");
    const successConsumedAt = new Date("2026-07-27T15:42:01.000Z");
    const failureFingerprint = "parked-provider-failure";
    const parkedStatus = {
      courseId: "course-1",
      state: "ENGINEERING_VERIFICATION_NEEDED",
      lastSuccessfulAt: null,
      lastFailureAt: new Date("2026-07-27T15:30:00.000Z"),
      consecutiveFailures: 2,
      failureFingerprint,
      firstDegradedAt: new Date("2026-07-27T15:30:00.000Z"),
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      stateChangedAt: new Date("2026-07-27T15:35:00.000Z"),
      revision: 8,
    };
    const parkedIncident = {
      id: "incident-parked",
      cycle: 3,
      status: "NEEDS_HUMAN",
      resolution: null,
      failureFingerprint,
      humanReviewReason: null,
      escalatedAt: failureObservedAt,
      escalationDeadlineAt: failureObservedAt,
      confirmedAt: failureObservedAt,
      activeBatchId: null,
      nextAttemptAt: null,
      revision: 6,
      activeRealSearchCount: 1,
      lastSeenAt: failureObservedAt,
    };
    transactionMocks.courseMonitoringStatus.upsert
      .mockResolvedValueOnce(parkedStatus)
      .mockResolvedValueOnce({
        ...parkedStatus,
        lastFailureAt: failureObservedAt,
        consecutiveFailures: 3,
        revision: 9,
      });
    transactionMocks.courseSupportIncident.findUnique
      .mockResolvedValueOnce(parkedIncident)
      .mockResolvedValueOnce({ ...parkedIncident, revision: 7 });
    transactionMocks.courseMonitoringStatus.update
      .mockResolvedValueOnce({
        ...parkedStatus,
        lastFailureAt: failureObservedAt,
        consecutiveFailures: 3,
        revision: 9,
      })
      .mockResolvedValueOnce({
        ...parkedStatus,
        state: "HEALTHY",
        lastSuccessfulAt: successObservedAt,
        lastFailureAt: failureObservedAt,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        revision: 10,
      });

    const failure = await recordCourseMonitoringFailure({
      courseId: "course-1",
      outcome: "FETCH_FAILED",
      failureFingerprint,
      readPath: "TYPED_PROVIDER_ADAPTER",
      activeRealSearchCount: 1,
      providerObservedAt: failureObservedAt,
      failureObservedAt: failureObservedAt,
      now: failureConsumedAt,
    });

    expect(failure.sourceEvidenceAccepted).toBe(true);
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: "incident-parked",
        revision: 6,
        status: "NEEDS_HUMAN",
      },
      data: {
        nextAttemptAt: new Date("2026-07-27T21:42:00.000Z"),
        lastSeenAt: failureObservedAt,
        revision: { increment: 1 },
      },
    });

    transactionMocks.courseSupportIncident.updateMany.mockClear();
    const success = await recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "NO_MATCH",
      providerObservedAt: successObservedAt,
      now: successConsumedAt,
    });

    expect(success).toMatchObject({
      sourceEvidenceAccepted: true,
      state: "HEALTHY",
      lastSuccessfulAt: successObservedAt,
    });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "RESOLVED",
          resolution: "MONITORING_RESTORED",
          lastSeenAt: successObservedAt,
        }),
      }),
    );
  });

  it("atomically resumes first-cycle failure refinement without resetting or overstating execution", async () => {
    const campaignCapturedAt = new Date("2026-08-20T12:00:00.000Z");
    const admittedAt = new Date("2026-08-20T12:05:00.000Z");
    const refinementAt = new Date("2026-08-20T12:10:00.000Z");
    const batchCreatedAt = new Date("2026-08-20T12:12:00.000Z");
    const entryCreatedAt = new Date("2026-08-20T12:13:00.000Z");
    const requestStartedAt = new Date("2026-08-20T12:14:00.000Z");
    const completedAt = new Date("2026-08-20T12:20:00.000Z");
    const summaryBatchCreatedAt = new Date("2026-08-20T12:21:00.000Z");
    const summaryEntryCreatedAt = new Date("2026-08-20T12:22:00.000Z");
    const summaryCompletedAt = new Date("2026-08-20T12:25:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
    const runtimeVersion = "f".repeat(40);
    const providerCourse = {
      updatedAt: new Date("2026-08-20T12:11:00.000Z"),
      timeZone: "America/New_York",
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const providerSnapshotFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(providerCourse);
    const campaignAudit = createParkedCourseCampaignAudit({
      expectedCount: 1,
      capturedAt: campaignCapturedAt,
      members: [
        {
          courseId: "course-1",
          incidentId: "incident-campaign",
          cycle: 3,
          revision: 5,
          monitoringRevision: 9,
          monitoringFailureFingerprint: "SOURCE:MISSING",
          kind: "NEEDS_ADAPTER",
          providerFamilyKey: "SOURCE_MISSING",
          failureClass: "MISSING_SOURCE",
          failureFingerprint: "SOURCE:MISSING",
          providerSnapshotFingerprint,
          attemptLedgerFingerprint:
            createParkedCourseCampaignAttemptLedgerFingerprint(null),
          playbookConclusion: "INCOMPLETE",
          latestProbeAt: null,
          latestDiscoveryAt: null,
        },
      ],
    });
    const stages = [
      ["OFFICIAL_IDENTITY", "OFFICIAL_IDENTITY"],
      ["TYPED_ADAPTER", "TYPED_PROVIDER_ADAPTER"],
      ["OFFICIAL_HTTP_DISCOVERY", "OFFICIAL_HTTP"],
      ["HTTP_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
      ["RENDERED_BROWSER_DISCOVERY", "RENDERED_BROWSER"],
    ] as const;
    const attemptLedger = {
      version: 1,
      events: stages.map(([stage, readPath], index) => ({
        sequence: index + 1,
        cycle: 4,
        stage,
        transition: "NOT_APPLICABLE",
        readPath,
        evidenceKind: "TOOLING",
        observedAt:
          index === 4
            ? refinementAt.toISOString()
            : new Date(admittedAt.getTime() + index * 1_000).toISOString(),
        failureFingerprint: "METADATA:MISSING",
        runtimeVersion,
        skipReason: "NO_PROVIDER_METADATA",
      })),
    };
    const courseRef = createHash("sha256")
      .update("course-1")
      .digest("hex")
      .slice(0, 24);
    const batchIncidents = [
      {
        id: "batch-entry-refinement",
        batchId: "batch-refinement",
        incidentId: "incident-campaign",
        courseId: "course-1",
        cycle: 4,
        result: "NEEDS_HUMAN",
        preProbeId: null,
        postProbeId: null,
        proofSnapshot: { providerSnapshotFingerprint },
        verifiedIncidentUpdatedAt: null,
        verifiedAt: null,
        createdAt: entryCreatedAt,
        updatedAt: completedAt,
        batch: {
          id: "batch-refinement",
          status: "RETRYABLE_FAILED",
          revision: 4,
          ownerAutomationRunId: null,
          baseSha: runtimeVersion,
          releaseSha: runtimeVersion,
          deployedAt: null,
          createdAt: batchCreatedAt,
          updatedAt: completedAt,
          recheckDispatchKey: null,
          recheckDispatchStartedAt: null,
          recheckDispatchedAt: null,
          completedAt,
          summary: { closeout: { providerExecutionStarted: false } },
          ownerAutomationRun: null,
        },
        verificationRequests: [
          {
            id: "request-refinement",
            courseId: "course-1",
            releaseSha: runtimeVersion,
            providerSnapshotFingerprint,
            providerSnapshotAt: batchCreatedAt,
            discoveryAttemptedAt: requestStartedAt,
            discoveryVerifiedAt: null,
            createdAt: entryCreatedAt,
            updatedAt: completedAt,
            status: "SUCCEEDED" as const,
            revision: 3,
            attemptCount: 1,
            workflowRunId: "workflow-refinement",
            startedAt: requestStartedAt,
            outcome: "FETCH_FAILED" as const,
            failureClass: "MISSING_METADATA" as const,
            evidence: { providerExecution: false },
            lastError: "failure refined without provider execution",
          },
        ],
      },
      {
        id: "batch-entry-refinement-summary",
        batchId: "batch-refinement-summary",
        incidentId: "incident-campaign",
        courseId: "course-1",
        cycle: 4,
        result: "NEEDS_HUMAN",
        preProbeId: null,
        postProbeId: null,
        proofSnapshot: { providerSnapshotFingerprint },
        verifiedIncidentUpdatedAt: null,
        verifiedAt: null,
        createdAt: summaryEntryCreatedAt,
        updatedAt: summaryCompletedAt,
        batch: {
          id: "batch-refinement-summary",
          status: "RETRYABLE_FAILED",
          revision: 4,
          ownerAutomationRunId: null,
          baseSha: runtimeVersion,
          releaseSha: runtimeVersion,
          deployedAt: null,
          createdAt: summaryBatchCreatedAt,
          updatedAt: summaryCompletedAt,
          recheckDispatchKey: null,
          recheckDispatchStartedAt: null,
          recheckDispatchedAt: null,
          completedAt: summaryCompletedAt,
          summary: {
            remediation: {
              attempts: [{ courseRef, providerSnapshotFingerprint }],
            },
            closeout: {
              remediationAttempts: [
                {
                  courseRef,
                  providerSnapshotFingerprint,
                  observedProviderSnapshotFingerprint:
                    providerSnapshotFingerprint,
                  failureFingerprint: "METADATA:MISSING",
                  observedFailureFingerprint: "METADATA:MISSING",
                  runtimeVersion,
                  providerSnapshotChanged: false,
                },
              ],
            },
          },
          ownerAutomationRun: null,
        },
        verificationRequests: [],
      },
    ];
    const monitoringEvents = [
      {
        id: "endpoint-refinement",
        incidentId: "incident-campaign",
        eventType: "HUMAN_REVIEW_REQUESTED",
        source: "RECOVERY_CRON",
        failureFingerprint: "METADATA:MISSING",
        readPath: null,
        occurredAt: parkedAt,
        audit: {
          cycle: 4,
          customerState: "NEEDS_HUMAN_REVIEW",
          parkedUntilMaterialChange: true,
          automationStalled: true,
          playbookExhausted: false,
          endpointStalled: true,
          customerDataIncluded: false,
        },
      },
      {
        id: "attempt-refinement",
        incidentId: "incident-campaign",
        eventType: "AUTOMATION_ATTEMPTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "METADATA:MISSING",
        readPath: "BOUNDED_RECOVERY_PLAYBOOK",
        occurredAt: refinementAt,
        audit: {
          providerFamilyKey: "SOURCE_MISSING",
          maxCourses: 5,
          serializedWriterLane: true,
          customerDataIncluded: false,
        },
      },
      {
        id: "admission-refinement",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: admittedAt,
        audit: {
          action: "parked_cohort_admission",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          priorCycle: 3,
          cycle: 4,
          preservesPriorAttemptEvents: true,
          customerDataIncluded: false,
        },
      },
    ];
    const recovery =
      assessParkedCourseCampaignFailureRefinementIncompletePlaybookRecovery({
        captured: campaignAudit.members[0]!,
        current: {
          courseId: "course-1",
          incidentId: "incident-campaign",
          cycle: 4,
          revision: 12,
          monitoringRevision: 16,
          monitoringFailureFingerprint: "METADATA:MISSING",
          kind: "NEEDS_ADAPTER",
          providerFamilyKey: "SOURCE_MISSING",
          failureClass: "MISSING_METADATA",
          failureFingerprint: "METADATA:MISSING",
          providerSnapshotFingerprint,
          attemptLedgerFingerprint:
            createParkedCourseCampaignAttemptLedgerFingerprint(attemptLedger),
          playbookConclusion: "INCOMPLETE",
          latestProbeAt: null,
          latestDiscoveryAt: null,
          activeRealSearchCount: 0,
          zeroExecutionEvidence: {
            latestProbe: null,
            latestDiscovery: null,
            latestProbeTimestampRowCount: 0,
            latestDiscoveryTimestampRowCount: 0,
            monitoringHistoryCompleteSince: campaignCapturedAt,
            monitoringEvents,
            batchIncidents,
            playbookAssessment: assessAutomationPlaybook(attemptLedger, 4),
          },
        },
        capturedAt: campaignCapturedAt,
        campaignRunId: "campaign-run-1",
        campaignMembershipDigest: campaignAudit.membershipDigest,
      });
    expect(recovery).not.toBeNull();
    const baseIncident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 4,
      revision: 12,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_METADATA",
      failureFingerprint: "METADATA:MISSING",
      attemptLedger,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      attemptCount: 8,
      lastAttemptAt: completedAt,
      confirmedAt: admittedAt,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents,
      batchIncidents,
      course: {
        ...providerCourse,
        probes: [],
        automationDiscoveries: [],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 16,
          failureFingerprint: "METADATA:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue(
      batchIncidents,
    );
    transactionMocks.automationRun.findUnique.mockResolvedValue({
      promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
      status: "RUNNING",
      completedAt: null,
      audit: campaignAudit,
    });
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: 4,
      expectedRevision: 12,
      expectedMonitoringRevision: 16,
      capturedRevision: 5,
      capturedMonitoringRevision: 9,
      capturedCycle: 3,
      campaignCapturedAt: campaignAudit.capturedAt,
      admissionMode: "FAILURE_REFINEMENT_INCOMPLETE_PLAYBOOK_RECOVERY" as const,
      expectedSameCycleRecoveryHistoryDigest: recovery!.history.historyDigest,
      expectedPlaybookNextStage: "BROWSER_ADAPTER_RETRY",
      expectedPlaybookCompletedStageCount: 5,
      currentRuntimeVersion: runtimeVersion,
      capturedKind: "NEEDS_ADAPTER" as const,
      capturedProviderFamilyKey: "SOURCE_MISSING",
      expectedKind: "NEEDS_ADAPTER" as const,
      expectedFailureClass: "MISSING_METADATA" as const,
      expectedLatestProbeAt: null,
      expectedLatestDiscoveryAt: null,
      expectedLatestProbeId: null,
      expectedLatestDiscoveryId: null,
      expectedProviderFamilyKey: "SOURCE_MISSING",
      expectedFailureFingerprint: "METADATA:MISSING",
      expectedMonitoringFailureFingerprint: "METADATA:MISSING",
      expectedProviderSnapshotFingerprint: providerSnapshotFingerprint,
      expectedAttemptLedgerFingerprint:
        createParkedCourseCampaignAttemptLedgerFingerprint(attemptLedger),
      expectedPlaybookConclusion: "INCOMPLETE",
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: campaignAudit.membershipDigest,
      now: recoveredAt,
    };

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toMatchObject({ admitted: true, cycle: 4 });
    const incidentUpdate =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(incidentUpdate.data).toMatchObject({
      status: "AUTO_INVESTIGATING",
      nextAttemptAt: recoveredAt,
    });
    for (const preserved of [
      "cycle",
      "attemptLedger",
      "attemptCount",
      "confirmedAt",
      "lastAttemptAt",
    ]) {
      expect(incidentUpdate.data).not.toHaveProperty(preserved);
    }
    const createdRecovery =
      transactionMocks.courseMonitoringEvent.create.mock.calls[0]?.[0];
    expect(createdRecovery).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          audit: expect.objectContaining({
            action:
              "parked_cohort_failure_refinement_incomplete_playbook_recovery",
            admissionMode: "FAILURE_REFINEMENT_INCOMPLETE_PLAYBOOK_RECOVERY",
            failureRefinementLineageDigest:
              expect.stringMatching(/^[a-f0-9]{64}$/u),
            failureRefinementEventCount: 1,
            sameCycleRecoveryHistoryDigest: recovery!.history.historyDigest,
            batchCount: 2,
            startedRequestCount: 1,
            playbookCompletedStageCount: 5,
            playbookNextStage: "BROWSER_ADAPTER_RETRY",
            sameCycleRecovery: true,
            oneShot: true,
            preservesAttemptLedger: true,
            preservesAttemptCounts: true,
            preservesAttemptTimestamps: true,
            preservesOperatorEvidence: true,
            preservesImmutableCampaignAudit: true,
            customerDataIncluded: false,
          }),
        }),
      }),
    );
    expect(createdRecovery.data.audit).not.toHaveProperty("providerExecution");
    expect(
      transactionMocks.courseSupportBatch.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportBatchIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportVerificationRequest.updateMany,
    ).not.toHaveBeenCalled();

    transactionMocks.courseSupportIncident.updateMany.mockClear();
    transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValueOnce({
      id: "late-monitoring-event",
    });
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    transactionMocks.automationRun.updateMany.mockResolvedValueOnce({
      count: 0,
    });
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
  });

  it("atomically opens one fresh exact-runtime source cycle and supersedes only its exhausted endpoint", async () => {
    const campaignCapturedAt = new Date("2026-08-20T12:00:00.000Z");
    const admittedAt = new Date("2026-08-20T12:05:00.000Z");
    const refinementAt = new Date("2026-08-20T12:06:00.000Z");
    const batchCreatedAt = new Date("2026-08-20T12:09:00.000Z");
    const entryCreatedAt = new Date("2026-08-20T12:10:00.000Z");
    const requestStartedAt = new Date("2026-08-20T12:11:00.000Z");
    const independentObservedAt = new Date("2026-08-20T12:14:00.000Z");
    const verifiedAt = new Date("2026-08-20T12:15:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const recoveredAt = new Date("2026-08-20T12:35:00.000Z");
    const oldRuntimeVersion = "a".repeat(40);
    const sourceRuntimeVersion = "b".repeat(40);
    const recoveryRuntimeVersion = "c".repeat(40);
    const failureFingerprint = "METADATA:MISSING";
    const providerCourse = {
      timeZone: "America/New_York",
      isPublic: true,
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      bookingWindowEvidenceUrl: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const providerSnapshotFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(providerCourse);
    const stages = [
      ["OFFICIAL_IDENTITY", "OFFICIAL_IDENTITY"],
      ["TYPED_ADAPTER", "TYPED_PROVIDER_ADAPTER"],
      ["OFFICIAL_HTTP_DISCOVERY", "OFFICIAL_HTTP"],
      ["HTTP_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
      ["RENDERED_BROWSER_DISCOVERY", "RENDERED_BROWSER"],
      ["BROWSER_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
      ["LOCAL_READER", "LOCAL_READER"],
      ["INDEPENDENT_CONFIRMATION", "INDEPENDENT_CONFIRMATION"],
    ] as const;
    const stageObservedAts = [
      "2026-08-20T12:00:00.000Z",
      "2026-08-20T12:00:01.000Z",
      "2026-08-20T12:00:02.000Z",
      "2026-08-20T12:00:03.000Z",
      "2026-08-20T12:08:00.000Z",
      "2026-08-20T12:08:30.000Z",
      "2026-08-20T12:09:00.000Z",
      independentObservedAt.toISOString(),
    ];
    const attemptLedger = {
      version: 1,
      events: stages.map(([stage, readPath], index) => ({
        sequence: index + 1,
        cycle: 4,
        stage,
        transition: "NOT_APPLICABLE",
        readPath,
        evidenceKind: "TOOLING",
        observedAt: stageObservedAts[index]!,
        failureFingerprint,
        runtimeVersion:
          index === 4 ? oldRuntimeVersion : sourceRuntimeVersion,
        skipReason: "NO_PROVIDER_METADATA",
      })),
    };
    const capturedMember = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      cycle: 3,
      revision: 5,
      monitoringRevision: 9,
      monitoringFailureFingerprint: "SOURCE:MISSING",
      kind: "NEEDS_ADAPTER" as const,
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE" as const,
      failureFingerprint: "SOURCE:MISSING",
      providerSnapshotFingerprint,
      attemptLedgerFingerprint:
        createParkedCourseCampaignAttemptLedgerFingerprint(null),
      playbookConclusion: "INCOMPLETE",
      latestProbeAt: null,
      latestDiscoveryAt: null,
    };
    const campaignAudit = createParkedCourseCampaignAudit({
      expectedCount: 1,
      capturedAt: campaignCapturedAt,
      members: [capturedMember],
    });
    const monitoringEvents = [
      {
        id: "event-exhausted-endpoint",
        incidentId: "incident-campaign",
        eventType: "HUMAN_REVIEW_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint,
        readPath: null,
        occurredAt: parkedAt,
        audit: {
          cycle: 4,
          customerState: "NEEDS_HUMAN_REVIEW",
          parkedUntilMaterialChange: true,
          automationStalled: true,
          playbookExhausted: true,
          endpointStalled: true,
          customerDataIncluded: false,
        },
      },
      {
        id: "event-refinement-recovery",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint,
        readPath: null,
        occurredAt: refinementAt,
        audit: {
          action:
            "parked_cohort_failure_refinement_incomplete_playbook_recovery",
          admissionMode: "FAILURE_REFINEMENT_INCOMPLETE_PLAYBOOK_RECOVERY",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          cycle: 4,
          sameCycleRecovery: true,
          oneShot: true,
          preservesAttemptLedger: true,
          preservesAttemptCounts: true,
          preservesAttemptTimestamps: true,
          preservesOperatorEvidence: true,
          preservesImmutableCampaignAudit: true,
          customerDataIncluded: false,
          campaign: {
            kind: "PARKED_COHORT",
            runId: "campaign-run-1",
            membershipDigest: campaignAudit.membershipDigest,
            cycle: 4,
          },
        },
      },
      {
        id: "event-admission",
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: admittedAt,
        audit: {
          action: "parked_cohort_admission",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          priorCycle: 3,
          cycle: 4,
          preservesPriorAttemptEvents: true,
          customerDataIncluded: false,
        },
      },
    ];
    const batchIncident = {
      id: "batch-entry-source-runtime",
      batchId: "batch-source-runtime",
      incidentId: "incident-campaign",
      courseId: "course-1",
      cycle: 4,
      result: "NEEDS_HUMAN",
      preProbeId: null,
      postProbeId: null,
      proofSnapshot: { providerExecution: "unavailable" },
      verifiedIncidentUpdatedAt: verifiedAt,
      verifiedAt,
      createdAt: entryCreatedAt,
      updatedAt: parkedAt,
      batch: {
        id: "batch-source-runtime",
        status: "PARTIAL",
        revision: 4,
        ownerAutomationRunId: null,
        baseSha: sourceRuntimeVersion,
        releaseSha: sourceRuntimeVersion,
        deployedAt: new Date("2026-08-20T12:01:00.000Z"),
        createdAt: batchCreatedAt,
        updatedAt: parkedAt,
        recheckDispatchKey: null,
        recheckDispatchStartedAt: null,
        recheckDispatchedAt: null,
        completedAt: parkedAt,
        summary: { closeout: { providerExecutionStarted: "unavailable" } },
        ownerAutomationRun: null,
      },
      verificationRequests: [
        {
          id: "request-source-runtime",
          courseId: "course-1",
          releaseSha: sourceRuntimeVersion,
          providerSnapshotFingerprint,
          providerSnapshotAt: batchCreatedAt,
          discoveryAttemptedAt: requestStartedAt,
          discoveryVerifiedAt: null,
          createdAt: entryCreatedAt,
          updatedAt: parkedAt,
          status: "STALE",
          revision: 2,
          attemptCount: 1,
          workflowRunId: "workflow-source-runtime",
          startedAt: requestStartedAt,
          outcome: "FETCH_FAILED",
          failureClass: "MISSING_METADATA",
          evidence: { providerExecution: "unavailable" },
          lastError: "source evidence crossed runtimes",
        },
      ],
    };
    const latestDiscovery = {
      id: "discovery-independent-runtime",
      courseId: "course-1",
      createdAt: independentObservedAt,
    };
    const incident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 4,
      revision: 12,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_METADATA",
      failureFingerprint,
      attemptLedger,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      attemptCount: 8,
      lastAttemptAt: verifiedAt,
      confirmedAt: admittedAt,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents,
      batchIncidents: [batchIncident],
      course: {
        ...providerCourse,
        updatedAt: new Date("2026-08-20T12:14:30.000Z"),
        probes: [],
        automationDiscoveries: [latestDiscovery],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 16,
          failureFingerprint,
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    const plannerFindMany = vi.fn().mockResolvedValue([incident]);
    const [planned] = await loadParkedCourseCampaignAdmissionMembers(
      campaignAudit,
      {
        courseSupportIncident: { findMany: plannerFindMany },
      } as never,
      "campaign-run-1",
      recoveryRuntimeVersion,
    );
    expect(planned?.admissionMode).toBe(
      "EXACT_RUNTIME_SOURCE_CYCLE_RECOVERY",
    );

    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      incident,
    );
    transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue([
      batchIncident,
    ]);
    transactionMocks.automationRun.findUnique.mockResolvedValue({
      promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
      status: "RUNNING",
      completedAt: null,
      audit: campaignAudit,
    });
    transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(
      latestDiscovery,
    );
    const input = {
      courseId: planned!.courseId,
      incidentId: planned!.incidentId,
      expectedCycle: planned!.cycle,
      expectedRevision: planned!.revision,
      expectedMonitoringRevision: planned!.monitoringRevision,
      capturedRevision: planned!.capturedRevision,
      capturedMonitoringRevision: planned!.capturedMonitoringRevision,
      capturedCycle: planned!.capturedCycle,
      campaignCapturedAt: planned!.campaignCapturedAt,
      admissionMode: planned!.admissionMode,
      expectedSameCycleRecoveryHistoryDigest:
        planned!.sameCycleRecoveryHistoryDigest,
      expectedPlaybookNextStage: planned!.playbookNextStage,
      expectedPlaybookCompletedStageCount:
        planned!.playbookCompletedStageCount,
      currentRuntimeVersion: recoveryRuntimeVersion,
      capturedKind: planned!.capturedKind,
      capturedProviderFamilyKey: planned!.capturedProviderFamilyKey,
      expectedKind: planned!.kind,
      expectedFailureClass: planned!.failureClass,
      expectedLatestProbeAt: planned!.latestProbeAt,
      expectedLatestDiscoveryAt: planned!.latestDiscoveryAt,
      expectedLatestProbeId: planned!.latestProbeId,
      expectedLatestDiscoveryId: planned!.latestDiscoveryId,
      expectedProviderFamilyKey: planned!.providerFamilyKey,
      expectedFailureFingerprint: planned!.failureFingerprint,
      expectedMonitoringFailureFingerprint:
        planned!.monitoringFailureFingerprint,
      expectedProviderSnapshotFingerprint:
        planned!.providerSnapshotFingerprint,
      expectedAttemptLedgerFingerprint: planned!.attemptLedgerFingerprint,
      expectedPlaybookConclusion: planned!.playbookConclusion,
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: campaignAudit.membershipDigest,
      now: recoveredAt,
    };

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({
      admitted: true,
      incidentId: "incident-campaign",
      courseId: "course-1",
      cycle: 5,
    });
    const incidentUpdate =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(incidentUpdate.data).toMatchObject({
      cycle: { increment: 1 },
      status: "AUTO_INVESTIGATING",
      occurrenceCount: 1,
      firstSeenAt: recoveredAt,
      confirmedAt: recoveredAt,
      lastSeenAt: recoveredAt,
      lastAttemptAt: null,
      attemptCount: 0,
      nextAttemptAt: recoveredAt,
      nextAction:
        "Run every ordered source and reader stage on one exact deployed runtime.",
    });
    expect(incidentUpdate.data).not.toHaveProperty("attemptLedger");
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: "AUTO_INVESTIGATING",
          nextAutomaticAttemptAt: recoveredAt,
          revalidationRequestedAt: recoveredAt,
        }),
      }),
    );
    const createdRecovery =
      transactionMocks.courseMonitoringEvent.create.mock.calls[0]?.[0];
    expect(createdRecovery).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          audit: expect.objectContaining({
            action: "parked_cohort_exact_runtime_source_cycle_recovery",
            admissionMode: "EXACT_RUNTIME_SOURCE_CYCLE_RECOVERY",
            priorCycle: 4,
            cycle: 5,
            exactRuntimeLineageDigest:
              expect.stringMatching(/^[a-f0-9]{64}$/u),
            sourceRuntimeVersion,
            recoveryRuntimeVersion,
            supersededEndpointId: "event-exhausted-endpoint",
            supersededEndpointAt: parkedAt.toISOString(),
            playbookCompletedStageCount: 8,
            playbookNextStage: null,
            exactRuntimeRequired: true,
            freshCycleRecovery: true,
            sameCycleRecovery: false,
            oneShot: true,
            preservesAttemptLedger: true,
            preservesOperatorEvidence: true,
            preservesImmutableCampaignAudit: true,
            resetsCycleAttemptCounters: true,
            customerDataIncluded: false,
          }),
        }),
      }),
    );

    transactionMocks.courseSupportIncident.updateMany.mockClear();
    transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValueOnce({
      id: "late-monitoring-event",
    });
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
  });

  it.each([
    "FAILURE_REFINEMENT_INCOMPLETE_PLAYBOOK_RECOVERY",
    "EXACT_RUNTIME_SOURCE_CYCLE_RECOVERY",
    "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY",
    "POST_MARKER_INCOMPLETE_PLAYBOOK_RECOVERY",
  ] as const)("uses SERIALIZABLE for %s admission", async (admissionMode) => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(null);

    await expect(
      reopenParkedCourseForResponderCampaign({
        courseId: "course-1",
        incidentId: "incident-campaign",
        expectedCycle: 5,
        expectedRevision: 12,
        expectedMonitoringRevision: 16,
        capturedRevision: 5,
        capturedMonitoringRevision: 9,
        capturedCycle: 3,
        campaignCapturedAt: "2026-08-20T12:00:00.000Z",
        admissionMode,
        expectedSameCycleRecoveryHistoryDigest: "a".repeat(64),
        expectedPlaybookNextStage: "RENDERED_BROWSER_DISCOVERY",
        expectedPlaybookCompletedStageCount: 4,
        capturedKind: "NEEDS_ADAPTER",
        capturedProviderFamilyKey: "SOURCE_MISSING",
        expectedKind: "NEEDS_ADAPTER",
        expectedFailureClass: "MISSING_SOURCE",
        expectedLatestProbeAt: null,
        expectedLatestDiscoveryAt: null,
        expectedLatestProbeId: null,
        expectedLatestDiscoveryId: null,
        expectedProviderFamilyKey: "SOURCE_MISSING",
        expectedFailureFingerprint: "SOURCE:MISSING",
        expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
        expectedProviderSnapshotFingerprint: "b".repeat(64),
        expectedAttemptLedgerFingerprint: "c".repeat(64),
        expectedPlaybookConclusion: "INCOMPLETE",
        campaignRunId: "campaign-run-1",
        campaignMembershipDigest: "d".repeat(64),
        currentRuntimeVersion: "e".repeat(40),
      }),
    ).resolves.toEqual({ admitted: false });
    expect(prismaMocks.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: "Serializable",
        timeout: 15_000,
      }),
    );
  });

  it.each([
    [
      "rendered-browser",
      {
        completedStageCount: 4,
        nextStage: "RENDERED_BROWSER_DISCOVERY" as const,
        workMode: "DISCOVERY_ONLY",
        strategyAction: "DISCOVER_WITH_BROWSER",
      },
    ],
    [
      "browser-adapter",
      {
        completedStageCount: 5,
        nextStage: "BROWSER_ADAPTER_RETRY" as const,
        workMode: "VERIFY_TRANSIENT",
        strategyAction: "RUN_TYPED_ADAPTER",
      },
    ],
  ])(
    "plans and atomically resumes the exact requestless post-marker %s batch on a newer runtime",
    async (_label, route) => {
      const capturedAt = new Date("2026-08-20T12:00:00.000Z");
      const admittedAt = new Date("2026-08-20T12:05:00.000Z");
      const firstEndpointAt = new Date("2026-08-20T12:15:00.000Z");
      const priorMarkerAt = new Date("2026-08-20T12:18:00.000Z");
      const postDeploymentAt = new Date("2026-08-20T12:17:00.000Z");
      const finalEndpointAt = new Date("2026-08-20T12:30:00.000Z");
      const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
      const priorRuntime = "a".repeat(40);
      const currentRuntime = "b".repeat(40);
      const legacyDiscovery = {
        id: "discovery-before-marker",
        courseId: "course-1",
        createdAt: new Date("2026-08-20T12:16:00.000Z"),
      };
      const providerCourse = {
        updatedAt: new Date("2026-08-20T12:04:00.000Z"),
        timeZone: "America/New_York",
        isPublic: true,
        website: null,
        detectedBookingUrl: null,
        detectedPlatform: "UNKNOWN" as const,
        providerFamilyKey: "SOURCE_MISSING",
        bookingMethod: "UNKNOWN" as const,
        bookingWindowDaysAhead: null,
        bookingReleaseTimeLocal: null,
        bookingWindowSource: null,
        bookingWindowConfidence: null,
        bookingWindowEvidenceUrl: null,
        automationEligibility: "UNKNOWN" as const,
        automationReason: "NONE" as const,
        monitoringMode: "STANDARD" as const,
        bookingAccessMode: "UNKNOWN",
        intelligenceVerifiedAt: null,
        intelligenceReviewAt: null,
        intelligenceConfidence: null,
        bookingMetadata: null,
        layoutHoleCounts: [],
        layoutHolesVerifiedAt: null,
      };
      const providerSnapshotFingerprint =
        buildCourseSupportProviderSnapshotFingerprint(providerCourse);
      const attemptLedger = {
        version: 1,
        events: [
          ["OFFICIAL_IDENTITY", "OFFICIAL_IDENTITY"],
          ["TYPED_ADAPTER", "TYPED_PROVIDER_ADAPTER"],
          ["OFFICIAL_HTTP_DISCOVERY", "OFFICIAL_HTTP"],
          ["HTTP_ADAPTER_RETRY", "TYPED_PROVIDER_ADAPTER"],
          ...(route.completedStageCount === 5
            ? [["RENDERED_BROWSER_DISCOVERY", "RENDERED_BROWSER"]]
            : []),
        ].map(([stage, readPath], index) => {
          const renderedBrowser = stage === "RENDERED_BROWSER_DISCOVERY";
          return {
            sequence: index + 1,
            cycle: 4,
            stage,
            transition: renderedBrowser ? "COMPLETED" : "NOT_APPLICABLE",
            readPath,
            evidenceKind: renderedBrowser ? "RENDERED_PAGE" : "TOOLING",
            observedAt: new Date(
              admittedAt.getTime() + index * 1_000,
            ).toISOString(),
            failureFingerprint: "SOURCE:MISSING",
            runtimeVersion: priorRuntime,
            ...(renderedBrowser ? {} : { skipReason: "NO_PROVIDER_METADATA" }),
          };
        }),
      };
      const attemptLedgerFingerprint =
        createParkedCourseCampaignAttemptLedgerFingerprint(attemptLedger);
      const campaignAudit = createParkedCourseCampaignAudit({
        expectedCount: 1,
        capturedAt,
        members: [
          {
            courseId: "course-1",
            incidentId: "incident-campaign",
            cycle: 3,
            revision: 5,
            monitoringRevision: 9,
            monitoringFailureFingerprint: "SOURCE:MISSING",
            kind: "NEEDS_ADAPTER",
            providerFamilyKey: "SOURCE_MISSING",
            failureClass: "MISSING_SOURCE",
            failureFingerprint: "SOURCE:MISSING",
            providerSnapshotFingerprint,
            attemptLedgerFingerprint:
              createParkedCourseCampaignAttemptLedgerFingerprint(null),
            playbookConclusion: "INCOMPLETE",
            latestProbeAt: null,
            latestDiscoveryAt: null,
          },
        ],
      });
      const courseRef = createHash("sha256")
        .update("course-1")
        .digest("hex")
        .slice(0, 24);
      const preMarkerEntry = {
        id: "batch-entry-before-marker",
        batchId: "batch-before-marker",
        incidentId: "incident-campaign",
        courseId: "course-1",
        cycle: 4,
        result: "NEEDS_HUMAN",
        preProbeId: null,
        postProbeId: null,
        proofSnapshot: { providerExecution: true },
        verifiedIncidentUpdatedAt: null,
        verifiedAt: null,
        createdAt: new Date("2026-08-20T12:06:00.000Z"),
        updatedAt: new Date("2026-08-20T12:12:00.000Z"),
        batch: {
          id: "batch-before-marker",
          status: "PARTIAL",
          revision: 2,
          ownerAutomationRunId: null,
          baseSha: priorRuntime,
          releaseSha: priorRuntime,
          deployedAt: new Date("2026-08-20T12:04:00.000Z"),
          createdAt: new Date("2026-08-20T12:05:30.000Z"),
          updatedAt: new Date("2026-08-20T12:12:00.000Z"),
          recheckDispatchKey: "dispatch-before-marker",
          recheckDispatchStartedAt: new Date("2026-08-20T12:06:00.000Z"),
          recheckDispatchedAt: new Date("2026-08-20T12:06:00.000Z"),
          completedAt: new Date("2026-08-20T12:12:00.000Z"),
          summary: { closeout: { providerExecutionStarted: true } },
          ownerAutomationRun: null,
        },
        verificationRequests: [
          {
            id: "request-before-marker",
            releaseSha: priorRuntime,
            updatedAt: new Date("2026-08-20T12:12:00.000Z"),
            status: "SUCCEEDED" as const,
            revision: 3,
            attemptCount: 1,
            workflowRunId: "workflow-before-marker",
            startedAt: new Date("2026-08-20T12:07:00.000Z"),
            outcome: "FETCH_FAILED" as const,
            failureClass: "MISSING_SOURCE" as const,
            evidence: { providerExecution: true },
            lastError: "source remained unavailable",
          },
        ],
      };
      const postMarkerEntry = {
        id: "batch-entry-after-marker",
        batchId: "batch-after-marker",
        incidentId: "incident-campaign",
        courseId: "course-1",
        cycle: 4,
        result: "RETRY_SCHEDULED",
        preProbeId: null,
        postProbeId: null,
        proofSnapshot: null,
        verifiedIncidentUpdatedAt: null,
        verifiedAt: null,
        createdAt: new Date("2026-08-20T12:20:00.000Z"),
        updatedAt: new Date("2026-08-20T12:25:00.000Z"),
        batch: {
          id: "batch-after-marker",
          status: "RETRYABLE_FAILED",
          revision: 3,
          ownerAutomationRunId: null,
          baseSha: priorRuntime,
          releaseSha: priorRuntime,
          deployedAt: postDeploymentAt,
          createdAt: new Date("2026-08-20T12:19:00.000Z"),
          updatedAt: new Date("2026-08-20T12:25:00.000Z"),
          recheckDispatchKey: null,
          recheckDispatchStartedAt: null,
          recheckDispatchedAt: null,
          completedAt: new Date("2026-08-20T12:25:00.000Z"),
          summary: {
            closeout: {
              orchestrationOnly: true,
              orchestrationOnlyCount: 1,
              remediationAttempts: [
                {
                  courseRef,
                  providerSnapshotFingerprint,
                  observedProviderSnapshotFingerprint:
                    providerSnapshotFingerprint,
                  failureFingerprint: "SOURCE:MISSING",
                  observedFailureFingerprint: "SOURCE:MISSING",
                  runtimeVersion: priorRuntime,
                  activeRealSearchCount: 0,
                  consumed: false,
                  countsTowardOperationalNoProgress: false,
                  executionEvidence: {
                    claimedImplementationPaths: false,
                    newReleaseRecorded: false,
                    deploymentRecorded: false,
                    postProbeRecorded: false,
                    providerAttemptRecorded: false,
                    providerExecutionAttemptRecorded: false,
                    playbookAttemptRecorded: false,
                    terminalResultRecorded: false,
                    providerExecutionStarted: false,
                  },
                  approach: {
                    workMode: route.workMode,
                    strategyAction: route.strategyAction,
                    playbookStage: route.nextStage,
                  },
                },
              ],
            },
          },
          ownerAutomationRun: null,
        },
        verificationRequests: [],
      };
      const batchIncidents = [preMarkerEntry, postMarkerEntry];
      const priorHistory = assessParkedCourseCampaignSameCycleRecoveryHistory({
        courseId: "course-1",
        cycle: 4,
        entries: [preMarkerEntry],
        requireOrchestrationOnly: false,
        requireStartedRequest: true,
        requireCausalStartedRequest: true,
        minimumStartedAt: admittedAt,
      });
      expect(priorHistory).not.toBeNull();
      const endpointAudit = {
        cycle: 4,
        customerState: "NEEDS_HUMAN_REVIEW",
        playbookConclusion: "INCOMPLETE",
        playbookExhausted: false,
        automationStalled: true,
        parkedUntilMaterialChange: true,
        nextStage: route.nextStage,
        campaign: {
          kind: "PARKED_COHORT",
          runId: "campaign-run-1",
          membershipDigest: campaignAudit.membershipDigest,
          cycle: 4,
        },
        customerDataIncluded: false,
      };
      const monitoringEvents = [
        {
          id: "endpoint-post-marker",
          incidentId: "incident-campaign",
          eventType: "HUMAN_REVIEW_REQUESTED",
          source: "RECOVERY_CRON",
          failureFingerprint: "SOURCE:MISSING",
          readPath: null,
          occurredAt: finalEndpointAt,
          audit: endpointAudit,
        },
        {
          id: "marker-incomplete-recovery",
          incidentId: "incident-campaign",
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          failureFingerprint: "SOURCE:MISSING",
          readPath: null,
          occurredAt: priorMarkerAt,
          audit: {
            action: "parked_cohort_incomplete_playbook_recovery",
            admissionMode: "INCOMPLETE_PLAYBOOK_RECOVERY",
            campaignRunId: "campaign-run-1",
            campaignMembershipDigest: campaignAudit.membershipDigest,
            capturedCycle: 3,
            cycle: 4,
            sameCycleRecoveryHistoryDigest: priorHistory!.historyDigest,
            providerSnapshotFingerprint,
            attemptLedgerFingerprint,
            latestProbeAt: null,
            latestDiscoveryAt: legacyDiscovery.createdAt.toISOString(),
            playbookCompletedStageCount: route.completedStageCount,
            playbookNextStage: route.nextStage,
            recoveryRuntimeVersion: priorRuntime,
            sameCycleRecovery: true,
            oneShot: true,
            preservesAttemptLedger: true,
            preservesAttemptCounts: true,
            preservesAttemptTimestamps: true,
            preservesOperatorEvidence: true,
            preservesImmutableCampaignAudit: true,
            campaign: endpointAudit.campaign,
            customerDataIncluded: false,
          },
        },
        {
          id: "endpoint-before-marker",
          incidentId: "incident-campaign",
          eventType: "HUMAN_REVIEW_REQUESTED",
          source: "RECOVERY_CRON",
          failureFingerprint: "SOURCE:MISSING",
          readPath: null,
          occurredAt: firstEndpointAt,
          audit: endpointAudit,
        },
        {
          id: "campaign-admission-post-marker",
          incidentId: "incident-campaign",
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          failureFingerprint: "SOURCE:MISSING",
          readPath: null,
          occurredAt: admittedAt,
          audit: {
            action: "parked_cohort_admission",
            campaignRunId: "campaign-run-1",
            campaignMembershipDigest: campaignAudit.membershipDigest,
            priorCycle: 3,
            cycle: 4,
            capturedIncidentRevision: 5,
            capturedMonitoringRevision: 9,
            preservesPriorAttemptEvents: true,
            customerDataIncluded: false,
          },
        },
      ];
      const baseIncident = {
        id: "incident-campaign",
        courseId: "course-1",
        cycle: 4,
        revision: 10,
        status: "NEEDS_HUMAN",
        kind: "NEEDS_ADAPTER",
        providerFamilyKey: "SOURCE_MISSING",
        failureClass: "MISSING_SOURCE",
        failureFingerprint: "SOURCE:MISSING",
        attemptLedger,
        humanReviewReason: "AUTOMATION_STALLED",
        activeRealSearchCount: 0,
        attemptCount: 6,
        lastAttemptAt: new Date("2026-08-20T12:25:00.000Z"),
        confirmedAt: admittedAt,
        activeBatchId: null,
        nextAttemptAt: null,
        escalatedAt: finalEndpointAt,
        resolution: null,
        resolvedAt: null,
        resolutionMessage: null,
        resolutionNotifiedAt: null,
        decisionActorId: null,
        decisionAt: null,
        decisionNote: null,
        decisionEvidenceUrl: null,
        decisionIdempotencyKey: null,
        monitoringEvents,
        batchIncidents,
        course: {
          ...providerCourse,
          probes: [],
          automationDiscoveries: [legacyDiscovery],
          preferences: [],
          monitoringStatus: {
            state: "ENGINEERING_VERIFICATION_NEEDED",
            revision: 16,
            failureFingerprint: "SOURCE:MISSING",
            nextAutomaticAttemptAt: null,
            revalidationRequestedAt: null,
          },
        },
      };
      const campaignRun = {
        promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
        status: "RUNNING",
        completedAt: null,
        audit: campaignAudit,
      };
      const recoveryAssessment =
        assessParkedCourseCampaignPostMarkerIncompletePlaybookRecovery({
          captured: campaignAudit.members[0]!,
          current: {
            courseId: "course-1",
            incidentId: "incident-campaign",
            cycle: 4,
            revision: 10,
            monitoringRevision: 16,
            monitoringFailureFingerprint: "SOURCE:MISSING",
            kind: "NEEDS_ADAPTER",
            providerFamilyKey: "SOURCE_MISSING",
            failureClass: "MISSING_SOURCE",
            failureFingerprint: "SOURCE:MISSING",
            providerSnapshotFingerprint,
            attemptLedgerFingerprint,
            playbookConclusion: "INCOMPLETE",
            latestProbeAt: null,
            latestDiscoveryAt: legacyDiscovery.createdAt.toISOString(),
            activeRealSearchCount: 0,
            zeroExecutionEvidence: {
              latestProbe: null,
              latestDiscovery: legacyDiscovery,
              latestProbeTimestampRowCount: 0,
              latestDiscoveryTimestampRowCount: 1,
              monitoringEvents,
              batchIncidents,
              playbookAssessment: assessAutomationPlaybook(attemptLedger, 4),
            },
          },
          capturedAt,
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          currentRuntimeVersion: currentRuntime,
        });
      expect(recoveryAssessment).not.toBeNull();
      const plannerFindMany = vi.fn().mockResolvedValue([baseIncident]);
      const plannedMembers = await loadParkedCourseCampaignAdmissionMembers(
        campaignAudit,
        {
          courseSupportIncident: { findMany: plannerFindMany },
        } as never,
        "campaign-run-1",
        currentRuntime,
      );
      expect(plannedMembers).toEqual([
        expect.objectContaining({
          admissionMode: "POST_MARKER_INCOMPLETE_PLAYBOOK_RECOVERY",
          playbookCompletedStageCount: route.completedStageCount,
          playbookNextStage: route.nextStage,
        }),
      ]);
      const planned = plannedMembers[0]!;
      const input = {
        courseId: planned.courseId,
        incidentId: planned.incidentId,
        expectedCycle: planned.cycle,
        expectedRevision: planned.revision,
        expectedMonitoringRevision: planned.monitoringRevision,
        capturedRevision: planned.capturedRevision,
        capturedMonitoringRevision: planned.capturedMonitoringRevision,
        capturedCycle: planned.capturedCycle,
        campaignCapturedAt: planned.campaignCapturedAt,
        admissionMode: planned.admissionMode,
        expectedSameCycleRecoveryHistoryDigest:
          planned.sameCycleRecoveryHistoryDigest,
        expectedPlaybookNextStage: planned.playbookNextStage,
        expectedPlaybookCompletedStageCount:
          planned.playbookCompletedStageCount,
        currentRuntimeVersion: currentRuntime,
        capturedKind: planned.capturedKind,
        capturedProviderFamilyKey: planned.capturedProviderFamilyKey,
        expectedKind: planned.kind,
        expectedFailureClass: planned.failureClass,
        expectedLatestProbeAt: planned.latestProbeAt,
        expectedLatestDiscoveryAt: planned.latestDiscoveryAt,
        expectedLatestProbeId: planned.latestProbeId,
        expectedLatestDiscoveryId: planned.latestDiscoveryId,
        expectedProviderFamilyKey: planned.providerFamilyKey,
        expectedFailureFingerprint: planned.failureFingerprint,
        expectedMonitoringFailureFingerprint:
          planned.monitoringFailureFingerprint,
        expectedProviderSnapshotFingerprint:
          planned.providerSnapshotFingerprint,
        expectedAttemptLedgerFingerprint: planned.attemptLedgerFingerprint,
        expectedPlaybookConclusion: planned.playbookConclusion,
        campaignRunId: "campaign-run-1",
        campaignMembershipDigest: campaignAudit.membershipDigest,
        now: recoveredAt,
      };
      const defaultQueryRaw =
        transactionMocks.$queryRaw.getMockImplementation()!;
      const arrangeBase = () => {
        vi.clearAllMocks();
        transactionMocks.$queryRaw.mockImplementation(defaultQueryRaw);
        transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
          baseIncident,
        );
        transactionMocks.automationRun.findUnique.mockResolvedValue(
          campaignRun,
        );
        transactionMocks.automationRun.updateMany.mockResolvedValue({
          count: 1,
        });
        transactionMocks.course.updateMany.mockResolvedValue({ count: 1 });
        transactionMocks.courseSupportBatch.updateMany.mockResolvedValue({
          count: 1,
        });
        transactionMocks.courseSupportBatchIncident.findMany.mockResolvedValue(
          batchIncidents,
        );
        transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValue(
          null,
        );
        transactionMocks.courseSupportBatchIncident.updateMany.mockResolvedValue(
          {
            count: 1,
          },
        );
        transactionMocks.courseSupportVerificationRequest.updateMany.mockResolvedValue(
          { count: 1 },
        );
        transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValue(
          null,
        );
        transactionMocks.courseProbe.findFirst.mockResolvedValue(null);
        transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(
          legacyDiscovery,
        );
        transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue(
          null,
        );
        transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({
          count: 1,
        });
        transactionMocks.courseMonitoringStatus.updateMany.mockResolvedValue({
          count: 1,
        });
        transactionMocks.courseMonitoringEvent.create.mockResolvedValue({
          id: "post-marker-recovery",
        });
      };

      arrangeBase();
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toMatchObject({ admitted: true, cycle: 4 });
      expect(
        transactionMocks.courseSupportVerificationRequest.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseSupportBatch.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseSupportBatchIncident.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseSupportVerificationRequest.findFirst,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            batchIncidentId: {
              in: ["batch-entry-before-marker", "batch-entry-after-marker"],
            },
            id: { notIn: ["request-before-marker"] },
          }),
        }),
      );
      const incidentUpdate =
        transactionMocks.courseSupportIncident.updateMany.mock.calls[0]![0];
      expect(incidentUpdate.data).toMatchObject({
        status: "AUTO_INVESTIGATING",
        nextAttemptAt: recoveredAt,
      });
      for (const preserved of [
        "cycle",
        "attemptLedger",
        "attemptCount",
        "confirmedAt",
        "lastAttemptAt",
      ]) {
        expect(incidentUpdate.data).not.toHaveProperty(preserved);
      }
      expect(
        transactionMocks.courseMonitoringEvent.create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            idempotencyKey: expect.stringContaining(
              "parked-cohort-post-marker-incomplete-playbook-recovery",
            ),
            audit: expect.objectContaining({
              admissionMode: "POST_MARKER_INCOMPLETE_PLAYBOOK_RECOVERY",
              priorRecoveryMarkerDigest:
                recoveryAssessment!.priorRecoveryMarkerDigest,
              priorRecoveryRuntimeVersion: priorRuntime,
              recoveryRuntimeVersion: currentRuntime,
              failedRuntimeVersions: [priorRuntime],
              postMarkerHistoryDigest:
                recoveryAssessment!.postMarkerHistoryDigest,
              postMarkerBatchCount: 1,
              postMarkerRequestCount: 0,
              latestDiscoveryId: legacyDiscovery.id,
              latestDiscoveryAt: legacyDiscovery.createdAt.toISOString(),
              batchCount: 2,
              startedRequestCount: 1,
              supersededEndpointId: "endpoint-post-marker",
              supersededEndpointAt: finalEndpointAt.toISOString(),
              playbookCompletedStageCount: route.completedStageCount,
              playbookNextStage: route.nextStage,
              preservesOperatorEvidence: true,
              customerDataIncluded: false,
            }),
          }),
        }),
      );
      const discoveryLock = transactionMocks.$queryRaw.mock.calls.find(
        ([query]) =>
          (query as { strings?: readonly string[] }).strings
            ?.join("")
            .includes('FROM "CourseAutomationDiscovery"'),
      );
      expect(discoveryLock?.[0].values).toEqual([
        legacyDiscovery.id,
        legacyDiscovery.courseId,
        legacyDiscovery.createdAt,
      ]);

      arrangeBase();
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          {
            ...input,
            expectedPlaybookCompletedStageCount:
              route.completedStageCount === 4 ? 5 : 4,
            expectedPlaybookNextStage:
              route.nextStage === "RENDERED_BROWSER_DISCOVERY"
                ? "BROWSER_ADAPTER_RETRY"
                : "RENDERED_BROWSER_DISCOVERY",
          },
        ),
      ).resolves.toEqual({ admitted: false });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();

      arrangeBase();
      transactionMocks.$queryRaw.mockImplementation(
        async (query: { strings?: readonly string[]; values?: unknown[] }) => {
          const sql = query.strings?.join("") ?? "";
          if (sql.includes('FROM "CourseAutomationDiscovery"')) {
            return [
              legacyDiscovery,
              { ...legacyDiscovery, id: "discovery-same-timestamp-sibling" },
            ];
          }
          return defaultQueryRaw(query);
        },
      );
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();

      arrangeBase();
      transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValueOnce(
        { id: "late-post-marker-request" },
      );
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();

      arrangeBase();
      transactionMocks.automationRun.updateMany.mockResolvedValueOnce({
        count: 0,
      });
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });

      arrangeBase();
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        ...baseIncident,
        monitoringEvents: [
          ...monitoringEvents,
          {
            ...monitoringEvents[1],
            occurredAt: new Date("2026-08-20T12:31:00.000Z"),
            audit: {
              ...monitoringEvents[1]!.audit,
              action: "parked_cohort_post_marker_incomplete_playbook_recovery",
            },
          },
        ],
      });
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
    },
  );

  it("atomically reopens only the exact requestless stale campaign owner without resetting progress", async () => {
    prismaMocks.$transaction.mockReset();
    const capturedAt = new Date("2026-08-20T12:00:00.000Z");
    const admittedAt = new Date("2026-08-20T12:05:00.000Z");
    const attemptedAt = admittedAt;
    const historicalProbeAt = new Date("2026-08-20T11:30:00.000Z");
    const historicalDiscoveryAt = new Date("2026-08-20T11:40:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
    const attemptLedger = { version: 1, events: [] };
    const providerCourse = {
      timeZone: "America/New_York",
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const providerSnapshotFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(providerCourse);
    const attemptLedgerFingerprint =
      createParkedCourseCampaignAttemptLedgerFingerprint(attemptLedger);
    const campaignAudit = createParkedCourseCampaignAudit({
      expectedCount: 1,
      capturedAt,
      members: [
        {
          courseId: "course-1",
          incidentId: "incident-campaign",
          cycle: 3,
          revision: 5,
          monitoringRevision: 9,
          monitoringFailureFingerprint: "SOURCE:MISSING",
          kind: "NEEDS_ADAPTER",
          providerFamilyKey: "SOURCE_MISSING",
          failureClass: "MISSING_SOURCE",
          failureFingerprint: "SOURCE:MISSING",
          providerSnapshotFingerprint,
          attemptLedgerFingerprint,
          playbookConclusion: "INCOMPLETE",
          latestProbeAt: historicalProbeAt.toISOString(),
          latestDiscoveryAt: historicalDiscoveryAt.toISOString(),
        },
      ],
    });
    const closeout = {
      outcome: "needs_human",
      derivedOutcome: "needs_human",
      terminalCount: 0,
      restoredCount: 0,
      finalDispositionCount: 0,
      retryCount: 0,
      needsHumanCount: 1,
      endpointCount: 1,
      automationStalledCount: 1,
      exhaustedEndpointCount: 0,
      failureDomain: "SLA",
      verificationWatchMode: "ENDPOINT",
      reason: "stale_endpoint_ownership_released",
    };
    const ownerNotes = JSON.stringify({
      schemaVersion: 1,
      lifecycle: "closeout",
      status: "PARTIAL",
      outcome: "needs_human",
      derivedOutcome: "needs_human",
      reason: "stale_endpoint_ownership_released",
      endpointCount: 1,
      automationStalledCount: 1,
      exhaustedEndpointCount: 0,
      failureDomain: "SLA",
      verificationWatchMode: "ENDPOINT",
      terminalCount: 0,
      restoredCount: 0,
      finalDispositionCount: 0,
      retryCount: 0,
      needsHumanCount: 1,
    });
    const monitoringEvents = [
      {
        incidentId: "incident-campaign",
        eventType: "HUMAN_REVIEW_REQUESTED",
        source: "RECOVERY_CRON",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: parkedAt,
        audit: {
          cycle: 4,
          customerState: "NEEDS_HUMAN_REVIEW",
          playbookConclusion: "INCOMPLETE",
          playbookExhausted: false,
          automationStalled: true,
          parkedUntilMaterialChange: true,
          nextStage: "OFFICIAL_IDENTITY",
          campaign: {
            kind: "PARKED_COHORT",
            runId: "campaign-run-1",
            membershipDigest: campaignAudit.membershipDigest,
            cycle: 4,
          },
          customerDataIncluded: false,
        },
      },
      {
        incidentId: "incident-campaign",
        eventType: "AUTOMATION_ATTEMPTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "SOURCE:MISSING",
        readPath: "BOUNDED_RECOVERY_PLAYBOOK",
        occurredAt: attemptedAt,
        audit: {
          providerFamilyKey: "SOURCE_MISSING",
          maxCourses: 5,
          serializedWriterLane: true,
          campaignKind: "PARKED_COHORT",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          cycle: 4,
          customerDataIncluded: false,
        },
      },
      {
        incidentId: "incident-campaign",
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        failureFingerprint: "SOURCE:MISSING",
        readPath: null,
        occurredAt: admittedAt,
        audit: {
          action: "parked_cohort_admission",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: campaignAudit.membershipDigest,
          priorCycle: 3,
          cycle: 4,
          capturedIncidentRevision: 5,
          capturedMonitoringRevision: 9,
          preservesPriorAttemptEvents: true,
          customerDataIncluded: false,
        },
      },
    ];
    const batchIncidents = [
      {
        id: "batch-entry-stale",
        batchId: "batch-stale",
        incidentId: "incident-campaign",
        courseId: "course-1",
        cycle: 4,
        result: "NEEDS_HUMAN",
        preProbeId: "probe-historical",
        postProbeId: null,
        proofSnapshot: null,
        verifiedIncidentUpdatedAt: null,
        verifiedAt: null,
        createdAt: attemptedAt,
        updatedAt: parkedAt,
        batch: {
          id: "batch-stale",
          status: "PARTIAL",
          revision: 2,
          ownerAutomationRunId: "owner-run-stale",
          baseSha: "release-old",
          releaseSha: null,
          deployedAt: null,
          recheckDispatchKey: null,
          recheckDispatchStartedAt: null,
          recheckDispatchedAt: null,
          completedAt: parkedAt,
          updatedAt: parkedAt,
          summary: {
            selectedIncidentCount: 1,
            campaign: {
              kind: "PARKED_COHORT",
              attempts: [
                {
                  courseRef: createHash("sha256")
                    .update("course-1")
                    .digest("hex")
                    .slice(0, 24),
                  runId: "campaign-run-1",
                  membershipDigest: campaignAudit.membershipDigest,
                  cycle: 4,
                },
              ],
            },
            closeout,
          },
          ownerAutomationRun: {
            id: "owner-run-stale",
            promptVersion: COURSE_SUPPORT_RESPONDER_PROMPT_VERSION,
            kind: "COURSE_SUPPORT",
            status: "COMPLETED",
            runtimeVersion: "release-old",
            completedAt: parkedAt,
            outcome: "needs_human",
            notes: ownerNotes,
          },
        },
        verificationRequests: [],
      },
    ];
    const assessment =
      assessParkedCourseCampaignRequestlessStaleOwnershipRecovery({
        captured: campaignAudit.members[0]!,
        current: {
          courseId: "course-1",
          incidentId: "incident-campaign",
          cycle: 4,
          revision: 12,
          monitoringRevision: 16,
          monitoringFailureFingerprint: "SOURCE:MISSING",
          kind: "NEEDS_ADAPTER",
          providerFamilyKey: "SOURCE_MISSING",
          failureClass: "MISSING_SOURCE",
          failureFingerprint: "SOURCE:MISSING",
          providerSnapshotFingerprint,
          attemptLedgerFingerprint,
          playbookConclusion: "INCOMPLETE",
          latestProbeAt: historicalProbeAt.toISOString(),
          latestDiscoveryAt: historicalDiscoveryAt.toISOString(),
          zeroExecutionEvidence: {
            latestProbe: {
              id: "probe-historical",
              courseId: "course-1",
              observedAt: historicalProbeAt,
            },
            latestDiscovery: {
              id: "discovery-historical",
              courseId: "course-1",
              createdAt: historicalDiscoveryAt,
            },
            latestProbeTimestampRowCount: 1,
            latestDiscoveryTimestampRowCount: 1,
            monitoringEvents,
            batchIncidents,
            playbookAssessment: {
              valid: true,
              version: 1,
              cycle: 4,
              conclusion: "INCOMPLETE",
              completedStages: [],
              nextStage: "OFFICIAL_IDENTITY",
              invalidReason: null,
            },
          },
        },
        capturedAt,
        campaignRunId: "campaign-run-1",
        campaignMembershipDigest: campaignAudit.membershipDigest,
        currentRuntimeVersion: "release-current",
      });
    expect(assessment).not.toBeNull();
    const baseIncident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 4,
      revision: 12,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      attemptCount: 8,
      lastAttemptAt: attemptedAt,
      confirmedAt: admittedAt,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents,
      batchIncidents,
      course: {
        ...providerCourse,
        probes: [
          {
            id: "probe-historical",
            courseId: "course-1",
            observedAt: historicalProbeAt,
          },
        ],
        automationDiscoveries: [
          {
            id: "discovery-historical",
            courseId: "course-1",
            createdAt: historicalDiscoveryAt,
          },
        ],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 16,
          failureFingerprint: "SOURCE:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: 4,
      expectedRevision: 12,
      expectedMonitoringRevision: 16,
      capturedRevision: 5,
      capturedMonitoringRevision: 9,
      capturedCycle: 3,
      campaignCapturedAt: campaignAudit.capturedAt,
      admissionMode:
        "PARKED_COHORT_REQUESTLESS_STALE_OWNERSHIP_RECOVERY" as const,
      expectedSameCycleRecoveryHistoryDigest: assessment!.historyDigest,
      expectedPlaybookNextStage: "OFFICIAL_IDENTITY",
      expectedPlaybookCompletedStageCount: 0,
      currentRuntimeVersion: "release-current",
      capturedKind: "NEEDS_ADAPTER" as const,
      capturedProviderFamilyKey: "SOURCE_MISSING",
      expectedKind: "NEEDS_ADAPTER" as const,
      expectedFailureClass: "MISSING_SOURCE" as const,
      expectedLatestProbeAt: historicalProbeAt.toISOString(),
      expectedLatestDiscoveryAt: historicalDiscoveryAt.toISOString(),
      expectedLatestProbeId: "probe-historical",
      expectedLatestDiscoveryId: "discovery-historical",
      expectedProviderFamilyKey: "SOURCE_MISSING",
      expectedFailureFingerprint: "SOURCE:MISSING",
      expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
      expectedProviderSnapshotFingerprint: providerSnapshotFingerprint,
      expectedAttemptLedgerFingerprint: attemptLedgerFingerprint,
      expectedPlaybookConclusion: "INCOMPLETE",
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: campaignAudit.membershipDigest,
      now: recoveredAt,
    };
    const campaignRun = {
      promptVersion: PARKED_COURSE_CAMPAIGN_PROMPT_VERSION,
      status: "RUNNING",
      completedAt: null,
      audit: campaignAudit,
    };
    transactionMocks.automationRun.findUnique.mockResolvedValue(campaignRun);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    const historicalProbe = {
      id: "probe-historical",
      courseId: "course-1",
      observedAt: historicalProbeAt,
    };
    const historicalDiscovery = {
      id: "discovery-historical",
      courseId: "course-1",
      createdAt: historicalDiscoveryAt,
    };
    transactionMocks.courseProbe.findFirst.mockResolvedValue(historicalProbe);
    transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(
      historicalDiscovery,
    );

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toMatchObject({ admitted: true, cycle: 4 });
    const update =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(update.data).toMatchObject({
      status: "AUTO_INVESTIGATING",
      nextAttemptAt: recoveredAt,
    });
    for (const preserved of [
      "cycle",
      "attemptLedger",
      "attemptCount",
      "confirmedAt",
      "lastAttemptAt",
    ]) {
      expect(update.data).not.toHaveProperty(preserved);
    }
    expect(transactionMocks.courseSupportBatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "batch-stale",
          releaseSha: null,
          deployedAt: null,
          recheckDispatchedAt: null,
          updatedAt: parkedAt,
        }),
        data: {
          revision: { increment: 0 },
          updatedAt: parkedAt,
        },
      }),
    );
    expect(
      transactionMocks.courseSupportBatchIncident.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "batch-entry-stale",
          preProbeId: "probe-historical",
          postProbeId: null,
          verifiedAt: null,
        }),
      }),
    );

    const [probeLockQuery] = transactionMocks.$queryRaw.mock.calls[0] as [
      { strings: readonly string[]; values: unknown[] },
    ];
    expect(probeLockQuery.strings.join("")).toContain('FROM "CourseProbe"');
    expect(probeLockQuery.strings.join("")).toContain("FOR UPDATE");
    expect(probeLockQuery.values).toEqual([
      historicalProbe.id,
      historicalProbe.courseId,
      historicalProbeAt,
    ]);
    const discoveryLock = transactionMocks.$queryRaw.mock.calls.find(
      ([query]) =>
        (query as { strings?: readonly string[] }).strings
          ?.join("")
          .includes('FROM "CourseAutomationDiscovery"'),
    );
    expect(discoveryLock?.[0].values).toEqual([
      historicalDiscovery.id,
      historicalDiscovery.courseId,
      historicalDiscoveryAt,
    ]);
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          audit: expect.objectContaining({
            action: "parked_cohort_requestless_stale_ownership_recovery",
            admissionMode: "PARKED_COHORT_REQUESTLESS_STALE_OWNERSHIP_RECOVERY",
            abandonedBaseRuntime: "release-old",
            recoveryRuntimeVersion: "release-current",
            requestCount: 0,
            releaseEvidenceAbsent: true,
            executionEvidenceAbsent: true,
            preservesAttemptLedger: true,
            preservesAttemptCounts: true,
            preservesAttemptTimestamps: true,
            preservesImmutableCampaignAudit: true,
            campaign: {
              kind: "PARKED_COHORT",
              runId: "campaign-run-1",
              membershipDigest: campaignAudit.membershipDigest,
              cycle: 4,
            },
          }),
        }),
      }),
    );

    const raceControls = [
      () =>
        transactionMocks.automationRun.updateMany.mockResolvedValueOnce({
          count: 0,
        }),
      () =>
        transactionMocks.courseSupportBatch.updateMany.mockResolvedValueOnce({
          count: 0,
        }),
      () =>
        transactionMocks.courseSupportBatchIncident.updateMany.mockResolvedValueOnce(
          { count: 0 },
        ),
      () =>
        transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValueOnce(
          {
            id: "unexpected-entry",
          },
        ),
      () =>
        transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValueOnce(
          {
            id: "late-request",
          },
        ),
      () =>
        transactionMocks.courseProbe.findFirst.mockResolvedValueOnce({
          ...historicalProbe,
          id: "probe-new",
          observedAt: new Date("2026-08-20T12:45:00.000Z"),
        }),
      () =>
        transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValueOnce(
          {
            ...historicalDiscovery,
            id: "discovery-newer",
            createdAt: new Date("2026-08-20T12:45:00.000Z"),
          },
        ),
      () =>
        transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValueOnce(
          {
            ...historicalDiscovery,
            id: "discovery-same-time-substitute",
          },
        ),
      () =>
        transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValueOnce(
          null,
        ),
      () =>
        transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValueOnce(
          { ...historicalDiscovery, courseId: "course-other" },
        ),
      () =>
        transactionMocks.$queryRaw
          .mockResolvedValueOnce([historicalProbe])
          .mockResolvedValueOnce([
            historicalDiscovery,
            {
              ...historicalDiscovery,
              id: "discovery-same-time-sibling",
            },
          ]),
      () => transactionMocks.$queryRaw.mockResolvedValueOnce([]),
    ];
    for (const arrangeRace of raceControls) {
      vi.clearAllMocks();
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
        baseIncident,
      );
      transactionMocks.automationRun.findUnique.mockResolvedValue(campaignRun);
      transactionMocks.automationRun.updateMany.mockResolvedValue({ count: 1 });
      transactionMocks.courseSupportBatch.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseSupportBatchIncident.updateMany.mockResolvedValue({
        count: 1,
      });
      transactionMocks.courseSupportBatchIncident.findFirst.mockResolvedValue(
        null,
      );
      transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue(null);
      transactionMocks.courseProbe.findFirst.mockResolvedValue(historicalProbe);
      transactionMocks.courseAutomationDiscovery.findFirst.mockResolvedValue(
        historicalDiscovery,
      );
      transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValue(
        null,
      );
      arrangeRace();
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
    }

    vi.clearAllMocks();
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    transactionMocks.automationRun.findUnique.mockResolvedValue({
      ...campaignRun,
      status: "COMPLETED",
      completedAt: recoveredAt,
    });
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
  });

  it("retries exact requestless operator material-change orchestration without resetting its cycle", async () => {
    prismaMocks.$transaction.mockReset();
    const recoveredAt = new Date("2026-08-20T13:00:00.000Z");
    const operatorAt = new Date("2026-08-20T12:10:00.000Z");
    const handoffAt = new Date("2026-08-20T12:20:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const courseRef = createHash("sha256")
      .update("course-1")
      .digest("hex")
      .slice(0, 24);
    const providerCourse = {
      timeZone: "America/New_York",
      website: "https://official.example",
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const providerSnapshotFingerprint =
      buildCourseSupportProviderSnapshotFingerprint(providerCourse);
    const batchIncidents = [1, 2].map((attemptsCompleted) => ({
      id: `batch-orchestration-${attemptsCompleted}`,
      cycle: 5,
      result: attemptsCompleted === 1 ? "RETRY_SCHEDULED" : "NEEDS_HUMAN",
      batch: {
        baseSha: "release-old",
        releaseSha: "release-old",
        completedAt: new Date(`2026-08-20T12:2${attemptsCompleted}:00.000Z`),
        summary: {
          closeout: {
            remediationAttempts: [
              {
                courseRef,
                runtimeVersion: "release-old",
                consumed: false,
                countsTowardOperationalNoProgress: false,
                executionEvidence: {
                  deploymentRecorded: false,
                  postProbeRecorded: false,
                  providerAttemptRecorded: false,
                  playbookAttemptRecorded: false,
                  terminalResultRecorded: false,
                  providerExecutionStarted: false,
                },
                operationalRetry: {
                  attemptsCompleted,
                  exhausted: attemptsCompleted > 1,
                  reason:
                    attemptsCompleted > 1
                      ? "OPERATIONAL_RETRY_BUDGET_EXHAUSTED"
                      : "OPERATIONAL_RETRY_AVAILABLE",
                },
              },
            ],
          },
        },
      },
      verificationRequests: [],
    }));
    const history = assessParkedCourseCampaignSameCycleRecoveryHistory({
      courseId: "course-1",
      cycle: 5,
      entries: batchIncidents,
      requireOrchestrationOnly: true,
    });
    expect(history).not.toBeNull();
    const baseIncident = {
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 5,
      revision: 12,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger: { version: 1, events: [] },
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents: [
        {
          incidentId: "incident-campaign",
          eventType: "HUMAN_REVIEW_REQUESTED",
          source: "RECOVERY_CRON",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: parkedAt,
          audit: {
            cycle: 5,
            customerState: "NEEDS_HUMAN_REVIEW",
            parkedUntilMaterialChange: true,
            automationStalled: true,
            playbookExhausted: false,
            operationalRetryBudgetExhausted: true,
          },
        },
        {
          incidentId: "incident-campaign",
          eventType: "REVALIDATION_REQUESTED",
          source: "OPERATOR_CLI",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: operatorAt,
          audit: {
            reason: "AUTOMATION_STALLED_PROVIDER_EVIDENCE_CHANGED",
            priorCycle: 3,
            cycle: 4,
            priorProviderFamilyKey: "SOURCE_MISSING",
            providerFamilyKey: "SOURCE_MISSING",
            changedFields: ["website"],
            evidenceFingerprint: providerSnapshotFingerprint,
            customerDataIncluded: false,
          },
        },
        {
          incidentId: "incident-campaign",
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: handoffAt,
          audit: {
            providerFamilyHandoff: true,
            priorCycle: 4,
            cycle: 5,
            claimedProviderSnapshotFingerprint: providerSnapshotFingerprint,
            observedProviderSnapshotFingerprint: providerSnapshotFingerprint,
            priorProviderFamilyKey: "SOURCE_MISSING",
            providerFamilyKey: "SOURCE_MISSING",
            priorFailureFingerprint: "SOURCE:MISSING",
            failureFingerprint: "SOURCE:MISSING",
            customerDataIncluded: false,
          },
        },
      ],
      batchIncidents,
      course: {
        ...providerCourse,
        probes: [],
        automationDiscoveries: [],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 16,
          failureFingerprint: "SOURCE:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    };
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: 5,
      expectedRevision: 12,
      expectedMonitoringRevision: 16,
      capturedRevision: 5,
      capturedMonitoringRevision: 9,
      capturedCycle: 3,
      campaignCapturedAt: "2026-08-20T12:00:00.000Z",
      admissionMode: "CURRENT_CYCLE_ORCHESTRATION_RECOVERY" as const,
      expectedSameCycleRecoveryHistoryDigest: history!.historyDigest,
      expectedPlaybookNextStage: "OFFICIAL_IDENTITY",
      expectedPlaybookCompletedStageCount: 0,
      currentRuntimeVersion: "release-current",
      capturedKind: "NEEDS_ADAPTER" as const,
      capturedProviderFamilyKey: "SOURCE_MISSING",
      expectedKind: "NEEDS_ADAPTER" as const,
      expectedFailureClass: "MISSING_SOURCE" as const,
      expectedLatestProbeAt: null,
      expectedLatestDiscoveryAt: null,
      expectedProviderFamilyKey: "SOURCE_MISSING",
      expectedFailureFingerprint: "SOURCE:MISSING",
      expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
      expectedProviderSnapshotFingerprint: providerSnapshotFingerprint,
      expectedAttemptLedgerFingerprint:
        createParkedCourseCampaignAttemptLedgerFingerprint({
          version: 1,
          events: [],
        }),
      expectedPlaybookConclusion: "INCOMPLETE",
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: "a".repeat(64),
      now: recoveredAt,
    };
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toMatchObject({ admitted: true, cycle: 5 });
    const update =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(update.data).toMatchObject({
      status: "AUTO_INVESTIGATING",
      nextAttemptAt: recoveredAt,
    });
    expect(update.data).not.toHaveProperty("cycle");
    expect(update.data).not.toHaveProperty("attemptCount");
    expect(update.data).not.toHaveProperty("attemptLedger");
    expect(update.data).not.toHaveProperty("confirmedAt");
    expect(
      transactionMocks.courseSupportVerificationRequest.findFirst,
    ).toHaveBeenCalledTimes(2);
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          audit: expect.objectContaining({
            action: "parked_cohort_current_cycle_orchestration_recovery",
            admissionMode: "CURRENT_CYCLE_ORCHESTRATION_RECOVERY",
            preservesOperatorEvidence: true,
          }),
        }),
      }),
    );

    transactionMocks.courseSupportIncident.updateMany.mockClear();
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      ...baseIncident,
      monitoringEvents: [
        {
          incidentId: "incident-campaign",
          eventType: "REVALIDATION_REQUESTED",
          source: "COURSE_SUPPORT_RESPONDER",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: recoveredAt,
          audit: {
            action: "parked_cohort_current_cycle_orchestration_recovery",
            campaignRunId: "campaign-run-1",
            cycle: 5,
          },
        },
        ...baseIncident.monitoringEvents,
      ],
    });
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();

    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(
      baseIncident,
    );
    transactionMocks.courseSupportVerificationRequest.findFirst.mockResolvedValueOnce(
      {
        id: "late-request",
      },
    );
    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        input,
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
  });

  it("fails campaign admission closed when captured evidence changed", async () => {
    prismaMocks.$transaction.mockReset();
    const escalatedAt = new Date("2026-08-19T12:00:00.000Z");
    const providerCourse = {
      timeZone: "America/New_York",
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 3,
      revision: 7,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger: null,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents: [
        {
          incidentId: "incident-campaign",
          eventType: "HUMAN_REVIEW_REQUESTED",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: escalatedAt,
          audit: {
            cycle: 3,
            customerState: "NEEDS_HUMAN_REVIEW",
            parkedUntilMaterialChange: true,
            automationStalled: true,
          },
        },
      ],
      course: {
        ...providerCourse,
        probes: [{ observedAt: new Date("2026-08-20T13:00:00.000Z") }],
        automationDiscoveries: [],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 11,
          failureFingerprint: "SOURCE:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    });

    await expect(
      reopenParkedCourseForResponderCampaignInTransaction(
        transactionMocks as never,
        {
          courseId: "course-1",
          incidentId: "incident-campaign",
          expectedCycle: 3,
          expectedRevision: 7,
          expectedMonitoringRevision: 11,
          capturedRevision: 7,
          capturedMonitoringRevision: 11,
          expectedKind: "NEEDS_ADAPTER",
          expectedFailureClass: "MISSING_SOURCE",
          expectedLatestProbeAt: "2026-08-19T13:00:00.000Z",
          expectedLatestDiscoveryAt: null,
          expectedProviderFamilyKey: "SOURCE_MISSING",
          expectedFailureFingerprint: "SOURCE:MISSING",
          expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
          expectedProviderSnapshotFingerprint:
            buildCourseSupportProviderSnapshotFingerprint(providerCourse),
          expectedAttemptLedgerFingerprint:
            createParkedCourseCampaignAttemptLedgerFingerprint(null),
          expectedPlaybookConclusion: "INCOMPLETE",
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: "a".repeat(64),
        },
      ),
    ).resolves.toEqual({ admitted: false });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("fails campaign admission closed on provider, ledger, or decision changes", async () => {
    prismaMocks.$transaction.mockReset();
    const escalatedAt = new Date("2026-08-19T12:00:00.000Z");
    const latestProbeAt = new Date("2026-08-19T13:00:00.000Z");
    const latestDiscoveryAt = new Date("2026-08-19T14:00:00.000Z");
    const capturedProviderCourse = {
      timeZone: "America/New_York",
      website: null,
      detectedBookingUrl: null,
      detectedPlatform: "UNKNOWN" as const,
      providerFamilyKey: "SOURCE_MISSING",
      bookingMethod: "UNKNOWN" as const,
      bookingWindowDaysAhead: null,
      bookingWindowEvidenceUrl: null,
      bookingReleaseTimeLocal: null,
      bookingWindowSource: null,
      bookingWindowConfidence: null,
      automationEligibility: "UNKNOWN" as const,
      automationReason: "NONE" as const,
      monitoringMode: "STANDARD" as const,
      bookingAccessMode: "UNKNOWN",
      isPublic: true,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
      bookingMetadata: null,
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    };
    const makeIncident = () => ({
      id: "incident-campaign",
      courseId: "course-1",
      cycle: 3,
      revision: 9,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      attemptLedger: null,
      humanReviewReason: "AUTOMATION_STALLED",
      activeRealSearchCount: 0,
      activeBatchId: null,
      nextAttemptAt: null,
      escalatedAt,
      resolution: null,
      resolvedAt: null,
      resolutionMessage: null,
      resolutionNotifiedAt: null,
      decisionActorId: null,
      decisionAt: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      monitoringEvents: [
        {
          incidentId: "incident-campaign",
          eventType: "HUMAN_REVIEW_REQUESTED",
          failureFingerprint: "SOURCE:MISSING",
          occurredAt: escalatedAt,
          audit: {
            cycle: 3,
            customerState: "NEEDS_HUMAN_REVIEW",
            parkedUntilMaterialChange: true,
            automationStalled: true,
          },
        },
      ],
      course: {
        ...capturedProviderCourse,
        probes: [{ observedAt: latestProbeAt }],
        automationDiscoveries: [{ createdAt: latestDiscoveryAt }],
        preferences: [],
        monitoringStatus: {
          state: "ENGINEERING_VERIFICATION_NEEDED",
          revision: 13,
          failureFingerprint: "SOURCE:MISSING",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
        },
      },
    });
    const input = {
      courseId: "course-1",
      incidentId: "incident-campaign",
      expectedCycle: 3,
      expectedRevision: 9,
      expectedMonitoringRevision: 13,
      capturedRevision: 7,
      capturedMonitoringRevision: 11,
      expectedKind: "NEEDS_ADAPTER" as const,
      expectedFailureClass: "MISSING_SOURCE" as const,
      expectedLatestProbeAt: latestProbeAt.toISOString(),
      expectedLatestDiscoveryAt: latestDiscoveryAt.toISOString(),
      expectedProviderFamilyKey: "SOURCE_MISSING",
      expectedFailureFingerprint: "SOURCE:MISSING",
      expectedMonitoringFailureFingerprint: "SOURCE:MISSING",
      expectedProviderSnapshotFingerprint:
        buildCourseSupportProviderSnapshotFingerprint(capturedProviderCourse),
      expectedAttemptLedgerFingerprint:
        createParkedCourseCampaignAttemptLedgerFingerprint(null),
      expectedPlaybookConclusion: "INCOMPLETE",
      campaignRunId: "campaign-run-1",
      campaignMembershipDigest: "a".repeat(64),
    };

    for (const changed of [
      {
        incident: {
          ...makeIncident(),
          course: {
            ...makeIncident().course,
            website: "https://changed.example",
          },
        },
      },
      {
        incident: {
          ...makeIncident(),
          course: {
            ...makeIncident().course,
            monitoringStatus: {
              ...makeIncident().course.monitoringStatus,
              failureFingerprint: "SOURCE:CHANGED",
            },
          },
        },
      },
      {
        incident: {
          ...makeIncident(),
          attemptLedger: { version: 1, events: [] },
        },
      },
      {
        incident: {
          ...makeIncident(),
          decisionAt: new Date("2026-08-20T11:00:00.000Z"),
        },
      },
    ]) {
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValueOnce(
        changed.incident,
      );
      await expect(
        reopenParkedCourseForResponderCampaignInTransaction(
          transactionMocks as never,
          input,
        ),
      ).resolves.toEqual({ admitted: false });
    }

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("defers an active campaign member and reopens the same non-campaign endpoint without resetting playbook evidence", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const deadlineAt = new Date("2026-08-20T12:20:00.000Z");
    const parkedAt = new Date("2026-08-20T12:30:00.000Z");
    const now = new Date("2026-08-20T13:00:00.000Z");
    const attemptLedger = {
      version: 1,
      events: [
        {
          sequence: 1,
          cycle: 4,
          stage: "OFFICIAL_IDENTITY",
          transition: "NOT_APPLICABLE",
          readPath: "OFFICIAL_IDENTITY",
          evidenceKind: "TOOLING",
          observedAt: "2026-08-20T12:05:00.000Z",
          failureFingerprint: "SOURCE:MISSING",
          runtimeVersion: "release-old",
          skipReason: "NO_PROVIDER_METADATA",
        },
      ],
    };
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-stalled",
      courseId: "course-1",
      cycle: 4,
      confirmedAt: new Date("2026-08-20T12:00:00.000Z"),
      revision: 9,
      status: "NEEDS_HUMAN",
      attemptLedger,
      kind: "NEEDS_ADAPTER",
      failureClass: "MISSING_SOURCE",
      failureFingerprint: "SOURCE:MISSING",
      humanReviewReason: "AUTOMATION_STALLED",
      escalatedAt: parkedAt,
      escalationDeadlineAt: deadlineAt,
      activeRealSearchCount: 0,
      attemptCount: 6,
      activeBatchId: null,
      activeBatch: null,
      nextAttemptAt: null,
      nextReminderAt: parkedAt,
      resolution: null,
      resolvedAt: null,
      lastSeenAt: new Date("2026-08-20T12:25:00.000Z"),
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "ENGINEERING_VERIFICATION_NEEDED",
      stateChangedAt: parkedAt,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 13,
    });
    transactionMocks.course.findUnique.mockResolvedValue({
      bookingAccessMode: "UNKNOWN",
      automationReason: "NONE",
    });
    transactionMocks.courseProbe.findFirst.mockResolvedValue(null);
    transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue({
      incidentId: "incident-stalled",
      eventType: "HUMAN_REVIEW_REQUESTED",
      occurredAt: parkedAt,
      audit: {
        cycle: 4,
        customerState: "NEEDS_HUMAN_REVIEW",
        parkedUntilMaterialChange: true,
        automationStalled: true,
        playbookExhausted: false,
        nextStage: "TYPED_ADAPTER",
        escalationDeadlineAt: deadlineAt.toISOString(),
      },
    });
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue(null);

    transactionMocks.automationRun.findMany.mockResolvedValueOnce([
      {
        audit: createParkedCourseCampaignAudit({
          expectedCount: 1,
          capturedAt: new Date("2026-08-20T11:00:00.000Z"),
          members: [
            {
              courseId: "course-1",
              incidentId: "incident-stalled",
              cycle: 4,
              revision: 9,
              monitoringRevision: 13,
              monitoringFailureFingerprint: "SOURCE:MISSING",
              kind: "NEEDS_ADAPTER",
              providerFamilyKey: "SOURCE_MISSING",
              failureClass: "MISSING_SOURCE",
              failureFingerprint: "SOURCE:MISSING",
              providerSnapshotFingerprint: "a".repeat(64),
              attemptLedgerFingerprint: "b".repeat(64),
              playbookConclusion: "INCOMPLETE",
              latestProbeAt: null,
              latestDiscoveryAt: null,
            },
          ],
        }),
      },
    ]);

    await expect(
      reconcileCourseMonitoringDeadline({
        courseId: "course-1",
        now,
        source: "RECOVERY_CRON",
      }),
    ).resolves.toEqual({
      outcome: "RETAINED_PARKED",
      incidentId: "incident-stalled",
      parkedUntilMaterialChange: true,
    });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();

    transactionMocks.automationRun.findMany.mockResolvedValueOnce([
      {
        audit: { schemaVersion: 999, campaignKind: "PARKED_COHORT" },
      },
    ]);
    await expect(
      reconcileCourseMonitoringDeadline({
        courseId: "course-1",
        now,
        source: "RECOVERY_CRON",
      }),
    ).resolves.toEqual({
      outcome: "RETAINED_PARKED",
      incidentId: "incident-stalled",
      parkedUntilMaterialChange: true,
    });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();

    await expect(
      reconcileCourseMonitoringDeadline({
        courseId: "course-1",
        now,
        source: "RECOVERY_CRON",
      }),
    ).resolves.toEqual({ outcome: "RETRYING", incidentId: "incident-stalled" });
    const update =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0]?.[0];
    expect(update.data).toMatchObject({
      status: "AUTO_INVESTIGATING",
      humanReviewReason: null,
      nextAttemptAt: now,
    });
    expect(update.data.escalationDeadlineAt).toEqual(
      new Date("2026-08-20T13:30:00.000Z"),
    );
    expect(update.data).not.toHaveProperty("cycle");
    expect(update.data).not.toHaveProperty("attemptLedger");
    expect(update.data).not.toHaveProperty("attemptCount");
    expect(update.data).not.toHaveProperty("confirmedAt");
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          audit: expect.objectContaining({
            action: "resume_incomplete_automation_stalled_playbook",
            cycle: 4,
            nextStage: "TYPED_ADAPTER",
            preservesAttemptLedger: true,
            preservesAttemptCount: true,
            preservesOperatorEvidence: true,
          }),
        }),
      }),
    );

    transactionMocks.courseSupportIncident.updateMany.mockClear();
    transactionMocks.courseMonitoringStatus.updateMany.mockClear();
    transactionMocks.courseMonitoringEvent.create.mockClear();
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue({
      id: "prior-recovery",
    });
    await expect(
      reconcileCourseMonitoringDeadline({
        courseId: "course-1",
        now,
        source: "RECOVERY_CRON",
      }),
    ).resolves.toEqual({
      outcome: "RETAINED_PARKED",
      incidentId: "incident-stalled",
    });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("retries a write conflict and serializes writes by course", async () => {
    await expect(
      recordCourseMonitoringSuccess({
        courseId: "course-1",
        outcome: "NO_MATCH",
        providerObservedAt: new Date("2026-07-27T15:45:00.000Z"),
        now: new Date("2026-07-27T15:45:00.000Z"),
      }),
    ).resolves.toMatchObject({
      courseId: "course-1",
      state: "HEALTHY",
      revision: 8,
    });

    expect(prismaMocks.$transaction).toHaveBeenCalledTimes(2);
    expect(prismaMocks.$transaction).toHaveBeenLastCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: "ReadCommitted",
        timeout: 15_000,
      }),
    );
    expect(transactionMocks.$queryRawUnsafe).toHaveBeenCalledWith(
      `WITH acquired AS MATERIALIZED (
       SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))
     )
     SELECT true AS locked FROM acquired`,
      "course-monitoring:course-1",
    );
  });

  it.each([
    {
      provenance: "original admission",
      action: "parked_cohort_admission",
    },
    {
      provenance: "descendant recovery",
      action: "parked_cohort_descendant_incomplete_playbook_recovery",
      zeroProgress: false,
    },
    {
      provenance: "zero-progress descendant recovery",
      action: "parked_cohort_descendant_incomplete_playbook_recovery",
      zeroProgress: true,
    },
    {
      provenance: "post-marker incomplete-playbook recovery",
      action: "parked_cohort_post_marker_incomplete_playbook_recovery",
      zeroProgress: false,
    },
    {
      provenance: "requestless stale-ownership recovery",
      action: "parked_cohort_requestless_stale_ownership_recovery",
      zeroProgress: false,
    },
    {
      provenance: "same-identity +2 incomplete-playbook recovery",
      action:
        "parked_cohort_same_identity_material_change_incomplete_playbook_recovery",
      zeroProgress: false,
    },
  ])(
    "closes an unclaimed automatic incident with $provenance campaign provenance",
    async ({ action, zeroProgress = false }) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const succeededAt = new Date("2026-07-27T15:45:00.000Z");
      const runtimeSha = "d".repeat(40);
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state: "AUTO_INVESTIGATING",
        consecutiveFailures: 1,
        failureFingerprint: "SOURCE:UNKNOWN",
        firstDegradedAt: new Date("2026-07-27T15:40:00.000Z"),
        nextAutomaticAttemptAt: succeededAt,
        revalidationRequestedAt: null,
        revision: 3,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-1",
        cycle: 5,
        confirmedAt: new Date("2026-07-27T15:40:00.000Z"),
        status: "AUTO_INVESTIGATING",
        activeBatchId: null,
        revision: 4,
      });
      transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue({
        occurredAt: new Date("2026-07-27T15:44:00.000Z"),
        audit: {
          action,
          ...(action ===
          "parked_cohort_post_marker_incomplete_playbook_recovery"
            ? {
                admissionMode: "POST_MARKER_INCOMPLETE_PLAYBOOK_RECOVERY",
                sameCycleRecoveryHistoryDigest: "b".repeat(64),
                priorRecoveryMarkerDigest: "c".repeat(64),
                priorRecoveryRuntimeVersion: "a".repeat(40),
                recoveryRuntimeVersion: "b".repeat(40),
                failedRuntimeVersions: ["a".repeat(40)],
                postMarkerHistoryDigest: "c".repeat(64),
                postMarkerBatchCount: 1,
                postMarkerRequestCount: 0,
                providerSnapshotFingerprint: "d".repeat(64),
                attemptLedgerFingerprint: "e".repeat(64),
                batchCount: 2,
                startedRequestCount: 1,
                playbookCompletedStageCount: 4,
                playbookNextStage: "RENDERED_BROWSER_DISCOVERY",
                supersededEndpointId: "endpoint-post-marker",
                supersededEndpointAt: "2026-07-27T15:43:00.000Z",
                customerDataIncluded: false,
                preservesOperatorEvidence: true,
                sameCycleRecovery: true,
                oneShot: true,
                preservesAttemptLedger: true,
                preservesAttemptCounts: true,
                preservesAttemptTimestamps: true,
                preservesImmutableCampaignAudit: true,
                campaign: {
                  kind: "PARKED_COHORT",
                  runId: "campaign-run-1",
                  membershipDigest: "a".repeat(64),
                  cycle: 5,
                },
              }
            : action === "parked_cohort_descendant_incomplete_playbook_recovery"
              ? {
                  admissionMode: "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY",
                  descendantLineageDigest: "b".repeat(64),
                  descendantHandoffCount: 1,
                  sameCycleRecoveryHistoryDigest: "c".repeat(64),
                  providerSnapshotFingerprint: "d".repeat(64),
                  attemptLedgerFingerprint: "e".repeat(64),
                  batchCount: 1,
                  startedRequestCount: zeroProgress ? 0 : null,
                  playbookCompletedStageCount: zeroProgress ? 0 : 5,
                  playbookNextStage: zeroProgress
                    ? "OFFICIAL_IDENTITY"
                    : "BROWSER_ADAPTER_RETRY",
                  ...(zeroProgress
                    ? {
                        requestCount: 0,
                        zeroProgressOrchestrationOnly: true,
                        releaseEvidenceAbsent: true,
                        executionEvidenceAbsent: true,
                      }
                    : {}),
                  customerDataIncluded: false,
                  preservesOperatorEvidence: true,
                  sameCycleRecovery: true,
                  oneShot: true,
                  preservesAttemptLedger: true,
                  preservesAttemptCounts: true,
                  preservesAttemptTimestamps: true,
                  preservesImmutableCampaignAudit: true,
                  campaign: {
                    kind: "PARKED_COHORT",
                    runId: "campaign-run-1",
                    membershipDigest: "a".repeat(64),
                    cycle: 5,
                  },
                }
              : action === "parked_cohort_requestless_stale_ownership_recovery"
                ? {
                    admissionMode:
                      "PARKED_COHORT_REQUESTLESS_STALE_OWNERSHIP_RECOVERY",
                    sameCycleRecoveryHistoryDigest: "b".repeat(64),
                    abandonedBaseRuntime: "release-old",
                    recoveryRuntimeVersion: "release-current",
                    requestCount: 0,
                    releaseEvidenceAbsent: true,
                    executionEvidenceAbsent: true,
                    sameCycleRecovery: true,
                    oneShot: true,
                    preservesAttemptLedger: true,
                    preservesAttemptCounts: true,
                    preservesAttemptTimestamps: true,
                    preservesImmutableCampaignAudit: true,
                  }
                : action ===
                    "parked_cohort_same_identity_material_change_incomplete_playbook_recovery"
                  ? {
                      admissionMode:
                        "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY",
                      sameCycleRecoveryHistoryDigest: "b".repeat(64),
                      materialChangeLineageDigest: "c".repeat(64),
                      providerSnapshotFingerprint: "d".repeat(64),
                      attemptLedgerFingerprint: "e".repeat(64),
                      batchCount: 3,
                      startedRequestCount: 1,
                      playbookCompletedStageCount: 4,
                      playbookNextStage: "RENDERED_BROWSER_DISCOVERY",
                      supersededEndpointId: "endpoint-material-change",
                      supersededEndpointAt: "2026-07-27T15:43:00.000Z",
                      customerDataIncluded: false,
                      preservesOperatorEvidence: true,
                      sameCycleRecovery: true,
                      oneShot: true,
                      preservesAttemptLedger: true,
                      preservesAttemptCounts: true,
                      preservesAttemptTimestamps: true,
                      preservesImmutableCampaignAudit: true,
                      campaign: {
                        kind: "PARKED_COHORT",
                        runId: "campaign-run-1",
                        membershipDigest: "a".repeat(64),
                        cycle: 5,
                      },
                    }
                  : {}),
          campaignRunId: "campaign-run-1",
          campaignMembershipDigest: "a".repeat(64),
          cycle: 5,
        },
      });

      await recordCourseMonitoringSuccess({
        courseId: "course-1",
        outcome: "NO_MATCH",
        runtimeVersion: runtimeSha,
        providerObservedAt: succeededAt,
        now: succeededAt,
      });

      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          id: "incident-1",
          status: "AUTO_INVESTIGATING",
          activeBatchId: null,
          revision: 4,
        },
        data: expect.objectContaining({
          status: "RESOLVED",
          resolvedAt: succeededAt,
          resolution: "MONITORING_RESTORED",
          nextAttemptAt: null,
          nextReminderAt: null,
        }),
      });
      expect(
        transactionMocks.courseMonitoringEvent.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          incidentId: "incident-1",
          eventType: "RECOVERED",
          deploymentSha: runtimeSha,
          runtimeVersion: runtimeSha,
          audit: {
            cycle: 5,
            confirmedAt: "2026-07-27T15:40:00.000Z",
            automatedFinal: true,
            campaign: {
              kind: "PARKED_COHORT",
              runId: "campaign-run-1",
              membershipDigest: "a".repeat(64),
              cycle: 5,
            },
            customerDataIncluded: false,
          },
        }),
      });
      expect(
        JSON.stringify(
          transactionMocks.courseMonitoringEvent.findFirst.mock.calls[0]?.[0],
        ),
      ).toContain("parked_cohort_descendant_incomplete_playbook_recovery");
    },
  );

  it("does not inherit campaign provenance from a partially shaped +2 recovery marker", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const succeededAt = new Date("2026-07-27T15:45:00.000Z");
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      consecutiveFailures: 1,
      failureFingerprint: "SOURCE:UNKNOWN",
      firstDegradedAt: new Date("2026-07-27T15:40:00.000Z"),
      nextAutomaticAttemptAt: succeededAt,
      revalidationRequestedAt: null,
      revision: 3,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      cycle: 5,
      confirmedAt: new Date("2026-07-27T15:40:00.000Z"),
      status: "AUTO_INVESTIGATING",
      activeBatchId: null,
      revision: 4,
    });
    transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue({
      occurredAt: new Date("2026-07-27T15:44:00.000Z"),
      audit: {
        action:
          "parked_cohort_same_identity_material_change_incomplete_playbook_recovery",
        admissionMode:
          "SAME_IDENTITY_MATERIAL_CHANGE_INCOMPLETE_PLAYBOOK_RECOVERY",
        campaignRunId: "campaign-run-1",
        campaignMembershipDigest: "a".repeat(64),
        cycle: 5,
        sameCycleRecoveryHistoryDigest: "b".repeat(64),
        materialChangeLineageDigest: "c".repeat(64),
        providerSnapshotFingerprint: "d".repeat(64),
        attemptLedgerFingerprint: "e".repeat(64),
        batchCount: 3,
        startedRequestCount: 0,
        playbookCompletedStageCount: 4,
        playbookNextStage: "RENDERED_BROWSER_DISCOVERY",
        supersededEndpointAt: "2026-07-27T15:43:00.000Z",
        sameCycleRecovery: true,
        oneShot: true,
        preservesAttemptLedger: true,
        preservesAttemptCounts: true,
        preservesAttemptTimestamps: true,
        preservesImmutableCampaignAudit: true,
      },
    });

    await recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "NO_MATCH",
      runtimeVersion: "d".repeat(40),
      providerObservedAt: succeededAt,
      now: succeededAt,
    });

    const recoveredEvent =
      transactionMocks.courseMonitoringEvent.create.mock.calls
        .map(([call]) => call.data)
        .find((data) => data.eventType === "RECOVERED");
    expect(recoveredEvent.audit).not.toHaveProperty("campaign");

    transactionMocks.courseMonitoringEvent.create.mockClear();
    transactionMocks.courseMonitoringEvent.findFirst.mockResolvedValue({
      occurredAt: new Date("2026-07-27T15:44:00.000Z"),
      audit: {
        action: "parked_cohort_descendant_incomplete_playbook_recovery",
        admissionMode: "DESCENDANT_INCOMPLETE_PLAYBOOK_RECOVERY",
        campaignRunId: "campaign-run-1",
        campaignMembershipDigest: "a".repeat(64),
        cycle: 5,
        descendantLineageDigest: "b".repeat(64),
        descendantHandoffCount: 1,
        sameCycleRecoveryHistoryDigest: "c".repeat(64),
        providerSnapshotFingerprint: "d".repeat(64),
        attemptLedgerFingerprint: "e".repeat(64),
        batchCount: 1,
        requestCount: 0,
        startedRequestCount: 0,
        playbookCompletedStageCount: 0,
        playbookNextStage: "OFFICIAL_IDENTITY",
        zeroProgressOrchestrationOnly: true,
        releaseEvidenceAbsent: true,
        executionEvidenceAbsent: true,
        customerDataIncluded: false,
        preservesOperatorEvidence: false,
        sameCycleRecovery: true,
        oneShot: true,
        preservesAttemptLedger: true,
        preservesAttemptCounts: true,
        preservesAttemptTimestamps: true,
        preservesImmutableCampaignAudit: true,
        campaign: {
          kind: "PARKED_COHORT",
          runId: "campaign-run-1",
          membershipDigest: "a".repeat(64),
          cycle: 5,
        },
      },
    });
    await recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "NO_MATCH",
      runtimeVersion: "d".repeat(40),
      providerObservedAt: new Date(succeededAt.getTime() + 1),
      now: new Date(succeededAt.getTime() + 1),
    });
    const malformedDescendantRecoveredEvent =
      transactionMocks.courseMonitoringEvent.create.mock.calls
        .map(([call]) => call.data)
        .find((data) => data.eventType === "RECOVERED");
    expect(malformedDescendantRecoveredEvent.audit).not.toHaveProperty(
      "campaign",
    );
  });

  it("keeps a reopened outdoor incident pending across an interruption after just one reader result",async()=>{
    prismaMocks.$transaction.mockReset().mockImplementation(async worker=>worker(transactionMocks));
    const at=new Date("2026-07-27T15:46:00.000Z");
    const current={courseId:"course-1",revision:7,state:"AUTO_INVESTIGATING",lastSuccessfulAt:null};
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue(current);
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({...current,revision:8,lastSuccessfulAt:at});
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id:"incident",status:"AUTO_INVESTIGATING",activeBatchId:null,revision:9,cycle:3});
    const confirm=vi.fn().mockResolvedValue(false);
    const input={courseId:"course-1",outcome:"MATCH_FOUND" as const,providerObservedAt:at,now:at,
      confirmIndependentRead:confirm,localReaderSource:{jobId:"first",searchId:"test",scheduleVersion:1,resultStatus:"AVAILABLE" as const}};
    const pending=await recordCourseMonitoringSuccess(input);
    expect(confirm).toHaveBeenCalledWith(transactionMocks,null);
    expect(pending).toMatchObject({sourceEvidenceAccepted:true,state:"AUTO_INVESTIGATING"});
    expect(transactionMocks.courseMonitoringStatus.update.mock.calls.at(-1)?.[0].data)
      .toEqual({lastSuccessfulAt:at,revision:{increment:1}});
    expect(transactionMocks.courseSupportIncident.updateMany).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create.mock.calls.at(-1)?.[0].data)
      .toMatchObject({eventType:"CHECK_SUCCEEDED",toState:"AUTO_INVESTIGATING",audit:{awaitingIndependentRead:true}});
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue(pending);
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({...current,state:"HEALTHY",revision:9});
    confirm.mockResolvedValue(true);
    const next=new Date(+at+120000);
    await recordCourseMonitoringSuccess({...input,now:next,providerObservedAt:next,
      localReaderSource:{...input.localReaderSource,jobId:"second",scheduleVersion:2}});
    expect(confirm).toHaveBeenLastCalledWith(transactionMocks,at);
    expect(transactionMocks.courseSupportIncident.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data:expect.objectContaining({status:"RESOLVED",resolution:"MONITORING_RESTORED"})}));
  });

  it("closes an unclaimed parked human incident when fresh monitoring succeeds", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const succeededAt = new Date("2026-07-27T15:46:00.000Z");
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-parked",
      status: "NEEDS_HUMAN",
      activeBatchId: null,
      revision: 9,
    });

    await recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "MATCH_FOUND",
      providerObservedAt: succeededAt,
      now: succeededAt,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: "incident-parked",
        status: "NEEDS_HUMAN",
        activeBatchId: null,
        revision: 9,
      },
      data: expect.objectContaining({
        status: "RESOLVED",
        resolvedAt: succeededAt,
        resolution: "MONITORING_RESTORED",
        nextAction: null,
        nextAttemptAt: null,
        nextReminderAt: null,
      }),
    });
  });

  it("does not let an older cross-search reader observation recover a newer failure", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const providerObservedAt = new Date("2026-07-27T15:40:00.000Z");
    const newerFailureAt = new Date("2026-07-27T15:41:00.000Z");
    const recordedAt = new Date("2026-07-27T15:45:00.000Z");
    const degradedStatus = {
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      lastFailureAt: newerFailureAt,
      consecutiveFailures: 2,
      failureFingerprint: "newer-failure",
      firstDegradedAt: newerFailureAt,
      nextAutomaticAttemptAt: recordedAt,
      revalidationRequestedAt: null,
      revision: 3,
    };
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue(
      degradedStatus,
    );
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      lastFailureAt: newerFailureAt,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-newer-failure",
      cycle: 2,
      confirmedAt: newerFailureAt,
      lastSeenAt: newerFailureAt,
      status: "AUTO_INVESTIGATING",
      resolution: null,
      activeBatchId: null,
      revision: 4,
      attemptLedger: null,
    });

    await expect(
      recordCourseMonitoringSuccess({
        courseId: "course-1",
        outcome: "NO_MATCH",
        providerObservedAt,
        now: recordedAt,
        runtimeVersion: "reader-runtime",
      }),
    ).resolves.toMatchObject({
      ...degradedStatus,
      sourceEvidenceAccepted: false,
    });

    await expect(
      recordCourseMonitoringPlaybookTransition({
        courseId: "course-1",
        incidentId: "incident-newer-failure",
        source: "SEARCH_WORKFLOW",
        stage: "TYPED_ADAPTER",
        transition: "SUCCEEDED",
        readPath: "TYPED_PROVIDER_ADAPTER",
        evidenceKind: "PROVIDER_RESPONSE",
        runtimeVersion: "reader-runtime",
        now: providerObservedAt,
      }),
    ).resolves.toBeNull();

    expect(
      transactionMocks.courseMonitoringStatus.update,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        incidentId: "incident-newer-failure",
        eventType: "CHECK_SUCCEEDED",
        fromState: "AUTO_INVESTIGATING",
        toState: "AUTO_INVESTIGATING",
        occurredAt: providerObservedAt,
        audit: {
          ignoredForRecovery: true,
          providerObservedAt: providerObservedAt.toISOString(),
          recoveryFenceAt: newerFailureAt.toISOString(),
          customerDataIncluded: false,
        },
      }),
    });
    expect(
      transactionMocks.courseMonitoringEvent.create.mock.calls.some(
        ([call]) =>
          call.data.eventType === "RECOVERED" ||
          (call.data.eventType === "AUTOMATION_ATTEMPTED" &&
            call.data.audit?.transition === "SUCCEEDED"),
      ),
    ).toBe(false);
  });

  it("re-reads and resolves an unclaimed incident after a stale success CAS", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const succeededAt = new Date("2026-07-27T15:47:00.000Z");
    transactionMocks.courseSupportIncident.findUnique
      .mockResolvedValueOnce({
        id: "incident-raced",
        status: "AUTO_INVESTIGATING",
        activeBatchId: null,
        revision: 4,
      })
      .mockResolvedValueOnce({
        id: "incident-raced",
        status: "NEEDS_HUMAN",
        activeBatchId: null,
        revision: 5,
      });
    transactionMocks.courseSupportIncident.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    await recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "NO_MATCH",
      providerObservedAt: succeededAt,
      now: succeededAt,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenNthCalledWith(2, {
      where: {
        id: "incident-raced",
        status: "NEEDS_HUMAN",
        activeBatchId: null,
        revision: 5,
      },
      data: expect.objectContaining({
        status: "RESOLVED",
        resolution: "MONITORING_RESTORED",
        resolvedAt: succeededAt,
      }),
    });
  });

  it.each([
    "TECHNICAL_LIMITATION_CLASSIFIED",
    "SOURCE_UNVERIFIED",
    "HUMAN_VERIFIED_TECHNICAL_LIMITATION",
  ] as const)(
    "supersedes a revalidated %s final after fresh monitoring succeeds",
    async (resolution) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const succeededAt = new Date("2026-07-27T15:47:30.000Z");
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state: "REVALIDATING_FINAL",
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: succeededAt,
        revalidationRequestedAt: succeededAt,
        revision: 8,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-revalidating",
        status: "RESOLVED",
        resolution,
        activeBatchId: null,
        revision: 5,
      });

      await recordCourseMonitoringSuccess({
        courseId: "course-1",
        outcome: "NO_MATCH",
        providerObservedAt: succeededAt,
        now: succeededAt,
      });

      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          id: "incident-revalidating",
          status: "RESOLVED",
          resolution,
          activeBatchId: null,
          revision: 5,
        },
        data: expect.objectContaining({
          status: "RESOLVED",
          resolvedAt: succeededAt,
          resolution: "MONITORING_RESTORED",
          nextAction: null,
          nextAttemptAt: null,
          nextReminderAt: null,
        }),
      });
    },
  );

  it.each([
    ["DIRECT_BOOKING_CLASSIFIED", "FINAL_MANUAL", "FINAL_MANUAL"],
    ["IDENTITY_CLASSIFIED", "FINAL_IDENTITY", "FINAL_IDENTITY"],
    ["DIRECT_BOOKING_CLASSIFIED", "REVALIDATING_FINAL", "FINAL_MANUAL"],
    ["IDENTITY_CLASSIFIED", "REVALIDATING_FINAL", "FINAL_IDENTITY"],
  ] as const)(
    "preserves a factual %s final from %s after a success report",
    async (resolution, currentState, expectedState) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const succeededAt = new Date("2026-07-27T15:47:45.000Z");
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state: currentState,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: succeededAt,
        revalidationRequestedAt: succeededAt,
        revision: 8,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-factual-final",
        status: "RESOLVED",
        resolution,
        activeBatchId: null,
        revision: 5,
      });

      await recordCourseMonitoringSuccess({
        courseId: "course-1",
        outcome: "MATCH_FOUND",
        providerObservedAt: succeededAt,
        now: succeededAt,
      });

      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseMonitoringStatus.update,
      ).toHaveBeenCalledWith({
        where: { courseId: "course-1", revision: 8 },
        data: {
          state: expectedState,
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
          ...(currentState !== expectedState
            ? { stateChangedAt: succeededAt }
            : {}),
          revision: { increment: 1 },
        },
      });
      expect(
        transactionMocks.courseMonitoringEvent.create.mock.calls.some(
          ([call]) => call.data.eventType === "RECOVERED",
        ),
      ).toBe(false);
      expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    },
  );

  it.each(["FINAL_MANUAL", "FINAL_IDENTITY"] as const)(
    "does not let a stale success override %s while a responder still owns the incident",
    async (finalState) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const succeededAt = new Date("2026-07-27T15:47:47.000Z");
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state: finalState,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        revision: 8,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-owned-final",
        status: "AUTO_INVESTIGATING",
        resolution: null,
        activeBatchId: "batch-1",
        revision: 5,
      });

      await recordCourseMonitoringSuccess({
        courseId: "course-1",
        outcome: "NO_MATCH",
        providerObservedAt: succeededAt,
        now: succeededAt,
      });

      expect(
        transactionMocks.courseMonitoringStatus.update,
      ).toHaveBeenCalledWith({
        where: { courseId: "course-1", revision: 8 },
        data: {
          state: finalState,
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
          revision: { increment: 1 },
        },
      });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseMonitoringEvent.create.mock.calls.some(
          ([call]) => call.data.eventType === "RECOVERED",
        ),
      ).toBe(false);
      expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    },
  );

  it("preserves a legacy factual final even when no support incident exists", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const succeededAt = new Date("2026-07-27T15:47:48.000Z");
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(null);

    await recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "NO_MATCH",
      providerObservedAt: succeededAt,
      now: succeededAt,
    });

    expect(transactionMocks.courseMonitoringStatus.update).toHaveBeenCalledWith(
      {
        where: { courseId: "course-1", revision: 8 },
        data: {
          state: "FINAL_MANUAL",
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
          revision: { increment: 1 },
        },
      },
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        incidentId: null,
        eventType: "CHECK_SUCCEEDED",
        toState: "FINAL_MANUAL",
      }),
    });
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });

  it("does not overwrite a factual final that wins a revalidation success CAS race", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const succeededAt = new Date("2026-07-27T15:47:50.000Z");
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "REVALIDATING_FINAL",
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: succeededAt,
      revalidationRequestedAt: succeededAt,
      revision: 8,
    });
    transactionMocks.courseSupportIncident.findUnique
      .mockResolvedValueOnce({
        id: "incident-raced-final",
        status: "RESOLVED",
        resolution: "TECHNICAL_LIMITATION_CLASSIFIED",
        activeBatchId: null,
        revision: 5,
      })
      .mockResolvedValueOnce({
        id: "incident-raced-final",
        status: "RESOLVED",
        resolution: "IDENTITY_CLASSIFIED",
        activeBatchId: null,
        revision: 6,
      });
    transactionMocks.courseSupportIncident.updateMany.mockResolvedValueOnce({
      count: 0,
    });

    await recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "NO_MATCH",
      providerObservedAt: succeededAt,
      now: succeededAt,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledTimes(1);
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "incident-raced-final",
        status: "RESOLVED",
        resolution: "TECHNICAL_LIMITATION_CLASSIFIED",
        revision: 5,
      }),
      data: expect.objectContaining({ resolution: "MONITORING_RESTORED" }),
    });
    expect(
      transactionMocks.courseMonitoringStatus.update,
    ).toHaveBeenNthCalledWith(2, {
      where: { courseId: "course-1", revision: 8 },
      data: {
        state: "FINAL_IDENTITY",
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        stateChangedAt: succeededAt,
        revision: { increment: 1 },
      },
    });
    expect(
      transactionMocks.courseMonitoringEvent.create.mock.calls.some(
        ([call]) => call.data.eventType === "RECOVERED",
      ),
    ).toBe(false);
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });

  it("serializes success ahead of parking and preserves the authoritative recovery", async () => {
    prismaMocks.$transaction.mockReset();
    const startedAt = new Date("2026-07-27T15:40:00.000Z");
    const succeededAt = new Date("2026-07-27T15:47:00.000Z");
    const parkingAt = new Date("2026-07-27T15:48:00.000Z");
    let monitoringStatus = {
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      stateChangedAt: startedAt,
      lastSuccessfulAt: null as Date | null,
      consecutiveFailures: 2,
      failureFingerprint: "UNSUPPORTED_FAMILY:fixture" as string | null,
      firstDegradedAt: startedAt as Date | null,
      nextAutomaticAttemptAt: parkingAt as Date | null,
      revalidationRequestedAt: null as Date | null,
      revision: 7,
    };
    let incident = {
      id: "incident-race",
      courseId: "course-1",
      cycle: 2,
      status: "AUTO_INVESTIGATING",
      activeBatchId: null as string | null,
      resolution: null as string | null,
      resolvedAt: null as Date | null,
      revision: 4,
      updatedAt: startedAt,
      failureFingerprint: "UNSUPPORTED_FAMILY:fixture",
      engineeringOnly: true,
      activeRealSearchCount: 0,
      earliestTargetDate: null as Date | null,
      escalatedAt: null as Date | null,
    };
    const createdEvents: Array<Record<string, unknown>> = [];
    let releaseSuccess!: () => void;
    let markSuccessPaused!: () => void;
    const successPaused = new Promise<void>((resolve) => {
      markSuccessPaused = resolve;
    });
    const resumeSuccess = new Promise<void>((resolve) => {
      releaseSuccess = resolve;
    });
    let lockTail = Promise.resolve();

    prismaMocks.$transaction.mockImplementation(async (worker) => {
      let releaseLock: (() => void) | undefined;
      let acquired = false;
      const transaction = {
        ...transactionMocks,
        $queryRawUnsafe: vi.fn(async (...args: unknown[]) => {
          const prior = lockTail;
          lockTail = new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
          await prior;
          acquired = true;
          await transactionMocks.$queryRawUnsafe(...args);
          return [];
        }),
      };
      try {
        return await worker(transaction);
      } finally {
        if (acquired) {
          releaseLock?.();
        }
      }
    });
    transactionMocks.courseMonitoringStatus.upsert.mockImplementation(
      async () => ({
        ...monitoringStatus,
      }),
    );
    transactionMocks.courseMonitoringStatus.findUnique.mockImplementation(
      async () => ({
        ...monitoringStatus,
      }),
    );
    transactionMocks.courseMonitoringStatus.update.mockImplementation(
      async () => {
        markSuccessPaused();
        await resumeSuccess;
        monitoringStatus = {
          ...monitoringStatus,
          state: "HEALTHY",
          stateChangedAt: succeededAt,
          lastSuccessfulAt: succeededAt,
          consecutiveFailures: 0,
          failureFingerprint: null,
          firstDegradedAt: null,
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
          revision: monitoringStatus.revision + 1,
        };
        return { ...monitoringStatus };
      },
    );
    transactionMocks.courseMonitoringStatus.updateMany.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => ({
        count:
          where.courseId === monitoringStatus.courseId &&
          where.state === monitoringStatus.state &&
          where.revision === monitoringStatus.revision
            ? 1
            : 0,
      }),
    );
    transactionMocks.courseSupportIncident.findUnique.mockImplementation(
      async () => ({
        ...incident,
      }),
    );
    transactionMocks.courseSupportIncident.updateMany.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const matches =
          where.id === incident.id &&
          where.status === incident.status &&
          where.revision === incident.revision &&
          where.activeBatchId === incident.activeBatchId;
        if (!matches) {
          return { count: 0 };
        }
        if (data.status === "RESOLVED") {
          incident = {
            ...incident,
            status: "RESOLVED",
            resolution: "MONITORING_RESTORED",
            resolvedAt: succeededAt,
            revision: incident.revision + 1,
            updatedAt: succeededAt,
          };
        }
        return { count: 1 };
      },
    );
    transactionMocks.courseMonitoringEvent.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        createdEvents.push(data);
        return { id: `event-${createdEvents.length}`, ...data };
      },
    );

    const candidate = {
      id: incident.id,
      courseId: incident.courseId,
      cycle: incident.cycle,
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "fixture",
      failureClass: "UNSUPPORTED_FAMILY",
      failureFingerprint: incident.failureFingerprint,
      humanReviewReason: null,
      engineeringOnly: true,
      activeRealSearchCount: 0,
      earliestTargetDate: null,
      escalationDeadlineAt: parkingAt,
      escalatedAt: null,
      endpointHumanReviewProven: false,
      firstSeenAt: startedAt,
      lastSeenAt: startedAt,
      lastAttemptAt: startedAt,
      nextAttemptAt: parkingAt,
      attemptCount: 1,
      updatedAt: startedAt,
      remediationRoute: {
        workMode: "WAIT_FOR_MATERIAL_CHANGE",
        resumeWorkMode: "IMPLEMENT_REUSABLE_SUPPORT",
        allowUnchangedRuntime: false,
        requiresImplementationPath: false,
        retryBudget: null,
        reason: "UNCHANGED_ATTEMPT_ALREADY_RECORDED",
      },
    } as unknown as CourseSupportCandidate;

    const success = recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "NO_MATCH",
      providerObservedAt: succeededAt,
      now: succeededAt,
    });
    await successPaused;
    const parking = parkCourseSupportCandidatesForMaterialChange(
      [candidate],
      parkingAt,
    );
    await Promise.resolve();
    expect(
      transactionMocks.courseSupportIncident.findUnique,
    ).toHaveBeenCalledTimes(1);
    releaseSuccess();

    await expect(success).resolves.toMatchObject({ state: "HEALTHY" });
    await expect(parking).resolves.toBe(0);
    expect(
      transactionMocks.courseSupportIncident.findUnique,
    ).toHaveBeenCalledTimes(2);
    expect(monitoringStatus).toMatchObject({
      state: "HEALTHY",
      lastSuccessfulAt: succeededAt,
    });
    expect(incident).toMatchObject({
      status: "RESOLVED",
      resolution: "MONITORING_RESTORED",
      resolvedAt: succeededAt,
    });
    expect(createdEvents).not.toContainEqual(
      expect.objectContaining({
        audit: expect.objectContaining({ parkedUntilMaterialChange: true }),
      }),
    );
  });

  it.each([
    ["FINAL_MANUAL", "DIRECT_BOOKING_CLASSIFIED"],
    ["FINAL_IDENTITY", "IDENTITY_CLASSIFIED"],
  ] as const)(
    "retains an authoritative %s incident when a stale failure reports material change",
    async (state, resolution) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const now = new Date("2026-07-27T15:49:00.000Z");
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        revision: 8,
      });
      transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
        courseId: "course-1",
        state,
        revision: 9,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-final",
        cycle: 3,
        status: "RESOLVED",
        resolution,
        failureFingerprint: "prior-fingerprint",
        humanReviewReason: null,
        escalatedAt: null,
        escalationDeadlineAt: null,
        activeBatchId: null,
        nextAttemptAt: null,
        revision: 6,
        activeRealSearchCount: 1,
      });

      const result = await recordCourseMonitoringFailure({
        courseId: "course-1",
        outcome: "FETCH_FAILED",
        failureFingerprint: "new-stale-report",
        readPath: "workflow-reader",
        activeRealSearchCount: 1,
        materialEvidenceChanged: true,
        failureObservedAt: now,
        now,
      });

      expect(result).toMatchObject({
        retainedHumanFinal: true,
        nextAttemptAt: null,
        status: { state },
      });
      expect(
        transactionMocks.courseMonitoringStatus.update,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state,
            nextAutomaticAttemptAt: null,
            revalidationRequestedAt: null,
          }),
        }),
      );
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
    },
  );

  it.each(["FINAL_MANUAL", "FINAL_IDENTITY"] as const)(
    "retains the authoritative %s monitoring state while a responder owns the unresolved incident",
    async (state) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const now = new Date("2026-07-27T15:49:05.000Z");
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        revision: 8,
      });
      transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
        courseId: "course-1",
        state,
        revision: 9,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-owned-final",
        cycle: 3,
        status: "AUTO_INVESTIGATING",
        resolution: null,
        failureFingerprint: "prior-fingerprint",
        humanReviewReason: null,
        escalatedAt: null,
        escalationDeadlineAt: null,
        activeBatchId: "batch-1",
        nextAttemptAt: null,
        revision: 6,
        activeRealSearchCount: 1,
      });

      const result = await recordCourseMonitoringFailure({
        courseId: "course-1",
        outcome: "FETCH_FAILED",
        failureFingerprint: "new-stale-report",
        readPath: "workflow-reader",
        activeRealSearchCount: 1,
        materialEvidenceChanged: true,
        failureObservedAt: now,
        now,
      });

      expect(result).toMatchObject({
        retainedHumanFinal: true,
        nextAttemptAt: null,
        status: { state },
      });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
      expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    },
  );

  it("does not steal responder ownership while recording success", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      status: "AUTO_INVESTIGATING",
      activeBatchId: "batch-1",
      revision: 4,
    });

    await recordCourseMonitoringSuccess({
      courseId: "course-1",
      outcome: "NO_MATCH",
      providerObservedAt: new Date("2026-07-27T15:45:00.000Z"),
      now: new Date("2026-07-27T15:45:00.000Z"),
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
  });

  it.each([
    ["manual", "FINAL_MANUAL", "MANUAL_DIRECT"],
    ["identity", "FINAL_IDENTITY", "IDENTITY_FINAL"],
  ] as const)(
    "does not rewrite or append a transition for an unchanged clean %s final",
    async (_label, state, outcome) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        revision: 8,
      });

      await expect(
        recordCourseMonitoringFinalClassification({
          courseId: "course-1",
          state,
          outcome,
          evidence: mockCourseIntelligenceFinalEvidence(
            state,
            new Date("2026-07-27T15:50:00.000Z"),
          ),
          message: "Official evidence confirms the final classification.",
          now: new Date("2026-07-27T15:50:00.000Z"),
        }),
      ).resolves.toMatchObject({
        state,
        revision: 8,
      });

      expect(
        transactionMocks.courseMonitoringStatus.update,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseMonitoringEvent.create,
      ).not.toHaveBeenCalled();
    },
  );

  it("rejects a stale factual-final source after a newer provider success without invalidating matches", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const staleEvidenceAt = new Date("2026-07-27T15:40:00.000Z");
    const newerSuccessAt = new Date("2026-07-27T15:45:00.000Z");
    const receiptAt = new Date("2026-07-27T15:50:00.000Z");
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      lastSuccessfulAt: newerSuccessAt,
      lastFailureAt: null,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });
    const invalidateMatches = vi.fn(async () => undefined);

    const result = await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      outcome: "MANUAL_DIRECT",
      evidence: mockCourseIntelligenceFinalEvidence(
        "FINAL_MANUAL",
        staleEvidenceAt,
      ),
      courseIntelligenceUpdate: {
        bookingMethod: "PHONE_ONLY",
        automationEligibility: "BLOCKED",
        automationReason: "NO_ONLINE_BOOKING",
        intelligenceVerifiedAt: staleEvidenceAt,
        intelligenceConfidence: 1,
      },
      message: "Stale phone-only evidence must not beat a newer success.",
      now: receiptAt,
      onSourceAccepted: invalidateMatches,
    });

    expect(result).toMatchObject({
      state: "HEALTHY",
      sourceEvidenceAccepted: false,
    });
    expect(invalidateMatches).not.toHaveBeenCalled();
    expect(transactionMocks.course.update).not.toHaveBeenCalled();
    expect(transactionMocks.teeTimeMatch.updateMany).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringStatus.update,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("accepts current factual evidence newer than canonical monitoring anchors and uses source time for durable evidence", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const priorSuccessAt = new Date("2026-07-27T15:40:00.000Z");
    const evidenceObservedAt = new Date("2026-07-27T15:45:00.000Z");
    const receiptAt = new Date("2026-07-27T15:50:00.000Z");
    const matches = createHybridMatchFixture(priorSuccessAt);
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      lastSuccessfulAt: priorSuccessAt,
      lastFailureAt: null,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      revision: 9,
    });
    const invalidateMatches = vi.fn(async () => undefined);

    const result = await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      outcome: "MANUAL_DIRECT",
      evidence: mockCourseIntelligenceFinalEvidence(
        "FINAL_MANUAL",
        evidenceObservedAt,
      ),
      message: "Current phone-only evidence is authoritative.",
      now: receiptAt,
      onSourceAccepted: invalidateMatches,
    });

    expect(result).toMatchObject({
      state: "FINAL_MANUAL",
      sourceEvidenceAccepted: true,
    });
    expect(matches.rows.filter((row) => row.mode === "SIMULATOR")).toEqual(
      matches.simulatorBefore,
    );
    expect(matches.rows.filter((row) => row.mode === "OUTDOOR")).toEqual([
      expect.objectContaining({ alertStatus: "SUPPRESSED", availabilityStatus: "GONE", unavailableAt: receiptAt }),
      expect.objectContaining({ alertStatus: "SENT", availabilityStatus: "GONE", unavailableAt: receiptAt }),
    ]);
    expect(invalidateMatches).toHaveBeenCalledWith(
      transactionMocks,
      evidenceObservedAt,
    );
    expect(transactionMocks.teeTimeMatch.updateMany).toHaveBeenNthCalledWith(
      1,
      {
        where: {
          courseId: "course-1",
          availabilityStatus: "AVAILABLE",
          alertStatus: "PENDING",
          teeSearch: { mode: "OUTDOOR" },
        },
        data: {
          alertStatus: "SUPPRESSED",
          availabilityStatus: "GONE",
          sentAt: null,
          unavailableAt: receiptAt,
        },
      },
    );
    expect(transactionMocks.teeTimeMatch.updateMany).toHaveBeenNthCalledWith(
      2,
      {
        where: {
          courseId: "course-1",
          availabilityStatus: "AVAILABLE",
          alertStatus: { not: "PENDING" },
          teeSearch: { mode: "OUTDOOR" },
        },
        data: {
          availabilityStatus: "GONE",
          unavailableAt: receiptAt,
        },
      },
    );
    expect(transactionMocks.courseMonitoringStatus.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ stateChangedAt: receiptAt }),
      }),
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ occurredAt: evidenceObservedAt }),
    });
  });

  it("atomically applies final course intelligence and terminalizes every outdoor search match", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const evidenceObservedAt = new Date("2026-07-27T15:45:00.000Z");
    const receiptAt = new Date("2026-07-27T15:50:00.000Z");
    transactionMocks.course.findUnique.mockResolvedValue({
      isPublic: true,
      bookingMethod: "PUBLIC_ONLINE",
      automationEligibility: "ALLOWED",
      automationReason: "NONE",
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
    });
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      lastSuccessfulAt: new Date("2026-07-27T15:40:00.000Z"),
      lastFailureAt: null,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      revision: 9,
    });
    const courseIntelligenceUpdate = {
      isPublic: false,
      automationEligibility: "BLOCKED" as const,
      automationReason: "OTHER" as const,
      policyNotes: "Verified non-course identity.",
      intelligenceVerifiedAt: evidenceObservedAt,
      intelligenceConfidence: 1,
    };

    await expect(
      recordCourseMonitoringFinalClassification({
        courseId: "course-1",
        state: "FINAL_IDENTITY",
        outcome: "IDENTITY_FINAL",
        evidence: {
          kind: "COURSE_INTELLIGENCE",
          observedAt: evidenceObservedAt,
        },
        courseIntelligenceUpdate,
        message: "Current identity evidence is authoritative.",
        now: receiptAt,
      }),
    ).resolves.toMatchObject({
      state: "FINAL_IDENTITY",
      sourceEvidenceAccepted: true,
    });

    expect(transactionMocks.course.update).toHaveBeenCalledWith({
      where: { id: "course-1" },
      data: courseIntelligenceUpdate,
    });
    expect(transactionMocks.teeTimeMatch.updateMany).toHaveBeenCalledTimes(2);
    for (const [write] of transactionMocks.teeTimeMatch.updateMany.mock.calls) {
      expect(write.where).toEqual(
        expect.objectContaining({ courseId: "course-1", teeSearch: { mode: "OUTDOOR" } }),
      );
      expect(write.where).not.toHaveProperty("teeSearchId");
    }
    expect(
      transactionMocks.course.update.mock.invocationCallOrder[0],
    ).toBeLessThan(
      transactionMocks.courseMonitoringStatus.update.mock
        .invocationCallOrder[0],
    );
  });

  it("rejects an older projected review without overwriting newer course intelligence", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const evidenceObservedAt = new Date("2026-07-27T15:40:00.000Z");
    transactionMocks.course.findUnique.mockResolvedValue({
      isPublic: true,
      bookingMethod: "PUBLIC_ONLINE",
      automationEligibility: "ALLOWED",
      automationReason: "NONE",
      intelligenceVerifiedAt: new Date("2026-07-27T15:45:00.000Z"),
      intelligenceReviewAt: new Date("2100-01-01T00:00:00.000Z"),
      intelligenceConfidence: 1,
    });
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      lastSuccessfulAt: new Date("2026-07-27T15:35:00.000Z"),
      lastFailureAt: null,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });

    await expect(
      recordCourseMonitoringFinalClassification({
        courseId: "course-1",
        state: "FINAL_IDENTITY",
        outcome: "IDENTITY_FINAL",
        evidence: {
          kind: "COURSE_INTELLIGENCE",
          observedAt: evidenceObservedAt,
        },
        courseIntelligenceUpdate: {
          isPublic: false,
          automationEligibility: "BLOCKED",
          automationReason: "OTHER",
          intelligenceVerifiedAt: evidenceObservedAt,
          intelligenceConfidence: 1,
        },
        message: "An older identity review must not overwrite newer facts.",
        now: new Date("2026-07-27T15:50:00.000Z"),
      }),
    ).resolves.toMatchObject({
      state: "HEALTHY",
      sourceEvidenceAccepted: false,
    });

    expect(transactionMocks.course.update).not.toHaveBeenCalled();
    expect(transactionMocks.teeTimeMatch.updateMany).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringStatus.update,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it.each([
    ["equal", new Date("2026-07-27T15:45:00.000Z")],
    ["newer", new Date("2026-07-27T15:46:00.000Z")],
  ] as const)(
    "rejects a factual final behind an %s unresolved provider observation marker",
    async (_label, providerObservationStartedAt) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const evidenceObservedAt = new Date("2026-07-27T15:45:00.000Z");
      transactionMocks.course.findUnique.mockResolvedValue({
        isPublic: true,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "ALLOWED",
        automationReason: "NONE",
        policyNotes: null,
        intelligenceVerifiedAt: null,
        intelligenceReviewAt: null,
        intelligenceConfidence: null,
      });
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state: "HEALTHY",
        lastSuccessfulAt: new Date("2026-07-27T15:40:00.000Z"),
        lastFailureAt: null,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        revision: 8,
      });
      transactionMocks.providerRequestLease.findUnique.mockResolvedValue({
        updatedAt: providerObservationStartedAt,
      });

      const result = await recordCourseMonitoringFinalClassification({
        courseId: "course-1",
        state: "FINAL_IDENTITY",
        outcome: "IDENTITY_FINAL",
        evidence: {
          kind: "COURSE_INTELLIGENCE",
          observedAt: evidenceObservedAt,
        },
        courseIntelligenceUpdate: {
          isPublic: false,
          automationEligibility: "BLOCKED",
          automationReason: "OTHER",
          intelligenceVerifiedAt: evidenceObservedAt,
          intelligenceConfidence: 1,
        },
        message: "Provider work at the same or a newer source time must win.",
        now: new Date("2026-07-27T15:50:00.000Z"),
      });

      expect(result).toMatchObject({ sourceEvidenceAccepted: false });
      expect(
        transactionMocks.providerRequestLease.deleteMany,
      ).not.toHaveBeenCalled();
      expect(transactionMocks.localReaderJob.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.course.update).not.toHaveBeenCalled();
      expect(transactionMocks.teeTimeMatch.updateMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["equal", new Date("2026-07-27T15:45:00.000Z")],
    ["newer", new Date("2026-07-27T15:46:00.000Z")],
  ] as const)(
    "rejects a factual final behind an %s completed-unconsumed local-reader source",
    async (_label, providerObservedAt) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const evidenceObservedAt = new Date("2026-07-27T15:45:00.000Z");
      transactionMocks.course.findUnique.mockResolvedValue({
        isPublic: true,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "ALLOWED",
        automationReason: "NONE",
        policyNotes: null,
        intelligenceVerifiedAt: null,
        intelligenceReviewAt: null,
        intelligenceConfidence: null,
      });
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state: "HEALTHY",
        lastSuccessfulAt: new Date("2026-07-27T15:40:00.000Z"),
        lastFailureAt: null,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        revision: 8,
      });
      transactionMocks.localReaderJob.findMany.mockResolvedValue([
        mockUnconsumedLocalReaderProviderSource(providerObservedAt),
      ]);

      const result = await recordCourseMonitoringFinalClassification({
        courseId: "course-1",
        state: "FINAL_IDENTITY",
        outcome: "IDENTITY_FINAL",
        evidence: {
          kind: "COURSE_INTELLIGENCE",
          observedAt: evidenceObservedAt,
        },
        courseIntelligenceUpdate: {
          isPublic: false,
          automationEligibility: "BLOCKED",
          automationReason: "OTHER",
          intelligenceVerifiedAt: evidenceObservedAt,
          intelligenceConfidence: 1,
        },
        message:
          "Unconsumed reader work at the same or a newer source time wins.",
        now: new Date("2026-07-27T15:50:00.000Z"),
      });

      expect(result).toMatchObject({ sourceEvidenceAccepted: false });
      expect(transactionMocks.localReaderJob.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.course.update).not.toHaveBeenCalled();
      expect(transactionMocks.teeTimeMatch.updateMany).not.toHaveBeenCalled();
    },
  );

  it("atomically supersedes older unresolved provider and local-reader sources before accepting a final", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const providerObservedAt = new Date("2026-07-27T15:40:00.000Z");
    const evidenceObservedAt = new Date("2026-07-27T15:45:00.000Z");
    const localReaderSource =
      mockUnconsumedLocalReaderProviderSource(providerObservedAt);
    transactionMocks.course.findUnique.mockResolvedValue({
      isPublic: true,
      bookingMethod: "PUBLIC_ONLINE",
      automationEligibility: "ALLOWED",
      automationReason: "NONE",
      policyNotes: null,
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
    });
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      lastSuccessfulAt: new Date("2026-07-27T15:35:00.000Z"),
      lastFailureAt: null,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      revision: 9,
    });
    transactionMocks.providerRequestLease.findUnique.mockResolvedValue({
      updatedAt: providerObservedAt,
    });
    transactionMocks.localReaderJob.findMany.mockResolvedValue([
      localReaderSource,
    ]);

    const result = await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      outcome: "IDENTITY_FINAL",
      evidence: { kind: "COURSE_INTELLIGENCE", observedAt: evidenceObservedAt },
      courseIntelligenceUpdate: {
        isPublic: false,
        automationEligibility: "BLOCKED",
        automationReason: "OTHER",
        intelligenceVerifiedAt: evidenceObservedAt,
        intelligenceConfidence: 1,
      },
      message: "The newer identity source supersedes older provider work.",
      now: new Date("2026-07-27T15:50:00.000Z"),
    });

    expect(result).toMatchObject({ sourceEvidenceAccepted: true });
    expect(
      transactionMocks.providerRequestLease.deleteMany,
    ).toHaveBeenCalledWith({
      where: expect.objectContaining({
        slot: 0,
        updatedAt: providerObservedAt,
      }),
    });
    expect(transactionMocks.localReaderJob.updateMany).toHaveBeenCalledWith({
      where: {
        id: localReaderSource.id,
        status: "COMPLETED",
        claimedAt: localReaderSource.claimedAt,
        completedAt: localReaderSource.completedAt,
        resultExpiresAt: localReaderSource.resultExpiresAt,
      },
      data: { resultExpiresAt: localReaderSource.completedAt },
    });
    expect(
      transactionMocks.providerRequestLease.deleteMany.mock
        .invocationCallOrder[0],
    ).toBeLessThan(transactionMocks.course.update.mock.invocationCallOrder[0]);
    expect(
      transactionMocks.localReaderJob.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(transactionMocks.course.update.mock.invocationCallOrder[0]);
  });

  it("rejects conflicting equal-timestamp course intelligence", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const evidenceObservedAt = new Date("2026-07-27T15:45:00.000Z");
    transactionMocks.course.findUnique.mockResolvedValue({
      isPublic: true,
      bookingMethod: "PUBLIC_ONLINE",
      automationEligibility: "ALLOWED",
      automationReason: "NONE",
      policyNotes: "Current public evidence.",
      intelligenceVerifiedAt: evidenceObservedAt,
      intelligenceReviewAt: null,
      intelligenceConfidence: 1,
    });
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "HEALTHY",
      lastSuccessfulAt: new Date("2026-07-27T15:40:00.000Z"),
      lastFailureAt: null,
      revision: 8,
    });

    const result = await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      outcome: "IDENTITY_FINAL",
      evidence: { kind: "COURSE_INTELLIGENCE", observedAt: evidenceObservedAt },
      courseIntelligenceUpdate: {
        isPublic: false,
        automationEligibility: "BLOCKED",
        automationReason: "OTHER",
        policyNotes: "Conflicting identity evidence.",
        intelligenceVerifiedAt: evidenceObservedAt,
        intelligenceConfidence: 1,
      },
      message: "Equal source time cannot overwrite conflicting facts.",
      now: new Date("2026-07-27T15:50:00.000Z"),
    });

    expect(result).toMatchObject({ sourceEvidenceAccepted: false });
    expect(transactionMocks.course.update).not.toHaveBeenCalled();
    expect(transactionMocks.teeTimeMatch.updateMany).not.toHaveBeenCalled();
  });

  it("accepts exact idempotent course intelligence at an equal timestamp", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const evidenceObservedAt = new Date("2026-07-27T15:45:00.000Z");
    const courseIntelligenceUpdate = {
      isPublic: false,
      bookingMethod: "UNKNOWN" as const,
      automationEligibility: "BLOCKED" as const,
      automationReason: "OTHER" as const,
      policyNotes: "Verified non-course identity.",
      intelligenceVerifiedAt: evidenceObservedAt,
      intelligenceReviewAt: null,
      intelligenceConfidence: 1,
    };
    transactionMocks.course.findUnique.mockResolvedValue(
      courseIntelligenceUpdate,
    );
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      lastSuccessfulAt: new Date("2026-07-27T15:40:00.000Z"),
      lastFailureAt: null,
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });

    const result = await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      outcome: "IDENTITY_FINAL",
      evidence: { kind: "COURSE_INTELLIGENCE", observedAt: evidenceObservedAt },
      courseIntelligenceUpdate,
      message: "The same identity evidence is idempotent.",
      now: new Date("2026-07-27T15:50:00.000Z"),
    });

    expect(result).toMatchObject({
      state: "FINAL_IDENTITY",
      sourceEvidenceAccepted: true,
    });
    expect(transactionMocks.course.update).toHaveBeenCalledWith({
      where: { id: "course-1" },
      data: courseIntelligenceUpdate,
    });
    expect(transactionMocks.teeTimeMatch.updateMany).toHaveBeenCalledTimes(2);
  });

  it.each(["TECHNICAL_FINAL", "IDENTITY_RECHECK"] as const)(
    "fences a stale %s course-intelligence consequence behind newer provider evidence",
    async (expectedDisposition) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const staleEvidenceAt = new Date("2026-07-27T15:40:00.000Z");
      const newerProviderAt = new Date("2026-07-27T15:45:00.000Z");
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state: "HEALTHY",
        lastSuccessfulAt: newerProviderAt,
        lastFailureAt: null,
        revision: 8,
      });
      transactionMocks.course.findUnique.mockResolvedValue(
        expectedDisposition === "TECHNICAL_FINAL"
          ? {
              isPublic: true,
              bookingMethod: "PUBLIC_ONLINE",
              automationEligibility: "BLOCKED",
              automationReason: "ACCOUNT_REQUIRED",
              intelligenceVerifiedAt: staleEvidenceAt,
              intelligenceReviewAt: new Date("2100-01-01T00:00:00.000Z"),
              intelligenceConfidence: 1,
            }
          : {
              isPublic: false,
              bookingMethod: "UNKNOWN",
              automationEligibility: "BLOCKED",
              automationReason: "OTHER",
              intelligenceVerifiedAt: staleEvidenceAt,
              intelligenceReviewAt: new Date("2026-07-27T15:41:00.000Z"),
              intelligenceConfidence: 1,
            },
      );
      const applyConsequence = vi.fn(async () => undefined);

      const result = await runWithAcceptedCourseIntelligenceEvidence({
        courseId: "course-1",
        expectedDisposition,
        evidenceObservedAt: staleEvidenceAt,
        now: new Date("2026-07-27T15:50:00.000Z"),
        onSourceAccepted: applyConsequence,
      });

      expect(result).toEqual({ sourceEvidenceAccepted: false });
      expect(applyConsequence).not.toHaveBeenCalled();
    },
  );

  it("accepts a current technical-final intelligence consequence when no newer provider anchor exists", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const priorFailureAt = new Date("2026-07-27T15:40:00.000Z");
    const evidenceObservedAt = new Date("2026-07-27T15:45:00.000Z");
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_TECHNICAL",
      lastSuccessfulAt: null,
      lastFailureAt: priorFailureAt,
      revision: 8,
    });
    transactionMocks.course.findUnique.mockResolvedValue({
      isPublic: true,
      bookingMethod: "PUBLIC_ONLINE",
      automationEligibility: "BLOCKED",
      automationReason: "ACCOUNT_REQUIRED",
      intelligenceVerifiedAt: evidenceObservedAt,
      intelligenceReviewAt: new Date("2100-01-01T00:00:00.000Z"),
      intelligenceConfidence: 1,
    });
    const applyConsequence = vi.fn(async () => undefined);

    const result = await runWithAcceptedCourseIntelligenceEvidence({
      courseId: "course-1",
      expectedDisposition: "TECHNICAL_FINAL",
      evidenceObservedAt,
      now: new Date("2026-07-27T15:50:00.000Z"),
      onSourceAccepted: applyConsequence,
    });

    expect(result).toEqual({ sourceEvidenceAccepted: true });
    expect(applyConsequence).toHaveBeenCalledWith(
      transactionMocks,
      evidenceObservedAt,
    );
  });

  it.each([
    ["FINAL_MANUAL", "MANUAL_DIRECT", "DIRECT_BOOKING_CLASSIFIED"],
    ["FINAL_IDENTITY", "IDENTITY_FINAL", "IDENTITY_CLASSIFIED"],
  ] as const)(
    "atomically reconciles an unclaimed incident when %s classification already persisted",
    async (state, outcome, resolution) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const classifiedAt = new Date("2026-07-27T15:50:00.000Z");
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state,
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        revision: 8,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-1",
        status: "AUTO_INVESTIGATING",
        activeBatchId: null,
        revision: 4,
      });

      await recordCourseMonitoringFinalClassification({
        courseId: "course-1",
        state,
        outcome,
        evidence: mockCourseIntelligenceFinalEvidence(state, classifiedAt),
        message: "Official evidence confirms the factual final state.",
        now: classifiedAt,
      });

      expect(
        transactionMocks.courseMonitoringStatus.update,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseMonitoringEvent.create,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          id: "incident-1",
          status: "AUTO_INVESTIGATING",
          activeBatchId: null,
          revision: 4,
        },
        data: expect.objectContaining({
          status: "RESOLVED",
          resolvedAt: classifiedAt,
          resolution,
          nextAttemptAt: null,
          nextReminderAt: null,
        }),
      });
    },
  );

  it.each([
    [
      "TECHNICAL_LIMITATION_CLASSIFIED",
      "FINAL_MANUAL",
      "MANUAL_DIRECT",
      "DIRECT_BOOKING_CLASSIFIED",
    ],
    [
      "SOURCE_UNVERIFIED",
      "FINAL_IDENTITY",
      "IDENTITY_FINAL",
      "IDENTITY_CLASSIFIED",
    ],
    [
      "HUMAN_VERIFIED_TECHNICAL_LIMITATION",
      "FINAL_MANUAL",
      "MANUAL_DIRECT",
      "DIRECT_BOOKING_CLASSIFIED",
    ],
  ] as const)(
    "upgrades a resolved %s incident when fresh factual evidence proves %s",
    async (priorResolution, state, outcome, resolution) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const classifiedAt = new Date("2026-07-27T15:50:01.000Z");
      transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
        courseId: "course-1",
        state: "FINAL_TECHNICAL",
        consecutiveFailures: 0,
        failureFingerprint: null,
        firstDegradedAt: null,
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
        revision: 8,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-technical-final",
        status: "RESOLVED",
        resolution: priorResolution,
        activeBatchId: null,
        revision: 4,
      });

      await recordCourseMonitoringFinalClassification({
        courseId: "course-1",
        state,
        outcome,
        evidence: mockCourseIntelligenceFinalEvidence(state, classifiedAt),
        message: "Fresh official evidence confirms the factual final state.",
        now: classifiedAt,
      });

      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          id: "incident-technical-final",
          status: "RESOLVED",
          activeBatchId: null,
          revision: 4,
          resolution: priorResolution,
        },
        data: expect.objectContaining({
          status: "RESOLVED",
          resolvedAt: classifiedAt,
          resolution,
          nextAttemptAt: null,
          nextReminderAt: null,
        }),
      });
    },
  );

  it("retries the incident CAS when a concurrent unowned technical update wins first", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const classifiedAt = new Date("2026-07-27T15:50:02.000Z");
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_TECHNICAL",
      consecutiveFailures: 0,
      failureFingerprint: null,
      firstDegradedAt: null,
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseSupportIncident.findUnique
      .mockResolvedValueOnce({
        id: "incident-technical-final",
        status: "RESOLVED",
        resolution: "TECHNICAL_LIMITATION_CLASSIFIED",
        activeBatchId: null,
        revision: 4,
      })
      .mockResolvedValueOnce({
        id: "incident-technical-final",
        status: "RESOLVED",
        resolution: "TECHNICAL_LIMITATION_CLASSIFIED",
        activeBatchId: null,
        revision: 5,
      });
    transactionMocks.courseSupportIncident.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      outcome: "IDENTITY_FINAL",
      evidence: mockCourseIntelligenceFinalEvidence(
        "FINAL_IDENTITY",
        classifiedAt,
      ),
      message: "Fresh official evidence confirms the identity final.",
      now: classifiedAt,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenNthCalledWith(2, {
      where: {
        id: "incident-technical-final",
        status: "RESOLVED",
        activeBatchId: null,
        revision: 5,
        resolution: "TECHNICAL_LIMITATION_CLASSIFIED",
      },
      data: expect.objectContaining({
        status: "RESOLVED",
        resolution: "IDENTITY_CLASSIFIED",
        resolvedAt: classifiedAt,
      }),
    });
  });

  it("preserves active responder ownership while recording a factual final", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      consecutiveFailures: 1,
      failureFingerprint: "PHONE_ONLY:CONFIRMED",
      firstDegradedAt: new Date("2026-07-27T15:40:00.000Z"),
      nextAutomaticAttemptAt: null,
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      status: "AUTO_INVESTIGATING",
      activeBatchId: "batch-1",
      revision: 4,
    });

    await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      outcome: "MANUAL_DIRECT",
      evidence: mockCourseIntelligenceFinalEvidence(
        "FINAL_MANUAL",
        new Date("2026-07-27T15:50:00.000Z"),
      ),
      message: "Official evidence confirms phone-only booking.",
      now: new Date("2026-07-27T15:50:00.000Z"),
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
  });

  it("repairs a dirty final snapshot without recording a same-state transition", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      consecutiveFailures: 2,
      failureFingerprint: "PHONE_ONLY:STALE",
      firstDegradedAt: new Date("2026-07-27T15:40:00.000Z"),
      nextAutomaticAttemptAt: new Date("2026-07-27T15:55:00.000Z"),
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      consecutiveFailures: 0,
      revision: 9,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      cycle: 7,
      confirmedAt: new Date("2026-07-27T15:40:00.000Z"),
      status: "RESOLVED",
      resolution: "DIRECT_BOOKING_CLASSIFIED",
      decisionAt: null,
      activeBatchId: null,
      revision: 4,
    });

    await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      outcome: "MANUAL_DIRECT",
      evidence: mockCourseIntelligenceFinalEvidence(
        "FINAL_MANUAL",
        new Date("2026-07-27T15:50:00.000Z"),
      ),
      message: "Official evidence confirms phone-only booking.",
      now: new Date("2026-07-27T15:50:00.000Z"),
    });

    expect(transactionMocks.courseMonitoringStatus.update).toHaveBeenCalledWith(
      {
        where: {
          courseId: "course-1",
          revision: 8,
        },
        data: {
          state: "FINAL_MANUAL",
          consecutiveFailures: 0,
          failureFingerprint: null,
          firstDegradedAt: null,
          nextAutomaticAttemptAt: null,
          revalidationRequestedAt: null,
          revision: { increment: 1 },
        },
      },
    );
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("records one transition when a course enters a manual final state", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      consecutiveFailures: 3,
      failureFingerprint: "PHONE_ONLY:CONFIRMED",
      firstDegradedAt: new Date("2026-07-27T15:40:00.000Z"),
      nextAutomaticAttemptAt: new Date("2026-07-27T15:55:00.000Z"),
      revalidationRequestedAt: null,
      revision: 8,
    });
    transactionMocks.courseMonitoringStatus.update.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      consecutiveFailures: 0,
      revision: 9,
    });
    // Prisma returns selected nullable decision fields explicitly, not omitted.
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      cycle: 7,
      confirmedAt: new Date("2026-07-27T15:40:00.000Z"),
      status: "RESOLVED",
      resolution: "DIRECT_BOOKING_CLASSIFIED",
      decisionAt: null,
      decisionActorId: null,
      decisionNote: null,
      decisionEvidenceUrl: null,
      decisionIdempotencyKey: null,
      activeBatchId: null,
      revision: 4,
    });
    const now = new Date("2026-07-27T15:50:00.000Z");

    await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      outcome: "MANUAL_DIRECT",
      evidence: mockCourseIntelligenceFinalEvidence("FINAL_MANUAL", now),
      message: "Official evidence confirms phone-only booking.",
      evidenceUrl: "https://course.example/booking",
      runtimeVersion: "release-sha",
      now,
    });

    expect(transactionMocks.courseMonitoringStatus.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: "FINAL_MANUAL",
          stateChangedAt: now,
        }),
      }),
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledTimes(
      1,
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "STATE_CHANGED",
        fromState: "AUTO_INVESTIGATING",
        toState: "FINAL_MANUAL",
        outcome: "MANUAL_DIRECT",
        occurredAt: now,
        audit: {
          cycle: 7,
          confirmedAt: "2026-07-27T15:40:00.000Z",
          automatedFinal: true,
          customerDataIncluded: false,
        },
      }),
    });
  });

  it("queues active real searches for an external factual final transition", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      consecutiveFailures: 1,
      failureFingerprint: "SOURCE:UNKNOWN",
      firstDegradedAt: new Date("2026-07-27T15:40:00.000Z"),
      nextAutomaticAttemptAt: new Date("2026-07-27T15:55:00.000Z"),
      revalidationRequestedAt: null,
      revision: 8,
    });
    const now = new Date("2026-07-27T15:50:00.000Z");

    await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      outcome: "MANUAL_DIRECT",
      evidence: mockCourseIntelligenceFinalEvidence("FINAL_MANUAL", now),
      source: "COURSE_SUPPORT_RESPONDER",
      message: "Official evidence confirms direct action.",
      now,
    });

    expect(transactionMocks.teeSearch.updateMany).toHaveBeenCalledWith({
      where: {
        status: "ACTIVE",
        mode: "OUTDOOR",
        trafficClass: { notIn: ["AUTOMATION", "TEST"] },
        preferences: { some: { courseId: "course-1" } },
      },
      data: { nextCheckAt: now, recheckRequestedAt: now },
    });
  });

  it("does not queue a duplicate self-recheck for a search-workflow final", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "AUTO_INVESTIGATING",
      consecutiveFailures: 1,
      failureFingerprint: "SOURCE:UNKNOWN",
      firstDegradedAt: new Date("2026-07-27T15:40:00.000Z"),
      nextAutomaticAttemptAt: new Date("2026-07-27T15:55:00.000Z"),
      revalidationRequestedAt: null,
      revision: 8,
    });

    const evidenceObservedAt = new Date();
    await recordCourseMonitoringFinalClassification({
      courseId: "course-1",
      state: "FINAL_MANUAL",
      outcome: "MANUAL_DIRECT",
      evidence: mockCourseIntelligenceFinalEvidence(
        "FINAL_MANUAL",
        evidenceObservedAt,
      ),
      source: "SEARCH_WORKFLOW",
      message: "Official evidence confirms direct action.",
      now: evidenceObservedAt,
    });

    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    "advanced cycle",
    "source before confirmation",
    "source before last seen",
    "source equal to monitoring success",
    "source equal to monitoring failure",
    "source before monitoring failure",
    "source before full ledger tail",
    "malformed ledger",
    "unconfirmed descendant",
    "missing selected cycle",
    "future source time",
  ])("does not append a factual stage with %s", async (scenario) => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) => worker(transactionMocks));
    const sourceAt = new Date("2026-07-27T15:55:00.000Z");
    const laterAt = new Date(sourceAt.getTime() + 1_000);
    const incident = {
      id: "incident-1", cycle: 2, revision: 7, status: "AUTO_INVESTIGATING",
      confirmedAt: new Date("2026-07-27T15:40:00.000Z") as Date | null,
      firstSeenAt: new Date("2026-07-27T15:30:00.000Z"),
      lastSeenAt: new Date("2026-07-27T15:45:00.000Z"),
      attemptLedger: null as Prisma.JsonValue | null,
    };
    const monitoring = {
      lastSuccessfulAt: null as Date | null,
      lastFailureAt: null as Date | null,
    };
    if (scenario === "advanced cycle") incident.cycle = 3;
    if (scenario === "source before confirmation") incident.confirmedAt = laterAt;
    if (scenario === "source before last seen") incident.lastSeenAt = laterAt;
    if (scenario === "source equal to monitoring success") monitoring.lastSuccessfulAt = sourceAt;
    if (scenario === "source equal to monitoring failure") monitoring.lastFailureAt = sourceAt;
    if (scenario === "source before monitoring failure") monitoring.lastFailureAt = laterAt;
    if (scenario === "unconfirmed descendant") incident.confirmedAt = null;
    if (scenario === "malformed ledger") incident.attemptLedger = { invalid: true };
    if (scenario === "source before full ledger tail") {
      incident.attemptLedger = appendAutomationPlaybookEvent(null, {
        cycle: 2, stage: "OFFICIAL_IDENTITY", transition: "STARTED",
        readPath: "OFFICIAL_IDENTITY", evidenceKind: "OFFICIAL_SOURCE",
        failureFingerprint: "PLAYBOOK:OFFICIAL_IDENTITY:STARTED",
        runtimeVersion: "release-sha", observedAt: laterAt,
      });
    }
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(incident);
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue(monitoring);
    await expect(recordCourseMonitoringPlaybookTransition({
      courseId: "course-1", incidentId: "incident-1",
      expectedIncidentCycle: scenario === "missing selected cycle" ? undefined : 2,
      stage: "OFFICIAL_IDENTITY", transition: "FACTUAL_FINAL",
      readPath: "OFFICIAL_IDENTITY", evidenceKind: "OFFICIAL_SOURCE",
      factualDisposition: "MANUAL_DIRECT",
      failureFingerprint: "PLAYBOOK:OFFICIAL_IDENTITY:MANUAL_DIRECT",
      runtimeVersion: "release-sha",
      now: scenario === "future source time" ? new Date(Date.now() + 30_000) : sourceAt,
    })).resolves.toBeNull();
    expect(transactionMocks.courseSupportIncident.updateMany).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).not.toHaveBeenCalled();
  });

  it.each(["confirmed cycle", "first unconfirmed cycle"])(
    "preserves the real factual source time for a current %s",
    async (scenario) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) => worker(transactionMocks));
      const sourceAt = new Date("2026-07-27T15:55:00.000Z");
      const cycle = scenario === "first unconfirmed cycle" ? 1 : 2;
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-1", cycle, revision: 7, status: "AUTO_INVESTIGATING",
        confirmedAt: cycle === 1 ? null : sourceAt,
        firstSeenAt: sourceAt, lastSeenAt: sourceAt, attemptLedger: null,
      });
      const result = await recordCourseMonitoringPlaybookTransition({
        courseId: "course-1", incidentId: "incident-1", expectedIncidentCycle: cycle,
        stage: "OFFICIAL_IDENTITY", transition: "FACTUAL_FINAL",
        readPath: "OFFICIAL_IDENTITY", evidenceKind: "OFFICIAL_SOURCE",
        factualDisposition: "MANUAL_DIRECT",
        failureFingerprint: "PLAYBOOK:OFFICIAL_IDENTITY:MANUAL_DIRECT",
        runtimeVersion: "release-sha", now: sourceAt,
      });
      expect(result?.assessment.conclusion).toBe("FACTUAL_FINAL");
      expect(transactionMocks.courseSupportIncident.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ cycle, revision: 7 }),
          data: expect.objectContaining({
            attemptLedger: expect.objectContaining({
              events: [expect.objectContaining({ cycle, observedAt: sourceAt.toISOString() })],
            }),
          }),
        }),
      );
      expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ occurredAt: sourceAt }) }),
      );
    },
  );

  it.each(["FAILED_TERMINAL", "TECHNICAL_LIMITATION", "SUCCEEDED"] as const)(
    "ignores a stale local-reader %s after failure reporting advances the incident cycle",
    async (transition) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) => worker(transactionMocks));
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-1", cycle: 8, revision: 31, status: "AUTO_INVESTIGATING",
        attemptLedger: null,
      });
      await expect(recordCourseMonitoringPlaybookTransition({
        courseId: "course-1", incidentId: "incident-1", expectedIncidentCycle: 7,
        stage: "LOCAL_READER", transition, readPath: "LOCAL_READER",
        evidenceKind: "LOCAL_READER_RESULT", failureFingerprint: "LOCAL_READER:TERMINAL",
        runtimeVersion: "release-sha",
        ...(transition === "TECHNICAL_LIMITATION" ? {technicalReason: "CAPTCHA_OR_QUEUE" as const} : {}),
      })).resolves.toBeNull();
      expect(transactionMocks.courseSupportIncident.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseMonitoringEvent.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["STARTED", "TYPED_PROVIDER_ADAPTER", "PROVIDER_RESPONSE"],
    ["SUCCEEDED", "TYPED_PROVIDER_ADAPTER", "PROVIDER_RESPONSE"],
    ["STARTED", "LOCAL_READER", "LOCAL_READER_RESULT"],
    ["SUCCEEDED", "LOCAL_READER", "LOCAL_READER_RESULT"],
  ] as const)(
    "ignores a stale %s proof from %s after monitoring restores its incident",
    async (transition, readPath, evidenceKind) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) => worker(transactionMocks));
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-1", cycle: 2, revision: 9, status: "RESOLVED",
        resolution: "MONITORING_RESTORED", attemptLedger: null,
        confirmedAt: null, firstSeenAt: null, lastSeenAt: null,
      });
      transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({ lastFailureAt: null });

      await expect(recordCourseMonitoringPlaybookTransition({
        courseId: "course-1", incidentId: "incident-1", expectedIncidentCycle: 2,
        source: "SEARCH_WORKFLOW", stage: "TYPED_ADAPTER", transition,
        readPath, evidenceKind,
        failureFingerprint: "TYPED_ADAPTER:ATTEMPT", runtimeVersion: "release-sha",
        now: new Date("2026-07-27T15:55:00.000Z"),
      })).resolves.toBeNull();
      expect(transactionMocks.courseSupportIncident.updateMany).not.toHaveBeenCalled();
      expect(transactionMocks.courseMonitoringEvent.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["another resolution", "SOURCE_UNVERIFIED", "SEARCH_WORKFLOW"],
    ["another writer", "MONITORING_RESTORED", "COURSE_SUPPORT_RESPONDER"],
  ] as const)("keeps the resolved-incident proof fence for %s", async (_case, resolution, source) => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) => worker(transactionMocks));
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1", cycle: 2, revision: 9, status: "RESOLVED",
      resolution, attemptLedger: null,
      confirmedAt: null, firstSeenAt: null, lastSeenAt: null,
    });

    await expect(recordCourseMonitoringPlaybookTransition({
      courseId: "course-1", incidentId: "incident-1", expectedIncidentCycle: 2,
      source, stage: "TYPED_ADAPTER", transition: "STARTED",
      readPath: "TYPED_PROVIDER_ADAPTER", evidenceKind: "PROVIDER_RESPONSE",
      failureFingerprint: "TYPED_ADAPTER:ATTEMPT", runtimeVersion: "release-sha",
    })).rejects.toThrow("A resolved incident cannot receive automated playbook proof.");
    expect(transactionMocks.courseSupportIncident.updateMany).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).not.toHaveBeenCalled();
  });

  it("appends playbook proof without consuming the legacy responder attempt ladder", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      cycle: 1,
      revision: 7,
      status: "AUTO_INVESTIGATING",
      attemptLedger: null,
    });
    transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({
      count: 1,
    });
    const now = new Date("2026-07-27T15:55:00.000Z");

    await recordCourseMonitoringPlaybookTransition({
      courseId: "course-1",
      stage: "OFFICIAL_IDENTITY",
      transition: "COMPLETED",
      readPath: "OFFICIAL_IDENTITY",
      evidenceKind: "OFFICIAL_SOURCE",
      failureFingerprint: "PLAYBOOK:OFFICIAL_IDENTITY:COMPLETED",
      runtimeVersion: "release-sha",
      now,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          attemptLedger: expect.any(Object),
          revision: { increment: 1 },
        }),
      }),
    );
    const updateData =
      transactionMocks.courseSupportIncident.updateMany.mock.calls[0][0].data;
    expect(updateData).not.toHaveProperty("attemptCount");
    expect(updateData).not.toHaveProperty("lastAttemptAt");
  });

  it("does not append browser playbook proof after the bound provider snapshot changes", async () => {
    const boundCourse = {
      detectedPlatform: "CUSTOM" as const,
      providerFamilyKey: "BOOKING_EXAMPLE",
      detectedBookingUrl: "https://booking.example/tee-times",
      bookingMethod: "PUBLIC_ONLINE" as const,
      automationEligibility: "ALLOWED" as const,
      automationReason: "NONE" as const,
    };
    transactionMocks.course.findUnique.mockResolvedValue({
      ...boundCourse,
      detectedBookingUrl: "https://booking.example/concurrent-change",
    });

    await expect(
      recordCourseMonitoringPlaybookTransition({
        courseId: "course-1",
        stage: "RENDERED_BROWSER_DISCOVERY",
        transition: "COMPLETED",
        readPath: "RENDERED_BROWSER",
        evidenceKind: "RENDERED_PAGE",
        failureFingerprint: "PLAYBOOK:RENDERED_BROWSER_DISCOVERY:COMPLETED",
        runtimeVersion: "release-sha",
        expectedProviderSnapshotFingerprint:
          buildCourseSupportProviderSnapshotFingerprint(boundCourse),
      }),
    ).resolves.toBeNull();

    const courseLock = transactionMocks.$queryRaw.mock.calls.find(([query]) =>
      (query as { strings?: readonly string[] }).strings
        ?.join("")
        .includes('FROM "Course"'),
    );
    expect(courseLock?.[0].strings.join("")).toContain("FOR UPDATE");
    expect(
      transactionMocks.courseSupportIncident.findUnique,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("requeues only the exhausted shared ForeUp source once without changing course data or its ledger", async () => {
    const now = new Date("2026-09-23T21:00:00Z");
    const course = {
      id: "bridges", name: "Columbia Bridges", address: "Illinois 62236, USA", city: null,
      stateCode: "IL", googlePlaceId: "existing-place", website: "https://www.columbiagolfclub.net/",
      isPublic: true, monitoringMode: "AUTOMATIC", providerFamilyKey: "SOURCE_MISSING",
      detectedPlatform: "UNKNOWN", detectedBookingUrl: null,
      bookingMethod: "UNKNOWN", automationEligibility: "UNKNOWN", automationReason: "NONE",
      monitoringStatus: {state: "ENGINEERING_VERIFICATION_NEEDED", revision: 4},
      automationDiscoveries: [] as unknown[],
    };
    const stages = ["OFFICIAL_IDENTITY", "TYPED_ADAPTER", "OFFICIAL_HTTP_DISCOVERY", "HTTP_ADAPTER_RETRY",
      "RENDERED_BROWSER_DISCOVERY", "BROWSER_ADAPTER_RETRY", "LOCAL_READER", "INDEPENDENT_CONFIRMATION"] as const;
    let ledger: unknown = null;
    for (const [index, stage] of stages.entries()) {
      ledger = appendAutomationPlaybookEvent(ledger, {cycle: 7, stage,
        transition: stage === "INDEPENDENT_CONFIRMATION" ? "FAILED_TERMINAL" : "COMPLETED",
        evidenceKind: stage === "RENDERED_BROWSER_DISCOVERY" ? "RENDERED_PAGE" : "TOOLING",
        readPath: stage === "OFFICIAL_HTTP_DISCOVERY" ? "OFFICIAL_HTTP" :
          stage === "RENDERED_BROWSER_DISCOVERY" ? "RENDERED_BROWSER" :
          ["TYPED_ADAPTER", "HTTP_ADAPTER_RETRY", "BROWSER_ADAPTER_RETRY"].includes(stage) ? "TYPED_PROVIDER_ADAPTER" : stage,
        runtimeVersion: "a".repeat(40), failureFingerprint: "SOURCE:MISSING",
        ...(stage === "INDEPENDENT_CONFIRMATION" ? {failureClass: "MISSING_SOURCE" as const} : {}),
        observedAt: new Date(Date.parse("2026-09-23T18:24:00Z") + index * 1000),
        providerExecution: stage === "RENDERED_BROWSER_DISCOVERY",
      });
    }
    course.automationDiscoveries = [{id: "old-browser-result", status: "INSPECTED",
      detectedPlatform: "UNKNOWN", apiMetadata: null, createdAt: new Date("2026-09-23T18:52:00Z"),
      evidence: {learnedFrom: "browser-visible-links", browserInvestigation: {
        mode: "INDEPENDENT", incidentCycle: 7,
        providerSnapshotFingerprint: buildCourseSupportProviderSnapshotFingerprint(course as never),
        sameOriginPages: [{}], bookingDestinations: [],
      }} }];
    const incident = {id: "bridges-incident", courseId: course.id,
      status: "NEEDS_HUMAN", kind: "NEEDS_ADAPTER", failureClass: "MISSING_SOURCE",
      humanReviewReason: "SOURCE_UNVERIFIED", cycle: 7, revision: 9,
      activeBatchId: null, decisionAt: null, resolvedAt: null, resolution: null,
      confirmedAt: new Date("2026-09-23T18:23:49Z"), activeRealSearchCount: 0,
      failureFingerprint: "SOURCE:MISSING", attemptLedger: ledger, course,
    } as unknown as Parameters<typeof canRevalidateSharedForeupConfiguration>[0];
    expect(canRevalidateSharedForeupConfiguration(incident)).toBe(true);
    for (const changed of [
      {...incident, activeBatchId: "owned"}, {...incident, decisionAt: now},
      {...incident, course: {...incident.course, name: "Other Bridges"}},
      {...incident, course: {...incident.course, website: "https://changed.example/"}},
      {...incident, course: {...incident.course, googlePlaceId: null}},
    ]) expect(canRevalidateSharedForeupConfiguration(changed)).toBe(false);
    const originalLedger = structuredClone(incident.attemptLedger);
    prismaMocks.$transaction.mockImplementation(async worker => worker(transactionMocks));
    prismaMocks.automationRun.upsert.mockResolvedValue({id: "deployment"});
    prismaMocks.courseSupportIncident.findMany.mockResolvedValue([incident]);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(incident);
    transactionMocks.$queryRaw.mockResolvedValue([{now}]);
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({count: 1});
    transactionMocks.courseMonitoringStatus.updateMany.mockResolvedValue({count: 1});
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "b".repeat(40), now}))
      .resolves.toMatchObject({considered: 1, requeued: 1});
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({readPath: "shared-foreup-schedules-v1",
        audit: expect.objectContaining({priorCycle: 7, cycle: 8})}),
    }));
    expect(transactionMocks.courseSupportIncident.updateMany.mock.calls[0]![0].data)
      .not.toHaveProperty("attemptLedger");
    expect(incident.attemptLedger).toEqual(originalLedger);
    expect(transactionMocks.course.updateMany).not.toHaveBeenCalled();
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue({id: "consumed"});
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "c".repeat(40), now}))
      .resolves.toMatchObject({requeued: 0});
  });

  it("requeues the observed exhausted venue identity failure once across deployments without changing its ledger or sending email", async () => {
    const now = new Date("2026-09-10T00:20:00Z");
    const course = {
      id: "copper-creek", name: "Copper Creek Golf Club and Event Center",
      address: "4825 Copper Creek Dr, Pleasant Hill, IA 50327, USA", city: "Pleasant Hill", stateCode: "IA",
      timeZone: "America/Chicago", website: "https://golfcoppercreek.com/", isPublic: true,
      monitoringMode: "AUTOMATIC", detectedPlatform: "UNKNOWN", detectedBookingUrl: null,
      providerFamilyKey: "golfcoppercreek.com", bookingMethod: "UNKNOWN", bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW", automationReason: "UNSUPPORTED_PLATFORM",
      monitoringStatus: {state: "ENGINEERING_VERIFICATION_NEEDED", revision: 4},
      automationDiscoveries: [] as unknown[],
    };
    const stages = ["OFFICIAL_IDENTITY", "TYPED_ADAPTER", "OFFICIAL_HTTP_DISCOVERY", "HTTP_ADAPTER_RETRY",
      "RENDERED_BROWSER_DISCOVERY", "BROWSER_ADAPTER_RETRY", "LOCAL_READER", "INDEPENDENT_CONFIRMATION"] as const;
    let ledger: unknown = null;
    for (const [index, stage] of stages.entries()) {
      ledger = appendAutomationPlaybookEvent(ledger, {cycle: 8, stage,
        transition: stage === "INDEPENDENT_CONFIRMATION" ? "FAILED_TERMINAL" : "COMPLETED",
        evidenceKind: stage === "RENDERED_BROWSER_DISCOVERY" ? "RENDERED_PAGE" : "TOOLING",
        readPath: stage === "OFFICIAL_HTTP_DISCOVERY" ? "OFFICIAL_HTTP" :
          stage === "RENDERED_BROWSER_DISCOVERY" ? "RENDERED_BROWSER" :
          ["TYPED_ADAPTER", "HTTP_ADAPTER_RETRY", "BROWSER_ADAPTER_RETRY"].includes(stage) ? "TYPED_PROVIDER_ADAPTER" : stage,
        runtimeVersion: "a".repeat(40), failureFingerprint: "SOURCE:MISSING",
        ...(stage === "INDEPENDENT_CONFIRMATION" ? {failureClass: "MISSING_SOURCE" as const} : {}),
        observedAt: new Date(Date.parse("2026-09-07T20:10:00Z") + index * 1000),
        providerExecution: stage === "RENDERED_BROWSER_DISCOVERY",
      });
    }
    const fingerprint = buildCourseSupportProviderSnapshotFingerprint(course as never);
    course.automationDiscoveries = [{id: "observed-rejection", createdAt: new Date("2026-09-07T20:17:21Z"),
      status: "INSPECTED", detectedPlatform: "UNKNOWN", apiMetadata: null,
      evidence: {finalUrl: course.website, browserInvestigation: {mode: "RENDERED", incidentCycle: 8,
        providerSnapshotFingerprint: fingerprint,
        sameOriginPages: [{identityStatus: "CONFLICT", localityCorroborated: true, trustedForCourse: false, interactionBlocked: false}]}}}];
    const incident = {id: "venue-incident", courseId: course.id, status: "NEEDS_HUMAN", cycle: 8, revision: 9,
      activeBatchId: null, decisionAt: null, resolvedAt: null, resolution: null, confirmedAt: new Date("2026-09-07T20:04:20Z"),
      activeRealSearchCount: 0, failureClass: "MISSING_SOURCE", failureFingerprint: "SOURCE:MISSING", attemptLedger: ledger, course,
    } as unknown as Parameters<typeof canRevalidateRenderedVenueIdentity>[0];
    const genericIncident = {...incident, course: {...incident.course,
      name: "Golf Course", googlePlaceId: "generic-feature", website: null,
      latitude: 41.7, longitude: -93.5,
    }} as Parameters<typeof canRevalidateGenericCourseNearbyIdentity>[0];
    expect(canRevalidateGenericCourseNearbyIdentity(genericIncident)).toBe(true);
    expect(canRevalidateGenericCourseNearbyIdentity({...genericIncident,
      course: {...genericIncident.course, city: null, address: "Illinois, USA"}})).toBe(false);
    expect(canRevalidateGenericCourseNearbyIdentity({...genericIncident,
      activeBatchId: "another-owner"})).toBe(false);
    expect(canRevalidateRenderedVenueIdentity(incident)).toBe(true);
    for (const changed of [
      {...incident, activeBatchId: "other-owner"},
      {...incident, decisionAt: now},
      {...incident, course: {...incident.course, name: "Other Golf Club"}},
      {...incident, course: {...incident.course, website: "https://changed.example/"}},
      {...incident, course: {...incident.course, monitoringStatus: {...incident.course.monitoringStatus!, state: "FINAL_TECHNICAL" as const}}},
    ]) expect(canRevalidateRenderedVenueIdentity(changed)).toBe(false);
    const originalLedger = structuredClone(incident.attemptLedger);
    prismaMocks.$transaction.mockImplementation(async worker => worker(transactionMocks));
    prismaMocks.automationRun.upsert.mockResolvedValue({id: "deployment"});
    prismaMocks.courseSupportIncident.findMany.mockResolvedValue([incident]);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(incident);
    transactionMocks.$queryRaw.mockResolvedValue([{now}]);
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({count: 1});
    transactionMocks.courseMonitoringStatus.updateMany.mockResolvedValue({count: 1});
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "b".repeat(40), now})).resolves.toMatchObject({considered: 1, requeued: 1});
    expect(transactionMocks.courseSupportIncident.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({activeBatchId: null, cycle: 8, revision: 9}),
      data: expect.objectContaining({cycle: {increment: 1}, confirmedAt: now, status: "AUTO_INVESTIGATING"}),
    }));
    expect(transactionMocks.courseSupportIncident.updateMany.mock.calls[0]![0].data).not.toHaveProperty("attemptLedger");
    expect(incident.attemptLedger).toEqual(originalLedger);
    expect(assessAutomationPlaybook(incident.attemptLedger, 9).nextStage).toBe("OFFICIAL_IDENTITY");
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({
      source: "RECOVERY_CRON", readPath: "rendered-venue-identity-v1",
      audit: expect.objectContaining({priorCycle: 8, cycle: 9, preservesPriorAttemptEvents: true}),
    })}));
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue({id: "consumed"});
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "c".repeat(40), now})).resolves.toMatchObject({requeued: 0});
    expect(transactionMocks.courseSupportIncident.updateMany).toHaveBeenCalledTimes(1);
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    expect(transactionMocks.teeTimeMatch.updateMany).not.toHaveBeenCalled();
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({...incident, activeBatchId: "new-owner"});
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "d".repeat(40), now})).resolves.toMatchObject({requeued: 0});
    expect(transactionMocks.courseSupportIncident.updateMany).toHaveBeenCalledTimes(1);
  });

  it("reopens an unowned exhausted generic course once for corrected Google source lookup", async () => {
    const now = new Date("2026-09-23T13:10:00Z");
    let ledger: unknown = null;
    const stages = ["OFFICIAL_IDENTITY", "TYPED_ADAPTER", "OFFICIAL_HTTP_DISCOVERY", "HTTP_ADAPTER_RETRY",
      "RENDERED_BROWSER_DISCOVERY", "BROWSER_ADAPTER_RETRY", "LOCAL_READER", "INDEPENDENT_CONFIRMATION"] as const;
    for (const [index, stage] of stages.entries()) ledger = appendAutomationPlaybookEvent(ledger, {
      cycle: 3, stage, transition: stage === "INDEPENDENT_CONFIRMATION" ? "FAILED_TERMINAL" : "COMPLETED",
      evidenceKind: "TOOLING",
      readPath: stage === "OFFICIAL_HTTP_DISCOVERY" ? "OFFICIAL_HTTP" :
        stage === "RENDERED_BROWSER_DISCOVERY" ? "RENDERED_BROWSER" :
        ["TYPED_ADAPTER", "HTTP_ADAPTER_RETRY", "BROWSER_ADAPTER_RETRY"].includes(stage)
          ? "TYPED_PROVIDER_ADAPTER" : stage,
      runtimeVersion: "a".repeat(40),
      failureFingerprint: "SOURCE:MISSING",
      ...(stage === "INDEPENDENT_CONFIRMATION" ? {failureClass: "MISSING_SOURCE" as const} : {}),
      observedAt: new Date(Date.parse("2026-09-22T13:10:00Z") + index * 1000),
    });
    const incident = {id: "generic-incident", courseId: "generic-course", status: "NEEDS_HUMAN",
      cycle: 3, revision: 5, activeBatchId: null, decisionAt: null, resolvedAt: null,
      resolution: null, confirmedAt: new Date("2026-09-22T13:00:00Z"),
      activeRealSearchCount: 0, failureClass: "MISSING_SOURCE", failureFingerprint: "SOURCE:MISSING",
      attemptLedger: ledger,
      course: {id: "generic-course", name: "Golf Course", googlePlaceId: "generic-feature",
        address: "Madison, IL 62201, USA", city: "Madison", stateCode: "IL",
        latitude: 38.65945, longitude: -90.14365, website: null, isPublic: true,
        monitoringMode: "AUTOMATIC", automationDiscoveries: [],
        monitoringStatus: {state: "ENGINEERING_VERIFICATION_NEEDED", revision: 2}},
    } as unknown as Parameters<typeof canRevalidateGenericCourseNearbyIdentity>[0];
    expect(canRevalidateGenericCourseNearbyIdentity(incident)).toBe(true);
    prismaMocks.$transaction.mockImplementation(async worker => worker(transactionMocks));
    prismaMocks.automationRun.upsert.mockResolvedValue({id: "deployment"});
    prismaMocks.courseSupportIncident.findMany.mockResolvedValue([incident]);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(incident);
    transactionMocks.$queryRaw.mockResolvedValue([{now}]);
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({count: 1});
    transactionMocks.courseMonitoringStatus.updateMany.mockResolvedValue({count: 1});
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "b".repeat(40), now}))
      .resolves.toMatchObject({considered: 1, requeued: 1});
    expect(prismaMocks.courseSupportIncident.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({monitoringEvents: {
        some: {eventType: "REVALIDATION_REQUESTED", readPath: "generic-course-published-source-search-v5"},
        none: {eventType: "REVALIDATION_REQUESTED", readPath: "generic-course-google-transport-source-search-v6"},
      }}),
    }));
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({readPath: "generic-course-google-transport-source-search-v6",
        eventType: "REVALIDATION_REQUESTED"})}));
    expect(transactionMocks.courseSupportIncident.updateMany.mock.calls[0]![0].data)
      .not.toHaveProperty("attemptLedger");
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    const automaticallyRetrying = {...incident, status: "AUTO_INVESTIGATING",
      course: {...incident.course, monitoringStatus: {state: "AUTO_INVESTIGATING", revision: 3}}};
    expect(canRevalidateGenericCourseNearbyIdentity(automaticallyRetrying)).toBe(true);
    prismaMocks.courseSupportIncident.findMany.mockResolvedValue([automaticallyRetrying]);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(automaticallyRetrying);
    transactionMocks.courseSupportIncident.updateMany.mockClear();
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "d".repeat(40), now}))
      .resolves.toMatchObject({requeued: 1});
    expect(transactionMocks.courseSupportIncident.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({status: "AUTO_INVESTIGATING", activeBatchId: null}),
    }));
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue({id: "already-requested"});
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "c".repeat(40), now}))
      .resolves.toMatchObject({requeued: 0});
    expect(transactionMocks.courseSupportIncident.updateMany).toHaveBeenCalledTimes(1);

    const sourceUnverifiedFinal = {...incident, status: "RESOLVED",
      resolution: "SOURCE_UNVERIFIED", resolvedAt: now,
      course: {...incident.course, providerFamilyKey: "SOURCE_MISSING",
        detectedBookingUrl: null,
        monitoringStatus: {state: "FINAL_TECHNICAL", revision: 4}}};
    expect(canRevalidateGenericCourseNearbyIdentity(sourceUnverifiedFinal)).toBe(true);
    expect(canRevalidateGenericCourseNearbyIdentity({...sourceUnverifiedFinal,
      course: {...sourceUnverifiedFinal.course, website: "https://different.example/"}})).toBe(false);
    prismaMocks.courseSupportIncident.findMany.mockResolvedValue([sourceUnverifiedFinal]);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(sourceUnverifiedFinal);
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    transactionMocks.courseSupportIncident.updateMany.mockClear();
    await expect(revalidateHumanReviewCoursesForDeployment({deploymentSha: "e".repeat(40), now}))
      .resolves.toMatchObject({requeued: 1});
    expect(transactionMocks.courseSupportIncident.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({status: "RESOLVED", resolution: "SOURCE_UNVERIFIED",
        resolvedAt: now}),
      data: expect.objectContaining({status: "AUTO_INVESTIGATING", resolvedAt: null,
        resolution: null}),
    }));
  });

  it("records a deployment marker without reopening unchanged human-review work", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const now = new Date("2026-07-27T16:00:00.000Z");
    prismaMocks.automationRun.upsert.mockResolvedValue({
      id: `cm_deploy_${"a".repeat(40)}`,
    });
    prismaMocks.courseSupportIncident.findMany.mockResolvedValue([
      { courseId: "course-1" },
    ]);
    transactionMocks.courseMonitoringEvent.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: "deployment-event" });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      cycle: 3,
      revision: 9,
      status: "NEEDS_HUMAN",
      humanReviewReason: "CAPTCHA_OR_QUEUE",
      activeBatchId: null,
      failureFingerprint: "SOURCE:UNKNOWN",
      activeRealSearchCount: 1,
      escalatedAt: new Date("2026-07-27T15:30:00.000Z"),
      firstSeenAt: new Date("2026-07-27T15:00:00.000Z"),
    });
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-1",
      state: "ENGINEERING_VERIFICATION_NEEDED",
      revision: 4,
    });
    const deploymentSha = "a".repeat(40);

    await expect(
      revalidateHumanReviewCoursesForDeployment({ deploymentSha, now }),
    ).resolves.toEqual({
      considered: 0,
      requeued: 0,
      retainedAuthoritativeFinals: 0,
    });
    await expect(
      revalidateHumanReviewCoursesForDeployment({ deploymentSha, now }),
    ).resolves.toEqual({
      considered: 0,
      requeued: 0,
      retainedAuthoritativeFinals: 0,
    });
    await expect(
      revalidateHumanReviewCoursesForDeployment({ deploymentSha, now }),
    ).resolves.toEqual({
      considered: 0,
      requeued: 0,
      retainedAuthoritativeFinals: 0,
    });

    expect(prismaMocks.automationRun.upsert).toHaveBeenCalledTimes(3);
    expect(prismaMocks.automationRun.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: `cm_deploy_${deploymentSha}` },
        create: expect.objectContaining({
          id: `cm_deploy_${deploymentSha}`,
          runtimeVersion: deploymentSha,
          outcome: "deployment_observed",
          audit: { customerDataIncluded: false },
        }),
        update: {},
      }),
    );
    expect(prismaMocks.courseSupportIncident.findMany).toHaveBeenCalledWith(expect.objectContaining({take: 5}));
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("does not treat a deployment as a material trigger for an automation stall", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const now = new Date("2026-07-27T16:00:00.000Z");
    const deploymentSha = "c".repeat(40);
    prismaMocks.automationRun.upsert.mockResolvedValue({
      id: `cm_deploy_${deploymentSha}`,
    });
    prismaMocks.courseSupportIncident.findMany.mockResolvedValue([
      { courseId: "course-stalled" },
    ]);
    transactionMocks.courseMonitoringEvent.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: "deployment-stalled-event" });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-stalled",
      cycle: 5,
      revision: 11,
      status: "AUTO_INVESTIGATING",
      humanReviewReason: "AUTOMATION_STALLED",
      activeBatchId: null,
      failureFingerprint: "SOURCE:UNKNOWN",
      activeRealSearchCount: 1,
      escalatedAt: new Date("2026-07-27T15:30:00.000Z"),
      firstSeenAt: new Date("2026-07-27T15:00:00.000Z"),
    });
    transactionMocks.courseMonitoringStatus.upsert.mockResolvedValue({
      courseId: "course-stalled",
      state: "AUTO_INVESTIGATING",
      revision: 8,
    });

    await expect(
      revalidateHumanReviewCoursesForDeployment({ deploymentSha, now }),
    ).resolves.toEqual({
      considered: 0,
      requeued: 0,
      retainedAuthoritativeFinals: 0,
    });
    await expect(
      revalidateHumanReviewCoursesForDeployment({ deploymentSha, now }),
    ).resolves.toEqual({
      considered: 0,
      requeued: 0,
      retainedAuthoritativeFinals: 0,
    });

    expect(prismaMocks.courseSupportIncident.findMany).toHaveBeenCalledWith(expect.objectContaining({take: 5}));
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("limits deployment inspection to the affected discovery class without batching unrelated parked incidents", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const now = new Date("2026-07-27T16:00:00.000Z");
    const deploymentSha = "b".repeat(40);
    const candidates = Array.from({ length: 25 }, (_, index) => ({
      courseId: `course-${index + 1}`,
    }));
    prismaMocks.automationRun.upsert.mockResolvedValue({
      id: `cm_deploy_${deploymentSha}`,
    });
    prismaMocks.courseSupportIncident.findMany
      .mockResolvedValueOnce(candidates.slice(0, 20))
      .mockResolvedValueOnce(candidates.slice(20));
    transactionMocks.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    transactionMocks.courseSupportIncident.findUnique.mockImplementation(
      async ({ where }: { where: { courseId: string } }) => ({
        id: `incident-${where.courseId}`,
        courseId: where.courseId,
        cycle: 2,
        revision: 7,
        status: "NEEDS_HUMAN",
        humanReviewReason: "CAPTCHA_OR_QUEUE",
        activeBatchId: null,
        failureFingerprint: "SOURCE:UNKNOWN",
        activeRealSearchCount: 1,
        escalatedAt: new Date("2026-07-27T15:30:00.000Z"),
        firstSeenAt: new Date("2026-07-27T15:00:00.000Z"),
      }),
    );
    transactionMocks.courseMonitoringStatus.upsert.mockImplementation(
      async ({ where }: { where: { courseId: string } }) => ({
        courseId: where.courseId,
        state:
          where.courseId === "course-25"
            ? "FINAL_MANUAL"
            : "ENGINEERING_VERIFICATION_NEEDED",
        revision: 4,
      }),
    );

    await expect(
      revalidateHumanReviewCoursesForDeployment({ deploymentSha, now }),
    ).resolves.toEqual({
      considered: 0,
      requeued: 0,
      retainedAuthoritativeFinals: 0,
    });
    await expect(
      revalidateHumanReviewCoursesForDeployment({ deploymentSha, now }),
    ).resolves.toEqual({
      considered: 0,
      requeued: 0,
      retainedAuthoritativeFinals: 0,
    });

    expect(prismaMocks.courseSupportIncident.findMany).toHaveBeenCalledWith(expect.objectContaining({take: 5}));
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("opens a fresh playbook cycle and queues real searches when provider metadata changes during human review", async () => {
    const now = new Date("2026-08-11T13:00:00.000Z");
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      cycle: 4,
      revision: 9,
      status: "NEEDS_HUMAN",
      kind: "FETCH_FAILED",
      providerFamilyKey: "CPS",
      failureClass: "CHALLENGE",
      activeBatchId: null,
      activeRealSearchCount: 2,
      failureFingerprint: "CPS:CHALLENGE",
      humanReviewReason: "CAPTCHA_OR_QUEUE",
      resolution: null,
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "ENGINEERING_VERIFICATION_NEEDED",
      revision: 6,
    });
    transactionMocks.teeSearch.updateMany.mockResolvedValue({ count: 2 });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: {
          providerFamilyKey: "CPS",
          bookingMetadata: { parserVersion: 1, tenantId: "tenant" },
        },
        after: {
          providerFamilyKey: "CPS",
          bookingMetadata: { parserVersion: 2, tenantId: "tenant" },
        },
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      }),
    ).resolves.toEqual({
      outcome: "REQUEUED",
      changedFields: ["bookingMetadata"],
      searchesQueued: 2,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "incident-1",
          cycle: 4,
          revision: 9,
        }),
        data: expect.objectContaining({
          cycle: { increment: 1 },
          status: "AUTO_INVESTIGATING",
          humanReviewReason: null,
          nextAttemptAt: now,
        }),
      }),
    );
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        courseId: "course-1",
        revision: 6,
        state: "ENGINEERING_VERIFICATION_NEEDED",
      },
      data: {
        state: "AUTO_INVESTIGATING",
        failureFingerprint: "CPS:CHALLENGE",
        firstDegradedAt: now,
        nextAutomaticAttemptAt: now,
        revalidationRequestedAt: now,
        stateChangedAt: now,
        revision: { increment: 1 },
      },
    });
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "REVALIDATION_REQUESTED",
        source: "COURSE_SUPPORT_RESPONDER",
        idempotencyKey: expect.stringMatching(
          /^course-provider-evidence-revalidate:/u,
        ),
        audit: expect.objectContaining({
          priorCycle: 4,
          cycle: 5,
          changedFields: ["bookingMetadata"],
          customerDataIncluded: false,
        }),
      }),
    });
    const event =
      transactionMocks.courseMonitoringEvent.create.mock.calls.at(-1)?.[0];
    expect(JSON.stringify(event)).not.toContain("tenant");
  });

  it("keeps a trusted account-required discovery in parked engineering review", async () => {
    const now = new Date("2026-08-18T17:15:00.000Z");
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-account-required",
      cycle: 3,
      revision: 7,
      status: "NEEDS_HUMAN",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "UNSUPPORTED_FAMILY",
      activeBatchId: null,
      activeRealSearchCount: 0,
      failureFingerprint: "old-source-fingerprint",
      humanReviewReason: "AUTOMATION_STALLED",
      resolution: null,
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "ENGINEERING_VERIFICATION_NEEDED",
      revision: 5,
    });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-account-required",
        before: {
          providerFamilyKey: "SOURCE_MISSING",
          detectedBookingUrl: null,
          automationReason: "OTHER",
          bookingAccessMode: "UNKNOWN",
        },
        after: {
          providerFamilyKey: "driverpos.io",
          detectedBookingUrl: "https://provider.example/tenant/sign-in",
          automationReason: "ACCOUNT_REQUIRED",
          bookingAccessMode: "ACCOUNT_REQUIRED",
        },
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      }),
    ).resolves.toMatchObject({
      outcome: "HUMAN_REVIEW_PRESERVED",
      searchesQueued: 0,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: "incident-account-required",
        cycle: 3,
        revision: 7,
        activeBatchId: null,
        status: "NEEDS_HUMAN",
      },
      data: expect.objectContaining({
        status: "NEEDS_HUMAN",
        providerFamilyKey: "driverpos.io",
        failureClass: "AUTH",
        humanReviewReason: "ACCOUNT_REQUIRED",
        latestMessage:
          "Verified official course evidence indicates an account is required to view tee times.",
        nextAttemptAt: null,
        escalatedAt: now,
        nextReminderAt: now,
        revision: { increment: 1 },
      }),
    });
    const incidentUpdate =
      transactionMocks.courseSupportIncident.updateMany.mock.calls.at(-1)?.[0]
        ?.data;
    expect(incidentUpdate).toHaveProperty("status", "NEEDS_HUMAN");
    expect(incidentUpdate).not.toHaveProperty("cycle");
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        courseId: "course-account-required",
        revision: 5,
        state: "ENGINEERING_VERIFICATION_NEEDED",
      },
      data: expect.objectContaining({
        state: "ENGINEERING_VERIFICATION_NEEDED",
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
      }),
    });
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "HUMAN_REVIEW_REQUESTED",
        toState: "ENGINEERING_VERIFICATION_NEEDED",
        audit: expect.objectContaining({
          cycle: 3,
          customerState: "NEEDS_HUMAN_REVIEW",
          humanReviewReason: "ACCOUNT_REQUIRED",
          parkedUntilMaterialChange: true,
          automaticRetrySuppressed: true,
          customerDataIncluded: false,
        }),
      }),
    });
  });

  it("parks an unowned stalled automatic incident when account-required evidence is conclusive", async () => {
    const now = new Date("2026-08-18T17:30:00.000Z");
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-auto-account-required",
      cycle: 4,
      revision: 9,
      status: "AUTO_INVESTIGATING",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "SOURCE_MISSING",
      failureClass: "UNSUPPORTED_FAMILY",
      activeBatchId: null,
      activeRealSearchCount: 1,
      failureFingerprint: "old-source-fingerprint",
      humanReviewReason: "AUTOMATION_STALLED",
      resolution: null,
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "AUTO_INVESTIGATING",
      revision: 6,
    });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-auto-account-required",
        before: {
          providerFamilyKey: "SOURCE_MISSING",
          detectedBookingUrl: null,
          automationReason: "OTHER",
          bookingAccessMode: "UNKNOWN",
        },
        after: {
          providerFamilyKey: "driverpos.io",
          detectedBookingUrl: "https://provider.example/tenant/sign-in",
          automationReason: "ACCOUNT_REQUIRED",
          bookingAccessMode: "ACCOUNT_REQUIRED",
        },
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      }),
    ).resolves.toMatchObject({
      outcome: "HUMAN_REVIEW_PRESERVED",
      searchesQueued: 0,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: "incident-auto-account-required",
        cycle: 4,
        revision: 9,
        activeBatchId: null,
        status: "AUTO_INVESTIGATING",
      },
      data: expect.objectContaining({
        status: "NEEDS_HUMAN",
        humanReviewReason: "ACCOUNT_REQUIRED",
        nextAttemptAt: null,
        escalatedAt: now,
      }),
    });
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        courseId: "course-auto-account-required",
        revision: 6,
        state: "AUTO_INVESTIGATING",
      },
      data: expect.objectContaining({
        state: "ENGINEERING_VERIFICATION_NEEDED",
        nextAutomaticAttemptAt: null,
        revalidationRequestedAt: null,
      }),
    });
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });

  it("re-reads an eligible parked incident after a stale provider-evidence CAS", async () => {
    const now = new Date("2026-08-11T13:02:00.000Z");
    transactionMocks.courseSupportIncident.findUnique
      .mockResolvedValueOnce({
        id: "incident-provider-race",
        cycle: 4,
        revision: 9,
        status: "NEEDS_HUMAN",
        kind: "FETCH_FAILED",
        providerFamilyKey: "CPS",
        failureClass: "CHALLENGE",
        activeBatchId: null,
        activeRealSearchCount: 2,
        failureFingerprint: "CPS:CHALLENGE",
        humanReviewReason: "AUTOMATION_STALLED",
        resolution: null,
      })
      .mockResolvedValueOnce({
        id: "incident-provider-race",
        cycle: 4,
        revision: 10,
        status: "NEEDS_HUMAN",
        kind: "FETCH_FAILED",
        providerFamilyKey: "CPS",
        failureClass: "CHALLENGE",
        activeBatchId: null,
        activeRealSearchCount: 2,
        failureFingerprint: "CPS:CHALLENGE",
        humanReviewReason: "AUTOMATION_STALLED",
        resolution: null,
      });
    transactionMocks.courseSupportIncident.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "ENGINEERING_VERIFICATION_NEEDED",
      revision: 6,
    });
    transactionMocks.teeSearch.updateMany.mockResolvedValue({ count: 2 });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: { bookingMetadata: { parserVersion: 1 } },
        after: { bookingMetadata: { parserVersion: 2 } },
        source: "OPERATOR_CLI",
        now,
      }),
    ).resolves.toEqual({
      outcome: "REQUEUED",
      changedFields: ["bookingMetadata"],
      searchesQueued: 2,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledTimes(2);
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "incident-provider-race",
          cycle: 4,
          revision: 10,
          activeBatchId: null,
        }),
        data: expect.objectContaining({
          cycle: { increment: 1 },
          status: "AUTO_INVESTIGATING",
          attemptCount: 0,
          nextAttemptAt: now,
        }),
      }),
    );
    expect(transactionMocks.teeSearch.updateMany).toHaveBeenCalledTimes(1);
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledTimes(
      1,
    );
  });

  it("continues the unowned reopen when batch ownership ends during a provider-evidence CAS", async () => {
    const now = new Date("2026-08-11T13:03:00.000Z");
    transactionMocks.courseSupportIncident.findUnique
      .mockResolvedValueOnce({
        id: "incident-owner-race",
        cycle: 4,
        revision: 9,
        status: "AUTO_INVESTIGATING",
        kind: "NEEDS_ADAPTER",
        providerFamilyKey: "CPS",
        failureClass: "MISSING_METADATA",
        activeBatchId: "batch-1",
        activeRealSearchCount: 1,
        failureFingerprint: "CPS:MISSING_METADATA",
        humanReviewReason: null,
        resolution: null,
        activeBatch: {
          status: "IMPLEMENTING",
          releaseSha: null,
          deployedAt: null,
          recheckDispatchedAt: null,
        },
      })
      .mockResolvedValueOnce({
        id: "incident-owner-race",
        cycle: 4,
        revision: 10,
        status: "NEEDS_HUMAN",
        kind: "NEEDS_ADAPTER",
        providerFamilyKey: "CPS",
        failureClass: "MISSING_METADATA",
        activeBatchId: null,
        activeRealSearchCount: 1,
        failureFingerprint: "CPS:MISSING_METADATA",
        humanReviewReason: "AUTOMATION_STALLED",
        resolution: null,
        activeBatch: null,
      });
    transactionMocks.courseSupportIncident.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "ENGINEERING_VERIFICATION_NEEDED",
      revision: 6,
    });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: { detectedBookingUrl: "https://old.example/booking" },
        after: { detectedBookingUrl: "https://new.example/booking" },
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      }),
    ).resolves.toMatchObject({
      outcome: "REQUEUED",
      changedFields: ["detectedBookingUrl"],
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenNthCalledWith(1, {
      where: {
        id: "incident-owner-race",
        cycle: 4,
        revision: 9,
        status: "AUTO_INVESTIGATING",
        activeBatchId: "batch-1",
      },
      data: {
        lastSeenAt: now,
        revision: { increment: 1 },
      },
    });
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "incident-owner-race",
          revision: 10,
          activeBatchId: null,
        }),
        data: expect.objectContaining({
          cycle: { increment: 1 },
          status: "AUTO_INVESTIGATING",
        }),
      }),
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledTimes(
      1,
    );
  });

  it("preserves a factual winner after a stale provider-evidence reopen CAS", async () => {
    const now = new Date("2026-08-11T13:04:00.000Z");
    transactionMocks.courseSupportIncident.findUnique
      .mockResolvedValueOnce({
        id: "incident-factual-race",
        cycle: 4,
        revision: 9,
        status: "NEEDS_HUMAN",
        kind: "FETCH_FAILED",
        providerFamilyKey: "CPS",
        failureClass: "CHALLENGE",
        activeBatchId: null,
        activeRealSearchCount: 1,
        failureFingerprint: "CPS:CHALLENGE",
        humanReviewReason: "AUTOMATION_STALLED",
        resolution: null,
      })
      .mockResolvedValueOnce({
        id: "incident-factual-race",
        cycle: 4,
        revision: 10,
        status: "RESOLVED",
        kind: "FETCH_FAILED",
        providerFamilyKey: "CPS",
        failureClass: "CHALLENGE",
        activeBatchId: null,
        activeRealSearchCount: 1,
        failureFingerprint: "CPS:CHALLENGE",
        humanReviewReason: null,
        resolution: "DIRECT_BOOKING_CLASSIFIED",
      });
    transactionMocks.courseSupportIncident.updateMany.mockResolvedValueOnce({
      count: 0,
    });
    transactionMocks.courseMonitoringStatus.findUnique
      .mockResolvedValueOnce({
        state: "ENGINEERING_VERIFICATION_NEEDED",
        revision: 6,
      })
      .mockResolvedValueOnce({
        state: "FINAL_MANUAL",
        revision: 7,
      });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: { bookingAccessMode: "UNKNOWN" },
        after: { bookingAccessMode: "PUBLIC_SIGNED_OUT" },
        source: "OPERATOR_CLI",
        now,
      }),
    ).resolves.toEqual({
      outcome: "AUTHORITATIVE_FINAL_PRESERVED",
      changedFields: ["bookingAccessMode"],
      searchesQueued: 0,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledTimes(1);
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        incidentId: "incident-factual-race",
        fromState: "FINAL_MANUAL",
        toState: "FINAL_MANUAL",
        audit: expect.objectContaining({ authoritativeFinalRetained: true }),
      }),
    });
  });

  it("aborts after repeated eligible provider-evidence CAS misses", async () => {
    const now = new Date("2026-08-11T13:04:30.000Z");
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-provider-conflict",
      cycle: 4,
      revision: 9,
      status: "NEEDS_HUMAN",
      kind: "FETCH_FAILED",
      providerFamilyKey: "CPS",
      failureClass: "CHALLENGE",
      activeBatchId: null,
      activeRealSearchCount: 1,
      failureFingerprint: "CPS:CHALLENGE",
      humanReviewReason: "AUTOMATION_STALLED",
      resolution: null,
    });
    transactionMocks.courseSupportIncident.updateMany.mockResolvedValue({
      count: 0,
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "ENGINEERING_VERIFICATION_NEEDED",
      revision: 6,
    });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChangeInTransaction(
        transactionMocks as never,
        {
          courseId: "course-1",
          before: { bookingMetadata: { parserVersion: 1 } },
          after: { bookingMetadata: { parserVersion: 2 } },
          source: "OPERATOR_CLI",
          now,
        },
      ),
    ).rejects.toThrow(
      "Course provider-evidence revalidation write conflict while opening a fresh cycle.",
    );

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledTimes(3);
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
  });

  it("reopens a resolved technical final under the current provider family when material evidence changes", async () => {
    const now = new Date("2026-08-11T13:05:00.000Z");
    const nextFailureFingerprint = buildProviderFailureFingerprint({
      providerFamilyKey: "FOREUP",
      failureClass: "UNSUPPORTED_FAMILY",
      operation: "METADATA",
      httpStatus: null,
    });
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-technical-final",
      cycle: 4,
      revision: 9,
      status: "RESOLVED",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "TENFORE",
      failureClass: "UNSUPPORTED_FAMILY",
      failureFingerprint: "old-family-fingerprint",
      activeBatchId: null,
      activeRealSearchCount: 1,
      humanReviewReason: null,
      resolution: "TECHNICAL_LIMITATION_CLASSIFIED",
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "FINAL_TECHNICAL",
      revision: 6,
    });
    transactionMocks.teeSearch.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: { providerFamilyKey: "TENFORE" },
        after: { providerFamilyKey: "FOREUP" },
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      }),
    ).resolves.toEqual({
      outcome: "REQUEUED",
      changedFields: ["providerFamilyKey"],
      searchesQueued: 1,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: "incident-technical-final",
        cycle: 4,
        revision: 9,
        activeBatchId: null,
        status: "RESOLVED",
        resolution: "TECHNICAL_LIMITATION_CLASSIFIED",
      },
      data: expect.objectContaining({
        cycle: { increment: 1 },
        status: "AUTO_INVESTIGATING",
        providerFamilyKey: "FOREUP",
        failureFingerprint: nextFailureFingerprint,
        occurrenceCount: 1,
        lastAttemptAt: null,
        attemptCount: 0,
        firstSeenAt: now,
        nextAttemptAt: now,
        resolvedAt: null,
        resolution: null,
        decisionAt: null,
      }),
    });
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        courseId: "course-1",
        revision: 6,
        state: "FINAL_TECHNICAL",
      },
      data: {
        state: "AUTO_INVESTIGATING",
        failureFingerprint: nextFailureFingerprint,
        firstDegradedAt: now,
        nextAutomaticAttemptAt: now,
        revalidationRequestedAt: now,
        stateChangedAt: now,
        revision: { increment: 1 },
      },
    });
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        failureFingerprint: nextFailureFingerprint,
        audit: expect.objectContaining({
          priorCycle: 4,
          cycle: 5,
          reason: "TECHNICAL_FINAL_PROVIDER_EVIDENCE_CHANGED",
          priorProviderFamilyKey: "TENFORE",
          providerFamilyKey: "FOREUP",
          providerFamilyChanged: true,
        }),
      }),
    });
  });

  it("uses the execution fingerprint fields as the material-change projection", () => {
    expect(
      getMaterialProviderEvidenceChanges(
        {
          timeZone: "America/New_York",
          bookingWindowDaysAhead: 7,
          bookingReleaseTimeLocal: "07:00",
          bookingWindowConfidence: 0.75,
          bookingAccessMode: "ACCOUNT_REQUIRED",
          isPublic: false,
          intelligenceConfidence: 0.55,
        },
        {
          timeZone: "America/Chicago",
          bookingWindowDaysAhead: 14,
          bookingReleaseTimeLocal: "08:00",
          bookingWindowConfidence: 0.95,
          bookingAccessMode: "PUBLIC_SIGNED_OUT",
          isPublic: true,
          intelligenceConfidence: 0.95,
        },
      ),
    ).toEqual([
      "timeZone",
      "bookingWindowDaysAhead",
      "bookingReleaseTimeLocal",
      "bookingWindowConfidence",
      "bookingAccessMode",
      "isPublic",
      "intelligenceConfidence",
    ]);
  });

  it("invalidates older match generations and queues real searches when material evidence changes without an incident", async () => {
    const priorSuccessAt = new Date("2026-08-11T12:00:00.000Z");
    const providerEvidenceObservedAt = new Date("2026-08-11T12:05:00.000Z");
    const matches = createHybridMatchFixture(priorSuccessAt);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue(null);
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "HEALTHY",
      revision: 4,
      lastSuccessfulAt: priorSuccessAt,
      lastFailureAt: null,
    });
    transactionMocks.teeSearch.updateMany.mockResolvedValue({ count: 2 });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: {
          layoutHoleCounts: [18],
          layoutHolesVerifiedAt: priorSuccessAt,
        },
        after: {
          layoutHoleCounts: [9],
          layoutHolesVerifiedAt: providerEvidenceObservedAt,
        },
        source: "OPERATOR_CLI",
        now: providerEvidenceObservedAt,
      }),
    ).resolves.toEqual({
      outcome: "NOT_ACTIONABLE",
      changedFields: ["layoutHoleCounts"],
      searchesQueued: 2,
    });
    expect(matches.rows.filter((row) => row.mode === "SIMULATOR")).toEqual(
      matches.simulatorBefore,
    );
    expect(matches.rows.filter((row) => row.mode === "OUTDOOR")).toEqual([
      expect.objectContaining({ alertStatus: "PENDING", availabilityStatus: "UNKNOWN", availabilityCycle: 4 }),
      expect.objectContaining({ alertStatus: "SENT", availabilityStatus: "UNKNOWN", availabilityCycle: 4 }),
    ]);

    expect(transactionMocks.teeTimeMatch.updateMany).toHaveBeenCalledWith({
      where: {
        courseId: "course-1",
        availabilityStatus: "AVAILABLE",
        lastConfirmedAt: { lte: providerEvidenceObservedAt },
        teeSearch: { mode: "OUTDOOR" },
      },
      data: {
        availabilityStatus: "UNKNOWN",
        availabilityCycle: { increment: 1 },
      },
    });
    expect(transactionMocks.teeSearch.updateMany).toHaveBeenCalledWith({
      where: {
        status: "ACTIVE",
        mode: "OUTDOOR",
        trafficClass: { notIn: ["AUTOMATION", "TEST"] },
        preferences: { some: { courseId: "course-1" } },
      },
      data: {
        nextCheckAt: providerEvidenceObservedAt,
        recheckRequestedAt: providerEvidenceObservedAt,
      },
    });
  });

  it.each([
    {
      label: "private-course confidence",
      before: {
        isPublic: false,
        intelligenceVerifiedAt: new Date("2026-08-10T13:15:00.000Z"),
        intelligenceReviewAt: new Date("2026-09-10T13:15:00.000Z"),
        intelligenceConfidence: 0.55,
      },
      after: {
        isPublic: false,
        intelligenceVerifiedAt: new Date("2026-08-10T13:15:00.000Z"),
        intelligenceReviewAt: new Date("2026-09-10T13:15:00.000Z"),
        intelligenceConfidence: 0.95,
      },
      changedField: "intelligenceConfidence",
    },
    {
      label: "public-access classification",
      before: {
        isPublic: false,
        intelligenceVerifiedAt: new Date("2026-08-10T13:15:00.000Z"),
        intelligenceReviewAt: new Date("2026-09-10T13:15:00.000Z"),
        intelligenceConfidence: 0.95,
      },
      after: {
        isPublic: true,
        intelligenceVerifiedAt: new Date("2026-08-10T13:15:00.000Z"),
        intelligenceReviewAt: new Date("2026-09-10T13:15:00.000Z"),
        intelligenceConfidence: 0.95,
      },
      changedField: "isPublic",
    },
  ] as const)(
    "reopens parked work when only $label changes",
    async ({ before, after, changedField }) => {
      const now = new Date("2026-08-11T13:15:00.000Z");
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-private-recheck",
        cycle: 6,
        revision: 11,
        status: "NEEDS_HUMAN",
        activeBatchId: null,
        activeRealSearchCount: 1,
        failureFingerprint: "IDENTITY:RECHECK",
        humanReviewReason: "AUTOMATION_STALLED",
        resolution: null,
      });
      transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
        state: "ENGINEERING_VERIFICATION_NEEDED",
        revision: 5,
      });
      transactionMocks.teeSearch.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        revalidateCourseMonitoringForProviderEvidenceChange({
          courseId: "course-1",
          before,
          after,
          source: "COURSE_SUPPORT_RESPONDER",
          now,
        }),
      ).resolves.toEqual({
        outcome: "REQUEUED",
        changedFields: [changedField],
        searchesQueued: 1,
      });

      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "incident-private-recheck",
            cycle: 6,
            revision: 11,
            activeBatchId: null,
          }),
          data: expect.objectContaining({
            cycle: { increment: 1 },
            status: "AUTO_INVESTIGATING",
            nextAttemptAt: now,
          }),
        }),
      );
      expect(
        transactionMocks.courseMonitoringStatus.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          courseId: "course-1",
          revision: 5,
          state: "ENGINEERING_VERIFICATION_NEEDED",
        },
        data: {
          state: "AUTO_INVESTIGATING",
          failureFingerprint: "IDENTITY:RECHECK",
          firstDegradedAt: now,
          nextAutomaticAttemptAt: now,
          revalidationRequestedAt: now,
          stateChangedAt: now,
          revision: { increment: 1 },
        },
      });
      expect(transactionMocks.teeSearch.updateMany).toHaveBeenCalledWith({
        where: {
          status: "ACTIVE",
          mode: "OUTDOOR",
          trafficClass: { notIn: ["AUTOMATION", "TEST"] },
          preferences: { some: { courseId: "course-1" } },
        },
        data: { nextCheckAt: now, recheckRequestedAt: now },
      });
    },
  );

  it("queues one fresh real-search recheck when material provider evidence changes after batch dispatch", async () => {
    const now = new Date("2026-08-11T13:30:00.000Z");
    const providerSnapshotFingerprint = "a".repeat(64);
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-1",
      cycle: 4,
      revision: 9,
      status: "AUTO_INVESTIGATING",
      activeBatchId: "batch-1",
      activeRealSearchCount: 1,
      failureFingerprint: "CPS:MISSING_METADATA",
      humanReviewReason: null,
      resolution: null,
      activeBatch: {
        status: "VERIFYING",
        releaseSha: "b".repeat(40),
        deployedAt: new Date("2026-08-11T13:20:00.000Z"),
        recheckDispatchedAt: new Date("2026-08-11T13:21:00.000Z"),
      },
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "AUTO_INVESTIGATING",
      revision: 6,
    });
    transactionMocks.courseMonitoringEvent.findUnique
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: "provider-recheck-event" });
    transactionMocks.teeSearch.updateMany.mockResolvedValue({ count: 1 });

    const revalidate = () =>
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: {
          timeZone: "America/New_York",
          detectedBookingUrl: "https://old.example/booking",
        },
        after: {
          timeZone: "America/New_York",
          detectedBookingUrl: "https://new.example/booking",
        },
        providerSnapshotFingerprint,
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      });

    await expect(revalidate()).resolves.toEqual({
      outcome: "RECHECK_QUEUED",
      changedFields: ["detectedBookingUrl"],
      searchesQueued: 1,
    });
    await expect(revalidate()).resolves.toEqual({
      outcome: "REPLAYED",
      changedFields: ["detectedBookingUrl"],
      searchesQueued: 0,
    });

    expect(transactionMocks.teeSearch.updateMany).toHaveBeenCalledTimes(1);
    expect(transactionMocks.teeSearch.updateMany).toHaveBeenCalledWith({
      where: {
        status: "ACTIVE",
        mode: "OUTDOOR",
        trafficClass: { notIn: ["AUTOMATION", "TEST"] },
        date: { gte: expect.any(Date) },
        preferences: { some: { courseId: "course-1" } },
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
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledTimes(
      1,
    );
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        incidentId: "incident-1",
        eventType: "REVALIDATION_REQUESTED",
        idempotencyKey: expect.stringMatching(
          /^course-provider-evidence-recheck:/u,
        ),
        audit: expect.objectContaining({
          cycle: 4,
          providerSnapshotFingerprint,
          exactReleaseProgression: true,
          postDispatchRecheck: true,
          customerDataIncluded: false,
        }),
      }),
    });
  });

  it("invalidates active-batch proof when material provider evidence changes before dispatch", async () => {
    const now = new Date("2026-08-11T13:45:00.000Z");
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-owned-material-change",
      cycle: 3,
      revision: 7,
      status: "AUTO_INVESTIGATING",
      kind: "NEEDS_ADAPTER",
      providerFamilyKey: "TENFORE",
      failureClass: "UNSUPPORTED_FAMILY",
      failureFingerprint: "claimed-family-fingerprint",
      activeBatchId: "batch-1",
      activeRealSearchCount: 1,
      humanReviewReason: null,
      resolution: null,
      activeBatch: {
        status: "CLAIMED",
        releaseSha: null,
        deployedAt: null,
        recheckDispatchedAt: null,
      },
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "AUTO_INVESTIGATING",
      revision: 5,
    });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: { providerFamilyKey: "TENFORE" },
        after: { providerFamilyKey: "FOREUP" },
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      }),
    ).resolves.toEqual({
      outcome: "NOT_ACTIONABLE",
      changedFields: ["providerFamilyKey"],
      searchesQueued: 0,
    });

    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: "incident-owned-material-change",
        cycle: 3,
        revision: 7,
        status: "AUTO_INVESTIGATING",
        activeBatchId: "batch-1",
      },
      data: {
        lastSeenAt: now,
        revision: { increment: 1 },
      },
    });
    const freshnessWrite =
      transactionMocks.courseSupportIncident.updateMany.mock.calls.at(-1)?.[0]
        ?.data;
    expect(freshnessWrite).not.toHaveProperty("providerFamilyKey");
    expect(freshnessWrite).not.toHaveProperty("failureFingerprint");
    expect(
      transactionMocks.courseMonitoringEvent.create,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });

  it("immediately restarts an automation-stalled cycle when access and monitoring evidence changes", async () => {
    const now = new Date("2026-08-11T14:00:00.000Z");
    transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
      id: "incident-stalled",
      cycle: 7,
      revision: 12,
      status: "AUTO_INVESTIGATING",
      activeBatchId: null,
      activeRealSearchCount: 1,
      failureFingerprint: "READER:PARSER",
      humanReviewReason: "AUTOMATION_STALLED",
      resolution: null,
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      state: "AUTO_INVESTIGATING",
      revision: 3,
    });

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: {
          bookingAccessMode: "CAPTCHA_OR_QUEUE",
          monitoringMode: "LOCAL_READER_ONLY",
        },
        after: {
          bookingAccessMode: "PUBLIC_SIGNED_OUT",
          monitoringMode: "AUTOMATIC",
        },
        source: "LOCAL_READER",
        now,
      }),
    ).resolves.toMatchObject({
      outcome: "REQUEUED",
      changedFields: ["monitoringMode", "bookingAccessMode"],
    });

    expect(transactionMocks.teeSearch.updateMany).toHaveBeenCalledWith({
      where: {
        status: "ACTIVE",
        mode: "OUTDOOR",
        trafficClass: { notIn: ["AUTOMATION", "TEST"] },
        preferences: { some: { courseId: "course-1" } },
      },
      data: { nextCheckAt: now, recheckRequestedAt: now },
    });
    expect(transactionMocks.courseMonitoringEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        audit: expect.objectContaining({
          reason: "AUTOMATION_STALLED_PROVIDER_EVIDENCE_CHANGED",
        }),
      }),
    });
  });

  it("ignores immaterial evidence refreshes and metadata key-order changes", async () => {
    const now = new Date("2026-08-11T15:00:00.000Z");

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: {
          providerFamilyKey: "FOREUP",
          bookingMetadata: { bookingClassId: 8, scheduleId: 4 },
          policyNotes: "older note",
          intelligenceVerifiedAt: new Date("2026-08-10T00:00:00.000Z"),
        },
        after: {
          providerFamilyKey: "FOREUP",
          bookingMetadata: { scheduleId: 4, bookingClassId: 8 },
          policyNotes: "newer note",
          intelligenceVerifiedAt: now,
        },
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      }),
    ).resolves.toEqual({
      outcome: "IMMATERIAL",
      changedFields: [],
      searchesQueued: 0,
    });

    expect(prismaMocks.$transaction).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });

  it("does not reopen parked work for a timestamp-only evidence refresh", async () => {
    const now = new Date("2026-08-11T15:30:00.000Z");

    await expect(
      revalidateCourseMonitoringForProviderEvidenceChange({
        courseId: "course-1",
        before: {
          intelligenceVerifiedAt: new Date("2026-08-10T00:00:00.000Z"),
          intelligenceReviewAt: new Date("2026-09-10T00:00:00.000Z"),
          bookingWindowCheckedAt: new Date("2026-08-10T01:00:00.000Z"),
          bookingWindowObservedAt: new Date("2026-08-10T01:00:00.000Z"),
        },
        after: {
          intelligenceVerifiedAt: now,
          intelligenceReviewAt: new Date("2026-09-11T00:00:00.000Z"),
          bookingWindowCheckedAt: now,
          bookingWindowObservedAt: now,
        },
        source: "COURSE_SUPPORT_RESPONDER",
        now,
      }),
    ).resolves.toEqual({
      outcome: "IMMATERIAL",
      changedFields: [],
      searchesQueued: 0,
    });

    expect(prismaMocks.$transaction).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseSupportIncident.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["FINAL_MANUAL", "DIRECT_BOOKING_CLASSIFIED"],
    ["FINAL_IDENTITY", "IDENTITY_CLASSIFIED"],
  ])(
    "preserves authoritative %s when provider evidence changes",
    async (state, resolution) => {
      const now = new Date("2026-08-11T16:00:00.000Z");
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-final",
        cycle: 2,
        revision: 5,
        status: "RESOLVED",
        activeBatchId: null,
        activeRealSearchCount: 1,
        failureFingerprint: "FACTUAL:FINAL",
        humanReviewReason: null,
        resolution,
      });
      transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
        state,
        revision: 8,
      });

      await expect(
        revalidateCourseMonitoringForProviderEvidenceChange({
          courseId: "course-1",
          before: { detectedBookingUrl: "https://old.example/booking" },
          after: { detectedBookingUrl: "https://new.example/booking" },
          source: "OPERATOR_CLI",
          now,
        }),
      ).resolves.toMatchObject({
        outcome: "AUTHORITATIVE_FINAL_PRESERVED",
        searchesQueued: 0,
      });

      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseMonitoringStatus.updateMany,
      ).not.toHaveBeenCalled();
      expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
      expect(
        transactionMocks.courseMonitoringEvent.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          fromState: state,
          toState: state,
          idempotencyKey: expect.stringMatching(
            /^course-provider-evidence-revalidate:/u,
          ),
          audit: expect.objectContaining({ authoritativeFinalRetained: true }),
        }),
      });
    },
  );

  it.each([
    [
      "verified-public correction",
      {
        kind: "VERIFIED_PUBLIC" as const,
        observedAt: new Date("2026-08-12T11:00:00.000Z"),
        policyNotes: "Verified public correction.",
      },
      {
        isPublic: true,
        automationEligibility: "NEEDS_REVIEW",
        automationReason: "NONE",
        policyNotes: "Verified public correction.",
        intelligenceVerifiedAt: new Date("2026-08-12T11:00:00.000Z"),
        intelligenceReviewAt: null,
        intelligenceConfidence: 1,
      },
      new Date("2026-08-12T11:00:00.000Z"),
    ],
    [
      "review deactivation",
      { kind: "DEACTIVATED" as const },
      {
        isPublic: null,
        automationEligibility: "NEEDS_REVIEW",
        automationReason: "NONE",
        policyNotes: null,
        intelligenceVerifiedAt: null,
        intelligenceReviewAt: null,
        intelligenceConfidence: null,
      },
      new Date("2026-08-12T12:00:00.000Z"),
    ],
  ])(
    "atomically invalidates an exact review-derived final after %s and queues fail-closed revalidation",
    async (_label, correction, expectedCourseData, cycleEvidenceAt) => {
      prismaMocks.$transaction.mockReset();
      prismaMocks.$transaction.mockImplementation(async (worker) =>
        worker(transactionMocks),
      );
      const priorObservedAt = new Date("2026-08-12T10:00:00.000Z");
      const now = new Date("2026-08-12T12:00:00.000Z");
      const policyNotes = "Verified private review evidence.";
      transactionMocks.course.findUnique.mockResolvedValue({
        isPublic: false,
        automationEligibility: "BLOCKED",
        automationReason: "OTHER",
        policyNotes,
        intelligenceVerifiedAt: priorObservedAt,
        intelligenceReviewAt: null,
        intelligenceConfidence: 1,
      });
      transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
        courseId: "course-1",
        state: "FINAL_IDENTITY",
        lastSuccessfulAt: null,
        lastFailureAt: priorObservedAt,
        revision: 8,
      });
      transactionMocks.courseSupportIncident.findUnique.mockResolvedValue({
        id: "incident-identity",
        cycle: 2,
        status: "RESOLVED",
        resolution: "IDENTITY_CLASSIFIED",
        activeBatchId: null,
        confirmedAt: priorObservedAt,
        lastSeenAt: priorObservedAt,
        activeRealSearchCount: 1,
        revision: 5,
      });
      const acceptReview = vi.fn(async () => undefined);

      await expect(
        invalidateReviewDerivedIdentityFinal({
          courseId: "course-1",
          expectedReview: { observedAt: priorObservedAt, policyNotes },
          correction,
          now,
          onReviewAccepted: acceptReview,
        }),
      ).resolves.toEqual({
        reviewAccepted: true,
        finalInvalidated: true,
        reason: "automatic_revalidation_queued",
        searchesQueued: 1,
      });

      expect(acceptReview).toHaveBeenCalledWith(transactionMocks);
      expect(transactionMocks.course.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: "course-1",
          isPublic: false,
          policyNotes,
          intelligenceVerifiedAt: priorObservedAt,
        }),
        data: expectedCourseData,
      });
      expect(
        transactionMocks.courseMonitoringStatus.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          courseId: "course-1",
          state: "FINAL_IDENTITY",
          revision: 8,
        },
        data: expect.objectContaining({
          state: "AUTO_INVESTIGATING",
          nextAutomaticAttemptAt: now,
          revalidationRequestedAt: now,
        }),
      });
      expect(
        transactionMocks.courseSupportIncident.updateMany,
      ).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: "incident-identity",
          cycle: 2,
          resolution: "IDENTITY_CLASSIFIED",
        }),
        data: expect.objectContaining({
          cycle: { increment: 1 },
          status: "AUTO_INVESTIGATING",
          firstSeenAt: cycleEvidenceAt,
          confirmedAt: cycleEvidenceAt,
          lastSeenAt: cycleEvidenceAt,
          resolution: null,
          nextAttemptAt: now,
        }),
      });
      expect(transactionMocks.teeSearch.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          status: "ACTIVE",
          mode: "OUTDOOR",
          preferences: { some: { courseId: "course-1" } },
        }),
        data: { nextCheckAt: now, recheckRequestedAt: now },
      });
      expect(transactionMocks.teeTimeMatch.updateMany).not.toHaveBeenCalled();
    },
  );

  it("applies an unrelated review change without reopening a stronger factual final", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const priorObservedAt = new Date("2026-08-12T10:00:00.000Z");
    transactionMocks.course.findUnique.mockResolvedValue({
      isPublic: false,
      automationEligibility: "BLOCKED",
      automationReason: "OTHER",
      policyNotes: "Different authoritative identity evidence.",
      intelligenceVerifiedAt: new Date("2026-08-12T11:30:00.000Z"),
      intelligenceReviewAt: null,
      intelligenceConfidence: 1,
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      revision: 8,
    });
    const acceptReview = vi.fn(async () => undefined);

    await expect(
      invalidateReviewDerivedIdentityFinal({
        courseId: "course-1",
        expectedReview: {
          observedAt: priorObservedAt,
          policyNotes: "Old review evidence.",
        },
        correction: { kind: "DEACTIVATED" },
        now: new Date("2026-08-12T12:00:00.000Z"),
        onReviewAccepted: acceptReview,
      }),
    ).resolves.toEqual({
      reviewAccepted: true,
      finalInvalidated: false,
      reason: "unrelated_or_stronger_final",
      searchesQueued: 0,
    });
    expect(acceptReview).toHaveBeenCalledWith(transactionMocks);
    expect(transactionMocks.course.updateMany).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a concurrent review-version conflict before any final-state mutation", async () => {
    prismaMocks.$transaction.mockReset();
    prismaMocks.$transaction.mockImplementation(async (worker) =>
      worker(transactionMocks),
    );
    const priorObservedAt = new Date("2026-08-12T10:00:00.000Z");
    transactionMocks.course.findUnique.mockResolvedValue({
      isPublic: false,
      automationEligibility: "BLOCKED",
      automationReason: "OTHER",
      policyNotes: "Old review evidence.",
      intelligenceVerifiedAt: priorObservedAt,
      intelligenceReviewAt: null,
      intelligenceConfidence: 1,
    });
    transactionMocks.courseMonitoringStatus.findUnique.mockResolvedValue({
      courseId: "course-1",
      state: "FINAL_IDENTITY",
      revision: 8,
    });
    const conflict = new Error("review version changed");

    await expect(
      invalidateReviewDerivedIdentityFinal({
        courseId: "course-1",
        expectedReview: {
          observedAt: priorObservedAt,
          policyNotes: "Old review evidence.",
        },
        correction: { kind: "DEACTIVATED" },
        now: new Date("2026-08-12T12:00:00.000Z"),
        onReviewAccepted: async () => {
          throw conflict;
        },
      }),
    ).rejects.toBe(conflict);
    expect(transactionMocks.course.updateMany).not.toHaveBeenCalled();
    expect(
      transactionMocks.courseMonitoringStatus.updateMany,
    ).not.toHaveBeenCalled();
    expect(transactionMocks.teeSearch.updateMany).not.toHaveBeenCalled();
  });
});
