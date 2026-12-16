import { normalizeLayoutHoleCounts } from "@/lib/courses/course-layout";
import { getCourseAlertSupport } from "@/lib/courses/intelligence";
import { readSharedFacilityScope } from "@/lib/courses/shared-facility-scope";
import { getLocalReaderCourseKey } from "@/lib/local-reader/course-key";
import { lookupOutdoorCourseById, type CourseCandidate } from "@/lib/places/google";
import { loadActiveGooglePlaceReviewIndex, type GooglePlaceReviewIndex } from "@/lib/places/google-place-reviews";
import { filterPersistedCoursesByPlaceReviews } from "@/lib/places/persisted-course-fallback";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

const courseFields = {
  id: true, googlePlaceId: true, name: true, address: true, latitude: true, longitude: true,
  timeZone: true, isPublic: true, layoutHoleCounts: true, layoutHolesVerifiedAt: true,
  bookingMetadata: true, bookingMethod: true, bookingAccessMode: true, detectedBookingUrl: true,
  automationEligibility: true, automationReason: true, monitoringStatus: { select: { state: true } },
  offerings: { where: { kind: "SIMULATOR" }, select: { id: true } }
} as const;
type FavoriteRow = Prisma.CourseGetPayload<{ select: typeof courseFields }>;

async function toCandidates(rows: FavoriteRow[], reviews: GooglePlaceReviewIndex): Promise<CourseCandidate[]> {
  // A facility can share one Places ID across multiple independently ranked courses.
  const scopes = rows.map(row => readSharedFacilityScope(row.bookingMetadata, row.id));
  const rootIds = scopes.flatMap(scope => scope ? [scope.rootCourseId] : []);
  const roots = rootIds.length ? await prisma.course.findMany({
    where: { id: { in: rootIds } }, select: { id: true, googlePlaceId: true, isPublic: true, bookingMetadata: true }
  }) : [];
  return rows.map((row, index) => {
    const scope = scopes[index];
    const root = scope ? roots.find(item => item.id === scope.rootCourseId) : row;
    const validRoot = root && (!scope || (root.isPublic === true &&
      JSON.stringify(readSharedFacilityScope(root.bookingMetadata, root.id)) === JSON.stringify(scope)));
    const reviewedPublic = root?.googlePlaceId &&
      reviews.byPlaceId.get(root.googlePlaceId)?.accessOverride === "VERIFIED_PUBLIC";
    // A pending simulator rental can also have a Course row with null outdoor access.
    const simulatorOnly = row.isPublic === null && row.offerings.length > 0 && !reviewedPublic;
    const eligible = validRoot && row.isPublic !== false && !simulatorOnly &&
      filterPersistedCoursesByPlaceReviews([root], reviews).length > 0 &&
      (!scope || !row.googlePlaceId || filterPersistedCoursesByPlaceReviews([row], reviews).length > 0);
    const localReader = getLocalReaderCourseKey(row.detectedBookingUrl) &&
      !row.monitoringStatus?.state.startsWith("FINAL_");
    return {
      courseId: row.id,
      googlePlaceId: root?.googlePlaceId ?? "",
      name: row.name,
      address: row.address ?? undefined,
      latitude: row.latitude,
      longitude: row.longitude,
      timeZone: row.timeZone,
      publicAccessStatus: !eligible ? "REVIEW_REQUIRED" : row.isPublic ? "PUBLIC" : "UNVERIFIED",
      layoutHoleCounts: row.layoutHolesVerifiedAt ? normalizeLayoutHoleCounts(row.layoutHoleCounts) : [],
      alertSupport: localReader ? undefined : getCourseAlertSupport(row)
    };
  });
}

export async function listFavorites(userId: string) {
  const favorites = await prisma.favoriteCourse.findMany({
    where: { userId }, select: { course: { select: courseFields } },
    orderBy: [{ createdAt: "desc" }, { courseId: "asc" }]
  });
  if (!favorites.length) return [];
  return toCandidates(favorites.map(item => item.course), await loadActiveGooglePlaceReviewIndex());
}

export async function saveFavorite(userId: string, input: { courseId: string } | { googlePlaceId: string }) {
  const reviews = await loadActiveGooglePlaceReviewIndex();
  let course: FavoriteRow | null;
  if ("courseId" in input) {
    course = await prisma.course.findUnique({ where: { id: input.courseId }, select: courseFields });
  } else {
    if (!filterPersistedCoursesByPlaceReviews([input], reviews).length) return null;
    const googlePlaceId = reviews.byPlaceId.get(input.googlePlaceId)?.canonicalPlaceId ?? input.googlePlaceId;
    course = await prisma.course.findUnique({ where: { googlePlaceId }, select: courseFields });
    if (!course) {
      const place = await lookupOutdoorCourseById(googlePlaceId, reviews);
      if (!place) return null;
      const { name, address, city, stateCode, stateName, county, countryCode, latitude, longitude,
        timeZone, isPublic, website, phone } = place;
      await prisma.course.createMany({
        data: [{ googlePlaceId, name, address, city, stateCode, stateName, county, countryCode,
          latitude, longitude, timeZone, isPublic, website, phone }],
        skipDuplicates: true
      });
      course = await prisma.course.findUnique({ where: { googlePlaceId }, select: courseFields });
    }
  }
  if (!course) return null;
  const [candidate] = await toCandidates([course], reviews);
  if (candidate.publicAccessStatus === "REVIEW_REQUIRED") return null;
  await prisma.favoriteCourse.createMany({ data: [{ userId, courseId: course.id }], skipDuplicates: true });
  return candidate;
}

export async function removeFavorite(userId: string, courseId: string) {
  await prisma.favoriteCourse.deleteMany({ where: { userId, courseId } });
}
