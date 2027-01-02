import { beforeEach, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { otherOutdoorRepairs } from "./other-outdoor-repairs";
import { outdoorVerificationWhere } from "./outdoor-verification-owner";

const signed = vi.hoisted(()=>new Map<string,string>());
const pending = vi.hoisted(()=>new Set<string>());
vi.mock("./outdoor-opening-check",()=>({currentOpeningSearches:async()=>signed}));
vi.mock("./outdoor-sheet-recheck",()=>({sheetRechecks:async()=>({pending,failures:new Set(),openingSearches:new Map()})}));
beforeEach(()=>{signed.clear(); pending.clear();});

const now=Date.parse("2027-01-02T02:25:00Z"), at=now-3600000;
const id="c"+"a".repeat(24), searchId="c"+"b".repeat(24), sha="a".repeat(40);
const day="2027-01-03";
function fixture(){
  const search={date:new Date(day),createdAt:new Date(at-400000),preferences:[{courseId:id,offeringId:"public"}]};
  const reads=[at-220000,at-5000].map((time,i)=>{
    const observed=new Date(time).toISOString();
    return {courseId:id,offeringId:null as string|null,teeSearchId:searchId,teeSearch:search,
      automationRunId:"reader-"+i,automationRun:{status:"COMPLETED",runtimeVersion:sha},
      observedAt:new Date(time+6000),message:null,runtimeVersion:sha,outcome:"MATCH_FOUND",
      rawSummary:{providerExecution:"LOCAL_BROWSER_READER",providerObservedAt:observed,
        publicAvailability:{confirmedAt:observed,date:day,times:[{startsAt:day+"T15:30:00.000Z"}]}}};
  });
  const run={promptVersion:"responder-outdoor-proof-v1",outcome:"outdoor_verified",runtimeVersion:sha,
    startedAt:new Date(at+5001),completedAt:new Date(at+5000),id:"legacy",
    audit:{courseId:id,searchId,cycle:2,observations:reads.map(p=>p.observedAt.toISOString())}};
  const course={id,name:"Lake Hills",detectedBookingUrl:"https://example.org/golf",providerFamilyKey:"CHRONOGOLF",
    monitoringMode:"AUTOMATIC",intelligenceVerifiedAt:new Date(at-500000),
    isPublic:true,automationEligibility:"ALLOWED",bookingAccessMode:"PUBLIC_SIGNED_OUT",
    supportIncident:{cycle:2,status:"RESOLVED",resolution:"MONITORING_RESTORED",
      resolvedAt:new Date(at),decisionAt:null as Date|null,decisionActorId:null as string|null,
      activeBatchId:null as string|null,bookingUrlSnapshot:"https://example.org/golf"},
    monitoringStatus:{state:"HEALTHY",lastSuccessfulAt:new Date(at-5000),lastFailureAt:new Date(at-450000)}};
  const runs=[run];
  const queries={automationRun:{findMany:vi.fn(async()=>runs)},course:{findMany:vi.fn(async()=>[course])},
    courseProbe:{findMany:vi.fn(async()=>reads)}};
  return {run,course,queries,runs,reads,search,db:queries as unknown as Prisma.TransactionClient};
}

it("credits only the original automatic resolution and only with stopped, no-delivery verification",async()=>{
  const f=fixture();
  f.runs.push({...f.run,id:"duplicate",completedAt:new Date(now-1)});
  expect(await otherOutdoorRepairs(f.db,[],now)).toEqual([{id,name:"Lake Hills",at}]);
  expect(f.queries.automationRun.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where:expect.objectContaining({outcome:"outdoor_verified",status:"COMPLETED",promptVersion:f.run.promptVersion})}));
  expect(f.queries.courseProbe.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where:expect.objectContaining({courseId:{in:[id]},teeSearchId:{in:[searchId]},
      teeSearch:{...outdoorVerificationWhere,status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,
        alertGroupId:null,emailDeliveries:{none:{}},operatorNotificationDeliveries:{none:{}}}})}));
});

it("ignores original and malformed receipts before loading any course or probe",async()=>{
  const f=fixture();
  f.runs.push({...f.run,audit:{...f.run.audit,courseId:"malformed"}});
  expect(await otherOutdoorRepairs(f.db,[id],now)).toEqual([]);
  expect(f.queries.course.findMany).not.toHaveBeenCalled();
  expect(f.queries.courseProbe.findMany).not.toHaveBeenCalled();
});
it("does not report partial results on a bounded query overflow",async()=>{
  const f=fixture();
  f.runs.push(...Array(256).fill(f.run));
  expect(await otherOutdoorRepairs(f.db,[],now)).toBeUndefined();
  expect(f.queries.course.findMany).not.toHaveBeenCalled();
});

it.each<[string,(f:ReturnType<typeof fixture>)=>void]>([
  ["one observation", f=>f.reads.pop()],
  ["ambiguous observation", f=>f.reads.push(f.reads[1])],
  ["another search", f=>f.reads[0].teeSearchId="another"],
  ["replayed run", f=>f.reads[0].automationRunId=f.reads[1].automationRunId],
  ["mixed runtime", f=>f.reads[1].runtimeVersion="b".repeat(40)],
  ["old provider observation", f=>f.run.audit.observations.reverse()],
  ["renewal after a prior resolution", f=>f.search.createdAt=new Date(at+1)],
  ["search after the first observation", f=>f.search.createdAt=new Date(at-20000)],
  ["calendar date mismatch", f=>f.search.date=new Date("2027-01-04")],
  ["offering mismatch", f=>f.reads[1].offeringId="other"],
  ["inactive or private offering", f=>f.search.preferences.splice(0)],
  ["manual decision", f=>f.course.supportIncident.decisionAt=new Date(at)],
  ["manual owner", f=>f.course.supportIncident.decisionActorId="operator"],
  ["busy", f=>f.course.supportIncident.activeBatchId="owned"],
  ["lost access", f=>f.course.bookingAccessMode="ACCOUNT_REQUIRED"],
  ["reopened", f=>f.course.supportIncident.status="AUTO_INVESTIGATING"],
  ["changed cycle", f=>f.course.supportIncident.cycle++],
  ["changed link", f=>f.course.detectedBookingUrl="https://example.org/new"],
  ["newer failure", f=>f.course.monitoringStatus.lastFailureAt=new Date(at+1)],
  ["unhealthy", f=>f.course.monitoringStatus.state="VERIFYING"],
  ["newer source", f=>f.course.intelligenceVerifiedAt=new Date(at+1)],
  ["resolution before window", f=>f.course.supportIncident.resolvedAt=new Date(now-7*86400000)],
  ["missing browser evidence", f=>{f.course.providerFamilyKey="GOLFNOW";f.course.monitoringMode="LOCAL_READER_ONLY";}],
  ["pending browser read", f=>pending.add(f.course.id)],
])("does not count %s",async(_,change)=>{
  const f=fixture();
  change(f);
  expect(await otherOutdoorRepairs(f.db,[],now)).toEqual([]);
});

it("requires the current signed opening search for reader-only calendars",async()=>{
  const f=fixture();
  f.course.monitoringMode="LOCAL_READER_ONLY";
  f.course.providerFamilyKey="GOLFNOW";
  f.course.automationEligibility="NEEDS_REVIEW";
  signed.set(id,"another");
  expect(await otherOutdoorRepairs(f.db,[],now)).toEqual([]);
  signed.set(id,searchId);
  expect(await otherOutdoorRepairs(f.db,[],now)).toHaveLength(1);
});
