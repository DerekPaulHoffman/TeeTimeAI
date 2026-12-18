import { parseFragment } from "parse5";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { z } from "zod";
import { fetchWithProviderTimeout, PROVIDER_REQUEST_TIMEOUT_MS } from "@/lib/adapters/fetch-with-timeout";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput, type SimulatorAvailabilityResult,
  type SimulatorAvailabilitySlot } from "./types";

export function changed(): never {
  throw new SimulatorAvailabilityError("SCHEMA_CHANGED", "The public simulator calendar no longer matches the reviewed rental");
}

export function source(): never {
  throw new SimulatorAvailabilityError("INVALID_SOURCE", "The reviewed public simulator source is incomplete");
}

export async function read<T extends z.ZodType>(fetchImpl: typeof fetch, url: string, schema: T, body?: string,
  options: { jsonp?: boolean; alias?: string; square?: boolean; useFullTimeout?: boolean } = {}): Promise<z.output<T>> {
  try {
    const response = await fetchWithProviderTimeout(url, {
      method: body ? "POST" : "GET", body, cache: "no-store", credentials: "omit", redirect: "manual",
      headers: { Accept: "application/json", ...(body && { "Content-Type": "application/json" }),
        ...(options.alias && { "x-be-alias": options.alias }),
        ...(options.square && { origin: "https://book.squareup.com", referer: "https://book.squareup.com/" }) }
    }, fetchImpl, options.useFullTimeout ? PROVIDER_REQUEST_TIMEOUT_MS : 8000);
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator calendar could not be read",
        response.status === 429 || response.status >= 500, response.status, response.headers.get("retry-after"));
    }
    const reader = response.body?.getReader();
    if (!reader || !/^application\/json\b/iu.test(response.headers.get("content-type") ?? "")) return changed();
    let bytes = 0, json = "";
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 1_000_000) { await reader.cancel(); return changed(); }
      json += decoder.decode(part.value, { stream: true });
    }
    json += decoder.decode();
    if (options.jsonp) {
      // Treat the fixed callback wrapper as data. Never execute provider scripts.
      if (!json.startsWith("showCalendar(") || !json.endsWith(")")) return changed();
      json = json.slice("showCalendar(".length, -1);
    }
    const parsed = schema.safeParse(JSON.parse(json));
    if (!parsed.success) return changed();
    return parsed.data;
  } catch (error) {
    if (error instanceof SimulatorAvailabilityError) throw error;
    if (error instanceof SyntaxError) return changed();
    throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator calendar was unavailable", true);
  }
}

export function validate(input: SimulatorAvailabilityInput, family: string, duration = 60) {
  const { offering, date, durationMinutes, partySize } = input;
  if (offering.providerFamilyKey !== family || offering.active === false ||
      (offering.publicAccessStatus && offering.publicAccessStatus !== "PUBLIC") || !offering.maxPartySize) source();
  if (durationMinutes !== duration || !offering.supportedDurationsMinutes.includes(duration))
    throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "This rental does not offer the requested duration");
  if (!z.iso.date().safeParse(date).success || !Number.isInteger(partySize) || partySize < 1)
    throw new SimulatorAvailabilityError("INVALID_REQUEST", "Invalid public simulator request");
  if (partySize > offering.maxPartySize)
    throw new SimulatorAvailabilityError("PARTY_TOO_LARGE", "The requested party exceeds the simulator limit");
  return offering.maxPartySize;
}

export function interval(input: SimulatorAvailabilityInput, start: string, end: string, minutes: number) {
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: input.timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const instant = (value: string) => {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00(?:\.0{1,7})?[+-]\d\d:\d\d$/u.test(value) || !value.startsWith(input.date + "T")) return changed();
    const at = new Date(value);
    if (!Number.isFinite(at.getTime()) || local.format(at).replace(" ", "T") !== value.slice(0,19)) return changed();
    return at;
  };
  const startsAt = instant(start), endsAt = instant(end);
  if (endsAt.getTime() - startsAt.getTime() !== minutes * 60000) return changed();
  return { startsAt, endsAt };
}

export function complete(input: SimulatorAvailabilityInput, slots: SimulatorAvailabilitySlot[]): SimulatorAvailabilityResult {
  if (new Set(slots.map(s => s.sourceId)).size !== slots.length) return changed();
  const observedAt = new Date();
  return { slots: slots.filter(s => s.startsAt > observedAt), observedAt, complete: true, evidenceUrl: input.offering.bookingUrl };
}

const id = z.number().int().positive();
const tenForeSource = z.object({ vanity: z.string().regex(/^[a-z0-9-]{2,64}$/u), golfCourseId: id,
  courseName: z.string().min(3), activityTypeId: id, resourceId: id, scheduleId: id, feeId: id }).strict();
const success = z.object({ successful: z.literal(true), errorCode: z.null() });
const simulator = z.literal("Golf Simulator");

export async function fetchTenForeSimulator(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const capacity = validate(input, "TENFORE_ACTIVITIES");
  const { offering, date, partySize } = input;
  const parsed = tenForeSource.safeParse(offering.providerMetadata);
  if (!parsed.success || offering.bookingUrl !== "https://fox.tenfore.golf/" + parsed.data.vanity + "/activities/simulator-bays") return source();
  const meta = parsed.data;
  const base = "https://swan.tenfore.golf/api/";
  const venue = await read(fetchImpl, base + "GolfCourse/GetGolfCourseByVanity?vanityName=" + meta.vanity,
    z.object({ golfCourseID: id, name: z.string(), vanityName: z.string(), timeZoneName: z.string(), statusID: z.literal(100) }));
  if (venue.golfCourseID !== meta.golfCourseId || venue.name !== meta.courseName ||
      venue.vanityName !== meta.vanity || venue.timeZoneName !== input.timeZone) return changed();
  const types = await read(fetchImpl, base + "Activities/GetTypes?golfCourseId=" + meta.golfCourseId,
    z.object({ status: success, activityTypes: z.array(z.object({ activityTypeId: id, title: z.string(), membersOnly: z.boolean(),
      disableReserve: z.boolean(), shareSlots: z.boolean() })).max(50) }));
  const matches = types.activityTypes.filter(t => t.title === "Simulator Bays");
  if (matches.length !== 1 || matches[0].activityTypeId !== meta.activityTypeId || matches[0].membersOnly ||
      matches[0].disableReserve || matches[0].shareSlots) return changed();
  const { resources } = await read(fetchImpl, base + "Activities/GetResources?golfCourseId=" + meta.golfCourseId +
    "&activityTypeId=" + meta.activityTypeId, z.object({ status: success,
    resources: z.array(z.object({ activityResourceId: id, title: simulator, maxCapacity: id })).length(1) }));
  if (resources[0].activityResourceId !== meta.resourceId || resources[0].maxCapacity !== capacity) return changed();
  const params = new URLSearchParams({ golfCourseID: String(meta.golfCourseId), activityResourceIDs: String(meta.resourceId),
    date, playerCount: String(partySize) });
  const availability = z.object({ status: success.extend({ exMessage: z.null().optional(), messageForUser: z.null().optional(),
    messageForDev: z.null().optional() }), resourceAvailability: z.array(z.object({ activityResourceId: id, scheduleId: id,
      scheduleTitle: simulator, availableSlots: z.array(z.object({ startTime: z.string(), endTime: z.string(),
        remainingCapacity: z.number().int().nonnegative(), fee: z.object({ activityFeeId: id, title: simulator, minutes: z.literal(60) }) })).max(144)
    })).max(1) });
  const load = () => read(fetchImpl, base + "Activities/GetAvailabilityBatch?" + params, availability);
  const { resourceAvailability: [day] } = await load();
  // The public page reports no resources for today's filters after the last start.
  // An empty array omits the schedule ID. Verify the same bay and schedule on
  // the next calendar day before accepting it, never borrowing tomorrow's slots.
  let checked = input;
  if (!day) {
    if (new Intl.DateTimeFormat("sv-SE", { timeZone: input.timeZone }).format(new Date()) !== date) return changed();
    checked = { ...input, date: new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10) };
    params.set("date", checked.date);
  }
  const schedule = day ?? (await load()).resourceAvailability[0];
  if (!schedule || schedule.activityResourceId !== meta.resourceId || schedule.scheduleId !== meta.scheduleId) return changed();
  const slots = schedule.availableSlots.flatMap(s => {
    const times = interval(checked, s.startTime, s.endTime, 60);
    if (s.fee.activityFeeId !== meta.feeId || s.remainingCapacity > capacity) return changed();
    if (!day || s.remainingCapacity < partySize) return [];
    return [{ ...times, sourceId: ["tenfore", meta.golfCourseId, meta.resourceId, times.startsAt.toISOString()].join(":"),
      offeringId: offering.id, resourceId: String(meta.resourceId), productId: String(meta.feeId),
      maxPartySize: s.remainingCapacity, bookingUrl: offering.bookingUrl }];
  });
  return complete(input, slots);
}

const albaSource = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(80), venueId: z.uuid(),
  resourceIds: z.array(z.uuid()).min(1).max(40).refine(ids => ids.length === new Set(ids).size),
  publicCapacity: id, bookingWindowDaysAhead: id
}).strict();
// Read only the public calendar. Do not request customer, reservation or payment details.
const query = `query GetLocationCalendarHookExplicitV2($slug: String!, $date: String!, $resourceType: ResourceType!) {
  locationBySlugForCalendar(slug: $slug, date: $date, resourceType: $resourceType) {
    id timezone isOpen24h bookingDuration viewSlotLength openingClosingMatrix allowBookingDaysInAdvance
    isClosedOrOverridden { closed overridden }
    locationCalendar {
      resourceWithCalendar {
        id name resourceType isDateAllowed type bookable
        slots { resourceId startTime endTime durationInMinutes isBenefitUsed availability { state } }
      }
    }
  }
}`;
const hours = z.object({ closed: z.boolean(), opening: z.iso.time({ precision: -1 }), closing: z.iso.time({ precision: -1 }) });
const calendar = z.object({
  id: z.uuid(), timezone: z.string(), isOpen24h: z.literal(false), bookingDuration: z.literal(0.5),
  viewSlotLength: z.literal(30), allowBookingDaysInAdvance: id, openingClosingMatrix: z.record(z.string(), hours),
  isClosedOrOverridden: z.object({ closed: z.boolean(), overridden: z.literal(false) }),
  locationCalendar: z.object({ resourceWithCalendar: z.array(z.object({
    id: z.uuid(), resourceType: z.literal("SIM"), isDateAllowed: z.boolean(), bookable: z.boolean(),
    slots: z.array(z.object({ resourceId: z.uuid(), startTime: z.string(), endTime: z.string(), durationInMinutes: z.literal(30),
      isBenefitUsed: z.literal(false), availability: z.object({ state: z.string().min(1).max(60) }) })).max(48)
  })).max(40) })
});

export async function fetchAlbaSimulator(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const capacity = validate(input, "ALBA_PLAY");
  const { offering, date } = input;
  const parsed = albaSource.safeParse(offering.providerMetadata);
  if (!parsed.success || offering.bookingUrl !== "https://albaplay.com/en/venue/" + parsed.data.slug ||
      capacity !== parsed.data.publicCapacity) return source();
  const meta = parsed.data;
  const result = await read(fetchImpl, "https://albaplay.com/api/graphql",
    z.object({ data: z.object({ locationBySlugForCalendar: calendar }), errors: z.never().optional() }),
    JSON.stringify({ operationName: "GetLocationCalendarHookExplicitV2", query, variables: { slug: meta.slug, resourceType: "SIM", date } }));
  const location = result.data.locationBySlugForCalendar;
  if (location.id !== meta.venueId || location.timezone !== input.timeZone ||
      location.allowBookingDaysInAdvance !== meta.bookingWindowDaysAhead) return changed();
  const day = location.openingClosingMatrix[String(new Date(date + "T12:00:00Z").getUTCDay() || 7)];
  const bays = location.locationCalendar.resourceWithCalendar;
  if (!day || day.closed !== location.isClosedOrOverridden.closed) return changed();
  if (day.closed && !bays.length) return complete(input, []);
  if (day.closed || day.opening >= day.closing || bays.length !== meta.resourceIds.length ||
      new Set(bays.map(b => b.id)).size !== bays.length || bays.some(b => !meta.resourceIds.includes(b.id))) return changed();
  // This calendar removes elapsed slots, including the last one at closing.
  // Only today's verified roster can be empty, and only after local close.
  if (bays.every(b => b.isDateAllowed && b.bookable && !b.slots.length)) {
    const now = new Date();
    if (new Intl.DateTimeFormat("sv-SE", { timeZone: input.timeZone }).format(now) !== date ||
        !(zonedDateTimeToDate(date + "T" + day.closing, input.timeZone) <= now)) return changed();
    return complete(input, []);
  }
  const slots: SimulatorAvailabilitySlot[] = [];
  for (const bay of bays) {
    if (!bay.isDateAllowed || !bay.bookable || !bay.slots.length) return changed();
    const available = new Map<number, Date>();
    const seen = new Set<number>();
    const minutes = (clock: string) => Number(clock.slice(0,2)) * 60 + Number(clock.slice(3,5));
    // The public day view removes elapsed times. Every future half hour still
    // needs an explicit state, including unavailable periods in the middle.
    const opening = +zonedDateTimeToDate(date + "T" + day.opening, input.timeZone);
    const closing = +zonedDateTimeToDate(date + "T" + day.closing, input.timeZone);
    if (closing - opening !== (minutes(day.closing) - minutes(day.opening)) * 60_000) return changed();
    for (const s of bay.slots) {
      const { startsAt, endsAt } = interval(input, s.startTime, s.endTime, 30);
      if (s.resourceId !== bay.id || seen.has(startsAt.getTime()) || s.startTime.slice(11,16) < day.opening ||
          s.endTime.slice(11,16) > day.closing || (minutes(s.startTime.slice(11,16)) - minutes(day.opening)) % 30 !== 0) return changed();
      seen.add(startsAt.getTime());
      if (s.availability.state === "AVAILABLE") available.set(startsAt.getTime(), endsAt);
    }
    for (let t = opening; t < closing; t += 30 * 60_000) {
      if (t > Date.now() && !seen.has(t)) return changed();
    }
    // One hour needs two consecutive available half hours in the same physical bay.
    for (const [start, middle] of available) {
      const endsAt = available.get(middle.getTime());
      if (!endsAt) continue;
      slots.push({ sourceId: ["alba", meta.venueId, bay.id, start].join(":"), resourceId: bay.id,
        offeringId: offering.id, productId: "SIM-60", startsAt: new Date(start), endsAt, maxPartySize: capacity, bookingUrl: offering.bookingUrl });
    }
  }
  return complete(input, slots);
}

const groupSource = z.object({
  accountId: id, locationId: id, categoryId: id, publicUrl: z.url({ protocol: /^https$/u }), locationName: z.string().min(2),
  timeZone: z.string().min(3), bayNames: z.array(z.string().regex(/^Golf Simulator [1-9]\d?$/u)).min(1).max(20)
}).strict();

function clock(value: string) {
  const parts = /^([1-9]|1[0-2]):([0-5]\d)(am|pm)$/u.exec(value);
  if (!parts) return changed();
  return String(Number(parts[1]) % 12 + (parts[3] === "pm" ? 12 : 0)).padStart(2,"0") + ":" + parts[2] + ":00";
}

function groupOpen(html: string, date: string) {
  const links = parseFragment(html).childNodes.flatMap(node => "tagName" in node && node.tagName === "a"
    ? [Object.fromEntries(node.attrs.map(a => [a.name, a.value]))] : []);
  const [description, state] = links;
  if (links.length !== 2 || description.class !== "descGXP" || description["data-date"] !== date ||
      description["data-virtual"] !== "0" || description["data-live"] !== "0" || !/^\d+$/u.test(description.alt) ||
      state.alt !== description.alt || state.class !== "signUpGXP" || state["data-waitlist"] !== "") return changed();
  // Today's calendar also includes past windows. Their remaining capacity
  // cannot be booked and must not invalidate the later public sessions.
  if (state.textmsg === "CLASS FULL" && ["", "0"].includes(state["data-details"])) return false;
  if (state.textmsg !== "1 SPOT LEFT" || state["data-details"] !== "1 of 1 open") return changed();
  if (state["data-windowclosed"] === "yes") return false;
  if (state["data-windowclosed"] !== "no") return changed();
  return true;
}

export async function fetchGroupExSimulator(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const capacity = validate(input, "GROUPEXPRO", 55);
  const { date, offering, timeZone } = input;
  const parsed = groupSource.safeParse(offering.providerMetadata);
  if (!parsed.success || parsed.data.publicUrl !== offering.bookingUrl || parsed.data.timeZone !== timeZone || capacity !== 4) return source();
  const meta = parsed.data, noon = zonedDateTimeToDate(date + "T12:00:00", timeZone);
  const stamp = String(noon.getTime() / 1000);
  const params = new URLSearchParams({ instructor_id: "true", format: "jsonp", a: String(meta.accountId),
    location: String(meta.locationId), category: String(meta.categoryId), studio: "", class: "", instructor: "",
    start: stamp, end: stamp, callback: "showCalendar" });
  const day = await read(fetchImpl, "https://www.groupexpro.com/schedule/embed/json_schedule.php?schedule&" + params,
    z.object({ iTotalRecords: id, iTotalDisplayRecords: id, aaData: z.array(z.array(z.unknown()).length(16)).min(1).max(500) }),
    undefined, { jsonp: true });
  if (day.iTotalRecords !== day.aaData.length || day.iTotalDisplayRecords !== day.aaData.length) return changed();
  const label = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone }).format(noon);
  const short = date.slice(5,7) + "/" + date.slice(8,10) + "/" + date.slice(0,4);
  const seen = new Set<string>(), bays = new Set<string>();
  const slots: SimulatorAvailabilitySlot[] = [];
  for (const row of day.aaData) {
    const [dayLabel, times, name, , category, type, , duration, location, detail] = row;
    if (dayLabel !== label || typeof name !== "string" || !meta.bayNames.includes(name) || category !== "Virtual Golf&nbsp;" ||
        type !== "Reservation" || duration !== 55 || location !== meta.locationName || typeof detail !== "string" ||
        typeof times !== "string" || times.split("-").length !== 2) return changed();
    const [start,end] = times.split("-").map(t => clock(t));
    const startsAt = zonedDateTimeToDate(date + "T" + start, timeZone);
    const endsAt = zonedDateTimeToDate(date + "T" + end, timeZone);
    const sourceId = ["groupex", meta.accountId, meta.locationId, name, startsAt.toISOString()].join(":");
    if (seen.has(sourceId) || endsAt.getTime() - startsAt.getTime() !== 55 * 60000) return changed();
    seen.add(sourceId);
    bays.add(name);
    if (groupOpen(detail, short)) slots.push({ sourceId, startsAt, endsAt, productId: String(meta.categoryId),
      resourceId: name, offeringId: offering.id, bookingUrl: offering.bookingUrl, maxPartySize: capacity });
  }
  if (bays.size !== meta.bayNames.length) return changed();
  return complete(input, slots);
}
