import {cityReviewLeads,linkedRound} from "../automation/outdoor-directory-recovery";
import {expect,it,vi} from "vitest";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {directories,directoryResult,directoryFor,directoryLink,omahaDirectoryHint} from "./outdoor-directory";

const city={website:"https://example.org/",address:"1 Main St, Albuquerque, NM 87120, USA"};
const course={...city,name:"Ladera Golf Course"};
const result={jobId:"example",purpose:"OUTDOOR_DIRECTORY",directory:"albuquerque",paused:false,
  readerVersion:"directory-v1",observedAt:new Date().toISOString(),entries:[
    {name:"Ladera",code:"45020",holes:18},{name:"Ladera Back 9",code:"45023",holes:9},
    {name:"Los Altos",code:"45030",holes:18}]};
it("matches one city course and never substitutes a different facility or course variant",()=>{
  const r=directoryResult.parse(result);
  expect(directoryLink(course,r)).toContain("secondarycode=45020&numberofholes=18");
  expect(directoryLink({...city,name:"Los Altos Golf Course"},r)).toContain("secondarycode=45030&numberofholes=18");
  expect(directoryLink({...city,name:"Balloon Fiesta Park"},r)).toBeNull();
  expect(directoryLink({...course,address:"Albuquerque, CA 87120, USA"},r)).toBeNull();
  expect(directoryLink(course,{...r,entries:r.entries.slice(1)})).toBeNull();
  expect(directoryLink(course,{...r,entries:[...r.entries,r.entries[0]]})).toBeNull();
  expect(directoryFor({website:"https://parks.cityofomaha.org/golf",address:"1 Main, Omaha, NE 68101, USA"})).toBe("omaha");
  expect(directoryResult.safeParse({...result,entries:[{...result.entries[0],href:"session"}]}).success).toBe(false);
});
it("follows a same-site directory, strips transient parameters and refuses ambiguous rounds",async()=>{
  const venue={...course,id:"test",cycle:1,detectedBookingUrl:null};
  const url="https://city.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=42&numberofholes=18";
  const read=(extra:string)=>async(finalUrl:string)=>({finalUrl,html:finalUrl===city.website?
    '<a href="/golf">Golf Course Locations</a>':'<a href="'+url+'&session=secret">Ladera Tee Times</a>'+extra});
  expect(await linkedRound(venue,read(""))).toBe(url);
  expect(await linkedRound(venue,read('<a href="'+url.replace("42","43")+'">Ladera Tee Times</a>'))).toBeNull();
  expect(await linkedRound({...venue,name:"Ladera Executive"},read(""))).toBeNull();
});
it("admits a signed, unambiguous Omaha lead for research only and strips unrelated state",async()=>{
  const bookingUrl=directories.omaha, now=new Date();
  const job={id:"test",purpose:"OUTDOOR_DIRECTORY",directory:"omaha",bookingUrl,expiresAt:new Date(+now+50000).toISOString()};
  const name="Knolls Golf Course", url="https://omaha.book.teeitup.com/?course=123";
  const venue={id:"c"+"a".repeat(24),name,website:"https://parks.cityofomaha.org/golf",address:"1 Main St, Omaha, NE 68101, USA",
    updatedAt:new Date(+now-1000),supportIncident:{cycle:3}};
  const links=[{innerText:"Book Tee Times at Knolls",href:url},{innerText:"Book Tee Times",href:url},
    {innerText:"Benson Tee Times",href:url+"&session=private"},{innerText:"Login",href:"https://omaha.cps.golf/"}];
  const sendMessage=vi.fn(async()=>({tabId:1}));
  runInNewContext(readFileSync("tools/local-chrome-reader/official-source-content.js","utf8"),{
    document:{body:{innerText:"Omaha Parks & Recreation operates public courses. Online reservations will be temporarily unavailable."},querySelectorAll:()=>links},
    location:{href:bookingUrl,origin:new URL(bookingUrl).origin},URL,Date,clearTimeout,setTimeout,
    chrome:{runtime:{sendMessage,onMessage:{addListener:()=>{}}},storage:{local:{get:async()=>({pendingJobs:{"1":{job}}})}}}
  });
  await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledTimes(2));
  const message=JSON.parse(JSON.stringify(sendMessage.mock.calls[1]))[0];
  const parsed=directoryResult.parse(message.result);
  expect(parsed.paused).toBe(true);
  expect(parsed.bookingLinks).toEqual([{name:"Knolls",url}]);
  expect(omahaDirectoryHint(venue,parsed)).toBe(url);
  expect(omahaDirectoryHint({...venue,website:bookingUrl},parsed)).toBe(url);
  expect(omahaDirectoryHint({...venue,name:"Knolls Executive"},parsed)).toBeNull();
  expect(omahaDirectoryHint(venue,{...parsed,bookingLinks:[{name,url},{name:"Benson",url}]})).toBeNull();
  expect(omahaDirectoryHint(venue,{...parsed,bookingLinks:[{name,url},{name,url:"https://town.cps.golf/"}]})).toBeNull();
  expect(directoryLink(venue,parsed)).toBeNull();
  expect(directoryResult.safeParse({...parsed,bookingLinks:[{name,url:url+"&session=private"}]}).success).toBe(false);
  const expiry=new Date(+now+240000);
  const saved={id:job.id,claimedAt:now,result:{...parsed,observedAt:now.toISOString()},
    createdAt:now,completedAt:now,jobExpiresAt:expiry,resultExpiresAt:expiry,teeSearchId:null,
    bookingUrl,courseKey:"directory:omaha",requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",
    purpose:"OFFICIAL_SOURCE_DISCOVERY",verificationKey:"directory:omaha:v2:"+Math.floor(+now/3600000),
    status:"COMPLETED",readerVersion:"directory-v1",requiredParserVersion:3,players:1,deviceId:"reader"};
  const latest=vi.fn().mockResolvedValue(saved),courses=vi.fn().mockResolvedValue([venue]);
  const db={localReaderJob:{findFirst:latest},course:{findMany:courses}} as unknown as Parameters<typeof cityReviewLeads>[0];
  const row={id:venue.id,name,sourceWebsite:venue.website,cycle:3};
  expect(await cityReviewLeads(db,[row],now)).toMatchObject([{id:row.id,name,url,cycle:3,changedAt:now.toISOString()}]);
  const {where,orderBy}=latest.mock.calls[0][0];
  expect(where).not.toHaveProperty("status");
  expect(where).not.toHaveProperty("deviceId");
  expect(orderBy).toEqual([{createdAt:"desc"},{id:"desc"}]);
  courses.mockResolvedValueOnce([{...venue,updatedAt:now}]);
  expect(await cityReviewLeads(db,[row],now)).toEqual([]);
  for(const change of [{status:"PENDING"},{status:"EXPIRED"},{deviceId:null},{teeSearchId:"customer"},
    {completedAt:expiry},{requiredParserVersion:1},{verificationKey:"other"},{id:"different"}]){
    latest.mockResolvedValueOnce({...saved,...change});
    expect(await cityReviewLeads(db,[row],new Date(+expiry+1000))).toEqual([]);
  }
  latest.mockResolvedValueOnce({...saved,result:{...saved.result,paused:false}});
  expect(await cityReviewLeads(db,[row],new Date(+now+59*60000))).toMatchObject([{url,cycle:3}]);
  expect(await cityReviewLeads(db,[{...row,cycle:2}],now)).toEqual([]);
  expect(await cityReviewLeads(db,[row],new Date(+now+3600000))).toEqual([]);
});
it("keeps a GC abbreviation scoped to one unpaused, unambiguous Omaha facility link",()=>{
  const venue={name:"Spring Lake 9 Hole Golf Course",website:directories.omaha,address:"4020 Hoctor Blvd, Omaha, NE 68107, USA"};
  const url="https://omaha.book.teeitup.golf/?course=13484";
  const link={name:"Spring Lake GC",url};
  const hint=(bookingLinks:typeof link[],paused=false)=>omahaDirectoryHint(venue,directoryResult.parse({
    ...result,directory:"omaha",entries:[],paused,bookingLinks,
  }));
  expect(hint([link])).toBe(url);
  expect(hint([link],true)).toBeNull();
  for(const other of [url.split("?")[0],"https://omaha.cps.golf/"])
    expect(hint([{...link,url:other}])).toBeNull();
  expect(hint([link,{name:"Spring Lake Golf Course",url:url+"1"}])).toBeNull();
  expect(hint([link,{name:"Another GC",url}])).toBeNull();
  expect(hint([{name:"Spring Lake 18 Hole GC",url}])).toBeNull();
});
it("only proposes a Chronogolf profile from the latest current signed unpaused city directory",async()=>{
  const url="https://www.chronogolf.com/club/warren-swigart-golf-course";
  const now=new Date(),expiry=new Date(+now+120000);
  const course={id:"c"+"k".repeat(24),name:"Warren Swigart Golf Course",address:"3865 Parkview Dr, Omaha, NE 68134, USA",
    website:"https://parks.cityofomaha.org/warren-swigart-golf-course/",updatedAt:new Date(+now-1000),supportIncident:{cycle:4}};
  const reading={...result,directory:"omaha",entries:[],observedAt:now.toISOString(),bookingLinks:[{name:course.name,url}]};
  const job={id:reading.jobId,claimedAt:now,result:reading,createdAt:now,completedAt:now,jobExpiresAt:expiry,
    resultExpiresAt:expiry,teeSearchId:null,bookingUrl:directories.omaha,courseKey:"directory:omaha",
    requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",purpose:"OFFICIAL_SOURCE_DISCOVERY",
    verificationKey:"directory:omaha:v2:"+Math.floor(+now/3600000),status:"COMPLETED",readerVersion:"directory-v1",
    requiredParserVersion:3,players:1,deviceId:"device"};
  const latest=vi.fn().mockResolvedValue(job);
  const db={localReaderJob:{findFirst:latest},course:{findMany:async()=>[course]}} as unknown as Parameters<typeof cityReviewLeads>[0];
  const row={id:course.id,name:course.name,sourceWebsite:course.website,cycle:4};
  const check=()=>cityReviewLeads(db,[row],now);
  expect(await check()).toMatchObject([{id:course.id,url,cycle:4,changedAt:now.toISOString()}]);
  for(const change of [{deviceId:null},{status:"PENDING"},{result:{...reading,paused:true}},
    {result:{...reading,bookingLinks:[{name:course.name,url:url+"?step=teetimes"}]}}]){
    latest.mockResolvedValueOnce({...job,...change});
    expect(await check()).toEqual([]);
  }
  expect(await cityReviewLeads(db,[{...row,cycle:3}],now)).toEqual([]);
});
it("extracts only public codes from a signed directory task and discards URL state",async()=>{
  const bookingUrl=directories.albuquerque;
  const job={id:"test",purpose:"OUTDOOR_DIRECTORY",directory:"albuquerque",bookingUrl,expiresAt:new Date(Date.now()+50000).toISOString()};
  const links=[new URL(bookingUrl).origin,"https://wrong.example"].map(origin=>({
    innerText:"Ladera Book a tee time",querySelector:()=>({innerText:"Ladera"}),
    href:origin+"/webtrac/web/search.html?module=GR&secondarycode=45020&numberofholes=18&session=secret"
  }));
  const sendMessage=vi.fn(async()=>({tabId:1}));
  runInNewContext(readFileSync("tools/local-chrome-reader/official-source-content.js","utf8"),{
    document:{body:{innerText:"Golf"},querySelectorAll:()=>links},location:{href:bookingUrl,origin:new URL(bookingUrl).origin},
    URL,Date,clearTimeout,setTimeout,chrome:{runtime:{sendMessage,onMessage:{addListener:()=>{}}},
      storage:{local:{get:async()=>({pendingJobs:{"1":{job}}})}}}
  });
  await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledTimes(2));
  const message=JSON.parse(JSON.stringify(sendMessage.mock.calls[1]))[0];
  expect(directoryResult.parse(message.result).entries).toEqual([result.entries[0]]);
  expect(JSON.stringify(message)).not.toContain("secret");
});
