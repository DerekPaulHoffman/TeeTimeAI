import type { LocalReaderJob, Prisma } from "@prisma/client";
import { z } from "zod";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { getRequiredLocalReaderCapability, localReaderCapabilitiesSchema, readerSupportsCapability } from "@/lib/local-reader/capabilities";
import type { LocalReaderResult } from "@/lib/local-reader/contracts";
import { minute, observations, updateOpenings } from "@/lib/course-profiles/sampling";
import { claimProviderSlot } from "./provider-request-lease";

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

export async function queueHistoryRead(tx: Prisma.TransactionClient, course: {
  id: string; name: string; detectedBookingUrl: string | null; updatedAt: Date;
  monitoringStatus: { revision: number } | null;
}, family: string, date: string, sourceHash: string, interval: number, now: Date) {
  const url = course.detectedBookingUrl;
  const key = url && getLocalReaderCourseKey(url);
  if (!url || !key || !key.startsWith(family.toLowerCase() + ":")) return false;
  const required = getRequiredLocalReaderCapability(key, course.name, url);
  const agent = await tx.localReaderAgent.findFirst({
    where: { lastSeenAt: { gte: new Date(+now - 3 * minute) } },
    orderBy: { lastSeenAt: "desc" }, select: { capabilities: true }
  });
  const parsed = localReaderCapabilitiesSchema.safeParse(agent?.capabilities);
  if (!parsed.success || !readerSupportsCapability(parsed.data, required.key, required.parserVersion)) return false;
  // Called under the family lease. Never build a backlog on the user's browser.
  if (await tx.localReaderJob.findFirst({ where: {
    purpose: "COURSE_HISTORY", requiredCapabilityKey: required.key,
    status: { in: ["PENDING", "LEASED"] }, jobExpiresAt: { gt: now }
  }, select: { id: true } })) return false;
  await tx.localReaderJob.create({ data: {
    purpose: "COURSE_HISTORY", courseId: course.id, courseKey: key, players: 2, targetDate: date,
    bookingUrl: getLocalReaderJobUrl(key, date, 2, url),
    jobExpiresAt: new Date(+now + 5 * minute), requiredCapabilityKey: required.key,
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
    ...where, course: { ...historyEligible, monitoringMode: "AUTOMATIC", updatedAt: new Date(updatedAt),
      monitoringStatus: { ...historyEligible.monitoringStatus, revision } }
  }, select: { observations: true, course: { select: { timeZone: true, detectedBookingUrl: true } } } });
  const url = row?.course.detectedBookingUrl;
  const key = url && getLocalReaderCourseKey(url);
  if (!row || !url || !key || key !== job.courseKey || !key.startsWith(family.toLowerCase() + ":") ||
      job.bookingUrl !== getLocalReaderJobUrl(key, job.targetDate, 2, url)) return null;
  return { where, interval, family, row };
}

export async function reserveHistoryReader(tx: Prisma.TransactionClient, job: LocalReaderJob,
  token: string, now: Date, expiresAt: Date) {
  const read = await currentRead(tx, job);
  if (!read || await tx.courseAvailabilityDay.findFirst({
    where: { providerFamily: read.family, cooldownUntil: { gt: now } }, select: { courseId: true }
  })) return false;
  return Boolean(await claimProviderSlot(tx, read.family, true, token, now, expiresAt));
}

// Only called after the signed device result, URL, date, player count, lease
// and timing have all been validated. The browser's displayed group size and
// mixed rates are insufficient for foursome or green fee claims.
export async function finishHistoryReader(tx: Prisma.TransactionClient, job: LocalReaderJob,
  result: LocalReaderResult, observedAt: Date) {
  const read = await currentRead(tx, job);
  if (!read) return;
  const { where, interval, row } = read;
  const success = result.status === "AVAILABLE" || result.status === "NO_AVAILABILITY";
  const cooldownUntil = result.status === "ACCESS_CHALLENGE" ? new Date(+observedAt + 60 * minute) : null;
  const nextCheckAt = cooldownUntil ?? new Date(+observedAt + (success ? interval : 60) * minute);
  await tx.courseAvailabilityDay.updateMany({ where, data: {
    lastAttemptAt: observedAt, nextCheckAt, cooldownUntil,
    outcome: success ? "CHECKED" : result.status,
    failures: success ? 0 : { increment: 1 },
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
