// @vitest-environment node
import { expect, it, vi } from "vitest";
import { readPlayGuideReader } from "./outdoor-play-guide-reader";
import { checkOutdoorSource } from "./outdoor-followup";
import { findPublicCalendar } from "./outdoor-public-calendar";

const course={name:"Pierce Park Greens",website:"https://www.pierceparkgreens.com/",
  address:"5812 N Pierce Park Ln, Boise, ID 83714, USA",detectedBookingUrl:null,family:"SOURCE_MISSING"};
const home=course.website,guide=home+"play-a-round";
const heading="<h1>Pierce Park Greens</h1>";
const landing=heading+'<a href="/play-a-round">Play a Round</a>';
const title="<title>Pierce Park Greens</title>";
const branded="<title>Play a Round | Pierce Park Greens</title><h1>Play a Round at Pierce Park Greens</h1>"+
  "<p>5812 N Pierce Park Ln. Boise, Idaho 83714</p>";
const note="https://booking.noteefy.app/e/a2222222-2222-4222-a222-222222222222";
const cps="https://pierce-park-greens.cps.golf/";
const ten="https://fox.tenfore.golf/pierce-park-greens";
const button=(url:string,label="Book Tee Times")=>'<a href="'+url+'">'+label+'</a>';
const reader=(main:string,detail:string)=>vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===home?main:detail}));

it.each([
  ["NOTEEFY",note,branded+button(note+"?date=2023-01-04")],
  ["CPS",cps,heading+button(cps)],
  ["TENFORE",ten,title+heading+button(ten,"Tee Times")],
])("hands the same %s guide calendar to the named reader without opening the provider",async(family,url,detail)=>{
  const read=reader(landing,detail);
  expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  read.mockClear();
  expect(await readPlayGuideReader(course,read)).toEqual({family,url,source:guide});
  expect(read.mock.calls.map(([url])=>url)).toEqual([home,guide]);
  const direct=reader(detail,heading+button("https://other.cps.golf/"));
  expect(await readPlayGuideReader(course,direct)).toEqual({family,url,source:home});
  expect(direct).toHaveBeenCalledTimes(1);
});

it("only follows the official same-site tee times page when advertised on the homepage",async()=>{
  const child=home+"tee-times/";
  const read=reader(heading+button("/tee-times/"),heading+button(note));
  expect(await readPlayGuideReader(course,read)).toEqual({family:"NOTEEFY",url:note,source:child});
  expect(read.mock.calls.map(([url])=>url)).toEqual([home,child]);
});

it.each([
  ["competing",button(note)+button(cps)], ["hidden",'<section hidden>'+button(cps)+"</section>"],
  ["other provider",button(cps)+button(note,"Alternate portal")],
  ["other booking",button(note)+button("/login","Book Now")],
  ["embedded",button(note)+'<iframe src="'+cps+'"></iframe>'],
  ["login",button("https://www.driverpos.io/course/sign-in")+button(note)],
  ["disabled",button(note).replace("<a ","<a disabled ")],
  ["unknown",button("https://other.example/")],["challenge","Checking your browser"+button(note)],
  ["handler",button(cps).replace("<a ",'<a onclick="something()" ')],
  ["member",button(note).replace("<a ",'<a aria-label="Members only" ')],
  ["noncanonical",button(cps.replace("https:",""))],
  ["paused","Online reservations are paused."+button(note)],
  ["unsafe path",button(note+"?date=2023-01-04&other=1")],
  ["wrong tenant label",button(ten,"Book Tee Times")],
])("a %s calendar on either page cannot yield a reader or trigger a guide fallback",async(_,markup)=>{
  const read=reader(title+heading+markup,heading+button(note));
  expect(await readPlayGuideReader(course,read)).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  expect(await readPlayGuideReader(course,reader(landing,title+heading+markup))).toBeNull();
});

it("requires the same visible venue, source and reader on a fresh attempt",async()=>{
  const link=button(note);
  for(const page of [branded.replace("5812","5813"),branded.replace("Play a Round | Pierce Park Greens","Other"),
    "<section hidden>"+branded+"</section>","<h1>Other Course</h1>"])
    expect(await readPlayGuideReader(course,reader(landing,page+link))).toBeNull();
  const read=reader(landing,heading+link);
  for(const patch of [{address:null},{website:home+"other"},{detectedBookingUrl:cps},{name:"Other Course"}])
    expect(await readPlayGuideReader({...course,...patch},read)).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(await readPlayGuideReader(course,async url=>({finalUrl:url===home?home:home+"other",html:url===home?landing:heading+link}))).toBeNull();
  expect(await readPlayGuideReader(course,reader(landing,heading+button(ten,"Tee Times")))).toBeNull();
});

it.each([false,true])("shares preflight page reads and denials, then starts fresh (denied %s)",async denied=>{
  const requests=vi.fn(async(finalUrl:string)=>{
    if(finalUrl===guide && denied)throw Error("Unavailable");
    return {finalUrl,html:finalUrl===home?landing:heading+button(note)};
  });
  const cache=new Map<string,ReturnType<typeof requests>>();
  const read=(url:string)=>{
    const page=cache.get(url)??requests(url);
    cache.set(url,page);
    return page;
  };
  expect(await findPublicCalendar(course,read).catch(()=>null)).toBeNull();
  expect(await readPlayGuideReader(course,read)).toEqual(denied?null:{family:"NOTEEFY",url:note,source:guide});
  expect(requests.mock.calls.map(([url])=>url)).toEqual([home,guide]);
  const changed=reader(landing,heading+button(cps));
  expect(await readPlayGuideReader(course,changed)).toEqual({family:"CPS",url:cps,source:guide});
  expect(changed.mock.calls.map(([url])=>url)).toEqual([home,guide]);
});
