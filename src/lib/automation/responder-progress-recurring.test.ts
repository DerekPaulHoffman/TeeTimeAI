// @vitest-environment node
import {randomUUID} from "node:crypto";
import {expect,it,vi} from "vitest";
import {getSimulatorOfferingSourceFingerprint} from "@/lib/simulators/source-fingerprint";
import {revalidationOutcomes,revalidationMaxAgeMs,type RevalidationCurrentOffering} from "./simulator-revalidation-observation";
import {loadRecurringHistory,recurringHistoryLimit,recurringHistorySince,recurringIntervalCovered,type RecurringRun} from "./responder-progress-recurring";

const minute=60000,t=Date.parse("2026-12-30T12:00:00Z"),runtime="a".repeat(40);
const offering={id:"offering",kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",verifiedAt:new Date(t-14*86400000),
  bookingUrl:"https://venue.as.me/schedule/1234abcd",evidenceUrl:"https://official.example/",providerFamilyKey:"ACUITY",
  providerMetadata:{ownerKey:"1234abcd",rentalProductIds:["123"]},activeAccessRecipeId:null,maxPartySize:null,
  supportedDurationsMinutes:[60],bookingWindowDaysAhead:null,bookingReleaseTimeLocal:null,monitoringMode:"AUTOMATIC",
  automationEligibility:"ALLOWED",monitoringState:"HEALTHY",monitoringRevision:4,lastFailureAt:null,publicCalendar:null,
  simulatorSupportIncident:{status:"RESOLVED"},course:{timeZone:"America/New_York",updatedAt:new Date(t-86400000)}} as RevalidationCurrentOffering;
function receipt(at:number,status:"VERIFIED"|"CAPACITY_BUSY"|"PROVIDER_UNCONFIRMED"="VERIFIED"):RecurringRun {
  const id="simulator-revalidation-"+randomUUID(),binding={offeringId:offering.id,revision:4,runtime,
    sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering),courseUpdatedAt:offering.course.updatedAt.toISOString(),
    recipeId:null,recipeHash:null,reservationId:id,date:"2027-01-02"};
  const audit={...binding,kind:"SIMULATOR_REVALIDATION_V1",scheduled:true,transport:"DIRECT_PUBLIC",adjacentDays:false,
    deadlineAt:new Date(at+minute).toISOString(),nextCheckAt:new Date(at+60*minute).toISOString(),failureCount:0,
    checkedAt:new Date(at).toISOString(),outcome:status==="VERIFIED"?"VERIFIED":"UNCONFIRMED",
    observations:[-2000,-1000].map(offset=>({...binding,kind:"SIMULATOR_REVALIDATION_OBSERVATION_V1",observationId:randomUUID(),
      observedAt:new Date(at+offset).toISOString(),status:status==="VERIFIED"?"VERIFIED":"UNCONFIRMED",starts:status==="VERIFIED"?2:0,
      ...(status==="VERIFIED"?{}:{reason:status})}))};
  return {id,status:"COMPLETED",outcome:status==="VERIFIED"?revalidationOutcomes.VERIFIED:revalidationOutcomes.UNCONFIRMED,
    completedAt:new Date(at),runtimeVersion:runtime,audit};
}
it("detects an expired interval that recovered between two otherwise fresh reports",()=>{
  const old=receipt(t-95*minute),fresh=receipt(t+8*minute),runs=[fresh,old];
  expect(recurringIntervalCovered([old],offering,t,t)).toBe(true);
  expect(recurringIntervalCovered(runs,offering,t+10*minute,t+10*minute)).toBe(true);
  expect(recurringIntervalCovered(runs,offering,t,t+10*minute)).toBe(false);
});
it("uses server acceptance rather than earlier provider observation to bridge expiry",()=>{
  const old=receipt(t-99*minute),expiry=+old.completedAt!+revalidationMaxAgeMs-2000;
  expect(recurringIntervalCovered([receipt(expiry),old],offering,t,expiry+minute)).toBe(true);
  // Its provider reads precede expiry, but acceptance is one millisecond late.
  expect(recurringIntervalCovered([receipt(expiry+1),old],offering,t,expiry+minute)).toBe(false);
});
it("keeps capacity-only receipts from extending expiration and rejects healed uncertain reads",()=>{
  const old=receipt(t-90*minute),busy=receipt(t+minute,"CAPACITY_BUSY"),fresh=receipt(t+4*minute);
  expect(recurringIntervalCovered([fresh,busy,old],offering,t,t+10*minute)).toBe(true);
  expect(recurringIntervalCovered([receipt(t+11*minute),busy,old],offering,t,t+12*minute)).toBe(false);
  expect(recurringIntervalCovered([fresh,receipt(t+minute,"PROVIDER_UNCONFIRMED"),old],offering,t,t+10*minute)).toBe(false);
});
it("fails closed for missing, changed, unordered, replayed or future receipt evidence",()=>{
  const old=receipt(t-minute),fresh=receipt(t+minute);
  for(const rows of [[],[fresh],[old,fresh],[fresh,fresh],[receipt(t+20*minute),old],
    [{...fresh,audit:{}},old]]) expect(recurringIntervalCovered(rows,offering,t,t+10*minute)).toBe(false);
  expect(recurringIntervalCovered([fresh,old],{...offering,providerMetadata:{ownerKey:"changed"}},t,t+10*minute)).toBe(false);
  expect(recurringIntervalCovered([fresh,old],offering,t+1,t)).toBe(false);
});
it("reconstructs a full seven-day migration interval from accepted hourly pairs",()=>{
  const from=t-7*86400000,runs=Array.from({length:170},(_,i)=>receipt(t-i*60*minute));
  expect(recurringIntervalCovered(runs,offering,from,t)).toBe(true);
  expect(recurringIntervalCovered(runs.filter((_,i)=>i!==100),offering,from,t)).toBe(false);
});
it("pages complete history and never treats an overflowing or repeated page as complete",async()=>{
  const rows=Array.from({length:260},(_,i)=>receipt(t-i*minute));
  const read=vi.fn(async(cursor:string|undefined,take:number)=>{
    const start=cursor?rows.findIndex(r=>r.id===cursor)+1:0;return rows.slice(start,start+take);
  });
  expect(await loadRecurringHistory(read)).toEqual(rows);expect(read).toHaveBeenCalledTimes(3);
  const many=Array.from({length:recurringHistoryLimit+1},(_,i)=>receipt(t-i*minute));
  const overflow=vi.fn(async(cursor:string|undefined,take:number)=>{
    const start=cursor?many.findIndex(r=>r.id===cursor)+1:0;return many.slice(start,start+take);
  });
  expect(await loadRecurringHistory(overflow)).toBeNull();expect(overflow).toHaveBeenCalledTimes(5);
  expect(await loadRecurringHistory(async()=>rows.slice(0,129))).toBeNull();
  expect(+recurringHistorySince(t)).toBe(t-revalidationMaxAgeMs);
});
