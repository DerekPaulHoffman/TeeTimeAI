import { Prisma } from "@prisma/client";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { validTenForeReading } from "./outdoor-tenfore-proof";
import { isOutdoorVerification } from "./outdoor-verification-owner";
import type { ActiveAutomationSearch } from "./db-service";

// The historic recovery list deliberately excludes shared venues. Only a
// scheduled pass can recheck an established outdoor tenant whose signed
// reader reported a pause. The sibling bay calendar is never a fallback.
// Both the scheduler and the serializable handoff use this same scope.
export function tenForeReopening(scheduled: boolean, includeWaiting=false) {
  return Prisma.sql`LEFT JOIN LATERAL (
    SELECT o.id AS outdoor, p."verificationKey" AS previous, j.id AS latest,
      CASE WHEN wait.cooling THEN j.id END AS notice,
      jsonb_build_array(o.id,o."updatedAt",o."monitoringRevision",s.id,s."updatedAt",s."monitoringRevision",
        si.id,si."updatedAt",m.revision,m."stateChangedAt",c."updatedAt",i.id,i.revision,i.cycle)::text AS binding
    FROM "CourseOffering" o
    JOIN "CourseOffering" s ON s."courseId"=o."courseId" AND s.kind='SIMULATOR'
    JOIN "SimulatorSupportIncident" si ON si."offeringId"=s.id AND si.status='RESOLVED' AND si."resolvedAt" IS NOT NULL
    JOIN "CourseMonitoringStatus" m ON m."courseId"=o."courseId"
    JOIN LATERAL (
      SELECT h."verificationKey" FROM "LocalReaderJob" h
      WHERE h."courseId"=o."courseId" AND h.purpose='COURSE_VERIFICATION' AND h."teeSearchId" IS NULL
        AND h."sourceContext" IS NULL AND h.status='COMPLETED' AND h."deviceId" IS NOT NULL
        AND h."requiredCapabilityKey"='TENFORE_RENDERED' AND h."requiredParserVersion"=2
        AND h."readerVersion"='tenfore-rendered-v5' AND h.result->>'status'='BOOKING_PAUSED'
        AND h."courseKey"='tenfore:'||split_part(o."bookingUrl",'/',4)
        AND h."bookingUrl"=o."bookingUrl"||'?date='||h."targetDate"
        AND h.result->>'pageUrl'=h."bookingUrl" AND h.result->>'courseKey'=h."courseKey"
        AND h.result->>'jobId'=h.id AND h.result->>'evidenceAnchor'='SERVER_CLAIM'
        AND h."verificationKey" ~ '^[a-f0-9]{64}$' AND h."claimedAt"<=h."completedAt"
        AND h."completedAt"<=m."stateChangedAt" AND h."completedAt"<=h."jobExpiresAt"
      ORDER BY h."createdAt" DESC,h.id DESC LIMIT 1
    ) p ON true
    JOIN LATERAL (
      -- A timed-out request with no reply isn't a new description of the
      -- provider. Keep the last actual reply, including denials and pauses.
      SELECT a.* FROM "LocalReaderJob" a WHERE a."courseId"=o."courseId"
        AND a.purpose IN ('COURSE_VERIFICATION','ALERT_CHECK')
        AND NOT (a.status='EXPIRED' AND a.result IS NULL AND a."jobExpiresAt"<=now())
      ORDER BY a."createdAt" DESC,a.id DESC LIMIT 1
    ) j ON true
    CROSS JOIN LATERAL (SELECT j.result->>'status' IN ('ACCESS_CHALLENGE','BOOKING_PAUSED')
      AND j."completedAt">now()-interval '24 hours' AS cooling) wait
    WHERE ${scheduled} AND c."providerFamilyKey"='TENFORE' AND c."isPublic"
      AND c."monitoringMode"='LOCAL_READER_ONLY' AND c."detectedPlatform"='CUSTOM'
      AND c."automationReason"='CAPTCHA_OR_QUEUE' AND c."bookingAccessMode"='CAPTCHA_OR_QUEUE'
      AND c."automationEligibility"='NEEDS_REVIEW' AND c."bookingMethod"='PUBLIC_ONLINE'
      AND c.website IS NOT NULL AND c.address IS NOT NULL AND c."bookingMetadata" IS NULL
      AND c."activeAccessRecipeId" IS NULL
      AND c."detectedBookingUrl" ~ '^https://fox[.]tenfore[.]golf/[a-z0-9][a-z0-9-]{0,127}$'
      AND i."providerFamilyKey"='TENFORE' AND i."bookingUrlSnapshot"=c."detectedBookingUrl"
      AND i."engineeringOnly" AND i."activeBatchId" IS NULL AND i."activeRealSearchCount"=0
      AND i."decisionActorId" IS NULL AND i."decisionAt" IS NULL AND i.resolution IS NULL AND i."resolvedAt" IS NULL
      AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt"<=now())
      AND ((i.status='NEEDS_HUMAN' AND i."humanReviewReason"='AUTOMATION_STALLED'
        AND i."failureClass"='MISSING_SOURCE' AND m.state='ENGINEERING_VERIFICATION_NEEDED'
        AND m."revalidationRequestedAt" IS NULL)
        OR (i.status='AUTO_INVESTIGATING' AND i."humanReviewReason" IS NULL AND i."failureClass"='UNKNOWN'
          AND m.state='AUTO_INVESTIGATING' AND EXISTS (SELECT FROM "CourseMonitoringEvent" e
            WHERE e."courseId"=c.id AND e."incidentId"=i.id AND e.source='COURSE_SUPPORT_RESPONDER'
              AND e."evidenceUrl"=c."detectedBookingUrl" AND e.audit->>'action'='verify_reopened_tenant'
              AND e.audit->>'cycle'=i.cycle::text)))
      AND o."courseId"=c.id AND o.id='outdoor-'||c.id AND o.active AND o.kind='OUTDOOR'
      AND o."publicAccessStatus"='PUBLIC' AND o."providerFamilyKey"='TENFORE'
      AND o."bookingUrl"=c."detectedBookingUrl" AND o."activeAccessRecipeId" IS NULL
      AND o."monitoringMode"='LOCAL_READER_ONLY' AND o."automationEligibility"='NEEDS_REVIEW'
      AND s.active AND s."publicAccessStatus"='PUBLIC' AND s."providerFamilyKey"='TENFORE_BAYS'
      AND s."bookingUrl"=c."detectedBookingUrl"||'/activities/simulator-bays'
      AND s."monitoringState"='HEALTHY' AND s."automationEligibility"='ALLOWED'
      AND s."activeAccessRecipeId" IS NULL AND s."observationToken" IS NULL AND o."observationToken" IS NULL
      AND j.status='COMPLETED' AND j."deviceId" IS NOT NULL AND j."completedAt"<=now()
      AND j."courseKey"='tenfore:'||split_part(o."bookingUrl",'/',4)
      AND j."bookingUrl"=o."bookingUrl"||'?date='||j."targetDate" AND j.result->>'pageUrl'=j."bookingUrl"
      AND (${includeWaiting} OR NOT wait.cooling)
      AND (j.result->>'status' IN ('BOOKING_PAUSED','AVAILABLE','NO_AVAILABILITY')
        OR (j.result->>'status'='ACCESS_CHALLENGE' AND j.purpose='COURSE_VERIFICATION'
          AND j."teeSearchId" IS NULL AND j.players=2 AND j."sourceContext" IS NULL
          AND j."requiredCapabilityKey"='TENFORE_RENDERED' AND j."requiredParserVersion"=2
          AND j."readerVersion"='tenfore-rendered-v5' AND j.result->>'evidenceAnchor'='SERVER_CLAIM'
          AND j.result->>'jobId'=j.id AND j.result->>'courseKey'=j."courseKey"
          AND j."claimedAt"<=j."completedAt" AND j."completedAt"<j."jobExpiresAt"))
      AND NOT EXISTS (SELECT FROM "SimulatorCalendar" sc WHERE sc."offeringId"=s.id AND sc."leaseToken" IS NOT NULL)
      AND NOT EXISTS (SELECT FROM "CourseSupportVerificationRequest" v WHERE v."courseId"=c.id AND v.status IN ('QUEUED','CHECKING'))
      AND NOT EXISTS (SELECT FROM "CourseDiscoveryJob" d WHERE d."courseId"=c.id AND d.status IN ('QUEUED','RUNNING'))
      AND NOT EXISTS (SELECT FROM "LocalReaderJob" l WHERE l."courseId"=c.id
        AND (l.status IN ('PENDING','LEASED') OR l."leaseExpiresAt">now()))
      AND NOT EXISTS (SELECT FROM "CourseSupportBatchIncident" b JOIN "CourseSupportBatch" r ON r.id=b."batchId"
        WHERE b."courseId"=c.id AND r.status IN ('CLAIMED','IMPLEMENTING','VERIFYING'))
      AND NOT EXISTS (SELECT FROM "CoursePreference" f JOIN "TeeSearch" t ON t.id=f."teeSearchId"
        WHERE (f."courseId"=c.id OR f."offeringId" IN (s.id,o.id)) AND (t.status IN ('ACTIVE','PAUSED')
          OR (t."trafficClass"='TEST' AND t."createdAt">now()-interval '12 hours')))
      AND NOT EXISTS (SELECT FROM "AutomationRun" r WHERE r.status='RUNNING'
        AND r."promptVersion"='course-support-course-dispatch-v1'
        AND (r.audit->'target'->>'courseId'=c.id OR r.audit->'target'->>'offeringId' IN (s.id,o.id)))
  ) reopening ON true`;
}

export type Reopening = {
  binding: string | null;
  outdoor: string | null;
  previous: string | null;
  latest: string | null;
};

export function sameReopening(before: Reopening, current: Reopening, offeringId: string,
  job: {id: string; courseId: string; targetDate: string; verificationKey: string | null}) {
  return !!before.binding && before.binding === current.binding &&
    !!before.previous && before.previous === current.previous &&
    offeringId === before.outdoor && offeringId === current.outdoor &&
    current.latest === job.id && job.verificationKey !== current.previous &&
    job.verificationKey === createLocalReaderCourseVerificationKey(job.courseId, job.targetDate, 2);
}

// Reuse only the authorization for this particular no-send check. No time
// or match is ever taken from the preflight. The alert reader still has to
// perform an independent check each time the deployed workflow runs.
export async function reopenedOutdoorCheck(
  db: Pick<Prisma.TransactionClient,"courseMonitoringEvent"|"localReaderJob">,
  search: ActiveAutomationSearch, preference: ActiveAutomationSearch["preferences"][number],
  source: string, now: Date,
) {
  const {course,courseId,offering,offeringId}=preference;
  const status=course.monitoringStatus, incident=course.supportIncident;
  if(!isOutdoorVerification(search) || search.status!=="ACTIVE" || search.players!==2 ||
      !(search.createdAt<=now && +now- +search.createdAt<15*60000) ||
      !offering || offeringId!=="outdoor-"+courseId || offering.id!==offeringId || offering.kind!=="OUTDOOR" ||
      offering.courseId!==courseId || offering.bookingUrl!==source || !offering.active ||
      offering.publicAccessStatus!=="PUBLIC" || offering.providerFamilyKey!=="TENFORE" ||
      offering.activeAccessRecipeId || course.bookingMetadata!==null ||
      !incident?.engineeringOnly || incident.activeRealSearchCount!==0 || incident.escalatedAt ||
      incident.status!=="AUTO_INVESTIGATING" || status?.state!=="AUTO_INVESTIGATING" ||
      !status.revalidationRequestedAt || !status.nextAutomaticAttemptAt || status.nextAutomaticAttemptAt>now ||
      (status.lastFailureAt && status.lastFailureAt>=status.revalidationRequestedAt)) return false;
  const event=await db.courseMonitoringEvent.findFirst({where:{
    courseId,incidentId:incident.id,source:"COURSE_SUPPORT_RESPONDER",eventType:"AUTOMATION_ATTEMPTED",
    evidenceUrl:source, audit:{path:["action"],equals:"verify_reopened_tenant"},
  }, orderBy:[{occurredAt:"desc"},{id:"desc"}],select:{audit:true}});
  const audit=event?.audit;
  if(!audit || typeof audit!=="object" || Array.isArray(audit) || audit.cycle!==incident.cycle ||
      audit.offeringId!==offeringId || audit.verificationStartedAt!==search.createdAt.toISOString() ||
      typeof audit.jobId!=="string") return false;
  const job=await db.localReaderJob.findFirst({where:{
    id:audit.jobId,courseId,teeSearchId:null,purpose:"COURSE_VERIFICATION",
    targetDate:search.date.toISOString().slice(0,10),completedAt:{lte:search.createdAt},
    resultExpiresAt:{gt:search.createdAt},createdAt:{gt:course.updatedAt,gte:status.revalidationRequestedAt},
  }});
  return !!job && validTenForeReading(job,source,search.players);
}
