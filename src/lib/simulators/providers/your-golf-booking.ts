import { parse, type DefaultTreeAdapterMap } from "parse5";

import { fetchWithProviderTimeout } from "@/lib/adapters/fetch-with-timeout";
import { zonedDateTimeToDate } from "@/lib/timezones";

import { SimulatorAvailabilityError, type SimulatorAvailabilityInput, type SimulatorAvailabilityResult, type SimulatorAvailabilitySlot } from "./types";

const BOOKING_ORIGIN = "https://booking.trackmangolf.com";
const API_ORIGIN = "https://api.yourgolfbooking.com";
const ID = /^[1-9]\d{0,9}$/u;
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
type Node = DefaultTreeAdapterMap["node"];
type Json = Record<string, unknown>;

function record(value: unknown): Json | null { return value && typeof value === "object" && !Array.isArray(value) ? value as Json : null; }
function fail(message: string): never { throw new SimulatorAvailabilityError("SCHEMA_CHANGED", message); }
function source(message: string): never { throw new SimulatorAvailabilityError("INVALID_SOURCE", message); }
function integer(value: unknown, min = 1, max = 1_000_000_000): number {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max) fail("The public simulator configuration has an invalid identifier or value");
  return Number(value);
}
function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail("The public simulator configuration has an invalid list");
  return value;
}

export function isYourGolfBookingPublicBookingUrl(value: string) {
  try {
    const url = new URL(value);
    return [BOOKING_ORIGIN, "https://yourgolfbooking.com", "https://www.yourgolfbooking.com"].includes(url.origin) && !url.username && !url.password && !url.search && !url.hash && /^\/venues\/[a-z0-9]+(?:-[a-z0-9]+)*\/booking(?:\/bays)?\/?$/u.test(url.pathname);
  } catch { return false; }
}

/** Signed-out published configuration and occupancy only. No cart or booking operation is used. */
export async function fetchYourGolfBookingAvailability(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch = fetch): Promise<SimulatorAvailabilityResult> {
  validateInput(input);
  const slug = new URL(input.offering.bookingUrl).pathname.split("/")[2];
  const metadata = record(input.offering.providerMetadata);
  if (!metadata || metadata.venueSlug !== slug || !ID.test(String(metadata.venueId)) || !ID.test(String(metadata.rangeId)) || !ID.test(String(metadata.publicOptionId))) source("The public simulator venue and rental identity are not verified");
  // This contract is explicitly reviewed per offering. Null is an observed
  // source value, never a conversion to a public category or false flag.
  const publicBays = metadata.rentalContract === "PUBLIC_SIMULATOR_BAYS_V1";
  const fixedHour = metadata.rentalContract === "FIXED_HOUR_V1";
  const dated = metadata.rentalContract === "PUBLIC_DATED_SLOT_V1";
  const weekend = [0, 6].includes(new Date(input.date + "T12:00:00Z").getUTCDay());
  const optionId = fixedHour && weekend ? metadata.weekendOptionId : metadata.publicOptionId;
  if ((fixedHour || dated) && (input.durationMinutes !== 60 || !ID.test(String(optionId)) ||
      metadata.category !== null || metadata.bookingWindowDaysAhead !== 14)) source("The public hour source is incomplete");
  const slotContract = fixedHour || dated || publicBays || metadata.rentalContract === "PUBLIC_SLOT_V1";
  if (publicBays && (input.offering.bookingUrl !== BOOKING_ORIGIN + "/venues/" + slug + "/booking" ||
      metadata.slotIntervalStart !== null || metadata.bookingWindowDaysAhead !== 27)) {
    source("The reviewed public simulator calendar changed");
  }
  if (!slotContract && (new URL(input.offering.bookingUrl).origin !== BOOKING_ORIGIN ||
      /\/bays\/?$/u.test(new URL(input.offering.bookingUrl).pathname))) source("The public slot source requires a reviewed rental contract");
  const selectedIds = slotContract ? list(metadata.resourceIds, 40) : null;
  if (slotContract && (!(metadata.category === null || metadata.category === "baytime") ||
      !(metadata.maintenanceMode === null || metadata.maintenanceMode === false) ||
      ![0, 30].includes(Number(metadata.slotIntervalStart ?? 0)) ||
      !selectedIds?.length || selectedIds.some(value => typeof value !== "string" || !ID.test(value)) ||
      new Set(selectedIds).size !== selectedIds.length)) source("The reviewed public slot contract is incomplete");
  const horizonDays = slotContract ? integer(metadata.bookingWindowDaysAhead, 1, 365) : 14;
  const htmlUrl = new URL(input.offering.bookingUrl);
  htmlUrl.pathname = htmlUrl.pathname.replace(/\/$/u, "");
  if (publicBays) htmlUrl.pathname += "/simulator-bays";
  else if (!htmlUrl.pathname.endsWith("/bays")) htmlUrl.pathname += "/bays";
  const html = await publicRead(htmlUrl, "text/html", 1_500_000, fetchImpl);
  const config = parsePublicConfig(html);
  const venue = record(config.venue);
  const ranges = record(config.ranges);
  const bays = record(config.bays);
  if (!venue || String(integer(venue.id)) !== String(metadata.venueId) || venue.slug !== slug || venue.timezone !== input.timeZone || venue.status !== "live" || venue.maintenanceMode !== (slotContract ? metadata.maintenanceMode : false)) source("The public simulator venue changed identity or availability state");
  const rangeItems = list(ranges?.items, 20).map(record);
  const range = rangeItems.find(item => item && String(item.id) === String(metadata.rangeId));
  // The official UI applies slotIntervalStart only when slotInterval > 30.
  // On this strictly 30-minute grid, a reviewed offset of 30 is inert. Keep
  // its exact observed value fenced; do not shift or invent interval starts.
  const expectedOffset = publicBays || fixedHour ? null : slotContract ? metadata.slotIntervalStart ?? 0 : 0;
  if (!range || rangeItems.filter(item => item && String(item.id) === String(metadata.rangeId)).length !== 1 || range.venue !== venue.id || range.slug !== (publicBays ? "simulator-bays" : "bays") || range.bookable !== true || range.slotDuration !== 30 || range.slotInterval !== (fixedHour ? null : 30) || range.slotIntervalStart !== expectedOffset || range.assumeOpen !== true || (!slotContract && range.bookingUi !== "standard") || (fixedHour ? range.customerBookingUi !== null || range.bookingUi !== "new-grid-vertical" : range.customerBookingUi !== "slots") || list(range.openingTimes, 100).length !== 0) source("The public simulator range settings changed");
  const observedHorizon = integer(range.maxBookAheadValue, 1, 365) *
    (range.maxBookAheadUnit === "day" ? 1 : range.maxBookAheadUnit === "week" ? 7 : 0);
  // A rolling month always includes the next 27 complete local dates.
  if (publicBays ? range.maxBookAheadValue !== 1 || range.maxBookAheadUnit !== "month" :
      observedHorizon !== horizonDays || (!slotContract && (range.maxBookAheadValue !== 2 || range.maxBookAheadUnit !== "week"))) source("The reviewed simulator booking horizon changed");
  const options = list(bays?.bayOptions, 100).map(record);
  const option = options.find(item => item && String(item.id) === String(optionId));
  if (!option || options.filter(item => item && String(item.id) === String(optionId)).length !== 1 || option.venue !== venue.id || (!slotContract && option.name !== "Public Rate") || option.adminOnly !== false || option.disabled !== false || option.waitlisted !== false || option.type !== "simulator" || option.category !== (slotContract ? metadata.category : "baytime") || option.duration !== (fixedHour ? 2 : 1) || option.durationType !== (fixedHour ? "fixed" : "slot") || (option.bufferPeriodMinutes !== 0 && !(fixedHour && option.bufferPeriodMinutes === null)) || list(option.appliedRequiredPerks, 20).length !== 0 || list(option.restrictions, 20).length !== 0) source("The published simulator rental changed");
  const minimum = integer(option.minBookingDuration, 1, slotContract ? 48 : 8);
  const maximum = integer(option.maxBookingDuration, minimum, slotContract ? 48 : 8);
  const capacity = option.maxPlayers === null ? null : integer(option.maxPlayers, 1, 20);
  if (option.minPlayers !== null && option.minPlayers !== undefined) integer(option.minPlayers, 1, 20);
  if (input.durationMinutes / 30 < minimum || input.durationMinutes / 30 > maximum) throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "The published simulator rental does not support this session length");
  const maxPartySize = capacity === null ? input.offering.maxPartySize : Math.min(capacity, input.offering.maxPartySize ?? capacity);
  const resourceItems = list(bays?.items, 100).map(record);
  const allIds = resourceItems.map(item => item ? String(integer(item.id)) : fail("The simulator resource list is malformed"));
  if (new Set(allIds).size !== allIds.length || selectedIds?.some(id => !allIds.includes(String(id)))) source("The reviewed simulator resource list changed");
  const venueBayRanges = slotContract ? new Map<string, number>(resourceItems.map(item => {
    if (!item || item.venue !== venue.id) source("The published simulator bay changed venue identity");
    return [String(integer(item.id)), integer(item.range)] as const;
  })) : undefined;
  const restrictions = new Map<string, [number, number][]>();
  const resources = resourceItems.filter(item => item && (selectedIds ? selectedIds.includes(String(item.id)) : item.range === range.id)).map(item => {
    if (!item || item.range !== range.id || item.venue !== venue.id || item.type !== "simulator" || item.bookable !== true || !list(item.options, 100).map(value => String(integer(value))).includes(String(option.id)) || !list(item.appliedOptions, 100).map(value => String(integer(value))).includes(String(option.id))) source("The public simulator bay settings changed");
    restrictions.set(String(item.id), list(item.restrictedTimes, 100).map(parseBayRestriction));
    return String(integer(item.id));
  });
  if (!resources.length || resources.length > 40 || new Set(resources).size !== resources.length) source("The public simulator bay list is missing or ambiguous");
  if (fixedHour && (option.name !== (weekend ? "1 Hour Weekend" : "1 Hour Weekday") ||
      option.slotSchedules !== null || option.minPlayers !== 1 || !list(option.purchaseOptions, 10).some(p => record(p)?.name === "Guest") ||
      metadata.slotIntervalStart !== null || metadata.maintenanceMode !== null || !Number.isInteger(option.price) ||
      Number(option.price) <= 0 || resources.length !== 1)) source("The one-hour guest rental changed");
  let hours = publicBays || dated ? publicRentalHours(range, option, metadata, input.date, dated) : parseHours(range.openingHours, input.date, slotContract);
  if (fixedHour && new Date(input.date + "T12:00:00Z").getUTCDay() === 0) {
    const closing = integer(metadata.sundayEndMinute, 60, 1440);
    hours = hours.map(([start, end]): [number, number] => [start, Math.min(end, closing)]);
  }
  const localParts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: input.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).map(part => [part.type, part.value]));
  const localToday = `${localParts.year}-${localParts.month}-${localParts.day}`;
  const requestedDay = Date.parse(`${input.date}T00:00:00Z`);
  const today = Date.parse(`${localToday}T00:00:00Z`);
  if (requestedDay < today || requestedDay > today + horizonDays * 86_400_000) throw new SimulatorAvailabilityError("INVALID_REQUEST", "The requested simulator date is outside the published booking window");
  const apiUrl = new URL(`/venue/${slug}/bookings/public`, API_ORIGIN);
  const dayStart = zonedDateTimeToDate(`${input.date}T00:00:00`, input.timeZone);
  const nextDay = new Date(`${input.date}T00:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const nextLocalDay = zonedDateTimeToDate(`${nextDay.toISOString().slice(0, 10)}T00:00:00`, input.timeZone);
  const offset = (date: Date, wall: string) => {
    const minutes = Math.round((Date.parse(`${input.date}T${wall}Z`) - date.getTime()) / 60_000);
    return `${minutes < 0 ? "-" : "+"}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0")}:${String(Math.abs(minutes) % 60).padStart(2, "0")}`;
  };
  // Occupancy may start the previous day. Include every interval up to the
  // same 24-hour maximum accepted by the payload parser, across DST changes.
  const occupancyStart = new Date(dayStart.getTime() - 24 * 60 * 60_000);
  apiUrl.search = new URLSearchParams({ start_gte: occupancyStart.toISOString(), start_lte: `${input.date}T23:59:59${offset(new Date(nextLocalDay.getTime() - 1000), "23:59:59")}` }).toString();
  let payload: unknown;
  try { payload = JSON.parse(await publicRead(apiUrl, "application/json", 400_000, fetchImpl)); }
  catch (error) { if (error instanceof SimulatorAvailabilityError) throw error; fail("The public simulator bookings response is invalid JSON"); }
  const slots = buildSlots(input, resources, option.id, range.id, venue.id, maxPartySize, hours, payload, venueBayRanges, restrictions);
  return { slots, complete: true, observedAt: new Date(), evidenceUrl: apiUrl.toString() };
}

// An all-day range includes membership access. Intersect the venue's reviewed
// public window with the named public rate, including closures mid-session.
function publicRentalHours(range: Json, option: Json, metadata: Json, date: string, dated = false): [number, number][] {
  if (range.openingHours !== WEEKDAYS.slice(1).concat("Su").map(day => day + " open").join(";") ||
      option.name !== (dated ? "Public Sim Rental" : "Public Rate") || option.minPlayers !== 1 || option.maxPlayers !== metadata.publicCapacity ||
      !Number.isInteger(option.price) || Number(option.price) <= 0) source("The public rental terms changed");
  const opening = integer(metadata.publicStartMinute, 1, 1439);
  const closing = integer(metadata.publicEndMinute, opening + 1, 1440);
  if (opening % 30 || closing % 30) source("The public hours are off the simulator grid");
  const sheets = list(option.slotSchedules, dated ? 24 : 1).map(record).filter(row => {
    if (!row || !dated) return true;
    for (const value of [row.from, row.to]) {
      if (value !== null && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value) ||
          !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value))
        source("The rental schedule date changed");
    }
    if (row.from && row.to && String(row.from) > String(row.to)) source("The rental schedule is reversed");
    return (!row.from || String(row.from) <= date) && (!row.to || String(row.to) >= date);
  });
  const sheet = sheets.length === 1 ? sheets[0] : null;
  const weekday = WEEKDAYS[new Date(date + "T12:00:00Z").getUTCDay()];
  const prices = record(record(sheet?.schedule)?.[weekday]);
  if (!sheet || (!dated && (sheet.from !== null || sheet.to !== null)) || !prices || !Object.hasOwn(prices, "0"))
    source("The public rental schedule changed");
  const windows: [number, number][] = [];
  const changes = Object.entries(prices);
  for (const [i, [key, rate]] of changes.entries()) {
    const minute = Number(key);
    if (String(minute) !== key || !Number.isInteger(minute) || minute < 0 || minute >= 1440 || minute % 30)
      source("The public rental schedule has an invalid transition");
    if (rate === "unavailable") continue;
    if (rate !== null && (!Number.isInteger(rate) || Number(rate) <= 0)) source("The public rental rate changed");
    const start = Math.max(opening, minute);
    const end = Math.min(closing, Number(changes[i + 1]?.[0] ?? 1440));
    if (end <= start) continue;
    const last = windows.at(-1);
    if (last && last[1] === start) last[1] = end;
    else windows.push([start, end]);
  }
  return windows;
}

function parsePublicConfig(html: string): Json {
  const scripts: string[] = [];
  const visit = (node: Node) => {
    if ("tagName" in node && node.tagName === "script" && node.attrs.some(attr => attr.name === "id" && attr.value === "__NEXT_DATA__")) scripts.push("childNodes" in node ? node.childNodes.map(child => "value" in child ? child.value : "").join("") : "");
    else if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(html));
  if (scripts.length !== 1) fail("The public simulator configuration is missing or ambiguous");
  try { const data = record(JSON.parse(scripts[0])); const config = record(record(record(data?.props)?.pageProps)?.initialReduxState); if (config) return config; }
  catch { /* classified below */ }
  fail("The public simulator configuration is unreadable");
}

function parseBayRestriction(value: unknown): [number, number] {
  const item = record(value);
  if (item?.__component !== "time-ranges.date-range" || item.effect !== "restricted")
    source("The public simulator bay restriction changed");
  const instant = (raw: unknown) => {
    if (typeof raw !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(raw) ||
        !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString() !== raw)
      source("The public simulator restriction time is invalid");
    return Date.parse(raw);
  };
  const start = instant(item.fromDate), end = instant(item.toDate);
  if (end <= start) source("The public simulator restriction interval is invalid");
  return [start, end];
}

function holidayDate(value: string) {
  const [year, month, day] = value.split(" ");
  const monthNumber = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(month) + 1;
  const iso = [year, String(monthNumber).padStart(2, "0"), day.padStart(2, "0")].join("-");
  if (!Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0, 10) !== iso)
    fail("The public simulator dated hours are invalid");
  return iso;
}

function parseHours(value: unknown, date: string, slotContract = false): [number, number][] {
  if (typeof value !== "string" || value.length > 2_000) fail("The public simulator opening hours are invalid");
  const weekday = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
  let weekly: [number, number][] | null = null;
  let dated: [number, number][] | null = null;
  const seen = new Set<string>();
  for (const part of value.split(";")) {
    const line = part.trim();
    const match = line.match(/^(Mo|Tu|We|Th|Fr|Sa|Su|\d{4} [A-Z][a-z]{2} \d{1,2}(?:-\d{4} [A-Z][a-z]{2} \d{1,2})?) (off|\d{2}:\d{2}-\d{2}:\d{2} open)$/u);
    if (!match || seen.has(match[1])) fail("The public simulator opening hours format changed");
    seen.add(match[1]);
    const intervals: [number, number][] = [];
    if (match[2] !== "off") {
      const times = match[2].match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2}) open$/u)!;
      const start = Number(times[1]) * 60 + Number(times[2]);
      const end = Number(times[3]) * 60 + Number(times[4]);
      if (Number(times[2]) > 59 || Number(times[4]) > 59) fail("The public simulator opening interval has invalid clock minutes");
      if (start >= end) fail("The public simulator opening interval is not increasing");
      if (end > 1440) fail("The public simulator opening interval exceeds the venue day");
      if (!slotContract && start % 30 !== 0) fail("The public simulator opening interval starts outside the slot grid");
      // Reviewed ranges have a validated 30-minute grid with zero offset.
      // Round forward only: never offer time before opening or extend closing.
      const firstSlot = slotContract ? Math.ceil(start / 30) * 30 : start;
      if (firstSlot < end) intervals.push([firstSlot, end]);
    }
    if (match[1] === weekday) weekly = intervals;
    if (match[1].length > 2) {
      const [first, last = first] = match[1].split("-").map(holidayDate);
      if (first > last) fail("The public simulator dated hours are invalid");
      if (first <= date && date <= last) {
        if (dated !== null) fail("The public simulator dated hours overlap");
        dated = intervals;
      }
    }
  }
  if (!weekly) fail("The public simulator weekday hours are missing");
  return dated ?? weekly;
}

export function buildSlots(input: SimulatorAvailabilityInput, resources: string[], productId: unknown, rangeId: unknown, venueId: unknown, maxPartySize: number | null, hours: [number, number][], occupancy: unknown, venueBayRanges?: ReadonlyMap<string, number>, restrictions?: ReadonlyMap<string, [number, number][]>): SimulatorAvailabilitySlot[] {
  const items = list(occupancy, 1_000).map(record);
  const blocked = new Map(resources.map(id => [id, [...(restrictions?.get(id) ?? [])]]));
  for (const item of items) {
    // Some public bookings omit the range but still name a published bay. Only
    // the freshly verified venue map can supply that identity; never skip them.
    const occupiedRangeId = item?.rangeId === null ? venueBayRanges?.get(String(item.bayId)) : item?.rangeId;
    // Tentative and attended sessions still occupy their named bay. Block
    // the full interval, including any overlap across local midnight.
    if (!item || !ID.test(String(item.id)) ||
        (item.status !== "confirmed" && item.status !== "attended" && item.status !== "tentative") ||
        item.type !== "bay" || !ID.test(String(item.bayOptionId)) || !ID.test(String(occupiedRangeId)) ||
        (!venueBayRanges && (occupiedRangeId !== rangeId || !blocked.has(String(item.bayId)))) ||
        !ID.test(String(item.bayId)) || typeof item.bayRef !== "string" || !/^\d{1,3}$/u.test(item.bayRef))
      fail("The public simulator occupancy changed shape or identity");
    if (venueBayRanges && venueBayRanges.get(String(item.bayId)) !== occupiedRangeId) fail("The public simulator occupancy does not match its published bay and range");
    const start = Date.parse(String(item.start));
    const end = Date.parse(String(item.end));
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(String(item.start)) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(String(item.end)) || !Number.isFinite(start) || !Number.isFinite(end) || start >= end || end - start > 24 * 60 * 60_000) fail("The public simulator occupancy interval is invalid");
    if (blocked.has(String(item.bayId))) {
      if (occupiedRangeId !== rangeId) fail("The selected simulator bay changed range identity");
      blocked.get(String(item.bayId))!.push([start, end]);
    }
  }
  const slots: SimulatorAvailabilitySlot[] = [];
  for (const resourceId of resources) for (const [start, end] of hours) for (let minute = start; minute + input.durationMinutes <= end; minute += 30) {
    const startsAt = venueTime(input.date, minute, input.timeZone);
    const endsAt = venueTime(input.date, minute + input.durationMinutes, input.timeZone);
    if (endsAt.getTime() - startsAt.getTime() !== input.durationMinutes * 60_000) fail("The public simulator interval crosses a timezone transition");
    if (blocked.get(resourceId)!.some(([busyStart, busyEnd]) => startsAt.getTime() < busyEnd && endsAt.getTime() > busyStart)) continue;
    slots.push({ sourceId: `your-golf-booking:${input.offering.id}:${venueId}:${rangeId}:${productId}:${resourceId}:${startsAt.toISOString()}`, offeringId: input.offering.id, resourceId, productId: String(productId), startsAt, endsAt, maxPartySize, bookingUrl: input.offering.bookingUrl });
  }
  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.resourceId.localeCompare(b.resourceId));
}

function venueTime(date: string, minute: number, zone: string) {
  if (minute < 0 || minute > 1440) fail("The public simulator interval extends outside the venue date");
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCMinutes(minute);
  const wall = next.toISOString().slice(0, 19);
  const instant = zonedDateTimeToDate(wall, zone);
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const format = (date: Date) => { const p = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`; };
  if (format(instant) !== wall || [-60, 60].some(delta => format(new Date(instant.getTime() + delta * 60_000)) === wall)) fail("The public simulator wall time is ambiguous");
  return instant;
}

function validateInput(input: SimulatorAvailabilityInput) {
  if (!isYourGolfBookingPublicBookingUrl(input.offering.bookingUrl)) source("The simulator booking URL is not a public Trackman venue calendar");
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.date) || !Number.isFinite(Date.parse(`${input.date}T12:00:00Z`)) || new Date(`${input.date}T12:00:00Z`).toISOString().slice(0, 10) !== input.date || !Number.isInteger(input.durationMinutes) || input.durationMinutes < 30 || input.durationMinutes > 240 || input.durationMinutes % 30 !== 0 || !Number.isInteger(input.partySize) || input.partySize < 1 || input.partySize > 8 || !input.offering.id || input.offering.id.length > 200 || (input.offering.maxPartySize !== null && (!Number.isInteger(input.offering.maxPartySize) || input.offering.maxPartySize < 1 || input.offering.maxPartySize > 20))) throw new SimulatorAvailabilityError("INVALID_REQUEST", "The simulator availability request is invalid");
  try { new Intl.DateTimeFormat("en-US", { timeZone: input.timeZone }).format(); }
  catch { throw new SimulatorAvailabilityError("INVALID_REQUEST", "The simulator venue timezone is invalid"); }
  if (input.offering.supportedDurationsMinutes.length && !input.offering.supportedDurationsMinutes.includes(input.durationMinutes)) throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "This simulator offering does not support the requested session length");
}

async function publicRead(url: URL, contentType: string, maxBytes: number, fetchImpl: typeof fetch) {
  let response: Response;
  try { response = await fetchWithProviderTimeout(url, { method: "GET", redirect: "manual", cache: "no-store", credentials: "omit", headers: { Accept: contentType } }, fetchImpl); }
  catch { throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator calendar could not be reached", true); }
  if (!response.ok) throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator calendar could not be read", response.status === 429 || response.status >= 500, response.status, response.headers.get("retry-after"));
  if (response.url && response.url !== url.toString()) source("The simulator calendar changed its requested destination");
  if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== contentType || Number(response.headers.get("content-length")) > maxBytes || !response.body) fail("The public simulator calendar response changed type or size");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; bytes += value.byteLength; if (bytes > maxBytes) { await reader.cancel(); fail("The public simulator calendar response exceeded its size limit"); } text += decoder.decode(value, { stream: true }); } return text + decoder.decode(); }
  catch (error) { if (error instanceof SimulatorAvailabilityError) throw error; throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator calendar response could not be read", true); }
  finally { reader.releaseLock(); }
}
