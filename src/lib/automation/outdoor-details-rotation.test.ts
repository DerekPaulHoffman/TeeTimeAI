import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { outdoorVerificationEmail } from "./outdoor-verification-owner";

const {db,tx,queue,read,page,id,name}=vi.hoisted(()=>{
  const tx={
    $queryRaw:vi.fn(),course:{update:vi.fn()},courseMonitoringEvent:{create:vi.fn()},
    courseMonitoringStatus:{findUnique:vi.fn(),update:vi.fn()},courseSupportIncident:{findUnique:vi.fn(),update:vi.fn()},
    localReaderJob:{findFirst:vi.fn()},user:{upsert:vi.fn()},teeSearch:{count:vi.fn(),create:vi.fn()},
  };
  const db={$queryRaw:vi.fn(),teeSearch:{count:vi.fn()},courseOffering:{findMany:vi.fn()},
    $transaction:vi.fn((op:(t:typeof tx)=>Promise<unknown>)=>op(tx))};
  return {db,tx,queue:vi.fn(),read:vi.fn(),page:vi.fn(),id:"c"+"p".repeat(24),name:"Parkland Golf Course"};
});
vi.mock("@/lib/prisma",()=>({prisma:db}));
vi.mock("@/lib/local-reader/service",async()=>({
  getLocalReaderCourseKey:(await import("@/lib/local-reader/course-key")).getLocalReaderCourseKey,
  queueLocalReaderCourseVerification:queue,getLocalReaderCourseVerification:read,
}));
vi.mock("@/lib/automation/search-monitoring-discovery",async original=>({
  ...await original<typeof import("./search-monitoring-discovery")>(),readOfficialOutdoorPage:page,
}));
vi.mock("@/lib/automation/reviewed-outdoor-round",()=>({reviewedCalendars:async()=>[]}));
vi.mock("@/lib/automation/outdoor-opening-check",()=>({dueOpeningChecks:async()=>[]}));
vi.mock("@/lib/operator/coverage",()=>({loadCoverage:async()=>({rows:[{id,name,mode:"OUTDOOR",access:"PUBLIC",active:0}]})}));
vi.mock("node:fs",async original=>({...await original<typeof import("node:fs")>(),readFileSync:()=>"[]"}));
vi.mock("node:timers/promises",()=>({setTimeout:async()=>{}}));

const now=new Date("2027-01-01T12:00:00Z"),day="2027-01-02",website="https://course.example.org/";
const details=website+"course-details/",guid="00000000-0000-4000-a000-000000000002";
const calendar="https://booking.noteefy.app/e/"+guid,bookingUrl=calendar+"?date="+day;
const c={id,name,website,address:"500 Central Ave, Hartford, CT 06103, USA",family:"SOURCE_MISSING",detectedBookingUrl:null,
  updatedAt:new Date(+now-86400000),bookingMethod:"UNKNOWN",bookingMetadata:null,automationEligibility:"UNKNOWN",
  timeZone:"America/New_York",incidentId:"incident",incidentStatus:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED",
  loginReview:true,cycle:3,revision:4};
const courseKey="noteefy:"+guid,readerVersion="noteefy-rendered-v1";
const job={id:"job",courseId:id,teeSearchId:null,deviceId:"reader",courseKey,bookingUrl,targetDate:day,players:2,readerVersion,
  requiredCapabilityKey:"NOTEEFY_RENDERED",requiredParserVersion:1,sourceContext:null,purpose:"COURSE_VERIFICATION",
  verificationKey:createLocalReaderCourseVerificationKey(id,day,2),createdAt:now,claimedAt:now,
  completedAt:now,jobExpiresAt:new Date(+now+180000),resultExpiresAt:new Date(+now+180000),status:"COMPLETED",
  result:{courseKey,jobId:"job",observedAt:now.toISOString(),pageUrl:bookingUrl,pageTitle:name,
    evidenceAnchor:"SERVER_CLAIM",readerVersion,status:"AVAILABLE",
    slots:[{startsAtLocal:day+"T09:00:00",timeLabel:"9:00 AM",minimumPlayers:1,availableSpots:4,holes:[18],priceCents:4904,cartIncluded:false}]}};
const button='<a href="'+calendar+'">Book a Tee Time</a>';
const common="<h1>"+name+"</h1>"+c.address+button;
const home=common+'<a href="'+details+'">Course Details</a>';
const argv=process.argv;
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
  db.courseOffering.findMany.mockResolvedValue([{courseId:id,id:"offering"}]);
  db.$queryRaw.mockResolvedValue([c]);
  page.mockImplementation(async(finalUrl:string)=>({finalUrl,html:finalUrl===website?home:common}));
  queue.mockResolvedValue(job);
  read.mockResolvedValue({status:"COMPLETED",slots:job.result.slots});
  tx.$queryRaw.mockReset().mockResolvedValueOnce([{createdAt:now}]).mockResolvedValue([c]);
  tx.localReaderJob.findFirst.mockResolvedValue(job);
  tx.courseSupportIncident.findUnique.mockResolvedValue({id:"incident",courseId:id,status:"NEEDS_HUMAN",cycle:3,revision:4,
    engineeringOnly:true,humanReviewReason:"AUTOMATION_STALLED",failureClass:"MISSING_SOURCE"});
  tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:"ENGINEERING_VERIFICATION_NEEDED",revision:34});
  tx.user.upsert.mockResolvedValue({id:"test",email:outdoorVerificationEmail});
  tx.teeSearch.count.mockResolvedValue(0);
  tx.teeSearch.create.mockRejectedValue(Error("Test boundary"));
});
afterEach(()=>{process.argv=argv;vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();});

it("hands one unambiguous public calendar to the dated reader and only starts a no-send test",async()=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  await expect(verifyOutdoor()).rejects.toThrow("Test boundary");
  expect(page.mock.calls.map(([url])=>url)).toEqual([website,details,website,details]);
  expect(queue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({courseId:id,bookingUrl:calendar,players:2,targetDate:day}));
  expect(tx.course.update.mock.calls[0][0].data).toMatchObject({detectedBookingUrl:calendar,providerFamilyKey:"NOTEEFY",
    automationEligibility:"NEEDS_REVIEW",monitoringMode:"LOCAL_READER_ONLY"});
  expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({mode:"OUTDOOR",trafficClass:"TEST",syntheticMultiCycle:true,
    alertEmail:outdoorVerificationEmail,additionalEmails:[],preferences:{create:[{courseId:id,offeringId:"offering",rank:1}]}});
},15000);

it.each([["https://www.course.example.org/",website],[website,"https://www.course.example.org/"]])(
  "verifies the exact canonical course pages twice when %s lands on %s",async (saved,landing)=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    const course={...c,website:saved};
    const child=landing+"course-details/";
    db.$queryRaw.mockResolvedValue([course]);
    tx.$queryRaw.mockResolvedValue([course]);
    page.mockImplementation(async(url:string)=>url===saved
      ?{finalUrl:landing,html:home.replace(details,child)}:{finalUrl:url,html:common});
    await expect(verifyOutdoor()).rejects.toThrow("Test boundary");
    expect(page.mock.calls).toEqual([[saved,saved],[child,landing],[saved,saved],[child,landing]]);
    expect(queue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({courseId:id,bookingUrl:calendar}));
    expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({trafficClass:"TEST",syntheticMultiCycle:true});
  });

it.each(["https://other.example.org/","http://course.example.org/","https://www.course.example.org/wrong/",
  website+"?club=2",website+"#login","https://admin@course.example.org/","new root on second check","redirected child"])(
  "rejects unsafe or changing official navigation (%s)",async change=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    let roots=0;
    const www="https://www.course.example.org/";
    page.mockImplementation(async(url:string)=>{
      if(url!==website)return {finalUrl:change==="redirected child"?www+"course-details/":url,html:common};
      const landing=change==="new root on second check"?(++roots===1?website:www):change==="redirected child"?website:change;
      return {finalUrl:landing,html:home.replace(details,landing+"course-details/")};
    });
    await verifyOutdoor();
    expect(queue).not.toHaveBeenCalled();
    expect(tx.course.update).not.toHaveBeenCalled();
    expect(tx.teeSearch.create).not.toHaveBeenCalled();
  });

it.each(["login","wrong address","second link","hidden","pause","changed before dispatch","other review",
  "Verify you are not a robot","Verify you are a human","Login required","Please sign in to continue",
  "Restricted to residents only",'<a href="https://portal.example/#/signin">Sign In</a>',
  '<a href="https://other.example/">Reserve Online</a>', '<a href="/unconfirmed" >Rates and Tee Times</a>'])(
  "rejects conflicting details before reader dispatch (%s)",async mode=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    if(mode==="other review")db.$queryRaw.mockResolvedValue([{...c,humanReviewReason:"SOURCE_UNVERIFIED"}]);
    let reads=0;
    page.mockImplementation(async(finalUrl:string)=>{
      if(finalUrl===website)return {finalUrl,html:home};
      reads++;
      const other=button.replace(guid,guid.slice(0,-1)+"3");
      const html=mode==="login"?common+'<a href="https://www.driverpos.io/abc/sign-in">Book Tee Times</a>':
        mode==="wrong address"?common.replace("500","501"):mode==="second link"?common+other:
        mode==="hidden"?common.replace("<a ","<a hidden "):mode==="pause"?common+"Online reservations paused":
        mode==="changed before dispatch"?(reads===2?common.replace(button,other):common):common+mode;
      return {finalUrl,html};
    });
    await verifyOutdoor();
    expect(page.mock.calls.every(([url])=>url===website || url===details)).toBe(true);
    expect(queue).not.toHaveBeenCalled();
    expect(tx.course.update).not.toHaveBeenCalled();
    expect(tx.teeSearch.create).not.toHaveBeenCalled();
  });

it.each(["different job","expired","different name","lost review","other website"])(
  "rejects an invalid receipt or changed source (%s)",async mode=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    if(mode==="different job")tx.localReaderJob.findFirst.mockResolvedValue({...job,result:{...job.result,jobId:"other"}});
    if(mode==="expired")tx.localReaderJob.findFirst.mockResolvedValue({...job,resultExpiresAt:now});
    if(mode==="different name")tx.localReaderJob.findFirst.mockResolvedValue({...job,result:{...job.result,pageTitle:"Other Golf Course"}});
    if(mode==="lost review")tx.$queryRaw.mockResolvedValue([{...c,loginReview:false}]);
    if(mode==="other website")tx.$queryRaw.mockResolvedValue([{...c,website:"https://other.example.org/"}]);
    await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
    expect(queue).toHaveBeenCalledOnce();
    expect(tx.localReaderJob.findFirst).toHaveBeenCalledOnce();
    expect(tx.course.update).not.toHaveBeenCalled();
    expect(tx.courseSupportIncident.update).not.toHaveBeenCalled();
    expect(tx.teeSearch.create).not.toHaveBeenCalled();
  });
