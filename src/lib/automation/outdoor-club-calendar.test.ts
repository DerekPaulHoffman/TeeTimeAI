// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { LocalReaderJob } from "@prisma/client";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { clubDeferralReason,deferClub,inspectClub,officialWidget,publicClubProfile,readClubSite } from "./outdoor-club-admission";
import { outdoorRetryDelay,recordOutdoorAttempt } from "./outdoor-recovery";
import { clubBinding,clubIdentity,clubReading,confirmedClubCalendar } from "./outdoor-club-calendar";
import { authorizedClubCheck } from "./outdoor-club-retry";
import { confirmsBrowserRead } from "./outdoor-cps-proof";
import { outdoorVerificationOwner,outdoorVerificationEmail } from "./outdoor-verification-owner";

const at=(n:number)=>new Date(Date.UTC(2026,11,30,6,0,n)), day="2026-12-31";
const url="https://www.chronogolf.com/club/town-golf-club",key="chronogolf:town-golf-club";
const ids=[1,2,3].map(i=>"00000000-0000-4000-8000-00000000000"+i);
const c={id:"co",name:"Town Golf Club",website:"https://town.example/",address:"70 Town Rd, Town, CT 06000, USA",
  timeZone:"America/New_York",detectedBookingUrl:url,updatedAt:at(-20),
  bookingMetadata:{clubId:35,bookingBaseUrl:url,courseIds:ids.slice().reverse()}};
const profile={id:35,slug:"town-golf-club",name:c.name+" ",active:true,features:{onlineBookingEnabled:true},
  website:"http://www.town.example",country:"United States",province:"Connecticut",postcode:"06000",city:"Town",
  address:"70 Town Road (North/South)",timezone:c.timeZone,courses:ids.map((uuid,i)=>({uuid,name:"Course "+i,holes:i===2?9:18}))};
const widget='<h1>Town Golf Club</h1>70 Town Rd Town, CT 06000'+
  '<a href="#">Book A Tee Time</a><script>window.chronogolfSettings = {"clubId":35,"locale":"en-US"};s.src="https://cdn2.chronogolf.com/widgets/v2";</script>';
const page=(patch:object={})=>({finalUrl:url,html:'<script id="__NEXT_DATA__" type="application/json">'+
  JSON.stringify({props:{pageProps:{club:{...profile,...patch}}}})+'</script>'});
function receipt(n:number,verification=false,patch:object={}):LocalReaderJob {
  const bookingUrl=url+"?date="+day+"&step=teetimes";
  const result={jobId:"j"+n,courseKey:key,status:"AVAILABLE",pageTitle:"Book Town Golf Club Tee Times in Town, Connecticut",
    pageUrl:bookingUrl+"&holes=&coursesIds=&deals=false&groupSize=0",readerVersion:"chronogolf-rendered-v1",
    evidenceAnchor:"SERVER_CLAIM",observedAt:at(n+1).toISOString(),chronogolfClub:{clubId:35,courseIds:ids},
    slots:[{startsAtLocal:day+"T11:00:00",timeLabel:"11:00 AM",holes:[9,18],minimumPlayers:1,availableSpots:4,
      priceCents:null,cartIncluded:false}],...patch};
  return {id:"j"+n,courseId:"co",status:"COMPLETED",courseKey:key,deviceId:"reader",sourceContext:null,
    bookingUrl,players:2,targetDate:day,jobExpiresAt:at(n+300),resultExpiresAt:at(verification?n+120:n+2),
    createdAt:at(n),claimedAt:at(n+1),completedAt:at(n+2),readerVersion:result.readerVersion,
    scheduleVersion:verification?null:n,teeSearchId:verification?null:"s",result,
    verificationKey:verification?createLocalReaderCourseVerificationKey(c.id,day,2):null,
    requiredCapabilityKey:"CHRONOGOLF_RENDERED",requiredParserVersion:1,leaseToken:null,leaseExpiresAt:null,
    purpose:verification?"COURSE_VERIFICATION":"ALERT_CHECK"} as LocalReaderJob;
}

describe("complete public club calendars",()=>{
  it("waits on busy slots per resource and shares the provider lock with normal calendar reads",async()=>{
    const pause=vi.fn(async()=>{});
    const claim=vi.fn().mockResolvedValueOnce({acquired:false})
      .mockResolvedValueOnce({acquired:true,value:{html:widget,finalUrl:c.website}})
      .mockResolvedValueOnce({acquired:false}).mockResolvedValueOnce({acquired:true,value:page()});
    expect(await inspectClub(c,url=>readClubSite(url,claim,pause))).toBeNull();
    expect(claim.mock.calls.map(([family])=>family)).toEqual(["town.example","town.example","CHRONOGOLF","CHRONOGOLF"]);
    expect(pause.mock.calls).toEqual([[500],[500]]);
    const busy=vi.fn().mockResolvedValue({acquired:false});
    expect(await inspectClub(c,url=>readClubSite(url,busy,pause))).toBe("CLUB_CAPACITY_BUSY");
    expect(busy).toHaveBeenCalledTimes(5);
    const denied=vi.fn().mockResolvedValueOnce({acquired:true,value:{html:widget,finalUrl:c.website}})
      .mockRejectedValue(Error("denied"));
    expect(await inspectClub(c,url=>readClubSite(url,denied,pause))).toBe("CLUB_PROFILE_UNAVAILABLE");
    expect(denied).toHaveBeenCalledTimes(2);
    expect(await inspectClub(c,async()=>{throw Error("site");})).toBe("CLUB_SITE_UNAVAILABLE");
    expect(await inspectClub(c,async()=>page())).toBe("CLUB_WIDGET_CHANGED");
    expect(await inspectClub(c,async u=>u===url?page({active:false}):{html:widget,finalUrl:c.website})).toBe("CLUB_PROFILE_CHANGED");
  });
  it("defers only the same incident and gives contention a chance next tick without retrying a changed profile",()=>{
    const venue={...c,incidentId:"i",cycle:5,revision:44,club:"binding",family:"CHRONOGOLF"};
    const m=deferClub(venue,"CLUB_CAPACITY_BUSY");
    expect(clubDeferralReason(m,venue)).toBe(m.reason);
    for(const change of [{courseId:"other"},{incidentId:"old"},{cycle:4},{revision:43},{updated:1},
        {reason:"verified"},{searchId:"unrelated"},{type:"outdoor-check-stopped"}])
      expect(clubDeferralReason({...m,...change},venue)).toBeNull();
    expect(clubDeferralReason(m,{...venue,club:null})).toBeNull();
    expect(clubDeferralReason(m,{...venue,family:"CPS"})).toBeNull();
    const attempt=recordOutdoorAttempt(undefined,"abc",m.reason,100);
    expect(outdoorRetryDelay(attempt)).toBe(300000);
    expect(outdoorRetryDelay({...attempt,unchangedAttempts:25})).toBe(3600000);
    expect(outdoorRetryDelay({...attempt,outcome:"CLUB_PROFILE_UNAVAILABLE"})).toBe(3600000);
    expect(outdoorRetryDelay({...attempt,outcome:"CLUB_PROFILE_CHANGED"})).toBeGreaterThanOrEqual(86400000);
  });
  it("corroborates one widget, address and all outdoor UUIDs before reading",()=>{
    const home={html:widget,finalUrl:c.website};
    expect(officialWidget(c,home)).toBe(true);
    expect(publicClubProfile(c,page())).toBe(true);
    expect(clubIdentity({...c,bookingMetadata:{...c.bookingMetadata,courseIds:[ids[0],ids[0]]}})).toBeNull();
    for(const html of [widget+widget,widget.replace("35","36"),widget.replace("70 Town","70 Other"),
      widget.replace("Book A Tee Time","Sign in"),widget.replace('"locale"', '"courseId"')])
      expect(officialWidget(c,{...home,html})).toBe(false);
    for(const change of [{id:77},{website:"https://other.example/"},{active:false},{city:"Other"},
      {features:{onlineBookingEnabled:false}},{courses:profile.courses.slice(1)},
      {courses:[...profile.courses,{name:"Bay 4",holes:9,uuid:ids[2]}]},
      {courses:profile.courses.map(r=>({...r,name:"Indoor Simulator"}))}])
      expect(publicClubProfile(c,page(change))).toBe(false);
  });
  it("rejects filtered, stale, foreign or partial signed responses",()=>{
    const first=receipt(0,true);
    expect(confirmedClubCalendar(c,first,day,at(-1),at(3))).toBe(true);
    expect(confirmedClubCalendar(c,first,day,at(1),at(3))).toBe(false);
    expect(confirmedClubCalendar(c,first,day,at(-1),at(121))).toBe(false);
    for(const patch of [{chronogolfClub:null},{chronogolfClub:{clubId:35,courseIds:ids.slice(1)}},
        {chronogolfClub:{clubId:45,courseIds:ids}},{jobId:"another"},{pageTitle:"Town Golf Club"},
        {pageUrl:url+"?date="+day+"&step=teetimes&holes=9"},{observedAt:at(3).toISOString()}])
      expect(clubReading(c,receipt(0,true,patch),day,2)).toBe(false);
  });
  it("binds the preflight to one no-delivery test, cycle and outdoor offering",async()=>{
    const job=receipt(0,true),audit={cycle:6,jobId:job.id,offeringId:"outdoor-co",verificationStartedAt:at(3).toISOString(),
      clubBinding:clubBinding(c),checkedSourceAt:c.updatedAt.toISOString()};
    const search={id:"s",players:2,createdAt:at(3),date:new Date(day),status:"ACTIVE",mode:"OUTDOOR",trafficClass:"TEST",
      syntheticMultiCycle:true,user:{clerkUserId:outdoorVerificationOwner,email:outdoorVerificationEmail},
      alertEmail:outdoorVerificationEmail,additionalEmails:[]};
    const pref={courseId:"co",offeringId:"outdoor-co",offering:{kind:"OUTDOOR",courseId:"co",active:true,id:"outdoor-co",
        publicAccessStatus:"PUBLIC",providerFamilyKey:"CHRONOGOLF",bookingUrl:url},
      course:{...c,supportIncident:{status:"AUTO_INVESTIGATING",id:"incident",cycle:6,engineeringOnly:true,activeRealSearchCount:0},
        monitoringStatus:{state:"AUTO_INVESTIGATING",revalidationRequestedAt:at(0),nextAutomaticAttemptAt:at(3),lastFailureAt:at(-40)}}};
    const run=(s={},p={},a={})=>authorizedClubCheck({courseMonitoringEvent:{findFirst:async()=>({audit:{...audit,...a}})},
      localReaderJob:{findFirst:async()=>job}} as unknown as Parameters<typeof authorizedClubCheck>[0],
      {...search,...s} as unknown as Parameters<typeof authorizedClubCheck>[1],
      {...pref,...p} as unknown as Parameters<typeof authorizedClubCheck>[2],at(15));
    expect(await run()).toBe(true);
    expect(await run({},{course:{...pref.course,updatedAt:at(10)}})).toBe(true);
    expect(await run({},{course:{...pref.course,updatedAt:at(10),website:"https://other.example/"}})).toBe(false);
    expect(await run({trafficClass:"PUBLIC"})).toBe(false);
    expect(await run({additionalEmails:["example@example.org"]})).toBe(false);
    expect(await run({requestedLayoutHoles:9})).toBe(false);
    expect(await run({},{offeringId:"simulator"})).toBe(false);
    expect(await run({},{},{cycle:7})).toBe(false);
  });
  it("needs two signed club jobs on different runs after preflight for the same day and release",async()=>{
    const first=receipt(10),second=receipt(320),sha="a".repeat(40);
    const prior={automationRunId:"one",teeSearchId:"s",offeringId:"outdoor-co",runtimeVersion:sha,observedAt:at(14),outcome:"MATCH_FOUND",
      automationRun:{status:"COMPLETED",runtimeVersion:sha},rawSummary:{providerObservedAt:at(11).toISOString(),
        providerExecution:"LOCAL_BROWSER_READER",publicAvailability:{date:day,confirmedAt:at(11).toISOString(),
          times:[{startsAt:day+"T16:00:00.000Z"}]}}};
    const input={courseId:c.id,name:c.name,searchId:"s",url,createdAt:at(3),run:"two",sha,day,jobId:second.id,
      at:at(321),outcome:"MATCH_FOUND"};
    const run=(jobs=[second,first],patch={},last:Date|null=at(11))=>confirmsBrowserRead({
      courseProbe:{findFirst:async()=>prior},localReaderJob:{findMany:async()=>jobs},
    } as unknown as Parameters<typeof confirmsBrowserRead>[0],last,{...input,...patch},c);
    expect(await run()).toBe(true);
    const soldOut=receipt(320,false,{status:"NO_AVAILABILITY",slots:[]});
    expect(await run([soldOut,first],{outcome:"NO_MATCH"})).toBe(true);
    expect(await run([soldOut,first])).toBe(false);
    expect(await run(undefined,{},null)).toBe(false);
    for(const patch of [{sha:"b".repeat(40)},{run:"one"},{day:"2027-01-01"},{searchId:"other"}])
      expect(await run(undefined,patch)).toBe(false);
    for(const jobs of [[first],[second,second],[second,receipt(10,true)],[second,receipt(10,false,{pageTitle:"Other"})],
      [second,{...first,teeSearchId:"other"}]])expect(await run(jobs)).toBe(false);
  });
});
