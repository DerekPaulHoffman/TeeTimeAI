import { z } from "zod";
import { zonedDateTimeToDate } from "@/lib/timezones";

export const venueClock = "America/New_York";
export const browserFamily = "PUBLIC_BROWSER_SIMULATOR";
export const calendarMaxAge = 5 * 60_000;
export const calendarLeaseMs = 80_000;
export const calendarKey = z.enum(["shattuck", "anthony", "mullys", "concord", "berlin"]);
export type CalendarKey = z.infer<typeof calendarKey>;
// Fixed, operator-reviewed rental targets. Neither the visitor nor the signed
// reader supplies URLs, selectors, or redirect destinations.
export const calendars = {
  shattuck: {
    booking: "https://theshattuck.snapreservations.com/",
    root: "https://theshattuck.teesnap.net/sim-times",
    name: "The Shattuck",
    address: "53 Dublin Rd",
    resources: ["1737"],
  },
  anthony: {
    booking: "https://mtanthonycc.snapreservations.com/",
    root: "https://mtanthonycc.teesnap.net/sim-times",
    name: "Mt. Anthony Country Club",
    address: "180 Country Club Drive",
    resources: ["1703", "1704"],
  },
  mullys: {
    booking: "https://www.mullysindoorgolf.com/booking-calendar/1-hour-1",
    root: "https://www.mullysindoorgolf.com/booking-calendar/1-hour-1",
    resources: ["ANY"],
    service: "c22437bf-17c5-4838-abb3-5847b8034545",
  },
  concord: {
    booking: "https://book.thebackninegolf.com/local/concord-nh/bookings/",
    root: "https://book.thebackninegolf.com/local/concord-nh/bookings/",
    resources: ["1119", "1120", "1121", "1122"],
    // Concord displays one day per Next range click and prefetches the next date.
    backNine: { locality: "Concord, NH", franchiseId: 462 as number | null, firstPublicBay: 2, rangeDays: 1,
      excludedBay: { id: "1118", title: "Bay 1" }, publicHours: null as { start: string; end: string } | null },
  },
  berlin: {
    booking: "https://book.thebackninegolf.com/local/berlin-ct/bookings/",
    root: "https://book.thebackninegolf.com/local/berlin-ct/bookings/",
    resources: ["1253", "1254"],
    backNine: { locality: "Berlin, CT", franchiseId: null as number | null, firstPublicBay: 1, rangeDays: 5,
      excludedBay: null as { id: string; title: string } | null, publicHours: { start: "08:00", end: "21:00" } as { start: string; end: string } | null },
  },
};
export const reviewedCalendar = z.object({ calendar: calendarKey }).strict();
export const calendarDates = z
  .array(z.iso.date())
  .min(1)
  .max(7)
  .refine((d) => d.every((v, i) => !i || v > d[i - 1]));
export const calendarJob = z
  .object({
    key: calendarKey,
    offeringId: z.string().min(1).max(100),
    dates: calendarDates,
    leaseToken: z.uuid(),
    deadline: z.iso.datetime(),
  })
  .strict();
export type CalendarJob = z.infer<typeof calendarJob>;
const start = z
  .object({ resource: z.string().regex(/^(?:ANY|[0-9]{4})$/), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) })
  .strict();
export const calendarDays = z
  .array(
    z
      .object({
        date: z.iso.date(),
        starts: z.array(start).max(200),
      })
      .strict(),
  )
  .min(1)
  .max(7);
export type CalendarDay = z.infer<typeof calendarDays>[number];
export const calendarReport = z
  .object({
    job: calendarJob,
    version: z.string().regex(/^[0-9a-f]{40}$/),
    result: z.union([
      z.object({ days: calendarDays }).strict(),
      z.object({ failure: z.enum(["PAGE", "IDENTITY", "CALENDAR", "TIMEOUT"]) }).strict(),
    ]),
  })
  .strict();
export function localIsoDay(now: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: venueClock }).format(now);
}
export function addDays(day: string, offset: number) {
  return new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10);
}
const format = new Intl.DateTimeFormat("sv-SE", {
  timeZone: venueClock,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export function hourStart(date: string, time: string) {
  const wall = date + "T" + time;
  const instant = zonedDateTimeToDate(wall + ":00", venueClock);
  const local = (ms: number) => format.format(new Date(ms)).replace(" ", "T");
  if (
    local(+instant) !== wall ||
    local(+instant + 3600000) === wall ||
    local(+instant - 3600000) === wall ||
    local(+instant + 3600000) !== new Date(Date.parse(wall + ":00Z") + 3600000).toISOString().slice(0, 16)
  )
    throw new Error("INVALID_CALENDAR_CLOCK");
  return instant;
}
export function validCalendarDays(key: CalendarKey, dates: string[], days: CalendarDay[]) {
  if (!calendarDates.safeParse(dates).success || !calendarDays.safeParse(days).success || days.length !== dates.length)
    return false;
  return days.every(({ date, starts }, i) => {
    const seen = new Set<string>();
    return (
      dates[i] === date &&
      starts.every(({ time, resource }) => {
        const id = time + "/" + resource;
        if (!calendars[key].resources.includes(resource) || seen.has(id)) return false;
        seen.add(id);
        try {
          hourStart(date, time);
        } catch {
          return false;
        }
        return true;
      })
    );
  });
}
