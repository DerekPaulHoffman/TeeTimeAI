import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getCourseDiscoveryCacheKey,
  getCourseLookupCacheKey,
  getCoursePhotoMetadataCacheKey,
  readCourseRuntimeCache,
  writeCourseRuntimeCache
} from "@/lib/places/course-runtime-cache";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn()
}));

vi.mock("@vercel/functions", () => ({
  getCache: vi.fn(() => ({
    get: mocks.get,
    set: mocks.set
  }))
}));

const originalVercelEnv = process.env.VERCEL_ENV;

describe("course runtime cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.VERCEL_ENV = "production";
  });

  afterEach(() => {
    if (originalVercelEnv === undefined) {
      delete process.env.VERCEL_ENV;
    } else {
      process.env.VERCEL_ENV = originalVercelEnv;
    }
  });

  it("reuses values and writes them with a one-year lifetime", async () => {
    const courses = [{ googlePlaceId: "course-1" }];
    mocks.get.mockResolvedValue(courses);

    await expect(readCourseRuntimeCache("discover-v1:test")).resolves.toBe(courses);
    await writeCourseRuntimeCache("discover-v1:test", courses, "course-discovery");

    expect(mocks.set).toHaveBeenCalledWith("discover-v1:test", courses, {
      name: "course-discovery",
      tags: ["course-discovery"],
      ttl: 31_536_000
    });
  });

  it("retries empty results in five minutes or less", async () => {
    await writeCourseRuntimeCache("lookup", [], "course-lookup");
    await writeCourseRuntimeCache("nearby", [], "course-discovery", { ttlSeconds: 60 });
    expect(mocks.set).toHaveBeenCalledWith("lookup", [], expect.objectContaining({ ttl: 300 }));
    expect(mocks.set).toHaveBeenCalledWith("nearby", [], expect.objectContaining({ ttl: 60 }));
  });

  it("groups nearby coordinates and normalized lookup text into stable keys", () => {
    expect(
      getCourseDiscoveryCacheKey({
        latitude: 41.24241,
        longitude: -73.20851,
        radiusMeters: 24140,
        reviewVersion: "reviews-1"
      })
    ).toBe("discover-v3:reviews-1:41.242:-73.209:24140");
    expect(
      getCourseLookupCacheKey({
        query: "  Bethpage   BLACK ",
        reviewVersion: "reviews-1"
      })
    ).toBe("lookup-v4:reviews-1:bethpage black:none:none");
    expect(getCoursePhotoMetadataCacheKey(" course-1 ")).toBe("photo-metadata-v1:course-1");
  });

  it("uses a bounded short lifetime for optional negative-cache entries", async () => {
    await writeCourseRuntimeCache("photo-metadata-throttle-v1", { until: 123 }, "course-photo-metadata", { ttlSeconds: 300 });
    expect(mocks.set).toHaveBeenCalledWith("photo-metadata-throttle-v1", { until: 123 }, {
      name: "course-photo-metadata", tags: ["course-photo-metadata"], ttl: 300,
    });
    for (const ttlSeconds of [0, -1, 31_536_001, NaN, 1.5]) {
      await expect(writeCourseRuntimeCache("invalid", {}, "course-photo-metadata", { ttlSeconds })).rejects.toThrow(/lifetime/);
    }
    expect(mocks.set).toHaveBeenCalledTimes(1);
  });

  it("uses a different course-data key after the review version changes", () => {
    const input = {
      latitude: 41.24241,
      longitude: -73.20851,
      radiusMeters: 24140
    };

    expect(getCourseDiscoveryCacheKey({ ...input, reviewVersion: "reviews-1" })).not.toBe(
      getCourseDiscoveryCacheKey({ ...input, reviewVersion: "reviews-2" })
    );
    expect(
      getCourseLookupCacheKey({
        query: "Bethpage Black",
        reviewVersion: "reviews-1"
      })
    ).not.toBe(
      getCourseLookupCacheKey({
        query: "Bethpage Black",
        reviewVersion: "reviews-2"
      })
    );
  });

  it("isolates simulator and outdoor discovery and lookup keys", () => {
    const input = { latitude: 41.24, longitude: -73.2, radiusMeters: 24140, reviewVersion: "reviews-1:rentals:1" };
    expect(getCourseDiscoveryCacheKey({ ...input, mode: "SIMULATOR" })).not.toBe(getCourseDiscoveryCacheKey(input));
    expect(getCourseLookupCacheKey({ query: "Golf", reviewVersion: "reviews-1", mode: "SIMULATOR" }))
      .not.toBe(getCourseLookupCacheKey({ query: "Golf", reviewVersion: "reviews-1" }));
  });
});
