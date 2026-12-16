import { isValidSearchCalendarDate } from "@/lib/validation/search-date";

export type WeeklyAlertRule = {
  startDate: string;
  endDate: string;
  /** Calendar weekdays, Sunday = 0 through Saturday = 6. */
  weekdays: readonly number[];
};

export type WeeklyAlertSelection = { date: string; dates: string[] };

type WeeklyAlertResult =
  | { ok: true; selection: WeeklyAlertSelection }
  | { ok: false; error: string; field: keyof WeeklyAlertRule };

/** Expand inclusive calendar boundaries without shifting dates into the browser's time zone. */
export function expandWeeklyAlertDates(
  { startDate, endDate, weekdays }: WeeklyAlertRule,
  { min, maxDates }: { min: string; maxDates: number }
): WeeklyAlertResult {
  if (!Number.isSafeInteger(maxDates) || maxDates < 1 || !isValidSearchCalendarDate(min)) {
    throw new RangeError("Invalid weekly alert date limits");
  }
  if (!isValidSearchCalendarDate(startDate) || startDate < min) {
    return { ok: false, field: "startDate", error: `Choose a start date on or after ${min}.` };
  }
  if (!isValidSearchCalendarDate(endDate) || endDate < startDate) {
    return { ok: false, field: "endDate", error: "Choose an end date on or after the start date." };
  }
  if (!weekdays.length || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
    return { ok: false, field: "weekdays", error: "Choose at least one day of the week." };
  }

  const days = new Set(weekdays);
  const dates: string[] = [];
  const last = new Date(endDate);
  // Stop on the first excess match, even if the typed end date is years away.
  for (const day = new Date(startDate); day <= last; day.setUTCDate(day.getUTCDate() + 1)) {
    if (!days.has(day.getUTCDay())) continue;
    if (dates.length === maxDates) {
      return {
        ok: false,
        field: "endDate",
        error: `Choose fewer weekdays or a shorter range to stay within ${maxDates} dates.`
      };
    }
    dates.push(day.toISOString().slice(0, 10));
  }
  if (!dates.length) {
    return { ok: false, field: "weekdays", error: "Choose a weekday that falls in this date range." };
  }
  return { ok: true, selection: { date: dates[0], dates } };
}
