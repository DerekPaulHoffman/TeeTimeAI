import type {
  BookableHoleCount,
  CoursePriceEstimate
} from "@/lib/pricing/course-prices";
import type {
  CourseAlertSupport,
  CourseMonitoringSupport
} from "@/lib/courses/intelligence";
import type { CourseLayoutHoleCount } from "@/lib/courses/course-layout";
import {
  areEquivalentNamedCourses,
  findUniqueGenericCourseMatch,
  isGenericCourseName,
  normalizeCourseIdentityName,
  type CourseIdentity
} from "@/lib/places/course-identity";
import {
  EMPTY_GOOGLE_PLACE_REVIEW_INDEX,
  loadActiveGooglePlaceReviewIndex,
  type GooglePlaceReviewIndex
} from "@/lib/places/google-place-reviews";
import {
  type CoursePhotoAttribution,
  type GooglePlacePhoto
} from "@/lib/places/course-photo-metadata";
import { fetchGooglePlacesJsonWithRetry, isTransientGooglePlacesStatus } from "@/lib/places/google-places-request";
import { createCoursePhotoLookup } from "@/lib/places/course-photo-lookup";
import { getTimeZoneForCoordinates } from "@/lib/timezones";

export type {
  CoursePhotoAttribution,
  GooglePlacePhoto
} from "@/lib/places/course-photo-metadata";

export type GooglePlace = {
  id?: string;
  name?: string;
  displayName?: {
    text?: string;
  };
  formattedAddress?: string;
  addressComponents?: Array<{
    longText?: string;
    shortText?: string;
    types?: string[];
  }>;
  businessStatus?: string;
  primaryType?: string;
  googleMapsTypeLabel?: {
    text?: string;
  };
  types?: string[];
  location?: {
    latitude?: number;
    longitude?: number;
  };
  rating?: number;
  nationalPhoneNumber?: string;
  websiteUri?: string;
  photos?: Array<{
    name?: string;
    authorAttributions?: Array<{
      displayName?: string;
      uri?: string;
      photoUri?: string;
    }>;
  }>;
  containingPlaces?: Array<{
    name?: string;
    id?: string;
  }>;
};

export type CourseCandidate = {
  facilityCourses?: CourseCandidate[];
  mode?: "OUTDOOR" | "SIMULATOR";
  offeringId?: string;
  supportedDurationsMinutes?: number[];
  maxPartySize?: number;
  simulatorEvidenceUrl?: string;
  simulatorVerifiedAt?: string;
  courseId?: string;
  googlePlaceId: string;
  name: string;
  publicAccessStatus?: "PUBLIC" | "UNVERIFIED" | "REVIEW_REQUIRED";
  address?: string;
  city?: string;
  stateCode?: string;
  stateName?: string;
  county?: string;
  countryCode?: string;
  latitude: number;
  longitude: number;
  timeZone: string;
  distanceMeters?: number;
  rating?: number;
  ratingObservedAt?: string;
  par?: number;
  parEvidenceUrl?: string;
  parVerifiedAt?: string;
  phone?: string;
  website?: string;
  photoReference?: string;
  photoAttributions?: CoursePhotoAttribution[];
  priceEstimate?: CoursePriceEstimate;
  bookableHoleCounts?: BookableHoleCount[];
  bookableHoleCountsObservedAt?: string;
  alertSupport?: CourseAlertSupport;
  monitoringSupport?: CourseMonitoringSupport;
  monitoringReadiness?:
    | "READY"
    | "VERIFYING"
    | "UNAVAILABLE"
    | "TEMPORARILY_UNAVAILABLE";
  monitoringReadinessObservedAt?: string;
  firstTimeLookup?: boolean;
  layoutHoleCounts?: CourseLayoutHoleCount[];
  layoutHolesStatus?: "VERIFIED" | "UNVERIFIED";
  layoutHolesEvidenceUrl?: string;
  layoutHolesVerifiedAt?: string;
  profileUrl?: string;
};

export type NearbyCourseSearchInput = {
  latitude: number;
  longitude: number;
  radiusMeters?: number;
  signal?: AbortSignal;
};

export type CourseNameSearchInput = {
  query: string;
  latitude?: number;
  longitude?: number;
  signal?: AbortSignal;
};

type RankPreference = "POPULARITY" | "DISTANCE";

type PublicCourseFilterOptions = {
  publicCourseEvidenceIds?: ReadonlySet<string>;
  reviewIndex?: GooglePlaceReviewIndex;
};

const NON_PUBLIC_PRIMARY_TYPES = new Set([
  "association_or_organization",
  "indoor_golf_course",
  "sporting_goods_store",
  "sports_club"
]);

const EXPLICIT_PRIVATE_NAME_PATTERNS = [
  /\bprivate\b/i,
  /\bmembers?\s+only\b/i,
  /\bmembership\s+required\b/i
];
const PRIVATE_GOLF_COURSE_LABEL_PATTERN = /^\s*private\s+golf\s+course\s*$/i;
const AMBIGUOUS_COUNTRY_CLUB_NAME_PATTERN = /\bcountry\s+club\b/i;

const NON_COURSE_NAME_PATTERNS = [
  /\bmaintenance(?:\s+(?:area|facility|shop))?\b/i,
  /\boperations\b/i,
  /\bclub\s*fitting\b/i,
  /\bpro[\s-]*shop\b/i,
  /\bgeneral\s+store\b/i,
  /\bclubhouse\b/i,
  /\bgolf\s+(?:academy|school|lessons?)\b/i,
  /\bjunior\s+golf\s+club\b/i,
  /\bdisc\s+golf\b/i,
  /\bmini(?:ature)?\s+golf\b/i,
  /\bgolf\s+galaxy\b/i,
  /\bpga\s+tour\s+superstore\b/i,
  /\bdick'?s\s+sporting\s+goods\b/i,
  /\bx[-\s]?golf\b/i,
  /\bgolf\s+lounge\b/i,
  /\bsimulator\b/i,
  /\bindoor\b/i
];

const PLAYABLE_COURSE_NAME_PATTERN =
  /\b(?:course|links|park|center|resort|tpc)\b|\b\d+\s*(?:hole|course)\b/i;
const SEMANTIC_FALLBACK_NAME_PATTERN = /\bgolf\s+(?:course|links)\b/i;
const GOLF_IDENTITY_NAME_PATTERN = /\bgolf\b/i;

function isNonCourseName(place: GooglePlace, name: string) {
  if (NON_COURSE_NAME_PATTERNS.some(pattern => pattern.test(name))) return true;
  if (!/\bdriving\s+range\b/i.test(name)) return false;
  // Some full courses advertise their range in the same listing. Require
  // explicit course identity and an operational, typed listing with a site.
  return !(place.businessStatus === "OPERATIONAL" && place.primaryType === "golf_course" &&
    place.types?.includes("golf_course") && place.websiteUri &&
    /\bgolf\s+course\s+(?:and|&)\s+driving\s+range$/i.test(name.trim()));
}

const MEMBERSHIP_PLACE_TYPES = new Set(["association_or_organization", "sports_club"]);

export function mapGooglePlaceToCourseCandidate(
  place: GooglePlace,
  reviewIndex: GooglePlaceReviewIndex = EMPTY_GOOGLE_PLACE_REVIEW_INDEX
): CourseCandidate {
  const sourcePlaceId = normalizePlaceId(place.id ?? place.name ?? "");
  const identityOverride = reviewIndex.byPlaceId.get(sourcePlaceId);
  const googlePlaceId = identityOverride?.canonicalPlaceId ?? sourcePlaceId;
  const name = identityOverride?.canonicalName ?? place.displayName?.text;
  const latitude = place.location?.latitude;
  const longitude = place.location?.longitude;

  if (!googlePlaceId || !name || latitude === undefined || longitude === undefined) {
    throw new Error("Google Places response is missing required course fields");
  }

  return {
    googlePlaceId,
    name,
    address: identityOverride?.canonicalAddress ?? place.formattedAddress,
    city: getAddressComponent(place, ["locality", "postal_town", "administrative_area_level_3"]),
    stateCode: getAddressComponent(place, ["administrative_area_level_1"], true)?.toUpperCase(),
    stateName: getAddressComponent(place, ["administrative_area_level_1"]),
    county: getAddressComponent(place, ["administrative_area_level_2"])?.replace(/\s+County$/i, ""),
    countryCode: getAddressComponent(place, ["country"], true)?.toUpperCase(),
    latitude,
    longitude,
    timeZone: getTimeZoneForCoordinates(latitude, longitude),
    rating: place.rating,
    phone: identityOverride?.canonicalPhone ?? place.nationalPhoneNumber,
    website: identityOverride?.canonicalWebsiteUrl ?? place.websiteUri,
    photoReference: place.photos?.[0]?.name,
    photoAttributions: place.photos?.[0]?.authorAttributions
  };
}

function getAddressComponent(place: GooglePlace, types: string[], short = false) {
  const component = place.addressComponents?.find((item) =>
    item.types?.some((type) => types.includes(type))
  );
  return short ? component?.shortText : component?.longText;
}

export function filterPublicGolfCoursePlaces(
  places: GooglePlace[],
  options: PublicCourseFilterOptions = {}
) {
  const reviewIndex = options.reviewIndex ?? EMPTY_GOOGLE_PLACE_REVIEW_INDEX;
  return filterVerifiedDuplicateCoursePlaces(
    places.filter((place) => isLikelyPublicGolfCoursePlace(place, options)),
    reviewIndex
  );
}

export function filterVerifiedDuplicateCoursePlaces(
  places: GooglePlace[],
  reviewIndex: GooglePlaceReviewIndex
) {
  const retainedPlaceIds = new Set(
    places.map((place) => normalizePlaceId(place.id ?? place.name ?? "")).filter(Boolean)
  );
  const preferredAliasesByCanonicalPlaceId = new Map<string, string>();
  for (const alias of reviewIndex.byPlaceId.values()) {
    if (
      alias.canonicalPlaceId &&
      alias.canonicalPlaceId !== alias.googlePlaceId &&
      alias.retainWhenCanonicalAbsent &&
      retainedPlaceIds.has(alias.googlePlaceId) &&
      !preferredAliasesByCanonicalPlaceId.has(alias.canonicalPlaceId)
    ) {
      preferredAliasesByCanonicalPlaceId.set(alias.canonicalPlaceId, alias.googlePlaceId);
    }
  }

  return places.filter((place) => {
    const placeId = normalizePlaceId(place.id ?? place.name ?? "");
    const alias = reviewIndex.byPlaceId.get(placeId);
    if (!alias?.canonicalPlaceId || alias.canonicalPlaceId === placeId) {
      return true;
    }
    if (retainedPlaceIds.has(alias.canonicalPlaceId)) {
      return false;
    }
    return preferredAliasesByCanonicalPlaceId.get(alias.canonicalPlaceId) === placeId;
  });
}

function isLikelyPublicGolfCoursePlace(
  place: GooglePlace,
  {
    publicCourseEvidenceIds = new Set<string>(),
    reviewIndex = EMPTY_GOOGLE_PLACE_REVIEW_INDEX
  }: PublicCourseFilterOptions
) {
  const placeId = normalizePlaceId(place.id ?? place.name ?? "");
  const review = reviewIndex.byPlaceId.get(placeId);
  const name = review?.canonicalName ?? place.displayName?.text ?? "";
  const placeTypes = place.types ?? [];
  const hasPublicCourseEvidence = publicCourseEvidenceIds.has(placeId);
  const isVerifiedPublicCourse = review?.accessOverride === "VERIFIED_PUBLIC";

  if (
    review?.accessOverride === "VERIFIED_PRIVATE" ||
    review?.accessOverride === "VERIFIED_NON_COURSE"
  ) {
    return false;
  }

  if (place.businessStatus && place.businessStatus !== "OPERATIONAL") {
    return false;
  }

  if (isVerifiedPublicCourse) {
    return true;
  }

  if (PRIVATE_GOLF_COURSE_LABEL_PATTERN.test(place.googleMapsTypeLabel?.text ?? "")) {
    return false;
  }

  const hasTypedGolfCourseEvidence =
    place.primaryType === "golf_course" && placeTypes.includes("golf_course");
  // A broad sports-club Nearby pass is noisy and competes for the same result cap.
  // Recover only records independently returned by the public-course text search.
  const hasCorroboratedSportsClubEvidence =
    place.primaryType === "sports_club" &&
    placeTypes.includes("golf_course") &&
    hasPublicCourseEvidence &&
    GOLF_IDENTITY_NAME_PATTERN.test(name) &&
    Boolean(place.websiteUri);
  const hasSemanticFallbackEvidence =
    hasPublicCourseEvidence &&
    !place.primaryType &&
    SEMANTIC_FALLBACK_NAME_PATTERN.test(name) &&
    Boolean(place.websiteUri);

  if (
    !hasTypedGolfCourseEvidence &&
    !hasCorroboratedSportsClubEvidence &&
    !hasSemanticFallbackEvidence
  ) {
    return false;
  }

  if (
    place.primaryType &&
    NON_PUBLIC_PRIMARY_TYPES.has(place.primaryType) &&
    !hasCorroboratedSportsClubEvidence
  ) {
    return false;
  }

  if (EXPLICIT_PRIVATE_NAME_PATTERNS.some((pattern) => pattern.test(name))) {
    return false;
  }

  // "Country Club" is not proof of private access. Keep it only when a separate
  // public-course text search corroborates the same Google place.
  if (AMBIGUOUS_COUNTRY_CLUB_NAME_PATTERN.test(name) && !hasPublicCourseEvidence) {
    return false;
  }

  if (isNonCourseName(place, name)) {
    return false;
  }

  const hasMembershipShape =
    /\bclub\b/i.test(name) && placeTypes.some((type) => MEMBERSHIP_PLACE_TYPES.has(type));
  const hasGolfIdentity = GOLF_IDENTITY_NAME_PATTERN.test(name);
  const hasExplicitCourseSurface = PLAYABLE_COURSE_NAME_PATTERN.test(name);

  if (hasMembershipShape && !hasExplicitCourseSurface && !hasGolfIdentity) {
    return false;
  }

  return true;
}

function isPlausibleDirectGolfCourseLookupPlace(
  place: GooglePlace,
  reviewIndex: GooglePlaceReviewIndex
) {
  const placeId = normalizePlaceId(place.id ?? place.name ?? "");
  const review = reviewIndex.byPlaceId.get(placeId);
  const name = review?.canonicalName ?? place.displayName?.text ?? "";

  if (
    review?.accessOverride === "VERIFIED_PRIVATE" ||
    review?.accessOverride === "VERIFIED_NON_COURSE"
  ) {
    return false;
  }

  if (place.businessStatus && place.businessStatus !== "OPERATIONAL") {
    return false;
  }

  if (review?.accessOverride === "VERIFIED_PUBLIC") {
    return true;
  }

  // Exact lookup may find a real course classified only as an association.
  // Keep it pending: this does not change nearby eligibility or prove public access.
  const associationCandidate = ["association_or_organization", "sports_club"].includes(place.primaryType ?? "") &&
    place.types?.includes("association_or_organization") &&
    /\b(?:country\s+club|golf\s+(?:club|course))\b/i.test(name) && Boolean(place.websiteUri);
  if (!place.types?.includes("golf_course") && !associationCandidate) {
    return false;
  }

  if (PRIVATE_GOLF_COURSE_LABEL_PATTERN.test(place.googleMapsTypeLabel?.text ?? "")) {
    return false;
  }

  if (EXPLICIT_PRIVATE_NAME_PATTERNS.some((pattern) => pattern.test(name))) {
    return false;
  }

  if (isNonCourseName(place, name)) {
    return false;
  }

  return true;
}

// A discovery result may not have a Course row yet. Only persist fields read
// from the exact place, never an address, link or public status from the client.
export async function lookupOutdoorCourseById(placeId: string, reviews: GooglePlaceReviewIndex) {
  const apiKey = getGooglePlacesApiKey();
  if (!apiKey) throw new Error("Course lookup unavailable");
  const { response, json } = await fetchGooglePlacesJsonWithRetry<GooglePlace>(
    `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
    {
      cache: "no-store",
      headers: {
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "id,displayName,formattedAddress,addressComponents,location,nationalPhoneNumber,websiteUri,types,primaryType,googleMapsTypeLabel,businessStatus"
      }
    }
  );
  if (response.status === 404) return null;
  if (!response.ok || !json) throw new Error("Course lookup unavailable");
  if (json.id !== placeId || !isPlausibleDirectGolfCourseLookupPlace(json, reviews)) return null;
  return {
    ...mapGooglePlaceToCourseCandidate(json, reviews),
    isPublic: isLikelyPublicGolfCoursePlace(json, { reviewIndex: reviews }) ? true : null
  };
}

export async function searchNearbyGolfCourses(
  input: NearbyCourseSearchInput,
  reviewIndex?: GooglePlaceReviewIndex,
  onIncompleteRankings?: (observedIds: ReadonlySet<string>, missingDetails?: ReadonlySet<string>) => void
) {
  const activeReviewIndex = reviewIndex ?? await loadActiveGooglePlaceReviewIndex();
  const placesById = new Map<string, GooglePlace>();
  const missingDetails = new Set<string>();
  const [rankedSearches, publicCoursePlaces, verifiedPublicCoursePlaces] = await Promise.all([
    Promise.allSettled([
      searchNearbyGolfCoursePlaces(input, "POPULARITY"),
      searchNearbyGolfCoursePlaces(input, "DISTANCE")
    ]),
    searchPublicGolfCoursePlaces(input),
    searchVerifiedPublicCoursePlaces(input, activeReviewIndex, missingDetails)
  ]);
  throwIfSearchAborted(input.signal);
  const rankedSearchFailure = rankedSearches.find(
    (result): result is PromiseRejectedResult => result.status === "rejected"
  );
  const rankedPlaces = rankedSearches.flatMap((result) =>
    result.status === "fulfilled" ? result.value : []
  );
  // Only spend extra requests when BOTH rankings saturate. Sample the two
  // least represented sectors, then use the original center/radius below.
  if (rankedSearches.every(r => r.status === "fulfilled" && r.value.length === 20) &&
      Math.abs(input.latitude) < 85) {
    const sectors = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([north, east]) => ({
      north, east, count: new Set(rankedPlaces.filter(p => p.location?.latitude != null && p.location.longitude != null &&
        (p.location.latitude - input.latitude) * north >= 0 &&
        (p.location.longitude - input.longitude) * east >= 0).map(p => p.id)).size,
    }));
    const radius = getSearchRadius(input);
    const offset = toDegrees(radius * 0.46 / 6371000);
    const extra = await Promise.allSettled(sectors.sort((a, b) => a.count - b.count)
      .slice(0, 2).map(({ north, east }) => searchNearbyGolfCoursePlaces({
        ...input, radiusMeters: radius * 0.72,
        latitude: input.latitude + north * offset,
        longitude: (input.longitude + east * offset / Math.cos(toRadians(input.latitude)) + 540) % 360 - 180,
      }, "DISTANCE")));
    throwIfSearchAborted(input.signal);
    for (const result of extra) if (result.status === "fulfilled") rankedPlaces.push(...result.value);
  }
  const publicCourseEvidenceIds = new Set(
    [...publicCoursePlaces, ...verifiedPublicCoursePlaces]
      .map((place) => normalizePlaceId(place.id ?? place.name ?? ""))
      .filter(Boolean)
  );

  for (const places of [
    rankedPlaces,
    publicCoursePlaces,
    verifiedPublicCoursePlaces
  ]) {
    for (const place of places) {
      const id = normalizePlaceId(place.id ?? place.name ?? "");
      if (id && !placesById.has(id)) {
        placesById.set(id, place);
      }
    }
  }

  const courses = dedupeGolfCoursePlaces(
    filterPublicGolfCoursePlaces([...placesById.values()], {
      publicCourseEvidenceIds,
      reviewIndex: activeReviewIndex
    }),
    activeReviewIndex
  )
    .map((place) => {
      const course = mapGooglePlaceToCourseCandidate(place, activeReviewIndex);
      return {
        ...course,
        distanceMeters: getDistanceMeters(input, course)
      };
    })
    .filter((course) => (course.distanceMeters ?? Number.MAX_SAFE_INTEGER) <= getSearchRadius(input))
    .sort((a, b) => (a.distanceMeters ?? Number.MAX_SAFE_INTEGER) - (b.distanceMeters ?? Number.MAX_SAFE_INTEGER));

  if (rankedSearchFailure || missingDetails.size) {
    // A text-only result can miss the closest courses. Exclude every place
    // actually seen, even a closed or otherwise rejected listing, from recovery.
    const observed = new Set(placesById.keys());
    for (const id of placesById.keys()) {
      const canonical = activeReviewIndex.byPlaceId.get(id)?.canonicalPlaceId;
      if (canonical) observed.add(canonical);
    }
    if (rankedSearchFailure) {
      onIncompleteRankings?.(observed);
      if (!courses.length) throw rankedSearchFailure.reason;
    } else {
      // A large radius may exhaust the details quota even when both rankings
      // succeed. Only recover the exact missing reviews, never live exclusions.
      for (const id of observed) missingDetails.delete(id);
      if (missingDetails.size) onIncompleteRankings?.(observed, missingDetails);
    }
  }

  return courses;
}

export async function searchGolfCoursesByName(
  input: CourseNameSearchInput,
  reviewIndex?: GooglePlaceReviewIndex
) {
  const apiKey = getGooglePlacesApiKey();
  if (!apiKey) {
    throw new Error("GOOGLE_PLACES_API_KEY is not configured");
  }

  const activeReviewIndex = reviewIndex ?? await loadActiveGooglePlaceReviewIndex();
  const hasLocationBias =
    Number.isFinite(input.latitude) && Number.isFinite(input.longitude);
  const { response, json } = await fetchGooglePlacesJsonWithRetry<{
    places?: GooglePlace[];
  }>(
    "https://places.googleapis.com/v1/places:searchText",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.formattedAddress,places.addressComponents,places.location,places.rating,places.nationalPhoneNumber,places.websiteUri,places.photos,places.types,places.primaryType,places.googleMapsTypeLabel,places.businessStatus"
      },
      body: JSON.stringify({
        textQuery: input.query.trim(),
        languageCode: "en",
        pageSize: 8,
        rankPreference: "RELEVANCE",
        ...(hasLocationBias
          ? {
              locationBias: {
                circle: {
                  center: {
                    latitude: input.latitude,
                    longitude: input.longitude
                  },
                  radius: 50000
                }
              }
            }
          : {})
      }),
      signal: input.signal
    }
  );

  if (!response.ok) {
    throw new Error(`Google Places course search failed with ${response.status}`);
  }

  const primaryPlaces = json?.places ?? [];
  const initiallyAcceptedPlaces = filterPublicGolfCoursePlaces(primaryPlaces, {
    reviewIndex: activeReviewIndex
  });
  const needsPublicAccessCorroboration =
    initiallyAcceptedPlaces.length === 0 ||
    primaryPlaces.some((place) =>
      AMBIGUOUS_COUNTRY_CLUB_NAME_PATTERN.test(place.displayName?.text ?? "")
    );
  const publicCoursePlaces = needsPublicAccessCorroboration
    ? await searchPublicGolfCoursePlacesByName(initiallyAcceptedPlaces.length === 0
      ? { ...input, query: alternateCourseQuery(input.query, activeReviewIndex) } : input)
    : [];
  const publicCourseEvidenceIds = new Set(
    publicCoursePlaces
      .map((place) => normalizePlaceId(place.id ?? place.name ?? ""))
      .filter(Boolean)
  );
  const origin = hasLocationBias
    ? { latitude: input.latitude as number, longitude: input.longitude as number }
    : null;
  const filterOptions = {
    publicCourseEvidenceIds,
    reviewIndex: activeReviewIndex
  };

  return dedupeGolfCoursePlaces(
    filterVerifiedDuplicateCoursePlaces(
      [...primaryPlaces, ...publicCoursePlaces].filter((place) =>
        isPlausibleDirectGolfCourseLookupPlace(place, activeReviewIndex)
      ),
      activeReviewIndex
    ),
    activeReviewIndex
  ).map((place) => {
    const course = mapGooglePlaceToCourseCandidate(place, activeReviewIndex);
    const candidate = {
      ...course,
      publicAccessStatus: isLikelyPublicGolfCoursePlace(place, filterOptions)
        ? "PUBLIC" as const
        : "UNVERIFIED" as const
    };
    return origin
      ? { ...candidate, distanceMeters: getDistanceMeters(origin, candidate) }
      : candidate;
  });
}

const lookupGooglePlacePhoto = createCoursePhotoLookup({
  async load(googlePlaceId) {
    const apiKey = getGooglePlacesApiKey();
    if (!apiKey) return { status: 503 };
    const { response, json } = await fetchGooglePlacesJsonWithRetry<
      Pick<GooglePlace, "photos">
    >(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(googlePlaceId)}`,
      {
        cache: "no-store",
        headers: {
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": "photos"
        }
      },
      { maxAttempts: 1 }
    );
    const photo = json?.photos?.[0];
    return { status: response.status, ...(photo?.name ? { photo: {
      photoReference: photo.name, authorAttributions: photo.authorAttributions ?? [],
    } } : {}) };
  }
});

export async function getGooglePlacePhoto(googlePlaceId: string): Promise<GooglePlacePhoto | null> {
  return lookupGooglePlacePhoto(googlePlaceId);
}

function alternateCourseQuery(query: string, reviews: GooglePlaceReviewIndex) {
  const expanded = query.trim().replace(/\bg\.?\s?c\b\.?/gi, "Golf Club")
    .replace(/\bc\.?\s?c\b\.?/gi, "Country Club")
    .replace(/\bmuni\b/gi, "Municipal");
  const names = new Set<string>();
  for (const review of reviews.byPlaceId.values()) {
    if (!review.active || !review.canonicalName || !review.canonicalPlaceId ||
        review.accessOverride === "VERIFIED_PRIVATE" || review.accessOverride === "VERIFIED_NON_COURSE") continue;
    if (review.name.trim().toLowerCase() === expanded.toLowerCase()) names.add(review.canonicalName);
  }
  return names.size === 1 ? [...names][0] : expanded;
}

async function searchPublicGolfCoursePlacesByName(input: CourseNameSearchInput) {
  const apiKey = getGooglePlacesApiKey();
  if (!apiKey) {
    return [];
  }

  const hasLocationBias =
    Number.isFinite(input.latitude) && Number.isFinite(input.longitude);

  try {
    const { response, json } = await fetchGooglePlacesJsonWithRetry<{
      places?: GooglePlace[];
    }>(
      "https://places.googleapis.com/v1/places:searchText",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask":
            "places.id,places.displayName,places.formattedAddress,places.addressComponents,places.location,places.rating,places.nationalPhoneNumber,places.websiteUri,places.photos,places.types,places.primaryType,places.googleMapsTypeLabel,places.businessStatus"
        },
        body: JSON.stringify({
          textQuery: `${input.query.trim()} public golf course`,
          languageCode: "en",
          pageSize: 8,
          rankPreference: "RELEVANCE",
          ...(hasLocationBias
            ? {
                locationBias: {
                  circle: {
                    center: {
                      latitude: input.latitude,
                      longitude: input.longitude
                    },
                    radius: 50000
                  }
                }
              }
            : {})
        }),
        signal: input.signal
      }
    );

    if (!response.ok) {
      return [];
    }

    return json?.places ?? [];
  } catch (error) {
    if (input.signal?.aborted) {
      throw error;
    }
    return [];
  }
}

async function searchNearbyGolfCoursePlaces(
  input: NearbyCourseSearchInput,
  rankPreference: RankPreference
) {
  const apiKey = getGooglePlacesApiKey();
  if (!apiKey) {
    throw new Error("GOOGLE_PLACES_API_KEY is not configured");
  }

  const { response, json } = await fetchGooglePlacesJsonWithRetry<{
    places?: GooglePlace[];
  }>(
    "https://places.googleapis.com/v1/places:searchNearby",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.formattedAddress,places.addressComponents,places.location,places.rating,places.nationalPhoneNumber,places.websiteUri,places.photos,places.types,places.primaryType,places.googleMapsTypeLabel,places.businessStatus,places.containingPlaces"
      },
      body: JSON.stringify({
        languageCode: "en",
        includedPrimaryTypes: ["golf_course"],
        excludedPrimaryTypes: Array.from(NON_PUBLIC_PRIMARY_TYPES),
        maxResultCount: 20,
        rankPreference,
        locationRestriction: {
          circle: {
            center: {
              latitude: input.latitude,
              longitude: input.longitude
            },
            radius: getSearchRadius(input)
          }
        }
      }),
      signal: input.signal
    }
  );

  if (!response.ok) {
    throw new Error(`Google Places nearby search failed with ${response.status}`);
  }

  return json?.places ?? [];
}

async function searchPublicGolfCoursePlaces(input: NearbyCourseSearchInput) {
  const apiKey = getGooglePlacesApiKey();
  if (!apiKey) {
    throw new Error("GOOGLE_PLACES_API_KEY is not configured");
  }

  try {
    const { response, json } = await fetchGooglePlacesJsonWithRetry<{
      places?: GooglePlace[];
    }>(
      "https://places.googleapis.com/v1/places:searchText",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask":
            "places.id,places.displayName,places.formattedAddress,places.addressComponents,places.location,places.websiteUri,places.types,places.primaryType,places.googleMapsTypeLabel,places.businessStatus"
        },
        body: JSON.stringify({
          textQuery: "public golf courses",
          languageCode: "en",
          pageSize: 20,
          rankPreference: "RELEVANCE",
          ...getTextSearchLocation(input)
        }),
        signal: input.signal
      }
    );

    if (!response.ok) {
      return [];
    }

    return json?.places ?? [];
  } catch (error) {
    if (input.signal?.aborted) {
      throw error;
    }
    return [];
  }
}

async function searchVerifiedPublicCoursePlaces(
  input: NearbyCourseSearchInput,
  reviewIndex: GooglePlaceReviewIndex,
  missingDetails: Set<string>
) {
  const apiKey = getGooglePlacesApiKey();
  if (!apiKey) {
    return [];
  }

  const nearbyVerifiedCourses = reviewIndex.verifiedPublicCourses.filter(
    (course) =>
      course.latitude !== null &&
      course.longitude !== null &&
      getDistanceMeters(input, {
        latitude: course.latitude,
        longitude: course.longitude
      }) <= getSearchRadius(input)
  );

  return (
    await Promise.all(
      nearbyVerifiedCourses.map(async (course) => {
        try {
          const { response, json } = await fetchGooglePlacesJsonWithRetry<GooglePlace>(
            `https://places.googleapis.com/v1/places/${encodeURIComponent(course.googlePlaceId)}`,
            {
              headers: {
                "X-Goog-Api-Key": apiKey,
                "X-Goog-FieldMask":
                  "id,displayName,formattedAddress,addressComponents,location,rating,nationalPhoneNumber,websiteUri,photos,types,primaryType,businessStatus"
              },
              signal: input.signal
            }
          );

          if (!response.ok) {
            if (isTransientGooglePlacesStatus(response.status)) missingDetails.add(course.googlePlaceId);
            return null;
          }

          return json ?? null;
        } catch (error) {
          if (input.signal?.aborted) {
            throw error;
          }
          return null;
        }
      })
    )
  ).filter((place): place is GooglePlace => place !== null);
}

function getSearchRadius(input: NearbyCourseSearchInput) {
  return input.radiusMeters ?? 30000;
}

function throwIfSearchAborted(signal: AbortSignal | undefined) {
  if (!signal?.aborted) {
    return;
  }

  throw signal.reason instanceof Error || signal.reason instanceof DOMException
    ? signal.reason
    : new DOMException("Google Places search was cancelled", "AbortError");
}

export function getTextSearchLocation(input: NearbyCourseSearchInput) {
  const radius = getSearchRadius(input);
  const latitudeDelta = toDegrees(radius / 6371000);
  const longitudeScale = Math.cos(toRadians(input.latitude));
  const longitudeDelta = latitudeDelta / Math.max(Math.abs(longitudeScale), 0.01);
  const lowLatitude = Math.max(-90, input.latitude - latitudeDelta);
  const highLatitude = Math.min(90, input.latitude + latitudeDelta);
  const lowLongitude = input.longitude - longitudeDelta;
  const highLongitude = input.longitude + longitudeDelta;

  if (lowLongitude < -180 || highLongitude > 180 || lowLatitude === -90 || highLatitude === 90) {
    return {
      locationBias: {
        circle: {
          center: {
            latitude: input.latitude,
            longitude: input.longitude
          },
          radius
        }
      }
    };
  }

  return {
    locationRestriction: {
      rectangle: {
        low: { latitude: lowLatitude, longitude: lowLongitude },
        high: { latitude: highLatitude, longitude: highLongitude }
      }
    }
  };
}

export function dedupeGolfCoursePlaces(
  places: GooglePlace[],
  reviewIndex: GooglePlaceReviewIndex = EMPTY_GOOGLE_PLACE_REVIEW_INDEX
) {
  const placesById = new Map<string, { place: GooglePlace; firstIndex: number }>();
  const placesWithoutIds: Array<{ place: GooglePlace; firstIndex: number }> = [];

  places.forEach((place, index) => {
    const id = normalizePlaceId(place.id ?? place.name ?? "");
    if (!id) {
      placesWithoutIds.push({ place, firstIndex: index });
      return;
    }

    const existing = placesById.get(id);
    if (!existing) {
      placesById.set(id, { place, firstIndex: index });
      return;
    }
    if (getPlaceCompletenessScore(place) > getPlaceCompletenessScore(existing.place)) {
      placesById.set(id, { place, firstIndex: existing.firstIndex });
    }
  });

  const indexedPlaces = [...placesById.values(), ...placesWithoutIds];
  const identifiedPlaces: Array<{
    place: GooglePlace;
    firstIndex: number;
    identity: CourseIdentity;
  }> = [];
  const genericPlaces: typeof identifiedPlaces = [];
  const incompletePlaces: Array<{ place: GooglePlace; firstIndex: number }> = [];

  for (const indexedPlace of indexedPlaces) {
    const identity = getPlaceCourseIdentity(indexedPlace.place, reviewIndex);
    if (!identity) {
      incompletePlaces.push(indexedPlace);
    } else if (isGenericCourseName(identity.name)) {
      genericPlaces.push({ ...indexedPlace, identity });
    } else {
      identifiedPlaces.push({ ...indexedPlace, identity });
    }
  }

  const dedupedIdentified: typeof identifiedPlaces = [];
  for (const identified of identifiedPlaces) {
    const duplicateIndex = dedupedIdentified.findIndex((candidate) =>
      areEquivalentNamedCourses(candidate.identity, identified.identity)
    );
    if (duplicateIndex === -1) {
      dedupedIdentified.push(identified);
      continue;
    }

    const duplicate = dedupedIdentified[duplicateIndex];
    if (getPlaceCompletenessScore(identified.place) > getPlaceCompletenessScore(duplicate.place)) {
      dedupedIdentified[duplicateIndex] = {
        ...identified,
        firstIndex: Math.min(duplicate.firstIndex, identified.firstIndex)
      };
    }
  }

  const retainedGeneric = genericPlaces.filter(
    (generic) =>
      !findUniqueGenericCourseMatch(
        generic.identity,
        dedupedIdentified.map((candidate) => candidate.identity)
      )
  );

  return [...dedupedIdentified, ...retainedGeneric, ...incompletePlaces]
    .sort((left, right) => left.firstIndex - right.firstIndex)
    .map(({ place }) => place);
}

function getPlaceCourseIdentity(
  place: GooglePlace,
  reviewIndex: GooglePlaceReviewIndex
): CourseIdentity | undefined {
  const sourcePlaceId = normalizePlaceId(place.id ?? place.name ?? "");
  const identityOverride = reviewIndex.byPlaceId.get(sourcePlaceId);
  const googlePlaceId = identityOverride?.canonicalPlaceId ?? sourcePlaceId;
  const name = identityOverride?.canonicalName ?? place.displayName?.text;
  const latitude = place.location?.latitude;
  const longitude = place.location?.longitude;
  if (!name || latitude === undefined || longitude === undefined) {
    return undefined;
  }

  return {
    googlePlaceId,
    name,
    address: identityOverride?.canonicalAddress ?? place.formattedAddress,
    latitude,
    longitude,
    website: identityOverride?.canonicalWebsiteUrl ?? place.websiteUri,
    phone: identityOverride?.canonicalPhone ?? place.nationalPhoneNumber,
    containingPlaceIds: (place.containingPlaces ?? [])
      .map((containingPlace) => normalizePlaceId(containingPlace.id ?? containingPlace.name ?? ""))
      .filter(Boolean)
  };
}

function getPlaceCompletenessScore(place: GooglePlace) {
  return (
    Number(Boolean(normalizeCourseIdentityName(place.displayName?.text ?? ""))) * 3 +
    Number(Boolean(place.formattedAddress)) +
    Number(Boolean(place.rating)) +
    Number(Boolean(place.nationalPhoneNumber)) +
    Number(Boolean(place.websiteUri)) +
    Number(Boolean(place.photos?.length)) * 2
  );
}

function normalizePlaceId(id: string) {
  return id.replace(/^places\//, "");
}

function getDistanceMeters(
  from: Pick<CourseCandidate, "latitude" | "longitude">,
  to: Pick<CourseCandidate, "latitude" | "longitude">
) {
  const earthRadiusMeters = 6371000;
  const fromLatitude = toRadians(from.latitude);
  const toLatitude = toRadians(to.latitude);
  const latitudeDelta = toRadians(to.latitude - from.latitude);
  const longitudeDelta = toRadians(to.longitude - from.longitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(fromLatitude) * Math.cos(toLatitude) * Math.sin(longitudeDelta / 2) ** 2;

  return Math.round(earthRadiusMeters * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine)));
}

function toRadians(value: number) {
  return (value * Math.PI) / 180;
}

function toDegrees(value: number) {
  return (value * 180) / Math.PI;
}

export function getGooglePlacesApiKey() {
  return process.env.GOOGLE_PLACES_API_KEY?.replace(/^\uFEFF/, "").trim();
}
