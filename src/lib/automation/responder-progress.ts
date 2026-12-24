import { z } from "zod";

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
});
export type Progress = z.infer<typeof sampleSchema>;
export function measure(input: Omit<Progress,"since"|"samples"|"interruptions"> & {
  paused:boolean; complete:boolean; intervention:boolean;
}, previous: Progress | null): Progress {
  const {paused,complete,intervention,...sample} = input;
  const {checked,dispatch,chrome,calendars,worktrees,freeGB} = sample;
  const interruptions:string[] = [];
  const fresh = (t:number,age:number) => t <= checked && checked - t <= age && t>0;
  if (paused || !fresh(dispatch,maxSampleGap)) interruptions.push("Responder dispatch overdue");
  if (!fresh(chrome,5*minute)) interruptions.push("Chrome reader overdue");
  if (!fresh(calendars,10*minute)) interruptions.push("Calendar reader overdue");
  if (worktrees+5>60 || freeGB<120) interruptions.push("Storage guard");
  if (!complete) interruptions.push("Incomplete venue list");
  if (intervention) interruptions.push("Manual intervention");
  const continuous = previous && previous.cohort===sample.cohort && previous.since &&
    checked>previous.checked && checked-previous.checked<=maxSampleGap &&
    dispatch>=previous.dispatch && dispatch-previous.dispatch<=maxSampleGap;
  const since = interruptions.length ? null : continuous ? previous.since : checked;
  return { ...sample, interruptions, since, samples: since ? (continuous ? previous.samples+1 : 1) : 0 };
}

type Entry = { kind:"outdoor"|"simulator"; proof:number|null; healthy:boolean };
export function countRecoveries(entries: Entry[], checked:number) {
  const confirmed=entries.filter(e=>e.healthy && e.proof && e.proof<=checked);
  const date = new Intl.DateTimeFormat("sv-SE",{timeZone:"America/New_York"}).format;
  return {
    outdoor:confirmed.filter(e=>e.kind==="outdoor").length,
    simulators:confirmed.filter(e=>e.kind==="simulator").length,
    today:confirmed.filter(e=>date(e.proof!)===date(checked)).length,
    week:confirmed.filter(e=>checked-e.proof!<7*86400000).length,
    regressions:entries.filter(e=>!!e.proof && !e.healthy).length,
  };
}
