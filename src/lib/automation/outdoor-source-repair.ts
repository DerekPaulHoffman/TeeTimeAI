import type { PrismaClient } from "@prisma/client";
import { acquireCourseMonitoringWriteLockInTransaction } from "./course-monitoring";
import type { OutdoorPlaceIdentity } from "./outdoor-place-identity";
import { localReaderResultSchema } from "../local-reader/contracts";
import { getLocalReaderCourseKey, isDynamicCpsCourseKey } from "../local-reader/course-key";
import { createLocalReaderCourseVerificationKey } from "../local-reader/course-verification-key";
import { z } from "zod";

type Candidate = OutdoorPlaceIdentity & {
  id:string; incidentId:string; cycle:number; revision:number; updatedAt:Date;
};

// Accept only a separately corroborated official website from the current
// exact-place lookup. It is not a booking link, reader binding or resolution.
export async function saveCorroboratedWebsite(db:PrismaClient, candidate:Candidate, website:string) {
  const c=candidate;
  if(!c.googlePlaceId || !c.address || !URL.canParse(website))return false;
  const page=new URL(website);
  if(page.protocol!=="https:" || page.username || page.password || page.port || page.search || page.hash)return false;
  return db.$transaction(async tx=>{
    await acquireCourseMonitoringWriteLockInTransaction(tx,c.id);
    if(await tx.googlePlaceReview.findFirst({where:{googlePlaceId:c.googlePlaceId!,active:true},select:{id:true}}) ||
        await tx.automationRun.findFirst({where:{status:"RUNNING",promptVersion:"course-support-course-dispatch-v1",
          audit:{path:["target","courseId"],equals:c.id}},select:{id:true}}))return false;
    const updated=await tx.course.updateMany({where:{
      id:c.id,googlePlaceId:c.googlePlaceId,name:c.name,address:c.address,latitude:c.latitude,longitude:c.longitude,
      updatedAt:c.updatedAt,isPublic:true,website:null,detectedBookingUrl:null,providerFamilyKey:"SOURCE_MISSING",
      activeAccessRecipeId:null,bookingMethod:"UNKNOWN",monitoringMode:"AUTOMATIC",
      supportIncident:{id:c.incidentId,cycle:c.cycle,revision:c.revision,status:"NEEDS_HUMAN",
        humanReviewReason:{in:["AUTOMATION_STALLED","SOURCE_UNVERIFIED","OTHER_TECHNICAL_LIMITATION"]},
        failureClass:{in:["MISSING_SOURCE","MISSING_METADATA"]},decisionAt:null,decisionActorId:null,
        resolution:null,resolvedAt:null,activeBatchId:null,activeRealSearchCount:0,
        OR:[{nextAttemptAt:null},{nextAttemptAt:{lte:new Date()}}]},
      monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED"},
      offerings:{some:{kind:"OUTDOOR",active:true,publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}},
      preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    },data:{website}});
    if(updated.count!==1)return false;
    const discovery=await tx.courseAutomationDiscovery.create({data:{courseId:c.id,status:"NEEDS_REVIEW",
      sourceUrl:website,evidence:{learnedFrom:"outdoor-exact-place-website",cycle:c.cycle,
        publicPageIdentityMatched:true,calendarVerified:false}},select:{id:true}});
    await tx.courseMonitoringEvent.create({data:{courseId:c.id,incidentId:c.incidentId,eventType:"AUTOMATION_ATTEMPTED",
      source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:website,
      message:"The official site matches the course and address. A public calendar still needs verification.",
      audit:{action:"outdoor_official_site_recovered",cycle:c.cycle,discoveryId:discovery.id,monitoringProofRecorded:false}}});
    return true;
  },{isolationLevel:"Serializable",timeout:10000});
}

// The signed receipt must be from this verification attempt and this exact
// provider. Redirects explain failures. They never prove availability.
export function isEmailGateReceipt(venue:{family:string;detectedBookingUrl:string|null}, job:{
  id:string;courseKey:string;bookingUrl:string;deviceId:string|null;status:string;
  claimedAt:Date|null;completedAt:Date|null;result:unknown;
}, since:Date){
  if(venue.family!=="CPS" || !venue.detectedBookingUrl || job.status!=="COMPLETED" || !job.deviceId ||
    !job.claimedAt || !job.completedAt || job.claimedAt<since || job.completedAt<job.claimedAt ||
    job.bookingUrl!==venue.detectedBookingUrl+"onlineresweb/search-teetime")return false;
  const parsed=localReaderResultSchema.safeParse(job.result);
  return parsed.success && parsed.data.readerVersion==="cps-access-v1" && parsed.data.status==="PAGE_MISMATCH" &&
    parsed.data.evidenceAnchor==="SERVER_CLAIM" && Date.parse(parsed.data.observedAt)===+job.claimedAt &&
    parsed.data.jobId===job.id && parsed.data.courseKey===job.courseKey &&
    parsed.data.pageUrl===venue.detectedBookingUrl+"onlineresweb/auth/verify-email";
}

// Sent only after the child matched the named course's official link and
// received a terminal answer to its own dated two-player verification.
export const cpsCheck = z.object({
  type:z.literal("cps-access-observation"), courseId:z.string().max(64), jobId:z.string().max(128),
  targetDate:z.iso.date(), observed:z.number().int().positive(), since:z.number().int().positive(),
  incidentId:z.string().max(64), cycle:z.number().int(), revision:z.number().int(), updated:z.number().int(),
}).strict();
export type CpsCheck = z.infer<typeof cpsCheck>;

// A temporary observation about this reader and page only. It never proves
// course availability or that a person cannot access the tee sheet.
export function signedCpsBarrier(venue:{id:string;family:string;detectedBookingUrl:string|null;
    incidentId:string;cycle:number;revision:number;updatedAt:Date},
  job:Parameters<typeof isEmailGateReceipt>[1] & {
    courseId:string;players:number;targetDate:string;purpose:string;teeSearchId:string|null;
    resultExpiresAt:Date|null;verificationKey:string|null;readerVersion:string|null;
    requiredCapabilityKey:string|null;requiredParserVersion:number|null;
  }, receipt:CpsCheck, before:Date, now:Date) {
  const key=venue.detectedBookingUrl && getLocalReaderCourseKey(venue.detectedBookingUrl);
  if(venue.family!=="CPS" || !key || !isDynamicCpsCourseKey(key) || job.courseKey!==key ||
      receipt.courseId!==venue.id || receipt.incidentId!==venue.incidentId || receipt.cycle!==venue.cycle ||
      receipt.revision!==venue.revision || receipt.updated!==+venue.updatedAt || receipt.since<+before ||
      receipt.since<receipt.updated || job.id!==receipt.jobId || job.courseId!==venue.id ||
      job.purpose!=="COURSE_VERIFICATION" || job.teeSearchId!==null || job.players!==2 ||
      job.targetDate!==receipt.targetDate || job.status!=="COMPLETED" || !job.deviceId ||
      job.verificationKey!==createLocalReaderCourseVerificationKey(venue.id,receipt.targetDate,2) ||
      job.requiredCapabilityKey!=="CPS_RENDERED" || job.requiredParserVersion!==1 ||
      job.bookingUrl!==venue.detectedBookingUrl+"onlineresweb/search-teetime" ||
      !job.claimedAt || +job.claimedAt!==receipt.observed || receipt.observed<receipt.since ||
      !job.completedAt || job.completedAt<job.claimedAt || job.completedAt>now ||
      !job.resultExpiresAt || job.resultExpiresAt<=now || +now-receipt.observed>3600000) return;
  const r=localReaderResultSchema.safeParse(job.result);
  if(!r.success || r.data.readerVersion!==job.readerVersion || r.data.slots.length ||
      r.data.jobId!==job.id || r.data.courseKey!==key || r.data.evidenceAnchor!=="SERVER_CLAIM" ||
      Date.parse(r.data.observedAt)!==receipt.observed) return;
  if(isEmailGateReceipt(venue,job,before)) return "EMAIL_VERIFICATION_REQUIRED";
  if(r.data.readerVersion==="cps-rendered-v2" && r.data.pageUrl===job.bookingUrl &&
      r.data.status==="ACCESS_CHALLENGE") return "READER_ACCESS_CHALLENGE";
}

// Read the database clock after loading the signed result. A desktop clock
// behind the server can otherwise make a newly committed result look future
// dated. Never extend a lease or relax the expiry check to compensate.
export async function readCpsBarrier(db:Pick<PrismaClient,"$queryRaw">,
    venue:Parameters<typeof signedCpsBarrier>[0],job:Parameters<typeof signedCpsBarrier>[1],
    check:CpsCheck,before:Date) {
  const [clock]=await db.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS "now"`.catch(()=>[]);
  if(!(clock?.now instanceof Date) || !Number.isFinite(+clock.now)) return;
  const reason=signedCpsBarrier(venue,job,check,before,clock.now);
  if(reason) return {reason,checked:+clock.now} as const;
}
