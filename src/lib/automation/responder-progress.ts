import { z } from "zod";
import type { CourseOffering, Prisma, SimulatorCalendar } from "@prisma/client";
import { outdoorVerificationWhere } from "./outdoor-verification-owner";
import { LOCAL_READER_MAX_CLOCK_SKEW_MS } from "@/lib/local-reader/contracts";
import { eligibleCalendar } from "@/lib/simulators/browser-calendar-availability";
import { calendarDates, calendarDays, calendarKey, calendarMaxAge, validCalendarDays } from "@/lib/simulators/browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { calendarRestorationOutcome, calendarRestorationSchema, calendarRestorationVersion } from "@/lib/simulators/calendar-restoration";
import type { RecoveryReceipt } from "./responder-progress-proof";
import type { WorkerHealth } from "./responder-worker-health";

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

// Even a regular run may finish sampling closer to the next launch after
// waiting on deployment. Only its key uses launch time. All freshness and
// continuity checks use the actual observation time.
export function scheduledObservationWindow(start:number,now:number) {
  if(!Number.isSafeInteger(start) || start<=0 || !Number.isSafeInteger(now) ||
     Math.abs(start-sampleWindow(start)*600000)>60000 ||
     now<start || now-start>=555000) return null;
  return sampleWindow(start);
}
export function releaseObservationWindow(start:number,now:number,last:{startedAt:Date}|null) {
  if(now-start<300000 || (last && !(+last.startedAt<start)))return null;
  return scheduledObservationWindow(start,now);
}

// Windows skips overlapping launches. The original task may collect one
// more status sample after it has actually crossed the next ten-minute mark.
// Require this task's first durable sample on the same release and cohort.
export type OverrunReport = {
  id:string; promptVersion:string; status:string; runtimeVersion:string|null; startedAt:Date;
  completedAt:Date|null; outcome:string|null; notes:string|null; audit:unknown;
};
export function overrunObservationAllowed(start:number,now:number,sha:string,last:OverrunReport|null,cohort:string) {
  if(!/^[a-f0-9]{40}$/.test(sha) || !/^[a-f0-9]{64}$/.test(cohort) ||
      last?.runtimeVersion!==sha || last.promptVersion!==progressVersion ||
      last.status!=="COMPLETED" || last.notes!==null)return false;
  const first=progressSampleAt(last,now);
  if(first?.evidenceVersion!==6 || first.cohort!==cohort ||
      last.outcome!==(first.since?"observed":"interrupted"))return false;
  // Match the scheduler's actual write key. A check after the midpoint
  // belongs to the first slot only if that exact launch key was saved.
  const slot=scheduledObservationWindow(start,first.checked) ?? sampleWindow(first.checked);
  return slot===sampleWindow(start) && last.id==="responder-progress-"+cohort.slice(0,12)+"-"+slot &&
    inOverrunWindow(start,now,first.checked,start);
}
export function inOverrunWindow(start:number,now:number,first:number,slotTime=first) {
  return Number.isSafeInteger(start) && start>0 && now-start>=600_000 && now-start<660_000 &&
    first>=start && first<start+360_000 && sampleWindow(slotTime)+1===sampleWindow(now);
}
const minute = 60_000;
// Allow CI, an idle drain, startup, and the next scheduled observation.
export const nativeReaderGrace = 48 * minute;
const releaseSha = z.string().regex(/^[a-f0-9]{40}$/);
const readerVersions = z.array(releaseSha).max(8);
const calendarAttempt = z.object({
  key:calendarKey, observedAt:z.number().int().positive(), readerVersion:releaseSha,
  failure:z.enum(["PAGE","IDENTITY","CALENDAR","TIMEOUT"]).nullable(),
  awaitingConfirmation:z.literal(true).optional(),
  nextCheckAt:z.number().int().positive().optional(),
}).strict().refine(a=>!a.awaitingConfirmation || a.failure===null);
const calendarReturn = z.object({
  key:calendarKey,failed:z.number().int().positive(),first:z.number().int().positive(),
  second:z.number().int().positive(),accepted:z.number().int().positive(),
}).strict().refine(r=>r.failed<r.first && r.first<r.second && r.second<=r.accepted &&
  r.second-r.first<=2*calendarMaxAge && r.accepted-r.second<=90_000);
const nativeReaderSchema = z.object({
  expected:releaseSha, observed:readerVersions,
  status:z.enum(["current","updating","overdue","unavailable"]),
  pending:z.object({target:releaseSha,since:z.number().int().positive()}).optional(),
});
const evidenceVersion=z.union([z.literal(2),z.literal(3),z.literal(4),z.literal(5),z.literal(6)]);
const count=z.number().int().nonnegative();
const outdoorTests=z.object({since:z.number().int().positive(),selected:count.max(27),tested:count.max(27)})
  .refine(row=>row.tested<=row.selected);

// One course can be selected repeatedly. Only a probe from the very same
// test counts as activity. Even a failed check is activity, never proof.
export async function originalOutdoorTests(db:Pick<Prisma.TransactionClient,"teeSearch">,
    ids:string[],start:Date,checked:number) {
  const since=Math.max(+start,checked-86400000);
  const original=new Set(ids);
  if(ids.length!==27 || original.size!==27 || !Number.isFinite(since) || since>checked)return;
  const range={gte:new Date(since),lte:new Date(checked)};
  const courseId={in:ids};
  const tests=await db.teeSearch.findMany({
    where:{...outdoorVerificationWhere,alertGroupId:null,createdAt:range,preferences:{some:{courseId}}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],take:146,
    select:{createdAt:true,preferences:{where:{courseId},select:{courseId:true},take:6},
      probes:{where:{courseId,observedAt:range},select:{courseId:true,observedAt:true},take:81}},
  });
  // A partial day must not produce a false zero.
  if(tests.length>145)return;
  const selected=new Set<string>(),tested=new Set<string>();
  for(const test of tests) {
    if(test.preferences.length>5 || test.probes.length>80)return;
    const picks=new Set(test.preferences.map(p=>p.courseId).filter(id=>original.has(id)));
    for(const id of picks)selected.add(id);
    for(const probe of test.probes)
      if(picks.has(probe.courseId) && probe.observedAt>=test.createdAt && +probe.observedAt<=checked)
        tested.add(probe.courseId);
  }
  return {since,selected:selected.size,tested:tested.size};
}
// Calendar storage is a rolling snapshot. Retain the last signed observation
// per original offering so successive samples can demonstrate separate reads.
const calendarRead=z.object({
  offeringId:id, source:z.string().regex(/^[a-f0-9]{64}$/), revision:count,
  observedAt:z.number().int().positive(), readerVersion:releaseSha, dates:calendarDates,
}).strict();
type CalendarRead=z.infer<typeof calendarRead>;
const venueCoverage=z.object({
  outdoor:z.array(id).max(27), simulators:z.array(id).max(8),
  calendarReads:z.array(calendarRead).max(8),
}).strict();
export const sampleSchema = z.object({
  cohort:z.string(), checked:z.number(), since:z.number().nullable(), samples:z.number().int(),
  dispatch:z.number(), chrome:z.number(), calendars:z.number(),
  interveningDispatches:z.array(z.number().int().positive()).max(4).optional(),
  restartReason:z.enum(["Missing dispatch evidence","Missed progress report","Chrome reader build changed",
    "Outdoor source coverage unconfirmed between reports"]).optional(),
  worktrees:z.number().int(), freeGB:z.number(), removed:z.number().int(),
  interruptions:z.array(z.string()), outdoor:z.number(), simulators:z.number(), today:z.number(), week:z.number(),
  reviewedOutdoor:z.number(), reviewedSimulators:z.number(), regressions:z.number(),
  evidenceVersion:evidenceVersion.optional(),
  workerEvidenceAvailable:z.boolean().optional(),overdueWorkers:count.optional(),
  ownerReviewCourses:z.array(z.string().trim().min(1).max(120)).min(1).max(3).optional(),
  unconfirmedRentals:count.optional(),revalidatedRentals:count.optional(),deferredRentals:count.optional(),
  rentalCoverageSince:z.number().positive().optional(),
  ownerGapCheckedAt:z.number().positive().optional(),
  ownerGapLastId:z.string().min(1).max(128).optional(),
  calendarGapCheckedAt:z.number().positive().optional(),
  calendarGapSeenIds:z.array(z.string().min(1).max(128)).max(64).optional(),
  readerBuildId:z.string().min(1).max(100).optional(),
  readerDeviceDigest:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  readerUpgradeId:z.string().regex(/^reader-transition-[a-f0-9]{64}$/).optional(),
  readerTransitionIds:z.array(z.string().min(1).max(128)).max(5).optional(),
  nativeReader:nativeReaderSchema.optional(),
  calendarActivity:z.array(calendarAttempt).max(8).optional(),
  calendarReturn:calendarReturn.optional(),
  calendarReturns:z.array(calendarReturn).max(calendarKey.options.length)
    .refine(rows=>new Set(rows.map(r=>r.key)).size===rows.length).catch([]).optional(),
  readerGapCheckedAt:z.number().positive().optional(),
  readerObservedAt:z.number().int().positive().optional(),
  readerGapLastId:z.string().min(1).max(128).optional(),
  classifiedOutdoor:z.number().int().nonnegative().optional(),
  outdoorTests:outdoorTests.optional().catch(undefined),
  otherOutdoorRepairs:z.array(z.object({id,name:z.string().trim().min(1).max(180),
    at:z.number().int().positive()}).strict()).max(256)
    .refine(rows=>new Set(rows.map(r=>r.id)).size===rows.length).optional().catch(undefined),
  watchedLimits:z.array(z.string().min(1).max(128)).max(27).optional(),
  sourceCoverageSince:z.number().int().positive().optional(),
  unverifiedOutdoor:z.number().int().nonnegative().optional(),
  venueCoverage:venueCoverage.optional(),
  // Prior repairs waiting on fresh proof. These are never part of the
  // verified count or the unattended interval until the next sample.
  pendingSimulatorChecks:z.array(z.object({offeringId:id,source:z.string().regex(/^[a-f0-9]{64}$/),
    revision:count,calendar:z.boolean()}).strict()).max(8).catch([]).optional(),
  priorObservation:z.object({since:z.number().nullable(),checked:z.number(),samples:z.number().int(),
    evidenceVersion:evidenceVersion.optional()}).optional(),
});
export type Progress = z.infer<typeof sampleSchema>;

// A report can finish saving while the page reads it. Only its commit
// may cross the cutoff. Never borrow observations from a later sample.
export function progressSampleAt(row:{startedAt:Date;completedAt:Date|null;audit:unknown}|null|undefined,
    cutoff:number,read?:{start:number;end:number}) {
  if(!row?.completedAt)return null;
  const sample=sampleSchema.safeParse(row.audit).data;
  const concurrent=read && +row.completedAt>=read.start && +row.completedAt<=read.end;
  return sample && sample.checked===+row.startedAt && sample.checked<=cutoff &&
    sample.checked<=+row.completedAt && (+row.completedAt<=cutoff || concurrent) ? sample : null;
}

const outdoorPending="Outdoor courses awaiting paired checks or current source watches";
const simulatorPending="Simulator venues awaiting paired checks";
function watchedSource(key:string, checked:number) {
  const match=/^outdoor-source-observation-v1-(c[a-z0-9]{20,32})-([1-9]\d*)$/.exec(key);
  return match && Number(match[2])<=checked ? {id:match[1],at:Number(match[2])} : undefined;
}

// The progress report and current queue can straddle a scheduler tick.
// Only split the queue if every reported observation still matches, and
// the full set of 27 can be accounted for without overlapping a repair.
export function originalSourceWatches(sample:Progress|null,now:number,
    current:readonly {courseId:string;checkedAt:Date}[]) {
  if(sample?.evidenceVersion!==6 || sample.checked>now || now-sample.checked>maxSampleGap ||
      !sample.watchedLimits?.length || !sample.venueCoverage || sample.unverifiedOutdoor!==0 ||
      sample.classifiedOutdoor!==0 || sample.reviewedOutdoor!==27)return null;
  const monitored=new Set(sample.venueCoverage.outdoor);
  const times=new Map(current.map(row=>[row.courseId,+row.checkedAt]));
  if(times.size!==current.length || monitored.size!==sample.outdoor ||
      monitored.size!==sample.venueCoverage.outdoor.length || monitored.size+sample.watchedLimits.length!==27 ||
      [...monitored].some(id=>times.has(id)))return null;
  const original=new Set<string>();
  for(const key of sample.watchedLimits) {
    const source=watchedSource(key,sample.checked);
    if(!source || original.has(source.id) || times.get(source.id)!==source.at)return null;
    original.add(source.id);
  }
  return original;
}

// An aggregate count cannot distinguish one missing course from another
// counted twice. observedSourceLimits has already checked every signed
// source receipt against the live incident, revision and scheduled recheck.
function venueGaps(sample:Pick<Progress,"outdoor"|"simulators"|"watchedLimits"|"unverifiedOutdoor"|
    "classifiedOutdoor"|"venueCoverage"|"checked"|"revalidatedRentals">) {
  const coverage=sample.venueCoverage;
  const watches=sample.watchedLimits?.map(key=>watchedSource(key,sample.checked)?.id);
  const outdoor=[...(coverage?.outdoor??[]),...(watches??[])];
  const simulators=coverage?.simulators??[];
  const calendars=coverage?.calendarReads??[];
  const gaps:string[]=[];
  if(!watches) gaps.push("Outdoor verification schedule unavailable");
  else if(!coverage || sample.unverifiedOutdoor!==0 || (sample.classifiedOutdoor??0)!==0 ||
      sample.outdoor!==coverage.outdoor.length || outdoor.length!==27 || outdoor.includes(undefined) ||
      new Set(outdoor).size!==27) gaps.push(outdoorPending);
  if(sample.simulators!==8 || simulators.length!==8 || new Set(simulators).size!==8 ||
      simulators.some(key=>outdoor.includes(key)) || calendars.length+(sample.revalidatedRentals??0)!==8 ||
      new Set(calendars.map(c=>c.offeringId)).size!==calendars.length ||
      calendars.some(c=>!simulators.includes(c.offeringId) || c.observedAt>sample.checked ||
        sample.checked-c.observedAt>calendarMaxAge)) gaps.push(simulatorPending);
  return gaps;
}

const overdueMessage=(count:number)=>count===1?"1 overdue assignment":count+" overdue assignments";

// A stalled outdoor batch still interrupts the seven-day run. It need not
// prevent a separate reviewed simulator from starting verification. Only the
// live, same-tick owner scan can prove independence, never a stored report.
export function canEnrollReviewedCalendars(sample:Progress,workers?:WorkerHealth|null) {
  if(!sample.workerEvidenceAvailable || sample.overdueWorkers===undefined) return false;
  const overdue=sample.overdueWorkers;
  if(overdue>0 && (!workers || workers.intervention || workers.overdue!==overdue ||
    workers.independentOutdoorDelayAt!==sample.checked)) return false;
  return sample.interruptions.every(issue=>issue===outdoorPending || issue===simulatorPending ||
    overdue>0 && issue===overdueMessage(overdue));
}

export function ownerReviewMessage(sample:Progress|null|undefined,now:number) {
  const names=sample?.ownerReviewCourses;
  if (!names?.length || sample?.evidenceVersion!==6 || !sample.workerEvidenceAvailable ||
      !sample.overdueWorkers || names.length>sample.overdueWorkers ||
      now<sample.checked || now-sample.checked>maxSampleGap) return null;
  return "At last check, "+names.join(", ")+" had used the only automatic retry. "+
    "Review unfinished changes with the original owner before resuming.";
}

const venueNames = {berlin:"Berlin",concord:"Concord",anthony:"Mt. Anthony",shattuck:"The Shattuck",mullys:"Mully’s"};
export function calendarActivitySummary(sample:Progress,now:number) {
  if (sample.evidenceVersion!==6 || now<sample.checked || now-sample.checked>maxSampleGap) return null;
  const attempts=sample.calendarActivity?.filter(a=>a.observedAt<=sample.checked &&
    sample.checked-a.observedAt<=calendarMaxAge);
  if (!attempts?.length) return null;
  const latest=Math.max(...attempts.map(a=>a.observedAt));
  const failed=attempts.filter(a=>a.failure!==null);
  const pending=attempts.filter(a=>a.awaitingConfirmation);
  const next=Math.min(...failed.map(a=>a.nextCheckAt ?? Infinity));
  return {
    recent:now-latest<=calendarMaxAge,
    failed:[...new Set(failed.map(a=>venueNames[a.key]))].sort(),
    ...(pending.length?{confirming:[...new Set(pending.map(a=>venueNames[a.key]))].sort()}:{}),
    nextRetry:Number.isFinite(next) && next>now ? next : null,
  };
}

export const calendarReturnWindow=24*60*minute;
export function calendarReturnSummary(sample:Progress,now:number,r=sample.calendarReturn) {
  if(!r || sample.evidenceVersion!==6 || now<sample.checked || now-sample.checked>maxSampleGap ||
      r.accepted>sample.checked || now-r.accepted>calendarReturnWindow ||
      sample.calendarActivity?.some(a=>a.key===r.key && (a.failure || a.awaitingConfirmation))) return null;
  return {name:venueNames[r.key],at:r.accepted};
}

export function calendarReturnSummaries(sample:Progress,now:number) {
  const rows=sample.calendarReturns??(sample.calendarReturn?[sample.calendarReturn]:[]);
  return rows.flatMap(r=>calendarReturnSummary(sample,now,r)??[]).sort((a,b)=>b.at-a.at);
}

/** Only fresh, fully validated calendar observations can prove an update.
 * A new deployment alone never renews the grace period. The worker must
 * reach the outstanding release or a successor on the current release path. */
export function nativeReaderProgress(input:{
  expected:string; versions:readonly (string|null|undefined)[]; checked:number;
  previous?:Progress["nativeReader"];
},isAncestor:(from:string,to:string)=>boolean):z.infer<typeof nativeReaderSchema> {
  const expected=releaseSha.parse(input.expected);
  const previous=input.previous?.pending;
  const versions=readerVersions.min(1).safeParse([...new Set(input.versions)]);
  if(!versions.success) return {expected,observed:[],status:"unavailable",pending:previous};
  const observed=versions.data.sort();
  if(observed.length===1 && observed[0]===expected) return {expected,observed,status:"current"};
  const advanced=previous && previous.target!==expected && observed.every(version=>
    (version===previous.target || isAncestor(previous.target,version)) &&
    (version===expected || isAncestor(version,expected)));
  const pending=previous && !advanced ? previous : {target:expected,since:input.checked};
  return {expected,observed,pending,status:input.checked-pending.since>=nativeReaderGrace?"overdue":"updating"};
}

export function measure(input: Omit<Progress,"since"|"samples"|"interruptions"|"restartReason"> & {
  paused:boolean; complete:boolean; intervention:boolean;
  healthy:boolean; unhealthyGap:boolean;
  readerGap?:boolean;
  readerTransitionUnverified?:boolean;
  ownerGap?:boolean;
  rentalIntervalCovered?:boolean;
}, previous: Progress | null): Progress {
  const {paused,complete,intervention,healthy,unhealthyGap,readerGap,readerTransitionUnverified,ownerGap,rentalIntervalCovered,...sample} = input;
  const {checked,dispatch,chrome,calendars,worktrees,freeGB} = sample;
  const interruptions:string[] = [];
  const fresh = (t:number,age:number) => t <= checked && checked - t <= age && t>0;
  if (paused || !fresh(dispatch,maxSampleGap)) interruptions.push("Responder dispatch overdue");
  // Signed polls are timestamped remotely. Only their age uses the database
  // observation clock. Ordinary dispatch and calendar checks stay local.
  const observed=sample.readerObservedAt??checked;
  if (sample.readerObservedAt!==undefined && (!sample.readerGapCheckedAt ||
      observed<sample.readerGapCheckedAt || observed-sample.readerGapCheckedAt>10_000 ||
      Math.abs(observed-checked)>LOCAL_READER_MAX_CLOCK_SKEW_MS))
    interruptions.push("Chrome reader clock inconsistent");
  else if (!(chrome>0 && chrome<=observed)) interruptions.push("Chrome reader heartbeat unverified");
  else if (observed-chrome>5*minute) interruptions.push("Chrome reader overdue");
  if (!fresh(calendars,5*minute)) {
    const recent=sample.calendarActivity?.filter(a=>fresh(a.observedAt,calendarMaxAge));
    interruptions.push(recent?.length ? "Calendar coverage incomplete" :
      recent ? "No recent calendar activity confirmed" : "Calendar reader overdue");
  }
  else if(sample.nativeReader?.status==="unavailable") interruptions.push("Native reader version unavailable");
  else if(sample.nativeReader?.status==="overdue") interruptions.push("Native reader update overdue");
  if (worktrees+5>60 || freeGB<120) interruptions.push("Storage guard");
  if (!complete) interruptions.push("Incomplete venue list");
  const coverageGaps=venueGaps(sample);
  interruptions.push(...coverageGaps.filter(issue=>issue!==simulatorPending ||
    sample.revalidatedRentals!==undefined && sample.unconfirmedRentals===0));
  if (intervention) interruptions.push("Manual intervention");
  if (!healthy) interruptions.push("Verified monitoring regressed");
  if (unhealthyGap) interruptions.push("Monitoring interruption since last report");
  if (readerTransitionUnverified) interruptions.push("Chrome reader continuity unverified during update");
  else if (readerGap) interruptions.push("Chrome reader heartbeat interruption since last report");
  if(ownerGap) interruptions.push("Overdue responder owner since last report");
  if(!sample.ownerGapCheckedAt) interruptions.push("Responder owner history unavailable");
  if (!sample.workerEvidenceAvailable || sample.overdueWorkers===undefined) interruptions.push("Worker status unavailable");
  else if (sample.overdueWorkers>0) interruptions.push(overdueMessage(sample.overdueWorkers));
  if (sample.unconfirmedRentals===undefined || sample.revalidatedRentals===undefined)
    interruptions.push("Simulator checks unavailable");
  else if (sample.unconfirmedRentals>0) interruptions.push(sample.unconfirmedRentals===1?
    "1 simulator awaiting fresh checks":sample.unconfirmedRentals+" simulators awaiting fresh checks");
  if(rentalIntervalCovered!==true || !sample.rentalCoverageSince || sample.rentalCoverageSince>checked)
    interruptions.push("Simulator coverage gap or unknown interval");
  // Historical owner deadlines were overwritten at closeout before v6. Keep
  // that observation, but never upgrade it into between-report owner proof.
  const attested=previous?.evidenceVersion===6 && !venueGaps(previous).length;
  const comparable = previous && attested &&
    !!sample.rentalCoverageSince && sample.rentalCoverageSince<=previous.checked &&
    previous.ownerGapCheckedAt && sample.ownerGapCheckedAt && sample.ownerGapCheckedAt>=previous.ownerGapCheckedAt &&
    previous.readerGapCheckedAt && sample.readerGapCheckedAt && sample.readerGapCheckedAt>=previous.readerGapCheckedAt &&
    previous.cohort===sample.cohort && previous.since;
  const chain=[previous?.dispatch??0,...(sample.interveningDispatches??[]),dispatch];
  const dispatchCovered=chain.every((at,i)=>i===0 || (at>=chain[i-1] && at-chain[i-1]<=maxSampleGap));
  const reportCovered=previous && checked>previous.checked && checked-previous.checked<=maxSampleGap;
  // The locked heartbeat snapshot only supplies an upgrade id for the exact
  // previous device and build. Never borrow it from a prior observation.
  const sameReader=previous && !!previous.readerDeviceDigest &&
    previous.readerDeviceDigest===sample.readerDeviceDigest && !!previous.readerBuildId && !!sample.readerBuildId &&
    (previous.readerBuildId===sample.readerBuildId ||
      !!sample.readerUpgradeId && previous.readerUpgradeId!==sample.readerUpgradeId);
  // A fresh schedule can restore coverage now without proving the time
  // before it. Older reports never checked for gaps between source plans.
  const sourcesCovered=(!previous?.watchedLimits?.length && !sample.watchedLimits?.length) ||
    (previous?.sourceCoverageSince!==undefined && previous.sourceCoverageSince<=previous.checked &&
      sample.sourceCoverageSince===previous.checked);
  const continuous=comparable && reportCovered && dispatchCovered && sameReader && sourcesCovered;
  const restartReason:Progress["restartReason"]=!interruptions.length && comparable && !continuous
    ? !reportCovered ? "Missed progress report" : !dispatchCovered ? "Missing dispatch evidence" :
      !sameReader ? "Chrome reader build changed" : "Outdoor source coverage unconfirmed between reports"
    : undefined;
  const since = interruptions.length ? null : continuous ? previous.since : checked;
  const priorObservation=previous?.evidenceVersion===6 && (attested || !previous.since)?previous.priorObservation:
    previous?{since:previous.since,checked:previous.checked,samples:previous.samples,
      ...(previous.evidenceVersion?{evidenceVersion:previous.evidenceVersion}:{})}:undefined;
  return { ...sample, evidenceVersion:6, ...(priorObservation?{priorObservation}:{}), ...(restartReason?{restartReason}:{}),
    interruptions, since, samples: since ? (continuous ? previous.samples+1 : 1) : 0 };
}

type Entry = { kind:"outdoor"|"simulator"; proof:number|null; firstRepair?:number|null; healthy:boolean;pendingValidation?:boolean };
function confirmedRecovery(e:Entry,checked:number) {
  return e.healthy && !e.pendingValidation && e.proof!==null && e.proof>0 && e.proof<=checked;
}

export function accountForVenues(roster:{outdoor:string[];simulators:string[]},entries:(Entry & {id:string})[],
    calendarReads:CalendarRead[],checked:number,watchedLimits:readonly string[]|null,
    rentals:readonly (CourseOffering & {publicCalendar:SimulatorCalendar|null})[] = []) {
  const ids=(kind:Entry["kind"])=>entries.filter(e=>e.kind===kind);
  const sameIds=(expected:string[],rows:{id:string}[])=>expected.length===rows.length &&
    new Set(rows.map(row=>row.id)).size===expected.length && rows.every(row=>expected.includes(row.id));
  const complete=sameIds(roster.outdoor,ids("outdoor")) && sameIds(roster.simulators,ids("simulator")) &&
    (!watchedLimits || watchedLimits.every(key=>roster.outdoor.includes(watchedSource(key,checked)?.id??"")));
  const confirmed=(kind:Entry["kind"])=>ids(kind).filter(e=>confirmedRecovery(e,checked)).map(e=>e.id);
  const pendingSimulatorChecks=complete ? ids("simulator").flatMap(e=>{
    if(!e.pendingValidation || !e.proof || e.proof<=0 || e.proof>checked)return [];
    const o=rentals.find(o=>o.id===e.id);
    if(!o || !o.active || o.kind!=="SIMULATOR" || o.monitoringMode!=="AUTOMATIC" || o.publicAccessStatus!=="PUBLIC")return [];
    const calendar=!!o.publicCalendar;
    if(!e.healthy && !(calendar && o.lastFailureAt && +o.lastFailureAt<=checked &&
        (o.monitoringState==="DEGRADED_RETRYING" || o.monitoringState==="VERIFYING")))return [];
    return [{offeringId:o.id,source:getSimulatorOfferingSourceFingerprint(o),revision:o.monitoringRevision,calendar}];
  }) : [];
  return {complete,venueCoverage:{outdoor:confirmed("outdoor"),simulators:confirmed("simulator"),calendarReads},
    ...(pendingSimulatorChecks.length?{pendingSimulatorChecks}:{})};
}

export const repairDay = new Intl.DateTimeFormat("sv-SE",{timeZone:"America/New_York"}).format;
export function countRecoveries(entries: Entry[], checked:number) {
  const confirmed=entries.filter(e=>confirmedRecovery(e,checked));
  return {
    outdoor:confirmed.filter(e=>e.kind==="outdoor").length,
    simulators:confirmed.filter(e=>e.kind==="simulator").length,
    today:confirmed.filter(e=>repairDay(e.firstRepair??e.proof!)===repairDay(checked)).length,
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
  if (!key || !row.id || state.offeringId!==row.id || row.monitoringState!=="HEALTHY" ||
      row.automationEligibility!=="ALLOWED" || !at || !row.verifiedAt || row.verifiedAt>at ||
      !row.monitoringVerifiedAt || +row.monitoringVerifiedAt!==+at || state.failure || !releaseSha.safeParse(state.readerVersion).success ||
      state.sourceFingerprint!==getSimulatorOfferingSourceFingerprint(row) || +at>checked || checked-+at>calendarMaxAge ||
      (row.lastFailureAt && row.lastFailureAt>=at)) return false;
  const days=calendarDays.safeParse(state.days);
  return days.success && validCalendarDays(key,days.data.map(d=>d.date),days.data);
}

/** A valid snapshot proves reader activity. For the original cohort also
 * require a second observed lease for the same venue, source and date after
 * its last failure. Neither a later report timestamp nor a new lease claim
 * can make a repeated calendar snapshot into another observation. */
export function originalCalendarEvidence(row:CourseOffering,state:SimulatorCalendar|null,zone:string,checked:number,
    previous:Progress|null,receipts:readonly RecoveryReceipt[]) {
  if (!state || !healthyProgressCalendar(row,state,zone,checked)) return null;
  const parsed=calendarRead.safeParse({offeringId:row.id,source:state.sourceFingerprint,revision:row.monitoringRevision,
    observedAt:+state.observedAt!,readerVersion:state.readerVersion,dates:calendarDays.parse(state.days).map(d=>d.date)});
  if(!parsed.success) return null;
  const read=parsed.data;
  const after=+(row.lastFailureAt??0);
  // A recent recovery already captured the prior read before the reader
  // overwrote it. Reuse its exact proof, including sold-out days.
  const fromReceipt=receipts.some(r=>{
    const pair=r.calendarPair;
    return r.offeringId===row.id && r.revision===read.revision && r.source===read.source && r.at<=checked &&
      !!pair && pair.first>after && pair.first<pair.second && pair.second<=read.observedAt &&
      read.observedAt-pair.second<=maxSampleGap+calendarMaxAge && read.dates.includes(pair.date) &&
      pair.readerVersion===read.readerVersion;
  });
  // Each report samples a rolling five-minute result every ten minutes.
  // Require both snapshots to have been fresh at their respective cutoffs.
  // Accepted gaps between those cutoffs independently interrupt the streak.
  const prior=previous?.venueCoverage?.calendarReads.filter(c=>c.offeringId===read.offeringId);
  const first=prior?.length===1 ? prior[0] : null;
  const fromHistory=!!previous && previous.evidenceVersion===6 && !!first &&
    previous.checked<checked && checked-previous.checked<=maxSampleGap &&
    first.observedAt<=previous.checked && previous.checked-first.observedAt<=calendarMaxAge &&
    first.observedAt>after && first.observedAt<read.observedAt &&
    first.source===read.source && first.revision===read.revision && first.dates.some(d=>read.dates.includes(d));
  // A healthy first refresh on a new reader is activity. A second read on
  // that release is required before coverage can be credited.
  // After a failure the preceding sample can predate the outage, or be
  // missing altogether. Look up the first independently accepted return
  // only when neither ordinary proof path supplies a pair.
  const transition=fromHistory && first.readerVersion!==read.readerVersion
    ? {previous:first,live:read,lastFailure:after}
    : !fromHistory && !fromReceipt && after>0 ? {previous:null,live:read,lastFailure:after} : undefined;
  return {read,paired:fromReceipt || (fromHistory && !transition),transition};
}

type CalendarSnapshot={offering:CourseOffering & {course:{timeZone:string}};calendar:SimulatorCalendar|null};

// A reader returning after an outage is operational history, separate from
// incident resolutions, original-venue repair totals and continuity evidence.
type RestorationRun={
  promptVersion:string;outcome:string|null;status:string;runtimeVersion:string|null;
  startedAt:Date;completedAt:Date|null;audit:unknown;
};

export const calendarHistoryLimit=64;
const restorationBinding=z.object({
  offeringId:z.string().min(1).max(128).optional().catch(undefined),
  key:calendarKey.optional().catch(undefined),
});
// Select the newest event for each offering BEFORE checking its proof. A
// failed validation or a tie cannot uncover an earlier event for that venue.
export function verifiedCalendarReturns(rows:readonly CalendarSnapshot[],runs:readonly RestorationRun[],checked:number) {
  if(runs.length>calendarHistoryLimit)return [];
  const candidates=runs.map(run=>({run,binding:restorationBinding.safeParse(run.audit).data}));
  const returns=rows.flatMap(({offering})=>{
    const key=eligibleCalendar(offering,offering.course.timeZone,new Date(checked));
    if(!key)return [];
    // Even a malformed newer receipt can veto the same venue. An unrelated
    // failure cannot erase a different calendar's independently verified pair.
    const history=candidates.filter(({binding})=>binding?.offeringId===offering.id || binding?.key===key)
      .map(({run})=>run);
    if(!history.length || history.some(r=>!Number.isFinite(+r.startedAt)))return [];
    const [latest,next]=history.sort((a,b)=>+b.startedAt-+a.startedAt);
    if(next && +next.startedAt===+latest.startedAt)return [];
    const verified=verifiedCalendarReturn(rows,latest,checked);
    return verified?.key===key ? verified : [];
  });
  return returns.filter(r=>returns.filter(other=>other.key===r.key).length===1)
    .sort((a,b)=>b.accepted-a.accepted);
}

export function verifiedCalendarReturn(rows:readonly CalendarSnapshot[],run:RestorationRun|null,checked:number) {
  if(!run || run.status!=="COMPLETED" || run.promptVersion!==calendarRestorationVersion ||
      run.outcome!==calendarRestorationOutcome || !releaseSha.safeParse(run.runtimeVersion).success ||
      !run.completedAt || +run.completedAt>checked || checked-+run.completedAt>calendarReturnWindow) return;
  const parsed=calendarRestorationSchema.safeParse(run.audit);
  if(!parsed.success) return;
  const a=parsed.data, second=Date.parse(a.current);
  const matches=rows.filter(r=>r.offering.id===a.offeringId);
  if(matches.length!==1 || +run.startedAt!==second) return;
  const {offering,calendar}=matches[0], zone=offering.course.timeZone;
  if(!calendar || !calendar.observedAt || !offering.lastFailureAt || !offering.verifiedAt ||
      !healthyProgressCalendar(offering,calendar,zone,checked) || offering.monitoringRevision!==a.revision ||
      eligibleCalendar(offering,zone,new Date(checked))!==a.key || calendar.sourceFingerprint!==a.source ||
      +offering.lastFailureAt!==Date.parse(a.lastFailureAt) || +offering.verifiedAt>Date.parse(a.failureObservedAt) ||
      +calendar.observedAt<second || (+calendar.observedAt===second && calendar.readerVersion!==a.version)) return;
  const result=calendarReturn.safeParse({key:a.key,failed:+offering.lastFailureAt,
    first:Date.parse(a.previous),second,accepted:+run.completedAt});
  return result.success ? result.data : undefined;
}

export function progressCalendarStatus(rows:readonly CalendarSnapshot[],checked:number,previousChecked?:number) {
  const healthy=rows.length>0 && rows.every(({offering,calendar})=>
    !!calendar && healthyProgressCalendar(offering,calendar,offering.course.timeZone,checked));
  // Only settled reads can explain an interrupted report. A failed read
  // never supplies coverage, release confirmation or a new grace period.
  const calendarActivity:z.infer<typeof calendarAttempt>[]=[];
  if (!healthy && rows.length<=8) for (const {offering,calendar} of rows) {
    const at=calendar?.observedAt;
    if (!at || +at>checked || checked-+at>calendarMaxAge || calendar.offeringId!==offering.id ||
        calendar.sourceFingerprint!==getSimulatorOfferingSourceFingerprint(offering)) continue;
    const key=eligibleCalendar(offering,offering.course.timeZone,new Date(checked));
    if (!key || !offering.verifiedAt || offering.verifiedAt>at) continue;
    const confirming=calendar.failure===null && offering.monitoringState==="VERIFYING" &&
      !!offering.monitoringVerifiedAt && !!offering.lastFailureAt &&
      offering.monitoringVerifiedAt<offering.lastFailureAt && offering.lastFailureAt<at;
    if (confirming) {
      const days=calendarDays.safeParse(calendar.days);
      if (offering.automationEligibility!=="ALLOWED" || !days.success ||
          !validCalendarDays(key,days.data.map(d=>d.date),days.data)) continue;
    } else if (calendar.failure===null) {
      if (!healthyProgressCalendar(offering,calendar,offering.course.timeZone,checked)) continue;
    } else if (offering.monitoringState!=="DEGRADED_RETRYING" || calendar.days!==null ||
        !offering.lastFailureAt || offering.lastFailureAt<at || +offering.lastFailureAt>checked) continue;
    const attempt=calendarAttempt.safeParse({key,observedAt:+at,readerVersion:calendar.readerVersion,
      failure:calendar.failure,...(confirming?{awaitingConfirmation:true}:{}),
      ...(!calendar.leaseToken && +calendar.nextCheckAt>checked ?
        {nextCheckAt:+calendar.nextCheckAt}:{})});
    if (attempt.success) calendarActivity.push(attempt.data);
  }
  return {healthy,calendars:healthy?Math.min(...rows.map(r=>+r.calendar!.observedAt!)):0,
    calendarActivity,
    unhealthyGap:previousChecked!==undefined && rows.some(r=>+(r.offering.lastFailureAt??0)>previousChecked)};
}
