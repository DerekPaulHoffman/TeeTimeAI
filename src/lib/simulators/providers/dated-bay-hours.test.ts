import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSimulatorAvailability, type SimulatorAvailabilityInput } from "./index";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const meta = { companyId: id(1), facilityId: id(2), employmentId: id(3), locationId: id(4), weekday: id(5), weekend: id(6) };

function input(room: boolean, date = "2026-12-19"): SimulatorAvailabilityInput {
  return { offering: { id: "sim", courseId: "course", active: true, publicAccessStatus: "PUBLIC",
    providerFamilyKey: room ? "LIGHTSPEED_ROOM" : "BUP_DIRECT",
    providerMetadata: room ? meta : { hours: 1 },
    bookingUrl: room ? "https://booking.lightspeed.app/" + id(1) : "https://beunderparllc.com/book-a-bay/",
    supportedDurationsMinutes: [60], maxPartySize: null },
  date, partySize: 1, durationMinutes: 60, timeZone: "America/New_York" };
}

function service(weekday: boolean) {
  const serviceId = weekday ? meta.weekday : meta.weekend;
  return { id: serviceId, companyId: id(1), name: weekday ? "Trackman Simulator Room (Mon-Thurs)" : "Trackman Simulator Room (Fri-Sun)",
    acceptsOnlineBooking: true, bookable: true, employmentIds: [id(3)], locationIds: [id(4)], availableDurations: [60],
    bookingWindowMaxInDays: 14, maxCustomers: 1, variations: [{ id: id(weekday ? 7 : 8), companyId: id(1),
      parentId: serviceId, acceptsOnlineBooking: true, duration: 60, employmentId: null, locationId: null }] };
}

function calendar(weekday: boolean, overrides = {}, stale = false) {
  return vi.fn(async (resource: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(resource));
    expect(url.origin).toBe("https://booking.lightspeed.app");
    expect(init).toMatchObject({ method: "GET", redirect: "manual", credentials: "omit" });
    const dated = url.pathname.endsWith("/time");
    const props = dated ? { companyId: id(1), duration: "60", hasSession: false, variationId: id(weekday ? 7 : 8),
      service: service(weekday), timeZone: "America/New_York",
      slots: [{ time: url.searchParams.get("date") + "T14:00:00Z", locationIds: [id(4)], employmentIds: [id(3)] }],
      ...overrides } : { companyId: id(1), facilityId: id(2), services: [service(false), service(true)] };
    if (dated && stale) url.searchParams.set("date", "2026-12-18");
    const stream = "0:" + JSON.stringify({ c: (url.pathname + url.search).split("/") }) +
      "\na:" + JSON.stringify(props) + "\n";
    return new Response("<script>self.__next_f.push(" + JSON.stringify([1, stream]) + ")</script>",
      { headers: { "Content-Type": "text/html" } });
  });
}

const starts = { ready: true, checked: "2026-12-18T14:00:00Z", status: { gc: "live", sq1: "live" },
  gc: ["2026-12-19T14:00:00+00:00"], sq1: ["2026-12-20T01:00:00+00:00"] };

describe("published simulator hours", () => {
  beforeEach(() => { vi.useFakeTimers().setSystemTime(new Date(starts.checked)); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("allows the single public bay read to finish after eight seconds without sending another request", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    const fetch = vi.fn(async (_url: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      await new Promise(resolve => setTimeout(resolve, 10_000));
      init?.signal?.throwIfAborted();
      return Response.json(starts);
    });
    const check = expect(fetchSimulatorAvailability(input(false), fetch)).resolves.toMatchObject({ complete: true });
    await Promise.all([check, vi.advanceTimersByTimeAsync(10_000)]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(AbortSignal.timeout).toHaveBeenCalledWith(15_000);
  });

  it("respects a calendar cooldown without retrying the public request", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 429, headers: { "retry-after": "300" } }));
    await expect(fetchSimulatorAvailability(input(false), fetch)).rejects.toMatchObject({ httpStatus: 429, retryAfter: "300" });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("reads only the public hour view and keeps the two bays separate across UTC midnight", async () => {
    const fetch = vi.fn(async () => Response.json(starts));
    const result = await fetchSimulatorAvailability(input(false), fetch);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("https://beunderparllc.com/wp-json/bup-direct/v1/times?day=2026-12-19&hours=1",
      expect.objectContaining({ method: "GET", redirect: "manual", credentials: "omit" }));
    expect(result.slots.map(s => [s.resourceId, +s.endsAt - +s.startsAt])).toEqual([["gc", 3600000], ["sq1", 3600000]]);
  });
  it.each([{ ready: false }, { checked: "2026-12-18T13:57:00Z" }, { status: { gc: "live", sq1: "offline" } },
    { gc: ["2026-12-19T01:00:00Z"] }, { gc: [], sq1: [] }, { gc: [...starts.gc, ...starts.gc] }])(
    "rejects partial, stale, ambiguous or wrong-day calendars %j", async change => {
      await expect(fetchSimulatorAvailability(input(false), async () => Response.json({ ...starts, ...change }))).rejects.toThrow();
    });

  it("omits a start that has already arrived", async () => {
    const result = await fetchSimulatorAvailability(input(true, "2026-12-18"), calendar(false));
    expect(result.slots).toEqual([]);
  });

  it.each([["2026-12-25", false], ["2026-12-19", false], ["2026-12-20", false], ["2026-12-21", true]] as const)(
    "uses the correct public room product on %s", async (date, weekday) => {
      const fetch = calendar(weekday);
      const req = input(true, date);
      const result = await fetchSimulatorAvailability(req, fetch);
      expect(fetch).toHaveBeenCalledTimes(2);
      const query = new URL(String(fetch.mock.calls[1][0])).searchParams;
      expect(Object.fromEntries(query)).toEqual({ date, duration: "60", serviceId: weekday ? id(5) : id(6),
        variationId: weekday ? id(7) : id(8), facilityId: id(2), locationId: id(4) });
      expect(result.slots).toMatchObject([{ resourceId: id(4), bookingUrl: req.offering.bookingUrl, endsAt: new Date(date + "T15:00:00Z") }]);
    });

  it.each([{ hasSession: true }, { service: service(true) }, { variationId: id(7) }, { slots: [] },
    { slots: [{ time: "2026-12-19T14:00:00Z", locationIds: [id(11)], employmentIds: [id(3)] }] },
    { slots: [{ time: "2026-12-20T14:00:00Z", locationIds: [id(4)], employmentIds: [id(3)] }] }])(
    "rejects unverified room results %j", async change => {
      await expect(fetchSimulatorAvailability(input(true), calendar(false, change))).rejects.toThrow();
    });
  it("rejects a stale page even if a returned time is on the requested day", async () => {
    await expect(fetchSimulatorAvailability(input(true), calendar(false, {}, true))).rejects.toThrow();
  });
  it.each([false, true])("does not follow another venue, invalid duration or out-of-window request (%s)", async room => {
    const fetch = vi.fn();
    const req = input(room);
    await expect(fetchSimulatorAvailability({ ...req, durationMinutes: 30 }, fetch)).rejects.toThrow();
    await expect(fetchSimulatorAvailability({ ...req, date: "2027-02-01" }, fetch)).rejects.toThrow();
    req.offering.bookingUrl = "https://another.example/book-a-bay/";
    await expect(fetchSimulatorAvailability(req, fetch)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
