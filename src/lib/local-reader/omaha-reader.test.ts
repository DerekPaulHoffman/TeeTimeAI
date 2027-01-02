import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {expect,it,vi} from "vitest";
import {directories,directoryResult,omahaDirectoryHint} from "./outdoor-directory";

const script=readFileSync("tools/local-chrome-reader/official-source-content.js","utf8");
const heading="Omaha\u00a0Parks   &\nRecreation operates eight public courses. ";
const link={innerText:"Book Tee Times at Knolls",href:"https://omaha.book.teeitup.com/?course=123"};
type CityLink=typeof link & {courseRow?:string;hidden?:boolean;disabled?:boolean;aria?:string;title?:string;attribute?:string};
async function read(notice:string,links:CityLink[]=[],{
  location=directories.omaha,intro=heading,late,lostReply,title="",tables=[],hidden=false,
}:{location?:string;intro?:string;late?:{notice:string;links?:CityLink[];at?:number};lostReply?:boolean;
   title?:string;tables?:string[][];hidden?:boolean}={}) {
  vi.useFakeTimers({toFake:["Date","setTimeout","clearTimeout"]});
  try {
    const job={id:"omaha-test",purpose:"OUTDOOR_DIRECTORY",directory:"omaha",bookingUrl:directories.omaha,
      expiresAt:new Date(Date.now()+60000).toISOString()};
    const sendMessage=vi.fn<(message:{type:string})=>Promise<{tabId:number}|undefined>>().mockResolvedValue({tabId:1});
    if(lostReply)sendMessage.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("sleeping"))
      .mockResolvedValueOnce({tabId:-1});
    const visible={closest:()=>null,checkVisibility:()=>true};
    const rows=tables.map(names=>names.map(name=>({...visible,cells:[
      {...visible,innerText:name+"\n402-555-0100",checkVisibility:()=>!hidden}]})));
    const document={title,body:{innerText:intro+notice},querySelectorAll:(selector:string)=>{
      const index=["table#tablepress-25","table#tablepress-26"].indexOf(selector);
      if(index<0)return links.map(item=>!item.courseRow ? item : {...item,
        checkVisibility:()=>!item.hidden,hasAttribute:(key:string)=>key===item.attribute,
        getAttribute:(key:string)=>key==="aria-label"?item.aria:key==="title"?item.title:key==="href"?item.href:null,
        closest:(q:string)=>q==="tr"?rows.flat().find(r=>r.cells[0].innerText.startsWith(item.courseRow+"\n")):
          item.disabled && q.includes("disabled")?{}:null});
      return rows[index]?[{...visible,rows:[{},...rows[index]]}]:[];
    }};
    runInNewContext(script,{
      document,location:new URL(location),URL,Date,setTimeout,clearTimeout,
      chrome:{runtime:{sendMessage,onMessage:{addListener:()=>{}}},storage:{local:{get:async()=>({pendingJobs:{"1":{job}}})}}}
    });
    if(late) setTimeout(()=>{
      document.body.innerText=intro+late.notice;
      links=late.links??[];
    },late.at??1250);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(sendMessage).toHaveBeenCalledWith({type:"LOCAL_READER_IDENTIFY_TAB"});
    expect(vi.getTimerCount()).toBe(0);
    const submissions=sendMessage.mock.calls.filter(([message])=>message.type!=="LOCAL_READER_IDENTIFY_TAB");
    if(!submissions.length) return null;
    expect(submissions).toHaveLength(1);
    const {type,result}=JSON.parse(JSON.stringify(submissions[0][0]));
    expect(type).toBe("LOCAL_READER_RESULT");
    return directoryResult.parse(result);
  } finally { vi.useRealTimers(); }
}

it("passes an unpaused GC label only to its matching Omaha club profile for review",async()=>{
  const href="https://www.chronogolf.com/club/spring-lake-golf-course-nebraska";
  const venue={name:"Spring Lake 9 Hole Golf Course",address:"4020 Hoctor Blvd, Omaha, NE 68107, USA",website:directories.omaha};
  const result=await read("",[{innerText:"Book Tee Times at Spring Lake GC",href}]);
  const link={name:"Spring Lake GC",url:href};
  expect(result?.bookingLinks).toEqual([link]);
  expect(omahaDirectoryHint(venue,result!)).toBe(href);
  expect(omahaDirectoryHint(venue,{...result!,paused:true})).toBeNull();
  expect(omahaDirectoryHint({...venue,website:"https://other.example/"},result!)).toBeNull();
  expect(omahaDirectoryHint({...venue,name:"Spring Lake Executive Golf Course"},result!)).toBeNull();
  for(const bookingLinks of [
    [{...link,url:href.replace("spring-lake","elmwood-park")}],
    [{...link,name:"Spring Lake 18 Hole GC"}],
    [{...link,name:"Spring Lake GC Golf Course"}],
    [link,{name:"Spring Lake GC Golf Course",url:href}],
    [link,{name:"Spring Lake Golf Course",url:href}],
    [link,{name:"Another GC",url:href}],
    [link,{name:"Spring Lake Golf Course",url:"https://omaha.book.teeitup.com/?course=13484"}],
  ]) expect(omahaDirectoryHint(venue,{...result!,bookingLinks})).toBeNull();
});

it("hands a visible named Chronogolf profile to review without sending filters or accepting a pause",async()=>{
  const href="https://www.chronogolf.com/club/elmwood-park-golf-course";
  const anchor={innerText:"Book Tee Times at Elmwood Park Golf Course",href};
  const course={name:"Elmwood 18 Hole Golf Course",address:"6232 Pacific St, Omaha, NE 68106, USA",website:directories.omaha};
  const result=await read("",[anchor,...[href+"?date=2026-12-30",href+"#teetimes",href+"/checkout",
    href.replace("www.","guest@www."),href.replace("www.","fake."),href.replace("/club/","/club/other/../"),
    href.replace("elmwood-park","sign-in")].map(href=>({...anchor,href}))]);
  expect(result?.bookingLinks).toEqual([{name:"Elmwood Park Golf Course",url:href}]);
  expect(omahaDirectoryHint(course,result!)).toBe(href);
  expect(omahaDirectoryHint(course,{...result!,paused:true})).toBeNull();
  expect(omahaDirectoryHint(course,{...result!,bookingLinks:[{name:"Elmwood Park Golf Course",
    url:href.replace("elmwood-park","benson-park")}]})).toBeNull();
  expect(omahaDirectoryHint(course,{...result!,bookingLinks:[...result!.bookingLinks!,
    {name:"Elmwood",url:"https://old.book.teeitup.com/?course=42"}]})).toBeNull();
  expect(omahaDirectoryHint(course,{...result!,bookingLinks:[...result!.bookingLinks!,
    {name:"Knolls",url:href}]})).toBeNull();
  expect((await read("Verify you are human",[anchor]))?.readDiagnostic).toBe("ACCESS_NOTICE");
});
it.each([
  "Tee times may be booked online. During development, online reservations will be\ntemporarily\u00a0unavailable for several months.",
  "Online    reservations are temporarily suspended.",
  "Online bookings remain paused.",
  "Online booking is now temporarily unavailable.",
])("recognizes the explicit city notice and keeps named links for research only (%s)",async notice=>{
  const result=await read(notice,[link,{...link,href:link.href+"&session=secret"}]);
  expect(result).toMatchObject({paused:true,entries:[],bookingLinks:[{name:"Knolls",url:link.href}]});
  expect(result).not.toHaveProperty("readFailure");
  expect(omahaDirectoryHint({name:"Knolls Golf Course",website:directories.omaha,
    address:"11630 Sahler St, Omaha, NE 68164, USA"},result!)).toBe(link.href);
});

it.each([
  "Online reservations are no longer temporarily unavailable.",
  "Online booking is not paused.",
  "Online reservations were suspended last year.",
  "Online booking is suspended. Online reservations have resumed.",
  "Online reservations are available again. Online reservations are temporarily unavailable.",
  "Online booking is suspended. Online booking is no longer suspended.",
  "Online reservations are paused. Bookings are now available online.",
])("leaves ambiguous reservation language unverified (%s)",async notice=>{
  const result=await read(notice,[link]);
  expect(result).toMatchObject({paused:false,readFailure:"NO_RESULT",readDiagnostic:"AMBIGUOUS_NOTICE",entries:[]});
  expect(result).not.toHaveProperty("bookingLinks");
  expect(JSON.stringify(result)).not.toContain(notice);
});

it("keeps an ordinary directory separate from a challenge and ignores the wrong route",async()=>{
  const result=await read("Online reservations are available.",[link]);
  expect(result).toMatchObject({paused:false,bookingLinks:[{name:"Knolls",url:link.href}]});
  expect(result).not.toHaveProperty("readFailure");
  const challenge=await read("Verify\nyou are human. Online booking is paused.",[link]);
  expect(challenge).toMatchObject({readFailure:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE",paused:false});
  expect(challenge).not.toHaveProperty("bookingLinks");
  expect(await read("Online booking is paused.",[link],{location:directories.omaha+"?other"})).toBeNull();
});

it.each([
  "Omaha Parks and Recreation operates eight public golf courses. ",
  "Omaha Parks & Recreation manages 8 municipal golf courses. ",
  "Omaha Parks and\nRecreation manages public golf courses. ",
])("requires a golf directory for the heading variant %s",async intro=>{
  expect(await read("Online booking is paused.",[],{intro})).toMatchObject({paused:true});
});

it.each([
  "Omaha Parks and Recreation manages eight aquatic centers. Golf courses nearby. ",
  "Omaha Parks and Recreation manages parks. ",
  "Omaha Parks & Recreation Center operates public golf courses. ",
  "NotOmaha Parks & Recreation operates eight golf courses. ",
])("ignores unrelated notices with heading %s",async intro=>{
  expect(await read("Online booking is paused.",[link],{intro}))
    .toMatchObject({readFailure:"NO_RESULT",readDiagnostic:"DIRECTORY_IDENTITY_UNCONFIRMED",paused:false});
});

it.each(["Just a moment...","Access denied","Checking your browser"])("identifies a browser barrier in the page title %s",async title=>{
  const blocked=await read("Online booking is paused.",[link],{title});
  expect(blocked).toMatchObject({readFailure:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE",paused:false});
  expect(blocked).not.toHaveProperty("bookingLinks");
  expect(JSON.stringify(blocked)).not.toContain(title);
});

it("distinguishes a blank document and still reads older unanswered jobs",async()=>{
  const blank=await read("",[],{intro:""});
  expect(blank).toMatchObject({readFailure:"NO_RESULT",readDiagnostic:"EMPTY_DOCUMENT",paused:false});
  expect(directoryResult.safeParse({...blank,readDiagnostic:"MISSING_HEADING"}).success).toBe(true);
});

function cityListing() {
  const tables=[["Benson","Elmwood Park","Johnny Goodman","Knolls"],["Spring Lake","Steve Hogan","Warren Swigart","Westwood"]]
    .map(group=>group.map(name=>name+" Golf Course"));
  const intro="Official Website Of The City Of Omaha, NE Omaha’s Premier Golf Courses 18-Hole Golf Courses "+
    tables[0].join(" ")+" 9-Hole Golf Courses "+tables[1].join(" ")+" ";
  return {intro,tables,title:"Golf Course \u2013 City of Omaha Parks and Recreation"};
}

it("keeps only stable public Omaha widgets with an exact visible venue and unmodified href",async()=>{
  const page=cityListing();
  const href="https://www.chronogolf.com/club/1234/widget?medium=widget&source=club";
  const alternate=href.split("?")[0]+"?target=_blank&source=chronogolf&medium=profile";
  const row={href,innerText:"View Tee Times",courseRow:"Knolls Golf Course"};
  for(const url of [href,alternate]) {
    expect((await read("",[{...row,href:url}],page))?.bookingLinks).toEqual([{name:row.courseRow,url}]);
    expect((await read("",[{href:url,innerText:"Book Tee Times at Knolls"}]))?.bookingLinks).toEqual([{name:"Knolls",url}]);
  }
  for(const links of [[{...row,hidden:true}],[{...row,disabled:true}],[{...row,title:"Members Only"}],
    [{...row,attribute:"download"}],[{...row,attribute:"onclick"}],[{...row,aria:"Benson Tee Times"}],
    [{...row,title:"Book Tee Times at Benson"}],[{...row,title:"Redirect to checkout"}],
    [{...row,courseRow:undefined}],[row,{...row,courseRow:"Benson Golf Course",href:alternate}],
    ...[href+"#teetimes",href+"&redirect=checkout",href.replace("www.","guest@www."),href.replace("www.",""),
      href.replace("1234","2147483648"),href.replace("/club/","/account/../club/")].map(url=>[{...row,href:url}])]) {
    expect((await read("",links,page))?.bookingLinks).toBeUndefined();
  }
  expect((await read("",[row],{...page,late:{at:2500,notice:"Online bookings are paused.",links:[row]}}))?.bookingLinks)
    .toBeUndefined();
  const named={innerText:"Book Tee Times at Knolls",href};
  expect((await read("",[named],{late:{notice:"",links:[{...named,href:alternate}]}}))?.bookingLinks).toBeUndefined();
});

it("requires the entire visible city listing and a stable pause when the introduction has moved",async()=>{
  const page=cityListing();
  const {intro,tables}=page;
  const pause="Online reservations will be temporarily unavailable for several months.";
  expect(await read(pause,[],page)).toMatchObject({paused:true,entries:[]});
  for(const change of [{hidden:true},{title:"Golf Course"},{tables:[tables[0]]},{tables:[tables[1],tables[1]]},
    {intro:intro.replace("Benson","Unrelated")},{intro:intro.replace("Omaha, NE","Other City")}])
    expect(await read(pause,[],{...page,...change})).toMatchObject({paused:false,readDiagnostic:"DIRECTORY_IDENTITY_UNCONFIRMED"});
  expect(await read("Reservations have resumed.",[],page)).toMatchObject({paused:false,readFailure:"NO_RESULT"});
  expect(await read(pause,[link],page)).toMatchObject({paused:false,readDiagnostic:"AMBIGUOUS_NOTICE"});
  expect(await read("",[],{...page,late:{at:19000,notice:pause}})).toMatchObject({paused:false,readDiagnostic:"AMBIGUOUS_NOTICE"});
});

it("retains a uniquely named public calendar lead when Omaha reopens without its old introduction",async()=>{
  const page=cityListing();
  const row={...link,courseRow:"Knolls Golf Course",innerText:"Book Tee Times"};
  const profile={...row,href:"https://www.chronogolf.com/club/knolls-golf-course-nebraska"};
  for(const button of [link,row,profile]) {
    const result=await read("Online bookings have resumed.",[button],page);
    expect(result).toMatchObject({paused:false,entries:[],bookingLinks:[{name:row.courseRow,url:button.href}]});
    expect(omahaDirectoryHint({name:row.courseRow,website:directories.omaha,
      address:"11630 Sahler St, Omaha, NE 68164, USA"},result!)).toBe(button.href);
  }
  for(const links of [[{...row,hidden:true}],[{...row,disabled:true}],[{...row,courseRow:undefined}],
    [{...row,title:"Members Only"}],[{...row,attribute:"download"}],[{...row,attribute:"onclick"}],
    [{...row,aria:"View Tee Times at Benson"}],[{...row,href:link.href.split("?")[0]}],
    [{...row,href:link.href+"&session=token"}],[{...profile,href:profile.href.replace("knolls","benson")}],
    [row,row],[row,profile],[row,{...row,courseRow:"Benson Golf Course"}]]) {
    const result=await read("Online bookings have resumed.",links,page);
    expect(result).toMatchObject({paused:false,readFailure:"NO_RESULT"});
    expect(result).not.toHaveProperty("bookingLinks");
  }
  for(const notice of ["Online reservations are paused.","Verify you are human."]) {
    const result=await read("",[row],{...page,late:{at:3100,notice,links:[row]}});
    expect(result).toMatchObject({paused:false,readFailure:"NO_RESULT"});
    expect(result).not.toHaveProperty("bookingLinks");
  }
  for(const [at,buttons] of [[2000,[row]],[19400,[]]] as const) {
    const result=await read("",[...buttons],{...page,late:{at,notice:"",links:[profile]}});
    expect(result).toMatchObject({readFailure:"NO_RESULT",readDiagnostic:"AMBIGUOUS_NOTICE"});
    expect(result).not.toHaveProperty("bookingLinks");
  }
});

it("waits for the city notice instead of treating a heading as a reopening",async()=>{
  expect(await read("",[],{late:{notice:"Online reservations are paused."}})).toMatchObject({paused:true});
  expect(await read("",[],{late:{notice:"Online bookings were suspended."}}))
    .toMatchObject({readFailure:"NO_RESULT",paused:false});
  expect(await read("",[],{late:{notice:"Verify you are human. Online reservations are paused."}}))
    .toMatchObject({readFailure:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE",paused:false});
});

it("waits for late named booking links and keeps the same URL restrictions",async()=>{
  const result=await read("",[],{late:{notice:"",links:[link,{...link,href:link.href+"&private=value"}]}});
  expect(result).toMatchObject({paused:false,bookingLinks:[{name:"Knolls",url:link.href}]});
  expect(result).not.toHaveProperty("readFailure");
});

it("leaves an empty city directory unverified after bounded retries",async()=>{
  expect(await read("")).toMatchObject({paused:false,entries:[],readFailure:"NO_RESULT",readDiagnostic:"EMPTY_DIRECTORY"});
});

it("recovers a missing, rejected or invalid Chrome tab reply on the same document",async()=>{
  expect(await read("Online reservations are paused.",[],{lostReply:true})).toMatchObject({paused:true});
});

it("admits only a fixed reason on unsuccessful city results and accepts older readers",async()=>{
  const failure=await read("");
  expect(failure).toBeTruthy();
  for(const patch of [{readDiagnostic:"https://example.org/private"},{readFailure:"HTTP_403"},
    {readFailure:undefined},{directory:"albuquerque"},{paused:true},{bookingLinks:[]}])
    expect(directoryResult.safeParse({...failure,...patch}).success).toBe(false);
  for(const readFailure of ["NO_RESULT","HTTP_403"])
    expect(directoryResult.safeParse({...failure,readDiagnostic:undefined,readFailure}).success).toBe(true);
});

it("keeps a late accessible link alongside the city notice without reporting a reopening",async()=>{
  const intro="Omaha Parks & Recreation operates eight outstanding municipal golf courses. ";
  const notice="During development, online reservations will be temporarily unavailable for the next several months.";
  const button={...link,innerText:"Book a Tee Time",getAttribute:()=>link.innerText};
  expect(await read(notice,[],{intro,late:{notice,links:[button]}}))
    .toMatchObject({paused:true,bookingLinks:[{name:"Knolls",url:link.href}]});
  expect(await read(notice,[],{intro,late:{notice:"",links:[button]}}))
    .toMatchObject({readFailure:"NO_RESULT",paused:false});
});

it("ignores hidden or conflicting labels, other actions and private URL state",async()=>{
  const button={...link,innerText:"Reserve Tee Times",getAttribute:()=>link.innerText};
  const invalid=[{...button,innerText:"Learn more"},{...button,innerText:"Benson Tee Times"},
    {...button,closest:()=>({})},{...button,checkVisibility:()=>false},
    {...button,href:link.href+"&session=ignored"},{...button,getAttribute:()=>"Knolls"}];
  expect(await read("",invalid)).toMatchObject({readFailure:"NO_RESULT"});
  expect(await read("",[button])).toMatchObject({paused:false,bookingLinks:[{name:"Knolls",url:link.href}]});
});

const background=readFileSync("tools/local-chrome-reader/background.js","utf8");
function isolatedReader(tab:{url:string;status:string}|null) {
  const job={id:"disposable",purpose:"OUTDOOR_DIRECTORY",directory:"omaha",courseKey:"directory:omaha",
    bookingUrl:directories.omaha,requestedAt:new Date(Date.now()-1000).toISOString(),
    expiresAt:new Date(Date.now()+60000).toISOString(),leaseExpiresAt:new Date(Date.now()+45000).toISOString(),
    requiredCapability:{key:"OFFICIAL_SOURCE_RENDERED",parserVersion:3}};
  const sender={id:"reader",frameId:0,url:job.bookingUrl,tab:{id:1}};
  const storage:Record<string,unknown>={};
  const local={get:async()=>structuredClone(storage),set:async(data:Record<string,unknown>)=>{
    Object.assign(storage,structuredClone(data));
  }};
  type Listener=(message:unknown,sender:unknown,reply?:(value:unknown)=>void)=>Promise<unknown>|void;
  let handle!:Listener;
  const ignore={addListener:()=>{}};
  const chrome={storage:{local},runtime:{id:sender.id,onMessage:{addListener:(h:Listener)=>{handle=h;}},
    onInstalled:ignore,onStartup:ignore},alarms:{onAlarm:ignore},tabs:{onUpdated:ignore,
    sendMessage:async()=>{},create:vi.fn(async()=>({id:1})),get:vi.fn(async(id:number)=>{
      if(!tab)throw Error("closed");
      return {id,...tab};
    })}};
  const run=runInNewContext(background+"\nglobalThis.readIsolatedCourse",
    {chrome,URL,Date,setTimeout,clearTimeout,importScripts:()=>{}}) as (job:unknown)=>Promise<unknown>;
  return {run,job,sender,handle,chrome};
}

it.each([
  [null,"TAB_UNAVAILABLE"],
  [{url:directories.omaha,status:"loading"},"STILL_LOADING"],
  [{url:directories.omaha+"?opaque=ignored",status:"complete"},"ROUTE_CHANGED"],
  [{url:directories.omaha,status:"complete"},"NO_CALLBACK"],
] as const)("diagnoses the owned tab without retaining its location (%s)",async(tab,reason)=>{
  vi.useFakeTimers();
  try {
    const {run,job,chrome}=isolatedReader(tab);
    const pending=run(job);
    await vi.advanceTimersByTimeAsync(31_000);
    const result=directoryResult.parse(await pending);
    expect(result).toMatchObject({paused:false,readFailure:"NO_RESULT",readDiagnostic:reason,jobId:job.id,entries:[]});
    expect(JSON.stringify(result)).not.toContain("opaque");
    expect(chrome.tabs.create).toHaveBeenCalledExactlyOnceWith({url:directories.omaha,active:false});
    expect(chrome.tabs.get).toHaveBeenCalledExactlyOnceWith(1);
  } finally {vi.useRealTimers();}
});

it("replies synchronously and accepts only the original job in its own top-level city tab",async()=>{
  vi.useFakeTimers();
  try {
    const {job,handle,run,sender,chrome}=isolatedReader(null);
    const reply=vi.fn();
    handle({type:"LOCAL_READER_IDENTIFY_TAB"},sender,reply);
    expect(reply).toHaveBeenCalledExactlyOnceWith({tabId:1});
    const pending=run(job);
    await vi.advanceTimersByTimeAsync(100);
    const result={purpose:job.purpose,directory:job.directory,jobId:job.id,entries:[],paused:true,
      observedAt:new Date().toISOString(),readerVersion:"directory-v1"};
    const send=(patch={},change={})=>handle({type:"LOCAL_READER_RESULT",result:{...result,...change}},{...sender,...patch});
    for(const patch of [{id:"other"},{tab:{id:2}},{frameId:1},{url:job.bookingUrl+"?ref=other"}])
      await send(patch,{paused:false});
    await send({},{paused:false,jobId:"other"});
    await vi.advanceTimersByTimeAsync(300);
    await send();
    await vi.advanceTimersByTimeAsync(500);
    expect(directoryResult.parse(await pending)).toEqual(result);
    expect(chrome.tabs.get).not.toHaveBeenCalled();
  } finally {vi.useRealTimers();}
});
