// @vitest-environment node
import {randomUUID} from "node:crypto";
import {beforeEach,expect,it,vi} from "vitest";
import {getSimulatorOfferingSourceFingerprint} from "@/lib/simulators/source-fingerprint";
const m=vi.hoisted(()=>({offerList:vi.fn(),offer:vi.fn(),offerUpdate:vi.fn(),run:vi.fn(),create:vi.fn(),update:vi.fn(),
  raw:vi.fn(),recipe:vi.fn(),owned:vi.fn(),reconcile:vi.fn(),availability:vi.fn(),configuration:vi.fn(),lease:vi.fn()}));
vi.mock("@/lib/prisma",()=>{
  const tx={courseOffering:{findMany:m.offerList,findFirst:m.offer,update:m.offerUpdate},
    automationRun:{findFirst:m.run,create:m.create,update:m.update},$queryRaw:m.raw};
  return {prisma:{...tx,$transaction:(callback:(db:unknown)=>unknown)=>callback(tx)}};
});
vi.mock("@/lib/course-discovery/service",()=>({getActiveAccessRecipeInTransaction:m.recipe,isRetryableDiscoveryTransactionError:()=>false}));
vi.mock("./simulator-support-incidents",()=>({hasSimulatorSupportOwnership:m.owned,reconcileSimulatorSupportIncidentFailure:m.reconcile}));
vi.mock("./provider-request-lease",()=>({tryBackgroundProviderRead:m.lease}));
vi.mock("@/lib/simulators/providers",()=>({fetchSimulatorAvailability:m.availability,
  SimulatorAvailabilityError:class extends Error {constructor(readonly code:string){super(code);}}}));
vi.mock("@/lib/simulators/providers/acuity",()=>({readAcuityPublicConfiguration:m.configuration}));
import {SimulatorAvailabilityError} from "@/lib/simulators/providers";
import {currentSimulatorRevalidation,validRevalidationPair,revalidationReceiptSchema,revalidationOutcomes,revalidationIntervalMs,
  revalidationMaxAgeMs,revalidationBackoff} from "./simulator-revalidation-observation";
import {canStartSimulatorRevalidation,revalidationReadStopMs} from "./simulator-revalidation-observation";
import {reserveSimulatorRevalidation,settleSimulatorRevalidation,simulatorRevalidationScope,verifySimulatorRevalidationProvider,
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
it("closes an expired abandoned reservation with bounded retry evidence rather than reserving again",async()=>{
  const f=fixture(),expired={...f.reservation,deadlineAt:new Date(+now-1).toISOString()};
  m.run.mockResolvedValue({id:expired.reservationId,status:"RUNNING",audit:expired});
  expect(await reserveSimulatorRevalidation([id],runtime)).toBeNull();
  expect(m.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    outcome:revalidationOutcomes.UNCONFIRMED,status:"COMPLETED",audit:expect.objectContaining({reason:"RESERVATION_EXPIRED",observations:[],
      nextCheckAt:new Date(+now+15*60000).toISOString()}),
  })}));
  expect(m.create).not.toHaveBeenCalled();expect(m.offerUpdate).not.toHaveBeenCalled();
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
