// @vitest-environment node
import {expect,it,vi} from "vitest";
import {cityCalendarSweep,cityTickets,retryCityHandoff,cityPrimaryDate,cityAlternateDate,cityBatchAlternate,readCityAlternate,
  reviewCityAlternates,deferredCityTickets,cityReleaseToday,cityReleaseDeadline,cityCalendarRechecks,signedCityOpening,
  signedCityDayCurrent,signedCityBatchDate,cityFacilityPrefix,signedCityConflicts} from "./outdoor-city-calendar";
import {chooseOutdoorWork,sourceReviewDue,scheduledOutdoorSearch,outdoorRetryDelay,recordSourceReview} from "./outdoor-recovery";
import {currentSourceWatch} from "./outdoor-watch";
import {fetchTeeItUpTeeSheet,isTeeItUpMetadata} from "../adapters/teeitup";
import {restartBatchDate,restartHasOpenings} from "./outdoor-calendar-restart";

const venue={id:"course",name:"Steve Hogan Golf Course",website:"https://parks.cityofomaha.org/steve-hogan-golf-course/",
  address:"6315 N 30th St, Omaha, NE 68111, USA"};
const day=new Date("2027-01-02T00:00:00Z");
const facility={id:13485,courseId:"a".repeat(24),name:"Steve Hogan GC",isSimulator:false,
  address:"6315 N 30th St., Omaha, NE 68111, US",locality:"Omaha",region:"NE",timeZone:"America/Chicago",country:"US"};
const slot={courseId:facility.courseId,teetime:"2027-01-02T16:00:00.000Z",rates:[{allowedPlayers:[1,2,3,4],holes:9}]};
const inventory={courseId:facility.courseId,teetimes:[slot]};

it("binds a mixed batch after UTC midnight to the current course and accepts no duplicate, stale or unrelated deferral",()=>{
  const at=new Date("2027-01-02T01:00:00Z");
  const c={...venue,updatedAt:new Date(+at-60000),incidentId:"incident",cycle:3,revision:1,fingerprint:"current"};
  const batch=[c,{id:"sibling"}];
  const message={type:"signed-city-date-conflict",id:c.id,incidentId:c.incidentId,cycle:3,revision:1,
    updatedAt:+c.updatedAt,sibling:"sibling",at:+at,day:"2027-01-02",batchDay:"2027-01-03"};
  const retry=(...messages:unknown[])=>{
    const conflicts=signedCityConflicts();
    for(const m of messages)expect(conflicts.receive(m,batch,[c],at)).toBe(true);
    return conflicts.retry(c,undefined,+at);
  };
  expect(outdoorRetryDelay(retry(message))).toBe(300000);
  expect(retry(message,message)).toBeUndefined();
  for(const patch of [{revision:2},{cycle:4},{updatedAt:+at},{incidentId:"other"},{day:message.batchDay},
    {batchDay:"2027-01-04"},{sibling:c.id},{sibling:"other"},{searchId:"untrusted"},{at:+at-300001},{at:+at+1}])
    expect(retry({...message,...patch})).toBeUndefined();
});

function reader(rows:unknown=[facility],days:unknown=[inventory]) {
  const request=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
    expect(init).toMatchObject({redirect:"error",credentials:"omit",cache:"no-store"});
    const url=new URL(String(input));
    expect(url.origin).toBe("https://phx-api-be-east-1b.kenna.io");
    if(url.pathname==="/alias/city-of-omaha/facilities")return Response.json(rows);
    expect(url.pathname).toBe("/v2/tee-times");
    expect(url.searchParams.get("date")).toBe("2027-01-02");
    return Response.json(days);
  });
  return {sweep:cityCalendarSweep(request),request};
}

it("looks up one municipal tenant per sweep and binds every opening to the selected course",async()=>{
  const r=reader();
  for(let i=0;i<2;i++)expect(await r.sweep(venue,day)).toEqual({status:"OPENINGS",facility:13485,
    providerCourse:facility.courseId,day:"2027-01-02",sheet:{family:"TEEITUP",platform:"TEEITUP",
      metadata:{aliases:["city-of-omaha"],facilityIds:[13485],publicDirectory:{alias:"city-of-omaha",courseId:facility.courseId},
        bookingBaseUrl:"https://city-of-omaha.book.teeitup.com/?course=13485"}}});
  expect(r.request).toHaveBeenCalledTimes(3);
  expect(String(r.request.mock.calls[1][0])).toContain("facilityIds=13485");
  const sibling={...venue,name:"A Different Course"};
  expect(await r.sweep(sibling,day)).toMatchObject({status:"IDENTITY_UNCONFIRMED"});
  expect(r.request).toHaveBeenCalledTimes(3);
});

it("requires a new exact municipal roster and one unambiguous match even for a reviewed park name",async()=>{
  const benson={...venue,name:"Benson Championship Golf Course",address:"5333 N 72nd St, Omaha, NE 68134, USA",
    website:"https://parks.cityofomaha.org/golf/18-hole-golf-courses/benson"};
  const park={...facility,name:"Benson Park Golf Course",id:13479,address:"5333 N 72nd St. , Omaha, NE 68134, US"};
  expect(await reader([park]).sweep(benson,day)).toMatchObject({status:"OPENINGS",facility:13479});
  expect(await reader([park]).sweep({...benson,website:venue.website},day)).toMatchObject({status:"IDENTITY_UNCONFIRMED"});
  expect(await reader([park,{...park,id:123,courseId:"b".repeat(24),name:benson.name}]).sweep(benson,day))
    .toMatchObject({status:"IDENTITY_UNCONFIRMED"});
});

it("does not silently correct the provider's six-digit Knolls ZIP or fetch a nearby tee sheet",async()=>{
  const r=reader([{...facility,name:"Knolls Golf Course",address:"11630 Sahler St. , Omaha, NE 681634, US"}]);
  expect(await r.sweep({...venue,name:"Knolls Golf Course",address:"11630 Sahler St, Omaha, NE 68164, USA"},day))
    .toEqual({day:"2027-01-02",status:"IDENTITY_UNCONFIRMED"});
  expect(r.request).toHaveBeenCalledTimes(1);
});

it("requires a unique phone, exact name and street and nearby point for a single extra ZIP digit",async()=>{
  const contact={phone:"(402) 555-0101",latitude:41.3,longitude:-96.1};
  const c={...venue,...contact,name:"Knolls Golf Course",address:"11630 Sahler St, Omaha, NE 68164, USA"};
  const row={...facility,name:c.name,address:"11630 Sahler St. , Omaha, NE 681634, US",
    location:[-96.1002,41.301],phone:"+14025550101"};
  expect(await reader([row]).sweep(c,day)).toMatchObject({status:"OPENINGS"});
  for(const change of [{address:row.address.replace("681634","68163")},{address:row.address.replace("681634","681333")},
      {address:row.address.replace("11630","11631")},{location:[-96.1,41.304]},{phone:"402-555-0100"},
      {name:"Knolls GC"},{isSimulator:true},{timeZone:"America/Denver"}])
    expect(await reader([{...row,...change}]).sweep(c,day)).toMatchObject({status:"IDENTITY_UNCONFIRMED"});
  for(const change of [{phone:row.phone,name:"Nearby course"},{name:row.name,phone:"+14025550102"}])
    expect(await reader([row,{...row,...change,id:422,courseId:"b".repeat(24)}]).sweep(c,day))
      .toMatchObject({status:"IDENTITY_UNCONFIRMED"});
});

it.each([
  [facility,facility],[{...facility,timeZone:"America/New_York"}],[{...facility,isSimulator:true}],
  [{...facility,country:"CA"}],[{...facility,courseId:""}],[{...facility,region:"IA"}],
  [facility,{...facility,id:311,name:"Another course"}],
].map(rows=>({rows})))("rejects ambiguous, conflicting or missing venue data %#",async({rows})=>{
  const r=reader(rows);
  expect(await r.sweep(venue,day)).toMatchObject({status:"IDENTITY_UNCONFIRMED"});
  expect(r.request).toHaveBeenCalledTimes(1);
});

it("does not contact other directories or accept an empty day as a reopening",async()=>{
  const r=reader(undefined,[{...inventory,teetimes:[]}]);
  expect(await r.sweep({...venue,website:"https://parks.omaha.gov.example/"},day)).toMatchObject({status:"IDENTITY_UNCONFIRMED"});
  expect(r.request).not.toHaveBeenCalled();
  expect(await r.sweep(venue,day)).toEqual({day:"2027-01-02",status:"NO_OPENINGS",
    facility:facility.id,providerCourse:facility.courseId,reason:"NO_TIMES"});
});

it("only promotes openings that can pass the responder test window and party size",async()=>{
  for(const change of [{teetime:"2027-01-02T23:00:00Z"},{teetime:"2027-01-02T11:59:00Z"},
      {rates:[{allowedPlayers:[1,3,4],holes:9}]}]) {
    expect(await reader(undefined,[{...inventory,teetimes:[{...slot,...change}]}]).sweep(venue,day))
      .toMatchObject({status:"NO_OPENINGS",day:"2027-01-02",reason:"rates" in change?"OTHER_PARTIES":"OUTSIDE_HOURS"});
  }
});

it("pins the exact course and tenant on later production checks, including empty calendars",async()=>{
  const proof=await reader().sweep(venue,day);
  if(proof.status!=="OPENINGS")throw Error("Missing fixture calendar");
  const {metadata}=proof.sheet;
  expect(isTeeItUpMetadata({...metadata,publicDirectory:{alias:"some-other-city",courseId:facility.courseId}})).toBe(false);
  expect(isTeeItUpMetadata({...metadata,bookingBaseUrl:metadata.bookingBaseUrl.replace(".com/",".golf/")})).toBe(false);
  const check=(row:unknown,days:unknown)=>fetchTeeItUpTeeSheet({metadata,courseId:venue.id,date:day,
    timeZone:"America/Chicago",players:2},reader([row],days).request);
  const empty=[{...inventory,teetimes:[]}];
  expect(await check(facility,empty)).toMatchObject({targetDateStatus:"OPEN",slots:[],municipalTimesListed:false});
  expect(await check(facility,[{...inventory,teetimes:[{...slot,rates:[{allowedPlayers:[1,3]}]}]}]))
    .toMatchObject({targetDateStatus:"OPEN",slots:[],municipalTimesListed:true});
  for(const change of [{courseId:"b".repeat(24)},{timeZone:"America/New_York"},{isSimulator:true},
      {locality:"Bellevue"},{region:"IA"},{country:"CA"}])
    await expect(check({...facility,...change},empty)).rejects.toThrow();
  const paused=await check(facility,[{...inventory,message:"Online reservations are paused."}]);
  expect(paused).toMatchObject({targetDateStatus:"UNKNOWN",slots:[]});
  expect(paused).not.toHaveProperty("municipalTimesListed");
  await expect(check(facility,[{...inventory,courseId:"b".repeat(24),teetimes:[]}])).rejects.toThrow();
});

it.each([
  [],[inventory,inventory],[{...inventory,courseId:"b".repeat(24)}],
  [{...inventory,teetimes:[{...slot,courseId:"b".repeat(24)}]}],
  [{...inventory,teetimes:[{...slot,courseId:undefined}]}],
  [{...inventory,teetimes:[{...slot,teetime:"2027-01-03T16:00:00Z"}]}],
  [{...inventory,message:"Online reservations are paused."}],
].map(days=>({days})))("rejects missing, foreign, stale or paused inventory %#",async({days})=>{
  expect(await reader(undefined,days).sweep(venue,day)).toEqual({day:"2027-01-02",status:"UNCONFIRMED"});
});

it("has no website fallback after an unavailable provider response",async()=>{
  const request=vi.fn(async()=>new Response(null,{status:403}));
  expect(await cityCalendarSweep(request)(venue,day)).toEqual({status:"UNCONFIRMED",day:"2027-01-02"});
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(["directory","inventory"] as const)("shares one early retry after a primary %s timeout",async stage=>{
  const first=reader();
  if(stage==="inventory")first.request.mockResolvedValueOnce(Response.json([facility]));
  first.request.mockRejectedValueOnce(new DOMException("Timed out","TimeoutError"));
  const result=await first.sweep(venue,day);
  expect(result).toEqual({status:"UNCONFIRMED",day:"2027-01-02",timedOut:true});
  const next=+now+1800000;
  const previous={sourceReview:1 as const,fingerprint:"city",outcome:"DIRECTORY_ACCESS_NOTICE",checked:next-86400000};
  const proof={checked:previous.checked,next};
  const retry=retryCityHandoff(previous,proof,0,"ENGINEERING_VERIFICATION_NEEDED",+now);
  expect(retry).toMatchObject({cityRetry:1,checked:previous.checked,reviewRetryAt:+now+300000});
  expect(retryCityHandoff(retry,proof,0,"ENGINEERING_VERIFICATION_NEEDED",+now+600000)).toBeUndefined();
  expect(await reader().sweep(venue,day)).toMatchObject({status:"OPENINGS"});
});

const now=new Date("2027-01-01T15:00:00Z");
const limits={bookingWindowDaysAhead:null,bookingReleaseTimeLocal:null};
const contact={...limits,offerings:[{...limits,kind:"OUTDOOR"}]};
const signedVenue={...venue,timeZone:"America/Chicago",updatedAt:now};
const evening=new Date("2027-01-02T01:00:00Z");
const signedUrl=cityFacilityPrefix+facility.id;
function signedFixture() {
  const findFirst=vi.fn().mockResolvedValue(contact);
  const db={course:{findFirst}} as unknown as Parameters<typeof signedCityOpening>[0];
  return {db,findFirst};
}
it("binds a signed Omaha link to a real local opening after UTC midnight",async()=>{
  const {db,findFirst}=signedFixture();
  const r=reader();
  const read=await signedCityOpening(db,signedVenue,signedUrl,facility.courseId,evening,r.sweep);
  expect(read).toEqual({day:"2027-01-02"});
  expect(r.request).toHaveBeenCalledTimes(2);
  expect(await signedCityDayCurrent(db,signedVenue,read!,evening,evening)).toBe(true);
  expect(await signedCityOpening(db,signedVenue,signedUrl+"1",facility.courseId,evening,r.sweep)).toBeNull();
  expect(await signedCityOpening(db,signedVenue,signedUrl,"b".repeat(24),evening,r.sweep)).toBeNull();
  findFirst.mockResolvedValueOnce(null);
  expect(await signedCityDayCurrent(db,signedVenue,read!,evening,evening)).toBe(false);
  expect(await signedCityDayCurrent(db,signedVenue,read!,evening,new Date(+evening+300001))).toBe(false);
  const midnight=new Date("2027-01-02T06:00:00Z");
  expect(await signedCityDayCurrent(db,signedVenue,read!,new Date(+midnight-1000),midnight)).toBe(false);
});
it("accepts only a released second date after an empty primary at the same signed facility",async()=>{
  const {db,findFirst}=signedFixture();
  const next={...inventory,teetimes:[{...slot,teetime:"2027-01-03T16:00:00.000Z"}]};
  const dates:string[]=[];
  const sweep=cityCalendarSweep(async url=>{
    const u=new URL(String(url));
    if(u.pathname.endsWith("/facilities"))return Response.json([facility]);
    const date=u.searchParams.get("date")!;
    dates.push(date);
    return Response.json([date==="2027-01-02"?{...inventory,teetimes:[]}:next]);
  });
  const check=()=>signedCityOpening(db,signedVenue,signedUrl,facility.courseId,evening,sweep);
  const read=await check();
  expect(read).toEqual({day:"2027-01-03",emptyDay:"2027-01-02"});
  expect(dates).toEqual(["2027-01-02","2027-01-03"]);
  expect(await signedCityDayCurrent(db,signedVenue,read!,evening,evening)).toBe(true);
  for(const closed of [{...contact,bookingWindowDaysAhead:1},
    {...contact,offerings:[{...contact.offerings[0],bookingWindowDaysAhead:1}]}]) {
    dates.length=0;
    findFirst.mockResolvedValue(closed);
    expect(await check()).toBeNull();
    expect(dates).toEqual(["2027-01-02"]);
    expect(await signedCityDayCurrent(db,signedVenue,read!,evening,evening)).toBe(false);
  }
  dates.length=0;
  findFirst.mockResolvedValue({...contact,bookingWindowDaysAhead:0});
  expect(await check()).toBeNull();
  expect(dates).toEqual([]);
});
it("never treats two empty days or a failed signed calendar as a reopening",async()=>{
  const {db}=signedFixture();
  for(const failure of [false,true]) {
    const request=vi.fn(async(url:RequestInfo|URL)=>String(url).endsWith("/facilities")?Response.json([facility]):
      failure?new Response(null,{status:403}):Response.json([{...inventory,teetimes:[]}]));
    expect(await signedCityOpening(db,signedVenue,signedUrl,facility.courseId,evening,cityCalendarSweep(request))).toBeNull();
    expect(request).toHaveBeenCalledTimes(failure?2:3);
  }
});
it("keeps dates isolated when combining signed and unrelated verification work",()=>{
  const first={day:"2027-01-02"},second={day:"2027-01-03",emptyDay:first.day};
  expect(signedCityBatchDate([second,first])).toEqual(day);
  expect(signedCityBatchDate([second])?.toISOString()).toBe("2027-01-03T00:00:00.000Z");
  expect(signedCityBatchDate([undefined,first])).toBeNull();
  expect(signedCityBatchDate([])).toBeNull();
});
it("keeps a retry on local tomorrow after UTC midnight and never changes another test's date",()=>{
  const chicago={id:"one",restart:{timeZone:"America/Chicago"}};
  const evening=new Date("2027-01-02T01:00:00Z");
  const morning=new Date("2027-01-02T06:00:00Z");
  const selected=["one","two"];
  expect(restartBatchDate([chicago],selected,evening)).toEqual(day);
  expect(restartBatchDate([chicago,{...chicago,id:"two"}],selected,evening)).toEqual(day);
  expect(restartBatchDate([chicago],selected,morning)?.toISOString()).toBe("2027-01-03T00:00:00.000Z");
  expect(restartBatchDate([{id:"one"}],selected,evening)).toBeNull();
  expect(()=>restartBatchDate([chicago,{id:"two"}],selected,evening)).toThrow();
  expect(()=>restartBatchDate([chicago,{id:"two",restart:{timeZone:"America/Denver"}}],selected,evening)).toThrow();
  expect(()=>restartBatchDate([chicago],["two"],evening)).toThrow();
});
it("rechecks an unstarted calendar against today's release, exact facility, provider course and openings",async()=>{
  const url="https://city-of-omaha.book.teeitup.com/?course="+facility.id;
  const metadata={aliases:["city-of-omaha"],facilityIds:[facility.id],bookingBaseUrl:url,
    publicDirectory:{alias:"city-of-omaha",courseId:facility.courseId}};
  const current={...venue,...contact,offerings:[{...contact.offerings[0],id:"outdoor"}],timeZone:"America/Chicago",
    bookingMetadata:metadata,detectedBookingUrl:url};
  const findFirst=vi.fn().mockResolvedValue(current);
  const db={course:{findFirst}} as unknown as Parameters<typeof restartHasOpenings>[0];
  const check={id:venue.id,name:venue.name,url,incidentId:"incident",cycle:3,revision:5,
    family:"TEEITUP",incidentStatus:"AUTO_INVESTIGATING",restart:{updatedAt:now,timeZone:current.timeZone,
      audit:{initial:true,incidentId:"incident",courseId:venue.id,offeringId:"outdoor",cycle:3,revision:5,
        searchId:"previous",timeZone:current.timeZone,source:"a".repeat(64)}}} as const;
  const read=reader();
  expect(await restartHasOpenings(db,check,day,now,read.sweep)).toBe(true);
  const evening=new Date("2027-01-02T01:00:00Z");
  const local=restartBatchDate([check],[venue.id],evening)!;
  expect(await restartHasOpenings(db,check,local,evening,reader().sweep)).toBe(true);
  expect(await restartHasOpenings(db,check,day,day,reader([facility],[{...inventory,teetimes:[]}]).sweep)).toBe(false);
  expect(await restartHasOpenings(db,check,day,now,reader([{...facility,courseId:"b".repeat(24)}]).sweep)).toBe(false);
  const delayed=reader();
  findFirst.mockResolvedValueOnce({...current,offerings:[{...current.offerings[0],bookingWindowDaysAhead:0}]});
  expect(await restartHasOpenings(db,check,day,now,delayed.sweep)).toBe(false);
  expect(await restartHasOpenings(db,check,day,new Date("2027-01-02T06:00Z"),delayed.sweep)).toBe(false);
  expect(delayed.request).not.toHaveBeenCalled();
});
const second={id:venue.id,incidentId:"incident",cycle:2,revision:4,job:"job1",priorJob:"job0",
  checked:+now-86400000,next:+now+60000,observed:+now-100,readAt:+now,facility:13485,
  emptyDay:"2027-01-02",day:"2027-01-03",providerCourse:facility.courseId};

it("retains the latest day after the retry is used and keeps a sibling's stopped search separate",()=>{
  const previous={fingerprint:"same",sourceReview:1 as const,checked:second.checked,
    outcome:"DIRECTORY_ACCESS_NOTICE",cityRetry:1 as const};
  expect(retryCityHandoff(previous,second,0,"ENGINEERING_VERIFICATION_NEEDED",+now)).toBeUndefined();
  const other={...second,id:"other",facility:12345};
  const rechecks=cityCalendarRechecks();
  const searchId="c"+"a".repeat(23);
  const receipts=[{type:"city-calendar-recheck",ticket:second,result:"PRIMARY_OPENINGS"},
    {type:"city-calendar-recheck",ticket:other,result:"NO_OPENINGS",reason:"OTHER_PARTIES",firstReason:"NO_TIMES"},
    {type:"outdoor-check-stopped",searchId}].filter(m=>!rechecks.receive(m,[second,other],now));
  expect(scheduledOutdoorSearch(receipts,0)).toBe(searchId);
  expect(rechecks.calendar(second)).toEqual({day:second.emptyDay,status:"OPENINGS"});
  expect(rechecks.calendar(other)).toEqual({day:other.day,emptyDay:other.emptyDay,status:"NO_OPENINGS",
    reason:"OTHER_PARTIES",firstReason:"NO_TIMES"});
  const {id,incidentId,cycle,revision,checked,next}=second;
  const watch=currentSourceWatch({courseId:id,incidentId,cycle,revision,checked,next,reason:"DIRECTORY_ACCESS_NOTICE",
    calendar:rechecks.calendar(second)},{id,isPublic:true,monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED"},
    supportIncident:{id:incidentId,cycle,revision,status:"NEEDS_HUMAN",activeRealSearchCount:0,
      failureClass:"MISSING_SOURCE",decisionAt:null,resolvedAt:null,resolution:null,activeBatchId:null,
      humanReviewReason:"SOURCE_UNVERIFIED",nextAttemptAt:null}},0);
  expect(watch?.lookupGroup).toBe("openings");
  expect(watch?.message).toContain(second.emptyDay);
  expect(watch?.message).not.toMatch(/No matching times|2027-01-03/);
});

it("never repeats an earlier claim on a missing, stale, conflicting or mismatched calendar result",()=>{
  const message={type:"city-calendar-recheck",ticket:second,result:"PRIMARY_OPENINGS"};
  for(const messages of [[],[message,{...message,result:"NO_OPENINGS"}],[{...message,extra:true}],
      [{...message,reason:"NO_TIMES"}],[{...message,firstReason:"OTHER_PARTIES"}],
      [{...message,result:"NO_OPENINGS",reason:"INVALID"}],
      ...[{job:"job2"},{id:"other"},{cycle:42},{providerCourse:"b".repeat(24)},{readAt:+now-1}]
        .map(change=>[{...message,ticket:{...second,...change}}])]) {
    const rechecks=cityCalendarRechecks();
    for(const m of messages)expect(rechecks.receive(m,[second],now)).toBe(true);
    expect(rechecks.calendar(second)).toEqual({day:second.day,status:"UNCONFIRMED"});
  }
  const rechecks=cityCalendarRechecks();
  rechecks.receive(message,[second],new Date(+now+300001));
  expect(rechecks.calendar(second)).toEqual({day:second.day,status:"UNCONFIRMED"});
});

it("looks one day farther only after matching empty inventory and reuses the public directory",async()=>{
  const request=vi.fn(async(input:RequestInfo|URL)=>{
    const target=new URL(String(input));
    if(target.pathname.includes("facilities"))return Response.json([facility]);
    const tomorrow=target.searchParams.get("date")==="2027-01-02";
    return Response.json([{...inventory,teetimes:tomorrow?[]:[{...slot,teetime:"2027-01-03T16:00:00Z"}]}]);
  });
  const sweep=cityCalendarSweep(request);
  const first=await sweep(venue,day);
  const read=(initial:typeof first)=>readCityAlternate(sweep,venue,contact,initial,now);
  expect(await read(first)).toMatchObject({status:"OPENINGS",day:second.day,facility:second.facility});
  expect(request).toHaveBeenCalledTimes(3);
  expect(new URL(String(request.mock.calls[2][0])).searchParams.get("date")).toBe(second.day);
  expect(await read({day:second.emptyDay,status:"IDENTITY_UNCONFIRMED"})).toBeUndefined();
  expect(await read({day:second.emptyDay,status:"UNCONFIRMED"})).toBeUndefined();
  expect(await read({day:second.emptyDay,status:"UNCONFIRMED",timedOut:true})).toBeUndefined();
  expect(await read({day:"2027-01-01",status:"NO_OPENINGS",reason:"NO_TIMES",facility:facility.id,
    providerCourse:facility.courseId})).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(3);
});

it("keeps empty siblings due when tomorrow has openings, then checks only released dates on the next rotation",async({onTestFinished})=>{
  vi.useFakeTimers({toFake:["Date"]});
  onTestFinished(()=>{vi.useRealTimers();});
  vi.setSystemTime(now);
  const next=+now+30*60000;
  const previous={sourceReview:1 as const,fingerprint:"city",outcome:"DIRECTORY_ACCESS_NOTICE",checked:next-86400000};
  const check=vi.fn(async(signal:AbortSignal)=>{
    expect(signal.aborted).toBe(false);
  });
  const review={id:"empty",emptyDay:second.emptyDay,contact,read:check};
  const siblings=[review,{...review,id:"sibling"},
    {...review,id:"unreleased",contact:{...contact,bookingWindowDaysAhead:1}},
    {...review,id:"stale",emptyDay:"2027-01-01"}];
  const waiting=await reviewCityAlternates(siblings,true,()=>true);
  expect(waiting).toEqual(["empty","sibling"]);
  expect(check).not.toHaveBeenCalled();

  vi.setSystemTime(+now+600000);
  expect(sourceReviewDue(previous,next,Date.now())).toBe(true);
  const pending=siblings.filter(r=>waiting.includes(r.id));
  expect(await reviewCityAlternates(pending,false,()=>true)).toEqual([]);
  expect(check).toHaveBeenCalledTimes(2);
});

it("does not renew unvisited dates after a pause or carry their eligibility past midnight",async({onTestFinished})=>{
  vi.useFakeTimers({toFake:["Date"]});
  onTestFinished(()=>{vi.useRealTimers();});
  vi.setSystemTime(now);
  const read=vi.fn(async()=>{});
  const reviews=Array.from({length:8},(_,i)=>({id:String(i),emptyDay:second.emptyDay,contact,read}));
  const pending=await reviewCityAlternates(reviews,false,()=>read.mock.calls.length<5);
  expect(read).toHaveBeenCalledTimes(5);
  expect(pending).toEqual(["5","6","7"]);
  vi.setSystemTime(+now+86400000);
  expect(await reviewCityAlternates(reviews,false,()=>true)).toEqual([]);
  expect(read).toHaveBeenCalledTimes(5);
});

it("cancels a slow second date without blocking a sibling or invalidating the directory",async()=>{
  const controller=new AbortController();
  const request=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const target=new URL(String(input));
    if(target.pathname.includes("facilities"))return Response.json([facility]);
    if(target.searchParams.get("date")==="2027-01-02")return Response.json([{...inventory,teetimes:[]}]);
    if(!controller.signal.aborted) {
      controller.abort();
      if(!init?.signal?.aborted)throw Error("missing timeout");
      return Promise.reject(init.signal.reason);
    }
    return Response.json([{...inventory,teetimes:[{...slot,teetime:"2027-01-03T16:00:00Z"}]}]);
  });
  const sweep=cityCalendarSweep(request);
  const first=await sweep(venue,day);
  expect(await readCityAlternate(sweep,venue,contact,first,now,controller.signal)).toMatchObject({status:"UNCONFIRMED"});
  expect(request.mock.calls[2][1]?.signal?.aborted).toBe(true);
  expect(await readCityAlternate(sweep,venue,contact,first,now,controller.signal)).toBeUndefined();
  const fresh=await readCityAlternate(sweep,{...venue,id:"sibling"},contact,first,now,new AbortController().signal);
  expect(fresh).toMatchObject({status:"OPENINGS",day:second.day});
  expect(request).toHaveBeenCalledTimes(4);
});

it.each([["2027-01-01T01:10Z","2027-01-01"],["2027-06-02T04:59Z","2027-06-02"]])(
  "checks Omaha's local tomorrow at %s even after UTC midnight",(time,day)=>{
    const at=new Date(time);
    const window={...contact,bookingWindowDaysAhead:1,bookingReleaseTimeLocal:"06:00"};
    expect(cityPrimaryDate(at,window)?.toISOString().slice(0,10)).toBe(day);
    expect(cityAlternateDate(day,at,window)).toBeNull();
    expect(cityPrimaryDate(at,{...contact,offerings:[{...limits,kind:"OUTDOOR",bookingWindowDaysAhead:0}]})).toBeNull();
    const primary={...second,emptyDay:undefined,day,readAt:+at-1000,observed:+at-2000,
      checked:+at-3600000,next:+at+60000};
    const selected=[primary.id],batch=new Map([[primary.id,primary]]);
    expect(cityBatchAlternate(batch,selected,at)?.toISOString().slice(0,10)).toBe(day);
    expect(deferredCityTickets([primary],2,at)).toEqual(selected);
    expect(cityBatchAlternate(batch,[...selected,"other"],at)).toBeNull();
    expect(()=>cityBatchAlternate(batch,selected,new Date(+at+300001))).toThrow();
    const alternate=cityAlternateDate(day,at,contact)!;
    const later={...primary,emptyDay:day,day:alternate.toISOString().slice(0,10)};
    expect(cityBatchAlternate(new Map([[later.id,later]]),selected,at)).toEqual(alternate);
  });

it("leaves a stale ticket due without blocking an unrelated city or shifting its date",()=>{
  const primary={...second,emptyDay:undefined,day:second.emptyDay};
  const expired={...primary,id:"expired",readAt:+now-300001,observed:+now-300002};
  expect(deferredCityTickets([primary,expired],3,now)).toEqual(["expired"]);
  expect(cityBatchAlternate(new Map([[expired.id,expired]]),[expired.id,"other"],now)).toBeNull();
  expect(deferredCityTickets([primary],2,now)).toEqual([]);
});

it("keeps a single city on the same day across UTC midnight and stops across local midnight",()=>{
  const start=new Date("2027-01-01T23:59:58Z");
  const primary={...second,emptyDay:undefined,day:second.emptyDay,readAt:+start};
  const plan=(at:Date)=>cityBatchAlternate(new Map([[primary.id,primary]]),[primary.id],at);
  expect(plan(start)).toEqual(day);
  expect(plan(new Date(+start+5000))).toEqual(day);
  primary.readAt=+new Date("2027-01-02T05:59:58Z");
  expect(()=>plan(new Date(primary.readAt+5000))).toThrow();
});

it("waits for the latest applicable release on the same local day, even beyond the next rotation",()=>{
  const window={...contact,bookingWindowDaysAhead:1,bookingReleaseTimeLocal:"06:00"};
  const opens=Date.parse("2027-01-01T12:00Z"), at=new Date("2027-01-01T11:49Z");
  expect(cityReleaseToday(at,window)).toBe(opens);
  expect(cityReleaseToday(new Date("2027-01-01T11:50Z"),window)).toBe(opens);
  expect(cityReleaseToday(new Date(opens),window)).toBeUndefined();
  expect(cityPrimaryDate(at,window)).toBeNull();
  expect(cityPrimaryDate(new Date(opens),window)).toEqual(day);
  const offering={kind:"OUTDOOR",bookingWindowDaysAhead:1,bookingReleaseTimeLocal:"07:15"};
  expect(cityReleaseToday(at,{...window,offerings:[offering]})).toBe(opens+75*60000);
  expect(cityReleaseToday(new Date("2027-01-01T23:59Z"),{...window,bookingReleaseTimeLocal:"19:00"}))
    .toBe(Date.parse("2027-01-02T01:00Z"));
  for(const c of [contact,{...window,bookingReleaseTimeLocal:"invalid"},{...window,offerings:[]},
    {...window,offerings:[offering,offering]},{...window,offerings:[{...offering,kind:"SIMULATOR"}]},
    {...window,bookingWindowDaysAhead:0},{...window,observedInventoryHorizonDaysAhead:0,
      observedInventoryHorizonConfidence:0.8,observedInventoryHorizonSampleCount:3}])
    expect(cityReleaseToday(at,c)).toBeUndefined();
});

it("preserves the old signed deadline and waits to retry until the published release",()=>{
  const at=Date.parse("2027-01-01T11:49Z"), release=Date.parse("2027-01-01T12:00Z");
  const checked=at-23.5*3600000,proof={checked,next:checked+86400000};
  const prior={fingerprint:"city",sourceReview:1 as const,checked,outcome:"DIRECTORY_ACCESS_NOTICE",unchangedAttempts:3};
  const state="ENGINEERING_VERIFICATION_NEEDED";
  const retry=retryCityHandoff(prior,proof,0,state,at,release)!;
  expect(retry).toEqual({...prior,cityRetry:1,reviewRetryAt:release});
  expect(checked+outdoorRetryDelay(retry)).toBe(proof.next);
  expect(sourceReviewDue(retry,proof.next,release-1)).toBe(false);
  expect(sourceReviewDue(retry,proof.next,release)).toBe(true);
  expect(retryCityHandoff(retry,proof,0,state,release,release)).toBeUndefined();
  expect(retryCityHandoff(prior,proof,1,state,at,release)).toBeUndefined();
  expect(retryCityHandoff(prior,proof,0,"HEALTHY",at,release)).toBeUndefined();
  expect(retryCityHandoff(prior,proof,0,state,at,Date.parse("2027-01-02T06:00Z"))).toBeUndefined();
  expect(retryCityHandoff(prior,proof,0,state,at,proof.next+60000)).toBeUndefined();
});

it("bounds a fresh observation by today's release and the one-hour directory spacing",()=>{
  const at=Date.parse("2027-01-01T11:49Z"),soon=at+11*60000,later=at+3*3600000;
  const observed=at-60000;
  expect(cityReleaseDeadline(soon,observed,at)).toBe(observed+3600000);
  expect(cityReleaseDeadline(later,observed,at)).toBe(later);
  const attempt=recordSourceReview(undefined,"city","DIRECTORY_ACCESS_NOTICE",observed,false,
    cityReleaseDeadline(later,observed,at));
  expect(attempt.checked+outdoorRetryDelay(attempt)).toBe(later);
  expect(cityReleaseDeadline(at+10*3600000,observed,at)).toBe(at+10*3600000);
  expect(cityReleaseDeadline(later,at+1,at)).toBeUndefined();
  const midnight=Date.parse("2027-01-02T06:00Z");
  expect(cityReleaseDeadline(midnight,observed,at)).toBeUndefined();
  expect(cityReleaseDeadline(midnight-1,midnight-1800000,midnight-60000)).toBeUndefined();
  expect(cityReleaseDeadline(midnight-1,midnight-1800000,midnight)).toBeUndefined();
});

it("schedules a second date's same-day release without reading early or holding up siblings",async({onTestFinished})=>{
  vi.useFakeTimers({toFake:["Date"]});
  onTestFinished(()=>{vi.useRealTimers();});
  const next=vi.fn(), read=vi.fn(async()=>"OPENINGS" as const);
  const sibling=vi.fn(async()=>"NO_OPENINGS" as const);
  const window={...contact,bookingWindowDaysAhead:2,bookingReleaseTimeLocal:"06:00"};
  const item={id:"soon",emptyDay:second.emptyDay,contact:window,read};
  const reviews=[item,{...item,id:"other",read:sibling,contact},
    {...item,id:"stale",emptyDay:"2027-01-01"},
    {...item,id:"limited",contact:{...window,offerings:[{...limits,kind:"OUTDOOR",bookingWindowDaysAhead:1}]}},
    {...item,id:"observed",contact:{...window,observedInventoryHorizonDaysAhead:1,
      observedInventoryHorizonConfidence:0.8,observedInventoryHorizonSampleCount:3}}];
  for(const stamp of ["11:49","11:50","12:00"]) {
    vi.setSystemTime(new Date("2027-01-01T"+stamp+"Z"));
    expect(await reviewCityAlternates(reviews,false,()=>true,next)).toEqual([]);
    expect(next.mock.calls).toEqual(stamp==="12:00"?[]:[["soon",Date.parse("2027-01-01T12:00Z")]]);
    next.mockClear();
    expect(read).toHaveBeenCalledTimes(stamp==="12:00"?1:0);
  }
  expect(sibling).toHaveBeenCalledTimes(3);
  vi.setSystemTime(new Date("2027-01-02T05:56Z"));
  await reviewCityAlternates([{...item,contact:{...window,bookingReleaseTimeLocal:"00:00",bookingWindowDaysAhead:1}}],
    false,()=>true,next);
  expect(next).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledOnce();
});

it("keeps an incomplete second date due for one fresh sweep without retrying other courses",async({onTestFinished})=>{
  vi.useFakeTimers({toFake:["Date"]});
  onTestFinished(()=>{vi.useRealTimers();});
  vi.setSystemTime(now);
  const retry=vi.fn(),checked=+now-23.5*3600000;
  const prior={sourceReview:1 as const,checked,outcome:"DIRECTORY_ACCESS_NOTICE",fingerprint:"city"};
  const sibling=vi.fn(async()=>"NO_OPENINGS" as const);
  const reviews=[{id:"timeout",read:async()=>"UNCONFIRMED" as const},
    {id:"error",read:async()=>{throw Error("Provider failed");}},
    {id:"different",read:async()=>"IDENTITY_UNCONFIRMED" as const},{id:"other",read:sibling}]
    .map(r=>({...r,emptyDay:second.emptyDay,contact}));
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  try {
    expect(await reviewCityAlternates(reviews,false,()=>true,retry)).toEqual([]);
    expect(retry.mock.calls).toEqual([["timeout"],["error"]]);
  } finally {warn.mockRestore();}
  expect(sibling).toHaveBeenCalledOnce();
  const state="ENGINEERING_VERIFICATION_NEEDED",proof={checked,next:checked+86400000};
  const next=retryCityHandoff(prior,proof,0,state,+now);
  expect(next).toMatchObject({...prior,cityRetry:1});
  expect(sourceReviewDue(next!,proof.next,+now)).toBe(false);
  expect(sourceReviewDue(next!,proof.next,+now+600000)).toBe(true);
  expect(retryCityHandoff(next,proof,0,state,+now+600000)).toBeUndefined();
  const expired=retryCityHandoff(prior,proof,0,state,proof.next)!;
  expect(expired).toMatchObject({...prior,cityRetry:1,reviewRetryAt:proof.next});
  expect(sourceReviewDue(expired,proof.next,proof.next)).toBe(false);
  expect(retryCityHandoff(expired,proof,0,state,proof.next+600000)).toBeUndefined();
  const course={...venue,cycle:1,family:"SOURCE_MISSING",detectedBookingUrl:null};
  const reports=[{id:course.id,cycle:1,version:4,reason:"RESEARCH_REQUIRED",checked:now.toISOString(),urls:[]}];
  const [picked]=chooseOutdoorWork([course],reports,{},"version",proof.next);
  const earlier={...expired,fingerprint:picked.fingerprint};
  expect(chooseOutdoorWork([course],reports,{[course.id]:earlier},"version",proof.next+600000)).toHaveLength(1);
});

it("keeps a second date inside the course and offering windows and the same local day",()=>{
  const later=cityAlternateDate(second.emptyDay,now,contact);
  expect(later?.toISOString()).toBe("2027-01-03T00:00:00.000Z");
  const short={bookingWindowDaysAhead:1,bookingReleaseTimeLocal:null};
  for(const c of [{...contact,...short},{...contact,offerings:[{kind:"OUTDOOR",...short}]},
    {...contact,bookingWindowDaysAhead:2,bookingReleaseTimeLocal:"10:00"},
    {...contact,offerings:[]},{...contact,offerings:[...contact.offerings,...contact.offerings]}])
    expect(cityAlternateDate(second.emptyDay,now,c)).toBeNull();
  expect(cityAlternateDate(second.emptyDay,new Date("2027-01-01T05:59Z"),contact)).toBeNull();
  expect(cityAlternateDate(second.emptyDay,new Date("2027-01-02T06:00Z"),contact)).toBeNull();
  const observed={...contact,observedInventoryHorizonDaysAhead:1,observedInventoryHorizonConfidence:0.8,
    observedInventoryHorizonSampleCount:3};
  expect(cityAlternateDate(second.emptyDay,now,observed)).toBeNull();
  expect(cityAlternateDate(second.emptyDay,now,{...observed,observedInventoryHorizonConfidence:0.2})).toEqual(later);
  expect(cityAlternateDate(second.emptyDay,now,{...observed,observedInventoryHorizonDaysAhead:2})).toEqual(later);
});

it("never shifts another course's day or accepts a stale or mixed second-date handoff",()=>{
  const other={...second,id:"other"};
  const plan=(rows:unknown[],selected=[venue.id,"other"],at=now)=>
    cityBatchAlternate(cityTickets(JSON.stringify(rows),selected),selected,at);
  expect(plan([second,other])?.toISOString()).toBe("2027-01-03T00:00:00.000Z");
  expect(plan([])).toBeNull();
  expect(plan([{...second,emptyDay:undefined,day:second.emptyDay}])).toBeNull();
  for(const changed of [{day:"2027-01-04"},{emptyDay:undefined},{emptyDay:"2027-01-01"},
    {readAt:+now+1}])expect(()=>plan([second,{...other,...changed}])).toThrow();
  expect(()=>plan([second])).toThrow();
  expect(()=>plan([second,other],[venue.id,"other"],new Date(+now+300001))).toThrow();
  expect(()=>plan([second,other],[venue.id,"other"],new Date("2027-01-02T00:01Z"))).toThrow();
});

it("hands off only the selected course and the two receipt identities, never arbitrary destinations",()=>{
  const review={id:venue.id,incidentId:"incident",cycle:2,revision:4,job:"job1",priorJob:"job0",observed:100,
    checked:50,next:101,readAt:103,facility:13485,day:"2027-01-02",providerCourse:facility.courseId};
  const read=(...rows:unknown[])=>cityTickets(JSON.stringify(rows),[venue.id]);
  expect(read(review).get(venue.id)).toEqual(review);
  expect(()=>read({...review,id:"other"})).toThrow();
  expect(()=>read(review,review)).toThrow();
  expect(()=>read({...review,url:venue.website})).toThrow();
  expect(()=>read({...review,providerCourse:null})).toThrow();
  expect(()=>read({...review,priorJob:review.job})).toThrow();
  expect(()=>read({...review,readAt:review.observed-1})).toThrow();
  expect(()=>read({...review,next:review.checked})).toThrow();
});

it("rechecks a missed handoff once without waiting for the next day's directory cycle",()=>{
  const checked=100, now=checked+23.5*3600000,next=checked+24*3600000;
  const proof={id:venue.id,incidentId:"incident",cycle:2,revision:4,job:"job1",priorJob:"job0",
    observed:now-100,checked,next,readAt:now,facility:13485,day:"2027-01-02",providerCourse:facility.courseId};
  const state="ENGINEERING_VERIFICATION_NEEDED";
  const prior={fingerprint:"same",sourceReview:1 as const,checked,outcome:"DIRECTORY_ACCESS_NOTICE"};
  const retry=retryCityHandoff(prior,proof,0,state,now);
  expect(retry).toMatchObject({...prior,cityRetry:1});
  expect(sourceReviewDue(retry!,next,now)).toBe(false);
  expect(sourceReviewDue(retry!,next,now+600000)).toBe(true);
  expect(retryCityHandoff(retry,proof,0,state,now+600000)).toBeUndefined();
  expect(retryCityHandoff(prior,undefined,0,state,now)).toBeUndefined();
  expect(retryCityHandoff(prior,proof,1,state,now)).toBeUndefined();
  expect(retryCityHandoff(prior,proof,0,"AUTO_INVESTIGATING",now)).toBeUndefined();
  expect(retryCityHandoff({...prior,checked:checked-1},proof,0,state,now)).toBeUndefined();
});
