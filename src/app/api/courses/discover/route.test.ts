import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GooglePlaceReviewsUnavailableError } from "@/lib/places/google-place-reviews";

import { GET } from "./route";
import { courseDataSuccessCacheHeaders } from "@/lib/places/course-data-cache";

const mocks = vi.hoisted(() => ({
  cacheCourseCandidatePhotos: vi.fn(),
  enrichCoursesWithAlertSupport: vi.fn(),
  enrichCoursesWithHoleLayouts: vi.fn(),
  enrichCoursesWithBookingEvidence: vi.fn(),
  findPersistedNearbyCourseCandidates: vi.fn(),
  getCourseDiscoveryCacheKey: vi.fn(),
  loadActiveGooglePlaceReviewIndex: vi.fn(),
  loadSimulatorOnlyPlaceIds: vi.fn(),
  readCourseRuntimeCache: vi.fn(),
  searchNearbyGolfCourses: vi.fn(),
  simulatorDiscoveryResponse: vi.fn(),
  isSimulatorModeEnabled: vi.fn(),
  writeCourseRuntimeCache: vi.fn()
}));

vi.mock("@/lib/places/simulator-route-response", () => ({ simulatorDiscoveryResponse: mocks.simulatorDiscoveryResponse }));
vi.mock("@/lib/places/outdoor-simulator-identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/places/outdoor-simulator-identity")>();
  return { ...actual, loadSimulatorOnlyPlaceIds: mocks.loadSimulatorOnlyPlaceIds };
});
vi.mock("@/lib/simulators/config", () => ({ isSimulatorModeEnabled: mocks.isSimulatorModeEnabled }));

vi.mock("@/lib/places/course-photo-metadata", () => ({
  cacheCourseCandidatePhotos: mocks.cacheCourseCandidatePhotos
}));

vi.mock("@/lib/places/alert-support", () => ({
  enrichCoursesWithAlertSupport: mocks.enrichCoursesWithAlertSupport
}));

vi.mock("@/lib/places/hole-layout-enrichment", () => ({
  enrichCoursesWithHoleLayouts: mocks.enrichCoursesWithHoleLayouts
}));

vi.mock("@/lib/pricing/course-price-enrichment", () => ({
  enrichCoursesWithBookingEvidence: mocks.enrichCoursesWithBookingEvidence
}));

vi.mock("@/lib/places/google", () => ({
  searchNearbyGolfCourses: mocks.searchNearbyGolfCourses
}));

vi.mock("@/lib/places/google-place-reviews", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/places/google-place-reviews")>();
  return {
    ...actual,
    loadActiveGooglePlaceReviewIndex: mocks.loadActiveGooglePlaceReviewIndex
  };
});

vi.mock("@/lib/places/course-runtime-cache", () => ({
  getCourseDiscoveryCacheKey: mocks.getCourseDiscoveryCacheKey,
  readCourseRuntimeCache: mocks.readCourseRuntimeCache,
  writeCourseRuntimeCache: mocks.writeCourseRuntimeCache
}));

vi.mock("@/lib/places/persisted-course-fallback", () => ({
  findPersistedNearbyCourseCandidates: mocks.findPersistedNearbyCourseCandidates
}));

const originalEnv = {
  GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY,
  VERCEL_ENV: process.env.VERCEL_ENV
};

const testReviewIndex = {
  byPlaceId: new Map(),
  verifiedPublicCourses: [],
  reviewVersion: "reviews-1"
};

describe("GET /api/courses/discover provider configuration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.GOOGLE_PLACES_API_KEY;
    delete process.env.VERCEL_ENV;
    mocks.enrichCoursesWithAlertSupport.mockImplementation(async (courses) => courses);
    mocks.cacheCourseCandidatePhotos.mockResolvedValue(undefined);
    mocks.enrichCoursesWithHoleLayouts.mockImplementation(async (courses) => courses);
    mocks.enrichCoursesWithBookingEvidence.mockImplementation(async (courses) => courses);
    mocks.findPersistedNearbyCourseCandidates.mockResolvedValue([]);
    mocks.getCourseDiscoveryCacheKey.mockReturnValue("discover-key");
    mocks.loadActiveGooglePlaceReviewIndex.mockResolvedValue(testReviewIndex);
    mocks.loadSimulatorOnlyPlaceIds.mockResolvedValue(new Set());
    mocks.readCourseRuntimeCache.mockResolvedValue(null);
    mocks.writeCourseRuntimeCache.mockResolvedValue(undefined);
    mocks.isSimulatorModeEnabled.mockReturnValue(false);
  });

  afterEach(() => {
    restoreEnv("GOOGLE_PLACES_API_KEY", originalEnv.GOOGLE_PLACES_API_KEY);
    restoreEnv("VERCEL_ENV", originalEnv.VERCEL_ENV);
  });

  it("returns a generic 503 when Google Places is missing in Vercel production", async () => {
    process.env.VERCEL_ENV = "production";

    const response = await GET(request());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "We couldn't load nearby courses right now. Please wait a moment and try again."
    });
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
    expect(mocks.cacheCourseCandidatePhotos).not.toHaveBeenCalled();
  });

  it("keeps simulator discovery gated without reading outdoor data", async () => {
    const response = await GET(new NextRequest("http://localhost/api/courses/discover?mode=SIMULATOR&latitude=41.24&longitude=-73.2"));
    expect(response.status).toBe(503);
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
    expect(mocks.loadActiveGooglePlaceReviewIndex).not.toHaveBeenCalled();
  });

  it("dispatches enabled simulator mode through its independent discovery pipeline", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.isSimulatorModeEnabled.mockReturnValue(true);
    mocks.simulatorDiscoveryResponse.mockResolvedValue(new Response(JSON.stringify({ courses: [], mode: "SIMULATOR", demo: false })));
    const response = await GET(new NextRequest("http://localhost/api/courses/discover?mode=SIMULATOR&latitude=41.24&longitude=-73.2&radiusMeters=24140"));
    expect(await response.json()).toMatchObject({ mode: "SIMULATOR" });
    expect(mocks.simulatorDiscoveryResponse).toHaveBeenCalledWith({ latitude: 41.24, longitude: -73.2, radiusMeters: 24140, signal: expect.any(AbortSignal) });
    expect(mocks.enrichCoursesWithHoleLayouts).not.toHaveBeenCalled();
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
  });

  it("rejects unknown modes before calling Google", async () => {
    const response = await GET(new NextRequest("http://localhost/api/courses/discover?mode=BOWLING&latitude=41.24&longitude=-73.2"));
    expect(response.status).toBe(400);
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
  });

  it("preserves demo discovery for Vercel preview smoke tests", async () => {
    process.env.VERCEL_ENV = "preview";

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.demo).toBe(true);
    expect(body.courses.length).toBeGreaterThan(0);
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
  });

  it("returns a generic 503 when durable place reviews cannot be read", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.readCourseRuntimeCache.mockResolvedValue([
      { googlePlaceId: "stale-course", name: "Stale Cached Course" }
    ]);
    mocks.loadActiveGooglePlaceReviewIndex.mockRejectedValue(
      new GooglePlaceReviewsUnavailableError(new Error("database unavailable"))
    );

    const response = await GET(request());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "We couldn't load nearby courses right now. Please wait a moment and try again."
    });
    expect(mocks.readCourseRuntimeCache).not.toHaveBeenCalled();
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
  });

  it("returns an actionable generic 503 after provider retries and persisted fallback are exhausted", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.searchNearbyGolfCourses.mockRejectedValue(
      new Error("Google Places nearby search failed with 429")
    );

    const response = await GET(request());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "We couldn't load nearby courses right now. Please wait a moment and try again."
    });
  });

  it("shares successful course discovery while keeping provider failures uncached", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.searchNearbyGolfCourses.mockResolvedValue([
      { googlePlaceId: "course-1", name: "Public Course" }
    ]);

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      courseDataSuccessCacheHeaders["Cache-Control"]
    );
    expect(response.headers.get("vercel-cdn-cache-control")).toBe(
      courseDataSuccessCacheHeaders["Vercel-CDN-Cache-Control"]
    );
    expect(mocks.getCourseDiscoveryCacheKey).toHaveBeenCalledWith({
      latitude: 41.242,
      longitude: -73.209,
      radiusMeters: 24140,
      reviewVersion: "reviews-1"
    });
    expect(mocks.searchNearbyGolfCourses).toHaveBeenCalledWith(
      {
        latitude: 41.242,
        longitude: -73.209,
        radiusMeters: 24140,
        signal: expect.any(AbortSignal)
      },
      testReviewIndex,
      expect.any(Function)
    );
    expect(mocks.findPersistedNearbyCourseCandidates).not.toHaveBeenCalled();
  });

  it("loads reviews before serving runtime-cached discovery", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.readCourseRuntimeCache.mockResolvedValue([
      { googlePlaceId: "course-1", name: "Cached Public Course" }
    ]);

    const response = await GET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      courses: [{ googlePlaceId: "course-1", name: "Cached Public Course" }],
      demo: false
    });
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
    expect(mocks.loadActiveGooglePlaceReviewIndex.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.readCourseRuntimeCache.mock.invocationCallOrder[0]
    );
    expect(mocks.cacheCourseCandidatePhotos).toHaveBeenCalledWith([
      { googlePlaceId: "course-1", name: "Cached Public Course" }
    ]);
  });

  it.each(["provider", "cache", "fallback"])("excludes a simulator-only venue from outdoor %s discovery", async (source) => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const candidates = [
      { googlePlaceId: "sim-only", name: "ZSTRICT at Chelsea Piers" },
      { googlePlaceId: "outdoor", name: "Public Golf Course" }
    ];
    mocks.loadSimulatorOnlyPlaceIds.mockResolvedValue(new Set(["sim-only"]));
    if (source === "provider") mocks.searchNearbyGolfCourses.mockResolvedValue(candidates);
    if (source === "cache") mocks.readCourseRuntimeCache.mockResolvedValue(candidates);
    if (source === "fallback") {
      mocks.searchNearbyGolfCourses.mockRejectedValue(new Error("provider unavailable"));
      mocks.findPersistedNearbyCourseCandidates.mockResolvedValue(candidates);
    }

    const response = await GET(request());
    expect(response.status).toBe(200);
    expect((await response.json()).courses.map((course: { googlePlaceId: string }) => course.googlePlaceId))
      .toEqual(["outdoor"]);
    expect(mocks.enrichCoursesWithAlertSupport).toHaveBeenCalledWith([
      expect.objectContaining({ googlePlaceId: "outdoor" })
    ]);
  });

  it("fails closed before reading cached outdoor results when the identity fence is unavailable", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.loadSimulatorOnlyPlaceIds.mockRejectedValue(new Error("database unavailable"));
    mocks.readCourseRuntimeCache.mockResolvedValue([{ googlePlaceId: "sim-only" }]);
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(mocks.readCourseRuntimeCache).not.toHaveBeenCalled();
  });

  it("keeps simulator-only identities excluded when outdoor enrichment fails", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.loadSimulatorOnlyPlaceIds.mockResolvedValue(new Set(["sim-only"]));
    mocks.searchNearbyGolfCourses.mockResolvedValue([
      { googlePlaceId: "sim-only", name: "ZSTRICT at Chelsea Piers" },
      { googlePlaceId: "outdoor", name: "Public Golf Course" }
    ]);
    mocks.enrichCoursesWithAlertSupport.mockRejectedValue(new Error("enrichment unavailable"));
    const response = await GET(request());
    expect((await response.json()).courses.map((course: { googlePlaceId: string }) => course.googlePlaceId))
      .toEqual(["outdoor"]);
  });

  it.each(["READY", "UNAVAILABLE"])("refreshes cached %s monitoring without retaining optional evidence", async (oldReadiness) => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const freshReadiness = oldReadiness === "READY" ? "UNAVAILABLE" : "READY";
    const candidate = {
      googlePlaceId: "cached-course", name: "Cached Public Course", latitude: 41.27, longitude: -73.02,
    };
    mocks.readCourseRuntimeCache.mockResolvedValue([{
      ...candidate, alertSupport: "PHONE_ONLY", monitoringSupport: "AUTOMATIC",
      monitoringReadiness: oldReadiness, monitoringReadinessObservedAt: "2026-09-29T19:29:22.000Z",
      firstTimeLookup: true, profileUrl: "/courses/stale-guide",
    }]);
    mocks.enrichCoursesWithAlertSupport.mockImplementation(async (courses) => courses.map((course: object) => ({
      ...course, monitoringSupport: "AUTOMATIC", monitoringReadiness: freshReadiness,
    })));

    const response = await GET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      courses: [{ ...candidate, monitoringSupport: "AUTOMATIC", monitoringReadiness: freshReadiness }],
      demo: false,
    });
    expect(mocks.enrichCoursesWithAlertSupport).toHaveBeenCalledWith([candidate]);
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
    expect(mocks.writeCourseRuntimeCache).not.toHaveBeenCalled();
  });

  it("does not serve cached readiness when the current canonical read fails", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.readCourseRuntimeCache.mockResolvedValue([{
      googlePlaceId: "cached-course", name: "Cached Public Course",
      monitoringSupport: "AUTOMATIC", monitoringReadiness: "READY",
    }]);
    mocks.enrichCoursesWithAlertSupport.mockRejectedValue(new Error("Canonical course read unavailable"));

    const response = await GET(request());

    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("courses");
    expect(mocks.searchNearbyGolfCourses).not.toHaveBeenCalled();
    expect(mocks.cacheCourseCandidatePhotos).not.toHaveBeenCalled();
  });

  it("recovers missing outdoor courses in distance order when only a partial text search succeeds", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const course = (googlePlaceId: string, distanceMeters: number) => ({
      googlePlaceId, name: googlePlaceId + " Golf Club", distanceMeters,
      latitude: 41.2, longitude: -73.2
    });
    const live = course("far", 19000);
    mocks.loadActiveGooglePlaceReviewIndex.mockResolvedValue({
      ...testReviewIndex, byPlaceId: new Map([["alias", { canonicalPlaceId: "far" }]]),
    });
    mocks.loadSimulatorOnlyPlaceIds.mockResolvedValue(new Set(["simulator"]));
    mocks.searchNearbyGolfCourses.mockImplementationOnce(async (_input, _reviews, recordMissing) => {
      recordMissing(new Set(["closed", "far"]));
      return [live];
    });
    mocks.findPersistedNearbyCourseCandidates.mockResolvedValue([
      course("near", 1200), course("closed", 100), course("simulator", 800),
      course("far", 5000), course("alias", 5001), { ...live, googlePlaceId: "duplicate" }
    ]);
    const response = await GET(request());
    expect((await response.json()).courses).toEqual([course("near", 1200), live]);
    expect(mocks.writeCourseRuntimeCache).toHaveBeenCalledWith("discover-key", expect.any(Array),
      "course-discovery", { ttlSeconds: 900 });
  });

  it("fills a missing verified detail without restoring unrelated, closed or simulator-only rows", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const course = (googlePlaceId: string) => ({ googlePlaceId, name: googlePlaceId + " Golf Club" });
    const ids = ["missing", "closed", "alias"];
    mocks.loadActiveGooglePlaceReviewIndex.mockResolvedValue({
      ...testReviewIndex, byPlaceId: new Map(ids.map(id => [id, { accessOverride: "VERIFIED_PUBLIC",
        ...(id === "alias" ? { canonicalPlaceId: "closed", retainWhenCanonicalAbsent: true } : {}) }])),
    });
    // A venue with separate verified outdoor access can also have simulators.
    mocks.loadSimulatorOnlyPlaceIds.mockResolvedValue(new Set(["indoor", "missing"]));
    mocks.searchNearbyGolfCourses.mockImplementationOnce(async (_input, _reviews, recordMissing) => {
      recordMissing(new Set(["closed"]), new Set([...ids, "unreviewed", "indoor"]));
      return [];
    });
    mocks.findPersistedNearbyCourseCandidates.mockResolvedValue([...ids, "other", "unreviewed", "indoor"].map(course));
    expect((await (await GET(request())).json()).courses).toEqual([course("missing")]);
    expect(mocks.writeCourseRuntimeCache).toHaveBeenCalledWith("discover-key", expect.any(Array),
      "course-discovery", { ttlSeconds: 900 });
  });

  it("recovers a retained alias with the reviewed identity and without its stale course id", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.loadActiveGooglePlaceReviewIndex.mockResolvedValue({
      ...testReviewIndex, byPlaceId: new Map([["former", { canonicalPlaceId: "current",
        canonicalName: "Current Golf Club", retainWhenCanonicalAbsent: true }]]),
    });
    mocks.searchNearbyGolfCourses.mockRejectedValue(new Error("unavailable"));
    mocks.findPersistedNearbyCourseCandidates.mockResolvedValue([
      { googlePlaceId: "former", courseId: "old", name: "Former Name" }
    ]);
    expect((await (await GET(request())).json()).courses).toEqual([
      { googlePlaceId: "current", name: "Current Golf Club" }
    ]);
  });

  it("retains the partial public result when the supplemental read fails", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    const courses = [{ googlePlaceId: "public", name: "Public Golf Course" }];
    mocks.searchNearbyGolfCourses.mockImplementationOnce(async (_input, _reviews, recordMissing) => {
      recordMissing(new Set(["public"]));
      return courses;
    });
    mocks.findPersistedNearbyCourseCandidates.mockRejectedValue(new Error("unavailable"));
    expect((await (await GET(request())).json()).courses).toEqual(courses);
  });

  it("returns known persisted courses when the Google quota is exhausted", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
    mocks.searchNearbyGolfCourses.mockRejectedValue(
      new Error("Google Places nearby search failed with 429")
    );
    mocks.findPersistedNearbyCourseCandidates.mockResolvedValue([
      { googlePlaceId: "course-1", name: "Known Public Course" }
    ]);

    const response = await GET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      courses: [{ googlePlaceId: "course-1", name: "Known Public Course" }],
      demo: false
    });
    expect(mocks.findPersistedNearbyCourseCandidates).toHaveBeenCalledWith(
      {
        latitude: 41.242,
        longitude: -73.209,
        radiusMeters: 24140
      },
      testReviewIndex,
      { publicOutdoorOnly: true }
    );
    expect(mocks.writeCourseRuntimeCache).toHaveBeenCalledWith(
      "discover-key",
      [expect.objectContaining({ googlePlaceId: "course-1" })],
      "course-discovery",
      { ttlSeconds: 900 }
    );
  });
});

function request() {
  return new NextRequest(
    "http://localhost/api/courses/discover?latitude=41.242&longitude=-73.209&radiusMeters=24140"
  );
}

function restoreEnv(key: keyof typeof originalEnv, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
    return;
  }

  process.env[key] = value;
}
