import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveAutomationSearch } from "./db-service";
import { verifiedReaderRetry } from "./verified-reader-retry";
import { CHRONOGOLF_READ_CLIENTS } from "@/lib/course-discovery/chronogolf-source";

const mock = vi.hoisted(() => ({
  recipe: vi.fn(), verification: vi.fn(), prior: vi.fn(), family: vi.fn(), alias: vi.fn(),
}));
vi.mock("@/lib/course-discovery/service", () => ({ getActiveAccessRecipe: mock.recipe, matchesSavedCpsCalendar: mock.alias }));
vi.mock("@/lib/local-reader/service", async () => ({
  getLocalReaderCourseKey: (await import("@/lib/local-reader/course-key")).getLocalReaderCourseKey,
  getLocalReaderCourseVerification: mock.verification,
}));
vi.mock("./db-service", () => ({ lastSuccessUsedReader: mock.prior }));
vi.mock("./course-monitoring-playbook", () => ({ assessAutomationPlaybook: mock.family }));

const search = { mode: "OUTDOOR", date: new Date("2026-12-17T00:00:00Z"), players: 2 } as ActiveAutomationSearch;
const now = new Date("2026-12-15T19:50:00Z");
const due = new Date("2026-12-15T19:05:00Z");
const failure = new Date("2026-12-15T18:30:00Z");
const observedAt = new Date("2026-12-15T19:46:37Z");
const profileUrl = "https://www.chronogolf.com/club/blackstone-national-golf-club-massachusetts-sutton";
const incident = { status: "AUTO_INVESTIGATING", engineeringOnly: true, cycle: 1, lastSeenAt: failure };
const status = { state: "AUTO_INVESTIGATING", lastFailureAt: failure,
  revalidationRequestedAt: due, nextAutomaticAttemptAt: due };
const course = { id: "course", isPublic: true, monitoringMode: "AUTOMATIC", bookingMethod: "PUBLIC_ONLINE",
  bookingAccessMode: "PUBLIC_SIGNED_OUT", automationReason: "NONE", automationEligibility: "ALLOWED",
  timeZone: "America/New_York", supportIncident: incident, monitoringStatus: status,
  activeAccessRecipeId: "active", detectedBookingUrl: "https://chronogolf.com/club/19793" };
const plain = { activeAccessRecipeId: null, detectedBookingUrl: "https://www.chronogolf.com/club/highfields-golf-country-club" };
const cps = { activeAccessRecipeId: null, detectedBookingUrl: "https://swansea.cps.golf/",
  bookingAccessMode: "CAPTCHA_OR_QUEUE", automationReason: "CAPTCHA_OR_QUEUE", automationEligibility: "NEEDS_REVIEW" };

function run(fields: Record<string, unknown> = {}) {
  return verifiedReaderRetry(search, { courseId: course.id, course: { ...course, ...fields } } as unknown as
    ActiveAutomationSearch["preferences"][number], now);
}

describe("signed calendar verification for a new alert check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.family.mockReturnValue({ conclusion: "INCOMPLETE" });
    mock.recipe.mockResolvedValue({ record: { id: "active" }, recipe: { engine: "EXISTING_ADAPTER",
      adapter: { family: "CHRONOGOLF", clubId: 19793, profileUrl, timeZone: course.timeZone,
        publicPlayerTypeId: 56, catalogHash: "a".repeat(64), clients: CHRONOGOLF_READ_CLIENTS,
        courses: [{ id: 7, uuid: "0bae7da1-b55e-4203-ac78-92b750f9c2d0", name: "Blackstone National",
          layoutHoles: 18, bookableHoles: [9, 18] }] } } });
    mock.verification.mockResolvedValue({ status: "COMPLETED", observedAt, slots: [] });
    mock.prior.mockResolvedValue(false);
  });
  it("requires a fresh verification for this public profile, date and party", async () => {
    expect(await run()).toBe(profileUrl);
    expect(mock.verification).toHaveBeenCalledWith({ bookingUrl: profileUrl, targetDate: "2026-12-17",
      courseId: "course", players: 2, notBefore: new Date(due.getTime() + 1) });
  });
  it.each([plain, cps])("accepts exact public calendars with a signed result %#", async fields => {
    expect(await run(fields)).toBe(fields.detectedBookingUrl);
  });
  it.each([
    { isPublic: false }, { isPublic: null }, { monitoringMode: "SERVER_ONLY" },
    { bookingAccessMode: "ACCOUNT_REQUIRED" }, { automationEligibility: "BLOCKED" },
    { activeAccessRecipeId: "changed" }, { detectedBookingUrl: "https://chronogolf.com/club/19794" },
    { detectedBookingUrl: "https://www.chronogolf.com/club/unknown?code=X" },
    { ...cps, detectedBookingUrl: "https://swansea.cps.golf.invalid/" },
    { ...cps, automationReason: "ACCOUNT_REQUIRED" }, { ...plain, ...cps, detectedBookingUrl: plain.detectedBookingUrl },
    { supportIncident: { ...incident, engineeringOnly: false } }, { supportIncident: { ...incident, activeBatchId: "held" } },
    { supportIncident: { ...incident, humanReviewReason: "REVIEW" } }, { supportIncident: { ...incident, escalatedAt: due } },
    { monitoringStatus: { ...status, state: "FINAL_TECHNICAL" } },
    { monitoringStatus: { ...status, nextAutomaticAttemptAt: new Date(now.getTime() + 1) } },
    { monitoringStatus: { ...status, lastFailureAt: observedAt } },
  ])("preserves access, identity and investigation boundaries %#", async fields => {
    expect(await run(fields)).toBeNull();
  });
  it.each([null, { status: "PENDING" }, { status: "TERMINAL" }, { status: "COMPLETED", observedAt: due },
    { status: "COMPLETED", observedAt: new Date(now.getTime() + 1) }])("rejects stale or missing results %#", async result => {
    mock.verification.mockResolvedValue(result);
    expect(await run()).toBeNull();
  });
  it("does not reopen exhausted work", async () => {
    mock.family.mockReturnValue({ conclusion: "UNRESOLVED_EXHAUSTED" });
    expect(await run()).toBeNull();
  });
  it("requires a bound public calendar and fresh signed proof before switching a restored CPS course", async () => {
    const detectedBookingUrl = "https://juniperhill.cps.golf/";
    const restored = { detectedBookingUrl, supportIncident: { ...incident, status: "RESOLVED", resolution: "MONITORING_RESTORED" },
      monitoringStatus: { ...status, state: "HEALTHY", lastSuccessfulAt: due, revalidationRequestedAt: null } };
    mock.alias.mockResolvedValue(false);
    expect(await run(restored)).toBeNull();
    expect(mock.verification).not.toHaveBeenCalled();
    mock.alias.mockResolvedValue(true);
    expect(await run(restored)).toBe(detectedBookingUrl);
    expect(mock.alias).toHaveBeenCalledWith("course", "active", detectedBookingUrl);
    expect(mock.verification).toHaveBeenCalledWith({ bookingUrl: detectedBookingUrl, targetDate: "2026-12-17",
      courseId: "course", players: 2, notBefore: new Date(due.getTime() + 1) });
    mock.verification.mockResolvedValue({ status: "COMPLETED", observedAt: due });
    expect(await run(restored)).toBeNull();
    mock.verification.mockResolvedValue(null);
    expect(await run(restored)).toBeNull();
    mock.prior.mockResolvedValue(true);
    expect(await run(restored)).toBe(detectedBookingUrl);
    expect(await run({ ...restored, ...cps, activeAccessRecipeId: "active" })).toBeNull();
    expect(await run({ detectedBookingUrl })).toBeNull();
    expect(await run({ ...restored, supportIncident: { ...restored.supportIncident, activeBatchId: "held" } })).toBeNull();
  });
  it("keeps a restored browser route only if the latest success belongs to this exact source", async () => {
    const restored = { ...cps, supportIncident: { ...incident, status: "RESOLVED", resolution: "MONITORING_RESTORED" },
      monitoringStatus: { ...status, state: "HEALTHY", lastSuccessfulAt: observedAt, revalidationRequestedAt: null } };
    expect(await run(restored)).toBeNull();
    mock.prior.mockResolvedValue(true);
    expect(await run(restored)).toBe(cps.detectedBookingUrl);
    expect(mock.prior).toHaveBeenCalledWith(course.id, cps.detectedBookingUrl, observedAt);
    expect(mock.verification).not.toHaveBeenCalled();
  });
});
