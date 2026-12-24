// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { fetchAcuitySimulatorAvailability, projectAcuityPublicConfiguration, readAcuityPublicConfiguration } from "./acuity";
import type { SimulatorAvailabilityInput } from "./types";

const url = "https://indoorgolfburlington.as.me/schedule/f62b3e96", date = "2030-10-11";
function business() {
  const labels = ["1-Hour Sim Booking ", "1-Hour 30 min Sim Booking ", "2-Hour Sim Booking ", "2-Hour 30 min Sim Booking ",
    "3-Hour Sim Booking ", "3-Hour 30 min Sim Booking ", "4-Hour Sim Booking "];
  return { id: 123456, ownerKey: "f62b3e96", name: "X-Golf Burlington", timezone: "America/New_York", includesAdminOnly: false, isExpired: false,
    description: "Public simulator bookings", calendars: { "": [{ id: "any", name: "Any available", timezone: "" }] },
    appointmentTypes: { "Simulator Bookings ": labels.map((name, i) => ({ id: 101 + i, name, category: "Simulator Bookings ",
      duration: 60 + i * 30, active: true, private: false, type: "service", classSize: null as null | number, canChooseQuantity: false,
      paddingBefore: 0, paddingAfter: 0, calendarIDs: ["any"], price: String(60 + i * 30) + ".00" })),
      "Winter League Fees": [{ id: 201, name: "Winter League Fee", duration: 60, type: "service", category: "Winter League Fees", active: true,
        private: false, classSize: null, canChooseQuantity: false, paddingBefore: 0, paddingAfter: 0, calendarIDs: ["any"] }] } };
}
const html = (value = business()) => `<script>var BUSINESS = ${JSON.stringify(value)};</script>`;
const input: SimulatorAvailabilityInput = { date, durationMinutes: 60, partySize: 1, timeZone: "America/New_York", offering: {
  id: "offering", courseId: "course", bookingUrl: url, providerFamilyKey: "ACUITY", providerMetadata: { ownerKey: "f62b3e96", rentalProductIds: ["101"] },
  maxPartySize: null, active: true, publicAccessStatus: "PUBLIC", supportedDurationsMinutes: [60] } };
function reads(value = business(), payload: unknown = { [date]: [{ time: date + "T10:00:00-0400", slotsAvailable: 1 }] }) {
  return vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(html(value), { headers: { "content-type": "text/html" } }))
    .mockResolvedValueOnce(Response.json(payload));
}
describe("complete public half-hour-intermediate simulator catalog", () => {
  it("projects only its full hour, excluding league fees and longer sessions", async () => {
    const config = projectAcuityPublicConfiguration(html(), url);
    expect(config?.rentals).toEqual([{ id: "101", durationMinutes: 60, calendarIds: ["any"], calendarKind: "OPAQUE_POOLED" }]);
    expect(config?.resources).toEqual([{ id: "any", timeZone: input.timeZone }]);
    expect(config?.rentalScope).toBeUndefined();
    const fetchImpl = reads();
    expect((await readAcuityPublicConfiguration({ bookingUrl: url, fetchImpl }))?.venueName).toBe("X-Golf Burlington");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it("requests the whole one-hour product directly and never combines shorter openings", async () => {
    const fetchImpl = reads(), result = await fetchAcuitySimulatorAvailability(input, fetchImpl);
    expect(result.complete).toBe(true); expect(result.slots).toHaveLength(1);
    expect(+result.slots[0].endsAt - +result.slots[0].startsAt).toBe(3_600_000);
    expect(result.slots[0].resourceId).toBe("ANY"); expect(result.slots[0].maxPartySize).toBeNull();
    expect(Object.fromEntries(new URL(String(fetchImpl.mock.calls[1][0])).searchParams)).toEqual({ owner: "f62b3e96", appointmentTypeId: "101",
      calendarId: "any", startDate: date, maxDays: "1", timezone: input.timeZone });
  });
  it.each(["missing row", "extra row", "duplicate id", "duplicate label", "unknown label and duration", "wrong minutes", "wrong category", "private", "inactive", "class",
    "quantity", "padding", "calendar", "calendar timezone", "calendar label", "league overlap", "extra category"])("rejects changed %s before availability", async kind => {
    const value = business(), group = value.appointmentTypes["Simulator Bookings "], row = group[6];
    if (kind === "missing row") group.pop();
    if (kind === "extra row") group.push({ ...row, id: 108 });
    if (kind === "duplicate id") row.id = group[0].id;
    if (kind === "duplicate label") row.name = group[0].name;
    if (kind === "unknown label and duration") Object.assign(row, { name: "Unrelated appointment", duration: undefined });
    if (kind === "wrong minutes") row.duration = 60;
    if (kind === "wrong category") row.category = "Winter League Fees";
    if (kind === "private") row.private = true;
    if (kind === "inactive") row.active = false;
    if (kind === "class") row.classSize = 2;
    if (kind === "quantity") row.canChooseQuantity = true;
    if (kind === "padding") row.paddingAfter = 30;
    if (kind === "calendar") row.calendarIDs = ["999"];
    if (kind === "calendar timezone") value.calendars[""][0].timezone = input.timeZone;
    if (kind === "calendar label") value.calendars[""][0].name = "Other pool";
    if (kind === "league overlap") value.appointmentTypes["Winter League Fees"][0].id = 101;
    if (kind === "extra category") Object.assign(value.appointmentTypes, { "Private Rentals": [] });
    expect(projectAcuityPublicConfiguration(html(value), url)).toBeUndefined();
    const fetchImpl = reads(value);
    await expect(fetchAcuitySimulatorAvailability(input, fetchImpl)).rejects.toThrow(); expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each([90, 120, 240])("does not expose the published %i-minute choice as supported execution", async durationMinutes => {
    const fetchImpl = reads();
    await expect(fetchAcuitySimulatorAvailability({ ...input, durationMinutes, offering: { ...input.offering, supportedDurationsMinutes: [durationMinutes] } }, fetchImpl)).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it("does not let a league id or mixed old metadata select the pooled rental", async () => {
    for (const rentalProductIds of [["201"], ["101", "201"], ["101", "102"]]) {
      const fetchImpl = reads();
      await expect(fetchAcuitySimulatorAvailability({ ...input, offering: { ...input.offering, providerMetadata: { ownerKey: "f62b3e96", rentalProductIds } } }, fetchImpl)).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledOnce();
    }
  });
  it("requires an explicit complete requested date for an empty pool", async () => {
    expect((await fetchAcuitySimulatorAvailability(input, reads(business(), { [date]: [] }))).slots).toEqual([]);
    await expect(fetchAcuitySimulatorAvailability(input, reads(business(), {}))).rejects.toThrow();
  });
});
