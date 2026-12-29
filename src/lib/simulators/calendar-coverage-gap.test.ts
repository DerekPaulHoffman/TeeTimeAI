// @vitest-environment node
import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { calendarMaxAge, calendars, venueClock } from "./browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";
import { calendarCoverageGap, calendarCoverageGapOutcome, calendarCoverageGapVersion, hasCalendarCoverageGapSince,readCalendarInterruptions } from "./calendar-coverage-gap";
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
  // Isolate a brief interruption between two otherwise complete samples.
  const ids=Array.from({length:35},(_,i)=>"c"+String(i).padStart(24,"0"));
  const tick=(checked:number)=>({cohort:"same",checked,dispatch:checked-1000,chrome:checked-1000,calendars:checked-1000,
    unverifiedOutdoor:0,classifiedOutdoor:0,
    venueCoverage:{outdoor:ids.slice(0,27),simulators:ids.slice(27),calendarReads:[{
      offeringId:ids[27],source:"b".repeat(64),revision:1,observedAt:checked-1000,
      readerVersion:version,dates:["2026-12-31"],
    }]},
    watchedLimits:[],readerBuildId:"same-build",readerDeviceDigest:"1".repeat(64),readerGapCheckedAt:checked,
    workerEvidenceAvailable:true,overdueWorkers:0,unconfirmedRentals:0,revalidatedRentals:7,
    ownerGapCheckedAt:checked,rentalIntervalCovered:true,rentalCoverageSince:+before,
    freeGB:160,worktrees:2,removed:0,complete:true,paused:false,intervention:false,healthy:true,unhealthyGap:false,
    reviewedOutdoor:0,reviewedSimulators:0,regressions:0,outdoor:27,simulators:8,today:0,week:0});
  const previous=measure(tick(+before),null);
  expect(measure(tick(+after),previous)).toMatchObject({since:+before,interruptions:[]});
  expect(measure({...tick(+after),unhealthyGap:gap},previous))
    .toMatchObject({since:null,interruptions:["Monitoring interruption since last report"]});
  findFirst.mockResolvedValue(null);
  expect(await hasCalendarCoverageGapSince(after,new Date(+after+600000),database)).toBe(false);
});

function cursorFixture() {
  let clock=+accepted;
  const findMany=vi.fn().mockResolvedValue([]),raw=vi.fn(async()=>[{now:new Date(clock)}]);
  const database={$transaction:async(work:(tx:unknown)=>Promise<unknown>)=>work({$queryRaw:raw,automationRun:{findMany}})} as unknown as NonNullable<Parameters<typeof readCalendarInterruptions>[1]>;
  return {database,findMany,raw,advance:(ms:number)=>{clock+=ms;}};
}
it("catches a gap committed after the prior query with an acceptance timestamp before its cursor",async()=>{
  const f=cursorFixture(),since=new Date(+accepted-600000),continuitySince=new Date(+since-600000);
  const first=await readCalendarInterruptions({since,continuitySince},f.database);expect(first.gap).toBe(false);
  f.advance(600000);
  f.findMany.mockResolvedValue([{id:"late-gap",startedAt:new Date(+accepted-1000),completedAt:new Date(+accepted-1000)}]);
  const second=await readCalendarInterruptions({since:new Date(first.checkedAt),seenIds:first.seenIds,continuitySince},f.database);
  expect(second.gap).toBe(true);expect(second.seenIds).toEqual(["late-gap"]);
  expect(f.findMany).toHaveBeenLastCalledWith(expect.objectContaining({take:65,where:expect.objectContaining({
    startedAt:{gte:new Date(+accepted-120000),lte:new Date(+accepted+605000)},
    completedAt:{gte:new Date(+accepted-30000),lte:new Date(+accepted+605000)}})}));
  expect((await readCalendarInterruptions({since:new Date(first.checkedAt),seenIds:second.seenIds,continuitySince},f.database)).gap).toBe(false);
});
it("includes lease-start failure receipts and preserves a legitimate short v6 streak on cursor adoption",async()=>{
  const f=cursorFixture();f.findMany.mockResolvedValue([{id:"old-failure",startedAt:new Date(+accepted-90000),completedAt:new Date(+accepted-20000)}]);
  const input={since:new Date(+accepted-1000),continuitySince:new Date(+accepted-10000)};
  expect((await readCalendarInterruptions(input,f.database)).gap).toBe(false);
  f.findMany.mockResolvedValue([{id:"new-failure",startedAt:new Date(+accepted-70000),completedAt:new Date(+accepted-1000)}]);
  expect((await readCalendarInterruptions(input,f.database)).gap).toBe(true);
  expect(f.findMany).toHaveBeenLastCalledWith(expect.objectContaining({where:expect.objectContaining({OR:expect.arrayContaining([
    {promptVersion:"simulator-calendar-failure-v1",outcome:"public_calendar_read_failed"}])})}));
});
it("fails safely on truncated, invalid or future cursor evidence",async()=>{
  const f=cursorFixture(),input={since:new Date(+accepted-1000),continuitySince:new Date(+accepted-600000)};
  f.findMany.mockResolvedValue(Array.from({length:65},(_,i)=>({id:"gap-"+i,startedAt:accepted,completedAt:accepted})));
  expect(await readCalendarInterruptions(input,f.database)).toEqual({gap:true,checkedAt:+accepted,seenIds:[]});
  f.findMany.mockResolvedValue([{id:"bad",startedAt:accepted,completedAt:new Date(+accepted-1)}]);
  expect((await readCalendarInterruptions(input,f.database)).gap).toBe(true);
  await expect(readCalendarInterruptions({...input,since:new Date(+accepted+5001)},f.database)).rejects.toThrow("clock unavailable");
});
