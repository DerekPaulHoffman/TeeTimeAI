import { expect, it } from "vitest";
import { calendarWindow, ownsReaderWindow } from "./reader-update-window";
import { completedDispatch } from "./responder-dispatch-evidence";

const target="a".repeat(40), old="b".repeat(40), now=Date.parse("2026-12-24T08:00:00Z");
const at=new Date(now-30000);
const worker={desiredState:"ACTIVE" as const,lastStartedAt:new Date(+at-2000),lastCompletedAt:at,
  runnerVersion:target,lastOutcome:completedDispatch};
const receipt={id:"responder-dispatch-completed-v1-"+(+at),startedAt:at,completedAt:at,
  ownerThreadId:"parent",runtimeVersion:target,outcome:completedDispatch,status:"COMPLETED" as const};

it("requires the latest successful all-course tick and the same native parent",()=>{
  expect(ownsReaderWindow(worker,receipt,"parent",target,now)).toBe(true);
  expect(ownsReaderWindow(null,receipt,"parent",target,now)).toBe(false);
  expect(ownsReaderWindow(worker,null,"parent",target,now)).toBe(false);
  expect(ownsReaderWindow(worker,receipt,"sibling",target,now)).toBe(false);
  expect(ownsReaderWindow(worker,receipt,"parent",old,now)).toBe(false);
  expect(ownsReaderWindow(worker,receipt,"parent",target,now+420000)).toBe(false);
  for(const patch of [{runnerVersion:old},{desiredState:"PAUSED" as const},{lastOutcome:"failed"},
    {lastStartedAt:new Date(now)},{lastCompletedAt:null}]){
    expect(ownsReaderWindow({...worker,...patch},receipt,"parent",target,now)).toBe(false);
  }
  for(const patch of [{runtimeVersion:old},{ownerThreadId:null},{id:"earlier"},{completedAt:null},
    {startedAt:new Date(now)},{outcome:"other"},{status:"RUNNING" as const}]){
    expect(ownsReaderWindow(worker,{...receipt,...patch},"parent",target,now)).toBe(false);
  }
});

it("budgets for all active calendars and checks again after draining",()=>{
  const rows=[2,60,95,115,150].map(age=>({readerVersion:old,observedAt:new Date(now-age*1000),
    failure:null,leaseExpiresAt:null,offering:{monitoringState:"HEALTHY"}}));
  expect(calendarWindow(rows,old,now,false)).toBe(true);
  expect(calendarWindow(rows,old,now+6000,false)).toBe(false);
  expect(calendarWindow(rows,old,now+25000,true)).toBe(true);
  expect(calendarWindow(rows,old,now+40000,true)).toBe(false);
  expect(calendarWindow([],old,now,false)).toBe(false);
  expect(calendarWindow(Array(5).fill(rows[4]),old,now,false)).toBe(false);
  for(const patch of [{leaseExpiresAt:new Date(now+10000)},{readerVersion:target},{observedAt:null},
    {observedAt:new Date(now+1000)},{offering:{monitoringState:"FAILED"}},{failure:"timed out"}]){
    expect(calendarWindow([...rows.slice(1),{...rows[0],...patch}],old,now,true)).toBe(false);
  }
});
