import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import {
  getChildLocationHubs,
  getCourseLocalGuide,
  getCourseRegion,
  getLocationHub,
  loadQualifiedLocationHub,
  matchesLocation,
  LOCATION_HUB_MINIMUM_COURSES
} from "./locations";

vi.mock("@/lib/prisma", () => ({
  prisma: { course: { findMany: vi.fn(), count: vi.fn() } }
}));

const mockedPrisma = vi.mocked(prisma, { deep: true });

describe("location hub registry", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["CT", "Fairfield", null, "connecticut/fairfield-county"],
    ["CT", "Southbury", null, "connecticut/new-haven-county"],
    ["CT", "Berlin", null, "connecticut/hartford-county"],
    ["AZ", "Scottsdale", null, "arizona/scottsdale"],
    ["AZ", "Phoenix", null, "arizona/phoenix"],
    ["MA", "Monson", null, "massachusetts/hampden-county"],
    ["MA", "Buzzards Bay", "Plymouth", "massachusetts/plymouth-county"],
    ["MA", null, "Worcester", "massachusetts/worcester-county"],
    ["OH", "Cincinnati", null, "ohio/cincinnati"]
  ])("links eligible courses in %s to %s or %s at the publication threshold", async (stateCode, city, county, slug) => {
    const course = { stateCode, city, county, automationEligibility: "ALLOWED" };
    mockedPrisma.course.count.mockResolvedValueOnce(5).mockResolvedValueOnce(4);
    const guide = await getCourseLocalGuide(course);
    expect(guide?.slug).toBe(slug);
    mockedPrisma.course.findMany.mockResolvedValueOnce([]);
    await loadQualifiedLocationHub(guide!);
    expect(mockedPrisma.course.count.mock.calls[0][0]?.where).toEqual(mockedPrisma.course.findMany.mock.calls[0][0]?.where);
    expect(await getCourseLocalGuide(course)).toBeUndefined();
  });

  it("skips local links and database reads for direct-only or out-of-area courses", async () => {
    const course = { stateCode: "OH", city: "Cincinnati", county: null, automationEligibility: "BLOCKED" };
    expect(await getCourseLocalGuide(course)).toBeUndefined();
    expect(await getCourseLocalGuide({ ...course, stateCode: "KY", automationEligibility: "ALLOWED" })).toBeUndefined();
    expect(mockedPrisma.course.count).not.toHaveBeenCalled();
  });

  it.each([
    ["california", ["CA"]],
    ["colorado-and-new-mexico", ["CO", "NM"]],
    ["new-england", ["ME", "NH", "RI", "VT"]],
    ["dakotas", ["ND", "SD"]],
    ["midwest", ["IA", "IL", "MI", "WI"]],
    ["central-us", ["KS", "MO", "OK", "TN"]],
    ["mid-atlantic", ["MD", "NJ", "DC", "PA"]],
    ["virginia-and-the-carolinas", ["VA", "NC", "SC"]],
    ["pacific-northwest", ["WA", "ID", "OR"]]
  ] as const)("keeps %s directory membership, queries and course links in sync", async (slug, states) => {
    const hub = getLocationHub([slug])!;
    mockedPrisma.course.count.mockResolvedValue(5);
    for (const stateCode of states) {
      expect(matchesLocation(hub, { stateCode, city: null, county: null })).toBe(true);
      expect(await getCourseRegion(stateCode)).toBe(hub);
    }
    expect(matchesLocation(hub, { stateCode: null, city: null, county: null })).toBe(false);
    expect(matchesLocation(hub, { stateCode: "CT", city: null, county: null })).toBe(false);
    expect(mockedPrisma.course.count).toHaveBeenLastCalledWith({
      where: {
        stateCode: { in: expect.arrayContaining([...states]) },
        automationEligibility: "ALLOWED", isPublic: true,
        profile: { status: { in: ["PUBLISHED", "STALE"] } }
      }
    });
    mockedPrisma.course.count.mockResolvedValue(4);
    expect(await getCourseRegion(states[0])).toBeUndefined();
    mockedPrisma.course.findMany.mockResolvedValueOnce([
      ...makeCourses(4), { ...makeCourses(1)[0], automationEligibility: "UNSUPPORTED" }
    ] as never);
    expect(await loadQualifiedLocationHub(hub)).toBeNull();
    expect(mockedPrisma.course.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { stateCode: { in: expect.arrayContaining([...states]) }, isPublic: true,
        profile: { status: { in: ["PUBLISHED", "STALE"] } } }
    }));
  });

  it("links existing New England state pages and preserves their course breadcrumbs", async () => {
    const region = getLocationHub(["new-england"])!;
    expect(getChildLocationHubs(region).map(hub => hub.path)).toEqual([
      "/locations/connecticut", "/locations/massachusetts"
    ]);
    for (const stateCode of ["CT", "MA"]) {
      expect(matchesLocation(region, { stateCode, city: null, county: null })).toBe(false);
      expect((await getCourseRegion(stateCode))?.stateCode).toBe(stateCode);
    }
  });

  it("allows the registered Connecticut routes", () => {
    const connecticut = getLocationHub(["connecticut"]);
    const fairfield = getLocationHub(["connecticut", "fairfield-county"]);
    const newHaven = getLocationHub(["connecticut", "new-haven-county"]);

    expect(connecticut?.path).toBe("/locations/connecticut");
    expect(connecticut?.description).toMatch(/Get free email alerts when tee times open/i);
    expect(fairfield?.county).toBe("Fairfield");
    expect(fairfield?.description).toMatch(/Get free email alerts when tee times open/i);
    expect(newHaven?.county).toBe("New Haven");
    expect(newHaven?.description).toMatch(/Get free email alerts when tee times open/i);
    expect([connecticut, fairfield, newHaven].map((hub) => hub?.description).join(" ")).not.toMatch(
      /signed-out|supported public golf alert coverage|monitoring path/i
    );
    expect(getLocationHub(["connecticut", "hartford-county"])?.municipalities).toContain("Bloomfield");
    expect(getLocationHub(["new-york"])?.stateCode).toBe("NY");
    expect(getLocationHub(["florida", "orlando"])).toBeNull();
  });

  it("limits Arizona city pages to supported local courses", async () => {
    const state = getLocationHub(["arizona"])!;
    const cities = getChildLocationHubs(state);
    expect(cities.map(city => city.shortName)).toEqual(["Phoenix", "Scottsdale"]);
    for (const city of cities) {
      mockedPrisma.course.findMany.mockResolvedValueOnce([] as never);
      expect(await loadQualifiedLocationHub(city)).toBeNull();
      expect(mockedPrisma.course.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: expect.objectContaining({ stateCode: "AZ", city: city.shortName, isPublic: true, automationEligibility: "ALLOWED" })
      }));
    }
  });

  it("lists the registered county hubs beneath their state page", () => {
    const connecticut = getLocationHub(["connecticut"]);
    const fairfield = getLocationHub(["connecticut", "fairfield-county"]);

    expect(connecticut && getChildLocationHubs(connecticut).map((hub) => hub.path)).toEqual([
      "/locations/connecticut/fairfield-county",
      "/locations/connecticut/new-haven-county",
      "/locations/connecticut/hartford-county"
    ]);
    expect(fairfield && getChildLocationHubs(fairfield)).toEqual([]);
  });

  it("keeps a registered hub unpublished below five supported profiles", async () => {
    mockedPrisma.course.findMany.mockResolvedValue(makeCourses(LOCATION_HUB_MINIMUM_COURSES - 1) as never);
    const hub = getLocationHub(["connecticut", "fairfield-county"]);
    expect(hub && await loadQualifiedLocationHub(hub)).toBeNull();
  });

  it("publishes a registered hub at five supported current or stale profiles and uses the oldest included verification date", async () => {
    mockedPrisma.course.findMany.mockResolvedValue(makeCourses(LOCATION_HUB_MINIMUM_COURSES) as never);
    const hub = getLocationHub(["connecticut", "fairfield-county"]);
    const result = hub && await loadQualifiedLocationHub(hub);

    expect(result?.courses).toHaveLength(5);
    expect(result?.lastVerifiedAt?.toISOString()).toBe("2026-07-14T00:00:00.000Z");
    expect(mockedPrisma.course.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        stateCode: "CT",
        OR: [
          { county: "Fairfield" },
          { city: { in: expect.arrayContaining(["Fairfield", "Trumbull"]) } }
        ],
        automationEligibility: "ALLOWED",
        profile: { status: { in: ["PUBLISHED", "STALE"] } }
      })
    }));
  });
});

function makeCourses(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `course-${index}`,
    name: `Course ${index}`,
    city: "Fairfield",
    stateCode: "CT",
    automationEligibility: "ALLOWED",
    bookingWindowDaysAhead: index === 0 ? 7 : null,
    bookingReleaseTimeLocal: index === 0 ? "00:00" : null,
    bookingWindowEvidenceUrl: index === 0 ? "https://example.com/booking-policy" : null,
    bookingWindowCheckedAt: index === 0 ? new Date("2026-07-15T00:00:00.000Z") : null,
    profile: {
      canonicalSlug: `course-${index}-fairfield-ct`,
      accessSummary: "A verified public course.",
      profileVerifiedAt: new Date(index === 0 ? "2026-07-15T00:00:00.000Z" : "2026-07-14T00:00:00.000Z"),
      updatedAt: new Date("2026-07-15T00:00:00.000Z")
    }
  }));
}
