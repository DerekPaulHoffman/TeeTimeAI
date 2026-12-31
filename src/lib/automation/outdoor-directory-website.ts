import { Prisma, type PrismaClient } from "@prisma/client";
import { directories, directoryFor, latestOmahaDirectoryRead, signedOmahaDirectory } from "../local-reader/outdoor-directory";
import { acquireCourseMonitoringWriteLockInTransaction } from "./course-monitoring";
import { inspectOutdoorPlaceIdentity, type OutdoorPlaceIdentity } from "./outdoor-place-identity";
import { outdoorRetryDelay, type Attempt } from "./outdoor-recovery";
import { observedWatchPlans, type SourceEvidence } from "./outdoor-source-evidence";
import { appendWebsiteDiscovery, websiteInUse } from "./outdoor-source-repair";

type Venue = OutdoorPlaceIdentity & {
  id:string; website:string|null; updatedAt:Date; incidentUpdatedAt:Date;
  directoryEligible:boolean; incidentId:string; incidentStatus:string;
  cycle:number; revision:number; family:string; detectedBookingUrl:string|null;
};
type Notice=Extract<SourceEvidence,{kind:"directoryAccessNotice"}>;

// Authority is checked before spending a Places read, then under the course
// lock after the network work. An expired assignment still owns its files.
async function authority(tx:Prisma.TransactionClient,c:Venue,notice:Notice,previous:{checked:number;next:number}) {
  const [clock]=await tx.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS "now"`;
  if(!clock?.now || !c.googlePlaceId || !c.website || !c.address ||
      +clock.now<previous.next-45*60000 || previous.checked<+c.updatedAt ||
      notice.observed<+c.incidentUpdatedAt || notice.observed-previous.checked<3600000)return;
  const latest=await latestOmahaDirectoryRead(tx,clock.now);
  if(latest?.proof.job!==notice.job || latest.proof.observed!==notice.observed ||
      latest.reading.readFailure!=="NO_RESULT" || latest.reading.readDiagnostic!=="ACCESS_NOTICE")return;
  const watch={courseId:c.id,incidentId:c.incidentId,cycle:c.cycle,revision:c.revision,
    reason:notice.reason,checked:previous.checked,next:previous.next};
  const evidence=new Map<string,SourceEvidence>();
  await observedWatchPlans(tx,new Map([[c.id,watch]]),[c],evidence);
  const prior=evidence.get(c.id);
  if(prior?.kind!=="directoryAccessNotice" || prior.job===notice.job)return;
  const job=await tx.localReaderJob.findUnique({where:{id:prior.job}});
  const earlier=job?.completedAt && signedOmahaDirectory(job,job.completedAt);
  if(!earlier || earlier.reading.readDiagnostic!=="ACCESS_NOTICE" || earlier.proof.observed!==prior.observed)return;

  const id=c.googlePlaceId.replace(/^places\//u,"");
  const ids=[id,"places/"+id];
  if(await tx.googlePlaceReview.findFirst({where:{active:true,
    OR:[{googlePlaceId:{in:ids}},{canonicalPlaceId:{in:ids}}]},select:{id:true}}) ||
      await tx.automationRun.findFirst({where:{status:"RUNNING",promptVersion:"course-support-course-dispatch-v1",
        audit:{path:["target","courseId"],equals:c.id}},select:{id:true}}))return;
  const where:Prisma.CourseWhereInput={
    id:c.id,updatedAt:c.updatedAt,name:c.name,address:c.address,latitude:c.latitude,longitude:c.longitude,
    googlePlaceId:c.googlePlaceId,website:c.website,isPublic:true,isManual:false,
    providerFamilyKey:"SOURCE_MISSING",detectedBookingUrl:null,bookingMetadata:{equals:Prisma.DbNull},
    bookingMethod:"UNKNOWN",bookingAccessMode:"UNKNOWN",activeAccessRecipeId:null,monitoringMode:"AUTOMATIC",
    automationEligibility:"UNKNOWN",automationReason:"NONE",
    supportIncident:{id:c.incidentId,cycle:c.cycle,revision:c.revision,updatedAt:c.incidentUpdatedAt,
      status:"NEEDS_HUMAN",humanReviewReason:{in:["AUTOMATION_STALLED","SOURCE_UNVERIFIED"]},
      failureClass:{in:["MISSING_SOURCE","MISSING_METADATA"]},providerFamilyKey:new URL(c.website).hostname,
      bookingUrlSnapshot:c.website,decisionAt:null,decisionActorId:null,resolution:null,resolvedAt:null,
      activeRealSearchCount:0,activeBatchId:null,OR:[{nextAttemptAt:null},{nextAttemptAt:{lte:clock.now}}]},
    monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED",lastSuccessfulAt:null},
    offerings:{some:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC",bookingUrl:null,
      activeAccessRecipeId:null,observationToken:null,providerMetadata:{equals:Prisma.DbNull},providerFamilyKey:"SOURCE_MISSING"},
      none:{active:true,kind:{not:"OUTDOOR"}}},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    supportBatchIncidents:{none:{batch:{OR:[{status:{in:["CLAIMED","IMPLEMENTING","VERIFYING"]}},
      {verificationRuntimeHold:{not:Prisma.DbNull}}]}}},
    discoveryJobs:{none:{OR:[{activeTargetKey:{not:null}},{status:{in:["QUEUED","RUNNING"]}}]}},
    supportVerificationRequests:{none:{status:{in:["QUEUED","CHECKING","RETRYABLE_FAILED"]}}},
    localReaderJobs:{none:{status:{in:["PENDING","LEASED"]}}},
  };
  const course=await tx.course.findFirst({where,select:{id:true,timeZone:true}});
  if(course)return {where,priorJob:prior.job,timeZone:course.timeZone};
}

export type CityReview={checked:number;next:number;job:string;priorJob:string;observed:number};

// The handoff identifies two existing receipts. It cannot supply a booking
// link or waive the normal ownership, demand and revision checks.
export async function currentCityReview(tx:Prisma.TransactionClient,
    c:Pick<Venue,"id"|"name"|"address"|"website"|"updatedAt"|"incidentId"|"incidentStatus"|"cycle"|"revision"|"family"|"detectedBookingUrl">,
    review:CityReview) {
  if(c.family!=="SOURCE_MISSING" || c.detectedBookingUrl!==null || c.incidentStatus!=="NEEDS_HUMAN" ||
      directoryFor(c)!=="omaha" || !/^https?:\/\/parks\.(?:cityofomaha\.org|omaha\.gov)\/[a-z0-9/_-]*$/iu.test(c.website??""))return false;
  const row=await tx.course.findUnique({where:{id:c.id},select:{latitude:true,longitude:true,googlePlaceId:true,
    supportIncident:{select:{updatedAt:true}}}});
  if(!row?.supportIncident)return false;
  const fresh=await authority(tx,{...c,...row,directoryEligible:true,incidentUpdatedAt:row.supportIncident.updatedAt},
    {kind:"directoryAccessNotice",url:"https://parks.omaha.gov/golf-course/",reason:"DIRECTORY_ACCESS_NOTICE",readerResult:"NO_RESULT",
      readDiagnostic:"ACCESS_NOTICE",observed:review.observed,job:review.job},review);
  return fresh?.timeZone==="America/Chicago" && fresh.priorJob===review.priorJob;
}

// The directory proves only that this attempt met an access notice. An
// independent site must prove the venue and address without visiting the city.
export async function recoverDirectoryWebsite(db:PrismaClient,c:Venue,notice:SourceEvidence|undefined,
    previous:Attempt|undefined,current:()=>boolean,onCity?:(review:CityReview)=>Promise<void>):Promise<boolean> {
  if(!c.directoryEligible || c.family!=="SOURCE_MISSING" || c.incidentStatus!=="NEEDS_HUMAN" ||
      c.detectedBookingUrl!==null || !c.website || directoryFor(c)!=="omaha" ||
      !/^https?:\/\/parks\.(?:cityofomaha\.org|omaha\.gov)\/[a-z0-9/_-]*$/iu.test(c.website) ||
      notice?.kind!=="directoryAccessNotice" || notice.url!==directories.omaha ||
      previous?.outcome!==notice.reason || previous.sourceReview!==1 ||
      !(previous.checked>=+c.updatedAt && notice.observed>=+c.incidentUpdatedAt &&
        notice.observed-previous.checked>=3600000) || !current())return false;
  const timing={checked:previous.checked,next:previous.checked+outdoorRetryDelay(previous)};
  const before=await authority(db,c,notice,timing);
  if(!before || !current())return false;
  let city=false;
  const result=await inspectOutdoorPlaceIdentity(c,{independentOmahaSite:true,
    ...(onCity?{onCityWebsite:()=>{city=true;}}:{})});
  if(city && onCity && before.timeZone==="America/Chicago" && current()) {
    await onCity({...timing,job:notice.job,priorJob:before.priorJob,observed:notice.observed});
    return false;
  }
  if(result.kind!=="MATCHING_OFFICIAL_WEBSITE" || !current())return false;
  const website=result.website, previousWebsite=c.website;
  return db.$transaction(async tx=>{
    await acquireCourseMonitoringWriteLockInTransaction(tx,c.id);
    const fresh=await authority(tx,c,notice,timing);
    if(!fresh || fresh.priorJob!==before.priorJob || !current())return false;
    if(await websiteInUse(tx,c.id,website))return false;
    const rows=await tx.course.updateManyAndReturn({where:fresh.where,data:{website},select:{updatedAt:true}});
    if(rows.length!==1)return false;
    await appendWebsiteDiscovery(tx,c,website,rows[0].updatedAt,
      {previousWebsite,directoryJob:notice.job,priorDirectoryJob:fresh.priorJob});
    return true;
  },{isolationLevel:"Serializable",timeout:10000});
}
