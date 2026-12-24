import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    courseProfile: { findMany: vi.fn() }
  }
}));

import sitemap from "./sitemap";

describe("sitemap", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses the actual editorial date only when it is newer than the profile", async () => {
    const profiles = ["timberlin-golf-course-berlin-ct", "unrelated-course", "wintonbury-hills-golf-course-bloomfield-ct"]
      .map((canonicalSlug, i) => ({
        canonicalSlug, updatedAt: new Date(i === 2 ? "2027-01-02" : "2026-08-01"),
        course: { stateCode: "CT", city: null, county: null, automationEligibility: "ALLOWED" }
      }));
    vi.mocked(prisma.courseProfile.findMany).mockResolvedValue(profiles as never);
    expect((await sitemap()).filter(entry => entry.url.includes("/courses/")).map(entry => entry.lastModified))
      .toEqual([new Date("2026-12-23"), profiles[1].updatedAt, profiles[2].updatedAt]);
  });

  it.each([
    ["california", ["CA", "CA", "CA", "CA", "CA"]],
    ["colorado-and-new-mexico", ["CO", "NM", "NM", "NM", "NM"]],
    ["new-england", ["ME", "ME", "NH", "RI", "VT"]],
    ["dakotas", ["ND", "SD", "ND", "SD", "ND"]],
    ["midwest", ["IA", "IL", "MI", "WI", "IL"]],
    ["central-us", ["KS", "MO", "MO", "OK", "TN"]]
  ] as const)("only lists %s with five supported public profiles", async (slug, states) => {
    const profiles = states.map((stateCode, index) => ({
      canonicalSlug: `course-${index}`,
      updatedAt: new Date("2026-12-23"),
      course: { stateCode, city: null, county: null, automationEligibility: "ALLOWED" }
    }));
    const url = `https://teetimespot.com/locations/${slug}`;
    vi.mocked(prisma.courseProfile.findMany).mockResolvedValue(profiles as never);
    expect((await sitemap()).filter(item => item.url === url)).toHaveLength(1);
    profiles[0].course.automationEligibility = "BLOCKED";
    const urls = (await sitemap()).map(item => item.url);
    expect(urls).not.toContain(url);
    expect(urls).toContain("https://teetimespot.com/courses/course-0");
  });

  it("lists static routes, public current or stale profiles, and only qualified locations", async () => {
    const group = (stateCode: string, city: string, count = 5, automationEligibility = "ALLOWED") =>
      Array.from({ length: count }, (_, index) => ({
        canonicalSlug: `course-${city.toLowerCase()}-${index}`,
        updatedAt: new Date("2026-07-15T12:00:00Z"),
        course: { stateCode, city, county: null, automationEligibility }
      }));
    const profiles = [
      ...group("CT", "Trumbull"), ...group("CT", "Berlin"), ...group("AZ", "Phoenix"),
      ...group("AZ", "Scottsdale", 4), ...group("AZ", "Scottsdale", 1, "UNSUPPORTED"),
      ...group("MA", "Springfield"), ...group("MA", "Wareham"), ...group("FL", "Orlando"),
      ...group("NY", "Rochester"), ...group("OH", "Cincinnati"), ...group("GA", "Atlanta"),
      ...group("KY", "Lexington")
    ];
    vi.mocked(prisma.courseProfile.findMany).mockResolvedValue(profiles as never);

    const result = await sitemap();

    expect(prisma.courseProfile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        status: { in: ["PUBLISHED", "STALE"] },
        course: { isPublic: true }
      }
    }));

    expect(result).toEqual([
      { url: "https://teetimespot.com/" },
      { url: "https://teetimespot.com/search" },
      { url: "https://teetimespot.com/golf-simulators" },
      { url: "https://teetimespot.com/how-it-works" },
      { url: "https://teetimespot.com/about" },
      { url: "https://teetimespot.com/methodology" },
      { url: "https://teetimespot.com/stats" },
      { url: "https://teetimespot.com/courses" },
      { url: "https://teetimespot.com/guides" },
      { url: "https://teetimespot.com/guides/last-minute-tee-times" },
      { url: "https://teetimespot.com/guides/tee-time-cancellation-alerts" },
      { url: "https://teetimespot.com/guides/public-golf-booking-windows" },
      { url: "https://teetimespot.com/guides/booking-indoor-golf" },
      { url: "https://teetimespot.com/guides/tee-time-alerts-vs-auto-booking" },
      { url: "https://teetimespot.com/contact" },
      { url: "https://teetimespot.com/privacy" },
      { url: "https://teetimespot.com/terms" },
      ...profiles.map(p => ({ url: "https://teetimespot.com/courses/" + p.canonicalSlug, lastModified: p.updatedAt })),
      { url: "https://teetimespot.com/locations/connecticut", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/connecticut/fairfield-county", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/arizona", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/arizona/phoenix", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/massachusetts", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/massachusetts/hampden-county", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/massachusetts/plymouth-county", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/connecticut/hartford-county", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/florida", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/new-york", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/ohio", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/ohio/cincinnati", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/georgia", lastModified: new Date("2026-07-15T12:00:00Z") },
      { url: "https://teetimespot.com/locations/kentucky", lastModified: new Date("2026-07-15T12:00:00Z") }
    ]);
  });
});
