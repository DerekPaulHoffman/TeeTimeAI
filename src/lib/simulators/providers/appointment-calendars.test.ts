// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { fetchSimulatorAvailability, type SimulatorAvailabilityInput } from "./index";

function request(providerFamilyKey: string, bookingUrl: string, providerMetadata: unknown, durationMinutes = 60): SimulatorAvailabilityInput {
  return { offering: { id: "o", courseId: "c", active: true, publicAccessStatus: "PUBLIC", maxPartySize: null,
    providerFamilyKey, bookingUrl, providerMetadata, supportedDurationsMinutes: [durationMinutes] },
    date: "2031-01-18", timeZone: "America/New_York", partySize: 1, durationMinutes };
}
function responses(...rows: unknown[]) {
  const fn = vi.fn<typeof fetch>();
  for (const row of rows) fn.mockResolvedValueOnce(typeof row === "string"
    ? new Response(row, { headers: { "content-type": "text/html" } }) : Response.json(row));
  return fn;
}
const uid = "c3fc9100-3b20-4fe4-97b3-79b480678f3a";
describe("reviewed appointment calendars", () => {
  it("uses the published two-hour interval and minimum notice and checks the listing identity", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2031-01-17T16:00:00Z"));
      const input = request("PLACEFULL_SIMULATORS", "https://www.thegoatna.com/golf-simulators", {
        account: "club", address: "1 Main", city: "Town", region: "MA",
        listings: [{ slug: "bay", id: uid, name: "Simulator 1 - Bay" }] },120);
      const listing = { Success: true, Item: { Id: uid, Name: "Simulator 1 - Bay", AddressLine1: "1 Main", City: "Town",
        StateOrProvince: "MA", MinimumRental: 120, MinimumNotice: 24 } };
      const result = { Success: true, ExpiredListing: false, Availabilities: ["10","12","14"].map((h,i) => ({
        CalendarDate: "01/18/2031", ActualBlockStartTime: h + ":00", ActualEndTime: Number(h)+2 + ":00",
        AvailabilityQty: 1, AvailabilityQtyNet: i === 2 ? 0 : 1 })) };
      const read = responses(listing, result);
      const found = await fetchSimulatorAvailability(input, read);
      expect(found.slots.map(s => s.startsAt.toISOString())).toEqual(["2031-01-18T17:00:00.000Z"]);
      expect(read.mock.calls[1][0]).toBe("https://placefull.com/api/listings/getavailability");
      await expect(fetchSimulatorAvailability(input, responses({ ...listing, Item: { ...listing.Item, Name: "Party" } })))
        .rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    } finally { vi.useRealTimers(); }
  });
  it("reads only the one-hour appointment slots and checks each visible clock value", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2031-01-17T16:00:00Z"));
      const input = request("WOO_SIMULATOR_HOUR","https://cottagestreetgolf.com/product/60-minute-tee-time/", { productId: 7 });
      const page = '<h1 class="product_title entry-title">60 Minute Tee Time</h1><div data-product_id="7" data-timezone_conversion=""></div>' +
        '"ajax_url":"https://cottagestreetgolf.com/wp-admin/admin-ajax.php"';
      const calendar = '<div class="slot_row"><li class="slot" data-slot="0930" data-remaining="1"><a href="#" data-value="9:30">9:30 AM</a></li></div>';
      const read = responses(page, calendar);
      const found = await fetchSimulatorAvailability(input, read);
      expect(found.slots[0].startsAt.toISOString()).toBe("2031-01-18T14:30:00.000Z");
      const params = new URLSearchParams(String(read.mock.calls[1][1]?.body));
      expect([...params.keys()]).toEqual(["action","form","duration"]);
      expect(params.get("action")).toBe("wc_appointments_get_slots");
      await expect(fetchSimulatorAvailability(input, responses(page, calendar.replace("0930", "1430"))))
        .rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    } finally { vi.useRealTimers(); }
  });
  it("selects the weekend service and rejects starts for a different date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2031-01-17T16:00:00Z"));
      const input = request("GODADDY_SIMULATORS","https://golfingonmainstreet.com/", { websiteId: uid,
        weekday: { slug: "weekday", name: "Weekday", serviceId: 1 }, weekend: { slug: "weekend", name: "Weekend", serviceId: 2 } });
      const page = uid + '"service":{"id":2,"name":"Weekend","slug":"weekend","duration":"PT1H",' +
        '"description":"One hour in our brand new simulator facility.","book_lead_time":"PT1H"}';
      const open = { available_times: { "2031-01-18T15:00:00Z": [{ resource_id: 1 }] } };
      const read = responses(page, open);
      expect((await fetchSimulatorAvailability(input, read)).slots).toHaveLength(1);
      expect(read.mock.calls[0][0]).toBe(input.offering.bookingUrl + "ola/services/weekend");
      await expect(fetchSimulatorAvailability(input, responses(page, { available_times: { "2031-01-19T15:00:00Z": [{ resource_id: 1 }] } })))
        .rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
      await expect(fetchSimulatorAvailability(input, responses(page.replace("PT1H","PT2H"))))
        .rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    } finally { vi.useRealTimers(); }
  });
});
