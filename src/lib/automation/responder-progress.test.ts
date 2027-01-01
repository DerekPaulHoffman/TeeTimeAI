import { expect, it, vi } from "vitest";
import { originalOutdoorTests } from "./responder-progress";
import { outdoorVerificationWhere } from "./outdoor-verification-owner";
import { accountForVenues, calendarActivitySummary, canEnrollReviewedCalendars, countRecoveries, healthyProgressCalendar, maxSampleGap, measure, nativeReaderGrace, nativeReaderProgress, originalCalendarEvidence, ownerReviewMessage, progressCalendarStatus, rosterSchema, sampleSchema, sampleWindow, type Progress } from "./responder-progress";
import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { calendars, venueClock } from "@/lib/simulators/browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { calendarReturnSummary, calendarReturnSummaries, verifiedCalendarReturn, verifiedCalendarReturns } from "./responder-progress";
import { calendarRestorationOutcome, calendarRestorationVersion } from "@/lib/simulators/calendar-restoration";

const t=Date.parse("2026-12-24T03:00:00Z");
it("keeps successive scheduled runs distinct when the first one is slightly late",()=>{
  expect(sampleWindow(t+100000)).toBe(sampleWindow(t-27000));
  expect(sampleWindow(t+100000)).not.toBe(sampleWindow(t+575000));
});
const ids=Array.from({length:35},(_,i)=>"c"+String(i).padStart(24,"0"));
const roster={outdoor:ids.slice(0,27),simulators:ids.slice(27)};
it("counts only original course results from the same dedicated test, once per course",async()=>{
  const [a,b,c]=ids,other=ids[27];
  const test=(picks:string[],results:string[])=>({createdAt:new Date(t-5000),
    preferences:picks.map(courseId=>({courseId})),
    probes:results.map(courseId=>({courseId,observedAt:new Date(t-1000)}))});
  const findMany=vi.fn().mockResolvedValue([test([a,b,other],[a,a,other]),test([a,c],[a,b])]);
  const db={teeSearch:{findMany}} as unknown as Parameters<typeof originalOutdoorTests>[0];
  const start=new Date(t-2*86400000);
  expect(await originalOutdoorTests(db,roster.outdoor,start,t)).toEqual({since:t-86400000,selected:3,tested:1});
  const range={gte:new Date(t-86400000),lte:new Date(t)};
  expect(findMany.mock.calls[0][0]).toMatchObject({take:146,
    where:{...outdoorVerificationWhere,alertGroupId:null,createdAt:range,preferences:{some:{courseId:{in:roster.outdoor}}}},
    select:{preferences:{take:6},probes:{take:81,where:{courseId:{in:roster.outdoor},observedAt:range}}}});
  findMany.mockResolvedValueOnce([]);
  expect(await originalOutdoorTests(db,roster.outdoor,new Date(t-1000),t)).toEqual({since:t-1000,selected:0,tested:0});
  expect(findMany.mock.calls[1][0].where.createdAt.gte).toEqual(new Date(t-1000));
  for(const rows of [Array(146).fill(test([a],[])),[test(ids.slice(0,6),[])],[test([a],Array(81).fill(a))]]) {
    findMany.mockResolvedValueOnce(rows);
    expect(await originalOutdoorTests(db,roster.outdoor,start,t)).toBeUndefined();
  }
});

it("keeps the optional outdoor test diagnostic separate from coverage and continuity",()=>{
  const first=measure(tick(),null);
  const next=tick(t+600000),outdoorTests={since:t,selected:0,tested:0};
  const sample=measure({...next,outdoorTests},first);
  expect(sample).toEqual({...measure(next,first),outdoorTests});
  expect(sampleSchema.parse(sample).outdoorTests).toEqual(outdoorTests);
  expect(sampleSchema.parse({...sample,outdoorTests:{...outdoorTests,tested:1}}).outdoorTests).toBeUndefined();
});
function tick(checked=t) {
  return {cohort:"original",readerDeviceDigest:"d".repeat(64),readerBuildId:"chrome-extension-live",readerGapCheckedAt:checked,checked,dispatch:checked-30000,chrome:checked-45000,calendars:checked-120000,
    freeGB:160,worktrees:12,removed:7,complete:true,paused:false,intervention:false,healthy:true,unhealthyGap:false,
    workerEvidenceAvailable:true,overdueWorkers:0,unconfirmedRentals:0,revalidatedRentals:8,watchedLimits:[] as string[],
    venueCoverage:{...roster,calendarReads:[]},unverifiedOutdoor:0,classifiedOutdoor:0,
    rentalCoverageSince:t,rentalIntervalCovered:true,ownerGapCheckedAt:checked,
    reviewedOutdoor:0,reviewedSimulators:0,regressions:0,outdoor:27,simulators:8,today:0,week:0};
}
it.each([[3,1470],[190,1630],[37,1684],[1700,1650]])(
  "uses the database observation for a signed poll %i ms ahead of the worker", (ahead,watermark)=>{
    const first=measure(tick(),null);
    const checked=t+600000;
    const input={...tick(checked),chrome:checked+ahead,readerGapCheckedAt:checked+watermark,readerObservedAt:checked+1800};
    expect(sampleSchema.parse(measure(input,first))).toMatchObject({interruptions:[],since:t,samples:2,
      checked,chrome:input.chrome,readerGapCheckedAt:input.readerGapCheckedAt,readerObservedAt:input.readerObservedAt});
    expect(measure({...input,readerGap:true},first)).toMatchObject({since:null,
      interruptions:["Chrome reader heartbeat interruption since last report"]});
    expect(measure({...input,calendars:checked+1,dispatch:checked+1},first).interruptions)
      .toEqual(["Responder dispatch overdue","Calendar reader overdue"]);
  });
it("keeps the five-minute limit and rejects missing, future or inconsistent heartbeat evidence",()=>{
  const readerObservedAt=t+1800;
  const input={...tick(),readerObservedAt,readerGapCheckedAt:t+1684};
  expect(measure({...input,chrome:readerObservedAt-300000},null).interruptions).toEqual([]);
  expect(measure({...input,chrome:readerObservedAt-300001},null).interruptions).toEqual(["Chrome reader overdue"]);
  for(const chrome of [0,readerObservedAt+1]) expect(measure({...input,chrome},null))
    .toMatchObject({since:null,interruptions:["Chrome reader heartbeat unverified"]});
  expect(measure({...input,readerGapCheckedAt:t+59990,readerObservedAt:t+60000,chrome:t+59995},null)
    .interruptions).toEqual([]);
  for(const patch of [{readerGapCheckedAt:undefined},{readerGapCheckedAt:readerObservedAt+1},
    {readerGapCheckedAt:readerObservedAt-10001},{readerObservedAt:t+60001,readerGapCheckedAt:t+60000},
    {readerObservedAt:t-60001,readerGapCheckedAt:t-60100}])
    expect(measure({...input,...patch},null)).toMatchObject({since:null,interruptions:["Chrome reader clock inconsistent"]});
  expect(measure({...tick(),chrome:t+1},null).since).toBeNull();
});
it("shows owner review only with recent, attributable overdue evidence and keeps the interruption",()=>{
  const prior=measure({...tick(t-600000),rentalCoverageSince:t-600000},null);
  expect(prior.since).toBe(t-600000);
  const report=sampleSchema.parse(measure({...tick(),overdueWorkers:1,ownerReviewCourses:["Town Course"]},prior));
  expect(report).toMatchObject({since:null,interruptions:["1 overdue assignment"]});
  const again=measure({...tick(t+600000),overdueWorkers:1,ownerReviewCourses:["Town Course"]},report);
  expect(again).toMatchObject({since:null,samples:0,interruptions:["1 overdue assignment"]});
  expect(canEnrollReviewedCalendars(again,{overdue:1,intervention:false,independentOutdoorDelayAt:again.checked})).toBe(true);
  expect(measure(tick(t+1200000),again)).toMatchObject({since:t+1200000,samples:1});
  expect(ownerReviewMessage(report,t)).toContain("Town Course");
  expect(ownerReviewMessage(report,t+maxSampleGap+1)).toBeNull();
  expect(ownerReviewMessage(report,t-1)).toBeNull();
  for(const change of [{overdueWorkers:0},{workerEvidenceAvailable:false},{ownerReviewCourses:undefined},
    {ownerReviewCourses:["Town Course","Unexpected"]},{evidenceVersion:5 as const}])
    expect(ownerReviewMessage({...report,...change},t)).toBeNull();
  expect(sampleSchema.safeParse({...report,ownerReviewCourses:["a","b","c","d"]}).success).toBe(false);
});
it("starts a new clock after adding worker and rental coverage and retains the earlier window",()=>{
  const old={...measure(tick(),null),evidenceVersion:4 as const};
  const updated=measure(tick(t+600000),old);
  expect(updated).toMatchObject({samples:1,since:t+600000,evidenceVersion:6,
    priorObservation:{evidenceVersion:4,samples:1,since:t,checked:t}});
  for (const change of [{workerEvidenceAvailable:false},{overdueWorkers:1},{overdueWorkers:undefined},
      {unconfirmedRentals:2},{revalidatedRentals:undefined},{watchedLimits:undefined}]) {
    const next=measure({...tick(t+1200000),...change},updated);
    expect(next).toMatchObject({samples:0,since:null,priorObservation:updated.priorObservation});
    expect(next.interruptions).toHaveLength(1);
  }
  const pending={kind:"simulator" as const,proof:t,healthy:true,pendingValidation:true};
  expect(countRecoveries([pending],t)).toMatchObject({simulators:0,regressions:0,today:0,week:0});
  expect(countRecoveries([{...pending,healthy:false}],t)).toMatchObject({simulators:0,regressions:1});
  expect(countRecoveries([{...pending,pendingValidation:false}],t)).toMatchObject({simulators:1,regressions:0});
});
it("uses the intervening completion when dispatch and progress change order",()=>{
  const first=Date.parse("2026-12-24T07:49:38.815Z");
  const second=Date.parse("2026-12-24T07:59:39.274Z");
  const dispatch=Date.parse("2026-12-24T07:59:33.494Z");
  const between=Date.parse("2026-12-24T07:49:39.893Z");
  const previous=measure({...tick(first),dispatch:Date.parse("2026-12-24T07:40:49.030Z")},null);
  const next={...tick(second),dispatch};
  const recovered=measure({...next,interveningDispatches:[between]},previous);
  expect(sampleSchema.parse(recovered)).toMatchObject({since:first,samples:2,interveningDispatches:[between]});
  for (const evidence of [[],[previous.dispatch-1],[previous.dispatch+1],[dispatch-1],[dispatch+1],[between,between-1]]) {
    expect(measure({...next,interveningDispatches:evidence},previous))
      .toMatchObject({since:second,samples:1,restartReason:"Missing dispatch evidence"});
  }
  expect(measure({...tick(first+maxSampleGap+1),dispatch,interveningDispatches:[between]},previous))
    .toMatchObject({samples:1,restartReason:"Missed progress report"});
  expect(measure({...next,readerGap:true,interveningDispatches:[between]},previous).since).toBeNull();
});
it("measures elapsed coverage and restarts on lost samples or roster changes",()=>{
  const a=measure(tick(),null);
  expect(measure(tick(t+600000),a)).toMatchObject({since:t,samples:2});
  expect(measure(tick(t+maxSampleGap+1),a).samples).toBe(1);
  expect(measure({...tick(t+600000),cohort:"changed"},a).samples).toBe(1);
  let streak=a;
  for(let i=1;i<=1008;i++) streak=measure(tick(t+600000*i),streak);
  expect(streak.checked-streak.since!).toBe(7*86400000);
});
it.each([{chrome:0},{calendars:0},{dispatch:t-17*60000},{dispatch:t+600001},{complete:false},
  {freeGB:119},{worktrees:56},{paused:true},{intervention:true},{healthy:false},{unhealthyGap:true},
  {calendars:t-300001}])("breaks the streak on %j",patch=>{
  const bad=measure({...tick(t+600000),...patch},measure(tick(),null));
  expect(bad.since).toBeNull();
  expect(measure(tick(t+1200000),bad).samples).toBe(1);
});
it("starts new evidence continuity instead of inheriting an old heartbeat-only streak",()=>{
  const old={...measure(tick(),null),evidenceVersion:undefined};
  expect(measure(tick(t+600000),old)).toMatchObject({since:t+600000,samples:1,evidenceVersion:6,
    priorObservation:{since:t,checked:t,samples:1}});
});
it("keeps v2 samples readable but restarts continuity under acceptance-time gap tracking",()=>{
  const old={...measure(tick(),null),evidenceVersion:2 as const};
  expect(sampleSchema.safeParse(old).success).toBe(true);
  const updated=measure(tick(t+600000),old);
  expect(updated).toMatchObject({since:t+600000,samples:1,evidenceVersion:6,
    priorObservation:{since:t,checked:t,samples:1,evidenceVersion:2}});
  expect(measure(tick(t+1200000),updated)).toMatchObject({since:t+600000,samples:2,priorObservation:updated.priorObservation});
});
it("retains v3 as prior observations and starts new live-reader evidence",()=>{
  const old={...measure(tick(),null),evidenceVersion:3 as const};
  expect(sampleSchema.safeParse(old).success).toBe(true);
  expect(measure(tick(t+600000),old)).toMatchObject({since:t+600000,samples:1,evidenceVersion:6,
    priorObservation:{since:t,checked:t,samples:1,evidenceVersion:3}});
  const current=measure(tick(),null);
  expect(measure({...tick(t+600000),readerBuildId:"new-build"},current)).toMatchObject({since:t+600000,samples:1,
    restartReason:"Chrome reader build changed"});
  expect(measure({...tick(t+600000),readerGap:true},current)).toMatchObject({since:null,
    interruptions:["Chrome reader heartbeat interruption since last report"]});
    expect(measure({...tick(t+600000),readerGap:true,readerTransitionUnverified:true},current)).toMatchObject({since:null,
      interruptions:["Chrome reader continuity unverified during update"]});
});
it("does not join coverage from two devices just because they run the same build",()=>{
  const previous=measure(tick(),null);
  for (const patch of [{readerDeviceDigest:undefined},{readerDeviceDigest:"b".repeat(64)},{readerBuildId:undefined}]) {
    expect(measure({...tick(t+600000),...patch},previous)).toMatchObject({samples:1,since:t+600000});
    expect(measure(tick(t+600000),{...previous,...patch})).toMatchObject({samples:1,since:t+600000});
  }
});
it("only carries a build change across an observed device binding with a fresh transition receipt",()=>{
  const readerDeviceDigest="d".repeat(64),readerUpgradeId="reader-transition-"+"a".repeat(64);
  const prior=measure({...tick(),readerDeviceDigest},null);
  const next={...tick(t+600000),readerDeviceDigest,readerUpgradeId,readerBuildId:"new-build"};
  expect(sampleSchema.parse(measure(next,prior))).toMatchObject({samples:2,since:t,readerUpgradeId});
  for(const patch of [{readerDeviceDigest:undefined},{readerDeviceDigest:"b".repeat(64)},{readerUpgradeId}]) {
    expect(measure(next,{...prior,...patch})).toMatchObject({samples:1,restartReason:"Chrome reader build changed"});
  }
  expect(measure({...next,readerGap:true},prior).since).toBeNull();
  expect(measure({...next,chrome:t},prior).since).toBeNull();
  expect(measure({...next,checked:t+maxSampleGap+1,dispatch:t+maxSampleGap,chrome:t+maxSampleGap,calendars:t+maxSampleGap},prior))
    .toMatchObject({samples:1,restartReason:"Missed progress report"});
});
const [oldRelease,firstRelease,nextRelease,latestRelease]=["a","b","c","d"].map(s=>s.repeat(40));
const previousV6=()=>measure({...tick(t-600000),rentalCoverageSince:t-600000},null);
function nativeTick(previous:Progress,checked:number,expected:string,versions:(string|null)[],calendars=checked-120000) {
  const nativeReader=nativeReaderProgress({expected,versions,checked,previous:previous.nativeReader},(from,to)=>from<to);
  return sampleSchema.parse(measure({...tick(checked),nativeReader,calendars,simulators:8,week:8,rentalCoverageSince:previous.checked},previous));
}
it("adopts native reader evidence on v6 and bounds lag across releases without losing monitoring credit",()=>{
  const prior=previousV6();
  let report=nativeTick(prior,t,firstRelease,[oldRelease,oldRelease]);
  const pending={target:firstRelease,since:t};
  expect(report).toMatchObject({since:t-600000,samples:2,evidenceVersion:6,nativeReader:{
    expected:firstRelease,observed:[oldRelease],status:"updating",pending}});
  expect(nativeReaderGrace).toBe(48*60000);
  for(const elapsed of [10*60000,20*60000,30*60000,40*60000,nativeReaderGrace-1]) {
    report=nativeTick(report,t+elapsed,nextRelease,[nextRelease,oldRelease]);
    expect(report).toMatchObject({since:t-600000,interruptions:[],nativeReader:{status:"updating",pending}});
  }
  report=nativeTick(report,t+nativeReaderGrace,latestRelease,[oldRelease]);
  expect(report).toMatchObject({since:null,samples:0,simulators:8,week:8,interruptions:["Native reader update overdue"],
    nativeReader:{expected:latestRelease,status:"overdue",pending}});
  const resumed=nativeTick(report,t+nativeReaderGrace+600000,latestRelease,[latestRelease,latestRelease]);
  expect(resumed).toMatchObject({since:resumed.checked,samples:1,interruptions:[],nativeReader:{status:"current"}});
  expect(resumed.nativeReader?.pending).toBeUndefined();
});
it("only renews native update grace after every fresh reader reaches the pending target on the release path",()=>{
  const initial=nativeTick(previousV6(),t,firstRelease,[oldRelease]);
  const checked=t+600000;
  for(const versions of [[firstRelease,latestRelease],[nextRelease,latestRelease]]) {
    const advanced=nativeTick(initial,checked,latestRelease,versions);
    expect(advanced).toMatchObject({since:t-600000,nativeReader:{pending:{target:latestRelease,since:checked}}});
  }
  for (const versions of [[oldRelease,nextRelease],["e".repeat(40)]]) {
    expect(nativeTick(initial,checked,latestRelease,versions).nativeReader?.pending).toEqual(initial.nativeReader?.pending);
  }
  const current=nativeTick(initial,checked,latestRelease,[latestRelease]);
  expect(current).toMatchObject({since:t-600000,samples:3,nativeReader:{status:"current"}});
  expect(current.nativeReader?.pending).toBeUndefined();
});
it("never clears a pending native update on invalid or unavailable evidence, and keeps calendar expiry immediate",()=>{
  const initial=nativeTick(previousV6(),t,firstRelease,[oldRelease]);
  for(const versions of [[null],["--help",latestRelease],[]]) {
    const report=nativeTick(initial,t+600000,latestRelease,versions);
    expect(report).toMatchObject({since:null,interruptions:["Native reader version unavailable"],
      nativeReader:{status:"unavailable",pending:{target:firstRelease,since:t}}});
  }
  const expired=nativeTick(initial,t+600000,firstRelease,[],0);
  expect(expired).toMatchObject({since:null,interruptions:["Calendar reader overdue"]});
  expect(nativeTick(expired,t+1200000,firstRelease,[oldRelease]).nativeReader?.pending).toEqual(initial.nativeReader?.pending);
});
it("interrupts unattended acceptance while never-repaired venues remain unverified or only classified",()=>{
  const a=measure({...tick(),outdoor:0,classifiedOutdoor:2,unverifiedOutdoor:25},null);
  expect(measure({...tick(t+600000),outdoor:0,classifiedOutdoor:2,unverifiedOutdoor:25},a)).toMatchObject({since:null,samples:0});
  expect(countRecoveries([{kind:"outdoor",proof:null,healthy:false}],t).regressions).toBe(0);
  expect(countRecoveries([{kind:"outdoor",proof:null,firstRepair:t-1000,healthy:true}],t).regressions).toBe(1);
});
it("restarts a healthy report after an unproved source interval without losing verified counts",()=>{
  const at=(checked:number,sourceCoverageSince?:number)=>({...tick(checked),sourceCoverageSince,outdoor:26,
    venueCoverage:{...roster,outdoor:roster.outdoor.slice(1),calendarReads:[]},
    watchedLimits:["outdoor-source-observation-v1-"+roster.outdoor[0]+"-"+(checked-60000)]});
  const first=sampleSchema.parse(measure(at(t,t),null));
  const second=t+600000;
  expect(measure(at(second,t),first)).toMatchObject({since:t,samples:2});
  for(const from of [undefined,second,t-1,t+1]) {
    const restart=sampleSchema.parse(measure(at(second,from),first));
    expect(restart).toMatchObject({outdoor:26,simulators:8,interruptions:[],since:second,samples:1,
      restartReason:"Outdoor source coverage unconfirmed between reports"});
  }
  expect(measure(at(second,t),{...first,sourceCoverageSince:undefined}).since).toBe(second);
  const renewed=measure(at(second,second),first);
  expect(measure(at(second+600000,second),renewed)).toMatchObject({since:second,samples:2});
});
it("requires exact roster membership and accepts each watched limit once without counting it as a repair",()=>{
  const watch=(id:string,at=t-60000)=>"outdoor-source-observation-v1-"+id+"-"+at;
  const entries=[
    ...roster.outdoor.map(id=>({id,kind:"outdoor" as const,proof:null,healthy:false})),
    ...roster.simulators.map(id=>({id,kind:"simulator" as const,proof:t-1000,healthy:true})),
  ];
  const watchedLimits=roster.outdoor.map(id=>watch(id));
  const input={...tick(),...countRecoveries(entries,t),watchedLimits,sourceCoverageSince:t,
    ...accountForVenues(roster,entries,[],t,watchedLimits)};
  const venue={id:roster.simulators[0],kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",monitoringMode:"AUTOMATIC",
    publicCalendar:null,supportedDurationsMinutes:[60],monitoringRevision:5} as unknown as CourseOffering & {publicCalendar:null};
  const rechecking=entries.map(e=>e.id===venue.id?{...e,pendingValidation:true}:e);
  const nomination=accountForVenues(roster,rechecking,[],t,watchedLimits,[venue]);
  const waiting=sampleSchema.parse(measure({...input,...nomination,...countRecoveries(rechecking,t)},null));
  expect(waiting.pendingSimulatorChecks).toEqual([{offeringId:venue.id,revision:5,calendar:false,
    source:getSimulatorOfferingSourceFingerprint(venue)}]);
  expect(waiting).toMatchObject({since:null,simulators:7,today:7,week:7});
  expect(waiting.venueCoverage?.simulators).not.toContain(venue.id);
  const neverVerified=rechecking.map(e=>e.id===venue.id?{...e,proof:null}:e);
  expect(accountForVenues(roster,neverVerified,[],t,watchedLimits,[venue]).pendingSimulatorChecks).toBeUndefined();
  const prior=sampleSchema.parse(measure(input,null));
  expect(prior).toMatchObject({since:t,outdoor:0,simulators:8,today:8,week:8,interruptions:[]});
  expect(measure({...input,checked:t+600000,dispatch:t+590000,chrome:t+590000,calendars:t+590000},prior))
    .toMatchObject({since:t,samples:2});
  for(const rows of [entries.slice(1),[entries[1],...entries.slice(1)],
    [{...entries[0],id:"c"+"9".repeat(24)},...entries.slice(1)]])
    expect(accountForVenues(roster,rows,[],t,watchedLimits).complete).toBe(false);
  expect(accountForVenues(roster,entries,[],t,[watch("c"+"9".repeat(24))]).complete).toBe(false);
  for(const watched of [watchedLimits.slice(1),[watch(ids[1],t-1000),...watchedLimits.slice(1)],
    [watch(ids[27]),...watchedLimits.slice(1)],[watch(ids[0],t+1),...watchedLimits.slice(1)]])
    expect(measure({...input,watchedLimits:watched},null).since).toBeNull();
  expect(measure({...input,outdoor:1,watchedLimits:watchedLimits.slice(1),
    venueCoverage:{...input.venueCoverage,outdoor:[ids[1]]}},null).since).toBeNull();
  const missing={...entries[27],proof:null,healthy:true};
  const partial=[...entries.slice(0,27),missing,...entries.slice(28)];
  const lag={...input,...countRecoveries(partial,t),...accountForVenues(roster,partial,[],t,watchedLimits),
    revalidatedRentals:7};
  const pending=measure(lag,null);
  expect(pending).toMatchObject({since:null,samples:0,simulators:7,regressions:0,unconfirmedRentals:0});
  expect(canEnrollReviewedCalendars(pending)).toBe(true);
  expect(canEnrollReviewedCalendars(measure({...lag,overdueWorkers:1},null))).toBe(false);
  const delayed={...lag,overdueWorkers:1};
  const observed={overdue:1,intervention:false,independentOutdoorDelayAt:t};
  const report=measure(delayed,null);
  expect(canEnrollReviewedCalendars(report,observed)).toBe(true);
  expect(report).toMatchObject({since:null,samples:0,simulators:7,overdueWorkers:1});
  expect(report.interruptions).toContain("1 overdue assignment");
  for(const change of [{overdue:2},{intervention:true},{independentOutdoorDelayAt:t-1},{independentOutdoorDelayAt:undefined}])
    expect(canEnrollReviewedCalendars(report,{...observed,...change})).toBe(false);
  for(const change of [{paused:true},{intervention:true},{workerEvidenceAvailable:false},{ownerGap:true},
    {healthy:false},{unhealthyGap:true},{chrome:t-300001},{freeGB:50}])
    expect(canEnrollReviewedCalendars(measure({...delayed,...change},null),observed)).toBe(false);
  expect(measure({...input,venueCoverage:{...input.venueCoverage,simulators:[ids[28],...ids.slice(28)]}},null).since).toBeNull();
});
it("keeps older v6 observations readable without inheriting unsupported venue coverage",()=>{
  const legacy=sampleSchema.parse({...measure(tick(),null),venueCoverage:undefined});
  expect(measure(tick(t+600000),legacy)).toMatchObject({since:t+600000,samples:1,
    priorObservation:{evidenceVersion:6,since:t,checked:t,samples:1}});
  expect(measure({...tick(),venueCoverage:undefined},null).since).toBeNull();
});
it("adopts optional calendar cursors without resetting a legitimate short v6 streak",()=>{
  const previous=measure(tick(),null);
  expect(sampleSchema.safeParse(previous).success).toBe(true);
  const next=measure({...tick(t+600000),calendarGapCheckedAt:t+600000,calendarGapSeenIds:["old-gap"]},previous);
  expect(sampleSchema.parse(next)).toMatchObject({evidenceVersion:6,since:t,samples:2,calendarGapSeenIds:["old-gap"]});
});
it("retains v5 as prior observation because old closed owner deadlines cannot be reconstructed",()=>{
  const old={...measure(tick(),null),evidenceVersion:5 as const};
  const complete=measure(tick(t+600000),old);
  expect(complete).toMatchObject({evidenceVersion:6,since:t+600000,samples:1,
    priorObservation:{evidenceVersion:5,since:t,checked:t,samples:1}});
  const unknown=measure({...tick(t+600000),rentalIntervalCovered:false},old);
  expect(unknown).toMatchObject({evidenceVersion:6,since:null,samples:0,
    interruptions:["Simulator coverage gap or unknown interval"],priorObservation:{evidenceVersion:5,since:t}});
  expect(measure({...tick(t+600000),rentalCoverageSince:t+1},old)).toMatchObject({since:t+600000,samples:1});
  expect(measure({...tick(t+600000),rentalIntervalCovered:undefined},old).since).toBeNull();
  expect(measure({...tick(t+600000),ownerGap:true},measure(tick(),null)).since).toBeNull();
  expect(measure({...tick(t+600000),ownerGapCheckedAt:undefined},measure(tick(),null)).since).toBeNull();
});
it("counts restoration dates rather than today's re-verification and retains historical regressions",()=>{
  expect(countRecoveries([
    {kind:"outdoor",proof:t,firstRepair:t-8*86400000,healthy:true},
    {kind:"simulator",proof:null,firstRepair:t-1000,healthy:false},
    {kind:"simulator",proof:null,firstRepair:t+1,healthy:false},
  ],t)).toMatchObject({outdoor:1,today:0,week:0,regressions:1});
});
it("reports fresh failed reads separately without proving coverage or advancing a pending update",()=>{
  const prior=nativeTick(previousV6(),t-60000,firstRelease,[oldRelease]);
  const failure=(key:"berlin"|"concord")=>{
    const offering={id:key,kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",monitoringMode:"AUTOMATIC",
      monitoringState:"DEGRADED_RETRYING",automationEligibility:"ALLOWED",verifiedAt:new Date(t-86400000),
      lastFailureAt:new Date(t-50000),providerFamilyKey:"PUBLIC_BROWSER_SIMULATOR",providerMetadata:{calendar:key},
      bookingUrl:calendars[key].booking,evidenceUrl:calendars[key].booking,supportedDurationsMinutes:[60],
      course:{timeZone:venueClock}} as unknown as CourseOffering & {course:{timeZone:string}};
    const calendar={offeringId:key,observedAt:new Date(t-60000),readerVersion:firstRelease,failure:"CALENDAR",
      sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering),days:null,nextCheckAt:new Date(t+150000)} as SimulatorCalendar;
    return {offering,calendar};
  };
  const berlin=failure("berlin"), concord=failure("concord");
  const status=progressCalendarStatus([concord,berlin],t);
  expect(status).toMatchObject({healthy:false,calendars:0});
  const nativeReader=nativeReaderProgress({expected:firstRelease,versions:[],checked:t,previous:prior.nativeReader},()=>true);
  const report=sampleSchema.parse(measure({...tick(),calendars:status.calendars,calendarActivity:status.calendarActivity,nativeReader},prior));
  expect(report).toMatchObject({since:null,samples:0,interruptions:["Calendar coverage incomplete"],
    nativeReader:{status:"unavailable",observed:[],pending:prior.nativeReader?.pending}});
  expect(calendarActivitySummary(report,t)).toEqual({recent:true,failed:["Berlin","Concord"],nextRetry:t+150000});
  expect(calendarActivitySummary(report,t+300000)).toMatchObject({recent:false,nextRetry:null});
  expect(calendarActivitySummary(report,t+maxSampleGap+1)).toBeNull();
  expect(calendarActivitySummary(report,t-1)).toBeNull();
  expect(calendarActivitySummary(sampleSchema.parse(prior),t)).toBeNull();
  for (const patch of [{failure:"unknown"},{readerVersion:"unverified"},{offeringId:"different"},
      {observedAt:new Date(t+1)},{observedAt:new Date(t-300001)},{sourceFingerprint:"stale"},{days:[]}]) {
    const status=progressCalendarStatus([{...berlin,calendar:{...berlin.calendar,...patch}}],t);
    expect(status.calendarActivity).toEqual([]);
  }
  expect(measure({...tick(),calendars:0,calendarActivity:[]},null).interruptions)
    .toContain("No recent calendar activity confirmed");
});
it("reports an outage and one good read separately from a verified return without changing repair totals",()=>{
  const second=new Date(t-100000), previous=new Date(t-185000), lastFailureAt=new Date(t-398000);
  const offering={id:ids[0],monitoringRevision:7,kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",
    monitoringMode:"AUTOMATIC",monitoringState:"HEALTHY",automationEligibility:"ALLOWED",verifiedAt:new Date(t-86400000),
    monitoringVerifiedAt:second,lastFailureAt,providerFamilyKey:"PUBLIC_BROWSER_SIMULATOR",providerMetadata:{calendar:"concord"},
    bookingUrl:calendars.concord.booking,evidenceUrl:calendars.concord.booking,supportedDurationsMinutes:[60],
    activeAccessRecipeId:null,observationToken:null,course:{timeZone:venueClock}} as unknown as CourseOffering & {course:{timeZone:string}};
  const source=getSimulatorOfferingSourceFingerprint(offering), version="a".repeat(40);
  const calendar={offeringId:offering.id,observedAt:second,readerVersion:version,failure:null,
    sourceFingerprint:source,days:[{date:"2026-12-24",starts:[]}]} as unknown as SimulatorCalendar;
  const first={offering:{...offering,monitoringState:"VERIFYING" as const,monitoringVerifiedAt:new Date(t-490000)},
    calendar:{...calendar,observedAt:previous,nextCheckAt:new Date(t+30000)}};
  const pending=progressCalendarStatus([first],t);
  expect(pending).toMatchObject({healthy:false,calendars:0,calendarActivity:[{key:"concord",awaitingConfirmation:true}]});
  const sample=sampleSchema.parse(measure({...tick(),calendars:0,calendarActivity:pending.calendarActivity},null));
  expect(calendarActivitySummary(sample,t)).toMatchObject({confirming:["Concord"],failed:[],nextRetry:null});
  expect(sample.since).toBeNull();
  expect(progressCalendarStatus([{...first,calendar:{...first.calendar,days:[]}}],t).calendarActivity).toEqual([]);
  expect(progressCalendarStatus([{...first,offering:{...first.offering,monitoringVerifiedAt:null}}],t).calendarActivity).toEqual([]);
  const audit={key:"concord",offeringId:offering.id,revision:7,source,date:"2026-12-24",version,
    previous:previous.toISOString(),current:second.toISOString(),lastFailureAt:lastFailureAt.toISOString(),
    failureRunId:"outage",failure:"PAGE",failureObservedAt:new Date(t-417000).toISOString()};
  const run={promptVersion:calendarRestorationVersion,outcome:calendarRestorationOutcome,status:"COMPLETED",
    runtimeVersion:"b".repeat(40),startedAt:second,completedAt:new Date(t-90000),audit};
  const rows=[{offering,calendar}];
  const calendarReturn=verifiedCalendarReturn(rows,run,t);
  expect(calendarReturn).toMatchObject({key:"concord",accepted:t-90000});
  const reported=sampleSchema.parse(measure({...tick(),calendarReturn,unhealthyGap:true},null));
  expect(reported).toMatchObject({today:0,week:0,since:null,interruptions:["Monitoring interruption since last report"]});
  expect(calendarReturnSummary(reported,t)).toEqual({name:"Concord",at:t-90000});
  expect(calendarReturnSummary(reported,t+maxSampleGap+1)).toBeNull();
  expect(calendarReturnSummary({...reported,calendarActivity:pending.calendarActivity},t)).toBeNull();
  const other={...offering,id:ids[1],providerMetadata:{calendar:"berlin"},
    bookingUrl:calendars.berlin.booking,evidenceUrl:calendars.berlin.booking};
  const otherSource=getSimulatorOfferingSourceFingerprint(other);
  const both=[...rows,{offering:other,calendar:{...calendar,offeringId:other.id,sourceFingerprint:otherSource}}];
  const berlin={...run,completedAt:new Date(t-80000),
    audit:{...audit,offeringId:other.id,key:"berlin",source:otherSource}};
  const recoveries=verifiedCalendarReturns(both,[run,berlin],t);
  expect(recoveries.map(r=>r.key)).toEqual(["berlin","concord"]);
  const fresh=sampleSchema.parse(measure({...tick(),calendarReturns:recoveries,unhealthyGap:true},null));
  expect(fresh).toMatchObject({today:0,week:0,since:null,interruptions:["Monitoring interruption since last report"]});
  expect(calendarReturnSummaries(fresh,t)).toEqual([{name:"Berlin",at:t-80000},{name:"Concord",at:t-90000}]);
  expect(calendarReturnSummaries({...fresh,calendarActivity:pending.calendarActivity},t)).toEqual([{name:"Berlin",at:t-80000}]);
  expect(calendarReturnSummaries(fresh,t+maxSampleGap+1)).toEqual([]);
  expect(calendarReturnSummaries(sampleSchema.parse({...fresh,calendarReturns:[...recoveries,recoveries[0]]}),t)).toEqual([]);
  expect(calendarReturnSummaries({...fresh,calendarReturns:[],calendarReturn},t)).toEqual([]);
  expect(calendarReturnSummaries(reported,t)).toEqual([{name:"Concord",at:t-90000}]);
  const blocked={...run,startedAt:new Date(t-88000),audit:{...audit,revision:99}};
  expect(verifiedCalendarReturns(both,[run,berlin,blocked],t).map(r=>r.key)).toEqual(["berlin"]);
  expect(verifiedCalendarReturns(both,[run,berlin,{...blocked,audit:{key:"concord"}}],t)
    .map(r=>r.key)).toEqual(["berlin"]);
  expect(verifiedCalendarReturns(both,[run,berlin,{...blocked,audit:{key:"mullys"}}],t)).toEqual(recoveries);
  expect(verifiedCalendarReturns(both,[run,berlin,run],t).map(r=>r.key)).toEqual(["berlin"]);
  expect(verifiedCalendarReturns(both,[run,berlin,{...blocked,startedAt:new Date(t-188000)}],t)).toEqual(recoveries);
  expect(verifiedCalendarReturns(both,Array.from({length:65},()=>run),t)).toEqual([]);
  for(const patch of [{offeringId:"wrong"},{source:"f".repeat(64)},{revision:8},{key:"berlin"},{version:"c".repeat(40)},
    {current:audit.previous},{previous:audit.lastFailureAt},{failureRunId:""},{failure:"OTHER"}])
    expect(verifiedCalendarReturn(rows,{...run,audit:{...audit,...patch}},t)).toBeUndefined();
  for(const patch of [{status:"RUNNING"},{completedAt:new Date(t+1)},{startedAt:previous},{runtimeVersion:"local"},
    {completedAt:previous},{outcome:"public_calendar_verified"}])
    expect(verifiedCalendarReturn(rows,{...run,...patch},t)).toBeUndefined();
  expect(verifiedCalendarReturn([first],run,t)).toBeUndefined();
  expect(verifiedCalendarReturn([...rows,...rows],run,t)).toBeUndefined();
  expect(verifiedCalendarReturn([{offering:{...offering,lastFailureAt:new Date(t-110000)},calendar}],run,t)).toBeUndefined();
  expect(verifiedCalendarReturn(rows,run,t+300000)).toBeUndefined();
});
it("requires each calendar's current source, clock, read result and consumer verification binding",()=>{
  const at=new Date(t-100000);
  const row={id:roster.simulators[0],monitoringRevision:3,kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",monitoringMode:"AUTOMATIC",
    monitoringState:"HEALTHY",automationEligibility:"ALLOWED",verifiedAt:new Date(t-86400000),
    monitoringVerifiedAt:at,providerFamilyKey:"PUBLIC_BROWSER_SIMULATOR",providerMetadata:{calendar:"berlin"},
    bookingUrl:calendars.berlin.booking,evidenceUrl:calendars.berlin.booking,supportedDurationsMinutes:[60],
    activeAccessRecipeId:null,observationToken:null} as unknown as CourseOffering;
  const state={offeringId:row.id,observedAt:at,readerVersion:"a".repeat(40),failure:null,
    sourceFingerprint:getSimulatorOfferingSourceFingerprint(row),days:[{date:"2026-12-24",starts:[]}]} as unknown as SimulatorCalendar;
  expect(healthyProgressCalendar(row,state,venueClock,t)).toBe(true);
  for(const patch of [{observedAt:new Date(t+1)},{observedAt:new Date(t-300001)},
    {failure:"PAGE"},{sourceFingerprint:"old"},{readerVersion:null},{readerVersion:"preview"},{offeringId:"wrong"},{days:[]},
    {days:[{date:"2026-12-24",starts:[{time:"10:00",resource:"1119"}]}]}])
    expect(healthyProgressCalendar(row,{...state,...patch},venueClock,t)).toBe(false);
  expect(healthyProgressCalendar({...row,monitoringVerifiedAt:new Date(t)},state,venueClock,t)).toBe(false);
  expect(healthyProgressCalendar({...row,lastFailureAt:at},state,venueClock,t)).toBe(false);
  const offering={...row,course:{timeZone:venueClock}};
  const good={offering,calendar:state};
  expect(progressCalendarStatus([good],t)).toMatchObject({healthy:true,calendars:+at});
  expect(progressCalendarStatus([good,{offering,calendar:{...state,failure:"PAGE"}}],t))
    .toMatchObject({healthy:false,calendars:0});
  expect(progressCalendarStatus([good,{offering,calendar:null}],t)).toMatchObject({healthy:false,calendars:0});
  const recovered={offering:{...offering,lastFailureAt:new Date(t-200000)},calendar:state};
  expect(progressCalendarStatus([good,recovered],t,t-600000)).toMatchObject({healthy:true,unhealthyGap:true});
  // This calendar need not be in the original simulator repair roster. A
  // successful optional calendar cannot erase a failure since the last tick.
  const optional={offering:{...recovered.offering,id:"optional-not-in-roster"},
    calendar:{...state,offeringId:"optional-not-in-roster"}};
  const current=progressCalendarStatus([good,optional],t,t-600000);
  expect(measure({...tick(t),calendars:current.calendars,unhealthyGap:current.unhealthyGap},measure(tick(t-600000),null)))
    .toMatchObject({since:null,interruptions:["Monitoring interruption since last report"]});
});
it("rejects missing or duplicate IDs in the frozen list",()=>{
  const list={since:new Date(t).toISOString(),outdoor:ids.slice(0,27),simulators:ids.slice(27)};
  expect(rosterSchema.safeParse(list).success).toBe(true);
  expect(rosterSchema.safeParse({...list,simulators:ids.slice(0,8)}).success).toBe(false);
  expect(rosterSchema.safeParse({...list,outdoor:ids.slice(0,26)}).success).toBe(false);
});
it("pairs independent Berlin observations across reports or uses a current matching recovery, never the same snapshot twice",()=>{
  const row={id:roster.simulators[0],monitoringRevision:3,kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",
    monitoringMode:"AUTOMATIC",monitoringState:"HEALTHY",automationEligibility:"ALLOWED",verifiedAt:new Date(t-86400000),
    monitoringVerifiedAt:new Date(t-60000),providerFamilyKey:"PUBLIC_BROWSER_SIMULATOR",providerMetadata:{calendar:"berlin"},
    bookingUrl:calendars.berlin.booking,evidenceUrl:calendars.berlin.booking,supportedDurationsMinutes:[60]} as unknown as CourseOffering;
  const source=getSimulatorOfferingSourceFingerprint(row);
  const state={offeringId:row.id,observedAt:row.monitoringVerifiedAt,readerVersion:firstRelease,failure:null,
    sourceFingerprint:source,days:[{date:"2026-12-24",starts:[]}]} as unknown as SimulatorCalendar;
  const single=originalCalendarEvidence(row,state,venueClock,t,null,[])!;
  expect(single.paired).toBe(false);
  const prior=sampleSchema.parse(measure({...tick(),simulators:7,revalidatedRentals:7,venueCoverage:{
    outdoor:roster.outdoor,simulators:roster.simulators.slice(1),calendarReads:[single.read]}},null));
  expect(prior.since).toBeNull();
  expect(originalCalendarEvidence(row,state,venueClock,t+60000,prior,[])?.paired).toBe(false);
  const at=new Date(t+540000);
  const next={...row,monitoringVerifiedAt:at};
  const snapshot={...state,observedAt:at};
  const changed=originalCalendarEvidence(next,{...snapshot,readerVersion:nextRelease},venueClock,t+600000,prior,[])!;
  expect(changed.paired).toBe(false);
  expect(changed.transition).toMatchObject({previous:single.read,live:{readerVersion:nextRelease}});
  const verified=originalCalendarEvidence(next,snapshot,venueClock,t+600000,prior,[])!;
  expect(verified.paired).toBe(true);
  const current=measure({...tick(t+600000),revalidatedRentals:7,venueCoverage:{...roster,calendarReads:[verified.read]}},prior);
  expect(current).toMatchObject({samples:1,since:t+600000});
  for(const patch of [{revision:2},{source:"a".repeat(64)},{dates:["2026-12-23"]},{offeringId:ids[28]},
    {observedAt:t-300001},{observedAt:t+1}]) {
    const other={...prior,venueCoverage:{...prior.venueCoverage!,calendarReads:[{...single.read,...patch}]}};
    expect(originalCalendarEvidence(next,snapshot,venueClock,t+600000,other,[])?.paired).toBe(false);
  }
  expect(originalCalendarEvidence({...next,lastFailureAt:new Date(t)},snapshot,venueClock,t+600000,prior,[])?.paired).toBe(false);
  const pair={first:t-240000,second:t-60000,date:"2026-12-24",readerVersion:firstRelease};
  const receipt={offeringId:row.id,source,revision:3,at:t-50000,calendarPair:pair};
  expect(originalCalendarEvidence(next,{...snapshot,readerVersion:nextRelease},venueClock,t+600000,prior,[receipt])?.paired).toBe(false);
  expect(originalCalendarEvidence(row,state,venueClock,t,null,[receipt])?.paired).toBe(true);
  for(const patch of [{revision:2},{source:"f".repeat(64)},{offeringId:ids[28]},{calendarPair:{...pair,readerVersion:nextRelease}},
    {calendarPair:{...pair,first:pair.second}},{calendarPair:{...pair,date:"2026-12-25"}},
    {calendarPair:{...pair,first:t-2500000,second:t-2400000}}])
    expect(originalCalendarEvidence(row,state,venueClock,t,null,[{...receipt,...patch}])?.paired).toBe(false);
  expect(originalCalendarEvidence({...row,lastFailureAt:new Date(t-200000)},state,venueClock,t,null,[receipt])?.paired).toBe(false);
});
it("excludes assignments, stale repairs, regressions and future receipts from today's fixes",()=>{
  expect(countRecoveries([
    {kind:"outdoor",proof:null,healthy:true},{kind:"simulator",proof:t,healthy:false},
    {kind:"simulator",proof:t-3000,healthy:true},{kind:"outdoor",proof:t-86400000,healthy:true},
    {kind:"outdoor",proof:t+1000,healthy:true},{kind:"outdoor",proof:t-8*86400000,healthy:true},
  ],t)).toEqual({outdoor:2,simulators:1,today:1,week:2,regressions:1});
});
