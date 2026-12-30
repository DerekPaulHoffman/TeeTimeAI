import type {Prisma} from "@prisma/client";
import {publicSheets} from "../local-reader/course-key";
import {cityClubName} from "../local-reader/omaha-profile";
import {sheetRechecks} from "./outdoor-sheet-recheck";

// These sites first showed only empty calendars. Keep verifying the
// ordinary production path until two observations confirm open times.
export async function dueOpeningChecks(db:Prisma.TransactionClient,ids:string[]) {
  if(!ids.length) return [];
  const rows=await db.$queryRaw<{id:string;name:string;url:string;cycle:number;incidentId:string;family:string;
    revision:number;incidentStatus:"RESOLVED"|"AUTO_INVESTIGATING"|"NEEDS_HUMAN"}[]>`
    SELECT c.id,c.name,c."providerFamilyKey" family,c."detectedBookingUrl" url,i.cycle,i.id "incidentId",i.revision,i.status "incidentStatus"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    JOIN "CourseMonitoringStatus" m ON m."courseId"=c.id
    WHERE c.id=ANY(${ids}::text[]) AND c."isPublic" AND ((c."monitoringMode"='AUTOMATIC'
      AND (c."providerFamilyKey" IN ('QUICK18','TEEITUP') OR
        (c."providerFamilyKey"='CHRONOGOLF' AND c."bookingMetadata"->'requireCourseIdentity'='true'::jsonb))
      AND i.status='RESOLVED'
      AND c."bookingMetadata"->>'bookingBaseUrl'=c."detectedBookingUrl"
      AND c."automationEligibility"='ALLOWED' AND c."bookingMethod"='PUBLIC_ONLINE'
      AND EXISTS(SELECT FROM "CourseMonitoringEvent" e WHERE e."courseId"=c.id AND e."incidentId"=i.id
        AND e."evidenceUrl"=c."detectedBookingUrl" AND e.source='COURSE_SUPPORT_RESPONDER'
        AND e.audit->>'action'='verified_public_calendar' AND e.audit->>'cycle'=i.cycle::text))
      OR (c."monitoringMode"='LOCAL_READER_ONLY'
      AND (c."providerFamilyKey"='PUBLIC_SHEET' OR
        (c."providerFamilyKey"='GOLFNOW' AND c."detectedBookingUrl"=${publicSheets.lakeside.url}
          AND c."bookingMetadata"->>'facilityId'='15905'
          AND c."bookingMetadata"->>'bookingBaseUrl'=c."detectedBookingUrl")
        OR (c."providerFamilyKey"='TENFORE' AND i.status='RESOLVED'
        AND c."detectedBookingUrl" ~ '^https://fox[.]tenfore[.]golf/[a-z0-9-]+$'
        AND EXISTS(SELECT FROM "CourseMonitoringEvent" e WHERE e."courseId"=c.id AND e."incidentId"=i.id
          AND e."evidenceUrl"=c."detectedBookingUrl" AND e.source='COURSE_SUPPORT_RESPONDER'
          AND e.audit->>'action'='verify_dated_outdoor_sheet' AND e.audit->>'cycle'=i.cycle::text)))))
      AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT'
      AND c."activeAccessRecipeId" IS NULL
      AND ((m.state='HEALTHY' AND i.status='RESOLVED' AND i.resolution='MONITORING_RESTORED')
        OR (i."engineeringOnly" AND i.resolution IS NULL
          AND i."decisionAt" IS NULL AND i."failureClass"='READER_PARSER_MISSING'
          AND i."resolvedAt" IS NULL AND (
            (i.status='AUTO_INVESTIGATING' AND i."nextAttemptAt"<=now()
              AND m.state IN ('DEGRADED_RETRYING','AUTO_INVESTIGATING') AND i."humanReviewReason" IS NULL)
            OR (i.status='NEEDS_HUMAN' AND m.state='ENGINEERING_VERIFICATION_NEEDED'
              AND i."humanReviewReason"='AUTOMATION_STALLED' AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt"<=now())
              AND c."providerFamilyKey"='PUBLIC_SHEET'
              AND c."detectedBookingUrl" IN (${publicSheets.trailhead.url},${publicSheets.meadows.url})))))
      AND i."activeBatchId" IS NULL AND i."activeRealSearchCount"=0
      AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active
        AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
      AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
      AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
        AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (t.status IN ('ACTIVE','PAUSED') OR
          (t."trafficClass"='TEST' AND t."createdAt">now()-
            CASE WHEN i.status IN ('AUTO_INVESTIGATING','NEEDS_HUMAN') AND t."syntheticMultiCycle" AND t.status='CANCELLED'
              AND t."checkStatus"='STOPPED' THEN interval '1 hour' ELSE interval '24 hours' END AND
            (c."monitoringMode"='AUTOMATIC' OR t."createdAt">now()-interval '2 minutes' OR EXISTS (SELECT FROM "LocalReaderJob" j
              WHERE j."teeSearchId"=t.id AND j."courseId"=c.id AND j.result->>'readerVersion'=
                CASE WHEN c."providerFamilyKey"='TENFORE' THEN 'tenfore-rendered-v5'
                  WHEN j."courseKey"='lakeside' THEN 'public-sheet-v5'
                  WHEN j."courseKey"='trailhead' THEN 'public-sheet-v7'
                  WHEN j."courseKey"='meadows' THEN 'public-sheet-v6' ELSE 'public-sheet-v2' END)))))
      AND (c."providerFamilyKey"='PUBLIC_SHEET' OR NOT EXISTS (SELECT FROM "CourseProbe" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND t.mode='OUTDOOR' AND t."trafficClass"='TEST'
          AND t."syntheticMultiCycle" AND p.outcome='MATCH_FOUND' AND p."runtimeVersion" IS NOT NULL
          AND (c."monitoringMode"='AUTOMATIC' OR EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."teeSearchId"=t.id AND j."courseId"=c.id
            AND j.status='COMPLETED' AND j."deviceId" IS NOT NULL AND j.result->>'status'='AVAILABLE'
            AND ((c."providerFamilyKey"='TENFORE' AND j.result->>'readerVersion'='tenfore-rendered-v5'
              AND j."bookingUrl"=c."detectedBookingUrl"||'?date='||j."targetDate")
              OR (j."courseKey"='lakeside' AND j.result->>'readerVersion'='public-sheet-v5'
                AND starts_with(j."bookingUrl",c."detectedBookingUrl"||'#date='))
              OR (j."bookingUrl"=c."detectedBookingUrl" AND j.result->>'readerVersion' IN ('public-sheet-v2','public-sheet-v3','public-sheet-v6','public-sheet-v7')))))
        GROUP BY p."teeSearchId",p."runtimeVersion" HAVING count(DISTINCT p."observedAt")>=2))
    ORDER BY c.id`;
  const allowed=rows.filter(c=>["TENFORE","QUICK18","TEEITUP"].includes(c.family) ||
    (c.family==="CHRONOGOLF" && !!cityClubName(c.url)) ||
    (c.family==="GOLFNOW" ? c.name===publicSheets.lakeside.name && c.url===publicSheets.lakeside.url :
      c.family==="PUBLIC_SHEET" && [publicSheets.meadows,publicSheets.trailhead,publicSheets.papillion]
        .some(s=>s.name===c.name && s.url===c.url)));
  // An older pair cannot retire a newer failed check. The planner and the
  // pre-write eligibility check both require the same two signed reads.
  const idsToCheck=allowed.filter(c=>c.family==="PUBLIC_SHEET" && c.incidentStatus==="RESOLVED").map(c=>c.id);
  const {openings}=await sheetRechecks(db,idsToCheck,new Date());
  return allowed.filter(c=>!openings.has(c.id));
}
