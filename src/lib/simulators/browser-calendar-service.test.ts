// @vitest-environment node
import { randomUUID } from "node:crypto";
import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";
import { browserFamily, calendars } from "./browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";
import { calendarCoverageGapVersion } from "./calendar-coverage-gap";
import { calendarFailureVersion, calendarRestorationVersion, calendarRestorationOutcome, calendarRestorationSchema } from "./calendar-restoration";
import { calendarRecoveryVersion } from "./calendar-recovery";
import { transitionVersion } from "./calendar-reader-transition";

const mocks=vi.hoisted(()=>({findMany:vi.fn(),transaction:vi.fn(),claim:vi.fn(),owned:vi.fn(),enabled:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{courseOffering:{findMany:mocks.findMany},$transaction:mocks.transaction}}));
vi.mock("@/lib/automation/provider-request-lease",()=>({claimProviderSlot:mocks.claim,GLOBAL_PROVIDER_REQUEST_KEY:"__GLOBAL_PROVIDER_REQUEST__"}));
vi.mock("@/lib/automation/simulator-support-incidents",()=>({hasSimulatorSupportOwnership:mocks.owned}));
vi.mock("./config",()=>({isSimulatorModeEnabled:mocks.enabled}));
vi.mock("@/lib/course-discovery/service",()=>({DiscoveryConflictError:class extends Error{}}));
import {nextPublicCalendar,settlePublicCalendar} from "./browser-calendar-service";

const tx={
  $queryRaw:vi.fn(),courseOffering:{findUnique:vi.fn(),findFirst:vi.fn(),update:vi.fn()},
  simulatorCalendar:{upsert:vi.fn(),update:vi.fn()},providerRequestLease:{deleteMany:vi.fn()},
  simulatorSupportIncident:{updateMany:vi.fn()},automationRun:{findFirst:vi.fn(),create:vi.fn()},
};
const now=new Date("2026-12-30T17:00:00Z"),version="a".repeat(40),date="2026-12-31";
function row(age=100000) {
  const previous=new Date(+now-age);
  const offering={id:"offering",kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",providerFamilyKey:browserFamily,
    providerMetadata:{calendar:"anthony"},bookingUrl:calendars.anthony.booking,evidenceUrl:calendars.anthony.booking,
    verifiedAt:new Date(+now-86400000),monitoringMode:"AUTOMATIC",monitoringState:"HEALTHY",automationEligibility:"ALLOWED",
    monitoringVerifiedAt:previous,monitoringRevision:3,supportedDurationsMinutes:[60],activeAccessRecipeId:null,observationToken:null,
    lastFailureAt:null,course:{timeZone:"America/New_York"}} as unknown as CourseOffering & {course:{timeZone:string}};
  const source=getSimulatorOfferingSourceFingerprint(offering);
  const state={offeringId:offering.id,observedAt:previous,readerVersion:version,sourceFingerprint:source,failure:null,
    days:[{date,starts:[]}],nextCheckAt:new Date(+now-1),leaseToken:randomUUID(),leaseSource:source,
    leaseStartedAt:new Date(+now-1000),leaseExpiresAt:new Date(+now+60000),requestedDates:[date]} as unknown as SimulatorCalendar;
  return {...offering,publicCalendar:state};
}
beforeEach(()=>{
  vi.clearAllMocks();vi.useFakeTimers();vi.setSystemTime(now);
  mocks.enabled.mockReturnValue(true);mocks.owned.mockResolvedValue(false);
  mocks.transaction.mockImplementation(callback=>callback(tx));
  tx.$queryRaw.mockResolvedValue([]);tx.providerRequestLease.deleteMany.mockResolvedValue({count:2});
  tx.simulatorSupportIncident.updateMany.mockResolvedValue({count:0});
  tx.automationRun.findFirst.mockResolvedValue(null);
  tx.courseOffering.findFirst.mockResolvedValue(null);
});
import {afterEach} from "vitest";
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();});
it("signals only due calendars denied a background slot, without taking the real-alert slot",async()=>{
  const offering=row();
  mocks.findMany.mockResolvedValue([{id:offering.id,publicCalendar:{nextCheckAt:new Date(+now-1)}}]);
  tx.courseOffering.findUnique.mockResolvedValue(offering);mocks.claim.mockResolvedValue(null);
  expect(await nextPublicCalendar()).toEqual({job:null,retryCalendar:true});
  expect(mocks.claim).toHaveBeenCalledWith(tx,"mtanthonycc.teesnap.net",true,expect.any(String),now,expect.any(Date),"calendar");
  expect(tx.simulatorCalendar.upsert).not.toHaveBeenCalled();
});
it("keeps ordinary idle and ineligible responses unchanged",async()=>{
  mocks.findMany.mockResolvedValue([]);
  expect(await nextPublicCalendar()).toEqual({job:null});
  mocks.findMany.mockResolvedValue([{id:"future",publicCalendar:{nextCheckAt:new Date(+now+1)}}]);
  expect(await nextPublicCalendar()).toEqual({job:null});
  mocks.findMany.mockResolvedValue([{id:"owned",publicCalendar:{nextCheckAt:new Date(+now-1)}}]);
  tx.courseOffering.findUnique.mockResolvedValue(row());mocks.owned.mockResolvedValue(true);
  expect(await nextPublicCalendar()).toEqual({job:null});
  expect(mocks.claim).not.toHaveBeenCalled();
});
it("returns only the time to the nearest healthy refresh without starting an early read",async()=>{
  const upcoming=(ms:number)=>({id:"not-shared",monitoringMode:"AUTOMATIC",monitoringState:"HEALTHY",
    publicCalendar:{nextCheckAt:new Date(+now+ms),failure:null,leaseExpiresAt:null}});
  mocks.findMany.mockResolvedValue([upcoming(35000),upcoming(13750)]);
  expect(await nextPublicCalendar()).toEqual({job:null,calendarDueInMs:13750});
  const r=upcoming(1000);
  for (const future of [upcoming(45001),{...r,monitoringMode:"MANUAL"},{...r,monitoringState:"FAILED"},
    {...r,publicCalendar:{...r.publicCalendar,failure:"PAGE"}},
    {...r,publicCalendar:{...r.publicCalendar,leaseExpiresAt:new Date(+now+10000)}}]) {
    mocks.findMany.mockResolvedValue([future]);
    expect(await nextPublicCalendar()).toEqual({job:null});
  }
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(tx.simulatorCalendar.upsert).not.toHaveBeenCalled();
  mocks.findMany.mockResolvedValue([upcoming(10000),{id:"due"}]);
  tx.courseOffering.findUnique.mockResolvedValue(row());mocks.claim.mockResolvedValue(null);
  expect(await nextPublicCalendar()).toEqual({job:null,retryCalendar:true});
});
it("preserves a real job response when a later due calendar can acquire capacity",async()=>{
  const offering=row();
  mocks.findMany.mockResolvedValue([{id:"first"},{id:offering.id}]);
  tx.courseOffering.findUnique.mockResolvedValue(offering);
  mocks.claim.mockResolvedValueOnce(null).mockResolvedValueOnce({globalSlot:1});
  const result=await nextPublicCalendar();
  expect(result.job?.offeringId).toBe(offering.id);
  expect(result).not.toHaveProperty("retryCalendar");
});
it("wakes only for a previously healthy calendar awaiting a post-failure confirmation",async()=>{
  const candidate={id:"offering",monitoringMode:"AUTOMATIC",monitoringState:"VERIFYING",
    monitoringVerifiedAt:new Date(+now-900000),lastFailureAt:new Date(+now-360000),
    publicCalendar:{nextCheckAt:new Date(+now+15000),observedAt:new Date(+now-45000),failure:null,leaseExpiresAt:null}};
  mocks.findMany.mockResolvedValue([candidate]);
  expect(await nextPublicCalendar()).toEqual({job:null,calendarDueInMs:15000});
  for(const change of [{monitoringVerifiedAt:null},{lastFailureAt:null},{lastFailureAt:candidate.monitoringVerifiedAt},
    {lastFailureAt:candidate.publicCalendar.observedAt},{publicCalendar:{...candidate.publicCalendar,failure:"PAGE"}},
    {publicCalendar:{...candidate.publicCalendar,leaseExpiresAt:new Date(+now+5000)}}]){
    mocks.findMany.mockResolvedValue([{...candidate,...change}]);
    expect(await nextPublicCalendar()).toEqual({job:null});
  }
  expect(mocks.transaction).not.toHaveBeenCalled();
});
async function settle(offering:ReturnType<typeof row>,failure=false) {
  tx.courseOffering.findUnique.mockResolvedValue(offering);
  const state=offering.publicCalendar;
  return settlePublicCalendar({job:{key:"anthony",offeringId:offering.id,dates:[date],leaseToken:state.leaseToken!,
    deadline:state.leaseExpiresAt!.toISOString()},version,result:failure?{failure:"PAGE"}:{days:[{date,starts:[]}]}});
}
it("records a healed expiry without changing health, incident recovery, or the consumer timestamp",async()=>{
  const offering=row(301000);
  expect(await settle(offering)).toEqual({accepted:true});
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:expect.objectContaining({
    promptVersion:calendarCoverageGapVersion,status:"COMPLETED",startedAt:now,completedAt:now,
    audit:expect.objectContaining({gapMilliseconds:1000,acceptedAt:now.toISOString()})})});
  expect(tx.courseOffering.update).toHaveBeenCalledWith({where:{id:offering.id},data:{
    automationEligibility:"ALLOWED",monitoringState:"HEALTHY",monitoringVerifiedAt:offering.publicCalendar.leaseStartedAt}});
  expect(tx.simulatorSupportIncident.updateMany).not.toHaveBeenCalled();
  expect(tx.simulatorCalendar.update).toHaveBeenCalledWith({where:{offeringId:offering.id},data:expect.objectContaining({
    observedAt:offering.publicCalendar.leaseStartedAt,nextCheckAt:new Date(+offering.publicCalendar.leaseStartedAt!+180000),failure:null})});
});
it("refreshes healthy successes after 180 seconds and leaves failure/initial verification cooldowns unchanged",async()=>{
  const offering=row();
  await settle(offering);
  expect(tx.simulatorCalendar.update.mock.calls.at(-1)?.[0].data.nextCheckAt)
    .toEqual(new Date(+offering.publicCalendar.leaseStartedAt!+180000));
  expect(tx.automationRun.create).not.toHaveBeenCalled();
  await settle(offering,true);
  expect(tx.simulatorCalendar.update.mock.calls.at(-1)?.[0].data.nextCheckAt)
    .toEqual(new Date(+offering.publicCalendar.leaseStartedAt!+210000));
  await settle({...offering,monitoringState:"VERIFYING",monitoringVerifiedAt:null,
    publicCalendar:{...offering.publicCalendar,observedAt:null}});
  expect(tx.simulatorCalendar.update.mock.calls.at(-1)?.[0].data.nextCheckAt)
    .toEqual(new Date(+offering.publicCalendar.leaseStartedAt!+210000));
});

const runtime="b".repeat(40);
it("retains the first signed read after an outage without granting a recovery",async()=>{
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA",runtime);
  const offering=row(400000);
  offering.monitoringState="DEGRADED_RETRYING";
  offering.lastFailureAt=new Date(+now-215000);
  const state=offering.publicCalendar;
  state.failure="PAGE";
  state.days=null;
  state.observedAt=new Date(+now-220000);
  await settle(offering);
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:{
    promptVersion:"simulator-calendar-first-return-v1",runtimeVersion:runtime,auditSchemaVersion:1,
    status:"COMPLETED",outcome:"calendar_first_return",startedAt:state.leaseStartedAt,completedAt:now,
    audit:{offeringId:offering.id,revision:3,source:state.sourceFingerprint,readerVersion:version,
      observedAt:+state.leaseStartedAt!,lastFailure:+offering.lastFailureAt,dates:[date]},
  }});
  expect(tx.courseOffering.update).toHaveBeenCalledWith(expect.objectContaining({data:{monitoringState:"VERIFYING"}}));
  expect(tx.simulatorSupportIncident.updateMany).not.toHaveBeenCalled();
  for(const change of [{lastFailureAt:null},{monitoringVerifiedAt:null},{lastFailureAt:now}])
    await settle({...offering,...change});
  expect(tx.automationRun.create).toHaveBeenCalledTimes(1);
});
it("binds a reader update during confirmation to the same outage without crediting the old build",async()=>{
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA",runtime);
  const offering=row(65000);
  offering.monitoringState="VERIFYING";
  offering.monitoringVerifiedAt=new Date(+now-400000);
  offering.lastFailureAt=new Date(+now-300000);
  offering.publicCalendar.readerVersion="c".repeat(40);
  await settle(offering);
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:expect.objectContaining({
    promptVersion:transitionVersion,outcome:"calendar_reader_changed",
    audit:expect.objectContaining({previousVersion:"c".repeat(40),readerVersion:version,
      lastFailure:+offering.lastFailureAt,observedAt:+offering.publicCalendar.leaseStartedAt!}),
  })});
  expect(tx.courseOffering.update).toHaveBeenCalledWith(expect.objectContaining({data:{monitoringState:"VERIFYING"}}));
  expect(tx.simulatorSupportIncident.updateMany).not.toHaveBeenCalled();
  for(const change of [{lastFailureAt:null},{monitoringVerifiedAt:null},{lastFailureAt:now},
    {monitoringVerifiedAt:now},{publicCalendar:{...offering.publicCalendar,sourceFingerprint:"d".repeat(64)}}])
    await settle({...offering,...change});
  expect(tx.automationRun.create).toHaveBeenCalledTimes(1);
});
it("requests one independent confirmation a minute after a validated reader update",async()=>{
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA",version);
  const offering=row();
  offering.publicCalendar.readerVersion="c".repeat(40);
  await settle(offering);
  const first=tx.simulatorCalendar.update.mock.calls.at(-1)?.[0].data;
  expect(first).toMatchObject({nextCheckAt:new Date(+now+60_000),leaseToken:null,readerVersion:version});
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:expect.objectContaining({
    promptVersion:transitionVersion,outcome:"calendar_reader_changed",
  })});
  expect(tx.simulatorSupportIncident.updateMany).not.toHaveBeenCalled();
  // A later lease on the same version returns to normal polling.
  vi.setSystemTime(new Date(+now+61_000));
  const second=row();
  second.publicCalendar.observedAt=first.observedAt;
  second.monitoringVerifiedAt=first.observedAt;
  second.publicCalendar.leaseStartedAt=new Date(+now+60_000);
  second.publicCalendar.leaseExpiresAt=new Date(+now+120_000);
  await settle(second);
  expect(tx.simulatorCalendar.update.mock.calls.at(-1)?.[0].data.nextCheckAt)
    .toEqual(new Date(+now+240_000));
  expect(tx.automationRun.create).toHaveBeenCalledTimes(1);
  expect(tx.simulatorSupportIncident.updateMany).not.toHaveBeenCalled();
});
it("does not bring unproved or mismatched reader changes forward",async()=>{
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA",version);
  for (const previous of [null,"invalid",version,"c".repeat(40)]) {
    const offering=row();
    offering.publicCalendar.readerVersion=previous;
    if(previous==="c".repeat(40))vi.stubEnv("VERCEL_GIT_COMMIT_SHA",runtime);
    await settle(offering);
    expect(tx.simulatorCalendar.update.mock.calls.at(-1)?.[0].data.nextCheckAt)
      .toEqual(new Date(+offering.publicCalendar.leaseStartedAt!+180000));
  }
});
it("keeps only the first new reader observation and gives no restoration credit",async()=>{
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA",runtime);
  const offering=row();
  const before="c".repeat(40);
  offering.publicCalendar.readerVersion=before;
  await settle(offering);
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:{
    promptVersion:transitionVersion,runtimeVersion:runtime,auditSchemaVersion:1,
    status:"COMPLETED",outcome:"calendar_reader_changed",startedAt:offering.publicCalendar.leaseStartedAt,
    completedAt:now,audit:{offeringId:offering.id,source:offering.publicCalendar.sourceFingerprint,
      revision:3,readerVersion:version,previousVersion:before,observedAt:+offering.publicCalendar.leaseStartedAt!,dates:[date]},
  }});
  await settle(row());
  expect(tx.automationRun.create).toHaveBeenCalledTimes(1);
  expect(tx.simulatorSupportIncident.updateMany).not.toHaveBeenCalled();
});
it("does not record an incomplete or failed reader change as a new observation",async()=>{
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA",runtime);
  for (const previous of [null,"invalid",version]) {
    const offering=row();
    offering.publicCalendar.readerVersion=previous;
    await settle(offering);
  }
  const offering=row();
  offering.publicCalendar.readerVersion="c".repeat(40);
  await settle(offering,true);
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:expect.objectContaining({
    promptVersion:calendarFailureVersion})});
});
function restoring(legacy=false) {
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA",runtime);
  const verified=new Date(+now-900000);
  const offering={...row(),monitoringVerifiedAt:verified,lastFailureAt:new Date(+now-300000),
    monitoringState:"VERIFYING" as const};
  const run={id:"failed-read",runtimeVersion:"c".repeat(40),auditSchemaVersion:1,
    startedAt:new Date(+now-600000),completedAt:new Date(+now-595000),audit:{
      offeringId:offering.id,calendar:"anthony",failure:"TIMEOUT",readerVersion:"d".repeat(40),
      sourceFingerprint:offering.publicCalendar.sourceFingerprint,previousObservedAt:verified.toISOString(),
      ...(legacy?{}:{revision:offering.monitoringRevision,priorVerifiedAt:verified.toISOString()}),
    }};
  tx.automationRun.findFirst.mockResolvedValue(run);
  tx.courseOffering.findFirst.mockResolvedValue({id:offering.id});
  return {offering,run};
}
it.each([true,false])("links two signed reads after repeated failures without incident credit (legacy %s)",async legacy=>{
  const {offering,run}=restoring(legacy);
  await settle(offering);
  const state=offering.publicCalendar;
  const audit={key:"anthony",offeringId:offering.id,revision:3,source:state.sourceFingerprint,date,version,
    previous:state.observedAt!.toISOString(),current:state.leaseStartedAt!.toISOString(),
    failure:"TIMEOUT",failureRunId:run.id,failureObservedAt:run.startedAt.toISOString(),
    lastFailureAt:offering.lastFailureAt.toISOString()};
  expect(tx.automationRun.findFirst).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where:expect.objectContaining({promptVersion:calendarFailureVersion,status:"COMPLETED",outcome:"public_calendar_read_failed",
      startedAt:{gt:offering.monitoringVerifiedAt,gte:new Date(+state.leaseStartedAt!-7*86400000),lte:state.leaseStartedAt},
      audit:{path:["offeringId"],equals:offering.id}}),orderBy:[{startedAt:"desc"},{id:"desc"}]}));
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:{
    promptVersion:calendarRestorationVersion,outcome:calendarRestorationOutcome,status:"COMPLETED",
    startedAt:state.leaseStartedAt,completedAt:now,auditSchemaVersion:1,runtimeVersion:runtime,audit}});
  expect(calendarRestorationSchema.safeParse(audit).success).toBe(true);
  for(const invalid of [{lastFailureAt:audit.previous},{current:audit.previous},{failureObservedAt:audit.current},
    {current:new Date(+now+900000).toISOString()},{extraData:true}])
    expect(calendarRestorationSchema.safeParse({...audit,...invalid}).success).toBe(false);
});
it("requires explicit absence of demand, discovery and any linked incident even if zero incidents closed",async()=>{
  const {offering}=restoring();
  tx.courseOffering.findFirst.mockResolvedValue(null);
  await settle(offering);
  expect(tx.courseOffering.findFirst).toHaveBeenCalledExactlyOnceWith({where:{
    id:offering.id,monitoringRevision:3,monitoringState:"HEALTHY",monitoringVerifiedAt:offering.publicCalendar.leaseStartedAt,
    lastFailureAt:offering.lastFailureAt,simulatorSupportIncident:null,
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},discoveryJobs:{none:{activeTargetKey:{not:null}}},
  },select:{id:true}});
  expect(tx.automationRun.create).not.toHaveBeenCalled();
});
it("retains the separate incident receipt when recovery actually closes a support incident",async()=>{
  const {offering}=restoring();
  tx.simulatorSupportIncident.updateMany.mockResolvedValue({count:1});
  await settle(offering);
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:expect.objectContaining({
    promptVersion:calendarRecoveryVersion,outcome:"public_calendar_verified"})});
  expect(tx.automationRun.findFirst).not.toHaveBeenCalled();
});
it("cannot infer a calendar restoration from a missing, stale, different or superseded failure",async()=>{
  const {offering,run}=restoring();
  const audit=run.audit;
  for(const other of [null,{...run,runtimeVersion:"local"},{...run,completedAt:offering.publicCalendar.observedAt},
    {...run,startedAt:offering.monitoringVerifiedAt},{...run,startedAt:offering.publicCalendar.observedAt},
    ...[{offeringId:"other"},{revision:2},{sourceFingerprint:"a".repeat(64)},{calendar:"concord"},
      {priorVerifiedAt:null},{priorVerifiedAt:run.startedAt.toISOString()},{failure:"UNDEFINED"}]
      .map(change=>({...run,audit:{...audit,...change}}))]){
    tx.automationRun.findFirst.mockResolvedValue(other);
    await settle(offering);
  }
  const legacy=restoring(true).run;
  tx.automationRun.findFirst.mockResolvedValue({...legacy,audit:{...legacy.audit,
    previousObservedAt:new Date(+offering.monitoringVerifiedAt+1000).toISOString()}});
  await settle(offering);
  expect(tx.automationRun.create).not.toHaveBeenCalled();
});
it("excludes enrollment, one good read and an intervening failure from restoration history",async()=>{
  const {offering}=restoring();
  for(const change of [{monitoringVerifiedAt:null},{lastFailureAt:null},{lastFailureAt:offering.publicCalendar.observedAt},
    {publicCalendar:{...offering.publicCalendar,failure:"PAGE",days:null}}])
    await settle({...offering,...change});
  expect(tx.automationRun.findFirst).not.toHaveBeenCalled();
  expect(tx.automationRun.create).not.toHaveBeenCalled();
});
it("records only a reader change when two reads straddle an update",async()=>{
  const {offering}=restoring();
  await settle({...offering,publicCalendar:{...offering.publicCalendar,readerVersion:"c".repeat(40)}});
  expect(tx.automationRun.findFirst).not.toHaveBeenCalled();
  expect(tx.automationRun.create).toHaveBeenCalledExactlyOnceWith({data:expect.objectContaining({
    promptVersion:transitionVersion,outcome:"calendar_reader_changed",
  })});
  expect(tx.simulatorSupportIncident.updateMany).not.toHaveBeenCalled();
});
