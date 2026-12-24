import { z } from "zod";
import { zonedDateTimeToDate } from "@/lib/timezones";
import { executeWhooshSimulator } from "@/lib/course-discovery/whoosh-simulator-executor";
import { whooshSimulatorMetadataSchema } from "@/lib/course-discovery/whoosh-simulator-source";
import { complete, source, changed } from "./public-bay-calendars";
import { uschedulePublicTenant } from "./public-configuration";
import { fetchUScheduleRecipeAvailability, fetchUScheduleDefaultSimulatorBooking } from "./uschedule";
import type { SimulatorAvailabilityInput } from "./types";

const simBooking = z.union([
  z.object({ tenant: z.string().min(3), serviceId: z.string().regex(/^[1-9]\d{0,9}$/u), serviceName: z.literal("Sim Booking") }).strict(),
  z.object({ tenant: z.string().min(3), serviceId: z.string().regex(/^[1-9]\d{0,9}$/u), serviceName: z.literal("Simulator Booking"),
    venueName: z.string().trim().min(2).max(150) }).strict(),
]);
const agenda = z.object({ venueName: z.string().trim().min(2).max(150), facility: whooshSimulatorMetadataSchema }).strict();

export async function fetchPublicRental(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch) {
  const { offering, timeZone, durationMinutes, date } = input;
  if (!offering.id || !offering.courseId || !offering.active || offering.publicAccessStatus !== "PUBLIC" ||
      input.partySize !== 1 || durationMinutes !== 60 || !offering.supportedDurationsMinutes.includes(60) ||
      !z.iso.date().safeParse(date).success) return source();
  if (offering.providerFamilyKey === "USCHEDULE_SIM_BOOKING") {
    const service = simBooking.safeParse(offering.providerMetadata);
    if (!service.success || uschedulePublicTenant(offering.bookingUrl) !== service.data.tenant) return source();
    if (service.data.serviceName === "Simulator Booking") return fetchUScheduleDefaultSimulatorBooking(input, service.data, fetchImpl);
    return fetchUScheduleRecipeAvailability(input, service.data, fetchImpl);
  }
  const metadata = agenda.safeParse(offering.providerMetadata);
  if (!metadata.success || offering.providerFamilyKey !== "WHOOSH_SIMULATOR") return source();
  const { facility, venueName } = metadata.data;
  // JSONB may reorder object keys. Reconstruct the typed configuration in
  // schema order before the existing executor compares it with the live one.
  const rows = await executeWhooshSimulator({ bookingUrl: offering.bookingUrl, venueName, timeZone },
    facility, { courseId: offering.courseId, offeringId: offering.id },
    { date, timeZone, players: 1, startTime: "00:00", endTime: "24:00", durationMinutes }, {
      fetch: fetchImpl,
      venueMatches: (expected, observed) => typeof observed === "string" && expected === observed.trim(),
      // The caller holds the provider lease for the whole rental read.
      requestLease: async (_family, work) => ({ acquired: true, value: await work() }),
      toInstant: (value, request) => zonedDateTimeToDate(String(value), request.timeZone)
    });
  return complete(input, rows.map(row => {
    if (!row.resourceId || !row.productId || !row.endsAt || row.bookingUrl !== offering.bookingUrl) return changed();
    return { offeringId: offering.id, sourceId: row.sourceId, resourceId: row.resourceId,
      productId: row.productId, startsAt: new Date(row.startsAt), endsAt: new Date(row.endsAt),
      maxPartySize: null, bookingUrl: offering.bookingUrl };
  }));
}
