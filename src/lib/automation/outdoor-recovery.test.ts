import { describe,expect,it } from "vitest";
import {countyPortal,nextEvidence} from "./outdoor-followup";
import {publicSheets} from "../local-reader/course-key";
import {citySheet,movedCityPage,openingCheckFingerprint,openingCheckRetryDelay,openingReaderBarrier,partitionOutdoorChecks,reviewedSheet,scheduledOutdoorSearch} from "./outdoor-recovery";
import { preferredSourceFinding, changedOutdoorSource, unchangedOutdoorSource, recordOutdoorAttempt, outdoorRetryDelay, calendarLead,chooseOutdoorWork,outdoorTestStarted,repeatOutdoorProof,sameCalendarWrite,verifiedSheetIdentity } from "./outdoor-recovery";
import { publicCatalogLink, publicBookingRedirect, namedPublicCalendar, facilitySheets,discoverNamedReader,findNamedReader } from "./outdoor-calendar-verification";
import { publicClubCaddieHeading } from "@/lib/adapters/clubcaddie";
import { createLocalReaderCourseVerificationKey } from "../local-reader/course-verification-key";
import { cpsCheck, cpsTimeout, reconcileCpsTimeout, readCpsBarrier, signedCpsBarrier } from "./outdoor-source-repair";
import { outdoorVerificationGroups, pendingCpsAttempt, recordSourceReview } from "./outdoor-recovery";

it("attributes scheduled verification only to one successful child and its exact stopped search",()=>{
  const receipt={type:"outdoor-check-stopped",searchId:"c"+"a".repeat(24)};
  expect(scheduledOutdoorSearch([receipt],0)).toBe(receipt.searchId);
  for (const code of [1,null]) expect(scheduledOutdoorSearch([receipt],code)).toBeNull();
  for (const reports of [[],[receipt,receipt],[{}],[null],[{...receipt,searchId:"invalid"}],
    [{...receipt,type:"manual"}],[receipt,{...receipt,searchId:"c"+"b".repeat(24)}]]) {
    expect(scheduledOutdoorSearch(reports,0)).toBeNull();
  }
});
const now=Date.parse("2026-12-22T12:00Z");
it.each([
  ["COUNTY_BOOKING_404","VERIFY_REOPENED_COUNTY_PORTAL","RESEARCH_REQUIRED"],
  ["COUNTY_PAGE_DENIED","VERIFY_REOPENED_COUNTY_PORTAL","CHECK_COURSE_IDENTITY"],
  ["CITY_BOOKING_PAUSED","CHECK_CITY_REOPENING","RESEARCH_REQUIRED"],
])("passes a confirmed reopening after %s to the next ordinary verifier once", (before,after,reason)=>{
  const item={id:"a",name:"Town",cycle:1,website:"https://town.example/",family:"SOURCE_MISSING",detectedBookingUrl:null};
  const report={id:"a",cycle:1,version:4,reason,urls:[],checked:new Date(now).toISOString()};
  const [{fingerprint}]=chooseOutdoorWork([item],[report],{},"1",now);
  const old=recordOutdoorAttempt(undefined,fingerprint,before,now);
  const handoff=recordSourceReview(old,fingerprint,after,now+1000,true);
  const [picked]=chooseOutdoorWork([item],[report],{a:handoff},"1",now+2000);
  expect(picked.fingerprint).toBe(fingerprint);
  expect(changedOutdoorSource(handoff,report)).toBe(false);
  expect(unchangedOutdoorSource(handoff,handoff.outcome)).toBe(true);
  expect(unchangedOutdoorSource(handoff,after,picked.fingerprint)).toBe(false);
  expect(unchangedOutdoorSource(handoff,after,"different")).toBe(true);
  expect(unchangedOutdoorSource(handoff,"COUNTY_PAGE_DENIED",picked.fingerprint)).toBe(true);
  const attempted=recordSourceReview(handoff,picked.fingerprint,after,now+3000,false);
  expect(chooseOutdoorWork([item],[report],{a:attempted},"1",now+4000)).toEqual([]);
  expect(recordSourceReview(attempted,fingerprint,after,now+5000,true).fingerprint).toBe(fingerprint);
});
it("backs off unchanged failures while fresh changed source evidence bypasses the delay once",()=>{
  const item={id:"a",name:"Town",cycle:1,website:"https://town.example/",family:"SOURCE_MISSING",detectedBookingUrl:null};
  const report={id:"a",cycle:1,version:4,reason:"CHECK_COURSE_IDENTITY",urls:["https://town.cps.golf/"],checked:new Date(now).toISOString()};
  const work=chooseOutdoorWork([item],[report],{},"1",now)[0];
  const previous=recordOutdoorAttempt(undefined,work.fingerprint,"SIGN_IN_LINK",now);
  const repeated=recordOutdoorAttempt(previous,work.fingerprint,"SIGN_IN_LINK",now);
  expect(outdoorRetryDelay(repeated)).toBe(2*86400000);
  expect(outdoorRetryDelay({...repeated,unchangedAttempts:100})).toBe(7*86400000);
  expect(unchangedOutdoorSource(repeated,"SIGN_IN_LINK")).toBe(true);
  expect(unchangedOutdoorSource(repeated,"SOURCE_UNAVAILABLE")).toBe(true);
  expect(unchangedOutdoorSource(repeated,"CHECK_NEW_BOOKING_LINK")).toBe(false);
  expect(unchangedOutdoorSource({...repeated,outcome:"CITY_BOOKING_PAUSED"},"CHECK_CITY_REOPENING")).toBe(false);
  expect(unchangedOutdoorSource({...repeated,outcome:"CHECK_CITY_REOPENING"},"CHECK_CITY_REOPENING")).toBe(true);
  expect(preferredSourceFinding("NO_DIRECTORY_MATCH","RECHECK_REOPENING")).toBe("RECHECK_REOPENING");
  expect(preferredSourceFinding("NO_DIRECTORY_MATCH","CHECK_NEW_BOOKING_LINK")).toBe("CHECK_NEW_BOOKING_LINK");
  expect(preferredSourceFinding("NO_DIRECTORY_MATCH","SOURCE_UNAVAILABLE")).toBe("NO_DIRECTORY_MATCH");
  expect(chooseOutdoorWork([{...item,strategyVersion:"2"}],[report],{a:repeated},"1",now)).toHaveLength(1);
  const delays:number[]=[];
  chooseOutdoorWork([item],[report],{a:repeated},"1",now+1,(_id,_attempt,next)=>delays.push(next));
  expect(delays).toEqual([now+2*86400000]);
  expect(chooseOutdoorWork([item],[report],{a:{...repeated,checked:now+10000}},"1",now)).toHaveLength(1);
  expect(changedOutdoorSource(repeated,{...report,reason:"RECHECK_REOPENING",
    changedAt:new Date(now+1000).toISOString(),checked:new Date(now+1100).toISOString()})).toBe(true);
  expect(unchangedOutdoorSource(repeated,"VERIFY_REOPENED_COUNTY_PORTAL")).toBe(false);
  expect(chooseOutdoorWork([item],[report],{a:repeated},"1",now+86400000-1)).toEqual([]);
  expect(changedOutdoorSource(repeated,report)).toBe(false);
  const reopened={...report,checked:new Date(now+1000).toISOString(),evidenceKey:"stable-key",changedAt:new Date(now+1000).toISOString()};
  expect(changedOutdoorSource(repeated,reopened)).toBe(true);
  const picked=chooseOutdoorWork([item],[reopened],{a:repeated},"1",now+1000)[0];
  expect(picked).toBeDefined();
  const recorded=recordOutdoorAttempt(repeated,picked.fingerprint,"SIGN_IN_LINK",now+1000);
  expect(chooseOutdoorWork([item],[reopened],{a:recorded},"1",now+1000)).toEqual([]);
  expect(changedOutdoorSource(recorded,reopened)).toBe(false);
  expect(changedOutdoorSource(repeated,{...report,urls:["https://replacement.cps.golf/"]})).toBe(true);
});
it("selects a newly linked reader only from one matching official venue",()=>{
  const page="https://club.example/",name="Whispering Woods Golf Club";
  const url="https://fox.tenfore.golf/whisperingwoods";
  const html='<title>'+name+'</title><a href="'+url+'">Tee Times</a>';
  expect(discoverNamedReader(html,page,name)).toEqual({url,family:"TENFORE"});
  expect(discoverNamedReader(html,page,"Other Course")).toBeNull();
  expect(discoverNamedReader(html+'<a href="/other">Book Tee Times</a>',page,name)).toBeNull();
  expect(discoverNamedReader(html.replace("Tee Times","Members Only"),page,name)).toBeNull();
});
it("checks a due Connecticut course ahead of higher ranked nationwide research without bypassing its cooldown",()=>{
  const items=rows.map(c=>({...c,ct:c.id==="a",priority:c.id==="d"?-8:undefined}));
  const first=chooseOutdoorWork(items,reports,{},"35",now)[0];
  expect(first.id).toBe("a");
  const prior={a:{fingerprint:first.fingerprint,checked:now,outcome:"SIGN_IN_LINK"}};
  expect(chooseOutdoorWork(items,reports,prior,"35",now)[0].id).toBe("d");
});
it("scopes shared county checks and preserves ordinary course rotation after a failed read",()=>{
  const venue={name:"Latah Creek Golf Course",website:"https://www.spokanecounty.org/1141/Hangman-Valley",
    address:"2210 E Hangman Valley Rd, Spokane, WA 99223, USA"};
  expect(countyPortal(venue)).toBe("https://spokanecounty.szenconnect.com/");
  expect(countyPortal({...venue,address:null})).toBeNull();
  const items=rows.map(c=>({...c,priority:c.id==="d"?-6:undefined}));
  const pick=chooseOutdoorWork(items,reports,{},"35",now)[0];
  expect(pick.id).toBe("d");
  const prior={d:{fingerprint:pick.fingerprint,checked:now,outcome:"COUNTY_BOOKING_404"}};
  expect(chooseOutdoorWork(items,reports,prior,"35",now)[0].id).not.toBe("d");
  expect(chooseOutdoorWork(items,reports,prior,"35",now+21600000)[0].id).toBe("d");
});
it("distinguishes access issues from a calendar that needs verification",()=>{
  expect(nextEvidence("Our learning center",false)).toBe("VERIFY_PLAYABLE_COURSE");
  expect(nextEvidence("9-hole course",false)).toBe("COURSE_WITHOUT_VERIFIED_CALENDAR");
  expect(nextEvidence("Call to reserve tee times",false)).toBe("PHONE");
  expect(nextEvidence("Closed for the season",false)).toBe("RECHECK_REOPENING");
  expect(nextEvidence("members only",false)).toBe("VERIFY_PUBLIC_ACCESS");
  expect(nextEvidence("9-hole course",true)).toBe("CHECK_NEW_BOOKING_LINK");
});
it("revisits a missing course link once when signed evidence arrives after timeout",()=>{
  const venue={name:"Lakeside Village Golf & Athltc",address:"200 Village Lake Dr, Fayetteville, AR 72703, USA",
    website:"https://www.greensatlakeside.apartments/custompage.aspx",family:"SOURCE_MISSING",
    detectedBookingUrl:null,cycle:1,id:"lake",priority:-4};
  const now=Date.now();
  const reports=[{cycle:1,id:"lake",reason:"RESEARCH_REQUIRED",checked:new Date(now).toISOString(),version:4,urls:[]}];
  const work=(lateRead:boolean,fingerprint="",address=venue.address)=>chooseOutdoorWork([{...venue,address,lateRead}],
    reports,{lake:{checked:now,fingerprint,outcome:"READER_UNCONFIRMED"}},"39",now);
  const first=work(false)[0];
  expect(work(false,first.fingerprint)).toEqual([]);
  expect(work(true,first.fingerprint,"Other venue")).toEqual([]);
  const retry=work(true,first.fingerprint)[0];
  expect(retry.rank).toBe(-9);
  expect(work(true,retry.fingerprint)).toEqual([]);
  expect(work(false,retry.fingerprint)).toEqual([]);
});

it("keeps a stale website review out of the handoff to the dated calendar",()=>{
  const fingerprint=openingCheckFingerprint({url:publicSheets.lakeside.url,cycle:8,incidentStatus:"NEEDS_HUMAN"},"1.13.48");
  const prior={fingerprint,checked:0,outcome:"SOURCE_UNAVAILABLE"};
  const lake={id:"lake",fingerprint},other={id:"other",fingerprint},old={...lake,fingerprint:"old"};
  expect(unchangedOutdoorSource(prior,prior.outcome)).toBe(true);
  expect(openingCheckRetryDelay(prior.outcome)).toBe(5*60000);
  expect(partitionOutdoorChecks([other,lake],[lake],false)).toEqual({direct:[lake],research:[other]});
  expect(partitionOutdoorChecks([old],[lake],false).direct).toEqual([]);
  expect(partitionOutdoorChecks([lake],[],false).direct).toEqual([]);
  expect(partitionOutdoorChecks([lake],[lake],true).direct).toEqual([]);
  expect(openingCheckRetryDelay("READER_UNCONFIRMED")).toBe(3600000);
  expect(openingCheckRetryDelay("READER_ACCESS_CHALLENGE")).toBe(24*3600000);
});

it("applies the new GolfNow rendering retry only to the reviewed public facility",()=>{
  const {url}=publicSheets.lakeside;
  const row={cycle:8,url,incidentStatus:"AUTO_INVESTIGATING"};
  expect(JSON.parse(openingCheckFingerprint(row,"1.13.48"))).toEqual(["openings",8,url,"1.13.48","public-sheet-v9"]);
  const lake={family:"GOLFNOW",name:publicSheets.lakeside.name,url};
  expect(openingReaderBarrier(lake)).toBe(true);
  expect(openingReaderBarrier({...lake,url:url+"?other"})).toBe(false);
  expect(openingReaderBarrier({...lake,name:"Another club"})).toBe(false);
  expect(openingReaderBarrier({...lake,family:"PUBLIC_SHEET"})).toBe(true);
  expect(JSON.parse(openingCheckFingerprint({...row,url:url+"?other"},"1.13.48")))
    .toEqual(["openings",8,url+"?other","1.13.48"]);
});

it("only rechecks the updated ActivityReg calendar without resetting other cooldowns",()=>{
  const url="https://moorheadgolf.activityreg.com/teeTimes";
  const row={cycle:26,url,incidentStatus:"RESOLVED"};
  const key=openingCheckFingerprint(row,"1.13.48");
  expect(JSON.parse(key)).toEqual(["openings",26,url,"1.13.48","activityreg-date-v2"]);
  expect(openingCheckFingerprint({...row},"1.13.48")).toBe(key);
  for(const other of [url+"?demo","https://www.golfrev.com/go/tee_times/?htc=263&courseid=3811&r=1"]) {
    const old=["openings",26,other,"1.13.48"];
    expect(openingCheckFingerprint({...row,url:other},"1.13.48")).toBe(JSON.stringify(old));
    expect(openingCheckFingerprint({...row,url:other,incidentStatus:"NEEDS_HUMAN"},"1.13.48")).toBe(JSON.stringify([...old,"stalled"]));
  }
});

it("backs off public sheet access blocks without treating them as confirmed openings",()=>{
  expect(openingCheckRetryDelay("READER_ACCESS_CHALLENGE")).toBe(86400000);
  expect(openingCheckRetryDelay("awaiting_openings")).toBe(86400000);
  for(const result of ["WORKER_FAILED","incomplete","READER_UNCONFIRMED"])
    expect(openingCheckRetryDelay(result)).toBe(3600000);
  expect(scheduledOutdoorSearch([{type:"public-sheet-blocked",courseId:"course"}],0)).toBeNull();
});

it("requires the corrected Meadows reader before restarting monitoring",()=>{
  const url="https://moorheadgolf.activityreg.com/teeTimes";
  const c={name:"The Meadows",family:"PUBLIC_SHEET",detectedBookingUrl:url};
  const result={pageUrl:url,pageTitle:c.name,readerVersion:"public-sheet-v6",status:"NO_AVAILABILITY",slots:[]};
  expect(verifiedSheetIdentity(c,url,result)).toBe(true);
  for(const change of [{readerVersion:"public-sheet-v3"},{readerVersion:"public-sheet-v2"},{pageTitle:"Village Green"},{status:"READER_ERROR"}])
    expect(verifiedSheetIdentity(c,url,{...result,...change})).toBe(false);
});
const course={id:"a",cycle:4,name:"Course",family:"MEMBERSPORTS",website:"https://site.test/",
  detectedBookingUrl:"https://app.membersports.com/tee-times/42/123/0/8/0"};
const rows=[course,...["b","c","d"].map(id=>({...course,id,family:"SOURCE_MISSING",detectedBookingUrl:null}))];
const reports=rows.map(({id,cycle},i)=>({id,cycle,version:4,urls:[],checked:new Date(now).toISOString(),
  reason:["NEEDS_RENDERED_REVIEW","CHECK_PHONE","CHECK_COURSE_IDENTITY","NEEDS_RENDERED_REVIEW"][i]}));
describe("outdoor recovery",()=>{
  it("binds the Papillion iframe only to the Nebraska street address",()=>{
    const ne={name:"Eagle Hills Golf Course",website:"https://www.papillion.org/1088/Eagle-Tara-Golf-Courses",
      address:"501 Eagle Hills Dr, Papillion, NE 68133, USA"};
    const url="https://www.golfrev.com/go/tee_times/?htc=73&courseid=2054&fromiframe=yes";
    expect(reviewedSheet(ne,[])).toBe(url);
    const candidate={...ne,detectedBookingUrl:url,family:"PUBLIC_SHEET"};
    const current={pageUrl:url,pageTitle:ne.name,readerVersion:"public-sheet-v10",status:"NO_AVAILABILITY",slots:[]};
    expect(verifiedSheetIdentity(candidate,url,current)).toBe(true);
    for(const change of [{readerVersion:"public-sheet-v2"},{readerVersion:"public-sheet-v7"},
      {pageTitle:"Tara Hills Golf Course"},{status:"READER_ERROR"},{pageUrl:url+"&r=1"}])
      expect(verifiedSheetIdentity(candidate,url,{...current,...change})).toBe(false);
    expect(JSON.parse(openingCheckFingerprint({url,cycle:18,incidentStatus:"AUTO_INVESTIGATING"},"1.13.48")))
      .toEqual(["openings",18,url,"1.13.48","public-sheet-v10"]);
    expect(reviewedSheet({...ne,address:"605 N Edgewood Ln, Eagle, ID 83616, USA"},[url])).toBeNull();
    expect(reviewedSheet({...ne,name:"Tara Hills Golf Course"},[url])).toBeNull();
  });
  it("follows a city migration only with matching street, zip, club and dated openings",()=>{
    const c={website:"http://nashville.gov/Parks-and-Recreation/Golf-Courses/Shelby-Golf-Course.aspx",
      name:"Shelby Golf Course",address:"2021 Fatherland St, Nashville, TN 37206, USA"};
    const link="https://www.chronogolf.com/club/shelby-golf-course";
    const page={finalUrl:movedCityPage(c)!,html:'<title>Shelby Golf Course | Nashville.gov</title>2021 Fatherland Street,Nashville,TN,37206 <a href="'+link+'">Available Tee Times</a>'};
    expect(citySheet(c,page)).toBe(link);
    expect(citySheet({...c,address:null},page)).toBeNull();
    expect(citySheet(c,{...page,html:page.html.replace("37206","37203")})).toBeNull();
    expect(citySheet(c,{...page,html:page.html.replace("shelby-","other-")})).toBeNull();
    const url=link+"?date=2026-12-23&step=teetimes";
    const result={status:"AVAILABLE",slots:[{}],readerVersion:"chronogolf-rendered-v1",
      pageTitle:"Book Shelby Golf Course Tee Times in Nashville, Tennessee",pageUrl:url};
    const candidate={...c,family:"CHRONOGOLF",detectedBookingUrl:link};
    expect(verifiedSheetIdentity(candidate,url,result)).toBe(true);
    expect(verifiedSheetIdentity(candidate,url,{...result,slots:[]})).toBe(false);
    expect(verifiedSheetIdentity(candidate,url,{...result,pageUrl:url.replace("23","24")})).toBe(false);
  });
  it("keeps a running check after a lost launch reply but rejects an idle or expired test",()=>{
    const row={status:"ACTIVE",checkStatus:"CHECKING",scheduleVersion:1,workflowRunId:null,
      lastCheckedAt:null,checkLeaseExpiresAt:new Date(now+10000)};
    expect(outdoorTestStarted(row,now)).toBe(true);
    expect(outdoorTestStarted(row,now+10000)).toBe(false);
    expect(outdoorTestStarted({...row,checkStatus:"WAITING",lastCheckedAt:new Date(now)},now)).toBe(true);
    expect(outdoorTestStarted({...row,checkStatus:"QUEUED",workflowRunId:"run"},now)).toBe(true);
    for(const change of [{status:"CANCELLED"},{checkStatus:"IDLE"},{checkStatus:"QUEUED"},
      {checkStatus:"WAITING"},{scheduleVersion:0},{checkLeaseExpiresAt:null}])
      expect(outdoorTestStarted({...row,...change},now)).toBe(false);
    expect(outdoorTestStarted(null,now)).toBe(false);
  });
  it("requires two current checks on one release even across a deploy",()=>{
    const read = (time:number,runtimeVersion:string,outcome:string) => {
      const at = new Date(time).toISOString();
      return {courseId:"a",teeSearchId:"s",observedAt:new Date(time),runtimeVersion,message:null,outcome,
        automationRunId:at,automationRun:{status:"COMPLETED",runtimeVersion},
        rawSummary:{providerExecution:"LOCAL_BROWSER_READER",providerObservedAt:at,
          publicAvailability:{date:"2026-12-27",confirmedAt:at,times:outcome==="MATCH_FOUND"?[{startsAt:at}]:[]}}};
    };
    const a=read(now,"old","MATCH_FOUND");
    const b=read(now+1000,"new","MATCH_FOUND");
    const c=read(now+2000,"new","NO_MATCH");
    expect(repeatOutdoorProof([a,b],"a")).toBe(false);
    expect(repeatOutdoorProof([b,b],"a")).toBe(false);
    expect(repeatOutdoorProof([c,a,b],"a")).toBe(true);
    for(const change of [{message:"Booking for tomorrow"},{courseId:"b"},{outcome:"FETCH_FAILED"},
      {teeSearchId:"other"},{automationRunId:b.automationRunId},{automationRun:{...c.automationRun,status:"RUNNING"}},
      {rawSummary:{...c.rawSummary,providerExecution:"RUNNABLE_PROVIDER_CHECK"}},
      {rawSummary:{...c.rawSummary,publicAvailability:{...c.rawSummary.publicAvailability,date:"2026-12-28"}}},
      {rawSummary:b.rawSummary},{rawSummary:null},{rawSummary:{...c.rawSummary,reservationsPaused:true}},
      {rawSummary:{...c.rawSummary,providerObservedAt:new Date(now+3000).toISOString()}},
      {rawSummary:{...c.rawSummary,bookingWindow:{opensAt:"2026-12-27T15:00:00Z"}}},{outcome:"MATCH_FOUND"}])
      expect(repeatOutdoorProof([b,{...c,...change}],"a")).toBe(false);
  });
  it("accepts only the original snapshot or its single provider transition",()=>{
    const saved={url:"https://golfwithaccess.com/course/test",cycle:19,revision:41,incidentId:"i",updatedAt:new Date(now)};
    const next={...saved,detectedBookingUrl:saved.url,family:"GOLF_WITH_ACCESS",
      cycle:20,revision:42,incidentStatus:"AUTO_INVESTIGATING"};
    expect(sameCalendarWrite(saved,next)).toBe(true);
    for (const change of [{cycle:21},{revision:43},{incidentId:"other"},{updatedAt:new Date(now+1)},
      {detectedBookingUrl:null},{incidentStatus:"NEEDS_HUMAN"}])
      expect(sameCalendarWrite(saved,{...next,...change})).toBe(false);
  });
  it("tries supported missing calendars first and waits after the same evidence fails",()=>{
    const group="https://golfwithaccess.com/course/club/reserve-tee-time?filterFacilities=north&filterFacilities=south";
    const single="https://booking.noteefy.app/e/9fbb9fe9-28e1-45f1-9a13-3b4df8bf6326";
    const lead={...reports[2],urls:[group]};
    expect(chooseOutdoorWork([{...rows[2],family:"GOLF_WITH_ACCESS",detectedBookingUrl:group}],
      [lead],{},"30",now)[0].rank).toBe(-2);
    const other={...lead,id:"d",urls:[single]};
    const work=chooseOutdoorWork(rows,[reports[0],lead,other],{},"30",now);
    expect(work.map(x=>x.id)).toEqual(["c","d","a"]);
    expect(chooseOutdoorWork(rows,[lead],{c:{checked:now,fingerprint:work[0].fingerprint,outcome:"unverified"}},"30",now)).toEqual([]);
    expect(calendarLead(lead,now+86400000)).toBeNull();
    expect(calendarLead({...lead,reason:"ACCESS_LIMIT"},now)).toBeNull();
    for (const urls of [[group,single],[single+"/checkout"],[group+"&redirect=other"],[group.replace(".com/",".com.invalid/")]])
      expect(calendarLead({...lead,urls},now)).toBeNull();
  });
  it("only combines an entire facility with matching official and provider addresses and filters",()=>{
    const venue={...course,name:"Example Valley Golf Course",address:"22 Main Rd, City, KY 40511, USA"};
    const url=new URL("https://golfwithaccess.com/course/example-valley/reserve-tee-time?filterFacilities=example-valley-north&filterFacilities=example-valley-south");
    const source="<title>Book | Example Valley</title><p>22 Main Road, City, Kentucky 40511</p>";
    const provider='<address aria-label="Address for Example Valley">22 Main Rd, City, Kentucky 40511</address>'+
      ["north","south"].map((s,i)=>'{id:"11111111-1111-4111-8111-11111111111'+i+'",name:"'+s+'",facilityName:"Example Valley",slug:"example-valley-'+s+'",holeCount:18,isBookable:!0,').join("");
    expect(facilitySheets(provider,url,venue,source)?.courseIds.length).toBe(2);
    expect(facilitySheets(provider,url,{...venue,name:"Example Valley North"},source)).toBeNull();
    expect(facilitySheets(provider,url,venue,source.replace("40511","40512"))).toBeNull();
    expect(facilitySheets(provider.replace("valley-north","valley-east"),url,venue,source)).toBeNull();
  });
  it("requires a named official calendar and a matching public tenant before accepting a confirmed empty day",()=>{
    const c={...course,name:"Theodore Wirth Par 3 Golf Course",family:"CPS",detectedBookingUrl:"https://minneapolistwpar3.cps.golf/"};
    const url=c.detectedBookingUrl+"onlineresweb/search-teetime";
    const html='<h1>Theodore Wirth Par 3 Golf Club</h1><a href="'+c.detectedBookingUrl+'">Book a Tee Time</a>';
    expect(namedPublicCalendar(html,course.website,c.name,c.detectedBookingUrl)).toBe(true);
    expect(namedPublicCalendar(html.replace("Par 3","18"),course.website,c.name,c.detectedBookingUrl)).toBe(false);
    const result={readerVersion:"cps-rendered-v2",status:"NO_AVAILABILITY",slots:[],pageTitle:"Theodore Wirth Golf",pageUrl:url};
    expect(verifiedSheetIdentity(c,url,result)).toBe(true);
    expect(verifiedSheetIdentity(c,url,{...result,pageTitle:"Other Golf"})).toBe(false);
    expect(verifiedSheetIdentity(c,url,{...result,status:"READER_ERROR"})).toBe(false);
  });
  it("only follows the official tee-time route and requires an unambiguous name",()=>{
    const html='<a href="/resources/book-tee-time">Book a Tee Time</a>';
    expect(publicBookingRedirect(html,course.website)).toBe(course.website+"resources/book-tee-time");
    expect(publicBookingRedirect(html.replace("/resources","https://other.test/resources"),course.website)).toBeUndefined();
    expect(publicBookingRedirect(html.replace("Tee Time","Hitting Bay"),course.website)).toBeUndefined();
    const generic='<h1>Find your next round</h1>';
    const name='<div class="h4">Sailfish Sands Golf Course</div>';
    expect(publicClubCaddieHeading(generic+name)).toBe("Sailfish Sands Golf Course");
    expect(publicClubCaddieHeading(generic+name+'<div class="h4">Other</div>')).toBeNull();
    expect(publicClubCaddieHeading(generic)).toBeNull();
  });
  it("requires a named, dated Noteefy result even for an empty public calendar",()=>{
    const base="https://booking.noteefy.app/e/";
    const id="aa26828e-77e6-425f-b63d-ac27e785f69d";
    const day="?date=2026-12-23";
    const c={...course,family:"NOTEEFY",detectedBookingUrl:base+id};
    const result={readerVersion:"noteefy-rendered-v1",pageTitle:c.name,pageUrl:base+"club-"+id+day,
      status:"NO_AVAILABILITY",slots:[]};
    expect(verifiedSheetIdentity(c,base+id+day,result)).toBe(true);
    for(const change of [{pageTitle:"Other"},{pageUrl:base+id+"?date=2026-12-28"},
      {pageUrl:base+id.slice(0,-1)+"0"+day},{status:"ACCESS_CHALLENGE"},{readerVersion:"older"}])
      expect(verifiedSheetIdentity(c,base+id+day,{...result,...change})).toBe(false);
  });

  it("picks up late signed calendar evidence once, even after a timeout",()=>{
    const first=chooseOutdoorWork([course],reports,{},"30",now)[0];
    const prior={a:{checked:now,fingerprint:first.fingerprint,outcome:"timeout"}};
    const next=chooseOutdoorWork([{...course,lateRead:true}],reports,prior,"30",now)[0];
    expect(next.rank).toBe(-1);
    prior.a.fingerprint=next.fingerprint;
    expect(chooseOutdoorWork([{...course,lateRead:true}],reports,prior,"30",now)).toEqual([]);
    expect(chooseOutdoorWork([course],reports,prior,"30",now+3600001)).toEqual([]);
  });

  it("prioritizes sibling calendar leads without passing a sibling URL to verification",()=>{
    const leads=reports.map(r=>r.id==="c"?{...r,urls:["https://booking.noteefy.app/e/example"]}:r);
    const work=chooseOutdoorWork([{...course,website:"https://elsewhere.test/"},rows[2],rows[3]],leads,{},"29",now);
    expect(work.map(c=>c.id)).toEqual(["c","d","a"]);
    expect(work[1].detectedBookingUrl).toBeNull();
  });

  it("prioritizes dated reads and browser or calendar work and advances past unchanged failures",()=>{
    const first=chooseOutdoorWork(rows,reports,{},"25",now);
    expect(first.map(c=>c.id)).toEqual(["a","c","d","b"]);
    const prior={a:{checked:now,fingerprint:first[0].fingerprint,outcome:"no proof"}};
    expect(chooseOutdoorWork(rows,reports,prior,"25",now)[0].id).toBe("c");
    expect(chooseOutdoorWork(rows,reports,prior,"26",now)[0].id).toBe("a");
    expect(chooseOutdoorWork(rows,reports,prior,"26",now+86400000)).toEqual([]);
    expect(chooseOutdoorWork(rows,reports.map(r=>({...r,cycle:3})),{},"25",now)).toEqual([]);
  });
  it("requires the correct dated sheet, signed parser and openings",()=>{
    const url=course.detectedBookingUrl+"/2026-12-23";
    const result={status:"AVAILABLE",pageUrl:url,readerVersion:"membersports-rendered-v1",slots:[{}]};
    expect(verifiedSheetIdentity(course,url,result)).toBe(true);
    for(const change of [{pageUrl:url+"2"},{readerVersion:"other"},{slots:[]},{status:"READER_ERROR"}])
      expect(verifiedSheetIdentity(course,url,{...result,...change})).toBe(false);
    expect(verifiedSheetIdentity({...course,detectedBookingUrl:null},url,result)).toBe(false);
  });
  it("finds an official booking button, rejecting private links and multiple catalogs",()=>{
    const link='https://foreupsoftware.com/index.php/booking/19899#/login';
    const html='<a href="'+link+'">Book Online</a>';
    expect(publicCatalogLink(html,course.website)).toBe(link);
    expect(publicCatalogLink(html.replace("Book Online","Member Login"),course.website)).toBeUndefined();
    expect(publicCatalogLink(html+html.replace("19899","18299"),course.website)).toBeUndefined();
  });
});

it("follows a single official tee times page only with matching course identity",async()=>{
  const page="https://example.org/", name="Pines Golf Course", url="https://pines.cps.golf/";
  const home='<h1>Pines Golf Course</h1><a href="/golf/tee-times">Tee Times</a>';
  let reads=0;
  const read=async(finalUrl:string)=>{reads++;return {finalUrl,html:'<h1>Pines Golf Course</h1><a href="'+url+'">Book Tee Times</a>'}};
  expect(await findNamedReader(home,page,name,read)).toEqual({url,family:"CPS"});
  for(const bad of [home.replace("Pines","Bay"),home.replace("/golf","https://other.org"),
    home.replace("/golf","/checkout?x="),home+'<a href="/other">Tee Times</a>'])
    expect(await findNamedReader(bad,page,name,read)).toBeNull();
  expect(reads).toBe(1);
});
it("retains source findings without treating them as a restoration or a decision",async()=>{
  const {outdoorFinding}=await import("./outdoor-recovery");
  expect(outdoorFinding("CITY_BOOKING_PAUSED")?.latestMessage).toContain("paused");
  expect(outdoorFinding("SIGN_IN_LINK")?.latestMessage).toContain("sign-in");
  expect(outdoorFinding("PLACE_IDENTITY_CHANGED")?.latestMessage).toContain("no longer matches");
  expect(outdoorFinding("PLACE_IDENTITY_CHANGED")?.nextAction).toContain("identity");
  expect(outdoorFinding("WORKER_FAILED")).toBeUndefined();
  expect(outdoorFinding("verified")).toBeUndefined();
});
it("keeps independent calendars moving while two CPS courses wait for the same reader",()=>{
  const group=(ids:string[])=>outdoorVerificationGroups(ids.map(courseId=>({courseId})),new Set(["a","b","c"]))
    .map(items=>items.map(row=>row.courseId));
  expect(group(["a","b","other","c","independent"])).toEqual([["a","other"],["b","independent"],["c"]]);
  expect(group(["a","b"])).toEqual([["a"],["b"]]);
  expect(group(["other","independent"])).toEqual([["other","independent"]]);
  expect(group([])).toEqual([]);
});

it.each(["READER_ACCESS_CHALLENGE","EMAIL_VERIFICATION_REQUIRED"])("keeps %s only to its original deadline on timeout",outcome=>{
  const fingerprint="original";
  const old={fingerprint,outcome,checked:now,sourceReview:1 as const};
  const deadline=now+outdoorRetryDelay(old);
  const pending=cpsTimeout.parse({type:"cps-access-timeout",courseId:"venue",jobId:"job",targetDate:"2026-12-23",
    since:deadline-100000,created:deadline-99999,incidentId:"incident",cycle:2,revision:9,updated:now-5000});
  const kept=pendingCpsAttempt(fingerprint,deadline-1,pending,old);
  expect(kept).toEqual({...old,reviewRetryAt:deadline,pendingCps:pending});
  expect(kept.checked+outdoorRetryDelay(kept)).toBe(deadline);
  for(const result of [pendingCpsAttempt(fingerprint,deadline,pending,old),
      pendingCpsAttempt("changed",deadline-1,pending,old),pendingCpsAttempt(fingerprint,deadline-1,pending)]) {
    expect(result.sourceReview).toBeUndefined();
    expect(result.outcome).toBe("READER_UNCONFIRMED");
  }
});

it("binds an observed access challenge to the verifier's own signed course, date and incident",async()=>{
  const venue={id:"venue",family:"CPS",detectedBookingUrl:"https://town.cps.golf/",
    incidentId:"incident",cycle:2,revision:9,updatedAt:new Date(now-5000)};
  const claimedAt=new Date(now);
  const check=cpsCheck.parse({type:"cps-access-observation",courseId:venue.id,jobId:"job",
    targetDate:"2026-12-23",observed:now,since:now-500,incidentId:"incident",cycle:2,revision:9,updated:now-5000});
  const courseKey="cps:town.cps.golf",bookingUrl=venue.detectedBookingUrl+"onlineresweb/search-teetime";
  const result={jobId:"job",courseKey,pageUrl:bookingUrl,pageTitle:"Reader error: The public page displayed an access challenge.",
    slots:[],readerVersion:"cps-rendered-v2",status:"ACCESS_CHALLENGE",observedAt:claimedAt.toISOString(),evidenceAnchor:"SERVER_CLAIM"};
  const job={id:"job",courseKey,bookingUrl,courseId:venue.id,players:2,targetDate:check.targetDate,
    purpose:"COURSE_VERIFICATION",teeSearchId:null,readerVersion:result.readerVersion,
    verificationKey:createLocalReaderCourseVerificationKey(venue.id,check.targetDate,2),
    requiredCapabilityKey:"CPS_RENDERED",requiredParserVersion:1,status:"COMPLETED",deviceId:"reader",
    claimedAt,completedAt:new Date(now+100),resultExpiresAt:new Date(now+10000),result};
  const before=new Date(now-1000),after=new Date(now+1000);
  expect(signedCpsBarrier(venue,job,check,before,after)).toBe("READER_ACCESS_CHALLENGE");
  const clock=(time?:Date)=>({$queryRaw:async(strings:TemplateStringsArray)=>{
    if(!time || !strings[0].includes("clock_timestamp()")) throw Error("Database time unavailable");
    return [{now:time}];
  }} as unknown as Parameters<typeof readCpsBarrier>[0]);
  const desktop=new Date(+job.completedAt-39);
  expect(signedCpsBarrier(venue,job,check,before,desktop)).toBeUndefined();
  expect(await readCpsBarrier(clock(after),venue,job,check,before))
    .toEqual({reason:"READER_ACCESS_CHALLENGE",checked:+after});
  const created=now-95000;
  const timeout=cpsTimeout.parse({type:"cps-access-timeout",courseId:venue.id,jobId:job.id,
    targetDate:check.targetDate,created,since:created-10,incidentId:venue.incidentId,cycle:2,revision:9,updated:created-1000});
  const lateVenue={...venue,updatedAt:new Date(timeout.updated)};
  const lateJob={...job,createdAt:new Date(created),sourceContext:null,jobExpiresAt:new Date(created+300000),
    resultExpiresAt:new Date(now+600000)};
  const lookup=(patch:Record<string,unknown>={},at=now+520000,request=timeout)=>
    reconcileCpsTimeout({...clock(new Date(at)),localReaderJob:{findFirst:async()=>({...lateJob,...patch})}} as
      unknown as Parameters<typeof reconcileCpsTimeout>[0],lateVenue,request,new Date(created-500));
  const waiting={status:"LEASED",completedAt:null,resultExpiresAt:null,readerVersion:null};
  expect(await lookup({...waiting,result:null},now-1)).toEqual({state:"pending"});
  expect(await lookup({...waiting,status:"PENDING",claimedAt:null,deviceId:null},now-1)).toEqual({state:"pending"});
  expect(await lookup({...waiting,resultExpiresAt:lateJob.resultExpiresAt},now-1)).toBeUndefined();
  expect(await lookup()).toEqual({state:"observed",job:job.id,url:bookingUrl,observed:now,
    reason:"READER_ACCESS_CHALLENGE",checked:now+520000});
  for(const hours of ["23","23.999722222222225"]) {
    const pageUrl=bookingUrl+"?TeeOffTimeMin=0&TeeOffTimeMax="+hours;
    const filtered={...result,pageUrl};
    expect(signedCpsBarrier(venue,{...job,result:filtered},check,before,after)).toBe("READER_ACCESS_CHALLENGE");
    expect(await lookup({result:filtered})).toMatchObject({state:"observed",url:bookingUrl,reason:"READER_ACCESS_CHALLENGE"});
    for(const bad of [pageUrl+"&other=1",pageUrl.replace("town.","elsewhere."),pageUrl.replace("town.","user@town."),
        pageUrl.replace("Min=0","Min=1")])
      expect(await lookup({result:{...result,pageUrl:bad}})).toBeUndefined();
  }
  expect(await lookup({},now+600000)).toBeUndefined();
  expect(await lookup({},now+1000,{...timeout,revision:8})).toBeUndefined();
  for(const change of [{createdAt:new Date(created+1)},{targetDate:"2026-12-24"},{id:"new"},
    {jobExpiresAt:job.completedAt},{sourceContext:{}},{deviceId:null},{result:{...result,status:"NO_AVAILABILITY"}}])
    expect(await lookup(change)).toBeUndefined();
  for(const stamp of [undefined,new Date(NaN),desktop,job.resultExpiresAt])
    expect(await readCpsBarrier(clock(stamp),venue,job,check,before)).toBeUndefined();
  expect(verifiedSheetIdentity({...venue,name:"Town"},bookingUrl,result)).toBe(false);
  const gate={...result,status:"PAGE_MISMATCH",readerVersion:"cps-access-v1",pageTitle:"Email verification required",
    pageUrl:venue.detectedBookingUrl+"onlineresweb/auth/verify-email"};
  expect(signedCpsBarrier(venue,{...job,readerVersion:gate.readerVersion,result:gate},check,before,after)).toBe("EMAIL_VERIFICATION_REQUIRED");
  for(const patch of [{cycle:3},{revision:8},{updated:now-1},{incidentId:"other"},{since:+before-1},
    {jobId:"other"},{courseId:"another"},{targetDate:"2026-12-24"},{observed:now-1}]){
    expect(signedCpsBarrier(venue,job,{...check,...patch},before,after)).toBeUndefined();
  }
  for(const patch of [{status:"LEASED"},{deviceId:null},{resultExpiresAt:after},{teeSearchId:"alert"},
      {courseId:"other"},{requiredParserVersion:2},{verificationKey:"old"},{bookingUrl:"https://other.cps.golf/"},
      {purpose:"COURSE_HISTORY"},{players:1},{targetDate:"2026-12-22"},{completedAt:new Date(now-1)}]){
    expect(signedCpsBarrier(venue,{...job,...patch},check,before,after)).toBeUndefined();
  }
  for(const patch of [{pageUrl:"https://other.cps.golf/"},{courseKey:"cps:other.cps.golf"},{status:"NO_AVAILABILITY"},
    {readerVersion:"older"},{evidenceAnchor:undefined},{observedAt:after.toISOString()},{jobId:"other"},{slots:[{}]}]){
    expect(signedCpsBarrier(venue,{...job,result:{...result,...patch}},check,before,after)).toBeUndefined();
  }
});

it("attributes email verification only to the signed current CPS job for this course",async()=>{
  const {isEmailGateReceipt}=await import("./outdoor-source-repair");
  const venue={family:"CPS",name:"Town",detectedBookingUrl:"https://town.cps.golf/"};
  const claimedAt=new Date(now);
  const job={id:"test",courseKey:"cps:town.cps.golf",bookingUrl:venue.detectedBookingUrl+"onlineresweb/search-teetime",
    status:"COMPLETED",deviceId:"reader",claimedAt,completedAt:new Date(now+100),
    result:{jobId:"test",courseKey:"cps:town.cps.golf",pageUrl:venue.detectedBookingUrl+"onlineresweb/auth/verify-email",
      pageTitle:"Email verification required",slots:[],readerVersion:"cps-access-v1",
      status:"PAGE_MISMATCH",observedAt:claimedAt.toISOString(),evidenceAnchor:"SERVER_CLAIM"}};
  expect(isEmailGateReceipt(venue,job,claimedAt)).toBe(true);
  expect(verifiedSheetIdentity(venue,job.bookingUrl,job.result)).toBe(false);
  expect(isEmailGateReceipt(venue,job,new Date(now+1))).toBe(false);
  for(const patch of [{id:"wrong"},{deviceId:null},{status:"EXPIRED"},{claimedAt:new Date(now+5)},
    {result:{...job.result,evidenceAnchor:undefined}},{result:{...job.result,status:"NO_AVAILABILITY"}}])
    expect(isEmailGateReceipt(venue,{...job,...patch},claimedAt)).toBe(false);
});
it("retries a failed verification alone without blocking other courses",async()=>{
  const {isolateOutdoorFailures}=await import("./outdoor-recovery");
  const a={id:"a"},b={id:"b"},c={id:"c"};
  const prior={a:{checked:1,fingerprint:"a",outcome:"WORKER_FAILED"}};
  expect(isolateOutdoorFailures([a,b,c],prior)).toEqual([a]);
  expect(isolateOutdoorFailures([b,a,c],prior)).toEqual([b,c]);
});
