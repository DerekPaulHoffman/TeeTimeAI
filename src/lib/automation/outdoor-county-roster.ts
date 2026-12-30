import { Prisma } from "@prisma/client";
import { countySites } from "./outdoor-county-sites";

// A public course on the existing outdoor roster may be missing from the
// smaller retry list. Match the exact named record and its own old or current
// official URL. No discovery of new facilities or scheduling of customer work.
export function countyRosterReview(scheduled:boolean,roster:readonly string[]) {
  if(!scheduled || !roster.length || roster.length>200 || roster.some(id=>!/^c[a-z0-9]{20,32}$/.test(id)))
    return Prisma.sql`FALSE`;
  const sites=countySites.map(s=>Prisma.sql`(c.name=${s.name} AND c.address=${s.address}
    AND c.website IN (${s.page},${s.former}) AND i."bookingUrlSnapshot" IN (${s.page},${s.former}))`);
  return Prisma.sql`(c.id=ANY(${[...roster]}::text[]) AND (${Prisma.join(sites," OR ")})
    AND c."isPublic" AND NOT c."isManual" AND c."timeZone"='America/Los_Angeles'
    AND c."providerFamilyKey"='SOURCE_MISSING' AND c."detectedBookingUrl" IS NULL
    AND c."bookingMetadata" IS NULL AND c."activeAccessRecipeId" IS NULL
    AND c."bookingMethod"='UNKNOWN' AND c."bookingAccessMode"='UNKNOWN'
    AND c."monitoringMode"='AUTOMATIC' AND c."automationEligibility"='UNKNOWN' AND c."automationReason"='NONE'
    AND i.status='NEEDS_HUMAN' AND i."failureClass"='MISSING_SOURCE'
    AND i."humanReviewReason" IN ('SOURCE_UNVERIFIED','AUTOMATION_STALLED')
    AND i."activeBatchId" IS NULL AND i."activeRealSearchCount"=0
    AND i."decisionActorId" IS NULL AND i."decisionAt" IS NULL AND i.resolution IS NULL AND i."resolvedAt" IS NULL
    AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt"<=now())
    AND EXISTS (SELECT FROM "CourseMonitoringStatus" m WHERE m."courseId"=c.id
      AND m.state='ENGINEERING_VERIFICATION_NEEDED' AND m."revalidationRequestedAt" IS NULL)
    AND NOT EXISTS (SELECT FROM "CourseSupportBatchIncident" bi JOIN "CourseSupportBatch" b ON b.id=bi."batchId"
      WHERE bi."courseId"=c.id AND (b.status IN ('CLAIMED','IMPLEMENTING','VERIFYING')
        OR b."verificationRuntimeHold" IS NOT NULL))
    AND NOT EXISTS (SELECT FROM "CourseDiscoveryJob" d WHERE d."courseId"=c.id AND d.status IN ('QUEUED','RUNNING'))
    AND NOT EXISTS (SELECT FROM "CourseSupportVerificationRequest" v WHERE v."courseId"=c.id
      AND v.status IN ('QUEUED','CHECKING','RETRYABLE_FAILED'))
    AND NOT EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."courseId"=c.id AND j.status IN ('PENDING','LEASED')))`;
}
