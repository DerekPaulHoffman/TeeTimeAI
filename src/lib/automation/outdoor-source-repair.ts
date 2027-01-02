import { Prisma, type PrismaClient } from "@prisma/client";
import { acquireCourseMonitoringWriteLockInTransaction } from "./course-monitoring";
import { validOutdoorWebsite, type OutdoorPlaceIdentity } from "./outdoor-place-identity";
import { completeUSAddress } from "../course-discovery/teeitup-official-identity";
import { localReaderResultSchema } from "../local-reader/contracts";
import { getLocalReaderCourseKey, isDynamicCpsCourseKey } from "../local-reader/course-key";
import { createLocalReaderCourseVerificationKey } from "../local-reader/course-verification-key";
import { cpsSearchRoot } from "./outdoor-cps-link";
import { signedCpsCalendar } from "./outdoor-cps-proof";
import type { Attempt } from "./outdoor-recovery";
import { z } from "zod";

type Candidate = OutdoorPlaceIdentity & {
  id:string; incidentId:string; cycle:number; revision:number; updatedAt:Date;
};

export async function websiteInUse(tx:Prisma.TransactionClient,courseId:string,website:string) {
  const base=website.replace(/^https:\/\/(?:www\.)?/u,"").replace(/\/$/u,"");
  const sites=["https://","http://","https://www.","http://www."].flatMap(prefix=>[prefix+base,prefix+base+"/"]);
  return !!await tx.course.findFirst({where:{id:{not:courseId},website:{in:sites,mode:"insensitive"}},select:{id:true}});
}

// Accept only a separately corroborated official website from the current
// exact-place lookup. It is not a booking link, reader binding or resolution.
export async function saveCorroboratedWebsite(db:PrismaClient, candidate:Candidate, website:string,current:()=>boolean) {
  const c=candidate;
  const place=c.googlePlaceId?.replace(/^places\//u,"");
  if(!place || !/^[\w-]{10,200}$/u.test(place) || !c.address || !completeUSAddress(c.address) ||
      !validOutdoorWebsite(website) || !current())return false;
  const ids=[place,"places/"+place];
  return db.$transaction(async tx=>{
    await acquireCourseMonitoringWriteLockInTransaction(tx,c.id);
    if(await tx.googlePlaceReview.findFirst({where:{active:true,
        OR:[{googlePlaceId:{in:ids}},{canonicalPlaceId:{in:ids}}]},select:{id:true}}) ||
        await tx.course.findFirst({where:{id:{not:c.id},googlePlaceId:{in:ids}},select:{id:true}}) ||
        await websiteInUse(tx,c.id,website) ||
        await tx.automationRun.findFirst({where:{status:"RUNNING",promptVersion:"course-support-course-dispatch-v1",
          audit:{path:["target","courseId"],equals:c.id}},select:{id:true}}) || !current())return false;
    const updated=await tx.course.updateManyAndReturn({where:{
      id:c.id,googlePlaceId:c.googlePlaceId,name:c.name,address:c.address,latitude:c.latitude,longitude:c.longitude,
      updatedAt:c.updatedAt,isPublic:true,isManual:false,website:null,detectedBookingUrl:null,providerFamilyKey:"SOURCE_MISSING",
      activeAccessRecipeId:null,bookingMethod:"UNKNOWN",bookingAccessMode:"UNKNOWN",monitoringMode:"AUTOMATIC",
      automationEligibility:"UNKNOWN",automationReason:"NONE",bookingMetadata:{equals:Prisma.DbNull},
      supportIncident:{id:c.incidentId,cycle:c.cycle,revision:c.revision,status:"NEEDS_HUMAN",
        humanReviewReason:{in:["AUTOMATION_STALLED","SOURCE_UNVERIFIED","OTHER_TECHNICAL_LIMITATION"]},
        failureClass:{in:["MISSING_SOURCE","MISSING_METADATA"]},decisionAt:null,decisionActorId:null,
        resolution:null,resolvedAt:null,activeBatchId:null,activeRealSearchCount:0,
        OR:[{nextAttemptAt:null},{nextAttemptAt:{lte:new Date()}}]},
      monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED",lastSuccessfulAt:null},
      offerings:{some:{kind:"OUTDOOR",active:true,publicAccessStatus:"PUBLIC",bookingUrl:null,
        activeAccessRecipeId:null,observationToken:null,providerMetadata:{equals:Prisma.DbNull},
        OR:[{providerFamilyKey:"SOURCE_MISSING"},{providerFamilyKey:null}]},none:{active:true,kind:{not:"OUTDOOR"}}},
      supportBatchIncidents:{none:{batch:{OR:[{status:{in:["CLAIMED","IMPLEMENTING","VERIFYING"]}},
        {verificationRuntimeHold:{not:Prisma.DbNull}}]}}},
      discoveryJobs:{none:{OR:[{activeTargetKey:{not:null}},{status:{in:["QUEUED","RUNNING"]}}]}},
      supportVerificationRequests:{none:{status:{in:["QUEUED","CHECKING","RETRYABLE_FAILED"]}}},
      localReaderJobs:{none:{status:{in:["PENDING","LEASED"]}}},
      preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    },data:{website},select:{updatedAt:true}});
    if(updated.length!==1)return false;
    // Retire the old no-site or closure message and bind the calendar handoff
    // to the new revision in this transaction. No verification is implied.
    const incident=await tx.courseSupportIncident.updateManyAndReturn({where:{
      id:c.incidentId,courseId:c.id,cycle:c.cycle,revision:c.revision,activeBatchId:null,status:"NEEDS_HUMAN",
    },data:{revision:{increment:1},latestMessage:"The official website matches the course and street address.",
      nextAction:"The responder will look for a dated public calendar and verify it before monitoring."},select:{revision:true}});
    if(incident.length!==1)throw Error("The course changed during website recovery.");
    await appendWebsiteDiscovery(tx,{...c,revision:incident[0].revision},website,updated[0].updatedAt);
    return true;
  },{isolationLevel:"Serializable",timeout:10000});
}

// Both an absent site and a replaced city directory feed the same dated
// evidence check. Keep the previous source when replacing a public URL.
export async function appendWebsiteDiscovery(tx:Prisma.TransactionClient,c:Candidate,website:string,updatedAt:Date,
    directory?:{previousWebsite:string;directoryJob:string;priorDirectoryJob:string}) {
  const discovery=await tx.courseAutomationDiscovery.create({data:{courseId:c.id,status:"NEEDS_REVIEW",
      sourceUrl:website,evidence:{learnedFrom:"outdoor-exact-place-website",cycle:c.cycle,
        publicPageIdentityMatched:true,calendarVerified:false,...directory}},select:{id:true}});
  await tx.courseMonitoringEvent.create({data:{courseId:c.id,incidentId:c.incidentId,eventType:"AUTOMATION_ATTEMPTED",
      source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:website,
      message:"The official site matches the course and address. A public calendar still needs verification.",
      audit:{action:"outdoor_official_site_recovered",cycle:c.cycle,discoveryId:discovery.id,monitoringProofRecorded:false,
        revision:c.revision,siteUpdatedMs:+updatedAt}}});
}

// A website change intentionally invalidates the local comparison. For a first
// calendar lead after a no-site recovery, require the exact committed website,
// incident and discovery. This proves a source change only, never a calendar.
export async function recentlyRestoredWebsite(db:Pick<PrismaClient,"$queryRaw">,
  row:{id:string;name:string;cycle:number;failure:string},website:string,before:Date) {
  if(!["MISSING_SOURCE","MISSING_METADATA"].includes(row.failure) || !Number.isFinite(+before))return false;
  const [e]=await db.$queryRaw<{matched:boolean}[]>`
    SELECT true AS matched FROM "Course" c
      JOIN "CourseSupportIncident" i ON i."courseId"=c.id
      JOIN "CourseMonitoringEvent" e ON e."courseId"=c.id AND e."incidentId"=i.id
      JOIN "CourseAutomationDiscovery" d ON d."courseId"=c.id AND d.id=e.audit->>'discoveryId'
    WHERE c.id=${row.id} AND c.name=${row.name} AND c.website=${website}
      AND c."isPublic" AND c."detectedBookingUrl" IS NULL AND c."activeAccessRecipeId" IS NULL
      AND c."providerFamilyKey"='SOURCE_MISSING' AND c."monitoringMode"='AUTOMATIC'
      AND i.status='NEEDS_HUMAN' AND i.cycle=${row.cycle} AND i."failureClass"::text=${row.failure}
      AND i."activeRealSearchCount"=0 AND i."activeBatchId" IS NULL AND i."decisionAt" IS NULL
      AND i."decisionActorId" IS NULL AND i.resolution IS NULL AND i."resolvedAt" IS NULL
      AND e."eventType"='AUTOMATION_ATTEMPTED' AND e.source='COURSE_SUPPORT_RESPONDER'
      AND e."evidenceUrl"=c.website AND e.audit->>'action'='outdoor_official_site_recovered'
      AND e.audit->'cycle'=to_jsonb(i.cycle) AND e.audit->'revision'=to_jsonb(i.revision)
      AND e.audit->'siteUpdatedMs'=to_jsonb((extract(epoch FROM c."updatedAt")*1000)::bigint)
      AND e.audit->'monitoringProofRecorded'='false'::jsonb
      AND c."updatedAt"<=${before} AND e."occurredAt"<=${before} AND e."occurredAt"> ${new Date(+before-86400000)}
      AND d."sourceUrl"=c.website AND d.status='NEEDS_REVIEW' AND d."createdAt"<=${before}
      AND d.evidence->>'learnedFrom'='outdoor-exact-place-website' AND d.evidence->'cycle'=to_jsonb(i.cycle)
      AND d.evidence @> '{"publicPageIdentityMatched":true,"calendarVerified":false}'::jsonb
    LIMIT 1`;
  return e?.matched===true;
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

// A polling timeout is not a result. Keep only the identity of the job
// launched after the named, official site was checked. A verification row
// can be reused for another run, so the id alone is insufficient.
export const cpsTimeout=cpsCheck.omit({observed:true}).extend({
  type:z.literal("cps-access-timeout"),created:z.number().int().positive(),
}).strict();
export type CpsTimeout=z.infer<typeof cpsTimeout>;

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
  if(r.data.readerVersion==="cps-rendered-v2" && cpsSearchRoot(r.data.pageUrl)===venue.detectedBookingUrl &&
      r.data.status==="ACCESS_CHALLENGE") return "READER_ACCESS_CHALLENGE";
}

// Read the database clock after loading the signed result. A desktop clock
// behind the server can otherwise make a newly committed result look future
// dated. Never extend a lease or relax the expiry check to compensate.
async function cpsReadTime(db:Pick<PrismaClient,"$queryRaw">) {
  const [clock]=await db.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS "now"`.catch(()=>[]);
  if(clock?.now instanceof Date && Number.isFinite(+clock.now))return clock.now;
}

export async function readCpsBarrier(db:Pick<PrismaClient,"$queryRaw">,
    venue:Parameters<typeof signedCpsBarrier>[0],job:Parameters<typeof signedCpsBarrier>[1],
    check:CpsCheck,before:Date) {
  const now=await cpsReadTime(db);
  if(!now)return;
  const reason=signedCpsBarrier(venue,job,check,before,now);
  if(reason)return {reason,checked:+now} as const;
}

// The parent can forward a job identity, never a calendar result. A reused
// verification key may now point to a completely different request.
export function readCpsTimeouts(raw:string|undefined,selected:readonly string[]) {
  const pending=new Map<string,CpsTimeout>();
  if(!raw)return pending;
  if(raw.length>6000)throw Error("Oversized calendar review");
  for(const row of z.array(cpsTimeout).max(5).parse(JSON.parse(raw))) {
    if(!selected.includes(row.courseId) || pending.has(row.courseId))throw Error("Calendar selection changed");
    pending.set(row.courseId,row);
  }
  return pending;
}

async function newestCpsJob(db:Pick<Prisma.TransactionClient,"localReaderJob">,
    venue:Parameters<typeof signedCpsBarrier>[0], receipt:CpsTimeout, before:Date) {
  const key=venue.detectedBookingUrl && getLocalReaderCourseKey(venue.detectedBookingUrl);
  if(venue.family!=="CPS" || !key || !isDynamicCpsCourseKey(key) ||
      receipt.incidentId!==venue.incidentId || receipt.revision!==venue.revision ||
      receipt.cycle!==venue.cycle || receipt.courseId!==venue.id || receipt.updated!==+venue.updatedAt ||
      receipt.since<+before || receipt.since<receipt.updated || receipt.created<receipt.since) return;
  // Select the newest assignment regardless of outcome. A pending, replaced
  // or failed assignment must supersede an older successful read.
  const job=await db.localReaderJob.findFirst({
    where:{courseId:venue.id,purpose:"COURSE_VERIFICATION",teeSearchId:null,players:2,
      createdAt:{gte:new Date(receipt.since)}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],
  });
  if(!job || job.id!==receipt.jobId || +job.createdAt!==receipt.created || job.courseKey!==key ||
      job.targetDate!==receipt.targetDate || job.sourceContext!==null ||
      job.verificationKey!==createLocalReaderCourseVerificationKey(venue.id,receipt.targetDate,2) ||
      job.requiredCapabilityKey!=="CPS_RENDERED" || job.requiredParserVersion!==1 ||
      job.bookingUrl!==venue.detectedBookingUrl+"onlineresweb/search-teetime")return;
  return job;
}

// A timeout may finish while the parent is busy with another course.
// Validate again after the official link check and inside the transaction.
export async function lateCpsCalendar(db:Pick<Prisma.TransactionClient,"localReaderJob">,
    venue:Parameters<typeof signedCpsBarrier>[0] & {name:string}, receipt:CpsTimeout, day:string, now:Date) {
  if(day!==receipt.targetDate || !(receipt.created<=+now && +now-receipt.since<=15*60000))return;
  const since=new Date(receipt.since);
  const job=await newestCpsJob(db,venue,receipt,since);
  if(job && signedCpsCalendar(venue,job,day,since,now))return job;
}

// A verified answer can interrupt only its own cooldown. Preserve the
// original ledger until the child finishes, including on a failed lookup.
export async function returningCpsCalendars(db:Pick<Prisma.TransactionClient,"localReaderJob">,
    courses:readonly (Parameters<typeof lateCpsCalendar>[1] & {lateRead:boolean})[],
    prior:Record<string,Attempt>,now:Date) {
  const returning=new Map<string,CpsTimeout>(),unread=new Set<string>();
  const selectionPrior={...prior};
  const day=new Date(+now+86400000).toISOString().slice(0,10);
  for(const c of courses) {
    if(!c.lateRead || c.family!=="CPS" || !prior[c.id]?.pendingCps)continue;
    const row=cpsTimeout.safeParse(prior[c.id].pendingCps);
    if(!row.success)continue;
    try {
      if(await lateCpsCalendar(db,c,row.data,day,now)) {
        returning.set(c.id,row.data);
        delete selectionPrior[c.id];
      }
    } catch {
      unread.add(c.id);
      console.warn("Late calendar lookup deferred for one course.");
    }
  }
  return {returning,unread,selectionPrior};
}

export async function reconcileCpsTimeout(db:Pick<PrismaClient,"$queryRaw"|"localReaderJob">,
    venue:Parameters<typeof signedCpsBarrier>[0] & {name?:string}, receipt:CpsTimeout, before:Date) {
  const job=await newestCpsJob(db,venue,receipt,before);
  if(!job)return;
  // A reset verification row can still carry the old JSON. Ignore it until
  // the current generation has its own completion and expiry.
  if((job.status==="PENDING" || job.status==="LEASED") && !job.completedAt && !job.resultExpiresAt &&
      !job.readerVersion)
    return {state:"pending"} as const;
  if(!job.claimedAt || job.claimedAt<job.createdAt || !job.completedAt || job.completedAt>=job.jobExpiresAt)return;
  const check:CpsCheck={...receipt,type:"cps-access-observation",observed:+job.claimedAt};
  const now=await cpsReadTime(db);
  if(!now)return;
  const reason=signedCpsBarrier(venue,job,check,before,now);
  if(reason)return {state:"observed",reason,checked:+now,job:job.id,observed:+job.claimedAt,url:job.bookingUrl} as const;
  if(venue.name && signedCpsCalendar({...venue,name:venue.name},job,receipt.targetDate,
    new Date(receipt.since),now))return {state:"calendar"} as const;
}
