import { Prisma } from "@prisma/client";
import { noOutdoorBatch } from "./outdoor-parked-source";
import { outdoorVerificationEmail, outdoorVerificationOwner } from "./outdoor-verification-owner";

// Allow one new pair after an interrupted handoff. The marker and the
// stopped, delivery-free test were committed together. Never resume a
// search, claim a worker's batch or reuse either earlier observation.
const interrupted=Prisma.sql`(c."monitoringMode"='LOCAL_READER_ONLY' AND c."bookingMethod"='PUBLIC_ONLINE'
    AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT' AND i."bookingUrlSnapshot"=c."detectedBookingUrl"
    AND i.status='AUTO_INVESTIGATING' AND i."engineeringOnly" AND i."humanReviewReason" IS NULL
    AND i."failureClass"='UNKNOWN' AND i."nextAttemptAt" IS NOT NULL
    AND EXISTS (SELECT FROM "CourseMonitoringEvent" e
      JOIN "CourseMonitoringStatus" m ON m."courseId"=e."courseId"
      JOIN "CoursePreference" p ON p."courseId"=e."courseId"
      JOIN "TeeSearch" t ON t.id=p."teeSearchId" AND t."createdAt"=m."stateChangedAt"
      JOIN "User" u ON u.id=t."userId"
      WHERE e."courseId"=c.id AND e."incidentId"=i.id AND e."eventType"='AUTOMATION_ATTEMPTED'
        AND e.source='COURSE_SUPPORT_RESPONDER' AND e."evidenceUrl"=c."detectedBookingUrl"
        AND e.audit->>'action'='verify_dated_outdoor_sheet' AND e.audit->>'cycle'=i.cycle::text
        AND e.audit->>'detachedCps'='initial' AND e.audit->>'website'=c.website AND e.audit->>'address'=c.address
        AND m.state='AUTO_INVESTIGATING' AND m."revalidationRequestedAt" IS NOT NULL
        AND t.mode='OUTDOOR' AND t."trafficClass"='TEST' AND t."syntheticMultiCycle"
        AND t.status='CANCELLED' AND t."checkStatus"='STOPPED' AND t."nextCheckAt" IS NULL
        AND u."clerkUserId"=${outdoorVerificationOwner} AND u.email=${outdoorVerificationEmail}
        AND t."alertEmail"=${outdoorVerificationEmail} AND cardinality(t."additionalEmails")=0
        AND NOT EXISTS (SELECT FROM "SearchEmailDelivery" d WHERE d."teeSearchId"=t.id)
        AND NOT EXISTS (SELECT FROM "CourseMonitoringEvent" retry
          WHERE retry."courseId"=c.id AND retry."incidentId"=i.id AND retry.audit->>'cycle'=i.cycle::text
            AND retry.audit->>'detachedCps'='followup')))`;

// A previous investigation can retain the provider's public search URL while
// the course stores the tenant root. Consider these outside the original
// roster only while both still agree and the case is completely detached.
// Apply the same predicate at selection and in the serializable handoff.
export function detachedCpsReview(scheduled:boolean) {
  return Prisma.sql`(${scheduled} AND c."isPublic" AND c."providerFamilyKey"='CPS'
    AND c."detectedPlatform"='CUSTOM' AND c."activeAccessRecipeId" IS NULL
    AND c."detectedBookingUrl" ~ '^https://[a-z0-9][a-z0-9-]{0,61}[a-z0-9][.]cps[.]golf/$'
    AND c.website LIKE 'https://%' AND c.address IS NOT NULL
    AND c."automationEligibility"='NEEDS_REVIEW' AND c."automationReason"='OTHER'
    AND c."bookingMetadata" IS NULL AND c."bookingWindowDaysAhead" IS NULL
    AND c."bookingWindowEvidenceUrl" IS NULL AND c."bookingReleaseTimeLocal" IS NULL
    AND c."observedInventoryHorizonDaysAhead" IS NULL
    AND i."providerFamilyKey"='CPS' AND i."courseNameSnapshot"=c.name
    AND ((c."monitoringMode"='AUTOMATIC' AND c."bookingMethod"='UNKNOWN' AND c."bookingAccessMode"='UNKNOWN'
      AND i."bookingUrlSnapshot"=(c."detectedBookingUrl" || 'onlineresweb/search-teetime')
      AND i.status='NEEDS_HUMAN' AND i."humanReviewReason"='SOURCE_UNVERIFIED'
      AND i."failureClass"='MISSING_SOURCE'
      AND EXISTS (SELECT FROM "CourseMonitoringStatus" m WHERE m."courseId"=c.id
        AND m.state='ENGINEERING_VERIFICATION_NEEDED' AND m."revalidationRequestedAt" IS NULL))
      OR ${interrupted})
    AND ${unownedCpsSource})`;
}

// A first-time discovery must come from an approved scheduled review.
// The event's exact URL is checked separately before queueing and binding.
export function missingCpsReview(scheduled:boolean) {
  return Prisma.sql`(${scheduled} AND c."isPublic" AND c."providerFamilyKey"='SOURCE_MISSING'
    AND c."detectedBookingUrl" IS NULL AND c."activeAccessRecipeId" IS NULL
    AND c.website LIKE 'https://%' AND c.address IS NOT NULL AND i."bookingUrlSnapshot"=c.website
    AND c."monitoringMode"='AUTOMATIC' AND c."bookingMethod"='UNKNOWN' AND c."bookingAccessMode"='UNKNOWN'
    AND c."automationEligibility"='UNKNOWN' AND c."automationReason"='NONE'
    AND c."bookingMetadata" IS NULL AND c."bookingWindowDaysAhead" IS NULL
    AND c."bookingWindowEvidenceUrl" IS NULL AND c."bookingReleaseTimeLocal" IS NULL
    AND c."observedInventoryHorizonDaysAhead" IS NULL AND i."courseNameSnapshot"=c.name
    AND i.status='AUTO_INVESTIGATING' AND i."failureClass"='MISSING_SOURCE' AND i."humanReviewReason" IS NULL
    AND ${unownedCpsSource})`;
}

const unownedCpsSource=Prisma.sql`(i."decisionActorId" IS NULL
    AND i."decisionAt" IS NULL AND i.resolution IS NULL AND i."resolvedAt" IS NULL
    AND i."ownerNotifiedAt" IS NULL AND i."escalationNotifiedAt" IS NULL AND i."resolutionNotifiedAt" IS NULL
    AND i."activeRealSearchCount"=0 AND i."activeBatchId" IS NULL
    AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt" <= now() AT TIME ZONE 'utc')
    AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind='OUTDOOR'
      AND o."publicAccessStatus"='PUBLIC' AND o."activeAccessRecipeId" IS NULL
      AND o."providerFamilyKey"='SOURCE_MISSING' AND o."bookingUrl" IS NULL)
    AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
    AND NOT EXISTS (SELECT FROM "GooglePlaceReview" g WHERE g."googlePlaceId"=c."googlePlaceId"
      AND g.active AND (g."accessOverride" IN ('VERIFIED_PRIVATE','VERIFIED_NON_COURSE') OR g."canonicalPlaceId" IS NOT NULL))
    AND ${noOutdoorBatch}
    AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
      AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
    AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
      WHERE p."courseId"=c.id AND (t.status IN ('ACTIVE','PAUSED') OR
        (t."trafficClass"='TEST' AND t."createdAt" > (now() AT TIME ZONE 'utc') - interval '12 hours'))))`;
