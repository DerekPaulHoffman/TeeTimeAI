import {expect,it,vi} from "vitest";
import {cityPublicCalendar,currentCityEntry,findPublicCalendar,matchesScheduledCalendar,reviewedPublicCalendar} from "./outdoor-public-calendar";
import {checkOutdoorSource,outdoorReadTarget} from "./outdoor-followup";

const venue={family:"SOURCE_MISSING",address:null,website:"https://example.org/",name:"Green Valley Golf Club",detectedBookingUrl:null};
it.each([
  ["Latah Creek","2210 E Hangman Valley Rd, Spokane, WA 99223, USA",
    "https://www.spokanecounty.org/1141/Hangman-Valley","1141/Latah-Creek"],
  ["Liberty Lake","24403 E Sprague Ave, Liberty Lake, WA 99019, USA",
    "http://www.spokanecounty.org/1210/Liberty-Lake","1210/Liberty-Lake"],
])("verifies a new %s link on the same reviewed page that reported it",async(name,address,website,path)=>{
  const course={...venue,name:name+" Golf Course",address,website};
  const official="https://www.spokanecounty.gov/"+path;
  const url="https://"+name.toLowerCase().replace(" ","-")+".book.teeitup.com/?course=41";
  const read=vi.fn(async(finalUrl:string,site:string)=>{
    if(finalUrl!==official || site!==official) throw Error("Old host");
    return {finalUrl,html:'<h1>'+course.name+'</h1><a href="'+url+'">Book a Tee Time</a>'};
  });
  const publicFetch=vi.fn(async()=>new Response(null,{status:404}));
  expect(await checkOutdoorSource(course,async()=>false,{read,publicFetch})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(publicFetch).not.toHaveBeenCalled();
  expect((await findPublicCalendar(outdoorReadTarget(course),read))?.metadata.bookingBaseUrl).toBe(url);
  expect(read).toHaveBeenLastCalledWith(official,official);
  expect(course.website).toBe(website);
  expect(outdoorReadTarget({...course,address:"wrong"}).website).toBe(website);
  expect(outdoorReadTarget({...course,website:venue.website}).website).toBe(venue.website);
});

const now=new Date("2026-12-24T18:00:00Z");
const city={...venue,name:"Knolls Golf Course",website:"https://parks.cityofomaha.org/golf/knolls",
  address:"11630 Sahler St, Omaha, NE 68164, USA",timeZone:"America/Chicago",updatedAt:new Date(+now-7200000)};
const calendar="https://omaha.book.teeitup.com/?course=41";
const entry={name:"Knolls",url:calendar};
const source={purpose:"OUTDOOR_DIRECTORY",directory:"omaha",readerVersion:"directory-v1",
  jobId:"signed",observedAt:now.toISOString(),paused:false,entries:[],bookingLinks:[entry]};
const job={id:"signed",deviceId:"device",claimedAt:now,completedAt:now,status:"COMPLETED",result:source};
type Store=Parameters<typeof currentCityEntry>[0];
const db=(record:unknown)=>({localReaderJob:{findFirst:async()=>record}} as unknown as Store);
it("requires a fresh, uniquely named signed entry on an unpaused directory",async()=>{
  expect(await currentCityEntry(db(job),city,now)).toEqual({jobId:job.id,url:calendar,observedAt:now});
  for(const delta of [{deviceId:null},{status:"LEASED"},{claimedAt:new Date(+now-1)},{completedAt:null},
    {result:{...source,paused:true}},{result:{...source,jobId:"another"}},
    {result:{...source,bookingLinks:[entry,{...entry,name:"Benson"}]}},
    {result:{...source,bookingLinks:[entry,{...entry,url:calendar+"2"}]}}])
    expect(await currentCityEntry(db({...job,...delta}),city,now)).toBeNull();
  expect(await currentCityEntry(db(job),city,new Date(+now+3600000))).toBeNull();
  expect(await currentCityEntry(db(job),{...city,updatedAt:now},now)).toBeNull();
  expect(await currentCityEntry(db(job),{...city,detectedBookingUrl:calendar},now)).toBeNull();
});
it("corroborates the exact public provider identity before trying a dated read",async()=>{
  const facility={id:41,name:city.name,address:city.address,timeZone:city.timeZone};
  const read=(rows:unknown[])=>vi.fn(async()=>Response.json(rows));
  const request=read([facility]);
  expect((await cityPublicCalendar(city,calendar,request))?.metadata).toMatchObject({aliases:["omaha"],facilityIds:[41]});
  expect(request).toHaveBeenCalledWith("https://phx-api-be-east-1b.kenna.io/alias/omaha/facilities",
    expect.objectContaining({redirect:"error"}));
  for(const patch of [{id:42},{address:"101 Other St, Omaha, NE 68164, USA"},{name:"Other Course"},{timeZone:"America/Denver"}])
    expect(await cityPublicCalendar(city,calendar,read([{...facility,...patch}]))).toBeNull();
  expect(await cityPublicCalendar(city,calendar,read([facility,{...facility,id:42}]))).toBeNull();
  for(const url of [calendar.replace("omaha.","omaha.invalid/"),calendar+"&course=2",calendar.split("?")[0]])
    expect(await cityPublicCalendar(city,url,request)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
it("allows a scheduled handoff only for the same active review and link",async()=>{
  const candidate={id:"c",cycle:3,incidentId:"incident"};
  const event={courseId:"c",incidentId:"incident",eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",
    evidenceUrl:calendar,toState:"AUTO_INVESTIGATING",occurredAt:now,
    audit:{action:"outdoor_scheduled_review_v1",cycle:3,priorReason:"AUTOMATION_STALLED"}};
  const check=(patch:object)=>matchesScheduledCalendar(
    {courseMonitoringEvent:{findUnique:async()=>({...event,...patch})}} as unknown as Store,candidate,calendar,now);
  expect(await check({})).toBe(true);
  for(const patch of [{audit:{...event.audit,cycle:2}},{audit:null},{evidenceUrl:calendar+"2"},{courseId:"other"},
    {incidentId:"other"},{occurredAt:new Date(+now-1)},{source:"OPERATOR"}]) expect(await check(patch)).toBe(false);
});
it("follows official tee time links only to a single matching facility",async()=>{
  const target="https://green-valley.book.teeitup.com/?course=41";
  const read=(url:string,extra="")=>async(finalUrl:string)=>({finalUrl,html:
    "<h1>Green Valley Golf Club</h1>"+(finalUrl===venue.website?
      '<a href="/tee-times/">Daily Rates and Tee Times</a>':
      '<a href="'+url+'">Book Your Tee Time</a>'+extra)});
  expect((await findPublicCalendar(venue,read(target)))?.metadata).toMatchObject({facilityIds:[41]});
  for(const wrong of [target.replace("green-valley","green"),target+"&course=2",target.replace("https","http")])
    expect(await findPublicCalendar(venue,read(wrong))).toBeNull();
  expect(await findPublicCalendar(venue,read(target,'<a href="/other">Tee times</a>'))).toBeNull();
  expect(await findPublicCalendar({...venue,name:"Different Club"},read(target))).toBeNull();
});
it("requires exact venue and prior source before checking a moved calendar",()=>{
  const snow={name:"Mount Snow Golf Club",address:"95 Country Club Rd, West Dover, VT 05356, USA",
    family:"mountsnow.quick18.com",website:"https://www.mountsnow.com/explore-the-resort/activities-and-events/summer-activities/golf.aspx",
    detectedBookingUrl:"https://mountsnow.quick18.com/teetimes/searchmatrix"};
  expect(reviewedPublicCalendar(snow)?.metadata).toMatchObject({providerCourseId:"1202"});
  for(const key of Object.keys(snow)) expect(reviewedPublicCalendar({...snow,[key]:"changed"})).toBeNull();
});
