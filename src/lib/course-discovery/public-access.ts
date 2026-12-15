import { prisma } from "@/lib/prisma";
import type { ActiveAutomationSearch } from "@/lib/automation/db-service";

type Course = ActiveAutomationSearch["preferences"][number]["course"];

// Some saved courses predate public classification. Only fill an unknown value
// for the current read, and only from an exact, active, non-alias review.
export async function hasVerifiedPublicAccess(course: Pick<Course,
  "isPublic" | "googlePlaceId" | "name" | "latitude" | "longitude">) {
  if (course.isPublic !== null) return course.isPublic === true;
  if (!course.googlePlaceId || course.latitude == null || course.longitude == null) return false;
  const review = await prisma.googlePlaceReview.findUnique({
    where: { googlePlaceId: course.googlePlaceId },
    select: { active: true, accessOverride: true, name: true, canonicalPlaceId: true, latitude: true, longitude: true },
  });
  return review?.active === true && review.accessOverride === "VERIFIED_PUBLIC" &&
    review.canonicalPlaceId === null && review.name === course.name &&
    review.latitude != null && review.longitude != null &&
    Math.abs(review.latitude - course.latitude) < 0.002 && Math.abs(review.longitude - course.longitude) < 0.002;
}
