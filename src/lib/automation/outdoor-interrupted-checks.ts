import { Prisma } from "@prisma/client";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { getRequiredLocalReaderCapability, localReaderCapabilitiesSchema, readerSupportsCapability } from "@/lib/local-reader/capabilities";
import { liveReaderBuildId, liveReaderVersion } from "@/lib/local-reader/heartbeat-gap";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import { assessAutomationPlaybook } from "./course-monitoring-playbook";
import { confirmedOutdoorReadTime, outdoorProofFields, type OutdoorProofProbe } from "./outdoor-monitoring-proof";
import { noOutdoorBatch } from "./outdoor-parked-source";
import { verifiedSheetIdentity } from "./outdoor-recovery";
import { outdoorVerificationEmail, outdoorVerificationOwner, outdoorVerificationWhere } from "./outdoor-verification-owner";

type Source = {
  id:string; name:string; family:string; url:string; updated:Date; incident:string; revision:number;
  cycle:number; offering:string; search:string; first:string; last:string; date:Date; failed:Date|null;
  started:Date; restored:Date; stateRevision:number; retry:boolean; namedCalendar:boolean;
  timeoutJob?:string; timeoutProbe?:string;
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

// With two signed challenges the workflow can already have reopened the
// incident. Its next five-minute wake only records the wait for confirmation.
// End the diagnostic early only when the durable handoff exists.
// This neither closes the incident nor establishes a technical disposition.
export async function challengeHandedOff(db:Prisma.TransactionClient,
  source:Pick<Source,"id"|"offering"|"incident"|"cycle"|"url">,
  search:{id:string;createdAt:Date},probes:OutdoorProofProbe[],runtime:string) {
  const pair=probes.filter(p=>p.courseId===source.id);
  if(pair.length!==2 || pair[0].automationRunId===pair[1].automationRunId || !/^[a-f0-9]{40}$/.test(runtime))return false;
  const times:Date[]=[];
  let after=search.createdAt;
  for(const p of pair) {
    const r=p.rawSummary as {providerExecution?:unknown;readerStatus?:unknown;providerObservedAt?:unknown}|null;
    if(p.teeSearchId!==search.id || p.outcome!=="FETCH_FAILED" || !p.automationRunId ||
       p.automationRun?.status!=="COMPLETED" || p.automationRun.runtimeVersion!==runtime ||
       r?.providerExecution!=="LOCAL_BROWSER_READER" || r.readerStatus!=="ACCESS_CHALLENGE" ||
       typeof r.providerObservedAt!=="string")return false;
    const at=new Date(r.providerObservedAt);
    if(!(at>after && at<=p.observedAt))return false;
    times.push(at);
    after=p.observedAt;
  }
  const key=getLocalReaderCourseKey(source.url);
  if(!key)return false;
  const row=await db.teeSearch.findFirst({
    where:{...outdoorVerificationWhere,id:search.id,createdAt:search.createdAt,players:2,
      status:"ACTIVE",checkStatus:"WAITING",checkLeaseToken:null,checkLeaseExpiresAt:null,recheckRequestedAt:null,
      emailDeliveries:{none:{}},localReaderJobs:{none:{status:{in:["PENDING","LEASED"]}}},
      preferences:{some:{courseId:source.id,offeringId:source.offering}}},
    select:{date:true,localReaderJobs:{where:{courseId:source.id},select:jobs,orderBy:{claimedAt:"asc"},take:3}},
  });
  if(!row || row.localReaderJobs.length!==2)return false;
  const date=row.date.toISOString().slice(0,10);
  for(const [n,j] of row.localReaderJobs.entries()) {
    const r=localReaderResultSchema.safeParse(j.result).data;
    if(j.status!=="COMPLETED" || j.purpose!=="ALERT_CHECK" || !j.deviceId || j.courseKey!==key ||
       j.bookingUrl!==getLocalReaderJobUrl(key,date,2,source.url) || j.targetDate!==date || j.players!==2 ||
       !j.claimedAt || !j.completedAt || +j.claimedAt!==+times[n] || j.createdAt<search.createdAt || j.createdAt>j.claimedAt ||
       j.completedAt<j.claimedAt || j.completedAt>=j.jobExpiresAt || j.completedAt>pair[n].observedAt ||
       r?.status!=="ACCESS_CHALLENGE" || r.jobId!==j.id || r.courseKey!==key || r.readerVersion!==j.readerVersion ||
       r.evidenceAnchor!=="SERVER_CLAIM" || Date.parse(r.observedAt)!==+times[n])return false;
  }
  const cycle=source.cycle+1;
  const incident=await db.courseSupportIncident.findFirst({
    where:{id:source.incident,courseId:source.id,cycle,firstAffectedSearchId:search.id,
      engineeringOnly:true,activeRealSearchCount:0,status:"AUTO_INVESTIGATING",kind:"READER_CANDIDATE",
      failureClass:"CHALLENGE",bookingUrlSnapshot:source.url,firstSeenAt:times[0],lastSeenAt:times[1],confirmedAt:times[1],
      decisionActorId:null,decisionAt:null,resolvedAt:null,resolution:null,
      course:{detectedBookingUrl:source.url,monitoringStatus:{state:"AUTO_INVESTIGATING",lastFailureAt:times[1]}}},
    select:{attemptLedger:true},
  });
  const assessment=incident && assessAutomationPlaybook(incident.attemptLedger,cycle);
  return !!assessment?.valid && assessment.nextStage==="INDEPENDENT_CONFIRMATION";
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
    a.timeoutJob===b.timeoutJob && a.timeoutProbe===b.timeoutProbe &&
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
      search:search.id,retry:source.retry,...(source.timeoutJob && source.timeoutProbe ?
        {expiredJob:source.timeoutJob,failedProbe:source.timeoutProbe}:{})},
  }});
}

// An expired lease is a failure of the test, not a provider observation.
// Only look behind a single unsigned timeout from our own stopped test.
// Neither that test nor its reader job is ever resumed or modified.
const expiredPair=Prisma.sql`
  JOIN "AutomationRun" attempt ON attempt."promptVersion"=${marker}
    AND attempt.audit->>'courseId'=c.id AND attempt."startedAt">now() AT TIME ZONE 'UTC'-interval '2 days'
    AND attempt."startedAt"<now() AT TIME ZONE 'UTC'-interval '30 minutes'
  JOIN "CourseProbe" latest ON latest.id=attempt.audit->>'last' AND latest."courseId"=c.id
  JOIN "CourseProbe" prior ON prior.id=attempt.audit->>'first' AND prior."courseId"=c.id
  JOIN "TeeSearch" x ON x.id=attempt.audit->>'search'
  JOIN "CourseProbe" failure ON failure."courseId"=c.id AND failure."teeSearchId"=x.id
  JOIN "AutomationRun" check_run ON check_run.id=failure."automationRunId"
  JOIN "LocalReaderJob" j ON j."teeSearchId"=x.id AND j."courseId"=c.id`;

const expiredConditions=Prisma.sql`
  attempt.id='outdoor-pair-start-'||latest.id AND attempt."completedAt"=attempt."startedAt"
  AND attempt."runtimeVersion" ~ '^[a-f0-9]{40}$' AND check_run."runtimeVersion"=attempt."runtimeVersion"
  AND check_run.status='COMPLETED' AND check_run."startedAt">=x."createdAt"
  AND failure."runtimeVersion"=attempt."runtimeVersion" AND failure.outcome='FETCH_FAILED'
  AND failure."observedAt" BETWEEN check_run."startedAt" AND check_run."completedAt"
  AND failure."observedAt" BETWEEN j."createdAt" AND x."lastCheckedAt"
  AND failure.message='The local public-page reader did not complete within its bounded check window; independent confirmation is required.'
  AND (failure."rawSummary" IS NULL OR failure."rawSummary"='null'::jsonb)
  AND (failure."offeringId" IS NULL OR failure."offeringId"=o.id)
  AND NOT EXISTS (SELECT FROM "CourseProbe" q WHERE q."courseId"=c.id AND q."observedAt">=prior."observedAt"
    AND q.id NOT IN (failure.id,latest.id,prior.id))
  AND x."userId"=u.id AND x."createdAt"=attempt."startedAt" AND x."createdAt">latest."observedAt"
  AND x.status='CANCELLED' AND x."checkStatus"='STOPPED' AND x."nextCheckAt" IS NULL
  AND x."scheduleVersion"=2 AND x."alertGeneration"=1 AND x."checkLeaseExpiresAt" IS NULL
  AND x."checkLeaseToken" IS NULL AND x."workflowRunId" IS NULL AND x."recheckRequestedAt" IS NULL
  AND x."trafficClass"='TEST' AND x.mode='OUTDOOR' AND x."syntheticMultiCycle" AND x.players=2
  AND x."alertEmail"=u.email AND cardinality(x."additionalEmails")=0
  AND EXISTS (SELECT FROM "CoursePreference" p WHERE p."teeSearchId"=x.id AND p."courseId"=c.id AND p."offeringId"=o.id)
  AND NOT EXISTS (SELECT FROM "SearchEmailDelivery" e WHERE e."teeSearchId"=x.id)
  AND j.status='EXPIRED' AND j.purpose='ALERT_CHECK' AND j."scheduleVersion"=1
  AND j."createdAt">=x."createdAt" AND j."jobExpiresAt"<=j."completedAt"
  AND j."completedAt"<now() AT TIME ZONE 'UTC' AND j.players=2 AND j."targetDate"=to_char(x.date,'YYYY-MM-DD')
  AND j."leaseToken" IS NULL AND j."leaseExpiresAt" IS NULL AND j."readerVersion" IS NULL
  AND j.result IS NULL AND j."resultExpiresAt" IS NULL AND j."verificationKey" IS NULL
  AND NOT EXISTS (SELECT FROM "LocalReaderJob" other WHERE other."courseId"=c.id AND other.id<>j.id
    AND other."createdAt">latest."observedAt")
  AND (m."lastSuccessfulAt" IS NULL OR m."lastSuccessfulAt"<x."createdAt")
  AND (m."lastFailureAt" IS NULL OR m."lastFailureAt"<x."createdAt")`;

type TimeoutSource=Source & {timeoutJob:string;timeoutProbe:string;timeoutKey:string;timeoutUrl:string;
  timeoutDate:string;capability:string;parser:number;capabilities:Prisma.JsonValue};

function readyAfterTimeout(c:TimeoutSource) {
  const key=getLocalReaderCourseKey(c.url);
  if(!key || c.timeoutKey!==key || c.timeoutUrl!==getLocalReaderJobUrl(key,c.timeoutDate,2,c.url))return false;
  const required=getRequiredLocalReaderCapability(key,c.name,c.url);
  const caps=localReaderCapabilitiesSchema.safeParse(c.capabilities).data;
  return !!caps && required.key===c.capability && required.parserVersion===c.parser &&
    readerSupportsCapability(caps,c.capability,c.parser);
}

// Share the source, ownership and signed-pair checks across initial attempts
// and recovery. A launch failure and a timeout share one retry allowance.
export async function interruptedOutdoorChecks(db:Prisma.TransactionClient,ids?:string[]) {
  if (ids && (!ids.length || ids.length>3)) return [];
  const ordinary=await eligiblePairs(db,ids,false);
  return ordinary.length ? ordinary : eligiblePairs(db,ids,true);
}

async function eligiblePairs(db:Prisma.TransactionClient,ids:string[]|undefined,expired:boolean) {
  const rows=await db.$queryRaw<(Source|TimeoutSource)[]>`
    SELECT c.id,c.name,c."providerFamilyKey" family,c."detectedBookingUrl" url,c."updatedAt" updated,
      ${expired ? Prisma.sql`j.id "timeoutJob", failure.id "timeoutProbe", j."courseKey" "timeoutKey",
        j."targetDate" "timeoutDate", j."bookingUrl" "timeoutUrl", j."requiredCapabilityKey" capability,
        j."requiredParserVersion" parser, agent.capabilities,` : Prisma.empty}
      i.id incident,i.cycle,i.revision,o.id offering,t.id search,t.date,latest.id AS last,prior.id AS first,
      i."firstSeenAt" started,i."resolvedAt" restored,m."lastFailureAt" failed,m.revision "stateRevision",
      attempt.id IS NOT NULL AS retry,
      (c."providerFamilyKey"='CHRONOGOLF' AND c."bookingMetadata" IS NULL) AS "namedCalendar"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    JOIN "CourseMonitoringStatus" m ON m."courseId"=c.id
    JOIN "CourseOffering" o ON o."courseId"=c.id AND o.active AND o.kind='OUTDOOR'
    ${expired ? Prisma.sql`${expiredPair}
      JOIN "LocalReaderAgent" agent ON (j."deviceId" IS NULL OR j."deviceId"=agent."deviceId")
        AND agent."buildId"=${liveReaderBuildId} AND agent."readerVersion"=${liveReaderVersion}
        AND agent."lastSeenAt" BETWEEN (now() AT TIME ZONE 'UTC'-interval '2 minutes') AND (now() AT TIME ZONE 'UTC')
        AND agent."lastSuccessfulAt">j."completedAt" AND agent."lastSuccessfulAt"<=agent."lastSeenAt"`
      : Prisma.sql`JOIN LATERAL (SELECT * FROM "CourseProbe" p WHERE p."courseId"=c.id
      ORDER BY p."observedAt" DESC,p.id DESC LIMIT 1) latest ON true
    JOIN LATERAL (SELECT * FROM "CourseProbe" p WHERE p."courseId"=c.id
      ORDER BY p."observedAt" DESC,p.id DESC OFFSET 1 LIMIT 1) prior ON true
    LEFT JOIN "AutomationRun" attempt ON attempt.id='outdoor-pair-start-'||latest.id`}
    JOIN "TeeSearch" t ON t.id=latest."teeSearchId" AND t.id=prior."teeSearchId"
    JOIN "User" u ON u.id=t."userId"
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
        AND ${expired ? expiredConditions : Prisma.sql`EXISTS (SELECT FROM "TeeSearch" x JOIN "CoursePreference" p ON p."teeSearchId"=x.id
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
            AND NOT EXISTS (SELECT FROM "SearchEmailDelivery" e WHERE e."teeSearchId"=x.id))`}))
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" s ON s.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (s.status IN ('ACTIVE','PAUSED') OR
          (s."createdAt">t."createdAt" AND s.id IS DISTINCT FROM attempt.audit->>'search')))
      AND latest."runtimeVersion"<>prior."runtimeVersion" AND prior."observedAt">c."updatedAt"
      AND latest.outcome IN ('NO_MATCH','MATCH_FOUND') AND prior.outcome IN ('NO_MATCH','MATCH_FOUND')
      AND latest."observedAt" BETWEEN (now() AT TIME ZONE 'UTC' - interval '30 days') AND (now() AT TIME ZONE 'UTC' - interval '20 minutes')
      ${expired ? Prisma.empty : Prisma.sql`AND NOT EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."courseId"=c.id AND j."createdAt">latest."observedAt")`}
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
      if("timeoutKey" in c && !readyAfterTimeout(c)) continue;
      if (interruptedReaderSource(c,a,b,pair)) selected.push(c);
    } catch { continue; }
    // The browser serializes checks on the same booking site. Give each
    // expired venue the whole bounded window, without delaying other work.
    if(selected.length===(expired?1:3))break;
  }
  return selected;
}
