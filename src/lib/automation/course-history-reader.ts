import type { CourseAvailabilityDay, LocalReaderJob, Prisma } from "@prisma/client";
import { z } from "zod";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { getRequiredLocalReaderCapability, localReaderCapabilitiesSchema, readerSupportsCapability } from "@/lib/local-reader/capabilities";
import type { LocalReaderResult } from "@/lib/local-reader/contracts";
import { detachedHistoryOnly, historyPredecessor } from "@/lib/local-reader/history-observation";
import { minute, observations, updateOpenings } from "@/lib/course-profiles/sampling";
import { getBookingWindowForTargetDate } from "@/lib/courses/booking-window";
import { isValidTimeZone, zonedDateTimeToDate } from "@/lib/timezones";
import { isSimulatorModeEnabled } from "@/lib/simulators/config";
import { claimProviderSlot } from "./provider-request-lease";
import { isChronogolfMetadata } from "@/lib/adapters/chronogolf";
import { chronogolfRecipeBookingUrl } from "@/lib/course-discovery/chronogolf-source";

// Bound how long an abandoned tab can delay a live calendar refresh.
export const HISTORY_LEASE_MS = 65_000;

// A busy background slot can cost the reader an entire three-minute
// calendar cycle. Allow two cycles plus the full lease and polling margin.
// Set this once at publication. Neither polling nor contention renews it.
export function historyReaderDeadline(now: Date, date: string, timeZone: string) {
  const lifetime = (isSimulatorModeEnabled() ? 8 : 5) * minute;
  const cutoff = zonedDateTimeToDate(date + "T21:00", timeZone);
  return new Date(Math.min(+now + lifetime, +cutoff));
}

export const historyEligible = {
  isPublic: true, automationEligibility: "ALLOWED", bookingAccessMode: "PUBLIC_SIGNED_OUT",
  bookingMethod: "PUBLIC_ONLINE", monitoringMode: { in: ["AUTOMATIC", "SERVER_ONLY"] },
  monitoringStatus: { state: "HEALTHY", revalidationRequestedAt: null },
  preferences: { none: { teeSearch: {
    status: "ACTIVE", checkStatus: { in: ["QUEUED", "CHECKING"] }
  } } }
} satisfies Prisma.CourseWhereInput;

const context = z.object({
  family: z.enum(["CHRONOGOLF", "TEEITUP"]), sourceHash: z.string().length(64),
  updatedAt: z.string().datetime(), revision: z.number().int(), interval: z.number().int().positive(),
  queuedAt: z.string().datetime()
});

type HistoryAttempt = Pick<CourseAvailabilityDay, "courseId" | "playDate" | "sourceHash" | "providerFamily" | "lastAttemptAt">;
type ExpiredHistoryJob = Pick<LocalReaderJob, "purpose" | "teeSearchId" | "players" | "courseId" | "targetDate" | "jobExpiresAt" | "status" | "sourceContext">;

// A timeout is orchestration evidence, never an empty public calendar. Match
// the stored attempt, not merely another job for this course and date.
export function matchesExpiredHistoryAttempt(job: ExpiredHistoryJob, row: HistoryAttempt, now: Date) {
  const info = context.safeParse(job.sourceContext);
  return info.success && job.purpose === "COURSE_HISTORY" && job.teeSearchId === null && job.players === 2 &&
    ["PENDING", "LEASED", "EXPIRED"].includes(job.status) && job.jobExpiresAt <= now &&
    job.courseId === row.courseId && job.targetDate === row.playDate.toISOString().slice(0, 10) &&
    info.data.sourceHash === row.sourceHash && info.data.family === row.providerFamily &&
    +new Date(info.data.queuedAt) === +row.lastAttemptAt;
}

export function historyTimeoutDelay(failures: number) {
  return 30 * minute * 2 ** Math.min(5, Math.max(0, failures - 1));
}

type ReaderSource = {
  id: string; detectedBookingUrl: string | null; activeAccessRecipeId: string | null;
  bookingMetadata: Prisma.JsonValue; timeZone: string;
};

// The HTTP adapter's authentication failure is specific to that transport.
// Keep the affected course on cooldown and retain all family-wide rate limits
// and challenges. Never use a failed server request as proof of browser access.
export function historyCooldown(family: string, courseId: string, now: Date, reader: boolean) {
  return { providerFamily: family, cooldownUntil: { gt: now },
    ...(reader && family === "CHRONOGOLF" ? { OR: [{ outcome: { not: "AUTH" } }, { courseId }] } : {})
  } satisfies Prisma.CourseAvailabilityDayWhereInput;
}

async function readerUrl(tx: Prisma.TransactionClient, course: ReaderSource, family: string, date: string) {
  const source = course.detectedBookingUrl;
  if (!source || family !== "CHRONOGOLF") return source;
  const metadata = course.bookingMetadata;
  if (!isChronogolfMetadata(metadata)) return null;
  if (metadata.bookingBaseUrl === source && !course.activeAccessRecipeId) return source;
  // Numeric links are not reader keys. Only the active, identity-bound
  // recipe can attest that the named profile belongs to that same club.
  if (!course.activeAccessRecipeId) return null;
  const { getActiveAccessRecipeInTransaction } = await import("@/lib/course-discovery/service");
  const saved = await getActiveAccessRecipeInTransaction(tx, { courseId: course.id });
  if (saved?.record.id !== course.activeAccessRecipeId || saved.recipe.engine !== "EXISTING_ADAPTER") return null;
  const adapter = saved.recipe.adapter;
  if (adapter.family !== "CHRONOGOLF" || adapter.profileUrl !== metadata.bookingBaseUrl ||
      adapter.timeZone !== course.timeZone || adapter.clubId !== metadata.clubId ||
      adapter.courses.length !== metadata.courseIds.length ||
      !adapter.courses.every(sheet => metadata.courseIds.includes(sheet.uuid))) return null;
  try { chronogolfRecipeBookingUrl(source, adapter, date); }
  catch { return null; }
  return adapter.profileUrl;
}

export async function queueHistoryRead(tx: Prisma.TransactionClient, course: ReaderSource & {
  name: string; updatedAt: Date;
  monitoringStatus: { revision: number } | null;
}, family: string, date: string, sourceHash: string, interval: number, now: Date) {
  const jobExpiresAt = historyReaderDeadline(now, date, course.timeZone);
  if (!(+jobExpiresAt > +now + HISTORY_LEASE_MS)) return false;
  const url = await readerUrl(tx, course, family, date);
  const key = url && getLocalReaderCourseKey(url);
  if (!url || !key || !key.startsWith(family.toLowerCase() + ":")) return false;
  const required = getRequiredLocalReaderCapability(key, course.name, url);
  const agents = await tx.localReaderAgent.findMany({
    where: { lastSeenAt: { gte: new Date(+now - 3 * minute) } },
    orderBy: { lastSeenAt: "desc" }, take: 20, select: { capabilities: true }
  });
  if (!agents.length) return "busy";
  if (!agents.some(agent => {
    const parsed = localReaderCapabilitiesSchema.safeParse(agent.capabilities);
    return parsed.success && readerSupportsCapability(parsed.data, required.key, required.parserVersion);
  })) return false;
  // Called under the family lease. Never build a backlog on the user's browser.
  // Claims require an idle reader. A heartbeat alone is not idle capacity.
  if (await tx.localReaderJob.findFirst({ where: {
    jobExpiresAt: { gt: now }, OR: [
      { purpose: "COURSE_HISTORY", requiredCapabilityKey: required.key, status: { in: ["PENDING", "LEASED"] } },
      { purpose: { not: "COURSE_HISTORY" }, status: "PENDING" },
      { status: "LEASED", leaseExpiresAt: { gt: now } },
    ]
  }, select: { id: true } })) return "busy";
  await tx.localReaderJob.create({ data: {
    purpose: "COURSE_HISTORY", courseId: course.id, courseKey: key, players: 2, targetDate: date,
    bookingUrl: getLocalReaderJobUrl(key, date, 2, url),
    jobExpiresAt, requiredCapabilityKey: required.key,
    requiredParserVersion: required.parserVersion,
    sourceContext: context.parse({ family, sourceHash, interval, revision: course.monitoringStatus?.revision,
      updatedAt: course.updatedAt.toISOString(), queuedAt: now.toISOString() })
  } });
  return true;
}

async function currentRead(tx: Prisma.TransactionClient, job: LocalReaderJob) {
  const info = context.safeParse(job.sourceContext);
  if (!info.success || job.teeSearchId || job.players !== 2 || job.purpose !== "COURSE_HISTORY" ||
      process.env.COURSE_HISTORY_ENABLED !== "true") return null;
  const { family, sourceHash, queuedAt, updatedAt, revision, interval } = info.data;
  const where = { courseId: job.courseId, playDate: new Date(job.targetDate), providerFamily: family,
    sourceHash, lastAttemptAt: new Date(queuedAt), outcome: "READER_PENDING" };
  const row = await tx.courseAvailabilityDay.findFirst({ where: {
    ...where, course: { ...historyEligible, ...(historyPredecessor(job.sourceContext) ? detachedHistoryOnly : {}),
      monitoringMode: "AUTOMATIC", updatedAt: new Date(updatedAt),
      monitoringStatus: { ...historyEligible.monitoringStatus, revision } }
  }, select: { observations: true, course: { select: { id: true, timeZone: true, detectedBookingUrl: true,
    activeAccessRecipeId: true, bookingMetadata: true } } } });
  const url = row && await readerUrl(tx, row.course, family, job.targetDate);
  const key = url && getLocalReaderCourseKey(url);
  if (!row || !url || !key || key !== job.courseKey || !key.startsWith(family.toLowerCase() + ":") ||
      job.bookingUrl !== getLocalReaderJobUrl(key, job.targetDate, 2, url)) return null;
  return { where, interval, family, row };
}

export async function reserveHistoryReader(tx: Prisma.TransactionClient, job: LocalReaderJob,
  token: string, now: Date, expiresAt: Date) {
  const read = await currentRead(tx, job);
  if (!read || await tx.courseAvailabilityDay.findFirst({
    where: historyCooldown(read.family, job.courseId, now, true), select: { courseId: true }
  })) return false;
  return Boolean(await claimProviderSlot(tx, read.family, true, token, now, expiresAt));
}

// A public advance limit establishes only the earliest day worth checking.
// Do not infer a release hour, modify the course, or count a calendar read.
function historyWindowRelease(job: LocalReaderJob, result: LocalReaderResult, timeZone: string, observedAt: Date) {
  const days = result.historyWindowDaysAhead;
  if (job.purpose !== "COURSE_HISTORY" || job.teeSearchId !== null || !job.courseKey.startsWith("chronogolf:") ||
      result.readerVersion !== "chronogolf-history-window-v1" || result.status !== "READER_ERROR" || result.slots.length ||
      result.jobId !== job.id || result.courseKey !== job.courseKey || result.pageUrl !== job.bookingUrl ||
      result.evidenceAnchor !== "SERVER_CLAIM" || !job.claimedAt || +job.claimedAt !== +observedAt ||
      result.observedAt !== observedAt.toISOString() || !isValidTimeZone(timeZone) ||
      days === undefined || !Number.isInteger(days) || days < 0 || days > 30) return null;
  const window = getBookingWindowForTargetDate(job.targetDate, { timeZone, bookingWindowDaysAhead: days });
  return window && window.opensAt > observedAt ? window.opensAt : null;
}

// Only called after the signed device result, URL, date, player count, lease
// and timing have all been validated. The browser's displayed group size and
// mixed rates are insufficient for foursome or green fee claims.
export async function finishHistoryReader(tx: Prisma.TransactionClient, job: LocalReaderJob,
  result: LocalReaderResult, observedAt: Date) {
  const read = await currentRead(tx, job);
  if (!read) return;
  const { where, interval, row } = read;
  const windowReceipt = result.historyWindowDaysAhead !== undefined || result.readerVersion === "chronogolf-history-window-v1";
  if (windowReceipt && read.family === "CHRONOGOLF") {
    const release = historyWindowRelease(job, result, row.course.timeZone, observedAt);
    if (release) {
      await tx.courseAvailabilityDay.updateMany({ where, data: {
        lastAttemptAt: observedAt, outcome: "NOT_OPEN", nextCheckAt: release, cooldownUntil: null,
      } });
      return;
    }
  }
  const status = windowReceipt ? "READER_ERROR" : result.status;
  const success = status === "AVAILABLE" || status === "NO_AVAILABILITY";
  const cooldownUntil = status === "ACCESS_CHALLENGE" ? new Date(+observedAt + 60 * minute) : null;
  const nextCheckAt = cooldownUntil ?? new Date(+observedAt + (success ? interval : 60) * minute);
  await tx.courseAvailabilityDay.updateMany({ where, data: {
    lastAttemptAt: observedAt, nextCheckAt, cooldownUntil,
    outcome: success ? "CHECKED" : status,
    failures: success ? 0 : status === "BOOKING_PAUSED" ? undefined : { increment: 1 },
    ...(success ? {
      successfulReads: { increment: 1 },
      observations: updateOpenings(observations.parse(row.observations), result.slots.map(slot => ({
        courseId: job.courseId, sourceId: slot.startsAtLocal, bookingUrl: result.pageUrl,
        startsAt: slot.startsAtLocal.slice(0, 16), availableSpots: slot.availableSpots
      })), { courseId: job.courseId, family: "RENDERED", date: job.targetDate,
        timeZone: row.course.timeZone, now: observedAt })
    } : {})
  } });
}
