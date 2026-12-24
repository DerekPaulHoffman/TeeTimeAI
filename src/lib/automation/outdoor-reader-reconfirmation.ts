import { Prisma } from "@prisma/client";
import { z } from "zod";
import { ensureReaderPair, signedGroupReaderError, type ReaderPairInput } from "@/lib/local-reader/reader-pair";
import { getLocalReaderCourseKey } from "@/lib/local-reader/course-key";
import { getCourseLocalDate, addIsoDateDays } from "@/lib/courses/inventory-horizon";
import { getBookingWindowForTargetDate, MAX_BOOKING_WINDOW_DAYS_AHEAD } from "@/lib/courses/booking-window";
import { buildCourseSupportProviderSnapshotFingerprint } from "./course-support-provider-fingerprint";
import { acquireCourseMonitoringWriteLockInTransaction } from "./course-monitoring";
import { rentalWrites, verificationTime } from "./rental-verification-writes";

export const outdoorReaderReconfirmationVersion="outdoor-reader-reconfirmation-v1";
export const outdoorReaderReconfirmed="outdoor_reader_reconfirmed";
export const outdoorReaderReconfirmationHorizon=40*60_000;
const prefix="outdoor-reader-reconfirmation-";
const datePrefix="outdoor-reader-date-";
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
  priorReaderError:z.object({ jobId:id,targetDate:z.iso.date(),observedAt:iso }).strict().optional(),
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
    select r.id,r."courseId",coalesce(a.status='FAILED',false) as "anotherDate" from "CourseSupportVerificationRequest" r
    join "CourseSupportBatchIncident" bi on bi.id=r."batchIncidentId" and bi."courseId"=r."courseId"
    join "CourseSupportBatch" b on b.id=bi."batchId"
    join "Course" c on c.id=r."courseId"
    join "CourseSupportIncident" i on i.id=bi."incidentId" and i."courseId"=c.id and i.cycle=bi.cycle
    join "CourseMonitoringStatus" m on m."courseId"=c.id
    left join "AutomationRun" a on a.id=${prefix}||r.id
    left join "AutomationRun" followup on followup.id=${datePrefix}||r.id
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
      and (a.id is null or (a.status='RUNNING' and a."promptVersion"=${outdoorReaderReconfirmationVersion})
        or (a.status='FAILED' and a."promptVersion"=${outdoorReaderReconfirmationVersion}
          and a.outcome='reader_reconfirmation_failed' and a.audit->>'failure'='READER_TERMINAL'
          and r.evidence->>'adapterKey'='LOCAL_READER:MEMBERSPORTS' and (followup.id is null or followup.status='RUNNING')
          and exists(select from "LocalReaderJob" error_job where error_job."courseId"=c.id
            and error_job."sourceContext"->>'kind'='READER_PAIR_V1' and error_job."sourceContext"->>'step'='FIRST'
            and error_job."sourceContext"->>'mode'='retrospective' and error_job."sourceContext"->>'requestId'=r.id
            and error_job."sourceContext"->>'notBefore'=a.audit->>'notBefore' and error_job.result->>'status'='READER_ERROR')))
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

type Selected = { id: string; courseId: string; anotherDate?: boolean };

async function groupFallback(tx: Prisma.TransactionClient, r: Candidate, now: Date) {
  const prior = await tx.automationRun.findUnique({ where: { id: prefix + r.id } });
  if (!prior || prior.status !== "FAILED" || prior.promptVersion !== outdoorReaderReconfirmationVersion ||
      prior.outcome !== "reader_reconfirmation_failed" || !prior.completedAt || prior.completedAt > now) return null;
  const parsed = outdoorReaderReconfirmationSchema.safeParse(prior.audit);
  if (!parsed.success) return null;
  const a = parsed.data;
  if (!binding(r, a) || a.priorReaderError || a.failure !== "READER_TERMINAL" ||
      prior.runtimeVersion !== a.runtime || prior.startedAt.toISOString() !== a.notBefore ||
      a.checkedAt !== prior.completedAt.toISOString() || +prior.completedAt >= Date.parse(a.deadlineAt) ||
      Date.parse(a.deadlineAt) - Date.parse(a.notBefore) !== outdoorReaderReconfirmationHorizon ||
      object(r.evidence).adapterKey !== "LOCAL_READER:MEMBERSPORTS" || !getLocalReaderCourseKey(a.bookingUrl)?.startsWith("membersports:")) return null;
  const priorReaderError = await signedGroupReaderError(tx, {
    requestId: r.id, courseId: r.courseId, targetDate: a.targetDate, bookingUrl: a.bookingUrl, players: r.players,
    runtime: a.runtime, fingerprint: a.sourceFingerprint, notBefore: new Date(a.notBefore), mode: "retrospective",
  }, r.course, prior.completedAt);
  if (!priorReaderError) return null;
  // Only a detached diagnostic. Avoid both a nearly exhausted day and
  // the immediately following date, which can also be closed. Respect any
  // shorter published window and never change a golfer's requested date.
  const today = getCourseLocalDate(now, r.course.timeZone);
  const windowDays = r.course.bookingWindowDaysAhead ?? 2;
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > MAX_BOOKING_WINDOW_DAYS_AHEAD) return null;
  let targetDate = addIsoDateDays(today, Math.min(2, windowDays));
  if ((getBookingWindowForTargetDate(targetDate, r.course)?.opensAt.getTime() ?? 0) > +now) {
    targetDate = addIsoDateDays(targetDate, -1);
  }
  if (targetDate <= today) return null;
  if (targetDate <= a.targetDate || targetDate > addIsoDateDays(a.targetDate, 7)) return null;
  return { priorReaderError, targetDate };
}

/** No incident/source/search mutation. Only bounded, versioned proof receipts.
 * Provider work always runs after the short ownership transaction has ended. */
export async function reconfirmLegacyOutdoorReaders(db:Database,runtime:string,enabled=()=>true,
  pair:(input:ReaderPairInput)=>ReturnType<typeof ensureReaderPair>=ensureReaderPair) {
  if(!sha.safeParse(runtime).success||!enabled()) return;
  // Pending checkpoints must be settled even after their source, owner or
  // seven-day admission window changes. They cannot depend on the new-work gate.
  const pending=await db.$queryRaw<Selected[]>`
    /* outdoor_reader_reconfirmation_pending */
    select a.audit->>'requestId' id,a.audit->>'courseId' as "courseId",
      a.id=${datePrefix}||(a.audit->>'requestId') as "anotherDate" from "AutomationRun" a
    where a."promptVersion"=${outdoorReaderReconfirmationVersion} and a.status='RUNNING'
      and a.id in (${prefix}||(a.audit->>'requestId'),${datePrefix}||(a.audit->>'requestId')) and a.audit->>'courseId' is not null
    order by a."startedAt",a.id limit 2`;
  const fresh=pending.length<2?await db.$queryRaw<Selected[]>(scope(new Date())):[];
  if([pending,fresh].some(rows=>rows.length>2||new Set(rows.map(r=>r.id)).size!==rows.length||
      rows.some(r=>!id.safeParse(r.id).success||!id.safeParse(r.courseId).success))) throw Error("Reader reconfirmation queue unavailable");
  const rows=[...pending,...fresh.filter(r=>!pending.some(p=>p.id===r.id))].slice(0,2);
  if(rows.length>2 || new Set(rows.map(r=>r.id)).size!==rows.length) throw Error("Reader reconfirmation queue unavailable");
  // Reacquire ownership and reread the source on a serialization conflict.
  // Only replay rolled-back database work. Never repeat a provider call here.
  const retry = rentalWrites();
  let deferred = false;
  const write = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
    retry(async () => enabled() ? db.$transaction(work, {isolationLevel:"Serializable",timeout:10000}) : null)
      .catch(() => { deferred = true; return null; });
  for(const row of rows) {
    if(!enabled()) return;
    const checkpointId=(row.anotherDate ? datePrefix : prefix)+row.id;
    const audit=await write(async tx=>{
      await acquireCourseMonitoringWriteLockInTransaction(tx,row.courseId);
      const now=await verificationTime(tx),saved=await tx.automationRun.findUnique({where:{id:checkpointId}});
      if(saved && (saved.status!=="RUNNING"||saved.promptVersion!==outdoorReaderReconfirmationVersion)) return null;
      const r=await candidate(tx,row.id,now);
      const rejectNew=()=>tx.automationRun.create({data:{id:checkpointId,promptVersion:outdoorReaderReconfirmationVersion,runtimeVersion:runtime,
        auditSchemaVersion:1,startedAt:now,completedAt:now,status:"FAILED",outcome:"reader_reconfirmation_ineligible",
        audit:{schemaVersion:1,requestId:row.id,courseId:row.courseId,checkedAt:now.toISOString(),failure:"SUPERSEDED"}}});
      const alternate = row.anotherDate && r ? await groupFallback(tx, r, saved?.startedAt ?? now) : null;
      if(saved) {
        const parsed=outdoorReaderReconfirmationSchema.safeParse(saved.audit);
        if(!parsed.success || !r || !binding(r,parsed.data) || parsed.data.runtime!==runtime || saved.runtimeVersion!==runtime ||
            (row.anotherDate ? !alternate || parsed.data.targetDate!==alternate.targetDate ||
              parsed.data.priorReaderError?.jobId!==alternate.priorReaderError.jobId ||
              parsed.data.priorReaderError.observedAt!==alternate.priorReaderError.observedAt ||
              parsed.data.priorReaderError.targetDate!==alternate.priorReaderError.targetDate : !!parsed.data.priorReaderError) ||
            Date.parse(parsed.data.notBefore)!==+saved.startedAt ||
            Date.parse(parsed.data.deadlineAt)!==Date.parse(parsed.data.notBefore)+outdoorReaderReconfirmationHorizon ||
            Date.parse(parsed.data.deadlineAt)<=+now) {
          await tx.automationRun.updateMany({where:{id:checkpointId,status:"RUNNING"},data:{status:"FAILED",completedAt:now,
            outcome:"reader_reconfirmation_superseded"}});
          return null;
        }
        return parsed.data;
      }
      if(!r || (row.anotherDate && !alternate) || !getLocalReaderCourseKey(r.course.detectedBookingUrl)) {
        // A source that failed its locked preflight is never a proof. Record
        // its one-shot failure so an ineligible head cannot starve later work.
        await rejectNew();
        return null;
      }
      const today=getCourseLocalDate(now,r.course.timeZone);
      const targetDate=alternate?.targetDate ?? (r.targetDateLocal<today?addIsoDateDays(today,1):r.targetDateLocal);
      if(!z.iso.date().safeParse(targetDate).success || targetDate>addIsoDateDays(today,7)) {await rejectNew();return null;}
      const a=outdoorReaderReconfirmationSchema.parse({schemaVersion:1,courseId:r.courseId,requestId:r.id,
        incidentId:r.course.supportIncident!.id,cycle:r.batchIncident.cycle,incidentRevision:r.course.supportIncident!.revision,
        monitoringRevision:r.course.monitoringStatus!.revision,courseUpdatedAt:r.course.updatedAt.toISOString(),
        sourceFingerprint:r.providerSnapshotFingerprint,bookingUrl:r.course.detectedBookingUrl,targetDate,players:r.players,
        ...(alternate ? { priorReaderError: alternate.priorReaderError } : {}),
        runtime,notBefore:now.toISOString(),deadlineAt:new Date(+now+outdoorReaderReconfirmationHorizon).toISOString(),legacyCompletedAt:r.completedAt!.toISOString()});
      await tx.automationRun.create({data:{id:checkpointId,promptVersion:outdoorReaderReconfirmationVersion,runtimeVersion:runtime,
        auditSchemaVersion:1,startedAt:now,heartbeatAt:now,status:"RUNNING",outcome:"reader_reconfirmation_pending",audit:a}});
      return a;
    });
    if(!audit || !enabled()) continue;
    const result=await pair({courseId:audit.courseId,bookingUrl:audit.bookingUrl,targetDate:audit.targetDate,players:audit.players,
      runtime,requestId:audit.requestId,fingerprint:audit.sourceFingerprint,notBefore:new Date(audit.notBefore),mode:"retrospective"}).catch(()=>null);
    if(!enabled()) return;
    if(!result || result.status==="PENDING") continue;
    await write(async tx=>{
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
    });
  }
  if (deferred) throw Error("A reader verification write was deferred");
}
