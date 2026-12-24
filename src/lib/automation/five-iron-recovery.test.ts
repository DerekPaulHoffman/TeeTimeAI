// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fiveIronEvidence, inspectFiveIronRental, isFiveIronSource } from "./five-iron-recovery";

const official = "https://fiveirongolf.com/locations/port-chester-main-street/?utm_source=local&utm_medium=organic&utm_campaign=ny&utm_content=port-chester-main-stree";
const runtime = "a".repeat(40), locationId = "11111111-1111-4111-8111-111111111111";
function fixture() {
  const o = { id: "offering", kind: "SIMULATOR", active: true, bookingUrl: official, publicAccessStatus: "UNVERIFIED", monitoringState: "VERIFYING",
    automationEligibility: "UNKNOWN", monitoringMode: "AUTOMATIC", providerFamilyKey: null, providerMetadata: null, activeAccessRecipeId: null,
    observationToken: null, verifiedAt: null, monitoringVerifiedAt: null, evidenceUrl: null, supportedDurationsMinutes: [], monitoringRevision: 2,
    course: { name: "Five Iron Golf", address: "179 N Main St, Port Chester, NY 10573, USA", website: official, timeZone: "America/New_York" } };
  const venue = { id: locationId, name: "Port Chester - Main Street", urlSlug: "port-chester-main-street", address: "179 N Main St, Port Chester, NY 10573",
    timezone: "America/New_York", experiences: ["Golf"], bookingEnabled: true };
  const rows = [{ time: "2030-10-11T15:00:00Z", availabilities: [{ resourceId: 123, durations: [{ duration: 60, cost: 65 }] }] }];
  const fetchImpl = vi.fn<typeof fetch>(async url => Response.json(new URL(String(url)).pathname.endsWith("/location") ? [venue] : rows));
  return { o, venue, rows, fetchImpl, inspect: () => inspectFiveIronRental(o as unknown as Parameters<typeof inspectFiveIronRental>[0], runtime, { fetchImpl }) };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2030-10-08T14:00:00Z")); });
afterEach(() => vi.useRealTimers());
describe("Five Iron exact official location recovery", () => {
  it("accepts only the official location route and ordinary unique UTM tags", () => {
    expect(isFiveIronSource(official)).toBe(true);
    expect(isFiveIronSource("https://www.fiveirongolf.com/locations/port-chester-main-street/")).toBe(true);
    for (const url of ["https://fiveirongolf.com/", official.replace("fiveirongolf.com", "fiveirongolf.com.attacker.example"),
      official.replace("https:", "http:"), official + "&token=secret", official + "&utm_source=other", official + "#x",
      official.replace("/locations/", "/login/"), official.replace("fiveirongolf.com", "user@fiveirongolf.com")]) expect(isFiveIronSource(url), url).toBe(false);
  });
  it("verifies physical address and slug before reading a complete dated one-hour public opening", async () => {
    const f = fixture(), result = await f.inspect();
    expect(result?.metadata).toEqual({ locationId, name: "Port Chester - Main Street" });
    expect(result?.proof).toMatchObject({ offeringId: "offering", revision: 2, date: "2030-10-11", runtime, starts: 1, source: JSON.stringify(result?.metadata) });
    expect(f.fetchImpl).toHaveBeenCalledTimes(3);
    expect(f.fetchImpl.mock.calls.every(([, init]) => init?.method === "GET" && init.credentials === "omit" && init.redirect === "manual")).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/179 N|utm_|10573/);
    expect(f.o.bookingUrl).toBe(official);
    expect(fiveIronEvidence.safeParse({ ...result?.metadata, bookingUrl: "https://example.org/" }).success).toBe(false);
  });
  it.each(["address", "slug", "name", "timezone", "booking disabled", "non-golf"])("holds a changed provider %s before availability", async kind => {
    const f = fixture();
    if (kind === "address") f.venue.address = "180 N Main St, Port Chester, NY 10573";
    if (kind === "slug") f.venue.urlSlug = "another-street";
    if (kind === "name") f.venue.name = "Another Location";
    if (kind === "timezone") f.venue.timezone = "America/Chicago";
    if (kind === "booking disabled") f.venue.bookingEnabled = false;
    if (kind === "non-golf") f.venue.experiences = ["Events"];
    expect(await f.inspect()).toBeUndefined(); expect(f.fetchImpl).toHaveBeenCalledOnce();
  });
  it("does not choose between duplicate location/address matches", async () => {
    const f = fixture(); f.fetchImpl.mockImplementation(async () => Response.json([f.venue, { ...f.venue, id: "22222222-2222-4222-8222-222222222222" }]));
    expect(await f.inspect()).toBeUndefined(); expect(f.fetchImpl).toHaveBeenCalledOnce();
  });
  it.each(["empty", "short duration", "wrong day"])("does not verify %s inventory", async kind => {
    const f = fixture();
    if (kind === "empty") f.rows.length = 0;
    if (kind === "short duration") f.rows[0].availabilities[0].durations[0].duration = 30;
    if (kind === "wrong day") f.rows[0].time = "2030-10-12T15:00:00Z";
    if (kind === "wrong day") await expect(f.inspect()).rejects.toThrow(); else expect(await f.inspect()).toBeUndefined();
  });
  it("does not bypass a blocked target or admit arbitrary runtime text", async () => {
    const f = fixture(); f.o.automationEligibility = "BLOCKED";
    expect(await f.inspect()).toBeUndefined(); expect(f.fetchImpl).not.toHaveBeenCalled();
    await expect(inspectFiveIronRental(f.o as unknown as Parameters<typeof inspectFiveIronRental>[0], "unknown", { fetchImpl: f.fetchImpl })).resolves.toBeUndefined();
  });
});
