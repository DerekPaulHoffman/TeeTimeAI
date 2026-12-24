// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { fetchUScheduleAvailability, inspectUScheduleHourlyRental } from "./uschedule";
import type { SimulatorAvailabilityInput } from "./types";

const url = "https://clients.uschedule.com/birdiebay/booking", date = "2030-10-23";
const promo = "Afternoon Happy Hour Simulator Rental (Monday - Saturday)";
const metadata = { tenant: "birdiebay", serviceId: "47246", serviceName: "Hourly Simulator Rental" };
const input: SimulatorAvailabilityInput = { date, durationMinutes: 60, partySize: 1, timeZone: "America/Los_Angeles", offering: {
  id: "offering", courseId: "course", bookingUrl: url, providerFamilyKey: "USCHEDULE", providerMetadata: metadata,
  active: true, publicAccessStatus: "PUBLIC", maxPartySize: null, supportedDurationsMinutes: [60] } };
function document(day = date, empty = false) {
  const stamp = (d: string) => `${d.slice(5, 7)}${d.slice(8)}${d.slice(0, 4)}1000`;
  return `<body class="birdiebay"><select id="select_service"><option value="47246" selected>Hourly Simulator Rental</option>
    <option value="47247">${promo}</option>${Array.from({ length: 5 }, (_, i) => `<option value="${48000 + i}">Golf Lesson ${i + 1}</option>`).join("")}</select>
    <select id="select_length"><option value="60" selected>1 hour</option><option value="120">2 hours</option><option value="180">3 hours</option></select>
    <div class="choices${empty ? " no_times_avail" : ""}">${empty ? "<p>Sorry, there are no times available for the selected criteria.</p>" :
      [day, "2030-10-24"].map(d => `<div class="next_avail_results"><div class="next_avail_item" data-time="${stamp(d)}" data-empid="0"><div>10:00 AM</div><div>Hourly Simulator Rental - $50.00</div></div></div>`).join("")}</div>
    ${empty ? "" : '<a id="more_next_avail">Show more results</a>'}
    <script>var chosenDate = new Date(${day.slice(0, 4)}, ${Number(day.slice(5, 7)) - 1}, ${Number(day.slice(8))});
    ${empty ? "" : `var lastAvailTime = '${stamp("2030-10-24")}';`}</script></body>`;
}
function transport(change?: (html: string, read: number) => string) {
  let day = "2030-10-20", reads = 0;
  return vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method === "POST") {
      const [{ Name, Value }] = JSON.parse(String(init.body));
      if (Name === "start_date") day = `${Value.slice(6)}-${Value.slice(0, 2)}-${Value.slice(3, 5)}`;
      return Response.json({ code: "refresh" });
    }
    reads++;
    return new Response(change?.(document(day), reads) ?? document(day), { headers: { "content-type": "text/html",
      ...(reads === 1 ? { "set-cookie": "ASP.NET_SessionId=OwnedHourlyFixture123; HttpOnly" } : {}) } });
  });
}
describe("selected standard hourly rental beside a closed unselected promotion", () => {
  it("inspects seven services but returns only the exact selected public rental", () => {
    expect(inspectUScheduleHourlyRental(document(), url)).toEqual(metadata);
    expect(inspectUScheduleHourlyRental(document().replace(`<option value="47247">${promo}</option>`, ""), url)).toEqual(metadata);
  });
  it("reuses the direct adapter with one-hour/date filters and never selects a service or promotion", async () => {
    const fetchImpl = transport(), result = await fetchUScheduleAvailability(input, fetchImpl);
    expect(result.complete).toBe(true); expect(result.slots).toHaveLength(1);
    expect(result.slots[0]).toMatchObject({ resourceId: "ANY", productId: "47246", maxPartySize: null,
      startsAt: new Date("2030-10-23T17:00:00Z"), endsAt: new Date("2030-10-23T18:00:00Z") });
    expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => JSON.parse(String(init?.body))))
      .toEqual([[{ Name: "length", Value: "60" }], [{ Name: "start_date", Value: "10/23/2030" }]]);
  });
  it.each(["selected promo", "other rental", "duplicate id", "hidden rental", "wrong hour", "changed durations", "group", "resource", "location", "units", "held bay", "wrong row", "access"])("rejects %s before issuing a public filter", async kind => {
    const mutate = (h: string) => {
      if (kind === "selected promo") return h.replace('value="47246" selected', 'value="47246"').replace('value="47247"', 'value="47247" selected');
      if (kind === "other rental") return h.replace(promo, "Weekend Simulator Rental");
      if (kind === "duplicate id") return h.replace('value="47247"', 'value="47246"');
      if (kind === "hidden rental") return h.replace('value="47246" selected', 'value="47246" selected hidden');
      if (kind === "wrong hour") return h.replace('value="60" selected', 'value="60"').replace('value="120"', 'value="120" selected');
      if (kind === "changed durations") return h.replace('value="180"', 'value="240"');
      if (kind === "held bay") return h.replaceAll('data-empid="0"', 'data-empid="1"');
      if (kind === "wrong row") return h.replaceAll("Hourly Simulator Rental - $50.00", "Golf Lesson - $50.00");
      if (kind === "access") return h.replace("</body>", "<p>Sign in to continue</p></body>");
      const selector = kind === "resource" ? 'class="resSelect"' : `id="${kind === "group" ? "select_group_size" : kind === "location" ? "select_location" : "select_units_to_book"}"`;
      return h.replace("</body>", `<select ${selector}><option value="1" selected>1</option></select></body>`);
    };
    expect(inspectUScheduleHourlyRental(mutate(document()), url)).toBeUndefined();
    const fetchImpl = transport(h => mutate(h));
    await expect(fetchUScheduleAvailability(input, fetchImpl)).rejects.toThrow(); expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each([2, 3])("stops when the selected default changes after read %i", async changedRead => {
    const fetchImpl = transport((h, read) => read === changedRead ? h.replace('value="47246" selected', 'value="47246"').replace('value="47247"', 'value="47247" selected') : h);
    await expect(fetchUScheduleAvailability(input, fetchImpl)).rejects.toThrow();
    expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => JSON.parse(String(init?.body))[0].Name))
      .toEqual(changedRead === 2 ? ["length"] : ["length", "start_date"]);
  });
  it("accepts only an explicit complete requested empty date", async () => {
    const fetchImpl = transport((h, read) => read === 3 ? document(date, true) : h);
    expect((await fetchUScheduleAvailability(input, fetchImpl)).slots).toEqual([]);
  });
});
