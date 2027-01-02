import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { acquireCourseMonitoringWriteLockInTransaction, getCourseMonitoringEscalationDeadline } from "./course-monitoring";
import { outdoorSourceFacts, validOutdoorSemanticKey } from "./outdoor-source-report";
import { noOutdoorBatch, parkedSourceLeads } from "./outdoor-parked-source";
import { outdoorGolfSource } from "./outdoor-parked-watch";
import { alternateCalendarTab, validOutdoorReviewUrl } from "./outdoor-review-leads";
import { cityWidgetId } from "../local-reader/omaha-profile";
import { directoryFor, latestOmahaDirectoryRead, omahaDirectoryHint, priorOmahaPause } from "../local-reader/outdoor-directory";
import { COURSE_SUPPORT_RESPONDER_PROMPT_VERSION } from "./course-support-responder-policy";

const action = "outdoor_scheduled_review_v1";
const batchSize = 3;

// A retirement already authorized by the course lock has an exact event
// linking this batch, incident, cycle and completion time. Reconcile only
// its stranded run. Never infer a failure from the age of a heartbeat.
async function closeRetiredOwner(tx: Prisma.TransactionClient, batchId?: string) {
  const [owner] = await tx.$queryRaw<{ id: string; thread: string; finished: Date; heartbeat: Date }[]>`
    select a.id, a."ownerThreadId" thread, b."completedAt" finished, a."heartbeatAt" heartbeat
    from "AutomationRun" a
    join "CourseSupportBatch" b on b."ownerAutomationRunId"=a.id
      and b."ownerThreadId"=a."ownerThreadId" and b."baseSha"=a."runtimeVersion"
    join "CourseSupportBatchIncident" e on e."batchId"=b.id
    join "CourseMonitoringEvent" v on v."idempotencyKey"='retry-stale-outdoor-' || b.id
      and v."courseId"=e."courseId" and v."incidentId"=e."incidentId" and v."occurredAt"=b."completedAt"
    where a."promptVersion"=${COURSE_SUPPORT_RESPONDER_PROMPT_VERSION} and a.kind='COURSE_SUPPORT'
      and a.status='RUNNING' and a."completedAt" is null and a.outcome is null
      and a."heartbeatAt"<=b."leaseExpiresAt" and a."startedAt"<=b."leaseExpiresAt"
      and b.status='RETRYABLE_FAILED' and b."completedAt"<=now() at time zone 'utc'
      and b."leaseExpiresAt"<=b."completedAt"-interval '5 minutes'
      and b."releaseSha"=b."baseSha" and b."deployedAt" is not null
      and b."verificationRuntimeHold" is null and b."recheckDispatchedAt" is null
      and b.summary->'plannedPaths'='[]'::jsonb and b.summary->'dispatchSourceSearchRefs'='[]'::jsonb
      and b.summary->'selectionLane'->>'lane'='BACKGROUND' and b.summary ? 'dispatchAssignmentRef'
      and b.summary->'remediation'->'allowUnchangedRuntime'='true'::jsonb
      and ((b."recheckDispatchStartedAt" is null and not (b.summary ? 'recheckDispatch')) or
        (b.summary->'recheckDispatch'->'affectedSearchRefs'='[]'::jsonb and b.summary->'recheckDispatch' @>
          '{"affectedSearchCount":0,"queuedCount":0,"directStartCount":0,
            "detachedVerificationCreatedCount":0,"detachedVerificationPendingCount":0}'::jsonb))
      and e.result='RETRY_SCHEDULED' and e."proofSnapshot" is null and e."postProbeId" is null
      and e."verifiedAt">=b."deployedAt" and e."verifiedAt"<=b."completedAt"
      and v."eventType"='REVALIDATION_REQUESTED' and v.source='COURSE_SUPPORT_RESPONDER'
      and v.audit->>'action'='expired_outdoor_verification' and v.audit->'cycle'=to_jsonb(e.cycle)
      and not exists(select from "CourseSupportBatch" x where x."ownerAutomationRunId"=a.id and x.id<>b.id)
      and not exists(select from "CourseSupportIncident" i where i."activeBatchId"=b.id)
      and not exists(select from "CourseSupportBatchSearch" s where s."batchId"=b.id)
      and not exists(select from "CourseSupportBatchIncident" x where x."batchId"=b.id and x.id<>e.id)
      and not exists(select from "CourseSupportVerificationRequest" q where q."batchIncidentId"=e.id)
      ${batchId ? Prisma.sql`and b.id=${batchId}` : Prisma.empty}
    order by b."completedAt", a.id limit 1 for update of a skip locked`;
  if (!owner) return;
  await tx.automationRun.updateMany({
    where: { id: owner.id, ownerThreadId: owner.thread, heartbeatAt: owner.heartbeat,
      status: "RUNNING", completedAt: null, outcome: null },
    data: { status: "FAILED", completedAt: owner.finished, outcome: "expired_outdoor_verification" },
  });
}

// Only a detached, unchanged release with no dispatch, search, request or
// proof can be retired here. Never import evidence across runtime versions.
export async function retireStaleOutdoorVerification(apply = false) {
  const { withCourseSupportWriteConflictRetry } = await import("./course-support-batches");
  return withCourseSupportWriteConflictRetry(() => prisma.$transaction(async tx => {
    const [r] = await tx.$queryRaw<{
      batch: string; entry: string; incident: string; course: string; name: string;
      cycle: number; stamp: Date; revision:number; leaseExpiresAt:Date; heartbeatAt:Date;
    }[]>`
      select b.id batch, e.id entry, i.id incident, c.id course, c.name, i.cycle,
        b.revision,b."leaseExpiresAt",b."heartbeatAt",
        now() at time zone 'utc' stamp
      from "CourseSupportBatch" b
      join "CourseSupportBatchIncident" e on e."batchId"=b.id
      join "CourseSupportIncident" i on i.id=e."incidentId" and i."activeBatchId"=b.id
      join "Course" c on c.id=i."courseId" and c.id=e."courseId"
      join "CourseMonitoringStatus" m on m."courseId"=c.id
      where b.status='VERIFYING' and b."completedAt" is null
        and b."leaseExpiresAt" <= (now() at time zone 'utc') - interval '5 minutes'
        and b."releaseSha"=b."baseSha" and b."deployedAt" is not null
        and b."verificationRuntimeHold" is null and b."recheckDispatchedAt" is null
        and b.summary->'plannedPaths'='[]'::jsonb and b.summary->'dispatchSourceSearchRefs'='[]'::jsonb
        and b.summary->'selectionLane'->>'lane'='BACKGROUND' and b.summary ? 'dispatchAssignmentRef'
        and b.summary->'remediation'->'allowUnchangedRuntime'='true'::jsonb
        and e.result='STALE_EVIDENCE' and e."proofSnapshot" is null and e."postProbeId" is null
        and e."verifiedIncidentUpdatedAt"=i."updatedAt" and e."verifiedAt" >= b."deployedAt"
        and i.status='AUTO_INVESTIGATING' and m.state='AUTO_INVESTIGATING' and i.cycle=e.cycle
        and i."activeRealSearchCount"=0 and i."engineeringOnly" and c."isPublic"
        and i."decisionAt" is null and i.resolution is null and i."resolvedAt" is null
        and (i."nextAttemptAt" is null or i."nextAttemptAt"<=now() at time zone 'utc')
        and exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind='OUTDOOR')
        and not exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind!='OUTDOOR')
        and not exists(select from "CoursePreference" p join "TeeSearch" t on t.id=p."teeSearchId"
          where p."courseId"=c.id and t.status in ('ACTIVE','PAUSED'))
        and not exists(select from "CourseSupportBatchSearch" s where s."batchId"=b.id)
        and not exists(select from "CourseSupportBatchIncident" x where x."batchId"=b.id and x.id<>e.id)
        and not exists(select from "CourseSupportVerificationRequest" v where v."batchIncidentId"=e.id)
        and not exists(select from "CourseMonitoringEvent" v where v."courseId"=c.id
          and v.audit->>'action'='expired_outdoor_verification' and v."occurredAt">now()-interval '1 day')
      order by b."leaseExpiresAt", b.id limit 1`;
    if (!apply) return r?.name;
    if (!r) {
      await closeRetiredOwner(tx);
      return;
    }
    await acquireCourseMonitoringWriteLockInTransaction(tx, r.course);
    const {recordBatchOwnerGapInTransaction}=await import("./responder-progress-owner-gaps");
    await recordBatchOwnerGapInTransaction(tx,{id:r.batch,revision:r.revision,leaseExpiresAt:r.leaseExpiresAt,
      heartbeatAt:r.heartbeatAt,verificationRuntimeHold:null},r.stamp);
    const message = "Verification expired without a search or provider result. Verify again on the current release.";
    await tx.courseSupportBatch.update({where:{id:r.batch,status:"VERIFYING",completedAt:null,
      leaseExpiresAt:{lte:r.stamp}},data:{status:"RETRYABLE_FAILED",completedAt:r.stamp,revision:{increment:1}}});
    await tx.courseSupportBatchIncident.update({where:{id:r.entry,result:"STALE_EVIDENCE"},
      data:{result:"RETRY_SCHEDULED",message}});
    await tx.courseSupportIncident.update({where:{id:r.incident,activeBatchId:r.batch,cycle:r.cycle},
      data:{activeBatchId:null,nextAttemptAt:r.stamp,nextAction:message,revision:{increment:1}}});
    await tx.courseMonitoringStatus.update({where:{courseId:r.course,state:"AUTO_INVESTIGATING"},
      data:{nextAutomaticAttemptAt:r.stamp,revision:{increment:1}}});
    await tx.courseMonitoringEvent.create({data:{courseId:r.course,incidentId:r.incident,
      eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",occurredAt:r.stamp,
      fromState:"AUTO_INVESTIGATING",toState:"AUTO_INVESTIGATING",message,
      idempotencyKey:`retry-stale-outdoor-${r.batch}`,
      audit:{action:"expired_outdoor_verification",cycle:r.cycle,customerDataIncluded:false}}});
    await closeRetiredOwner(tx, r.batch);
    return r.name;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:15000}), {maxAttempts:2});
}

export async function findExpiredOutdoorAssignment() {
  const [row] = await prisma.$queryRaw<{ id: string }[]>`
    select b.id from "CourseSupportBatch" b
      join "CourseSupportBatchIncident" e on e."batchId"=b.id
      join "CourseSupportIncident" i on i.id=e."incidentId" and i."activeBatchId"=b.id
    where b.status='CLAIMED' and b.revision=0 and b."completedAt" is null
      and b."leaseExpiresAt" <= now() at time zone 'utc'
      and b."verificationRuntimeHold" is null and b."releaseSha" is null and b."deployedAt" is null
      and b.summary->'plannedPaths'='[]'::jsonb and b.summary->'dispatchSourceSearchRefs'='[]'::jsonb
      and b.summary->'selectionLane'->>'lane'='BACKGROUND' and b.summary ? 'dispatchAssignmentRef'
      and e.result='PENDING' and e."proofSnapshot" is null and i."activeRealSearchCount"=0
      and i.status='AUTO_INVESTIGATING' and i.cycle=e.cycle
      and exists(select from "CourseOffering" o where o."courseId"=i."courseId" and o.active and o.kind='OUTDOOR')
      and not exists(select from "CourseOffering" o where o."courseId"=i."courseId" and o.active and o.kind!='OUTDOOR')
      and not exists(select from "CourseSupportVerificationRequest" v where v."batchIncidentId"=e.id)
    order by b."leaseExpiresAt", b.id limit 1`;
  return row?.id;
}
type Review = { id: string; courseId: string; name: string; cycle: number; revision: number;
  monitoringRevision: number; reason: string; now: Date; lead: string | null; evidenceKey:string|null;
  semanticKey:string|null; changedAt:Date|null; newSourceSignal:boolean|null };
type OutdoorReviewLead = {id:string; name:string; cycle:number; url:string; evidenceKey?:string;
  semanticKey?:string; changedAt?:string|null; sourceWebsite?:string};
type ReviewConsumption = {courseId:string; evidenceUrl:string|null; occurredAt:Date; audit:unknown};

// A research hint can survive a pause, a failed read or a provider switch.
// Check the current directory in the admission snapshot before consuming
// the link. A later verifier independently repeats this check before use.
async function currentDirectoryLeads(tx:Prisma.TransactionClient,leads:OutdoorReviewLead[],
  confirmedPauses:Map<OutdoorReviewLead,string|undefined>) {
  if(!leads.length)return leads;
  const courses=await tx.course.findMany({
    where:{id:{in:leads.map(l=>l.id)},providerFamilyKey:"SOURCE_MISSING",detectedBookingUrl:null},
    select:{id:true,name:true,address:true,website:true,updatedAt:true},
  });
  const city=new Map(courses.filter(c=>directoryFor(c)==="omaha").map(c=>[c.id,c]));
  const independent=leads.filter(l=>!city.has(l.id) && cityWidgetId(l.url)===null);
  if(!city.size)return independent;
  const [{now}]=await tx.$queryRaw<{now:Date}[]>`SELECT now() at time zone 'utc' AS now`;
  const read=await latestOmahaDirectoryRead(tx,now);
  if(!read || read.reading.paused || !read.reading.bookingLinks?.length)
    return independent;
  const pause=await priorOmahaPause(tx,read.proof.observed);
  return leads.flatMap(lead=>{
    const c=city.get(lead.id);
    if(!c)return cityWidgetId(lead.url)===null ? [lead] : [];
    if(c.name!==lead.name || c.website!==lead.sourceWebsite || !(read.proof.observed>+c.updatedAt) ||
        omahaDirectoryHint(c,read.reading)!==lead.url)return [];
    const current={id:lead.id,name:lead.name,cycle:lead.cycle,url:lead.url,sourceWebsite:lead.sourceWebsite,
      evidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[lead.url]]),changedAt:read.reading.observedAt};
    if(pause!==undefined && pause>+c.updatedAt)confirmedPauses.set(current,new Date(pause).toISOString());
    return [current];
  });
}

const signalHistoryLimit = 1000;
function canonicalSemanticKey(value:unknown) {
  if(!validOutdoorSemanticKey(value)) return null;
  const keys=Object.keys(outdoorSourceFacts({observedUrls:[]}));
  return JSON.stringify([...new Set((JSON.parse(value) as string[]).map(row=>{
    const fact=JSON.parse(row) as Record<string,boolean>;
    return JSON.stringify(Object.fromEntries(keys.map(key=>[key,fact[key]])));
  }))].sort());
}

/** A signal is consumed by its source facts, not by a later incident note or
 * unrelated review. This grants selection only, never provider-read authority. */
export function isUnprocessedOutdoorReviewSignal(lead:OutdoorReviewLead, events:readonly ReviewConsumption[], now:Date,
  verifiedPauseAt?:string) {
  const changed = Date.parse(lead.changedAt ?? "");
  if (!lead.sourceWebsite || !lead.evidenceKey || !Number.isFinite(changed) || changed > +now || +now-changed > 86400000 ||
      lead.evidenceKey !== JSON.stringify(["CHECK_COURSE_IDENTITY", [lead.url]]) ||
      (lead.semanticKey !== undefined && canonicalSemanticKey(lead.semanticKey)!==lead.semanticKey)) return false;
  const alternate=alternateCalendarTab(lead.url);
  const relevant = events.filter(event => {
    if(event.courseId!==lead.id || (event.evidenceUrl!==lead.url && event.evidenceUrl!==alternate)) return false;
    const audit=event.audit && typeof event.audit==="object" && !Array.isArray(event.audit)
      ? event.audit as Record<string,unknown> : {};
    if(![action,"reviewed_outdoor_calendar"].includes(String(audit.action))) return false;
    const evidence=typeof audit.sourceEvidenceKey==="string" ? audit.sourceEvidenceKey : null;
    if(evidence && evidence!==JSON.stringify(["CHECK_COURSE_IDENTITY",[event.evidenceUrl]])) return false;
    return true;
  });
  if (!relevant.length) return true;
  if (relevant.some(event => !(event.occurredAt instanceof Date) || !Number.isFinite(+event.occurredAt))) return false;
  const latestAt = Math.max(...relevant.map(event => +event.occurredAt));
  // A later confirmed pause and reopening of this exact sheet is new
  // evidence even when the URL hasn't changed since the previous season.
  // Only the database observation pair can supply this clock.
  if(verifiedPauseAt!==undefined) {
    const pause=Date.parse(verifiedPauseAt);
    return latestAt<pause && pause<changed;
  }
  const latest = relevant.filter(event => +event.occurredAt === latestAt);
  // A return to earlier facts is new only after different facts were durably
  // consumed. An old matching event must not erase that intervening transition.
  // Local timestamps alone cannot prove an unseen intermediate state.
  if (lead.semanticKey!==undefined && latest.every(event => canonicalSemanticKey((event.audit as Record<string,unknown>).sourceSemanticKey)))
    return latestAt<changed && latest.every(event => canonicalSemanticKey((event.audit as Record<string,unknown>).sourceSemanticKey)!==lead.semanticKey);
  return !relevant.some(event => {
    const audit=event.audit as Record<string,unknown>;
    const semantic=canonicalSemanticKey(audit.sourceSemanticKey);
    if(semantic && lead.semanticKey!==undefined) return semantic===lead.semanticKey;
    // An unknown intermediate state cannot erase an older consumed signal.
    // Older reports could advance the clock on a tab spelling change.
    // A numbered sheet with missing prior facts needs a proven transition.
    if(typeof audit.sourceEvidenceKey==="string" && (lead.semanticKey===undefined || alternate)) return true;
    return +event.occurredAt>=changed;
  });
}

function reviewLeads(local:readonly OutdoorReviewLead[], reopened:readonly OutdoorReviewLead[]) {
  // A full local report cannot crowd out a confirmed reopening. Resolve
  // conflicts before truncating, so a conflicting last row still vetoes it.
  // The local report and signed directory each supply at most one lead
  // per course from the same 100-course roster, sometimes disagreeing.
  if(local.length>200 || new Set(local.map(row=>row.id)).size>100 || reopened.length>20) return [];
  const leads=[...reopened,...local.filter(lead=>!reopened.some(row=>row.id===lead.id &&
    (row.url===lead.url || alternateCalendarTab(row.url)===lead.url) && row.cycle===lead.cycle &&
    row.name===lead.name && row.sourceWebsite===lead.sourceWebsite))];
  const counts=new Map<string,number>();
  for(const lead of leads) counts.set(lead.id,(counts.get(lead.id)??0)+1);
  return leads.filter(lead => {
    if(counts.get(lead.id)!==1 || !/^c[a-z0-9]{20,32}$/.test(lead.id) || typeof lead.name!=="string" ||
      !lead.name || lead.name.length>200 || !Number.isSafeInteger(lead.cycle) || lead.cycle<1 ||
      typeof lead.url!=="string" || lead.url.length>2048 ||
      (lead.changedAt!=null && (!Number.isFinite(Date.parse(lead.changedAt)) || new Date(lead.changedAt).toISOString()!==lead.changedAt)) ||
      (lead.evidenceKey!==undefined && (typeof lead.evidenceKey!=="string" || lead.evidenceKey.length>4096)) ||
      (lead.semanticKey!==undefined && canonicalSemanticKey(lead.semanticKey)!==lead.semanticKey)) return false;
    try {
      const url=new URL(lead.url), website=lead.sourceWebsite && new URL(lead.sourceWebsite);
      return url.protocol==="https:" && !url.username && !url.password && !url.port &&
        (!website || ["https:","http:"].includes(website.protocol) && !website.username && !website.password && !website.port) &&
        validOutdoorReviewUrl(lead.url,lead.sourceWebsite);
    } catch { return false; }
  }).slice(0,100);
}

// Background reviews never restart searches. Retain old attempts in their own
// cycle. The time window is per course, independent of deploys and worker IDs.
export async function scheduleOutdoorReviews(apply = false,
  leads: OutdoorReviewLead[] = [], includeParked = false) {
  return prisma.$transaction(async tx => {
    if (apply) {
      const [lock] = await tx.$queryRaw<{ok:boolean}[]>`select pg_try_advisory_xact_lock(833509, 1) as ok`;
      if (!lock.ok) return [];
    }
    // Read the pair in this transaction. A report may supply an ordinary
    // hint but cannot manufacture a pause, or hide a newer matching receipt.
    const reopened=includeParked ? await parkedSourceLeads(tx) : [];
    const confirmedPauses=new Map<OutdoorReviewLead,string|undefined>(reopened.map(row=>[row,row.pauseAt]));
    const validated=await currentDirectoryLeads(tx,reviewLeads(leads,reopened),confirmedPauses);
    let hints=validated.map(lead=>({...lead,unprocessed:false}));
    if(validated.some(lead=>lead.changedAt && lead.evidenceKey && lead.sourceWebsite)) {
      const [clock]=await tx.$queryRaw<{now:Date}[]>`SELECT now() at time zone 'utc' AS now`;
      if(!(clock?.now instanceof Date) || !Number.isFinite(+clock.now)) throw Error("Outdoor review clock unavailable");
      const history=await tx.courseMonitoringEvent.findMany({where:{courseId:{in:validated.map(lead=>lead.id)},
        AND:[{OR:validated.map(lead=>{
          const alternate=alternateCalendarTab(lead.url);
          return {courseId:lead.id,evidenceUrl:alternate?{in:[lead.url,alternate]}:lead.url};
        })},
          {OR:[{audit:{path:["action"],equals:action}},{audit:{path:["action"],equals:"reviewed_outdoor_calendar"}}]}]},
        select:{courseId:true,evidenceUrl:true,occurredAt:true,audit:true},
        orderBy:[{occurredAt:"desc"},{id:"desc"}],take:signalHistoryLimit+1});
      if(history.length<=signalHistoryLimit) hints=validated.map(lead=>({...lead,
        unprocessed:isUnprocessedOutdoorReviewSignal(lead,history,clock.now,confirmedPauses.get(lead))}));
    }
    const candidates=hints.map(lead=>{
      const alternateUrl=alternateCalendarTab(lead.url);
      const alternateKey=alternateUrl && lead.evidenceKey===JSON.stringify(["CHECK_COURSE_IDENTITY",[lead.url]])
        ? JSON.stringify(["CHECK_COURSE_IDENTITY",[alternateUrl]]) : undefined;
      return {...lead,alternateUrl,alternateKey};
    });
    const rows = await tx.$queryRaw<Review[]>`
      with stamp as (select now() at time zone 'utc' as ts)
      select i.id, c.id as "courseId", c.name, i.cycle, i.revision, m.revision as "monitoringRevision",
        i."humanReviewReason"::text as reason, stamp.ts as now, hint.url as lead, hint."evidenceKey",
        hint."semanticKey", hint."changedAt", hint.unprocessed as "newSourceSignal"
      from "CourseSupportIncident" i join "Course" c on c.id=i."courseId"
        join "CourseMonitoringStatus" m on m."courseId"=c.id cross join stamp
        left join jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb)
          as hint(id text, name text, cycle integer, url text, "evidenceKey" text, "semanticKey" text,
            "changedAt" timestamp, "sourceWebsite" text, unprocessed boolean, "alternateUrl" text, "alternateKey" text)
          on hint.id=c.id and hint.name=c.name and hint.cycle=i.cycle
          and c.website is not null
          and (hint."sourceWebsite" is null or c.website=hint."sourceWebsite")
          and (i."humanReviewReason" in ('AUTOMATION_STALLED','SOURCE_UNVERIFIED')
            or (i."humanReviewReason"='OTHER_TECHNICAL_LIMITATION' and hint.unprocessed
              and i."failureClass" in ('MISSING_SOURCE','MISSING_METADATA')
              and hint."changedAt">=greatest(c."updatedAt",m."stateChangedAt") and i."decisionActorId" is null
              and c."activeAccessRecipeId" is null
              and c."automationEligibility"<>'BLOCKED'
              and c."automationReason" not in ('ACCOUNT_REQUIRED','CAPTCHA_OR_QUEUE')
              and c."bookingAccessMode" not in ('ACCOUNT_REQUIRED','ACCOUNT_SELF_SERVICE','ACCOUNT_STAFF_PROVISIONED','CAPTCHA_OR_QUEUE')
              and c."detectedBookingUrl" is distinct from hint.url
              and c."detectedBookingUrl" is distinct from coalesce(hint."alternateUrl",hint.url)))
      where i.status='NEEDS_HUMAN' and i."activeBatchId" is null and i."activeRealSearchCount"=0
        and i.resolution is null and i."decisionAt" is null and i."resolvedAt" is null
        and i."humanReviewReason" in ('AUTOMATION_STALLED','SOURCE_UNVERIFIED','OTHER_TECHNICAL_LIMITATION')
        and m.state='ENGINEERING_VERIFICATION_NEEDED' and c."isPublic"
        and ${outdoorGolfSource} and ${noOutdoorBatch}
        and (hint.unprocessed or not exists(select from "CourseMonitoringEvent" parked
          where parked."incidentId"=i.id and parked."courseId"=c.id and parked."occurredAt"=m."stateChangedAt"
            and parked."eventType"='HUMAN_REVIEW_REQUESTED' and parked.source='COURSE_SUPPORT_RESPONDER'
            and parked.audit->>'reason'='ORCHESTRATION_RETRY_BUDGET_EXHAUSTED'
            and parked.audit->'stoppedBackgroundImplementation'='true'::jsonb
            and parked.audit->>'cycle'=i.cycle::text))
        and (i."nextAttemptAt" is null or i."nextAttemptAt" <= stamp.ts or hint.unprocessed)
        and exists(select from "CourseOffering" o where o."courseId"=c.id and o.active
          and o.kind='OUTDOOR' and o."publicAccessStatus"='PUBLIC')
        and not exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind!='OUTDOOR')
        and not exists(select from "CoursePreference" p join "TeeSearch" t on p."teeSearchId"=t.id
          where p."courseId"=c.id and t.status in ('ACTIVE','PAUSED')
          and not (t.status='PAUSED' and t."trafficClass"='TEST' and t.date < stamp.ts - interval '2 days'))
        and not exists(select from "AutomationRun" r where r.status='RUNNING'
          and r."promptVersion"='course-support-course-dispatch-v1' and r.audit->'target'->>'courseId'=c.id)
        and (hint.unprocessed or (not exists(select from "CourseMonitoringEvent" e where e."courseId"=c.id
          and e."occurredAt" > stamp.ts - interval '30 days' and e.audit->>'action'=${action}
          and (hint.url is null or (e."evidenceUrl" in (hint.url,hint."alternateUrl") and
            (hint."evidenceKey" is null or (e.audit->>'sourceEvidenceKey' in (hint."evidenceKey",hint."alternateKey") and
                (hint."semanticKey" is null or e.audit->>'sourceSemanticKey'=hint."semanticKey" or
                  (e.audit->>'sourceSemanticKey' is null and (hint."changedAt" is null or e."occurredAt">=hint."changedAt")))) or
              (e.audit->>'sourceEvidenceKey' is null and
                (hint."changedAt" is null or e."occurredAt">=hint."changedAt"))))))
        and not exists(select from "CourseMonitoringEvent" e where e."courseId"=c.id
          and e."occurredAt" > stamp.ts - interval '7 days' and e.audit->>'action'='reviewed_outdoor_calendar'
          and e.audit->>'cycle'=i.cycle::text
          and (hint."changedAt" is null or e."occurredAt">=hint."changedAt"))))
        and not exists(select from "CourseMonitoringEvent" e where e."occurredAt" >=
          date_bin(interval '10 minutes',stamp.ts,timestamp '2000-01-01') and e.audit->>'action'=${action})
      order by (c."stateCode"='CT') desc nulls last, i."updatedAt", c.id limit ${batchSize}
    `;
    if (!apply) return rows;
    for (const r of [...rows].sort((a,b)=>a.courseId.localeCompare(b.courseId))) {
      await acquireCourseMonitoringWriteLockInTransaction(tx, r.courseId);
      const cycle = r.cycle + 1;
      const message = r.lead
        ? "Recheck the new booking link on the official course site. Confirm the course and date before testing availability."
        : "Recheck the official outdoor calendar and verify both the course identity and current availability before closing.";
      await tx.courseSupportIncident.update({where:{id:r.id, revision:r.revision, cycle:r.cycle,
        status:"NEEDS_HUMAN", activeBatchId:null, activeRealSearchCount:0}, data:{
        cycle, status:"AUTO_INVESTIGATING", confirmedAt:r.now, humanReviewReason:null,
        nextAttemptAt:r.now, nextAction:message, nextReminderAt:null, revision:{increment:1},
        escalationDeadlineAt:getCourseMonitoringEscalationDeadline(r.now,0)
      }});
      await tx.courseMonitoringStatus.update({where:{courseId:r.courseId, revision:r.monitoringRevision,
        state:"ENGINEERING_VERIFICATION_NEEDED"}, data:{state:"AUTO_INVESTIGATING", stateChangedAt:r.now,
        revalidationRequestedAt:r.now, nextAutomaticAttemptAt:r.now, revision:{increment:1}}});
      await tx.courseMonitoringEvent.create({data:{courseId:r.courseId,incidentId:r.id,
        eventType:"REVALIDATION_REQUESTED", source:"COURSE_SUPPORT_RESPONDER", occurredAt:r.now,
        fromState:"ENGINEERING_VERIFICATION_NEEDED",toState:"AUTO_INVESTIGATING",message,
        idempotencyKey:`outdoor-review-${r.id}-${cycle}`,
        evidenceUrl:r.lead,
        audit:{action,cycle,priorCycle:r.cycle,priorReason:r.reason,
          ...(r.evidenceKey?{sourceEvidenceKey:r.evidenceKey}:{}),
          ...(r.semanticKey?{sourceSemanticKey:r.semanticKey}:{}),
          ...(r.changedAt?{sourceChangedAt:r.changedAt.toISOString()}:{}),
          ...(r.newSourceSignal?{newSourceSignal:true}:{}),customerDataIncluded:false}}});
    }
    return rows;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable, timeout:15000});
}
