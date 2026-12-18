import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
  claimScheduledSearchCheck: vi.fn(),
  completeExpiredSyntheticSearch: vi.fn(),
  completeScheduledSearchCheck: vi.fn(),
  failScheduledSearchCheck: vi.fn(),
  getSearchScheduleTiming: vi.fn()
}));
const runSearchCheck = vi.hoisted(() => vi.fn());

vi.mock("@/lib/automation/db-service", () => dbMocks);
vi.mock("@/lib/automation/search-check", () => ({ runSearchCheck }));

import {
  calculateNextCheckAt,
  calculateSearchWindowEnd,
  executeScheduledSearchCheck,
  selectSearchEndpointWakeAt
} from "./search-schedule-execution";

const SOURCE_BACKED_BOOKING_WINDOW = {
  bookingWindowSource: "OFFICIAL_BOOKING_PAGE" as const,
  bookingWindowEvidenceUrl: "https://example.com/official-booking"
};

describe("priority outdoor monitoring", () => {
  const date = new Date("2026-07-20T00:00:00Z");
  const course = { timeZone: "America/Phoenix", providerFamilyKey: "FOREUP",
    monitoringMode: "AUTOMATIC", monitoringStatus: { state: "HEALTHY" } };
  it.each([[24, 1], [25, 2], [72, 2], [73, 5], [168, 5], [169, 15]])(
    "targets a provider read %i hours before play at %i minutes including workflow startup", (hours, minutes) => {
      const started = new Date(Date.parse("2026-07-20T15:00:00Z") - hours * 3_600_000);
      const now = new Date(started.getTime() + 8_000);
      expect(calculateNextCheckAt(date, 5, now, undefined, [course], false, started,
        { priorityStartTime: "08:00" })?.getTime()).toBe(started.getTime() + minutes * 60_000 - (minutes <= 5 ? 5_000 : 0));
    });
  it("includes pickup time in the five-minute target and preserves slower schedules", () => {
    const seen = new Date("2026-07-20T14:00:00Z");
    const wake = (minutes: number, elapsed: number) => {
      const now = new Date(seen.getTime() + elapsed);
      return calculateNextCheckAt(date, minutes, now, undefined, [course], false, now,
        { oldestReaderObservation: seen })?.getTime();
    };
    expect(wake(5, 16_000)).toBe(seen.getTime() + 195_000);
    // Cloud 9 needed 37.84 seconds beyond the previous wake on a live repeat.
    expect(wake(5, 16_000)! + 37_840 - seen.getTime()).toBeLessThan(240_000);
    // Replay the slow alarm pickup from the production two-course run.
    const saved = wake(5, 16_000)! + 6_400 + 59_000 + 11_700;
    expect(saved - seen.getTime()).toBeLessThan(300_000);
    expect(wake(5, 222_000)).toBe(seen.getTime() + 252_000);
    expect(wake(5, -5_000)).toBe(seen.getTime() + 295_000);
    expect(wake(15, 16_000)).toBe(seen.getTime() + 916_000);
  });
  it.each([false, true])("keeps confirmed calendars fresh while another course is pending (retry %s)", async retry => {
    vi.setSystemTime(new Date("2026-07-19T16:00:00Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({ date, startTime: "08:00", endTime: "13:00",
      userTimeZone: course.timeZone, cadenceMinutes: 5, trafficClass: "PUBLIC",
      preferences: [{ course: { ...course, id: "ready" } }, { course: { ...course, id: "pending" } }] });
    runSearchCheck.mockResolvedValue({ outcome: "success", availableMatches: 0, newlyAlertedMatches: 0,
      courseResults: [{ courseId: "ready", outcome: "NO_MATCH" }, { courseId: "pending", outcome: "NEEDS_ADAPTER" }],
      oldestReaderObservation: new Date(Date.now() - 125_000), supportRetryNeeded: retry,
      supportRetryAt: retry ? new Date(Date.now() + 120_000) : null });
    const result = await executeScheduledSearchCheck("search-1", 3);
    expect(result.nextCheckAt).toBe(new Date(Date.now() + 70_000).toISOString());
  });

  it.each([
    ["both calendars recovered", 120, 55],
    ["earlier retry", 20, 20],
    ["still investigating", 120, 120],
    ["later attempt pending", 120, 120],
    ["awaiting revalidation", 120, 120],
    ["missing refreshed timing", 120, 120],
    ["wrong course", 120, 120],
    ["incomplete result", 120, 120],
    ["browser observation", 120, 120],
  ] as const)("resumes the direct cadence after an outage only on fresh proof (%s)", async (scenario, retry, expected) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-19T16:00:00Z"));
    const timing = {
      date, startTime: "08:00", endTime: "13:00", userTimeZone: course.timeZone, cadenceMinutes: 5,
      trafficClass: "PUBLIC", preferences: ["first", "second"].map(id => ({ course: {
        ...course, id, monitoringStatus: {
          state: "HEALTHY",
          nextAutomaticAttemptAt: scenario === "later attempt pending" && id === "second" ? new Date(Date.now() + 120_000) : null,
          revalidationRequestedAt: scenario === "awaiting revalidation" && id === "second" ? new Date() : null,
        },
        supportIncident: { status: scenario === "still investigating" && id === "second" ? "AUTO_INVESTIGATING" : "RESOLVED" },
      } })),
    };
    dbMocks.getSearchScheduleTiming.mockResolvedValueOnce(timing)
      .mockResolvedValueOnce(scenario === "missing refreshed timing" ? null : timing);
    runSearchCheck.mockResolvedValue({
      outcome: "success", supportRetryNeeded: true, supportRetryAt: new Date(Date.now() + retry * 1000),
      oldestReaderObservation: scenario === "browser observation" ? new Date() : undefined,
      courseResults: [
        { courseId: "first", outcome: "NO_MATCH" },
        { courseId: scenario === "wrong course" ? "first" : "second",
          outcome: scenario === "incomplete result" ? "CHECK_PENDING" : "MATCH_FOUND" },
      ],
      availableMatches: 1, newlyAlertedMatches: 0,
    });
    const result = await executeScheduledSearchCheck("search-1", 3);
    expect(result.nextCheckAt).toBe(new Date(Date.now() + expected * 1000).toISOString());
  });

  it.each(["CPS", "WHOOSH", "TEESNAP", "SUPREME_GOLF", "QUICK18"])("includes the full handoff time when %s finishes a mixed direct alert", async family => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-19T10:00:00Z"));
    const timing = { date, startTime: "08:00", endTime: "13:00", userTimeZone: course.timeZone, cadenceMinutes: 5,
      trafficClass: "PUBLIC", preferences: ["FOREUP", family].map(id => ({ course: { ...course, id, providerFamilyKey: id } })) };
    dbMocks.getSearchScheduleTiming.mockResolvedValue(timing);
    for (const [caseName, seconds] of [["verified", 108], ["missing venue", 300], ["browser", 195], ["pending", 300]] as const) {
      runSearchCheck.mockResolvedValue({
        outcome: "success", oldestReaderObservation: caseName === "browser" ? new Date() : undefined,
        courseResults: [
          { courseId: "FOREUP", outcome: "MATCH_FOUND" },
          { courseId: caseName === "missing venue" ? "FOREUP" : family, outcome: caseName === "pending" ? "CHECK_PENDING" : "NO_MATCH" },
        ], availableMatches: 1, newlyAlertedMatches: 0,
      });
      const result = await executeScheduledSearchCheck("search-1", 3);
      expect(result.nextCheckAt).toBe(new Date(Date.now() + seconds * 1000).toISOString());
    }
  });

  it.each([
    ["TEESNAP", null, null, 48],
    ["TEESNAP", "current", null, 300],
    ["TEESNAP", null, { status: "AUTO_INVESTIGATING" }, 300],
    ["SUPREME_GOLF", null, { status: "RESOLVED" }, 48],
    ["SUPREME_GOLF", "current", null, 300],
    ["SUPREME_GOLF", null, { status: "AUTO_INVESTIGATING" }, 300],
    ["QUICK18", null, { status: "RESOLVED" }, 48],
    ["QUICK18", "current", null, 300],
    ["QUICK18", null, { status: "AUTO_INVESTIGATING" }, 300],
  ] as const)("schedules next-day %s only on current public evidence (%#)", async (providerFamilyKey, activeAccessRecipeId, supportIncident, seconds) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-19T16:00:00Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({ date, startTime: "08:00", endTime: "13:00",
      userTimeZone: course.timeZone, cadenceMinutes: 5, trafficClass: "PUBLIC",
      preferences: [{ course: { ...course, id: "hunter", providerFamilyKey, activeAccessRecipeId, supportIncident } }] });
    runSearchCheck.mockResolvedValue({ outcome: "success", courseResults: [{ courseId: "hunter", outcome: "MATCH_FOUND" }],
      availableMatches: 1, newlyAlertedMatches: 0 });
    const result = await executeScheduledSearchCheck("search-1", 3);
    expect(result.nextCheckAt).toBe(new Date(Date.now() + seconds * 1000).toISOString());
  });

  it.each([
    ["fresh", 100], ["cached or browser", 195], ["changed", 195], ["mixed", 195],
    ["degraded", 195], ["failed", 195], ["explicit slower cadence", 900]
  ] as const)("bounds fresh outdoor recipe refreshes without speeding up unrelated checks (%s)", async (scenario, seconds) => {
    vi.setSystemTime(new Date("2026-07-19T16:00:00Z"));
    const first = { ...course, id: "course", providerFamilyKey: "SOURCE_MISSING",
      activeAccessRecipeId: scenario === "changed" ? "replacement" : "recipe",
      monitoringStatus: { state: scenario === "degraded" ? "DEGRADED_RETRYING" : "HEALTHY" } };
    const preferences = [{ course: first }];
    if (scenario === "mixed") preferences.push({ course: { ...first, id: "other" } });
    dbMocks.getSearchScheduleTiming.mockResolvedValue({ date, startTime: "08:00", endTime: "13:00",
      userTimeZone: course.timeZone, cadenceMinutes: scenario === "explicit slower cadence" ? 15 : 5,
      trafficClass: "PUBLIC", preferences });
    runSearchCheck.mockResolvedValue({ outcome: "success", oldestReaderObservation: new Date(),
      courseResults: preferences.map(p => ({ courseId: p.course.id, outcome: scenario === "failed" ? "FETCH_FAILED" : "NO_MATCH" })),
      freshDirectRecipes: scenario === "cached or browser" ? [] : [{ courseId: "course", recipeId: "recipe" }],
      availableMatches: 0, newlyAlertedMatches: 0 });
    const result = await executeScheduledSearchCheck("search-1", 3);
    expect(result.nextCheckAt).toBe(new Date(Date.now() + seconds * 1000).toISOString());
  });
  it("keeps at least 30 seconds of rest after a slow priority check", () => {
    const started = new Date("2026-07-20T14:00:00Z");
    const now = new Date(started.getTime() + 46_000);
    expect(calculateNextCheckAt(date, 5, now, undefined, [course], false, started,
      { priorityStartTime: "08:00" })?.getTime()).toBe(now.getTime() + 30_000);
  });
  it("sleeps until release and checks every minute for its first ten minutes", () => {
    const release = new Date("2026-07-13T15:00:00Z");
    const scheduled = { ...course, ...SOURCE_BACKED_BOOKING_WINDOW,
      bookingWindowDaysAhead: 7, bookingReleaseTimeLocal: "08:00" };
    const wake = (offset: number) => calculateNextCheckAt(date, 5,
      new Date(release.getTime() + offset), undefined, [scheduled], false, undefined,
      { priorityStartTime: "08:00" })?.getTime();
    expect(wake(-900_000)).toBe(release.getTime());
    expect(wake(0)).toBe(release.getTime() + 55_000);
    // Ten minutes after release this is inside the five-minute tier.
    expect(wake(600_000)).toBe(release.getTime() + 600_000 + 295_000);
  });
  it.each([
    ["same", "SOURCE_MISSING", "course", "recipe", "HEALTHY", 55],
    ["another course", "SOURCE_MISSING", "other", "recipe", "HEALTHY", 300],
    ["replaced recipe", "SOURCE_MISSING", "course", "new", "HEALTHY", 300],
    ["missing recipe", "SOURCE_MISSING", "course", null, "HEALTHY", 300],
    ["source conflict", "SOURCE_CONFLICT", "course", "recipe", "HEALTHY", 300],
    ["degraded", "SOURCE_MISSING", "course", "recipe", "DEGRADED_RETRYING", 300],
  ] as const)("uses only a successful and still-bound direct feed for a fast wake (%s)", async (
    _scenario, providerFamilyKey, id, activeAccessRecipeId, state, seconds
  ) => {
    vi.setSystemTime(new Date("2026-07-19T16:00:00Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({ date, startTime: "08:00", endTime: "13:00",
      userTimeZone: course.timeZone, cadenceMinutes: 5, trafficClass: "PUBLIC",
      preferences: [{ course: { ...course, id, activeAccessRecipeId, providerFamilyKey, monitoringStatus: { state } } }] });
    runSearchCheck.mockResolvedValue({ outcome: "success", courseResults: [{ courseId: id, outcome: "NO_MATCH" }],
      verifiedDirectFeeds: [{ courseId: "course", recipeId: "recipe" }], availableMatches: 0, newlyAlertedMatches: 0 });
    const result = await executeScheduledSearchCheck("search-1", 3);
    expect(result.nextCheckAt).toBe(new Date(Date.now() + seconds * 1000).toISOString());
  });
  it.each([["HEALTHY", "FOREUP", "NO_MATCH", 1], ["HEALTHY", "TEEITUP", "MATCH_FOUND", 1],
    ["DEGRADED_RETRYING", "FOREUP", "NO_MATCH", 5], ["HEALTHY", "CHRONOGOLF", "NO_MATCH", 5],
    ["HEALTHY", "FOREUP", "FETCH_FAILED", 5]] as const)(
    "limits acceleration to healthy supported checks (%s, %s, %s)", async (state, providerFamilyKey, outcome, minutes) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-19T16:00:00Z"));
      dbMocks.getSearchScheduleTiming.mockResolvedValue({ date, startTime: "08:00", endTime: "13:00",
        userTimeZone: course.timeZone, cadenceMinutes: 5, trafficClass: "PUBLIC",
        preferences: [{ course: { ...course, providerFamilyKey, monitoringStatus: { state } } }] });
      runSearchCheck.mockResolvedValue({ outcome: "success", courseResults: [{ outcome }], availableMatches: 0, newlyAlertedMatches: 0 });
      const result = await executeScheduledSearchCheck("search-1", 3);
      const expectedWakeMs = minutes === 1 ? 55_000 : 300_000;
      expect(result.nextCheckAt).toBe(new Date(Date.now() + expectedWakeMs).toISOString());
    });
});

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.claimScheduledSearchCheck.mockResolvedValue({
    searchId: "search-1",
    scheduleVersion: 3,
    token: "lease-1",
    expiresAt: new Date("2026-07-15T12:15:00.000Z")
  });
  dbMocks.completeScheduledSearchCheck.mockImplementation(
    async (input: { nextCheckAt: Date | null }) => ({
      recheckRequested: false,
      nextCheckAt: input.nextCheckAt
    })
  );
  dbMocks.completeExpiredSyntheticSearch.mockResolvedValue({
    completedAt: new Date("2026-07-16T06:00:00.000Z")
  });
  dbMocks.failScheduledSearchCheck.mockImplementation(
    async (input: { nextCheckAt: Date }) => ({
      count: 1,
      nextCheckAt: input.nextCheckAt
    })
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("executeScheduledSearchCheck", () => {
  it("completes an expired search without fetching course availability", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-11T23:25:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-07-11T00:00:00.000Z"),
      endTime: "09:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 5,
      trafficClass: "UNCLASSIFIED",
      syntheticMultiCycle: false,
      preferences: [{ course: { timeZone: "America/New_York" } }]
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "completed",
      nextCheckAt: null
    });
    expect(runSearchCheck).not.toHaveBeenCalled();
    expect(dbMocks.completeScheduledSearchCheck).toHaveBeenCalledWith({
      searchId: "search-1",
      scheduleVersion: 3,
      leaseToken: "lease-1",
      outcome: "search window ended",
      nextCheckAt: null,
      completeSearch: true
    });
  });

  it("completes a synthetic search after one successful check by default", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-07-18T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 5,
      trafficClass: "TEST",
      syntheticMultiCycle: false,
      preferences: [{ course: { timeZone: "America/New_York" } }]
    });
    runSearchCheck.mockResolvedValue({
      outcome: "success",
      availableMatches: 2,
      newlyAlertedMatches: 0,
      supportRetryNeeded: false,
      courseResults: []
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: null
    });
    expect(dbMocks.completeScheduledSearchCheck).toHaveBeenCalledWith({
      searchId: "search-1",
      scheduleVersion: 3,
      leaseToken: "lease-1",
      outcome: expect.stringContaining("synthetic one-check complete"),
      nextCheckAt: null,
      completeSearch: true
    });
  });

  it("keeps an explicitly multi-cycle synthetic search on its normal cadence", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      createdAt: new Date("2026-07-15T00:00:00.000Z"),
      date: new Date("2026-07-18T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 15,
      trafficClass: "AUTOMATION",
      syntheticMultiCycle: true,
      preferences: [{ course: { timeZone: "America/New_York" } }]
    });
    runSearchCheck.mockResolvedValue({
      outcome: "success",
      availableMatches: 0,
      newlyAlertedMatches: 0,
      supportRetryNeeded: false,
      courseResults: []
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: "2026-07-15T12:15:00.000Z"
    });
    expect(dbMocks.completeScheduledSearchCheck).toHaveBeenCalledWith({
      searchId: "search-1",
      scheduleVersion: 3,
      leaseToken: "lease-1",
      outcome: expect.any(String),
      nextCheckAt: new Date("2026-07-15T12:15:00.000Z")
    });
  });

  it("completes a multi-cycle synthetic search after eighteen hours", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T18:00:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      createdAt: new Date("2026-07-15T00:00:00.000Z"),
      date: new Date("2026-07-18T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 15,
      trafficClass: "TEST",
      syntheticMultiCycle: true,
      preferences: [{ course: { timeZone: "America/New_York" } }]
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "completed",
      nextCheckAt: null
    });
    expect(runSearchCheck).not.toHaveBeenCalled();
    expect(dbMocks.completeExpiredSyntheticSearch).toHaveBeenCalledWith({
      searchId: "search-1",
      scheduleVersion: 3,
      leaseToken: "lease-1",
      outcome: "synthetic multi-cycle test lifetime ended"
    });
  });

  it("caps the next multi-cycle synthetic wake at the eighteen-hour lifetime", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T17:55:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      createdAt: new Date("2026-07-15T00:00:00.000Z"),
      date: new Date("2026-07-18T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 15,
      trafficClass: "TEST",
      syntheticMultiCycle: true,
      preferences: [{ course: { timeZone: "America/New_York" } }]
    });
    runSearchCheck.mockResolvedValue({
      outcome: "success",
      availableMatches: 0,
      newlyAlertedMatches: 0,
      supportRetryNeeded: false,
      courseResults: []
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: "2026-07-15T18:00:00.000Z"
    });
    expect(dbMocks.completeScheduledSearchCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        nextCheckAt: new Date("2026-07-15T18:00:00.000Z")
      })
    );
  });

  const explicitSyntheticWindow = {
    schemaVersion: 1, alertGeneration: 7,
    activatedAt: "2026-07-15T12:00:00.000Z",
    expiresAt: "2026-07-15T18:00:00.000Z",
  };
  function reactivatedSyntheticTiming() {
    return {
      createdAt: new Date("2026-07-01T12:00:00.000Z"),
      date: new Date("2026-07-18T00:00:00.000Z"),
      endTime: "18:00", userTimeZone: "America/New_York", cadenceMinutes: 15,
      trafficClass: "TEST" as const, syntheticMultiCycle: true, alertGeneration: 7,
      syntheticTestWindow: explicitSyntheticWindow,
      preferences: [{ course: { timeZone: "America/New_York" } }],
    };
  }

  it("allows an old synthetic row only within its explicit matching generation window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T17:55:00.000Z"));
    const timing = reactivatedSyntheticTiming();
    dbMocks.getSearchScheduleTiming.mockResolvedValue(timing);
    runSearchCheck.mockResolvedValue({ outcome: "success", availableMatches: 0, newlyAlertedMatches: 0, supportRetryNeeded: false, courseResults: [] });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success", nextCheckAt: explicitSyntheticWindow.expiresAt,
    });

    expect(runSearchCheck).toHaveBeenCalledOnce();
    expect(dbMocks.completeExpiredSyntheticSearch).not.toHaveBeenCalled();
    expect(dbMocks.completeScheduledSearchCheck).toHaveBeenCalledWith(expect.objectContaining({ nextCheckAt: new Date(explicitSyntheticWindow.expiresAt) }));
    expect(timing.createdAt).toEqual(new Date("2026-07-01T12:00:00.000Z"));
    expect(timing.syntheticTestWindow).toEqual(explicitSyntheticWindow);
  });

  it.each([
    { name: "exact deadline", now: explicitSyntheticWindow.expiresAt, overrides: {} },
    { name: "after deadline", now: "2026-07-15T18:00:00.001Z", overrides: {} },
    { name: "ordinary generation edit", now: "2026-07-15T13:00:00.000Z", overrides: { alertGeneration: 8 } },
    { name: "missing window", now: "2026-07-15T13:00:00.000Z", overrides: { syntheticTestWindow: null } },
    { name: "malformed window", now: "2026-07-15T13:00:00.000Z", overrides: { syntheticTestWindow: { ...explicitSyntheticWindow, schemaVersion: 2 } } },
    { name: "not yet activated", now: "2026-07-15T11:59:59.999Z", overrides: {} },
  ])("stops a reactivated synthetic search before provider work at $name", async ({ now, overrides }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({ ...reactivatedSyntheticTiming(), ...overrides });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({ outcome: "completed", nextCheckAt: null });

    expect(runSearchCheck).not.toHaveBeenCalled();
    expect(dbMocks.completeScheduledSearchCheck).not.toHaveBeenCalled();
    expect(dbMocks.failScheduledSearchCheck).not.toHaveBeenCalled();
    expect(dbMocks.completeExpiredSyntheticSearch).toHaveBeenCalledExactlyOnceWith({
      searchId: "search-1", scheduleVersion: 3, leaseToken: "lease-1",
      outcome: "synthetic multi-cycle test lifetime ended",
    });
  });

  it("does not extend a valid synthetic window past the golfer's requested search window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T15:59:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({ ...reactivatedSyntheticTiming(), date: new Date("2026-07-15T00:00:00.000Z"), endTime: "12:00" });
    runSearchCheck.mockResolvedValue({ outcome: "success", availableMatches: 0, newlyAlertedMatches: 0, supportRetryNeeded: false, courseResults: [] });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({ outcome: "success", nextCheckAt: "2026-07-15T16:00:00.000Z" });
  });

  it("caps an explicit synthetic failure retry at expiry and stops its successor before provider work", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T17:59:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue(reactivatedSyntheticTiming());
    runSearchCheck.mockRejectedValue(new Error("Synthetic check failed"));

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "failed", nextCheckAt: explicitSyntheticWindow.expiresAt,
    });
    expect(dbMocks.failScheduledSearchCheck).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      nextCheckAt: new Date(explicitSyntheticWindow.expiresAt),
    }));
    expect(runSearchCheck).toHaveBeenCalledOnce();

    vi.setSystemTime(new Date(explicitSyntheticWindow.expiresAt));
    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "completed", nextCheckAt: null,
    });
    expect(runSearchCheck).toHaveBeenCalledOnce();
    expect(dbMocks.failScheduledSearchCheck).toHaveBeenCalledOnce();
    expect(dbMocks.completeScheduledSearchCheck).not.toHaveBeenCalled();
    expect(dbMocks.completeExpiredSyntheticSearch).toHaveBeenCalledExactlyOnceWith({
      searchId: "search-1", scheduleVersion: 3, leaseToken: "lease-1",
      outcome: "synthetic multi-cycle test lifetime ended",
    });
  });

  it.each([
    { name: "public", trafficClass: "PUBLIC", syntheticMultiCycle: true },
    { name: "synthetic one-check", trafficClass: "TEST", syntheticMultiCycle: false },
  ])("does not impose explicit synthetic expiry on a $name failed check", async (overrides) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T17:59:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({ ...reactivatedSyntheticTiming(), ...overrides });
    runSearchCheck.mockRejectedValue(new Error("Check failed"));

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "failed", nextCheckAt: "2026-07-15T18:04:00.000Z",
    });
    expect(dbMocks.completeExpiredSyntheticSearch).not.toHaveBeenCalled();
    expect(dbMocks.failScheduledSearchCheck).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      nextCheckAt: new Date("2026-07-15T18:04:00.000Z"),
    }));
  });

  it("retains synthetic one-check completion even when an explicit window exists", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T13:00:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({ ...reactivatedSyntheticTiming(), syntheticMultiCycle: false });
    runSearchCheck.mockResolvedValue({ outcome: "success", availableMatches: 0, newlyAlertedMatches: 0, supportRetryNeeded: false, courseResults: [] });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({ outcome: "success", nextCheckAt: null });
    expect(dbMocks.completeExpiredSyntheticSearch).not.toHaveBeenCalled();
    expect(dbMocks.completeScheduledSearchCheck).toHaveBeenCalledWith(expect.objectContaining({ completeSearch: true }));
  });

  it("returns an earlier durable delivery retry when the check fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-07-18T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 120,
      trafficClass: "UNCLASSIFIED",
      syntheticMultiCycle: false,
      preferences: [{ course: { timeZone: "America/New_York" } }]
    });
    runSearchCheck.mockRejectedValue(new Error("delivery failed"));
    dbMocks.failScheduledSearchCheck.mockResolvedValue({
      count: 1,
      nextCheckAt: new Date("2026-07-15T12:01:00.000Z")
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "failed",
      nextCheckAt: "2026-07-15T12:01:00.000Z"
    });
  });

  it("stops without a successor wake when failure persistence rejects the stale lease", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-07-18T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 15,
      trafficClass: "PUBLIC",
      syntheticMultiCycle: false,
      preferences: [{ course: { timeZone: "America/New_York" } }]
    });
    runSearchCheck.mockRejectedValue(new Error("search check lease lost"));
    dbMocks.failScheduledSearchCheck.mockResolvedValue({
      count: 0,
      nextCheckAt: null
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toEqual({
      outcome: "stopped",
      nextCheckAt: null,
      availableMatches: 0,
      newlyAlertedMatches: 0,
      courseResults: []
    });
    expect(dbMocks.failScheduledSearchCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        nextCheckAt: new Date("2026-07-15T12:05:00.000Z")
      })
    );
  });

  it("keeps a successful long-cadence check awake for the earliest unresolved endpoint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-11T20:20:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-08-15T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 120,
      trafficClass: "PUBLIC",
      syntheticMultiCycle: false,
      preferences: [
        {
          course: {
            timeZone: "America/New_York",
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-11T20:28:00.000Z")
            }
          }
        },
        {
          course: {
            timeZone: "America/New_York",
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-11T20:25:00.000Z")
            }
          }
        }
      ]
    });
    runSearchCheck.mockResolvedValue({
      outcome: "success",
      availableMatches: 0,
      newlyAlertedMatches: 0,
      supportRetryNeeded: false,
      courseResults: []
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: "2026-08-11T20:25:00.000Z"
    });
    expect(dbMocks.completeScheduledSearchCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        nextCheckAt: new Date("2026-08-11T20:25:00.000Z")
      })
    );
  });

  it("keeps a successful booking-window sleep awake for an unresolved endpoint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-08-30T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 120,
      trafficClass: "PUBLIC",
      syntheticMultiCycle: false,
      preferences: [
        {
          course: {
            timeZone: "America/New_York",
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "05:00",
            ...SOURCE_BACKED_BOOKING_WINDOW,
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-01T12:28:00.000Z")
            }
          }
        }
      ]
    });
    runSearchCheck.mockResolvedValue({
      outcome: "success",
      availableMatches: 0,
      newlyAlertedMatches: 0,
      supportRetryNeeded: false,
      courseResults: []
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: "2026-08-01T12:28:00.000Z"
    });
  });

  it("does not shorten a successful wake for an incident that already has a human reason", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-11T20:20:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-08-15T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 120,
      trafficClass: "PUBLIC",
      syntheticMultiCycle: false,
      preferences: [
        {
          course: {
            timeZone: "America/New_York",
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: "AUTOMATION_STALLED",
              escalationDeadlineAt: new Date("2026-08-11T20:28:00.000Z")
            }
          }
        }
      ]
    });
    runSearchCheck.mockResolvedValue({
      outcome: "success",
      availableMatches: 0,
      newlyAlertedMatches: 0,
      supportRetryNeeded: false,
      courseResults: []
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: "2026-08-11T22:20:00.000Z"
    });
  });

  it("keeps an engineering-only overdue endpoint on the bounded support cadence", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-11T20:20:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      createdAt: new Date("2026-08-11T18:00:00.000Z"),
      date: new Date("2026-08-15T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 15,
      trafficClass: "AUTOMATION",
      syntheticMultiCycle: true,
      preferences: [
        {
          course: {
            timeZone: "America/New_York",
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-11T20:15:00.000Z")
            }
          }
        }
      ]
    });
    runSearchCheck.mockResolvedValue({
      outcome: "success",
      availableMatches: 0,
      newlyAlertedMatches: 0,
      supportRetryNeeded: true,
      statusEmailOutcome: "failed",
      courseResults: []
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: "2026-08-11T20:35:00.000Z"
    });
    expect(dbMocks.completeScheduledSearchCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        nextCheckAt: new Date("2026-08-11T20:35:00.000Z")
      })
    );
  });

  it("keeps an already-consumed real-demand endpoint on the bounded support cadence", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-11T20:20:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-08-15T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 15,
      trafficClass: "PUBLIC",
      syntheticMultiCycle: false,
      preferences: [
        {
          course: {
            timeZone: "America/New_York",
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-11T20:15:00.000Z")
            }
          }
        }
      ]
    });
    runSearchCheck.mockResolvedValue({
      outcome: "success",
      availableMatches: 0,
      newlyAlertedMatches: 0,
      supportRetryNeeded: true,
      courseResults: []
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: "2026-08-11T20:35:00.000Z"
    });
  });

  it("schedules one immediate catch-up when a real-demand endpoint crosses during the check", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-11T20:20:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      date: new Date("2026-08-15T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 120,
      trafficClass: "PUBLIC",
      syntheticMultiCycle: false,
      preferences: [
        {
          course: {
            timeZone: "America/New_York",
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-11T20:22:00.000Z")
            }
          }
        }
      ]
    });
    runSearchCheck.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-08-11T20:25:00.000Z"));
      return {
        outcome: "success",
        availableMatches: 0,
        newlyAlertedMatches: 0,
        supportRetryNeeded: false,
        courseResults: []
      };
    });

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "success",
      nextCheckAt: "2026-08-11T20:25:00.000Z"
    });
  });

  it("uses the failed-check backoff for an engineering-only overdue endpoint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-11T20:20:00.000Z"));
    dbMocks.getSearchScheduleTiming.mockResolvedValue({
      createdAt: new Date("2026-08-11T18:00:00.000Z"),
      date: new Date("2026-08-15T00:00:00.000Z"),
      endTime: "18:00",
      userTimeZone: "America/New_York",
      cadenceMinutes: 15,
      trafficClass: "AUTOMATION",
      syntheticMultiCycle: true,
      preferences: [
        {
          course: {
            timeZone: "America/New_York",
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-11T20:15:00.000Z")
            }
          }
        }
      ]
    });
    runSearchCheck.mockRejectedValue(new Error("check failed"));

    await expect(executeScheduledSearchCheck("search-1", 3)).resolves.toMatchObject({
      outcome: "failed",
      nextCheckAt: "2026-08-11T20:25:00.000Z"
    });
  });
});

describe("calculateNextCheckAt", () => {
  it("keeps the persisted customer endpoint as a hard workflow wake", () => {
    const checkStartedAt = new Date("2026-08-11T20:20:00.000Z");
    const now = new Date("2026-08-11T20:25:00.000Z");
    const deadline = new Date("2026-08-11T20:28:00.000Z");

    expect(
      selectSearchEndpointWakeAt(
        [
          {
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: deadline
            }
          }
        ],
        "PUBLIC",
        checkStartedAt,
        now
      )
    ).toEqual(deadline);
  });

  it("returns one immediate catch-up when a real-demand endpoint crosses during a check", () => {
    const checkStartedAt = new Date("2026-08-11T20:15:00.000Z");
    const now = new Date("2026-08-11T20:25:00.000Z");

    expect(
      selectSearchEndpointWakeAt(
        [
          {
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-11T20:20:00.000Z")
            }
          }
        ],
        "PUBLIC",
        checkStartedAt,
        now
      )
    ).toEqual(now);
  });

  it("ignores a real-demand endpoint that was already overdue when the check started", () => {
    const checkStartedAt = new Date("2026-08-11T20:21:00.000Z");
    const now = new Date("2026-08-11T20:25:00.000Z");

    expect(
      selectSearchEndpointWakeAt(
        [
          {
            supportIncident: {
              status: "AUTO_INVESTIGATING",
              humanReviewReason: null,
              escalationDeadlineAt: new Date("2026-08-11T20:20:00.000Z")
            }
          }
        ],
        "PUBLIC",
        checkStartedAt,
        now
      )
    ).toBeNull();
  });

  it("uses configured cadence when a booking window is unknown", () => {
    const searchDate = new Date("2026-08-30T04:00:00.000Z");
    const now = new Date("2026-08-01T12:00:00.000Z");

    expect(calculateNextCheckAt(searchDate, 15, now)?.toISOString()).toBe(
      "2026-08-01T12:15:00.000Z"
    );
  });

  it("waits for a trusted observed inventory horizon without replacing published policy", () => {
    const searchDate = new Date("2026-10-17T00:00:00.000Z");
    const now = new Date("2026-09-30T16:00:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        5,
        now,
        new Date("2026-10-18T03:59:59.999Z"),
        [{
          timeZone: "America/New_York",
          bookingWindowDaysAhead: 30,
          bookingWindowSource: "OFFICIAL_BOOKING_PAGE",
          bookingWindowEvidenceUrl: "https://course.example/policy",
          observedInventoryHorizonDaysAhead: 10,
          observedInventoryHorizonConfidence: 0.8,
          observedInventoryHorizonSampleCount: 3,
          observedInventoryHorizonObservedAt: new Date("2026-09-30T15:00:00.000Z")
        }]
      )?.toISOString()
    ).toBe("2026-10-07T04:00:00.000Z");
  });

  it("ignores an observed horizon until three consistent daily samples exist", () => {
    const searchDate = new Date("2026-10-17T00:00:00.000Z");
    const now = new Date("2026-09-30T16:00:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        5,
        now,
        new Date("2026-10-18T03:59:59.999Z"),
        [{
          timeZone: "America/New_York",
          observedInventoryHorizonDaysAhead: 10,
          observedInventoryHorizonConfidence: 0.8,
          observedInventoryHorizonSampleCount: 2,
          observedInventoryHorizonObservedAt: new Date("2026-09-30T15:00:00.000Z")
        }]
      )?.toISOString()
    ).toBe("2026-09-30T16:05:00.000Z");
  });

  it("uses a source-backed course-local release hour", () => {
    const searchDate = new Date("2026-07-29T00:00:00.000Z");
    const now = new Date("2026-07-01T12:00:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        5,
        now,
        new Date("2026-07-30T00:00:00.000Z"),
        [
          {
            timeZone: "America/New_York",
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "05:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          }
        ]
      )?.toISOString()
    ).toBe("2026-07-15T09:00:00.000Z");
  });

  it("caps an unresolved monitoring retry at fifteen minutes", () => {
    const searchDate = new Date("2026-08-15T00:00:00.000Z");
    const now = new Date("2026-07-13T20:00:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        120,
        now,
        new Date("2026-08-16T00:00:00.000Z"),
        [{ timeZone: "America/New_York" }],
        true
      )?.toISOString()
    ).toBe("2026-07-13T20:15:00.000Z");
  });

  it("does not turn a stale monitoring retry into an immediate workflow loop", () => {
    const searchDate = new Date("2026-08-15T00:00:00.000Z");
    const now = new Date("2026-07-13T20:00:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        120,
        now,
        new Date("2026-08-16T00:00:00.000Z"),
        [{ timeZone: "America/New_York" }],
        true,
        undefined,
        { supportRetryAt: new Date("2026-07-13T19:00:00.000Z") }
      )?.toISOString()
    ).toBe("2026-07-13T20:15:00.000Z");
  });

  it("runs an immediate catch-up when the first-retry deadline crosses during the check", () => {
    const searchDate = new Date("2026-08-15T00:00:00.000Z");
    const checkStartedAt = new Date("2026-07-13T20:00:00.000Z");
    const now = new Date("2026-07-13T20:02:04.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        120,
        now,
        new Date("2026-08-16T00:00:00.000Z"),
        [{ timeZone: "America/New_York" }],
        true,
        checkStartedAt,
        { supportRetryAt: new Date("2026-07-13T20:02:00.000Z") }
      )?.toISOString()
    ).toBe("2026-07-13T20:02:04.000Z");
  });

  it("runs an immediate catch-up when a delayed initial workflow normalizes its overdue retry", () => {
    const searchDate = new Date("2026-08-15T00:00:00.000Z");
    const checkStartedAt = new Date("2026-07-13T20:06:00.000Z");
    const now = new Date("2026-07-13T20:06:04.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        120,
        now,
        new Date("2026-08-16T00:00:00.000Z"),
        [{ timeZone: "America/New_York" }],
        true,
        checkStartedAt,
        { supportRetryAt: new Date("2026-07-13T20:06:00.000Z") }
      )?.toISOString()
    ).toBe("2026-07-13T20:06:04.000Z");
  });

  it("wakes for the earliest of several course-specific booking windows", () => {
    const searchDate = new Date("2026-08-30T00:00:00.000Z");
    const now = new Date("2026-08-01T12:00:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        5,
        now,
        new Date("2026-08-31T00:00:00.000Z"),
        [
          {
            timeZone: "America/New_York",
            bookingWindowDaysAhead: 7,
            bookingReleaseTimeLocal: "06:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          },
          {
            timeZone: "America/Los_Angeles",
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "05:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          }
        ]
      )?.toISOString()
    ).toBe("2026-08-16T12:00:00.000Z");
  });

  it("uses configured cadence when any selected course lacks source-backed evidence", () => {
    const searchDate = new Date("2026-08-30T00:00:00.000Z");
    const now = new Date("2026-08-01T12:00:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        60,
        now,
        new Date("2026-08-31T00:00:00.000Z"),
        [
          {
            timeZone: "America/Los_Angeles",
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "05:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          },
          { timeZone: "America/New_York" }
        ]
      )?.toISOString()
    ).toBe("2026-08-01T13:00:00.000Z");
  });

  it("uses the normal cadence once any selected course is open", () => {
    const searchDate = new Date("2026-08-30T00:00:00.000Z");
    const now = new Date("2026-08-16T12:01:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        15,
        now,
        new Date("2026-08-31T00:00:00.000Z"),
        [
          {
            timeZone: "America/Los_Angeles",
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "05:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          },
          {
            timeZone: "America/New_York",
            bookingWindowDaysAhead: 7,
            bookingReleaseTimeLocal: "06:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          }
        ]
      )?.toISOString()
    ).toBe("2026-08-16T12:16:00.000Z");
  });

  it("wakes for another selected course's release even when one course is already open", () => {
    const searchDate = new Date("2026-08-30T00:00:00.000Z");
    const now = new Date("2026-08-16T11:55:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        120,
        now,
        new Date("2026-08-31T00:00:00.000Z"),
        [
          {
            timeZone: "America/Los_Angeles",
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "04:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          },
          {
            timeZone: "America/New_York",
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "08:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          }
        ]
      )?.toISOString()
    ).toBe("2026-08-16T12:00:00.000Z");
  });

  it("immediately catches a release that occurred while the prior check was running", () => {
    const searchDate = new Date("2026-08-30T00:00:00.000Z");
    const checkStartedAt = new Date("2026-08-16T11:59:00.000Z");
    const now = new Date("2026-08-16T12:01:00.000Z");

    expect(
      calculateNextCheckAt(
        searchDate,
        120,
        now,
        new Date("2026-08-31T00:00:00.000Z"),
        [
          {
            timeZone: "America/New_York",
            bookingWindowDaysAhead: 14,
            bookingReleaseTimeLocal: "08:00",
            ...SOURCE_BACKED_BOOKING_WINDOW
          }
        ],
        false,
        checkStartedAt
      )?.toISOString()
    ).toBe("2026-08-16T12:01:00.000Z");
  });

  it("uses the search cadence once the booking window is open", () => {
    const searchDate = new Date("2026-08-10T04:00:00.000Z");
    const now = new Date("2026-08-01T12:00:00.000Z");

    expect(calculateNextCheckAt(searchDate, 30, now)?.toISOString()).toBe(
      "2026-08-01T12:30:00.000Z"
    );
  });

  it("supports five-minute launch checks inside the booking window", () => {
    const searchDate = new Date("2026-08-10T04:00:00.000Z");
    const now = new Date("2026-08-01T12:00:00.000Z");

    expect(calculateNextCheckAt(searchDate, 5, now)?.toISOString()).toBe(
      "2026-08-01T12:05:00.000Z"
    );
  });

  it("stops after the search date has passed", () => {
    const searchDate = new Date("2026-08-10T04:00:00.000Z");
    const now = new Date("2026-08-12T04:00:00.000Z");

    expect(calculateNextCheckAt(searchDate, 15, now)).toBeNull();
  });

  it("stops at the requested course-local window end instead of midnight", () => {
    const searchDate = new Date("2026-07-11T00:00:00.000Z");
    const searchExpiresAt = calculateSearchWindowEnd(
      searchDate,
      "09:00",
      ["America/New_York"],
      "America/New_York"
    );

    expect(searchExpiresAt.toISOString()).toBe("2026-07-11T13:00:00.000Z");
    expect(
      calculateNextCheckAt(
        searchDate,
        5,
        new Date("2026-07-11T12:58:00.000Z"),
        searchExpiresAt
      )?.toISOString()
    ).toBe("2026-07-11T13:00:00.000Z");
    expect(
      calculateNextCheckAt(
        searchDate,
        5,
        new Date("2026-07-11T13:00:00.000Z"),
        searchExpiresAt
      )
    ).toBeNull();
  });

  it("uses the latest course-local cutoff for searches spanning time zones", () => {
    const searchExpiresAt = calculateSearchWindowEnd(
      new Date("2026-07-11T00:00:00.000Z"),
      "16:00",
      ["America/New_York", "America/Los_Angeles"],
      "America/New_York"
    );

    expect(searchExpiresAt.toISOString()).toBe("2026-07-11T23:00:00.000Z");
  });
});
