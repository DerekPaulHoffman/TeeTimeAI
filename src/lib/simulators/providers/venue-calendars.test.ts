// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSimulatorAvailability, type SimulatorAvailabilityInput } from "./index";

const date = "2030-01-05"; // Saturday
const tenant = "aef1401d-7580-458d-8912-cfb22e463355", room = "c7b0dfcf-ff74-446e-9a3e-46f2e8002fa5";
const resource = "e5c4972a-a49f-4444-833c-f83151fa2b78", other = "e5c4972a-a49f-4444-833c-f83151fa2b79";
const tz = "America/New_York";
function input(providerFamilyKey: string, bookingUrl: string, providerMetadata: unknown, maxPartySize: number | null = 6): SimulatorAvailabilityInput {
  return { date, partySize: 2, durationMinutes: 60, timeZone: tz, offering: { bookingUrl, providerFamilyKey, maxPartySize, providerMetadata,
    supportedDurationsMinutes: [60], id: "sim", courseId: "course", publicAccessStatus: "PUBLIC" } };
}
function fixture(...rows: unknown[]) {
  return vi.fn<typeof fetch>(async (_url, init) => {
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("manual");
    const row = rows.shift();
    return typeof row === "string" ? new Response(row, { headers: { "content-type": "text/html" } }) : Response.json(row);
  });
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2030-01-03T19:00Z"); });
afterEach(() => vi.useRealTimers());

describe("public simulator calendars", () => {
  const five = input("FIVE_IRON", "https://app.5iron.golf/book/simulators", { locationId: tenant, name: "Town" });
  const venue = { id: tenant, name: "Town", timezone: tz, bookingEnabled: true, experiences: ["Golf"] };
  const open = { time: date + "T16:00:00Z", availabilities: [{ resourceId: 8, durations: [{ duration: 60, cost: 35 }] },
    { resourceId: 9, durations: [{ duration: 30, cost: 25 }] }, { resourceId: 10, durations: [{ duration: 60, cost: 35 }] }] };
  it("asks for the entire local day and exact group, excluding short sessions", async () => {
    const fetch = fixture([venue], [open]);
    const r = await fetchSimulatorAvailability(five, fetch);
    expect(r.slots.map(s => s.resourceId)).toEqual(["ANY"]);
    const url = new URL(String(fetch.mock.calls[1][0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ locationId: tenant, partySize: "2",
      startDateTime: date + "T00:00:00", endDateTime: date + "T23:59:59" });
  });
  it("rejects a moved venue, wrong day, duplicate times or unrelated link", async () => {
    await expect(fetchSimulatorAvailability(five, fixture([{ ...venue, name: "Another" }]))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    for (const rows of [[{ ...open, time: date + "T01:00:00Z" }], [open,open]])
      await expect(fetchSimulatorAvailability(five, fixture([venue], rows))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    const fetch = fixture();
    await expect(fetchSimulatorAvailability({ ...five, offering: { ...five.offering, bookingUrl: "https://example.com/" } }, fetch))
      .rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps only Manchester's public whole-hour slots and never reads the member list", async () => {
    const club = input("CLUB_SIM_POOL", "https://reg.mancc.com/simulator.html?t=2", null, null);
    const settings = { Bay1: "Simulator 1", Bay2: "Simulator 2", BookingFullHoursOnly: "True", BookingOnTheHourOnly: "true",
      DefaultTimeBlockMinutes: "60", DaysPublicBookAhead: "7" };
    const fetch = fixture(settings, ["10:00","10:30","11:00"].map((s,i) => ({ date: date+"T"+s+":00", minutes: i===2?120:60 })));
    const result = await fetchSimulatorAvailability(club, fetch);
    expect(result.slots.map(s => s.startsAt.toISOString())).toEqual([date + "T15:00:00.000Z"]);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/sim/settings","/sim/slots"]);
    await expect(fetchSimulatorAvailability({ ...club, date: "2030-01-11" }, fetch)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(fetchSimulatorAvailability(club, fixture({ ...settings, Bay3: "Simulator 3" }))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });

  it("keeps TeeItUp simulator rates scoped to a verified bay, party and date", async () => {
    const courseId = "a".repeat(24);
    const request = input("TEEITUP_SIMULATOR", "https://indoor.book.teeitup.com/",
      { alias: "indoor", facilityId: 14, courseId, name: "Sim", bayIds: [1,2] });
    const directory = [{ courseId, id: 14, name: "Sim", isSimulator: true, timeZone: tz }];
    const rate = { name: "Simulator - 1 hr", duration: 60, isSimulator: true, allowedPlayers: [1,2], trade: false,
      golfnow: { GolfFacilityId: 14, GolfCourseId: 1 } };
    const day = { courseId, dayInfo: { sunrise: date+"T12:00:00Z" }, totalAvailableTeetimes: 1, teetimes: [
      { courseId, teetime: date+"T15:00:00Z", bookedPlayers: 0, minPlayers: 1, maxPlayers: 6, rates: [rate] }] };
    expect((await fetchSimulatorAvailability(request, fixture(directory,[day]))).slots).toHaveLength(1);
    expect((await fetchSimulatorAvailability({ ...request, partySize: 3 }, fixture(directory,[day]))).slots).toHaveLength(0);
    rate.isSimulator = false;
    await expect(fetchSimulatorAvailability(request, fixture(directory,[day]))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });

  it("keeps concurrent half-hour rentals separate and refuses a changed bay, duration or product", async () => {
    const courseId = "b".repeat(24);
    const request = input("TEEITUP_SIMULATOR", "https://rental.book.teeitup.com/",
      { alias: "rental", facilityId: 21, courseId, name: "Indoor", halfHourBayIdsByNumber: [40, 51] });
    request.offering.supportedDurationsMinutes = [30];
    const never = fixture();
    await expect(fetchSimulatorAvailability(request, never)).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
    expect(never).not.toHaveBeenCalled();
    request.durationMinutes = 30;
    const directory = [{ courseId, id: 21, name: "Indoor", isSimulator: true, timeZone: tz }];
    const rates = [40, 51].map((bay, index) => ({ name: `Simulator ${index + 1} - 30 mins`, duration: 30,
      isSimulator: true, allowedPlayers: [1, 2, 3, 4, 5, 6], trade: false, golfnow: { GolfFacilityId: 21, GolfCourseId: bay } }));
    const check = (change = {}) => fetchSimulatorAvailability(request, fixture(directory, [{
      courseId, dayInfo: { sunrise: date+"T12:00:00Z" }, totalAvailableTeetimes: 1,
      teetimes: [{ courseId, teetime: date+"T15:00:00Z", bookedPlayers: 0, minPlayers: 1, maxPlayers: 6,
        rates: [{ ...rates[1], ...change }, rates[0]] }]
    }]));
    const { slots } = await check();
    expect(slots.map(s => s.resourceId).sort()).toEqual(["40", "51"]);
    expect(slots.every(s => s.productId === "S30M" && +s.endsAt - +s.startsAt === 30 * 60_000)).toBe(true);
    for (const change of [{ duration: 60 }, { name: rates[0].name }, { name: "Lesson - 30 mins" },
      { isSimulator: false }, { trade: true }, { golfnow: { GolfCourseId: 51, GolfFacilityId: 22 } }]) {
      await expect(check(change)).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    }
  });

  it("checks all TenFore bays and the matching weekend fee, including the provider's reserve-disabled public grid", async () => {
    const resources = [{ id: 3, title: "Bay 1 - Red" }, { id: 4, title: "Bay 2 - Blue" }];
    const request = input("TENFORE_BAYS", "https://fox.tenfore.golf/club/activities/simulator-bays",
      { vanity: "club", golfCourseId: 12, activityTypeId: 5, courseName: "Club", resources, bookingWindowDaysAhead: 7,
        schedules: [{ id: 7, title: "Simulator Weekend", feeId: 4, fee: "Weekend Simulator Rate", weekdays: [6,0] }] });
    const status = { successful: true, errorCode: null };
    const header = [{ golfCourseID: 12, name: "Club", vanityName: "club", timeZoneName: tz, statusID: 100 },
      { status, activityTypes: [{ activityTypeId: 5, title: "Simulator Bays", membersOnly: false, disableCart: false, disableReserve: true, shareSlots: false }] },
      { status, resources: resources.map(r => ({ title: r.title, activityResourceId: r.id, maxCapacity: 6 })) }];
    const bays = resources.map(r => ({ activityResourceId: r.id, scheduleId: 7, scheduleTitle: "Simulator Weekend",
      availableSlots: [{ startTime: date + "T10:00:00-05:00", endTime: date + "T11:00:00-05:00", remainingCapacity: r.id === 4 ? 1 : 6,
        fee: { activityFeeId: 4, title: "Weekend Simulator Rate", minutes: 60 } }] }));
    const read = () => fetchSimulatorAvailability(request, fixture(...header,{ status, resourceAvailability: bays }));
    expect((await read()).slots.map(s => s.resourceId)).toEqual(["3"]);
    bays[0].availableSlots[0].fee.activityFeeId = 77;
    await expect(read()).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    bays.shift();
    await expect(read()).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });

  it("only bridges two public rate periods if the same room is free", async () => {
    const bookingUrl = "https://passfactory.com/ftbb/abc123/?o=m&bn=GolfClub";
    const request = input("PASSFACTORY", bookingUrl, { bookingUrl, name: "Golf Club", hall: "xyz123", facility: "abc123",
      facilityId: tenant, hallId: room, products: [{ id: resource, name: "Golf Simulator (Apogee)" }] }, 5);
    const rule = { settings_for: "public", settings_items: [], member_group_ids: null, pass_package_plan_ids: null, league_plan_ids: null,
      is_camp: false, availability_ticket_type: "GENERAL_TABLE", week_days: [6], multi_booking_enabled: true,
      minutes_per_booking: null, min_people_count: null, max_people_count: null };
    const period = { table_id: room, table_type_id: resource, table_type_name: "Golf Simulator (Apogee)", table_min_book_count: 1,
      table_max_book_count: 5, slot_duration: 60, max_duration: 240, availability_type: 1, start_date: date, end_date: date,
      max_end_date: date, start_time: "16:30:00", end_time: "17:00:00", max_end_time: "18:00:00" };
    const next = { ...period, start_time: "17:00:00", end_time: "18:00:00" };
    const hall = { id: room, name: "Golf Club", code: "xyz123", general_type_name: "Rooms", rule_times: [
      { ...rule, id: tenant, availabilities: [period] }, { ...rule, id: resource, availabilities: [next] }] };
    const ok = (payload: unknown) => ({ code: 200, message: "Success", payload });
    const check = () => fetchSimulatorAvailability(request, fixture(ok({ id: tenant, name: "Golf Club", code: "abc123",
      slot_step: 30, duration_step: 60, min_people_count: 1, max_people_count: 5, time_zone: tz, halls: [hall] }),ok(hall)));
    expect((await check()).slots).toHaveLength(2);
    period.start_time = period.end_time;
    expect((await check()).slots.map(s => s.startsAt)).toEqual([new Date(date + "T22:00:00Z")]);
    next.table_id = other;
    await expect(check()).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    period.start_time = "16:30:00";
    next.table_id = other;
    expect((await check()).slots).toHaveLength(1);
    hall.rule_times[0].settings_for = "members";
    await expect(check()).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });

  it("checks the published weekend grid without loading reservations, combining only consecutive open halves", async () => {
    const request = input("BIRRDI_SINGLE_BAY", "https://app.birrdi.com/u/reserve?team_booking_link_id=studio",
      { link: "studio", team: "Company", projectId: tenant, name: "Studio" }, 4);
    const day = { team: { name: "Company" }, project: { id: tenant, timezone: tz, name: "Studio", num_bays: 1,
      min_bay_minutes: 60, max_bay_minutes: 300, time_length_minute_increment: 30 }, unavailable_project_ids: [],
      items: [{ name: "Public Weekend Rate", item_type: "PRICE", project_id: tenant, day_type: "SATURDAY", is_active: true,
        is_secret: false, is_archived: false, is_lesson: false, is_staff_only: false, league_ids: [], plan_ids: [],
        punch_card_ids: [], min_minutes_in_advance: 0, start_time: "0000-01-01T00:00:00Z", end_time: "0000-01-01T23:59:00Z" }],
      custom_events: [{ name: "Saturday Hours", project_id: tenant, specific_days: ["saturday"], visibility: "DISABLED",
        start_time: "0000-01-01T12:00:00Z", end_time: "0000-01-01T13:59:00Z", bays: [], is_archived: false,
        start_date: "2029-01-01T00:00:00Z", end_date: "2031-12-31T00:00:00Z" }],
      times: ["17:00","17:30","18:00","18:30"].map((t,i) => ({ day_type: "SATURDAY", project_id: tenant,
        start_date: date+"T"+t+":00Z", num_spots_left: i===2?0:1, total_spots: 1 })) };
    const multi = { ...request, partySize: 1, offering: { ...request.offering, active: true, publicAccessStatus: "PUBLIC",
      providerFamilyKey: "BIRRDI_PUBLIC_GRID", providerMetadata: { ...request.offering.providerMetadata as object, bays: 3 } } };
    const grid = { ...day, project: { ...day.project, num_bays: 3 },
      times: day.times.map((t, i) => ({ ...t, num_spots_left: [2, 2, 1, 1][i], total_spots: 3 })) };
    // Two free out of three guarantees overlap. One free in each half does not.
    expect((await fetchSimulatorAvailability(multi, fixture({ public_reserve_page: grid }))).slots.map(s => s.startsAt.toISOString()))
      .toEqual([date+"T17:00:00.000Z"]);
    await expect(fetchSimulatorAvailability(multi, fixture({ public_reserve_page: { ...grid, times: grid.times.slice(1) } })))
      .rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    const fetch = fixture({ public_reserve_page: day });
    expect((await fetchSimulatorAvailability(request, fetch)).slots.map(s => s.startsAt.toISOString())).toEqual([date+"T17:00:00.000Z"]);
    expect(fetch).toHaveBeenCalledTimes(1);
    day.items[0].is_staff_only = true;
    await expect(fetchSimulatorAvailability(request, fixture({ public_reserve_page: day }))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });

  it("uses Square public options only, excluding weekday mornings, lessons, and incomplete segments", async () => {
    const monday = "2030-01-07";
    const service = "1 hour practice/play after 4pm and weekends";
    const unit = "A".repeat(13);
    const request = input("SQUARE_BAYS","https://book.squareup.com/appointments/"+"a".repeat(14)+"/location/"+unit+"/services",
      { seller: "a".repeat(14), city: "Town", units: [{ location: unit, business: "Club", services: [service] }] }, null);
    request.date = monday;
    const variant = { name: "Regular", item_variation_token: "variation", service_time: 3600,
      is_visible_in_default_booking: true, staff_ids: ["staff"], intermissions: [], context_rules: [] };
    const catalog = { business: { name: "Club", timezone: tz }, unit_active: true, unit_token: unit,
      active_business_locations: [{ unit_token: unit, state: "CT", timezone: tz, city: "Town" }],
      staff: [{ id: "staff", employee_token: "provider" }], services: [{ name: service, variations: [variant], time: 3600 }] };
    const html = () => '<meta name="widget" content=\''+JSON.stringify(catalog)+'\'>';
    const availability = ["15","22"].map(hour => {
      const start = Date.parse(monday+"T"+hour+":00:00Z")/1000;
      return { start, end: start+3600, segments: [{ start, end: start+3600 }], available: true, staff_id: "staff" };
    });
    const data = { staff_ids: ["staff"], availability };
    const fetch = fixture(html(), data);
    expect((await fetchSimulatorAvailability(request, fetch)).slots).toHaveLength(1);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname.split("/").at(-1))).toEqual(["services","availability"]);
    availability[1].end--;
    await expect(fetchSimulatorAvailability(request, fixture(html(), data))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    catalog.services[0].name = "Member lesson";
    await expect(fetchSimulatorAvailability(request, fixture(html()))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
});
