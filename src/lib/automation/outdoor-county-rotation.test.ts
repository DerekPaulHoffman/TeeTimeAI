import {afterEach,beforeEach,expect,it,vi} from "vitest";

const {candidate,db,saved,reader,uncoupled,transaction}=vi.hoisted(()=>{
  const candidate={id:"c"+"a".repeat(23),name:"Latah Creek Golf Course",family:"SOURCE_MISSING",
    website:"https://www.spokanecounty.org/1141/Hangman-Valley",address:"2210 E Hangman Valley Rd, Spokane, WA 99223, USA",
    timeZone:"America/Los_Angeles",updatedAt:new Date("2026-12-15T00:00:00Z"),bookingMetadata:null,bookingMethod:"UNKNOWN",
    automationEligibility:"UNKNOWN",detectedBookingUrl:null,incidentId:"incident",incidentStatus:"NEEDS_HUMAN",
    cycle:3,revision:6,loginReview:false};
  const transaction={
    $queryRaw:vi.fn(),course:{update:vi.fn(),findFirst:vi.fn()},courseMonitoringEvent:{create:vi.fn(),findUnique:vi.fn()},
    automationRun:{findFirst:vi.fn()},
    courseMonitoringStatus:{findUnique:vi.fn(),update:vi.fn()},courseSupportIncident:{findUnique:vi.fn(),update:vi.fn()},
    user:{upsert:vi.fn()},teeSearch:{count:vi.fn(),create:vi.fn()},
  };
  const db={teeSearch:{count:vi.fn()},courseOffering:{findMany:vi.fn()},$queryRaw:vi.fn(),
    course:{findFirst:vi.fn()},courseMonitoringEvent:{findUnique:vi.fn()},automationRun:{findFirst:vi.fn()},
    $transaction:vi.fn((op:(tx:typeof transaction)=>Promise<unknown>)=>op(transaction))};
  return {candidate,db,transaction,saved:vi.fn(),reader:vi.fn(),uncoupled:vi.fn()};
});
vi.mock("@/lib/prisma",()=>({prisma:db}));
vi.mock("@/lib/automation/db-service",()=>({recordAndApplyBrowserDiscoveryToCourse:uncoupled}));
vi.mock("@/lib/automation/search-monitoring-discovery",async original=>({
  ...await original<typeof import("./search-monitoring-discovery")>(),readOfficialOutdoorPage:reader,
}));
vi.mock("@/lib/automation/outdoor-opening-check",()=>({dueOpeningChecks:async()=>[]}));
vi.mock("@/lib/automation/reviewed-outdoor-round",()=>({reviewedCalendars:async()=>[]}));
vi.mock("@/lib/operator/coverage",()=>({loadCoverage:async()=>({rows:[{id:candidate.id,mode:"OUTDOOR",name:candidate.name,access:"PUBLIC",active:0}]})}));
vi.mock("node:fs",async original=>({...await original<typeof import("node:fs")>(),readFileSync:()=> "[]"}));

const at=new Date("2026-12-18T10:00:00Z"),tx=transaction;
const portal="https://bookateetime.teequest.com/course/42";
const provider='<input name="selectedCourse" id="course" checked value="42-1"><label for="course">Latah Creek</label>'+
  '<input name="selectedHoles" checked value="18"><address>2210 E Hangman Valley Road, Spokane, WA 99223</address>';
const slots=provider+'<input id="teeDate" value="12/19/2026"><div id="search" data-initial-players="2">Booking as Public</div>'+
  '<div id="teeTimes"><div class="tee-time" data-date-time="202612191030" data-available="3"></div></div>';
const incident={id:candidate.incidentId,courseId:candidate.id,status:"NEEDS_HUMAN",failureClass:"MISSING_SOURCE",
  cycle:3,revision:6,humanReviewReason:"SOURCE_UNVERIFIED",decisionActorId:null};
const argv=process.argv;
beforeEach(()=>{
  vi.clearAllMocks();
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(at);
  vi.stubEnv("SCHEDULED_VERIFICATION","1");
  vi.stubEnv("OUTDOOR_RECOVERY_IDS",candidate.id);
  vi.stubEnv("USERPROFILE","test");
  vi.stubEnv("DATABASE_URL","postgresql://unused.invalid/fixture");
  vi.stubEnv("AUTOMATION_API_KEY","fixture");
  process.argv=["node","fixture.ts","--responder","--rotation","--apply",candidate.name];
  db.teeSearch.count.mockResolvedValue(0);
  db.courseOffering.findMany.mockResolvedValue([{id:"offering",courseId:candidate.id}]);
  db.$queryRaw.mockResolvedValue([candidate]);
  reader.mockImplementation(async (url:string)=>({finalUrl:url,html:'<h1>Latah Creek Golf Course</h1><iframe src="'+portal+'"></iframe>'}));
  vi.stubGlobal("fetch",vi.fn(async (url:string)=>{
    if(url===portal)return new Response(provider);
    if(url==="https://bookateetime.teequest.com/search/42-1/2026-12-19?selectedPlayers=2&selectedHoles=18&resetMember=true")
      return new Response(slots);
    throw Error("Unexpected outbound call");
  }));
  tx.$queryRaw.mockReset().mockResolvedValueOnce([{createdAt:at}]).mockResolvedValue([candidate]);
  tx.courseSupportIncident.findUnique.mockResolvedValue(incident);
  tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:"ENGINEERING_VERIFICATION_NEEDED",revision:4,stateChangedAt:candidate.updatedAt});
  tx.user.upsert.mockResolvedValue({id:"test",email:"outdoor-verification@example.org"});
  tx.teeSearch.count.mockResolvedValue(0);
  tx.teeSearch.create.mockImplementation((input)=>{saved(input);throw Error("Stopped at test boundary");});
});
afterEach(()=>{process.argv=argv;vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();});

it("carries a new named county calendar through the verifier into one atomic monitoring request",async()=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  await expect(verifyOutdoor()).rejects.toThrow("Stopped at test boundary");
  expect(reader).toHaveBeenCalledTimes(1);
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  expect(uncoupled).not.toHaveBeenCalled();
  expect(tx.courseSupportIncident.update).toHaveBeenCalledWith(expect.objectContaining({
    where:expect.objectContaining({revision:6,cycle:3,activeBatchId:null,activeRealSearchCount:0}),
    data:expect.objectContaining({status:"AUTO_INVESTIGATING",providerFamilyKey:"TEEQUEST",bookingUrlSnapshot:portal,engineeringOnly:true})}));
  expect(tx.course.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    detectedBookingUrl:portal,bookingMetadata:expect.objectContaining({sheet:"42-1"}),bookingAccessMode:"PUBLIC_SIGNED_OUT"})}));
  expect(tx.courseMonitoringEvent.create.mock.calls[0][0].data.audit.monitoringProofRecorded).toBe(false);
  expect(saved).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    trafficClass:"TEST",syntheticMultiCycle:true,additionalEmails:[],preferences:{create:[{courseId:candidate.id,offeringId:"offering",rank:1}]}})}));
});

function scheduledReview() {
  const stateChangedAt=new Date(+at-10000);
  const scheduled={...candidate,incidentStatus:"AUTO_INVESTIGATING"};
  const event={courseId:candidate.id,incidentId:incident.id,eventType:"REVALIDATION_REQUESTED",
    fromState:"ENGINEERING_VERIFICATION_NEEDED",toState:"AUTO_INVESTIGATING",occurredAt:stateChangedAt,
    source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:portal,audit:{action:"outdoor_scheduled_review_v1",
      priorReason:"SOURCE_UNVERIFIED",cycle:3,priorCycle:2,sourceEvidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[portal]])}};
  db.$queryRaw.mockResolvedValue([scheduled]);
  tx.$queryRaw.mockReset().mockResolvedValueOnce([{createdAt:at}]).mockResolvedValue([scheduled]);
  for(const owner of [db,tx]){
    owner.course.findFirst.mockResolvedValue({...scheduled,monitoringStatus:{stateChangedAt}});
    owner.automationRun.findFirst.mockResolvedValue(null);
    owner.courseMonitoringEvent.findUnique.mockResolvedValue(event);
  }
  tx.courseSupportIncident.findUnique.mockResolvedValue({...incident,status:scheduled.incidentStatus,humanReviewReason:null});
  tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:scheduled.incidentStatus,revision:4,stateChangedAt});
  return event;
}

it.each(["iframe","button"])("allows the exact scheduled county %s and rechecks authorization in the transaction",async source=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  scheduledReview();
  if(source==="button")reader.mockImplementation(async (finalUrl:string)=>({finalUrl,
    html:'<h1>Latah Creek Golf Course</h1><a href="'+portal+'">Book a Tee Time</a>'}));
  await expect(verifyOutdoor()).rejects.toThrow("Stopped at test boundary");
  for(const owner of [db,tx])expect(owner.courseMonitoringEvent.findUnique).toHaveBeenCalledWith(
    expect.objectContaining({where:{idempotencyKey:"outdoor-review-incident-3"}}));
  expect(tx.course.update).toHaveBeenCalledTimes(1);
  expect(tx.courseMonitoringEvent.create.mock.calls[0][0].data.audit.monitoringProofRecorded).toBe(false);
  expect(saved).toHaveBeenCalledTimes(1);
});

it.each(["generic review","another facility","another owner","expired","wrong cycle","missing evidence"])(
  "cannot carry forward an existing assignment with %s",async change=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    const event=scheduledReview();
    const other=portal.replace("42","43");
    if(change==="generic review")tx.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    if(change==="another facility")tx.courseMonitoringEvent.findUnique.mockResolvedValue({...event,evidenceUrl:other,
      audit:{...event.audit,sourceEvidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[other]])}});
    if(change==="another owner"){
      reader.mockImplementation(async (finalUrl:string)=>({finalUrl,
        html:'<h1>Latah Creek Golf Course</h1><a href="'+portal+'">Book a Tee Time</a>'}));
      tx.automationRun.findFirst.mockResolvedValue({id:"active"});
    }
    if(change==="expired"){
      const stateChangedAt=new Date(+at-86400001);
      tx.course.findFirst.mockResolvedValue({...candidate,monitoringStatus:{stateChangedAt}});
      tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:"AUTO_INVESTIGATING",revision:4,stateChangedAt});
      tx.courseMonitoringEvent.findUnique.mockResolvedValue({...event,occurredAt:stateChangedAt});
    }
    if(change==="wrong cycle")tx.courseMonitoringEvent.findUnique.mockResolvedValue({...event,audit:{...event.audit,priorCycle:1}});
    if(change==="missing evidence")tx.courseMonitoringEvent.findUnique.mockResolvedValue({...event,audit:{...event.audit,sourceEvidenceKey:null}});
    await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
    expect(tx.courseSupportIncident.update).not.toHaveBeenCalled();
    expect(tx.course.update).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  });

it("does not request a denied county page again for each possible provider",async()=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  reader.mockRejectedValue(Error("Official page unavailable"));
  await verifyOutdoor();
  expect(reader).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
  expect(db.$transaction).not.toHaveBeenCalled();
});

it.each(["claimed","superseded","assigned","different day"])("cannot apply the facility if %s at commit",async change=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  tx.$queryRaw.mockReset().mockResolvedValueOnce([{createdAt:change==="different day"?new Date(+at+86400000):at}])
    .mockResolvedValue(change==="claimed"?[]:[change==="superseded"?{...candidate,revision:7}:candidate]);
  if(change==="assigned")tx.courseSupportIncident.findUnique.mockResolvedValue({...incident,decisionActorId:"operator"});
  await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
  expect(uncoupled).not.toHaveBeenCalled();
  expect(tx.courseSupportIncident.update).not.toHaveBeenCalled();
  expect(tx.course.update).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
});
