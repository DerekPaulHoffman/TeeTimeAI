import { vi, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { transitionScope,transitionTarget,transitionPlan } from "./simulator-calendar-transition";
import { verificationWindow,canChangeWindow } from "./simulator-background-check";
import { hasSimulatorSupportOwnership } from "./simulator-support-incidents";
import { assertAcuityCalendarRecoverySource,assertAcuityCalendarRecoveryPair } from "./acuity-calendar-recovery";

vi.mock("./simulator-support-incidents",()=>({hasSimulatorSupportOwnership:vi.fn(async()=>false)}));
vi.mock("@/lib/course-discovery/service",()=>({getDiscoverySourceFingerprint:(_c:unknown,o:Record<string,unknown>)=>
  o.automationEligibility==="ALLOWED" && o.providerFamilyKey===null && o.providerMetadata===null?"old-binding":"other"}));
vi.mock("./acuity-calendar-recovery",()=>({assertAcuityCalendarRecoverySource:vi.fn(),assertAcuityCalendarRecoveryPair:vi.fn()}));
const now=new Date("2026-12-24T02:30:00Z");
const website="https://venue.example/";
const initial={id:"offering",activeAccessRecipeId:"old",updatedAt:now,monitoringRevision:12,
  course:{website,updatedAt:now},bookingUrl:"https://rental.as.me/schedule/1234",simulatorSupportIncident:{
    id:"incident",updatedAt:now,evidenceUrl:website}};
const stored={id:"old",targetKey:"offering:offering",sourceFingerprint:"old-binding"};
const find=vi.fn(),recipe=vi.fn();
const tx={courseOffering:{findFirst:find},courseAccessRecipe:{findUnique:recipe}} as unknown as Prisma.TransactionClient;
beforeEach(()=>{
  vi.clearAllMocks();find.mockResolvedValue(initial);recipe.mockResolvedValue(stored);
});
it("excludes active or paused searches, pending jobs, observations, owned and manually classified venues",async()=>{
  expect(transitionScope(now)).toMatchObject({kind:"SIMULATOR",active:true,monitoringMode:"AUTOMATIC",providerFamilyKey:"ACUITY",
    observationToken:null,observationExpiresAt:null,publicCalendar:null,publicAccessStatus:"PUBLIC",supportedDurationsMinutes:{equals:[60]},
    simulatorSupportIncident:{status:"AUTO_INVESTIGATING",resolvedAt:null,reason:"NEEDS_ADAPTER"},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},discoveryJobs:{none:{activeTargetKey:{not:null}}}});
  vi.mocked(hasSimulatorSupportOwnership).mockResolvedValueOnce(true);
  expect(await transitionTarget(tx,"offering")).toBeNull();
  expect(recipe).not.toHaveBeenCalled();
});
it("accepts only the exact prior binding with a valid immutable method",async()=>{
  expect(await transitionTarget(tx,"offering")).toMatchObject({storedRecipe:stored});
  for(const change of [{targetKey:"other"},{sourceFingerprint:"unrelated"}]){
    recipe.mockResolvedValueOnce({...stored,...change});
    expect(await transitionTarget(tx,"offering")).toBeNull();
  }
  vi.mocked(assertAcuityCalendarRecoverySource).mockImplementationOnce(()=>{throw Error("changed");});
  expect(await transitionTarget(tx,"offering")).toBeNull();
});
it("refuses to retire a method after a new owner, revision, replacement or incident change",async()=>{
  const target=(await transitionTarget(tx,"offering"))!;
  const plan=()=>transitionPlan(tx,target,{first:{},second:{},contact:{} as never,runtime:"a".repeat(40),now});
  for(const change of [{activeAccessRecipeId:"new"},{monitoringRevision:13},{updatedAt:new Date(+now+1)},
    {simulatorSupportIncident:{...initial.simulatorSupportIncident,id:"other"}},{course:{website,updatedAt:new Date(+now+1)}}]){
    find.mockResolvedValueOnce({...initial,...change});
    await expect(plan()).rejects.toThrow("OWNERSHIP_CHANGED");
  }
  vi.mocked(hasSimulatorSupportOwnership).mockResolvedValueOnce(true);
  await expect(plan()).rejects.toThrow("OWNERSHIP_CHANGED");
  expect(assertAcuityCalendarRecoveryPair).not.toHaveBeenCalled();
});
it("changes a timed out full-day sample once while keeping the venue local date and original incident",()=>{
  const sample=verificationWindow("https://clients.mindbodyonline.com/classic/ws?studioid=123456&stype=-9","America/New_York",now);
  expect(sample).toMatchObject({date:"2026-12-24",startTime:"10:00",endTime:"14:00",budget:120000});
  expect(verificationWindow("https://clients.mindbodyonline.com/classic/ws?studioid=123456&stype=-9","America/New_York",
    new Date("2026-12-24T05:01:00Z")).date).toBe("2026-12-24");
  expect(verificationWindow(website,"America/New_York",now)).toMatchObject({date:"2026-12-26",startTime:"00:00",endTime:"24:00"});
  const same={offeringId:"offering",revision:12,incidentId:"incident"};
  const audit={...same,diagnostic:{reason:"MINDBODY_NATIVE_CAPTURE_FAILURE",stage:"WAIT_GRID"}};
  const prior={outcome:"public_rental_unconfirmed",startedAt:new Date(+now-800000),completedAt:new Date(+now-600000),audit};
  const next={...same,strategy:sample.strategy};
  expect(canChangeWindow(prior,next,+now)).toBe(true);
  for(const change of [{outcome:"verification_reserved"},{completedAt:now},{completedAt:null},
    {audit:{...audit,strategy:sample.strategy}},{audit:{...audit,revision:13}},{audit:{...audit,incidentId:"other"}},
    {audit:{...audit,diagnostic:{reason:"OTHER"}}}]){
    expect(canChangeWindow({...prior,...change},next,+now)).toBe(false);
  }
});
