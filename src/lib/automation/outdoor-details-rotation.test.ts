import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { outdoorVerificationEmail } from "./outdoor-verification-owner";

const {db,tx,queue,read,page,id,name}=vi.hoisted(()=>{
  const tx={
    $queryRaw:vi.fn(),course:{update:vi.fn(),findFirst:vi.fn()},courseMonitoringEvent:{create:vi.fn(),findUnique:vi.fn()},
    automationRun:{findFirst:vi.fn()},
    courseMonitoringStatus:{findUnique:vi.fn(),update:vi.fn()},courseSupportIncident:{findUnique:vi.fn(),update:vi.fn()},
    localReaderJob:{findFirst:vi.fn()},user:{upsert:vi.fn()},teeSearch:{count:vi.fn(),create:vi.fn()},
  };
  const db={$queryRaw:vi.fn(),teeSearch:{count:vi.fn()},courseOffering:{findMany:vi.fn()},
    course:tx.course,courseMonitoringEvent:tx.courseMonitoringEvent,automationRun:tx.automationRun,localReaderJob:{findFirst:vi.fn()},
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

const login="https://www.driverpos.io/abc/sign-in";
const old={...c,family:"www.driverpos.io",detectedBookingUrl:login,bookingMethod:"PUBLIC_ONLINE",automationEligibility:"NEEDS_REVIEW"};
const tenant="https://parkland.cps.golf/",instructions=website+"Tee%20Times.html";
const parkNotice = '<nav><a href="/trees/private_trees/">Private Trees</a></nav>'+
  '<p>Golf Lessons (group and private)</p><p>Take group or private lessons from a golf professional.</p>'+
  '<p>Restrooms at Regional Park facilities are closed for the season</p>'+
  '<iframe style="display:none;width:0px;height:0px;" src="about:blank" name="gform_ajax_frame_16" id="gform_ajax_frame_16"></iframe>';
it.each(["ready","closed","wrong address","wrong link","hidden button","restricted","other frame","sign in","second link",
  "visible frame","inline content","handler","member only","joint closure","course name"])(
  "checks a saved municipal calendar past unrelated park notices only when verified (%s)",async mode=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    const candidate={...c,family:"CPS",detectedBookingUrl:tenant,loginReview:false,cpsReview:false,
      humanReviewReason:"OTHER_TECHNICAL_LIMITATION"};
    db.$queryRaw.mockResolvedValue([candidate]);
    const link=mode==="wrong link"?"https://elsewhere.cps.golf/":tenant;
    const html='<h1>Parkland Golf Club</h1><address>'+(mode==="wrong address"?"501": "500")+
      ' Central Ave, Hartford, CT 06103</address><a '+(mode==="hidden button"?'hidden ':'')+'href="'+link+'">Book a Tee Time</a>'+
      parkNotice+(mode==="closed"?" The golf course is closed for the season.":mode==="restricted"?" Private play only.":
        mode==="other frame"?'<iframe src="https://other.example/calendar"></iframe>':mode==="sign in"?" Sign in to view.":
        mode==="second link"?'<a href="https://elsewhere.cps.golf/">Book Now</a>':"");
    const body=mode==="visible frame"?html.replace("display:none","display:block"):
      mode==="inline content"?html.replace("<iframe ","<iframe srcdoc='Other' "):
      mode==="handler"?html.replace("<iframe ","<iframe onload='redirect()' "):
      mode==="member only"?html+" Members only":mode==="joint closure"?html.replace("Restrooms","Course and restrooms"):
      mode==="course name"?html.replace("Parkland Golf Club","Other Golf Club"):html;
    page.mockResolvedValue({finalUrl:website,html:body});
    queue.mockResolvedValue(null);
    await verifyOutdoor();
    expect(queue).toHaveBeenCalledTimes(mode==="ready"?1:0);
    expect(tx.teeSearch.create).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });
it.each(["ready","changed link","replaced job","expired in transaction","new incident"])(
  "handles an original timed-out CPS check without resetting the browser job when %s",async mode=>{
    const send=process.send;
    process.send=vi.fn(()=>true);
    try {
      const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
      const candidate={...c,family:"CPS",detectedBookingUrl:tenant,loginReview:false,cpsReview:false,
        humanReviewReason:"OTHER_TECHNICAL_LIMITATION",automationEligibility:"NEEDS_REVIEW"};
      const createdAt=new Date(+now-600000),claimedAt=new Date(+createdAt+96000);
      const key="cps:parkland.cps.golf",url=getLocalReaderJobUrl(key,day,2,tenant);
      const late={...job,courseKey:key,bookingUrl:url,createdAt,claimedAt,completedAt:new Date(+createdAt+101000),
        readerVersion:"cps-rendered-v2",requiredCapabilityKey:"CPS_RENDERED",scheduleVersion:null,leaseToken:null,
        leaseExpiresAt:null,jobExpiresAt:new Date(+createdAt+300000),resultExpiresAt:new Date(+now+101000),
        result:{...job.result,courseKey:key,observedAt:claimedAt.toISOString(),pageUrl:url,readerVersion:"cps-rendered-v2"}};
      vi.stubEnv("OUTDOOR_OPENING_RELEASE","f".repeat(40));
      vi.stubEnv("OUTDOOR_CPS_TIMEOUTS",JSON.stringify([{type:"cps-access-timeout",courseId:id,jobId:late.id,
        targetDate:day,created:+createdAt,since:+createdAt,incidentId:c.incidentId,cycle:c.cycle,revision:c.revision,updated:+c.updatedAt}]));
      const link=mode==="changed link"?"https://elsewhere.cps.golf/":tenant;
      page.mockResolvedValue({finalUrl:website,html:'<h1>Parkland Golf Club</h1><a href="'+link+'">Book a Tee Time</a>'});
      db.$queryRaw.mockResolvedValue([candidate]);
      tx.$queryRaw.mockResolvedValue([mode==="new incident"?{...candidate,revision:5}:candidate]);
      db.localReaderJob.findFirst.mockResolvedValue(late);
      tx.localReaderJob.findFirst.mockResolvedValue({...late,
        ...(mode==="replaced job"?{createdAt:new Date(+createdAt+1)}:{}),
        ...(mode==="expired in transaction"?{resultExpiresAt:now}:{})});
      tx.courseSupportIncident.findUnique.mockResolvedValue({id:c.incidentId,courseId:id,status:"NEEDS_HUMAN",
        cycle:c.cycle,revision:c.revision,humanReviewReason:candidate.humanReviewReason,failureClass:"MISSING_METADATA"});
      if(mode==="ready") {
        await expect(verifyOutdoor()).rejects.toThrow("Test boundary");
        expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({trafficClass:"TEST",syntheticMultiCycle:true,
          date:new Date(day+"T00:00:00Z"),additionalEmails:[]});
        expect(tx.courseMonitoringStatus.update.mock.calls[0][0].data.state).toBe("AUTO_INVESTIGATING");
      } else {
        if(mode==="changed link")await expect(verifyOutdoor()).resolves.toBeUndefined();
        else await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
        expect(tx.teeSearch.create).not.toHaveBeenCalled();
        expect(tx.course.update).not.toHaveBeenCalled();
        expect(tx.courseSupportIncident.update).not.toHaveBeenCalled();
      }
      expect(queue).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      if(send)process.send=send;
      else delete process.send;
    }
  });
function scheduled(reader:"details"|"instructions") {
  const url=reader==="details"?calendar:tenant;
  const course={...(reader==="details"?old:c),incidentStatus:"AUTO_INVESTIGATING",humanReviewReason:null};
  const stateChangedAt=new Date(+now-60000);
  const event={courseId:id,incidentId:c.incidentId,eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",
    occurredAt:stateChangedAt,evidenceUrl:url,fromState:"ENGINEERING_VERIFICATION_NEEDED",toState:"AUTO_INVESTIGATING",
    audit:{action:"outdoor_scheduled_review_v1",cycle:c.cycle,priorCycle:c.cycle-1,priorReason:"AUTOMATION_STALLED",
      sourceEvidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[url]])}};
  db.$queryRaw.mockResolvedValue([course]);
  tx.$queryRaw.mockResolvedValue([course]);
  tx.course.findFirst.mockResolvedValue({...course,monitoringStatus:{stateChangedAt}});
  tx.automationRun.findFirst.mockResolvedValue(null);
  tx.courseMonitoringEvent.findUnique.mockResolvedValue(event);
  tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:"AUTO_INVESTIGATING",stateChangedAt,revision:34});
  tx.courseSupportIncident.findUnique.mockResolvedValue({id:c.incidentId,courseId:id,status:course.incidentStatus,
    cycle:c.cycle,revision:c.revision,humanReviewReason:null,failureClass:"MISSING_SOURCE"});
  if(reader==="instructions") {
    const nav="<h1>"+name+'</h1><a href="/Tee Times.html">Tee Times</a>';
    page.mockImplementation(async(finalUrl:string)=>({finalUrl,html:finalUrl===website?nav:nav+button.replace(calendar,url)}));
    const courseKey="cps:parkland.cps.golf",readerVersion="cps-rendered-v2",bookingUrl=getLocalReaderJobUrl(courseKey,day,2);
    const cps={...job,courseKey,bookingUrl,readerVersion,scheduleVersion:null,leaseToken:null,leaseExpiresAt:null,
      requiredCapabilityKey:"CPS_RENDERED",result:{...job.result,courseKey,readerVersion,pageUrl:bookingUrl}};
    queue.mockResolvedValue(cps);
    tx.localReaderJob.findFirst.mockResolvedValue(cps);
  }
  return {course,event,url};
}
it.each(["details","instructions"] as const)("uses the scheduled date after the %s booking button changes",async reader=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  const {url}=scheduled(reader);
  const child=reader==="details"?details:instructions;
  const nav="<h1>"+name+'</h1><a href="/Tee Times.html">Tee Times</a>';
  page.mockImplementation(async(finalUrl:string)=>({finalUrl,html:reader==="details"
    ? (finalUrl===website?home:common).replace(calendar,calendar+(finalUrl===website?"?date=2026-06-01":"?date=2026-06-02"))
    : finalUrl===website?nav:nav+"Call for tee times. "+button.replace(calendar,url).replace("Book","Reserve")}));
  await expect(verifyOutdoor()).rejects.toThrow("Test boundary");
  expect(page.mock.calls.map(([u])=>u)).toEqual([website,child,website,child]);
  expect(queue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({courseId:id,bookingUrl:url,targetDate:day,players:2}));
  expect(tx.course.update.mock.calls[0][0].data).toMatchObject({detectedBookingUrl:url,automationEligibility:"NEEDS_REVIEW"});
  expect(tx.courseMonitoringEvent.create.mock.calls[0][0].data.audit).toMatchObject({monitoringProofRecorded:false});
  expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({trafficClass:"TEST",alertEmail:outdoorVerificationEmail,additionalEmails:[]});
},15000);
it.each(["?date=2026-02-30","?date=2026-02-28&date=2026-02-28","?date=2026-02-28&account=abc",
  "?date=2026-02-28#login","wrong calendar","hidden calendar","prior login","switched before dispatch","challenge"])(
  "rejects an invalid or conflicting dated calendar (%s)",async mode=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    scheduled("details");
    let children=0;
    page.mockImplementation(async(finalUrl:string)=>{
      const dated=calendar+"?date=2026-02-28";
      if(finalUrl===website)return {finalUrl,html:home.replace(calendar,dated)};
      children++;
      const other=dated.replace(guid,guid.slice(0,-1)+"3");
      const target=mode.startsWith("?")?calendar+mode:mode==="wrong calendar" ||
        (mode==="switched before dispatch" && children===2)?other:dated;
      const html=common.replace(calendar,target)+(mode==="hidden calendar"?'<div hidden>'+button.replace(calendar,other)+'</div>':
        mode==="prior login"?'<a href="'+login+'">Member Login</a>':mode==="challenge"?"Verify you are human":"");
      return {finalUrl,html};
    });
    await verifyOutdoor();
    expect(queue).not.toHaveBeenCalled();
    expect(tx.course.update).not.toHaveBeenCalled();
    expect(tx.teeSearch.create).not.toHaveBeenCalled();
  });
it.each(["details","instructions"] as const)("binds the scheduled %s calendar once, with proof still pending",async reader=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  const {url}=scheduled(reader);
  await expect(verifyOutdoor()).rejects.toThrow("Test boundary");
  const child=reader==="details"?details:instructions;
  expect(page.mock.calls.map(([u])=>u)).toEqual([website,child,website,child]);
  expect(queue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({courseId:id,bookingUrl:url,targetDate:day}));
  expect(tx.courseSupportIncident.update.mock.calls[0][0].data).toMatchObject({bookingUrlSnapshot:url,cycle:{increment:1}});
  expect(tx.course.update.mock.calls[0][0].data).toMatchObject({detectedBookingUrl:url,bookingAccessMode:"PUBLIC_SIGNED_OUT",
    automationEligibility:"NEEDS_REVIEW",monitoringMode:"LOCAL_READER_ONLY"});
  expect(tx.courseMonitoringEvent.create.mock.calls[0][0].data.audit).toMatchObject({monitoringProofRecorded:false,jobId:job.id});
  expect(tx.courseMonitoringEvent.create.mock.calls[1][0].data.audit).toMatchObject({cycle:c.cycle+1});
  expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({trafficClass:"TEST",alertEmail:outdoorVerificationEmail});
},15000);
it.each(["details","instructions"] as const)("stops a changed %s review before dispatch and again after dispatch",async reader=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  const {event}=scheduled(reader);
  tx.courseMonitoringEvent.findUnique.mockResolvedValue({...event,audit:{...event.audit,priorCycle:0}});
  await verifyOutdoor();
  expect(queue).not.toHaveBeenCalled();
  scheduled(reader);
  queue.mockImplementationOnce(async()=>{
    tx.automationRun.findFirst.mockResolvedValue({id:"new-owner"});
    return tx.localReaderJob.findFirst();
  });
  await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
  expect(queue).toHaveBeenCalledOnce();
  expect(tx.course.update).not.toHaveBeenCalled();
  expect(tx.teeSearch.create).not.toHaveBeenCalled();
});
it("does not fall back to a single public button when an active details review is stale",async()=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  const {course}=scheduled("details");
  const missing={...course,family:"SOURCE_MISSING",detectedBookingUrl:null,bookingMethod:"UNKNOWN",automationEligibility:"UNKNOWN"};
  db.$queryRaw.mockResolvedValue([missing]);
  tx.$queryRaw.mockResolvedValue([missing]);
  tx.courseMonitoringEvent.findUnique.mockResolvedValue(null);
  await verifyOutdoor();
  expect(queue).not.toHaveBeenCalled();
  expect(tx.course.update).not.toHaveBeenCalled();
});
it("requires a retired login on both fresh pages, then binds only the named dated public result",async()=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  db.$queryRaw.mockResolvedValue([old]);
  tx.$queryRaw.mockResolvedValue([old]);
  page.mockResolvedValueOnce({finalUrl:website,html:home+'<a href="'+login+'">Member Login</a>'});
  await verifyOutdoor();
  expect(queue).not.toHaveBeenCalled();
  await expect(verifyOutdoor()).rejects.toThrow("Test boundary");
  expect(tx.courseMonitoringEvent.create.mock.calls[0][0].data.audit).toMatchObject({priorBookingUrl:login,
    officialReadAt:now.toISOString(),monitoringProofRecorded:false});
  expect(page.mock.calls.every(([url])=>url===website || url===details)).toBe(true);
});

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
