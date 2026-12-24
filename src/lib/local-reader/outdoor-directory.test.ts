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
  const venue={id:"c"+"a".repeat(24),name,website:"https://parks.cityofomaha.org/golf",address:"1 Main St, Omaha, NE 68101, USA",supportIncident:{cycle:3}};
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
  const saved={id:job.id,claimedAt:now,result:{...parsed,observedAt:now.toISOString()}};
  const db={localReaderJob:{findFirst:async()=>saved},course:{findMany:async()=>[venue]}} as unknown as Parameters<typeof cityReviewLeads>[0];
  const row={id:venue.id,name,sourceWebsite:venue.website,cycle:3};
  expect(await cityReviewLeads(db,[row],now)).toMatchObject([{id:row.id,name,url,cycle:3,changedAt:now.toISOString()}]);
  expect(await cityReviewLeads(db,[{...row,cycle:2}],now)).toEqual([]);
  expect(await cityReviewLeads(db,[row],new Date(+now+3600001))).toEqual([]);
  saved.id="different";
  expect(await cityReviewLeads(db,[row],now)).toEqual([]);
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
