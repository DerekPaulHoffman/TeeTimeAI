import {Prisma, type LocalReaderJob} from "@prisma/client";
import {getLocalReaderCourseKey,getLocalReaderJobUrl} from "@/lib/local-reader/course-key";
import {getRequiredLocalReaderCapability,localReaderCapabilitiesSchema,readerSupportsCapability} from "@/lib/local-reader/capabilities";
import {createLocalReaderCourseVerificationKey} from "@/lib/local-reader/course-verification-key";
import {localReaderResultSchema} from "@/lib/local-reader/contracts";
import {liveReaderBuildId,liveReaderVersion,signedUpdateAfter} from "@/lib/local-reader/heartbeat-gap";
import {addIsoDateDays,getCourseLocalDate} from "@/lib/courses/inventory-horizon";
import {acquireCourseMonitoringWriteLockInTransaction,getCourseMonitoringEscalationDeadline} from "./course-monitoring";
import {buildProviderFailureFingerprint} from "./provider-capabilities";
import {noOutdoorBatch} from "./outdoor-parked-source";
import {outdoorVerificationWhere} from "./outdoor-verification-owner";
import {reviewedRound} from "./reviewed-outdoor-round";

type Tx=Prisma.TransactionClient;
type Candidate={id:string;incident:string;revision:number;cycle:number;updated:Date;stateRevision:number;
  name:string;url:string;zone:string;escalated:Date;failure:Date;search:string};
const changedReader="1.13.63";

// A signed Chrome update can occur between a timed-out check and a worker
// returning its assignment. Only revisit closed, delivery-free diagnostics.
// Never take an active lease, a customer alert, or an operator decision.
export async function lateReaderCandidates(db:Tx,courseId?:string) {
  return db.$queryRaw<Candidate[]>`
    SELECT c.id,c.name,c."updatedAt" updated,c."detectedBookingUrl" url,c."timeZone" zone,
      i.id incident,i.revision,i.cycle,i."escalatedAt" escalated,m.revision "stateRevision",
      m."lastFailureAt" failure,i."firstAffectedSearchId" search
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    JOIN "CourseMonitoringStatus" m ON m."courseId"=c.id
    WHERE ${courseId ? Prisma.sql`c.id=${courseId}` : Prisma.sql`true`}
      AND c."isPublic" AND c."monitoringMode"='LOCAL_READER_ONLY' AND c."activeAccessRecipeId" IS NULL
      AND c."providerFamilyKey"='WEBTRAC' AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT'
      AND c."bookingMethod"='PUBLIC_ONLINE' AND c."detectedBookingUrl"=i."bookingUrlSnapshot"
      AND c."bookingMetadata"->>'provider'='WEBTRAC' AND c."bookingMetadata"->>'bookingBaseUrl'=c."detectedBookingUrl"
      AND c."bookingMetadata"->>'courseCode'=split_part(split_part(c."detectedBookingUrl",'secondarycode=',2),'&',1)
      AND c."bookingMetadata"->>'roundHoles'=split_part(c."detectedBookingUrl",'numberofholes=',2)
      AND i."engineeringOnly" AND i."activeRealSearchCount"=0 AND i."activeBatchId" IS NULL
      AND i.status='NEEDS_HUMAN' AND i."humanReviewReason"='READER_RELOAD_REQUIRED'
      AND i.kind='READER_CANDIDATE' AND i."failureClass"='READER_PARSER_MISSING'
      AND i."decisionAt" IS NULL AND i."decisionActorId" IS NULL AND i.resolution IS NULL AND i."resolvedAt" IS NULL
      AND i."escalatedAt" IS NOT NULL AND i."lastSeenAt"=m."lastFailureAt"
      AND m.state='ENGINEERING_VERIFICATION_NEEDED' AND m."lastFailureAt">now() AT TIME ZONE 'UTC'-interval '2 days'
      AND (m."lastSuccessfulAt" IS NULL OR m."lastSuccessfulAt"<m."lastFailureAt")
      AND EXISTS (SELECT FROM "CoursePreference" p JOIN "CourseOffering" o ON o.id=p."offeringId"
        WHERE p."teeSearchId"=i."firstAffectedSearchId" AND p."courseId"=c.id AND o."courseId"=c.id
          AND o.active AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC' AND o."activeAccessRecipeId" IS NULL)
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" s ON s.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (s.status IN ('ACTIVE','PAUSED') OR s."createdAt">m."lastFailureAt"))
      AND NOT EXISTS (SELECT FROM "GooglePlaceReview" g WHERE g.active AND g."googlePlaceId"=c."googlePlaceId"
        AND (g."accessOverride" IN ('VERIFIED_PRIVATE','VERIFIED_NON_COURSE') OR g."canonicalPlaceId" IS NOT NULL))
      AND ${noOutdoorBatch}
      AND NOT EXISTS (SELECT FROM "CourseDiscoveryJob" d WHERE d."courseId"=c.id AND d."activeTargetKey" IS NOT NULL)
      AND NOT EXISTS (SELECT FROM "CourseSupportVerificationRequest" v WHERE v."courseId"=c.id
        AND v.status IN ('QUEUED','CHECKING','RETRYABLE_FAILED'))
      AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a."promptVersion"='course-support-course-dispatch-v1'
        AND a.status='RUNNING' AND a.audit->'target'->>'courseId'=c.id)
      AND NOT EXISTS (SELECT FROM "CourseMonitoringEvent" e
        WHERE e."idempotencyKey"='scoped-reader-result-'||i.id||'-'||i.cycle)
    ORDER BY (c."stateCode"='CT') DESC NULLS LAST,i."escalatedAt",c.id LIMIT 8`;
}

function signedResult(c:Candidate,j:LocalReaderJob,key:NonNullable<ReturnType<typeof getLocalReaderCourseKey>>,now:Date) {
  if(j.courseId!==c.id || j.courseKey!==key || j.players!==2 || j.requiredCapabilityKey!=="WEBTRAC_RENDERED" ||
     j.requiredParserVersion!==1 || j.readerVersion!=="webtrac-rendered-v2" || j.status!=="COMPLETED" ||
     !j.deviceId || !j.claimedAt || !j.completedAt || j.createdAt>j.claimedAt || j.completedAt<j.claimedAt ||
     j.completedAt>=j.jobExpiresAt || j.completedAt>now ||
     j.bookingUrl!==getLocalReaderJobUrl(key,j.targetDate,2,c.url))return null;
  const result=localReaderResultSchema.safeParse(j.result).data;
  return result && result.jobId===j.id && result.readerVersion===j.readerVersion && result.courseKey===j.courseKey &&
    result.evidenceAnchor==="SERVER_CLAIM" && Date.parse(result.observedAt)===+j.claimedAt &&
    result.pageUrl===j.bookingUrl ? result:null;
}

// One new verification key per course and date. A collision, even with a
// stopped job, never grants permission to reset or reassign the old row.
export async function reviewLateReaderCourse(tx:Tx,id:string,runtime:string,now:Date,current:()=>boolean) {
  await acquireCourseMonitoringWriteLockInTransaction(tx,id);
  const [c]=await lateReaderCandidates(tx,id);
  if(!c || !/^[a-f0-9]{40}$/.test(runtime) || !current() || c.escalated>now || c.updated>c.escalated)return;
  const key=getLocalReaderCourseKey(c.url);
  if(!key || !reviewedRound(c.url,null,null))return;
  const search=await tx.teeSearch.findFirst({where:{...outdoorVerificationWhere,id:c.search,
    status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,players:2,emailDeliveries:{none:{}}},
    select:{date:true}});
  if(!search)return;
  const previous=await tx.localReaderJob.findFirst({where:{courseId:id,teeSearchId:c.search,purpose:"ALERT_CHECK"},
    orderBy:[{createdAt:"desc"},{id:"desc"}]});
  if(!previous?.deviceId || !previous.completedAt || !previous.claimedAt || +c.failure!==+previous.claimedAt ||
     previous.targetDate!==search.date.toISOString().slice(0,10))return;
  const original=signedResult(c,previous,key,now);
  if(!original)return;
  const suffix=c.incident+"-"+c.cycle;
  const intent="scoped-reader-update-"+suffix;
  const marker=await tx.courseMonitoringEvent.findUnique({where:{idempotencyKey:intent}});
  const newest=await tx.localReaderJob.findFirst({where:{courseId:id},orderBy:[{createdAt:"desc"},{id:"desc"}]});
  if(!newest || (!marker && newest.id!==previous.id))return;
  const agent=await tx.localReaderAgent.findUnique({where:{deviceId:previous.deviceId}});
  const caps=localReaderCapabilitiesSchema.safeParse(agent?.capabilities).data;
  const required=getRequiredLocalReaderCapability(key,c.name,c.url);
  if(!agent || agent.buildId!==liveReaderBuildId || agent.readerVersion!==liveReaderVersion ||
    agent.lastSeenAt>now || +now-+agent.lastSeenAt>120000 || !caps ||
    !readerSupportsCapability(caps,required.key,required.parserVersion))return;
  const base={courseId:id,incidentId:c.incident,source:"COURSE_SUPPORT_RESPONDER" as const,
    fromState:"ENGINEERING_VERIFICATION_NEEDED" as const,runtimeVersion:runtime,
    readPath:"WEBTRAC_RENDERED",occurredAt:now};
  let result=original;
  if(original.status!=="ACCESS_CHALLENGE") {
    if(original.status!=="READER_ERROR" || original.pageTitle!=="Reader error: The public page did not render "+previous.targetDate+" in time.")return;
    const transition=await signedUpdateAfter(tx,previous.deviceId,previous.completedAt,c.escalated,now);
    if(!transition || transition.from.localeCompare("chrome-extension-"+changedReader,"en",{numeric:true})>=0 ||
      liveReaderVersion.localeCompare(changedReader,"en",{numeric:true})<0)return;
    const verificationKey=createLocalReaderCourseVerificationKey(id,previous.targetDate,2);
    if(!marker) {
      const today=getCourseLocalDate(now,c.zone);
      if(previous.targetDate<today || previous.targetDate>addIsoDateDays(today,7) ||
        await tx.localReaderJob.findUnique({where:{verificationKey}}) || !current())return;
      const job=await tx.localReaderJob.create({data:{purpose:"COURSE_VERIFICATION",courseId:id,courseKey:key,
        bookingUrl:previous.bookingUrl,players:2,targetDate:previous.targetDate,verificationKey,createdAt:now,
        requiredCapabilityKey:required.key,requiredParserVersion:required.parserVersion,
        jobExpiresAt:new Date(+now+300000)}});
      await tx.courseMonitoringEvent.create({data:{...base,idempotencyKey:intent,eventType:"AUTOMATION_ATTEMPTED",
        toState:base.fromState,message:"The reader updated during the investigation. One new calendar check was requested.",
        audit:{job:job.id,original:previous.id,transition:transition.id,cycle:c.cycle,revision:c.revision,
          stateRevision:c.stateRevision,updated:c.updated.toISOString()}}});
      return "queued";
    }
    const a=marker.audit as Prisma.JsonObject|null;
    if(marker.source!==base.source || marker.courseId!==id || marker.incidentId!==c.incident ||
       marker.eventType!=="AUTOMATION_ATTEMPTED" || a?.job!==newest.id || a.original!==previous.id ||
       a.transition!==transition.id || a.cycle!==c.cycle || a.revision!==c.revision ||
       a.stateRevision!==c.stateRevision || a.updated!==c.updated.toISOString() ||
       newest.purpose!=="COURSE_VERIFICATION" || newest.teeSearchId || newest.sourceContext ||
       newest.deviceId!==previous.deviceId || newest.verificationKey!==verificationKey ||
       +newest.createdAt!==+marker.occurredAt || newest.bookingUrl!==previous.bookingUrl)return;
    const fresh=signedResult(c,newest,key,now);
    if(!fresh)return;
    result=fresh;
  }
  if(!current())return;
  const denied=result.status==="ACCESS_CHALLENGE" && !result.slots.length && [
    "Reader error: The public course search returned HTTP 403.",
    "Reader error: The public course search displayed an access challenge.",
  ].includes(result.pageTitle);
  const readable=!!marker && newest.claimedAt && newest.claimedAt>marker.occurredAt &&
    (result.status==="NO_AVAILABILITY" && !result.slots.length ||
     result.status==="AVAILABLE" && result.slots.length>0 &&
     result.slots.every(s=>s.startsAtLocal.startsWith(newest.targetDate+"T")));
  if(!denied && !readable)return;
  // The standalone check can correct the investigation or request another
  // cycle. It never closes the incident or marks the course healthy.
  const failureClass=denied?"CHALLENGE":"UNKNOWN";
  const fingerprint=buildProviderFailureFingerprint({providerFamilyKey:"WEBTRAC",failureClass,operation:"AVAILABILITY"});
  const message=denied?"The updated reader encountered an access restriction on the course calendar.":
    "The updated reader loaded the course calendar. Two fresh monitoring checks are still required.";
  await tx.courseSupportIncident.update({where:{id:c.incident,cycle:c.cycle,revision:c.revision,
    activeBatchId:null,decisionAt:null,status:"NEEDS_HUMAN",humanReviewReason:"READER_RELOAD_REQUIRED"},
    data:{revision:{increment:1},failureClass,failureFingerprint:fingerprint,latestMessage:message,
      ...(denied?{humanReviewReason:"CAPTCHA_OR_QUEUE" as const,nextAction:"Recheck public access when the restriction changes."}:
        {status:"AUTO_INVESTIGATING" as const,cycle:{increment:1},attemptCount:0,escalatedAt:null,
          humanReviewReason:null,nextReminderAt:null,nextAttemptAt:now,
          nextAction:"Verify the current course and date with independent signed reads.",
          escalationDeadlineAt:getCourseMonitoringEscalationDeadline(now,0)})}});
  await tx.courseMonitoringStatus.update({where:{courseId:id,revision:c.stateRevision,state:base.fromState},
    data:{revision:{increment:1},failureFingerprint:fingerprint,...(denied?{}:{state:"AUTO_INVESTIGATING" as const,
      nextAutomaticAttemptAt:now,stateChangedAt:now,revalidationRequestedAt:marker!.occurredAt})}});
  await tx.courseMonitoringEvent.create({data:{...base,idempotencyKey:"scoped-reader-result-"+suffix,
    eventType:denied?"HUMAN_REVIEW_REQUESTED":"REVALIDATION_REQUESTED",
    toState:denied?base.fromState:"AUTO_INVESTIGATING",message,failureFingerprint:fingerprint,
    audit:{job:newest.id,priorCycle:c.cycle,cycle:denied?c.cycle:c.cycle+1,monitoringProofRecorded:false}}});
  return denied?"access restricted":"verification requested";
}

export async function reviewLateReaderUpdate(db:Prisma.DefaultPrismaClient,runtime:string,current:()=>boolean) {
  if(!current())return;
  const rows=await lateReaderCandidates(db);
  for(const row of rows) {
    try {
      const outcome=await db.$transaction(tx=>reviewLateReaderCourse(tx,row.id,runtime,new Date(),current),
        {isolationLevel:"Serializable",timeout:15000});
      if(outcome)console.log({course:row.name,readerUpdate:outcome});
      if(outcome==="queued")break;
    } catch { console.warn("Reader update review deferred for",row.name); }
  }
}
