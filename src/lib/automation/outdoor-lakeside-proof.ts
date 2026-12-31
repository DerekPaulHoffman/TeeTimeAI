import type { LocalReaderJob, Prisma } from "@prisma/client";
import { z } from "zod";
import { localReaderResultSchema } from "../local-reader/contracts";
import { getLocalReaderJobUrl, publicSheets } from "../local-reader/course-key";
import { buildLocalReaderSlots } from "../local-reader/reader-slots";
import { parseCourseLocalDateTime } from "../tee-times/matching";
import { independentOutdoorChecks, type OutdoorProofProbe } from "./outdoor-monitoring-proof";
import { outdoorFinding, verifiedSheetIdentity } from "./outdoor-recovery";
import { getBookingWindowForTargetDate } from "../courses/booking-window";
import { addIsoDateDays, getCourseLocalDate } from "../courses/inventory-horizon";
import { createLocalReaderCourseVerificationKey } from "../local-reader/course-verification-key";

type Opening = {id:string;name:string;family:string;url:string;incidentStatus:string;incidentId:string;cycle:number;revision:number};
type Alternate = {day:string;priorKey:string;priorId:string;observedAt:string};

// The first dated page is a scheduling hint only. Zero rendered rows cannot
// prove availability or a closed day. Let one detached, scheduled repair try
// the following date. The booking window and both observations are checked
// again inside the test transaction. No existing search is retargeted.
export async function alternateOpeningDay(db:Pick<Prisma.TransactionClient,"course">,c:Opening,at:Date,
  confirming?:{id:string;since:Date;plan:Alternate}):Promise<Alternate|"defer"|null> {
  if(c.family!=="GOLFNOW" || c.url!==publicSheets.lakeside.url || c.name!==publicSheets.lakeside.name ||
      c.incidentStatus!=="NEEDS_HUMAN")return null;
  const course=await db.course.findUnique({where:{id:c.id},select:{
    name:true,detectedBookingUrl:true,timeZone:true,updatedAt:true,bookingWindowDaysAhead:true,bookingReleaseTimeLocal:true,
    offerings:{where:{active:true},select:{kind:true,bookingWindowDaysAhead:true,bookingReleaseTimeLocal:true}},
    supportIncident:{select:{id:true,revision:true,cycle:true,status:true,updatedAt:true,activeBatchId:true,
      activeRealSearchCount:true,latestMessage:true,nextAction:true,lastSeenAt:true}},
    monitoringStatus:{select:{stateChangedAt:true,lastFailureAt:true}},
    localReaderJobs:{orderBy:[{createdAt:"desc"},{id:"desc"}],take:2},
  }});
  const i=course?.supportIncident;
  if(!course || !i || i.activeBatchId || i.activeRealSearchCount || i.status!==c.incidentStatus ||
      i.id!==c.incidentId || i.revision!==c.revision || i.cycle!==c.cycle || course.name!==c.name ||
      course.detectedBookingUrl!==c.url || course.timeZone!=="America/Chicago" ||
      course.offerings.length!==1 || course.offerings[0].kind!=="OUTDOOR")return "defer";
  const today=at.toISOString().slice(0,10);
  const first=addIsoDateDays(today,1),day=addIsoDateDays(today,2);
  const [latest,previous]=course.localReaderJobs;
  const prior=confirming?previous:latest;
  if(!confirming && course.localReaderJobs.some(j=>j.purpose==="COURSE_VERIFICATION" && j.targetDate===day))return "defer";
  // The parent can write this exact explanatory note immediately after the
  // first read. A changed source, incident or monitoring failure supersedes it.
  const note=outdoorFinding("READER_UNCONFIRMED");
  const annotated=prior?.completedAt && note && i.latestMessage===note.latestMessage && i.nextAction===note.nextAction &&
    i.updatedAt>=prior.completedAt && +i.updatedAt-+prior.completedAt<120000 && i.lastSeenAt<prior.createdAt &&
    course.monitoringStatus && course.monitoringStatus.stateChangedAt<prior.createdAt &&
    (!course.monitoringStatus.lastFailureAt || course.monitoringStatus.lastFailureAt<prior.createdAt);
  if(!prior || !prior.createdAt || prior.createdAt.toISOString().slice(0,10)!==today ||
      prior.targetDate!==first || prior.purpose!=="COURSE_VERIFICATION" || prior.teeSearchId!==null ||
      prior.sourceContext!==null || prior.scheduleVersion!==null || prior.courseId!==c.id || prior.courseKey!=="lakeside" ||
      prior.players!==2 || prior.readerVersion!=="public-sheet-v9" || prior.status!=="COMPLETED" ||
      prior.requiredCapabilityKey!=="PUBLIC_SHEET_RENDERED" || prior.requiredParserVersion!==1 ||
      prior.bookingUrl!==getLocalReaderJobUrl("lakeside",first,2) || !prior.deviceId ||
      !prior.claimedAt || !prior.completedAt || prior.leaseToken!==null || prior.leaseExpiresAt!==null ||
      !((prior.createdAt>i.updatedAt || annotated) && prior.createdAt>course.updatedAt && prior.createdAt<=prior.claimedAt &&
        prior.claimedAt<=prior.completedAt && prior.completedAt<prior.jobExpiresAt && prior.completedAt<=at) ||
      prior.verificationKey!==createLocalReaderCourseVerificationKey(c.id,first,2))return null;
  const result=localReaderResultSchema.safeParse(prior.result).data;
  if(!result || result.jobId!==prior.id || result.readerVersion!==prior.readerVersion || result.courseKey!=="lakeside" ||
      result.pageTitle!==c.name || result.pageUrl!==prior.bookingUrl || result.evidenceAnchor!=="SERVER_CLAIM" ||
      result.observedAt!==prior.claimedAt.toISOString() || result.status!=="READER_ERROR" ||
      result.renderFlags!=="1000000" || result.slots.length!==0)return null;
  if(getCourseLocalDate(at,course.timeZone)!==today || [course,course.offerings[0]].some(source=>
    source.bookingWindowDaysAhead!==null && (source.bookingWindowDaysAhead<2 ||
      (getBookingWindowForTargetDate(day,{...source,timeZone:course.timeZone})?.opensAt.getTime()??Infinity)>+at)))return "defer";
  if(confirming) {
    const {plan,since,id}=confirming;
    if(plan.priorId!==prior.id || plan.priorKey!==prior.verificationKey || plan.observedAt!==result.observedAt ||
        plan.day!==day || latest.id!==id || id===prior.id || since<=prior.completedAt || latest.createdAt<since ||
        latest.targetDate!==day || latest.courseKey!=="lakeside" || latest.courseId!==c.id ||
        latest.verificationKey!==createLocalReaderCourseVerificationKey(c.id,day,2) ||
        latest.bookingUrl!==getLocalReaderJobUrl("lakeside",day,2) || latest.readerVersion!=="public-sheet-v9" ||
        latest.status!=="COMPLETED" || latest.purpose!=="COURSE_VERIFICATION" || latest.teeSearchId!==null ||
        latest.scheduleVersion!==null || latest.sourceContext!==null || latest.players!==2 || !latest.deviceId ||
        latest.requiredCapabilityKey!=="PUBLIC_SHEET_RENDERED" || latest.requiredParserVersion!==1 ||
        latest.leaseToken!==null || latest.leaseExpiresAt!==null ||
        !latest.claimedAt || !latest.completedAt || !(latest.createdAt<=latest.claimedAt &&
          latest.claimedAt<=latest.completedAt && latest.completedAt<=at && latest.completedAt<latest.jobExpiresAt &&
          latest.resultExpiresAt && latest.resultExpiresAt>at))return "defer";
    const second=localReaderResultSchema.safeParse(latest.result).data;
    if(!second || second.jobId!==id || second.evidenceAnchor!=="SERVER_CLAIM" ||
        second.observedAt!==latest.claimedAt.toISOString() || second.readerVersion!==latest.readerVersion ||
        second.courseKey!=="lakeside" || second.status!=="AVAILABLE" || !second.slots.length ||
        !second.slots.every(slot=>slot.startsAtLocal.startsWith(day+"T") && slot.minimumPlayers<=2 &&
          slot.availableSpots>=2 && slot.holes.length===1 && slot.holes[0]===9) ||
        !verifiedSheetIdentity({family:"PUBLIC_SHEET",name:c.name,detectedBookingUrl:c.url},latest.bookingUrl,second))return "defer";
  }
  return {day,priorId:prior.id,priorKey:prior.verificationKey,observedAt:result.observedAt};
}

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
