// @vitest-environment node
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as browserLauncher from "../course-discovery/public-browser-launch";
import * as nativeBrowser from "../course-discovery/native-public-browser";
import * as calendarBrowser from "../../../scripts/automation/simulator-calendar-browser";
import { calendars, hourStart, validCalendarDays, venueClock } from "./browser-calendar";
import { readAppointments, readHourSheet, readPublicBays, readReviewedBackNineFranchise } from "../../../scripts/automation/simulator-calendar-data";
import { calendarPageMatches, calendarPhaseBudget, calendarRequest, noFutureSheetStarts, readCalendar } from "../../../scripts/automation/simulator-calendar-reader";

const date = "2026-12-19";
describe("signed-out simulator calendar evidence", () => {
  const job = () => ({
    key: "concord", offeringId: "test", dates: [date],
    leaseToken: crypto.randomUUID(), deadline: new Date(Date.now() + 70_000).toISOString(),
  });
  it.runIf(process.platform === "win32")("uses disposable Windows launchers for consecutive reads", async () => {
    const env = { SystemRoot: process.env.SystemRoot!, TEMP: process.env.TEMP!, TMP: process.env.TMP! };
    const paths = new Set<string>();
    for (let attempt = 0; attempt < 2; attempt++) {
      const launcher = await calendarBrowser.prepareCalendarBrowser(env);
      const { executablePath } = launcher.options;
      try {
        expect(executablePath).toMatch(/SimulatorCalendarChrome\.exe$/);
        expect(existsSync(executablePath!)).toBe(true);
        paths.add(executablePath!);
      } finally {
        await launcher.cleanup();
      }
      expect(existsSync(executablePath!)).toBe(false);
    }
    expect(paths.size).toBe(2);
  }, 15_000);
  it("only uses the isolated calendar launcher and cleans it up when Chrome fails", async () => {
    const cleanup = vi.fn(async () => {});
    const options = { executablePath: "isolated-calendar-browser.exe", headless: false };
    const prepare = vi.spyOn(calendarBrowser, "prepareCalendarBrowser").mockResolvedValue({ options, cleanup });
    const launch = vi.spyOn(browserLauncher, "launchPublicReadBrowser").mockRejectedValue(new Error("launch failed"));
    try {
      const result = await readCalendar(job(), new AbortController().signal);
      expect(result).toEqual({ failure: "PAGE" });
      expect(launch).toHaveBeenCalledTimes(1);
      expect(launch.mock.calls[0][0]).toMatchObject({ ...options, args: ["--disable-quic"] });
      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      prepare.mockRestore();
      launch.mockRestore();
    }
  });
  it("never falls back to a visible Chrome window if desktop isolation fails", async () => {
    const prepare = vi.spyOn(calendarBrowser, "prepareCalendarBrowser").mockRejectedValue(new Error("unavailable"));
    const launch = vi.spyOn(browserLauncher, "launchPublicReadBrowser").mockRejectedValue(new Error("unexpected launch"));
    try {
      expect(await readCalendar(job(), new AbortController().signal)).toEqual({ failure: "PAGE" });
      expect(launch).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore();
      launch.mockRestore();
    }
  });
  describe("isolated Chrome startup recovery", () => {
    afterEach(() => vi.restoreAllMocks());
    const timeout = () => Object.assign(new Error("Chrome timed out"), { name: "TimeoutError" });
    function isolatedRead() {
      const controller = new AbortController();
      const start = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(start);
      const events: string[] = [];
      const proxy = {
        server: "http://127.0.0.1:12345", close: vi.fn(async () => {}), allowHostConnections: vi.fn(),
        cancelHostConnections: vi.fn(async () => {}), stats: () => ({ connections: 0, activeSockets: 0, bytes: 0 }),
      };
      const createProxy = vi.spyOn(nativeBrowser, "createNativePublicBrowserProxy").mockResolvedValue(proxy);
      const launcher = (id: number) => ({
        options: { executablePath: `isolated-${id}.exe`, headless: false },
        cleanup: vi.fn(async () => { await Promise.resolve(); events.push(`cleaned ${id}`); }),
      });
      const first = launcher(1), second = launcher(2);
      // Fail closed even on an unexpected third attempt. Never fall through to a real launcher.
      const prepare = vi.spyOn(calendarBrowser, "prepareCalendarBrowser").mockRejectedValue(new Error("extra prepare"));
      const launch = vi.spyOn(browserLauncher, "launchPublicReadBrowser").mockRejectedValue(new Error("extra launch"));
      const goto = vi.fn().mockRejectedValue(timeout());
      const page = { goto, setDefaultTimeout: vi.fn(), on: vi.fn() };
      const context = { newPage: async () => page, addInitScript: vi.fn(), routeWebSocket: vi.fn(), route: vi.fn() };
      const browser = { newContext: async () => context, close: vi.fn(async () => {}) } as unknown as
        Awaited<ReturnType<typeof browserLauncher.launchPublicReadBrowser>>;
      const run = () => readCalendar(job(), controller.signal, stage => events.push(stage));
      return { prepare, launch, first, second, browser, page, goto, controller, createProxy, proxy, events, run,
        elapsed: (ms: number) => clock.mockReturnValue(start + ms) };
    }
    it.each(["shattuck", "anthony"] as const)("allows a delayed exact name at %s without a second visit", async key => {
      const t = isolatedRead();
      const venue = calendars[key];
      t.prepare.mockResolvedValue(t.first);
      t.launch.mockResolvedValue(t.browser);
      t.goto.mockResolvedValue({ status: () => 200 });
      const waitFor = vi.fn(async ({ timeout = 5000 } = {}) => {
        if (timeout < 6100) throw new Error("Name still loading");
        t.elapsed(7100);
      });
      const getByText = vi.fn(() => ({ first: () => ({ waitFor }) }));
      const innerText = vi.fn().mockResolvedValue(venue.address);
      Object.assign(t.page, { url: () => venue.root, getByText, locator: () => ({ innerText }) });
      const run = () => readCalendar({ ...job(), key }, t.controller.signal, phase => {
        t.events.push(phase);
        if (phase === "CALENDAR") throw new Error("Stop before the sheet");
      });
      expect(await run()).toEqual({ failure: "CALENDAR" });
      expect(t.events).toContain("CALENDAR");
      expect(getByText).toHaveBeenCalledExactlyOnceWith(venue.name, { exact: true });
      expect(waitFor).toHaveBeenCalledExactlyOnceWith({ timeout: 12000 });
      expect(t.goto).toHaveBeenCalledOnce();
      expect(t.first.cleanup).toHaveBeenCalledOnce();
      innerText.mockResolvedValue("Wrong address");
      expect(await run()).toEqual({ failure: "IDENTITY" });
      expect(t.goto).toHaveBeenCalledTimes(2);
      expect(t.first.cleanup).toHaveBeenCalledTimes(2);
    });
    it.each([25_000, 27_000])("recreates Chrome before navigation after %i ms without resetting the lease", async elapsed => {
      const t = isolatedRead();
      t.prepare.mockResolvedValueOnce(t.first).mockImplementationOnce(async () => {
        t.events.push("prepare 2");
        return t.second;
      });
      t.launch.mockImplementationOnce(async () => { t.elapsed(elapsed); throw timeout(); }).mockResolvedValueOnce(t.browser);
      expect(await t.run()).toEqual({ failure: "PAGE" });
      expect(t.events).toEqual(["LAUNCH", "cleaned 1", "RELAUNCH", "prepare 2", "NAVIGATION", "cleaned 2"]);
      expect(t.createProxy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requireHostAdmission: true }));
      expect(t.proxy.close).toHaveBeenCalledOnce();
      expect(t.launch).toHaveBeenCalledTimes(2);
      const [first, second] = t.launch.mock.calls.map(([options]) => options);
      expect(first).toMatchObject({ ...t.first.options, timeout: 25_000, args: ["--disable-quic"],
        proxy: { server: t.proxy.server, bypass: "<-loopback>" } });
      // 70s job minus 3s for submission, elapsed startup, and 35s for remaining work.
      expect(second).toEqual({ ...first, ...t.second.options, timeout: 67_000 - elapsed - 35_000 });
      expect(t.goto).toHaveBeenCalledOnce();
      expect(t.first.cleanup).toHaveBeenCalledOnce();
      expect(t.second.cleanup).toHaveBeenCalledOnce();
    });
    it("stops after the second launch timeout and disposes both isolated launchers", async () => {
      const t = isolatedRead();
      t.prepare.mockResolvedValueOnce(t.first).mockResolvedValueOnce(t.second);
      t.launch.mockRejectedValue(timeout());
      expect(await t.run()).toEqual({ failure: "PAGE" });
      expect(t.events).toEqual(["LAUNCH", "cleaned 1", "RELAUNCH", "cleaned 2"]);
      expect(t.prepare).toHaveBeenCalledTimes(2);
      expect(t.launch).toHaveBeenCalledTimes(2);
      expect(t.first.cleanup).toHaveBeenCalledOnce();
      expect(t.second.cleanup).toHaveBeenCalledOnce();
    });
    it.each(["cleanup", "second preparation"])("checks the remaining lease again after %s", async stage => {
      const t = isolatedRead();
      t.launch.mockImplementationOnce(async () => { t.elapsed(25_000); throw timeout(); });
      if (stage === "cleanup") t.first.cleanup.mockImplementationOnce(async () => { t.elapsed(27_001); });
      t.prepare.mockResolvedValueOnce(t.first).mockImplementationOnce(async () => {
        t.elapsed(27_001);
        return t.second;
      });
      expect(await t.run()).toEqual({ failure: "TIMEOUT" });
      expect(t.prepare).toHaveBeenCalledTimes(stage === "cleanup" ? 1 : 2);
      expect(t.launch).toHaveBeenCalledOnce();
      expect(t.first.cleanup).toHaveBeenCalledOnce();
      expect(t.second.cleanup).toHaveBeenCalledTimes(stage === "cleanup" ? 0 : 1);
    });
    it.each(["aborted", "39,999 ms left", "preparation", "navigation", "non-Error", "other error"])(
      "does not relaunch for %s", async reason => {
        const t = isolatedRead();
        if (reason === "preparation") t.prepare.mockRejectedValueOnce(timeout());
        else t.prepare.mockResolvedValueOnce(t.first);
        if (reason === "navigation") t.launch.mockResolvedValueOnce(t.browser);
        else t.launch.mockImplementationOnce(async () => {
          if (reason === "aborted") t.controller.abort();
          if (reason === "39,999 ms left") t.elapsed(27_001);
          if (reason === "non-Error") throw { name: "TimeoutError" };
          if (reason === "other error") throw new Error("TimeoutError");
          throw timeout();
        });
        expect(await t.run()).toEqual({ failure: reason === "aborted" ? "TIMEOUT" : "PAGE" });
        expect(t.events).not.toContain("RELAUNCH");
        expect(t.prepare).toHaveBeenCalledOnce();
        expect(t.launch).toHaveBeenCalledTimes(reason === "preparation" ? 0 : 1);
        expect(t.first.cleanup).toHaveBeenCalledTimes(reason === "preparation" ? 0 : 1);
        expect(t.goto).toHaveBeenCalledTimes(reason === "navigation" ? 1 : 0);
      },
    );
  });
  it("uses spare time for slow startup and navigation within one existing lease", () => {
    expect(calendarPhaseBudget("launch", 70000)).toBe(25000);
    expect(calendarPhaseBudget("navigation", 65000)).toBe(35000);
    expect(calendarPhaseBudget("navigation", 45000)).toBe(25000);
    expect(calendarPhaseBudget("navigation", 2000)).toBe(2000);
    expect(calendarPhaseBudget("identity", 65000)).toBe(12000);
    expect(calendarPhaseBudget("identity", 23500)).toBe(8500);
    expect(calendarPhaseBudget("identity", 20000)).toBe(5000);
    expect(calendarPhaseBudget("identity", 2900)).toBe(2900);
    expect(() => calendarPhaseBudget("identity", 900)).toThrow();
    for (const left of [0, -100, Number.NaN, 999]) expect(() => calendarPhaseBudget("launch", left)).toThrow();
  });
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
    expect(() => read({ bays: bays.map(b => ({ ...b, franchises_id: 555 })) })).toThrow();
  });
  it("advances through each displayed date at Concord and the five-day range at Berlin", () => {
    const nextRangeOffsets = (key: "berlin" | "concord") => {
      const step = calendars[key].backNine.rangeDays;
      return Array.from({ length: Math.ceil(7 / step) - 1 }, (_, i) => (i + 1) * step);
    };
    expect(nextRangeOffsets("concord")).toEqual([1, 2, 3, 4, 5, 6]);
    expect(nextRangeOffsets("berlin")).toEqual([5]);
  });
  it("admits only Berlin's exact reviewed public request and keeps Concord's franchise binding", () => {
    const root = calendars.berlin.root, url = root + "fetch_availability";
    const query = { franchise_id: 555, booking_type: "booking", date };
    expect(calendarRequest("berlin", url, "POST", "fetch", query)).toEqual({ kind: "bays", date, resource: "public", franchiseId: 555 });
    for (const franchise_id of [null, {}, [], 0, -1, "0", "555x", 1.2, 1_000_000_001])
      expect(calendarRequest("berlin", url, "POST", "fetch", { ...query, franchise_id })).toBeNull();
    expect(calendarRequest("concord", calendars.concord.root + "fetch_availability", "POST", "fetch", query)).toBeNull();
    for (const bad of [url.replace("berlin-ct", "concord-nh"), url + "?date=" + date, root, url.replace("https:", "http:")])
      expect(calendarRequest("berlin", bad, "POST", "fetch", query)).toBeNull();
    expect(calendarRequest("berlin", url, "POST", "fetch", { ...query, slot: "1253" })).toBeNull();
  });
  it("requires both Berlin public bays on one request-bound franchise and excludes member hours and held intervals", () => {
    const bays = calendars.berlin.resources.map((id, i) => ({ id: Number(id), title: "Bay " + (i + 1), franchises_id: 555,
      is_private: 0, memberships: null, is_live: 1, is_active: 1 }));
    const interval = (time: string, end: string, resourceId = "1253") => ({ resourceId, start: `${date}T${time}:00-05:00`, end: `${date}T${end}:00-05:00` });
    const payload = (changes = {}) => ({ error: false, data: { booking_type: "booking", limit_state: { reached: false },
      policy: { earliestAllowedIso: `${date}T00:00:00-05:00` }, bays, booked: [], available: [interval("08:00", "09:00")], ...changes } });
    const read = (changes = {}, request = 555) => readPublicBays(date, payload(changes), "berlin", request).starts;
    expect(readReviewedBackNineFranchise("berlin", payload(), 555)).toBe(555);
    expect(() => readReviewedBackNineFranchise("berlin", payload())).toThrow();
    expect(() => read({}, 556)).toThrow();
    expect(read()).toEqual([{ resource: "1253", time: "08:00" }]);
    expect(read({ available: [interval("07:30", "08:30"), interval("20:00", "21:00", "1254"), interval("20:30", "21:30"), interval("21:00", "22:00")] }))
      .toEqual([{ resource: "1254", time: "20:00" }]);
    expect(read({ available: [interval("08:00", "08:30")] })).toEqual([]);
    expect(() => read({ booked: [interval("08:30", "09:00")] })).toThrow();
    expect(() => read({ bays: [bays[0]] })).toThrow();
    expect(() => read({ bays: [bays[0], bays[0]] })).toThrow();
    expect(() => read({ bays: [...bays, { ...bays[0], id: 9999 }] })).toThrow();
    expect(() => read({ bays: bays.map((b, i) => ({ ...b, franchises_id: i ? 556 : 555 })) })).toThrow();
    expect(() => read({ bays: bays.map(b => ({ ...b, is_private: 1 })) })).toThrow();
    expect(() => read({ bays: bays.map(b => ({ ...b, memberships: [1] })) })).toThrow();
    expect(validCalendarDays("berlin", [date], [{ date, starts: [{ resource: "1119", time: "08:00" }] }])).toBe(false);
    expect(validCalendarDays("berlin", [date], [{ date, starts: [{ resource: "1253", time: "08:00" }] }])).toBe(true);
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
