import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSimulatorOfferingIndex, type SimulatorOfferingRecord } from "./simulator-offerings";
import { simulatorDiscoveryResponse, simulatorLookupResponse } from "./simulator-route-response";

const mocks = vi.hoisted(() => ({ loadReviews: vi.fn(), loadOfferings: vi.fn(), readCache: vi.fn(), writeCache: vi.fn(),
  searchNearby: vi.fn(), searchByName: vi.fn(), cachePhotos: vi.fn() }));
vi.mock("@/lib/places/google-place-reviews", () => ({ loadActiveGooglePlaceReviewIndex: mocks.loadReviews }));
vi.mock("@/lib/places/simulator-offerings", async (importOriginal) => ({
  ...await importOriginal<typeof import("./simulator-offerings")>(), loadSimulatorOfferingIndex: mocks.loadOfferings
}));
vi.mock("@/lib/places/course-runtime-cache", async (importOriginal) => ({
  ...await importOriginal<typeof import("./course-runtime-cache")>(), readCourseRuntimeCache: mocks.readCache, writeCourseRuntimeCache: mocks.writeCache
}));
vi.mock("@/lib/places/simulator-google", async (importOriginal) => ({
  ...await importOriginal<typeof import("./simulator-google")>(), searchNearbySimulatorVenues: mocks.searchNearby, searchSimulatorVenuesByName: mocks.searchByName
}));
vi.mock("@/lib/places/course-photo-metadata", async (importOriginal) => ({
  ...await importOriginal<typeof import("./course-photo-metadata")>(), cacheCourseCandidatePhotos: mocks.cachePhotos
}));

const row: SimulatorOfferingRecord = {
  id: "rental-1", courseId: "venue-1", active: true, publicAccessStatus: "PUBLIC", bookingUrl: "https://booking.example/simulator",
  evidenceUrl: "https://venue.example/rentals", verifiedAt: new Date("2026-10-01T12:00:00Z"), updatedAt: new Date("2026-10-01T12:00:00Z"),
  maxPartySize: 6, supportedDurationsMinutes: [60], automationEligibility: "UNKNOWN", monitoringState: "UNKNOWN",
  course: { id: "venue-1", googlePlaceId: "place-1", name: "Example Indoor Golf", address: "10 Main St", latitude: 41.24,
    longitude: -73.2, timeZone: "America/New_York", website: "https://venue.example", phone: null }
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadReviews.mockResolvedValue({ byPlaceId: new Map(), verifiedPublicCourses: [], reviewVersion: "outdoor-review-1" });
  mocks.loadOfferings.mockResolvedValue(buildSimulatorOfferingIndex([row]));
  mocks.readCache.mockResolvedValue(null);
  mocks.writeCache.mockResolvedValue(undefined);
  mocks.cachePhotos.mockResolvedValue(undefined);
});

describe("simulator discovery response isolation", () => {
  it("rebuilds rental proof and strips outdoor attributes in cached results", async () => {
    mocks.readCache.mockResolvedValue([{ googlePlaceId: "place-1", name: row.course.name, latitude: 41.24, longitude: -73.2,
      timeZone: "America/New_York", layoutHoleCounts: [18], priceEstimate: { label: "$50" }, monitoringReadiness: "READY",
      monitoringSupport: "AUTOMATIC", offeringId: "stale-offering" }]);
    const response = await simulatorLookupResponse({ query: "Example Indoor Golf" });
    const body = await response.json();
    expect(body).toMatchObject({ mode: "SIMULATOR", courses: [{ offeringId: "rental-1", monitoringReadiness: "VERIFYING" }] });
    expect(body.courses[0]).not.toHaveProperty("layoutHoleCounts");
    expect(body.courses[0]).not.toHaveProperty("priceEstimate");
    expect(mocks.readCache).toHaveBeenCalledWith(expect.stringContaining("lookup-simulator-v2:outdoor-review-1:rentals:"));
    expect(mocks.readCache).toHaveBeenCalledWith(expect.stringContaining(":classification:public-rentals-v7"));
  });

  it("checks rental reviews before serving cached discovery and fails closed when they cannot be read", async () => {
    mocks.loadOfferings.mockRejectedValue(new Error("Database unavailable"));
    expect((await simulatorDiscoveryResponse({ latitude: 41.24, longitude: -73.2, radiusMeters: 24140 })).status).toBe(503);
    expect(mocks.readCache).not.toHaveBeenCalled();
    expect(mocks.searchNearby).not.toHaveBeenCalled();
  });

  it("retains reviewed simulator rentals as the provider-failure fallback", async () => {
    mocks.searchNearby.mockRejectedValue(new Error("Google quota"));
    const response = await simulatorDiscoveryResponse({ latitude: 41.24, longitude: -73.2, radiusMeters: 24140 });
    expect(await response.json()).toMatchObject({ mode: "SIMULATOR", demo: false, courses: [{ googlePlaceId: "place-1", offeringId: "rental-1" }] });
    expect(mocks.writeCache).toHaveBeenCalledWith(expect.stringContaining("discover-simulator-v1:"), expect.any(Array), "course-discovery");
    expect(mocks.readCache).toHaveBeenCalledWith(expect.stringContaining(":classification:public-rentals-v7"));
  });

  it("matches short names consistently during an outage without matching an address alone", async () => {
    mocks.searchByName.mockRejectedValue(new Error("Google quota"));
    mocks.loadOfferings.mockResolvedValue(buildSimulatorOfferingIndex([{ ...row,
      course: { ...row.course, name: "Brookfield Indoor Golf + Event Lounge at Maggie McFly’s",
        address: "195 Federal Rd, Brookfield, CT 06804, USA" },
      monitoringState: "FINAL_TECHNICAL" }]));
    const response = await simulatorLookupResponse({ query: "Maggie McFlys Brookfield CT" });
    expect(await response.json()).toMatchObject({ courses: [{ offeringId: "rental-1", monitoringSupport: "MANUAL_ONLY" }] });
    expect((await simulatorLookupResponse({ query: "Brookfield CT" })).status).toBe(503);
  });

  it("keeps an unverified venue selectable during provider failure without inventing rental proof", async () => {
    mocks.loadOfferings.mockResolvedValue(buildSimulatorOfferingIndex([{ ...row, publicAccessStatus: "UNVERIFIED",
      verifiedAt: null, evidenceUrl: null, supportedDurationsMinutes: [] }]));
    mocks.searchByName.mockRejectedValue(new Error("Google quota"));
    const response = await simulatorLookupResponse({ query: "Example Indoor Golf" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ mode: "SIMULATOR", courses: [{ offeringId: "rental-1", publicAccessStatus: "UNVERIFIED",
      monitoringReadiness: "VERIFYING", supportedDurationsMinutes: [] }] });
    expect(body.courses[0]).not.toHaveProperty("simulatorVerifiedAt");
    expect(body.courses[0]).not.toHaveProperty("simulatorEvidenceUrl");
    expect(body.courses[0]).not.toHaveProperty("monitoringReadinessObservedAt");
    expect(mocks.writeCache).toHaveBeenCalledWith(expect.stringContaining("lookup-simulator-v2:"), expect.any(Array), "course-lookup");
  });

  it.each(["VERIFIED_PRIVATE", "VERIFIED_NON_COURSE"])("honors exact %s reviews for unverified provider-failure candidates", async (accessOverride) => {
    mocks.loadOfferings.mockResolvedValue(buildSimulatorOfferingIndex([{ ...row, publicAccessStatus: "UNVERIFIED", verifiedAt: null }]));
    mocks.loadReviews.mockResolvedValue({ byPlaceId: new Map([["place-1", { accessOverride,
      classification: accessOverride === "VERIFIED_PRIVATE" ? "MEMBERS_ONLY_SIMULATOR" : "DRIVING_RANGE" }]]),
      verifiedPublicCourses: [], reviewVersion: "excluded-review" });
    mocks.searchByName.mockRejectedValue(new Error("Google quota"));
    expect((await simulatorLookupResponse({ query: "Example Indoor Golf" })).status).toBe(503);
    expect(mocks.writeCache).not.toHaveBeenCalled();
  });

  it("does not resurrect a reviewed members-only venue even with older public rental facts", async () => {
    mocks.loadReviews.mockResolvedValue({ byPlaceId: new Map([["place-1", { accessOverride: "VERIFIED_PRIVATE",
      classification: "MEMBERS_ONLY_SIMULATOR" }]]), verifiedPublicCourses: [], reviewVersion: "members-review" });
    mocks.searchNearby.mockRejectedValue(new Error("Google quota"));
    expect((await simulatorDiscoveryResponse({ latitude: 41.24, longitude: -73.2, radiusMeters: 24140 })).status).toBe(503);
    expect(mocks.writeCache).not.toHaveBeenCalled();
  });

  it("reapplies current exact exclusions before serving a cached candidate", async () => {
    mocks.loadReviews.mockResolvedValue({ byPlaceId: new Map([["place-1", { accessOverride: "VERIFIED_PRIVATE",
      classification: "MEMBERS_ONLY_SIMULATOR" }]]), verifiedPublicCourses: [], reviewVersion: "members-review" });
    mocks.readCache.mockResolvedValue([{ googlePlaceId: "place-1", name: row.course.name, latitude: 41.24, longitude: -73.2,
      timeZone: "America/New_York", offeringId: "rental-1", monitoringReadiness: "READY" }]);
    const response = await simulatorLookupResponse({ query: "Example Indoor Golf" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode: "SIMULATOR", courses: [] });
    expect(mocks.searchByName).not.toHaveBeenCalled();
  });
});
