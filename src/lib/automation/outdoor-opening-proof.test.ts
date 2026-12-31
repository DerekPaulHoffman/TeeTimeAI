import {expect,it} from "vitest";
import {latestOpeningPair} from "./outdoor-opening-proof";

const runtime="a".repeat(40);
const start=new Date("2026-12-21T15:20:00Z");
const day="2026-12-22";
const at=(n:number)=>new Date(+start+n*1000);
const scope={courseId:"course",searchId:"search",offeringId:"outdoor",runtime,day,createdAt:start,now:at(60)};
function probe(n:number,outcome="MATCH_FOUND") {
  const observed=at(n).toISOString();
  return {courseId:"course",teeSearchId:"search",offeringId:null as string|null,observedAt:at(n+1),
    outcome,runtimeVersion:runtime,message:null,automationRunId:"run"+n,automationRun:{runtimeVersion:runtime,status:"COMPLETED"},
    rawSummary:{providerExecution:"RUNNABLE_PROVIDER_CHECK",providerObservedAt:observed,publicAvailability:{
      date:day,confirmedAt:observed,times:outcome==="MATCH_FOUND"?[{startsAt:day+"T14:00:00.000Z"}]:[]}}};
}
it("counts only the latest two openings and never substitutes an earlier success",()=>{
  const a=probe(2),b=probe(8),empty=probe(13,"NO_MATCH");
  expect(latestOpeningPair([b,a],scope)).toEqual([a,b]);
  expect(latestOpeningPair([a,empty,b],scope)).toBeNull();
  expect(latestOpeningPair([a,empty,probe(23),b],scope)).toBeNull();
  expect(latestOpeningPair([a,b,probe(8)],scope)).toBeNull();
  expect(latestOpeningPair([empty,a,probe(19),probe(30)],scope)).toEqual([probe(19),probe(30)]);
});
it("binds a delayed opening to the checked date, release, course, search and separate provider reads",()=>{
  const a=probe(4),b=probe(10);
  for(const change of [{day:"2026-12-23"},{runtime:"b".repeat(40)},{courseId:"else"},{searchId:"other"},
    {createdAt:at(4)},{now:at(9)}])expect(latestOpeningPair([a,b],{...scope,...change})).toBeNull();
  for(const change of [{offeringId:"simulator"},{teeSearchId:"other"},{courseId:"other"},
    {automationRunId:a.automationRunId},{rawSummary:a.rawSummary},{rawSummary:null},{observedAt:at(61)},
    {runtimeVersion:"b".repeat(40)},{rawSummary:{...b.rawSummary,reservationsPaused:true}},
    {rawSummary:{...b.rawSummary,publicAvailability:{...b.rawSummary.publicAvailability,times:[]}}},
    {rawSummary:{...b.rawSummary,publicAvailability:{...b.rawSummary.publicAvailability,times:[{startsAt:start.toISOString()}]}}}])
    expect(latestOpeningPair([a,{...b,...change}],scope)).toBeNull();
});
