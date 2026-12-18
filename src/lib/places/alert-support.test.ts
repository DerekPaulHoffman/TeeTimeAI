import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";

import { enrichCoursesWithAlertSupport, findKnownCourse } from "./alert-support";

vi.mock("@/lib/prisma", () => ({ prisma: { course: { findMany: vi.fn() } } }));

const mockedPrisma = vi.mocked(prisma, { deep: true });

describe("course alert support enrichment", () => {
  it("refreshes cached hole counts and removes outdated evidence in the existing support read", async () => {
    const course = { id: "rolling", googlePlaceId: "place", name: "Rolling Meadows Country Club",
      latitude: 41.9154, longitude: -72.4931, timeZone: "America/New_York" };
    const verifiedAt = new Date("2026-12-18T00:00:00Z");
    mockedPrisma.course.findMany.mockResolvedValue([{ ...course, layoutHoleCounts: [18],
      layoutHolesEvidenceUrl: "https://example.com/tour", layoutHolesVerifiedAt: verifiedAt, parVerifiedAt: null }] as never);
    const cached = { ...course, layoutHolesStatus: "UNVERIFIED" as const, par: 72, parEvidenceUrl: "https://example.com/old" };
    const [fresh, nearby] = await enrichCoursesWithAlertSupport([cached, { ...cached, googlePlaceId: "different" }]);
    expect(mockedPrisma.course.findMany).toHaveBeenCalledTimes(1);
    expect(fresh).toMatchObject({ layoutHolesStatus: "VERIFIED", layoutHoleCounts: [18],
      layoutHolesVerifiedAt: verifiedAt.toISOString(), layoutHolesEvidenceUrl: "https://example.com/tour" });
    expect(fresh).not.toHaveProperty("par");
    expect(fresh).not.toHaveProperty("parEvidenceUrl");
    expect(nearby).not.toHaveProperty("layoutHoleCounts");
    expect(cached.layoutHolesStatus).toBe("UNVERIFIED");
    mockedPrisma.course.findMany.mockResolvedValue([{ ...course, layoutHoleCounts: [], layoutHolesVerifiedAt: null }] as never);
    const [removed] = await enrichCoursesWithAlertSupport([fresh]);
    expect(removed.layoutHolesStatus).toBe("UNVERIFIED");
    expect(removed).not.toHaveProperty("layoutHoleCounts");
    expect(removed).not.toHaveProperty("layoutHolesEvidenceUrl");
    expect(removed).not.toHaveProperty("layoutHolesVerifiedAt");
  });

  it("does not retain stale shared-facility members from a discovery cache", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([]);
    const candidate = { courseId: "knolls", googlePlaceId: "tashua", name: "Tashua", latitude: 41.24, longitude: -73.2, timeZone: "America/New_York" };
    const [result] = await enrichCoursesWithAlertSupport([{ ...candidate, facilityCourses: [candidate, { ...candidate, courseId: "glen" }] }]);
    expect(result).not.toHaveProperty("facilityCourses");
  });
  beforeEach(() => vi.clearAllMocks());

  it("marks a known non-public course for review before selection", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "course-access-review",
        googlePlaceId: "course-access-review-place",
        name: "Access Review Golf Course",
        isPublic: false,
        latitude: 41.815,
        longitude: -73.071,
        bookingMethod: "OFFICIAL_SITE",
        automationEligibility: "BLOCKED"
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "course-access-review-place",
        name: "Access Review Golf Course",
        latitude: 41.815,
        longitude: -73.071,
        publicAccessStatus: "PUBLIC",
        timeZone: "America/New_York"
      }
    ]);

    expect(course.courseId).toBe("course-access-review");
    expect(course.publicAccessStatus).toBe("REVIEW_REQUIRED");
  });

  it("marks a known phone-only course unavailable for alerts", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        googlePlaceId: "fairview-farm",
        name: "Fairview Farm Golf Course",
        latitude: 41.815,
        longitude: -73.071,
        bookingMethod: "PHONE_ONLY",
        automationEligibility: "BLOCKED"
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "fairview-farm",
        name: "Fairview Farm Golf Course",
        latitude: 41.815,
        longitude: -73.071,
        timeZone: "America/New_York"
      }
    ]);

    expect(course.alertSupport).toBe("PHONE_ONLY");
    expect(course.monitoringSupport).toBe("MANUAL_ONLY");
  });

  it("shows staff-provisioned access for a public account-gated course", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        googlePlaceId: "staff-access",
        name: "Public Resort Golf Course",
        latitude: 41.815,
        longitude: -73.071,
        bookingMethod: "PUBLIC_ONLINE",
        bookingAccessMode: "ACCOUNT_STAFF_PROVISIONED",
        automationEligibility: "BLOCKED",
        automationReason: "ACCOUNT_REQUIRED"
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "staff-access",
        name: "Public Resort Golf Course",
        latitude: 41.815,
        longitude: -73.071,
        timeZone: "America/New_York"
      }
    ]);

    expect(course.alertSupport).toBe("ACCOUNT_STAFF_PROVISIONED");
    expect(course.monitoringSupport).toBe("MANUAL_ONLY");
  });

  it("distinguishes blocked online booking from courses without a direct booking mode", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        googlePlaceId: "yale-golf",
        name: "Yale University Golf Course",
        latitude: 41.3187,
        longitude: -72.9854,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "BLOCKED"
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "yale-golf",
        name: "Yale University Golf Course",
        latitude: 41.3187,
        longitude: -72.9854,
        timeZone: "America/New_York"
      }
    ]);

    expect(course.alertSupport).toBe("DIRECT_ONLINE");
    expect(course.monitoringSupport).toBe("MANUAL_ONLY");
  });

  it("keeps an unconfirmed Whoosh course selectable while linking its verified booking page", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        googlePlaceId: "yale-golf",
        name: "Yale University Golf Course",
        latitude: 41.3187,
        longitude: -72.9854,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "NEEDS_REVIEW",
        detectedBookingUrl: "https://app.whoosh.io/patron/club/yale-golf-course"
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "yale-golf",
        name: "Yale University Golf Course",
        latitude: 41.3187,
        longitude: -72.9854,
        timeZone: "America/New_York",
        website: "http://yalegolf.yale.edu/"
      }
    ]);

    expect(course.website).toBe(
      "https://app.whoosh.io/patron/club/yale-golf-course"
    );
    expect(course.monitoringSupport).toBe("UNCONFIRMED");
    expect(course.alertSupport).toBeUndefined();
  });

  it("keeps a known allowed course pending until provider monitoring is confirmed", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "course-timberlin",
        googlePlaceId: "timberlin",
        name: "Timberlin Golf Course",
        latitude: 41.62,
        longitude: -72.75,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "ALLOWED",
        profile: {
          canonicalSlug: "timberlin-golf-course-berlin-ct",
          status: "PUBLISHED"
        }
      }
    ] as never);

    const [knownCourse, unknownCourse] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "timberlin",
        name: "Timberlin Golf Course",
        latitude: 41.62,
        longitude: -72.75,
        timeZone: "America/New_York"
      },
      {
        googlePlaceId: "not-reviewed",
        name: "Not Yet Reviewed Golf Course",
        latitude: 41.7,
        longitude: -72.8,
        timeZone: "America/New_York"
      }
    ]);

    expect(knownCourse.monitoringSupport).toBe("AUTOMATIC");
    expect(knownCourse.monitoringReadiness).toBe("VERIFYING");
    expect(knownCourse.courseId).toBe("course-timberlin");
    expect(knownCourse.profileUrl).toBe("/courses/timberlin-golf-course-berlin-ct");
    expect(unknownCourse.monitoringSupport).toBe("UNCONFIRMED");
    expect(unknownCourse.monitoringReadiness).toBe("VERIFYING");
    expect(unknownCourse.firstTimeLookup).toBe(true);
  });

  it("warns before selection when the newest automatic check failed", async () => {
    const observedAt = new Date("2026-07-23T14:05:00.000Z");
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "course-windham",
        googlePlaceId: "windham",
        name: "Windham Golf Course",
        latitude: 41.72,
        longitude: -72.2,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "ALLOWED",
        probes: [{ outcome: "FETCH_FAILED", observedAt }]
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "windham",
        name: "Windham Golf Course",
        latitude: 41.72,
        longitude: -72.2,
        timeZone: "America/New_York"
      }
    ]);

    expect(course.monitoringSupport).toBe("AUTOMATIC");
    expect(course.monitoringReadiness).toBe("TEMPORARILY_UNAVAILABLE");
    expect(course.monitoringReadinessObservedAt).toBe(observedAt.toISOString());
  });

  it("keeps an operator-confirmed website outage temporary even without a new probe", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "course-temporary",
        googlePlaceId: "temporary",
        name: "Temporary Website Golf Course",
        latitude: 41.72,
        longitude: -72.2,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "NEEDS_REVIEW",
        automationReason: "TEMPORARILY_UNAVAILABLE",
        probes: []
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "temporary",
        name: "Temporary Website Golf Course",
        latitude: 41.72,
        longitude: -72.2,
        timeZone: "America/New_York"
      }
    ]);

    expect(course.monitoringReadiness).toBe("TEMPORARILY_UNAVAILABLE");
  });

  it("makes the exact Grassy Hill local-reader course selectable for alerts", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "grassy-hill",
        googlePlaceId: "grassy-hill-place",
        name: "Grassy Hill Country Club",
        latitude: 41.27,
        longitude: -73.02,
        bookingMethod: "PUBLIC_ONLINE",
        bookingAccessMode: "CAPTCHA_OR_QUEUE",
        automationEligibility: "BLOCKED",
        automationReason: "CAPTCHA_OR_QUEUE",
        detectedBookingUrl: "https://grassyhill.cps.golf/"
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "grassy-hill-place",
        name: "Grassy Hill Country Club",
        latitude: 41.27,
        longitude: -73.02,
        timeZone: "America/New_York"
      }
    ]);

    expect(course.monitoringSupport).toBe("AUTOMATIC");
    expect(course.alertSupport).toBeUndefined();
    expect(course.website).toBe("https://grassyhill.cps.golf/");
    expect(course.monitoringReadiness).not.toBe("READY");
  });

  const sourceAt = new Date("2026-09-29T19:29:22.000Z");
  const laterFailureAt = new Date("2026-09-30T02:34:42.000Z");
  const candidate = {
    googlePlaceId: "readiness-place", name: "Public Test Golf Course",
    latitude: 41.27, longitude: -73.02, timeZone: "America/New_York",
  };
  function healthyCourse() {
    return {
      ...candidate, id: "readiness-course", isPublic: true,
      bookingMethod: "PUBLIC_ONLINE", bookingAccessMode: "PUBLIC_SIGNED_OUT",
      automationEligibility: "ALLOWED", automationReason: "NONE",
      detectedBookingUrl: "https://publictest.cps.golf/",
      monitoringStatus: {
        state: "HEALTHY", stateChangedAt: new Date(sourceAt.getTime() + 2_000),
        lastSuccessfulAt: sourceAt, lastFailureAt: null, revalidationRequestedAt: null,
      },
      probes: [{
        outcome: "NO_MATCH", observedAt: new Date(sourceAt.getTime() + 1_000),
        rawSummary: {
          providerExecution: "LOCAL_BROWSER_READER", providerObservedAt: sourceAt.toISOString(),
        },
      }],
    };
  }
  async function enrichFixture(course: unknown) {
    mockedPrisma.course.findMany.mockResolvedValue([course] as never);
    return (await enrichCoursesWithAlertSupport([candidate]))[0];
  }

  it("filters out simulator checks before selecting the latest outdoor result at a shared venue", async () => {
    await enrichFixture(healthyCourse());
    expect(mockedPrisma.course.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        probes: expect.objectContaining({
          where: { teeSearch: { mode: "OUTDOOR" } },
          orderBy: [{ observedAt: "desc" }, { id: "desc" }],
          take: 1,
        }),
      }),
    }));
  });

  it("confirms a marked provider source accepted by canonical health without exposing evidence", async () => {
    const course = await enrichFixture(healthyCourse());
    expect(course.monitoringReadiness).toBe("READY");
    expect(course.monitoringReadinessObservedAt).toBe(sourceAt.toISOString());
    expect(course.monitoringSupport).toBe("AUTOMATIC");
    expect(course).not.toHaveProperty("rawSummary");
    expect(course).not.toHaveProperty("monitoringStatus");
    expect(course).not.toHaveProperty("supportIncident");
  });

  it.each([undefined, {}, { providerExecution: "SOURCE_DISCOVERY", providerObservedAt: sourceAt.toISOString() }])(
    "never treats markerless or discovery-only successful probes as ready: %j", async (rawSummary) => {
      const fixture = healthyCourse();
      const course = await enrichFixture({ ...fixture, probes: [{ ...fixture.probes[0], rawSummary }] });
      expect(course.monitoringReadiness).toBe("VERIFYING");
      expect(course.alertSupport).toBeUndefined();
    },
  );

  it.each([sourceAt, laterFailureAt])("rejects a source not newer than the current failure: %s", async (lastFailureAt) => {
    const fixture = healthyCourse();
    const course = await enrichFixture({
      ...fixture, monitoringStatus: { ...fixture.monitoringStatus, lastFailureAt },
    });
    expect(course.monitoringReadiness).not.toBe("READY");
  });

  it.each([
    { state: "ENGINEERING_VERIFICATION_NEEDED", lastFailureAt: laterFailureAt },
    { state: "HEALTHY", revalidationRequestedAt: laterFailureAt },
    { state: "HEALTHY", lastSuccessfulAt: new Date(sourceAt.getTime() - 1) },
  ])("rejects unaccepted or revalidating canonical health: %j", async (status) => {
    const fixture = healthyCourse();
    const course = await enrichFixture({ ...fixture, monitoringStatus: { ...fixture.monitoringStatus, ...status } });
    expect(course.monitoringReadiness).not.toBe("READY");
  });

  it("does not replace source time with a newer cached-probe persistence time", async () => {
    const fixture = healthyCourse();
    const course = await enrichFixture({
      ...fixture, monitoringStatus: { ...fixture.monitoringStatus, lastFailureAt: laterFailureAt },
      probes: [{ ...fixture.probes[0], observedAt: new Date(laterFailureAt.getTime() + 1_000) }],
    });
    expect(course.monitoringReadiness).not.toBe("READY");
  });

  function parkedIncident(endpointAt: Date) {
    return {
      id: "test-incident", cycle: 1, status: "NEEDS_HUMAN",
      attemptLedger: {}, humanReviewReason: "AUTOMATION_STALLED",
      escalatedAt: endpointAt, escalationDeadlineAt: endpointAt,
      confirmedAt: endpointAt, lastSeenAt: endpointAt,
      monitoringEvents: [{
        incidentId: "test-incident", eventType: "HUMAN_REVIEW_REQUESTED", occurredAt: endpointAt,
        audit: {
          cycle: 1, customerState: "NEEDS_HUMAN_REVIEW", automationStalled: true,
          playbookExhausted: false, escalationDeadlineAt: endpointAt.toISOString(),
        },
      }],
    };
  }

  it("withholds readiness from the observed allowed but parked reader scenario", async () => {
    const fixture = healthyCourse();
    const course = await enrichFixture({
      ...fixture, supportIncident: parkedIncident(laterFailureAt),
      monitoringStatus: {
        ...fixture.monitoringStatus, state: "ENGINEERING_VERIFICATION_NEEDED",
        stateChangedAt: laterFailureAt, lastFailureAt: laterFailureAt,
      },
      probes: [{ outcome: "NEEDS_ADAPTER", observedAt: laterFailureAt, rawSummary: {} }],
    });
    expect(course.monitoringReadiness).toBe("UNAVAILABLE");
    expect(course.alertSupport).toBeUndefined();
  });

  it("lets a newer accepted provider recovery supersede an older human incident", async () => {
    const fixture = healthyCourse();
    const oldEndpointAt = new Date(sourceAt.getTime() - 60_000);
    const course = await enrichFixture({
      ...fixture, supportIncident: parkedIncident(oldEndpointAt),
      monitoringStatus: { ...fixture.monitoringStatus, lastFailureAt: oldEndpointAt },
    });
    expect(course.monitoringReadiness).toBe("READY");
  });

  it.each(["FINAL_MANUAL", "FINAL_TECHNICAL", "FINAL_IDENTITY"])(
    "keeps a precise %s unavailable despite a marked success and reader URL", async (state) => {
      const fixture = healthyCourse();
      const course = await enrichFixture({ ...fixture, monitoringStatus: { ...fixture.monitoringStatus, state } });
      expect(course.monitoringReadiness).toBe("UNAVAILABLE");
    },
  );

  it("retains the precise phone final even when a reader URL is recognized", async () => {
    const fixture = healthyCourse();
    const course = await enrichFixture({
      ...fixture, bookingMethod: "PHONE_ONLY", bookingAccessMode: "PHONE_ONLY", automationEligibility: "BLOCKED",
      automationReason: "NO_ONLINE_BOOKING",
      monitoringStatus: { ...fixture.monitoringStatus, state: "FINAL_MANUAL" },
    });
    expect(course.alertSupport).toBe("PHONE_ONLY");
    expect(course.monitoringReadiness).toBe("UNAVAILABLE");
  });

  it("rebuilds stale derived fields when the candidate no longer resolves to a known course", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([]);
    const [course] = await enrichCoursesWithAlertSupport([{
      ...candidate, alertSupport: "PHONE_ONLY", monitoringSupport: "AUTOMATIC",
      monitoringReadiness: "READY", monitoringReadinessObservedAt: sourceAt.toISOString(),
      firstTimeLookup: false, profileUrl: "/courses/obsolete-profile",
    }]);
    expect(course.monitoringReadiness).toBe("VERIFYING");
    expect(course.monitoringSupport).toBe("UNCONFIRMED");
    expect(course.firstTimeLookup).toBe(true);
    expect(course.alertSupport).toBeUndefined();
    expect(course.monitoringReadinessObservedAt).toBeUndefined();
    expect(course.profileUrl).toBeUndefined();
  });

  it("keeps a stale course guide linked while its facts are refreshed", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "course-timberlin",
        googlePlaceId: "timberlin",
        name: "Timberlin Golf Course",
        latitude: 41.62,
        longitude: -72.75,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "ALLOWED",
        profile: {
          canonicalSlug: "timberlin-golf-course-berlin-ct",
          status: "STALE"
        }
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "timberlin",
        name: "Timberlin Golf Course",
        latitude: 41.62,
        longitude: -72.75,
        timeZone: "America/New_York"
      }
    ]);

    expect(course.profileUrl).toBe("/courses/timberlin-golf-course-berlin-ct");
  });

  it("uses a saved rating only when the current Places response omits one", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "course-timberlin",
        googlePlaceId: "timberlin",
        name: "Timberlin Golf Course",
        latitude: 41.62,
        longitude: -72.75,
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "ALLOWED",
        rating: 4.4,
        ratingObservedAt: new Date("2026-07-20T12:00:00.000Z")
      }
    ] as never);

    const [fallback, live] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "timberlin",
        name: "Timberlin Golf Course",
        latitude: 41.62,
        longitude: -72.75,
        timeZone: "America/New_York"
      },
      {
        googlePlaceId: "timberlin",
        name: "Timberlin Golf Course",
        latitude: 41.62,
        longitude: -72.75,
        timeZone: "America/New_York",
        rating: 4.7
      }
    ]);

    expect(fallback).toMatchObject({
      rating: 4.4,
      ratingObservedAt: "2026-07-20T12:00:00.000Z"
    });
    expect(live.rating).toBe(4.7);
    expect(live.ratingObservedAt).toBeUndefined();
  });

  it("uses a uniquely linked confirmed facility instead of an unreviewed exact-id duplicate", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "course-tashua-confirmed",
        googlePlaceId: "demo-tashua-knolls",
        name: "Tashua Knolls Golf Course",
        address: "40 Tashua Knolls Ln, Trumbull, CT",
        latitude: 41.242,
        longitude: -73.209,
        website: "https://www.tashuaknolls.com/",
        bookingMethod: "PUBLIC_ONLINE",
        automationEligibility: "ALLOWED",
        detectedBookingUrl: "https://foreupsoftware.com/index.php/booking/21017#/teetimes",
        profile: {
          canonicalSlug: "tashua-knolls-golf-course-trumbull-ct",
          status: "PUBLISHED"
        }
      },
      {
        id: "course-tashua-unreviewed",
        googlePlaceId: "google-tashua-facility",
        name: "Tashua Knolls & Tashua Glen Golf Course",
        address: "40 Tashua Knolls Ln, Trumbull, CT 06611, USA",
        latitude: 41.2888889,
        longitude: -73.2494444,
        website: "http://www.tashuaknolls.com/",
        bookingMethod: "UNKNOWN",
        automationEligibility: "UNKNOWN"
      }
    ] as never);

    const [course] = await enrichCoursesWithAlertSupport([
      {
        googlePlaceId: "google-tashua-facility",
        name: "Tashua Knolls & Tashua Glen Golf Course",
        address: "40 Tashua Knolls Ln, Trumbull, CT 06611, USA",
        latitude: 41.2888889,
        longitude: -73.2494444,
        timeZone: "America/New_York",
        website: "http://www.tashuaknolls.com/"
      }
    ]);

    expect(course.courseId).toBe("course-tashua-confirmed");
    expect(course.monitoringSupport).toBe("AUTOMATIC");
    expect(course.website).toBe(
      "https://foreupsoftware.com/index.php/booking/21017#/teetimes"
    );
    expect(course.profileUrl).toBe("/courses/tashua-knolls-golf-course-trumbull-ct");
  });

  it("does not bypass an explicitly blocked exact course", () => {
    const blockedExact = {
      id: "blocked-exact",
      googlePlaceId: "blocked-place",
      name: "Example Golf Course",
      address: "1 Clubhouse Rd, Example, CT",
      latitude: 41.5,
      longitude: -73.2,
      website: "https://example-golf.test/",
      bookingMethod: "OFFICIAL_SITE" as const,
      automationEligibility: "BLOCKED"
    };
    const nearbyAllowed = {
      id: "nearby-allowed",
      googlePlaceId: "allowed-place",
      name: "Example Golf Course",
      address: "1 Clubhouse Rd, Example, CT",
      latitude: 41.5,
      longitude: -73.2,
      website: "https://example-golf.test/",
      bookingMethod: "PUBLIC_ONLINE" as const,
      automationEligibility: "ALLOWED"
    };

    expect(
      findKnownCourse(
        {
          googlePlaceId: "blocked-place",
          name: "Example Golf Course",
          address: "1 Clubhouse Rd, Example, CT",
          latitude: 41.5,
          longitude: -73.2,
          website: "https://example-golf.test/"
        },
        [blockedExact, nearbyAllowed]
      )
    ).toBe(blockedExact);
  });

  it("matches an alternate place id only when name and coordinates agree", () => {
    const blocked = {
      googlePlaceId: "fairview-farm",
      name: "Fairview Farm Golf Course",
      latitude: 41.815,
      longitude: -73.071,
      bookingMethod: "PHONE_ONLY" as const,
      automationEligibility: "BLOCKED"
    };

    expect(
      findKnownCourse(
        {
          googlePlaceId: "alternate-fairview-id",
          name: "Fairview Farm Golf Course",
          latitude: 41.8151,
          longitude: -73.0711
        },
        [blocked]
      )
    ).toBe(blocked);
    expect(
      findKnownCourse(
        {
          googlePlaceId: "unrelated-course",
          name: "General Store",
          latitude: 41.8151,
          longitude: -73.0711
        },
        [blocked]
      )
    ).toBeUndefined();
  });

  it("matches a generic Google label only at the blocked course location", () => {
    const blocked = {
      googlePlaceId: "fairview-farm",
      name: "Fairview Farm Golf Course",
      latitude: 41.7470436,
      longitude: -73.07518,
      bookingMethod: "PHONE_ONLY" as const,
      automationEligibility: "BLOCKED"
    };

    expect(
      findKnownCourse(
        {
          googlePlaceId: "generic-fairview",
          name: "Golf Course",
          latitude: 41.7478038,
          longitude: -73.074469
        },
        [blocked]
      )
    ).toBe(blocked);
    expect(
      findKnownCourse(
        {
          googlePlaceId: "generic-elsewhere",
          name: "Golf Course",
          latitude: 41.7578038,
          longitude: -73.074469
        },
        [blocked]
      )
    ).toBeUndefined();
  });

  it("does not assign a generic label when multiple blocked courses are equally plausible", () => {
    const generic = {
      googlePlaceId: "generic-bethpage",
      name: "Golf Course",
      latitude: 40.744,
      longitude: -73.455
    };
    const courses = [
      {
        googlePlaceId: "bethpage-black",
        name: "Bethpage Black Golf Course",
        latitude: 40.7445,
        longitude: -73.455,
        bookingMethod: "OFFICIAL_SITE" as const,
        automationEligibility: "BLOCKED"
      },
      {
        googlePlaceId: "bethpage-red",
        name: "Bethpage Red Golf Course",
        latitude: 40.7435,
        longitude: -73.455,
        bookingMethod: "OFFICIAL_SITE" as const,
        automationEligibility: "BLOCKED"
      }
    ];

    expect(findKnownCourse(generic, courses)).toBeUndefined();
  });
});
