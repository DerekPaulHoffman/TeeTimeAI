// @vitest-environment node
import { expect, it, vi } from "vitest";
import { readMembershipNoteefy, readPlayGuideReader } from "./outdoor-play-guide-reader";
import { checkOutdoorSource } from "./outdoor-followup";
import { findPublicCalendar } from "./outdoor-public-calendar";
import { verifiedSheetIdentity } from "./outdoor-recovery";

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

const memberCourse={...course,name:"Town Golf Course",website:"https://town.example/",address:null};
const root=memberCourse.website,overview=root+"membership",rates=root+"tee-times/";
const name="<h1>Town Golf Course</h1>",entry=name+button("/membership","Membership");
const publicPlay=name+" Public play ";
const booking=publicPlay+button(note+"?date=2023-01-04");
const membershipSite=(main=entry,detail=booking,last=booking)=>vi.fn(async(finalUrl:string)=>{
  const html=new Map([[root,main],[overview,detail],[rates,last]]).get(finalUrl);
  if(!html)throw Error("Unexpected navigation");
  return {finalUrl,html};
});

const practice=" Putting green, practice facility and driving range.";
it.each([false,true])("checks the public calendar before renewing a practice finding (intermediate %s)",async via=>{
  const site=()=>membershipSite(entry+practice,via?publicPlay+button("/tee-times/"):booking);
  const read=site(),observe=vi.fn();
  expect(await checkOutdoorSource(memberCourse,async()=>false,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(observe).not.toHaveBeenCalled();
  expect(read.mock.calls.map(([url])=>url)).toEqual(via?[root,overview,rates]:[root,overview]);
  const expected={url:note,overview,source:via?rates:overview};
  expect(await readMembershipNoteefy(memberCourse,site())).toEqual(expected);
  expect(await readMembershipNoteefy(memberCourse,site(),expected)).toEqual(expected);
});
it.each([false,true])("does not renew a practice finding after a failed page read (intermediate %s)",async via=>{
  const read=membershipSite(entry+practice,via?publicPlay+button("/tee-times/"):"","");
  const observe=vi.fn();
  expect(await checkOutdoorSource(memberCourse,async()=>false,{read,observe})).toBe("SOURCE_UNAVAILABLE");
  expect(observe).not.toHaveBeenCalled();
  expect(read.mock.calls.map(([url])=>url)).toEqual(via?[root,overview,rates]:[root,overview]);
});
it("does not use an unconfirmed membership calendar or follow a sign-in or external route",async()=>{
  for(const detail of [name+" Members only "+button(note),publicPlay+button("/login"),
    publicPlay+button(note).replace("<a ","<a hidden "),booking+button(cps),
    booking.replace(name,"<h1>Other Golf Course</h1>")]) {
    const read=membershipSite(entry+practice,detail);
    expect(await checkOutdoorSource(memberCourse,async()=>false,{read})).not.toBe("CHECK_NEW_BOOKING_LINK");
    expect(read.mock.calls.map(([url])=>url)).toEqual([root,overview]);
  }
  for(const target of ["https://other.example/membership","/account","/membership/?login=1"]) {
    const read=membershipSite(entry.replace("/membership",target)+practice);
    expect(await checkOutdoorSource(memberCourse,async()=>false,{read})).toBe("PRACTICE_FACILITY");
    expect(read).toHaveBeenCalledTimes(1);
  }
});

it.each([false,true])("rechecks a public Noteefy membership link before a dated reader check (intermediate %s)",async via=>{
  const site=()=>membershipSite(entry,via?publicPlay+button("/tee-times/"):booking);
  expect(await checkOutdoorSource(memberCourse,async()=>false,{read:site()})).toBe("CHECK_NEW_BOOKING_LINK");
  const first=site(),fresh=site(),expected={url:note,overview,source:via?rates:overview};
  expect(await readMembershipNoteefy(memberCourse,first)).toEqual(expected);
  expect(await readMembershipNoteefy(memberCourse,fresh,expected)).toEqual(expected);
  for(const read of [first,fresh])
    expect(read.mock.calls.map(([url])=>url)).toEqual(via?[root,overview,rates]:[root,overview]);
  const bound={...memberCourse,family:"NOTEEFY",detectedBookingUrl:note};
  expect(await readMembershipNoteefy(bound,site())).toEqual(expected);
  const job=note+"?date=2027-04-10";
  const result={readerVersion:"noteefy-rendered-v1",status:"NO_AVAILABILITY",slots:[],pageUrl:job,pageTitle:bound.name};
  expect(verifiedSheetIdentity(bound,job,expected)).toBe(false);
  expect(verifiedSheetIdentity(bound,job,result)).toBe(true);
  expect(verifiedSheetIdentity(bound,job,{...result,pageTitle:"Other Course"})).toBe(false);
  expect(verifiedSheetIdentity(bound,job,{...result,pageUrl:note+"?date=2027-04-09"})).toBe(false);
});

it.each([
  ["private","Members only"],["hidden public notice","<span hidden>Public play</span>"],
  ["paused","Public play. Online reservations are paused."],["challenge","Public play. Checking your browser."],
  ["login","Public play"+button("/account","Sign in")],["other venue","Public play<h2>Other Golf Course</h2>"],
  ["second portal","Public play"+button(cps)],["unknown","Public play"+button("/other","Reserve Now")],
  ["hidden competitor","Public play<section hidden>"+button(cps)+"</section>"],
  ["framed calendar",'Public play<iframe src="'+cps+'"></iframe>'],
])("rejects %s on either membership page",async(_,content)=>{
  const page=name+content;
  expect(await readMembershipNoteefy(memberCourse,membershipSite(entry,page+button(note)))).toBeNull();
  const read=membershipSite(entry,page+button("/tee-times/"));
  expect(await readMembershipNoteefy(memberCourse,read)).toBeNull();
  expect(read.mock.calls.map(([url])=>url)).toEqual([root,overview]);
});

it("requires a single active public membership path from the current named home",async()=>{
  for(const main of [entry.replace(name,""),entry.replace("<a ","<a hidden "),entry.replace("<a ",'<a onclick="login()" '),
    entry.replace("/membership","https://other.example/membership"),entry+button("/tee-times/"),
    entry+button("/membership/","Membership"),entry+button("/member-login","Member login")]){
    const read=membershipSite(main);
    expect(await readMembershipNoteefy(memberCourse,read)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  }
  for(const markup of [button(note+"?date=2026-10-01&user=1"),button(note).replace("<a ","<a disabled "),
    button(note).replace("<a ",'<a aria-label="Members only" '),button(note).replace("<a ",'<a onclick="login()" '),
    button(note,"Waitlist"),button("/member-login/tee-times/"),button("/tee-times/?token=1")]){
    const read=membershipSite(entry,publicPlay+markup);
    expect(await readMembershipNoteefy(memberCourse,read)).toBeNull();
    expect(read.mock.calls.map(([url])=>url)).toEqual([root,overview]);
  }
});

it("drops a changed route, destination, denial or redirect on the independent confirmation",async()=>{
  const confirmed={url:note,overview,source:overview};
  const changed=note.replace("a222","b222");
  for(const read of [membershipSite(entry,publicPlay+button(changed)),membershipSite(entry,publicPlay+button("/tee-times/")),
    membershipSite(entry,publicPlay+button(cps)),membershipSite(entry,publicPlay+button(note)+" Members only")])
    expect(await readMembershipNoteefy(memberCourse,read,confirmed)).toBeNull();
  expect(await readMembershipNoteefy({...memberCourse,detectedBookingUrl:changed},membershipSite())).toBeNull();
  expect(await readMembershipNoteefy(memberCourse,async()=>{throw Error("Denied");},confirmed)).toBeNull();
  expect(await readMembershipNoteefy(memberCourse,async url=>url===root?{finalUrl:root,html:entry}:
    {finalUrl:root+"other",html:booking},confirmed)).toBeNull();
});

it.each([
  ["NOTEEFY",note,branded+button(note+"?date=2023-01-04")],
  ["CPS",cps,heading+button(cps)],
  ["CPS",cps,heading+button(cps,"Reserve a Tee Time")],
  ["TENFORE",ten,title+heading+button(ten,"Tee Times")],
])("hands the same %s guide calendar to the named reader without opening the provider %#",async(family,url,detail)=>{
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
