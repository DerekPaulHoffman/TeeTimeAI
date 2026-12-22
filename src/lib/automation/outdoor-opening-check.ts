import type {Prisma} from "@prisma/client";
import {publicSheets} from "../local-reader/course-key";

// These sites first showed only empty calendars. Keep verifying the
// ordinary production path until two observations confirm open times.
export async function dueOpeningChecks(db:Prisma.TransactionClient,ids:string[]) {
  if(!ids.length) return [];
  const rows=await db.$queryRaw<{id:string;name:string;url:string;cycle:number;incidentId:string;
    revision:number;incidentStatus:"RESOLVED"|"AUTO_INVESTIGATING"}[]>`
    SELECT c.id,c.name,c."detectedBookingUrl" url,i.cycle,i.id "incidentId",i.revision,i.status "incidentStatus"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    JOIN "CourseMonitoringStatus" m ON m."courseId"=c.id
    WHERE c.id=ANY(${ids}::text[]) AND c."isPublic" AND c."monitoringMode"='LOCAL_READER_ONLY'
      AND c."providerFamilyKey"='PUBLIC_SHEET' AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT'
      AND c."activeAccessRecipeId" IS NULL
      AND ((m.state='HEALTHY' AND i.status='RESOLVED' AND i.resolution='MONITORING_RESTORED')
        OR (i."engineeringOnly" AND i.status='AUTO_INVESTIGATING' AND i.resolution IS NULL
          AND i."decisionAt" IS NULL AND i."failureClass"='READER_PARSER_MISSING'
          AND i."nextAttemptAt"<=now() AND m.state IN ('DEGRADED_RETRYING','AUTO_INVESTIGATING')
          AND i."humanReviewReason" IS NULL AND i."resolvedAt" IS NULL))
      AND i."activeBatchId" IS NULL AND i."activeRealSearchCount"=0
      AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active
        AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
      AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
      AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
        AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (t.status IN ('ACTIVE','PAUSED') OR
          (t."trafficClass"='TEST' AND t."createdAt">now()-interval '24 hours' AND
            (t."createdAt">now()-interval '2 minutes' OR EXISTS (SELECT FROM "LocalReaderJob" j
              WHERE j."teeSearchId"=t.id AND j."courseId"=c.id AND j.result->>'readerVersion'=
                CASE WHEN j."courseKey"='meadows' THEN 'public-sheet-v3' ELSE 'public-sheet-v2' END)))))
      AND NOT EXISTS (SELECT FROM "CourseProbe" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND t.mode='OUTDOOR' AND t."trafficClass"='TEST'
          AND t."syntheticMultiCycle" AND p.outcome='MATCH_FOUND' AND p."runtimeVersion" IS NOT NULL
          AND EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."teeSearchId"=t.id AND j."courseId"=c.id
            AND j.status='COMPLETED' AND j."deviceId" IS NOT NULL AND j."bookingUrl"=c."detectedBookingUrl"
            AND j.result->>'readerVersion' IN ('public-sheet-v2','public-sheet-v3') AND j.result->>'status'='AVAILABLE')
        GROUP BY p."teeSearchId",p."runtimeVersion" HAVING count(DISTINCT p."observedAt")>=2)
    ORDER BY c.id`;
  return rows.filter(c=>[publicSheets.meadows,publicSheets.trailhead,publicSheets.papillion].some(s=>s.name===c.name && s.url===c.url));
}
