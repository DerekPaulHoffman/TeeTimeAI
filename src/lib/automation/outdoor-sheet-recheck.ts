import { Prisma } from "@prisma/client";
import { independentOutdoorChecks, outdoorProofFields } from "@/lib/automation/outdoor-monitoring-proof";
import { verifiedSheetIdentity } from "@/lib/automation/outdoor-recovery";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { getLocalReaderCourseKey, publicSheets } from "@/lib/local-reader/course-key";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";

type Database = Pick<Prisma.TransactionClient, "course" | "localReaderJob">;
const reading = {
  id: true, courseId: true, courseKey: true, targetDate: true, players: true, bookingUrl: true,
  teeSearchId: true, deviceId: true, claimedAt: true, completedAt: true, jobExpiresAt: true, result: true,
} satisfies Prisma.LocalReaderJobSelect;
type Reading = Prisma.LocalReaderJobGetPayload<{select: typeof reading}>;
const sheets = [publicSheets.meadows, publicSheets.trailhead, publicSheets.papillion];

const checkFields = {
  id: true, createdAt: true, completedAt: true, verificationKey: true, bookingUrl: true,
  targetDate: true, courseKey: true, status: true, result: true,
} satisfies Prisma.LocalReaderJobSelect;
type Check = Prisma.LocalReaderJobGetPayload<{select: typeof checkFields}>;

// Other tools can issue checks with a different key for the same course.
// Normally the first row matches. Page past unrelated jobs only when needed.
async function latestCheck(db: Database, courseId: string, url: string,
    latest: Check | undefined, where: Prisma.LocalReaderJobWhereInput) {
  const key = getLocalReaderCourseKey(url);
  const matches = (row: Check) => row.bookingUrl === url && row.courseKey === key &&
    row.verificationKey === createLocalReaderCourseVerificationKey(courseId, row.targetDate, 2);
  if (!latest || matches(latest)) return latest;
  if (!key) return "unknown";
  let cursor = latest.id;
  for (let i = 0; i < 8; i++) {
    const page = await db.localReaderJob.findMany({
      where: {...where, courseId, bookingUrl: url, courseKey: key},
      cursor: {id: cursor}, skip: 1, orderBy: [{createdAt: "desc"}, {id: "desc"}], take: 8, select: checkFields,
    });
    const check = page.find(matches);
    if (check || page.length < 8) return check;
    cursor = page[page.length - 1].id;
  }
  // A noisy history on one course must not abort the entire rotation.
  return "unknown";
}

// The scheduled opening check has no verification request. Its job can be
// reset in place for another attempt on the same day, retaining stale JSON.
// Use the latest attempt's creation time even while pending. Only two later
// independent monitoring reads can confirm that the calendar still works.
export async function sheetRechecks(db: Database, ids: string[], now: Date) {
  const pending = new Set<string>();
  const failures = new Set<string>();
  const openings = new Set<string>();
  const openingSearches = new Map<string,string>();
  const evidence = {pending, failures, openings, openingSearches};
  if (!ids.length) return evidence;
  if (ids.length > 1024) throw Error("READ_FAILED");
  const where = {
    purpose: "COURSE_VERIFICATION", teeSearchId: null, sourceContext: {equals: Prisma.DbNull},
    players: 2, createdAt: {lte: now}, requiredCapabilityKey: "PUBLIC_SHEET_RENDERED",
    verificationKey: {not: null},
    OR: sheets.map(({url}) => ({bookingUrl: url, courseKey: getLocalReaderCourseKey(url)!})),
  } satisfies Prisma.LocalReaderJobWhereInput;
  const courses = await db.course.findMany({
    where: { id: { in: ids }, isPublic: true, monitoringMode: "LOCAL_READER_ONLY", providerFamilyKey: "PUBLIC_SHEET",
      bookingAccessMode: "PUBLIC_SIGNED_OUT", activeAccessRecipeId: null,
      OR: sheets.map(sheet => ({ name: sheet.name, detectedBookingUrl: sheet.url })),
      supportIncident: { status: "RESOLVED", resolution: "MONITORING_RESTORED", resolvedAt: {lte: now},
        activeBatchId: null, activeRealSearchCount: 0, decisionAt: null, decisionActorId:null },
    },
    take: ids.length,
    select: { id: true, name: true, detectedBookingUrl: true, supportIncident: {select: {resolvedAt: true}},
      localReaderJobs: {
        where,
        orderBy: [{createdAt: "desc"}, {id: "desc"}], take: 1,
        select: checkFields,
      },
      probes: {
        where: {observedAt: {lte: now}, teeSearch: {mode: "OUTDOOR"}},
        orderBy: [{observedAt: "desc"}, {id: "desc"}], take: 2,
        select: {...outdoorProofFields, observedAt: true, courseId: true, runtimeVersion: true, message: true, outcome: true},
      },
    },
  });
  const candidates = [];
  for (const c of courses) {
    const resolved = c.supportIncident?.resolvedAt, url = c.detectedBookingUrl;
    if (!resolved || !url) continue;
    const check = await latestCheck(db, c.id, url, c.localReaderJobs[0], where);
    if (!check) continue;
    if (check === "unknown") {
      pending.add(c.id);
      continue;
    }
    // The initial successful check predates resolution. It sets the floor
    // for proving openings, but it cannot invalidate its own restoration.
    if (check.createdAt > resolved || (check.completedAt && check.completedAt > resolved)) {
      pending.add(c.id);
      const result = check.result as {status?: string} | null;
      if (check.status === "EXPIRED" || check.status === "FAILED" ||
          (check.status === "COMPLETED" && !["AVAILABLE","NO_AVAILABILITY"].includes(result?.status ?? "")))
        failures.add(c.id);
    }
    const [second, first] = c.probes;
    if (!first || !second || !check.completedAt || check.completedAt < check.createdAt ||
        check.status === "PENDING" || check.status === "LEASED" || check.completedAt >= first.observedAt ||
        !independentOutdoorChecks(first, second)) continue;
    candidates.push({course: c, url, after: check.completedAt, key: check.courseKey, first, second});
  }
  if (!candidates.length) return evidence;
  const jobs = await db.localReaderJob.findMany({
    where: {purpose: "ALERT_CHECK", status: "COMPLETED", deviceId: {not: null}, completedAt: {lte: now},
      claimedAt: {gte: new Date(+now - 30*86400000)},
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
      return result.success && (probe.outcome !== "MATCH_FOUND" || result.data.status === "AVAILABLE") &&
        result.data.jobId === job.id && result.data.courseKey === key &&
        result.data.evidenceAnchor === "SERVER_CLAIM" && result.data.observedAt === summary.providerObservedAt &&
        result.data.slots.every(slot => slot.startsAtLocal.startsWith(job.targetDate + "T") &&
          slot.minimumPlayers <= job.players && slot.availableSpots >= job.players) &&
        verifiedSheetIdentity({family: "PUBLIC_SHEET", name: course.name, detectedBookingUrl: url}, url, result.data);
    };
    const a = jobs.find(job => match(job, first)), b = jobs.find(job => match(job, second));
    if (a && b && a.id !== b.id && a.targetDate === b.targetDate && a.players === b.players &&
        a.completedAt && b.claimedAt && a.completedAt <= b.claimedAt) {
      pending.delete(course.id);
      failures.delete(course.id);
      if (first.outcome === "MATCH_FOUND" && second.outcome === "MATCH_FOUND") {
        openings.add(course.id);
        openingSearches.set(course.id,first.teeSearchId);
      }
    }
  }
  return evidence;
}
