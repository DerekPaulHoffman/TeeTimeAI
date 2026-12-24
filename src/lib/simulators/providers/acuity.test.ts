// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { fetchAcuitySimulatorAvailability, inspectAcuityPublicConfiguration, isAcuityPublicBookingUrl, projectAcuityPublicConfiguration, readAcuityPublicConfiguration } from "./acuity";
import { fetchSimulatorAvailability } from "./index";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput } from "./types";
import { filterSimulatorSessionsForSearch } from "@/lib/tee-times/matching";
import { simulatorPublicConfigurationSchema } from "./public-configuration";

const input: SimulatorAvailabilityInput = {
  offering: { id: "xgolf-offering", courseId: "xgolf", bookingUrl: "https://app.acuityscheduling.com/schedule/2991fba2", providerFamilyKey: "ACUITY", providerMetadata: { ownerKey: "2991fba2", rentalProductIds: ["73234482", "73234480"] }, maxPartySize: 6, supportedDurationsMinutes: [60, 120] },
  date: "2026-10-10", durationMinutes: 120, partySize: 6, timeZone: "America/New_York"
};
function business() {
  return { id: 34536426, ownerKey: "2991fba2", timezone: "America/New_York", includesAdminOnly: false, isExpired: false,
    description: "<p><strong>Up to 8 People Per Bay</strong></p>",
    calendars: { "X-Golf Stratford": [{ id: 11388341, name: " Bay 1", timezone: "America/New_York" }, { id: 11402955, name: "Bay 8 (Private)", timezone: "America/New_York" }], "": [{ id: "any", name: "Any available" }] },
    appointmentTypes: { "": [
      { id: 73234482, name: "Simulator Booking 1 HR", duration: 60, active: true, private: false, type: "service", classSize: null, canChooseQuantity: false, calendarIDs: [11388341, 11402955], price: "0.00" },
      { id: 73234480, name: "Simulator Booking 2 HR", duration: 120, active: true, private: false, type: "service", classSize: null, canChooseQuantity: false, calendarIDs: [11388341, 11402955], price: "0.00" },
      { id: 77657142, name: "FREE LEAGUE HANDICAP ROUND", duration: 60, active: true, private: false, type: "service", classSize: null, canChooseQuantity: false, calendarIDs: [11388341] }
    ] }
  };
}
function landing(value = business()) { return `<html><script>var BUSINESS = ${JSON.stringify(value)}; var CLIENT_INFO = {};</script></html>`; }
function mockReads(payload: unknown = { "2026-10-10": [{ time: "2026-10-10T08:00:00-0400", slotsAvailable: 1 }] }, html = landing()) {
  return vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(html, { headers: { "Content-Type": "text/html" } })).mockResolvedValueOnce(new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } }));
}

describe("source-bound public named calendar profiles", () => {
  const day = "2026-12-26", swingUrl = "https://swingersgolfclub.as.me/schedule/a926d51c", methuenUrl = "https://xgolfmethuen.as.me/schedule/0126eb1b";
  const service = { duration: 60, active: true, private: false, type: "service", classSize: null, canChooseQuantity: false, paddingBefore: 0, paddingAfter: 0 };
  const swing = () => ({ id: 39051233, name: "Swingers Golf Club", ownerKey: "a926d51c", timezone: "America/Los_Angeles",
    includesAdminOnly: false, isExpired: false,
    description: "24-hour cancellation policy: Full refund with 24+ hours’ notice. Late cancellations are non-refundable. Hourly tee times available 7am–10pm. Members enjoy 24/7 access.",
    calendars: { "": [{ id: 13938595, name: "Swingers Bay", timezone: "America/Los_Angeles" }] },
    appointmentTypes: { "": [{ ...service, id: 91894568, name: "1 Hour", description: "<p>Golf + multi-sport.</p><p>Bring your own clubs or use ours.</p>",
      calendarIDs: [13938595], price: "40.00" }, { ...service, id: 91894995, name: "2 Hours", duration: 120,
      description: "Golf + multi-sport. Bring your own clubs or use ours.", calendarIDs: [13938595], price: "80.00" }] } });
  const safeIds = [14290213, 14307461, 14307465, 14307472, 14307477, 14307483];
  const methuen = () => ({ id: 39767751, name: "X-Golf Methuen", ownerKey: "0126eb1b", timezone: "America/New_York",
    includesAdminOnly: false, isExpired: false, description: "The Private Bay is the only Bay not subject to reassignment. Reservation length: one hour per person.",
    calendars: { "": [{ id: "any" as string | number, name: "Any available", timezone: "" },
      ...[14290213, 14304299, 14307461, 14307465, 14307472, 14307477, 14307483].map((id, i) => ({ id,
        name: i === 1 ? "Bay 2 - Right Handed Only " : `Bay ${i + 1}`, timezone: "America/New_York" }))],
      Methuen: [{ id: 14300899, name: "Private Bay", timezone: "America/New_York" }] },
    appointmentTypes: { "Simulator Bookings ": [{ ...service, id: 95403355, name: "Simulator Booking 1 Hour ", price: "75.00",
      calendarIDs: [14290213, 14304299, 14307461, 14307465, 14307472, 14307477, 14307483] }],
      "Private SIM Booking ": [{ ...service, id: 95801757, name: "Private Simulator Booking 1 Hour ", price: "85.00", calendarIDs: [14300899] }],
      Lessons: [{ ...service, id: 95802191, name: "1 Hour Lesson", price: "195.00", calendarIDs: [14290213] }] } });
  function request(value: ReturnType<typeof swing> | ReturnType<typeof methuen>, url: string): SimulatorAvailabilityInput {
    return { ...input, date: day, timeZone: value.timezone, durationMinutes: 60, partySize: 1,
      offering: { ...input.offering, bookingUrl: url, maxPartySize: null, supportedDurationsMinutes: [60],
        providerMetadata: { ownerKey: value.ownerKey, rentalProductIds: [String(Object.values(value.appointmentTypes)[0][0].id)] } } };
  }
  it.each(["swing", "methuen"] as const)("supports server configuration verification for the exact %s tenant", async kind => {
    const value = kind === "swing" ? swing() : methuen(), url = kind === "swing" ? swingUrl : methuenUrl;
    const fetchImpl = mockReads(undefined, landing(value));
    const parsed = await readAcuityPublicConfiguration({ bookingUrl: url, fetchImpl });
    expect(parsed?.venueName).toBe(value.name); expect(parsed?.configuration.businessId).toBe(String(value.id));
    expect(parsed?.configuration.rentals).toEqual([{ id: kind === "swing" ? "91894568" : "95403355", durationMinutes: 60,
      calendarIds: (kind === "swing" ? [13938595] : safeIds).map(String) }]);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it("binds Swingers openings to its one public bay and excludes membership hours and partial public windows", async () => {
    const value = swing(), payload = { [day]: ["06:30", "07:00", "21:00", "21:30", "22:00"].map(time => ({ time: `${day}T${time}:00-0800`, slotsAvailable: 1 })) };
    const fetchImpl = mockReads(payload, landing(value));
    const result = await fetchAcuitySimulatorAvailability(request(value, swingUrl), fetchImpl);
    expect(result.slots.map(row => row.startsAt.toISOString())).toEqual(["2026-12-26T15:00:00.000Z", "2026-12-27T05:00:00.000Z"]);
    expect(result.slots.every(row => row.resourceId === "13938595" && row.maxPartySize === null)).toBe(true);
    expect(new URL(String(fetchImpl.mock.calls[1][0])).searchParams.get("calendarId")).toBe("13938595");
  });
  it("queries only Methuen's six unrestricted real calendars, never a pool or the private/right-handed bay", async () => {
    const value = methuen();
    const fetchImpl = vi.fn<typeof fetch>(async (url) => new URL(String(url)).pathname.startsWith("/schedule/") ?
      new Response(landing(value), { headers: { "content-type": "text/html" } }) : Response.json({ [day]: [{ time: `${day}T10:00:00-0500`, slotsAvailable: 1 }] }));
    const result = await fetchAcuitySimulatorAvailability(request(value, methuenUrl), fetchImpl);
    expect(result.slots.map(row => row.resourceId)).toEqual(safeIds.map(String));
    expect(fetchImpl.mock.calls.slice(1).map(([url]) => new URL(String(url)).searchParams.get("calendarId"))).toEqual(safeIds.map(String));
    expect(new Set(result.slots.map(row => row.sourceId)).size).toBe(6);
  });
  it("refuses Methuen's previous pooled scope and catalog hash before any availability request", async () => {
    const value = methuen(), req = request(value, methuenUrl);
    req.offering.providerMetadata = { ownerKey: value.ownerKey, rentalProductIds: ["95403355", "95801757"],
      rentalScope: "PUBLIC_ONE_HOUR_POOLED_VARIANTS_V1", publicCatalogSha256: "a".repeat(64) };
    const fetchImpl = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability(req, fetchImpl)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each(["private bay only", "mixed public and private", "unknown restriction", "changed calendar timezone", "changed price"])("keeps Methuen %s from becoming a pooled success", async kind => {
    const value = methuen(), req = request(value, methuenUrl);
    if (kind === "private bay only") req.offering.providerMetadata = { ownerKey: value.ownerKey, rentalProductIds: ["95801757"] };
    if (kind === "mixed public and private") req.offering.providerMetadata = { ownerKey: value.ownerKey, rentalProductIds: ["95403355", "95801757"] };
    if (kind === "unknown restriction") value.calendars[""][2].name = "Bay 2 - Left Handed Only";
    if (kind === "changed calendar timezone") value.calendars[""][1].timezone = "America/Chicago";
    if (kind === "changed price") value.appointmentTypes["Simulator Bookings "][0].price = "call us";
    const fetchImpl = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability(req, fetchImpl)).rejects.toBeInstanceOf(Error);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each(["price", "hours", "hidden hours", "calendar name", "timezone", "private", "owner", "duration", "description"])("rejects unverified Swingers %s", async kind => {
    const value = swing(), product = value.appointmentTypes[""][0];
    if (kind === "price") product.price = "contact us";
    if (kind === "hours") value.description = "Members enjoy 24/7 access.";
    if (kind === "hidden hours") value.description = `<span hidden>${value.description}</span>`;
    if (kind === "calendar name") value.calendars[""][0].name = "Other Bay";
    if (kind === "timezone") value.calendars[""][0].timezone = "America/New_York";
    if (kind === "private") product.private = true;
    if (kind === "owner") value.ownerKey = "otherowner";
    if (kind === "duration") product.duration = 30;
    if (kind === "description") product.description = "Golf instruction and multi-sport lessons.";
    expect(projectAcuityPublicConfiguration(landing(value), swingUrl)).toBeUndefined();
    const fetchImpl = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability(request(value, swingUrl), fetchImpl)).rejects.toBeInstanceOf(Error);
    expect(fetchImpl).toHaveBeenCalledTimes(kind === "owner" ? 0 : 1);
  });
  it.each([{}, { "2026-12-27": [] }])("refuses an incomplete specific-calendar date response", async payload => {
    const value = swing();
    await expect(fetchAcuitySimulatorAvailability(request(value, swingUrl), mockReads(payload, landing(value)))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
  it("does not reinterpret unknown restricted bay suffixes as unrestricted numbered resources", async () => {
    const value = methuen(); value.calendars[""][2].name = "Bay 2 - Staff Only";
    const fetchImpl = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability(request(value, methuenUrl), fetchImpl)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

function describedSingleBayBusiness() {
  return { ...business(), description: "Public sports venue", calendars: { "Example Town": [
    { id: 501, name: "Golf Simulator", timezone: input.timeZone },
    { id: 502, name: "Other public activities", timezone: input.timeZone },
  ] }, appointmentTypes: { "Golf": [60, 120].map((duration, index) => ({
    id: 101 + index, name: `Golf Simulator - ${duration / 60} Hour`, duration, active: true, private: false,
    type: "service", classSize: null as number | null, canChooseQuantity: false, calendarIDs: [501], paddingBefore: 0, paddingAfter: 0,
    description: "Our single bay golf simulator is available for hourly reservation.",
  })) } };
}
describe("explicit public single simulator resource", () => {
  it("discovers only published rental products and replays changed dates without inventing party capacity", async () => {
    const value = describedSingleBayBusiness(), html = `<script>var BUSINESS = ${JSON.stringify(value)};</script>`;
    const configuration = projectAcuityPublicConfiguration(html, input.offering.bookingUrl);
    expect(configuration?.rentals).toEqual([60, 120].map((durationMinutes, i) => ({ id: String(101 + i), durationMinutes, calendarIds: ["501"] })));
    expect(configuration?.maxPartySize).toBeNull();
    for (const [date, partySize] of [["2026-10-10", 2], ["2026-10-11", 3]] as const) {
      const fetch = mockReads({ [date]: [{ time: `${date}T10:00:00-0400`, slotsAvailable: 1 }] }, html);
      const result = await fetchAcuitySimulatorAvailability({ ...input, date, partySize, durationMinutes: 60,
        offering: { ...input.offering, maxPartySize: null, providerMetadata: { ownerKey: value.ownerKey, rentalProductIds: ["101", "102"] } } }, fetch);
      expect(result).toMatchObject({ complete: true, slots: [{ resourceId: "ANY", maxPartySize: null }] });
      expect(result.slots[0].endsAt.getTime() - result.slots[0].startsAt.getTime()).toBe(3600000);
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });
  it.each(["description", "duration", "prepaid", "private", "class", "calendar", "timezone", "duplicate"])(
    "refuses an uncorroborated single simulator %s", change => {
      const value = describedSingleBayBusiness();value.appointmentTypes.Golf = [value.appointmentTypes.Golf[0]];
      const product = value.appointmentTypes.Golf[0];
      if (change === "description") product.description = "Available appointments";
      if (change === "duration") product.duration = 120;
      if (change === "prepaid") product.name = "Pre-Paid Golf Booking";
      if (change === "private") product.private = true;
      if (change === "class") { product.type = "class";product.classSize = 4; }
      if (change === "calendar") value.calendars["Example Town"][0].name = "Unverified room";
      if (change === "timezone") value.calendars["Example Town"][0].timezone = "America/Chicago";
      if (change === "duplicate") value.calendars["Example Town"].push({ ...value.calendars["Example Town"][0] });
      expect(projectAcuityPublicConfiguration(`<script>var BUSINESS = ${JSON.stringify(value)};</script>`, input.offering.bookingUrl)).toBeUndefined();
    });
});

it("requires a matching public one-hour service and calendar per numbered simulator bay", async () => {
  const catalog = business();
  const html = (calendarName: string) => landing({ ...catalog, ...{ name: "Club Golf Simulators" },
    calendars: { ...catalog.calendars, "X-Golf Stratford": [{ id: 11388341, name: calendarName, timezone: input.timeZone }] },
    appointmentTypes: { "": [{ ...catalog.appointmentTypes[""][0], name: "Bay 1", calendarIDs: [11388341] }] } });
  const request = { ...input, durationMinutes: 60, offering: { ...input.offering, providerMetadata: {
    ownerKey: catalog.ownerKey, businessId: catalog.id, businessName: "Club Golf Simulators", rentalProductIds: ["73234482"], numberedBays: [11388341] } } };
  expect((await fetchSimulatorAvailability(request, mockReads(undefined, html("Bay 1")))).slots).toHaveLength(1);
  await expect(fetchSimulatorAvailability(request, mockReads(undefined, html("Lessons")))).rejects.toMatchObject({ code: "INVALID_SOURCE" });
});

const pooledUrl = "https://app.acuityscheduling.com/schedule/pool1234";
function pooledBusiness() {
  return { ...business(), name: "Example Simulator Pool", ownerKey: "pool1234", description: "Public simulator rental",
    calendars: { "": [{ id: "any", name: "Any available", timezone: "" }] },
    appointmentTypes: { "": [1, 2, 3, 4, 5, 6].map(hours => ({ id: 100 + hours, name: `Simulator ${hours > 4 ? "Rental" : "Booking"} ${hours} ${hours === 1 ? "Hour" : "Hours"}`,
      duration: hours * 60, active: true, private: false, type: "service", classSize: null as number | null, canChooseQuantity: false,
      paddingBefore: 0, paddingAfter: 0, calendarIDs: ["any"] })) } };
}
function pooledInput(durationMinutes = 60): SimulatorAvailabilityInput {
  return { ...input, durationMinutes, partySize: 2, offering: { ...input.offering, bookingUrl: pooledUrl, maxPartySize: null,
    supportedDurationsMinutes: [60, 120, 180, 240], providerMetadata: { ownerKey: "pool1234", rentalProductIds: ["101", "102", "103", "104"] } } };
}
function pooledLanding(value = pooledBusiness()) { return `<script>var BUSINESS = ${JSON.stringify(value)};</script>`; }
function pooledDays() {
  return { "2026-10-10": [{ time: "2026-10-10T10:00:00-0400", slotsAvailable: 6 }] };
}
function minuteReservationPool() {
  const value = pooledBusiness();
  value.appointmentTypes[""] = [30, 60, 90, 120, 150, 180, 210, 240].map((duration, index) => ({
    ...value.appointmentTypes[""][0], id: 201 + index, name: `${duration} Minute Simulator Reservation`, duration,
  }));
  return value;
}
function minuteReservationInput(durationMinutes = 60): SimulatorAvailabilityInput {
  const value = minuteReservationPool();
  return { ...pooledInput(durationMinutes), offering: { ...pooledInput(durationMinutes).offering,
    supportedDurationsMinutes: value.appointmentTypes[""].map(row => row.duration),
    providerMetadata: { ownerKey: "pool1234", rentalProductIds: value.appointmentTypes[""].map(row => String(row.id)) } } };
}

const sessionUrl = "https://app.acuityscheduling.com/schedule/session1234";
function sessionBusiness() {
  const calendarIDs = [501, 502, 503, 504, 505, 506];
  return { id: 901, name: "Example Indoor Golf", ownerKey: "session1234", timezone: input.timeZone,
    includesAdminOnly: false, isExpired: false,
    description: 'Please select your desired length of time, your simulator bay (or "Any Available"), and the desired date/time.',
    calendars: { "": [{ id: "any" as string | number, name: "Any available", timezone: "" },
      ...calendarIDs.map((id, index) => ({ id, name: `Bay ${index + 1}`, timezone: input.timeZone }))] },
    appointmentTypes: { "Length of Simulator Session": Array.from({ length: 13 }, (_, index) => {
      const duration = 60 + index * 15, hours = duration / 60;
      return { id: 701 + index, name: `${hours} ${hours === 1 ? "Hour" : "Hours"}`, duration,
        category: "Length of Simulator Session", active: true, private: false, type: "service", classSize: null as number | null,
        canChooseQuantity: false, paddingBefore: 0, paddingAfter: 15, calendarIDs: [...calendarIDs] as (number | string)[] };
    }) } };
}
function sessionLanding(value = sessionBusiness()) { return `<script>var BUSINESS = ${JSON.stringify(value)};</script>`; }
function sessionInput(durationMinutes = 60): SimulatorAvailabilityInput {
  return { ...input, durationMinutes, partySize: 2, offering: { ...input.offering, bookingUrl: sessionUrl,
    maxPartySize: null, supportedDurationsMinutes: [60, 90, 120, 150, 180, 210, 240],
    providerMetadata: { ownerKey: "session1234", rentalProductIds: [701, 703, 705, 707, 709, 711, 713].map(String) } } };
}

describe("duration-only products in an explicit simulator-session catalog", () => {
  it.each([60, 90, 120, 150, 180, 210, 240])("rederives %imin against all named bays without adding booking padding", async durationMinutes => {
    const configuration = projectAcuityPublicConfiguration(sessionLanding(), sessionUrl);
    expect(configuration).toMatchObject({ family: "ACUITY", maxPartySize: null,
      resources: [501, 502, 503, 504, 505, 506].map(id => ({ id: String(id), timeZone: input.timeZone })) });
    expect(configuration?.rentals.map(row => row.durationMinutes)).toEqual([60, 90, 120, 150, 180, 210, 240]);
    expect(configuration?.rentals.every(row => !row.calendarKind && row.calendarIds.length === 6)).toBe(true);
    const fetch = mockReads(undefined, sessionLanding());
    const result = await fetchAcuitySimulatorAvailability(sessionInput(durationMinutes), fetch);
    expect(result).toMatchObject({ complete: true, slots: [{ maxPartySize: null }] });
    expect(result.slots[0].endsAt.getTime() - result.slots[0].startsAt.getTime()).toBe(durationMinutes * 60_000);
    expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get("appointmentTypeId")).toBe(String(701 + (durationMinutes - 60) / 15));
    expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get("calendarId")).toBe("any");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each([
    ["wrong category", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].category = "Length of Lesson"; }],
    ["wrong group", (v: ReturnType<typeof sessionBusiness>) => { Object.assign(v.appointmentTypes, { Other: v.appointmentTypes["Length of Simulator Session"] }); delete (v.appointmentTypes as Partial<typeof v.appointmentTypes>)["Length of Simulator Session"]; }],
    ["missing description", (v: ReturnType<typeof sessionBusiness>) => { v.description = ""; }],
    ["instruction description", (v: ReturnType<typeof sessionBusiness>) => { v.description += " Private lessons only."; }],
    ["inert description", (v: ReturnType<typeof sessionBusiness>) => { v.description = `<script>${v.description}</script>`; }],
    ["hidden description", (v: ReturnType<typeof sessionBusiness>) => { v.description = `<p hidden>${v.description}</p>`; }],
    ["transparent description", (v: ReturnType<typeof sessionBusiness>) => { v.description = `<p style="opacity:0!important">${v.description}</p>`; }],
    ["collapsed description", (v: ReturnType<typeof sessionBusiness>) => { v.description = `<p style="visibility:collapse">${v.description}</p>`; }],
    ["unverified class ancestor", (v: ReturnType<typeof sessionBusiness>) => { v.description = `<div class="public-copy"><p>${v.description}</p></div>`; }],
    ["wrong duration", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].name = "2 Hours"; }],
    ["unverified numeric spelling", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].name = "1.0 Hour"; }],
    ["extra product terms", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].name = "1 Hour Lesson"; }],
    ["private", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].private = true; }],
    ["inactive", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].active = false; }],
    ["class", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].classSize = 2; }],
    ["quantity", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].canChooseQuantity = true; }],
    ["synthetic pool", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].calendarIDs = ["any"]; }],
    ["missing bay", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].calendarIDs.pop(); }],
    ["duplicate bay", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"][0].calendarIDs.push(501); }],
    ["unknown bay", (v: ReturnType<typeof sessionBusiness>) => { v.calendars[""][1].name = "Instructor"; }],
    ["foreign bay timezone", (v: ReturnType<typeof sessionBusiness>) => { v.calendars[""][1].timezone = "America/Chicago"; }],
    ["duplicate calendar", (v: ReturnType<typeof sessionBusiness>) => { v.calendars[""].push({ ...v.calendars[""][1] }); }],
    ["duplicate selected product", (v: ReturnType<typeof sessionBusiness>) => { v.appointmentTypes["Length of Simulator Session"].push({ ...v.appointmentTypes["Length of Simulator Session"][0] }); }],
    ["wrong owner", (v: ReturnType<typeof sessionBusiness>) => { v.ownerKey = "otherowner"; }],
    ["admin-only", (v: ReturnType<typeof sessionBusiness>) => { v.includesAdminOnly = true; }],
    ["expired", (v: ReturnType<typeof sessionBusiness>) => { v.isExpired = true; }],
  ] as const)("rejects %s before availability, including on warm reuse", async (_label, mutate) => {
    const value = sessionBusiness(); mutate(value);
    expect(projectAcuityPublicConfiguration(sessionLanding(value), sessionUrl)?.rentals.some(row => row.id === "701")).not.toBe(true);
    const fetch = mockReads(undefined, sessionLanding(value));
    await expect(fetchAcuitySimulatorAvailability(sessionInput(), fetch)).rejects.toBeInstanceOf(SimulatorAvailabilityError);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each([75, 105])("does not expand execution to the published %imin quarter-hour product", async durationMinutes => {
    const fetch = mockReads(undefined, sessionLanding());
    await expect(fetchAcuitySimulatorAvailability(sessionInput(durationMinutes), fetch)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reuses the same projected products on a different date and party without inventing capacity", async () => {
    const configuration = projectAcuityPublicConfiguration(sessionLanding(), sessionUrl)!;
    const request = sessionInput();
    request.date = "2026-10-11"; request.partySize = 4;
    request.offering.providerMetadata = { ownerKey: configuration.ownerKey, rentalProductIds: configuration.rentals.map(row => row.id) };
    const fetch = mockReads({ "2026-10-11": [{ time: "2026-10-11T09:00:00-0400", slotsAvailable: 1 }] }, sessionLanding());
    const result = await fetchAcuitySimulatorAvailability(request, fetch);
    expect(result.slots).toHaveLength(1);
    expect(result.slots[0]).toMatchObject({ maxPartySize: null, productId: "701" });
    expect(result.slots[0].endsAt.getTime() - result.slots[0].startsAt.getTime()).toBe(60 * 60_000);
    expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get("startDate")).toBe(request.date);
  });
});

describe("explicit public simulator rentals on an opaque any-only pool", () => {
  it.each([30, 60, 90, 120, 150, 180, 210, 240])("corroborates the observed %i Minute Simulator Reservation pool with exact published duration", async durationMinutes => {
    const value = minuteReservationPool(), request = minuteReservationInput(durationMinutes);
    const config = projectAcuityPublicConfiguration(pooledLanding(value), pooledUrl);
    expect(config?.rentals).toEqual(value.appointmentTypes[""].map(row => ({ id: String(row.id), durationMinutes: row.duration,
      calendarIds: ["any"], calendarKind: "OPAQUE_POOLED" })));
    const fetch = mockReads(pooledDays(), pooledLanding(value));
    const result = await fetchAcuitySimulatorAvailability(request, fetch);
    expect(result.complete).toBe(true);
    expect(result.slots).toHaveLength(1);
    expect(result.slots[0].endsAt.getTime() - result.slots[0].startsAt.getTime()).toBe(durationMinutes * 60_000);
    expect(result.slots[0]).toMatchObject({ resourceId: "ANY", maxPartySize: null });
    expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get("appointmentTypeId")).toBe(String(200 + durationMinutes / 30));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(["60 Minute Simulator Reservation", "30 Minutes Simulator Reservation", "30 Minute Bay Reservation",
    "Simulator Reservation 30 Minute", "030 Minute Simulator Reservation", "30.0 Minute Simulator Reservation",
    "15 Minute Simulator Reservation", "270 Minute Simulator Reservation", "30 Minute Simulator Reservation Lesson",
    "Member 30 Minute Simulator Reservation", "League 30 Minute Simulator Reservation"])(
    "keeps unverified minute pool label %s rejected before availability", async name => {
      const value = minuteReservationPool(); value.appointmentTypes[""][0].name = name;
      const config = projectAcuityPublicConfiguration(pooledLanding(value), pooledUrl);
      expect(Boolean(config?.rentals.some(row => row.id === "201"))).toBe(false);
      const fetch = mockReads(pooledDays(), pooledLanding(value));
      await expect(fetchAcuitySimulatorAvailability(minuteReservationInput(30), fetch)).rejects.toBeInstanceOf(SimulatorAvailabilityError);
      expect(fetch).toHaveBeenCalledOnce();
    });
  it.each([
    ["padding before", (value: ReturnType<typeof minuteReservationPool>) => { value.appointmentTypes[""][0].paddingBefore = 5; }],
    ["padding after", (value: ReturnType<typeof minuteReservationPool>) => { value.appointmentTypes[""][0].paddingAfter = 5; }],
    ["mixed product calendars", (value: ReturnType<typeof minuteReservationPool>) => { value.appointmentTypes[""][0].calendarIDs.push("1234"); }],
    ["calendar name", (value: ReturnType<typeof minuteReservationPool>) => { value.calendars[""][0].name = "Other pool"; }],
    ["synthetic timezone", (value: ReturnType<typeof minuteReservationPool>) => { value.calendars[""][0].timezone = input.timeZone; }],
    ["extra calendar", (value: ReturnType<typeof minuteReservationPool>) => { value.calendars[""].push({ id: "1234", name: "Bay 1", timezone: input.timeZone }); }],
    ["duplicate ID", (value: ReturnType<typeof minuteReservationPool>) => { value.appointmentTypes[""][1].id = value.appointmentTypes[""][0].id; }],
    ["duplicate duration", (value: ReturnType<typeof minuteReservationPool>) => { value.appointmentTypes[""][1].duration = 30; value.appointmentTypes[""][1].name = "30 Minute Simulator Reservation"; }],
    ["wrong owner", (value: ReturnType<typeof minuteReservationPool>) => { value.ownerKey = "differentowner"; }],
    ["unverified extra rental", (value: ReturnType<typeof minuteReservationPool>) => { value.appointmentTypes[""].push({ ...value.appointmentTypes[""][0], id: 999, name: "Simulator Reservation Extra" }); }],
  ] as const)("retains %s rejection on the minute-labelled pool", async (_label, mutate) => {
    const value = minuteReservationPool(); mutate(value);
    expect(projectAcuityPublicConfiguration(pooledLanding(value), pooledUrl)).toBeUndefined();
    const fetch = mockReads(pooledDays(), pooledLanding(value));
    await expect(fetchAcuitySimulatorAvailability(minuteReservationInput(30), fetch)).rejects.toBeInstanceOf(SimulatorAvailabilityError);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each([60, 120, 180, 240])("retains published %imin duration and provider pool semantics", async durationMinutes => {
    const config = projectAcuityPublicConfiguration(pooledLanding(), pooledUrl);
    expect(config).toMatchObject({ family: "ACUITY", timeZone: input.timeZone, maxPartySize: null,
      resources: [{ id: "any", timeZone: input.timeZone }] });
    expect(config?.rentals).toEqual([1, 2, 3, 4].map(hours => ({ id: String(100 + hours), durationMinutes: hours * 60,
      calendarIds: ["any"], calendarKind: "OPAQUE_POOLED" })));
    const fetchImpl = mockReads(pooledDays(), pooledLanding());
    const result = await fetchAcuitySimulatorAvailability(pooledInput(durationMinutes), fetchImpl);
    const url = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(url.origin).toBe("https://app.acuityscheduling.com");
    expect(url.pathname).toBe("/api/scheduling/v1/availability/times");
    expect(Object.fromEntries(url.searchParams)).toEqual({ owner: "pool1234", appointmentTypeId: String(100 + durationMinutes / 60),
      calendarId: "any", startDate: input.date, maxDays: "1", timezone: input.timeZone });
    expect(result).toMatchObject({ complete: true, slots: [{ resourceId: "ANY", productId: String(100 + durationMinutes / 60), maxPartySize: null }] });
    expect(result.slots).toHaveLength(1);
    expect(result.slots[0].endsAt.getTime() - result.slots[0].startsAt.getTime()).toBe(durationMinutes * 60_000);
    expect(result.slots[0]).not.toHaveProperty("availableSpots");
    expect(result.slots[0]).not.toHaveProperty("resourceCount");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][1]).toMatchObject({ method: "GET", credentials: "omit", redirect: "manual", cache: "no-store" });
  });
  it.each([
    ["mixed product calendars", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].calendarIDs.push("1234"); }],
    ["duplicate pooled product calendars", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].calendarIDs.push("any"); }],
    ["mixed calendar catalog", (value: ReturnType<typeof pooledBusiness>) => { value.calendars[""].push({ id: "1234", name: "Bay 1", timezone: input.timeZone }); }],
    ["duplicate pooled catalog", (value: ReturnType<typeof pooledBusiness>) => { value.calendars[""].push({ ...value.calendars[""][0] }); }],
    ["unknown pool label", (value: ReturnType<typeof pooledBusiness>) => { value.calendars[""][0].name = "Other resource"; }],
    ["nonempty synthetic timezone", (value: ReturnType<typeof pooledBusiness>) => { value.calendars[""][0].timezone = input.timeZone; }],
    ["foreign synthetic timezone", (value: ReturnType<typeof pooledBusiness>) => { value.calendars[""][0].timezone = "America/Chicago"; }],
    ["missing synthetic timezone", (value: ReturnType<typeof pooledBusiness>) => { delete (value.calendars[""][0] as Partial<{ timezone: string }>).timezone; }],
    ["invalid business timezone", (value: ReturnType<typeof pooledBusiness>) => { value.timezone = "Not/AZone"; }],
    ["foreign business timezone", (value: ReturnType<typeof pooledBusiness>) => { value.timezone = "America/Chicago"; }],
    ["padding before", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].paddingBefore = 5; }],
    ["padding after", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].paddingAfter = 5; }],
    ["missing padding", (value: ReturnType<typeof pooledBusiness>) => { delete (value.appointmentTypes[""][0] as Partial<{ paddingAfter: number }>).paddingAfter; }],
    ["duration label mismatch", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].name = "Simulator Booking 2 Hours"; }],
    ["lesson", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].name = "Simulator Booking 1 Hour Lesson"; }],
    ["member", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].name = "Simulator Booking 1 Hour Members"; }],
    ["quantity", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].canChooseQuantity = true; }],
    ["class", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].classSize = 6; }],
    ["private", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].private = true; }],
    ["inactive", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][0].active = false; }],
    ["duplicate requested duration", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""].push({ ...value.appointmentTypes[""][0], id: 999 }); }],
    ["duplicate product ID", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][1].id = value.appointmentTypes[""][0].id; }],
    ["other rental has mixed identity", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][1].calendarIDs = ["999"]; }],
    ["longer rental has mixed identity", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][5].calendarIDs = ["999"]; }],
    ["longer rental has padding", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][5].paddingAfter = 30; }],
    ["longer rental has mismatched duration", (value: ReturnType<typeof pooledBusiness>) => { value.appointmentTypes[""][5].duration = 300; }],
    ["wrong tenant", (value: ReturnType<typeof pooledBusiness>) => { value.ownerKey = "anotherowner"; }],
  ] as const)("rejects %s before reading availability", async (_label, mutate) => {
    const value = pooledBusiness(); mutate(value);
    const projection = projectAcuityPublicConfiguration(pooledLanding(value), pooledUrl);
    // A different valid business timezone is rejected against the execution's
    // trusted context, rather than against an invented parser-side timezone.
    if (["lesson", "member", "quantity", "class", "private", "inactive"].includes(_label)) {
      expect(Boolean(projection?.rentals.some(row => row.id === "101"))).toBe(false);
    } else if (_label !== "foreign business timezone") expect(projection).toBeUndefined();
    const fetchImpl = mockReads(pooledDays(), pooledLanding(value));
    await expect(fetchAcuitySimulatorAvailability(pooledInput(), fetchImpl)).rejects.toBeInstanceOf(SimulatorAvailabilityError);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each([
    {}, { "2026-10-11": [] }, { "2026-10-10": [], "2026-10-14": [] },
    { "2026-10-10": [], "2026-02-30": [] }, { "2026-10-10": [{ time: "2026-10-12T10:00:00-0400", slotsAvailable: 1 }] },
    { "2026-10-10": [{ time: "2026-10-10T10:00:00-0500", slotsAvailable: 1 }] },
    { "2026-10-10": [{ time: "2026-10-10T10:00:00-0400", slotsAvailable: 1, unknown: true }] },
    { "2026-10-10": [], "2026-10-11": [] },
  ])("rejects incomplete or malformed exact-day pooled evidence instead of EMPTY", async payload => {
    await expect(fetchAcuitySimulatorAvailability(pooledInput(), mockReads(payload, pooledLanding()))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
  it("accepts only an explicitly present empty requested pool", async () => {
    const payload = { "2026-10-10": [] };
    expect((await fetchAcuitySimulatorAvailability(pooledInput(), mockReads(payload, pooledLanding()))).slots).toEqual([]);
  });
  it("validates published five/six-hour rentals without expanding supported execution duration", async () => {
    const value = pooledBusiness();
    expect(value.appointmentTypes[""].map(row => row.duration)).toEqual([60, 120, 180, 240, 300, 360]);
    expect(projectAcuityPublicConfiguration(pooledLanding(value), pooledUrl)?.rentals.map(row => row.durationMinutes)).toEqual([60, 120, 180, 240]);
    const fetchImpl = mockReads(pooledDays(), pooledLanding(value));
    await expect(fetchAcuitySimulatorAvailability(pooledInput(300), fetchImpl)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("closed public configuration rejection diagnostics", () => {
  it.each([30, 60, 90, 120])("recognizes the observed %i Minute Simulator Reservation label without changing named resource or duration proof", async durationMinutes => {
    const value = business();
    value.appointmentTypes[""] = [{ ...value.appointmentTypes[""][0], name: `${durationMinutes} Minute Simulator Reservation`, duration: durationMinutes }];
    const config = projectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl);
    expect(config?.rentals).toEqual([{ id: "73234482", durationMinutes, calendarIds: ["11388341", "11402955"] }]);
    const fetch = mockReads(undefined, landing(value));
    const result = await fetchAcuitySimulatorAvailability({ ...input, durationMinutes,
      offering: { ...input.offering, supportedDurationsMinutes: [durationMinutes],
        providerMetadata: { ownerKey: "2991fba2", rentalProductIds: ["73234482"] } } }, fetch);
    expect(result.complete).toBe(true);
    expect(result.slots[0].endsAt.getTime() - result.slots[0].startsAt.getTime()).toBe(durationMinutes * 60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(["Simulator Reservation Lesson", "League Simulator Reservation", "Member Simulator Reservation",
    "Simulator Reservation Fitting", "Simulator Reservation Handicap", "Reservation", "Simulator Reservationless"])(
    "does not classify excluded or uncorroborated %s as a rental", name => {
      const value = business(); value.appointmentTypes[""] = [{ ...value.appointmentTypes[""][0], name }];
      expect(inspectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl)?.configurationDiagnostic?.contractField).toBe("RENTAL_IDENTITY");
    });
  it("keeps public catalog, requested duration and calendar identity fences for reservation-labelled rentals", async () => {
    const value = business(); value.appointmentTypes[""] = [{ ...value.appointmentTypes[""][0], name: "60 Minute Simulator Reservation" }];
    for (const flags of [{ private: true }, { active: false }, { type: "class" }, { classSize: 4 }, { canChooseQuantity: true }, { duration: 300 }]) {
      const changed = { ...value, appointmentTypes: { "": [{ ...value.appointmentTypes[""][0], ...flags }] } };
      expect(inspectAcuityPublicConfiguration(`<script>var BUSINESS = ${JSON.stringify(changed)};</script>`, input.offering.bookingUrl)?.configurationDiagnostic?.contractField).toBe("RENTAL_IDENTITY");
    }
    const fetch = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability(input, fetch)).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
    expect(fetch).toHaveBeenCalledOnce();
    value.calendars["X-Golf Stratford"][0].name = "Unverified room";
    expect(inspectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl)?.configurationDiagnostic?.contractField).toBe("RESOURCE_IDENTITY");
  });
  it.each(["https://app.acuityscheduling.com", "https://syntheticvenue.as.me"])("preserves the exact embedded reference on the canonical %s schedule", async origin => {
    const bookingUrl = `${origin}/schedule/2991fba2?ref=embedded_csp`;
    expect(isAcuityPublicBookingUrl(bookingUrl)).toBe(true);
    expect(projectAcuityPublicConfiguration(landing(), bookingUrl)?.ownerKey).toBe("2991fba2");
    const fetch = mockReads();
    expect((await fetchAcuitySimulatorAvailability({ ...input, offering: { ...input.offering, bookingUrl } }, fetch)).complete).toBe(true);
    expect(String(fetch.mock.calls[0][0])).toBe(bookingUrl);
    expect(new URL(String(fetch.mock.calls[1][0])).searchParams.has("ref")).toBe(false);
  });
  it.each(["ref=other", "ref=", "ref=embedded_csp&ref=embedded_csp", "ref=embedded_csp&calendarId=1234",
    "ref=embedded_csp&appointmentType=1234", "ref=embedded_csp&token=private", "REF=embedded_csp", "owner=1234&ref=embedded_csp"])(
    "keeps unreviewed query %s rejected before provider I/O", async query => {
      const bookingUrl = `${input.offering.bookingUrl}?${query}`;
      expect(isAcuityPublicBookingUrl(bookingUrl)).toBe(false);
      expect(projectAcuityPublicConfiguration(landing(), bookingUrl)).toBeUndefined();
      const fetch = mockReads();
      await expect(fetchAcuitySimulatorAvailability({ ...input, offering: { ...input.offering, bookingUrl } }, fetch)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
      expect(fetch).not.toHaveBeenCalled();
    });
  it("does not let the embed marker authorize another tenant or incomplete resource configuration", async () => {
    const url = `${input.offering.bookingUrl}?ref=embedded_csp`;
    const value = business(); value.ownerKey = "differentowner";
    expect(inspectAcuityPublicConfiguration(landing(value), url)?.configurationDiagnostic?.contractField).toBe("SETTINGS");
    const fetch = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability({ ...input, offering: { ...input.offering, bookingUrl: url } }, fetch)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(fetch).toHaveBeenCalledOnce();
    const missing = business(); missing.calendars = { "": [] } as unknown as typeof missing.calendars;
    expect(inspectAcuityPublicConfiguration(landing(missing), url)?.configurationDiagnostic?.contractField).toBe("RESOURCE_IDENTITY");
  });
  function shortRental() {
    const value = business();
    value.appointmentTypes[""] = [{ ...value.appointmentTypes[""][0], name: "1.5 Hour Sim Rental", duration: 90 }];
    return value;
  }
  it("recognizes an exact duration-labelled Sim Rental while retaining named bay identity", async () => {
    const value = shortRental();
    const config = projectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl);
    expect(config?.rentals).toEqual([{ id: "73234482", durationMinutes: 90, calendarIds: ["11388341", "11402955"] }]);
    const fetch = mockReads(undefined, landing(value));
    const result = await fetchAcuitySimulatorAvailability({ ...input, durationMinutes: 90,
      offering: { ...input.offering, supportedDurationsMinutes: [90] } }, fetch);
    expect(result.complete).toBe(true);
    expect(result.slots[0].endsAt.getTime() - result.slots[0].startsAt.getTime()).toBe(90 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(["Sim Rental", "1 Hour Sim Rental", "1.5 Hour Sim Card Rental", "1.5 Hour Flight Sim Rental",
    "1.5 Hour Sim Rental Lesson", "1.5 Hour Sim Rental Members Only", "<span>1.5 Hour Sim Rental</span>"])(
    "keeps uncorroborated or mismatched abbreviated product %s rejected", async name => {
      const value = shortRental(); value.appointmentTypes[""][0].name = name;
      expect(inspectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl)?.configurationDiagnostic?.contractField).toBe("RENTAL_IDENTITY");
      const fetch = mockReads(undefined, landing(value));
      await expect(fetchAcuitySimulatorAvailability({ ...input, durationMinutes: 90,
        offering: { ...input.offering, supportedDurationsMinutes: [90] } }, fetch)).rejects.toBeInstanceOf(Error);
      expect(fetch).toHaveBeenCalledOnce();
    });
  it("does not let an abbreviated rental authorize a non-bay resource or a one-hour request", async () => {
    const value = shortRental();
    const fetch = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability({ ...input, durationMinutes: 60 }, fetch)).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
    expect(fetch).toHaveBeenCalledOnce();
    value.calendars["X-Golf Stratford"][0].name = "Unverified room";
    expect(inspectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl)?.configurationDiagnostic?.contractField).toBe("RESOURCE_IDENTITY");
  });
  it.each([
    ["empty rental calendars", "RENTAL_CALENDARS_INVALID"],
    ["malformed calendar catalog", "CALENDAR_CATALOG_INVALID"],
    ["missing calendar", "CALENDAR_MATCH_AMBIGUOUS"],
    ["duplicate calendar", "CALENDAR_MATCH_AMBIGUOUS"],
    ["unknown name", "CALENDAR_NAME_UNVERIFIED", "OTHER"],
    ["missing name", "CALENDAR_NAME_UNVERIFIED", "MISSING_OR_INVALID"],
    ["invalid name", "CALENDAR_NAME_UNVERIFIED", "MISSING_OR_INVALID"],
    ["venue name", "CALENDAR_NAME_UNVERIFIED", "VENUE_NAME"],
    ["timezone mismatch", "CALENDAR_TIMEZONE_MISMATCH"],
  ])("reports %s while preserving runtime rejection and avoiding an availability read", async (mode, reason, calendarNameKind) => {
    const value = business(), first = value.calendars["X-Golf Stratford"][0];
    if (mode === "empty rental calendars") value.appointmentTypes[""][0].calendarIDs = [];
    if (mode === "malformed calendar catalog") value.calendars = null as unknown as typeof value.calendars;
    if (mode === "missing calendar") value.calendars["X-Golf Stratford"] = [];
    if (mode === "duplicate calendar") value.calendars["X-Golf Stratford"].push({ ...first });
    if (mode === "unknown name") first.name = "Private-name secret@example.test";
    if (mode === "missing name") first.name = undefined as unknown as string;
    if (mode === "invalid name") first.name = "<span>Private-name secret@example.test</span>";
    if (mode === "venue name") { Object.assign(value, { name: "Private-name secret@example.test" }); first.name = "Private-name secret@example.test"; }
    if (mode === "timezone mismatch") first.timezone = "America/Chicago";
    const diagnostic = inspectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl)?.configurationDiagnostic;
    expect(diagnostic).toEqual({ phase: "CONFIG", reason: "PUBLIC_PROVIDER_CONFIG_REJECTED", publicProviderFamily: "ACUITY",
      contractField: "RESOURCE_IDENTITY", resourceIdentity: { reason, ...(calendarNameKind ? { calendarNameKind } : {}) } });
    expect(JSON.stringify(diagnostic)).not.toMatch(/Private-name|secret@example|11388341|11402955|America\//u);
    expect(projectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl)).toBeUndefined();
    const fetch = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability({ ...input, durationMinutes: 60 }, fetch)).rejects.toMatchObject({
      code: ["empty rental calendars", "malformed calendar catalog"].includes(mode) ? "SCHEMA_CHANGED" : "INVALID_SOURCE",
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each(["pricing", "calendar"])("keeps aggregate %s rejection separate from named resource checks", async mode => {
    const value = aggregateBusiness();
    if (mode === "pricing") value.description = "Public rental";
    else value.calendars[""][0].name = "Unverified room";
    expect(inspectAcuityPublicConfiguration(landing(value as unknown as ReturnType<typeof business>), aggregateUrl)?.configurationDiagnostic)
      .toMatchObject({ contractField: "RESOURCE_IDENTITY", resourceIdentity: { reason: mode === "pricing"
        ? "AGGREGATE_CORROBORATION_MISSING" : "AGGREGATE_CALENDAR_MISMATCH" } });
    const fetch = mockReads(undefined, landing(value as unknown as ReturnType<typeof business>));
    await expect(fetchAcuitySimulatorAvailability(aggregateInput, fetch)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each(["private", "inactive", "class", "quantity"])("keeps %s abbreviated rentals ineligible", mode => {
    const value = shortRental(), product = value.appointmentTypes[""][0];
    if (mode === "private") product.private = true;
    if (mode === "inactive") product.active = false;
    if (mode === "class") product.classSize = 4;
    if (mode === "quantity") product.canChooseQuantity = true;
    expect(projectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl)).toBeUndefined();
  });
  it.each([
    ["missing configuration", "<h1>Public rental</h1>", "SETTINGS"],
    ["nonliteral configuration", "<script>var BUSINESS = getPrivateConfiguration();</script>", "SETTINGS"],
    ["wrong owner", landing({ ...business(), ownerKey: "wrongowner" }), "SETTINGS"],
    ["nonpublic configuration", landing({ ...business(), includesAdminOnly: true }), "PUBLIC_ACCESS"],
    ["malformed catalog", landing({ ...business(), appointmentTypes: null } as unknown as ReturnType<typeof business>), "CATALOG"],
    ["no recognized rentals", landing({ ...business(), appointmentTypes: { "": [] } }), "RENTAL_IDENTITY"],
    ["unverified resource", landing({ ...business(), calendars: { "": [] } } as unknown as ReturnType<typeof business>), "RESOURCE_IDENTITY"],
  ])("reports %s without exposing source values", (_name, html, contractField) => {
    expect(inspectAcuityPublicConfiguration(html, input.offering.bookingUrl)).toEqual({ configurationDiagnostic: {
      phase: "CONFIG", reason: "PUBLIC_PROVIDER_CONFIG_REJECTED", publicProviderFamily: "ACUITY", contractField,
      ...(contractField === "RESOURCE_IDENTITY" ? { resourceIdentity: { reason: "CALENDAR_MATCH_AMBIGUOUS" } } : {}),
    } });
    expect(projectAcuityPublicConfiguration(html, input.offering.bookingUrl)).toBeUndefined();
  });
  it("retains valid projection and emits no diagnostics for unrelated pages", () => {
    expect(inspectAcuityPublicConfiguration(landing(), input.offering.bookingUrl)).toEqual({ publicConfiguration:
      projectAcuityPublicConfiguration(landing(), input.offering.bookingUrl) });
    expect(inspectAcuityPublicConfiguration(landing(), "https://unrelated.example.test/")).toBeUndefined();
  });
  it("keeps ambiguous rental identity separate from resource validation", () => {
    const value = business();
    value.appointmentTypes[""].push({ ...value.appointmentTypes[""][0] });
    expect(inspectAcuityPublicConfiguration(landing(value), input.offering.bookingUrl)?.configurationDiagnostic?.contractField).toBe("RENTAL_IDENTITY");
  });
});

const aggregateUrl = "https://onegolfhaven.as.me/schedule/a66e63ac";
const aggregateInput: SimulatorAvailabilityInput = { ...input, durationMinutes: 60, partySize: 4,
  offering: { ...input.offering, bookingUrl: aggregateUrl, providerMetadata: { ownerKey: "a66e63ac", rentalProductIds: ["73234482"] },
    maxPartySize: null, supportedDurationsMinutes: [60] } };
function aggregateBusiness() {
  return { id: 34536426, name: "One Golf Haven", ownerKey: "a66e63ac", timezone: "America/New_York", includesAdminOnly: false,
    isExpired: false, description: "<p>Playing Costs are Per Bay: $50 per hour, per bay.</p>",
    calendars: { "": [{ id: 11388341, name: "One Golf Haven", timezone: "America/New_York" }] },
    appointmentTypes: { "": [{ id: 73234482, name: "Golf Time 1 HOUR", duration: 60, active: true, private: false,
      type: "service", classSize: null as number | null, canChooseQuantity: false, calendarIDs: [11388341] }] } };
}
function aggregateDays() {
  return { "2026-10-10": Array.from({ length: 11 }, (_, index) => ({ time: `2026-10-10T${String(index + 11).padStart(2, "0")}:00:00-0400`, slotsAvailable: 5 })) };
}

const venueRentalUrl = "https://app.acuityscheduling.com/schedule/a66e63ac";
function venueRentalBusiness(durationMinutes = 90) {
  const value = aggregateBusiness();
  value.description = "Public simulator rental";
  value.appointmentTypes[""][0].name = `${durationMinutes / 60} Hour Sim Rental`;
  value.appointmentTypes[""][0].duration = durationMinutes;
  return value;
}
function venueRentalInput(durationMinutes = 90): SimulatorAvailabilityInput {
  return { ...aggregateInput, durationMinutes, offering: { ...aggregateInput.offering,
    bookingUrl: venueRentalUrl, supportedDurationsMinutes: [durationMinutes] } };
}

describe("explicit simulator rentals on a venue-named calendar", () => {
  it.each([60, 90, 120, 150, 180, 210, 240])("preserves a published %i-minute rental as opaque provider-computed stock", async durationMinutes => {
    const value = venueRentalBusiness(durationMinutes), requestInput = venueRentalInput(durationMinutes);
    const projected = projectAcuityPublicConfiguration(landing(value), venueRentalUrl);
    expect(projected?.rentals).toEqual([{ id: "73234482", durationMinutes, calendarIds: ["11388341"],
      calendarKind: "OPAQUE_AGGREGATE", aggregateRentalIdentity: "DURATION_LABELLED_SIM_RENTAL" }]);
    expect(simulatorPublicConfigurationSchema.safeParse(projected).success).toBe(true);
    const fetchImpl = mockReads(aggregateDays(), landing(value));
    const result = await fetchAcuitySimulatorAvailability(requestInput, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const request = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(request.origin).toBe("https://app.acuityscheduling.com");
    expect(request.pathname).toBe("/api/scheduling/v1/availability/times");
    expect(request.searchParams.get("calendarId")).toBe("11388341");
    expect(request.searchParams.get("appointmentTypeId")).toBe("73234482");
    expect(fetchImpl.mock.calls[1][1]).toMatchObject({ method: "GET", redirect: "manual", credentials: "omit", cache: "no-store" });
    expect(new Headers(fetchImpl.mock.calls[1][1]?.headers).has("Cookie")).toBe(false);
    expect(new Headers(fetchImpl.mock.calls[1][1]?.headers).has("Authorization")).toBe(false);
    expect(result.slots).toHaveLength(11);
    expect(result.slots.every(slot => slot.resourceId === "ANY" && slot.maxPartySize === null &&
      slot.endsAt.getTime() - slot.startsAt.getTime() === durationMinutes * 60_000)).toBe(true);
    expect(JSON.stringify(projected)).not.toMatch(/One Golf Haven|Public simulator|Hour Sim Rental/u);
  });
  it("does not turn a 90-minute rental into the original one-hour demand", async () => {
    const fetchImpl = mockReads(aggregateDays(), landing(venueRentalBusiness()));
    const requestInput = venueRentalInput();
    await expect(fetchAcuitySimulatorAvailability({ ...requestInput, durationMinutes: 60,
      offering: { ...requestInput.offering, supportedDurationsMinutes: [60, 90] } }, fetchImpl))
      .rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each([
    ["staff calendar", (value: ReturnType<typeof venueRentalBusiness>) => { value.calendars[""][0].name = "Unverified staff"; }],
    ["unsafe venue name", (value: ReturnType<typeof venueRentalBusiness>) => { value.name = "<span>Venue</span>"; value.calendars[""][0].name = value.name; }],
    ["missing venue name", (value: ReturnType<typeof venueRentalBusiness>) => { value.name = ""; }],
    ["calendar timezone", (value: ReturnType<typeof venueRentalBusiness>) => { value.calendars[""][0].timezone = "America/Chicago"; }],
    ["duplicate resource", (value: ReturnType<typeof venueRentalBusiness>) => { value.calendars[""].push({ ...value.calendars[""][0] }); }],
    ["multiple resources", (value: ReturnType<typeof venueRentalBusiness>) => { value.appointmentTypes[""][0].calendarIDs.push(11402955); value.calendars[""].push({ ...value.calendars[""][0], id: 11402955 }); }],
    ["ambiguous rental", (value: ReturnType<typeof venueRentalBusiness>) => { value.appointmentTypes[""].push({ ...value.appointmentTypes[""][0], id: 73234483 }); }],
    ["mismatched duration", (value: ReturnType<typeof venueRentalBusiness>) => { value.appointmentTypes[""][0].name = "1 Hour Sim Rental"; }],
    ["lesson label", (value: ReturnType<typeof venueRentalBusiness>) => { value.appointmentTypes[""][0].name = "1.5 Hour Sim Rental Lesson"; }],
    ["private rental", (value: ReturnType<typeof venueRentalBusiness>) => { value.appointmentTypes[""][0].private = true; }],
    ["inactive rental", (value: ReturnType<typeof venueRentalBusiness>) => { value.appointmentTypes[""][0].active = false; }],
    ["class rental", (value: ReturnType<typeof venueRentalBusiness>) => { value.appointmentTypes[""][0].classSize = 4; }],
    ["quantity rental", (value: ReturnType<typeof venueRentalBusiness>) => { value.appointmentTypes[""][0].canChooseQuantity = true; }],
    ["wrong owner", (value: ReturnType<typeof venueRentalBusiness>) => { value.ownerKey = "other123"; }],
    ["admin-only tenant", (value: ReturnType<typeof venueRentalBusiness>) => { value.includesAdminOnly = true; }],
  ] as const)("rejects %s before requesting availability", async (_label, mutate) => {
    const value = venueRentalBusiness(); mutate(value);
    expect(projectAcuityPublicConfiguration(landing(value), venueRentalUrl)).toBeUndefined();
    const fetchImpl = mockReads(aggregateDays(), landing(value));
    await expect(fetchAcuitySimulatorAvailability(venueRentalInput(), fetchImpl)).rejects.toBeInstanceOf(Error);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it("requires the new source identity marker for fractional-hour aggregates", () => {
    const projected = projectAcuityPublicConfiguration(landing(venueRentalBusiness()), venueRentalUrl);
    if (!projected) throw new Error("Missing synthetic venue rental.");
    const rental = { ...projected.rentals[0] }; delete rental.aggregateRentalIdentity;
    expect(simulatorPublicConfigurationSchema.safeParse({ ...projected, rentals: [rental] }).success).toBe(false);
    expect(simulatorPublicConfigurationSchema.safeParse({ ...projected,
      rentals: [{ ...projected.rentals[0], calendarKind: undefined }] }).success).toBe(false);
    expect(projectAcuityPublicConfiguration(landing(venueRentalBusiness(30)), venueRentalUrl)).toBeUndefined();
  });
});

describe("Acuity public simulator availability", () => {
  it("uses the exact tenant calendar and witnessed selected-day public mode for an opaque aggregate rental", async () => {
    const value = aggregateBusiness();
    const projected = projectAcuityPublicConfiguration(landing(value), aggregateUrl);
    expect(projected).toMatchObject({ family: "ACUITY", ownerKey: "a66e63ac", maxPartySize: null,
      rentals: [{ id: "73234482", durationMinutes: 60, calendarIds: ["11388341"], calendarKind: "OPAQUE_AGGREGATE" }],
      resources: [{ id: "11388341", timeZone: "America/New_York" }] });
    expect(JSON.stringify(projected)).not.toMatch(/One Golf Haven|Playing Costs|\$50|Golf Time/u);
    const fetchImpl = mockReads(aggregateDays(), landing(value));
    const result = await fetchAcuitySimulatorAvailability(aggregateInput, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const request = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(request.origin).toBe("https://onegolfhaven.as.me");
    expect(request.pathname).toBe("/api/scheduling/v1/availability/times");
    expect([...request.searchParams]).toEqual([["owner", "a66e63ac"], ["appointmentTypeId", "73234482"],
      ["calendarId", "11388341"], ["startDate", "2026-10-10"], ["maxDays", "1"], ["timezone", "America/New_York"]]);
    expect(fetchImpl.mock.calls[1][1]).toMatchObject({ method: "GET", redirect: "manual", cache: "no-store" });
    expect(new Headers(fetchImpl.mock.calls[1][1]?.headers).has("Cookie")).toBe(false);
    expect(new Headers(fetchImpl.mock.calls[1][1]?.headers).has("Authorization")).toBe(false);
    expect(result.slots).toHaveLength(11);
    expect(new Set(result.slots.map(slot => slot.startsAt.toISOString())).size).toBe(11);
    expect(result.slots.every(slot => slot.resourceId === "ANY" && slot.maxPartySize === null &&
      slot.endsAt.getTime() - slot.startsAt.getTime() === 60 * 60_000)).toBe(true);
    const inWindow = filterSimulatorSessionsForSearch({ date: "2026-10-10", startTime: "09:00", endTime: "18:00",
      durationMinutes: 60, preferredOfferings: [{ offeringId: aggregateInput.offering.id }] },
    result.slots.map(slot => ({ ...slot, startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt.toISOString() })), aggregateInput.timeZone);
    expect(inWindow).toHaveLength(7);
    expect(inWindow.at(-1)?.startsAt).toBe("2026-10-10T21:00:00.000Z");
    expect(inWindow).not.toContainEqual(expect.objectContaining({ startsAt: "2026-10-10T22:00:00.000Z" }));
  });
  it("accepts only bounded case and whitespace normalization of the exact venue calendar name", async () => {
    const value = aggregateBusiness(); value.calendars[""][0].name = "  ONE   GOLF HAVEN  ";
    value.appointmentTypes[""][0].name = "  GOLF   TIME  1   HOUR  ";
    expect(projectAcuityPublicConfiguration(landing(value), aggregateUrl)?.rentals[0].calendarKind).toBe("OPAQUE_AGGREGATE");
    expect((await fetchAcuitySimulatorAvailability(aggregateInput, mockReads(aggregateDays(), landing(value)))).slots).toHaveLength(11);
  });
  it("rejects contradictory typed aggregate markers while legacy Bay rows remain valid", () => {
    const projected = projectAcuityPublicConfiguration(landing(aggregateBusiness()), aggregateUrl);
    if (!projected) throw new Error("Missing synthetic aggregate projection.");
    expect(simulatorPublicConfigurationSchema.safeParse({ ...projected,
      rentals: [{ ...projected.rentals[0], durationMinutes: 90 }] }).success).toBe(false);
    expect(simulatorPublicConfigurationSchema.safeParse({ ...projected,
      rentals: [{ ...projected.rentals[0], calendarIds: ["11388341", "11402955"] }],
      resources: [...projected.resources, { id: "11402955", timeZone: projected.timeZone }] }).success).toBe(false);
    const named = projectAcuityPublicConfiguration(landing(business()), input.offering.bookingUrl);
    expect(named?.rentals[0]).not.toHaveProperty("calendarKind");
    expect(named?.rentals[0].calendarIds).toHaveLength(2);
  });
  it.each([
    ["missing per-bay context", (value: ReturnType<typeof aggregateBusiness>) => { value.description = "Public hourly golf rentals."; }],
    ["missing hourly context", (value: ReturnType<typeof aggregateBusiness>) => { value.description = "Playing Costs are Per Bay."; }],
    ["comment-only pricing", (value: ReturnType<typeof aggregateBusiness>) => { value.description = "<p>Public golf.</p><!-- Playing Costs are Per Bay: per hour, per bay. -->"; }],
    ["script-only pricing", (value: ReturnType<typeof aggregateBusiness>) => { value.description = "<p>Public golf.</p><script>Playing Costs are Per Bay: per hour, per bay.</script>"; }],
    ["style-only pricing", (value: ReturnType<typeof aggregateBusiness>) => { value.description = "<p>Public golf.</p><style>Playing Costs are Per Bay: per hour, per bay.</style>"; }],
    ["split per-person pricing", (value: ReturnType<typeof aggregateBusiness>) => { value.description = "Playing Costs are Per Bay. Prices per hour per person. Storage costs per bay per day."; }],
    ["member-only context", (value: ReturnType<typeof aggregateBusiness>) => { value.description += " Members only."; }],
    ["lesson context", (value: ReturnType<typeof aggregateBusiness>) => { value.description += " Golf lessons."; }],
    ["blank business name", (value: ReturnType<typeof aggregateBusiness>) => { value.name = " "; }],
    ["truncated business name", (value: ReturnType<typeof aggregateBusiness>) => { value.name = "A".repeat(121); }],
    ["different calendar name", (value: ReturnType<typeof aggregateBusiness>) => { value.calendars[""][0].name = "One Golf Haven Annex"; }],
    ["different calendar timezone", (value: ReturnType<typeof aggregateBusiness>) => { value.calendars[""][0].timezone = "America/Chicago"; }],
    ["two linked calendars", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].calendarIDs = [11388341, 11388342]; }],
    ["duplicate linked calendars", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].calendarIDs = [11388341, 11388341]; }],
    ["duplicate calendar record", (value: ReturnType<typeof aggregateBusiness>) => { value.calendars[""].push({ ...value.calendars[""][0] }); }],
    ["name-duration mismatch", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].name = "Golf Time 2 HOUR"; }],
    ["lesson product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].name = "Golf Lesson 1 HOUR"; }],
    ["fitting product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].name = "Golf Fitting 1 HOUR"; }],
    ["league product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].name = "Golf League 1 HOUR"; }],
    ["member product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].name = "Member Golf Time 1 HOUR"; }],
    ["private product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].private = true; }],
    ["inactive product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].active = false; }],
    ["class product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].classSize = 6; }],
    ["quantity product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""][0].canChooseQuantity = true; }],
    ["ambiguous product", (value: ReturnType<typeof aggregateBusiness>) => { value.appointmentTypes[""].push({ ...value.appointmentTypes[""][0], id: 73234483 }); }],
    ["wrong owner", (value: ReturnType<typeof aggregateBusiness>) => { value.ownerKey = "other123"; }],
    ["wrong timezone", (value: ReturnType<typeof aggregateBusiness>) => { value.timezone = "America/Chicago"; }],
    ["expired scheduler", (value: ReturnType<typeof aggregateBusiness>) => { value.isExpired = true; }],
    ["admin-only scheduler", (value: ReturnType<typeof aggregateBusiness>) => { value.includesAdminOnly = true; }],
  ] as Array<[string, (value: ReturnType<typeof aggregateBusiness>) => void]>)
  ("rejects aggregate %s before the availability request and from public projection", async (_label, mutate) => {
    const value = aggregateBusiness(); mutate(value);
    expect(projectAcuityPublicConfiguration(landing(value), aggregateUrl)).toBeUndefined();
    const fetchImpl = mockReads(aggregateDays(), landing(value));
    await expect(fetchAcuitySimulatorAvailability(aggregateInput, fetchImpl)).rejects.toBeInstanceOf(Error);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("does not read a tenant aggregate if the reviewed product ID is stale", async () => {
    const fetchImpl = mockReads(aggregateDays(), landing(aggregateBusiness()));
    await expect(fetchAcuitySimulatorAvailability({ ...aggregateInput, offering: { ...aggregateInput.offering,
      providerMetadata: { ownerKey: "a66e63ac", rentalProductIds: ["99999999"] } } }, fetchImpl)).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["absent requested date", {}],
    ["missing requested date", { "2026-10-11": [] }],
    ["null requested date", { "2026-10-10": null }],
    ["foreign fifth date", { ...aggregateDays(), "2026-10-14": [] }],
    ["malformed date key", { "2026-10-10": [], "2026-10-0x": [] }],
    ["additional adjacent day", { "2026-10-10": [], "2026-10-11": [] }],
    ["mismatched local date", { "2026-10-10": [{ time: "2026-10-11T11:00:00-0400", slotsAvailable: 5 }] }],
    ["wrong timezone offset", { "2026-10-10": [{ time: "2026-10-10T11:00:00-0500", slotsAvailable: 5 }] }],
    ["negative count", { "2026-10-10": [{ time: "2026-10-10T11:00:00-0400", slotsAvailable: -1 }] }],
    ["selected string count", { "2026-10-10": [{ time: "2026-10-10T11:00:00-0400", slotsAvailable: "5" }] }],
    ["unrecognized row field", { "2026-10-10": [{ time: "2026-10-10T11:00:00-0400", slotsAvailable: 5, private: true }] }],
  ])("rejects aggregate %s", async (_label, payload) => {
    await expect(fetchAcuitySimulatorAvailability(aggregateInput, mockReads(payload, landing(aggregateBusiness()))))
      .rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
  it("deduplicates one opaque start and discards zero inventory without multiplying the public count", async () => {
    const time = "2026-10-10T11:00:00-0400";
    const payload = { "2026-10-10": [{ time, slotsAvailable: 5 }, { time, slotsAvailable: 5 },
      { time: "2026-10-10T12:00:00-0400", slotsAvailable: 0 }] };
    const result = await fetchAcuitySimulatorAvailability(aggregateInput, mockReads(payload, landing(aggregateBusiness())));
    expect(result.slots).toHaveLength(1);
    expect(result.slots[0]).toMatchObject({ resourceId: "ANY", maxPartySize: null, productId: "73234482" });
    expect(result.slots[0]).not.toHaveProperty("availableSpots");
  });
  it("rejects a tenant calendar destination redirect without accepting its body", async () => {
    const redirected = new Response(JSON.stringify(aggregateDays()), { headers: { "content-type": "application/json" } });
    Object.defineProperty(redirected, "url", { value: "https://other.as.me/api/scheduling/v1/availability/times" });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(landing(aggregateBusiness()), { headers: { "content-type": "text/html" } }))
      .mockResolvedValueOnce(redirected);
    await expect(fetchAcuitySimulatorAvailability(aggregateInput, fetchImpl)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
  });
  it("uses the published owner key and exact full-duration product with official pooled read", async () => {
    const fetchImpl = mockReads();
    const result = await fetchSimulatorAvailability(input, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0][0])).toBe(input.offering.bookingUrl);
    expect(String(fetchImpl.mock.calls[1][0])).toBe("https://app.acuityscheduling.com/api/scheduling/v1/availability/times?owner=2991fba2&calendarId=any&appointmentTypeId=73234480&startDate=2026-10-10&timezone=America%2FNew_York");
    for (const [, request] of fetchImpl.mock.calls) {
      expect(request).toMatchObject({ method: "GET", redirect: "manual", cache: "no-store" });
      expect(request?.body).toBeUndefined();
      expect(new Headers(request?.headers).has("Cookie")).toBe(false);
      expect(new Headers(request?.headers).has("Authorization")).toBe(false);
    }
    expect(result.slots).toEqual([{ sourceId: "acuity:xgolf-offering:73234480:2026-10-10T12:00:00.000Z", offeringId: "xgolf-offering", resourceId: "ANY", productId: "73234480", startsAt: new Date("2026-10-10T12:00:00Z"), endsAt: new Date("2026-10-10T14:00:00Z"), maxPartySize: 6, bookingUrl: input.offering.bookingUrl }]);
    expect(result.slots[0]).not.toHaveProperty("price");
    expect(result.slots[0]).not.toHaveProperty("availableSpots");
  });
  it("accepts an exact public tenant scheduler while keeping the provider API and rental guards", async () => {
    const bookingUrl = "https://onegolfhaven.as.me/schedule/a66e63ac";
    const offering = { ...input.offering, bookingUrl, providerMetadata: { ownerKey: "a66e63ac", rentalProductIds: ["73234482", "73234480"] } };
    const value = business(); value.ownerKey = "a66e63ac";
    const fetchImpl = mockReads(undefined, landing(value));
    expect(isAcuityPublicBookingUrl(bookingUrl)).toBe(true);
    const result = await fetchAcuitySimulatorAvailability({ ...input, offering }, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0][0])).toBe(bookingUrl);
    expect(new URL(String(fetchImpl.mock.calls[1][0])).origin).toBe("https://app.acuityscheduling.com");
    expect(result.slots[0].bookingUrl).toBe(bookingUrl);
    value.appointmentTypes[""][1].name = "Golf Time 2 HOUR";
    await expect(fetchAcuitySimulatorAvailability({ ...input, offering }, mockReads(undefined, landing(value)))).rejects.toMatchObject({ code: "INVALID_SOURCE" });
  });
  it("requests the independent one-hour product rather than joining shorter starts", async () => {
    const fetchImpl = mockReads();
    const result = await fetchAcuitySimulatorAvailability({ ...input, durationMinutes: 60 }, fetchImpl);
    expect(new URL(String(fetchImpl.mock.calls[1][0])).searchParams.get("appointmentTypeId")).toBe("73234482");
    expect(result.slots[0].endsAt.toISOString()).toBe("2026-10-10T13:00:00.000Z");
  });
  it("does not derive 90 minutes from an add-on or combine separate resource calendars", async () => {
    const fetchImpl = mockReads();
    await expect(fetchAcuitySimulatorAvailability({ ...input, durationMinutes: 90, offering: { ...input.offering, supportedDurationsMinutes: [90] } }, fetchImpl)).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("uses the lower live capacity and keeps the saved conservative capacity", async () => {
    const value = business(); value.description = "Up to 4 Players Per Bay";
    const result = await fetchAcuitySimulatorAvailability({ ...input, partySize: 4 }, mockReads(undefined, landing(value)));
    expect(result.slots[0].maxPartySize).toBe(4);
    expect((await fetchAcuitySimulatorAvailability(input, mockReads(undefined, landing(value)))).slots[0].maxPartySize).toBe(4);
  });
  it.each([
    "https://xgolfstratford.as.me/", "https://app.acuityscheduling.com.attacker.example/schedule/2991fba2", "http://app.acuityscheduling.com/schedule/2991fba2", "https://user:pass@app.acuityscheduling.com/schedule/2991fba2", "https://app.acuityscheduling.com/schedule.php?owner=34536426", "https://app.acuityscheduling.com/schedule/2991fba2?calendarId=11388341", "https://app.acuityscheduling.com/api/scheduling/v1/appointments", "https://app.acuityscheduling.com/schedule/2991fba2#reserve",
    "http://onegolfhaven.as.me/schedule/a66e63ac", "https://onegolfhaven.as.me.attacker.example/schedule/a66e63ac", "https://a.b.as.me/schedule/a66e63ac", "https://-bad.as.me/schedule/a66e63ac", "https://onegolfhaven.as.me/schedule/a66e63ac/", "https://onegolfhaven.as.me/schedule/a66e63ac?owner=other", "https://onegolfhaven.as.me/schedule/a66e63ac#book", "https://onegolfhaven.as.me/appointments"
  ])("rejects unsafe, legacy or wrong-tenant source before fetching: %s", async (bookingUrl) => {
    expect(isAcuityPublicBookingUrl(bookingUrl)).toBe(false);
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(fetchAcuitySimulatorAvailability({ ...input, offering: { ...input.offering, bookingUrl } }, fetchImpl)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each([
    { ownerKey: "34536426", rentalProductIds: ["73234480"] }, { ownerKey: "2991fba2", rentalProductIds: [] }, { ownerKey: "2991fba2", rentalProductIds: ["73234480", "73234480"] }, { ownerKey: "2991fba2", rentalProductIds: ["https://other.example"] }
  ])("requires exact reviewed tenant and rental IDs", async (providerMetadata) => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(fetchAcuitySimulatorAvailability({ ...input, offering: { ...input.offering, providerMetadata } }, fetchImpl)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each([
    ["tenant", (value: ReturnType<typeof business>) => { value.ownerKey = "b43d0eea"; }],
    ["timezone", (value: ReturnType<typeof business>) => { value.timezone = "America/Chicago"; }],
    ["admin scheduler", (value: ReturnType<typeof business>) => { value.includesAdminOnly = true; }],
    ["paused scheduler", (value: ReturnType<typeof business>) => { value.isExpired = true; }],
    ["league product", (value: ReturnType<typeof business>) => { value.appointmentTypes[""][1].name = "Simulator League Booking"; }],
    ["unknown bay", (value: ReturnType<typeof business>) => { value.appointmentTypes[""][1].calendarIDs = [999]; }],
    ["lesson resource", (value: ReturnType<typeof business>) => { value.calendars["X-Golf Stratford"][1].name = "Lesson Room"; }],
    ["resource timezone", (value: ReturnType<typeof business>) => { value.calendars["X-Golf Stratford"][1].timezone = "America/Chicago"; }]
  ])("rejects changed public %s before the availability request", async (_label, mutate) => {
    const value = business(); mutate(value);
    const fetchImpl = mockReads(undefined, landing(value));
    await expect(fetchAcuitySimulatorAvailability(input, fetchImpl)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("keeps a public bay session when group capacity is unknown", async () => {
    const value = business(); value.description = "Book your bay";
    const result = await fetchAcuitySimulatorAvailability({ ...input, offering: { ...input.offering, maxPartySize: null } }, mockReads(undefined, landing(value)));
    expect(result.slots[0].maxPartySize).toBeNull();
  });
  it.each(["private", "inactive", "class"])('rejects a reviewed rental that becomes %s', async (kind) => {
    const value = business();
    if (kind === "private") value.appointmentTypes[""][1].private = true;
    if (kind === "inactive") value.appointmentTypes[""][1].active = false;
    if (kind === "class") value.appointmentTypes[""][1].type = "class";
    await expect(fetchAcuitySimulatorAvailability(input, mockReads(undefined, landing(value)))).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
  });
  it("rejects duplicate matching duration products rather than choosing a lesson or alternate rental", async () => {
    const value = business(); value.appointmentTypes[""][0].duration = 120;
    await expect(fetchAcuitySimulatorAvailability(input, mockReads(undefined, landing(value)))).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
  });
  it.each([{}, { "2026-10-10": [] }, { "2026-10-10": [{ time: "2026-10-10T08:00:00-0400", slotsAvailable: 0 }] }])("accepts a bounded complete empty observation", async (payload) => {
    expect((await fetchAcuitySimulatorAvailability(input, mockReads(payload))).slots).toEqual([]);
  });
  it.each([
    { "2026-10-11": [] }, { "2026-10-10": null }, { "2026-10-10": [{ time: "2026-10-10T08:00:00-0500", slotsAvailable: 1 }] }, { "2026-10-10": [{ time: "2026-10-10T08:00:00+99:99", slotsAvailable: 1 }] }, { "2026-10-10": [{ time: "2026-10-10T08:00:00-0400", slotsAvailable: -1 }] }, { times: [] }
  ])("rejects foreign dates, invalid offsets and changed response shapes", async (payload) => {
    await expect(fetchAcuitySimulatorAvailability(input, mockReads(payload))).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
  it("parses inert public JSON and never evaluates script assignments", async () => {
    const fetchImpl = mockReads(undefined, "<script>var BUSINESS = (() => { throw new Error('must not execute') })();</script>");
    await expect(fetchAcuitySimulatorAvailability(input, fetchImpl)).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 302, 429])("preserves observed HTTP %s without guessing membership/account access", async (status) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("provider-body", { status }));
    await expect(fetchAcuitySimulatorAvailability(input, fetchImpl)).rejects.toMatchObject({ code: "HTTP_ERROR", httpStatus: status, retryable: status === 429 });
  });
  it("sanitizes public transport failures", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error("private transport detail"));
    await expect(fetchAcuitySimulatorAvailability(input, fetchImpl)).rejects.toMatchObject({ code: "HTTP_ERROR", message: "The public simulator calendar could not be reached", retryable: true });
  });
  it.each([
    new SimulatorAvailabilityError("INVALID_SOURCE", "controller identity rejected"),
    new SimulatorAvailabilityError("HTTP_ERROR", "controller HTTP failure", true, 503),
  ])("preserves exact typed controller errors from an injected public read", async error => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(error);
    await expect(fetchAcuitySimulatorAvailability(input, fetchImpl)).rejects.toBe(error);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it("does not grant typed-error authority to lookalike or mutated transport exceptions", async () => {
    const fake = Object.assign(new Error("secret transport detail"), { code: "INVALID_SOURCE", retryable: false, httpStatus: 503 });
    const mutated = new SimulatorAvailabilityError("INVALID_SOURCE", "secret transport detail");
    Object.defineProperty(mutated, "code", { value: "UNKNOWN_PRIVATE_CODE" });
    for (const error of [fake, mutated]) {
      const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(error);
      await expect(fetchAcuitySimulatorAvailability(input, fetchImpl)).rejects.toMatchObject({ code: "HTTP_ERROR",
        message: "The public simulator calendar could not be reached", retryable: true });
    }
  });
});
