import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { calendarDays, calendarKey, calendarMaxAge, validCalendarDays, type CalendarKey } from "./browser-calendar";
import { eligibleCalendar } from "./browser-calendar-availability";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";

export const calendarCoverageGapVersion = "public-calendar-coverage-gap-v1";
export const calendarCoverageGapOutcome = "public_calendar_coverage_gap";
const signedVersion = z.string().regex(/^[a-f0-9]{40}$/);
export const calendarCoverageGapSchema = z.object({
  offeringId:z.string().min(1).max(128),calendar:calendarKey,
  previousObservedAt:z.iso.datetime(),expiredAt:z.iso.datetime(),refreshObservedAt:z.iso.datetime(),acceptedAt:z.iso.datetime(),
  gapMilliseconds:z.number().int().positive(),sourceFingerprint:z.string().regex(/^[a-f0-9]{64}$/),
  previousReaderVersion:signedVersion,readerVersion:signedVersion,
}).strict();

/** This describes a lapse in our coverage, without attributing its cause to the
 * provider. Called only after a successful signed refresh has been accepted. */
export function calendarCoverageGap(row:CourseOffering & {course:{timeZone:string}},state:SimulatorCalendar,
  key:CalendarKey,readerVersion:string,acceptedAt:Date) {
  const previous=state.observedAt, refresh=state.leaseStartedAt;
  if (!previous || !refresh || !Number.isFinite(+acceptedAt) ||
      eligibleCalendar(row,row.course.timeZone,acceptedAt)!==key || row.monitoringState!=="HEALTHY" ||
      row.automationEligibility!=="ALLOWED" || !row.monitoringVerifiedAt || +row.monitoringVerifiedAt!==+previous ||
      state.failure || !signedVersion.safeParse(state.readerVersion).success || !signedVersion.safeParse(readerVersion).success ||
      state.sourceFingerprint!==getSimulatorOfferingSourceFingerprint(row) ||
      state.leaseSource!==state.sourceFingerprint || (row.lastFailureAt && row.lastFailureAt>=previous) ||
      +previous>=+refresh || +refresh>+acceptedAt || +acceptedAt-+previous<=calendarMaxAge) return null;
  const days=calendarDays.safeParse(state.days);
  if (!days.success || !validCalendarDays(key,days.data.map(d=>d.date),days.data)) return null;
  const expiredAt=new Date(+previous+calendarMaxAge);
  return calendarCoverageGapSchema.parse({offeringId:row.id,calendar:key,
    previousObservedAt:previous.toISOString(),expiredAt:expiredAt.toISOString(),refreshObservedAt:refresh.toISOString(),
    acceptedAt:acceptedAt.toISOString(),gapMilliseconds:+acceptedAt-+expiredAt,sourceFingerprint:state.sourceFingerprint,
    previousReaderVersion:state.readerVersion,readerVersion});
}

/** The prompt/time index and one latest result keep each progress tick bounded.
 * A fresh current calendar does not erase an accepted gap between samples. */
export async function hasCalendarCoverageGapSince(since:Date,until:Date,
  database:Pick<typeof prisma,"automationRun">=prisma) {
  if (!Number.isFinite(+since) || !Number.isFinite(+until) || since>=until) return false;
  return !!await database.automationRun.findFirst({where:{promptVersion:calendarCoverageGapVersion,
    status:"COMPLETED",outcome:calendarCoverageGapOutcome,startedAt:{gt:since,lte:until},completedAt:{lte:until}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],select:{id:true}});
}
