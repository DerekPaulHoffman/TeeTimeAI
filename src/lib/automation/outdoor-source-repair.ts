import type { PrismaClient } from "@prisma/client";
import { acquireCourseMonitoringWriteLockInTransaction } from "./course-monitoring";
import type { OutdoorPlaceIdentity } from "./outdoor-place-identity";
import { localReaderResultSchema } from "../local-reader/contracts";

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
