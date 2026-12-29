import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { outdoorVerificationEmail, outdoorVerificationOwner } from "./outdoor-verification-owner";
import type { ActiveAutomationSearch } from "./db-service";
import { tenForeNotice,scheduledTenForeNotices } from "./outdoor-tenfore-notice";

const { db, tx, queue, read, home, id, name }=vi.hoisted(()=>{
  const tx={
    $queryRaw:vi.fn(), course:{update:vi.fn()}, courseMonitoringEvent:{create:vi.fn()},
    courseMonitoringStatus:{findUnique:vi.fn(),update:vi.fn()}, courseSupportIncident:{findUnique:vi.fn(),update:vi.fn()},
    localReaderJob:{findFirst:vi.fn()}, user:{upsert:vi.fn()}, teeSearch:{count:vi.fn(),create:vi.fn()},
  };
  const db={
    $queryRaw:vi.fn(), teeSearch:{count:vi.fn()}, courseOffering:{findMany:vi.fn()},
    localReaderJob:{findFirst:vi.fn()}, courseMonitoringEvent:{findFirst:vi.fn()},
    $transaction:vi.fn((op:(t:typeof tx)=>Promise<unknown>)=>op(tx)),
  };
  return { db,tx,queue:vi.fn(),read:vi.fn(),home:vi.fn(),id:"c"+"x".repeat(24),name:"Raceway Golf Club" };
});
vi.mock("@/lib/prisma",()=>({prisma:db}));
vi.mock("@/lib/local-reader/service",async()=>({
  getLocalReaderCourseKey:(await import("@/lib/local-reader/course-key")).getLocalReaderCourseKey,
  queueLocalReaderCourseVerification:queue,getLocalReaderCourseVerification:read,
}));
vi.mock("@/lib/automation/search-monitoring-discovery",async original=>({
  ...await original<typeof import("./search-monitoring-discovery")>(),readOfficialOutdoorPage:home,
}));
vi.mock("@/lib/automation/reviewed-outdoor-round",()=>({reviewedCalendars:async()=>[]}));
vi.mock("@/lib/automation/outdoor-opening-check",()=>({dueOpeningChecks:async()=>[]}));
vi.mock("@/lib/operator/coverage",()=>({loadCoverage:async()=>({rows:[{id,name,mode:"OUTDOOR",access:"PUBLIC",active:0}]})}));
vi.mock("node:fs",async original=>({...await original<typeof import("node:fs")>(),readFileSync:()=>"[]"}));
vi.mock("node:timers/promises",()=>({setTimeout:async()=>{}}));
vi.mock("@/lib/automation/db-service",()=>({recordAndApplyBrowserDiscoveryToCourse:vi.fn(),lastSuccessUsedReader:vi.fn()}));

const now=new Date("2026-12-29T12:00:00Z"), day="2026-12-30", root="https://fox.tenfore.golf/raceway";
const url=root+"?date="+day, website="https://racewaygolf.com/", outdoor="outdoor-"+id;
const original={id,name,website,address:"205 E Thompson Rd, Thompson, CT 06277, USA",family:"TENFORE",detectedBookingUrl:root,
  updatedAt:new Date(+now-86400000), bookingMethod:"PUBLIC_ONLINE",bookingMetadata:null,automationEligibility:"NEEDS_REVIEW",
  incidentId:"incident",incidentStatus:"NEEDS_HUMAN",cycle:5,revision:55,outdoor,binding:"both-offerings",previous:"f".repeat(64),latest:"pause"};
const current={...original,latest:"new"};
const job={id:"new",courseId:id,bookingUrl:url,targetDate:day,verificationKey:createLocalReaderCourseVerificationKey(id,day,2),
  purpose:"COURSE_VERIFICATION",status:"COMPLETED",teeSearchId:null,scheduleVersion:null,courseKey:"tenfore:raceway",players:2,
  deviceId:"signed",sourceContext:null,leaseToken:null,leaseExpiresAt:null,requiredCapabilityKey:"TENFORE_RENDERED",requiredParserVersion:2,
  createdAt:now,claimedAt:now,completedAt:now,resultExpiresAt:new Date(+now+90000),jobExpiresAt:new Date(+now+120000),
  readerVersion:"tenfore-rendered-v5",result:{status:"AVAILABLE",pageTitle:name,pageUrl:url,readerVersion:"tenfore-rendered-v5",
    observedAt:now.toISOString(),evidenceAnchor:"SERVER_CLAIM",jobId:"new",courseKey:"tenfore:raceway",
    slots:[{startsAtLocal:day+"T09:00:00",timeLabel:"9:00 AM",minimumPlayers:1,availableSpots:4,holes:[18],priceCents:4904,cartIncluded:false}]}};
const argv=process.argv;
it("keeps a challenge on its original deadline after restart and never treats a pause as recovery",async()=>{
  const course={...original,notice:job.id,incidentUpdatedAt:original.updatedAt};
  const barrier={...job,result:{...job.result,status:"ACCESS_CHALLENGE",slots:[]}};
  const sha="a".repeat(40);
  const check=(changes:object={},at=+now+60000)=>tenForeNotice(course,
    {...barrier,...changes} as unknown as Parameters<typeof tenForeNotice>[1],new Date(at),sha);
  const first=check();
  expect(first?.watch).toMatchObject({courseId:id,reason:"READER_ACCESS_CHALLENGE",checked:+now,next:+now+86400000});
  expect(check({},+now+86399999)).toEqual(first);
  expect(check({},+now+86400000)).toBeNull();
  for(const change of [{courseId:"other-course"},{id:"other-job"},{sourceContext:{}},{verificationKey:null},{targetDate:"2026-12-31"},
      {deviceId:null},{players:3},{purpose:"ALERT_CHECK"},{requiredParserVersion:1},{claimedAt:new Date(+now+1)},
      {result:{...barrier.result,jobId:"wrong"}},{result:job.result}])expect(check(change),Object.keys(change)[0]).toBeNull();
  expect(check({result:{...barrier.result,status:"BOOKING_PAUSED"}})?.watch.reason).toBe("RESERVATIONS_PAUSED");
  const store={localReaderJob:{findMany:vi.fn().mockResolvedValue([barrier])},
    automationRun:{findMany:vi.fn().mockResolvedValue([]),createMany:vi.fn()}};
  const run=(active:boolean)=>scheduledTenForeNotices(store as unknown as Parameters<typeof scheduledTenForeNotices>[0],
    [course],new Date(+now+60000),sha,()=>active);
  expect(await run(false)).toEqual([]);
  expect(await run(true)).toEqual([first?.watch]);
  store.automationRun.findMany.mockResolvedValue([{id:first?.record.id}]);
  expect(await run(true)).toEqual([first?.watch]);
  expect(store.automationRun.createMany).toHaveBeenCalledTimes(1);
});
beforeEach(()=>{
  vi.clearAllMocks();
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now);
  vi.stubEnv("USERPROFILE","test");
  vi.stubEnv("SCHEDULED_VERIFICATION","1");
  vi.stubEnv("OUTDOOR_RECOVERY_IDS",id);
  vi.stubEnv("DATABASE_URL","postgresql://unused.invalid/fixture");
  vi.stubEnv("AUTOMATION_API_KEY","fixture");
  process.argv=["node","fixture.ts","--responder","--rotation","--apply",name];
  vi.stubGlobal("fetch",vi.fn(()=>{throw Error("Unexpected outbound request");}));
  db.teeSearch.count.mockResolvedValue(0);
  db.courseOffering.findMany.mockResolvedValue([{courseId:id,id:outdoor}]);
  db.$queryRaw.mockResolvedValue([original]);
  db.localReaderJob.findFirst.mockResolvedValue(null);
  home.mockResolvedValue({finalUrl:website,html:'<h2>'+name+'</h2><p>205 East Thompson Road, Thompson CT 06277</p>'+
    '<a href="'+root+'/">Book Tee Time</a><a href="'+root+'/activities/simulator-bays">Book A Sim</a>'});
  queue.mockResolvedValue(job);
  read.mockResolvedValue({status:"COMPLETED",slots:job.result.slots});
  tx.$queryRaw.mockReset().mockResolvedValueOnce([{createdAt:now}]).mockResolvedValue([current]);
  tx.localReaderJob.findFirst.mockResolvedValue(job);
  tx.courseSupportIncident.findUnique.mockResolvedValue({id:"incident",courseId:id,status:"NEEDS_HUMAN",cycle:5,revision:55,
    engineeringOnly:true,humanReviewReason:"AUTOMATION_STALLED",failureClass:"MISSING_SOURCE"});
  tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:"ENGINEERING_VERIFICATION_NEEDED",revision:34});
  tx.user.upsert.mockResolvedValue({id:"test",email:outdoorVerificationEmail});
  tx.teeSearch.count.mockResolvedValue(0);
  tx.teeSearch.create.mockRejectedValue(Error("Test boundary"));
});
afterEach(()=>{process.argv=argv;vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();});

it("preserves both source records and starts only the no-send outdoor verification",async()=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  await expect(verifyOutdoor()).rejects.toThrow("Test boundary");
  expect(queue).toHaveBeenCalledWith(expect.objectContaining({bookingUrl:root,targetDate:day,players:2,
    evidenceRenewal:{historicalVerificationKey:original.previous}}));
  expect(tx.course.update).not.toHaveBeenCalled();
  expect(tx.courseMonitoringEvent.create.mock.calls.at(-1)?.[0].data.audit).toMatchObject({
    jobId:"new",cycle:6,action:"verify_reopened_tenant",offeringId:outdoor,verificationStartedAt:now.toISOString()});
  expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({mode:"OUTDOOR",trafficClass:"TEST",syntheticMultiCycle:true,
    alertEmail:outdoorVerificationEmail,additionalEmails:[],preferences:{create:[{courseId:id,offeringId:outdoor,rank:1}]}});
});

it.each([
  ["lost eligibility",null],["source or simulator revision",{...current,binding:"changed"}],
  ["swapped outdoor offering",{...current,outdoor:"other"}],["newer pause",{...current,latest:"pause"}],
  ["newer incident",{...current,revision:56}],["missing signed slots",current],
] as const)("drops the handoff after %s",async(reason,next)=>{
  tx.$queryRaw.mockResolvedValue(next?[next]:[]);
  if(reason==="missing signed slots")tx.localReaderJob.findFirst.mockResolvedValue({...job,
    result:{...job.result,status:"NO_AVAILABILITY",slots:[]}});
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
  expect(tx.courseSupportIncident.update).not.toHaveBeenCalled();
  expect(tx.teeSearch.create).not.toHaveBeenCalled();
});

it("authorizes new checks only for the handoff's own cycle, offering and isolated test owner",async()=>{
  const {verifiedReaderRetry}=await import("./verified-reader-retry");
  const search={status:"ACTIVE",mode:"OUTDOOR",trafficClass:"TEST",syntheticMultiCycle:true,alertEmail:outdoorVerificationEmail,
    user:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail},additionalEmails:[],players:2,date:new Date(day),createdAt:now};
  const preference={courseId:id,offeringId:outdoor,offering:{id:outdoor,kind:"OUTDOOR",courseId:id,active:true,
    publicAccessStatus:"PUBLIC",providerFamilyKey:"TENFORE",bookingUrl:root},
    course:{...original,isPublic:true,providerFamilyKey:"TENFORE",monitoringMode:"LOCAL_READER_ONLY",automationReason:"CAPTCHA_OR_QUEUE",
      bookingAccessMode:"CAPTCHA_OR_QUEUE",supportIncident:{id:"incident",cycle:6,status:"AUTO_INVESTIGATING",activeRealSearchCount:0,engineeringOnly:true},
      monitoringStatus:{state:"AUTO_INVESTIGATING",nextAutomaticAttemptAt:now,revalidationRequestedAt:now}}};
  const run=(change:object={})=>verifiedReaderRetry({...search,...change} as unknown as ActiveAutomationSearch,
    preference as unknown as ActiveAutomationSearch["preferences"][number],now);
  const audit={jobId:"new",cycle:6,offeringId:outdoor,verificationStartedAt:now.toISOString()};
  db.courseMonitoringEvent.findFirst.mockResolvedValue({audit});
  db.localReaderJob.findFirst.mockResolvedValue(job);
  expect(await run()).toBe(root);
  for(const change of [{trafficClass:"PUBLIC"},{additionalEmails:["other@example.org"]},{players:3},{createdAt:new Date(+now-1)}])
    expect(await run(change)).toBeNull();
  for(const change of [{cycle:5},{offeringId:"simulator"}]){
    db.courseMonitoringEvent.findFirst.mockResolvedValue({audit:{...audit,...change}});
    expect(await run()).toBeNull();
  }
});
