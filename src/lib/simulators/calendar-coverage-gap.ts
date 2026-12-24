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

/** Calendar writers have a10s transaction and an80s lease. Acceptance overlap
 * covers a commit behind the last report cursor; the larger indexed start
 * window also includes failure receipts stamped with their lease start.
 * No owner/provider lock is acquired. Unknown/truncated history interrupts the
 * streak while advancing a safe cursor; IDs prevent repeat interruptions. */
export async function readCalendarInterruptions(input:{since:Date;seenIds?:readonly string[];continuitySince:Date},
  database:Pick<typeof prisma,"$transaction">=prisma) {
  const seen=input.seenIds??[],valid=(at:Date)=>at instanceof Date && Number.isFinite(+at);
  if(!valid(input.since) || !valid(input.continuitySince) || seen.length>64 || new Set(seen).size!==seen.length ||
      seen.some(id=>!id || id.length>128)) throw Error("Calendar interruption cursor unavailable");
  return database.$transaction(async tx=>{
    const [clock]=await tx.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() at time zone 'utc' AS now`;
    if(!valid(clock?.now) || +input.since>+clock.now+5000 || +input.continuitySince>+clock.now+5000)
      throw Error("Calendar interruption clock unavailable");
    const until=clock.now,upper=new Date(+until+5000),lower=new Date(+input.since-30000);
    const rows=await tx.automationRun.findMany({where:{status:"COMPLETED",
      OR:[{promptVersion:calendarCoverageGapVersion,outcome:calendarCoverageGapOutcome},
        {promptVersion:"simulator-calendar-failure-v1",outcome:"public_calendar_read_failed"}],
      startedAt:{gte:new Date(+input.since-120000),lte:upper},completedAt:{gte:lower,lte:upper}},
      orderBy:[{startedAt:"asc"},{id:"asc"}],take:65,select:{id:true,startedAt:true,completedAt:true}});
    if(rows.length>64 || new Set(rows.map(row=>row.id)).size!==rows.length || rows.some(row=>
      !row.id || row.id.length>128 || !valid(row.startedAt) || !row.completedAt || !valid(row.completedAt) ||
      +row.startedAt<+input.since-120000 || row.startedAt>upper || row.completedAt<lower || row.completedAt>upper ||
      row.completedAt<row.startedAt || +row.completedAt-+row.startedAt>90000))
      return {gap:true,checkedAt:+until,seenIds:[]};
    // A known old outage before the current streak must not restart it merely
    // because optional cursor fields were absent in an earlier v6 sample.
    const gap=rows.some(row=>!seen.includes(row.id) && +row.completedAt!>=+input.continuitySince-5000);
    return {gap,checkedAt:+until,seenIds:rows.map(row=>row.id)};
  },{timeout:10000,isolationLevel:"ReadCommitted"});
}
