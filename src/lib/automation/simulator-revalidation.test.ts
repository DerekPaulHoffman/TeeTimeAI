// @vitest-environment node
import {randomUUID} from "node:crypto";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {getSimulatorOfferingSourceFingerprint} from "@/lib/simulators/source-fingerprint";
const m=vi.hoisted(()=>({committed:vi.fn(),landing:vi.fn(),offerList:vi.fn(),offer:vi.fn(),offerUpdate:vi.fn(),run:vi.fn(),create:vi.fn(),update:vi.fn(),
  raw:vi.fn(),recipe:vi.fn(),owned:vi.fn(),reconcile:vi.fn(),incidentUpdate:vi.fn(),availability:vi.fn(),configuration:vi.fn(),lease:vi.fn()}));
vi.mock("@/lib/prisma",()=>{
  const tx={courseOffering:{findMany:m.offerList,findFirst:m.offer,update:m.offerUpdate},
    automationRun:{findFirst:m.run,create:m.create,update:m.update},simulatorSupportIncident:{update:m.incidentUpdate},$queryRaw:m.raw};
  return {prisma:{...tx,$transaction:async(callback:(db:unknown)=>unknown)=>{
    const result=await callback(tx);
    m.committed();
    return result;
  }}};
});
vi.mock("@/lib/course-discovery/service",()=>({getActiveAccessRecipeInTransaction:m.recipe,isRetryableDiscoveryTransactionError:()=>false}));
vi.mock("./simulator-support-incidents",()=>({hasSimulatorSupportOwnership:m.owned,reconcileSimulatorSupportIncidentFailure:m.reconcile}));
vi.mock("./search-monitoring-discovery",()=>({readOfficialOutdoorPage:m.landing}));
vi.mock("./provider-request-lease",()=>({tryScheduledSimulatorResource:m.lease}));
vi.mock("@/lib/simulators/providers",()=>({fetchSimulatorAvailability:m.availability,
  SimulatorAvailabilityError:class extends Error {constructor(readonly code:string){super(code);}}}));
vi.mock("@/lib/simulators/providers/acuity",()=>({readAcuityPublicConfiguration:m.configuration}));
import {SimulatorAvailabilityError} from "@/lib/simulators/providers";
import {currentSimulatorRevalidation,validRevalidationPair,revalidationReceiptSchema,revalidationOutcomes,revalidationIntervalMs,
  revalidationMaxAgeMs,revalidationBackoff} from "./simulator-revalidation-observation";
import {canStartSimulatorRevalidation,revalidationReadStopMs,recentSimulatorChecks} from "./simulator-revalidation-observation";
import {orderSimulatorRevalidations,reserveScheduledSimulatorRevalidation,reserveSimulatorRevalidation,settleSimulatorRevalidation,simulatorRevalidationScope,verifySimulatorRevalidationProvider,
  observeSimulatorRevalidationRecipe,unconfirmedRevalidation,type SimulatorRevalidationTarget} from "./simulator-revalidation";

const now=new Date("2026-12-30T17:00:00Z"),runtime="a".repeat(40),id="c"+"1".repeat(24);
function fixture() {
  const offering={id,courseId:"course",kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",verifiedAt:new Date(+now-7200000),
    bookingUrl:"https://swingersgolfclub.as.me/schedule/a926d51c",evidenceUrl:"https://official.example/",providerFamilyKey:"ACUITY",
    providerMetadata:{ownerKey:"a926d51c",rentalProductIds:["123"]},activeAccessRecipeId:null,maxPartySize:null,
    supportedDurationsMinutes:[60],bookingWindowDaysAhead:null,bookingReleaseTimeLocal:null,monitoringMode:"AUTOMATIC",automationEligibility:"ALLOWED",
    monitoringState:"HEALTHY",monitoringRevision:4,monitoringVerifiedAt:new Date(+now-7200000),observationToken:null,observationExpiresAt:null,
    lastFailureAt:null,updatedAt:new Date(+now-7200000),publicCalendar:null,simulatorSupportIncident:{status:"RESOLVED",resolvedAt:new Date(+now-7200000)},
    course:{name:"Swingers Golf Club",website:"https://official.example/",address:"1 Main St, Concord, NH 03301, USA",phone:null,timeZone:"America/New_York",updatedAt:new Date(+now-86400000)}};
  const reservation={kind:"SIMULATOR_REVALIDATION_V1" as const,scheduled:true as const,offeringId:id,revision:4,runtime,
    reservationId:"simulator-revalidation-"+randomUUID(),sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering),
    courseUpdatedAt:offering.course.updatedAt.toISOString(),recipeId:null,recipeHash:null,date:"2027-01-02",
    deadlineAt:new Date(+now+300000).toISOString(),nextCheckAt:new Date(+now+revalidationIntervalMs).toISOString(),
    transport:"DIRECT_PUBLIC" as const,adjacentDays:false,failureCount:0};
  const current={offering,active:null,reservation} as unknown as SimulatorRevalidationTarget & {reservation:typeof reservation};
  return {offering,reservation,current};
}
function observations(f=fixture(),status:"VERIFIED"|"REJECTED"|"UNCONFIRMED"="VERIFIED") {
  return [-2000,-1000].map(offset=>({...unconfirmedRevalidation(f.reservation,f.reservation.date,"PROVIDER_UNCONFIRMED",new Date(+now+offset)),
    status,reason:status==="VERIFIED"?undefined:status==="REJECTED"?"PROVIDER_CONFIG_CHANGED" as const:"PROVIDER_UNCONFIRMED" as const}));
}
beforeEach(()=>{
  vi.clearAllMocks();m.raw.mockResolvedValue([{now}]);m.owned.mockResolvedValue(false);m.recipe.mockResolvedValue(null);
  m.run.mockReset().mockResolvedValue(null);m.offer.mockResolvedValue(fixture().offering);m.offerList.mockResolvedValue([{id}]);
  m.lease.mockImplementation(async(_host,read)=>({acquired:true,value:await read()}));
  m.configuration.mockResolvedValue({venueName:"Swingers Golf Club",configuration:{ownerKey:"a926d51c",timeZone:"America/New_York",
    rentals:[{id:"123",durationMinutes:60}]}});
  m.availability.mockResolvedValue({complete:true,observedAt:now,slots:[],evidenceUrl:"https://official.example/"});
});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});
it("carries a verified pair through missed slots only until its original expiry",()=>{
  const f=fixture(),o=f.current.offering;
  const row=(minutes:number,busy:boolean)=>{
    const other=fixture(),completedAt=new Date(+now+minutes*60000);
    const audit={...other.reservation,checkedAt:completedAt.toISOString(),deadlineAt:new Date(+completedAt+120000).toISOString(),
      outcome:busy?"UNCONFIRMED":"VERIFIED",reason:busy?"CAPACITY_BUSY":undefined,
      observations:observations(other,busy?"UNCONFIRMED":"VERIFIED").map(p=>({...p,reason:busy?"CAPACITY_BUSY":undefined,
        observedAt:new Date(Date.parse(p.observedAt)+minutes*60000).toISOString()}))};
    return {id:audit.reservationId,completedAt,status:"COMPLETED",runtimeVersion:runtime,audit,
      outcome:busy?revalidationOutcomes.UNCONFIRMED:revalidationOutcomes.VERIFIED};
  };
  const success=row(0,false),busy=row(60,true),again=row(70,true),after=new Date(+now+76*60000);
  const original=recentSimulatorChecks([success],o,after);
  expect(original.proof).not.toBeNull();
  expect(recentSimulatorChecks([again,busy,success],o,after)).toEqual({...original,delayed:true});
  expect(recentSimulatorChecks([again,busy,success],o,new Date(+now+revalidationMaxAgeMs)).proof).toBeNull();
  expect(recentSimulatorChecks([again],o,after).proof).toBeNull();
  for(const invalid of [{...busy,id:"another"},{...busy,outcome:revalidationOutcomes.REGRESSION},
    {...busy,audit:{...busy.audit,sourceFingerprint:"b".repeat(64)}},
    {...busy,audit:{...busy.audit,observations:busy.audit.observations.slice(1)}},
    {...busy,audit:{...busy.audit,observations:busy.audit.observations.map(p=>({...p,reason:"PROVIDER_UNCONFIRMED"}))}}])
    expect(recentSimulatorChecks([again,invalid,success],o,after).proof).toBeNull();
  expect(recentSimulatorChecks([again,busy,success],{...o,lastFailureAt:busy.completedAt},after).proof).toBeNull();
  expect(recentSimulatorChecks([again,busy,success],{...o,monitoringRevision:o.monitoringRevision+1},after).proof).toBeNull();
});
it("rotates past a busy pair and prioritizes Connecticut within the untried group",()=>{
  const rows=["busy1","busy2","new","ct","earlier"].map(id=>({id,course:{stateCode:id==="ct"?"CT":"MA"}}));
  const recent=[{id:"busy1",attempted:now},{id:"busy2",attempted:now},{id:"earlier",attempted:new Date(+now-600000)}];
  expect(orderSimulatorRevalidations(rows,recent).map(c=>c.id)).toEqual(["ct","new","earlier","busy1","busy2"]);
});
it("orders the next eligible checks by deadline without letting a repeat failure jump older deadlines",()=>{
  const rows=["hourly","retry","overdue","untried"].map(id=>({id,course:{stateCode:"MA"}}));
  const times=(id:string,attempted:string,due:string|null)=>({id,attempted:new Date("2026-12-30T"+attempted+":00Z"),
    due:due && "2026-12-30T"+due+":00Z"});
  const recent=[times("hourly","16:39","17:39"),times("retry","17:19","17:38"),times("overdue","16:55","17:30")];
  const order=()=>orderSimulatorRevalidations(rows,recent).map(row=>row.id);
  expect(order()).toEqual(["untried","overdue","retry","hourly"]);
  recent[1]=times("retry","17:40","18:10");
  expect(order()).toEqual(["untried","overdue","hourly","retry"]);
  recent[1].due="invalid";
  expect(order()).toEqual(["untried","overdue","hourly","retry"]);
});
it("puts the first due retry before this tick's healthy refreshes without displacing older work or Connecticut",()=>{
  const at=(time:string)=>new Date("2026-12-31T"+time+"Z");
  const tick=at("15:19:41"),attempted=at("14:59:40"),completedAt=at("15:01:58");
  const r={...fixture().reservation,transport:"LOCAL_RECIPE" as const,recipeId:"recipe",recipeHash:"b".repeat(64),
    date:"2027-01-01",failureCount:1,deadlineAt:at("15:04:40").toISOString(),nextCheckAt:at("15:16:58").toISOString()};
  const pair=["15:00:48","15:01:56"].map(t=>unconfirmedRevalidation(r,r.date,"PROVIDER_UNCONFIRMED",at(t)));
  const failure={...r,observations:pair,checkedAt:completedAt.toISOString(),outcome:"UNCONFIRMED",reason:"PROVIDER_UNCONFIRMED"};
  const retry={id,attempted,completedAt,outcome:revalidationOutcomes.UNCONFIRMED,runId:r.reservationId,
    runtimeVersion:runtime,due:r.nextCheckAt,retry:failure};
  function hourly(key:string,due:string) {
    const checked=new Date(+at(due)-revalidationIntervalMs);
    return {id:key,due:at(due).toISOString(),outcome:revalidationOutcomes.VERIFIED,
      attempted:new Date(+checked-5000),completedAt:checked};
  }
  const a=hourly("a","15:09:43"),b=hourly("b","15:09:49");
  const order=(rows:Parameters<typeof orderSimulatorRevalidations>[1],clock=tick)=>
    orderSimulatorRevalidations(rows.map(r=>({id:r.id,course:{stateCode:r.id==="ct"?"CT":"PA"}})),rows,clock).map(c=>c.id);
  expect(order([a,b,retry])).toEqual([id,"a","b"]);
  expect(order([a,b,retry],at("15:16:57"))).toEqual(["a","b",id]);
  expect(order([a,b,retry],at("15:19:43"))).toEqual(["a",id,"b"]);
  expect(order([a,b,hourly("ct","15:09:47"),retry])).toEqual(["a","ct",id,"b"]);
  expect(order([a,b,{...retry,retry:{...failure,observations:[pair[0],{...pair[1],status:"VERIFIED",reason:undefined,starts:21}]}}]))
    .toEqual([id,"a","b"]);
  for(const changed of [{...retry,runId:"different"},{...retry,runtimeVersion:"c".repeat(40)},
    ...[{failureCount:2},{observations:pair.slice(1)},{observations:[pair[0],pair[0]]},
      {observations:[pair[0],{...pair[1],status:"REJECTED",reason:"PUBLIC_ACCESS_CHANGED"}]},
      {observations:[pair[0],{...pair[1],reason:"CAPACITY_BUSY"}]},
      {observations:[pair[0],{...pair[1],date:"2027-01-02"}]}].map(change=>({...retry,retry:{...failure,...change}}))])
    expect(order([a,b,changed])).toEqual(["a","b",id]);
});
it("limits detached eligibility and claims one exact current venue reservation",async()=>{
  expect(simulatorRevalidationScope([id],now)).toMatchObject({monitoringState:"HEALTHY",publicCalendar:null,
    simulatorSupportIncident:{status:"RESOLVED"},preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},observationToken:null});
  const claimed=await reserveSimulatorRevalidation([id],runtime);
  expect(claimed?.reservation).toMatchObject({offeringId:id,revision:4,transport:"DIRECT_PUBLIC",scheduled:true});
  expect(m.offerUpdate).not.toHaveBeenCalled();
  m.run.mockResolvedValue({id:claimed!.reservation.reservationId,status:"RUNNING",audit:claimed!.reservation});
  expect(await reserveSimulatorRevalidation([id],runtime)).toBeNull();
  expect(m.create).toHaveBeenCalledTimes(1);
});
it("excludes conflicting ownership and respects the persisted next check",async()=>{
  m.owned.mockResolvedValue(true);
  expect(await reserveSimulatorRevalidation([id],runtime)).toBeNull();
  m.owned.mockResolvedValue(false);const f=fixture();
  const audit={...f.reservation,checkedAt:now.toISOString(),outcome:"VERIFIED",observations:observations(f)};
  m.run.mockResolvedValue({id:"prior",status:"COMPLETED",audit});
  expect(await reserveSimulatorRevalidation([id],runtime)).toBeNull();
  expect(m.create).not.toHaveBeenCalled();
  expect(revalidationBackoff(1)).toBe(15*60000);expect(revalidationBackoff(6)).toBe(revalidationIntervalMs);
});
it("leaves no reservation after the caller's watchdog budget is exhausted",async()=>{
  expect(canStartSimulatorRevalidation(45000)).toBe(true);
  expect(canStartSimulatorRevalidation(45001)).toBe(false);
  expect(revalidationReadStopMs).toBe(270000);
  expect(await reserveSimulatorRevalidation([id],runtime,()=>false)).toBeNull();
  const guard=vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  expect(await reserveSimulatorRevalidation([id],runtime,guard)).toBeNull();
  expect(m.create).not.toHaveBeenCalled();
});
function abandoned(minutesAgo:number, failureCount=0) {
  const deadline=+now-minutesAgo*60000;
  const audit={...fixture().reservation,deadlineAt:new Date(deadline).toISOString(),failureCount};
  return {id:audit.reservationId,status:"RUNNING",audit,startedAt:new Date(deadline-300000),
    completedAt:null,runtimeVersion:audit.runtime,outcome:"revalidation_reserved"};
}
it.each(["before insert","during insert","probe failed","out of time"])("rejects the whole claim transaction if the checkout changes (%s)",async phase=>{
  let elapsed=5000;
  const local=vi.fn((expected:string)=>{
    expect(expected).toBe(runtime);
    if(phase==="probe failed")throw Error("Git unavailable");
    if(phase==="out of time")elapsed=45001;
    return phase==="out of time" || (phase==="during insert" && !m.create.mock.calls.length);
  });
  await expect(reserveScheduledSimulatorRevalidation([id],runtime,async()=>runtime,local,()=>elapsed))
    .rejects.toThrow(phase==="probe failed"?"Git unavailable":"Revalidation claim changed");
  expect(m.create).toHaveBeenCalledTimes(phase==="during insert"?1:0);
  expect(m.committed).not.toHaveBeenCalled();
  expect(m.offerUpdate).not.toHaveBeenCalled();
  expect(m.availability).not.toHaveBeenCalled();
});
it("commits one claim only after checking the same local release on both sides of the insert",async()=>{
  const local=vi.fn((expected:string)=>expected===runtime);
  const result=await reserveScheduledSimulatorRevalidation([id],runtime,async()=>runtime,local,()=>1500);
  expect(result?.reservation.runtime).toBe(runtime);
  expect(local).toHaveBeenCalledTimes(2);
  const [before,after]=local.mock.invocationCallOrder;
  expect(before).toBeLessThan(m.create.mock.invocationCallOrder[0]);
  expect(m.create.mock.invocationCallOrder[0]).toBeLessThan(after);
  expect(after).toBeLessThan(m.committed.mock.invocationCallOrder[0]);
});
it("rechecks the checkout under the lock when a timed second scan becomes eligible",async()=>{
  const old=abandoned(15-22/60);
  m.run.mockResolvedValue(old);
  let elapsed=5000;
  const wait=vi.fn(async(ms:number)=>{
    elapsed+=ms;
    m.run.mockResolvedValue({...old,...m.update.mock.calls[0][0].data});
    m.raw.mockResolvedValue([{now:new Date(+now+ms)}]);
  });
  const release=vi.fn(async()=>runtime);
  await expect(reserveScheduledSimulatorRevalidation([id],runtime,release,()=>false,()=>elapsed,wait))
    .rejects.toThrow("Revalidation claim changed");
  expect(wait).toHaveBeenCalledExactlyOnceWith(22000);
  expect(release).toHaveBeenCalledOnce();
  expect(m.create).not.toHaveBeenCalled();
});
it("waits only for the remaining cooldown after finding an abandoned reservation",async()=>{
  m.run.mockResolvedValue(abandoned(5));
  expect(await reserveSimulatorRevalidation([id],runtime)).toBeNull();
  expect(m.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    outcome:revalidationOutcomes.UNCONFIRMED,status:"COMPLETED",audit:expect.objectContaining({reason:"RESERVATION_EXPIRED",observations:[],
      nextCheckAt:new Date(+now+10*60000).toISOString()}),
  })}));
  expect(m.create).not.toHaveBeenCalled();expect(m.offerUpdate).not.toHaveBeenCalled();
});
it("wakes for a cooldown missed by 22 seconds and requires a fresh claim on the new release",async()=>{
  const old=abandoned(15-22/60),next="b".repeat(40),release=vi.fn(async()=>next);
  const hash="c".repeat(64),offering={...fixture().offering,activeAccessRecipeId:"method",providerFamilyKey:null};
  m.offer.mockResolvedValue(offering);
  m.recipe.mockResolvedValue({record:{id:"method",hash},recipe:{engine:"EXISTING_ADAPTER",adapter:{family:"PLAYBYPOINT"}}});
  m.run.mockResolvedValue({...old,audit:{...old.audit,recipeId:"method",recipeHash:hash,transport:"LOCAL_RECIPE",
    adjacentDays:true,sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering)}});
  let elapsed=5000;
  const wait=vi.fn(async(ms:number)=>{
    expect(m.create).not.toHaveBeenCalled();
    const data=m.update.mock.calls[0][0].data;
    expect(data.audit).toMatchObject({reason:"RESERVATION_EXPIRED",observations:[],nextCheckAt:new Date(+now+22000).toISOString()});
    elapsed+=ms;
    m.run.mockResolvedValue({...old,...data});
    m.raw.mockResolvedValue([{now:new Date(+now+ms)}]);
  });
  const fresh=await reserveScheduledSimulatorRevalidation([id],next,release,sha=>sha===next,()=>elapsed,wait);
  expect(wait).toHaveBeenCalledExactlyOnceWith(22000);
  expect(release).toHaveBeenCalledOnce();
  expect(fresh?.reservation).toMatchObject({runtime:next,failureCount:1,transport:"LOCAL_RECIPE",adjacentDays:true,
    recipeId:"method",recipeHash:hash,deadlineAt:new Date(+now+22000+300000).toISOString()});
  expect(fresh?.reservation.reservationId).not.toBe(old.id);
  expect(m.create).toHaveBeenCalledOnce();expect(m.offerUpdate).not.toHaveBeenCalled();
});
it("takes another eligible venue before waiting and leaves its check budget intact",async()=>{
  const second="c"+"2".repeat(24),wait=vi.fn(async()=>{});
  m.offerList.mockResolvedValueOnce([{id,course:{stateCode:"CT"}},{id:second,course:{stateCode:"MA"}}]);
  m.raw.mockResolvedValueOnce([]);
  m.run.mockResolvedValueOnce(abandoned(15-22/60));
  m.offer.mockResolvedValueOnce(fixture().offering).mockResolvedValueOnce({...fixture().offering,id:second});
  const fresh=await reserveScheduledSimulatorRevalidation([id,second],runtime,async()=>runtime,sha=>sha===runtime,()=>5000,wait);
  expect(fresh?.reservation.offeringId).toBe(second);
  expect(wait).not.toHaveBeenCalled();
  expect(m.create).toHaveBeenCalledOnce();
});
it.each(["too late","overslept","release changed","new owner","early timer","budget spent checking release"])("does not start a second check when %s",async reason=>{
  const old=abandoned(15-22/60);
  m.run.mockResolvedValue(old);
  let elapsed=reason==="too late"?24000:5000;
  const wait=vi.fn(async()=>{
    const data=m.update.mock.calls[0][0].data;
    m.run.mockResolvedValue({...old,...data});
    if(reason==="new owner") m.owned.mockResolvedValue(true);
    elapsed=reason==="overslept"?46000:27000;
    if(reason!=="early timer") m.raw.mockResolvedValue([{now:new Date(+now+22000)}]);
  });
  const release=vi.fn(async()=>{
    if(reason==="budget spent checking release") elapsed=45001;
    return reason==="release changed"?"b".repeat(40):runtime;
  });
  expect(await reserveScheduledSimulatorRevalidation([id],runtime,release,()=>true,()=>elapsed,wait)).toBeNull();
  expect(wait).toHaveBeenCalledTimes(reason==="too late"?0:1);
  expect(m.create).not.toHaveBeenCalled();
  expect(m.offerUpdate).not.toHaveBeenCalled();
});
it("lets a new release start a fresh pair when the cooldown already elapsed before discovery",async()=>{
  const old=abandoned(25),next="b".repeat(40);
  m.run.mockResolvedValue(old);
  const current=await reserveSimulatorRevalidation([id],next);
  expect(m.update).toHaveBeenCalledWith(expect.objectContaining({
    where:{id:old.id,status:"RUNNING",outcome:"revalidation_reserved",runtimeVersion:runtime},
    data:expect.objectContaining({completedAt:now,audit:expect.objectContaining({observations:[],
      nextCheckAt:now.toISOString(),checkedAt:now.toISOString(),reason:"RESERVATION_EXPIRED",failureCount:1})})}));
  expect(current?.reservation).toMatchObject({offeringId:id,runtime:next,failureCount:1,
    deadlineAt:new Date(+now+300000).toISOString()});
  expect(current?.reservation.reservationId).not.toBe(old.id);
  expect(m.create).toHaveBeenCalledTimes(1);
  // The original worker finishes late. It can no longer settle its expired claim.
  m.run.mockResolvedValue(null);
  expect(await settleSimulatorRevalidation(old.audit,observations())).toEqual({outcome:"SUPERSEDED"});
  expect(m.update).toHaveBeenCalledTimes(1);expect(m.offerUpdate).not.toHaveBeenCalled();
});
it("keeps the original clock even if the old worker returns after expiry",async()=>{
  const old=abandoned(12,1);
  m.run.mockResolvedValue(old);
  expect(await settleSimulatorRevalidation(old.audit,observations())).toEqual({outcome:"SUPERSEDED"});
  expect(m.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    audit:expect.objectContaining({reason:"RESERVATION_EXPIRED",observations:[],failureCount:2,
      nextCheckAt:new Date(+now+18*60000).toISOString()})})}));
  expect(m.offerUpdate).not.toHaveBeenCalled();
});
it("preserves an active lease or a mismatched receipt and never steals a claim",async()=>{
  const old=abandoned(25);
  for(const row of [abandoned(-1),{...old,id:"other"},{...old,startedAt:now},{...old,runtimeVersion:"b".repeat(40)},
    {...old,completedAt:now},{...old,outcome:"not_reserved"},{...old,audit:{...old.audit,offeringId:"another"}}]) {
    m.run.mockResolvedValue(row);
    expect(await reserveSimulatorRevalidation([id],runtime)).toBeNull();
  }
  expect(m.create).not.toHaveBeenCalled();expect(m.update).not.toHaveBeenCalled();
});
it("settles an expired job but skips replacement when the worker runs out of time",async()=>{
  m.run.mockResolvedValue(abandoned(25));
  const budget=vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
  expect(await reserveSimulatorRevalidation([id],runtime,budget)).toBeNull();
  expect(m.update).toHaveBeenCalledTimes(1);expect(m.create).not.toHaveBeenCalled();
});
it("accepts a complete sold-out public read only after current provider identity verification",async()=>{
  const f=fixture();
  expect(await verifySimulatorRevalidationProvider(f.current,{now:()=>now})).toMatchObject({status:"VERIFIED",starts:0,offeringId:id});
  expect(m.configuration).toHaveBeenCalledOnce();expect(m.availability).toHaveBeenCalledOnce();
  m.configuration.mockResolvedValue(null);
  expect(await verifySimulatorRevalidationProvider(f.current,{now:()=>now})).toMatchObject({status:"UNCONFIRMED"});
});
it("separates capacity/transport ambiguity from a verified provider identity change",async()=>{
  const f=fixture();m.lease.mockResolvedValueOnce({acquired:false});
  expect(await verifySimulatorRevalidationProvider(f.current,{now:()=>now})).toMatchObject({status:"UNCONFIRMED",reason:"CAPACITY_BUSY"});
  m.configuration.mockResolvedValue({venueName:"Different Venue",configuration:{ownerKey:"a926d51c",timeZone:"America/New_York",rentals:[]}});
  expect(await verifySimulatorRevalidationProvider(f.current,{now:()=>now})).toMatchObject({status:"REJECTED",reason:"PROVIDER_CONFIG_CHANGED"});
  m.configuration.mockRejectedValue(new SimulatorAvailabilityError("SCHEMA_CHANGED","unparsed landing"));
  expect(await verifySimulatorRevalidationProvider(f.current,{now:()=>now})).toMatchObject({status:"UNCONFIRMED"});
});
it("allows the full public USchedule date pagination within a bounded request budget",async()=>{
  const f=fixture(),bookingUrl="https://clients.uschedule.com/birdiebay/booking",evidenceUrl="https://www.birdiebayindoorgolf.com/";
  const offering={...f.current.offering,bookingUrl,evidenceUrl,providerFamilyKey:"USCHEDULE",
    providerMetadata:{tenant:"birdiebay",serviceName:"Hourly Simulator Rental",serviceId:"991"},
    course:{...f.current.offering.course,name:"18 Shots Golf at Birdie Bay Indoor Golf",website:"https://18shotsgolf.com/",
      address:"10706 NW Lakeshore Ave Ste 104, Vancouver, WA 98685, USA",timeZone:"America/Los_Angeles"}};
  const current={...f.current,offering,reservation:{...f.reservation,sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering)}};
  m.landing.mockResolvedValue({finalUrl:evidenceUrl,html:'<p>Birdie Bay Indoor Golf Sean Lanyi 10706 NW Lakeshore Ave, Suite 104, Vancouver, WA 98685</p><a href="'+bookingUrl+'">Book a Bay</a>'});
  const fetchImpl=vi.fn().mockResolvedValue({});
  const result=(pages:number,productId:string)=>async (_:unknown,read:typeof fetch)=>{
    for(let n=0;n<pages;n++) await read(bookingUrl);
    return {complete:true,observedAt:now,slots:[{bookingUrl,offeringId:id,productId,resourceId:"ANY",
      startsAt:new Date("2027-01-02T18:00:00Z"),endsAt:new Date("2027-01-02T19:00:00Z")}]};
  };
  m.availability.mockImplementationOnce(result(13,"991")).mockImplementationOnce(result(13,"992")).mockImplementationOnce(result(41,"991"));
  const read=()=>verifySimulatorRevalidationProvider(current,{now:()=>now,fetchImpl});
  expect(await read()).toMatchObject({status:"VERIFIED",starts:1});
  expect(await read()).toMatchObject({status:"UNCONFIRMED"});
  expect(await read()).toMatchObject({status:"UNCONFIRMED"});
  expect(fetchImpl).toHaveBeenCalledTimes(13+13+40);
});
function methuenFixture() {
  const f=fixture(),offering={...f.offering,bookingUrl:"https://xgolfmethuen.as.me/schedule/0126eb1b",
    evidenceUrl:"https://xgolfmethuen.as.me/schedule/0126eb1b",providerMetadata:{ownerKey:"0126eb1b",rentalProductIds:["95403355"]},
    course:{...f.offering.course,name:"X-Golf Methuen Indoor Golf & Bar",website:"https://playxgolf.com/locations/methuen/"}};
  const reservation={...f.reservation,sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering)};
  m.configuration.mockResolvedValue({venueName:"X-Golf Methuen",configuration:{ownerKey:"0126eb1b",timeZone:"America/New_York",
    rentals:[{id:"95403355",durationMinutes:60}]}});
  return {...f,offering,reservation,current:{...f.current,offering,reservation}};
}
it("preserves Methuen's certified short provider name with the unchanged tenant and one-hour service",async()=>{
  const f=methuenFixture();
  expect(await verifySimulatorRevalidationProvider(f.current as unknown as Parameters<typeof verifySimulatorRevalidationProvider>[0],{now:()=>now}))
    .toMatchObject({status:"VERIFIED",starts:0});
  expect(m.availability).toHaveBeenCalledWith(expect.objectContaining({offering:expect.objectContaining({
    bookingUrl:f.offering.bookingUrl,providerMetadata:{ownerKey:"0126eb1b",rentalProductIds:["95403355"]},
  }),durationMinutes:60}),expect.any(Function));
});
it("keeps exact X-Golf Burlington names valid without introducing a suffix rule there",async()=>{
  const f=fixture(),offering={...f.offering,bookingUrl:"https://indoorgolfburlington.as.me/schedule/f62b3e96",
    evidenceUrl:"https://playxgolf.com/locations/burlington/",providerMetadata:{ownerKey:"f62b3e96",rentalProductIds:["123"]},
    course:{...f.offering.course,name:"X-Golf Burlington",website:"https://playxgolf.com/locations/burlington/"}};
  m.configuration.mockResolvedValue({venueName:"X-Golf Burlington",configuration:{ownerKey:"f62b3e96",timeZone:"America/New_York",
    rentals:[{id:"123",durationMinutes:60}]}});
  const current={...f.current,offering,reservation:{...f.reservation,sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering)}};
  expect(await verifySimulatorRevalidationProvider(current as unknown as Parameters<typeof verifySimulatorRevalidationProvider>[0],{now:()=>now}))
    .toMatchObject({status:"VERIFIED"});
});
it("never promotes a name-only or uncertain Acuity signal into a regression",async()=>{
  const f=methuenFixture(),read=()=>verifySimulatorRevalidationProvider(f.current as unknown as Parameters<typeof verifySimulatorRevalidationProvider>[0],{now:()=>now});
  m.lease.mockResolvedValueOnce({acquired:false});
  expect(await read()).toMatchObject({status:"UNCONFIRMED",reason:"CAPACITY_BUSY"});
  for(const code of ["SCHEMA_CHANGED","INVALID_SOURCE","PUBLIC_SESSION_REQUIRED"] as const) {
    m.availability.mockRejectedValueOnce(new SimulatorAvailabilityError(code,"uncertain availability"));
    expect(await read()).toMatchObject({status:"UNCONFIRMED",reason:"PROVIDER_UNCONFIRMED"});
  }
  m.configuration.mockResolvedValue({venueName:"Another Display Name",configuration:{ownerKey:"0126eb1b",timeZone:"America/New_York",
    rentals:[{id:"95403355",durationMinutes:60}]}});
  expect(await read()).toMatchObject({status:"UNCONFIRMED"});
});
it("requires the actual certified product, timezone and tenant and cannot borrow the suffix across locations",async()=>{
  const f=methuenFixture(),read=()=>verifySimulatorRevalidationProvider(f.current as unknown as Parameters<typeof verifySimulatorRevalidationProvider>[0],{now:()=>now});
  for(const patch of [{ownerKey:"other123"},{timeZone:"America/Chicago"},{rentals:[{id:"95403355",durationMinutes:90}]},
    {rentals:[{id:"99999999",durationMinutes:60}]}]) {
    m.configuration.mockResolvedValue({venueName:"X-Golf Methuen",configuration:{ownerKey:"0126eb1b",timeZone:"America/New_York",
      rentals:[{id:"95403355",durationMinutes:60}],...patch}});
    expect(await read()).toMatchObject({status:"REJECTED",reason:"PROVIDER_CONFIG_CHANGED"});
  }
  m.configuration.mockResolvedValue({venueName:"X-Golf Methuen",configuration:{ownerKey:"0126eb1b",timeZone:"America/New_York",rentals:[{id:"95403355",durationMinutes:60}]}});
  const wrong={...f.current,offering:{...f.offering,course:{...f.offering.course,website:"https://playxgolf.com/locations/burlington/"}}};
  expect(await verifySimulatorRevalidationProvider(wrong as unknown as Parameters<typeof verifySimulatorRevalidationProvider>[0],{now:()=>now}))
    .toMatchObject({status:"UNCONFIRMED"});
});
it.each(["VERIFIED","UNCONFIRMED","REJECTED"] as const)("records %s recurrence without creating new recovery credit",async status=>{
  const f=fixture(),proof=observations(f,status);
  m.run.mockResolvedValue({audit:f.reservation});
  const result=await settleSimulatorRevalidation(f.reservation,proof);
  expect(result.outcome).toBe(status==="VERIFIED"?"VERIFIED":status==="REJECTED"?"REGRESSION":"UNCONFIRMED");
  expect(m.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:"COMPLETED",
    outcome:revalidationOutcomes[status==="VERIFIED"?"VERIFIED":status==="REJECTED"?"REGRESSION":"UNCONFIRMED"]})}));
  if(status==="REJECTED") {expect(m.offerUpdate).toHaveBeenCalledOnce();expect(m.reconcile).toHaveBeenCalledOnce();}
  else {expect(m.offerUpdate).not.toHaveBeenCalled();expect(m.reconcile).not.toHaveBeenCalled();}
});
it("does not reopen mixed evidence, duplicate observations or superseded source/demand",async()=>{
  const f=fixture(),pair=observations(f,"REJECTED");m.run.mockResolvedValue({audit:f.reservation});
  expect((await settleSimulatorRevalidation(f.reservation,[pair[0],{...pair[1],status:"UNCONFIRMED"}])).outcome).toBe("UNCONFIRMED");
  expect((await settleSimulatorRevalidation(f.reservation,[pair[0],pair[0]])).outcome).toBe("UNCONFIRMED");
  m.offer.mockResolvedValue(null);
  expect((await settleSimulatorRevalidation(f.reservation,pair)).outcome).toBe("SUPERSEDED");
  expect(m.offerUpdate).not.toHaveBeenCalled();expect(m.reconcile).not.toHaveBeenCalled();
});
it("reports freshness by source and immutable method instead of ordinary observation revisions",()=>{
  const f=fixture(),audit=revalidationReceiptSchema.parse({...f.reservation,checkedAt:now.toISOString(),outcome:"VERIFIED",observations:observations(f)});
  const run={status:"COMPLETED",outcome:revalidationOutcomes.VERIFIED,runtimeVersion:runtime,completedAt:now,audit};
  const current={...f.offering,monitoringRevision:20} as unknown as Parameters<typeof currentSimulatorRevalidation>[1];
  expect(currentSimulatorRevalidation(run,current,now)?.expiresAt).toEqual(new Date(+now-2000+revalidationMaxAgeMs));
  for(const change of [{providerMetadata:{changed:true}},{activeAccessRecipeId:"changed"},{lastFailureAt:now},
    {course:{...f.offering.course,updatedAt:now}}]) expect(currentSimulatorRevalidation(run,{...current,...change},now)).toBeNull();
  expect(currentSimulatorRevalidation(run,current,new Date(+now+revalidationMaxAgeMs))).toBeNull();
});
it("keeps recipe revalidation on the saved method and permits a fully proved EMPTY result",async()=>{
  const f=fixture(),hash="b".repeat(64),r={...f.reservation,recipeId:"method",recipeHash:hash,transport:"LOCAL_RECIPE" as const,adjacentDays:true};
  const current={...f.current,offering:{...f.current.offering,activeAccessRecipeId:"method"},active:{record:{id:"method",hash},recipe:{engine:"EXISTING_ADAPTER",adapter:{family:"PLAYBYPOINT"}},trustedContext:{}},reservation:r};
  const execute=vi.fn().mockResolvedValue({status:"EMPTY",complete:true,sourceUrl:f.offering.bookingUrl,observedAt:now.toISOString(),slots:[],
    evidence:{recipeHash:hash,venueVerified:true,dateVerified:true,capacityVerified:true,durationVerified:true,completeVerified:true}});
  const result=await observeSimulatorRevalidationRecipe(current as unknown as Parameters<typeof observeSimulatorRevalidationRecipe>[0],true,{execute,now:()=>now});
  expect(result).toMatchObject({status:"VERIFIED",starts:0,date:"2027-01-03"});
  expect(execute).toHaveBeenCalledWith(current.active.recipe,expect.objectContaining({date:"2027-01-03",durationMinutes:60}),expect.objectContaining({requestLease:m.lease}));
  expect(validRevalidationPair(r,[result,result],now)).toBeNull();
});
it("matches each numbered public bay to the saved facility, resource and start without a service ID",async()=>{
  const f=fixture(),hash="b".repeat(64);
  const r={...f.reservation,recipeId:"method",recipeHash:hash,transport:"LOCAL_RECIPE",adjacentDays:true};
  const current={...f.current,offering:{...f.current.offering,activeAccessRecipeId:"method"},active:{record:{id:"method",hash},
    recipe:{engine:"EXISTING_ADAPTER",adapter:{family:"PLAYBYPOINT",facilityId:"784",resources:[{id:"142"}]}},trustedContext:{}},reservation:r};
  const startsAt="2027-01-02T15:00:00.000Z",slot={resourceId:"142",sourceId:"playbypoint-784-142-"+startsAt,
    startsAt,endsAt:"2027-01-02T16:00:00.000Z",bookingUrl:f.offering.bookingUrl,availableSpots:1,capacity:null};
  const check=(observation:typeof slot)=>observeSimulatorRevalidationRecipe(current as unknown as Parameters<typeof observeSimulatorRevalidationRecipe>[0],
    false,{now:()=>now,execute:vi.fn().mockResolvedValue({status:"AVAILABLE",complete:true,sourceUrl:f.offering.bookingUrl,
      observedAt:now.toISOString(),slots:[observation],evidence:{recipeHash:hash,venueVerified:true,dateVerified:true,
        capacityVerified:true,durationVerified:true,completeVerified:true}})});
  expect(await check(slot)).toMatchObject({status:"VERIFIED",starts:1});
  const log=vi.fn();
  const incomplete=async(reason:string)=>observeSimulatorRevalidationRecipe(current as unknown as Parameters<typeof observeSimulatorRevalidationRecipe>[0],
    false,{now:()=>now,onIncompleteGrid:log,execute:vi.fn().mockResolvedValue({status:"INCOMPLETE",complete:false,
      sourceUrl:f.offering.bookingUrl,observedAt:now.toISOString(),slots:[],evidence:{recipeHash:hash,reason,venueVerified:false,
        dateVerified:false,capacityVerified:false,durationVerified:false,completeVerified:false}})});
  expect(await incomplete("PLAYBYPOINT_CLIENT_UNVERIFIED")).toMatchObject({status:"UNCONFIRMED",starts:0,reason:"PROVIDER_UNCONFIRMED"});
  expect(log).toHaveBeenCalledWith({category:"CLIENT_UNVERIFIED",totalMs:0,budgetMs:85000});
  await incomplete("PRIVATE_URL?token=private");
  expect(log).toHaveBeenCalledWith({category:"INCOMPLETE",totalMs:0,budgetMs:85000});
  expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  for(const other of [{...slot,sourceId:"playbypoint-785-142-"+startsAt},{...slot,resourceId:"143",sourceId:"playbypoint-784-143-"+startsAt},
    {...slot,startsAt:"2027-01-02T15:30:00.000Z",endsAt:"2027-01-02T16:30:00.000Z"}])
    expect(await check(other)).toMatchObject({status:"UNCONFIRMED"});
});
it("revalidates the saved MINDBODY appointment grid on one date and its established daytime window",async()=>{
  const f=fixture(),hash="b".repeat(64),booking="https://clients.mindbodyonline.com/classic/ws?studioid=12345&stype=-9";
  const offering={...f.current.offering,bookingUrl:booking,activeAccessRecipeId:"method",providerFamilyKey:null};
  const r={...f.reservation,sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering),recipeId:"method",recipeHash:hash,
    transport:"LOCAL_RECIPE" as const,adjacentDays:false};
  const current={offering,active:{record:{id:"method",hash},recipe:{engine:"EXISTING_ADAPTER",adapter:{family:"MINDBODY",
    protocol:"CLASSIC_APPOINTMENT_GRID",studioId:"12345",durationMinutes:60}},trustedContext:{}},reservation:r};
  const execute=vi.fn().mockResolvedValue({status:"EMPTY",complete:true,sourceUrl:booking,observedAt:now.toISOString(),slots:[],
    evidence:{recipeHash:hash,venueVerified:true,dateVerified:true,capacityVerified:true,durationVerified:true,completeVerified:true}});
  expect(await observeSimulatorRevalidationRecipe(current as unknown as Parameters<typeof observeSimulatorRevalidationRecipe>[0],true,{execute,now:()=>now}))
    .toMatchObject({status:"VERIFIED",starts:0,date:r.date});
  expect(execute).toHaveBeenCalledWith(current.active.recipe,expect.objectContaining({date:r.date,startTime:"10:00",endTime:"14:00",durationMinutes:60}),
    expect.objectContaining({deadlineAt:new Date(+now+120000),requestLease:m.lease}));
  const onIncompleteGrid=vi.fn();
  execute.mockResolvedValue({status:"INCOMPLETE",complete:false,sourceUrl:booking,observedAt:now.toISOString(),slots:[],
    evidence:{recipeHash:hash,venueVerified:false,dateVerified:false,capacityVerified:false,durationVerified:false,completeVerified:false,
      diagnostic:{code:"MINDBODY_NATIVE_CAPTURE_FAILURE",mindbodyReplay:{stage:"WAIT_GRID",pendingReads:67,elapsedMs:12000,
        rawBytes:1234,rawHtmlClosed:true}}}});
  const failed=await observeSimulatorRevalidationRecipe(current as unknown as Parameters<typeof observeSimulatorRevalidationRecipe>[0],
    false,{execute,now:()=>now,onIncompleteGrid});
  expect(onIncompleteGrid).toHaveBeenCalledWith({stage:"WAIT_GRID",pendingReads:67,elapsedMs:12000,
    category:"INCOMPLETE",totalMs:0,budgetMs:120000});
  expect(failed).toMatchObject({status:"UNCONFIRMED",starts:0,reason:"PROVIDER_UNCONFIRMED",date:r.date});
  expect(failed).not.toHaveProperty("stage");
  const target=current as unknown as Parameters<typeof observeSimulatorRevalidationRecipe>[0];
  const failure=async(ms:number)=>{
    const end=new Date(+now+ms);
    const clock=vi.fn().mockReturnValueOnce(now).mockReturnValue(end);
    execute.mockRejectedValueOnce(Error("secret-raw-message"));
    const outcome=await observeSimulatorRevalidationRecipe(target,false,{execute,now:clock,onIncompleteGrid});
    expect(outcome).toMatchObject({status:"UNCONFIRMED",reason:"PROVIDER_UNCONFIRMED",starts:0});
    return onIncompleteGrid.mock.calls.at(-1)![0];
  };
  expect(await failure(31000)).toEqual({category:"EXCEPTION",totalMs:31000,budgetMs:120000});
  expect(await failure(120003)).toEqual({category:"DEADLINE",totalMs:120003,budgetMs:120000});
  expect(JSON.stringify(onIncompleteGrid.mock.calls)).not.toContain("secret");
  onIncompleteGrid.mockImplementation(()=>{throw Error("logging unavailable");});
  await failure(1000);
});
it("lets a slow second Mindbody grid finish using only the same verified pair's spare time",async()=>{
  const f=fixture(),hash="b".repeat(64),booking="https://clients.mindbodyonline.com/classic/ws?studioid=12345&stype=-9";
  const offering={...f.offering,bookingUrl:booking,activeAccessRecipeId:"method",providerFamilyKey:null};
  const r={...f.reservation,sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering),recipeId:"method",recipeHash:hash,
    transport:"LOCAL_RECIPE" as const,adjacentDays:false};
  const current={offering,active:{record:{id:"method",hash},recipe:{engine:"EXISTING_ADAPTER",adapter:{family:"MINDBODY",
    protocol:"CLASSIC_APPOINTMENT_GRID",studioId:"12345",durationMinutes:60}},trustedContext:{}},reservation:r} as unknown as
    Parameters<typeof observeSimulatorRevalidationRecipe>[0];
  const t=(seconds:number)=>new Date(+now+seconds*1000);
  let clock=now;
  const execute=vi.fn(async (_recipe:unknown,_window:unknown,config:{deadlineAt:Date;mindbodySecondRead?:true})=>{
    const finish=+clock===+now?t(81):new Date(+clock+150000);
    if(finish>=config.deadlineAt) throw Error("DEADLINE_EXCEEDED");
    clock=finish;
    return {status:"EMPTY",complete:true,sourceUrl:booking,observedAt:clock.toISOString(),slots:[],
      evidence:{recipeHash:hash,venueVerified:true,dateVerified:true,capacityVerified:true,durationVerified:true,completeVerified:true}};
  });
  const run=(second:boolean,firstRead?:ReturnType<typeof unconfirmedRevalidation>,deadlineAt=t(270))=>
    observeSimulatorRevalidationRecipe(current,second,{execute:execute as unknown as typeof import("../course-discovery/executor").executeAccessRecipe,
      firstRead,now:()=>clock,deadlineAt});
  const last=()=>execute.mock.calls.at(-1)![2];
  const first=await run(false);
  expect(last().deadlineAt).toEqual(t(120));
  expect(last().mindbodySecondRead).toBeUndefined();
  const second=await run(true,first);
  expect(last()).toMatchObject({deadlineAt:t(240),mindbodySecondRead:true});
  expect(validRevalidationPair(r,[first,second],clock)?.map(x=>x.status)).toEqual(["VERIFIED","VERIFIED"]);
  expect(clock).toEqual(t(231));
  clock=t(90);
  expect((await run(true,first)).status).toBe("UNCONFIRMED");
  expect(last().deadlineAt).toEqual(t(240));
  clock=t(115);
  await run(true,first);
  expect(last().deadlineAt).toEqual(t(240));
  clock=t(128);
  await run(true,first);
  expect(last().deadlineAt).toEqual(t(240));
  for(const observedAt of [t(100),t(241)]) {
    clock=t(128);
    execute.mockImplementationOnce(async()=>{
      clock=new Date(Math.max(+clock,+observedAt));
      return {status:"EMPTY",complete:true,sourceUrl:booking,observedAt:observedAt.toISOString(),slots:[],
        evidence:{recipeHash:hash,venueVerified:true,dateVerified:true,capacityVerified:true,durationVerified:true,completeVerified:true}};
    });
    expect((await run(true,first)).status).toBe("UNCONFIRMED");
  }
  clock=t(93);
  expect((await run(true,first,t(211))).status).toBe("UNCONFIRMED");
  expect(last().deadlineAt).toEqual(t(211));
  expect(last().mindbodySecondRead).toBeUndefined();
  for(const other of [undefined,{...first,reservationId:"stale"},{...first,recipeHash:"e".repeat(64)},
    {...first,status:"UNCONFIRMED" as const},{...first,observedAt:t(100).toISOString()},
    {...first,observedAt:t(-1).toISOString()},{...first,date:"2027-01-06"}]) {
    expect((await run(true,other)).status).toBe("UNCONFIRMED");
    expect(last().deadlineAt).toEqual(t(213));
    expect(last().mindbodySecondRead).toBeUndefined();
  }
  const count=execute.mock.calls.length;
  expect(await run(true,first,t(93))).toMatchObject({status:"UNCONFIRMED",reason:"RESERVATION_EXPIRED"});
  expect(execute).toHaveBeenCalledTimes(count);
});

it("admits only the current immutable one-hour MINDBODY classic configuration",async()=>{
  const f=fixture(),offering={...f.offering,bookingUrl:"https://clients.mindbodyonline.com/classic/ws?studioid=12345&stype=-9",
    activeAccessRecipeId:"method",providerFamilyKey:null};
  m.offer.mockResolvedValue(offering);
  const adapter={family:"MINDBODY",protocol:"CLASSIC_APPOINTMENT_GRID",studioId:"12345",durationMinutes:60};
  m.recipe.mockResolvedValue({record:{id:"method",hash:"b".repeat(64)},recipe:{engine:"EXISTING_ADAPTER",adapter}});
  expect((await reserveSimulatorRevalidation([id],runtime))?.reservation).toMatchObject({transport:"LOCAL_RECIPE",adjacentDays:false,date:"2026-12-31"});
  for(const patch of [{durationMinutes:90},{studioId:"999"},{protocol:"UNREVIEWED"}]) {
    m.recipe.mockResolvedValue({record:{id:"method",hash:"b".repeat(64)},recipe:{engine:"EXISTING_ADAPTER",adapter:{...adapter,...patch}}});
    expect(await reserveSimulatorRevalidation([id],runtime)).toBeNull();
  }
});

it("switches a detached appointment check once after a failed pair and retains a working alternate",async()=>{
  const f=fixture(),hash="b".repeat(64),offering={...f.offering,activeAccessRecipeId:"method",providerFamilyKey:null,
    bookingUrl:"https://clients.mindbodyonline.com/classic/ws?studioid=12345&stype=-9"};
  m.offer.mockResolvedValue(offering);
  const adapter={family:"MINDBODY",protocol:"CLASSIC_APPOINTMENT_GRID",studioId:"12345",durationMinutes:60};
  m.recipe.mockResolvedValue({record:{id:"method",hash},recipe:{engine:"EXISTING_ADAPTER",adapter}});
  const base="2026-12-31",alternate="2027-01-01";
  function previous(date:string,verified=false,age=3600000) {
    const completedAt=new Date(+now-age);
    const r={...f.reservation,date,recipeId:"method",recipeHash:hash,sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering),
      transport:"LOCAL_RECIPE" as const,deadlineAt:new Date(+completedAt+60000).toISOString(),nextCheckAt:now.toISOString()};
    const outcome=verified?"VERIFIED":"UNCONFIRMED";
    const reason=verified?undefined:"PROVIDER_UNCONFIRMED";
    const observations=[-2000,-1000].map(offset=>({...unconfirmedRevalidation(r,date,"PROVIDER_UNCONFIRMED",new Date(+completedAt+offset)),
      status:outcome,reason,starts:verified?23:0}));
    return {id:r.reservationId,status:"COMPLETED",runtimeVersion:r.runtime,completedAt,outcome:revalidationOutcomes[outcome],
      audit:{...r,outcome,reason,checkedAt:completedAt.toISOString(),observations}};
  }
  const failed=previous(base);
  m.run.mockResolvedValue({...failed,audit:{...failed.audit,nextCheckAt:new Date(+now+100).toISOString()}});
  expect(await reserveSimulatorRevalidation([id],runtime)).toBeNull();
  for (const prior of [failed,previous(alternate,true)]) {
    m.run.mockResolvedValue(prior);
    const next=await reserveSimulatorRevalidation([id],"c".repeat(40));
    expect(next?.reservation).toMatchObject({date:alternate,adjacentDays:false,transport:"LOCAL_RECIPE"});
    expect(next?.reservation.reservationId).not.toBe(prior.id);
  }
  const partial=previous(alternate);
  const mixed={...partial.audit,failureCount:1,observations:partial.audit.observations.map((p,i)=>
    i?p:{...p,status:"VERIFIED",starts:24,reason:undefined})};
  for(const observations of [mixed.observations,mixed.observations.map((p,i)=>({...p,
    status:i?"VERIFIED":"UNCONFIRMED",starts:i?24:0,reason:i?undefined:"PROVIDER_UNCONFIRMED"}))]) {
    m.run.mockResolvedValue({...partial,audit:{...mixed,observations}});
    expect((await reserveSimulatorRevalidation([id],runtime))?.reservation.date).toBe(alternate);
  }
  for(const audit of [{...mixed,failureCount:2},{...mixed,observations:mixed.observations.map((p,i)=>
    i?{...p,status:"REJECTED",reason:"PUBLIC_ACCESS_CHANGED"}:p)}]) {
    m.run.mockResolvedValue({...partial,audit});
    expect((await reserveSimulatorRevalidation([id],runtime))?.reservation.date).toBe(base);
  }
  for (const prior of [previous(alternate),previous(base,true),previous(base,false,revalidationMaxAgeMs+1),
    {...failed,id:"different"},{...failed,audit:{...failed.audit,recipeHash:"e".repeat(64)}},
    {...failed,audit:{...failed.audit,observations:failed.audit.observations.slice(1)}},
    {...failed,audit:{...failed.audit,observations:failed.audit.observations.map(p=>({...p,reason:"CAPACITY_BUSY"}))}}]) {
    m.run.mockResolvedValue(prior);
    expect((await reserveSimulatorRevalidation([id],runtime))?.reservation.date).toBe(base);
  }
  expect(m.offerUpdate).not.toHaveBeenCalled();
  expect(m.incidentUpdate).not.toHaveBeenCalled();
});

it("keeps a proven appointment date through one expired lease and requires two new reads",async()=>{
  const f=fixture(),hash="b".repeat(64),offering={...f.offering,activeAccessRecipeId:"method",providerFamilyKey:null,
    bookingUrl:"https://clients.mindbodyonline.com/classic/ws?studioid=12345&stype=-9"};
  m.offer.mockResolvedValue(offering);
  const adapter={family:"MINDBODY",protocol:"CLASSIC_APPOINTMENT_GRID",studioId:"12345",durationMinutes:60};
  m.recipe.mockResolvedValue({record:{id:"method",hash},recipe:{engine:"EXISTING_ADAPTER",adapter}});
  const base="2026-12-31",alternate="2027-01-01",at=(minutes:number)=>new Date(+now+minutes*60000);
  const source={...f.reservation,date:alternate,transport:"LOCAL_RECIPE" as const,recipeId:"method",
    recipeHash:hash,sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering)};
  const reservation={...source,deadlineAt:at(-87).toISOString(),nextCheckAt:at(-30).toISOString()};
  const observations=[-91,-90].map(offset=>({
    ...unconfirmedRevalidation(reservation,alternate,"PROVIDER_UNCONFIRMED",at(offset)),status:"VERIFIED",reason:undefined,starts:24}));
  const proof={id:reservation.reservationId,status:"COMPLETED",runtimeVersion:runtime,startedAt:at(-92),
    completedAt:at(-90),outcome:revalidationOutcomes.VERIFIED,
    audit:{...reservation,checkedAt:at(-90).toISOString(),observations,outcome:"VERIFIED"}};
  const pause={...source,reservationId:"simulator-revalidation-"+randomUUID(),
    deadlineAt:at(-15).toISOString(),nextCheckAt:at(40).toISOString()};
  const active={id:pause.reservationId,status:"RUNNING",runtimeVersion:runtime,startedAt:at(-20),
    completedAt:null,outcome:"revalidation_reserved",audit:pause};
  const expired={...active,status:"COMPLETED",outcome:revalidationOutcomes.UNCONFIRMED,completedAt:at(-10),
    audit:{...pause,checkedAt:at(-10).toISOString(),observations:[],outcome:"UNCONFIRMED",
      reason:"RESERVATION_EXPIRED",nextCheckAt:now.toISOString(),failureCount:1}};
  const nextRuntime="d".repeat(40);
  const next=async(latest:unknown,previous:unknown)=>{
    m.run.mockReset().mockResolvedValueOnce(latest).mockResolvedValueOnce(previous);
    return (await reserveSimulatorRevalidation([id],nextRuntime))?.reservation;
  };
  for(const latest of [expired,active]) {
    const fresh=await next(latest,proof);
    expect(fresh).toMatchObject({date:alternate,runtime:nextRuntime,failureCount:1,adjacentDays:false});
    expect([proof.id,active.id]).not.toContain(fresh?.reservationId);
    expect(fresh).not.toHaveProperty("observations");
  }
  const stale={...proof,startedAt:at(-103),completedAt:at(-101),audit:{...proof.audit,
    deadlineAt:at(-98).toISOString(),checkedAt:at(-101).toISOString(),nextCheckAt:at(-41).toISOString(),
    observations:observations.map((p,i)=>({...p,observedAt:at(-102+i).toISOString()}))}};
  for(const previous of [null,expired,stale,{...proof,id:"foreign"},{...proof,runtimeVersion:nextRuntime},
      {...proof,startedAt:at(-91)},{...proof,audit:{...proof.audit,recipeHash:"e".repeat(64)}},
      {...proof,audit:{...proof.audit,sourceFingerprint:"2".repeat(64)}},
      {...proof,audit:{...proof.audit,courseUpdatedAt:at(-110).toISOString()}},
      {...proof,audit:{...proof.audit,revision:3}},{...proof,audit:{...proof.audit,observations:observations.slice(1)}},
      {...proof,audit:{...proof.audit,observations:observations.map(p=>({...p,status:"REJECTED"}))}}])
    expect((await next(expired,previous))?.date).toBe(base);
  for(const change of [{date:"2027-01-02"},{reason:"PROVIDER_UNCONFIRMED"},{failureCount:2},
      {recipeHash:"f".repeat(64)},{observations},{adjacentDays:true}])
    expect((await next({...expired,audit:{...expired.audit,...change}},proof))?.date).toBe(base);
  expect(await next({...expired,audit:{...expired.audit,nextCheckAt:at(1).toISOString()}},proof)).toBeUndefined();
  expect(m.offerUpdate).not.toHaveBeenCalled();
  expect(m.incidentUpdate).not.toHaveBeenCalled();
});

function sealedRegressionFixture() {
  const f=fixture(),failedAt=new Date(+now-60000),incidentAt=new Date(+failedAt+1000);
  const failureReservation={...f.reservation,deadlineAt:new Date(+failedAt+300000).toISOString()};
  const rejected=observations(f,"REJECTED").map((p,i)=>({...p,observedAt:new Date(+failedAt-2000+i*1000).toISOString()}));
  const failedRun={id:failureReservation.reservationId,runtimeVersion:runtime,status:"COMPLETED",audit:{...failureReservation,
    checkedAt:failedAt.toISOString(),nextCheckAt:failedAt.toISOString(),failureCount:1,outcome:"REGRESSION",
    reason:"PROVIDER_CONFIG_CHANGED",observations:rejected}};
  const offering={...f.offering,monitoringState:"DEGRADED_RETRYING",monitoringRevision:5,lastFailureAt:failedAt,
    simulatorSupportIncident:{id:"incident",status:"AUTO_INVESTIGATING",reason:"FETCH_FAILED",evidenceUrl:f.offering.evidenceUrl,
      retryAt:failedAt,resolvedAt:null,updatedAt:incidentAt}};
  const restore={incidentId:"incident",incidentAt:incidentAt.toISOString(),failedAt:failedAt.toISOString(),failedRun:failedRun.id};
  const reservation={...f.reservation,reservationId:"simulator-revalidation-"+randomUUID(),revision:5,restore};
  m.offer.mockResolvedValue(offering);
  m.run.mockImplementation(async(input:{where:{outcome?:string}})=>input.where.outcome===revalidationOutcomes.REGRESSION?
    failedRun:{audit:reservation});
  const fresh=observations({...f,reservation} as typeof f).map(p=>({...p,starts:2}));
  return {offering,reservation,fresh,failedAt,incidentAt};
}
it("restores only its sealed scheduled regression after two independent fresh positive reads",async()=>{
  const f=sealedRegressionFixture();
  expect((await settleSimulatorRevalidation(f.reservation,f.fresh)).outcome).toBe("VERIFIED");
  expect(m.offerUpdate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({where:expect.objectContaining({
    id,monitoringState:"DEGRADED_RETRYING",monitoringRevision:5,observationToken:null,lastFailureAt:f.failedAt}),
    data:{monitoringState:"HEALTHY",monitoringVerifiedAt:now,monitoringRevision:{increment:1}}}));
  expect(m.incidentUpdate).toHaveBeenCalledExactlyOnceWith({where:{id:"incident",offeringId:id,updatedAt:f.incidentAt,
    status:"AUTO_INVESTIGATING",reason:"FETCH_FAILED",resolvedAt:null},data:{status:"RESOLVED",resolvedAt:now,retryAt:null}});
  expect(m.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    outcome:"simulator_revalidation_restored",audit:expect.objectContaining({restore:f.reservation.restore,outcome:"VERIFIED"})})}));
  expect(m.reconcile).not.toHaveBeenCalled();
});
it.each(["empty","stale","before_failure"] as const)("does not restore a sealed regression with %s proof",async kind=>{
  const f=sealedRegressionFixture();
  const proof=f.fresh.map((p,i)=>kind==="empty"?{...p,starts:0}:kind==="stale"?
    {...p,observedAt:new Date(+now-301000+i*1000).toISOString()}:
    {...p,observedAt:new Date(+f.failedAt-2000+i*1000).toISOString()});
  expect((await settleSimulatorRevalidation(f.reservation,proof)).outcome).toBe("UNCONFIRMED");
  expect(m.offerUpdate).not.toHaveBeenCalled();expect(m.incidentUpdate).not.toHaveBeenCalled();
  expect(m.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({outcome:revalidationOutcomes.UNCONFIRMED})}));
});
it("does not restore over a newly acquired support owner",async()=>{
  const f=sealedRegressionFixture();m.owned.mockResolvedValue(true);
  expect((await settleSimulatorRevalidation(f.reservation,f.fresh)).outcome).toBe("SUPERSEDED");
  expect(m.offerUpdate).not.toHaveBeenCalled();expect(m.incidentUpdate).not.toHaveBeenCalled();expect(m.reconcile).not.toHaveBeenCalled();
});
it("claims capacity independently on both direct reads and defers if demand takes the second slot",async()=>{
  const f=fixture();
  expect(await verifySimulatorRevalidationProvider(f.current,{now:()=>now})).toMatchObject({status:"VERIFIED"});
  m.lease.mockResolvedValueOnce({acquired:false});
  expect(await verifySimulatorRevalidationProvider(f.current,{now:()=>now})).toMatchObject({status:"UNCONFIRMED",reason:"CAPACITY_BUSY"});
  expect(m.lease).toHaveBeenCalledTimes(2);
  expect(m.configuration).toHaveBeenCalledOnce();
  expect(m.availability).toHaveBeenCalledOnce();
});
it("waits without a lease for a bounded background capacity retry and reads only once",async()=>{
  vi.useFakeTimers();vi.spyOn(Math,"random").mockReturnValue(0);
  const f=fixture(),signal=new AbortController().signal;
  m.lease.mockResolvedValueOnce({acquired:false}).mockResolvedValueOnce({acquired:false});
  const pending=verifySimulatorRevalidationProvider(f.current,{signal,now:()=>now});
  await vi.advanceTimersByTimeAsync(999);
  expect(m.lease).toHaveBeenCalledTimes(1);expect(m.configuration).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1001);
  expect(await pending).toMatchObject({status:"VERIFIED"});
  expect(m.lease).toHaveBeenCalledTimes(3);expect(m.configuration).toHaveBeenCalledOnce();expect(m.availability).toHaveBeenCalledOnce();
});
it("stops after five additional capacity misses in under ten seconds without provider actions",async()=>{
  vi.useFakeTimers();vi.spyOn(Math,"random").mockReturnValue(0.999);
  m.lease.mockResolvedValue({acquired:false});
  const pending=verifySimulatorRevalidationProvider(fixture().current,{signal:new AbortController().signal,now:()=>now});
  await vi.advanceTimersByTimeAsync(8995);
  expect(await pending).toMatchObject({status:"UNCONFIRMED",reason:"CAPACITY_BUSY"});
  expect(m.lease).toHaveBeenCalledTimes(6);expect(m.configuration).not.toHaveBeenCalled();expect(m.availability).not.toHaveBeenCalled();
});
it("cancels capacity waiting on abort and never waits without a caller signal or after a read",async()=>{
  vi.useFakeTimers();const controller=new AbortController();m.lease.mockResolvedValue({acquired:false});
  const pending=verifySimulatorRevalidationProvider(fixture().current,{signal:controller.signal,now:()=>now});
  await vi.advanceTimersByTimeAsync(10);controller.abort();
  expect(await pending).toMatchObject({status:"UNCONFIRMED",reason:"PROVIDER_UNCONFIRMED"});
  expect(m.lease).toHaveBeenCalledTimes(1);expect(m.configuration).not.toHaveBeenCalled();
  m.lease.mockClear();
  expect(await verifySimulatorRevalidationProvider(fixture().current,{now:()=>now})).toMatchObject({reason:"CAPACITY_BUSY"});
  expect(m.lease).toHaveBeenCalledTimes(1);
  m.lease.mockClear().mockImplementation(async(_host,read)=>({acquired:true,value:await read()}));
  m.configuration.mockRejectedValueOnce(Error("provider unavailable"));
  expect(await verifySimulatorRevalidationProvider(fixture().current,{signal:new AbortController().signal,now:()=>now}))
    .toMatchObject({reason:"PROVIDER_UNCONFIRMED"});
  expect(m.lease).toHaveBeenCalledTimes(1);expect(m.configuration).toHaveBeenCalledOnce();
});
it.each(["both_busy","verified_then_busy","busy_then_verified"] as const)("retries %s in six minutes without increasing provider failures",async kind=>{
  const f=fixture(),reservation={...f.reservation,failureCount:3};m.run.mockResolvedValue({audit:reservation});
  const proof=observations(f).map((p,i)=>kind==="both_busy" || (kind==="verified_then_busy"?i===1:i===0)?
    {...p,status:"UNCONFIRMED" as const,starts:0,reason:"CAPACITY_BUSY" as const}:p);
  expect((await settleSimulatorRevalidation(reservation,proof)).outcome).toBe("UNCONFIRMED");
  expect(m.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({audit:expect.objectContaining({
    failureCount:3,reason:"CAPACITY_BUSY",nextCheckAt:new Date(+now+6*60000).toISOString()})})}));
  expect(m.offerUpdate).not.toHaveBeenCalled();expect(m.incidentUpdate).not.toHaveBeenCalled();
});
it("does not treat mixed provider errors or stale capacity evidence as capacity-only",async()=>{
  const f=fixture(),reservation={...f.reservation,failureCount:3};m.run.mockResolvedValue({audit:reservation});
  const busy=observations(f).map(p=>({...p,status:"UNCONFIRMED" as const,reason:"CAPACITY_BUSY" as const}));
  for(const proof of [[busy[0],{...busy[1],reason:"PROVIDER_UNCONFIRMED" as const}],
    busy.map(p=>({...p,observedAt:new Date(+now-301000).toISOString()}))]) {
    await settleSimulatorRevalidation(reservation,proof);
    expect(m.update).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({audit:expect.objectContaining({
      failureCount:4,nextCheckAt:new Date(+now+revalidationBackoff(4)).toISOString()})})}));
  }
});
