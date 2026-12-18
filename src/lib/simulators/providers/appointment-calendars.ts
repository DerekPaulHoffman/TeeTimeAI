import { z } from "zod";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { fetchWithProviderTimeout } from "@/lib/adapters/fetch-with-timeout";
import {
  lightspeedCatalogSchema, lightspeedDocumentText, lightspeedProps, parseLightspeedSource, verifyLightspeedDocumentUrl
} from "@/lib/course-discovery/lightspeed-source";
import { changed, complete, read, source } from "./public-bay-calendars";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput, type SimulatorAvailabilitySlot } from "./types";

const id = z.number().int().positive();
const slug = z.string().regex(/^[a-z0-9-]{1,80}$/);
const wall = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const local = (at: Date, zone: string) => new Intl.DateTimeFormat("sv-SE", {
  timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  hourCycle: "h23"
}).format(at);

function validate(input: SimulatorAvailabilityInput, minutes: number, horizon: number) {
  const { date, offering, durationMinutes, partySize, timeZone } = input;
  if (!offering.active || offering.publicAccessStatus !== "PUBLIC" || !offering.id || partySize !== 1 ||
      !z.iso.date().safeParse(date).success || durationMinutes !== minutes ||
      !offering.supportedDurationsMinutes.includes(minutes)) return source();
  const ahead = (Date.parse(date) - Date.parse(local(new Date(), timeZone).slice(0,10))) / 86400000;
  if (ahead < 0 || ahead > horizon)
    throw new SimulatorAvailabilityError("INVALID_REQUEST", "Date outside the reviewed calendar");
}

function slot(input: SimulatorAvailabilityInput, start: string, productId: string, resourceId: string): SimulatorAvailabilitySlot {
  const { date, timeZone, durationMinutes, offering } = input;
  const startsAt = zonedDateTimeToDate(date + "T" + start + ":00", timeZone);
  const endsAt = new Date(+startsAt + durationMinutes * 60000);
  const label = local(startsAt, timeZone);
  if (label !== date + " " + start || [-1,1].some(k => local(new Date(+startsAt + k*3600000), timeZone) === label))
    return changed();
  return { offeringId: offering.id, startsAt, endsAt, productId, resourceId, maxPartySize: null, bookingUrl: offering.bookingUrl,
    sourceId: [offering.providerFamilyKey, offering.id, productId, resourceId, startsAt.toISOString()].join(":") };
}

// Only reviewed public page origins support the HTML reads below.
// The calendar URL is never accepted from a form, redirect or visitor input.
async function html(url: string, fetchImpl: typeof fetch, body?: URLSearchParams) {
  const response = await fetchWithProviderTimeout(url, {
    cache: "no-store", redirect: "manual", credentials: "omit", headers: { Accept: "text/html" },
    method: body ? "POST" : "GET", body
  }, fetchImpl, 10000);
  const reader = response.body?.getReader();
  if (!reader || response.status !== 200 || (response.url && response.url !== url) ||
      !/^text\/html\b/i.test(response.headers.get("content-type") ?? "")) {
    await reader?.cancel();
    return changed();
  }
  const decoder = new TextDecoder("utf8", { fatal: true });
  let content = "", bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((bytes += value.byteLength) > 500000) { await reader.cancel(); return changed(); }
    content += decoder.decode(value, { stream: true });
  }
  return content + decoder.decode();
}

function hourSlot(input: SimulatorAvailabilityInput, stamp: string, product: string, resource: string) {
  const at = new Date(stamp);
  const label = local(at, input.timeZone);
  if (!label.startsWith(input.date + " ")) return changed();
  const result = slot(input, label.slice(11), product, resource);
  if (+result.startsAt !== +at || !local(result.endsAt, input.timeZone).startsWith(input.date + " ")) return changed();
  return result;
}

const publicHours = z.object({
  ready: z.literal(true), checked: z.iso.datetime({ offset: true }),
  status: z.object({ gc: z.literal("live"), sq1: z.literal("live") }).strict(),
  gc: z.array(z.iso.datetime({ offset: true })).max(96),
  sq1: z.array(z.iso.datetime({ offset: true })).max(96)
});

// The public one-hour view offers GCQuad and Uneekor independently. The
// separate member sheet, checkout and longer-session offers are never read.
export async function fetchDirectBayHours(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  validate(input, 60, 30);
  const { offering } = input;
  if (offering.providerFamilyKey !== "BUP_DIRECT" || offering.bookingUrl !== "https://beunderparllc.com/book-a-bay/" ||
      input.timeZone !== "America/New_York" || offering.maxPartySize !== null ||
      !z.object({ hours: z.literal(1) }).strict().safeParse(offering.providerMetadata).success) return source();
  // This single dated request covers both bays. Let a slow response finish
  // within the normal provider limit instead of starting another request.
  const result = await read(fetchImpl, "https://beunderparllc.com/wp-json/bup-direct/v1/times?day=" + input.date + "&hours=1",
    publicHours, undefined, { useFullTimeout: true });
  // No date echo on a completely empty response. Do not declare a sold-out
  // day without a dated observation, or accept stale or partial calendars.
  const age = Date.now() - Date.parse(result.checked);
  if (age < -30_000 || age > 120_000 || !(result.gc.length || result.sq1.length)) return changed();
  return complete(input, (["gc", "sq1"] as const).flatMap(bay =>
    result[bay].map(time => hourSlot(input, time, "hour", bay))));
}

const roomSource = z.object({
  companyId: z.uuid(), facilityId: z.uuid(), locationId: z.uuid(), employmentId: z.uuid(),
  weekday: z.uuid(), weekend: z.uuid()
}).strict();
const roomService = lightspeedCatalogSchema.shape.services.element.extend({
  bookingWindowMaxInDays: z.literal(14), maxCustomers: z.literal(1)
});
const roomTimes = z.object({
  companyId: z.uuid(), variationId: z.uuid(), duration: z.literal("60"), hasSession: z.literal(false),
  service: roomService, timeZone: z.literal("America/New_York"),
  slots: z.array(z.object({
    time: z.iso.datetime({ offset: true }), employmentIds: z.tuple([z.uuid()]), locationIds: z.tuple([z.uuid()])
  })).max(144)
});

// One shared room has separate public weekday and Friday–Sunday products.
// Bind the current catalog and dated page to the same resource and staff.
export async function fetchLightspeedRoom(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  validate(input, 60, 14);
  const { offering, date } = input;
  const origin = parseLightspeedSource(offering.bookingUrl);
  const parsed = roomSource.safeParse(offering.providerMetadata);
  if (!origin || !parsed.success || offering.providerFamilyKey !== "LIGHTSPEED_ROOM" ||
      input.timeZone !== "America/New_York" || offering.maxPartySize !== null ||
      origin.companyId !== parsed.data.companyId || parsed.data.weekday === parsed.data.weekend) return source();
  const meta = parsed.data;
  const weekend = [0, 5, 6].includes(new Date(date + "T12:00:00Z").getUTCDay());
  const serviceId = weekend ? meta.weekend : meta.weekday;
  const hour = (service: z.infer<typeof roomService>) => {
    const variations = service.variations.filter(v => v.duration === 60);
    const item = variations[0];
    if (!service.bookable || !service.acceptsOnlineBooking || service.companyId !== meta.companyId ||
        service.name !== (weekend ? "Trackman Simulator Room (Fri-Sun)" : "Trackman Simulator Room (Mon-Thurs)") ||
        service.id !== serviceId || service.locationIds.length !== 1 || service.locationIds[0] !== meta.locationId ||
        service.employmentIds.length !== 1 || service.employmentIds[0] !== meta.employmentId ||
        !service.availableDurations.includes(60) || variations.length !== 1 || item.parentId !== serviceId ||
        item.companyId !== meta.companyId || !item.acceptsOnlineBooking || item.employmentId || item.locationId) return changed();
    return item.id;
  };
  const page = await html(origin.url, fetchImpl);
  verifyLightspeedDocumentUrl(page, origin.url);
  const catalog = lightspeedCatalogSchema.extend({ services: z.array(roomService).length(2) })
    .safeParse(lightspeedProps(page, ["companyId", "facilityId", "services"]));
  if (!catalog.success || catalog.data.companyId !== meta.companyId || catalog.data.facilityId !== meta.facilityId ||
      ![meta.weekday, meta.weekend].every(id => catalog.data.services.some(service => service.id === id))) return changed();
  const variationId = hour(catalog.data.services.find(service => service.id === serviceId)!);
  const query = new URLSearchParams({ facilityId: meta.facilityId, serviceId, duration: "60", variationId,
    locationId: meta.locationId, date });
  const url = origin.url + "/time?" + query;
  const sheet = await html(url, fetchImpl);
  verifyLightspeedDocumentUrl(sheet, url);
  const result = roomTimes.safeParse(lightspeedProps(sheet, ["companyId", "variationId", "duration", "slots", "service", "timeZone"]));
  if (!result.success || result.data.companyId !== meta.companyId || result.data.variationId !== variationId ||
      hour(result.data.service) !== variationId ||
      (!result.data.slots.length && !/There are no available time slots/iu.test(lightspeedDocumentText(sheet)))) return changed();
  return complete(input, result.data.slots.map(row => {
    if (row.employmentIds[0] !== meta.employmentId || row.locationIds[0] !== meta.locationId) return changed();
    return hourSlot(input, row.time, serviceId, meta.locationId);
  }));
}

const listings = z.object({
  account: slug, address: z.string().min(3), city: z.string().min(2), region: z.string().length(2),
  listings: z.array(z.object({ id: z.uuid(), slug, name: z.string().min(3) }).strict()).min(1).max(4)
}).strict();
const listing = z.object({ Success: z.literal(true), Item: z.object({ Id: z.uuid(), Name: z.string().trim(),
  AddressLine1: z.string(), City: z.string(), StateOrProvince: z.string(), MinimumRental: z.literal(120),
  MinimumNotice: z.number().int().min(0).max(168) }) });
const availability = z.object({ Success: z.literal(true), ExpiredListing: z.literal(false),
  Availabilities: z.array(z.object({ CalendarDate: z.string(), ActualBlockStartTime: wall, ActualEndTime: wall,
    AvailabilityQtyNet: z.number().int().nonnegative(), AvailabilityQty: id })).max(1000) });

export async function fetchPlaceFull(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  validate(input, 120, 21);
  const meta = listings.safeParse(input.offering.providerMetadata);
  if (!meta.success || input.offering.providerFamilyKey !== "PLACEFULL_SIMULATORS" ||
      input.offering.bookingUrl !== "https://www.thegoatna.com/golf-simulators") return source();
  const m = meta.data;
  if (new Set(m.listings.map(v => v.id)).size !== m.listings.length) return source();
  const stamp = (value: string) => value.slice(5,7) + "/" + Number(value.slice(8)) + "/" + value.slice(0,4);
  const date = stamp(input.date);
  const tomorrow = stamp(new Date(Date.parse(input.date) + 86400000).toISOString().slice(0,10));
  const api = "https://placefull.com/api/listings/";
  const slots: SimulatorAvailabilitySlot[] = [];
  for (const bay of m.listings) {
    const { Item: live } = await read(fetchImpl, api + "get?account=" + m.account + "&listingId=" + bay.slug, listing);
    if (live.Id !== bay.id || live.Name !== bay.name || !/^Simulator [1-9] - /u.test(live.Name) ||
        live.City !== m.city || live.StateOrProvince !== m.region || live.AddressLine1 !== m.address) return changed();
    const result = await read(fetchImpl, api + "getavailability", availability, JSON.stringify({
      account: m.account, listingId: live.Id, startDate: date + " 12:00 AM", endDate: tomorrow + " 12:00 AM"
    }));
    // The service may return several weeks. Never infer an empty day from a missing date.
    const day = result.Availabilities.filter(r => r.CalendarDate === date || r.CalendarDate === date.replace(/\/(\d)\//u,"/0$1/"));
    if (!day.length) return changed();
    for (const row of day) {
      const entry = slot(input, row.ActualBlockStartTime, bay.slug, live.Id);
      if (local(entry.endsAt, input.timeZone) !== input.date + " " + row.ActualEndTime ||
          row.AvailabilityQtyNet > row.AvailabilityQty) return changed();
      if (row.AvailabilityQtyNet > 0 && +entry.startsAt >= Date.now() + live.MinimumNotice * 3600000) slots.push(entry);
    }
  }
  return complete(input, slots);
}

const appointmentService = z.object({ slug, serviceId: id, name: z.string().min(4) }).strict();
const appointments = z.object({ websiteId: z.uuid(), weekday: appointmentService, weekend: appointmentService }).strict();
const startMap = z.object({ available_times: z.record(z.iso.datetime(), z.array(z.object({ resource_id: id })).min(1).max(30)) }).strict();

export async function fetchOneHourAppointments(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  validate(input, 60, 14);
  const { date, timeZone, offering } = input;
  const parsed = appointments.safeParse(offering.providerMetadata);
  if (!parsed.success || offering.providerFamilyKey !== "GODADDY_SIMULATORS" ||
      offering.bookingUrl !== "https://golfingonmainstreet.com/") return source();
  const { websiteId, weekday, weekend } = parsed.data;
  const service = [0,6].includes(new Date(date).getUTCDay()) ? weekend : weekday;
  const page = await html(offering.bookingUrl + "ola/services/" + service.slug, fetchImpl);
  const marker = '"service":{"id":' + service.serviceId + ',"name":"' + service.name + '","slug":"' + service.slug + '"';
  const start = page.indexOf(marker);
  const config = page.slice(start, start+1100);
  if (!page.includes(websiteId) || start < 0 || !config.includes('"duration":"PT1H"') ||
      !config.includes('"description":"One hour in our brand new simulator facility.') ||
      !config.includes('"book_lead_time":"PT1H"')) return changed();
  const url = new URL("https://api.ola.godaddy.com/v2/accounts/" + websiteId + "/services/" + service.serviceId + "/available_times");
  url.search = new URLSearchParams({ start_time: zonedDateTimeToDate(date + "T00:00:00", timeZone).toISOString(),
    end_time: zonedDateTimeToDate(date + "T23:59:59", timeZone).toISOString() }).toString();
  const response = await read(fetchImpl, url.href, startMap);
  const slots = Object.keys(response.available_times).map(value => {
    const instant = new Date(value);
    const entry = slot(input, local(instant, timeZone).slice(-5), String(service.serviceId), "ANY");
    if (+entry.startsAt !== +instant) return changed();
    return entry;
  });
  return complete(input, slots.filter(s => +s.startsAt >= Date.now() + 3600000));
}

const oneHourProduct = z.object({ productId: id }).strict();
export async function fetchWooAppointments(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  validate(input, 60, 7);
  const { offering, date } = input;
  const product = oneHourProduct.safeParse(offering.providerMetadata);
  if (!product.success || offering.providerFamilyKey !== "WOO_SIMULATOR_HOUR" ||
      offering.bookingUrl !== "https://cottagestreetgolf.com/product/60-minute-tee-time/") return source();
  const productId = String(product.data.productId);
  const page = await html(offering.bookingUrl, fetchImpl);
  const endpoint = "https://cottagestreetgolf.com/wp-admin/admin-ajax.php";
  if (!page.includes('class="product_title entry-title">60 Minute Tee Time</h1>') ||
      !page.includes('data-product_id="' + productId + '"') || !page.includes('"ajax_url":"' + endpoint + '"') ||
      !page.includes('data-timezone_conversion=""')) return changed();
  // The widget serializes its product identifier inside a nested query string.
  // Only the slot lookup action is sent. Never submit the store form.
  const form = new URLSearchParams({ wc_appointments_field_start_date_year: date.slice(0,4),
    wc_appointments_field_start_date_month: date.slice(5,7), wc_appointments_field_start_date_day: date.slice(8),
    wc_appointments_field_start_date_time: "", wc_appointments_field_addons_duration: "0",
    wc_appointments_field_addons_cost: "0", "add-to-cart": productId, quantity: "1" });
  const calendar = await html(endpoint, fetchImpl, new URLSearchParams({
    action: "wc_appointments_get_slots", form: form.toString(), duration: "0"
  }));
  if (!calendar.startsWith('<div class="slot_row">') || !calendar.trimEnd().endsWith("</div>")) return changed();
  const available = [...calendar.matchAll(/<li class="slot" data-slot="(\d{4})" data-remaining="([1-9]\d?)"><a href="#" data-value="(\d{1,2}:\d\d)">/gu)];
  if (!available.length || available.length > 100 || available.length !== calendar.split('data-slot=').length-1) return changed();
  return complete(input, available.map(([, compact, , time]) => {
    const value = time.padStart(5, "0");
    if (!wall.safeParse(value).success || compact !== value.replace(":", "")) return changed();
    return slot(input, value, productId, "ANY");
  }));
}
