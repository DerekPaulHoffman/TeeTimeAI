import type { LocalReaderJob, Prisma } from "@prisma/client";
import {getLocalReaderCourseKey, getLocalReaderJobUrl, isNoteefyKey} from "../local-reader/course-key";
import {liveReaderBuildId, signedUpdateAfter} from "../local-reader/heartbeat-gap";
import {localReaderResultSchema} from "../local-reader/contracts";
import {createLocalReaderCourseVerificationKey} from "../local-reader/course-verification-key";
import {noOutdoorBatch} from "./outdoor-parked-source";
import {outdoorVerificationWhere} from "./outdoor-verification-owner";
import {noteefyRecheckDelayMs,verifiedSheetIdentity} from "./outdoor-recovery";
import type {SourceEvidence} from "./outdoor-source-evidence";
import type {WatchPlan} from "./outdoor-watch";

type Candidate={id:string;name:string;url:string;cycle:number;incident:string;revision:number;
  failure:Date;changed:Date;search:string;updated:Date};
type Job=Pick<LocalReaderJob,"id"|"courseId"|"purpose"|"deviceId"|"teeSearchId"|"courseKey"|
  "verificationKey"|"status"|"bookingUrl"|"players"|"targetDate"|"readerVersion"|"result"|
  "requiredCapabilityKey"|"requiredParserVersion"|"createdAt"|"claimedAt"|"completedAt"|"jobExpiresAt"|"resultExpiresAt"|"sourceContext">;
export type NoteefyReview=Candidate & {device:string;upgrade:boolean};
type Source=Pick<Candidate,"id"|"name"|"url">;
export type NoteefyNotice={watch:WatchPlan;source:Extract<SourceEvidence,{kind:"noteefyNotice"}>};

// Production job completion is stamped by the service. The local host can
// be behind by a fraction of a second even after a committed row is visible.
export async function readerResultTime(db:Pick<Prisma.TransactionClient,"$queryRaw">) {
  const [row]=await db.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS "now"`;
  if(!Number.isFinite(+row?.now))throw Error("Reader clock unavailable");
  return row.now;
}

export function noteefyObservation(c:Source,j:Job,day:string,since:Date,now:Date) {
  const key=getLocalReaderCourseKey(c.url);
  if(!key || !isNoteefyKey(key) || c.url!=="https://booking.noteefy.app/e/"+key.slice(8) ||
     j.courseId!==c.id || j.courseKey!==key || j.bookingUrl!==getLocalReaderJobUrl(key,day,2,c.url) ||
     j.status!=="COMPLETED" || !j.deviceId || j.players!==2 || j.targetDate!==day ||
     j.readerVersion!=="noteefy-rendered-v1" || j.requiredCapabilityKey!=="NOTEEFY_RENDERED" ||
     j.requiredParserVersion!==1 || !j.claimedAt || !j.completedAt || j.createdAt<since ||
     j.claimedAt<j.createdAt || j.claimedAt>j.completedAt || j.completedAt>=j.jobExpiresAt || j.completedAt>now)return;
  const r=localReaderResultSchema.safeParse(j.result).data;
  if(r && r.evidenceAnchor==="SERVER_CLAIM" && r.jobId===j.id && r.courseKey===key &&
     r.readerVersion===j.readerVersion && r.pageTitle===c.name && getLocalReaderCourseKey(r.pageUrl)===key &&
     r.pageUrl.endsWith("?date="+day) && Date.parse(r.observedAt)===+j.claimedAt)return r;
}

// This fresh, detached job only authorizes the ordinary monitoring test.
// Never recycle one of the failed alert checks as a confirmation.
export function validDetachedNoteefy(c:Source,j:Job,day:string,since:Date,now:Date) {
  const r=noteefyObservation(c,j,day,since,now);
  return !!r && j.purpose==="COURSE_VERIFICATION" && j.teeSearchId===null && j.sourceContext===null &&
    j.verificationKey===createLocalReaderCourseVerificationKey(c.id,day,2) &&
    !!j.resultExpiresAt && j.resultExpiresAt>now &&
    verifiedSheetIdentity({name:c.name,family:"NOTEEFY",detectedBookingUrl:c.url},j.bookingUrl,r);
}

export function validNoteefyRecheck(c:NoteefyReview,j:Job,day:string,since:Date,now:Date) {
  return j.deviceId===c.device && j.createdAt>c.changed && j.createdAt>c.updated &&
    validDetachedNoteefy(c,j,day,since,now);
}

// A signed notice remains useful as history after the result expires. It
// cannot qualify as a positive read. Anchor the deadline to the actual job,
// never the time the scheduler rediscovers it after a restart.
export function noteefyNotice(c:NoteefyReview,j:Job,now:Date):NoteefyNotice|undefined {
  if(!j.claimedAt || j.purpose!=="COURSE_VERIFICATION" || j.teeSearchId!==null || j.sourceContext!==null ||
     j.deviceId!==c.device || j.createdAt<=c.changed || j.createdAt<=c.updated ||
     j.verificationKey!==createLocalReaderCourseVerificationKey(c.id,j.targetDate,2) ||
     noteefyObservation(c,j,j.targetDate,c.changed,now)?.status!=="ACCESS_CHALLENGE")return;
  const checked=+j.claimedAt,reason="NOTEEFY_ACCESS_NOTICE" as const;
  const next=checked+noteefyRecheckDelayMs;
  if(next<=+now)return;
  return {watch:{courseId:c.id,incidentId:c.incident,cycle:c.cycle,revision:c.revision,reason,checked,next},
    source:{kind:"noteefyNotice",reason,url:c.url,job:j.id,targetDate:j.targetDate,observed:checked}};
}

// A prior-cycle calendar is a lead only for the same retained public binding
// when the next cycle came from two signed failures of our own stopped test.
// The official site and its named, dated calendar must both be read again.
export async function noteefyRechecks(db:Prisma.TransactionClient,ids:string[],now:Date,
    completing?:ReadonlyMap<string,{id:string}>,notices?:NoteefyNotice[]) {
  const ready=new Map<string,NoteefyReview>();
  if(!ids.length || ids.length>100)return ready;
  const candidates=await db.$queryRaw<Candidate[]>`
    SELECT c.id,c.name,c."detectedBookingUrl" url,c."updatedAt" updated,i.cycle,i.revision,i.id incident,
      i."firstAffectedSearchId" search,m."lastFailureAt" failure,m."stateChangedAt" changed
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
      JOIN "CourseMonitoringStatus" m ON m."courseId"=c.id
    WHERE c.id=ANY(${ids}::text[]) AND c."isPublic" AND c.website IS NOT NULL
      AND c."providerFamilyKey"='NOTEEFY' AND c."detectedBookingUrl"=i."bookingUrlSnapshot"
      AND c."bookingMethod"='PUBLIC_ONLINE' AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT'
      AND c."automationEligibility"='NEEDS_REVIEW' AND c."automationReason"='OTHER'
      AND c."monitoringMode"='LOCAL_READER_ONLY' AND c."bookingMetadata" IS NULL AND c."activeAccessRecipeId" IS NULL
      AND i.status='NEEDS_HUMAN' AND i."humanReviewReason"='AUTOMATION_STALLED'
      AND i.kind='READER_CANDIDATE' AND i."failureClass"='CHALLENGE' AND i."engineeringOnly"
      AND i."decisionAt" IS NULL AND i."decisionActorId" IS NULL AND i."activeBatchId" IS NULL
      AND i.resolution IS NULL AND i."resolvedAt" IS NULL AND i."activeRealSearchCount"=0
      AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt"<=${now})
      AND m.state='ENGINEERING_VERIFICATION_NEEDED' AND m."revalidationRequestedAt" IS NULL
      AND m."lastFailureAt"=i."lastSeenAt" AND m."lastFailureAt"=i."confirmedAt"
      AND m."lastFailureAt"<=m."stateChangedAt" AND m."stateChangedAt"<=${now}
      AND (m."lastSuccessfulAt" IS NULL OR m."lastSuccessfulAt"<m."lastFailureAt")
      AND EXISTS (SELECT FROM "CourseMonitoringEvent" e WHERE e."courseId"=c.id AND e."incidentId"=i.id
        AND e.source='COURSE_SUPPORT_RESPONDER' AND e."evidenceUrl"=c."detectedBookingUrl"
        AND e.audit->>'action'='verify_dated_outdoor_sheet' AND e.audit->>'cycle'=(i.cycle-1)::text
        AND e."occurredAt"<i."firstSeenAt")
      AND EXISTS (SELECT FROM "CourseOffering" o JOIN "CoursePreference" p ON p."offeringId"=o.id
        WHERE o."courseId"=c.id AND o.active AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC'
        AND o."activeAccessRecipeId" IS NULL AND p."courseId"=c.id AND p."teeSearchId"=i."firstAffectedSearchId")
      AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind<>'OUTDOOR')
      AND NOT EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."courseId"=c.id AND j.status IN ('PENDING','LEASED'))
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (t.status IN ('ACTIVE','PAUSED') OR t."createdAt">i."lastSeenAt"))
      AND NOT EXISTS (SELECT FROM "GooglePlaceReview" g WHERE g.active AND g."googlePlaceId"=c."googlePlaceId"
        AND (g."accessOverride" IN ('VERIFIED_PRIVATE','VERIFIED_NON_COURSE') OR g."canonicalPlaceId" IS NOT NULL))
      AND ${noOutdoorBatch}
      AND NOT EXISTS (SELECT FROM "CourseDiscoveryJob" d WHERE d."courseId"=c.id AND d."activeTargetKey" IS NOT NULL)
      AND NOT EXISTS (SELECT FROM "CourseSupportVerificationRequest" v WHERE v."courseId"=c.id
        AND v.status IN ('QUEUED','CHECKING','RETRYABLE_FAILED'))
      AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a."promptVersion"='course-support-course-dispatch-v1'
        AND a.status='RUNNING' AND a.audit->'target'->>'courseId'=c.id)
    ORDER BY (c."stateCode"='CT') DESC NULLS LAST,i."lastSeenAt",c.id LIMIT 10`;
  for(const c of candidates) {
    const test=await db.teeSearch.findFirst({where:{...outdoorVerificationWhere,id:c.search,players:2,
      status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,emailDeliveries:{none:{}},
      checkLeaseToken:null,checkLeaseExpiresAt:null,recheckRequestedAt:null},
      select:{date:true,createdAt:true,localReaderJobs:{where:{courseId:c.id},orderBy:{claimedAt:"asc"},take:3}}});
    if(!test || test.localReaderJobs.length!==2)continue;
    const [first,last]=test.localReaderJobs;
    const day=test.date.toISOString().slice(0,10);
    if(!last.deviceId || first.deviceId!==last.deviceId || first.id===last.id ||
        !first.completedAt || first.completedAt>=last.createdAt || !last.completedAt ||
        !last.claimedAt || +last.claimedAt!==+c.failure ||
        test.localReaderJobs.some(j=>j.purpose!=="ALERT_CHECK" || j.teeSearchId!==c.search ||
          noteefyObservation(c,j,day,test.createdAt,now)?.status!=="ACCESS_CHALLENGE"))continue;
    const newest=await db.localReaderJob.findFirst({where:{courseId:c.id},orderBy:[{createdAt:"desc"},{id:"desc"}]});
    if(!newest || (completing && newest.id!==completing.get(c.id)?.id))continue;
    if(!completing && newest.id!==last.id) {
      const notice=noteefyNotice({...c,device:last.deviceId,upgrade:false},newest,now);
      if(notice)notices?.push(notice);
      if(notice || +now-+newest.createdAt<noteefyRecheckDelayMs)continue;
    }
    const agent=await db.localReaderAgent.findUnique({where:{deviceId:last.deviceId},select:{lastSeenAt:true,buildId:true}});
    if(!agent || agent.buildId!==liveReaderBuildId || agent.lastSeenAt>now || +now-+agent.lastSeenAt>120000)continue;
    const change=await signedUpdateAfter(db,last.deviceId,last.completedAt,now,now);
    // The 1.13.64 reader could conflate a missing account label and a
    // challenge. Only its signed corrective update can shorten this wait.
    const upgrade=change?.from==="chrome-extension-1.13.64" && change.to==="chrome-extension-1.13.65" &&
      change.at>c.changed && (completing ? change.at<=newest.createdAt : newest.id===last.id);
    if(!upgrade && +now-+test.createdAt<noteefyRecheckDelayMs)continue;
    ready.set(c.id,{...c,device:last.deviceId,upgrade});
  }
  return ready;
}
