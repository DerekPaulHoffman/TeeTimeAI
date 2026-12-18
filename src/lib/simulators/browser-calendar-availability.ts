import type { CourseOffering } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { SimulatorAvailabilityResult } from "./providers/types";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";
import {
  browserFamily,
  calendarDays,
  calendarMaxAge,
  calendars,
  hourStart,
  reviewedCalendar,
  validCalendarDays,
  venueClock,
} from "./browser-calendar";

export function eligibleCalendar(row: CourseOffering, timeZone: string, now: Date) {
  const meta = reviewedCalendar.safeParse(row.providerMetadata);
  if (
    !meta.success ||
    row.providerFamilyKey !== browserFamily ||
    row.kind !== "SIMULATOR" ||
    !row.active ||
    row.publicAccessStatus !== "PUBLIC" ||
    !["ALLOWED", "UNKNOWN"].includes(row.automationEligibility) ||
    row.monitoringMode !== "AUTOMATIC" ||
    row.monitoringState.startsWith("FINAL_") ||
    timeZone !== venueClock ||
    row.activeAccessRecipeId ||
    row.observationToken ||
    !row.verifiedAt ||
    row.verifiedAt > now ||
    row.evidenceUrl !== row.bookingUrl ||
    row.bookingUrl !== calendars[meta.data.calendar].booking ||
    row.supportedDurationsMinutes.length !== 1 ||
    row.supportedDurationsMinutes[0] !== 60
  )
    return null;
  return meta.data.calendar;
}

// The refresh owns browser capacity. Visitors and alerts read the same recent,
// signed result. A missing date or expired read cannot establish zero openings.
export async function readBrowserCalendar(
  row: CourseOffering,
  date: string,
  timeZone: string,
): Promise<SimulatorAvailabilityResult | null> {
  const key = eligibleCalendar(row, timeZone, new Date());
  if (
    !key ||
    row.monitoringState !== "HEALTHY" ||
    row.automationEligibility !== "ALLOWED" ||
    !row.monitoringVerifiedAt ||
    !row.bookingUrl
  )
    return null;
  const state = await prisma.simulatorCalendar.findUnique({ where: { offeringId: row.id } });
  const observedAt = state?.observedAt;
  if (
    !observedAt ||
    state.failure ||
    !state.readerVersion ||
    +row.monitoringVerifiedAt !== +observedAt ||
    state.sourceFingerprint !== getSimulatorOfferingSourceFingerprint(row) ||
    observedAt > new Date() ||
    Date.now() - +observedAt > calendarMaxAge ||
    (row.lastFailureAt && row.lastFailureAt >= observedAt)
  )
    return null;
  const days = calendarDays.safeParse(state.days);
  const day = days.success && days.data.find((d) => d.date === date);
  if (!day || !validCalendarDays(key, [date], [day])) return null;
  const bookingUrl = row.bookingUrl;
  return {
    complete: true,
    observedAt,
    evidenceUrl: bookingUrl,
    slots: day.starts.map(({ time, resource }) => {
      const startsAt = hourStart(date, time);
      return {
        offeringId: row.id,
        resourceId: resource,
        productId: "hour",
        sourceId: [key, resource, date, time].join("/"),
        startsAt,
        endsAt: new Date(+startsAt + 3600000),
        bookingUrl,
        maxPartySize: row.maxPartySize,
      };
    }),
  };
}
