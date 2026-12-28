// @vitest-environment node
import { randomUUID } from "node:crypto";
import type { CourseOffering, SimulatorCalendar } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";
import { browserFamily, calendars } from "./browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";
import { calendarCoverageGapVersion } from "./calendar-coverage-gap";

const mocks=vi.hoisted(()=>({findMany:vi.fn(),transaction:vi.fn(),claim:vi.fn(),owned:vi.fn(),enabled:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{courseOffering:{findMany:mocks.findMany},$transaction:mocks.transaction}}));
vi.mock("@/lib/automation/provider-request-lease",()=>({claimProviderSlot:mocks.claim,GLOBAL_PROVIDER_REQUEST_KEY:"__GLOBAL_PROVIDER_REQUEST__"}));
vi.mock("@/lib/automation/simulator-support-incidents",()=>({hasSimulatorSupportOwnership:mocks.owned}));
vi.mock("./config",()=>({isSimulatorModeEnabled:mocks.enabled}));
vi.mock("@/lib/course-discovery/service",()=>({DiscoveryConflictError:class extends Error{}}));
import {nextPublicCalendar,settlePublicCalendar} from "./browser-calendar-service";

const tx={
  $queryRaw:vi.fn(),courseOffering:{findUnique:vi.fn(),update:vi.fn()},
  simulatorCalendar:{upsert:vi.fn(),update:vi.fn()},providerRequestLease:{deleteMany:vi.fn()},
  simulatorSupportIncident:{updateMany:vi.fn()},automationRun:{create:vi.fn()},
};
const now=new Date("2026-12-30T17:00:00Z"),version="a".repeat(40),date="2026-12-31";
function row(age=100000) {
  const previous=new Date(+now-age);
  const offering={id:"offering",kind:"SIMULATOR",active:true,publicAccessStatus:"PUBLIC",providerFamilyKey:browserFamily,
    providerMetadata:{calendar:"anthony"},bookingUrl:calendars.anthony.booking,evidenceUrl:calendars.anthony.booking,
    verifiedAt:new Date(+now-86400000),monitoringMode:"AUTOMATIC",monitoringState:"HEALTHY",automationEligibility:"ALLOWED",
    monitoringVerifiedAt:previous,supportedDurationsMinutes:[60],activeAccessRecipeId:null,observationToken:null,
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
});
import {afterEach} from "vitest";
afterEach(()=>vi.useRealTimers());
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
