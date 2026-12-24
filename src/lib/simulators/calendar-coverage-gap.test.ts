// @vitest-environment node
import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { calendarMaxAge, calendars, venueClock } from "./browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";
import { calendarCoverageGap, calendarCoverageGapOutcome, calendarCoverageGapVersion, hasCalendarCoverageGapSince } from "./calendar-coverage-gap";
import { measure } from "@/lib/automation/responder-progress";

const accepted=new Date("2026-12-30T17:00:00Z"),version="a".repeat(40);
function fixture(age=calendarMaxAge+1000) {
  const observedAt=new Date(+accepted-age);
  const row={id:"calendar-offering",kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",monitoringMode:"AUTOMATIC",
    monitoringState:"HEALTHY",automationEligibility:"ALLOWED",verifiedAt:new Date(+observedAt-1000),
    monitoringVerifiedAt:observedAt,providerFamilyKey:"PUBLIC_BROWSER_SIMULATOR",providerMetadata:{calendar:"berlin"},
    bookingUrl:calendars.berlin.booking,evidenceUrl:calendars.berlin.booking,supportedDurationsMinutes:[60],
    activeAccessRecipeId:null,observationToken:null,course:{timeZone:venueClock}} as unknown as CourseOffering & {course:{timeZone:string}};
  const source=getSimulatorOfferingSourceFingerprint(row);
  const state={observedAt,readerVersion:version,failure:null,sourceFingerprint:source,leaseSource:source,
    // The read starts BEFORE the old result expires and finishes AFTER it.
    leaseStartedAt:new Date(+observedAt+calendarMaxAge-5000),
    days:[{date:"2026-12-31",starts:[]}]} as unknown as SimulatorCalendar;
  return {row,state};
}
it("records expiry at server acceptance even when the new read began before the TTL",()=>{
  const {row,state}=fixture();
  expect(calendarCoverageGap(row,state,"berlin","b".repeat(40),accepted)).toMatchObject({
    offeringId:row.id,calendar:"berlin",expiredAt:new Date(+accepted-1000).toISOString(),
    acceptedAt:accepted.toISOString(),gapMilliseconds:1000,previousReaderVersion:version,readerVersion:"b".repeat(40),
  });
  expect(+state.leaseStartedAt!).toBeLessThan(+state.observedAt!+calendarMaxAge);
});
it.each([calendarMaxAge-1,calendarMaxAge])("does not report a gap at an age of %i ms",age=>{
  const {row,state}=fixture(age);
  expect(calendarCoverageGap(row,state,"berlin",version,accepted)).toBeNull();
});
it("requires previously healthy signed data on this exact source",()=>{
  const {row,state}=fixture();
  for(const patch of [{failure:"PAGE"},{readerVersion:null},{sourceFingerprint:"old"},{leaseSource:"old"},
    {observedAt:null},{leaseStartedAt:new Date(+accepted+1)},{days:[]},
    {days:[{date:"2026-12-31",starts:[{time:"10:00",resource:"1119"}]}]}])
    expect(calendarCoverageGap(row,{...state,...patch},"berlin",version,accepted)).toBeNull();
  for(const patch of [{monitoringState:"VERIFYING"},{monitoringVerifiedAt:null},
    {monitoringVerifiedAt:accepted},{lastFailureAt:state.observedAt!},{providerMetadata:{calendar:"concord"}}])
    expect(calendarCoverageGap({...row,...patch},state,"berlin",version,accepted)).toBeNull();
});
it("uses a single bounded lookup and interrupts a fresh progress sample after an accepted gap",async()=>{
  const findFirst=vi.fn().mockResolvedValue({id:"gap"});
  const database={automationRun:{findFirst}} as unknown as Parameters<typeof hasCalendarCoverageGapSince>[2];
  const before=new Date(+accepted-600000),after=new Date(+accepted+1000);
  const gap=await hasCalendarCoverageGapSince(before,after,database);
  expect(gap).toBe(true);
  expect(findFirst).toHaveBeenCalledExactlyOnceWith({where:{promptVersion:calendarCoverageGapVersion,
    status:"COMPLETED",outcome:calendarCoverageGapOutcome,startedAt:{gt:before,lte:after},completedAt:{lte:after}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],select:{id:true}});
  const tick=(checked:number)=>({cohort:"same",checked,dispatch:checked-1000,chrome:checked-1000,calendars:checked-1000,
    workerEvidenceAvailable:true,overdueWorkers:0,unconfirmedRentals:0,revalidatedRentals:7,
    ownerGapCheckedAt:checked,rentalIntervalCovered:true,rentalCoverageSince:checked-600000,
    freeGB:160,worktrees:2,removed:0,complete:true,paused:false,intervention:false,healthy:true,unhealthyGap:false,
    reviewedOutdoor:0,reviewedSimulators:0,regressions:0,outdoor:0,simulators:0,today:0,week:0});
  expect(measure({...tick(+after),unhealthyGap:gap},measure(tick(+before),null)))
    .toMatchObject({since:null,interruptions:["Monitoring interruption since last report"]});
  findFirst.mockResolvedValue(null);
  expect(await hasCalendarCoverageGapSince(after,new Date(+after+600000),database)).toBe(false);
});
