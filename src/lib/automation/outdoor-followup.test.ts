import {expect,it,vi} from "vitest";
import {balloonFiestaSeasonClosed,balloonFiestaSource,checkOutdoorSource} from "./outdoor-followup";

const venue={name:"Latah Creek Golf Course",website:"https://www.spokanecounty.org/1141/Hangman-Valley",
  address:"2210 E Hangman Valley Rd, Spokane, WA 99223, USA"};
const portal="https://spokanecounty.szenconnect.com/";
const balloon={name:"Golf & Event Center at Balloon Fiesta Park",address:"9401 Balloon Museum Dr NE, Albuquerque, NM 87113, USA",
  website:"http://www.cabq.gov/golf/golf-training-center"};
const closure="Fall/Winter 2026-2027 | November 1 to March 31 CLOSED For our golf customers seeking alternatives";
it("reads the exact verified Balloon Fiesta source and prioritizes its current dated closure over generic booking links",async()=>{
  const official=balloonFiestaSource(balloon)!;
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:`<h1>Golf &amp; Event Center at Balloon Fiesta Park</h1><p>${closure}</p><a href="https://calendar.example/">Book Tee Times</a>`}));
  expect(await checkOutdoorSource(balloon,async()=>false,{read,now:()=>new Date("2026-12-24T12:00Z")})).toBe("RECHECK_REOPENING");
  expect(read).toHaveBeenCalledExactlyOnceWith(official,official);
  expect(await checkOutdoorSource(balloon,async()=>false,{read,now:()=>new Date("2027-04-01T12:00Z")})).toBe("CHECK_NEW_BOOKING_LINK");
});
it("bounds the dated closure to Albuquerque's local season and never replays it in later winters",()=>{
  for(const date of ["2026-11-01T06:00:00Z","2027-04-01T05:59:59Z"])
    expect(balloonFiestaSeasonClosed(balloon,closure,new Date(date))).toBe(true);
  for(const date of ["2026-11-01T05:59:59Z","2027-04-01T06:00:00Z","2027-12-24T12:00Z","invalid"])
    expect(balloonFiestaSeasonClosed(balloon,closure,new Date(date))).toBe(false);
});
it("does not apply the closure to a different venue, source, address, season or missing current notice",async()=>{
  for(const change of [{name:"Other Golf Course"},{address:"9402 Balloon Museum Dr NE, Albuquerque, NM 87113, USA"},
    {website:"https://other.example/golf-training-center"}]){
    expect(balloonFiestaSource({...balloon,...change})).toBeNull();
    expect(balloonFiestaSeasonClosed({...balloon,...change},closure,new Date("2026-12-24T12:00Z"))).toBe(false);
  }
  expect(balloonFiestaSeasonClosed(balloon,closure.replace("2026-2027","2025-2026"),new Date("2026-12-24T12:00Z"))).toBe(false);
  const read=async(finalUrl:string)=>({finalUrl,html:'<a href="https://calendar.example/">Book Tee Times</a>'});
  expect(await checkOutdoorSource(balloon,async()=>false,{read,now:()=>new Date("2026-12-24T12:00Z")})).toBe("CHECK_NEW_BOOKING_LINK");
});
it("discovers a replacement official county link without fetching it or the obsolete portal",async()=>{
  const publicFetch=vi.fn(async()=>{throw Error("No provider reads expected");});
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl.endsWith("/tee-times")?
    '<a href="https://new.cps.golf/">Book Tee Times</a>':'<h1>Latah Creek Golf Course</h1><a href="/tee-times">Book Tee Times</a>'}));
  expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read).toHaveBeenCalledTimes(2);expect(publicFetch).not.toHaveBeenCalled();
});
it.each(["linked","unavailable"])("retains one old-portal reachability check when the source is %s",async mode=>{
  const publicFetch=vi.fn(async()=>new Response("missing",{status:404}));
  const read=async(finalUrl:string)=>{if(mode==="unavailable")throw Error("unavailable");
    return {finalUrl,html:`<a href="${portal}">Book Tee Times</a>`};};
  expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("COUNTY_BOOKING_404");
  expect(publicFetch).toHaveBeenCalledTimes(1);expect(publicFetch).toHaveBeenCalledWith(portal,expect.objectContaining({redirect:"manual"}));
});
it("does not keep probing a portal removed by the current official course page",async()=>{
  const publicFetch=vi.fn(async()=>{throw Error("Obsolete source must not be read");});
  const read=async(finalUrl:string)=>({finalUrl,html:'<h1>Latah Creek Golf Course</h1><p>Please call us for tee times.</p>'});
  expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("PHONE");
  expect(publicFetch).not.toHaveBeenCalled();
});
it("keeps sign-in changes distinct from a public calendar",async()=>{
  const publicFetch=vi.fn(async()=>{throw Error("Login must not be read");});
  const read=async(finalUrl:string)=>({finalUrl,html:'<a href="https://provider.example/sign-in">Book Tee Times</a>'});
  expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("SIGN_IN_LINK");
  expect(publicFetch).not.toHaveBeenCalled();
});
