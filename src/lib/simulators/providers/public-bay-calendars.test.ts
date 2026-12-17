// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { fetchSimulatorAvailability, type SimulatorAvailabilityInput } from "./index";

const date = "2030-01-03";
const tenantId = "0713484c-0ca6-46c8-94c7-383ac175d994";
const first = "e3ac959f-8a0a-4bb0-b0bb-58b44cdbb766", second = "158dbac5-7ff8-4460-813f-5f08a4ddedce";
const base = { date, partySize: 2, durationMinutes: 60, timeZone: "America/New_York" };
const offering = { id: "rental", courseId: "course", maxPartySize: 2, supportedDurationsMinutes: [60] };
const alba: SimulatorAvailabilityInput = { ...base, offering: { ...offering, bookingUrl: "https://albaplay.com/en/venue/studio",
  providerFamilyKey: "ALBA_PLAY", providerMetadata: { slug: "studio", venueId: tenantId, resourceIds: [first, second],
    publicCapacity: 2, bookingWindowDaysAhead: 3 } } };
const ten: SimulatorAvailabilityInput = { ...base, offering: { ...offering, bookingUrl: "https://fox.tenfore.golf/club/activities/simulator-bays",
  providerFamilyKey: "TENFORE_ACTIVITIES", providerMetadata: { vanity: "club", golfCourseId: 12, courseName: "Club",
    activityTypeId: 3, resourceId: 5, scheduleId: 8, feeId: 13 } } };
const at = (time: string) => date + "T" + time + ":00.000-05:00";
function calendar() {
  const bays = [first, second].map((id, index) => ({ id, resourceType: "SIM", bookable: true, isDateAllowed: true,
    slots: ["15:00", "15:30", "16:00"].map((t, i) => ({ startTime: at(t), endTime: at(["15:30", "16:00", "16:30"][i]),
      resourceId: id, durationInMinutes: 30, isBenefitUsed: false,
      availability: { state: (index === 0 ? i < 2 : i === 2) ? "AVAILABLE" : "BOOKED" } })) }));
  const location = { id: tenantId, timezone: base.timeZone, isOpen24h: false, bookingDuration: 0.5, viewSlotLength: 30,
    allowBookingDaysInAdvance: 3, openingClosingMatrix: { "4": { closed: false, opening: "15:00", closing: "16:30" } },
    isClosedOrOverridden: { closed: false, overridden: false }, locationCalendar: { resourceWithCalendar: bays } };
  return { bays, location, data: { locationBySlugForCalendar: location } };
}

describe("public simulator calendars", () => {
  it("reads only the requested anonymous simulator calendar and joins consecutive halves on one bay", async () => {
    const { data } = calendar();
    const result = await fetchSimulatorAvailability(alba, async (url, init) => {
      expect(url).toBe("https://albaplay.com/api/graphql");
      expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "manual" });
      const body = JSON.parse(String(init?.body));
      expect(body.query).toMatch(/^query GetLocationCalendarHookExplicitV2/u);
      expect(body.query).not.toMatch(/mutation|customer|payment|email|selectedSlots/iu);
      expect(body.variables).toEqual({ date, slug: "studio", resourceType: "SIM" });
      return Response.json({ data });
    });
    expect(result.slots).toEqual([expect.objectContaining({ resourceId: first, startsAt: new Date(at("15:00")), endsAt: new Date(at("16:00")) })]);
  });
  it.each(["partial","wrong day","offset","bay","benefit","errors","duplicate","override","missing slots","zone","outside window"])("refuses %s instead of reporting no openings", async kind => {
    const { data, location, bays } = calendar(), slot = bays[0].slots[0];
    if (kind === "partial") bays.pop();
    if (kind === "wrong day") slot.startTime = slot.startTime.replace(date, "2030-01-04");
    if (kind === "offset") slot.startTime = slot.startTime.replace("-05:", "-06:");
    if (kind === "bay") slot.resourceId = second;
    if (kind === "benefit") slot.isBenefitUsed = true;
    if (kind === "duplicate") bays[0].slots.push(slot);
    if (kind === "override") location.isClosedOrOverridden.overridden = true;
    if (kind === "missing slots") bays[0].slots.pop();
    if (kind === "zone") location.timezone = "America/Chicago";
    if (kind === "outside window") bays[0].isDateAllowed = false;
    await expect(fetchSimulatorAvailability(alba, async () => Response.json({ data, ...(kind === "errors" ? { errors: [{}] } : {}) })))
      .rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
  it("accepts all empty bays only after confirmed local closing on the requested day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { data, bays } = calendar();
      const run = () => fetchSimulatorAvailability(alba, async () => Response.json({ data }));
      vi.setSystemTime(new Date(at("20:15")));
      bays[0].slots.length = 0;
      await expect(run()).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
      bays[1].slots.length = 0;
      expect((await run()).slots).toEqual([]);
      bays[1].isDateAllowed = false;
      await expect(run()).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
      bays[1].isDateAllowed = true;
      for (const instant of [at("16:29"), "2030-01-04T05:00:00Z", "2030-01-02T23:00:00Z"]) {
        vi.setSystemTime(new Date(instant));
        await expect(run()).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
      }
    } finally { vi.useRealTimers(); }
  });

  it("accepts elapsed slots dropping off but still requires every remaining half hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(at("15:08")));
      const { data, bays } = calendar();
      for (const bay of bays) bay.slots.shift();
      bays[0].slots[1].availability.state = "AVAILABLE";
      const run = () => fetchSimulatorAvailability(alba, async () => Response.json({ data }));
      expect((await run()).slots.map(slot => slot.startsAt)).toEqual([new Date(at("15:30"))]);
      bays[1].slots.shift();
      await expect(run()).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    } finally { vi.useRealTimers(); }
  });
  it("accepts a confirmed closed day without treating a missing open calendar as closed", async () => {
    const { data, location, bays } = calendar();
    bays.length = 0;
    await expect(fetchSimulatorAvailability(alba, async () => Response.json({ data }))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    location.isClosedOrOverridden.closed = location.openingClosingMatrix["4"].closed = true;
    expect((await fetchSimulatorAvailability(alba, async () => Response.json({ data }))).slots).toEqual([]);
  });

  function feed() {
    const status = { successful: true, errorCode: null };
    const venue = { golfCourseID: 12, vanityName: "club", name: "Club", timeZoneName: base.timeZone, statusID: 100 };
    const type = { activityTypeId: 3, title: "Simulator Bays", membersOnly: false, shareSlots: false, disableReserve: false };
    const resource = { activityResourceId: 5, title: "Golf Simulator", maxCapacity: 2 };
    const fee = { activityFeeId: 13, minutes: 60, title: "Golf Simulator" };
    const day = { activityResourceId: 5, scheduleId: 8, scheduleTitle: "Golf Simulator", availableSlots: [
      { startTime: at("10:00"), endTime: at("11:00"), fee, remainingCapacity: 2 },
      { startTime: at("11:00"), endTime: at("12:00"), fee, remainingCapacity: 1 }] };
    const responses = [venue, { status, activityTypes: [type] }, { status, resources: [resource] }, { status, resourceAvailability: [day] }];
    const mock = vi.fn<typeof fetch>(async () => Response.json(responses.shift()));
    return { status, venue, type, resource, day, fee, mock, responses };
  }
  it("checks a named course, public activity, resource and exact party before accepting a full rental", async () => {
    const { mock } = feed();
    const result = await fetchSimulatorAvailability(ten, mock);
    expect(result.slots).toEqual([expect.objectContaining({ resourceId: "5", startsAt: new Date(at("10:00")), endsAt: new Date(at("11:00")) })]);
    expect(mock.mock.calls.map(c => c[0])).toEqual(["GolfCourse/GetGolfCourseByVanity?vanityName=club","Activities/GetTypes?golfCourseId=12",
      "Activities/GetResources?golfCourseId=12&activityTypeId=3", "Activities/GetAvailabilityBatch?golfCourseID=12&activityResourceIDs=5&date=2030-01-03&playerCount=2"]
      .map(path => "https://swan.tenfore.golf/api/" + path));
    for (const [,init] of mock.mock.calls) expect(init).toMatchObject({ method: "GET", credentials: "omit", redirect: "manual" });
  });
  it.each(["confirmed", "future", "missing", "wrong bay", "wrong schedule", "wrong day", "warning", "no control"])(
    "checks a same-day empty rental response against an independent schedule (%s)", async kind => {
      vi.useFakeTimers();
      try {
        // UTC has advanced to Jan 4 while the venue is still on Jan 3.
        vi.setSystemTime(new Date(kind === "future" ? "2030-01-02T22:00Z" : "2030-01-04T00:15Z"));
        const { mock, responses, day, status } = feed();
        for (const slot of day.availableSlots) {
          if (kind === "wrong day") continue;
          slot.startTime = slot.startTime.replace(date, "2030-01-04");
          slot.endTime = slot.endTime.replace(date, "2030-01-04");
        }
        if (kind === "wrong bay") day.activityResourceId++;
        if (kind === "wrong schedule") day.scheduleId++;
        if (kind === "no control") responses.pop();
        responses.splice(3, 0, { status, resourceAvailability: [] });
        if (kind === "missing") Reflect.deleteProperty(responses[3], "resourceAvailability");
        if (kind === "warning") responses[3].status = Object.assign({}, status, { messageForUser: "Unavailable" });
        if (kind === "no control") responses.push({ status, resourceAvailability: [] });
        if (kind === "confirmed") {
          expect(await fetchSimulatorAvailability(ten, mock)).toMatchObject({ complete: true, slots: [] });
          expect(mock.mock.calls[4][0]).toBe(String(mock.mock.calls[3][0]).replace(date, "2030-01-04"));
        } else {
          await expect(fetchSimulatorAvailability(ten, mock)).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
          if (kind === "future") expect(mock).toHaveBeenCalledTimes(4);
        }
      } finally { vi.useRealTimers(); }
    });
  it.each(["venue","private","disabled","capacity","schedule","fee","status","slot"])("refuses a changed %s", async kind => {
    const { mock, venue, type, resource, day, fee, status } = feed();
    if (kind === "venue") venue.golfCourseID++;
    if (kind === "private") type.membersOnly = true;
    if (kind === "disabled") type.disableReserve = true;
    if (kind === "capacity") resource.maxCapacity++;
    if (kind === "schedule") day.scheduleId++;
    if (kind === "fee") fee.minutes = 30;
    if (kind === "status") status.successful = false;
    if (kind === "slot") day.availableSlots.push(day.availableSlots[0]);
    await expect(fetchSimulatorAvailability(ten, mock)).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
  it.each([alba, ten])("rejects unsupported requests before reading and never returns a blocked page as an empty day", async input => {
    const mock = vi.fn<typeof fetch>(async () => new Response("", { status: 403 }));
    for (const change of [{ partySize: 3 }, { date: "2030-02-31" }, { durationMinutes: 120 },
      { offering: { ...input.offering, bookingUrl: input.offering.bookingUrl + "?alias=1" } }])
      await expect(fetchSimulatorAvailability({ ...input, ...change }, mock)).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
    await expect(fetchSimulatorAvailability(input, mock)).rejects.toMatchObject({ code: "HTTP_ERROR", httpStatus: 403 });
  });
});

describe("public 55-minute golf calendar", () => {
  const publicUrl = "https://example.org/virtual-golf/";
  const venue: SimulatorAvailabilityInput = { ...base, partySize: 4, durationMinutes: 55,
    offering: { ...offering, bookingUrl: publicUrl, providerFamilyKey: "GROUPEXPRO", maxPartySize: 4, supportedDurationsMinutes: [55],
      providerMetadata: { accountId: 1, locationId: 2, categoryId: 3, publicUrl, locationName: "Downtown",
        timeZone: base.timeZone, bayNames: ["Golf Simulator 1", "Golf Simulator 2"] } } };
  function body() {
    const rows = [1,2].map(n => ["Thursday, January 3, 2030", "6:00pm-6:55pm", "Golf Simulator " + n, "", "Virtual Golf&nbsp;",
      "Reservation", "Staff", 55, "Downtown",
      '<a data-date="01/03/2030" data-virtual="0" data-live="0" class="descGXP" alt="8">Description</a>' +
      '<a data-waitlist="" data-details="' + (n === 1 ? '' : '1 of 1 open') + '" class="signUpGXP" textmsg="' +
      (n === 1 ? "CLASS FULL" : "1 SPOT LEFT") + '" data-windowClosed="no" alt="8">Sign Up</a>', "", "", "", "", "", ""]);
    return "showCalendar(" + JSON.stringify({ iTotalRecords: 2, iTotalDisplayRecords: 2, aaData: rows }) + ")";
  }
  const response = (text: string) => new Response(text, { headers: { "content-type": "application/json; charset=utf-8" } });
  it("keeps the open bay, skips the full one and preserves the actual length", async () => {
    const result = await fetchSimulatorAvailability(venue, async (url, init) => {
      expect(new URL(String(url)).searchParams.get("category")).toBe("3");
      expect(init?.method).toBe("GET");
      return response(body());
    });
    expect(result.slots).toEqual([expect.objectContaining({ resourceId: "Golf Simulator 2",
      startsAt: new Date(at("18:00")), endsAt: new Date(at("18:55")), maxPartySize: 4 })]);
    await expect(fetchSimulatorAvailability({ ...venue, durationMinutes: 60 }, vi.fn())).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
  });
  it("ignores expired windows and zero-capacity bays without discarding later sessions", async () => {
    const day = JSON.parse(body().slice("showCalendar(".length, -1));
    const [full, open] = day.aaData;
    full[9] = full[9].replace('data-details=""', 'data-details="0"');
    const past = [...open];
    past[1] = "6:00am-6:55am";
    past[9] = past[9].replace('data-windowClosed="no"', 'data-windowClosed="yes"');
    const calendar = () => response("showCalendar(" + JSON.stringify({
      iTotalRecords: 3, iTotalDisplayRecords: 3, aaData: [past, full, open]
    }) + ")");
    const result = await fetchSimulatorAvailability(venue, async () => calendar());
    expect(result.slots.map(s => s.startsAt)).toEqual([new Date(at("18:00"))]);
    past[9] = past[9].replace('data-windowClosed="yes"', 'data-windowClosed="unknown"');
    await expect(fetchSimulatorAvailability(venue, async () => calendar())).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
  it.each([["showCalendar","other"],["1 of 1 open",""],["01/03/2030","01/04/2030"],["6:55pm","6:45pm"],
    ["Golf Simulator 2","Studio"],['"iTotalRecords":2','"iTotalRecords":3'],["Downtown","Uptown"],["1 SPOT LEFT","WAITLIST"]])(
    "rejects an unverified %s field", async (from,to) => {
      await expect(fetchSimulatorAvailability(venue, async () => response(body().replace(from,to)))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    });
});
