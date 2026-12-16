import { z } from "zod";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { changed, complete, read, source } from "./public-bay-calendars";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput } from "./types";

const id = z.number().int().positive().safe();
const shop = z.string().regex(/^[a-z0-9-]+\.myshopify\.com$/u);
const duration = z.number().int().min(60).max(240).multipleOf(30);
export const sesamiSource = z.object({
  shopId: z.string().regex(/^[1-9]\d{0,13}$/u), shop, productId: id,
  location: z.string().regex(/^[a-f0-9]{24}$/u), locationName: z.string().min(3).max(160),
  publicUrl: z.string().regex(/^https:\/\/www\.[a-z0-9-]+\.com\/products\/[a-z0-9-]+$/u),
  variants: z.array(z.object({ id, minutes: duration }).strict()).min(1).max(7),
}).strict().refine(meta => new Set(meta.variants.map(v => v.minutes)).size === meta.variants.length &&
  new Set(meta.variants.map(v => v.id)).size === meta.variants.length);

const storefront = z.object({ shopId: z.string(), shopOrigin: shop, productIds: z.array(id),
  status: z.literal(true), accessToken: z.string().min(1).max(4096) });
const config = z.object({ origin: shop, product: z.object({ title: z.literal("Indoor Golf Bay Rental"), groupAppointment: z.literal(1) }),
  locations: z.array(z.object({ id: z.string(), name: z.string(), timezone: z.string(),
    resourceGroups: z.array(z.object({ hideAnyAvailable: z.literal(false),
      resources: z.array(z.object({ name: z.string().regex(/^Bay [1-9]\d?$/u) })).min(1).max(50),
    })).length(1) })).length(1) });
const calendar = z.array(z.object({ date: z.iso.date(), slots: z.array(z.object({
  startTime: z.string().regex(/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d$/u),
  duration, remainingSlots: z.number().int().positive(), status: z.literal("available"),
})).max(1440) })).length(1);

// Only the provider's public "Any Available" calendar. The anonymous storefront
// session lives for this read alone. Never choose a time (that creates a hold).
export async function fetchSesamiBays(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const { offering, durationMinutes, date, timeZone } = input;
  const parsed = sesamiSource.safeParse(offering.providerMetadata);
  if (!parsed.success || offering.providerFamilyKey !== "SESAMI_BAYS" || offering.bookingUrl !== parsed.data.publicUrl ||
      offering.active !== true || offering.publicAccessStatus !== "PUBLIC" || offering.maxPartySize !== null) return source();
  if (!z.iso.date().safeParse(date).success || !Number.isInteger(input.partySize) || input.partySize < 1) {
    throw new SimulatorAvailabilityError("INVALID_REQUEST", "Invalid simulator date or party");
  }
  const meta = parsed.data;
  const variant = meta.variants.find(v => v.minutes === durationMinutes);
  if (!variant || !offering.supportedDurationsMinutes.includes(durationMinutes)) {
    throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "This rental length is not verified");
  }
  const productId = String(meta.productId), variantId = String(variant.id);
  const url = Buffer.from(meta.publicUrl + "?variant=" + variantId).toString("base64");
  const root = "https://storefront.sesami.co";
  const entry = await read(fetchImpl, root + "/storefront?" + new URLSearchParams({
    url, shopId: meta.shopId, "target[0][productId]": productId,
  }), storefront);
  if (entry.shopOrigin !== meta.shop || entry.shopId !== meta.shopId || !entry.productIds.includes(meta.productId)) return changed();
  const setup = await read(fetchImpl, root + "/api/v1/config/" + productId + "?" +
    new URLSearchParams({ token: entry.accessToken, locale: "en" }), config);
  const location = setup.locations[0];
  if (setup.origin !== meta.shop || location.id !== meta.location || location.timezone !== timeZone ||
      location.name !== meta.locationName) return changed();
  const [day] = await read(fetchImpl, root + "/availabilities?" + new URLSearchParams({
    length: "1", start: date, accesstoken: entry.accessToken, shopId: meta.shopId,
    productId, variantId, timezone: timeZone, location: meta.location,
  }), calendar);
  if (day.date !== date) return changed();
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return complete(input, day.slots.map(slot => {
    if (slot.duration !== durationMinutes || !slot.startTime.startsWith(date + " ")) return changed();
    const startsAt = zonedDateTimeToDate(slot.startTime.replace(" ", "T"), timeZone);
    const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
    if (local.format(startsAt) !== slot.startTime || local.format(endsAt).slice(0, 10) !== date) return changed();
    return { offeringId: offering.id, sourceId: `sesami:${meta.shopId}:${variantId}:${startsAt.toISOString()}`,
      resourceId: "ANY", productId: variantId, bookingUrl: offering.bookingUrl, maxPartySize: null, startsAt, endsAt };
  }));
}
