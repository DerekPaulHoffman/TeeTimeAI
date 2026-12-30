import { expect, it, vi } from "vitest";
import { overrunObservationAllowed, sampleWindow } from "./responder-progress";
import { deferredSourceSchedule, observedSourceLimits, sourceObservation, sourceWatchSnapshot,
  waitForOutdoorSchedule } from "./outdoor-source-evidence";
import type { WatchPlan } from "./outdoor-watch";

const start=Date.parse("2026-12-30T07:19:34.000Z"), minute=60000;
const sha="7".repeat(40);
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
  const tick={start,first};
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
  expect(await deferredSourceSchedule(db,now,sha,{start,first:start-1})).toBeNull();
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toBeNull();
  const plan=await run();
  expect(plan?.audit.rows).toEqual([watch]);
  expect((await run())?.id).toBe(plan!.id);
  plans.unshift(plan!);
  expect(await run()).toBeNull();
  expect(await observedSourceLimits(db,[course],new Date(clock()))).toEqual([proof.id]);
  expect(await observedSourceLimits(db,[course],new Date(+now+16*minute))).toBeNull();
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
  const last={startedAt:new Date(first),runtimeVersion:sha};
  const prior={checked:first};
  expect(overrunObservationAllowed(start,now,sha,last,prior)).toBe(true);
  expect(sampleWindow(now)).toBe(sampleWindow(first)+1);
  for(const at of [start+599999,start+660000,NaN])
    expect(overrunObservationAllowed(start,at,sha,last,prior)).toBe(false);
  for(const at of [start-1,start+6*minute,now])
    expect(overrunObservationAllowed(start,now,sha,{...last,startedAt:new Date(at)},{checked:at})).toBe(false);
  expect(overrunObservationAllowed(start,now,"6".repeat(40),last,prior)).toBe(false);
  expect(overrunObservationAllowed(start,now,sha,last,null)).toBe(false);
  expect(overrunObservationAllowed(start,now,sha,null,prior)).toBe(false);
  expect(overrunObservationAllowed(start,now,sha,last,{checked:first-1})).toBe(false);
});
