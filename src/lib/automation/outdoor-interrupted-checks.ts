import { Prisma } from "@prisma/client";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { confirmedOutdoorReadTime, outdoorProofFields, type OutdoorProofProbe } from "./outdoor-monitoring-proof";
import { noOutdoorBatch } from "./outdoor-parked-source";
import { verifiedSheetIdentity } from "./outdoor-recovery";
import { outdoorVerificationEmail, outdoorVerificationOwner } from "./outdoor-verification-owner";

type Source = {
  id:string; name:string; family:string; url:string; updated:Date; incident:string; revision:number;
  cycle:number; offering:string; search:string; first:string; last:string; date:Date; failed:Date|null;
  started:Date; restored:Date; stateRevision:number; retry:boolean; namedCalendar:boolean;
};
const probes={...outdoorProofFields,id:true,courseId:true,observedAt:true,message:true,outcome:true,runtimeVersion:true};
const jobs={id:true,courseId:true,teeSearchId:true,courseKey:true,purpose:true,bookingUrl:true,createdAt:true,
  claimedAt:true,completedAt:true,jobExpiresAt:true,targetDate:true,players:true,deviceId:true,
  status:true,result:true,readerVersion:true,requiredCapabilityKey:true} satisfies Prisma.LocalReaderJobSelect;
type Probe=Prisma.CourseProbeGetPayload<{select:typeof probes}>;
type Job=Prisma.LocalReaderJobGetPayload<{select:typeof jobs}>;

// A completed handoff ends only our delivery-free test. The incident stays
// open for the responder and these failures never become a monitoring pair.
export function interruptedCheckHandedOff(
  probes:OutdoorProofProbe[], id:string, search:{id:string;createdAt:Date}, runtime:string,
) {
  const recent=probes.filter(p=>p.courseId===id).slice(-3);
  if(recent.length!==3 || !/^[a-f0-9]{40}$/.test(runtime) ||
      new Set(recent.map(p=>p.automationRunId)).size!==3 ||
      recent.some(p=>!p.automationRunId || p.teeSearchId!==search.id ||
        p.automationRun?.status!=="COMPLETED" || p.automationRun.runtimeVersion!==runtime)) return false;
  const [prior,last,next]=recent;
  const action=next.rawSummary as {nextAction?:unknown}|null;
  if(next.outcome!=="NEEDS_ADAPTER" || next.runtimeVersion!==runtime ||
     action?.nextAction!=="INDEPENDENT_CONFIRMATION" || !(next.observedAt>last.observedAt)) return false;
  let after=+search.createdAt;
  for(const p of [prior,last]) {
    const summary=p.rawSummary as {readerStatus?:unknown;providerObservedAt?:unknown;providerExecution?:unknown}|null;
    if(p.outcome!=="FETCH_FAILED" || summary?.providerExecution!=="LOCAL_BROWSER_READER" ||
       typeof summary.readerStatus!=="string" ||
       !["ACCESS_CHALLENGE","READER_ERROR","PAGE_MISMATCH"].includes(summary.readerStatus) ||
       typeof summary.providerObservedAt!=="string") return false;
    const read=Date.parse(summary.providerObservedAt);
    if(!(read>after && read<=+p.observedAt)) return false;
    after=+p.observedAt;
  }
  return true;
}

// A pair interrupted by a release is a reason to start over, never proof.
// Require the exact current reader target and both original signed jobs.
// No failed, superseded, cross-date or overlapping reads qualify.
export function interruptedReaderSource(c:Source, older:Probe, newer:Probe, history:Job[]) {
  if (older.id!==c.first || newer.id!==c.last || older.teeSearchId!==c.search || newer.teeSearchId!==c.search ||
      older.courseId!==c.id || newer.courseId!==c.id || older.runtimeVersion===newer.runtimeVersion ||
      older.automationRunId===newer.automationRunId || older.observedAt>=newer.observedAt ||
      history.length!==2 || history[0].id===history[1].id) return false;
  const key=getLocalReaderCourseKey(c.url);
  if (!key || !key.startsWith(c.family.toLowerCase()+":")) return false;
  const date=c.date.toISOString().slice(0,10);
  const expected=getLocalReaderJobUrl(key,date,2,c.url);
  const version=c.family==="WEBTRAC"?"webtrac-rendered-v2":c.family==="NOTEEFY"?"noteefy-rendered-v1":
    c.family==="CHRONOGOLF"?"chronogolf-rendered-v1":null;
  if (!version) return false;
  // The first job can itself have closed the incident. Both reads must
  // postdate the failure and the second must follow the committed binding.
  let after=Math.max(+c.started,c.failed ? +c.failed : 0);
  for(const p of [older,newer]) {
    const at=confirmedOutdoorReadTime(p);
    const data=p.rawSummary as {providerExecution?:string;publicAvailability?:{date:string}}|null;
    if (!at || at<=after || data?.providerExecution!=="LOCAL_BROWSER_READER" ||
        data.publicAvailability?.date!==date || !/^[a-f0-9]{40}$/.test(p.runtimeVersion??"")) return false;
    const j=history.find(j=>j.claimedAt && +j.claimedAt===at);
    if (!j || j.status!=="COMPLETED" || !j.deviceId || j.courseId!==c.id || j.teeSearchId!==c.search ||
        j.purpose!=="ALERT_CHECK" || j.courseKey!==key || j.bookingUrl!==expected || j.players!==2 || j.targetDate!==date ||
        j.requiredCapabilityKey!==c.family+"_RENDERED" || j.readerVersion!==version ||
        !j.completedAt || !(+j.createdAt<=at && at<=+j.completedAt && j.completedAt<=p.observedAt && j.completedAt<j.jobExpiresAt)) return false;
    const result=localReaderResultSchema.safeParse(j.result).data;
    if (!result || result.readerVersion!==version || result.courseKey!==key || result.jobId!==j.id ||
        result.evidenceAnchor!=="SERVER_CLAIM" || Date.parse(result.observedAt)!==at ||
        !(result.status==="AVAILABLE" ? result.slots.length>0 :
          result.status==="NO_AVAILABILITY" && p.outcome==="NO_MATCH" && !result.slots.length) ||
        !result.slots.every(s=>s.startsAtLocal.startsWith(date+"T")) ||
        (c.namedCalendar && !verifiedSheetIdentity({...c,detectedBookingUrl:c.url},expected,result)) ||
        (c.family==="NOTEEFY" ? result.pageTitle!==c.name || getLocalReaderCourseKey(result.pageUrl)!==key ||
          !result.pageUrl.endsWith("?date="+date) : result.pageUrl!==expected)) return false;
    after=Math.max(+p.observedAt,+c.updated,+c.restored);
  }
  return true;
}

export function sameInterruptedSource(a:Source,b:Source) {
  return a.id===b.id && a.retry===b.retry && a.search===b.search && a.first===b.first && a.last===b.last &&
    a.incident===b.incident && a.cycle===b.cycle && a.revision===b.revision && a.stateRevision===b.stateRevision &&
    a.offering===b.offering && a.url===b.url && a.family===b.family && +a.updated===+b.updated;
}

const marker="outdoor-interrupted-check-v1";
// Commit a one-use intent with the test. This is not monitoring evidence.
// Even competing scheduler processes cannot consume the same pair twice.
export async function recordInterruptedCheck(tx:Prisma.TransactionClient,source:Source,
  search:{id:string;createdAt:Date},runtime:string) {
  await tx.automationRun.create({data:{
    id:(source.retry?"outdoor-pair-retry-":"outdoor-pair-start-")+source.last,
    promptVersion:marker,runtimeVersion:runtime,status:"COMPLETED",outcome:"test_prepared",auditSchemaVersion:1,
    startedAt:search.createdAt,completedAt:search.createdAt,
    audit:{courseId:source.id,incident:source.incident,cycle:source.cycle,first:source.first,last:source.last,
      search:search.id,retry:source.retry},
  }});
}

// One bounded group on an otherwise idle scheduled check. A normal newer
// search supersedes this pair. Allow one delayed retry only if our own
// first launch ended before any workflow, job, probe or delivery appeared.
export async function interruptedOutdoorChecks(db:Prisma.TransactionClient,ids?:string[]) {
  if (ids && (!ids.length || ids.length>3)) return [];
  const rows=await db.$queryRaw<Source[]>`
    SELECT c.id,c.name,c."providerFamilyKey" family,c."detectedBookingUrl" url,c."updatedAt" updated,
      i.id incident,i.cycle,i.revision,o.id offering,t.id search,t.date,latest.id AS last,prior.id AS first,
      i."firstSeenAt" started,i."resolvedAt" restored,m."lastFailureAt" failed,m.revision "stateRevision",
      attempt.id IS NOT NULL AS retry,
      (c."providerFamilyKey"='CHRONOGOLF' AND c."bookingMetadata" IS NULL) AS "namedCalendar"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    JOIN "CourseMonitoringStatus" m ON m."courseId"=c.id
    JOIN "CourseOffering" o ON o."courseId"=c.id AND o.active AND o.kind='OUTDOOR'
    JOIN LATERAL (SELECT * FROM "CourseProbe" p WHERE p."courseId"=c.id
      ORDER BY p."observedAt" DESC,p.id DESC LIMIT 1) latest ON true
    JOIN LATERAL (SELECT * FROM "CourseProbe" p WHERE p."courseId"=c.id
      ORDER BY p."observedAt" DESC,p.id DESC OFFSET 1 LIMIT 1) prior ON true
    JOIN "TeeSearch" t ON t.id=latest."teeSearchId" AND t.id=prior."teeSearchId"
    JOIN "User" u ON u.id=t."userId"
    LEFT JOIN "AutomationRun" attempt ON attempt.id='outdoor-pair-start-'||latest.id
    WHERE ${ids ? Prisma.sql`c.id=ANY(${ids}::text[])` : Prisma.sql`true`}
      AND c."isPublic" AND c."activeAccessRecipeId" IS NULL AND c."monitoringMode"='LOCAL_READER_ONLY'
      AND c."providerFamilyKey" IN ('WEBTRAC','CHRONOGOLF','NOTEEFY') AND c."detectedBookingUrl" LIKE 'https://%'
      AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT' AND c."bookingMethod"='PUBLIC_ONLINE'
      AND c."automationEligibility"='NEEDS_REVIEW' AND c."automationReason"='OTHER'
      AND ((c."providerFamilyKey" IN ('NOTEEFY','CHRONOGOLF') AND c."bookingMetadata" IS NULL)
        OR c."bookingMetadata"->>'bookingBaseUrl'=c."detectedBookingUrl")
      AND m.state='HEALTHY' AND i.status='RESOLVED' AND i.resolution='MONITORING_RESTORED'
      AND i."resolvedAt" IS NOT NULL AND i."resolvedAt"<prior."observedAt" AND i."activeRealSearchCount"=0
      AND i."activeBatchId" IS NULL AND i."decisionAt" IS NULL AND i."decisionActorId" IS NULL
      AND o."publicAccessStatus"='PUBLIC' AND o."activeAccessRecipeId" IS NULL
      AND NOT EXISTS (SELECT FROM "CourseOffering" other WHERE other."courseId"=c.id AND other.active AND other.id<>o.id)
      AND NOT EXISTS (SELECT FROM "GooglePlaceReview" g WHERE g."googlePlaceId"=c."googlePlaceId" AND g.active
        AND (g."accessOverride" IN ('VERIFIED_PRIVATE','VERIFIED_NON_COURSE') OR g."canonicalPlaceId" IS NOT NULL))
      AND ${noOutdoorBatch}
      AND NOT EXISTS (SELECT FROM "CourseDiscoveryJob" d WHERE d."courseId"=c.id AND d."activeTargetKey" IS NOT NULL)
      AND NOT EXISTS (SELECT FROM "CourseSupportVerificationRequest" v WHERE v."courseId"=c.id
        AND v.status IN ('QUEUED','CHECKING','RETRYABLE_FAILED'))
      AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a."promptVersion"='course-support-course-dispatch-v1'
        AND a.status='RUNNING' AND a.audit->'target'->>'courseId'=c.id)
      AND t.mode='OUTDOOR' AND t."trafficClass"='TEST' AND t."syntheticMultiCycle"
      AND t.status='CANCELLED' AND t."checkStatus"='STOPPED' AND t."nextCheckAt" IS NULL AND t.players=2
      AND t."alertEmail"=${outdoorVerificationEmail} AND cardinality(t."additionalEmails")=0
      AND u."clerkUserId"=${outdoorVerificationOwner} AND u.email=${outdoorVerificationEmail}
      -- Older cancelled tests may have historical suppressed records.
      -- They are only a selection hint. Never revive the prior test. The
      -- new run must use the delivery-free owner and have zero outbox rows.
      AND NOT EXISTS (SELECT FROM "SearchEmailDelivery" e WHERE e."teeSearchId"=t.id AND
        (e.status<>'SUPPRESSED' OR e."claimToken" IS NOT NULL OR e."nextAttemptAt" IS NOT NULL))
      AND EXISTS (SELECT FROM "CoursePreference" p WHERE p."teeSearchId"=t.id AND p."courseId"=c.id AND p."offeringId"=o.id)
      AND NOT EXISTS (SELECT FROM "AutomationRun" r WHERE r.id='outdoor-pair-retry-'||latest.id)
      AND (attempt.id IS NULL OR (attempt."promptVersion"=${marker} AND attempt.status='COMPLETED'
        AND attempt.outcome='test_prepared' AND attempt."auditSchemaVersion"=1
        AND attempt.audit @> jsonb_build_object('courseId',c.id,'incident',i.id,'cycle',i.cycle,
          'first',prior.id,'last',latest.id,'retry',false)
        AND EXISTS (SELECT FROM "TeeSearch" x JOIN "CoursePreference" p ON p."teeSearchId"=x.id
          WHERE x.id=attempt.audit->>'search' AND p."courseId"=c.id AND p."offeringId"=o.id AND x."userId"=u.id
            AND x."createdAt"=attempt."startedAt" AND x."createdAt">latest."observedAt"
            AND x."createdAt"<(now() AT TIME ZONE 'UTC' - interval '30 minutes')
            AND x.status='CANCELLED' AND x."checkStatus"='STOPPED' AND x."nextCheckAt" IS NULL
            AND x."scheduleVersion"=1 AND x."alertGeneration"=1 AND x."checkLeaseExpiresAt" IS NULL
            AND x."recheckRequestedAt" IS NULL
            AND x."lastCheckedAt" IS NULL AND x."workflowRunId" IS NULL AND x."checkLeaseToken" IS NULL
            AND x."trafficClass"='TEST' AND x.mode='OUTDOOR' AND x."syntheticMultiCycle"
            AND x."alertEmail"=u.email AND cardinality(x."additionalEmails")=0
            AND NOT EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."teeSearchId"=x.id)
            AND NOT EXISTS (SELECT FROM "CourseProbe" q WHERE q."teeSearchId"=x.id)
            AND NOT EXISTS (SELECT FROM "SearchEmailDelivery" e WHERE e."teeSearchId"=x.id))))
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" s ON s.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (s.status IN ('ACTIVE','PAUSED') OR
          (s."createdAt">t."createdAt" AND s.id IS DISTINCT FROM attempt.audit->>'search')))
      AND latest."runtimeVersion"<>prior."runtimeVersion" AND prior."observedAt">c."updatedAt"
      AND latest.outcome IN ('NO_MATCH','MATCH_FOUND') AND prior.outcome IN ('NO_MATCH','MATCH_FOUND')
      AND latest."observedAt" BETWEEN (now() AT TIME ZONE 'UTC' - interval '30 days') AND (now() AT TIME ZONE 'UTC' - interval '20 minutes')
      AND NOT EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."courseId"=c.id AND j."createdAt">latest."observedAt")
    ORDER BY (c."stateCode"='CT') DESC NULLS LAST,latest."observedAt",c.id LIMIT 48`;
  if (!rows.length) return [];
  const [observations,readings]=await Promise.all([
    db.courseProbe.findMany({where:{id:{in:rows.flatMap(r=>[r.first,r.last])}},select:probes}),
    db.localReaderJob.findMany({where:{OR:rows.map(r=>({courseId:r.id,teeSearchId:r.search}))},
      select:jobs,orderBy:[{createdAt:"desc"},{id:"desc"}],take:rows.length*8}),
  ]);
  const selected:Source[]=[];
  for(const c of rows) {
    const a=observations.find(p=>p.id===c.first), b=observations.find(p=>p.id===c.last);
    if(!a || !b || selected.some(r=>r.name===c.name)) continue;
    const pair=readings.filter(j=>j.courseId===c.id&&j.teeSearchId===c.search).slice(0,2);
    try {
      if (interruptedReaderSource(c,a,b,pair)) selected.push(c);
    } catch { continue; }
    if(selected.length===3)break;
  }
  return selected;
}
