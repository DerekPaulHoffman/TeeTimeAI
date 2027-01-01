// @vitest-environment node
import {expect,it} from "vitest";
import {restoredRevalidation,revalidationVersion} from "./simulator-revalidation-observation";
import {currentOutdoorPair,loadRecoveryProofPages,recoveryTimes,verifyRecoveryReceipt,type StoredRecoveryProof,type OutdoorProofProbe} from "./responder-progress-proof";
const t=Date.parse("2026-12-24T03:00:00Z"), runtime="a".repeat(40), digest="b".repeat(64);
const iso=(offset:number)=>new Date(t+offset).toISOString();
const run=(audit:unknown,patch:Partial<StoredRecoveryProof>={}):StoredRecoveryProof=>({id:"receipt",startedAt:new Date(t-120000),
  completedAt:new Date(t),runtimeVersion:runtime,promptVersion:"simulator-public-recovery-v1",outcome:"public_rental_verified",audit,...patch});
const proof=(offset:number)=>({offeringId:"offering",revision:4,runtime,date:"2026-12-27",observedAt:iso(offset),starts:3,source:digest});
const rental=()=>({scheduled:true,offeringId:"offering",incidentId:"incident",revision:4,reader:"deployed",observations:[proof(-60000),proof(-30000)]});
it("requires two new positive reads for an automatic repair and never counts a routine refresh as a new fix",()=>{
  const binding={offeringId:"offering",revision:6,runtime,sourceFingerprint:digest,courseUpdatedAt:iso(-500000),
    recipeId:null,recipeHash:null,date:"2026-12-27",reservationId:"receipt"};
  const observations=[-60000,-30000].map((offset,i)=>({...binding,kind:"SIMULATOR_REVALIDATION_OBSERVATION_V1",
    observationId:"1b47090e-8d9a-4d74-8ca6-e6438af291a"+i,observedAt:iso(offset),status:"VERIFIED",starts:4}));
  const restore={incidentId:"incident",incidentAt:iso(-300000),failedAt:iso(-300000),failedRun:"earlier"};
  const audit={...binding,kind:"SIMULATOR_REVALIDATION_V1",scheduled:true,restore,deadlineAt:iso(100000),
    nextCheckAt:iso(3600000),transport:"DIRECT_PUBLIC",adjacentDays:false,failureCount:0,checkedAt:iso(0),outcome:"VERIFIED",observations};
  const patch={promptVersion:revalidationVersion,outcome:restoredRevalidation};
  const receipt=verifyRecoveryReceipt(run(audit,patch),t);
  expect(receipt).toEqual({offeringId:"offering",revision:7,at:t});
  expect(recoveryTimes([receipt!,{offeringId:"offering",revision:5,at:t-400000}],{offeringId:"offering",revision:7}))
    .toEqual({proof:t,firstRepair:t-400000});
  for (const invalid of [{...audit,restore:undefined},{...audit,restore:{...restore,failedAt:iso(-1000)}},
    {...audit,observations:[observations[0],observations[0]]},{...audit,reservationId:"other"},
    {...audit,observations:[{...observations[0],starts:0},observations[1]]}])
    expect(verifyRecoveryReceipt(run(invalid,patch),t)).toBeNull();
});
it("validates actual rental receipts and rejects placeholder, replayed, mismatched and future reads",()=>{
  const valid=rental();
  expect(verifyRecoveryReceipt(run(valid),t)).toEqual({offeringId:"offering",revision:5,at:t});
  for(const audit of [{...valid,scheduled:false},{...valid,observations:[{},{}]},
    {...valid,observations:[valid.observations[0],valid.observations[0]]},
    {...valid,observations:[proof(-60000),{...proof(-30000),runtime:"c".repeat(40)}]},
    {...valid,observations:[proof(-60000),{...proof(-30000),source:"different"}]},
    {...valid,observations:[proof(-60000),proof(1)]},
    {...valid,observations:[{...proof(-60000),starts:0},proof(-30000)]},
    {...valid,observations:[{...proof(-60000),offeringId:"other"},proof(-30000)]}])
    expect(verifyRecoveryReceipt(run(audit),t)).toBeNull();
  expect(verifyRecoveryReceipt(run(valid,{runtimeVersion:"preview"}),t)).toBeNull();
});
it("understands Methuen's full transition proof and independent observation IDs",()=>{
  const binding={oldMethodId:"old-method",recipeHash:digest,oldSourceFingerprint:digest,sourceFingerprint:digest,contactWitnessSha256:digest};
  const observations=[-60000,-30000].map((at,i)=>({...proof(at),...binding,kind:"ACUITY_NAMED_CALENDAR_RECOVERY_V1",
    observationId:`00000000-0000-4000-8000-00000000000${i}`,calendarIds:["1","2","3","4","5","6"]}));
  const audit={...rental(),...binding,strategy:"named-calendars-db-time-v1",contactObservedAt:iso(-90000),observations};
  expect(verifyRecoveryReceipt(run(audit),t)?.revision).toBe(5);
  for(const patch of [{oldMethodId:"different"},{contactObservedAt:iso(-10000)},
    {observations:[observations[0],{...observations[1],observationId:observations[0].observationId}]},
    {observations:[observations[0],{...observations[1],recipeHash:"wrong"}]},
    {observations:[proof(-60000),proof(-30000)]}]) expect(verifyRecoveryReceipt(run({...audit,...patch}),t)).toBeNull();
});
it("accepts the rental writer's bounded five-second clock skew only once the observer has seen that time",()=>{
  const start=Date.parse("2026-12-24T04:19:38.742Z"),end=Date.parse("2026-12-24T04:19:42.206Z");
  const audit={...rental(),observations:[
    {...proof(0),observedAt:"2026-12-24T04:19:44.519Z",starts:10},
    {...proof(0),observedAt:"2026-12-24T04:19:45.698Z",starts:10},
  ]};
  const record=run(audit,{startedAt:new Date(start),completedAt:new Date(end)});
  expect(verifyRecoveryReceipt(record,end+10000)?.offeringId).toBe("offering");
  expect(verifyRecoveryReceipt(record,end+3000)).toBeNull();
  expect(verifyRecoveryReceipt({...record,audit:{...audit,observations:[audit.observations[0],
    {...audit.observations[1],observedAt:new Date(end+5001).toISOString()}]}},end+10000)).toBeNull();
  expect(verifyRecoveryReceipt({...record,audit:{...audit,observations:[audit.observations[0],audit.observations[0]]}},end+10000)).toBeNull();
});
it("accepts adjacent dates only for the numbered-bay writer's exact strategy and hash source",()=>{
  const audit={...rental(),strategy:"numbered-bays-v1",revision:1,observations:[
    {...proof(-60000),revision:1,starts:4,date:"2026-12-27"},
    {...proof(-30000),revision:1,starts:4,date:"2026-12-28"},
  ]};
  expect(verifyRecoveryReceipt(run(audit),t)).toMatchObject({offeringId:"offering",revision:2});
  for(const patch of [{strategy:"public-day-v1"},{strategy:undefined},
    {observations:[audit.observations[0],{...audit.observations[1],date:"2026-12-29"}]},
    {observations:[audit.observations[0],{...audit.observations[1],date:"2026-12-27"}]},
    {observations:audit.observations.map(p=>({...p,source:"metadata-json"}))},
    {observations:[audit.observations[0],{...audit.observations[1],source:"c".repeat(64)}]},
  ]) expect(verifyRecoveryReceipt(run({...audit,...patch}),t)).toBeNull();
});
it("supports calendar signed pairs including sold-out dates, without accepting duplicate reads",()=>{
  const audit={offeringId:"offering",revision:5,source:digest,date:"2026-12-27",version:runtime,previous:iso(-600000),current:iso(-10000)};
  const record=run(audit,{promptVersion:"simulator-calendar-recovery-v1",outcome:"public_calendar_verified"});
  expect(verifyRecoveryReceipt(record,t)).toMatchObject({revision:5,
    calendarPair:{first:t-600000,second:t-10000,date:audit.date,readerVersion:runtime}});
  expect(verifyRecoveryReceipt({...record,startedAt:new Date(t+10)},t)?.revision).toBe(5);
  for(const patch of [{previous:audit.current},{current:iso(1)},{source:"missing"},{version:"c".repeat(40)},
    {previous:iso(-700000)}]) expect(verifyRecoveryReceipt({...record,audit:{...audit,...patch}},t)).toBeNull();
});
it("corroborates legacy outdoor timestamp receipts with distinct completed production checks",()=>{
  const observations=[iso(-60000),iso(-30000)];
  const record=run({courseId:"course",cycle:2,searchId:"search",observations},
    {promptVersion:"responder-outdoor-proof-v1",outcome:"outdoor_verified"});
  const probes:OutdoorProofProbe[]=observations.map((at,i)=>({courseId:"course",teeSearchId:"search",observedAt:new Date(at),
    rawSummary:{providerExecution:"RUNNABLE_PROVIDER_CHECK",providerObservedAt:at,
      publicAvailability:{date:"2026-12-27",confirmedAt:at,times:[]}},
    outcome:"NO_MATCH",message:null,runtimeVersion:runtime,automationRunId:"check"+i,automationRun:{status:"COMPLETED",runtimeVersion:runtime}}));
  expect(verifyRecoveryReceipt(record,t,probes)).toEqual({courseId:"course",cycle:2,at:t,outdoorReadAt:t-60000});
  const reader=probes.map(p=>({...p,outcome:"MATCH_FOUND",rawSummary:{providerExecution:"LOCAL_BROWSER_READER",
    providerObservedAt:p.observedAt.toISOString(),publicAvailability:{date:"2026-12-27",
      confirmedAt:p.observedAt.toISOString(),times:[{startsAt:"2026-12-27T15:00:00.000Z"}]}}}));
  expect(verifyRecoveryReceipt(record,t,reader)?.signedOpeningSearch).toBe("search");
  expect(verifyRecoveryReceipt(record,t,[reader[0],probes[1]])).toBeNull();
  const changedDay={...reader[1],rawSummary:{...reader[1].rawSummary,
    publicAvailability:{...reader[1].rawSummary.publicAvailability,date:"2026-12-28",times:[{startsAt:"2026-12-28T15:00:00.000Z"}]}}};
  expect(verifyRecoveryReceipt(record,t,[reader[0],changedDay])).toBeNull();
  expect(verifyRecoveryReceipt({...record,startedAt:new Date(t+10)},t,probes)?.courseId).toBe("course");
  expect(verifyRecoveryReceipt(record,t)).toBeNull();
  for(const patch of [{automationRunId:"check0"},{runtimeVersion:"old"},{outcome:"FETCH_FAILED"},
    {message:"Booking for this date opens at noon"},{automationRun:null},{rawSummary:probes[0].rawSummary},
    {message:"Public calendar checked. Online reservations are paused."},{rawSummary:null},
    ...[{reservationsPaused:true},{unsafeBookingUrlCount:1},{providerExecution:"SKIPPED"},{publicAvailability:null}].map(
      change=>({rawSummary:{...probes[1].rawSummary as object,...change}}))])
    expect(verifyRecoveryReceipt(record,t,[probes[0],{...probes[1],...patch}])).toBeNull();
});
it("requires the first independent outdoor read to follow the latest failure and current source",()=>{
  const row={id:"course",isPublic:true,bookingAccessMode:"PUBLIC_SIGNED_OUT",automationEligibility:"ALLOWED",
    monitoringMode:"AUTOMATIC",monitoringStatus:{lastFailureAt:new Date(t-70000)},intelligenceVerifiedAt:null,
    supportIncident:{cycle:2}};
  const receipt={courseId:"course",cycle:2,at:t,outdoorReadAt:t-60000};
  expect(currentOutdoorPair([receipt],row,t)).toBe(true);
  expect(currentOutdoorPair([receipt],row,t+30*86400000)).toBe(false);
  for(const patch of [{isPublic:false},{bookingAccessMode:"ACCOUNT_REQUIRED"},{automationEligibility:"BLOCKED"},
    {monitoringMode:"CONTACT_ONLY"},{intelligenceVerifiedAt:new Date(t-45000)},{supportIncident:{cycle:3}},
    {monitoringStatus:{lastFailureAt:new Date(t-60000)}}])
    expect(currentOutdoorPair([receipt],{...row,...patch},t)).toBe(false);
  const prior={...receipt,at:t-80000,outdoorReadAt:t-90000};
  expect(currentOutdoorPair([prior],row,t)).toBe(false);
  expect(currentOutdoorPair([prior,receipt],row,t)).toBe(true);
  expect(recoveryTimes([prior,receipt],{courseId:row.id,cycle:2}).firstRepair).toBe(prior.at);
});
it("matches the current signed sheet to the latest repair proof while preserving the first repair date",()=>{
  const course={id:"course",isPublic:true,providerFamilyKey:"PUBLIC_SHEET",bookingAccessMode:"PUBLIC_SIGNED_OUT",automationEligibility:"NEEDS_REVIEW",
    monitoringMode:"LOCAL_READER_ONLY",monitoringStatus:{lastFailureAt:null},intelligenceVerifiedAt:null,supportIncident:{cycle:3}};
  const first={courseId:"course",cycle:3,at:t-60000,outdoorReadAt:t-120000,signedOpeningSearch:"old"};
  const next={...first,at:t,outdoorReadAt:t-1000,signedOpeningSearch:"new"};
  expect(currentOutdoorPair([first],course,t)).toBe(false);
  expect(currentOutdoorPair([first],course,t,"new")).toBe(false);
  expect(currentOutdoorPair([first,next],course,t,"new")).toBe(true);
  expect(currentOutdoorPair([first,next],{...course,providerFamilyKey:"OTHER"},t,"new")).toBe(false);
  for(const patch of [{monitoringMode:"AUTOMATIC"},{automationEligibility:"BLOCKED"},{bookingAccessMode:"ACCOUNT_REQUIRED"}])
    expect(currentOutdoorPair([first,next],{...course,...patch},t,"new")).toBe(false);
  expect(recoveryTimes([first,next],{courseId:course.id,cycle:3})).toEqual({proof:first.at,firstRepair:first.at});
});
it("keeps the first repair time while requiring proof of the current cycle or revision",()=>{
  const receipts=[{offeringId:"a",revision:1,at:t-86400000},{offeringId:"a",revision:2,at:t},
    {offeringId:"a",revision:2,at:t-1000}];
  expect(recoveryTimes(receipts,{offeringId:"a",revision:2})).toEqual({proof:t-1000,firstRepair:t-86400000});
  expect(recoveryTimes(receipts,{offeringId:"a",revision:3})).toEqual({proof:null,firstRepair:t-86400000});
  expect(recoveryTimes([{offeringId:"a",revision:2,source:"old",at:t}],{offeringId:"a",revision:2,source:"current"}).proof).toBeNull();
});
it("loads more than 256 receipts to exhaustion without duplicate cursor rows",async()=>{
  const all=Array.from({length:300},(_,i)=>run({}, {id:String(i).padStart(4,"0")}));
  const loaded=await loadRecoveryProofPages(async cursor=>all.slice(cursor?all.findIndex(r=>r.id===cursor)+1:0,
    (cursor?all.findIndex(r=>r.id===cursor)+1:0)+128));
  expect(loaded).toEqual(all);
});
