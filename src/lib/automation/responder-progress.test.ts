import { expect, it } from "vitest";
import { countRecoveries, maxSampleGap, measure, rosterSchema, sampleWindow } from "./responder-progress";

const t=Date.parse("2026-12-24T03:00:00Z");
it("keeps successive scheduled runs distinct when the first one is slightly late",()=>{
  expect(sampleWindow(t+100000)).toBe(sampleWindow(t-27000));
  expect(sampleWindow(t+100000)).not.toBe(sampleWindow(t+575000));
});
function tick(checked=t) {
  return {cohort:"original",checked,dispatch:checked-30000,chrome:checked-45000,calendars:checked-120000,
    freeGB:160,worktrees:12,removed:7,complete:true,paused:false,intervention:false,
    reviewedOutdoor:0,reviewedSimulators:0,regressions:0,outdoor:0,simulators:0,today:0,week:0};
}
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
  {freeGB:119},{worktrees:56},{paused:true},{intervention:true}])("breaks the streak on %j",patch=>{
  const bad=measure({...tick(t+600000),...patch},measure(tick(),null));
  expect(bad.since).toBeNull();
  expect(measure(tick(t+1200000),bad).samples).toBe(1);
});
it("rejects missing or duplicate IDs in the frozen list",()=>{
  const ids=Array.from({length:35},(_,i)=>"c"+String(i).padStart(24,"0"));
  const list={since:new Date(t).toISOString(),outdoor:ids.slice(0,27),simulators:ids.slice(27)};
  expect(rosterSchema.safeParse(list).success).toBe(true);
  expect(rosterSchema.safeParse({...list,simulators:ids.slice(0,8)}).success).toBe(false);
  expect(rosterSchema.safeParse({...list,outdoor:ids.slice(0,26)}).success).toBe(false);
});
it("excludes assignments, stale repairs, regressions and future receipts from today's fixes",()=>{
  expect(countRecoveries([
    {kind:"outdoor",proof:null,healthy:true},{kind:"simulator",proof:t,healthy:false},
    {kind:"simulator",proof:t-3000,healthy:true},{kind:"outdoor",proof:t-86400000,healthy:true},
    {kind:"outdoor",proof:t+1000,healthy:true},{kind:"outdoor",proof:t-8*86400000,healthy:true},
  ],t)).toEqual({outdoor:2,simulators:1,today:1,week:2,regressions:1});
});
