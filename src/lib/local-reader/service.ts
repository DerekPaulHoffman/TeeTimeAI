import { randomUUID } from "node:crypto";

import { Prisma, type LocalReaderJob } from "@prisma/client";

import { readerRefreshAfterMs } from "./cadence";
import { acknowledgeReaderActivity } from "./heartbeat-gap";
import { historyPredecessor, preserveHistoryPredecessor, restoreHistoryPredecessor } from "./history-observation";
import { finishHistoryReader, HISTORY_LEASE_MS, reserveHistoryReader } from "@/lib/automation/course-history-reader";
import { releaseHistorySlots } from "@/lib/automation/provider-request-lease";
import {
  acquireCourseMonitoringWriteLockInTransaction,
  getCourseMonitoringEscalationDeadline,
  runSerializedCourseMonitoringWrite,
} from "@/lib/automation/course-monitoring";
import {
  beginCourseProviderObservationInTransaction,
  markCourseProviderObservationUnreconciledInTransaction,
  releaseCourseProviderObservationInTransaction,
  renewCourseProviderObservationInTransaction,
  type CourseProviderObservationLease,
} from "@/lib/automation/provider-execution-marker";
import {
  AUTOMATION_WORKERS,
  completeAutomationWorker,
  startAutomationWorker,
} from "@/lib/automation/worker-state";
import { prisma } from "@/lib/prisma";
import { createLocalReaderCourseVerificationKey } from "./course-verification-key";
import { buildOwnedOfficialSourceClaim, assertOwnedOfficialSourceJobInTransaction, expireInvalidOfficialSourceClaim } from "./official-source-jobs";
import {assertDirectory,type DirectoryResult} from "./outdoor-directory";
import { validateOfficialSourceResult, type OfficialSourceResult, OFFICIAL_SOURCE_CAPABILITY } from "./official-source-contracts";
import { revalidateForOfficialSourceReader } from "./official-source-revalidation";
import { buildLocalReaderSlots } from "./reader-slots";
import { activeReaderPair, enqueueNextReaderCheck, type PairOwner } from "./reader-pair";
import {
  addIsoDateDays,
  differenceInIsoCalendarDays,
  getCourseLocalDate,
  type InventoryDateObservation,
} from "@/lib/courses/inventory-horizon";
import { zonedDateTimeToDate } from "@/lib/timezones";

import {
  LOCAL_READER_MAX_CLOCK_SKEW_MS,
  localReaderCourseKeySchema,
  localReaderResultSchema,
  validateLocalReaderResultForJob,
  type LocalReaderResult,
} from "./contracts";
import {
  getLocalReaderCourse,
  getLocalReaderCourseKey,
  getLocalReaderCourseRules,
  getLocalReaderJobUrl,
} from "./course-key";
import {
  LEGACY_READER_1_6_CAPABILITIES,
  getRequiredLocalReaderCapability,
  localReaderCapabilitiesSchema,
  readerSupportsCapability,
  type LocalReaderAgentHandshake,
} from "./capabilities";

export { getLocalReaderCourseKey } from "./course-key";

const JOB_LIFETIME_MS = 5 * 60_000;
const LEASE_LIFETIME_MS = 3 * 60_000;
// Alerts and verification leave extra time for a passive provider challenge.
// Background history can use the last poll that fits its entire shorter lease.
const MIN_AVAILABILITY_CLAIM_WINDOW_MS = 90_000;
// Allow 8s for worker startup, 32s for the directory and 10s for a signed
// report. A four-minute directory job can still outlast its first 3m lease.
const MIN_OFFICIAL_SOURCE_CLAIM_WINDOW_MS = 8_000 + 32_000 + 10_000;
const RESULT_LIFETIME_MS = 10 * 60_000;
const DEFERRED_RESULT_LIFETIME_MS = 20 * 60_000;
const ALERT_READER_ATTEMPT_LIFETIME_MS = 5 * 60_000;

function hasLiveSearchCheck(
  search: {
    status: string;
    checkStatus: string;
    checkLeaseToken: string | null;
    checkLeaseExpiresAt: Date | null;
  } | null,
  now: Date,
) {
  return Boolean(
    search?.status === "ACTIVE" &&
    search.checkStatus === "CHECKING" &&
    search.checkLeaseToken &&
    search.checkLeaseExpiresAt &&
    search.checkLeaseExpiresAt > now,
  );
}

export async function expireOverdueLocalReaderJobs(now = new Date()) {
  const overdueJobs = await prisma.localReaderJob.findMany({
    where: {
      OR: [
        {
          status: { in: ["PENDING", "LEASED"] },
          jobExpiresAt: { lte: now },
        },
        {
          status: "EXPIRED",
          completedAt: null,
          jobExpiresAt: { lte: now },
        },
      ],
    },
    orderBy: { jobExpiresAt: "asc" },
    select: { id: true, status: true, jobExpiresAt: true },
    take: 100,
  });
  if (overdueJobs.length === 0) {
    return { considered: 0, expired: 0, notified: 0 };
  }

  const newlyOverdueIds = overdueJobs
    .filter((job) => job.status === "PENDING" || job.status === "LEASED")
    .map((job) => job.id);
  const expired = await prisma.localReaderJob.updateMany({
    where: {
      id: { in: newlyOverdueIds },
      status: { in: ["PENDING", "LEASED"] },
      jobExpiresAt: { lte: now },
    },
    data: {
      status: "EXPIRED",
      leaseToken: null,
      leaseExpiresAt: null,
    },
  });
  await prisma.localReaderJob.updateMany({
    where: {
      id: { in: overdueJobs.map((job) => job.id) },
      status: "EXPIRED",
      completedAt: null,
    },
    data: { completedAt: now },
  });
  return {
    considered: overdueJobs.length,
    expired: expired.count,
    notified: 0,
  };
}

export type LocalReaderQueueDisposition =
  "ACTIVE" | "SUCCESS" | "PAUSED" | "TERMINAL" | "RETRYING_AFTER_TERMINAL_FAILURE";

const EXPIRED_READER_RESULT_STATUS = "EXPIRED" as const;

const SUCCESSFUL_READER_RESULTS = new Set<LocalReaderResult["status"]>([
  "AVAILABLE",
  "NO_AVAILABILITY",
]);

function readAnchoredStoredReaderResult(job: {
  status: string;
  result: Prisma.JsonValue | null;
  claimedAt: Date | null;
  completedAt: Date | null;
}) {
  if (job.status !== "COMPLETED" || !job.result) return null;
  const parsed = localReaderResultSchema.safeParse(job.result);
  if (!parsed.success) return null;
  return getPersistedLocalReaderEvidenceAt(
    parsed.data,
    job.claimedAt,
    job.completedAt,
  )
    ? parsed.data
    : null;
}

function getReusableReaderDisposition(
  job: {
    status: LocalReaderJob["status"];
    result: Prisma.JsonValue | null;
    jobExpiresAt: Date;
    claimedAt: Date | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    leaseExpiresAt: Date | null;
  },
  now = new Date(),
) {
  if (
    job.status === "EXPIRED" ||
    ((job.status === "PENDING" || job.status === "LEASED") &&
      job.jobExpiresAt <= now)
  ) {
    return {
      queueDisposition: "TERMINAL" as const,
      readerResultStatus: EXPIRED_READER_RESULT_STATUS,
      providerObservedAt: null,
      failureObservedAt: getTerminalReaderFailureObservedAt(job, now),
    };
  }
  if (job.status !== "COMPLETED") {
    return {
      queueDisposition: "ACTIVE" as const,
      readerResultStatus: null,
      providerObservedAt: null,
      failureObservedAt: null,
    };
  }
  const anchoredResult = readAnchoredStoredReaderResult(job);
  const providerObservedAt = anchoredResult
    ? getPersistedLocalReaderEvidenceAt(
        anchoredResult,
        job.claimedAt,
        job.completedAt,
      )
    : null;
  const readerResultStatus = anchoredResult?.status ?? null;
  if (!readerResultStatus || !providerObservedAt) {
    return {
      queueDisposition: "ACTIVE" as const,
      readerResultStatus: null,
      providerObservedAt: null,
      failureObservedAt: null,
    };
  }
  if (readerResultStatus === "BOOKING_PAUSED") {
    return { queueDisposition: "PAUSED" as const, readerResultStatus, providerObservedAt, failureObservedAt: null };
  }
  return {
    queueDisposition:
      readerResultStatus && SUCCESSFUL_READER_RESULTS.has(readerResultStatus)
        ? ("SUCCESS" as const)
        : ("TERMINAL" as const),
    readerResultStatus,
    providerObservedAt,
    failureObservedAt: SUCCESSFUL_READER_RESULTS.has(readerResultStatus)
      ? null
      : providerObservedAt,
  };
}

function getTerminalReaderFailureObservedAt(
  job: Partial<
    Pick<
      LocalReaderJob,
      | "status"
      | "result"
      | "jobExpiresAt"
      | "claimedAt"
      | "completedAt"
      | "createdAt"
      | "updatedAt"
      | "leaseExpiresAt"
    >
  >,
  now: Date,
) {
  if (job.status === "COMPLETED" && job.result) {
    const parsed = localReaderResultSchema.safeParse(job.result);
    if (parsed.success) {
      const providerObservedAt = getPersistedLocalReaderEvidenceAt(
        parsed.data,
        job.claimedAt,
        job.completedAt,
      );
      if (
        providerObservedAt &&
        !SUCCESSFUL_READER_RESULTS.has(parsed.data.status)
      ) {
        return providerObservedAt;
      }
    }
    const legacyAttemptStartedAt = getValidServerIssuedLocalReaderEvidenceAt(
      job.claimedAt,
      job.completedAt,
    );
    if (
      legacyAttemptStartedAt &&
      job.completedAt instanceof Date &&
      job.completedAt <= now
    ) {
      return legacyAttemptStartedAt;
    }
    return null;
  }
  return null;
}

function isCurrentCycleTerminalReaderJob(input: {
  job: Pick<
    LocalReaderJob,
    | "status"
    | "courseKey"
    | "requiredCapabilityKey"
    | "requiredParserVersion"
    | "createdAt"
    | "jobExpiresAt"
    | "claimedAt"
    | "completedAt"
    | "resultExpiresAt"
    | "result"
    | "scheduleVersion"
    | "resumeFromScheduleVersion"
    | "resumeScheduleVersion"
  >;
  courseKey: string;
  capabilityKey: string;
  parserVersion: number;
  cycleStartedAt?: Date;
  resumeScheduleVersion?: number;
  now: Date;
}) {
  if (
    !input.cycleStartedAt ||
    input.job.courseKey !== input.courseKey ||
    input.job.requiredCapabilityKey !== input.capabilityKey ||
    input.job.requiredParserVersion !== input.parserVersion ||
    input.job.createdAt < input.cycleStartedAt
  ) {
    return false;
  }
  if (
    input.job.status === "EXPIRED" ||
    ((input.job.status === "PENDING" || input.job.status === "LEASED") &&
      input.job.jobExpiresAt <= input.now)
  ) {
    return true;
  }
  if (
    input.job.status !== "COMPLETED" ||
    !input.job.completedAt ||
    input.job.completedAt < input.cycleStartedAt ||
    (input.resumeScheduleVersion !== undefined &&
      (input.job.scheduleVersion === null ||
        input.job.resumeFromScheduleVersion === null ||
        input.job.resumeScheduleVersion === null ||
        !Number.isSafeInteger(input.job.scheduleVersion) ||
        !Number.isSafeInteger(input.job.resumeFromScheduleVersion) ||
        !Number.isSafeInteger(input.job.resumeScheduleVersion) ||
        input.job.scheduleVersion < 0 ||
        input.job.resumeFromScheduleVersion < input.job.scheduleVersion ||
        (input.job.resumeScheduleVersion !==
          input.job.resumeFromScheduleVersion + 1 &&
          !(input.job.resumeFromScheduleVersion === input.job.scheduleVersion &&
            input.job.resumeScheduleVersion === input.job.scheduleVersion)) ||
        input.job.resumeScheduleVersion !== input.resumeScheduleVersion))
  ) {
    return false;
  }
  const resultStatus =
    readAnchoredStoredReaderResult(input.job)?.status ?? null;
  // A date-specific pause expires with its normal TTL. Do not carry it into
  // later checks as a terminal failure for the entire investigation cycle.
  return Boolean(resultStatus && resultStatus !== "BOOKING_PAUSED" && !SUCCESSFUL_READER_RESULTS.has(resultStatus));
}

async function resolveRequiredCapability(
  courseId: string,
  courseKey: ReturnType<typeof getLocalReaderCourseKey> & {},
  bookingUrl: string,
) {
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: { name: true },
  });
  return getRequiredLocalReaderCapability(courseKey, course?.name, bookingUrl);
}

function hasCurrentReaderLease(
  job: Pick<LocalReaderJob, "status" | "jobExpiresAt" | "leaseExpiresAt">,
  now: Date,
) {
  return (
    job.status === "LEASED" &&
    job.jobExpiresAt > now &&
    job.leaseExpiresAt !== null &&
    job.leaseExpiresAt > now
  );
}

function canReuseCourseVerification(input: {
  job: LocalReaderJob;
  courseKey: string;
  capabilityKey: string;
  parserVersion: number;
  freshnessCutoff: Date;
  cycleStartedAt?: Date;
  force: boolean;
  now: Date;
}) {
  if (
    !input.force &&
    isCurrentCycleTerminalReaderJob({
      job: input.job,
      courseKey: input.courseKey,
      capabilityKey: input.capabilityKey,
      parserVersion: input.parserVersion,
      cycleStartedAt: input.cycleStartedAt,
      now: input.now,
    })
  ) {
    return true;
  }
  if (hasCurrentReaderLease(input.job, input.now)) return true;
  if (
    input.job.courseKey !== input.courseKey ||
    input.job.requiredCapabilityKey !== input.capabilityKey ||
    input.job.requiredParserVersion !== input.parserVersion ||
    input.job.jobExpiresAt <= input.now ||
    input.job.createdAt < input.freshnessCutoff
  ) {
    return false;
  }
  if (input.job.status === "PENDING") return true;
  return (
    input.job.status === "COMPLETED" &&
    !input.force &&
    readAnchoredStoredReaderResult(input.job) !== null &&
    input.job.completedAt !== null &&
    input.job.completedAt >= input.freshnessCutoff &&
    input.job.resultExpiresAt !== null &&
    input.job.resultExpiresAt > input.now
  );
}

export async function queueLocalReaderCourseVerification(input: {
  courseId: string;
  targetDate: string;
  players: number;
  bookingUrl: string;
  force?: boolean;
  notBefore?: Date;
  evidenceRenewal?: { historicalVerificationKey: string };
  confirmation?: PairOwner;
}) {
  const courseKey = getLocalReaderCourseKey(input.bookingUrl);
  if (!courseKey) return null;
  const requiredCapability = await resolveRequiredCapability(
    input.courseId,
    courseKey,
    input.bookingUrl,
  );
  const now = new Date();
  const verificationKey = createLocalReaderCourseVerificationKey(input.courseId, input.targetDate, input.players);
  if (input.evidenceRenewal && (!/^[a-f0-9]{64}$/u.test(input.evidenceRenewal.historicalVerificationKey) ||
    verificationKey === input.evidenceRenewal.historicalVerificationKey)) {
    throw new Error("Reader evidence renewal cannot reuse the historical verification identity.");
  }
  if (input.confirmation) {
    if (!input.notBefore) return null;
    return activeReaderPair({ ...input, notBefore: input.notBefore }, input.confirmation, true);
  }
  let existing = await prisma.localReaderJob.findUnique({
    where: { verificationKey },
  });
  const freshnessCutoff = input.notBefore ?? new Date(0);
  const bookingUrl = getLocalReaderJobUrl(
    courseKey,
    input.targetDate,
    input.players,
    input.bookingUrl,
  );
  if (!existing) {
    return prisma.localReaderJob.upsert({
      where: { verificationKey },
      create: {
        teeSearchId: null,
        courseId: input.courseId,
        scheduleVersion: null,
        purpose: "COURSE_VERIFICATION",
        verificationKey,
        courseKey,
        targetDate: input.targetDate,
        players: input.players,
        bookingUrl,
        jobExpiresAt: new Date(now.getTime() + JOB_LIFETIME_MS),
        requiredCapabilityKey: requiredCapability.key,
        requiredParserVersion: requiredCapability.parserVersion,
      },
      update: {},
    });
  }
  // Renewal is append-only even if another request populated the new tuple.
  // Ordinary verification retains its existing reuse/reset behavior below.
  if (input.evidenceRenewal) return existing;

  for (
    let attempt = 0;
    attempt < READER_CLAIM_TRANSACTION_ATTEMPTS;
    attempt += 1
  ) {
    if (
      canReuseCourseVerification({
        job: existing,
        courseKey,
        capabilityKey: requiredCapability.key,
        parserVersion: requiredCapability.parserVersion,
        freshnessCutoff,
        cycleStartedAt: input.notBefore,
        force: input.force === true,
        now,
      })
    ) {
      return existing;
    }
    const jobExpiresAt = new Date(now.getTime() + JOB_LIFETIME_MS);
    const reset = await prisma.localReaderJob.updateMany({
      where: {
        id: existing.id,
        updatedAt: existing.updatedAt,
        status: existing.status,
        leaseToken: existing.leaseToken,
        leaseExpiresAt: existing.leaseExpiresAt,
      },
      data: {
        purpose: "COURSE_VERIFICATION",
        courseKey,
        bookingUrl,
        status: "PENDING",
        leaseToken: null,
        leaseExpiresAt: null,
        claimedAt: null,
        deviceId: null,
        createdAt: now,
        jobExpiresAt,
        result: undefined,
        resultExpiresAt: null,
        readerVersion: null,
        resumeFromScheduleVersion: null,
        resumeScheduleVersion: null,
        completedAt: null,
        requiredCapabilityKey: requiredCapability.key,
        requiredParserVersion: requiredCapability.parserVersion,
      },
    });
    if (reset.count === 1) {
      return {
        ...existing,
        purpose: "COURSE_VERIFICATION" as const,
        courseKey,
        bookingUrl,
        status: "PENDING" as const,
        leaseToken: null,
        leaseExpiresAt: null,
        claimedAt: null,
        deviceId: null,
        createdAt: now,
        updatedAt: now,
        jobExpiresAt,
        resultExpiresAt: null,
        readerVersion: null,
        resumeFromScheduleVersion: null,
        resumeScheduleVersion: null,
        completedAt: null,
        requiredCapabilityKey: requiredCapability.key,
        requiredParserVersion: requiredCapability.parserVersion,
      };
    }
    const latest = await prisma.localReaderJob.findUnique({
      where: { verificationKey },
    });
    if (!latest) return null;
    existing = latest;
  }
  throw new Error("The local reader verification job changed while retrying");
}

export async function advanceLocalReaderInventoryHorizonObservation(input: {
  courseId: string;
  targetDate: string;
  bookingUrl: string;
  timeZone: string;
  observedAt: Date;
}) {
  const observedLocalDate = getCourseLocalDate(input.observedAt, input.timeZone);
  const targetDaysAhead = differenceInIsoCalendarDays(input.targetDate, observedLocalDate);
  if (targetDaysAhead < 3 || targetDaysAhead > 45) {
    return { observedLocalDate, observations: [] as InventoryDateObservation[], queuedDate: null };
  }
  const localDayStartedAt = zonedDateTimeToDate(
    `${observedLocalDate}T00:00:00`,
    input.timeZone,
  );
  const rows = await prisma.localReaderJob.findMany({
    where: {
      courseId: input.courseId,
      purpose: "COURSE_VERIFICATION",
      players: 1,
      status: "COMPLETED",
      completedAt: { gte: localDayStartedAt },
      targetDate: { gte: observedLocalDate, lte: input.targetDate },
    },
    orderBy: [{ targetDate: "desc" }, { completedAt: "desc" }],
  });
  const byDate = new Map<string, InventoryDateObservation["status"]>();
  byDate.set(input.targetDate, "NO_AVAILABILITY");
  for (const row of rows) {
    if (byDate.has(row.targetDate) || !row.result) continue;
    const parsed = localReaderResultSchema.safeParse(row.result);
    if (!parsed.success) continue;
    if (parsed.data.status === "AVAILABLE") byDate.set(row.targetDate, "AVAILABLE");
    if (parsed.data.status === "NO_AVAILABILITY") {
      byDate.set(row.targetDate, "NO_AVAILABILITY");
    }
  }

  let queuedDate: string | null = null;
  for (let offset = 1; offset <= targetDaysAhead; offset += 1) {
    const candidate = addIsoDateDays(input.targetDate, -offset);
    if (candidate < observedLocalDate || byDate.has(candidate)) continue;
    await queueLocalReaderCourseVerification({
      courseId: input.courseId,
      targetDate: candidate,
      players: 1,
      bookingUrl: input.bookingUrl,
      notBefore: localDayStartedAt,
    });
    queuedDate = candidate;
    break;
  }
  return {
    observedLocalDate,
    observations: [...byDate.entries()].map(([targetDate, status]) => ({ targetDate, status })),
    queuedDate,
  };
}

export async function queueLocalReaderJob(input: {
  searchId: string;
  courseId: string;
  scheduleVersion: number;
  targetDate: string;
  players: number;
  bookingUrl: string;
  notBefore?: Date;
}) {
  const courseKey = getLocalReaderCourseKey(input.bookingUrl);
  if (!courseKey) return null;
  const requiredCapability = await resolveRequiredCapability(
    input.courseId,
    courseKey,
    input.bookingUrl,
  );
  const now = new Date();
  const freshnessCutoff = new Date(
    Math.max(
      now.getTime() - ALERT_READER_ATTEMPT_LIFETIME_MS,
      input.notBefore?.getTime() ?? Number.NEGATIVE_INFINITY,
    ),
  );
  const reusableAcrossScheduleVersions = await prisma.localReaderJob.findFirst({
    where: {
      teeSearchId: input.searchId,
      courseId: input.courseId,
      courseKey,
      ...(courseKey.startsWith("webtrac:") ? {
        bookingUrl: getLocalReaderJobUrl(courseKey, input.targetDate, input.players, input.bookingUrl),
      } : {}),
      targetDate: input.targetDate,
      players: input.players,
      requiredCapabilityKey: requiredCapability.key,
      requiredParserVersion: requiredCapability.parserVersion,
      OR: [
        {
          status: "PENDING",
          createdAt: { gte: freshnessCutoff },
          jobExpiresAt: { gt: now },
        },
        {
          status: "LEASED",
          createdAt: { gte: freshnessCutoff },
          jobExpiresAt: { gt: now },
          leaseExpiresAt: { gt: now },
        },
        {
          status: "COMPLETED",
          createdAt: { gte: freshnessCutoff },
          completedAt: { gte: freshnessCutoff },
          resultExpiresAt: { gt: now },
          resumeFromScheduleVersion: { not: null },
          resumeScheduleVersion: input.scheduleVersion,
        },
      ],
    },
    orderBy: { createdAt: "asc" },
  });
  if (
    reusableAcrossScheduleVersions &&
    (reusableAcrossScheduleVersions.status !== "COMPLETED" ||
      readAnchoredStoredReaderResult(reusableAcrossScheduleVersions) !== null)
  ) {
    return {
      ...reusableAcrossScheduleVersions,
      ...getReusableReaderDisposition(reusableAcrossScheduleVersions),
    };
  }
  const terminalAcrossScheduleVersions = input.notBefore
    ? await prisma.localReaderJob.findFirst({
        where: {
          teeSearchId: input.searchId,
          courseId: input.courseId,
          courseKey,
          targetDate: input.targetDate,
          players: input.players,
          requiredCapabilityKey: requiredCapability.key,
          requiredParserVersion: requiredCapability.parserVersion,
          createdAt: { gte: input.notBefore },
          OR: [
            { status: "EXPIRED" },
            {
              status: { in: ["PENDING", "LEASED"] },
              jobExpiresAt: { lte: now },
            },
            {
              status: "COMPLETED",
              completedAt: { gte: input.notBefore },
              resumeFromScheduleVersion: { not: null },
              resumeScheduleVersion: input.scheduleVersion,
            },
          ],
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      })
    : null;
  if (
    terminalAcrossScheduleVersions &&
    isCurrentCycleTerminalReaderJob({
      job: terminalAcrossScheduleVersions,
      courseKey,
      capabilityKey: requiredCapability.key,
      parserVersion: requiredCapability.parserVersion,
      cycleStartedAt: input.notBefore,
      resumeScheduleVersion: input.scheduleVersion,
      now,
    })
  ) {
    return {
      ...terminalAcrossScheduleVersions,
      ...getReusableReaderDisposition(terminalAcrossScheduleVersions, now),
    };
  }
  const unique = {
    teeSearchId: input.searchId,
    courseId: input.courseId,
    scheduleVersion: input.scheduleVersion,
    targetDate: input.targetDate,
    players: input.players,
  };
  const existing = await prisma.localReaderJob.findUnique({
    where: {
      teeSearchId_courseId_scheduleVersion_targetDate_players: unique,
    },
  });
  if (
    existing &&
    isCurrentCycleTerminalReaderJob({
      job: existing,
      courseKey,
      capabilityKey: requiredCapability.key,
      parserVersion: requiredCapability.parserVersion,
      cycleStartedAt: input.notBefore,
      resumeScheduleVersion: input.scheduleVersion,
      now,
    })
  ) {
    return {
      ...existing,
      ...getReusableReaderDisposition(existing, now),
    };
  }
  if (
    existing &&
    existing.jobExpiresAt > now &&
    ((existing.status === "PENDING" &&
      existing.courseKey === courseKey &&
      existing.requiredCapabilityKey === requiredCapability.key &&
      existing.requiredParserVersion === requiredCapability.parserVersion &&
      existing.createdAt >= freshnessCutoff) ||
      (existing.status === "LEASED" &&
        existing.courseKey === courseKey &&
        existing.requiredCapabilityKey === requiredCapability.key &&
        existing.requiredParserVersion === requiredCapability.parserVersion &&
        existing.createdAt >= freshnessCutoff &&
        existing.leaseExpiresAt !== null &&
        existing.leaseExpiresAt > now) ||
      (existing.status === "COMPLETED" &&
        existing.courseKey === courseKey &&
        existing.requiredCapabilityKey === requiredCapability.key &&
        existing.requiredParserVersion === requiredCapability.parserVersion &&
        existing.scheduleVersion !== null &&
        Number.isSafeInteger(existing.scheduleVersion) &&
        existing.scheduleVersion >= 0 &&
        existing.resumeFromScheduleVersion !== null &&
        Number.isSafeInteger(existing.resumeFromScheduleVersion) &&
        existing.resumeFromScheduleVersion >= existing.scheduleVersion &&
        existing.resumeScheduleVersion !== null &&
        Number.isSafeInteger(existing.resumeScheduleVersion) &&
        (existing.resumeScheduleVersion ===
          existing.resumeFromScheduleVersion + 1 ||
          (existing.resumeFromScheduleVersion === existing.scheduleVersion &&
            existing.resumeScheduleVersion === existing.scheduleVersion)) &&
        readAnchoredStoredReaderResult(existing) !== null &&
        existing.completedAt !== null &&
        existing.completedAt >= freshnessCutoff &&
        existing.resultExpiresAt !== null &&
        existing.resultExpiresAt > now))
  ) {
    return {
      ...existing,
      ...getReusableReaderDisposition(existing),
    };
  }
  const retryingAfterTerminalFailure =
    existing !== null &&
    (existing.status === "FAILED" ||
      existing.status === "EXPIRED" ||
      (existing.status === "COMPLETED" &&
        readAnchoredStoredReaderResult(existing) === null) ||
      (existing.status === "LEASED" &&
        (existing.leaseExpiresAt === null || existing.leaseExpiresAt <= now)) ||
      ((existing.status === "PENDING" || existing.status === "LEASED") &&
        (existing.createdAt < freshnessCutoff ||
          existing.jobExpiresAt <= now)));
  const failureObservedAt = retryingAfterTerminalFailure
    ? getTerminalReaderFailureObservedAt(existing ?? {}, now)
    : null;
  const job = await prisma.localReaderJob.upsert({
    where: {
      teeSearchId_courseId_scheduleVersion_targetDate_players: unique,
    },
    create: {
      teeSearchId: input.searchId,
      courseId: input.courseId,
      scheduleVersion: input.scheduleVersion,
      courseKey,
      targetDate: input.targetDate,
      players: input.players,
      bookingUrl: getLocalReaderJobUrl(
        courseKey,
        input.targetDate,
        input.players,
        input.bookingUrl,
      ),
      jobExpiresAt: new Date(now.getTime() + JOB_LIFETIME_MS),
      requiredCapabilityKey: requiredCapability.key,
      requiredParserVersion: requiredCapability.parserVersion,
    },
    update: {
      courseKey,
      bookingUrl: getLocalReaderJobUrl(
        courseKey,
        input.targetDate,
        input.players,
        input.bookingUrl,
      ),
      status: "PENDING",
      leaseToken: null,
      leaseExpiresAt: null,
      claimedAt: null,
      deviceId: null,
      jobExpiresAt: new Date(now.getTime() + JOB_LIFETIME_MS),
      result: undefined,
      resultExpiresAt: null,
      readerVersion: null,
      resumeFromScheduleVersion: null,
      resumeScheduleVersion: null,
      completedAt: null,
      requiredCapabilityKey: requiredCapability.key,
      requiredParserVersion: requiredCapability.parserVersion,
    },
  });
  return {
    ...job,
    queueDisposition: retryingAfterTerminalFailure
      ? ("RETRYING_AFTER_TERMINAL_FAILURE" as const)
      : ("ACTIVE" as const),
    readerResultStatus: null,
    providerObservedAt: null,
    failureObservedAt,
  };
}

const MAX_GLOBAL_ACTIVE_READER_JOBS = 2;
const READER_CLAIM_TRANSACTION_ATTEMPTS = 3;
const READER_CLAIM_BATCH_SIZE = 50;
const ACTIVE_REAL_CUSTOMER_READER_JOB_WHERE = {
  purpose: "ALERT_CHECK",
  teeSearch: {
    is: {
      status: "ACTIVE",
      trafficClass: { notIn: ["AUTOMATION", "TEST"] },
    },
  },
} satisfies Prisma.LocalReaderJobWhereInput;
const READER_CLAIM_ORDER = [
  { status: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.LocalReaderJobOrderByWithRelationInput[];

function getReaderProviderFamily(job: {
  courseKey: string;
  requiredCapabilityKey: string | null;
}) {
  const capability = job.requiredCapabilityKey?.replace(/_RENDERED.*$/u, "");
  // Municipal calendars use separate hosts and browser sessions. Keep one
  // worker per host, without tying up unrelated cities in the other slot.
  if (capability === "WEBTRAC" && /^webtrac:[a-z0-9-]+\.myvscloud\.com$/u.test(job.courseKey))
    return job.courseKey;
  if (capability) return capability;
  const separator = job.courseKey.indexOf(":");
  return separator > 0
    ? job.courseKey.slice(0, separator).toUpperCase()
    : "LEGACY_PROPHET";
}

function isRetryableReaderClaimConflict(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  if (error.code === "P2034") return true;
  // Raw lease queries report a rolled-back serializable claim as P2010.
  // Retry only definite transaction conflicts, never ambiguous failures.
  if (error.code !== "P2010" || !("meta" in error)) return false;
  const meta = error.meta as {
    code?: unknown;
    driverAdapterError?: { cause?: { originalCode?: unknown; kind?: unknown } };
  } | null;
  const cause = meta?.driverAdapterError?.cause;
  const code = meta?.code ?? cause?.originalCode;
  return code === "40001" || code === "40P01" || cause?.kind === "TransactionWriteConflict";
}

class LocalReaderClaimRollbackError extends Error {}

function pickReaderCandidate(
  candidates: LocalReaderJob[],
  activeFamilies: Set<string>,
) {
  const priority = (job: LocalReaderJob) => job.purpose === "ALERT_CHECK" ? 0 : job.purpose === "COURSE_HISTORY" ? 2 : 1;
  return candidates
    .sort((left, right) => {
      const purposeDifference = priority(left) - priority(right);
      if (purposeDifference) return purposeDifference;
      if (left.status !== right.status)
        return Number(left.status === "LEASED") - Number(right.status === "LEASED");
      const createdAtDifference =
        left.createdAt.getTime() - right.createdAt.getTime();
      return createdAtDifference || left.id.localeCompare(right.id);
    })
    .find((job) => !activeFamilies.has(getReaderProviderFamily(job)));
}

async function findReaderCandidate(input: {
  background?: boolean;
  transaction: Prisma.TransactionClient;
  claimableWhere: Prisma.LocalReaderJobWhereInput;
  activeFamilies: Set<string>;
}): Promise<LocalReaderJob | null> {
  let cursorId: string | null = null;
  for (;;) {
    const candidates: Array<LocalReaderJob & { teeSearch: { scheduleVersion: number } | null }> =
      await input.transaction.localReaderJob.findMany({
        where: {
          ...input.claimableWhere,
          ...(input.background ? { NOT: ACTIVE_REAL_CUSTOMER_READER_JOB_WHERE } : ACTIVE_REAL_CUSTOMER_READER_JOB_WHERE),
        },
        include: { teeSearch: { select: { scheduleVersion: true } } },
        // Sort before LIMIT so a page of history cannot hide an alert.
        orderBy: input.background ? [{ purpose: "asc" }, ...READER_CLAIM_ORDER] : READER_CLAIM_ORDER,
        take: READER_CLAIM_BATCH_SIZE,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      });
    const current = candidates.filter(job => job.purpose !== "ALERT_CHECK" ||
      job.teeSearch?.scheduleVersion === job.scheduleVersion);
    const candidate = pickReaderCandidate(current, input.activeFamilies);
    if (candidate) return candidate;
    if (candidates.length < READER_CLAIM_BATCH_SIZE) return null;
    cursorId = candidates.at(-1)?.id ?? null;
    if (!cursorId) return null;
  }
}

class BusyReaderCourse extends Error {}
class DeclinedHistoryCourse extends Error {}

async function claimReaderCandidate(handshake: LocalReaderAgentHandshake) {
  const busyCourses = new Set<string>();
  const declinedHistory = new Set<string>();
  for (
    let attempt = 1;
    attempt <= READER_CLAIM_TRANSACTION_ATTEMPTS;
    attempt += 1
  ) {
    try {
      return await prisma.$transaction(
        async (transaction) => {
          const databaseClock = await transaction.$queryRaw<
            Array<{ currentTime: Date }>
          >(Prisma.sql`SELECT statement_timestamp() AS "currentTime"`);
          const databaseNow = databaseClock[0]?.currentTime;
          if (
            !(databaseNow instanceof Date) ||
            !Number.isFinite(databaseNow.getTime())
          ) {
            throw new Error("The local reader database clock is unavailable");
          }
          const activeJobs = await transaction.localReaderJob.findMany({
            where: {
              purpose: { in: ["OFFICIAL_SOURCE_DISCOVERY", "ALERT_CHECK", "COURSE_VERIFICATION", "COURSE_HISTORY"] },
              status: "LEASED",
              jobExpiresAt: { gt: databaseNow },
              leaseExpiresAt: { gt: databaseNow },
            },
            select: {
              id: true,
              courseKey: true,
              requiredCapabilityKey: true,
            },
          });
          if (activeJobs.length >= MAX_GLOBAL_ACTIVE_READER_JOBS) return null;

          const activeFamilies = new Set(
            activeJobs.map(getReaderProviderFamily),
          );
          const minimumAvailabilityExpiresAt = new Date(
            databaseNow.getTime() + MIN_AVAILABILITY_CLAIM_WINDOW_MS,
          );
          const claimableWhere = {
            ...(busyCourses.size ? { courseId: { notIn: [...busyCourses] } } : {}),
            jobExpiresAt: { gt: databaseNow },
            AND: [
              { OR: [
                { purpose: { not: "ALERT_CHECK" } },
                { teeSearch: { is: { status: "ACTIVE" } } },
              ] },
              {
                OR: [
                  {
                    purpose: "OFFICIAL_SOURCE_DISCOVERY",
                    jobExpiresAt: { gt: new Date(databaseNow.getTime() + MIN_OFFICIAL_SOURCE_CLAIM_WINDOW_MS) },
                  },
                  {
                    purpose: { in: ["ALERT_CHECK", "COURSE_VERIFICATION"] },
                    jobExpiresAt: { gt: minimumAvailabilityExpiresAt },
                  },
                  {
                    purpose: "COURSE_HISTORY",
                    ...(declinedHistory.size ? { courseId: { notIn: [...declinedHistory] } } : {}),
                    jobExpiresAt: { gt: new Date(databaseNow.getTime() + HISTORY_LEASE_MS) },
                  },
                ],
              },
              {
                OR: [
                  { status: "PENDING" },
                  {
                    status: "LEASED",
                    purpose: { not: "COURSE_HISTORY" },
                    leaseExpiresAt: { lte: databaseNow },
                  },
                ],
              },
              {
                OR: [
                  {
                    requiredCapabilityKey: null,
                    requiredParserVersion: null,
                  },
                  ...handshake.capabilities.map((capability) => ({
                    requiredCapabilityKey: capability.key,
                    requiredParserVersion: { lte: capability.parserVersion },
                  })),
                ],
              },
            ],
          } satisfies Prisma.LocalReaderJobWhereInput;
          let candidate = await findReaderCandidate({
            transaction,
            claimableWhere,
            activeFamilies,
          });
          if (!candidate) {
            candidate = await findReaderCandidate({
              transaction, claimableWhere, activeFamilies, background: true,
            });
          }
          if (!candidate) return null;
          if (candidate.purpose === "COURSE_HISTORY" && activeJobs.length) return null;

          const leaseToken = randomUUID();
          const remainingJobLifetimeMs =
            candidate.jobExpiresAt.getTime() - databaseNow.getTime();
          const minimumWindowMs = candidate.purpose === "COURSE_HISTORY" ? HISTORY_LEASE_MS
            : candidate.purpose === "OFFICIAL_SOURCE_DISCOVERY" ? MIN_OFFICIAL_SOURCE_CLAIM_WINDOW_MS
            : MIN_AVAILABILITY_CLAIM_WINDOW_MS;
          if (remainingJobLifetimeMs <= minimumWindowMs) return null;
          await acquireCourseMonitoringWriteLockInTransaction(
            transaction,
            candidate.courseId,
          );
          const observationLease =
            await beginCourseProviderObservationInTransaction(transaction, {
              courseId: candidate.courseId,
              leaseToken,
              ttlMs: Math.max(
                1,
                Math.min(candidate.purpose === "COURSE_HISTORY" ? HISTORY_LEASE_MS :
                  candidate.requiredCapabilityKey === "WEBTRAC_RENDERED"
                  ? 90_000 : LEASE_LIFETIME_MS, remainingJobLifetimeMs),
              ),
            });
          // Roll back before looking elsewhere. Never hold two course locks.
          if (!observationLease) throw new BusyReaderCourse(candidate.courseId);
          const leaseExpiresAt = new Date(
            Math.min(
              candidate.jobExpiresAt.getTime(),
              observationLease.leaseExpiresAt.getTime(),
            ),
          );
          let historyContext: Awaited<ReturnType<typeof preserveHistoryPredecessor>> = null;
          if (candidate.purpose === "COURSE_HISTORY") {
            // A background read cannot reconcile an abandoned customer check.
            const prior = observationLease.supersededUnresolvedObservationStartedAt;
            if (prior && !await transaction.localReaderJob.findFirst({ where: {
              courseId: candidate.courseId, purpose: "COURSE_HISTORY", teeSearchId: null, claimedAt: prior
            }, select: { id: true } })) {
              historyContext = await preserveHistoryPredecessor(transaction, candidate, observationLease);
              if (!historyContext) throw new DeclinedHistoryCourse(candidate.courseId);
            }
            if (!await reserveHistoryReader(transaction, candidate, leaseToken, databaseNow, leaseExpiresAt)) {
              // Reject only history. An alert for this same course may have
              // arrived while the transaction was checking provider capacity.
              throw new DeclinedHistoryCourse(candidate.courseId);
            }
          }
          const claimed = await transaction.localReaderJob.updateMany({
            where: {
              id: candidate.id,
              purpose: candidate.purpose,
              ...(candidate.purpose === "ALERT_CHECK" ? {
                teeSearch: { is: { status: "ACTIVE", scheduleVersion: candidate.scheduleVersion ?? -1 } },
              } : {}),
              jobExpiresAt: {
                // A wait for the course lock can consume the last safe poll.
                gt: new Date(observationLease.observationStartedAt.getTime() + minimumWindowMs),
              },
              OR: [
                { status: "PENDING" },
                {
                  status: "LEASED",
                  purpose: { not: "COURSE_HISTORY" },
                  leaseExpiresAt: {
                    lte: observationLease.observationStartedAt,
                  },
                },
              ],
            },
            data: {
              status: "LEASED",
              leaseToken,
              leaseExpiresAt,
              claimedAt: observationLease.observationStartedAt,
              deviceId: handshake.deviceId,
              ...(historyContext ? { sourceContext: historyContext } : {}),
            },
          });
          if (claimed.count !== 1) {
            // Rolling back, instead of deleting the just-upserted row, restores
            // any expired predecessor ambiguity this contender replaced.
            throw new LocalReaderClaimRollbackError();
          }
          return {
            candidate,
            historyContext,
            leaseToken,
            leaseExpiresAt,
            observationLease,
          };
        },
        { isolationLevel: "Serializable" },
      );
    } catch (error) {
      if (error instanceof DeclinedHistoryCourse) {
        declinedHistory.add(error.message);
        continue;
      }
      if (error instanceof BusyReaderCourse) {
        busyCourses.add(error.message);
        continue;
      }
      if (error instanceof LocalReaderClaimRollbackError) return null;
      if (
        !isRetryableReaderClaimConflict(error) ||
        attempt === READER_CLAIM_TRANSACTION_ATTEMPTS
      ) {
        throw error;
      }
    }
  }
  return null;
}

// Derive the scope again from the database on submission. A device may never
// turn an alert or coverage check into a history deferral.
function historyWindowScope(job: Pick<LocalReaderJob, "purpose" | "teeSearchId" | "courseKey">) {
  return job.purpose === "COURSE_HISTORY" && job.teeSearchId === null && job.courseKey.startsWith("chronogolf:")
    ? { historyWindowCheck: true as const } : {};
}

export async function claimNextLocalReaderJob(
  input: string | LocalReaderAgentHandshake,
) {
  const handshake = normalizeReaderHandshake(input);
  const now = new Date();
  if (!(await recordReaderHeartbeat(handshake, now))) return null;
  const claimed = await claimReaderCandidate(handshake);
  if (!claimed) return null;
  const { candidate, leaseToken, leaseExpiresAt, observationLease } = claimed;
  try {
    if (candidate.purpose === "OFFICIAL_SOURCE_DISCOVERY") {
      if(candidate.courseKey.startsWith("directory:")) {
        const {directory}=await runSerializedCourseMonitoringWrite(candidate.courseId,tx=>assertDirectory(tx,candidate));
        return {id:candidate.id,purpose:"OUTDOOR_DIRECTORY",directory,courseKey:candidate.courseKey,
          bookingUrl:candidate.bookingUrl,leaseToken,leaseExpiresAt:leaseExpiresAt.toISOString(),
          requestedAt:candidate.createdAt.toISOString(),expiresAt:candidate.jobExpiresAt.toISOString(),
          requiredCapability:{key:OFFICIAL_SOURCE_CAPABILITY,parserVersion:3}};
      }
      return await buildOwnedOfficialSourceClaim(candidate, leaseToken, leaseExpiresAt);
    }
    const courseKey = localReaderCourseKeySchema.parse(candidate.courseKey);
    const course = await prisma.course.findUnique({
      where: { id: candidate.courseId },
      select: { name: true, address: true },
    });
    const readerCourse = getLocalReaderCourse(courseKey, course?.name, course?.address);
    if (!readerCourse) {
      throw new Error("The local reader course is no longer available");
    }
    const capability = getRequiredLocalReaderCapability(courseKey, course?.name, candidate.bookingUrl);
    const key = candidate.requiredCapabilityKey ?? capability.key;
    const minimum = candidate.requiredParserVersion ?? capability.parserVersion;
    // The stored version is a minimum. The v2 extension accepts root calendars
    // but only opens jobs labeled v2. Negotiate on this signed claim alone so
    // older readers can still pick up the same root route after a timeout.
    const useTeeItUpV2 = key === "TEEITUP_RENDERED" && capability.key === key &&
      minimum === 1 && capability.parserVersion === 1 &&
      handshake.capabilities.some(entry => entry.key === key && entry.parserVersion === 2);
    return {
      id: candidate.id,
      courseKey,
      targetDate: candidate.targetDate,
      players: candidate.players,
      requestedAt: candidate.createdAt.toISOString(),
      expiresAt: candidate.jobExpiresAt.toISOString(),
      leaseExpiresAt: leaseExpiresAt.toISOString(),
      courseName: readerCourse.courseName,
      bookingUrl: candidate.bookingUrl,
      ...historyWindowScope(candidate),
      courseRules: getLocalReaderCourseRules(courseKey),
      cardTextIncludes: [...readerCourse.cardTextIncludes],
      requiredCapability: {
        key,
        parserVersion: useTeeItUpV2 ? 2 : minimum,
      },
      leaseToken,
    };
  } catch (error) {
    await returnUnstartedLocalReaderClaim(
      candidate.id,
      leaseToken,
      observationLease,
      candidate.purpose === "COURSE_HISTORY",
      claimed.historyContext ? { original: candidate.sourceContext, prior: claimed.historyContext.historyFence } : null,
    );
    if (candidate.purpose === "OFFICIAL_SOURCE_DISCOVERY") {
      await expireInvalidOfficialSourceClaim(candidate.id);
    }
    throw error;
  }
}

async function returnUnstartedLocalReaderClaim(
  jobId: string,
  leaseToken: string,
  observationLease: CourseProviderObservationLease,
  history: boolean,
  borrowed: { original: Prisma.JsonValue; prior: { started: string; expired: string } } | null,
) {
  await runSerializedCourseMonitoringWrite(
    observationLease.courseId,
    async (transaction) => {
      await transaction.localReaderJob.updateMany({
        where: { id: jobId, status: "LEASED", leaseToken },
        data: {
          ...(borrowed && borrowed.original ? { sourceContext: borrowed.original } : {}),
          status: "PENDING",
          leaseToken: null,
          leaseExpiresAt: null,
          claimedAt: null,
          deviceId: null,
        },
      });
      if (history) await releaseHistorySlots(transaction, leaseToken);
      if (borrowed) {
        await restoreHistoryPredecessor(transaction, observationLease.courseId, leaseToken, borrowed.prior);
      } else if (observationLease.supersededUnresolvedObservationStartedAt) {
        await markCourseProviderObservationUnreconciledInTransaction(
          transaction,
          observationLease,
          { preserveSupersededSource: true },
        );
      } else {
        await releaseCourseProviderObservationInTransaction(
          transaction,
          observationLease,
        );
      }
    },
  );
}

export async function completeLocalReaderJob(input: {
  jobId: string;
  leaseToken: string;
  result: LocalReaderResult | OfficialSourceResult | DirectoryResult;
  receivedAt: Date;
  deviceRequestAt: Date;
}) {
  if (
    !hasValidAuthenticatedLocalReaderTiming({
      observedAtValue: input.result.observedAt,
      receivedAt: input.receivedAt,
      deviceRequestAt: input.deviceRequestAt,
    })
  ) {
    throw new Error("The result observation has invalid authenticated timing");
  }
  const current = await prisma.localReaderJob.findUnique({
    where: { id: input.jobId },
  });
  if (
    !current ||
    current.status !== "LEASED" ||
    current.leaseToken !== input.leaseToken ||
    !current.claimedAt ||
    !current.leaseExpiresAt ||
    current.claimedAt >= current.jobExpiresAt
  ) {
    throw new Error("The local reader lease is no longer valid");
  }
  const claimedAt = current.claimedAt;
  const leaseExpiresAt = current.leaseExpiresAt;
  if (current.purpose === "OFFICIAL_SOURCE_DISCOVERY") {
    if (!("purpose" in input.result)) throw new Error("Official source result purpose mismatch");
    return completeOfficialSourceJob({ ...input, result: input.result }, current);
  }
  if ("purpose" in input.result) throw new Error("Availability result purpose mismatch");
  const normalizedResult = {
    ...input.result,
    // The authenticated device clock is useful only for validating ordering.
    // Persist the server-issued lease time as the conservative provider-source
    // anchor so network delay can never make pre-dispatch evidence look fresh.
    observedAt: claimedAt.toISOString(),
    evidenceAnchor: "SERVER_CLAIM",
  } satisfies LocalReaderResult;
  const courseKey = localReaderCourseKeySchema.parse(current.courseKey);
  const course = await prisma.course.findUnique({
    where: { id: current.courseId },
    select: { name: true, address: true },
  });
  const readerCourse = getLocalReaderCourse(courseKey, course?.name, course?.address);
  if (!readerCourse) {
    throw new Error("The local reader course is no longer available");
  }
  const capability = getRequiredLocalReaderCapability(courseKey, course?.name, current.bookingUrl);
  validateLocalReaderResultForJob(
    {
      id: current.id,
      courseKey,
      targetDate: current.targetDate,
      players: current.players,
      requestedAt: new Date(
        Math.min(current.createdAt.getTime(), claimedAt.getTime()),
      ).toISOString(),
      expiresAt: current.jobExpiresAt.toISOString(),
      courseName: readerCourse.courseName,
      bookingUrl: current.bookingUrl,
      ...historyWindowScope(current),
      cardTextIncludes: [...readerCourse.cardTextIncludes],
      requiredCapability: {
        key: current.requiredCapabilityKey ?? capability.key,
        parserVersion: current.requiredParserVersion ?? capability.parserVersion,
      },
    },
    normalizedResult,
  );
  const completion = await runSerializedCourseMonitoringWrite(
    current.courseId,
    async (transaction) => {
      const lockedCurrent = await transaction.localReaderJob.findUnique({
        where: { id: current.id },
      });
      if (
        !lockedCurrent ||
        lockedCurrent.status !== "LEASED" ||
        lockedCurrent.leaseToken !== input.leaseToken ||
        !lockedCurrent.claimedAt ||
        !lockedCurrent.leaseExpiresAt ||
        lockedCurrent.claimedAt.getTime() !== claimedAt.getTime()
      ) {
        throw new Error("The local reader lease changed");
      }
      const observationLease: CourseProviderObservationLease = {
        courseId: current.courseId,
        leaseToken: input.leaseToken,
        observationStartedAt: lockedCurrent.claimedAt,
        leaseExpiresAt,
        ttlMs: Math.max(
          1,
          Math.min(
            LEASE_LIFETIME_MS,
            leaseExpiresAt.getTime() - claimedAt.getTime(),
          ),
        ),
        supersededUnresolvedObservationStartedAt: null,
      };
      if (
        !(await renewCourseProviderObservationInTransaction(
          transaction,
          observationLease,
        ))
      ) {
        throw new Error(
          "The local reader provider observation is no longer active",
        );
      }
      const databaseClock = await transaction.$queryRaw<
        Array<{ currentTime: Date }>
      >(Prisma.sql`SELECT statement_timestamp() AS "currentTime"`);
      const databaseNow = databaseClock[0]?.currentTime;
      if (
        !(databaseNow instanceof Date) ||
        !Number.isFinite(databaseNow.getTime()) ||
        lockedCurrent.leaseExpiresAt <= databaseNow ||
        lockedCurrent.jobExpiresAt <= databaseNow
      ) {
        throw new Error("The local reader lease is no longer valid");
      }
      if (
        !hasCausallyValidAuthenticatedLocalReaderObservation({
          observedAtValue: input.result.observedAt,
          deviceRequestAt: input.deviceRequestAt,
          claimedAt: lockedCurrent.claimedAt,
          databaseCompletedAt: databaseNow,
        })
      ) {
        throw new Error(
          "The result observation has invalid authenticated timing",
        );
      }
      const updated = await transaction.localReaderJob.updateMany({
        where: {
          id: current.id,
          status: "LEASED",
          leaseToken: input.leaseToken,
          leaseExpiresAt: { gt: databaseNow },
          jobExpiresAt: { gt: databaseNow },
        },
        data: {
          status: "COMPLETED",
          result: current.purpose === "COURSE_HISTORY" ? Prisma.DbNull : normalizedResult as Prisma.InputJsonValue,
          resultExpiresAt: current.purpose === "COURSE_HISTORY" ? null : new Date(databaseNow.getTime() + RESULT_LIFETIME_MS),
          readerVersion: normalizedResult.readerVersion,
          resumeFromScheduleVersion: null,
          resumeScheduleVersion: null,
          completedAt: databaseNow,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      if (updated.count !== 1) {
        throw new Error("The local reader lease changed");
      }
      if (lockedCurrent.purpose === "COURSE_VERIFICATION" && lockedCurrent.sourceContext) {
        await enqueueNextReaderCheck(transaction, lockedCurrent, normalizedResult, databaseNow);
      }
      if (current.purpose === "COURSE_HISTORY") {
        await finishHistoryReader(transaction, lockedCurrent, normalizedResult, claimedAt);
        await releaseHistorySlots(transaction, input.leaseToken);
      }
      let resumeScheduleVersion: number | null = null;
      if (lockedCurrent.teeSearchId) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const search = await transaction.teeSearch.findUnique({
            where: { id: lockedCurrent.teeSearchId },
            select: {
              status: true,
              scheduleVersion: true,
              checkStatus: true,
              checkLeaseToken: true,
              checkLeaseExpiresAt: true,
              date: true,
              players: true,
              preferences: {
                where: { courseId: lockedCurrent.courseId },
                select: { courseId: true },
                take: 1,
              },
            },
          });
          const sourceScheduleVersion = lockedCurrent.scheduleVersion;
          const searchDate = search?.date;
          const sourceStillApplies = Boolean(
            search?.status === "ACTIVE" &&
            Number.isSafeInteger(sourceScheduleVersion) &&
            Number(sourceScheduleVersion) >= 0 &&
            Number(sourceScheduleVersion) <= search.scheduleVersion &&
            search.players === lockedCurrent.players &&
            searchDate instanceof Date &&
            Number.isFinite(searchDate.getTime()) &&
            searchDate.toISOString().slice(0, 10) ===
              lockedCurrent.targetDate &&
            search.preferences.length === 1,
          );
          if (!sourceStillApplies || !search) break;
          // Keep the signed result on the server while another course's check
          // is live. The current workflow will finish and immediately recheck
          // this same generation; no short-lived browser lease is needed.
          if (hasLiveSearchCheck(search, databaseNow)) {
            const requested = await transaction.teeSearch.updateMany({
              where: {
                id: lockedCurrent.teeSearchId,
                status: "ACTIVE",
                scheduleVersion: search.scheduleVersion,
                checkStatus: "CHECKING",
                checkLeaseToken: search.checkLeaseToken,
                checkLeaseExpiresAt: { gt: databaseNow },
              },
              data: { recheckRequestedAt: databaseNow },
            });
            if (requested.count !== 1) {
              throw new Error(
                "The active search check changed during reader completion",
              );
            }
            const deferred = await transaction.localReaderJob.updateMany({
              where: {
                id: current.id,
                status: "COMPLETED",
                completedAt: databaseNow,
                resumeFromScheduleVersion: null,
                resumeScheduleVersion: null,
              },
              data: {
                resumeFromScheduleVersion: search.scheduleVersion,
                resumeScheduleVersion: search.scheduleVersion,
                resultExpiresAt: new Date(
                  databaseNow.getTime() + DEFERRED_RESULT_LIFETIME_MS,
                ),
              },
            });
            if (deferred.count !== 1) {
              throw new Error("The deferred reader result could not be persisted");
            }
            break;
          }
          const queued = await transaction.teeSearch.updateMany({
            where: {
              id: lockedCurrent.teeSearchId,
              status: "ACTIVE",
              scheduleVersion: search.scheduleVersion,
              OR: [
                { checkStatus: { not: "CHECKING" } },
                { checkLeaseToken: null },
                { checkLeaseExpiresAt: { lte: databaseNow } },
              ],
            },
            data: {
              scheduleVersion: { increment: 1 },
              checkStatus: "QUEUED",
              nextCheckAt: databaseNow,
              lastCheckOutcome: null,
              workflowRunId: null,
              checkLeaseToken: null,
              checkLeaseExpiresAt: null,
              recheckRequestedAt: databaseNow,
              updatedAt: databaseNow,
            },
          });
          if (queued.count === 1) {
            const resumeFromScheduleVersion = search.scheduleVersion;
            const nextResumeScheduleVersion = resumeFromScheduleVersion + 1;
            if (
              !Number.isSafeInteger(resumeFromScheduleVersion) ||
              resumeFromScheduleVersion < 0 ||
              !Number.isSafeInteger(nextResumeScheduleVersion) ||
              nextResumeScheduleVersion !== resumeFromScheduleVersion + 1
            ) {
              throw new Error(
                "The local reader search generation cannot be advanced safely",
              );
            }
            const stamped = await transaction.localReaderJob.updateMany({
              where: {
                id: current.id,
                status: "COMPLETED",
                completedAt: databaseNow,
                resumeFromScheduleVersion: null,
                resumeScheduleVersion: null,
              },
              data: {
                resumeFromScheduleVersion,
                resumeScheduleVersion: nextResumeScheduleVersion,
              },
            });
            if (stamped.count !== 1) {
              throw new Error(
                "The local reader search resume proof could not be persisted",
              );
            }
            // A second course can finish before the queued check runs. Carry
            // only proofs authorized for the immediately preceding generation
            // across this reader-owned transition, in the same search CAS
            // transaction. An owner edit/pause/recheck creates a gap and must
            // never revive an older proof. Expiry/consumption stay unchanged.
            await transaction.localReaderJob.updateMany({
              where: {
                teeSearchId: lockedCurrent.teeSearchId,
                purpose: "ALERT_CHECK",
                status: "COMPLETED",
                scheduleVersion: { lte: resumeFromScheduleVersion },
                resumeFromScheduleVersion: resumeFromScheduleVersion - 1,
                resumeScheduleVersion: resumeFromScheduleVersion,
                targetDate: lockedCurrent.targetDate,
                players: lockedCurrent.players,
              },
              data: {
                resumeFromScheduleVersion,
                resumeScheduleVersion: nextResumeScheduleVersion,
              },
            });
            // Courses on one provider are read serially. Without this handoff
            // the first completion strands the other unclaimed jobs. Only
            // carry work from the exact version we just advanced, never an
            // older generation left behind by an edit or pause.
            await transaction.localReaderJob.updateMany({
              where: {
                teeSearchId: lockedCurrent.teeSearchId,
                teeSearch: { is: { mode: "OUTDOOR", status: "ACTIVE", scheduleVersion: nextResumeScheduleVersion } },
                courseId: { not: lockedCurrent.courseId },
                purpose: "ALERT_CHECK",
                status: "PENDING",
                scheduleVersion: resumeFromScheduleVersion,
                targetDate: lockedCurrent.targetDate,
                players: lockedCurrent.players,
                claimedAt: null,
                leaseToken: null,
                completedAt: null,
                jobExpiresAt: { gt: databaseNow },
              },
              data: { scheduleVersion: nextResumeScheduleVersion },
            });
            resumeScheduleVersion = nextResumeScheduleVersion;
            break;
          }
          if (attempt === 2) {
            throw new Error(
              "The local reader search generation changed while queuing its resume",
            );
          }
        }
      }
      // The signed SERVER_CLAIM result and marker release become visible in one
      // course-locked commit. A current search also receives a generation-fenced
      // QUEUED row in this commit, so deployed recovery can resume it even if the
      // result request process exits before performing any follow-up work.
      const prior = lockedCurrent.purpose === "COURSE_HISTORY" ? historyPredecessor(lockedCurrent.sourceContext) : null;
      if (prior) {
        if (!await restoreHistoryPredecessor(transaction, lockedCurrent.courseId, input.leaseToken, prior)) {
          throw new Error("The history observation changed during settlement");
        }
      } else await releaseCourseProviderObservationInTransaction(transaction, observationLease);
      return { completedAt: databaseNow, resumeScheduleVersion };
    },
  );
  await recordReaderSuccess({
    deviceId: current.deviceId,
    capability: current.requiredCapabilityKey ?? capability.key,
    now: completion.completedAt,
  });

  // Detached verification jobs are not incident-cycle bound. Their ordered
  // consumer owns monitoring reconciliation after validating stage freshness.
  if (current.teeSearchId) {
    await prisma.localReaderJob.updateMany({
      where: {
        id: { not: current.id },
        teeSearchId: current.teeSearchId,
        courseId: current.courseId,
        targetDate: current.targetDate,
        players: current.players,
        status: "PENDING",
      },
      data: {
        status: "EXPIRED",
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
  }
  return {
    searchId: current.teeSearchId,
    completedAt: completion.completedAt,
    resumeScheduleVersion: completion.resumeScheduleVersion,
  };
}

async function completeOfficialSourceJob(input: {
  jobId: string; leaseToken: string; result: OfficialSourceResult | DirectoryResult; receivedAt: Date; deviceRequestAt: Date;
}, current: LocalReaderJob) {
  const completedAt = await runSerializedCourseMonitoringWrite(current.courseId, async transaction => {
    const row = await transaction.localReaderJob.findUnique({ where: { id: current.id } });
    if (!row || row.status !== "LEASED" || row.leaseToken !== input.leaseToken ||
      !row.claimedAt || !row.leaseExpiresAt || row.claimedAt.getTime() !== current.claimedAt?.getTime()) {
      throw new Error("Official source reader lease changed");
    }
    const assignment=row.courseKey.startsWith("directory:") ? await assertDirectory(transaction,row):
      await assertOwnedOfficialSourceJobInTransaction(transaction, row);
    const {now}=assignment;
    if (row.leaseExpiresAt <= now || !hasCausallyValidAuthenticatedLocalReaderObservation({
      observedAtValue: input.result.observedAt, deviceRequestAt: input.deviceRequestAt,
      claimedAt: row.claimedAt, databaseCompletedAt: now,
    })) throw new Error("Official source result has invalid authenticated timing");
    const normalized: OfficialSourceResult | DirectoryResult = { ...input.result, observedAt: row.claimedAt.toISOString() };
    if("directory" in assignment) {
      if(normalized.purpose!=="OUTDOOR_DIRECTORY" || normalized.directory!==assignment.directory ||
         normalized.jobId!==row.id) throw Error("Directory result mismatch");
    } else {
      if(normalized.purpose!=="OFFICIAL_SOURCE_DISCOVERY") throw Error("Source result mismatch");
      validateOfficialSourceResult(assignment.job, normalized, now);
    }
    const observationLease: CourseProviderObservationLease = {
      courseId: row.courseId, leaseToken: input.leaseToken, observationStartedAt: row.claimedAt,
      leaseExpiresAt: row.leaseExpiresAt, ttlMs: Math.max(1, row.leaseExpiresAt.getTime() - row.claimedAt.getTime()),
      supersededUnresolvedObservationStartedAt: null,
    };
    if (!(await renewCourseProviderObservationInTransaction(transaction, observationLease))) {
      throw new Error("Official source observation ownership expired");
    }
    const updated = await transaction.localReaderJob.updateMany({ where: {
      id: row.id, purpose: "OFFICIAL_SOURCE_DISCOVERY", status: "LEASED", leaseToken: input.leaseToken,
      leaseExpiresAt: { gt: now }, jobExpiresAt: { gt: now },
    }, data: { status: "COMPLETED", result: normalized as Prisma.InputJsonValue,
      resultExpiresAt: row.jobExpiresAt, readerVersion: normalized.readerVersion, completedAt: now,
      leaseToken: null, leaseExpiresAt: null } });
    if (updated.count !== 1) throw new Error("Official source result lost its lease");
    await releaseCourseProviderObservationInTransaction(transaction, observationLease);
    return now;
  });
  if (input.result.purpose !== "OUTDOOR_DIRECTORY" || !input.result.readFailure) {
    await recordReaderSuccess({ deviceId: current.deviceId,
      capability: OFFICIAL_SOURCE_CAPABILITY, now: completedAt });
  }
  // Source discovery never queues a customer search or reconciles availability.
  // The exact owner-bound verifier consumes the result and owns the next stage.
  return { searchId: null, completedAt, resumeScheduleVersion: null };
}

function normalizeReaderHandshake(
  input: string | LocalReaderAgentHandshake,
): LocalReaderAgentHandshake {
  if (typeof input === "string") {
    return {
      deviceId: input,
      readerVersion: "1.6.0",
      buildId: "legacy-1.6.0",
      capabilities: LEGACY_READER_1_6_CAPABILITIES,
    };
  }
  return {
    deviceId: input.deviceId,
    readerVersion: input.readerVersion.trim().slice(0, 64),
    buildId: input.buildId.trim().slice(0, 100),
    capabilities: localReaderCapabilitiesSchema.parse(input.capabilities),
  };
}

async function recordReaderHeartbeat(
  handshake: LocalReaderAgentHandshake,
  now: Date,
) {
  const worker = await startAutomationWorker(AUTOMATION_WORKERS.LOCAL_READER, {
    runnerVersion: handshake.readerVersion,
    now,
  });
  if (!worker.allowed) return false;
  const model = (
    prisma as typeof prisma & {
      localReaderAgent?: {
        findUnique: (input: unknown) => Promise<{
          readerVersion: string;
          buildId: string;
          capabilities: Prisma.JsonValue;
          lastSeenAt?: Date;
        } | null>;
        upsert: (input: unknown) => Promise<unknown>;
      };
    }
  ).localReaderAgent;
  if (!model) {
    await completeAutomationWorker(
      AUTOMATION_WORKERS.LOCAL_READER,
      "reader_heartbeat",
      now,
    );
    return true;
  }
  const previous = await model.findUnique({
    where: { deviceId: handshake.deviceId },
    select: {
      readerVersion: true,
      buildId: true,
      capabilities: true,
      lastSeenAt: true,
    },
  });
  const previousCapabilities = previous
    ? localReaderCapabilitiesSchema.safeParse(previous.capabilities)
    : null;
  const readerDeploymentChanged =
    !previous ||
    previous.readerVersion !== handshake.readerVersion ||
    previous.buildId !== handshake.buildId;
  if (
    readerDeploymentChanged ||
    !previousCapabilities?.success ||
    !haveSameCapabilities(previousCapabilities.data, handshake.capabilities)
  ) {
    await requeueReaderBlockedIncidents({
      capabilities: handshake.capabilities,
      previousCapabilities: previousCapabilities?.success
        ? previousCapabilities.data
        : null,
      readerDeploymentChanged,
      readerVersion: handshake.readerVersion,
      buildId: handshake.buildId,
      now,
    });
  }
  // Acknowledge a changed reader only after its handoff succeeds. On failure,
  // the next ordinary poll retries; already requeued incidents remain fenced.
  try {
    await acknowledgeReaderActivity({...handshake,now,previous},database=>database.localReaderAgent.upsert({
      where: {
        deviceId: handshake.deviceId,
        // A fast same-build poll cannot undo a concurrent signed upgrade.
        ...(!readerDeploymentChanged ? {readerVersion:handshake.readerVersion,buildId:handshake.buildId} : {}),
        OR: [
          { lastSeenAt: { lt: now } },
          {
            lastSeenAt: now,
            readerVersion: handshake.readerVersion,
            buildId: handshake.buildId,
            capabilities: { equals: handshake.capabilities as Prisma.InputJsonValue },
          },
        ],
      },
      create: {
        deviceId: handshake.deviceId,
        readerVersion: handshake.readerVersion,
        buildId: handshake.buildId,
        capabilities: handshake.capabilities as Prisma.InputJsonValue,
        lastSeenAt: now,
      },
      update: {
        readerVersion: handshake.readerVersion,
        buildId: handshake.buildId,
        capabilities: handshake.capabilities as Prisma.InputJsonValue,
        lastSeenAt: now,
      },
    } satisfies Prisma.LocalReaderAgentUpsertArgs));
  } catch (error) {
    // A later heartbeat/result may win while requeueing runs. Its registration
    // must not be overwritten, and this superseded poll must not claim a job.
    const code = typeof error === "object" && error && "code" in error
      ? error.code : null;
    if (code === "P2002" || code === "P2025") return false;
    throw error;
  }
  await revalidateForOfficialSourceReader(handshake);
  await completeAutomationWorker(
    AUTOMATION_WORKERS.LOCAL_READER,
    "reader_heartbeat",
    now,
  );
  return true;
}

function haveSameCapabilities(
  left: LocalReaderAgentHandshake["capabilities"],
  right: LocalReaderAgentHandshake["capabilities"],
) {
  if (left.length !== right.length) return false;
  return left.every((capability) =>
    right.some(
      (candidate) =>
        candidate.key === capability.key &&
        candidate.parserVersion === capability.parserVersion,
    ),
  );
}

async function recordReaderSuccess(input: {
  deviceId: string | null;
  capability: string;
  now: Date;
}) {
  if (!input.deviceId) return;
  const model = (
    prisma as typeof prisma & {
      localReaderAgent?: {
        updateMany: (input: unknown) => Promise<unknown>;
      };
    }
  ).localReaderAgent;
  if (!model) return;
  // Result versions identify parsers, not the installed manifest/build. Only
  // signed polling may advance heartbeat identity or lastSeenAt. A delayed
  // completion must also preserve the newest successful capability record.
  await model.updateMany({
    where: { deviceId: input.deviceId,OR:[{lastSuccessfulAt:null},{lastSuccessfulAt:{lt:input.now}}] },
    data: {
      lastSuccessfulAt: input.now,
      lastSuccessfulCapability: input.capability,
    },
  });
}

async function requeueReaderBlockedIncidents(input: {
  capabilities: LocalReaderAgentHandshake["capabilities"];
  previousCapabilities: LocalReaderAgentHandshake["capabilities"] | null;
  readerDeploymentChanged: boolean;
  readerVersion: string;
  buildId: string;
  now: Date;
}) {
  const incidents = await prisma.courseSupportIncident.findMany({
    where: {
      status: "NEEDS_HUMAN",
      humanReviewReason: "READER_RELOAD_REQUIRED",
      activeBatchId: null,
    },
    select: {
      id: true,
      cycle: true,
      revision: true,
      courseId: true,
      activeRealSearchCount: true,
      course: {
        select: {
          name: true,
          detectedBookingUrl: true,
          website: true,
          monitoringStatus: {
            select: { revision: true },
          },
        },
      },
    },
  });
  for (const incident of incidents) {
    const courseKey = getLocalReaderCourseKey(
      incident.course.detectedBookingUrl ?? incident.course.website,
    );
    if (!courseKey) continue;
    const required = getRequiredLocalReaderCapability(
      courseKey,
      incident.course.name,
      incident.course.detectedBookingUrl ?? incident.course.website,
    );
    if (
      !readerSupportsCapability(
        input.capabilities,
        required.key,
        required.parserVersion,
      )
    ) {
      continue;
    }
    if (
      !input.readerDeploymentChanged &&
      input.previousCapabilities &&
      readerSupportsCapability(
        input.previousCapabilities,
        required.key,
        required.parserVersion,
      )
    ) {
      continue;
    }
    await prisma.$transaction(async (transaction) => {
      const incidentUpdated =
        await transaction.courseSupportIncident.updateMany({
          where: {
            id: incident.id,
            revision: incident.revision,
            status: "NEEDS_HUMAN",
            activeBatchId: null,
          },
          data: {
            cycle: { increment: 1 },
            status: "AUTO_INVESTIGATING",
            humanReviewReason: null,
            nextReminderAt: null,
            nextAttemptAt: input.now,
            escalationDeadlineAt: getCourseMonitoringEscalationDeadline(
              input.now,
              incident.activeRealSearchCount,
            ),
            latestMessage:
              "A compatible signed local reader is online; exact public-page revalidation was requeued.",
            revision: { increment: 1 },
          },
        });
      if (incidentUpdated.count !== 1) return;
      if (incident.course.monitoringStatus) {
        await transaction.courseMonitoringStatus.updateMany({
          where: {
            courseId: incident.courseId,
            revision: incident.course.monitoringStatus.revision,
          },
          data: {
            state: "AUTO_INVESTIGATING",
            nextAutomaticAttemptAt: input.now,
            revalidationRequestedAt: input.now,
            stateChangedAt: input.now,
            revision: { increment: 1 },
          },
        });
      }
      await transaction.teeSearch.updateMany({
        where: {
          status: "ACTIVE",
          preferences: { some: { courseId: incident.courseId } },
        },
        data: {
          nextCheckAt: input.now,
          recheckRequestedAt: input.now,
        },
      });
      await transaction.courseMonitoringEvent.create({
        data: {
          courseId: incident.courseId,
          incidentId: incident.id,
          eventType: "REVALIDATION_REQUESTED",
          source: "LOCAL_READER",
          fromState: "ENGINEERING_VERIFICATION_NEEDED",
          toState: "AUTO_INVESTIGATING",
          readPath: required.key,
          message:
            "A compatible reader capability came online, so exact runtime verification was requeued.",
          occurredAt: input.now,
          audit: {
            priorCycle: incident.cycle,
            cycle: incident.cycle + 1,
            parserVersion: required.parserVersion,
            readerVersion: input.readerVersion,
            buildId: input.buildId,
            customerDataIncluded: false,
          },
        },
      });
    });
  }
}

export async function getFreshLocalReaderTeeSheet(input: {
  searchId: string;
  courseId: string;
  scheduleVersion: number;
  targetDate: string;
  players: number;
  bookingUrl: string;
  notBefore?: Date;
}) {
  return (await getFreshLocalReaderObservation(input))?.teeSheet ?? null;
}

export async function getFreshLocalReaderObservation(input: {
  searchId: string;
  courseId: string;
  scheduleVersion: number;
  targetDate: string;
  players: number;
  bookingUrl: string;
  notBefore?: Date;
}) {
  const courseKey = getLocalReaderCourseKey(input.bookingUrl);
  if (!courseKey) return null;
  const requiredCapability = await resolveRequiredCapability(
    input.courseId,
    courseKey,
    input.bookingUrl,
  );
  // A result completed during a live check stays on generation N; an idle
  // result advances to N+1. Both require an exact generation-bound proof.
  const row = await prisma.localReaderJob.findFirst({
    where: {
      teeSearchId: input.searchId,
      courseId: input.courseId,
      scheduleVersion: { lte: input.scheduleVersion },
      resumeFromScheduleVersion: { not: null },
      resumeScheduleVersion: input.scheduleVersion,
      courseKey,
      targetDate: input.targetDate,
      players: input.players,
      status: "COMPLETED",
      requiredCapabilityKey: requiredCapability.key,
      requiredParserVersion: requiredCapability.parserVersion,
      claimedAt: input.notBefore ? { gte: input.notBefore } : { not: null },
      ...(input.notBefore
        ? {
            completedAt: { gte: input.notBefore },
          }
        : {}),
      resultExpiresAt: { gt: new Date() },
    },
    orderBy: [{ claimedAt: "desc" }, { completedAt: "desc" }],
  });
  if (!row?.result) return null;
  const result = localReaderResultSchema.parse(row.result);
  const observedAt = getPersistedLocalReaderEvidenceAt(
    result,
    row.claimedAt,
    row.completedAt,
  );
  if (!observedAt) return null;
  if (input.notBefore && observedAt < input.notBefore) return null;
  return {
    jobId: row.id,
    scheduleVersion: input.scheduleVersion,
    status: result.status,
    observedAt,
    completedAt: row.completedAt ?? observedAt,
    readerVersion: result.readerVersion,
    teeSheet:
      result.status === "AVAILABLE" || result.status === "NO_AVAILABILITY"
        ? {
            slots: buildLocalReaderSlots(input.courseId, result),
            targetDateStatus:
              result.status === "AVAILABLE"
                ? ("OPEN" as const)
                : ("UNKNOWN" as const),
            bookingWindowEvidence: null,
            readerVersion: result.readerVersion,
          }
        : null,
  };
}

/**
 * A sibling reader completion resumes the whole alert. Its already-applied
 * courses keep their canonical result until their cadence is due; consumption
 * must not itself authorize another browser read. The contiguous resume chain
 * is essential: an owner edit, resume or Check now must invalidate this reuse.
 * This is display/scheduling evidence only, never a new provider observation.
 */
export async function getAppliedLocalReaderObservationWithinCadence(input: {
  searchId: string;
  courseId: string;
  scheduleVersion: number;
  targetDate: string;
  players: number;
  bookingUrl: string;
  cadenceMinutes: number;
  notBefore?: Date;
}) {
  if (![5, 15, 30, 60, 120].includes(input.cadenceMinutes)) return null;
  const courseKey = getLocalReaderCourseKey(input.bookingUrl);
  if (!courseKey) return null;
  const requiredCapability = await resolveRequiredCapability(
    input.courseId,
    courseKey,
    input.bookingUrl,
  );
  const now = new Date();
  const cutoff = new Date(now.getTime() - readerRefreshAfterMs(input.cadenceMinutes));
  const row = await prisma.localReaderJob.findFirst({
    where: {
      teeSearchId: input.searchId,
      courseId: input.courseId,
      purpose: "ALERT_CHECK",
      scheduleVersion: { lte: input.scheduleVersion },
      resumeFromScheduleVersion: input.scheduleVersion - 1,
      resumeScheduleVersion: input.scheduleVersion,
      courseKey,
      targetDate: input.targetDate,
      players: input.players,
      status: "COMPLETED",
      requiredCapabilityKey: requiredCapability.key,
      requiredParserVersion: requiredCapability.parserVersion,
      claimedAt: {
        gt: cutoff,
        lte: now,
        ...(input.notBefore ? { gte: input.notBefore } : {}),
      },
    },
    orderBy: [{ claimedAt: "desc" }, { completedAt: "desc" }],
  });
  if (
    !row?.result || !row.completedAt || !row.resultExpiresAt ||
    row.resultExpiresAt.getTime() !== row.completedAt.getTime()
  ) return null;
  const parsed = localReaderResultSchema.safeParse(row.result);
  if (
    !parsed.success ||
    !["AVAILABLE", "NO_AVAILABILITY"].includes(parsed.data.status)
  ) return null;
  const observedAt = getPersistedLocalReaderEvidenceAt(
    parsed.data,
    row.claimedAt,
    row.completedAt,
  );
  if (
    !observedAt || observedAt <= cutoff || observedAt > now ||
    (input.notBefore && observedAt < input.notBefore)
  ) return null;
  // The delivery check waits for newer course observations, even when an
  // operator checked a different date. Reusing an older sheet on each retry
  // would keep the notice blocked until the entire polling interval elapsed.
  // Ask for a new alert read. Never copy the verification's slots or consume it.
  if (parsed.data.status === "AVAILABLE" && await prisma.localReaderJob.findFirst({
    where: {
      courseId: input.courseId, purpose: "COURSE_VERIFICATION", status: "COMPLETED",
      claimedAt: { gte: observedAt, lte: now }, completedAt: { lte: now }, resultExpiresAt: { gt: now },
    },
    select: { id: true },
  })) return null;
  return { observedAt, slots: buildLocalReaderSlots(input.courseId, parsed.data) };
}

export async function getExpiredUnconsumedLocalReaderObservationForCanonicalResume(input: {
  searchId: string;
  courseId: string;
  scheduleVersion: number;
  targetDate: string;
  players: number;
  bookingUrl: string;
  notBefore?: Date;
}) {
  const courseKey = getLocalReaderCourseKey(input.bookingUrl);
  if (!courseKey) return null;
  const requiredCapability = await resolveRequiredCapability(
    input.courseId,
    courseKey,
    input.bookingUrl,
  );
  // An expired proof can still drive the one canonical resume that completion
  // queued, so include compatible prior generations but never a future one.
  const now = new Date();
  const row = await prisma.localReaderJob.findFirst({
    where: {
      teeSearchId: input.searchId,
      courseId: input.courseId,
      scheduleVersion: { lte: input.scheduleVersion },
      resumeFromScheduleVersion: { not: null },
      resumeScheduleVersion: input.scheduleVersion,
      courseKey,
      targetDate: input.targetDate,
      players: input.players,
      status: "COMPLETED",
      requiredCapabilityKey: requiredCapability.key,
      requiredParserVersion: requiredCapability.parserVersion,
      claimedAt: input.notBefore ? { gte: input.notBefore } : { not: null },
      ...(input.notBefore
        ? {
            completedAt: { gte: input.notBefore },
          }
        : {}),
      resultExpiresAt: { lte: now },
    },
    orderBy: [{ claimedAt: "desc" }, { completedAt: "desc" }],
  });
  if (
    !row?.result ||
    !row.completedAt ||
    !row.resultExpiresAt ||
    row.resultExpiresAt.getTime() <= row.completedAt.getTime()
  ) {
    return null;
  }
  const result = localReaderResultSchema.parse(row.result);
  const observedAt = getPersistedLocalReaderEvidenceAt(
    result,
    row.claimedAt,
    row.completedAt,
  );
  if (!observedAt) return null;
  if (input.notBefore && observedAt < input.notBefore) return null;
  return {
    jobId: row.id,
    scheduleVersion: input.scheduleVersion,
    status: result.status,
    observedAt,
    completedAt: row.completedAt,
    readerVersion: result.readerVersion,
    teeSheet:
      result.status === "AVAILABLE" || result.status === "NO_AVAILABILITY"
        ? {
            slots: buildLocalReaderSlots(input.courseId, result),
            targetDateStatus:
              result.status === "AVAILABLE"
                ? ("OPEN" as const)
                : ("UNKNOWN" as const),
            bookingWindowEvidence: null,
            readerVersion: result.readerVersion,
          }
        : null,
    canonicalResumeOnly: true as const,
  };
}

export async function getLocalReaderCourseVerification(input: {
  courseId: string;
  targetDate: string;
  players: number;
  bookingUrl: string;
  notBefore: Date;
  confirmation?: PairOwner;
}) {
  if (input.confirmation) return activeReaderPair(input, input.confirmation, false);
  const courseKey = getLocalReaderCourseKey(input.bookingUrl);
  if (!courseKey) return null;
  const requiredCapability = await resolveRequiredCapability(
    input.courseId,
    courseKey,
    input.bookingUrl,
  );
  const now = new Date();
  const row = await prisma.localReaderJob.findFirst({
    where: {
      teeSearchId: null,
      purpose: "COURSE_VERIFICATION",
      sourceContext: { equals: Prisma.DbNull },
      courseId: input.courseId,
      courseKey,
      ...(courseKey.startsWith("webtrac:") ? {
        bookingUrl: getLocalReaderJobUrl(courseKey, input.targetDate, input.players, input.bookingUrl),
      } : {}),
      targetDate: input.targetDate,
      players: input.players,
      requiredCapabilityKey: requiredCapability.key,
      requiredParserVersion: requiredCapability.parserVersion,
      OR: [
        {
          status: "PENDING",
          createdAt: { gte: input.notBefore },
        },
        {
          status: "LEASED",
          claimedAt: { gte: input.notBefore },
        },
        {
          status: "COMPLETED",
          claimedAt: { gte: input.notBefore },
          completedAt: { gte: input.notBefore },
        },
        {
          status: "EXPIRED",
          OR: [
            { createdAt: { gte: input.notBefore } },
            { claimedAt: { gte: input.notBefore } },
          ],
        },
      ],
    },
    orderBy: [{ claimedAt: "desc" }, { createdAt: "desc" }],
  });
  if (!row) return null;
  const claimedAt =
    row.claimedAt instanceof Date && Number.isFinite(row.claimedAt.getTime())
      ? row.claimedAt
      : null;
  const terminalAttemptAt = claimedAt ?? row.createdAt;
  if (
    terminalAttemptAt >= input.notBefore &&
    (row.status === "EXPIRED" ||
      ((row.status === "PENDING" || row.status === "LEASED") &&
        row.jobExpiresAt <= now))
  ) {
    return {
      status: "TERMINAL" as const,
      observedAt: row.jobExpiresAt,
      readerVersion: null,
      resultStatus: EXPIRED_READER_RESULT_STATUS,
    };
  }
  if (
    row.status === "PENDING" &&
    row.jobExpiresAt > now &&
    row.createdAt >= input.notBefore
  ) {
    return { status: "PENDING" as const };
  }
  if (
    row.status === "LEASED" &&
    row.jobExpiresAt > now &&
    claimedAt &&
    claimedAt >= input.notBefore
  ) {
    return { status: "PENDING" as const };
  }
  if (
    row.status !== "COMPLETED" ||
    !row.result ||
    !row.resultExpiresAt ||
    row.resultExpiresAt <= now
  ) {
    return null;
  }
  const result = localReaderResultSchema.parse(row.result);
  const observedAt = getPersistedLocalReaderEvidenceAt(
    result,
    row.claimedAt,
    row.completedAt,
  );
  if (!observedAt) return null;
  if (observedAt < input.notBefore) return null;
  if (result.status !== "AVAILABLE" && result.status !== "NO_AVAILABILITY") {
    return {
      status: "TERMINAL" as const,
      observedAt,
      readerVersion: result.readerVersion,
      resultStatus: result.status,
    };
  }
  return {
    status: "COMPLETED" as const,
    observedAt,
    readerVersion: result.readerVersion,
    slots: buildLocalReaderSlots(input.courseId, result),
  };
}

/**
 * Returns the newest authenticated LOCAL_READER provider-source timestamp.
 * The caller must already hold the course monitoring advisory lock. Completion
 * and receipt timestamps validate the signed result but never become the
 * provider evidence timestamp returned here.
 */
export async function getNewestCompletedLocalReaderProviderObservationInTransaction(
  transaction: Prisma.TransactionClient,
  courseId: string,
): Promise<CompletedLocalReaderProviderObservation | null> {
  if (!courseId.trim()) {
    throw new Error("A course is required for local-reader source inspection");
  }
  const databaseClock = await transaction.$queryRaw<
    Array<{ currentTime: Date }>
  >(Prisma.sql`SELECT statement_timestamp() AS "currentTime"`);
  const databaseNow = requireDatabaseClock(databaseClock[0]?.currentTime);
  const rows = await transaction.localReaderJob.findMany({
    where: {
      courseId,
      status: "COMPLETED",
      claimedAt: { not: null },
      completedAt: { not: null },
      resultExpiresAt: { not: null },
    },
    orderBy: [{ claimedAt: "desc" }, { completedAt: "desc" }, { id: "desc" }],
    take: 20,
    select: {
      result: true,
      claimedAt: true,
      completedAt: true,
      resultExpiresAt: true,
    },
  });
  return selectNewestCompletedLocalReaderProviderObservation(rows, databaseNow);
}

export type CompletedLocalReaderProviderObservation = {
  providerObservedAt: Date;
  resultExpiresAt: Date;
  state: "CONSUMED" | "FRESH_UNCONSUMED" | "EXPIRED_UNCONSUMED";
};

/**
 * Records explicit canonical consumption without replacing the provider-source
 * timestamp. Equality with a monitoring Date is not sufficient proof because
 * independent observations can share the same millisecond.
 */
export async function markCompletedLocalReaderProviderObservationConsumedInTransaction(
  transaction: Prisma.TransactionClient,
  input: {
    courseId: string;
    searchId: string;
    scheduleVersion: number;
    checkLeaseToken: string;
    jobId: string;
    providerObservedAt: Date;
    resultStatus: LocalReaderResult["status"];
  },
) {
  if (
    !input.courseId.trim() ||
    !input.searchId.trim() ||
    !input.jobId.trim() ||
    !input.checkLeaseToken.trim() ||
    !Number.isSafeInteger(input.scheduleVersion) ||
    input.scheduleVersion < 0
  ) {
    throw new Error(
      "A current search, schedule, course, and job are required for reader consumption",
    );
  }
  if (
    !(input.providerObservedAt instanceof Date) ||
    !Number.isFinite(input.providerObservedAt.getTime())
  ) {
    throw new Error(
      "A valid provider source is required for reader consumption",
    );
  }
  const searches = await transaction.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`
      SELECT "id"
      FROM "TeeSearch"
      WHERE
        "id" = ${input.searchId}
        AND "status" = 'ACTIVE'
        AND "scheduleVersion" = ${input.scheduleVersion}
        AND "checkLeaseToken" = ${input.checkLeaseToken}
      FOR UPDATE
    `,
  );
  if (searches[0]?.id !== input.searchId) return false;
  const job = await transaction.localReaderJob.findUnique({
    where: { id: input.jobId },
    select: {
      id: true,
      teeSearchId: true,
      courseId: true,
      scheduleVersion: true,
      resumeFromScheduleVersion: true,
      resumeScheduleVersion: true,
      status: true,
      claimedAt: true,
      completedAt: true,
      result: true,
      resultExpiresAt: true,
    },
  });
  if (
    !job ||
    job.teeSearchId !== input.searchId ||
    job.courseId !== input.courseId ||
    job.scheduleVersion === null ||
    !Number.isSafeInteger(job.scheduleVersion) ||
    job.scheduleVersion < 0 ||
    job.resumeFromScheduleVersion === null ||
    !Number.isSafeInteger(job.resumeFromScheduleVersion) ||
    job.resumeFromScheduleVersion < job.scheduleVersion ||
    job.resumeScheduleVersion === null ||
    !Number.isSafeInteger(job.resumeScheduleVersion) ||
    (job.resumeScheduleVersion !== job.resumeFromScheduleVersion + 1 &&
      !(job.resumeFromScheduleVersion === job.scheduleVersion &&
        job.resumeScheduleVersion === job.scheduleVersion)) ||
    job.resumeScheduleVersion !== input.scheduleVersion ||
    job.status !== "COMPLETED" ||
    job.claimedAt?.getTime() !== input.providerObservedAt.getTime() ||
    !job.completedAt ||
    !job.resultExpiresAt ||
    job.resultExpiresAt.getTime() <= job.completedAt.getTime()
  ) {
    return false;
  }
  const result = localReaderResultSchema.safeParse(job.result);
  if (
    !result.success ||
    result.data.status !== input.resultStatus ||
    getPersistedLocalReaderEvidenceAt(
      result.data,
      job.claimedAt,
      job.completedAt,
    )?.getTime() !== input.providerObservedAt.getTime()
  ) {
    return false;
  }
  const consumed = await transaction.localReaderJob.updateMany({
    where: {
      id: input.jobId,
      teeSearchId: input.searchId,
      courseId: input.courseId,
      scheduleVersion: { lte: input.scheduleVersion },
      resumeFromScheduleVersion: job.resumeFromScheduleVersion,
      resumeScheduleVersion: input.scheduleVersion,
      status: "COMPLETED",
      claimedAt: input.providerObservedAt,
      completedAt: job.completedAt,
      resultExpiresAt: { gt: job.completedAt },
    },
    data: {
      resultExpiresAt: job.completedAt,
    },
  });
  return consumed.count === 1;
}

/**
 * Batch read used by customer projections. It returns the newest valid durable
 * SERVER_CLAIM source for every requested course even after result expiry; a
 * later canonical monitoring source, not receipt time, decides consumption.
 */
export async function getNewestCompletedLocalReaderProviderObservationsInTransaction(
  transaction: Prisma.TransactionClient,
  courseIdValues: readonly string[],
) {
  const courseIds = [
    ...new Set(
      courseIdValues.map((courseId) => courseId.trim()).filter(Boolean),
    ),
  ];
  if (courseIds.length === 0) {
    return new Map<string, CompletedLocalReaderProviderObservation>();
  }
  const databaseClock = await transaction.$queryRaw<
    Array<{ currentTime: Date }>
  >(Prisma.sql`SELECT statement_timestamp() AS "currentTime"`);
  const databaseNow = requireDatabaseClock(databaseClock[0]?.currentTime);
  const rows = await transaction.localReaderJob.findMany({
    where: {
      courseId: { in: courseIds },
      status: "COMPLETED",
      claimedAt: { not: null },
      completedAt: { not: null },
      resultExpiresAt: { not: null },
    },
    orderBy: [
      { courseId: "asc" },
      { claimedAt: "desc" },
      { completedAt: "desc" },
      { id: "desc" },
    ],
    select: {
      courseId: true,
      result: true,
      claimedAt: true,
      completedAt: true,
      resultExpiresAt: true,
    },
  });
  const rowsByCourseId = new Map<string, typeof rows>();
  for (const row of rows) {
    const courseRows = rowsByCourseId.get(row.courseId) ?? [];
    courseRows.push(row);
    rowsByCourseId.set(row.courseId, courseRows);
  }
  const newestByCourseId = new Map<
    string,
    CompletedLocalReaderProviderObservation
  >();
  for (const courseId of courseIds) {
    const newest = selectNewestCompletedLocalReaderProviderObservation(
      rowsByCourseId.get(courseId) ?? [],
      databaseNow,
    );
    if (newest) newestByCourseId.set(courseId, newest);
  }
  return newestByCourseId;
}

function selectNewestCompletedLocalReaderProviderObservation(
  rows: Array<{
    result: Prisma.JsonValue | null;
    claimedAt: Date | null;
    completedAt: Date | null;
    resultExpiresAt: Date | null;
  }>,
  databaseNow: Date,
) {
  let newest: CompletedLocalReaderProviderObservation | null = null;
  for (const row of rows) {
    const parsed = localReaderResultSchema.safeParse(row.result);
    if (!parsed.success) continue;
    const providerObservedAt = getPersistedLocalReaderEvidenceAt(
      parsed.data,
      row.claimedAt,
      row.completedAt,
    );
    if (
      !providerObservedAt ||
      !(row.resultExpiresAt instanceof Date) ||
      !Number.isFinite(row.resultExpiresAt.getTime()) ||
      !(row.completedAt instanceof Date) ||
      row.resultExpiresAt < row.completedAt
    ) {
      continue;
    }
    const candidate: CompletedLocalReaderProviderObservation = {
      providerObservedAt,
      resultExpiresAt: row.resultExpiresAt,
      state:
        row.resultExpiresAt.getTime() === row.completedAt.getTime()
          ? "CONSUMED"
          : row.resultExpiresAt > databaseNow
            ? "FRESH_UNCONSUMED"
            : "EXPIRED_UNCONSUMED",
    };
    if (!newest || providerObservedAt > newest.providerObservedAt) {
      newest = candidate;
      continue;
    }
    if (providerObservedAt.getTime() === newest.providerObservedAt.getTime()) {
      newest = mergeEqualLocalReaderProviderObservations(newest, candidate);
    }
  }
  return newest;
}

function mergeEqualLocalReaderProviderObservations(
  left: CompletedLocalReaderProviderObservation,
  right: CompletedLocalReaderProviderObservation,
): CompletedLocalReaderProviderObservation {
  const state = [left.state, right.state].includes("FRESH_UNCONSUMED")
    ? "FRESH_UNCONSUMED"
    : [left.state, right.state].includes("EXPIRED_UNCONSUMED")
      ? "EXPIRED_UNCONSUMED"
      : "CONSUMED";
  return {
    providerObservedAt: left.providerObservedAt,
    resultExpiresAt:
      left.resultExpiresAt > right.resultExpiresAt
        ? left.resultExpiresAt
        : right.resultExpiresAt,
    state,
  };
}

function requireDatabaseClock(value: unknown) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("The local reader database clock is unavailable");
  }
  return value;
}

function getValidServerIssuedLocalReaderEvidenceAt(
  claimedAt: Date | null | undefined,
  completedAt: Date | null | undefined,
) {
  if (
    !(claimedAt instanceof Date) ||
    !Number.isFinite(claimedAt.getTime()) ||
    !(completedAt instanceof Date) ||
    !Number.isFinite(completedAt.getTime()) ||
    claimedAt.getTime() > completedAt.getTime()
  ) {
    return null;
  }
  return claimedAt;
}

function getPersistedLocalReaderEvidenceAt(
  result: LocalReaderResult,
  claimedAt: Date | null | undefined,
  completedAt: Date | null | undefined,
) {
  const evidenceAt = getValidServerIssuedLocalReaderEvidenceAt(
    claimedAt,
    completedAt,
  );
  if (!evidenceAt || result.evidenceAnchor !== "SERVER_CLAIM") return null;
  const persistedObservedAt = new Date(result.observedAt);
  return Number.isFinite(persistedObservedAt.getTime()) &&
    persistedObservedAt.getTime() === evidenceAt.getTime()
    ? evidenceAt
    : null;
}

function hasValidAuthenticatedLocalReaderTiming(input: {
  observedAtValue: string;
  receivedAt: Date;
  deviceRequestAt: Date;
}) {
  if (
    !(input.receivedAt instanceof Date) ||
    !Number.isFinite(input.receivedAt.getTime()) ||
    !(input.deviceRequestAt instanceof Date) ||
    !Number.isFinite(input.deviceRequestAt.getTime()) ||
    Math.abs(input.deviceRequestAt.getTime() - input.receivedAt.getTime()) >
      LOCAL_READER_MAX_CLOCK_SKEW_MS
  ) {
    return false;
  }
  const observedAt = new Date(input.observedAtValue);
  return (
    Number.isFinite(observedAt.getTime()) &&
    observedAt.getTime() <= input.deviceRequestAt.getTime()
  );
}

function hasCausallyValidAuthenticatedLocalReaderObservation(input: {
  observedAtValue: string;
  deviceRequestAt: Date;
  claimedAt: Date;
  databaseCompletedAt: Date;
}) {
  const observedAt = new Date(input.observedAtValue);
  const deviceObservationAgeMs =
    input.deviceRequestAt.getTime() - observedAt.getTime();
  const serverClaimAgeMs =
    input.databaseCompletedAt.getTime() - input.claimedAt.getTime();
  return (
    Number.isFinite(deviceObservationAgeMs) &&
    Number.isFinite(serverClaimAgeMs) &&
    deviceObservationAgeMs >= 0 &&
    serverClaimAgeMs >= 0 &&
    deviceObservationAgeMs <= serverClaimAgeMs
  );
}
