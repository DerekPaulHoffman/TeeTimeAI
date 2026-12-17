import { differenceInIsoCalendarDays, getCourseLocalDate } from "@/lib/courses/inventory-horizon";

const MAX_DAYS_AHEAD = 90;

// Before loading a course, allow for either side of UTC midnight.
export function plausibleCheckDate(date: string) {
  const daysAhead = differenceInIsoCalendarDays(date, new Date().toISOString().slice(0, 10));
  return daysAhead >= -1 && daysAhead <= MAX_DAYS_AHEAD + 1;
}

export function checkDateInRange(date: string, timeZone: string) {
  const daysAhead = differenceInIsoCalendarDays(date, getCourseLocalDate(new Date(), timeZone));
  return daysAhead >= 0 && daysAhead <= MAX_DAYS_AHEAD;
}
