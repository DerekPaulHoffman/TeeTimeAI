import {expect,it,vi} from "vitest";
vi.mock("./simulator-support-incidents",()=>({hasSimulatorSupportOwnership:vi.fn()}));
import {backgroundScope,checkDay,verifiedRentalPair} from "./simulator-background-check";

it("excludes live alerts, claims, unverified sites, booked calendars and unresolved discovery",()=>{
  expect(backgroundScope(new Date())).toMatchObject({kind:"SIMULATOR",publicAccessStatus:"PUBLIC",observationToken:null,
    publicCalendar:null,automationEligibility:"ALLOWED",active:true,monitoringState:"DEGRADED_RETRYING",
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},discoveryJobs:{none:{activeTargetKey:{not:null}}},
    simulatorSupportIncident:{status:"AUTO_INVESTIGATING",resolvedAt:null}});
});
it("uses the venue date and requires distinct successful reads within five minutes on the same release",()=>{
  const now=Date.parse("2026-12-24T02:10:00Z");
  const date=checkDay("America/New_York",new Date(now));
  expect(date).toBe("2026-12-26");
  const a={date,observedAt:new Date(now-30000).toISOString(),offeringId:"venue",source:"profile",
    revision:2,starts:3,runtime:"f".repeat(40)};
  const b={...a,observedAt:new Date(now).toISOString(),starts:2};
  expect(verifiedRentalPair(a,b,now)).toBe(true);
  for(const delta of [{observedAt:a.observedAt},{observedAt:"invalid"},{source:"other"},{offeringId:"different"},
      {starts:0},{date:"2026-12-27"},{revision:3},{runtime:"a".repeat(40)}]){
    expect(verifiedRentalPair(a,{...b,...delta},now)).toBe(false);
  }
  expect(verifiedRentalPair(a,b,now+310000)).toBe(false);
});
