import { z } from "zod";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { changed, complete, interval, read, source, validate } from "./public-bay-calendars";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput, type SimulatorAvailabilitySlot } from "./types";

const id = z.number().int().positive();
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(80);
const status = z.object({ successful: z.literal(true), errorCode: z.null() });
const unique = <T>(items: T[]) => items.length === new Set(items).size;
const localDate = (d: Date, timeZone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone }).format(d);

function checkHorizon(input: SimulatorAvailabilityInput, days: number) {
  const ahead = (Date.parse(input.date) - Date.parse(localDate(new Date(), input.timeZone))) / 86400000;
  if (ahead < 0 || ahead > days) throw new SimulatorAvailabilityError("INVALID_REQUEST", "Date outside the public schedule");
}

function slot(input: SimulatorAvailabilityInput, startsAt: Date, resourceId: string, productId: string, maxPartySize: number | null): SimulatorAvailabilitySlot {
  const { offering, durationMinutes } = input;
  if (!Number.isFinite(+startsAt) || startsAt.getUTCSeconds() || startsAt.getUTCMilliseconds() ||
      localDate(startsAt, input.timeZone) !== input.date) return changed();
  return { startsAt, endsAt: new Date(+startsAt + durationMinutes * 60000), resourceId, productId, maxPartySize,
    sourceId: [offering.providerFamilyKey, offering.id, resourceId, startsAt.toISOString(), durationMinutes].join(":"),
    offeringId: offering.id, bookingUrl: offering.bookingUrl };
}

// A published simulator business can have a different set of bays and rates
// from the outdoor course at the same address. Never use the outdoor alias.
const venueIdentity = { alias: slug, facilityId: id, courseId: z.string().regex(/^[0-9a-f]{24}$/u), name: z.string().min(3) };
const bayList = z.array(id).min(1).max(20).refine(unique);
// The first ID must match "Simulator 1", the second "Simulator 2", etc.
export const teeItUpHalfHourSource = z.object({ ...venueIdentity, halfHourBayIdsByNumber: bayList }).strict();
const teeItUpSource = z.union([z.object({ ...venueIdentity, bayIds: bayList }).strict(), teeItUpHalfHourSource]);
export async function fetchTeeItUpBays(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const parsed = teeItUpSource.safeParse(input.offering.providerMetadata);
  if (!parsed.success || input.offering.bookingUrl !== "https://" + parsed.data.alias + ".book.teeitup.com/") return source();
  const meta = parsed.data;
  const halfHour = "halfHourBayIdsByNumber" in meta;
  const bayIds = halfHour ? meta.halfHourBayIdsByNumber : meta.bayIds;
  const duration = halfHour ? 30 : 60;
  const capacity = validate(input, "TEEITUP_SIMULATOR", duration);
  const api = "https://phx-api-be-east-1b.kenna.io/";
  const [venue] = await read(fetchImpl, api + "alias/" + meta.alias + "/facilities", z.array(z.object({
    id, courseId: z.string(), name: z.string(), isSimulator: z.literal(true), timeZone: z.string()
  })).length(1), undefined, { alias: meta.alias });
  if (venue.id !== meta.facilityId || venue.name !== meta.name || venue.courseId !== meta.courseId || venue.timeZone !== input.timeZone) return changed();
  const rate = z.object({ name: z.string().min(1).max(60), duration: z.literal(duration), isSimulator: z.literal(true),
    trade: z.literal(false), allowedPlayers: z.array(id).min(1).max(8).refine(unique),
    golfnow: z.object({ GolfCourseId: id, GolfFacilityId: id }) });
  const params = new URLSearchParams({ date: input.date, facilityIds: String(meta.facilityId), returnPromotedRates: "true" });
  const [day] = await read(fetchImpl, api + "v2/tee-times?" + params, z.array(z.object({
    courseId: z.string(), totalAvailableTeetimes: z.number().int().nonnegative(),
    dayInfo: z.object({ sunrise: z.iso.datetime() }),
    teetimes: z.array(z.object({ courseId: z.string(), teetime: z.iso.datetime(), bookedPlayers: z.literal(0),
      minPlayers: id, maxPlayers: id, rates: z.array(rate).min(1).max(20) })).max(144)
  })).length(1), undefined, { alias: meta.alias });
  if (day.courseId !== meta.courseId || day.teetimes.length !== day.totalAvailableTeetimes ||
      localDate(new Date(day.dayInfo.sunrise), input.timeZone) !== input.date) return changed();
  const slots = day.teetimes.flatMap(t => {
    if (t.courseId !== meta.courseId || t.maxPlayers !== capacity || t.minPlayers > capacity) return changed();
    return t.rates.flatMap(r => {
      const bay = r.golfnow.GolfCourseId;
      const index = bayIds.indexOf(bay);
      const expectedName = halfHour ? `Simulator ${index + 1} - 30 mins` : "Simulator - 1 hr";
      if (r.golfnow.GolfFacilityId !== meta.facilityId || index < 0 || r.name !== expectedName ||
          Math.max(...r.allowedPlayers) > capacity) return changed();
      if (input.partySize < t.minPlayers || !r.allowedPlayers.includes(input.partySize)) return [];
      return [slot(input, new Date(t.teetime), String(bay), halfHour ? "S30M" : "S1H", Math.max(...r.allowedPlayers))];
    });
  });
  return complete(input, slots);
}

const fiveSource = z.object({ locationId: z.uuid(), name: z.string().min(3) }).strict();
export async function fetchFiveIron(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const capacity = validate(input, "FIVE_IRON", input.durationMinutes);
  const parsed = fiveSource.safeParse(input.offering.providerMetadata);
  if (!parsed.success || input.offering.bookingUrl !== "https://app.5iron.golf/book/simulators" || capacity !== 6 ||
      input.durationMinutes < 60 || input.durationMinutes > 240 || input.durationMinutes % 30) return source();
  const { locationId, name } = parsed.data;
  const api = "https://api.5iron.golf/api/v2/";
  const locations = await read(fetchImpl, api + "location?brandSlug=fiveirongolf", z.array(z.object({
    id: z.string(), name: z.string(), timezone: z.string(), bookingEnabled: z.boolean(), experiences: z.array(z.string())
  })).max(500));
  const venues = locations.filter(v => v.id === locationId);
  if (venues.length !== 1 || venues[0].name !== name || !venues[0].bookingEnabled ||
      venues[0].timezone !== input.timeZone || !venues[0].experiences.includes("Golf")) return changed();
  const query = new URLSearchParams({ locationId, partySize: String(input.partySize),
    startDateTime: input.date + "T00:00:00", endDateTime: input.date + "T23:59:59" });
  const rows = await read(fetchImpl, api + "booking/public/availability/simulator?" + query,
    z.array(z.object({ time: z.iso.datetime(), availabilities: z.array(z.object({
      resourceId: id, durations: z.array(z.object({ duration: id, cost: z.number().nonnegative() })).max(32)
    })).max(80) })).max(144));
  // The public choice is a time and duration. A second free bay at that
  // same time must not create another notification for the golfer.
  return complete(input, rows.flatMap(row => {
    if (!unique(row.availabilities.map(bay => bay.resourceId)) ||
        row.availabilities.some(bay => !unique(bay.durations.map(d => d.duration)))) return changed();
    if (!row.availabilities.some(bay => bay.durations.some(d => d.duration === input.durationMinutes))) return [];
    return [slot(input, new Date(row.time), "ANY", String(input.durationMinutes), capacity)];
  }));
}

// Some TenFore facilities publish multiple independently priced bays. The
// reserve button and cart are separate controls. Read only the public schedule.
const multiSource = z.object({
  vanity: slug, golfCourseId: id, courseName: z.string().min(3), activityTypeId: id, bookingWindowDaysAhead: id,
  resources: z.array(z.object({ id, title: z.string().regex(/^Bay \d+ - [A-Za-z ]+$/u) })).min(2).max(20),
  schedules: z.array(z.object({ id, title: z.string().startsWith("Simulator "), feeId: id,
    fee: z.string().endsWith("Simulator Rate"), weekdays: z.array(z.number().int().min(0).max(6)).min(1) })).min(1).max(7)
}).strict();
export async function fetchTenForeBays(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const capacity = validate(input, "TENFORE_BAYS");
  const parsed = multiSource.safeParse(input.offering.providerMetadata);
  if (!parsed.success || input.offering.bookingUrl !== "https://fox.tenfore.golf/" + parsed.data.vanity + "/activities/simulator-bays") return source();
  const meta = parsed.data;
  const ids = meta.resources.map(r => r.id);
  const schedules = meta.schedules.filter(s => s.weekdays.includes(new Date(input.date).getUTCDay()));
  if (!unique(ids) || schedules.length !== 1) return source();
  checkHorizon(input, meta.bookingWindowDaysAhead);
  const schedule = schedules[0];
  const base = "https://swan.tenfore.golf/api/";
  const venue = await read(fetchImpl, base + "GolfCourse/GetGolfCourseByVanity?vanityName=" + meta.vanity,
    z.object({ golfCourseID: id, name: z.string(), vanityName: z.string(), timeZoneName: z.string(), statusID: z.literal(100) }));
  if (venue.golfCourseID !== meta.golfCourseId || venue.name !== meta.courseName ||
      venue.vanityName !== meta.vanity || venue.timeZoneName !== input.timeZone) return changed();
  const types = await read(fetchImpl, base + "Activities/GetTypes?golfCourseId=" + meta.golfCourseId,
    z.object({ status, activityTypes: z.array(z.object({ activityTypeId: id, title: z.string(), membersOnly: z.boolean(),
      disableCart: z.boolean(), shareSlots: z.boolean() })).max(50) }));
  const matches = types.activityTypes.filter(t => t.title === "Simulator Bays");
  if (matches.length !== 1 || matches[0].activityTypeId !== meta.activityTypeId || matches[0].membersOnly ||
      matches[0].disableCart || matches[0].shareSlots) return changed();
  const { resources } = await read(fetchImpl, base + "Activities/GetResources?golfCourseId=" + meta.golfCourseId +
    "&activityTypeId=" + meta.activityTypeId, z.object({ status,
    resources: z.array(z.object({ activityResourceId: id, title: z.string(), maxCapacity: id })).length(ids.length) }));
  if (!meta.resources.every(r => resources.some(v => v.activityResourceId === r.id && v.title === r.title && v.maxCapacity === capacity))) return changed();
  const query = new URLSearchParams({ golfCourseID: String(meta.golfCourseId), date: input.date, playerCount: String(input.partySize) });
  for (const bay of ids) query.append("activityResourceIDs", String(bay));
  const day = await read(fetchImpl, base + "Activities/GetAvailabilityBatch?" + query, z.object({ status,
    resourceAvailability: z.array(z.object({ activityResourceId: id, scheduleId: id, scheduleTitle: z.string(),
      availableSlots: z.array(z.object({ startTime: z.string(), endTime: z.string(), remainingCapacity: z.number().int().nonnegative(),
        fee: z.object({ activityFeeId: id, title: z.string(), minutes: z.literal(60) }) })).max(144)
    })).length(ids.length) }));
  if (!unique(day.resourceAvailability.map(bay => bay.activityResourceId))) return changed();
  return complete(input, day.resourceAvailability.flatMap(bay => {
    if (!ids.includes(bay.activityResourceId) || bay.scheduleId !== schedule.id || bay.scheduleTitle !== schedule.title) return changed();
    return bay.availableSlots.flatMap(s => {
      const { startsAt } = interval(input, s.startTime, s.endTime, 60);
      if (s.fee.activityFeeId !== schedule.feeId || s.fee.title !== schedule.fee || s.remainingCapacity > capacity) return changed();
      if (s.remainingCapacity < input.partySize) return [];
      return [slot(input, startsAt, String(bay.activityResourceId), String(schedule.feeId), s.remainingCapacity)];
    });
  }));
}

// The Manchester calendar publishes a pool of starts and durations. Only read
// settings and openings. Neither the member directory nor a reservation is needed.
export async function fetchClubPool(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const { offering, durationMinutes, timeZone } = input;
  if (offering.providerFamilyKey !== "CLUB_SIM_POOL" || offering.bookingUrl !== "https://reg.mancc.com/simulator.html?t=2" ||
      timeZone !== "America/New_York" || offering.active === false || offering.maxPartySize !== null ||
      (offering.publicAccessStatus && offering.publicAccessStatus !== "PUBLIC")) return source();
  if (!z.iso.date().safeParse(input.date).success || !Number.isInteger(input.partySize) || input.partySize < 1 || input.partySize > 4)
    throw new SimulatorAvailabilityError("INVALID_REQUEST", "Invalid public simulator request");
  if (![60,120,180,240].includes(durationMinutes) || !offering.supportedDurationsMinutes.includes(durationMinutes))
    throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "Select a full hour rental");
  checkHorizon(input, 7);
  const base = "https://reg.mancc.com/sim/";
  const config = await read(fetchImpl, base + "settings", z.object({
    Bay1: z.literal("Simulator 1"), Bay2: z.literal("Simulator 2"), DaysPublicBookAhead: z.literal("7"),
    BookingFullHoursOnly: z.literal("True"), BookingOnTheHourOnly: z.literal("true"), DefaultTimeBlockMinutes: z.literal("60")
  }).passthrough());
  if (Object.keys(config).filter(key => /^Bay\d+$/u.test(key)).length !== 2) return changed();
  const openings = await read(fetchImpl, base + "slots?bayIds=1,2&days=7", z.array(z.object({
    date: z.iso.datetime({local: true}).refine(t => /^\d{4}-\d\d-\d\dT\d\d:(?:00|30):00$/u.test(t)),
    minutes: z.number().int().min(60).max(240).multipleOf(30)
  })).max(4000));
  return complete(input, openings.flatMap(o => {
    if (o.minutes !== durationMinutes || !o.date.startsWith(input.date + "T") || !o.date.endsWith(":00:00")) return [];
    const startsAt = zonedDateTimeToDate(o.date, timeZone);
    if (new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" }).format(startsAt).replace(" ", "T") !== o.date) return changed();
    return [slot(input, startsAt, "ANY", String(durationMinutes), null)];
  }));
}

// The public widget returns free intervals, split by rate. A cross-rate
// start must be supported by the same room until the session ends.
const widget = z.object({ facility: z.string().regex(/^[a-zA-Z0-9]{6}$/u), hall: z.string().regex(/^[a-zA-Z0-9]{6}$/u),
  facilityId: z.uuid(), hallId: z.uuid(), name: z.string().min(3), bookingUrl: z.string().url(),
  products: z.array(z.object({ id: z.uuid(), name: z.enum(["Golf Simulator (Apogee)", "Golf & Multisport Simulator"]) })).min(1).max(8)
}).strict();
const rule = z.object({ id: z.uuid(), settings_for: z.literal("public"), settings_items: z.array(z.never()).max(0),
  member_group_ids: z.null(), pass_package_plan_ids: z.null(), league_plan_ids: z.null(), is_camp: z.literal(false),
  availability_ticket_type: z.literal("GENERAL_TABLE"), week_days: z.array(z.number().int().min(0).max(6)) });
const halfHour = z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|30):00$/u);
const free = z.object({ table_id: z.uuid(), table_type_name: z.string(), table_type_id: z.uuid(),
  table_min_book_count: id, table_max_book_count: id, slot_duration: z.literal(60), max_duration: id,
  availability_type: z.literal(1), start_date: z.iso.date(), end_date: z.iso.date(), start_time: halfHour,
  end_time: halfHour, max_end_date: z.iso.date(), max_end_time: halfHour });
const envelope = <T extends z.ZodType>(payload: T) => z.object({ code: z.literal(200), message: z.literal("Success"), payload });

export async function fetchPassFactory(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const capacity = validate(input, "PASSFACTORY");
  const { date, timeZone, offering } = input;
  const parsed = widget.safeParse(offering.providerMetadata);
  if (!parsed.success || parsed.data.bookingUrl !== offering.bookingUrl) return source();
  const meta = parsed.data;
  const url = new URL(offering.bookingUrl);
  if (url.origin !== "https://passfactory.com" || url.username || url.password ||
      url.pathname !== "/ftbb/" + meta.facility + "/" || url.hash ||
      url.search !== "?o=m&bn=" + meta.name.replaceAll(" ", "")) return source();
  const api = "https://api.passfactory.io/api/v1/availability-widget/";
  const body = { start_date: date, end_date: date, type: 2 };
  const { payload: facility } = await read(fetchImpl, api + "facility-widget", envelope(z.object({
    id: z.uuid(), name: z.string(), code: z.string(), time_zone: z.string(), slot_step: z.literal(30),
    duration_step: z.literal(60), min_people_count: z.literal(1), max_people_count: id,
    halls: z.array(z.object({ id: z.uuid(), name: z.string(), code: z.string(), rule_times: z.array(rule).max(64) })).length(1)
  })), JSON.stringify({ ...body, facility_code: meta.facility }));
  const [hall] = facility.halls;
  if (facility.id !== meta.facilityId || facility.code !== meta.facility || facility.name !== meta.name ||
      facility.time_zone !== timeZone || facility.max_people_count !== capacity ||
      hall.id !== meta.hallId || hall.name !== meta.name || hall.code !== meta.hall) return changed();
  const { payload: day } = await read(fetchImpl, api + "hall-widget", envelope(z.object({
    id: z.uuid(), name: z.string(), code: z.string(), general_type_name: z.literal("Rooms"),
    rule_times: z.array(rule.extend({ multi_booking_enabled: z.boolean(), minutes_per_booking: z.null(),
      min_people_count: z.null(), max_people_count: z.null(), availabilities: z.array(free).max(500) })).max(64)
  })), JSON.stringify({ ...body, hall_code: meta.hall }));
  const rules = hall.rule_times.map(r => r.id);
  if (day.id !== hall.id || day.code !== hall.code || day.name !== hall.name ||
      !unique(rules) || !unique(day.rule_times.map(r => r.id)) || rules.length !== day.rule_times.length) return changed();
  const blocks = day.rule_times.flatMap(r => {
    if (!rules.includes(r.id) || !r.week_days.includes(new Date(date).getUTCDay())) return changed();
    return r.availabilities.map(a => {
      if (a.start_date !== date || !meta.products.some(p => p.id === a.table_type_id && p.name === a.table_type_name) ||
          a.table_min_book_count !== 1 || a.table_max_book_count !== capacity || a.max_duration < 60) return changed();
      const start = +zonedDateTimeToDate(date + "T" + a.start_time, timeZone);
      const end = +zonedDateTimeToDate(a.end_date + "T" + a.end_time, timeZone);
      const limit = +zonedDateTimeToDate(a.max_end_date + "T" + a.max_end_time, timeZone);
      if (!(start <= end && end <= limit && limit - start <= 86400000)) return changed();
      return { start, end, limit, room: a.table_id, product: a.table_type_id };
    });
  });
  const slots = [];
  const half = 30 * 60000;
  for (const block of blocks) {
    // At a rate change the earlier rule may be clipped to an empty interval.
    // Ignore it only when the next rule independently confirms that room.
    if (block.start === block.end) {
      if (!blocks.some(other => other.room === block.room && other.product === block.product &&
          other.start === block.start && other.end > block.start && other.limit === block.limit)) return changed();
      continue;
    }
    for (let start = block.start; start < block.end && start + 2 * half <= block.limit; start += half) {
      if (start + 2 * half > block.end && !blocks.some(next => next.room === block.room && next.product === block.product &&
          next.start === block.end && next.end >= start + 2 * half)) continue;
      slots.push(slot(input, new Date(start), block.room, block.product, capacity));
    }
  }
  return complete(input, slots);
}

// Single-bay public grid. Use the published remaining spots only, never
// reservation records. Require consecutive openings for the entire session.
const singleBay = z.object({ link: slug, projectId: z.uuid(), team: z.string().min(3), name: z.string().min(3) }).strict();
const gridClock = z.string().regex(/^0000-01-01T(?:[01]\d|2[0-3]):[0-5]\d:00Z$/u);
const publicGrid = z.object({ public_reserve_page: z.object({
  project: z.object({ id: z.uuid(), name: z.string(), timezone: z.string(), num_bays: z.literal(1),
    min_bay_minutes: z.literal(60), max_bay_minutes: id, time_length_minute_increment: z.literal(30) }),
  team: z.object({ name: z.string() }), unavailable_project_ids: z.array(z.never()).max(0),
  custom_events: z.array(z.object({ name: z.string(), start_time: gridClock, end_time: gridClock, specific_days: z.array(z.string()).length(1),
    project_id: z.uuid(), is_archived: z.literal(false), start_date: z.iso.datetime(), end_date: z.iso.datetime(),
    visibility: z.literal("DISABLED"), bays: z.array(z.never()).max(0) })).length(1),
  items: z.array(z.object({ name: z.string(), project_id: z.uuid(), day_type: z.string(), item_type: z.string(),
    is_active: z.boolean(), is_secret: z.boolean(), is_staff_only: z.boolean(), is_lesson: z.boolean(), is_archived: z.boolean(),
    plan_ids: z.array(z.string()), league_ids: z.array(z.string()), punch_card_ids: z.array(z.string()),
    start_time: gridClock, end_time: gridClock, min_minutes_in_advance: z.number() })).max(40),
  times: z.array(z.object({ project_id: z.uuid(), day_type: z.string(), start_date: z.iso.datetime(),
    num_spots_left: z.union([z.literal(0), z.literal(1)]), total_spots: z.literal(1) })).max(50)
}) });
const sharedGrid = publicGrid.shape.public_reserve_page;
const multiBayGrid = z.object({ public_reserve_page: sharedGrid.extend({
  project: sharedGrid.shape.project.extend({ num_bays: id.max(40), min_bay_minutes: id.max(60),
    time_length_minute_increment: z.union([z.literal(30), z.literal(60)]) }),
  custom_events: z.array(sharedGrid.shape.custom_events.element.extend({
    visibility: z.enum(["DISABLED", "BLOCKED"]), specific_days: z.array(z.string()).max(7),
    bays: z.array(z.unknown()).max(40)
  })).min(1).max(30),
  items: sharedGrid.shape.items.max(150),
  times: z.array(sharedGrid.shape.times.element.extend({ num_spots_left: z.number().int().nonnegative(), total_spots: id })).min(1).max(50)
}) });
const multiBay = singleBay.extend({ bays: id.max(40) });
const minute = (clock: string) => Number(clock.slice(11,13))*60 + Number(clock.slice(14,16));

// The grid does not identify named bays. Only claim a continuous hour if
// the same bay is guaranteed free in both halves, even under worst-case overlap.
export async function fetchBirrdiGrid(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const { date, timeZone, offering } = input;
  const info = multiBay.safeParse(offering.providerMetadata);
  if (!info.success || offering.providerFamilyKey !== "BIRRDI_PUBLIC_GRID" || offering.active !== true ||
      offering.publicAccessStatus !== "PUBLIC" || !z.iso.date().safeParse(date).success || input.durationMinutes !== 60 ||
      !offering.supportedDurationsMinutes.includes(60) || input.partySize !== 1 ||
      offering.bookingUrl !== "https://app.birrdi.com/u/reserve?team_booking_link_id=" + info.data.link) return source();
  const { name, team, projectId, link, bays } = info.data;
  const { public_reserve_page: page } = await read(fetchImpl, "https://app.birrdi.com/api/v2/ui/get_public_reserve_page", multiBayGrid,
    JSON.stringify({ team_id: "", team_booking_link_id: link, local_date: date + "T00:00:00Z",
      local_hotel_date_end: new Date(Date.parse(date) + 86400000).toISOString().replace(".000Z", "Z") }));
  const day = new Date(date).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long" });
  const p = page.project;
  const hours = page.custom_events.filter(h => h.visibility === "DISABLED");
  const h = hours[0];
  if (p.id !== projectId || p.num_bays !== bays || p.name !== name || p.timezone !== timeZone ||
      page.team.name !== team || p.max_bay_minutes < 60 || hours.length !== 1 || h.project_id !== projectId ||
      h.specific_days.length !== 1 || h.specific_days[0] !== day.toLowerCase() || h.name !== day + " Hours" || h.bays.length ||
      h.start_date.slice(0,10) > date || h.end_date.slice(0,10) < date || minute(h.start_time) >= minute(h.end_time)) return changed();
  const rates = page.items.filter(r => r.day_type === day.toUpperCase() && r.item_type === "PRICE" && r.project_id === p.id &&
    /\bPublic\b/u.test(r.name) && !/lesson|league|member|pass|guest|fitting/iu.test(r.name) &&
    r.is_active && !r.is_archived && !r.is_secret && !r.is_staff_only && !r.is_lesson &&
    !r.plan_ids.length && !r.league_ids.length && !r.punch_card_ids.length && !r.min_minutes_in_advance);
  if (!rates.length) return changed();
  const grid = new Map<number, number>();
  for (const t of page.times) {
    const at = new Date(t.start_date);
    if (t.project_id !== projectId || t.day_type !== day.toUpperCase() || localDate(at, timeZone) !== date ||
        at.getUTCMinutes() % 30 || at.getUTCSeconds() || at.getUTCMilliseconds() || grid.has(+at) ||
        t.total_spots !== bays || t.num_spots_left > bays) return changed();
    grid.set(+at, t.num_spots_left);
  }
  const slots = [];
  const atMidnight = +zonedDateTimeToDate(date + "T00:00:00", timeZone);
  if (localDate(new Date(atMidnight + 86400000 - 1), timeZone) !== date ||
      localDate(new Date(atMidnight + 86400000), timeZone) === date) return changed();
  for (let start = 0; start + 60 <= minute(h.end_time) + 1; start += p.time_length_minute_increment) {
    if (start < minute(h.start_time) || !rates.some(r => minute(r.start_time) <= start && minute(r.end_time) + 1 >= start + 60) ||
        page.custom_events.some(c => c.visibility === "BLOCKED" && start < minute(c.end_time)+1 && start+60 > minute(c.start_time))) continue;
    const at = atMidnight + start * 60000;
    const first = grid.get(at), second = grid.get(at + 1800000);
    if (first === undefined || second === undefined) return changed();
    if (first + second > bays) slots.push(slot(input, new Date(at), "ANY", "Public", null));
  }
  return complete(input, slots);
}

export async function fetchBirrdiBay(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const capacity = validate(input, "BIRRDI_SINGLE_BAY");
  const info = singleBay.safeParse(input.offering.providerMetadata);
  if (!info.success || input.offering.bookingUrl !== "https://app.birrdi.com/u/reserve?team_booking_link_id=" + info.data.link) return source();
  const { date, timeZone } = input;
  const { projectId, name, team, link } = info.data;
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(new Date(date));
  const { public_reserve_page: result } = await read(fetchImpl, "https://app.birrdi.com/api/v2/ui/get_public_reserve_page", publicGrid,
    JSON.stringify({ team_id: "", team_booking_link_id: link, local_date: date + "T00:00:00Z",
      local_hotel_date_end: new Date(Date.parse(date) + 86400000).toISOString().replace(".000Z", "Z") }));
  const { project, custom_events: [hours] } = result;
  const price = result.items.filter(r => r.name === (["Saturday", "Sunday"].includes(weekday) ? "Public Weekend Rate" : "Public") &&
    r.item_type === "PRICE" && r.project_id === projectId &&
    r.is_active && !r.is_archived && !r.is_secret && !r.is_staff_only && !r.is_lesson && r.day_type === weekday.toUpperCase() &&
    !r.plan_ids.length && !r.league_ids.length && !r.punch_card_ids.length && !r.min_minutes_in_advance &&
    r.start_time === "0000-01-01T00:00:00Z" && r.end_time === "0000-01-01T23:59:00Z");
  if (price.length !== 1 || project.id !== projectId || project.name !== name || result.team.name !== team ||
      project.timezone !== timeZone || project.max_bay_minutes < 60 || hours.project_id !== projectId ||
      hours.start_date.slice(0,10) > date || hours.end_date.slice(0,10) < date ||
      hours.name !== weekday + " Hours" || hours.specific_days[0] !== weekday.toLowerCase()) return changed();
  const localTime = (value: string) => +zonedDateTimeToDate(date + value.slice(10,-1), timeZone);
  const opens = localTime(hours.start_time), closes = localTime(hours.end_time) + 60000;
  if (!(opens < closes)) return changed();
  const freeStarts = new Set<number>();
  const all = new Set<number>();
  for (const t of result.times) {
    const start = new Date(t.start_date);
    if (t.project_id !== projectId || t.day_type !== weekday.toUpperCase() || localDate(start, timeZone) !== date ||
        start.getUTCMinutes() % 30 || start.getUTCSeconds() || start.getUTCMilliseconds() || all.has(+start)) return changed();
    all.add(+start);
    if (t.num_spots_left === 1) freeStarts.add(+start);
  }
  const slots = [];
  const now = Date.now();
  for (let at = opens; at + 3600000 <= closes; at += 1800000) {
    if (at <= now) continue;
    if (!all.has(at) || !all.has(at + 1800000)) return changed();
    if (freeStarts.has(at) && freeStarts.has(at + 1800000)) slots.push(slot(input, new Date(at), "1", "Public", capacity));
  }
  return complete(input, slots);
}
