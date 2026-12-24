import { createHash } from "node:crypto";
import type { AutomationEligibility, AutomationReason, BookingMethod, CourseMonitoringMode, DetectedPlatform } from "@prisma/client";
import {
  canonicalizeCourseProviderExecutionEvidence,
  stableCourseProviderExecutionEvidenceValue,
} from "./course-provider-execution-evidence";

export function buildCourseSupportProviderSnapshotFingerprint(input: {
  timeZone?: string | null;
  website?: string | null;
  detectedBookingUrl?: string | null;
  detectedPlatform: DetectedPlatform;
  providerFamilyKey?: string | null;
  bookingMethod: BookingMethod;
  bookingWindowDaysAhead?: number | null;
  bookingWindowEvidenceUrl?: string | null;
  bookingReleaseTimeLocal?: string | null;
  bookingWindowSource?: string | null;
  bookingWindowConfidence?: number | null;
  automationEligibility: AutomationEligibility;
  automationReason: AutomationReason;
  monitoringMode?: CourseMonitoringMode;
  bookingAccessMode?: string | null;
  isPublic?: boolean | null;
  intelligenceVerifiedAt?: Date | null;
  intelligenceReviewAt?: Date | null;
  intelligenceConfidence?: number | null;
  bookingMetadata?: unknown;
  layoutHoleCounts?: number[];
  layoutHolesVerifiedAt?: Date | null;
}) {
  return createHash("sha256")
    .update(
      stableCourseProviderExecutionEvidenceValue(
        canonicalizeCourseProviderExecutionEvidence(input),
      ),
    )
    .digest("hex");
}
