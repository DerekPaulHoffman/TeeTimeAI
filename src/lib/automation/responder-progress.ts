import { z } from "zod";
import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { eligibleCalendar } from "@/lib/simulators/browser-calendar-availability";
import { calendarDays, calendarMaxAge, validCalendarDays } from "@/lib/simulators/browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";

export const progressVersion = "responder-progress-v1";
export const outdoorProofVersion = "responder-outdoor-proof-v1";
const id = z.string().regex(/^c[a-z0-9]{20,32}$/);
export const rosterSchema = z.object({
  since:z.iso.datetime(), outdoor:z.array(id).length(27), simulators:z.array(id).length(8),
}).strict().refine(r => new Set([...r.outdoor,...r.simulators]).size === 35);

export const maxSampleGap = 16 * 60_000;
// The verifier normally starts just before each ten-minute boundary.
// Jitter past that boundary must not discard the following scheduled result.
export const sampleWindow = (time:number) => Math.round(time/600000);
const minute = 60_000;
export const sampleSchema = z.object({
  cohort:z.string(), checked:z.number(), since:z.number().nullable(), samples:z.number().int(),
  dispatch:z.number(), chrome:z.number(), calendars:z.number(),
  worktrees:z.number().int(), freeGB:z.number(), removed:z.number().int(),
  interruptions:z.array(z.string()), outdoor:z.number(), simulators:z.number(), today:z.number(), week:z.number(),
  reviewedOutdoor:z.number(), reviewedSimulators:z.number(), regressions:z.number(),
  evidenceVersion:z.union([z.literal(2),z.literal(3),z.literal(4)]).optional(),
  readerBuildId:z.string().min(1).max(100).optional(),
  readerGapCheckedAt:z.number().positive().optional(),
  readerGapLastId:z.string().min(1).max(128).optional(),
  classifiedOutdoor:z.number().int().nonnegative().optional(),
  unverifiedOutdoor:z.number().int().nonnegative().optional(),
  priorObservation:z.object({since:z.number().nullable(),checked:z.number(),samples:z.number().int(),
    evidenceVersion:z.union([z.literal(2),z.literal(3),z.literal(4)]).optional()}).optional(),
});
export type Progress = z.infer<typeof sampleSchema>;
export function measure(input: Omit<Progress,"since"|"samples"|"interruptions"> & {
  paused:boolean; complete:boolean; intervention:boolean;
  healthy:boolean; unhealthyGap:boolean;
  readerGap?:boolean;
}, previous: Progress | null): Progress {
  const {paused,complete,intervention,healthy,unhealthyGap,readerGap,...sample} = input;
  const {checked,dispatch,chrome,calendars,worktrees,freeGB} = sample;
  const interruptions:string[] = [];
  const fresh = (t:number,age:number) => t <= checked && checked - t <= age && t>0;
  if (paused || !fresh(dispatch,maxSampleGap)) interruptions.push("Responder dispatch overdue");
  if (!fresh(chrome,5*minute)) interruptions.push("Chrome reader overdue");
  if (!fresh(calendars,5*minute)) interruptions.push("Calendar reader overdue");
  if (worktrees+5>60 || freeGB<120) interruptions.push("Storage guard");
  if (!complete) interruptions.push("Incomplete venue list");
  if (intervention) interruptions.push("Manual intervention");
  if (!healthy) interruptions.push("Verified monitoring regressed");
  if (unhealthyGap) interruptions.push("Monitoring interruption since last report");
  if (readerGap) interruptions.push("Chrome reader heartbeat interruption since last report");
  const continuous = previous && previous.evidenceVersion===4 && previous.readerBuildId===sample.readerBuildId &&
    previous.readerGapCheckedAt && sample.readerGapCheckedAt && sample.readerGapCheckedAt>=previous.readerGapCheckedAt &&
    previous.cohort===sample.cohort && previous.since &&
    checked>previous.checked && checked-previous.checked<=maxSampleGap &&
    dispatch>=previous.dispatch && dispatch-previous.dispatch<=maxSampleGap;
  const since = interruptions.length ? null : continuous ? previous.since : checked;
  const priorObservation=previous?.evidenceVersion===4?previous.priorObservation:
    previous?{since:previous.since,checked:previous.checked,samples:previous.samples,
      ...(previous.evidenceVersion?{evidenceVersion:previous.evidenceVersion}:{})}:undefined;
  return { ...sample, evidenceVersion:4, ...(priorObservation?{priorObservation}:{}),
    interruptions, since, samples: since ? (continuous ? previous.samples+1 : 1) : 0 };
}

type Entry = { kind:"outdoor"|"simulator"; proof:number|null; firstRepair?:number|null; healthy:boolean };
export function countRecoveries(entries: Entry[], checked:number) {
  const confirmed=entries.filter(e=>e.healthy && e.proof && e.proof<=checked);
  const date = new Intl.DateTimeFormat("sv-SE",{timeZone:"America/New_York"}).format;
  return {
    outdoor:confirmed.filter(e=>e.kind==="outdoor").length,
    simulators:confirmed.filter(e=>e.kind==="simulator").length,
    today:confirmed.filter(e=>date(e.firstRepair??e.proof!)===date(checked)).length,
    week:confirmed.filter(e=>checked-(e.firstRepair??e.proof!)<7*86400000).length,
    regressions:entries.filter(e=>{
      const repaired=e.firstRepair??e.proof;
      return repaired!==null && repaired<=checked && (!e.healthy || e.proof===null);
    }).length,
  };
}

/** Same availability binding and five-minute TTL as the public consumer. */
export function healthyProgressCalendar(row:CourseOffering,state:SimulatorCalendar,zone:string,checked:number) {
  const key=eligibleCalendar(row,zone,new Date(checked)), at=state.observedAt;
  if (!key || row.monitoringState!=="HEALTHY" || row.automationEligibility!=="ALLOWED" || !at ||
      !row.monitoringVerifiedAt || +row.monitoringVerifiedAt!==+at || state.failure || !state.readerVersion ||
      state.sourceFingerprint!==getSimulatorOfferingSourceFingerprint(row) || +at>checked || checked-+at>calendarMaxAge ||
      (row.lastFailureAt && row.lastFailureAt>=at)) return false;
  const days=calendarDays.safeParse(state.days);
  return days.success && validCalendarDays(key,days.data.map(d=>d.date),days.data);
}

export function progressCalendarStatus(rows:readonly {offering:CourseOffering & {course:{timeZone:string}};
  calendar:SimulatorCalendar|null}[],checked:number,previousChecked?:number) {
  const healthy=rows.length>0 && rows.every(({offering,calendar})=>
    !!calendar && healthyProgressCalendar(offering,calendar,offering.course.timeZone,checked));
  return {healthy,calendars:healthy?Math.min(...rows.map(r=>+r.calendar!.observedAt!)):0,
    unhealthyGap:previousChecked!==undefined && rows.some(r=>+(r.offering.lastFailureAt??0)>previousChecked)};
}
