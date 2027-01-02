import {afterEach,beforeEach,expect,it,vi} from "vitest";

const {db,tx,inspect,read,course,coverage}=vi.hoisted(()=>{
  const course={id:"c"+"a".repeat(23),name:"Elmwood 18 Hole Golf Course",family:"SOURCE_MISSING",
    website:"https://parks.cityofomaha.org/golf/elmwood",address:"6232 Pacific St, Omaha, NE 68106, USA",
    timeZone:"America/Chicago",updatedAt:new Date("2026-12-15T00:00:00Z"),bookingMetadata:null,bookingMethod:"UNKNOWN",
    automationEligibility:"UNKNOWN",detectedBookingUrl:null,incidentId:"incident",incidentStatus:"AUTO_INVESTIGATING",
    cycle:3,revision:6,loginReview:false};
  const store=()=>({$queryRaw:vi.fn(),course:{update:vi.fn(),findFirst:vi.fn()},localReaderJob:{findFirst:vi.fn()},
    courseMonitoringEvent:{create:vi.fn(),findUnique:vi.fn()},automationRun:{findFirst:vi.fn()},
    courseMonitoringStatus:{findUnique:vi.fn(),update:vi.fn()},courseSupportIncident:{findUnique:vi.fn(),update:vi.fn()},
    user:{upsert:vi.fn()},teeSearch:{count:vi.fn(),create:vi.fn()}});
  const tx=store();
  const db={...store(),courseOffering:{findMany:vi.fn()},$transaction:vi.fn((op:(client:typeof tx)=>Promise<unknown>)=>op(tx))};
  return {db,tx,course,inspect:vi.fn(),read:vi.fn(),coverage:vi.fn()};
});
vi.mock("@/lib/prisma",()=>({prisma:db}));
vi.mock("@/lib/course-discovery/chronogolf-executor",()=>({inspectChronogolf:inspect}));
vi.mock("@/lib/automation/course-provider-read",()=>({fetchCourseTeeSheet:read}));
vi.mock("@/lib/automation/outdoor-opening-check",()=>({dueOpeningChecks:async()=>[]}));
vi.mock("@/lib/automation/outdoor-directory-website",()=>({currentCityReview:vi.fn(async()=>true)}));
vi.mock("@/lib/automation/reviewed-outdoor-round",()=>({reviewedCalendars:async()=>[]}));
vi.mock("@/lib/operator/coverage",()=>({loadCoverage:coverage}));
vi.mock("node:fs",async original=>({...await original<typeof import("node:fs")>(),readFileSync:()=> "[]"}));

const argv=process.argv,at=new Date("2026-12-18T10:03:00Z"),observed=new Date(+at-20000),stateChangedAt=new Date(+at-10000);
const url="https://www.chronogolf.com/club/elmwood-park-golf-course";
const layout={uuid:"7657db51-4e0c-4bc7-8e98-bd0a705370af",name:"Elmwood Park",layoutHoles:18};
const job={id:"signed",deviceId:"device",claimedAt:observed,completedAt:observed,status:"COMPLETED",
  createdAt:observed,jobExpiresAt:new Date(+observed+240000),resultExpiresAt:new Date(+observed+240000),teeSearchId:null,
  verificationKey:"directory:omaha:v2:"+Math.floor(+observed/3600000),courseKey:"directory:omaha",
  purpose:"OFFICIAL_SOURCE_DISCOVERY",bookingUrl:"https://parks.omaha.gov/golf-course/",
  requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",requiredParserVersion:3,readerVersion:"directory-v1",players:1,
  result:{purpose:"OUTDOOR_DIRECTORY",directory:"omaha",readerVersion:"directory-v1",jobId:"signed",
    observedAt:observed.toISOString(),paused:false,entries:[],bookingLinks:[{name:"Elmwood Park Golf Course",url}]}};
const incident={id:course.incidentId,courseId:course.id,status:course.incidentStatus,failureClass:"MISSING_SOURCE",
  cycle:3,revision:6,engineeringOnly:false,humanReviewReason:null,decisionActorId:null,activeRealSearchCount:0};

beforeEach(()=>{
  vi.clearAllMocks();
  selectCoverage([course]);
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(at);
  vi.stubEnv("SCHEDULED_VERIFICATION","1");
  vi.stubEnv("OUTDOOR_RECOVERY_IDS",course.id);
  vi.stubEnv("USERPROFILE","test");
  vi.stubEnv("DATABASE_URL","postgresql://unused.invalid/fixture");
  vi.stubEnv("AUTOMATION_API_KEY","fixture");
  vi.stubGlobal("fetch",vi.fn(async()=>{throw Error("Unexpected request");}));
  process.argv=["node","fixture.ts","--responder","--rotation","--apply",course.name];
  for(const owner of [db,tx]){
    owner.teeSearch.count.mockResolvedValue(0);
    owner.course.findFirst.mockResolvedValue({...course,monitoringStatus:{stateChangedAt}});
    owner.automationRun.findFirst.mockResolvedValue(null);
    owner.localReaderJob.findFirst.mockResolvedValue(job);
    owner.courseMonitoringEvent.findUnique.mockResolvedValue({courseId:course.id,incidentId:incident.id,
      eventType:"REVALIDATION_REQUESTED",fromState:"ENGINEERING_VERIFICATION_NEEDED",toState:course.incidentStatus,
      occurredAt:stateChangedAt,source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:url,
      audit:{action:"outdoor_scheduled_review_v1",priorReason:"AUTOMATION_STALLED",cycle:3,priorCycle:2,
        sourceEvidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[url]])}});
  }
  db.courseOffering.findMany.mockResolvedValue([{id:"offering",courseId:course.id}]);
  db.$queryRaw.mockResolvedValue([course]);
  tx.$queryRaw.mockReset().mockResolvedValueOnce([{createdAt:at}]).mockResolvedValue([course]);
  tx.courseSupportIncident.findUnique.mockResolvedValue(incident);
  tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:course.incidentStatus,revision:4,stateChangedAt});
  tx.user.upsert.mockResolvedValue({id:"test",email:"outdoor-verification@example.org"});
  tx.teeSearch.create.mockImplementation(()=>{throw Error("Stopped at test boundary");});
  inspect.mockResolvedValue({profileUrl:url,timeZone:course.timeZone,clubId:51,courses:[layout]});
  read.mockResolvedValue({targetDateStatus:"OPEN",slots:[{courseId:course.id,startsAt:"2026-12-19T08:30:00",availableSpots:2}]});
});
function selectCoverage(rows:typeof course[]) {
  coverage.mockResolvedValue({rows:rows.map(({id,name})=>({id,name,mode:"OUTDOOR",access:"PUBLIC",active:0}))});
}
afterEach(()=>{process.argv=argv;vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();});

it.each(["ready","new primary openings","second day emptied","changed facility","new release window","expired receipt","owner took over",
    "evening primary","evening alternate","evening window changed"])(
  "checks the municipal day again before a detached search when %s",async change=>{
    const send=process.send;
    const notify=vi.fn(()=>true);
    process.send=notify;
    try {
      const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
      const {currentCityReview}=await import("./outdoor-directory-website");
      const first=change==="evening primary" || change==="evening window changed";
      const when=change.startsWith("evening")?new Date("2026-12-19T01:10:00Z"):at;
      vi.setSystemTime(when);
      const emptyDay="2026-12-19",day=first?emptyDay:"2026-12-20",providerCourse="a".repeat(24);
      const ticket={id:course.id,incidentId:incident.id,revision:6,cycle:3,job:job.id,priorJob:"old",
        checked:+when-86400000,next:+when,observed:+when-20000,readAt:+when-5000,day,emptyDay:first?undefined:emptyDay,facility:13485,providerCourse};
      vi.stubEnv("OUTDOOR_CITY_REVIEWS",JSON.stringify([ticket]));
      vi.stubEnv("OUTDOOR_OPENING_RELEASE","e".repeat(40));
      const candidate={...course,incidentStatus:"NEEDS_HUMAN"};
      const limits={bookingWindowDaysAhead:null,bookingReleaseTimeLocal:null};
      for(const store of [db,tx]){
        store.course.findFirst.mockResolvedValue({...limits,offerings:[{...limits,kind:"OUTDOOR",
          bookingWindowDaysAhead:store===tx && change==="new release window"?1:
            store===tx && change==="evening window changed"?0:first?1:null}]});
        store.automationRun.findFirst.mockResolvedValue({id:"proof"});
      }
      db.$queryRaw.mockResolvedValue([candidate]);
      tx.$queryRaw.mockReset().mockResolvedValueOnce([{createdAt:change==="expired receipt"?new Date(+when+300000):when}])
        .mockResolvedValue([candidate]);
      tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:"ENGINEERING_VERIFICATION_NEEDED",revision:4,stateChangedAt});
      tx.courseSupportIncident.findUnique.mockResolvedValue({...incident,status:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED"});
      vi.mocked(currentCityReview).mockReset().mockResolvedValueOnce(true).mockResolvedValue(change!=="owner took over");
      const dates:string[]=[];
      vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL)=>{
        const target=new URL(String(input));
        if(target.pathname.includes("facilities"))return Response.json([{id:ticket.facility,name:course.name,
          address:course.address,timeZone:course.timeZone,isSimulator:false,locality:"Omaha",region:"NE",country:"US",
          courseId:change==="changed facility"?"b".repeat(24):providerCourse}]);
        const requested=target.searchParams.get("date")!;
        dates.push(requested);
        const open=(requested===day && change!=="second day emptied") || change==="new primary openings";
        const courseId=change==="changed facility"?"b".repeat(24):providerCourse;
        return Response.json([{courseId,teetimes:open?[{courseId,teetime:requested+"T16:00:00Z",
          rates:[{allowedPlayers:[1,2,3,4],holes:18}]}]:[]}]);
      }));
      if(change==="ready" || change==="evening primary" || change==="evening alternate"){
        await expect(verifyOutdoor()).rejects.toThrow("Stopped at test boundary");
        expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({date:new Date(day+"T00:00:00Z"),
          trafficClass:"TEST",syntheticMultiCycle:true,additionalEmails:[]});
        expect(tx.courseMonitoringEvent.create.mock.calls[0][0].data.audit).toMatchObject({
          providerDay:day,monitoringProofRecorded:false});
      } else {
        if(change==="expired receipt")await expect(verifyOutdoor()).rejects.toThrow("selection changed");
        else if(change==="owner took over" || change==="new release window" || change==="evening window changed")
          await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
        else await expect(verifyOutdoor()).resolves.toBeUndefined();
        expect(tx.teeSearch.create).not.toHaveBeenCalled();
        expect(tx.course.update).not.toHaveBeenCalled();
        expect(tx.courseSupportIncident.update).not.toHaveBeenCalled();
      }
      expect(dates).toEqual(first || change==="new primary openings"?[emptyDay]:[emptyDay,day]);
      if(change==="new primary openings" || change==="second day emptied") {
        expect(notify).toHaveBeenCalledWith({type:"city-calendar-recheck",ticket,
          ...(change==="new primary openings"?{result:"PRIMARY_OPENINGS"}:
            {result:"NO_OPENINGS",reason:"NO_TIMES",firstReason:"NO_TIMES"})});
      }
      if(change==="changed facility")expect(notify).not.toHaveBeenCalled();
    }finally{
      if(send)process.send=send;
      else delete process.send;
    }
  });

it.each(["primary ready","primary withdrawn","changed directory"])(
  "rechecks a signed alternate separately when the batch picks tomorrow and %s",async change=>{
    const {signedCityConflicts,isolateSignedCityRetry,cityFacilityPrefix}=await import("./outdoor-city-calendar");
    const verifyOutdoor=async()=>{
      vi.resetModules();
      await (await import("../../../scripts/automation/verify-outdoor")).verifyOutdoor();
    };
    const first={...course,incidentStatus:"NEEDS_HUMAN"};
    const second={...first,id:"c"+"b".repeat(23),incidentId:"other",name:"Benson Championship Golf Course",
      address:"5333 N 72nd St, Omaha, NE 68134, USA",website:"https://parks.cityofomaha.org/golf/18-hole-golf-courses/benson"};
    const batch=[first,second];
    const facilities=batch.map((c,i)=>({id:13485+i,name:c.name,address:c.address,timeZone:c.timeZone,
      isSimulator:false,locality:"Omaha",region:"NE",country:"US",courseId:(i?"b":"a").repeat(24)}));
    const signed={...job,result:{...job.result,bookingLinks:facilities.map(f=>({name:f.name,url:cityFacilityPrefix+f.id}))}};
    const limits={bookingWindowDaysAhead:null,bookingReleaseTimeLocal:null};
    for(const store of [db,tx]) {
      store.localReaderJob.findFirst.mockResolvedValue(signed);
      store.course.findFirst.mockResolvedValue({...limits,offerings:[{...limits,kind:"OUTDOOR"}]});
    }
    if(change==="changed directory")tx.localReaderJob.findFirst.mockResolvedValue(null);
    tx.courseMonitoringStatus.findUnique.mockResolvedValue({state:"ENGINEERING_VERIFICATION_NEEDED",revision:4,stateChangedAt});
    function select(rows:typeof course[]) {
      vi.stubEnv("OUTDOOR_RECOVERY_IDS",rows.map(c=>c.id).join(","));
      process.argv=["node","fixture.ts","--responder","--rotation","--apply",...rows.map(c=>c.name)];
      selectCoverage(rows);
      db.courseOffering.findMany.mockResolvedValue(rows.map(c=>({id:"offering"+c.id,courseId:c.id})));
      db.$queryRaw.mockResolvedValue(rows);
      tx.$queryRaw.mockReset().mockResolvedValueOnce([{createdAt:at}])
        .mockResolvedValue(change==="primary withdrawn"?[second]:rows);
      tx.courseSupportIncident.findUnique.mockResolvedValue({...incident,id:rows[0].incidentId,courseId:rows[0].id,
        status:"NEEDS_HUMAN",humanReviewReason:"AUTOMATION_STALLED"});
    }
    const reads:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL)=>{
      const target=new URL(String(input));
      if(target.pathname.includes("facilities"))return Response.json(facilities);
      const day=target.searchParams.get("date")!;
      const facility=Number(target.searchParams.get("facilityIds"));
      const {courseId}=facilities.find(f=>f.id===facility)!;
      reads.push(facility+"/"+day);
      const open=facility===13485 || day==="2026-12-20";
      return Response.json([{courseId,teetimes:open?[{courseId,teetime:day+"T16:00:00Z",
        rates:[{allowedPlayers:[1,2,3,4],holes:18}]}]:[]}]);
    }));
    const original=process.send;
    const notify=vi.fn((message:unknown)=>{void message;return true;});
    process.send=notify;
    try {
      select(batch);
      await expect(verifyOutdoor()).rejects.toThrow(change==="primary ready"?"Stopped at test boundary":"No eligible responder courses remain");
      if(change==="changed directory") {
        expect(notify).not.toHaveBeenCalled();
        return;
      }
      expect(notify).toHaveBeenCalledOnce();
      if(change==="primary withdrawn")expect(tx.teeSearch.create).not.toHaveBeenCalled();
      else expect(tx.teeSearch.create.mock.calls[0][0].data.preferences.create).toEqual([
        expect.objectContaining({courseId:first.id})]);
      const conflicts=signedCityConflicts();
      expect(conflicts.receive(notify.mock.calls[0][0],batch,batch,at)).toBe(true);
      const item={...second,fingerprint:"unchanged"};
      const attempt=conflicts.retry(item,undefined,+at)!;
      expect(attempt.recheckAt).toBe(+at+300000);
      expect(conflicts.retry(item,attempt,+at+600000)).toBeUndefined();
      const prior={[second.id]:attempt};
      expect(isolateSignedCityRetry(batch,prior)).toEqual([first]);
      const next=isolateSignedCityRetry([second,first],prior);
      expect(next).toEqual([second]);
      select(next);
      reads.length=0;
      await expect(verifyOutdoor()).rejects.toThrow("Stopped at test boundary");
      expect(reads).toEqual(["13486/2026-12-19","13486/2026-12-20"]);
      expect(tx.teeSearch.create.mock.calls.at(-1)![0].data.date).toEqual(new Date("2026-12-20T00:00:00Z"));
    } finally {
      vi.resetModules();
      if(original)process.send=original;
      else delete process.send;
    }
  });

it.each(["MISSING_SOURCE","MISSING_METADATA"])("queues only an isolated verification after a signed city handoff for %s",async failureClass=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  tx.courseSupportIncident.findUnique.mockResolvedValue({...incident,failureClass});
  await expect(verifyOutdoor()).rejects.toThrow("Stopped at test boundary");
  for(const owner of [db,tx])expect(owner.courseMonitoringEvent.findUnique).toHaveBeenCalledOnce();
  expect(tx.course.update.mock.calls[0][0].data).toMatchObject({detectedBookingUrl:url,detectedPlatform:"CHRONOGOLF",
    bookingMetadata:{clubId:51,courseIds:[layout.uuid],requireCourseIdentity:true},bookingAccessMode:"PUBLIC_SIGNED_OUT"});
  expect(tx.course.update.mock.calls[0][0].data).not.toHaveProperty("website");
  expect(tx.courseMonitoringEvent.create.mock.calls[0][0].data.audit).toMatchObject({
    action:"verified_public_calendar",cycle:4,jobId:job.id,monitoringProofRecorded:false});
  expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({trafficClass:"TEST",syntheticMultiCycle:true,additionalEmails:[]});
  expect(fetch).not.toHaveBeenCalled();
});

const cityWidget="https://www.chronogolf.com/club/51/widget?medium=widget&source=club";
function signedWidget(link=cityWidget) {
  return {...job,result:{...job.result,bookingLinks:[{name:"Elmwood Park Golf Course",url:link}]}};
}
function grantWidgetReview() {
  for(const store of [db,tx]){
    store.localReaderJob.findFirst.mockResolvedValue(signedWidget());
    store.courseMonitoringEvent.findUnique.mockResolvedValue({courseId:course.id,incidentId:incident.id,
      eventType:"REVALIDATION_REQUESTED",fromState:"ENGINEERING_VERIFICATION_NEEDED",toState:course.incidentStatus,
      occurredAt:stateChangedAt,source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:cityWidget,
      audit:{action:"outdoor_scheduled_review_v1",priorReason:"AUTOMATION_STALLED",cycle:3,priorCycle:2,
        sourceEvidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[cityWidget]])}});
  }
  inspect.mockResolvedValue({profileUrl:url,widgetSourceUrl:cityWidget,timeZone:course.timeZone,clubId:51,courses:[layout]});
}
it("rechecks the exact signed city widget but binds only the verified public club page",async()=>{
  const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
  grantWidgetReview();
  await expect(verifyOutdoor()).rejects.toThrow("Stopped at test boundary");
  expect(inspect).toHaveBeenCalledWith(expect.objectContaining({bookingUrl:cityWidget,
    officialUrl:job.bookingUrl,venueAddress:course.address}),expect.anything());
  expect(read).toHaveBeenCalledWith(expect.objectContaining({detectedBookingUrl:url,
    bookingMetadata:{bookingBaseUrl:url,clubId:51,requireCourseIdentity:true,courseIds:[layout.uuid]}}),expect.any(Date),2,false);
  expect(tx.course.update.mock.calls[0][0].data).toMatchObject({detectedBookingUrl:url,detectedPlatform:"CHRONOGOLF"});
  expect(tx.courseMonitoringEvent.create.mock.calls[0][0].data).toMatchObject({evidenceUrl:url,
    audit:{action:"verified_public_calendar",jobId:job.id,monitoringProofRecorded:false}});
  expect(tx.teeSearch.create.mock.calls[0][0].data).toMatchObject({trafficClass:"TEST",additionalEmails:[]});
  expect(fetch).not.toHaveBeenCalled();
});
it.each(["different city link","prior club link","different scheduled review","new booking demand"])(
  "withholds a verified widget when the write boundary sees %s",async change=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    grantWidgetReview();
    if(change==="different city link")tx.localReaderJob.findFirst.mockResolvedValue(signedWidget(cityWidget.replace("/51/","/52/")));
    if(change==="prior club link")tx.localReaderJob.findFirst.mockResolvedValue(job);
    if(change==="different scheduled review")tx.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    if(change==="new booking demand")tx.courseSupportIncident.findUnique.mockResolvedValue({...incident,activeRealSearchCount:1});
    await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
    expect(read).toHaveBeenCalledOnce();
    expect(tx.course.update).not.toHaveBeenCalled();
    expect(tx.courseSupportIncident.update).not.toHaveBeenCalled();
    expect(tx.teeSearch.create).not.toHaveBeenCalled();
  });

it.each(["new directory job","different owner","stale review","live demand","empty calendar"])(
  "drops the city handoff after %s",async change=>{
    const {verifyOutdoor}=await import("../../../scripts/automation/verify-outdoor");
    if(change==="new directory job")tx.localReaderJob.findFirst.mockResolvedValue({...job,id:"new",result:{...job.result,jobId:"new"}});
    if(change==="different owner")tx.automationRun.findFirst.mockResolvedValue({id:"other"});
    if(change==="stale review")tx.courseMonitoringEvent.findUnique.mockResolvedValue(null);
    if(change==="live demand")tx.courseSupportIncident.findUnique.mockResolvedValue({...incident,activeRealSearchCount:1});
    if(change==="empty calendar")read.mockResolvedValue({targetDateStatus:"OPEN",slots:[]});
    if(change==="empty calendar"){
      await expect(verifyOutdoor()).resolves.toBeUndefined();
      expect(db.$transaction).not.toHaveBeenCalled();
    } else await expect(verifyOutdoor()).rejects.toThrow("No eligible responder courses remain");
    expect(tx.courseSupportIncident.update).not.toHaveBeenCalled();
    expect(tx.course.update).not.toHaveBeenCalled();
    expect(tx.teeSearch.create).not.toHaveBeenCalled();
  });
