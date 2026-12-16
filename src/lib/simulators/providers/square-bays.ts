import { parse } from "parse5";
import { z } from "zod";
import { fetchWithProviderTimeout } from "@/lib/adapters/fetch-with-timeout";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { changed, complete, read, source } from "./public-bay-calendars";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput, type SimulatorAvailabilitySlot } from "./types";

const product = z.enum(['1 Hour Booking Bay 1 "OG"', '1 HOUR BOOKING BAY 2 "Cave"',
  "1 hour practice/play after 4pm and weekends", "2 hour practice/play", "Trackman Golf Simulator Room"]);
const unit = z.object({ location: z.string().regex(/^[A-Z0-9]{13}$/u), business: z.string().min(3),
  services: z.array(product).min(1).max(4) }).strict();
export const squareSource = z.object({ seller: z.string().regex(/^[a-z0-9]{14}$/u), city: z.string().min(2),
  units: z.array(unit).min(1).max(4) }).strict();
const key = z.string().regex(/^[a-zA-Z0-9_-]{2,64}$/u);
const widget = z.object({
  business: z.object({ name: z.string(), timezone: z.string() }), unit_active: z.literal(true), unit_token: key,
  active_business_locations: z.array(z.object({ unit_token: key, city: z.string(), state: z.string(), timezone: z.string() })),
  staff: z.array(z.object({ id: key, employee_token: key })).max(100),
  services: z.array(z.object({ name: z.string(), time: z.number(), variations: z.array(z.object({
    name: z.string(), item_variation_token: key, service_time: z.number(), is_visible_in_default_booking: z.boolean(),
    staff_ids: z.array(key), intermissions: z.array(z.unknown()), context_rules: z.array(z.unknown())
  })) })).max(150)
});
const epoch = z.number().int().positive();
const availability = z.object({ staff_ids: z.array(key), availability: z.array(z.object({
  start: epoch, end: epoch, available: z.boolean(), staff_id: key, segments: z.array(z.object({ start: epoch, end: epoch }))
})).max(1000) });

async function catalog(url: string, fetchImpl: typeof fetch) {
  try {
    const response = await fetchWithProviderTimeout(url, { redirect: "manual", credentials: "omit", cache: "no-store" }, fetchImpl, 8000);
    const reader = response.body?.getReader();
    if (response.status !== 200 || !reader || !/^text\/html\b/iu.test(response.headers.get("content-type") ?? "")) {
      await reader?.cancel();
      throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator service list is unavailable", true, response.status);
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let html = "", bytes = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 500000) { await reader.cancel(); return changed(); }
      html += decoder.decode(part.value, { stream: true });
    }
    const root = parse(html + decoder.decode()).childNodes.find(n => n.nodeName === "html");
    if (!root || !("childNodes" in root)) return changed();
    const head = root.childNodes.find(n => n.nodeName === "head");
    if (!head || !("childNodes" in head)) return changed();
    const matches = head.childNodes.flatMap(n => "tagName" in n && n.tagName === "meta" &&
      n.attrs.some(a => a.name === "name" && a.value === "widget") ? n.attrs.filter(a => a.name === "content") : []);
    if (matches.length !== 1) return changed();
    return widget.parse(JSON.parse(matches[0].value));
  } catch (error) {
    if (error instanceof SimulatorAvailabilityError) throw error;
    if (error instanceof SyntaxError || error instanceof z.ZodError) return changed();
    throw new SimulatorAvailabilityError("HTTP_ERROR", "Unable to read the public service list", true);
  }
}

// Query the same signed-out availability filter as the public service list.
// Service and staff identifiers live only for this read. No time is selected.
export async function fetchSquareBays(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const { offering, partySize, timeZone, durationMinutes, date } = input;
  const parsed = squareSource.safeParse(offering.providerMetadata);
  if (!parsed.success || offering.providerFamilyKey !== "SQUARE_BAYS" || offering.active === false ||
      (offering.publicAccessStatus && offering.publicAccessStatus !== "PUBLIC") || timeZone !== "America/New_York" ||
      offering.maxPartySize !== null || !z.iso.date().safeParse(date).success || !Number.isInteger(partySize) || partySize < 1 || partySize > 4) return source();
  if (!offering.supportedDurationsMinutes.includes(durationMinutes) || ![55,60,120].includes(durationMinutes))
    throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "Unsupported public bay duration");
  const { seller, city, units } = parsed.data;
  if (new Set(units.map(u => u.location)).size !== units.length) return source();
  const midnight = zonedDateTimeToDate(date + "T00:00:00", timeZone);
  const nextDay = new Date(Date.parse(date) + 86400000).toISOString().slice(0,10);
  const tomorrow = zonedDateTimeToDate(nextDay + "T00:00:00", timeZone);
  const local = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone });
  const weekday = new Date(date).getUTCDay();
  const slots = await Promise.all(units.map(async u => {
    const path = "https://book.squareup.com/appointments/" + seller + "/location/" + u.location + "/services";
    const page = await catalog(path, fetchImpl);
    const locations = page.active_business_locations.filter(x => x.unit_token === u.location);
    if (locations.length !== 1 || locations[0].city !== city || locations[0].state !== "CT" ||
        locations[0].timezone !== timeZone || page.unit_token !== u.location || page.business.name !== u.business ||
        page.business.timezone !== timeZone) return changed();
    const products = page.services.filter(s => u.services.some(name => name === s.name) && s.time === durationMinutes * 60);
    if (products.length !== 1) return changed();
    const service = products[0];
    const options = service.variations.filter(v => v.name === "Regular" && v.service_time === service.time && v.is_visible_in_default_booking);
    if (options.length !== 1 || options[0].intermissions.length || options[0].context_rules.length) return changed();
    const variant = options[0];
    const staff = page.staff.filter(s => variant.staff_ids.includes(s.id));
    if (!staff.length || staff.length !== variant.staff_ids.length || !variant.staff_ids.every(id => staff.some(s => s.id === id))) return changed();
    const filter = { start_at_range: { start_at: midnight.toISOString(), end_at: new Date(+tomorrow - 1).toISOString() },
      location_id: u.location, segment_filters: [{ service_variation_id: variant.item_variation_token,
        team_member_id_filter: { any: staff.map(s => s.employee_token) } }] };
    const day = await read(fetchImpl, "https://app.squareup.com/appointments/api/buyer/availability", availability,
      JSON.stringify({ search_availability_request: { query: { filter } } }), { square: true });
    if (!day.staff_ids.length || day.staff_ids.some(id => !variant.staff_ids.includes(id))) return changed();
    const times = new Map<number, SimulatorAvailabilitySlot>();
    for (const entry of day.availability) {
      if (!entry.available) continue;
      const startsAt = new Date(entry.start * 1000), endsAt = new Date(entry.end * 1000);
      if (!day.staff_ids.includes(entry.staff_id) || startsAt < midnight || startsAt >= tomorrow || endsAt > tomorrow ||
          entry.end - entry.start !== service.time || entry.segments.length !== 1 || entry.segments[0].start !== entry.start ||
          entry.segments[0].end !== entry.end) return changed();
      if (service.name === "1 hour practice/play after 4pm and weekends" && weekday !== 0 && weekday !== 6 &&
          local.format(startsAt).slice(-5) < "16:00") continue;
      // Multiple eligible staff can describe one public rental at the same time.
      times.set(entry.start, { startsAt, endsAt, offeringId: offering.id, bookingUrl: offering.bookingUrl,
        resourceId: u.location, productId: String(durationMinutes), maxPartySize: null,
        sourceId: ["square", u.location, durationMinutes, entry.start].join(":") });
    }
    return [...times.values()];
  }));
  return complete(input, slots.flat());
}
