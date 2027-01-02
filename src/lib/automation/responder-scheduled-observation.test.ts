import { expect, it, vi } from "vitest";
import { maxSampleGap, overrunObservationAllowed, progressVersion, releaseObservationWindow, sampleWindow, scheduledObservationWindow } from "./responder-progress";
import { deferredSourceSchedule, observedSourceInterval, observedSourceLimits, sourceObservation, sourceWatchSnapshot,
  waitForOutdoorSchedule } from "./outdoor-source-evidence";
import type { WatchPlan } from "./outdoor-watch";

const start=Date.parse("2026-12-30T07:19:34.000Z"), minute=60000;
const sha="7".repeat(40),cohort="b".repeat(64);
function firstReport(tick:number,checked:number) {
  const slot=scheduledObservationWindow(tick,checked)??sampleWindow(checked);
  return {id:"responder-progress-"+cohort.slice(0,12)+"-"+slot,promptVersion:progressVersion,
    status:"COMPLETED",startedAt:new Date(checked),completedAt:new Date(checked+2000),runtimeVersion:sha,
    notes:null,outcome:"observed",audit:{cohort,checked,since:checked,samples:1,evidenceVersion:6,
      dispatch:checked,chrome:checked,calendars:checked,worktrees:2,freeGB:200,removed:0,interruptions:[],
      outdoor:26,simulators:8,today:0,week:0,reviewedOutdoor:27,reviewedSimulators:8,regressions:0,watchedLimits:[proof.id]}};
}
it("keeps a slow regular sample in its own slot and requires that saved key to observe an overrun",()=>{
  const tick=Date.parse("2026-12-31T07:50:00Z"),checked=tick+304000,now=tick+602000;
  const slot=scheduledObservationWindow(tick,checked);
  expect(slot).toBe(sampleWindow(now)-1);
  const last=firstReport(tick,checked);
  expect(overrunObservationAllowed(tick,now,sha,last,cohort)).toBe(true);
  expect(overrunObservationAllowed(tick,now,sha,{...last,id:last.id+"1"},cohort)).toBe(false);
  expect(overrunObservationAllowed(tick,now,sha,last,cohort.slice(0,-1)+"c")).toBe(false);
});
it("saves the late release observation without consuming the next launch or backdating the check",()=>{
  const last={startedAt:new Date("2026-12-31T07:41:21Z")};
  const tick=Date.parse("2026-12-31T07:49:34Z");
  const settled=Date.parse("2026-12-31T07:56:43Z");
  const next=Date.parse("2026-12-31T07:59:38Z");
  expect(sampleWindow(settled)).toBe(sampleWindow(next));
  expect(releaseObservationWindow(tick,settled,last)).toBe(sampleWindow(next)-1);
  expect(releaseObservationWindow(tick,settled,{startedAt:new Date(settled)})).toBeNull();
  expect(settled-Number(last.startedAt)).toBeLessThan(maxSampleGap);
  expect(next-Number(last.startedAt)).toBeGreaterThan(maxSampleGap);
});
it("refuses early, overlapping, malformed or expired deployment observations",()=>{
  expect(releaseObservationWindow(start,start+300000,null)).toBe(sampleWindow(start));
  for(const at of [start-1,start+299999,start+555000,start+600000,NaN])
    expect(releaseObservationWindow(start,at,null)).toBeNull();
  for(const at of [NaN,0,start+120000,start-60000])
    expect(releaseObservationWindow(at,at+330000,null)).toBeNull();
  for(const at of [start,start+1,NaN])
    expect(releaseObservationWindow(start,start+400000,{startedAt:new Date(at)})).toBeNull();
});
const checked=start-minute, next=checked+12*60*minute;
const venue={id:"course",name:"Public Golf Course",incidentId:"case",cycle:2,revision:3,updatedAt:new Date(checked-500)};
const course={id:venue.id,updatedAt:venue.updatedAt,isPublic:true,monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED"},
  preferences:[],supportIncident:{id:venue.incidentId,cycle:2,revision:3,status:"NEEDS_HUMAN",activeRealSearchCount:0,
    decisionAt:null,resolution:null,resolvedAt:null,activeBatchId:null,nextAttemptAt:null,
    humanReviewReason:"SOURCE_UNVERIFIED",failureClass:"MISSING_SOURCE"}};
const watch:WatchPlan={courseId:venue.id,incidentId:venue.incidentId,cycle:2,revision:3,checked,next,reason:"PHONE"};
const proof=sourceObservation(venue,{kind:"official",reason:"PHONE",url:"https://example.org/"},checked,next,sha)!;
const schedule=(at:number,entry=watch)=>sourceWatchSnapshot({verified:new Map([[venue.id,entry]])},new Date(at),false,sha)!;
function setup() {
  let now=start+20*minute;
  const plans=[schedule(start)];
  const findFirst=vi.fn(async({where}:{where:{startedAt:{lte:Date}}})=>
    plans.find(p=>p.startedAt<=where.startedAt.lte)??null);
  const findMany=vi.fn(async({where}:{where:{status:string}})=>where.status==="RUNNING"?[]:[proof]);
  const courses=vi.fn().mockResolvedValue([course]);
  const db={course:{findMany:courses},automationRun:{findFirst,findMany}} as unknown as Parameters<typeof deferredSourceSchedule>[0];
  return {db,findFirst,findMany,courses,plans,clock:()=>now,sleep:vi.fn(async(ms:number)=>{now+=ms;})};
}

it("waits for a new plan after a missed tick and never uses future evidence in the old sample",async()=>{
  const {db,plans,clock,sleep}=setup();
  const oldCutoff=new Date(clock());
  plans.unshift(schedule(clock()+810));
  expect(await observedSourceLimits(db,[course],oldCutoff)).toBeNull();
  await waitForOutdoorSchedule(db,clock,sleep);
  expect(sleep).toHaveBeenCalledTimes(1);
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toEqual([proof.id]);
  expect(await observedSourceLimits(db,[course],oldCutoff)).toBeNull();
  await waitForOutdoorSchedule(db,clock,sleep);
  expect(sleep).toHaveBeenCalledTimes(1);
});
it("bounds the wait and still reports missing or malformed evidence",async()=>{
  const {db,plans,clock,sleep}=setup();
  plans.unshift(schedule(clock(),{...watch,checked:clock()+1}));
  const t=clock();
  await waitForOutdoorSchedule(db,clock,sleep);
  expect(clock()-t).toBe(6000);
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toBeNull();
});
it("allows a replacement at the edge of schedule expiry without applying it to the earlier report",async()=>{
  const {db,plans,clock,sleep}=setup();
  const old=new Date(clock());
  plans.unshift(schedule(+old+2000),schedule(+old-16*minute+1000));
  await waitForOutdoorSchedule(db,clock,sleep);
  expect(clock()-+old).toBe(3000);
  expect(await observedSourceLimits(db,[course],new Date(+old+1500))).toBeNull();
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toEqual([proof.id]);
});
it("counts slow database polls against the six second wait and never refreshes an expired plan",async()=>{
  const {db,plans,clock,sleep,findFirst}=setup();
  const start=clock();
  plans.unshift(schedule(start-16*minute+1000));
  findFirst.mockImplementationOnce(async()=>{
    await sleep(4800);
    return plans[0];
  });
  await waitForOutdoorSchedule(db,clock,sleep);
  expect(clock()-start).toBe(6000);
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toBeNull();
});
it("revalidates unaffected venues once at ten minutes and retains the original evidence and deadline",async()=>{
  const {db,plans,clock}=setup();
  const deferred=await deferredSourceSchedule(db,new Date(start+10*minute),sha);
  expect(deferred?.audit.rows).toEqual([watch]);
  expect(deferred?.id).not.toBe(schedule(start+10*minute).id);
  plans.unshift(deferred!);
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toEqual([proof.id]);
  expect(await deferredSourceSchedule(db,new Date(clock()),sha)).toBeNull();
  expect(await observedSourceLimits(db,[course],new Date(start+26*minute))).toBeNull();
});
it("bridges a skipped start once using only this long verification's original schedule",async()=>{
  const {db,plans,clock}=setup();
  const first=start+4*minute, now=new Date(start+10*minute+2000);
  const tick={start,report:firstReport(start,first),cohort};
  const run=()=>deferredSourceSchedule(db,now,sha,tick);
  const original=plans[0];
  for(const other of [schedule(start-1),schedule(start+7*minute),
    {...original,id:"unrelated"},{...original,runtimeVersion:"8".repeat(40)},
    {...original,completedAt:new Date(start+1200)}]) {
    plans[0]=other;
    expect(await run()).toBeNull();
  }
  plans[0]=original;
  for(const at of [start+599999,start+660000])
    expect(await deferredSourceSchedule(db,new Date(at),sha,tick)).toBeNull();
  expect(await deferredSourceSchedule(db,now,sha,{...tick,report:firstReport(start,start-1)})).toBeNull();
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toBeNull();
  const plan=await run();
  expect(plan?.audit.rows).toEqual([watch]);
  expect((await run())?.id).toBe(plan!.id);
  plans.unshift(plan!);
  expect(await run()).toBeNull();
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toEqual([proof.id]);
  expect(await observedSourceLimits(db,[course],new Date(+now+16*minute))).toBeNull();
});
it("keeps a pinned report and its original plan through one skipped launch without backdating",async()=>{
  const {db,plans,courses,findMany}=setup();
  const tick=sampleWindow(start)*600000,report=firstReport(tick,tick+304000);
  const now=new Date(tick+602000),following=new Date(tick+1260000);
  const run=()=>deferredSourceSchedule(db,now,sha,{start:tick,report,cohort});
  expect(sampleWindow(report.audit.checked)).toBe(sampleWindow(+now));
  // Only the progress key is pinned. A plan from a later slot cannot qualify.
  plans[0]=schedule(tick+302000);
  expect(await run()).toBeNull();
  plans[0]=schedule(tick+290000);
  courses.mockResolvedValueOnce([{...course,supportIncident:{...course.supportIncident,revision:4}}]);
  expect(await run()).toBeNull();
  expect(await observedSourceLimits(db,[course],following)).toBeNull();
  const saved=await run();
  expect(saved?.startedAt).toEqual(now);
  expect(saved?.audit.rows).toEqual([watch]);
  plans.unshift(saved!);
  expect(await run()).toBeNull();
  expect(await observedSourceLimits(db,[course],following)).toEqual([proof.id]);
  findMany.mockResolvedValueOnce(plans as never);
  expect(await observedSourceInterval(db,[course],{checked:+now,watchedLimits:[proof.id]},[proof.id],following)).toBe(true);
  expect(await observedSourceLimits(db,[course],new Date(+now+16*minute))).toBeNull();
});
it("rejects a missing, unrelated or uncommitted first sample before deferring any watches",async()=>{
  const {db,plans,courses}=setup(),tick=sampleWindow(start)*600000;
  const first=tick+304000,now=new Date(tick+602000),last=firstReport(tick,first);
  plans[0]=schedule(tick+290000);
  for(const report of [null,{...last,id:"responder-progress-"+cohort.slice(0,12)+"-"+sampleWindow(first)},
    {...last,promptVersion:"other"},{...last,runtimeVersion:"8".repeat(40)},{...last,status:"RUNNING"},
    {...last,outcome:"interrupted"},{...last,notes:"Deployment settled late. Status only. Venue checks deferred."},
    {...last,completedAt:null},{...last,completedAt:new Date(first-1)},{...last,completedAt:new Date(+now+1)},
    {...last,startedAt:new Date(first-1)},{...last,audit:{...last.audit,evidenceVersion:5}},
    {...last,audit:{...last.audit,cohort:cohort.slice(0,-1)+"c"}},{...last,audit:{checked:first,cohort}}]) {
    expect(await deferredSourceSchedule(db,now,sha,{start:tick,report,cohort})).toBeNull();
  }
  expect(courses).not.toHaveBeenCalled();
});
it("never extends expired, missing, mismatched, active or owned work",async()=>{
  const {db,plans,courses,findMany}=setup();
  const time=new Date(start+10*minute);
  const run=()=>deferredSourceSchedule(db,time,sha);
  for(const change of [{activeRealSearchCount:1},{activeBatchId:"reserved"},{revision:4},{cycle:3},
    {decisionAt:time},{nextAttemptAt:new Date(next+1)}]) {
    courses.mockResolvedValueOnce([{...course,supportIncident:{...course.supportIncident,...change}}]);
    expect(await run()).toBeNull();
  }
  for(const change of [{preferences:[{}]},{isPublic:false},{updatedAt:time}]) {
    courses.mockResolvedValueOnce([{...course,...change}]);
    expect(await run()).toBeNull();
  }
  findMany.mockResolvedValueOnce([{audit:{target:{courseId:course.id}}} as never]);
  expect(await run()).toBeNull();
  findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  expect(await run()).toBeNull();
  findMany.mockRejectedValueOnce(Error("offline"));
  await expect(run()).rejects.toThrow("offline");
  expect(await deferredSourceSchedule(db,new Date(start+16*minute),sha)).toBeNull();
  plans.unshift(schedule(start+1,{...watch,next:+time}));
  expect(await run()).toBeNull();
});

it("admits one current observation for the next slot of a long verification",()=>{
  const first=start+4*minute, now=start+10*minute+2000;
  const last=firstReport(start,first);
  expect(overrunObservationAllowed(start,now,sha,last,cohort)).toBe(true);
  expect(sampleWindow(now)).toBe(sampleWindow(first)+1);
  for(const at of [start+599999,start+660000,NaN])
    expect(overrunObservationAllowed(start,at,sha,last,cohort)).toBe(false);
  for(const at of [start-1,start+6*minute,now])
    expect(overrunObservationAllowed(start,now,sha,firstReport(start,at),cohort)).toBe(false);
  expect(overrunObservationAllowed(start,now,"6".repeat(40),last,cohort)).toBe(false);
  expect(overrunObservationAllowed(start,now,sha,last,"")).toBe(false);
  expect(overrunObservationAllowed(start,now,sha,null,cohort)).toBe(false);
  expect(overrunObservationAllowed(start,now,sha,{...last,audit:{...last.audit,checked:first-1}},cohort)).toBe(false);
});
