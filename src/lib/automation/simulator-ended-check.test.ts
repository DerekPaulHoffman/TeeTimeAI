import {it,expect,vi} from "vitest";
import {reconcileExpiredSimulatorMetadataVerification as reconcile} from "./simulator-support-ownership";
import {getSimulatorOfferingSourceFingerprint} from "@/lib/simulators/source-fingerprint";
vi.mock("@/lib/prisma",()=>({prisma:{}}));

function setup(){
  const now=new Date("2026-12-24T00:00:00Z");
  const old="2026-10-29T16:58:40.272Z",sha="a".repeat(40);
  const offering={id:"rental",courseId:"venue",supportedDurationsMinutes:[60],publicAccessStatus:"PUBLIC",bookingUrl:"https://example.org/"};
  const claim={phase:"VERIFYING",releaseSha:sha,leaseExpiresAt:old,plannedPaths:[] as string[],recheckQueuedAt:old,
    deployment:{state:"READY",branch:"main",source:"git",commitSha:sha,deploymentId:"deployment",
      deploymentUrl:"https://test.vercel.app",aliases:["teetimespot.com","www.teetimespot.com"],deployedAt:old},
    sourceFingerprint:getSimulatorOfferingSourceFingerprint(offering as Parameters<typeof getSimulatorOfferingSourceFingerprint>[0])};
  const parsed={state:"CONSUMED",target:{mode:"SIMULATOR",trafficClass:"SYNTHETIC",courseId:"venue",offeringId:"rental",
    incidentId:"incident",searchRefs:[{id:"expired"}]},simulatorClaim:claim};
  const run={status:"RUNNING",id:"run",parsed};
  const tx={teeSearch:{findFirst:vi.fn().mockResolvedValue({id:"expired"})},
    courseOffering:{findFirst:vi.fn().mockResolvedValue(offering)},
    automationRun:{updateMany:vi.fn().mockResolvedValue({count:1})}};
  const check=()=>reconcile(tx as unknown as Parameters<typeof reconcile>[0],now,[run] as unknown as Parameters<typeof reconcile>[2]);
  return {check,claim,parsed,run,tx};
}
it("retires only expired stopped synthetic verification ownership and keeps the incident open",async()=>{
  const {check,run,tx}=setup();
  expect(await check()).toBe(1);
  expect(tx.teeSearch.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    checkStatus:"STOPPED",syntheticMultiCycle:true,checkLeaseToken:null,status:{in:["COMPLETED","CANCELLED"]}})}));
  expect(tx.courseOffering.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    observationToken:null,preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}}})}));
  expect(tx.automationRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({
    data:expect.objectContaining({outcome:"simulator_source_withdrawn"})}));
  expect(run.status).toBe("COMPLETED");
});
it.each(["real","live","code","pending","changed","unstopped","busy","race"])("preserves %s ownership",async kind=>{
  const {check,parsed,claim,tx,run}=setup();
  if(kind==="real") parsed.target.trafficClass="REAL";
  if(kind==="live") claim.leaseExpiresAt="2026-12-24T00:10:00Z";
  if(kind==="code") claim.plannedPaths.push("src/reader.ts");
  if(kind==="pending") Object.assign(parsed,{simulatorRepairPending:true});
  if(kind==="changed") claim.sourceFingerprint="b".repeat(64);
  if(kind==="unstopped") tx.teeSearch.findFirst.mockResolvedValue(null);
  if(kind==="busy") tx.courseOffering.findFirst.mockResolvedValue(null);
  if(kind==="race") tx.automationRun.updateMany.mockResolvedValue({count:0});
  expect(await check()).toBe(0);
  expect(run.status).toBe("RUNNING");
  if(kind!=="race") expect(tx.automationRun.updateMany).not.toHaveBeenCalled();
});
