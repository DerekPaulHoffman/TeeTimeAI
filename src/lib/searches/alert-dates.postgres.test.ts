// @vitest-environment node
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/searches/route";
import { PATCH } from "@/app/api/searches/[id]/route";
import { expandWeeklyAlertDates } from "@/lib/dates/weekly-alert-dates";
import { MAX_ALERT_DATES } from "./alert-dates";
import { prisma } from "@/lib/prisma";
import { recordCourseMonitoringSuccess } from "@/lib/automation/course-monitoring";
import {
  claimScheduledSearchCheck, completeScheduledSearchCheck, listSearchesNeedingScheduleRecovery, recordTeeTimeMatch,
} from "@/lib/automation/db-service";
import { teeSearchInputSchema } from "@/lib/validation/search";
import { createTeeSearchForUser, deleteTeeSearchForUser, getTeeSearchForUser, listTeeSearchesForUser, updateTeeSearchForUser } from "./service";
import { getEmailStopSearchSummary, stopOwnedTeeSearchFromEmail, stopTeeSearchFromEmail } from "./email-actions";
import { groupDashboardNotifications } from "./dashboard-notifications";

const url = process.env.ALERT_DATES_TEST_DATABASE_URL;
const owners: string[] = [];
const courseIds: string[] = [];
const dates = ["2080-06-01", "2080-06-08", "2080-06-15"];

// Exercise the actual route validation, storage and dashboard queries. Keep
// account lookup and all background work inside this local test process.
const account = vi.hoisted(() => vi.fn());
const startSchedule = vi.hoisted(() => vi.fn(async () => ({ runId: "local-test", reused: false })));
vi.mock("@/lib/auth/current-user", () => ({ getRequiredAppUser: account }));
vi.mock("@/lib/automation/search-scheduler", () => ({ startSearchSchedule: startSchedule }));
vi.mock("@/lib/env", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/env")>(), hasClerkConfig: () => true,
}));
vi.mock("next/server", async importOriginal => ({
  ...await importOriginal<typeof import("next/server")>(), after: vi.fn(),
}));
vi.mock("@/lib/simulators/config", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/simulators/config")>(), isSimulatorModeEnabled: () => true,
}));

describe.skipIf(!url)("grouped alerts on an isolated local Postgres", () => {
  beforeAll(() => {
    const parsed = new URL(url!);
    if (url !== process.env.DATABASE_URL || !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
      || parsed.pathname !== "/alert_dates_test") throw new Error("Use a local alert_dates_test database");
  });

  afterEach(async () => {
    if (!owners.length) return;
    await prisma.websiteEvent.deleteMany({ where: {
      name: { in: ["search_stopped_booked", "search_stopped_cancelled"] },
      OR: (await prisma.teeSearch.findMany({ where: { userId: { in: owners } } })).map(row =>
        ({ metadata: { path: ["searchId"], equals: row.id } })) } });
    await prisma.user.deleteMany({ where: { id: { in: owners } } });
    await prisma.course.deleteMany({ where: { id: { in: courseIds } } });
    owners.length = courseIds.length = 0;
  });

  async function fixture(simulator = false) {
    const key = randomUUID();
    const user = await prisma.user.create({ data: { email: `${key}@example.test`, clerkUserId: key } });
    owners.push(user.id);
    const courses = [];
    for (const [index, zone] of ["America/New_York", "America/Los_Angeles"].entries()) {
      const course = await prisma.course.create({ data: {
        googlePlaceId: `${key}-${index}`, name: `Public Golf ${index}`, latitude: 41, longitude: -73, isPublic: true, timeZone: zone,
      } });
      courseIds.push(course.id);
      const offering = simulator ? await prisma.courseOffering.create({ data: {
        courseId: course.id, kind: "SIMULATOR", publicAccessStatus: "UNVERIFIED", supportedDurationsMinutes: [],
      } }) : undefined;
      courses.push({ courseId: course.id, name: course.name, latitude: 41, longitude: -73, rank: index + 1, offeringId: offering?.id });
    }
    const input = teeSearchInputSchema.parse({ mode: simulator ? "SIMULATOR" : "OUTDOOR", courses, date: dates[0],
      dates: [dates[2], ...dates], players: 2, startTime: "09:00", endTime: simulator ? "24:00" : "16:00", alertEmail: user.email });
    const create = () => createTeeSearchForUser(user.id, input, "TEST");
    const rows = () => prisma.teeSearch.findMany({ where: { userId: user.id }, orderBy: { date: "asc" },
      include: { preferences: { orderBy: { rank: "asc" } }, matches: true } });
    return { user, input, create, rows };
  }

  it.each([false, true])("saves and revises a weekly preview through the owner API (simulator %s)", async simulator => {
    const { user, input, rows } = await fixture(simulator);
    account.mockResolvedValue(user);
    startSchedule.mockClear();
    function weekly(weekdays: number[]) {
      const preview = expandWeeklyAlertDates({ startDate: "2080-05-30", endDate: "2080-06-09", weekdays },
        { min: "2080-05-01", maxDates: MAX_ALERT_DATES });
      if (!preview.ok) throw new Error(preview.error);
      return preview.selection;
    }
    const request = (method: string, selection: ReturnType<typeof weekly>, id = "") =>
      new NextRequest(`http://localhost/api/searches/${id}`, {
        method, headers: { "content-type": "application/json", "x-tee-time-spot-traffic-class": "TEST" },
        body: JSON.stringify({ ...input, ...selection, alertEmail: "ignored@example.test" }),
      });
    const weekends = weekly([0, 6]);
    const response = await POST(request("POST", weekends));
    expect(response.status).toBe(201);
    const saved = await rows();
    expect(saved.map(row => row.date.toISOString().slice(0, 10))).toEqual(weekends.dates);
    expect(saved.every(row => row.alertEmail === user.email && row.checkStatus === "QUEUED")).toBe(true);
    expect(startSchedule.mock.calls).toEqual(saved.map(row => [row.id]));
    const id = saved[2].id;
    const sundays = weekly([0]);
    startSchedule.mockClear();
    const edited = await PATCH(request("PATCH", sundays, id), { params: Promise.resolve({ id }) });
    expect(edited.status).toBe(200);
    const retained = [saved[1], saved[3]];
    expect((await rows()).map(row => row.id)).toEqual(retained.map(row => row.id));
    expect(startSchedule.mock.calls).toEqual(retained.map(row => [row.id]));
    const result = await (await GET()).json();
    expect(result.searches).toHaveLength(1);
    expect(result.searches[0]).toMatchObject({ id: retained[0].id, dates: ["2080-06-02", "2080-06-09"] });
    expect(await stopTeeSearchFromEmail(retained[1].id, "booked")).toMatchObject({ changed: true });
    expect((await rows()).every(row => row.status === "COMPLETED")).toBe(true);
  });

  it("deduplicates dates and matches, recovers each date and stops the remaining group from an expired date's link", async () => {
    const { user, create, rows } = await fixture();
    const first = await create();
    const saved = await rows();
    expect(saved.map(row => row.date.toISOString().slice(0, 10))).toEqual(dates);
    expect(new Set(saved.map(row => row.alertGroupId)).size).toBe(1);
    expect(await getTeeSearchForUser("another-owner", first.id)).toBeNull();
    expect(await getTeeSearchForUser(user.id, first.id)).toMatchObject({ occurrenceIds: expect.arrayContaining(saved.map(row => row.id)) });
    const recovery = await listSearchesNeedingScheduleRecovery(new Date(Date.now() + 11 * 60_000));
    expect(recovery.map(row => row.id)).toEqual(expect.arrayContaining(saved.map(row => row.id)));
    for (const [index, row] of saved.entries()) {
      const observedAt = new Date(Date.now() - (3 - index) * 10_000);
      await recordCourseMonitoringSuccess({
        courseId: row.preferences[0].courseId, alertDate: dates[index], providerObservedAt: observedAt, outcome: "MATCH_FOUND",
      });
      const observation = { searchId: row.id, courseId: row.preferences[0].courseId, sourceId: "same-source",
        observedAt,
        startsAt: new Date(row.date.getTime() + 14 * 3600_000), availableSpots: 4, bookingUrl: "https://example.test/golf" };
      await recordTeeTimeMatch(observation);
      await recordTeeTimeMatch(observation);
    }
    expect((await rows()).map(row => row.matches.length)).toEqual([1, 1, 1]);
    expect((await listTeeSearchesForUser(user.id)).map(row => row.matches.length)).toEqual([1, 1, 1]);
    await recordCourseMonitoringSuccess({
      courseId: first.preferences[0].courseId, alertDate: dates[1], providerObservedAt: new Date(), outcome: "NO_MATCH",
    });
    expect((await listTeeSearchesForUser(user.id)).map(row => row.matches.length)).toEqual([1, 0, 1]);
    const lease = await claimScheduledSearchCheck(first.id, first.scheduleVersion);
    await completeScheduledSearchCheck({ searchId: first.id, scheduleVersion: first.scheduleVersion,
      leaseToken: lease!.token, completeSearch: true, nextCheckAt: null, outcome: "Window ended" });
    const dashboard = groupDashboardNotifications(await listTeeSearchesForUser(user.id));
    expect(dashboard.slotsUsed).toBe(1);
    expect(dashboard.activeGroups.map(group => group.length)).toEqual([2]);
    expect((await getEmailStopSearchSummary(first.id))?.dates).toHaveLength(2);
    expect(await stopOwnedTeeSearchFromEmail(first.id, "booked", "another-owner")).toBeNull();
    expect(await stopTeeSearchFromEmail(first.id, "cancelled")).toMatchObject({ changed: true });
    expect((await rows()).map(row => row.status)).toEqual(["COMPLETED", "CANCELLED", "CANCELLED"]);
    expect((await rows()).slice(1).every(row => row.matches[0].alertStatus === "SUPPRESSED")).toBe(true);
    expect(await stopTeeSearchFromEmail(first.id, "cancelled")).toMatchObject({ changed: false });
  });

  it.each([false, true])("edits, pauses, resumes and removes every date together (simulator %s)", async simulator => {
    const { user, create, rows } = await fixture(simulator);
    const first = await create();
    const saved = await rows();
    await expect(updateTeeSearchForUser("another-owner", first.id, { status: "PAUSED" })).rejects.toThrow();
    await expect(deleteTeeSearchForUser("another-owner", first.id)).rejects.toThrow();
    const lease = await claimScheduledSearchCheck(first.id, first.scheduleVersion);
    await updateTeeSearchForUser(user.id, saved[1].id, { status: "PAUSED" });
    expect((await rows()).every(row => row.status === "PAUSED" && row.checkStatus === "STOPPED")).toBe(true);
    expect(await completeScheduledSearchCheck({ searchId: first.id, scheduleVersion: first.scheduleVersion,
      leaseToken: lease!.token, completeSearch: true, nextCheckAt: null, outcome: "stale" })).toBeNull();
    const next = ["2080-05-29", dates[1], "2080-06-22"];
    const edit = await updateTeeSearchForUser(user.id, first.id, { date: next[0], dates: next, players: 3,
      coursePreferences: first.preferences.map((p, index) => ({ id: p.id, rank: 2 - index })) });
    expect(edit.date.toISOString().slice(0, 10)).toBe(next[0]);
    const updated = await rows();
    expect(updated.map(row => row.date.toISOString().slice(0, 10))).toEqual(next);
    expect(updated[1].id).toBe(saved[1].id);
    expect(updated.every(row => row.status === "PAUSED" && row.players === 3 &&
      row.preferences[0].courseId === first.preferences[1].courseId &&
      row.preferences[0].offeringId === first.preferences[1].offeringId)).toBe(true);
    await updateTeeSearchForUser(user.id, edit.id, { status: "ACTIVE" });
    expect((await rows()).every(row => row.status === "ACTIVE" && row.checkStatus === "QUEUED")).toBe(true);
    await deleteTeeSearchForUser(user.id, saved[1].id);
    expect(await rows()).toHaveLength(0);
  });

  it("converts a single alert, retires passed dates on resume, and can shrink back to one", async () => {
    const { user, input, rows } = await fixture();
    const single = await createTeeSearchForUser(user.id, { ...input, dates: undefined }, "TEST");
    await updateTeeSearchForUser(user.id, single.id, { date: dates[0], dates });
    await updateTeeSearchForUser(user.id, single.id, { status: "PAUSED" });
    await prisma.teeSearch.update({ where: { id: single.id }, data: { date: new Date("2000-01-01") } });
    const next = (await rows())[1];
    await updateTeeSearchForUser(user.id, next.id, { status: "ACTIVE" });
    expect((await rows()).map(row => row.status)).toEqual(["COMPLETED", "ACTIVE", "ACTIVE"]);
    await updateTeeSearchForUser(user.id, next.id, { date: dates[1], dates: [dates[1]] });
    expect((await rows()).map(row => row.id)).toEqual([single.id, next.id]);
    expect(await stopOwnedTeeSearchFromEmail(single.id, "booked", user.clerkUserId)).toMatchObject({ changed: true });
    expect((await rows()).every(row => row.status === "COMPLETED")).toBe(true);
  });

  it("rolls back the entire mutation when a later date has an in-flight delivery", async () => {
    const { user, create, rows } = await fixture();
    const first = await create();
    const last = (await rows())[2];
    await prisma.searchEmailDelivery.create({ data: { teeSearchId: last.id, status: "SENDING",
      kind: "SETUP", alertGeneration: 0, groupKey: "fixture", recipient: user.email, payload: {},
      claimExpiresAt: new Date(Date.now() + 60_000) } });
    await expect(updateTeeSearchForUser(user.id, first.id, { status: "PAUSED" })).rejects.toThrow();
    await expect(stopTeeSearchFromEmail(first.id, "booked")).rejects.toThrow();
    expect((await rows()).every(row => row.status === "ACTIVE" && row.scheduleVersion === 0)).toBe(true);
  });

  it("counts a group once and serializes concurrent saves competing for the last slot", async () => {
    const { user, create, rows, input } = await fixture();
    await create();
    const single = () => createTeeSearchForUser(user.id, { ...input, dates: undefined }, "TEST");
    await Promise.all([single(), single(), single()]);
    const results = await Promise.allSettled([single(), single()]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(await rows()).toHaveLength(7);
  });
});
