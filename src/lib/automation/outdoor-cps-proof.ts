import type { Prisma, LocalReaderJob } from "@prisma/client";
import { z } from "zod";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { getLocalReaderCourseKey, getLocalReaderJobUrl, isDynamicCpsCourseKey } from "@/lib/local-reader/course-key";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { verifiedSheetIdentity } from "./outdoor-recovery";
import { outdoorProofFields } from "./outdoor-monitoring-proof";
import { clubReading, type ClubVenue } from "./outdoor-club-calendar";

type Job=Pick<LocalReaderJob,"id"|"status"|"purpose"|"deviceId"|"teeSearchId"|"sourceContext"|"courseId"|"courseKey"|
  "scheduleVersion"|"leaseToken"|"leaseExpiresAt"|"bookingUrl"|"verificationKey"|"targetDate"|"players"|"requiredCapabilityKey"|"requiredParserVersion"|
  "readerVersion"|"createdAt"|"claimedAt"|"completedAt"|"jobExpiresAt"|"resultExpiresAt"|"result">;

type Venue = {id:string;name:string;family:string;detectedBookingUrl:string|null};

function signedReading(c:Venue, job:Job, day:string) {
  const key=getLocalReaderCourseKey(c.detectedBookingUrl);
  const {claimedAt,completedAt,resultExpiresAt}=job;
  if (c.family!=="CPS" || !key || !isDynamicCpsCourseKey(key) || job.courseKey!==key ||
      job.courseId!==c.id || job.status!=="COMPLETED" || !job.deviceId || job.sourceContext!==null ||
      job.leaseToken!==null || job.leaseExpiresAt!==null || job.players!==2 || job.targetDate!==day ||
      !z.iso.date().safeParse(day).success || job.requiredCapabilityKey!=="CPS_RENDERED" ||
      job.requiredParserVersion!==1 || job.readerVersion!=="cps-rendered-v2" ||
      job.bookingUrl!==getLocalReaderJobUrl(key,day,2) || !claimedAt || !completedAt || !resultExpiresAt ||
      !(job.createdAt<=claimedAt && claimedAt<=completedAt && completedAt<job.jobExpiresAt &&
        completedAt<=resultExpiresAt))return false;
  const parsed=localReaderResultSchema.safeParse(job.result);
  if(!parsed.success)return false;
  const r=parsed.data;
  return r.jobId===job.id && r.courseKey===key && r.readerVersion===job.readerVersion &&
    r.evidenceAnchor==="SERVER_CLAIM" && r.observedAt===claimedAt.toISOString() &&
    r.slots.every(slot=>slot.startsAtLocal.startsWith(day+"T") && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(slot.startsAtLocal.slice(11)) &&
      slot.minimumPlayers<=2 && slot.availableSpots>=2) && verifiedSheetIdentity(c,job.bookingUrl,r);
}

// A named, dated reading can start verification. Only the subsequent
// ordinary monitoring jobs can count toward the two required successes.
export function signedCpsCalendar(c:Venue & {updatedAt:Date}, job:Job, day:string, since:Date, now:Date) {
  return job.purpose==="COURSE_VERIFICATION" && job.teeSearchId===null && job.scheduleVersion===null &&
    job.verificationKey===createLocalReaderCourseVerificationKey(c.id,day,2) &&
    c.updatedAt<job.createdAt && since<=job.createdAt && !!job.completedAt && job.completedAt<=now &&
    !!job.resultExpiresAt && now<job.resultExpiresAt && !!job.claimedAt && +now-+job.claimedAt<=3600000 &&
    signedReading(c,job,day);
}

const browserProof=z.object({
  providerExecution:z.literal("LOCAL_BROWSER_READER"),providerObservedAt:z.iso.datetime(),
  reservationsPaused:z.literal(false).optional(),bookingWindow:z.never().optional(),
  unsafeBookingUrlCount:z.literal(0).optional(),
  publicAvailability:z.object({date:z.iso.date(),confirmedAt:z.iso.datetime(),times:z.array(z.object({startsAt:z.iso.datetime()}))}),
});

// The first pass records an observation and leaves the investigation open.
// A completed prior run must agree with the two distinct server-side claims.
// Consumed jobs may already have had their result expiry set to completion.
export async function confirmsBrowserRead(
  db:Pick<Prisma.TransactionClient,"courseProbe"|"localReaderJob">,last:Date|null,
  input:{courseId:string;name:string;searchId:string;createdAt:Date;run:string;sha:string|null;
    url:string;day:string;jobId:string;at:Date;outcome:string},
  club?:ClubVenue,
) {
  if(!last || last<input.createdAt || last>=input.at || !["NO_MATCH","MATCH_FOUND"].includes(input.outcome) ||
      !input.sha || !/^[a-f0-9]{40}$/u.test(input.sha))return false;
  const prior=await db.courseProbe.findFirst({
    where:{courseId:input.courseId,teeSearch:{mode:"OUTDOOR"},observedAt:{gte:input.createdAt}},
    orderBy:[{observedAt:"desc"},{id:"desc"}],
    select:{...outdoorProofFields,observedAt:true,offeringId:true,outcome:true,runtimeVersion:true},
  });
  if(!prior || !prior.automationRunId || prior.automationRunId===input.run || prior.teeSearchId!==input.searchId ||
      (prior.offeringId!==null && prior.offeringId!=="outdoor-"+input.courseId) ||
      !["NO_MATCH","MATCH_FOUND"].includes(prior.outcome) || prior.runtimeVersion!==input.sha ||
      prior.automationRun?.status!=="COMPLETED" || prior.automationRun.runtimeVersion!==input.sha ||
      prior.observedAt>=input.at)return false;
  const proof=browserProof.safeParse(prior.rawSummary);
  if(!proof.success || proof.data.providerObservedAt!==last.toISOString() ||
      proof.data.publicAvailability.confirmedAt!==last.toISOString() || proof.data.publicAvailability.date!==input.day ||
      (prior.outcome==="MATCH_FOUND" && !proof.data.publicAvailability.times.length))return false;
  const jobs=await db.localReaderJob.findMany({
    where:{courseId:input.courseId,createdAt:{gte:input.createdAt},purpose:{in:["ALERT_CHECK","COURSE_VERIFICATION"]}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],take:2,
  });
  const course={id:input.courseId,name:input.name,detectedBookingUrl:input.url,family:"CPS"};
  if(club && (club.id!==input.courseId || club.detectedBookingUrl!==input.url ||
      (prior.outcome==="MATCH_FOUND" && (jobs[1]?.result as {status?:string}|null)?.status!=="AVAILABLE") ||
      (input.outcome==="MATCH_FOUND" && (jobs[0]?.result as {status?:string}|null)?.status!=="AVAILABLE")))return false;
  return jobs.length===2 && jobs[0].id===input.jobId && jobs[1].id!==input.jobId &&
    jobs[0].claimedAt?.getTime()===+input.at && jobs[1].claimedAt?.getTime()===+last &&
    !!jobs[1].completedAt && jobs[1].completedAt<=prior.observedAt &&
    jobs.every(j=>j.purpose==="ALERT_CHECK" && j.teeSearchId===input.searchId && j.scheduleVersion!==null &&
      j.verificationKey===null && (club ? clubReading(club,j,input.day,2) : signedReading(course,j,input.day)));
}

export const confirmsCpsRead=confirmsBrowserRead;
