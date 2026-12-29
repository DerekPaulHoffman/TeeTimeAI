import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {expect,it,vi} from "vitest";
import {directories,directoryResult,omahaDirectoryHint} from "./outdoor-directory";

const script=readFileSync("tools/local-chrome-reader/official-source-content.js","utf8");
const heading="Omaha\u00a0Parks   &\nRecreation operates eight public courses. ";
const link={innerText:"Book Tee Times at Knolls",href:"https://omaha.book.teeitup.com/?course=123"};
async function read(notice:string,links:typeof link[]=[],location=directories.omaha) {
  const job={id:"omaha-test",purpose:"OUTDOOR_DIRECTORY",directory:"omaha",bookingUrl:directories.omaha,
    expiresAt:new Date(Date.now()+60000).toISOString()};
  const sendMessage=vi.fn<(message:unknown)=>Promise<{tabId:number}>>().mockResolvedValue({tabId:1});
  runInNewContext(script,{
    document:{body:{innerText:heading+notice},querySelectorAll:()=>links},
    location:new URL(location),URL,Date,setTimeout:vi.fn(),clearTimeout,
    chrome:{runtime:{sendMessage,onMessage:{addListener:()=>{}}},storage:{local:{get:async()=>({pendingJobs:{"1":{job}}})}}}
  });
  await new Promise(resolve=>setImmediate(resolve));
  expect(sendMessage).toHaveBeenCalledWith({type:"LOCAL_READER_IDENTIFY_TAB"});
  if(sendMessage.mock.calls.length===1) return null;
  expect(sendMessage).toHaveBeenCalledTimes(2);
  const {type,result}=JSON.parse(JSON.stringify(sendMessage.mock.calls[1][0]));
  expect(type).toBe("LOCAL_READER_RESULT");
  return directoryResult.parse(result);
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
  expect(await read("Online booking is paused.",[link],directories.omaha+"?other")).toBeNull();
});
