import { describe, expect, it, vi } from "vitest";
import { fetchSimulatorAvailability } from "./index";
import { parseSimulatorOfferingManifest } from "../../../../scripts/automation/manage-simulator-offerings";

const publicUrl = "https://www.example.com/products/bays";
const meta = { shopId: "123", shop: "golf.myshopify.com", productId: 1234, publicUrl,
  location: "a".repeat(24), locationName: "Golf Studio, CT", variants: [{ id: 234, minutes: 60 }, { id: 345, minutes: 90 }] };
const offering = { id: "bay", courseId: "golf", bookingUrl: publicUrl, providerFamilyKey: "SESAMI_BAYS",
  active: true, publicAccessStatus: "PUBLIC", supportedDurationsMinutes: [60, 90], maxPartySize: null, providerMetadata: meta };
const input = { offering, date: "2035-12-17", timeZone: "America/New_York", durationMinutes: 60, partySize: 1 };

function fixture() {
  const shop = { status: true, shopId: "123", shopOrigin: meta.shop, productIds: [1234], accessToken: "fixture-session" };
  const location = { id: meta.location, timezone: input.timeZone, name: meta.locationName,
    resourceGroups: [{ hideAnyAvailable: false, resources: [{ name: "Bay 1" }] }] };
  const config = { product: { title: "Indoor Golf Bay Rental", groupAppointment: 1 }, locations: [location], origin: meta.shop };
  const row = { startTime: "2035-12-17 09:00", status: "available", duration: 60, remainingSlots: 1 };
  const day = { date: input.date, slots: [row] };
  const calendar = [day];
  const responses = [shop, config, calendar];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect(init).toMatchObject({ method: "GET", credentials: "omit", redirect: "manual", cache: "no-store" });
    expect(new URL(String(url)).origin).toBe("https://storefront.sesami.co");
    return Response.json(responses.shift());
  });
  return { fetcher, location, shop, config, row, day, calendar };
}

describe("public simulator bay calendar", () => {
  it("returns only complete local sessions and a clean product link", async () => {
    const { fetcher } = fixture();
    const result = await fetchSimulatorAvailability(input, fetcher);
    expect(result.slots).toMatchObject([{ resourceId: "ANY", productId: "234", bookingUrl: publicUrl,
      startsAt: new Date("2035-12-17T14:00Z"), endsAt: new Date("2035-12-17T15:00Z") }]);
    expect(JSON.stringify(result)).not.toContain("fixture-session");
    const urls = fetcher.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map(u => u.pathname)).toEqual(["/storefront", "/api/v1/config/1234", "/availabilities"]);
    expect(Object.fromEntries(urls[2].searchParams)).toMatchObject({ variantId: "234", location: meta.location,
      start: input.date, length: "1", timezone: input.timeZone });
  });
  it("uses the selected length and accepts an explicitly empty day", async () => {
    const { day, fetcher } = fixture();
    day.slots = [];
    expect(await fetchSimulatorAvailability({ ...input, durationMinutes: 90 }, fetcher)).toMatchObject({ complete: true, slots: [] });
    expect(new URL(String(fetcher.mock.calls[2][0])).searchParams.get("variantId")).toBe("345");
  });
  it.each(["shop", "product", "timezone", "unknown bay", "wrong location", "partial", "capacity", "state",
    "duplicate", "no date", "different date", "stale slot"])("rejects %s", async error => {
    const { shop, location, config, row, day, calendar, fetcher } = fixture();
    if (error === "shop") shop.shopOrigin = "other.myshopify.com";
    if (error === "product") config.product.title = "Lesson";
    if (error === "timezone") location.timezone = "America/Chicago";
    if (error === "unknown bay") location.resourceGroups[0].resources[0].name = "Fitting";
    if (error === "wrong location") location.id = "b".repeat(24);
    if (error === "partial") row.duration = 30;
    if (error === "capacity") row.remainingSlots = 0;
    if (error === "state") row.status = "unavailable";
    if (error === "duplicate") day.slots.push(row);
    if (error === "no date") calendar.pop();
    if (error === "different date") day.date = "2035-12-18";
    if (error === "stale slot") row.startTime = "2035-12-18 09:00";
    await expect(fetchSimulatorAvailability(input, fetcher)).rejects.toMatchObject({ code: "SCHEMA_CHANGED" });
  });
  it("rejects mismatched official links and rental lengths before review", () => {
    const review = { ...offering, googlePlaceId: "public", name: "Golf", address: "1 Main St", website: publicUrl,
      evidenceUrl: publicUrl, verifiedAt: "2026-10-11T12:00:00Z", latitude: 41, longitude: -72 };
    const { id, courseId, ...row } = review;
    expect(id && courseId).toBeTruthy();
    expect(parseSimulatorOfferingManifest([row])).toHaveLength(1);
    expect(() => parseSimulatorOfferingManifest([{ ...row, bookingUrl: publicUrl + "2" }])).toThrow();
    expect(() => parseSimulatorOfferingManifest([{ ...row, supportedDurationsMinutes: [60] }])).toThrow();
  });
});
