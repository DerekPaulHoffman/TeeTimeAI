import type { LocalReaderJob, Prisma } from "@prisma/client";
import { z } from "zod";
import { localReaderResultSchema } from "../local-reader/contracts";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "../local-reader/course-key";
import { buildLocalReaderSlots } from "../local-reader/reader-slots";
import { parseCourseLocalDateTime } from "../tee-times/matching";
import { isValidTimeZone } from "../timezones";
import { independentOutdoorChecks, outdoorProofFields } from "./outdoor-monitoring-proof";
import { outdoorVerificationWhere } from "./outdoor-verification-owner";

function reading(job: LocalReaderJob, bookingUrl: string, players: number) {
  const key = getLocalReaderCourseKey(bookingUrl);
  if (!key?.startsWith("tenfore:") || bookingUrl !== getLocalReaderJobUrl(key, "") ||
      !job.courseId || !job.id || job.courseKey !== key || job.sourceContext !== null ||
      !z.iso.date().safeParse(job.targetDate).success ||
      job.bookingUrl !== getLocalReaderJobUrl(key, job.targetDate) ||
      !Number.isInteger(players) || players < 1 || players > 4 || job.players !== players ||
      !((job.purpose === "COURSE_VERIFICATION" && job.teeSearchId === null && job.scheduleVersion === null) ||
        (job.purpose === "ALERT_CHECK" && job.teeSearchId && job.scheduleVersion !== null)) ||
      job.status !== "COMPLETED" || !job.deviceId || job.leaseToken !== null || job.leaseExpiresAt !== null ||
      job.requiredCapabilityKey !== "TENFORE_RENDERED" || job.requiredParserVersion !== 2 ||
      job.readerVersion !== "tenfore-rendered-v5" || !job.claimedAt || !job.completedAt || !job.resultExpiresAt ||
      !(job.createdAt <= job.claimedAt && job.claimedAt <= job.completedAt &&
        job.completedAt < job.jobExpiresAt && job.completedAt <= job.resultExpiresAt &&
        +job.completedAt <= Date.now())) return null;

  const parsed = localReaderResultSchema.safeParse(job.result);
  if (!parsed.success) return null;
  const result = parsed.data;
  if (result.status !== "AVAILABLE" || result.evidenceAnchor !== "SERVER_CLAIM" ||
      result.observedAt !== job.claimedAt.toISOString() || result.jobId !== job.id ||
      result.courseKey !== key || result.readerVersion !== job.readerVersion || result.pageUrl !== job.bookingUrl ||
      !result.slots.length || !result.slots.every(slot =>
        slot.startsAtLocal.slice(0, 10) === job.targetDate &&
        /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/u.test(slot.startsAtLocal.slice(11)) &&
        slot.minimumPlayers <= players && players <= slot.availableSpots)) return null;
  return result;
}

export function validTenForeReading(job: LocalReaderJob, bookingUrl: string, players: number): boolean {
  return reading(job, bookingUrl, players) !== null;
}

// Called inside the monitoring write, before the current probe can exist.
// Require a completed earlier run and two different signed jobs. The final
// responder receipt still requires both completed runs and persisted probes.
export async function confirmsReopenedCalendar(
  db:Pick<Prisma.TransactionClient,"courseProbe"|"localReaderJob">,last:Date|null,
  input:{courseId:string;searchId:string;createdAt:Date;run:string;sha:string|null;url:string;day:string;
    jobId:string;at:Date;outcome:string},
) {
  if(!last || last<input.createdAt || last>=input.at || input.outcome!=="MATCH_FOUND" ||
      !input.sha || !/^[a-f0-9]{40}$/u.test(input.sha))return false;
  const prior=await db.courseProbe.findFirst({
    where:{courseId:input.courseId,teeSearch:{mode:"OUTDOOR"},observedAt:{gte:input.createdAt}},
    orderBy:[{observedAt:"desc"},{id:"desc"}],
    select:{...outdoorProofFields,observedAt:true,offeringId:true,outcome:true,runtimeVersion:true},
  });
  if(!prior || !prior.automationRunId || prior.automationRunId===input.run || prior.teeSearchId!==input.searchId ||
      (prior.offeringId!==null && prior.offeringId!=="outdoor-"+input.courseId) ||
      prior.outcome!=="MATCH_FOUND" || prior.runtimeVersion!==input.sha || prior.automationRun?.status!=="COMPLETED" ||
      prior.automationRun.runtimeVersion!==input.sha || prior.observedAt>=input.at)return false;
  const proof=browserProof.safeParse(prior.rawSummary);
  if(!proof.success || proof.data.providerObservedAt!==last.toISOString() ||
      proof.data.publicAvailability.confirmedAt!==last.toISOString() ||
      proof.data.publicAvailability.date!==input.day)return false;
  const jobs=await db.localReaderJob.findMany({
    where:{courseId:input.courseId,createdAt:{gte:input.createdAt},purpose:{in:["ALERT_CHECK","COURSE_VERIFICATION"]}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],take:2,
  });
  return jobs.length===2 && jobs[0].id===input.jobId && jobs[1].id!==input.jobId &&
    jobs[0].claimedAt?.getTime()===+input.at && jobs[1].claimedAt?.getTime()===+last &&
    !!jobs[1].completedAt && jobs[1].completedAt<=prior.observedAt &&
    jobs.every(j=>j.courseId===input.courseId && j.purpose==="ALERT_CHECK" && j.teeSearchId===input.searchId &&
      j.targetDate===input.day && validTenForeReading(j,input.url,2));
}

const browserProof = z.object({
  providerExecution: z.literal("LOCAL_BROWSER_READER"),
  providerObservedAt: z.iso.datetime(),
  publicAvailability: z.object({
    date: z.iso.date(),
    confirmedAt:z.iso.datetime(),
    times: z.array(z.object({
      startsAt: z.iso.datetime(), bookingUrl: z.string(), availableSpots: z.number(),
      holes: z.number(), priceCents: z.number().nullable(),
    })).min(1),
  }),
});

export async function tenForeOutdoorPair(
  db: Pick<Prisma.TransactionClient, "teeSearch" | "courseProbe" | "localReaderJob">,
  courseId: string, offeringId: string, bookingUrl: string, searchId: string, sha: string, after: Date,
): Promise<boolean> {
  if (!courseId || !offeringId || !searchId || !/^[a-f0-9]{40}$/u.test(sha) ||
      !Number.isFinite(+after)) return false;
  // Outdoor probes may have no offeringId. Bind those through the exact
  // preference on the new no-send search, never through the sibling bays.
  const search = await db.teeSearch.findFirst({
    where: {
      ...outdoorVerificationWhere, id: searchId, createdAt: { gte: after },
      emailDeliveries: { none: {} },
      preferences: { some: {
        courseId, offeringId,
        course: { detectedBookingUrl: bookingUrl, providerFamilyKey: "TENFORE" },
        offering: { courseId, kind: "OUTDOOR", active: true, publicAccessStatus: "PUBLIC",
          bookingUrl, providerFamilyKey: "TENFORE" },
      } },
    },
    select: { createdAt: true, date: true, players: true,
      preferences: { where: { courseId }, select: { course: { select: { timeZone: true } } } } },
  });
  const zone = search?.preferences[0]?.course.timeZone;
  if (!search || !isValidTimeZone(zone)) return false;
  // Limit before evaluating success, even for jobs which produced no probe.
  // A newer pause, unfinished check or another search invalidates the pair.
  const probes = await db.courseProbe.findMany({
    where: { courseId, teeSearch: { mode: "OUTDOOR" }, observedAt: { gte: search.createdAt } },
    orderBy: [{ observedAt: "desc" }, { id: "desc" }], take: 2,
    select: { ...outdoorProofFields, courseId: true, offeringId: true, observedAt: true,
      message: true, runtimeVersion: true, outcome: true },
  });
  if (probes.length !== 2 || !independentOutdoorChecks(probes[1], probes[0])) return false;
  const jobs = await db.localReaderJob.findMany({
    where: { courseId, createdAt: { gte: search.createdAt }, purpose: { in: ["COURSE_VERIFICATION", "ALERT_CHECK"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 2,
  });
  if (jobs.length !== 2 || jobs[0].id === jobs[1].id || !jobs[0].claimedAt ||
      jobs[0].claimedAt <= probes[1].observedAt) return false;
  return probes.every((p, index) => {
    const job = jobs[index];
    if (p.courseId !== courseId || p.teeSearchId !== searchId || p.runtimeVersion !== sha ||
        (p.offeringId !== null && p.offeringId !== offeringId) || p.outcome !== "MATCH_FOUND" ||
        job.courseId !== courseId || job.teeSearchId !== searchId || job.purpose !== "ALERT_CHECK" ||
        job.targetDate !== search.date.toISOString().slice(0, 10) || job.createdAt < search.createdAt ||
        !job.completedAt || job.completedAt > p.observedAt || +p.observedAt > Date.now()) return false;
    const result = reading(job, bookingUrl, search.players);
    const proof = browserProof.safeParse(p.rawSummary);
    if (!result || !proof.success || proof.data.providerObservedAt !== result.observedAt ||
        proof.data.publicAvailability.date !== job.targetDate) return false;
    const slots = buildLocalReaderSlots(courseId, result);
    const times = proof.data.publicAvailability.times;
    return times.length === slots.length && times.some(t => Date.parse(t.startsAt) > +p.observedAt) &&
      times.every((time, i) => {
        const slot = slots[i];
        return time.startsAt === parseCourseLocalDateTime(slot.startsAt, zone).toISOString() &&
          time.bookingUrl === slot.bookingUrl && time.availableSpots === slot.availableSpots &&
          time.holes === slot.holes && time.priceCents === (slot.priceCents ?? null);
      });
  });
}
