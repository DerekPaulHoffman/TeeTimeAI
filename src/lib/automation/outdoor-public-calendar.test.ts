import {expect,it,vi} from "vitest";
import {cityPublicCalendar,currentCityEntry,datedCalendarConfirmed,findPublicCalendar,matchesScheduledCalendar,readCandidateCalendar,reviewedPublicCalendar} from "./outdoor-public-calendar";
import {cityReviewLeads,inspectDirectories} from "./outdoor-directory-recovery";
import {assertDirectory} from "../local-reader/outdoor-directory";
import {checkOutdoorSource,outdoorReadTarget} from "./outdoor-followup";
import {followOutdoorSourceHints,outdoorSourceHints} from "./outdoor-source-report";
import {outdoorEvidenceKey,outdoorReviewLeads} from "./outdoor-review-leads";
import {fetchCourseTeeSheet} from "./course-provider-read";

const inspectClub=vi.hoisted(()=>vi.fn());
vi.mock("../course-discovery/chronogolf-executor",()=>({inspectChronogolf:inspectClub}));

const venue={family:"SOURCE_MISSING",address:null,website:"https://example.org/",name:"Green Valley Golf Club",detectedBookingUrl:null};
const pierce={...venue,name:"Pierce Park Greens",address:"5812 N Pierce Park Ln, Boise, ID 83714, USA",
  website:"https://www.pierceparkgreens.com/"};
const pierceGuide=pierce.website+"play-a-round";
const pierceCalendar="https://pierce-park-greens.book.teeitup.com/?course=41";
it.each(["Find Tee Times","Find a Tee Time","Find Your Tee Times","Available Tee Times","Golf Reservations"])(
  "carries a visible %s facility button from discovery through independent scheduled verification",async label=>{
    const course={...scheduled,...pierce,loginReview:true,timeZone:"America/Boise"};
    const facility={id:41,name:course.name,address:course.address,timeZone:course.timeZone};
    for(const destination of [pierce.website,pierceGuide,pierce.website+"tee-times/"]) {
      const {store,event}=scheduledReview(course,pierceCalendar);
      const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:"<h1>"+course.name+"</h1>"+
        (finalUrl===destination?'<a href="'+pierceCalendar+'">'+label+'</a>':
          destination===pierceGuide?"No tee time required.":'<a href="/tee-times/">Tee Times</a>')}));
      expect(await checkOutdoorSource(course,async()=>false,{read}),destination).toBe("CHECK_NEW_BOOKING_LINK");
      const provider=vi.fn(async()=>Response.json([facility]));
      const verify=()=>readCandidateCalendar(store as unknown as Store,course,now,read,provider);
      expect(await verify(),destination).toMatchObject({sheet:{metadata:{bookingBaseUrl:pierceCalendar}}});
      provider.mockResolvedValueOnce(Response.json([{...facility,address:"10 Other St, Boise, ID 83714, USA"}]));
      expect(await verify()).toBeNull();
      event.evidenceUrl=pierceCalendar+"2";
      expect(await verify()).toBeNull();
      expect(provider).toHaveBeenCalledTimes(2);
      expect(read.mock.calls.every(([url])=>url===pierce.website || url===destination)).toBe(true);
    }
  });

it.each(["Book a Tee Time","Find Your Tee Time","Golf Reservations"])(
  "rejects an ambiguous or unavailable course page before using its %s button",async label=>{
    const course={...scheduled,...pierce,timeZone:"America/Boise"};
    const {store}=scheduledReview(course,pierceCalendar);
    const provider=vi.fn(async()=>Response.json([{id:41,name:course.name,address:course.address,timeZone:course.timeZone}]));
    const heading="<h1>"+course.name+"</h1>";
    const button='<a href="'+pierceCalendar+'">'+label+'</a>';
    for(const extra of [
      "Verify you are human","Access denied","Security verification","Online reservations temporarily suspended",
      "Verify you are a human","Please sign in to continue","Login required","Members only","Residents only",
      '<iframe src="https://other.cps.golf/"></iframe>','<a href="https://other.cps.golf/">Book Now</a>',
      '<a hidden href="https://other.cps.golf/">View Schedule</a>','<a href="/reserve">Reserve Online</a>',
      '<iframe src="https://booking.noteefy.app/e/00000000-0000-4000-a000-000000000002"></iframe>',
      '<a href="https://other.cps.golf/">View schedule</a>','<a href="/unverified">Golf Reservations</a>',
      '<a href="'+pierceCalendar+'">Book a Simulator</a>',
      '<a href="https://other.example/">Reserve now</a>', '<a href="'+pierceCalendar+'2">Check Openings</a>',
    ]) {
      for(const rates of [false,true]) {
        const read=async(finalUrl:string)=>({finalUrl,html:heading+(rates && finalUrl===pierce.website ?
          '<a href="/tee-times/">Tee Times</a>':button+extra)});
        expect(await readCandidateCalendar(store as unknown as Store,course,now,read,provider),extra).toBeNull();
      }
    }
    for(const bad of [button.replace("<a ","<a hidden "),button.replace("<a ","<a aria-disabled='true' "),
      button.replace(label,"Members Only "+label),button.replace("course=41","course=41&account=2"),
      button.replace(pierceCalendar,"https://other.example/"),button.replace("<a ","<a onclick='return false' ")]) {
      const read=async(finalUrl:string)=>({finalUrl,html:heading+bad});
      expect(await readCandidateCalendar(store as unknown as Store,course,now,read,provider),bad).toBeNull();
    }
    expect(provider).not.toHaveBeenCalled();
  });

it.each(["Access denied","Captcha","Online reservations paused",'<a href="/reserve">Book now</a>',
  '<a href="https://other.cps.golf/">View schedule</a>'])(
  "never follows an ambiguous intermediate page (%s) to a different calendar",async extra=>{
    const guide=vi.fn(async(finalUrl:string)=>({finalUrl,html:"<h1>"+pierce.name+"</h1>"+
      (finalUrl===pierce.website?extra:'<a href="'+pierceCalendar+'">Golf Reservations</a>')}));
    expect(await findPublicCalendar(pierce,guide)).toBeNull();
    expect(guide).toHaveBeenCalledOnce();
    const membership=vi.fn(async(finalUrl:string)=>({finalUrl,html:"<h1>"+venue.name+"</h1>Public play. "+
      (finalUrl===venue.website?'<a href="/membership/">Membership</a>':finalUrl.endsWith("/membership/")?
        extra+'<a href="/tee-times/">Tee Times</a>':'<a href="https://green-valley.book.teeitup.com/?course=41">Golf Reservations</a>')}));
    expect(await findPublicCalendar(venue,membership)).toBeNull();
    expect(membership).toHaveBeenCalledTimes(2);
  });

it.each(["home","guide","current walk-in"])("checks the canonical homepage before the reviewed play guide (%s)",async mode=>{
  const observe=vi.fn();
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Pierce Park Greens</h1>'+
    ((mode==="home"&&finalUrl===pierce.website || mode==="guide"&&finalUrl===pierceGuide)?
      `<a href="${pierceCalendar}">Book Tee Times</a>`:
      '<p>No tee time required.</p><a href="https://lessons.uschedule.com/">Book Lessons</a>Closed Christmas Day.')}));
  expect(await checkOutdoorSource(pierce,async()=>false,{read,observe})).toBe(mode==="current walk-in"?"WALK_IN":"CHECK_NEW_BOOKING_LINK");
  expect(read.mock.calls.map(([url])=>url)).toEqual(mode==="home"?[pierce.website]:[pierce.website,pierceGuide]);
  if(mode==="current walk-in")expect(observe).toHaveBeenCalledWith({kind:"official",reason:"WALK_IN",url:pierceGuide});
  else expect(observe).not.toHaveBeenCalled();
  read.mockClear();
  const sheet=await findPublicCalendar(outdoorReadTarget(pierce),read);
  expect(sheet?.metadata.bookingBaseUrl??null).toBe(mode==="current walk-in"?null:pierceCalendar);
  expect(read.mock.calls.map(([url])=>url)).toEqual(mode==="home"?[pierce.website]:[pierce.website,pierceGuide]);
});
it.each(["home","guide"])("accepts a new link on a corroborated Pierce %s only for this venue",async target=>{
  const verify=(address:string,calendar:string)=>findPublicCalendar(pierce,async finalUrl=>{
    const home=finalUrl===pierce.website;
    const label=home?"Pierce Park Greens:":"Play a Round at Pierce Park Greens";
    const link=(home===(target==="home"))?`<a href="${calendar}">Book Tee Times</a>`:"";
    return {finalUrl,html:`<title>Pierce Park Greens | Boise</title><h1>${label}</h1>${link}<p>${address}</p>`};
  });
  expect((await verify(pierce.address,pierceCalendar))?.metadata.bookingBaseUrl).toBe(pierceCalendar);
  expect(await verify(pierce.address.replace("5812","5813"),pierceCalendar)).toBeNull();
  expect(await verify(pierce.address,pierceCalendar.replace("pierce-park-greens","different-course"))).toBeNull();
});
it("never falls back past conflicting or unsafe homepage calendars to renew walk-in",async()=>{
  for(const links of [
    `<a href="${pierceCalendar}">Book Tee Times</a><a href="https://other.cps.golf/">Book Tee Times</a>`,
    '<a href="/account/tee-times/">Book Tee Times</a>',
    '<a href="https://www.driverpos.io/fixture/sign-in">Book Tee Times</a>',
    `<a href="${pierceCalendar}&token=secret">Book Tee Times</a>`]) {
    const observe=vi.fn(),read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Pierce Park Greens</h1>'+links}));
    expect(await checkOutdoorSource(pierce,async()=>false,{read,observe})).not.toBe("WALK_IN");
    expect(read.mock.calls.map(([url])=>url)).toEqual([pierce.website]);
    expect(observe).not.toHaveBeenCalled();
    read.mockClear();
    expect(await findPublicCalendar(outdoorReadTarget(pierce),read)).toBeNull();
    expect(read.mock.calls.map(([url])=>url)).toEqual([pierce.website]);
  }
});
it.each(["wrong home","redirect home","wrong guide","redirect guide"])("rejects an invalid public play page (%s)",async mode=>{
  const observe=vi.fn(),read=vi.fn(async(url:string)=>({
    finalUrl:mode==="redirect home"&&url===pierce.website?"https://other.example/":
      mode==="redirect guide"&&url===pierceGuide?pierce.website+"other":url,
    html:'<h1>'+((mode==="wrong home"&&url===pierce.website || mode==="wrong guide"&&url===pierceGuide)?"Other Course":"Pierce Park Greens")+'</h1>No tee time required.'}));
  expect(await checkOutdoorSource(pierce,async()=>false,{read,observe})).toBe(mode.startsWith("wrong")?"NO_CORROBORATED_VENUE":"SOURCE_UNAVAILABLE");
  expect(observe).not.toHaveBeenCalled();
  read.mockClear();
  expect(await findPublicCalendar(outdoorReadTarget(pierce),read)).toBeNull();
  expect(read.mock.calls.length).toBe(mode.endsWith("home")?1:2);
});
it.each(["home","guide"])("independently verifies the current play-page facility and reuses a prior homepage read (%s)",async mode=>{
  const course={...scheduled,...pierce,loginReview:true,timeZone:"America/Boise"};
  const {store,event}=scheduledReview(course,pierceCalendar);
  const facility={id:41,name:course.name,address:course.address,timeZone:course.timeZone};
  const request=vi.fn(async()=>Response.json([facility]));
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Pierce Park Greens</h1>'+
    ((mode==="home" || finalUrl===pierceGuide)?`<a href="${pierceCalendar}">Book Tee Times</a>`:'No tee time required.')}));
  const check=()=>readCandidateCalendar(store as unknown as Store,course,now,read,request);
  expect(await check()).toMatchObject({sheet:{metadata:{bookingBaseUrl:pierceCalendar}}});
  expect(read.mock.calls.map(([url])=>url)).toEqual(mode==="home"?[pierce.website]:[pierce.website,pierceGuide]);
  request.mockResolvedValueOnce(Response.json([{...facility,id:42}]));
  expect(await check()).toBeNull();
  event.evidenceUrl=pierceCalendar+"2";
  expect(await check()).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});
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
it("honors the current seasonal closure before independently matching the reopened calendar",async()=>{
  const course={...scheduled,name:"Golf & Event Center at Balloon Fiesta Park",
    address:"9401 Balloon Museum Dr NE, Albuquerque, NM 87113, USA",website:"http://www.cabq.gov/golf/golf-training-center",
    timeZone:"America/Denver"};
  const official="https://www.cabq.gov/parksandrecreation/recreation/golf/golf-center-at-balloon-fiesta-park";
  const link="https://golf-event-center-at-balloon-fiesta-park.book.teeitup.com/?course=41";
  const {store,event}=scheduledReview(course,link,new Date("2027-04-01T05:58:00Z"));
  const facility={id:41,name:course.name,address:course.address,timeZone:course.timeZone};
  const provider=vi.fn(async()=>Response.json([facility]));
  const html='<h1 class="documentFirstHeading">Golf Center at Balloon Fiesta Park</h1>'+
    '<p>Fall/Winter 2026-2027 | November 1 to March 31 CLOSED For our golf customers seeking alternatives</p>'+
    '<a href="'+link+'">Book a Tee Time</a>';
  const read=vi.fn(async()=>({finalUrl:official,html}));
  const check=(when="2027-04-01T06:00:00Z")=>readCandidateCalendar(store as unknown as Store,course,new Date(when),read,provider);
  expect(await check("2027-04-01T05:59:59Z")).toBeNull();
  expect(read).toHaveBeenCalledExactlyOnceWith(official,official);
  read.mockResolvedValueOnce({finalUrl:"https://www.cabq.gov/golf/",html});
  expect(await check()).toBeNull();
  for(const different of [html.replace("Balloon Fiesta","Other"),html.replaceAll("h1","h2"),
    html.replace("<h1","<h1 hidden"),html.replace("<a href","<a hidden href"),
    html+"<h1>Another Venue</h1>",html+"<p>Closed for the season</p>"]) {
    read.mockResolvedValueOnce({finalUrl:official,html:different});
    expect(await check()).toBeNull();
  }
  expect(provider).not.toHaveBeenCalled();
  expect(await check()).toMatchObject({sheet:{metadata:{bookingBaseUrl:link}}});
  for (const changed of [{id:42},{name:"Different Venue"},{address:"3200 Other St, Albuquerque, NM 87113"}]) {
    provider.mockResolvedValueOnce(Response.json([{...facility,...changed}]));
    expect(await check()).toBeNull();
  }
  event.evidenceUrl=link+"2";
  expect(await check()).toBeNull();
  expect(provider).toHaveBeenCalledTimes(4);
  expect(course.website).toBe("http://www.cabq.gov/golf/golf-training-center");
});
const city={...venue,name:"Knolls Golf Course",website:"https://parks.cityofomaha.org/golf/knolls",
  address:"11630 Sahler St, Omaha, NE 68164, USA",timeZone:"America/Chicago",updatedAt:new Date(+now-7200000)};
const calendar="https://omaha.book.teeitup.com/?course=41";
const entry={name:"Knolls",url:calendar};
const source={purpose:"OUTDOOR_DIRECTORY",directory:"omaha",readerVersion:"directory-v1",
  jobId:"signed",observedAt:now.toISOString(),paused:false,entries:[],bookingLinks:[entry]};
function directoryJob(at:Date) {
  const expiry=new Date(+at+240000);
  return {id:"signed",deviceId:"device",claimedAt:at,completedAt:at,status:"COMPLETED",
    createdAt:at,jobExpiresAt:expiry,resultExpiresAt:expiry,teeSearchId:null,
    verificationKey:"directory:omaha:v2:"+Math.floor(+at/3600000),courseKey:"directory:omaha",
    purpose:"OFFICIAL_SOURCE_DISCOVERY",bookingUrl:"https://parks.omaha.gov/golf-course/",
    requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",requiredParserVersion:3,readerVersion:"directory-v1",
    players:1,result:{...source,observedAt:at.toISOString()}};
}
const job=directoryJob(now);
type Store=Parameters<typeof currentCityEntry>[0];
const db=(record:unknown)=>({localReaderJob:{findFirst:async()=>record}} as unknown as Store);
const scheduled={...city,id:"test",incidentId:"incident",cycle:3,revision:4,incidentStatus:"AUTO_INVESTIGATING" as const};
function scheduledReview(course:typeof scheduled,url:string,at=now) {
  const event={courseId:course.id,incidentId:course.incidentId,eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",
    evidenceUrl:url,toState:"AUTO_INVESTIGATING",occurredAt:at,
    audit:{action:"outdoor_scheduled_review_v1",cycle:course.cycle,priorReason:"AUTOMATION_STALLED"}};
  const current={website:course.website,address:course.address,bookingMetadata:null,monitoringStatus:{stateChangedAt:at}};
  const find=vi.fn(async():Promise<typeof current|null>=>current);
  const reserved=vi.fn(async():Promise<{id:string}|null>=>null);
  const store={course:{findFirst:find},automationRun:{findFirst:reserved},courseMonitoringEvent:{findUnique:async()=>event}};
  return {store,event,find,reserved};
}

it.each(["medium=widget&source=club","target=_blank&source=chronogolf&medium=profile"])(
  "matches an exact signed city widget to just one public profile and layout (%s)",async query=>{
    const course={...scheduled,id:"c"+"a".repeat(24),name:"Elmwood 18 Hole Golf Course",
      address:"6232 Pacific St, Omaha, NE 68106, USA"};
    const url="https://www.chronogolf.com/club/51/widget?"+query;
    const profileUrl="https://www.chronogolf.com/club/elmwood-park-golf-course";
    const name="Elmwood Park Golf Course";
    const signed={...job,result:{...source,bookingLinks:[{name,url}]}};
    const {store,event}=scheduledReview(course,url,new Date(+now+2000));
    const at=new Date(+now+5000);
    const roster=[{...course,sourceWebsite:course.website}];
    const venue={...course,supportIncident:{cycle:course.cycle}};
    const leads=await cityReviewLeads({...db(signed),course:{findMany:async()=>[venue]}} as unknown as Store,roster,at);
    expect(leads).toMatchObject([{id:course.id,url,sourceWebsite:course.website}]);
    const read=()=>readCandidateCalendar({...store,...db(signed)} as unknown as Store,course,at);
    const layout={uuid:"7657db51-4e0c-4bc7-8e98-bd0a705370af",name:"Elmwood Park",layoutHoles:18};
    const publicClub={widgetSourceUrl:url,profileUrl,timeZone:course.timeZone,clubId:51,courses:[layout]};
    inspectClub.mockResolvedValue(publicClub);
    expect(await read()).toMatchObject({city:{url,widgetName:name,jobId:job.id},sheet:{family:"CHRONOGOLF",
      metadata:{clubId:51,courseIds:[layout.uuid],requireCourseIdentity:true,bookingBaseUrl:profileUrl}}});
    for(const patch of [{widgetSourceUrl:undefined},{widgetSourceUrl:url+"#other"},{clubId:52},
        {profileUrl:profileUrl.replace("elmwood","benson")},{profileUrl:url},{courses:[layout,layout]},
        {courses:[{...layout,layoutHoles:9}]},{courses:[{...layout,name:"Practice"}]}]) {
      inspectClub.mockResolvedValueOnce({...publicClub,...patch});
      expect(await read()).toBeNull();
    }
    inspectClub.mockClear();
    event.evidenceUrl=profileUrl;
    expect(await read()).toBeNull();
    expect(inspectClub).not.toHaveBeenCalled();
  });

it("hands a signed Omaha profile to only its own scheduled review and rechecks the public club",async()=>{
  const course={...scheduled,id:"c"+"a".repeat(24),name:"Elmwood 18 Hole Golf Course",
    address:"6232 Pacific St, Omaha, NE 68106, USA"};
  const url="https://www.chronogolf.com/club/elmwood-park-golf-course";
  const name="Elmwood Park Golf Course";
  const record={...job,result:{...source,bookingLinks:[{name,url}]}};
  const {store,event,reserved}=scheduledReview(course,url,new Date(+now+2000));
  const readAt=new Date(+now+5000);
  const roster=[{...course,sourceWebsite:course.website}];
  const venue={...course,supportIncident:{cycle:course.cycle}};
  expect(await cityReviewLeads({...db(record),course:{findMany:async()=>[venue]}} as unknown as Store,roster,readAt))
    .toMatchObject([{id:course.id,cycle:3,url}]);
  const layout={name,layoutHoles:18,uuid:"7657db51-4e0c-4bc7-8e98-bd0a705370af"};
  const profile={profileUrl:url,timeZone:course.timeZone,clubId:51,courses:[layout]};
  const exclusive=vi.fn();
  const check=(saved:unknown=record,at=readAt)=>readCandidateCalendar(
    {...store,...db(saved)} as unknown as Store,course,at,undefined,undefined,exclusive);
  inspectClub.mockResolvedValue(profile);
  expect(await check()).toMatchObject({city:{url,jobId:job.id},sheet:{family:"CHRONOGOLF",
    metadata:{clubId:51,courseIds:[layout.uuid],requireCourseIdentity:true,bookingBaseUrl:url}}});
  expect(inspectClub).toHaveBeenCalledWith({officialUrl:job.bookingUrl,bookingUrl:url,
    venueAddress:course.address,venueName:name.toLowerCase(),timeZone:course.timeZone},{deadlineAt:expect.any(Date)});
  expect(await matchesScheduledCalendar(store as unknown as Store,course,url,event.occurredAt)).toBe(true);
  for(const patch of [{profileUrl:url+"-nebraska"},{timeZone:"America/Denver"},{courses:[]},
    {courses:[layout,layout]},{courses:[{...layout,layoutHoles:9}]},{courses:[{...layout,name:"Practice course"}]}]) {
    inspectClub.mockResolvedValueOnce({...profile,...patch});
    expect(await check()).toBeNull();
  }
  for(const reason of ["ADAPTER_IDENTITY_MISMATCH","ACCESS_REQUIRED","ADAPTER_PROFILE_SCHEMA_CHANGED"]) {
    inspectClub.mockRejectedValueOnce(Error(reason));
    expect(await check()).toBeNull();
  }
  expect(exclusive).toHaveBeenCalledTimes(10);
  inspectClub.mockClear();
  expect(await check({...record,result:{...record.result,paused:true}})).toBeNull();
  expect(await check(record,new Date(+now+3600000))).toBeNull();
  reserved.mockResolvedValueOnce({id:"owned"});
  expect(await check()).toBeNull();
  event.evidenceUrl=calendar;
  expect(await check()).toBeNull();
  expect(await matchesScheduledCalendar(store as unknown as Store,course,url,event.occurredAt)).toBe(false);
  expect(inspectClub).not.toHaveBeenCalled();
});

it("requires an actual dated opening to admit a city club, independently from subsequent monitoring proof",()=>{
  const slot={courseId:"elmwood",startsAt:"2026-12-24T14:00:00",availableSpots:2};
  const accepts=(slots:typeof slot[],targetDateStatus="OPEN")=>
    datedCalendarConfirmed("CHRONOGOLF",slot.courseId,now,{slots,targetDateStatus});
  expect(accepts([slot])).toBe(true);
  expect(accepts([])).toBe(false);
  expect(accepts([slot],"CLOSED")).toBe(false);
  for(const change of [{availableSpots:1},{courseId:"benson"},{startsAt:"2026-12-25T14:00:00"}])
    expect(accepts([{...slot,...change}])).toBe(false);
  expect(datedCalendarConfirmed("TEEITUP",slot.courseId,now,{slots:[],targetDateStatus:"OPEN"})).toBe(true);
});

const sharedTarget="https://county-network.book.teeitup.com/?course=41";
it("binds a new public CPS calendar only within its exact active scheduled review",async()=>{
  const cpsUrl="https://town.cps.golf/onlineresweb/search-teetime?TeeOffTimeMin=0&TeeOffTimeMax=23";
  const {store,event,reserved}=scheduledReview(scheduled,cpsUrl);
  const audit={...event.audit,priorCycle:scheduled.cycle-1,sourceEvidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[cpsUrl]])};
  const check=(change:object={},url=cpsUrl,at=now)=>matchesScheduledCalendar(
    {...store,courseMonitoringEvent:{findUnique:async()=>({...event,fromState:"ENGINEERING_VERIFICATION_NEEDED",
      evidenceUrl:url,audit,...change})}} as unknown as Store,scheduled,cpsUrl,now,{login:null,cpsUrl,at});
  expect(await check()).toBe(true);
  reserved.mockResolvedValueOnce({id:"new-owner"});
  expect(await check()).toBe(false);
  for(const patch of [{fromState:"MONITORING"},{audit:{...audit,priorCycle:3}},
    {audit:{...audit,sourceEvidenceKey:undefined}},{audit:{...audit,priorReason:"OTHER_TECHNICAL_LIMITATION"}}])
    expect(await check(patch)).toBe(false);
  expect(await check({},cpsUrl.replace("town","another"))).toBe(false);
  expect(await check({},cpsUrl,new Date(+now-1))).toBe(false);
});
const sharedCourse={...scheduled,...venue,website:"https://green.example/",address:"1 Main St, Dallas, TX 75001, USA"};
const sharedPage=(course:{name:string;address:string|null},url=sharedTarget)=>
  `<title>${course.name} | Public golf</title><h1>${course.name}</h1><p>Public golf course. Visitors welcome.</p>`+
  `<address>${course.address}</address><a href="${url}">Book Tee Times</a>`;

it.each(["home","HTTP home","child","Latah Creek","Liberty Lake"])("verifies a shared tenant only through the current exact public facility (%s)",async mode=>{
  const county=mode==="Latah Creek" || mode==="Liberty Lake";
  const course=county?{...sharedCourse,name:mode+" Golf Course",timeZone:"America/Los_Angeles",
    address:mode==="Latah Creek"?"2210 E Hangman Valley Rd, Spokane, WA 99223, USA":"24403 E Sprague Ave, Liberty Lake, WA 99019, USA",
    website:mode==="Latah Creek"?"https://www.spokanecounty.org/1141/Hangman-Valley":"http://www.spokanecounty.org/1210/Liberty-Lake"}:
    mode==="HTTP home"?{...sharedCourse,website:"http://green.example/"}:sharedCourse;
  const root=new URL(outdoorReadTarget(course).website!);root.protocol="https:";
  const official=root.href,child=official+"tee-times/";
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:mode==="child"&&finalUrl===official?
    `<h1>${course.name}</h1><a href="${child}">Tee Times</a>`:sharedPage(course)}));
  const {store,event,reserved}=scheduledReview(course,sharedTarget);
  const facility={id:41,name:course.name,address:course.address,timeZone:course.timeZone};
  const provider=vi.fn(async()=>Response.json([facility,{...facility,id:42,name:"Other Golf Course",address:"2 Other St, Dallas, TX 75001, USA"}]));
  expect(await findPublicCalendar(outdoorReadTarget(course),read)).toBeNull();
  read.mockClear();
  expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  read.mockClear();
  const check=()=>readCandidateCalendar(store as unknown as Store,course,now,read,provider);
  expect(await check()).toMatchObject({sheet:{metadata:{bookingBaseUrl:sharedTarget,aliases:["county-network"],facilityIds:[41]}}});
  expect(read.mock.calls.map(([url])=>url)).toEqual(mode==="child"?[official,child]:[official]);
  expect(provider).toHaveBeenCalledExactlyOnceWith("https://phx-api-be-east-1b.kenna.io/alias/county-network/facilities",expect.objectContaining({redirect:"error"}));
  event.evidenceUrl=sharedTarget+"2";
  expect(await check()).toBeNull();
  expect(provider).toHaveBeenCalledTimes(1);
  read.mockClear();reserved.mockResolvedValueOnce({id:"new-owner"});
  expect(await check()).toBeNull();expect(read).not.toHaveBeenCalled();
});

it("rejects shared-tenant identity, visibility, access and destination problems before reading the directory",async()=>{
  const html=sharedPage(sharedCourse),link=`<a href="${sharedTarget}">Book Tee Times</a>`;
  const invalid=[
    html.replace("Public golf course. Visitors welcome.","Golf lessons available."),
    html.replace("Public golf course. Visitors welcome.",'<span hidden>Public golf course. Visitors welcome.</span>'),
    html+" Private golf club",html+"Online reservations temporarily suspended",html+"Closed for the season",
    html+"Verify you are human",html+"Access denied",html+"Waiting room",
    html.replace("<h1>Green Valley Golf Club</h1>","<h1>Other Golf Course</h1>"),
    html.replace("<title>Green Valley Golf Club | Public golf</title>","<title>Other Golf Course</title>"),
    html.replace("1 Main St","2 Main St"),html.replace("Dallas","Austin"),html.replace("TX 75001","WA 75001"),
    html.replace("75001","75002"),html.replace(`<address>${sharedCourse.address}</address>`,""),
    html+`<a href="${sharedTarget}2">Book Tee Times</a>`,html+'<a href="/other">Golf Reservations</a>',
    html+`<iframe src="${sharedTarget}"></iframe>`,html+'<iframe src="https://assets.example/calendar"></iframe>',
    html.replace(link,link.replace("<a ",'<a hidden ')),html.replace(link,link.replace("<a ",'<a aria-disabled="true" ')),
    html.replace(link,'<div inert>'+link+'</div>'),html.replace(link,'<div class="hidden">'+link+'</div>'),
    html.replace(link,link.replace("Book Tee Times","Members Only Tee Times")),
  ];
  const {store}=scheduledReview(sharedCourse,sharedTarget),provider=vi.fn(async()=>{throw Error("No directory read permitted");});
  for(const source of invalid) {
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:source}));
    expect(await readCandidateCalendar(store as unknown as Store,sharedCourse,now,read,provider)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  }
  for(const finalUrl of [sharedCourse.website+"other/","https://other.example/",sharedCourse.website+"?redirect=1"]) {
    expect(await readCandidateCalendar(store as unknown as Store,sharedCourse,now,async()=>({finalUrl,html}),provider)).toBeNull();
  }
  expect(provider).not.toHaveBeenCalled();
});

it("requires the exact unique shared-tenant facility name, physical address, selected ID and timezone",async()=>{
  const {store}=scheduledReview(sharedCourse,sharedTarget);
  const facility={id:41,name:sharedCourse.name,address:sharedCourse.address,timeZone:sharedCourse.timeZone};
  const read=async(finalUrl:string)=>({finalUrl,html:sharedPage(sharedCourse)});
  const invalid=[[],[{...facility,id:42}],[facility,{...facility,id:42}],[facility,facility],
    [{...facility,name:"Other Golf Course"}],[{...facility,name:"Green Valley Par 3 Golf Club"}],
    [{...facility,address:facility.address.replace("1 Main","2 Main")}],
    [{...facility,address:facility.address.replace("Dallas","Austin")}],
    [{...facility,address:facility.address.replace("TX 75001","WA 75001")}],
    [{...facility,address:facility.address.replace("75001","75002")}],
    [{...facility,timeZone:"America/New_York"}]];
  for(const rows of invalid) {
    const provider=vi.fn(async()=>Response.json(rows));
    expect(await readCandidateCalendar(store as unknown as Store,sharedCourse,now,read,provider)).toBeNull();
    expect(provider).toHaveBeenCalledOnce();
  }
  expect(await readCandidateCalendar(store as unknown as Store,sharedCourse,now,read,async()=>{throw Error("Unavailable");})).toBeNull();
  expect(await readCandidateCalendar(store as unknown as Store,sharedCourse,now,read,async()=>new Response("not JSON"))).toBeNull();
});

it("replaces a claimed but expired Omaha request only once in the same hour",async({onTestFinished})=>{
  vi.useFakeTimers({toFake:["Date"]});
  onTestFinished(()=>{vi.useRealTimers();});
  const at=new Date("2027-01-01T18:30:00Z");
  vi.setSystemTime(at);
  const {store}=scheduledReview(scheduled,calendar);
  const old=directoryJob(new Date(+at-1200000));
  const expired={...old,status:"EXPIRED",result:null,readerVersion:null,completedAt:old.jobExpiresAt,
    leaseExpiresAt:null,leaseToken:null};
  const next=old.verificationKey+":retry";
  const enqueue=vi.fn(async({create}:{create:{verificationKey:string}})=>({id:"signed",...create}));
  const recent=vi.fn().mockResolvedValue(expired);
  const newResult={...directoryJob(at),verificationKey:next};
  const client={...store,$queryRaw:async()=>[{now:at}],localReaderJob:{
    findFirst:recent,upsert:enqueue,findUnique:async()=>newResult}} as unknown as Store;
  const run=()=>inspectDirectories(client,[scheduled]);
  await run();
  expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({where:{verificationKey:next},
    update:{},create:expect.objectContaining({verificationKey:next,courseId:scheduled.id,createdAt:at})}));
  expect((await run()).get(scheduled.id)).toBe("CHECK_NEW_BOOKING_LINK");
  expect(enqueue.mock.calls.map(([c])=>c.create.verificationKey)).toEqual([next,next]);
  for(const change of [{verificationKey:next},{status:"LEASED"},{status:"PENDING"},{result:old.result},
    {leaseExpiresAt:new Date(+at+40000)},{claimedAt:null},{status:"COMPLETED"},{completedAt:null}]){
    recent.mockResolvedValueOnce({...expired,...change});
    await run();
  }
  expect(enqueue).toHaveBeenCalledTimes(2);
  recent.mockResolvedValueOnce({...newResult,verificationKey:next+":retry"});
  expect((await run()).get(scheduled.id)).toBe("DIRECTORY_UNAVAILABLE");
});

it("refreshes an expired Omaha directory only for a current unowned review and checks it again on handoff",async()=>{
  const {store,event,find,reserved}=scheduledReview(scheduled,calendar);
  const enqueue=vi.fn(async({create}:{create:object})=>({id:"signed",...create}));
  const client={...store,$queryRaw:async()=>[{now:new Date()}],localReaderJob:{
    findFirst:async()=>null,upsert:enqueue,findUnique:async()=>directoryJob(new Date())}} as unknown as Store;
  expect((await inspectDirectories(client,[scheduled])).get(scheduled.id)).toBe("CHECK_NEW_BOOKING_LINK");
  expect(enqueue).toHaveBeenCalledOnce();
  expect(find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    updatedAt:scheduled.updatedAt,preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    supportIncident:expect.objectContaining({cycle:3,revision:4,activeBatchId:null,activeRealSearchCount:0})})}));
  const row=enqueue.mock.calls[0][0].create as Parameters<typeof assertDirectory>[1];
  expect(row.sourceContext).toMatchObject({cycle:3,review:{incidentId:"incident",revision:4,url:calendar}});
  await expect(assertDirectory(client,row)).resolves.toMatchObject({directory:"omaha"});
  reserved.mockResolvedValueOnce({id:"new-owner"});
  await expect(assertDirectory(client,row)).rejects.toThrow("assignment changed");
  find.mockResolvedValueOnce(null);
  await expect(assertDirectory(client,row)).rejects.toThrow("assignment changed");
  event.evidenceUrl=calendar+"2";
  await expect(assertDirectory(client,row)).rejects.toThrow("assignment changed");
  event.occurredAt=new Date(+now-1);
  await inspectDirectories(client,[scheduled]);
  expect(enqueue).toHaveBeenCalledOnce();
});

it("will not fall back to a stale Omaha hint, a paused receipt or a different calendar",async()=>{
  const {store}=scheduledReview(scheduled,calendar);
  const read=vi.fn(async()=>{throw Error("No substitute official source");});
  const request=vi.fn(async()=>Response.json([{id:41,name:city.name,address:city.address,timeZone:city.timeZone}]));
  const check=(record:unknown,at:Date)=>readCandidateCalendar({...store,...db(record)} as unknown as Store,scheduled,at,read,request);
  expect(await check(job,new Date(+now+59*60000))).toMatchObject({city:{jobId:job.id,url:calendar}});
  const later=new Date(+now+61*60000);
  expect(await check(job,later)).toBeNull();
  const fresh=directoryJob(later);
  expect(await check({...fresh,result:{...fresh.result,paused:true}},later)).toBeNull();
  expect(await check({...fresh,result:{...fresh.result,bookingLinks:[{...entry,url:calendar+"2"}]}},later)).toBeNull();
  expect(await check(fresh,later)).toMatchObject({city:{url:calendar,observedAt:later}});
  expect(read).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(2);
});

it("carries a signed Spring Lake GC label through scheduled review only for its unique provider identity",async()=>{
  const course={...scheduled,name:"Spring Lake 9 Hole Golf Course",address:"4020 Hoctor Blvd, Omaha, NE 68107, USA",
    website:job.bookingUrl};
  const url="https://omaha.book.teeitup.com/?course=13484";
  const facility={id:13484,name:"Spring Lake GC",address:"4020 Hoctor Blvd, Omaha, NE 68107, US",timeZone:course.timeZone};
  const record={...job,result:{...source,bookingLinks:[{name:facility.name,url}]}};
  const {store,event}=scheduledReview(course,url);
  const read=vi.fn(async()=>{throw Error("Use only the signed directory");});
  const request=vi.fn(async()=>Response.json([facility]));
  const check=()=>readCandidateCalendar({...store,...db(record)} as unknown as Store,course,now,read,request);
  expect(await check()).toMatchObject({sheet:{metadata:{facilityIds:[13484]}},city:{jobId:job.id,url}});
  for(const patch of [{id:13485},{name:"Spring Lake 18 Hole GC"},{address:city.address},{timeZone:"America/Denver"}]){
    request.mockResolvedValueOnce(Response.json([{...facility,...patch}]));
    expect(await check()).toBeNull();
  }
  request.mockResolvedValueOnce(Response.json([facility,{...facility,id:13485}]));
  expect(await check()).toBeNull();
  request.mockClear();
  event.evidenceUrl=url+"1";
  expect(await check()).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("rediscovers a direct calendar after promotion and checks the provider against the exact current review",async()=>{
  const direct={...scheduled,name:"Green Valley Golf Club",website:"https://green.example/",
    address:"1 Main St, Dallas, TX 75001, USA"};
  const target="https://green-valley.book.teeitup.com/?course=41";
  const {store,event,reserved}=scheduledReview(direct,target);
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Green Valley Golf Club</h1><a href="'+target+'">Book Tee Times</a>'}));
  const facility={id:41,name:direct.name,address:direct.address,timeZone:direct.timeZone};
  const request=vi.fn(async()=>Response.json([facility]));
  const check=(course:Parameters<typeof readCandidateCalendar>[1]=direct)=>
    readCandidateCalendar(store as unknown as Store,course,now,read,request);
  expect(await check({...direct,incidentStatus:"NEEDS_HUMAN"})).toMatchObject({sheet:{metadata:{bookingBaseUrl:target}}});
  expect(await check()).toMatchObject({sheet:{metadata:{bookingBaseUrl:target}},city:null});
  request.mockResolvedValueOnce(Response.json([{...facility,id:42}]));
  expect(await check()).toBeNull();
  event.evidenceUrl=target+"2";
  expect(await check()).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
  read.mockClear();
  reserved.mockResolvedValueOnce({id:"owned"});
  expect(await check()).toBeNull();
  event.occurredAt=new Date(+now-1);
  expect(await check()).toBeNull();
  expect(read).not.toHaveBeenCalled();
});
it("uses the current official county page after a scheduled review without replacing the stored website",async()=>{
  const county={...scheduled,name:"Liberty Lake Golf Course",website:"http://www.spokanecounty.org/1210/Liberty-Lake",
    address:"24403 E Sprague Ave, Liberty Lake, WA 99019, USA",timeZone:"America/Los_Angeles"};
  const url="https://liberty-lake.book.teeitup.com/?course=41";
  const {store}=scheduledReview(county,url);
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Liberty Lake Golf Course</h1><a href="'+url+'">Tee Times</a>'}));
  const facility={id:41,name:county.name,address:county.address,timeZone:county.timeZone};
  const result=await readCandidateCalendar(store as unknown as Store,county,now,read,async()=>Response.json([facility]));
  expect(result?.sheet.metadata.bookingBaseUrl).toBe(url);
  const official="https://www.spokanecounty.gov/1210/Liberty-Lake";
  expect(read).toHaveBeenCalledWith(official,official);
  expect(county.website).toContain("spokanecounty.org");
});
it("requires a fresh, uniquely named signed entry on an unpaused directory",async()=>{
  expect(await currentCityEntry(db(job),city,now)).toEqual({jobId:job.id,url:calendar,observedAt:now});
  for(const delta of [{deviceId:null},{status:"LEASED"},{claimedAt:new Date(+now-1)},{completedAt:null},
    {status:"EXPIRED"},{teeSearchId:"customer"},{verificationKey:"stale"},{purpose:"COURSE_VERIFICATION"},
    {courseKey:"directory:albuquerque"},{readerVersion:"other"},{requiredParserVersion:2},{players:2},
    {requiredCapabilityKey:"UNKNOWN"},{bookingUrl:calendar},{jobExpiresAt:now,resultExpiresAt:now},
    {resultExpiresAt:new Date(+job.jobExpiresAt+1)},{createdAt:new Date(+now+1)},
    {completedAt:new Date(+now+1)},{result:{...source,observedAt:new Date(+now-1).toISOString()}},
    {result:{...source,paused:true}},{result:{...source,jobId:"another"}},
    {result:{...source,bookingLinks:[entry,{...entry,name:"Benson"}]}},
    {result:{...source,bookingLinks:[entry,{...entry,url:calendar+"2"}]}}])
    expect(await currentCityEntry(db({...job,...delta}),city,now)).toBeNull();
  expect(await currentCityEntry(db(job),city,new Date(+now+3600000))).toBeNull();
  expect(await currentCityEntry(db(job),{...city,updatedAt:now},now)).toBeNull();
  expect(await currentCityEntry(db(job),{...city,detectedBookingUrl:calendar},now)).toBeNull();
});
it("rejects a replaced city link on the second read even if an older result remains usable",async()=>{
  const latest=vi.fn().mockResolvedValueOnce(job).mockResolvedValueOnce({...job,status:"PENDING",deviceId:null});
  const client={localReaderJob:{findFirst:latest}} as unknown as Store;
  expect(await currentCityEntry(client,city,now)).toMatchObject({jobId:job.id,url:calendar});
  expect(await currentCityEntry(client,city,new Date(+now+3000))).toBeNull();
  for(const [{where,orderBy}] of latest.mock.calls) {
    expect(where).not.toHaveProperty("status");
    expect(where).not.toHaveProperty("deviceId");
    expect(orderBy).toEqual([{createdAt:"desc"},{id:"desc"}]);
  }
});
it.each([
  ["Spring Lake 9 Hole Golf Course","Spring Lake Golf Course","4020 Hoctor Blvd, Omaha, NE 68107, USA"],
  ["Elmwood 18 Hole Golf Course","Elmwood Park Golf Course","6232 Pacific St, Omaha, NE 68106, USA"],
  ["Benson Championship Golf Course","Benson Golf Course","5333 N 72nd St, Omaha, NE 68134, USA"],
])("uses a shorter signed label to investigate %s but still verifies the full provider identity",async(name,label,address)=>{
  const course={...city,name,address};
  const target={...entry,name:label};
  const read=(bookingLinks:typeof entry[],paused=false)=>currentCityEntry(
    db({...job,result:{...source,bookingLinks,paused}}),course,now);
  const found=await read([target]);
  expect(found).toMatchObject({url:calendar,jobId:job.id});
  expect(await read([target],true)).toBeNull();
  expect(await read([target,{...target,name:"Another course"}])).toBeNull();
  expect(await read([target,{name,url:calendar+"2"}])).toBeNull();
  for(const url of ["https://omaha.cps.golf/",calendar.split("?")[0]])
    expect(await read([{name:label,url}])).toBeNull();
  const facility={id:41,name,address,timeZone:course.timeZone};
  const check=(patch:Partial<typeof facility>)=>cityPublicCalendar(course,found!.url,async()=>Response.json([{...facility,...patch}]));
  expect((await check({}))?.metadata).toMatchObject({facilityIds:[41]});
  for(const patch of [{id:42},{address:address.replace(/68\d{3}/,"68000")},{name:"Other Course"},{timeZone:"America/Denver"}])
    expect(await check(patch)).toBeNull();
});
it("rejects conflicting layouts and unrelated park or championship labels",async()=>{
  for(const [name,label] of [["Spring Lake 9 Hole Golf Course","Spring Lake 18 Hole Golf Course"],
    ["Benson Championship Golf Course","Benson Park Golf Course"],["Knolls Golf Course","Knolls Championship"]]) {
    const record={...job,result:{...source,bookingLinks:[{...entry,name:label}]}};
    expect(await currentCityEntry(db(record),{...city,name},now)).toBeNull();
  }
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
it("keeps the same Omaha facility and provider course through a signed link, an extra ZIP digit and dated reads",async({onTestFinished})=>{
  const course={...scheduled,id:"c"+"a".repeat(24)};
  const url="https://city-of-omaha.book.teeitup.com/?course=41";
  const record={...job,result:{...source,bookingLinks:[{name:"Knolls",url}]}};
  const identity={...course,supportIncident:{cycle:course.cycle}};
  const roster=[{...course,sourceWebsite:course.website}];
  const leads=await cityReviewLeads({...db(record),course:{findMany:async()=>[identity]}} as unknown as Store,roster,now);
  expect(leads).toMatchObject([{id:course.id,cycle:course.cycle,url}]);
  const {store,event}=scheduledReview(course,url);
  const contact={phone:"(402) 555-0101",latitude:41.3,longitude:-96.1};
  const findFirst=vi.fn(async(args:{select:{phone?:boolean}})=>args.select.phone ? contact : store.course.findFirst());
  const client={...store,...db(record),course:{findFirst}} as unknown as Store;
  const provider={id:41,courseId:"a".repeat(24),name:course.name,timeZone:course.timeZone,isSimulator:false,
    address:"11630 Sahler St. , Omaha, NE 681634, US",phone:"+14025550101",location:[-96.1002,41.301],
    locality:"Omaha",region:"NE",country:"US"};
  const day=new Date("2027-01-02T00:00:00Z");
  const inventory={courseId:provider.courseId,teetimes:[{courseId:provider.courseId,teetime:"2027-01-02T16:00:00Z",
    rates:[{allowedPlayers:[1,2,3,4],holes:18}]}]};
  const request=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
    expect(init).toMatchObject({redirect:"error",credentials:"omit",cache:"no-store"});
    const target=new URL(String(input));
    expect(target.origin).toBe("https://phx-api-be-east-1b.kenna.io");
    if(target.pathname==="/alias/city-of-omaha/facilities")return Response.json([provider]);
    expect(target.pathname).toBe("/v2/tee-times");
    expect(target.searchParams.get("facilityIds")).toBe("41");
    expect(target.searchParams.get("date")).toBe("2027-01-02");
    return Response.json([inventory]);
  });
  vi.stubGlobal("fetch",request);
  onTestFinished(()=>vi.unstubAllGlobals());
  const read=vi.fn(async()=>{throw Error("No fallback to a different website");});
  const check=()=>readCandidateCalendar(client,course,now,read,request);
  const found=await check();
  expect(found).toMatchObject({city:{jobId:record.id,url},sheet:{family:"TEEITUP",metadata:{
    bookingBaseUrl:url,facilityIds:[41],publicDirectory:{alias:"city-of-omaha",courseId:provider.courseId}}}});
  expect(client.course.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    id:course.id,updatedAt:course.updatedAt,timeZone:course.timeZone})}));
  const sheet=found!.sheet;
  const dated=()=>fetchCourseTeeSheet({...course,detectedBookingUrl:url,detectedPlatform:sheet.platform,
    providerFamilyKey:sheet.family,bookingWindowEvidenceUrl:null,bookingMetadata:sheet.metadata},day,2,false);
  for(let i=0;i<2;i++)expect(await dated()).toMatchObject({targetDateStatus:"OPEN",slots:[{courseId:course.id}]});
  expect(request).toHaveBeenCalledTimes(5);
  request.mockResolvedValueOnce(Response.json([{...provider,courseId:"b".repeat(24)}]));
  await expect(dated()).rejects.toThrow("no longer matches");
  for(const patch of [{id:42},{name:"Knolls GC"},{phone:"402-555-0100"},{location:[-96.1,41.304]},
    {isSimulator:true},{address:provider.address.replace("681634","68163")}]) {
    request.mockResolvedValueOnce(Response.json([{...provider,...patch}]));
    expect(await check()).toBeNull();
  }
  request.mockResolvedValueOnce(Response.json([provider,{...provider,id:42,name:"Sibling",courseId:"b".repeat(24)}]));
  expect(await check()).toBeNull();
  const other=vi.fn(async()=>Response.json([provider]));
  for(const link of [calendar,url.replace(".com/",".golf/")]) {
    const receipt={...record,result:{...record.result,bookingLinks:[{name:"Knolls",url:link}]}};
    expect(await readCandidateCalendar({...client,...db(receipt)} as Store,
      {...course,incidentStatus:"NEEDS_HUMAN"},now,read,other)).toBeNull();
  }
  expect(other).toHaveBeenCalledTimes(2);
  request.mockClear();
  findFirst.mockResolvedValueOnce(null);
  const exclusive=vi.fn();
  expect(await readCandidateCalendar(client,{...course,incidentStatus:"NEEDS_HUMAN"},now,read,request,exclusive)).toBeNull();
  expect(exclusive).toHaveBeenCalledOnce();
  event.evidenceUrl=url+"2";
  expect(await check()).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
it("allows a scheduled handoff only for the same active review and link",async()=>{
  const candidate={...scheduled,id:"c"};
  const {store,reserved,find}=scheduledReview(candidate,calendar);
  const event={courseId:"c",incidentId:"incident",eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",
    evidenceUrl:calendar,toState:"AUTO_INVESTIGATING",occurredAt:now,
    audit:{action:"outdoor_scheduled_review_v1",cycle:3,priorReason:"AUTOMATION_STALLED"}};
  const check=(patch:object)=>matchesScheduledCalendar(
    {...store,courseMonitoringEvent:{findUnique:async()=>({...event,...patch})}} as unknown as Store,candidate,calendar,now);
  expect(await check({})).toBe(true);
  expect(find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    providerFamilyKey:"SOURCE_MISSING",detectedBookingUrl:null,bookingMethod:"UNKNOWN",automationEligibility:"UNKNOWN",
    supportIncident:expect.objectContaining({failureClass:{in:["MISSING_SOURCE","MISSING_METADATA"]},
      humanReviewReason:null,revision:candidate.revision,activeBatchId:null,activeRealSearchCount:0})})}));
  reserved.mockResolvedValueOnce({id:"new-owner"});
  expect(await check({})).toBe(false);
  find.mockResolvedValueOnce(null);
  expect(await check({})).toBe(false);
  expect(await matchesScheduledCalendar(store as unknown as Store,{...candidate,updatedAt:undefined},calendar,now)).toBe(false);
  expect(await matchesScheduledCalendar(store as unknown as Store,candidate,calendar,new Date(+now+1))).toBe(false);
  for(const patch of [{audit:{...event.audit,cycle:2}},{audit:null},{evidenceUrl:calendar+"2"},{courseId:"other"},
    {incidentId:"other"},{occurredAt:new Date(+now-1)},{source:"OPERATOR"}]) expect(await check(patch)).toBe(false);
});
it.each(["Book Tee Times","Find Tee Times","Available Tee Times"])("checks a visible %s link even when the call notice remains",async label=>{
  const course={...scheduled,...venue,id:"c"+"b".repeat(24),address:"1 Main St, Dallas, TX 75001, USA"};
  const target="https://green-valley.book.teeitup.com/?course=41";
  const page=venue.website+"Tee%20Times.html";
  const menu='<h1>Green Valley Golf Club</h1><a href="/Tee Times.html">Tee Times</a>';
  const phone=menu+"Please call the golf shop to reserve a tee time.";
  const book='<a href="'+target+'">'+label+'</a>';
  const observe=vi.fn();
  const lookup=vi.fn(async()=>false);
  let html=phone;
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===venue.website?menu:html}));
  expect(await checkOutdoorSource(course,lookup,{read,observe})).toBe("PHONE");
  expect(observe).toHaveBeenCalledExactlyOnceWith({kind:"official",url:page,reason:"PHONE"});
  observe.mockClear();
  html+=book;
  expect(await checkOutdoorSource(course,lookup,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  const report=await followOutdoorSourceHints(course.website,course.name,{observedUrls:[],
    linkCandidates:[{label:"Tee Times",url:page}]},read);
  expect(report).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[target]});
  const {store}=scheduledReview(course,target);
  const request=vi.fn(async()=>Response.json([{id:41,name:course.name,address:course.address,timeZone:course.timeZone}]));
  expect(await readCandidateCalendar(store as unknown as Store,course,now,read,request))
    .toMatchObject({sheet:{metadata:{bookingBaseUrl:target}}});
  expect(await readCandidateCalendar(store as unknown as Store,course,now,read,async()=>Response.json([
    {id:42,name:course.name,address:course.address,timeZone:course.timeZone}]))).toBeNull();
  expect(await readCandidateCalendar(store as unknown as Store,course,now,read,async()=>Response.json([
    {id:41,name:course.name,address:"2 Main St, Dallas, TX 75001, USA",timeZone:course.timeZone}]))).toBeNull();
  html+='<a href="https://other.example/times">Book Tee Times</a>';
  expect(await checkOutdoorSource(course,lookup,{read,observe})).toBe("NEEDS_RENDERED_REVIEW");
  expect(await findPublicCalendar(course,read)).toBeNull();
  html=phone.replace("Green Valley","Other Course")+book;
  expect(await checkOutdoorSource(course,lookup,{read,observe})).toBe("NO_CORROBORATED_VENUE");
  expect(await findPublicCalendar(course,read)).toBeNull();
  const changed=async(url:string)=>({finalUrl:url===page?venue.website+"other":url,html:url===page?phone+book:menu});
  expect(await checkOutdoorSource(course,lookup,{read:changed,observe})).toBe("SOURCE_UNAVAILABLE");
  expect(await findPublicCalendar(course,changed)).toBeNull();
  expect(observe).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(read.mock.calls.every(([url])=>[page,venue.website].includes(url))).toBe(true);
});

it("does not follow hidden, inactive, paused or conflicting calendars from phone instructions",async()=>{
  const course={...scheduled,...venue,id:"c"+"b".repeat(24),address:"1 Main St, Dallas, TX 75001, USA"};
  const target="https://green-valley.book.teeitup.com/?course=41";
  const page=venue.website+"Tee%20Times.html";
  const menu='<h1>Green Valley Golf Club</h1><a href="/Tee Times.html">Tee Times</a>';
  const phone=menu+"Please call the golf shop to reserve a tee time.";
  const book='<a href="'+target+'">Find Tee Times</a>';
  const {store}=scheduledReview(course,target);
  const provider=vi.fn(async()=>{throw Error("Unexpected provider read");});
  for(const html of [
    ...["hidden","inert","disabled",'class="disabled"','class="is-hidden"','class="d-none"',
      'style="display:none"','style="pointer-events:none"','aria-disabled="true"','aria-hidden="true"']
      .map(attr=>phone+"<div "+attr+">"+book+"</div>"),
    phone+"<details>"+book+"</details>",phone+book.replace("<a ",'<a aria-label="Members Only" '),
    phone+book.replace("<a ",'<a title="Book a Simulator" '),phone+book.replace("<a ",'<a download '),
    phone+book.replace("Find","Members Only"),phone+book.replace("Find","<span hidden>Members only</span>Find"),
    phone.replace("<h1>","<h1 hidden>")+book,
    phone.replace("Green Valley","Sibling")+book,phone+"Online reservations are paused."+book,
    phone+book+'<div hidden>'+book.replace("course=41","course=42")+'</div>',
    phone+book+'<a href="https://other.example/times">Tee Times</a>',
  ]) {
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===venue.website?menu:html}));
    const result=await checkOutdoorSource(course,async()=>false,{read});
    expect(result,html).not.toBe("CHECK_NEW_BOOKING_LINK");
    const report=await followOutdoorSourceHints(course.website,course.name,{observedUrls:[],
      linkCandidates:[{label:"Tee Times",url:page}]},read);
    expect(report.urls,html).toEqual([]);
    expect(await readCandidateCalendar(store as unknown as Store,course,now,read,provider),html).toBeNull();
    expect(read.mock.calls.every(([url])=>[page,venue.website].includes(url))).toBe(true);
  }
  expect(provider).not.toHaveBeenCalled();
});

it.each(["com","golf"])("carries a rates-page opening on .%s through the report, review and fresh facility check",async suffix=>{
  const course={...scheduled,...venue,id:"c"+"a".repeat(24),address:"1 Main St, Dallas, TX 75001, USA"};
  const target="https://green-valley.book.teeitup."+suffix+"/?course=41";
  const rates=venue.website+"daily-rates-and-tee-times/";
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Green Valley Golf Club</h1>'+
    (finalUrl===venue.website?'<a href="'+rates+'">Daily Rates &amp; Online Tee Times</a>':
      '<a href="https://www.driverpos.io/fixture/sign-in">Book Tee Times</a><a href="'+target+'">Check openings</a>')}));
  const report=await followOutdoorSourceHints(course.website,course.name,{observedUrls:[],
    linkCandidates:[{label:"Daily Rates & Online Tee Times",url:rates}]},read);
  expect(report).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[target]});
  expect(read.mock.calls).toEqual([[rates,venue.website]]);
  const leads=outdoorReviewLeads([{...report,id:course.id,cycle:course.cycle,name:course.name,version:4,
    navigationVersion:2,sourceWebsite:course.website,checked:now.toISOString(),evidenceKey:outdoorEvidenceKey(report)}],+now);
  expect(leads.map(lead=>lead.url)).toEqual([target]);
  const {store}=scheduledReview(course,leads[0].url);
  const request=vi.fn(async()=>Response.json([{id:41,name:course.name,address:course.address,timeZone:course.timeZone}]));
  expect(await readCandidateCalendar(store as unknown as Store,course,now,read,request))
    .toMatchObject({sheet:{metadata:{bookingBaseUrl:target,facilityIds:[41]}}});
  expect(read.mock.calls.map(([url])=>url)).toEqual([rates,course.website,rates]);
  expect(request).toHaveBeenCalledOnce();
  expect(outdoorSourceHints({observedUrls:[target]}).urls).toEqual([target]);
});

it.each(["Daily Rates &amp; Online Tee Times","Tee Times"])(
  "ignores only the current public rates tab (%s) when independently verifying a new facility",async label=>{
    const course={...scheduled,...venue,address:"1 Main St, Dallas, TX 75001, USA"};
    const target="https://green-valley.book.teeitup.com/?course=41";
    const rates=venue.website+"daily-rates-and-tee-times/";
    const tab='<nav><a href="'+rates+'">'+label+'</a></nav>';
    const button='<a href="'+target+'">Check openings</a>';
    const top='<h1>'+course.name+'</h1>'+tab;
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:top+(finalUrl===rates?button:"")}));
    const report=await followOutdoorSourceHints(course.website,course.name,{observedUrls:[],
      linkCandidates:[{label:label.replace("&amp;","&"),url:rates}]},read);
    expect(report).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[target]});
    expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
    const {store}=scheduledReview(course,target);
    const request=vi.fn(async()=>Response.json([{id:41,name:course.name,address:course.address,timeZone:course.timeZone}]));
    expect(await readCandidateCalendar(store as unknown as Store,course,now,read,request))
      .toMatchObject({sheet:{metadata:{bookingBaseUrl:target}}});
    expect(read.mock.calls.map(([url])=>url)).toEqual([rates,course.website,rates,course.website,rates]);
    expect(request).toHaveBeenCalledOnce();
  });

it.each(["homepage","rates page"])("requires visible, active and unambiguous public controls on the %s",async mode=>{
  const course={...scheduled,...venue,address:"1 Main St, Dallas, TX 75001, USA"};
  const target="https://green-valley.book.teeitup.com/?course=41";
  const rates=venue.website+"daily-rates-and-tee-times/";
  const tab='<a href="'+rates+'">Daily Rates and Tee Times</a>';
  const heading="<h1>"+course.name+"</h1>";
  const button='<a href="'+target+'">Check openings</a>';
  const {store}=scheduledReview(course,target);
  const provider=vi.fn(async()=>{throw Error("Unexpected provider read");});
  const invalid=[
    ...["hidden","disabled","inert",'aria-hidden="true"','aria-disabled="true"','class="is-disabled"',
      'style="display: none"','style="pointer-events:none"'].map(attr=>heading+"<div "+attr+">"+button+"</div>"),
    ...["download",'onclick="return false"','onmousedown="return false"','title="Members only"']
      .map(attr=>heading+button.replace("<a ","<a "+attr+" ")),
    heading.replace("<h1>","<h1 hidden>")+button,
    heading+button+'<div hidden>'+button.replace("course=41","course=42")+"</div>",
    heading+button+'<a hidden href="/other">Tee Times</a>',
    heading+button+'<iframe hidden src="'+target+'"></iframe>',
    heading+button.replace("Check openings","<span hidden>Members only</span>Check openings"),
    ...(mode==="homepage"?[heading+tab.replace("<a ","<a hidden "),heading+tab.replace("<a ","<a download ")]:
      [heading+button+tab.replace(rates,rates+"?other=1"),heading+button+tab.replace(rates,venue.website+"tee-times/"),
        heading+button+tab.replace("Daily Rates and Tee Times","Book Tee Times"),
        heading+button+tab.replace("<a ","<a onclick=\"return false\" "),
        heading+button+tab.replace("<a ","<a hidden ")]),
  ];
  for(const html of invalid) {
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:mode==="homepage"?html:finalUrl===course.website?heading+tab:html}));
    expect(await checkOutdoorSource(course,async()=>false,{read}),html).not.toBe("CHECK_NEW_BOOKING_LINK");
    if(mode==="rates page") {
      const report=await followOutdoorSourceHints(course.website,course.name,{observedUrls:[],
        linkCandidates:[{label:"Daily Rates and Tee Times",url:rates}]},read);
      expect(report.urls,html).not.toContain(target);
    }
    expect(await readCandidateCalendar(store as unknown as Store,course,now,read,provider),html).toBeNull();
    expect(read.mock.calls.every(([url])=>url===course.website || (mode==="rates page" && url===rates))).toBe(true);
  }
  expect(provider).not.toHaveBeenCalled();
});

it("never follows arbitrary rates destinations or chooses between competing calendars",async()=>{
  const target="https://green-valley.book.teeitup.com/?course=41";
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:""}));
  for(const url of [venue.website+"offers",venue.website+"account/tee-times/","https://other.example/tee-times/"]) {
    await followOutdoorSourceHints(venue.website,venue.name,{observedUrls:[],linkCandidates:[
      {label:"Daily Rates and Tee Times",url}]},read);
  }
  expect(read).not.toHaveBeenCalled();
  for (const path of ["account/tee-times/","member-login/tee-times/","cart/tee-times/","%61ccount/tee-times/"]) {
    const retry=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>'+venue.name+'</h1><a href="/'+path+'">Daily Rates and Tee Times</a>'}));
    expect(await findPublicCalendar(venue,retry)).toBeNull();
    expect(retry).toHaveBeenCalledTimes(1);
  }
  const competing=[target,target+"2"].map(url=>({url,label:"Check openings"}));
  expect(await followOutdoorSourceHints(venue.website,venue.name,{observedUrls:[],linkCandidates:competing},read))
    .toEqual({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
  expect(await findPublicCalendar(venue,async finalUrl=>({finalUrl,html:"<h1>"+venue.name+"</h1>"+
    competing.map(({url,label})=>'<a href="'+url+'">'+label+'</a>').join("")}))).toBeNull();
  for(const bad of [target+"&course=2",target+"&token=secret",target.replace("https","http"),
    target.replace("41","0"),target.replace("green-","other.green-"),target+"#login"]) {
    expect(outdoorSourceHints({observedUrls:[bad]}).urls).toEqual([]);
  }
  expect(outdoorSourceHints({observedUrls:[target],linkCandidates:[{label:"Members Only",url:target}]}).urls).toEqual([]);
});
it("discovers a calendar after the official homepage drops www without accepting other sites or changed child pages",async()=>{
  const home="https://green-valley.example.org/", rates=home+"daily-rates-and-tee-times/";
  const target="https://green-valley.book.teeitup.com/?course=41";
  const c={...venue,website:home.replace("://","://www.")};
  const site=(landing:string,child:string)=>async(url:string)=>({finalUrl:url===c.website?landing:child,
    html:"<h1>"+venue.name+"</h1>"+(url===c.website ?
      'Golf packages, lodging, 67 courses, course guide. <a href="/daily-rates-and-tee-times/">Daily Rates and Tee Times</a>':
      '<a href="'+target+'">Check openings</a>')});
  const read=site(home,rates);
  expect(await checkOutdoorSource(c,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect((await findPublicCalendar(c,read))?.metadata.bookingBaseUrl).toBe(target);
  for(const landing of [home.replace("https:","http:"),home+"account",home+"?other=1",home.replace("green-valley","other")])
    expect(await findPublicCalendar(c,site(landing,rates))).toBeNull();
  expect(await findPublicCalendar(c,site(home,home+"other/"))).toBeNull();
});
it.each(["overview","embedded","intermediate","home frame"])("independently verifies newly discovered %s links against the exact public facility",async mode=>{
  const course={...scheduled,...venue,address:"1 Main St, Dallas, TX 75001, USA"};
  const target="https://green-valley.book.teeitup.com/?course=41";
  const {store,event}=scheduledReview(course,target);
  const facility={id:41,name:course.name,address:course.address,timeZone:course.timeZone};
  const request=vi.fn(async()=>Response.json([facility]));
  const header='<h1>Green Valley Golf Club</h1>Public play';
  const frame='<iframe src="'+target+'"></iframe>';
  const read=vi.fn(async(finalUrl:string)=>{
    const source=finalUrl===venue.website && mode!=="home frame" ? '<a href="/membership/">Membership</a>' :
      mode==="intermediate" && finalUrl.endsWith("membership/") ? '<a href="/tee-times/">Tee Times</a>' :
      (mode==="embedded" || mode==="home frame")?frame:'<a href="'+target+'">Book a Tee Time</a>';
    return {finalUrl,html:header+source};
  });
  const check=()=>readCandidateCalendar(store as unknown as Store,course,now,read,request);
  expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  read.mockClear();
  expect(await check()).toMatchObject({sheet:{metadata:{bookingBaseUrl:target}},city:null});
  expect(read.mock.calls.map(([url])=>url)).toEqual([venue.website,
    ...(mode!=="home frame"?[venue.website+"membership/"]:[]),...(mode==="intermediate"?[venue.website+"tee-times/"]:[])]);
  request.mockResolvedValueOnce(Response.json([{...facility,id:42}]));
  expect(await check()).toBeNull();
  event.evidenceUrl=target+"2";
  expect(await check()).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});
it("rejects private, conflicted, unbound or ambiguous calendar frames",async()=>{
  const frame='<iframe src="https://green-valley.book.teeitup.com/?course=41"></iframe>';
  for(const extra of ["","Not open to the public","Public play for members only","Private club. Public play",
      "Public play "+frame,'Public play <a href="/other">Tee Times</a>','Public tee times unavailable'])
    expect(await findPublicCalendar(venue,async finalUrl=>({finalUrl,html:"<h1>"+venue.name+"</h1>"+extra+frame}))).toBeNull();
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
it.each(["tel:+15555551212","https://www.driverpos.io/fixture/sign-in"])(
  "keeps a unique public calendar beside %s and still verifies the facility",async old=>{
    const course={...scheduled,...venue,address:"1 Main St, Dallas, TX 75001, USA"};
    const target="https://green-valley.book.teeitup.com/?course=41";
    const {store,event}=scheduledReview(course,target);
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:
      '<h1>Green Valley Golf Club</h1><a href="'+old+'">Tee Times</a><a href="'+target+'">Book a Tee Time</a>'}));
    const facility={id:41,name:course.name,address:course.address,timeZone:course.timeZone};
    const request=vi.fn(async()=>Response.json([facility]));
    const check=()=>readCandidateCalendar(store as unknown as Store,course,now,read,request);
    expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
    expect(await check()).toMatchObject({sheet:{metadata:{bookingBaseUrl:target}},city:null});
    request.mockResolvedValueOnce(Response.json([{...facility,id:42}]));
    expect(await check()).toBeNull();
    event.evidenceUrl=target+"2";
    expect(await check()).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
    expect(read.mock.calls.every(([url])=>url===course.website)).toBe(true);
  });
it.each([true,false])("checks a new rates page without replacing a saved sign-in (login still shown: %s)",async shown=>{
  const login="https://www.driverpos.io/fixture/sign-in";
  const course={...venue,detectedBookingUrl:login};
  const rates=venue.website+"daily-rates-and-tee-times/";
  const target="https://green-valley.book.teeitup.com/?course=41";
  const observe=vi.fn();
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:"<h1>"+course.name+"</h1>"+
    (finalUrl===venue.website?(shown?`<a href="${login}">Book Tee Times</a>`:"")+`<a href="${rates}">Daily Rates and Tee Times</a>`:
      `<a href="${target}">Check openings</a>`)}));
  expect(await checkOutdoorSource(course,async()=>false,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read.mock.calls).toEqual([[course.website,course.website],[rates,course.website]]);
  expect(observe).not.toHaveBeenCalled();
  expect(await findPublicCalendar(course,read)).toBeNull();
  expect(course.detectedBookingUrl).toBe(login);
  expect(read).toHaveBeenCalledTimes(2);
});
it("refuses to renew the saved login from an unnamed replacement or a conflicting rates page",async()=>{
  const login="https://www.driverpos.io/fixture/sign-in";
  const course={...venue,detectedBookingUrl:login};
  const observe=vi.fn();
  for(const named of [false,true]){
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===venue.website?
      (named?"<h1>"+course.name+"</h1>":"<h1>Other</h1>")+'<a href="/tee-times">Tee Times</a>':
      '<a href="https://new.cps.golf/">Tee Times</a><a href="/unknown">Check openings</a>'}));
    expect(await checkOutdoorSource(course,async()=>false,{read,observe}))
      .toBe(named?"NEEDS_RENDERED_REVIEW":"NO_CORROBORATED_VENUE");
    expect(read).toHaveBeenCalledTimes(named?2:1);
  }
  expect(observe).not.toHaveBeenCalled();
});
it("keeps ambiguous tee time links blocked and preserves an existing booking destination",async()=>{
  const target="https://green-valley.book.teeitup.com/?course=41";
  const login="https://www.driverpos.io/fixture/sign-in";
  const read=(...links:string[])=>vi.fn(async(finalUrl:string)=>({finalUrl,html:
    "<h1>Green Valley Golf Club</h1>"+links.map(link=>'<a href="'+link+'">Book Tee Times</a>').join("")}));
  expect(await findPublicCalendar(venue,read(login,"tel:+15555551212"))).toBeNull();
  for(const other of [target+"2",login+"?redirect=calendar","https://other.example/sign-in","/other"])
    expect(await findPublicCalendar(venue,read(login,target,other))).toBeNull();
  const page=read(login,target);
  const competing=async(finalUrl:string)=>({finalUrl,html:(await page(finalUrl)).html+'<a href="/other">Golf Reservations</a>'});
  expect(await findPublicCalendar(venue,competing)).toBeNull();
  expect(await checkOutdoorSource(venue,async()=>false,{read:competing})).toBe("NEEDS_RENDERED_REVIEW");
  page.mockClear();
  expect(await findPublicCalendar({...venue,detectedBookingUrl:login},page)).toBeNull();
  expect(page).not.toHaveBeenCalled();
});
it("requires exact venue and prior source before checking a moved calendar",()=>{
  const snow={name:"Mount Snow Golf Club",address:"95 Country Club Rd, West Dover, VT 05356, USA",
    family:"mountsnow.quick18.com",website:"https://www.mountsnow.com/explore-the-resort/activities-and-events/summer-activities/golf.aspx",
    detectedBookingUrl:"https://mountsnow.quick18.com/teetimes/searchmatrix"};
  expect(reviewedPublicCalendar(snow)?.metadata).toMatchObject({providerCourseId:"1202"});
  for(const key of Object.keys(snow)) expect(reviewedPublicCalendar({...snow,[key]:"changed"})).toBeNull();
});
