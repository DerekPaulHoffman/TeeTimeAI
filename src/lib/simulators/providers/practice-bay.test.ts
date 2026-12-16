// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { fetchSimulatorAvailability, type SimulatorAvailabilityInput } from "./index";

const origin = "https://www.pgatoursuperstore.com";
const prefix = origin + "/on/demandware.store/Sites-pgatss-sfra-Site/default/BookingTool-";
const url = origin + "/bookingtool?isBookingToolDirectLink=true&type=practiceBay&locationID=1234";
const calendar = origin + "/bookingtool?type=practiceBay&step=dateTime";
const date = "2030-01-03";
const input: SimulatorAvailabilityInput = { date, timeZone: "America/New_York", durationMinutes: 60, partySize: 1,
  offering: { id: "rental", courseId: "course", providerFamilyKey: "PGA_PRACTICE_BAY", bookingUrl: url,
    providerMetadata: { serviceId: "12", locationId: "1234", location: "Example, CT", timeZone: "America/New_York" },
    supportedDurationsMinutes: [60], maxPartySize: 1 } };
const summary = '<span class="booking-summary-drawer__item-data">Example, CT</span>';
const start = summary + '<form id="bookingNav" method="POST" action="' + prefix + 'Submit" data-step="selection" data-flow-type="practiceBay">' +
  '<input type="hidden" name="step" value="selection"><input type="hidden" name="flowType" value="practiceBay">' +
  '<input type="hidden" name="csrf_token" value="ephemeral"></form>' +
  '<ul><li class="service-selection__service-card" data-service-id="12" data-service-name="60-Minute Practice Session" data-service-length="60.0" data-fee="15.99">' +
  '<input type="radio" value="12"></li></ul>';
const grid = summary + '<span class="booking-summary-drawer__item-data">60-Minute Practice Session - $15.99</span>' +
  '<form id="bookingNav" data-step="dateTime" data-flow-type="practiceBay"></form>';
function fixture() {
  const state = { start, grid, calendar, data: { date, error: false, action: "BookingTool-GetAvailability", slots: 2,
    morning: [], afternoon: [], evening: [1,2].map(resourceUnitID => ({ resourceUnitID, employeeID: 0,
      startTime: date + "T18:00:00", displayTime: "6:00 PM" })) } };
  const mock = vi.fn<typeof fetch>(async u => {
    if (u === url) return new Response(state.start, { headers: { "Content-Type": "text/html", "Set-Cookie": "sid=temporary; Path=/; Secure" } });
    if (u === prefix + "Submit") return new Response(null, { status: 302, headers: { Location: state.calendar } });
    if (u === calendar) return new Response(state.grid, { headers: { "Content-Type": "text/html" } });
    if (u === prefix + "GetAvailability?type=practiceBay&date=" + date + "&bookingMode=booked") return Response.json(state.data);
    throw Error("Unexpected navigation");
  });
  return { mock, state };
}
describe("public store practice hours", () => {
  it("uses only a fresh duration selection and date lookup, preserving simultaneous bays", async () => {
    const { mock } = fixture();
    const r = await fetchSimulatorAvailability(input, mock);
    expect(r.slots.map(s => s.resourceId)).toEqual(["1","2"]);
    expect(r.slots[0].startsAt).toEqual(new Date(date + "T23:00:00Z"));
    expect(r.slots[0].endsAt.getTime() - r.slots[0].startsAt.getTime()).toBe(3600000);
    expect(mock.mock.calls.map(([,opts]) => opts?.method)).toEqual(["GET","POST","GET","GET"]);
    const selection = mock.mock.calls[1][1]!;
    expect(Object.fromEntries(selection.body as URLSearchParams)).toEqual({ step: "selection", action: "continue",
      flowType: "practiceBay", serviceId: "12", serviceName: "60-Minute Practice Session", serviceLength: "60.0",
      fee: "15.99", csrf_token: "ephemeral" });
    expect(new Headers(mock.mock.calls[0][1]?.headers).has("cookie")).toBe(false);
    for (const [,opts] of mock.mock.calls) expect(opts).toMatchObject({ redirect: "manual", credentials: "omit" });
    expect(JSON.stringify(r)).not.toMatch(/ephemeral|temporary|cookie|Submit/u);
  });
  it("recognizes an explicitly empty date", async () => {
    const { mock, state } = fixture();
    state.data.slots = 0;
    state.data.evening = [];
    expect((await fetchSimulatorAvailability(input, mock)).slots).toEqual([]);
  });
  it.each(["location","lesson","length","field","action","redirect","review","summary","date","clock","count","duplicate","error"])(
    "fails closed on a changed %s", async kind => {
      const { mock, state } = fixture();
      if (kind === "location") state.start = start.replace("Example","Somewhere");
      if (kind === "lesson") state.start = start.replace("practiceBay","lesson");
      if (kind === "length") state.start = start.replace("60.0","30.0");
      if (kind === "field") state.start = start.replace("</form>", '<input name="slot"></form>');
      if (kind === "action") state.start = start.replace("Submit","Confirm");
      if (kind === "redirect") state.calendar = "https://other.example/";
      if (kind === "review") state.calendar = calendar.replace("dateTime","review");
      if (kind === "summary") state.grid = grid.replace("Example","Another");
      if (kind === "date") state.data.date = "2030-01-04";
      if (kind === "clock") state.data.evening[0].displayTime = "6:00 AM";
      if (kind === "count") state.data.slots++;
      if (kind === "duplicate") state.data.evening[0].resourceUnitID = 2;
      if (kind === "error") state.data.error = true;
      await expect(fetchSimulatorAvailability(input, mock)).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
      if (["location","lesson","length","field","action"].includes(kind)) expect(mock).toHaveBeenCalledTimes(1);
      if (["redirect","review"].includes(kind)) expect(mock).toHaveBeenCalledTimes(2);
    });
  it("never contacts a mismatched location or offers unverified party sizes", async () => {
    const { mock } = fixture();
    for (const change of [{ durationMinutes: 90 }, { partySize: 2 }, { offering: { ...input.offering, bookingUrl: url + "1" } }])
      await expect(fetchSimulatorAvailability({ ...input, ...change }, mock)).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
  });
});
