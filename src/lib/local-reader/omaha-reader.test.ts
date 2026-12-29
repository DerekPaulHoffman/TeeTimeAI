import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {expect,it,vi} from "vitest";
import {directories,directoryResult,omahaDirectoryHint} from "./outdoor-directory";

const script=readFileSync("tools/local-chrome-reader/official-source-content.js","utf8");
const heading="Omaha\u00a0Parks   &\nRecreation operates eight public courses. ";
const link={innerText:"Book Tee Times at Knolls",href:"https://omaha.book.teeitup.com/?course=123"};
async function read(notice:string,links:typeof link[]=[],{
  location=directories.omaha,intro=heading,late,
}:{location?:string;intro?:string;late?:{notice:string;links?:typeof link[]}}={}) {
  vi.useFakeTimers({toFake:["Date","setTimeout","clearTimeout"]});
  try {
    const job={id:"omaha-test",purpose:"OUTDOOR_DIRECTORY",directory:"omaha",bookingUrl:directories.omaha,
      expiresAt:new Date(Date.now()+60000).toISOString()};
    const sendMessage=vi.fn<(message:{type:string})=>Promise<{tabId:number}>>().mockResolvedValue({tabId:1});
    const document={body:{innerText:intro+notice},querySelectorAll:()=>links};
    runInNewContext(script,{
      document,location:new URL(location),URL,Date,setTimeout,clearTimeout,
      chrome:{runtime:{sendMessage,onMessage:{addListener:()=>{}}},storage:{local:{get:async()=>({pendingJobs:{"1":{job}}})}}}
    });
    if(late) setTimeout(()=>{
      document.body.innerText=intro+late.notice;
      links=late.links??[];
    },1250);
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
  expect(result).toMatchObject({paused:false,readFailure:"NO_RESULT",entries:[]});
  expect(result).not.toHaveProperty("bookingLinks");
  expect(JSON.stringify(result)).not.toContain(notice);
});

it("keeps an ordinary directory separate from a pause and ignores a challenge or wrong route",async()=>{
  const result=await read("Online reservations are available.",[link]);
  expect(result).toMatchObject({paused:false,bookingLinks:[{name:"Knolls",url:link.href}]});
  expect(result).not.toHaveProperty("readFailure");
  expect(await read("Verify\nyou are human. Online booking is paused.",[link])).toBeNull();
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
  expect(await read("Online booking is paused.",[link],{intro})).toBeNull();
});

it("waits for the city notice instead of treating a heading as a reopening",async()=>{
  expect(await read("",[],{late:{notice:"Online reservations are paused."}})).toMatchObject({paused:true});
  expect(await read("",[],{late:{notice:"Online bookings were suspended."}}))
    .toMatchObject({readFailure:"NO_RESULT",paused:false});
  expect(await read("",[],{late:{notice:"Verify you are human. Online reservations are paused."}})).toBeNull();
});

it("waits for late named booking links and keeps the same URL restrictions",async()=>{
  const result=await read("",[],{late:{notice:"",links:[link,{...link,href:link.href+"&private=value"}]}});
  expect(result).toMatchObject({paused:false,bookingLinks:[{name:"Knolls",url:link.href}]});
  expect(result).not.toHaveProperty("readFailure");
});

it("leaves an empty city directory unverified after bounded retries",async()=>{
  expect(await read("")).toMatchObject({paused:false,entries:[],readFailure:"NO_RESULT"});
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
