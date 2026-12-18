import { z } from "zod";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { changed, complete, read, source, validate } from "./public-bay-calendars";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput, type SimulatorAvailabilitySlot } from "./types";

const origin = "https://www.bushwoodindoorgolf.com";
const catalog = origin + "/book-online";
const appId = "13d21c63-b5ec-5912-8397-c3a5ddb27a97";
const labels = {
  "skytracks": "SkyTracks",
  "simulators-m-f": "Simulators M-F",
  "simulators-sat-sun": "Simulators - Sat/Sun"
} as const;
const service = z.object({
  slug: z.enum(["skytracks", "simulators-m-f", "simulators-sat-sun"]),
  name: z.string(), id: z.uuid(), scheduleId: z.uuid()
}).strict();
export const wixSimulatorSource = z.object({
  siteId: z.uuid(), services: z.array(service).length(3)
}).strict().refine(({ services }) =>
  services.every(s => labels[s.slug] === s.name) &&
  (["slug", "id", "scheduleId"] as const).every(k => new Set(services.map(s => s[k])).size === 3));

const visitor = z.object({
  metaSiteId: z.uuid(),
  apps: z.object({ [appId]: z.object({ instance: z.string().min(1).max(16384) }) })
});
const publicServices = z.object({
  pagingMetadata: z.object({ hasNext: z.literal(false), count: z.literal(3) }),
  services: z.array(z.object({
    id: z.uuid(), appId: z.literal(appId), type: z.literal("APPOINTMENT"), name: z.string(),
    hidden: z.literal(false), mainSlug: z.object({ name: z.string() }),
    onlineBooking: z.object({ enabled: z.literal(true), requireManualApproval: z.literal(false) }),
    bookingPolicy: z.object({ participantsPolicy: z.object({ enabled: z.literal(true), maxParticipantsPerBooking: z.literal(1) }) }),
    defaultCapacity: z.literal(1),
    urls: z.object({ calendarPage: z.object({ url: z.string() }) }),
    schedule: z.object({ id: z.uuid(), availabilityConstraints: z.object({ sessionDurations: z.tuple([z.literal(60)]) }) })
  })).length(3)
});
const local = z.string().regex(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:00$/u);
const availability = z.object({
  timeZone: z.literal("America/New_York"),
  cursorPagingMetadata: z.object({ hasNext: z.literal(false) }),
  timeSlots: z.array(z.object({
    serviceId: z.uuid(), scheduleId: z.uuid(), localStartDate: local, localEndDate: local,
    bookable: z.boolean(), totalCapacity: z.literal(1), remainingCapacity: z.number().int().min(0).max(1),
    location: z.object({ locationType: z.literal("BUSINESS") }),
    bookingPolicyViolations: z.object({
      tooEarlyToBook: z.boolean(), tooLateToBook: z.boolean(), bookOnlineDisabled: z.boolean()
    }).catchall(z.boolean())
  })).max(144)
});

export async function fetchWixSimulators(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const { offering, date, timeZone } = input;
  const meta = wixSimulatorSource.safeParse(offering.providerMetadata);
  if (!meta.success || offering.bookingUrl !== catalog || !offering.active || offering.publicAccessStatus !== "PUBLIC" ||
      timeZone !== "America/New_York" || offering.maxPartySize !== 1 || offering.supportedDurationsMinutes.length !== 1) return source();
  validate(input, "WIX_SIMULATORS");
  const wall = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const ahead = (Date.parse(date) - Date.parse(wall.format(new Date()).slice(0, 10))) / 86400000;
  if (ahead < 0 || ahead > 30) throw new SimulatorAvailabilityError("INVALID_REQUEST", "Date outside the reviewed calendar");
  const instant = (stamp: string) => {
    const dt = zonedDateTimeToDate(stamp, timeZone);
    const matches = (value: number) => wall.format(value).replace(" ", "T") === stamp;
    if (!stamp.startsWith(date + "T") || !matches(+dt) || matches(+dt - 3600000) || matches(+dt + 3600000)) return changed();
    return dt;
  };

  // A new signed-out visitor per read. Keep the public Wix instance in this request only.
  const guest = await read(fetchImpl, origin + "/_api/v1/access-tokens", visitor);
  if (guest.metaSiteId !== meta.data.siteId) return changed();
  const publicRead: typeof fetch = (url, init) => {
    if (url !== origin + "/_api/bookings/v2/services/query" && url !== origin + "/_api/service-availability/v2/time-slots") return source();
    const headers = new Headers(init?.headers);
    headers.set("authorization", guest.apps[appId].instance);
    headers.set("referer", catalog);
    return fetchImpl(url, { ...init, headers });
  };
  const list = await read(publicRead, origin + "/_api/bookings/v2/services/query", publicServices,
    JSON.stringify({ query: { filter: { appId, type: { $in: ["APPOINTMENT"] }, "onlineBooking.enabled": true,
      $or: [{ hidden: false }, { hidden: { $exists: false } }] } } }));
  for (const s of meta.data.services) {
    const current = list.services.find(item => item.id === s.id);
    if (!current || current.name !== s.name || current.schedule.id !== s.scheduleId ||
        current.mainSlug.name !== s.slug || current.urls.calendarPage.url !== origin + "/booking-calendar/" + s.slug) return changed();
  }
  const weekend = [0, 6].includes(new Date(date).getUTCDay());
  const scheduled = weekend ? "simulators-sat-sun" : "simulators-m-f";
  const selected = meta.data.services.filter(s => s.slug === "skytracks" || s.slug === scheduled);
  const calendars = await Promise.all(selected.map(async s => {
    const result = await read(publicRead, origin + "/_api/service-availability/v2/time-slots", availability,
      JSON.stringify({ serviceId: s.id, fromLocalDate: date + "T00:00:00", toLocalDate: date + "T23:59:59",
        timeZone, includeNonBookable: true, shouldReturnAllResources: true }));
    const slots: SimulatorAvailabilitySlot[] = [];
    const starts = new Set<string>();
    for (const row of result.timeSlots) {
      if (row.serviceId !== s.id || row.scheduleId !== s.scheduleId || starts.has(row.localStartDate)) return changed();
      starts.add(row.localStartDate);
      const startsAt = instant(row.localStartDate), endsAt = instant(row.localEndDate);
      if (+endsAt - +startsAt !== 3600000) return changed();
      if (!row.bookable) continue;
      if (row.remainingCapacity !== 1 || Object.values(row.bookingPolicyViolations).some(Boolean)) return changed();
      slots.push({ offeringId: offering.id, productId: s.id, resourceId: s.scheduleId, startsAt, endsAt, maxPartySize: 1,
        // The public search and alert validators bind every slot to the reviewed
        // offering link. Its catalog lets the golfer choose either session.
        bookingUrl: offering.bookingUrl,
        sourceId: ["WIX_SIMULATORS", offering.id, s.id, startsAt.toISOString(), 60].join(":") });
    }
    return slots;
  }));
  return complete(input, calendars.flat().sort((a, b) => +a.startsAt - +b.startsAt));
}
