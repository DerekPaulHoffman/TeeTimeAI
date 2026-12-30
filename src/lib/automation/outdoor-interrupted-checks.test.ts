import {expect,it} from "vitest";
import {interruptedCheckHandedOff} from "./outdoor-interrupted-checks";
import type {OutdoorProofProbe} from "./outdoor-monitoring-proof";
import {repeatOutdoorProof} from "./outdoor-recovery";

const runtime="b".repeat(40);
const search={id:"test",createdAt:new Date(1000)};
const failure=(time:number):OutdoorProofProbe=>({
  teeSearchId:search.id,courseId:"a",outcome:"FETCH_FAILED",message:null,
  observedAt:new Date(time+50),runtimeVersion:"webtrac-rendered-v2",
  automationRunId:String(time),automationRun:{status:"COMPLETED",runtimeVersion:runtime},
  rawSummary:{providerExecution:"LOCAL_BROWSER_READER",readerStatus:"ACCESS_CHALLENGE",
    providerObservedAt:new Date(time).toISOString()},
});
const first=failure(2000),second=failure(3000);
const handoff={...failure(4000),outcome:"NEEDS_ADAPTER",runtimeVersion:runtime,
  rawSummary:{nextAction:"INDEPENDENT_CONFIRMATION"}};

it("finishes the failed course after the responder takes over without crediting it or ending a sibling",()=>{
  const probes=[first,second,{...first,courseId:"b"},handoff];
  expect(interruptedCheckHandedOff(probes,"a",search,runtime)).toBe(true);
  expect(interruptedCheckHandedOff(probes,"b",search,runtime)).toBe(false);
  expect(repeatOutdoorProof(probes,"a")).toBe(false);
});

it("keeps waiting without a completed current handoff and two separate failed reader checks",()=>{
  const ready=(probes:OutdoorProofProbe[])=>interruptedCheckHandedOff(probes,"a",search,runtime);
  for(const changed of [
    {teeSearchId:"other"},{courseId:"b"},{automationRunId:first.automationRunId},
    {automationRun:null},{automationRun:{status:"RUNNING",runtimeVersion:runtime}},
    {automationRun:{status:"COMPLETED",runtimeVersion:"c".repeat(40)}},
    {rawSummary:{...second.rawSummary as object, readerStatus:["READER_ERROR"]}},
    {observedAt:first.observedAt},{rawSummary:first.rawSummary},{outcome:"NO_MATCH"},
  ])expect(ready([first,{...second,...changed},handoff])).toBe(false);
  for(const changed of [
    {outcome:"FETCH_FAILED"},{rawSummary:{nextAction:"LOCAL_READER"}},{runtimeVersion:"c".repeat(40)},
  ])expect(ready([first,second,{...handoff,...changed}])).toBe(false);
  expect(ready([first,second])).toBe(false);
  expect(ready([first,second,handoff,failure(5000)])).toBe(false);
});
