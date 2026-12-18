// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { fetchSimulatorAvailability, type SimulatorAvailabilityInput } from "./index";

const appId = "13d21c63-b5ec-5912-8397-c3a5ddb27a97";
const uuid = (n: number) => "3fac0000-151b-4c8c-af83-23d4e082000" + n;
const siteId = uuid(0);
const origin = "https://www.bushwoodindoorgolf.com";
const services = ["SkyTracks", "Simulators M-F", "Simulators - Sat/Sun"].map((name, i) => ({
  id: uuid(i+1), scheduleId: uuid(i+4), name, slug: ["skytracks", "simulators-m-f", "simulators-sat-sun"][i]
}));

function setup(weekend = true) {
  const today = new Date(Date.now() + 86400000 * 7);
  today.setUTCDate(today.getUTCDate() - today.getUTCDay() + (weekend ? 6 : 1));
  const date = today.toISOString().slice(0, 10);
  const input: SimulatorAvailabilityInput = { date, timeZone: "America/New_York", partySize: 1, durationMinutes: 60,
    offering: { id: "o", courseId: "c", active: true, publicAccessStatus: "PUBLIC", maxPartySize: 1, supportedDurationsMinutes: [60],
      providerFamilyKey: "WIX_SIMULATORS", bookingUrl: origin + "/book-online", providerMetadata: { siteId, services } } };
  const list = { pagingMetadata: { count: 3, hasNext: false }, services: services.map(s => ({
    id: s.id, appId, type: "APPOINTMENT", name: s.name, hidden: false, mainSlug: { name: s.slug },
    onlineBooking: { enabled: true, requireManualApproval: false }, defaultCapacity: 1,
    bookingPolicy: { participantsPolicy: { enabled: true, maxParticipantsPerBooking: 1 } },
    urls: { calendarPage: { url: origin + "/booking-calendar/" + s.slug } },
    schedule: { id: s.scheduleId, availabilityConstraints: { sessionDurations: [60] } }
  })) };
  const days = [services[0], services[weekend ? 2 : 1]].map(s => ({
    timeZone: input.timeZone, cursorPagingMetadata: { hasNext: false }, timeSlots: [{
      serviceId: s.id, scheduleId: s.scheduleId, localStartDate: date+"T11:00:00", localEndDate: date+"T12:00:00",
      bookable: true, totalCapacity: 1, remainingCapacity: 1, location: { locationType: "BUSINESS" },
      bookingPolicyViolations: { tooEarlyToBook: false, tooLateToBook: false, bookOnlineDisabled: false }
    }]
  }));
  const visitor = { metaSiteId: siteId, apps: { [appId]: { instance: "ephemeral-visitor" } } };
  let dayIndex = 0;
  const read = vi.fn<typeof fetch>(async (url, init): Promise<Response> => {
    expect(init?.redirect).toBe("manual");
    expect(init?.credentials).toBe("omit");
    if (url === origin+"/_api/v1/access-tokens") {
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      return Response.json(visitor);
    }
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe("ephemeral-visitor");
    if (url === origin+"/_api/bookings/v2/services/query") return Response.json(list);
    expect(url).toBe(origin+"/_api/service-availability/v2/time-slots");
    const body = JSON.parse(String(init?.body));
    expect(body.fromLocalDate).toBe(date+"T00:00:00");
    expect(body.toLocalDate).toBe(date+"T23:59:59");
    expect(body.serviceId).toBe(services[dayIndex === 0 ? 0 : weekend ? 2 : 1].id);
    return Response.json(days[dayIndex++]);
  });
  return { input, read, days, list, visitor, row: days[0].timeSlots[0] };
}

describe("signed-out simulator appointments", () => {
  it.each([false, true])("checks both services under the verified public booking link, weekend %s", async weekend => {
    const { input, read } = setup(weekend);
    const result = await fetchSimulatorAvailability(input, read);
    expect(read).toHaveBeenCalledTimes(4);
    expect(result.slots.map(s => s.productId)).toEqual([services[0].id, services[weekend ? 2 : 1].id]);
    expect(result.slots.every(s => s.bookingUrl === input.offering.bookingUrl)).toBe(true);
    expect(new Set(result.slots.map(s => s.sourceId)).size).toBe(2);
    expect(JSON.stringify(result)).not.toContain("ephemeral-visitor");
  });
  it("keeps sold-out results separate from available starts", async () => {
    const { input, read, row } = setup();
    row.bookable = false;
    row.remainingCapacity = 0;
    expect((await fetchSimulatorAvailability(input, read)).slots).toHaveLength(1);
  });
  it("rejects a wrong venue, changed schedule, date, duration, policy, capacity, duplicate or partial response", async () => {
    for (const mutate of [
      (f: Fixture) => { f.visitor.metaSiteId = uuid(7); },
      (f: Fixture) => { f.list.services[1].schedule.id = uuid(8); },
      (f: Fixture) => { f.list.services[0].onlineBooking.requireManualApproval = true; },
      (f: Fixture) => { f.row.serviceId = uuid(9); },
      (f: Fixture) => { f.row.localStartDate = "2022-01-01T11:00:00"; },
      (f: Fixture) => { f.row.localEndDate = f.input.date + "T11:30:00"; },
      (f: Fixture) => { f.row.bookingPolicyViolations.tooEarlyToBook = true; },
      (f: Fixture) => { f.row.remainingCapacity = 0; },
      (f: Fixture) => { f.days[0].timeSlots.push(f.row); },
      (f: Fixture) => { f.days[1].cursorPagingMetadata.hasNext = true; }
    ]) {
      const f = setup();
      mutate(f);
      await expect(fetchSimulatorAvailability(f.input, f.read)).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
    }
  });
  it("does not fetch for another URL, duration or unsupported party", async () => {
    const { input, read } = setup();
    await expect(fetchSimulatorAvailability({ ...input, partySize: 2 }, read)).rejects.toMatchObject({ code: "PARTY_TOO_LARGE" });
    await expect(fetchSimulatorAvailability({ ...input, durationMinutes: 120 }, read)).rejects.toMatchObject({ code: "UNSUPPORTED_DURATION" });
    input.offering.bookingUrl += "?other=1";
    await expect(fetchSimulatorAvailability(input, read)).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(read).not.toHaveBeenCalled();
  });
  it("never follows a redirect or discloses anonymous session data", async () => {
    const { input, read } = setup();
    read.mockResolvedValueOnce(Response.redirect("https://invalid.example"));
    await expect(fetchSimulatorAvailability(input, read)).rejects.toMatchObject({ code: "HTTP_ERROR", httpStatus: 302 });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
type Fixture = ReturnType<typeof setup>;
