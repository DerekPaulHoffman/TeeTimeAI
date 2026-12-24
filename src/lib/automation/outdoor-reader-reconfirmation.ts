import { Prisma } from "@prisma/client";
import { z } from "zod";
import { ensureReaderPair, type ReaderPairInput } from "@/lib/local-reader/reader-pair";
import { getLocalReaderCourseKey } from "@/lib/local-reader/course-key";
import { getCourseLocalDate, addIsoDateDays } from "@/lib/courses/inventory-horizon";
import { buildCourseSupportProviderSnapshotFingerprint } from "./course-support-provider-fingerprint";
import { acquireCourseMonitoringWriteLockInTransaction } from "./course-monitoring";
import { verificationTime } from "./rental-verification-writes";

export const outdoorReaderReconfirmationVersion="outdoor-reader-reconfirmation-v1";
export const outdoorReaderReconfirmed="outdoor_reader_reconfirmed";
export const outdoorReaderReconfirmationHorizon=40*60_000;
const prefix="outdoor-reader-reconfirmation-";
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const sha=z.string().regex(/^[a-f0-9]{40}$/);
const id=z.string().min(1).max(128);
const iso=z.iso.datetime();
export const outdoorReaderReconfirmationSchema=z.object({
  schemaVersion:z.literal(1),courseId:id,requestId:id,incidentId:id,cycle:z.number().int().positive(),
  incidentRevision:z.number().int().nonnegative(),monitoringRevision:z.number().int().nonnegative(),
  courseUpdatedAt:iso,sourceFingerprint:hash,bookingUrl:z.url(),targetDate:z.iso.date(),players:z.number().int().min(1).max(4),
  runtime:sha,notBefore:iso,deadlineAt:iso,legacyCompletedAt:iso,
  checkedAt:iso.optional(),outcome:z.enum(["MATCH_FOUND","NO_MATCH"]).optional(),
  observations:z.tuple([z.object({jobId:id,observedAt:iso}).strict(),z.object({jobId:id,observedAt:iso}).strict()]).optional(),
  readerVersion:z.string().min(1).max(100).optional(),availabilityCount:z.number().int().min(0).max(500).optional(),
  failure:z.enum(["EXPIRED","SUPERSEDED","READER_TERMINAL","INVALID_PAIR"]).optional(),
}).strict();
type Audit=z.infer<typeof outdoorReaderReconfirmationSchema>;
type Database=Pick<Prisma.DefaultPrismaClient,"$queryRaw"|"$transaction">;
const include={course:{include:{supportIncident:true,monitoringStatus:true,
  preferences:{where:{teeSearch:{status:{in:["ACTIVE","PAUSED"] as ("ACTIVE"|"PAUSED")[]}}},
    select:{teeSearch:{select:{status:true,checkStatus:true,trafficClass:true,date:true}}},take:11},
  offerings:{select:{active:true,kind:true,publicAccessStatus:true}},
  discoveryJobs:{where:{activeTargetKey:{not:null}},take:1},
  supportBatchIncidents:{where:{batch:{status:{in:["CLAIMED","IMPLEMENTING","VERIFYING"] as ("CLAIMED"|"IMPLEMENTING"|"VERIFYING")[]},completedAt:null}},take:1},
  supportVerificationRequests:{where:{status:{in:["QUEUED","CHECKING","RETRYABLE_FAILED"] as ("QUEUED"|"CHECKING"|"RETRYABLE_FAILED")[]}},orderBy:{deadlineAt:"desc" as const},take:1},
}},batchIncident:{include:{batch:{include:{searchDispatches:{take:1}}}}}} as const;
type Candidate=Prisma.CourseSupportVerificationRequestGetPayload<{include:typeof include}>;
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
const time=(value:unknown):value is Date=>value instanceof Date&&Number.isFinite(+value);

function validCandidate(r:Candidate,now:Date) {
  const c=r.course,i=c.supportIncident,m=c.monitoringStatus,e=object(r.evidence),b=r.batchIncident.batch,p=object(r.batchIncident.proofSnapshot);
  const observed=Date.parse(String(e.observedAt));
  const today=getCourseLocalDate(now,c.timeZone);
  const noDemand=c.preferences.length<=10 && c.preferences.every(({teeSearch:t})=>t.status==="PAUSED" &&
    t.checkStatus==="STOPPED" && t.trafficClass==="TEST" && time(t.date) && t.date.toISOString().slice(0,10)<today);
  return r.status==="SUCCEEDED" && ["MATCH_FOUND","NO_MATCH"].includes(r.outcome??"") && time(r.completedAt) &&
    +r.completedAt>=+now-7*86400000 && r.completedAt<=now && sha.safeParse(r.releaseSha).success && r.runtimeVersion===r.releaseSha &&
    c.isPublic===true && !!c.detectedBookingUrl && ["AUTOMATIC","LOCAL_READER_ONLY"].includes(c.monitoringMode) &&
    noDemand && c.discoveryJobs.length===0 && c.supportBatchIncidents.length===0 && !c.supportVerificationRequests.some(q=>q.deadlineAt>now) &&
    c.offerings.some(o=>o.active&&o.kind==="OUTDOOR"&&o.publicAccessStatus==="PUBLIC") && !c.offerings.some(o=>o.active&&o.kind!=="OUTDOOR") &&
    time(c.updatedAt) && time(r.providerSnapshotAt) && c.updatedAt<=r.providerSnapshotAt &&
    !!i && i.id===r.batchIncident.incidentId && i.courseId===r.courseId && i.cycle===r.batchIncident.cycle &&
    i.status==="RESOLVED" && i.resolution==="MONITORING_RESTORED" && i.decisionAt===null && i.decisionActorId===null &&
    i.activeBatchId===null && i.activeRealSearchCount===0 && time(i.resolvedAt) && i.resolvedAt<=now &&
    !!m && m.state==="HEALTHY" && time(m.lastSuccessfulAt) && +m.lastSuccessfulAt>=observed && (!m.lastFailureAt||+m.lastFailureAt<observed) &&
    r.batchIncident.result==="RESTORED" && time(r.batchIncident.verifiedAt) && r.batchIncident.verifiedAt>=r.completedAt &&
    ["SUCCEEDED","PARTIAL"].includes(b.status) && time(b.completedAt) && b.completedAt<=now && b.releaseSha===r.releaseSha && b.searchDispatches.length===0 &&
    e.schemaVersion===1 && e.readerPair===undefined && e.kind==="PROVIDER_VERIFICATION" && e.providerExecution===true && e.runtimeVersion===r.releaseSha && e.releaseSha===r.releaseSha &&
    typeof e.adapterKey==="string" && e.adapterKey.startsWith("LOCAL_READER:") && e.outcome===r.outcome && Number.isFinite(observed) &&
    observed<=+r.completedAt && e.providerSnapshotFingerprint===r.providerSnapshotFingerprint &&
    p.kind==="PROVIDER_VERIFICATION" && p.providerExecution===true && p.runtimeVersion===r.releaseSha && p.outcome===r.outcome &&
    p.observedAt===e.observedAt && p.providerSnapshotFingerprint===r.providerSnapshotFingerprint &&
    r.providerSnapshotFingerprint===buildCourseSupportProviderSnapshotFingerprint(c);
}

// Closed successful detached requests only. Terminal checkpoints are excluded
// before LIMIT, so old receipts cannot monopolize this bounded scheduled lane.
function scope(now:Date,requestId?:string) {
  return Prisma.sql`
    select r.id,r."courseId" from "CourseSupportVerificationRequest" r
    join "CourseSupportBatchIncident" bi on bi.id=r."batchIncidentId" and bi."courseId"=r."courseId"
    join "CourseSupportBatch" b on b.id=bi."batchId"
    join "Course" c on c.id=r."courseId"
    join "CourseSupportIncident" i on i.id=bi."incidentId" and i."courseId"=c.id and i.cycle=bi.cycle
    join "CourseMonitoringStatus" m on m."courseId"=c.id
    left join "AutomationRun" a on a.id=${prefix}||r.id
    where r.status='SUCCEEDED' and r.outcome in ('MATCH_FOUND','NO_MATCH')
      and r."completedAt" between ${new Date(+now-7*86400000)} and ${now}
      and bi.result='RESTORED' and b.status in ('SUCCEEDED','PARTIAL') and b."completedAt"<=${now}
      and c."isPublic" and c."updatedAt"<=r."providerSnapshotAt" and c."detectedBookingUrl" is not null
      and m.state='HEALTHY' and i.status='RESOLVED' and i.resolution='MONITORING_RESTORED'
      and i."activeRealSearchCount"=0 and i."activeBatchId" is null
      and i."decisionAt" is null and i."decisionActorId" is null
      and r.evidence->>'kind'='PROVIDER_VERIFICATION' and r.evidence->'providerExecution'='true'::jsonb
      and r.evidence->>'adapterKey' like 'LOCAL_READER:%'
      and not(r.evidence ? 'readerPair')
      and (a.id is null or (a.status='RUNNING' and a."promptVersion"=${outdoorReaderReconfirmationVersion}))
      and not exists(select from "LocalReaderJob" j where j."courseId"=c.id
        and j."sourceContext"->>'kind'='READER_PAIR_V1' and j."sourceContext"->>'mode'='active'
        and j."sourceContext"->>'requestId'=r.id)
      and not exists(select from "CoursePreference" p join "TeeSearch" t on t.id=p."teeSearchId"
        where p."courseId"=c.id and t.status in ('ACTIVE','PAUSED') and not
          (t.status='PAUSED' and t."checkStatus"='STOPPED' and t."trafficClass"='TEST'
            and t.date<(${now}::timestamptz at time zone c."timeZone")::date))
      and exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind='OUTDOOR' and o."publicAccessStatus"='PUBLIC')
      and not exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind!='OUTDOOR')
      and not exists(select from "CourseDiscoveryJob" j where j."courseId"=c.id and j."activeTargetKey" is not null)
      and not exists(select from "CourseSupportVerificationRequest" live where live."courseId"=c.id
        and live.status in ('QUEUED','CHECKING','RETRYABLE_FAILED') and live."deadlineAt">${now})
      and not exists(select from "LocalReaderJob" live where live."courseId"=c.id
        and live.status in ('PENDING','LEASED') and live."jobExpiresAt">${now}
        and not coalesce(live."sourceContext"->>'kind'='READER_PAIR_V1'
          and live."sourceContext"->>'mode'='retrospective' and live."sourceContext"->>'requestId'=r.id,false))
      and not exists(select from "AutomationRun" d where d.status='RUNNING'
        and d."promptVersion"='course-support-course-dispatch-v1' and d.audit->'target'->>'courseId'=c.id)
      ${requestId?Prisma.sql`and r.id=${requestId}`:Prisma.empty}
    order by (a.status='RUNNING') desc nulls last,r."completedAt",r.id limit 2`;
}
async function candidate(tx:Pick<Prisma.TransactionClient,"$queryRaw"|"courseSupportVerificationRequest">,requestId:string,now:Date) {
  if(!(await tx.$queryRaw<{id:string}[]>(scope(now,requestId))).some(r=>r.id===requestId)) return null;
  const r=await tx.courseSupportVerificationRequest.findUnique({where:{id:requestId},include});
  return r&&validCandidate(r,now)?r:null;
}
/** Read-only preflight; never reserves or queues a browser job. */
export async function inspectLegacyOutdoorReaderReconfirmation(db:Pick<Prisma.TransactionClient,"$queryRaw"|"courseSupportVerificationRequest">,
  requestId:string,now=new Date()) {
  const r=await candidate(db,requestId,now);
  return r?{requestId:r.id,courseId:r.courseId,bookingUrl:r.course.detectedBookingUrl,
    sourceFingerprint:r.providerSnapshotFingerprint,legacyCompletedAt:r.completedAt!.toISOString()}:null;
}
function binding(r:Candidate,a:Audit) {
  return r.id===a.requestId && r.players===a.players && r.completedAt!.toISOString()===a.legacyCompletedAt &&
    r.courseId===a.courseId && r.course.updatedAt.toISOString()===a.courseUpdatedAt &&
    r.providerSnapshotFingerprint===a.sourceFingerprint && r.course.detectedBookingUrl===a.bookingUrl &&
    r.course.supportIncident!.id===a.incidentId && r.course.supportIncident!.cycle===a.cycle &&
    r.course.supportIncident!.revision===a.incidentRevision && r.course.monitoringStatus!.revision===a.monitoringRevision;
}

/** No incident/source/search mutation. Only bounded, versioned proof receipts.
 * Provider work always runs after the short ownership transaction has ended. */
export async function reconfirmLegacyOutdoorReaders(db:Database,runtime:string,enabled=()=>true,
  pair:(input:ReaderPairInput)=>ReturnType<typeof ensureReaderPair>=ensureReaderPair) {
  if(!sha.safeParse(runtime).success||!enabled()) return;
  // Pending checkpoints must be settled even after their source, owner or
  // seven-day admission window changes. They cannot depend on the new-work gate.
  const pending=await db.$queryRaw<{id:string;courseId:string}[]>`
    /* outdoor_reader_reconfirmation_pending */
    select a.audit->>'requestId' id,a.audit->>'courseId' as "courseId" from "AutomationRun" a
    where a."promptVersion"=${outdoorReaderReconfirmationVersion} and a.status='RUNNING'
      and a.id=${prefix}||(a.audit->>'requestId') and a.audit->>'courseId' is not null
    order by a."startedAt",a.id limit 2`;
  const fresh=pending.length<2?await db.$queryRaw<{id:string;courseId:string}[]>(scope(new Date())):[];
  if([pending,fresh].some(rows=>rows.length>2||new Set(rows.map(r=>r.id)).size!==rows.length||
      rows.some(r=>!id.safeParse(r.id).success||!id.safeParse(r.courseId).success))) throw Error("Reader reconfirmation queue unavailable");
  const rows=[...pending,...fresh.filter(r=>!pending.some(p=>p.id===r.id))].slice(0,2);
  if(rows.length>2 || new Set(rows.map(r=>r.id)).size!==rows.length) throw Error("Reader reconfirmation queue unavailable");
  for(const row of rows) {
    if(!enabled()) return;
    const checkpointId=prefix+row.id;
    const audit=await db.$transaction(async tx=>{
      await acquireCourseMonitoringWriteLockInTransaction(tx,row.courseId);
      const now=await verificationTime(tx),saved=await tx.automationRun.findUnique({where:{id:checkpointId}});
      if(saved && (saved.status!=="RUNNING"||saved.promptVersion!==outdoorReaderReconfirmationVersion)) return null;
      const r=await candidate(tx,row.id,now);
      const rejectNew=()=>tx.automationRun.create({data:{id:checkpointId,promptVersion:outdoorReaderReconfirmationVersion,runtimeVersion:runtime,
        auditSchemaVersion:1,startedAt:now,completedAt:now,status:"FAILED",outcome:"reader_reconfirmation_ineligible",
        audit:{schemaVersion:1,requestId:row.id,courseId:row.courseId,checkedAt:now.toISOString(),failure:"SUPERSEDED"}}});
      if(saved) {
        const parsed=outdoorReaderReconfirmationSchema.safeParse(saved.audit);
        if(!parsed.success || !r || !binding(r,parsed.data) || parsed.data.runtime!==runtime || saved.runtimeVersion!==runtime ||
            Date.parse(parsed.data.notBefore)!==+saved.startedAt ||
            Date.parse(parsed.data.deadlineAt)!==Date.parse(parsed.data.notBefore)+outdoorReaderReconfirmationHorizon ||
            Date.parse(parsed.data.deadlineAt)<=+now) {
          await tx.automationRun.updateMany({where:{id:checkpointId,status:"RUNNING"},data:{status:"FAILED",completedAt:now,
            outcome:"reader_reconfirmation_superseded"}});
          return null;
        }
        return parsed.data;
      }
      if(!r || !getLocalReaderCourseKey(r.course.detectedBookingUrl)) {
        // A source that failed its locked preflight is never a proof. Record
        // its one-shot failure so an ineligible head cannot starve later work.
        await rejectNew();
        return null;
      }
      const today=getCourseLocalDate(now,r.course.timeZone);
      const targetDate=r.targetDateLocal<today?addIsoDateDays(today,1):r.targetDateLocal;
      if(!z.iso.date().safeParse(targetDate).success || targetDate>addIsoDateDays(today,7)) {await rejectNew();return null;}
      const a=outdoorReaderReconfirmationSchema.parse({schemaVersion:1,courseId:r.courseId,requestId:r.id,
        incidentId:r.course.supportIncident!.id,cycle:r.batchIncident.cycle,incidentRevision:r.course.supportIncident!.revision,
        monitoringRevision:r.course.monitoringStatus!.revision,courseUpdatedAt:r.course.updatedAt.toISOString(),
        sourceFingerprint:r.providerSnapshotFingerprint,bookingUrl:r.course.detectedBookingUrl,targetDate,players:r.players,
        runtime,notBefore:now.toISOString(),deadlineAt:new Date(+now+outdoorReaderReconfirmationHorizon).toISOString(),legacyCompletedAt:r.completedAt!.toISOString()});
      await tx.automationRun.create({data:{id:checkpointId,promptVersion:outdoorReaderReconfirmationVersion,runtimeVersion:runtime,
        auditSchemaVersion:1,startedAt:now,heartbeatAt:now,status:"RUNNING",outcome:"reader_reconfirmation_pending",audit:a}});
      return a;
    },{isolationLevel:"Serializable",timeout:10000});
    if(!audit || !enabled()) continue;
    const result=await pair({courseId:audit.courseId,bookingUrl:audit.bookingUrl,targetDate:audit.targetDate,players:audit.players,
      runtime,requestId:audit.requestId,fingerprint:audit.sourceFingerprint,notBefore:new Date(audit.notBefore),mode:"retrospective"}).catch(()=>null);
    if(!enabled()) return;
    if(!result || result.status==="PENDING") continue;
    await db.$transaction(async tx=>{
      await acquireCourseMonitoringWriteLockInTransaction(tx,row.courseId);
      const now=await verificationTime(tx),r=await candidate(tx,row.id,now);
      const first=result.status==="COMPLETED"?result.firstObservedAt:null,second=result.status==="COMPLETED"?result.observedAt:null;
      const valid=result.status==="COMPLETED" && !!r && binding(r,audit) && Date.parse(audit.deadlineAt)>+now &&
        result.firstId!==result.secondId && id.safeParse(result.firstId).success && id.safeParse(result.secondId).success &&
        time(first)&&time(second)&&+first>=Date.parse(audit.notBefore)&&+first<+second&&+second<=+now+5000 && result.slots.length<=500;
      const final=valid&&result.status==="COMPLETED"?outdoorReaderReconfirmationSchema.parse({...audit,checkedAt:now.toISOString(),
        outcome:result.slots.length?"MATCH_FOUND":"NO_MATCH",availabilityCount:result.slots.length,readerVersion:result.readerVersion,
        observations:[{jobId:result.firstId,observedAt:result.firstObservedAt.toISOString()},{jobId:result.secondId,observedAt:result.observedAt.toISOString()}]}):
        {...audit,checkedAt:now.toISOString(),failure:!r||!binding(r,audit)?"SUPERSEDED":result.status==="TERMINAL"?"READER_TERMINAL":"INVALID_PAIR"};
      await tx.automationRun.updateMany({where:{id:checkpointId,promptVersion:outdoorReaderReconfirmationVersion,status:"RUNNING",runtimeVersion:runtime},
        data:{status:valid?"COMPLETED":"FAILED",completedAt:now,outcome:valid?outdoorReaderReconfirmed:"reader_reconfirmation_failed",audit:final}});
    },{isolationLevel:"Serializable",timeout:10000});
  }
}
