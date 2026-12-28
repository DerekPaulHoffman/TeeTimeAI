import { Prisma } from "@prisma/client";
import { independentOutdoorChecks, outdoorProofFields } from "@/lib/automation/outdoor-monitoring-proof";
import { verifiedSheetIdentity } from "@/lib/automation/outdoor-recovery";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { getLocalReaderCourseKey, publicSheets } from "@/lib/local-reader/course-key";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import {
  loadOperatorReaderReconfirmation, outdoorReaderReconfirmationCampaignStart, type ReconfirmationDatabase,
} from "./reader-reconfirmation";

type Database = ReconfirmationDatabase & Pick<Prisma.TransactionClient, "course">;
const reading = {
  id: true, courseId: true, courseKey: true, targetDate: true, players: true, bookingUrl: true,
  teeSearchId: true, deviceId: true, claimedAt: true, completedAt: true, jobExpiresAt: true, result: true,
} satisfies Prisma.LocalReaderJobSelect;
type Reading = Prisma.LocalReaderJobGetPayload<{select: typeof reading}>;
const sheets = [publicSheets.meadows, publicSheets.trailhead, publicSheets.papillion];

// The scheduled opening check has no verification request. Its job can be
// reset in place for another attempt on the same day, retaining stale JSON.
// Use the latest attempt's creation time even while pending. Only two later
// independent monitoring reads can confirm that the calendar still works.
async function pendingSheets(db: Database, ids: string[], now: Date) {
  const pending = new Set<string>();
  if (!ids.length) return pending;
  if (ids.length > 1024) throw Error("READ_FAILED");
  const since = new Date(outdoorReaderReconfirmationCampaignStart);
  const courses = await db.course.findMany({
    where: { id: { in: ids }, isPublic: true, monitoringMode: "LOCAL_READER_ONLY", providerFamilyKey: "PUBLIC_SHEET",
      bookingAccessMode: "PUBLIC_SIGNED_OUT", activeAccessRecipeId: null,
      OR: sheets.map(sheet => ({ name: sheet.name, detectedBookingUrl: sheet.url })),
      supportIncident: { status: "RESOLVED", resolution: "MONITORING_RESTORED", resolvedAt: {gte: since, lte: now},
        activeBatchId: null, activeRealSearchCount: 0, decisionAt: null },
    },
    take: ids.length,
    select: { id: true, name: true, detectedBookingUrl: true, supportIncident: {select: {resolvedAt: true}},
      localReaderJobs: {
        where: { purpose: "COURSE_VERIFICATION", teeSearchId: null, sourceContext: {equals: Prisma.DbNull},
          players: 2, createdAt: {gte: since, lte: now}, requiredCapabilityKey: "PUBLIC_SHEET_RENDERED" },
        orderBy: [{createdAt: "desc"}, {id: "desc"}], take: 1,
        select: {createdAt: true, completedAt: true, verificationKey: true, bookingUrl: true, targetDate: true, courseKey: true},
      },
      probes: {
        where: {observedAt: {gte: since, lte: now}, teeSearch: {mode: "OUTDOOR"}},
        orderBy: [{observedAt: "desc"}, {id: "desc"}], take: 2,
        select: {...outdoorProofFields, observedAt: true, courseId: true, runtimeVersion: true, message: true, outcome: true},
      },
    },
  });
  const candidates = courses.flatMap(c => {
    const check = c.localReaderJobs[0], resolved = c.supportIncident?.resolvedAt;
    const url = c.detectedBookingUrl;
    if (!check || !resolved || !url || check.createdAt <= resolved || check.bookingUrl !== url ||
        check.courseKey !== getLocalReaderCourseKey(url) ||
        check.verificationKey !== createLocalReaderCourseVerificationKey(c.id, check.targetDate, 2)) return [];
    pending.add(c.id);
    const [second, first] = c.probes;
    if (!first || !second || !check.completedAt || check.completedAt >= first.observedAt ||
        !independentOutdoorChecks(first, second)) return [];
    return [{course: c, url, after: check.completedAt, key: check.courseKey, first, second}];
  });
  if (!candidates.length) return pending;
  const jobs = await db.localReaderJob.findMany({
    where: {purpose: "ALERT_CHECK", status: "COMPLETED", deviceId: {not: null}, completedAt: {lte: now},
      OR: candidates.map(({course, key, url, after, first, second}) => ({courseId: course.id, courseKey: key,
        bookingUrl: url, teeSearchId: first.teeSearchId, claimedAt: {gt: after, in: [first,second].map(probe =>
          new Date((probe.rawSummary as {providerObservedAt: string}).providerObservedAt))}}))},
    orderBy: [{completedAt: "desc"}, {id: "desc"}], select: reading, take: 4 * candidates.length,
  });
  for (const {course, key, url, after, first, second} of candidates) {
    const match = (job: Reading, probe: typeof first) => {
      const summary = probe.rawSummary as {providerExecution?: string; providerObservedAt?: string; publicAvailability?: {date?: string}};
      if (!job.deviceId || job.courseId !== course.id || job.teeSearchId !== probe.teeSearchId ||
          job.courseKey !== key || job.bookingUrl !== url || !job.claimedAt || !job.completedAt ||
          job.claimedAt <= after || job.claimedAt > job.completedAt || job.completedAt > job.jobExpiresAt ||
          job.completedAt > probe.observedAt || summary.providerExecution !== "LOCAL_BROWSER_READER" ||
          summary.providerObservedAt !== job.claimedAt.toISOString() || summary.publicAvailability?.date !== job.targetDate) return false;
      const result = localReaderResultSchema.safeParse(job.result);
      return result.success && result.data.jobId === job.id && result.data.courseKey === key &&
        result.data.evidenceAnchor === "SERVER_CLAIM" && result.data.observedAt === summary.providerObservedAt &&
        verifiedSheetIdentity({family: "PUBLIC_SHEET", name: course.name, detectedBookingUrl: url}, url, result.data);
    };
    const a = jobs.find(job => match(job, first)), b = jobs.find(job => match(job, second));
    if (a && b && a.id !== b.id && a.targetDate === b.targetDate && a.players === b.players &&
        a.completedAt && b.claimedAt && a.completedAt <= b.claimedAt) pending.delete(course.id);
  }
  return pending;
}

export async function currentReaderRechecks(db: Database, ids: string[], sheetIds: string[], now: Date) {
  const restored = new Set(ids);
  const [requests, scheduled] = await Promise.all([
    loadOperatorReaderReconfirmation(db, ids, now),
    pendingSheets(db, sheetIds.filter(id => restored.has(id)), now),
  ]);
  return new Set([...requests, ...scheduled]);
}
