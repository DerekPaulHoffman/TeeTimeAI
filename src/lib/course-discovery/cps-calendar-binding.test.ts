import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashAccessRecipe, parseAccessRecipe } from "./recipe";
import { getActiveAccessRecipe, getDiscoverySourceFingerprint, matchesSavedCpsCalendar } from "./service";

const mock = vi.hoisted(() => ({ course: vi.fn(), stored: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { $transaction: (run: (tx: unknown) => unknown) => run({
    course: { findUnique: mock.course }, courseAccessRecipe: { findUnique: mock.stored },
  }) },
}));

const root = "https://hill.cps.golf/";
const bookingUrl = root + "onlineresweb/search-teetime";
const course = {
  id: "hill", name: "Hill Golf Course", address: "1 Fairway Rd, Northborough, MA 01532",
  website: "https://hill.example.org/", phone: "5085550100", timeZone: "America/New_York",
  isPublic: true, detectedBookingUrl: root, providerFamilyKey: "CPS", bookingMetadata: null,
  activeAccessRecipeId: "saved", monitoringMode: "AUTOMATIC", bookingMethod: "PUBLIC_ONLINE",
  bookingAccessMode: "PUBLIC_SIGNED_OUT", automationEligibility: "ALLOWED", automationReason: "NONE",
} as const;
const payload = {
  schemaVersion: 1, engine: "EXISTING_ADAPTER", target: { courseId: course.id, kind: "OUTDOOR" },
  source: { officialUrl: course.website, bookingUrl, venueName: course.name, venueAddress: course.address,
    providerFamily: "CPS", timeZone: course.timeZone },
  adapter: { family: "CPS", tenant: "hill", courseIds: [1, 3],
    catalogHash: "a".repeat(64), publicCatalogMode: "OFFICIAL_NAMED_ONLINE_COURSES" },
};
const saved = {
  id: "saved", targetKey: "course:hill", payload, hash: hashAccessRecipe(parseAccessRecipe(payload)),
  sourceFingerprint: getDiscoverySourceFingerprint({ ...course, detectedBookingUrl: bookingUrl }),
};
const check = () => matchesSavedCpsCalendar(course.id, "saved", root);

describe("saved public CPS calendar comparison", () => {
  beforeEach(() => {
    mock.course.mockResolvedValue(course);
    mock.stored.mockResolvedValue(saved);
  });
  it("recognizes just the canonical search link without enabling a stale recipe", async () => {
    expect(await getActiveAccessRecipe({ courseId: course.id })).toBeNull();
    expect(await check()).toBe(true);
    expect(await getActiveAccessRecipe({ courseId: course.id })).toBeNull();
  });
  it.each([{ name: "Golf Resort" }, { address: "Another venue" }, { phone: null },
    { website: "https://other.example.org/" }, { bookingAccessMode: "ACCOUNT_REQUIRED" },
    { activeAccessRecipeId: "another" }, { detectedBookingUrl: root + "?course=2" },
    { automationEligibility: "NEEDS_REVIEW" }, { isPublic: false }, { monitoringMode: "SERVER_ONLY" },
  ])("rejects changed identity, authority or access %#", async change => {
    mock.course.mockResolvedValue({ ...course, ...change });
    expect(await check()).toBe(false);
  });
  it.each([{ hash: "stale" }, { sourceFingerprint: "different" }, { targetKey: "course:other" },
    { payload: { ...payload, adapter: { ...payload.adapter, tenant: "another" } } },
    { payload: { ...payload, target: { ...payload.target, courseId: "another" } } },
  ])("rejects other bindings or changed proof %#", async change => {
    mock.stored.mockResolvedValue({ ...saved, ...change });
    expect(await check()).toBe(false);
  });
});
