import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET, POST } from "./route";
import { SimulatorVenueConfirmationUnavailableError } from "@/lib/places/simulator-google";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  recordEvent: vi.fn(),
  createTeeSearchForUser: vi.fn(),
  getRequiredAppUser: vi.fn(),
  hasClerkConfig: vi.fn(),
  hasDatabaseConfig: vi.fn(),
  listTeeSearchesForUser: vi.fn(),
  queuePendingCourseProfiles: vi.fn(),
  startSearchSchedule: vi.fn(),
  startOperatorNotificationForSearch: vi.fn()
}));

vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: mocks.after
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { websiteEvent: { create: mocks.recordEvent } }
}));
vi.mock("@/lib/auth/current-user", () => ({
  getRequiredAppUser: mocks.getRequiredAppUser
}));
vi.mock("@/lib/operator-notifications/launcher", () => ({ startOperatorNotificationForSearch: mocks.startOperatorNotificationForSearch }));
vi.mock("@/lib/automation/search-scheduler", () => ({
  startSearchSchedule: mocks.startSearchSchedule
}));
vi.mock("@/lib/env", () => ({
  hasClerkConfig: mocks.hasClerkConfig,
  hasDatabaseConfig: mocks.hasDatabaseConfig
}));
vi.mock("@/lib/course-profiles/service", () => ({
  queuePendingCourseProfiles: mocks.queuePendingCourseProfiles
}));
vi.mock("@/lib/searches/service", () => ({
  createTeeSearchForUser: mocks.createTeeSearchForUser,
  listTeeSearchesForUser: mocks.listTeeSearchesForUser
}));

describe("GET /api/searches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasDatabaseConfig.mockReturnValue(true);
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({
      id: "app-user-1",
      email: "owner@example.com"
    });
  });

  it("returns the customer-safe match projection from the authenticated service", async () => {
    mocks.listTeeSearchesForUser.mockResolvedValue([
      { id: "search-1", matches: [] }
    ]);

    const response = await GET();

    expect(response.status).toBe(200);
    expect(mocks.listTeeSearchesForUser).toHaveBeenCalledWith("app-user-1");
    await expect(response.json()).resolves.toEqual({
      searches: [{ id: "search-1", matches: [] }]
    });
  });
});

describe("POST /api/searches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasDatabaseConfig.mockReturnValue(true);
    mocks.after.mockImplementation((callback: () => unknown) => callback());
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("retains the paused saved date and empty match projection in the dashboard GET contract", async () => {
    mocks.listTeeSearchesForUser.mockResolvedValue([{
      id: "search-1", status: "PAUSED", date: new Date("2026-09-30T00:00:00.000Z"), matches: [],
    }]);

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ searches: [{
      id: "search-1", status: "PAUSED", date: "2026-09-30T00:00:00.000Z", matches: [],
    }] });
  });

  it.each([
    ["PUBLIC", "REFERRAL_FRIEND", true],
    ["PUBLIC", "SOCIAL_FACEBOOK", true],
    ["PUBLIC", "friend@example.com", false],
    ["AUTOMATION", "REFERRAL_FRIEND", false],
    ["TEST", "SOCIAL_FACEBOOK", false],
    ["UNCLASSIFIED", "SOCIAL_FACEBOOK", false]
  ] as const)("attributes a %s save for %s only when eligible", async (traffic, label, count) => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({ id: "owner", email: "owner@example.com" });
    mocks.createTeeSearchForUser.mockResolvedValue({ id: "search", preferences: [] });
    mocks.startSearchSchedule.mockRejectedValueOnce(new Error("Delayed first check"));
    const request = searchRequest("owner@example.com", traffic);
    request.headers.set("x-tee-time-spot-referral", label);
    request.headers.set("x-tee-time-spot-facebook-group", "ri-golf");
    expect((await POST(request)).status).toBe(201);
    expect(mocks.recordEvent).toHaveBeenCalledTimes(count ? 1 : 0);
    if (count) {
      expect(mocks.recordEvent).toHaveBeenCalledWith({
        data: { name: "referral_alert_saved", trafficClass: "PUBLIC", metadata: {
          discoverySource: label, ...(label === "SOCIAL_FACEBOOK" && { facebookGroup: "ri-golf" })
        } }
      });
    }
  });

  it("never counts rejected demand and keeps a save when analytics fail", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({ id: "owner", email: "owner@example.com" });
    mocks.createTeeSearchForUser.mockRejectedValueOnce(new Error("Limit reached"))
      .mockResolvedValueOnce({ id: "search", preferences: [] });
    const submit = () => {
      const request = searchRequest("owner@example.com", "PUBLIC");
      request.headers.set("x-tee-time-spot-referral", "SOCIAL_FACEBOOK");
      return POST(request);
    };
    expect((await submit()).status).toBe(400);
    expect(mocks.recordEvent).not.toHaveBeenCalled();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.startSearchSchedule.mockResolvedValueOnce({ id: "schedule" });
    mocks.recordEvent.mockRejectedValueOnce(new Error("private"));
    expect((await submit()).status).toBe(201);
    expect(warning).toHaveBeenCalledWith("Could not count a referral conversion");
    expect(mocks.startSearchSchedule).toHaveBeenCalledTimes(1);
  });

  it("passes a valid course-local tomorrow to the service after UTC midnight", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-30T03:16:30.000Z"));
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({ id: "app-user-1", email: "owner@example.com" });
    mocks.createTeeSearchForUser.mockResolvedValue({ id: "search-1", preferences: [] });
    mocks.startSearchSchedule.mockResolvedValue({ id: "schedule-1" });

    const response = await POST(searchRequest("owner@example.com", "TEST", false, "2026-09-30"));

    expect(response.status).toBe(201);
    expect(mocks.createTeeSearchForUser).toHaveBeenCalledWith(
      "app-user-1", expect.objectContaining({ date: "2026-09-30" }), "TEST", false,
    );
  });

  it("returns a course-local future-date rejection as a 400 without starting a workflow", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({ id: "app-user-1", email: "owner@example.com" });
    mocks.createTeeSearchForUser.mockRejectedValue(new Error("Search date must be in the future for every selected course"));

    const response = await POST(searchRequest());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Search date must be in the future for every selected course" });
    expect(mocks.startSearchSchedule).not.toHaveBeenCalled();
  });

  it("returns retryable503 for an unavailable simulator identity provider without starting any saved-search side effects", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({ id: "app-user-1", email: "owner@example.com" });
    mocks.createTeeSearchForUser.mockRejectedValue(new SimulatorVenueConfirmationUnavailableError({
      reason: "UPSTREAM_HTTP_ERROR", upstreamStatus: 403, googleErrorStatus: "PERMISSION_DENIED",
    }));
    const response = await POST(searchRequest());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "We could not verify this venue right now. Please try again shortly.", retryable: true,
    });
    expect(mocks.startSearchSchedule).not.toHaveBeenCalled();
    expect(mocks.startOperatorNotificationForSearch).not.toHaveBeenCalled();
    expect(mocks.queuePendingCourseProfiles).not.toHaveBeenCalled();
  });

  it("rejects an impossible calendar date before calling the creation service", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({ id: "app-user-1", email: "owner@example.com" });

    const response = await POST(searchRequest("owner@example.com", "TEST", false, "2026-09-31"));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/valid YYYY-MM-DD date/);
    expect(mocks.createTeeSearchForUser).not.toHaveBeenCalled();
    expect(mocks.startSearchSchedule).not.toHaveBeenCalled();
  });

  it("refuses to create alerts when account auth is unavailable", async () => {
    mocks.hasClerkConfig.mockReturnValue(false);

    const response = await POST(searchRequest());

    expect(response.status).toBe(503);
    expect(mocks.getRequiredAppUser).not.toHaveBeenCalled();
    expect(mocks.createTeeSearchForUser).not.toHaveBeenCalled();
  });

  it("refuses unsigned alert creation instead of creating a guest owner", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockRejectedValue(new Error("Unauthorized"));

    const response = await POST(searchRequest());

    expect(response.status).toBe(401);
    expect(mocks.createTeeSearchForUser).not.toHaveBeenCalled();
  });

  it("derives the primary recipient from the authenticated account despite a client override", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({
      id: "app-user-1",
      email: "owner@example.com"
    });
    mocks.createTeeSearchForUser.mockResolvedValue({
      id: "search-1",
      preferences: [{ courseId: "course-1" }]
    });
    mocks.startSearchSchedule.mockResolvedValue({ id: "schedule-1" });

    const response = await POST(searchRequest("different-person@example.com", "TEST"));

    expect(response.status).toBe(201);
    expect(mocks.createTeeSearchForUser).toHaveBeenCalledWith(
      "app-user-1",
      expect.objectContaining({ alertEmail: "owner@example.com" }),
      "TEST",
      false
    );
    expect(mocks.startSearchSchedule).toHaveBeenCalledWith("search-1");
    expect(mocks.startOperatorNotificationForSearch).toHaveBeenCalledWith("search-1");
    expect(mocks.queuePendingCourseProfiles).toHaveBeenCalledWith(["course-1"]);
  });

  it("starts every distinct occurrence even when one launch fails and keeps the saved alert", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({ id: "owner", email: "golfer@example.test" });
    mocks.createTeeSearchForUser.mockResolvedValue({ id: "first", occurrenceIds: ["first", "second"], preferences: [] });
    mocks.startSearchSchedule.mockRejectedValueOnce(new Error("launch failed")).mockResolvedValue({ runId: "run" });
    const request = searchRequest();
    const body = { ...await request.json(), date: "2080-06-01", dates: ["2080-06-08", "2080-06-01", "2080-06-08"] };
    const response = await POST(new NextRequest(request.url, { method: "POST", body: JSON.stringify(body) }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ schedule: null, search: { id: "first" } });
    expect(mocks.createTeeSearchForUser.mock.calls[0][1].dates).toEqual(["2080-06-01", "2080-06-08"]);
    expect(mocks.startSearchSchedule.mock.calls).toEqual([["first"], ["second"]]);
    expect(mocks.startOperatorNotificationForSearch).toHaveBeenCalledOnce();
  });

  it("fails closed to unclassified provenance for an unknown traffic label", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({
      id: "app-user-1",
      email: "owner@example.com"
    });
    mocks.createTeeSearchForUser.mockResolvedValue({ id: "search-1", preferences: [] });
    mocks.startSearchSchedule.mockResolvedValue({ id: "schedule-1" });

    const response = await POST(searchRequest("owner@example.com", "visitor-123"));

    expect(response.status).toBe(201);
    expect(mocks.createTeeSearchForUser).toHaveBeenCalledWith(
      "app-user-1",
      expect.any(Object),
      "UNCLASSIFIED",
      false
    );
  });

  it("allows only synthetic searches to opt into recurring checks", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({
      id: "app-user-1",
      email: "owner@example.com"
    });
    mocks.createTeeSearchForUser.mockResolvedValue({ id: "search-1", preferences: [] });
    mocks.startSearchSchedule.mockResolvedValue({ id: "schedule-1" });

    const syntheticResponse = await POST(
      searchRequest("owner@example.com", "TEST", true)
    );
    const publicResponse = await POST(
      searchRequest("owner@example.com", "PUBLIC", true)
    );

    expect(syntheticResponse.status).toBe(201);
    expect(publicResponse.status).toBe(400);
    expect(mocks.createTeeSearchForUser).toHaveBeenCalledOnce();
    expect(mocks.createTeeSearchForUser).toHaveBeenCalledWith(
      "app-user-1",
      expect.any(Object),
      "TEST",
      true
    );
  });

  it("rejects an orphaned multi-cycle marker before creating demand", async () => {
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({
      id: "app-user-1",
      email: "owner@example.com"
    });

    const response = await POST(
      searchRequest("owner@example.com", undefined, true)
    );

    expect(response.status).toBe(400);
    expect(mocks.createTeeSearchForUser).not.toHaveBeenCalled();
    expect(mocks.startSearchSchedule).not.toHaveBeenCalled();
  });
});

function searchRequest(
  alertEmail = "golfer@example.com",
  trafficClass?: string,
  syntheticMultiCycle = false,
  date = futureDate()
) {
  return new NextRequest("http://localhost/api/searches", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(trafficClass ? { "x-tee-time-spot-traffic-class": trafficClass } : {}),
      ...(syntheticMultiCycle
        ? { "x-tee-time-spot-synthetic-multi-cycle": "true" }
        : {})
    },
    body: JSON.stringify({
      date,
      startTime: "09:00",
      endTime: "14:00",
      players: 2,
      cadenceMinutes: 5,
      alertEmail,
      courses: [
        {
          googlePlaceId: "place-1",
          name: "Tashua Knolls Golf Course",
          rank: 1,
          latitude: 41.25,
          longitude: -73.2
        }
      ]
    })
  });
}

function futureDate() {
  const date = new Date();
  date.setDate(date.getDate() + 7);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
