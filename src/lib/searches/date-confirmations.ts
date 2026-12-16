import { MAX_ALERT_DATES } from "./alert-dates";
import { isValidSearchCalendarDate } from "@/lib/validation/search-date";

type Monitoring = {
  state?: string;
  lastSuccessfulAt: Date | null;
  lastFailureAt: Date | null;
  successfulAlertDates?: unknown;
};

// Keep only an uninterrupted sequence of successful dated checks. A failure,
// recovery, undated check or legacy writer invalidates the previous sequence.
function currentConfirmations(status: Monitoring): [string, number][] {
  const data = status.successfulAlertDates;
  const latest = status.lastSuccessfulAt?.getTime();
  if (status.state !== "HEALTHY" || !latest || !data || typeof data !== "object" || Array.isArray(data)) return [];
  const entries: [string, number][] = [];
  for (const [date, time] of Object.entries(data)) {
    if (entries.length >= MAX_ALERT_DATES || !isValidSearchCalendarDate(date) ||
        typeof time !== "number" || !Number.isSafeInteger(time)) return [];
    entries.push([date, time]);
  }
  if (Math.max(...entries.map(([, time]) => time)) !== latest) return [];
  return entries.filter(([, time]) => !status.lastFailureAt || time > status.lastFailureAt.getTime());
}

export function recordDateConfirmation(status: Monitoring, date: string, observedAt: Date): Record<string, number> {
  if (!isValidSearchCalendarDate(date)) throw new Error("Invalid alert observation date");
  const previous = currentConfirmations(status).filter(([day]) => day !== date)
    .sort((a, b) => b[1] - a[1]).slice(0, MAX_ALERT_DATES - 1);
  return { ...Object.fromEntries(previous), [date]: observedAt.getTime() };
}

export function hasCurrentConfirmation(
  status: Monitoring, confirmedAt: Date,
  search?: { date: Date; alertGroupId?: string | null }, now = new Date(),
) {
  if (!(status.lastSuccessfulAt instanceof Date) ||
      (status.lastFailureAt instanceof Date && status.lastFailureAt >= confirmedAt)) return false;
  if (status.lastSuccessfulAt.getTime() === confirmedAt.getTime()) return true;
  if (!search?.alertGroupId || status.lastSuccessfulAt > now || now.getTime() - confirmedAt.getTime() > 30 * 60_000) return false;
  const date = search.date.toISOString().slice(0, 10);
  return currentConfirmations(status).some(([day, time]) => day === date && time === confirmedAt.getTime());
}
