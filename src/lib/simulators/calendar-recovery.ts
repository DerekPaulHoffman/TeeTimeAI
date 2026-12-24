import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { calendarDays, validCalendarDays, calendarMaxAge, calendars, browserFamily, type CalendarKey, type CalendarDay } from "./browser-calendar";
import { eligibleCalendar } from "./browser-calendar-availability";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";

export const calendarRecoveryVersion = "simulator-calendar-recovery-v1";

// Only admit a previously reviewed public URL. No inferred or borrowed
// calendar identity, even for two locations on the same booking service.
export function enrollment(row: CourseOffering, zone: string, now: Date) {
  if (row.providerFamilyKey || row.providerMetadata !== null || row.automationEligibility !== "UNKNOWN" ||
      row.monitoringState !== "UNKNOWN" || row.monitoringVerifiedAt || row.supportedDurationsMinutes.length) return null;
  for (const calendar of Object.keys(calendars) as CalendarKey[]) {
    const data = { providerFamilyKey: browserFamily, providerMetadata: { calendar }, supportedDurationsMinutes: [60] };
    if (eligibleCalendar({ ...row, ...data }, zone, now) === calendar) return data;
  }
  return null;
}

export function confirmCalendarPair(row: CourseOffering, state: SimulatorCalendar,
  key: CalendarKey, version: string, observedAt: Date, days: CalendarDay[]) {
  const previous = state.observedAt;
  if (!previous || state.failure || state.readerVersion !== version || !/^[a-f0-9]{40}$/.test(version) ||
      state.sourceFingerprint !== getSimulatorOfferingSourceFingerprint(row) ||
      (row.lastFailureAt && row.lastFailureAt >= previous) ||
      +observedAt <= +previous || +observedAt - +previous > 2 * calendarMaxAge) return null;
  const first = calendarDays.safeParse(state.days);
  if (!first.success || !validCalendarDays(key, first.data.map(d => d.date), first.data) ||
      !validCalendarDays(key, days.map(d => d.date), days)) return null;
  const date = days.find(d => first.data.some(before => before.date === d.date))?.date;
  if (!date) return null;
  // A sold-out date can be a valid check. A missing date never is.
  return { date, previous: previous.toISOString(), current: observedAt.toISOString(), version,
    offeringId: row.id, source: state.sourceFingerprint, revision: row.monitoringRevision };
}
