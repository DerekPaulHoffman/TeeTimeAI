// @vitest-environment node
import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { it, expect } from "vitest";
import { enrollment, confirmCalendarPair } from "./calendar-recovery";
import { calendars, venueClock } from "./browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";
const now=new Date("2026-12-23T17:00:00Z");
const row={id:"berlin",kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",
  providerMetadata:null,monitoringState:"UNKNOWN",monitoringMode:"AUTOMATIC",verifiedAt:new Date(+now-1),
  bookingUrl:calendars.berlin.booking,evidenceUrl:calendars.berlin.booking,monitoringRevision:1,
  supportedDurationsMinutes:[],automationEligibility:"UNKNOWN"} as unknown as CourseOffering;
it("allows only a reviewed calendar on the existing exact verified source",()=>{
  expect(enrollment(row,venueClock,now)?.providerMetadata.calendar).toBe("berlin");
  for(const change of [{active:false},{verifiedAt:null},{publicAccessStatus:"UNVERIFIED"},{monitoringState:"FINAL_IDENTITY"},
    {evidenceUrl:calendars.concord.booking},{activeAccessRecipeId:"other"},{observationToken:"busy"},
    {providerMetadata:{calendar:"concord"}},{automationEligibility:"BLOCKED"},{supportedDurationsMinutes:[45]}]){
    expect(enrollment({...row,...change} as CourseOffering,venueClock,now)).toBeNull();
  }
});
it("requires independent, current, same-source same-reader checks on a shared date",()=>{
  const active={...row,...enrollment(row,venueClock,now)!};
  const version="a".repeat(40), days=[{date:"2026-12-24",starts:[{time:"10:00",resource:"1253"}]}];
  const state={readerVersion:version,observedAt:new Date(+now-200000),days,
    sourceFingerprint:getSimulatorOfferingSourceFingerprint(active)} as unknown as SimulatorCalendar;
  const proof=(change:Partial<SimulatorCalendar>)=>confirmCalendarPair(active,{...state,...change},"berlin",version,now,days);
  expect(proof({})?.offeringId).toBe("berlin");
  for(const change of [{failure:"PAGE"},{sourceFingerprint:"old"},{readerVersion:"b".repeat(40)},
    {observedAt:now},{observedAt:new Date(+now-700000)},{days:[]},{days:[{date:"2026-12-25",starts:[]}]},
    {days:[{date:days[0].date,starts:[{time:"10:00",resource:"1119"}]}]}])expect(proof(change)).toBeNull();
});
