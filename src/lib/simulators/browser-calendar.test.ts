// @vitest-environment node
import { describe, expect, it } from "vitest";
import { calendars, hourStart, validCalendarDays, venueClock } from "./browser-calendar";
import { readAppointments, readHourSheet, readPublicBays } from "../../../scripts/automation/simulator-calendar-data";
import { calendarPageMatches, calendarRequest, noFutureSheetStarts } from "../../../scripts/automation/simulator-calendar-reader";

const date = "2026-12-19";
describe("signed-out simulator calendar evidence", () => {
  it("accepts Snap's default-hour dated URL while rejecting changed intent or unknown query values", () => {
    for (const key of ["anthony", "shattuck"] as const) {
      const root = calendars[key].root, dated = `${root}?date=${date}&players=1`;
      expect(calendarPageMatches(key, dated, date)).toBe(true);
      expect(calendarPageMatches(key, dated + "&session=60", date)).toBe(true);
      for (const url of [root, `${root}?date=${date}`, dated + "&session=30", dated + "&session=", dated + "&unknown=1",
        dated + "&players=1", dated + "#x", dated.replace("players=1", "players=2"), dated.replace(date, "2026-12-20")])
        expect(calendarPageMatches(key, url, date), url).toBe(false);
    }
  });
  it("requires every Snap resource sheet and no future public starts to corroborate a disabled empty day", () => {
    const now = new Date("2026-12-19T17:00:00Z");
    const sheets = new Map([[date + "/1703", new Set(["10:00", "12:00"])], [date + "/1704", new Set<string>()]]);
    expect(noFutureSheetStarts("anthony", date, sheets, now)).toBe(true);
    sheets.get(date + "/1704")!.add("12:01");
    expect(noFutureSheetStarts("anthony", date, sheets, now)).toBe(false);
    sheets.delete(date + "/1704");
    expect(noFutureSheetStarts("anthony", date, sheets, now)).toBe(false);
    expect(noFutureSheetStarts("shattuck", date, sheets, now)).toBe(false);
    sheets.set(date + "/1737", new Set());
    expect(noFutureSheetStarts("shattuck", date, sheets, now)).toBe(true);
  });
  it("only admits exact reviewed read calls and distinguishes a day from a preview", () => {
    const url = calendars.concord.root + "fetch_availability";
    const query = { franchise_id: 462, booking_type: "booking", date };
    expect(calendarRequest("concord", url, "POST", "xhr", query)).toMatchObject({ kind: "bays", date });
    expect(calendarRequest("concord", url, "POST", "xhr", { ...query, slot: 1 })).toBeNull();
    expect(calendarRequest("concord", calendars.concord.root, "POST", "xhr", query)).toBeNull();
    expect(calendarRequest("concord", url.replace("concord-nh", "other"), "POST", "xhr", query)).toBeNull();
    const wix = new URL("/_api/service-availability/v2/time-slots", calendars.mullys.root).href;
    const service = {
      serviceId: calendars.mullys.service,
      timeZone: venueClock,
      fromLocalDate: date + "T00:00:00",
      toLocalDate: date + "T23:59:59",
    };
    expect(calendarRequest("mullys", wix, "POST", "fetch", service)).toMatchObject({ kind: "appointments", date });
    expect(calendarRequest("mullys", wix, "POST", "fetch", { ...service, timeSlotsPerDay: 1 })).toEqual({
      kind: "asset",
    });
  });
  it("uses only the full one hour service, with current capacity and no policy violations", () => {
    const slot = {
      serviceId: calendars.mullys.service,
      bookable: true,
      remainingCapacity: 1,
      localStartDate: date + "T09:00:00",
      localEndDate: date + "T10:00:00",
      bookingPolicyViolations: { tooEarlyToBook: false, tooLateToBook: false, bookOnlineDisabled: false },
    };
    const read = (changes = {}, hasNext = false) =>
      readAppointments(date, {
        timeZone: venueClock,
        cursorPagingMetadata: { hasNext },
        timeSlots: [{ ...slot, ...changes }],
      }).starts;
    expect(read()).toEqual([{ resource: "ANY", time: "09:00" }]);
    expect(read({ bookable: false })).toEqual([]);
    expect(() => read({ remainingCapacity: 0 })).toThrow();
    expect(() => read({ serviceId: "lesson" })).toThrow();
    expect(() => read({}, true)).toThrow();
  });
  it("requires one continuous public bay and rejects overlapping reservations and member bays", () => {
    const bays = calendars.concord.resources.map((id, i) => ({
      id: Number(id),
      title: "Bay " + (i + 2),
      franchises_id: 462,
      is_private: 0,
      memberships: null,
      is_live: 1,
      is_active: 1,
    }));
    const block = { resourceId: "1119", start: date + "T08:00:00-05:00", end: date + "T09:00:00-05:00" };
    const read = (changes = {}) =>
      readPublicBays(date, {
        error: false,
        data: {
          bays,
          booking_type: "booking",
          policy: { earliestAllowedIso: block.start },
          limit_state: { reached: false },
          available: [block],
          booked: [],
          ...changes,
        },
      }).starts;
    expect(read()).toEqual([{ resource: "1119", time: "08:00" }]);
    expect(read({ available: [{ ...block, end: date + "T08:30:00-05:00" }] })).toEqual([]);
    const outside = { ...bays[0], id: 1118, title: "Bay 1" };
    expect(read({ bays: [outside, ...bays], available: [{ ...block, resourceId: "1118" }, block] }))
      .toEqual([{ resource: "1119", time: "08:00" }]);
    expect(() => read({ bays: [outside, ...bays.slice(1)] })).toThrow();
    expect(() => read({ bays: [{ ...outside, id: 9999 }, ...bays] })).toThrow();
    expect(() => read({ bays: [bays[0], ...bays] })).toThrow();
    expect(() => read({ bays: [outside, ...bays], available: [{ ...block, resourceId: "9999" }] })).toThrow();
    expect(() => read({ booked: [block] })).toThrow();
    expect(() => read({ bays: bays.map((b) => ({ ...b, memberships: [1] })) })).toThrow();
  });
  it("checks the dated sheet, resource IDs, duplicates and daylight transitions", () => {
    const row = (isHeld: boolean) => ({
      teeTime: date + "T12:00:00",
      sessionLength: 60,
      reservationIntervalMinutes: 60,
      teeOffSections: [{ isHeld }],
    });
    const sheet = { success: true, teeTimes: { teeTimes: [row(false)] } };
    expect([...readHourSheet(date, sheet)]).toEqual(["12:00"]);
    expect(() => readHourSheet("2026-12-18", sheet)).toThrow();
    expect(readHourSheet(date, { ...sheet, teeTimes: { teeTimes: [row(true)] } }).size).toBe(0);
    const start = { time: "12:00", resource: "1737" };
    expect(validCalendarDays("anthony", [date], [{ date, starts: [start] }])).toBe(false);
    expect(validCalendarDays("shattuck", [date], [{ date, starts: [start, start] }])).toBe(false);
    expect(() => hourStart("2027-03-14", "02:30")).toThrow();
    expect(() => hourStart("2027-11-07", "01:30")).toThrow();
  });
});
