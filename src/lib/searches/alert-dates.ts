import { isValidSearchCalendarDate } from "@/lib/validation/search-date";

export const MAX_ALERT_DATES = 12;

/** The earliest date stays available to single-date readers and live previews. */
export function alertDates({ date, dates }: { date: string; dates?: string[] }) {
  const values = dates ?? [date];
  if (!values.length || values.length > MAX_ALERT_DATES ||
      !values.every(value => typeof value === "string" && isValidSearchCalendarDate(value))) {
    throw new Error(`Choose 1 to ${MAX_ALERT_DATES} valid dates.`);
  }
  const sorted = [...new Set(values)].sort();
  if (sorted[0] !== date) throw new Error("The first alert date must be the earliest selected date.");
  return sorted;
}

const shortDate = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});

export function formatAlertDates(dates: string[]) {
  return dates.map(date => shortDate.format(new Date(`${date}T00:00:00Z`))).join(" · ");
}

export function groupAlertDates<T extends { alertGroupId?: string | null; date: Date }>(rows: readonly T[]) {
  const groups = new Map<string | T, T[]>();
  for (const row of rows) {
    const key = row.alertGroupId ?? row;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map(group => group.sort((a, b) => a.date.getTime() - b.date.getTime()));
}
