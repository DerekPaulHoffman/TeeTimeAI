import type { LocalReaderJob, Prisma } from "@prisma/client";
import { z } from "zod";
import { localReaderResultSchema } from "../local-reader/contracts";
import { getLocalReaderJobUrl, publicSheets } from "../local-reader/course-key";
import { buildLocalReaderSlots } from "../local-reader/reader-slots";
import { parseCourseLocalDateTime } from "../tee-times/matching";
import { independentOutdoorChecks, type OutdoorProofProbe } from "./outdoor-monitoring-proof";
import { verifiedSheetIdentity } from "./outdoor-recovery";

type Search = {
  courseId: string; name: string; url: string; searchId: string;
  createdAt: Date; day: string; now: Date;
};

const browserRead = z.object({
  providerExecution: z.literal("LOCAL_BROWSER_READER"),
  providerObservedAt: z.iso.datetime(),
  publicAvailability: z.object({
    date: z.iso.date(),
    times: z.array(z.object({
      startsAt: z.iso.datetime(), bookingUrl: z.string(), availableSpots: z.number(),
      holes: z.literal(9), priceCents: z.null(),
    })).min(1).max(200),
  }),
});

function matches(job: LocalReaderJob, input: Search, probe: OutdoorProofProbe) {
  // The monitoring transaction marks a signed alert read consumed by setting
  // resultExpiresAt to completedAt. A later expiry still means unconsumed.
  if (!job.id || job.courseId !== input.courseId || job.teeSearchId !== input.searchId ||
      job.purpose !== "ALERT_CHECK" || job.verificationKey !== null || job.sourceContext !== null ||
      job.scheduleVersion === null || job.scheduleVersion < 0 || job.courseKey !== "lakeside" ||
      job.targetDate !== input.day || job.players !== 2 || job.status !== "COMPLETED" ||
      job.bookingUrl !== getLocalReaderJobUrl("lakeside", input.day, 2) ||
      job.requiredCapabilityKey !== "PUBLIC_SHEET_RENDERED" || job.requiredParserVersion !== 1 ||
      (job.readerVersion !== "public-sheet-v5" && job.readerVersion !== "public-sheet-v8" && job.readerVersion !== "public-sheet-v9") ||
      !job.deviceId || job.leaseToken !== null ||
      job.leaseExpiresAt !== null || !job.claimedAt || !job.completedAt || !job.resultExpiresAt ||
      !(input.createdAt <= job.createdAt && job.createdAt <= job.claimedAt &&
        job.claimedAt <= job.completedAt && job.completedAt < job.jobExpiresAt &&
        +job.completedAt === +job.resultExpiresAt && job.completedAt <= probe.observedAt)) return false;

  const result = localReaderResultSchema.safeParse(job.result).data;
  const read = browserRead.safeParse(probe.rawSummary).data;
  if (!result || !read || result.readerVersion !== job.readerVersion || read.publicAvailability.date !== input.day ||
      result.jobId !== job.id || result.courseKey !== job.courseKey || result.evidenceAnchor !== "SERVER_CLAIM" ||
      result.observedAt !== job.claimedAt.toISOString() || read.providerObservedAt !== result.observedAt ||
      !verifiedSheetIdentity({family: "PUBLIC_SHEET", name: input.name, detectedBookingUrl: input.url}, job.bookingUrl, result) ||
      result.slots.some(s => !s.startsAtLocal.startsWith(input.day + "T") ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d:00$/.test(s.startsAtLocal.slice(11)) ||
        s.holes.length !== 1 || s.holes[0] !== 9 || s.minimumPlayers > 2 || s.availableSpots < 2 ||
        s.priceCents !== null || s.cartIncluded)) return false;

  // The reviewed GolfNow facility is in Fayetteville, Arkansas. Rebuild the
  // same dated slots the production probe records, including daylight time.
  const slots = buildLocalReaderSlots(input.courseId, result);
  const times = read.publicAvailability.times;
  return times.length === slots.length && new Set(slots.map(s => s.startsAt)).size === slots.length &&
    times.some(t => Date.parse(t.startsAt) > +probe.observedAt) &&
    times.every((t, i) => t.bookingUrl === slots[i].bookingUrl && t.availableSpots === slots[i].availableSpots &&
      t.startsAt === parseCourseLocalDateTime(slots[i].startsAt, "America/Chicago").toISOString());
}

export async function lakesideOutdoorPair(
  db: Pick<Prisma.TransactionClient, "localReaderJob">, input: Search,
  pair: readonly [OutdoorProofProbe, OutdoorProofProbe],
): Promise<boolean> {
  if (input.name !== publicSheets.lakeside.name || input.url !== publicSheets.lakeside.url ||
      !input.courseId || !input.searchId || !z.iso.date().safeParse(input.day).success ||
      !(input.createdAt < input.now) || !independentOutdoorChecks(pair[0], pair[1]) ||
      pair.some(p => p.outcome !== "MATCH_FOUND" || p.courseId !== input.courseId ||
        p.teeSearchId !== input.searchId || p.observedAt > input.now)) return false;

  // Select before filtering. A newer check for a different search, a failed
  // job, or an ambiguous tie at the boundary supersedes the previous pair.
  const [latest, older, third] = await db.localReaderJob.findMany({
    where: { courseId: input.courseId, createdAt: { gte: input.createdAt } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 3,
  });
  return !!older && (!third || third.createdAt < older.createdAt) &&
    older.id !== latest.id && older.scheduleVersion !== latest.scheduleVersion && older.readerVersion === latest.readerVersion &&
    latest.createdAt >= pair[0].observedAt && !!latest.claimedAt && latest.claimedAt > pair[0].observedAt &&
    matches(older, input, pair[0]) && matches(latest, input, pair[1]);
}
