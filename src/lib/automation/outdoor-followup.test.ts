import {expect,it,vi} from "vitest";
import {balloonFiestaReview,balloonFiestaSeasonClosed,balloonFiestaSource,checkOutdoorSource,identityNotice,outdoorReadTarget,publicPlayGuide,publicPlayGuideStrategy} from "./outdoor-followup";
import {chooseOutdoorWork,recordOutdoorAttempt} from "./outdoor-recovery";
import {findNamedReader} from "./outdoor-calendar-verification";

const estates={name:"Tucson Estates Golf Course",address:"2500 S Western Way Cir, Tucson, AZ 85713, USA",
  website:"https://www.tucsonestates.com/"};
const association="https://engage.goenumerate.com/s/TucsonEstates/";
const residents="Tucson Estates Property Owners Association for owner/residents";
const publicButton='<a href="https://estates.cps.golf/">Book a Tee Time</a>';

it("does not call an unchanged public CPS button a new link after a reader failed to start",async()=>{
  const c={name:"Town Golf Course",address:"500 Central Ave, Hartford, CT 06103, USA",
    website:"https://town.example/",detectedBookingUrl:"https://town.cps.golf/"};
  const observe=vi.fn();
  const check=(host:string)=>checkOutdoorSource(c,async()=>false,{observe,
    read:async()=>({finalUrl:c.website,html:'<h1>Town Golf Course</h1><a href="https://'+host+'.cps.golf/">Book a Tee Time</a>'})});
  expect(await check("town")).toBe("READER_UNCONFIRMED");
  expect(await check("newtown")).toBe("CHECK_NEW_BOOKING_LINK");
  expect(observe).not.toHaveBeenCalled();
});

it("checks the current course home before renewing an owners association notice",async()=>{
  const html="<h1>"+estates.name+"</h1> Public tee times available. Private lessons available. "+publicButton;
  const read=vi.fn(async(url:string)=>url===estates.website?{html,finalUrl:url}:{html:residents,finalUrl:url});
  const observe=vi.fn();
  expect(await checkOutdoorSource(estates,async()=>false,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read.mock.calls).toEqual([[estates.website,estates.website]]);
  expect(observe).not.toHaveBeenCalled();
  expect(await findNamedReader(html,estates.website,estates.name,read)).toMatchObject({family:"CPS"});
  for(const restriction of [" Private club."," Members only."," Access denied."," Sign in required."])
    expect(await findNamedReader(html+restriction,estates.website,estates.name,read)).toBeNull();
});
it("accepts only the exact association redirect as evidence and never follows its provider",async()=>{
  const run=async(finalUrl:string,html= residents)=>{
    const observe=vi.fn(),read=vi.fn(async()=>({html,finalUrl}));
    const result=await checkOutdoorSource(estates,async()=>false,{read,observe});
    expect(read.mock.calls).toEqual([[estates.website,estates.website]]);
    return {result,observations:observe.mock.calls.map(c=>c[0])};
  };
  expect(await run(association)).toEqual({result:"RESIDENT_ASSOCIATION",
    observations:[{kind:"official",reason:"RESIDENT_ASSOCIATION",url:association}]});
  for(const url of [association+"login",association+"?next=portal","https://other.example.org/"])
    expect(await run(url)).toEqual({result:"SOURCE_UNAVAILABLE",observations:[]});
  expect((await run(association,residents+" "+publicButton)).observations).toEqual([]);
  expect((await run(estates.website,residents+" Public tee times available.")).observations).toEqual([]);
});

it("changes a municipal closure watch to walk-in play when only the restrooms remain closed",async()=>{
  const c={name:"Fort Snelling Golf Course",website:"https://www.minneapolisparks.org/golf/courses/fort_snelling_golf_club/",
    address:"5701 Leavenworth Ave, Fort Snelling, MN 55111, USA"};
  const check=async(hours:string,reason:string)=>{
    const html="<h1>Fort Snelling Golf Club</h1><p>Tee times are on a first come, first served basis.</p>"+
      "<h2>Hours</h2><p>"+hours+"</p><aside>Building repairs. Restrooms at Regional Park facilities are closed for the season</aside>";
    const observe=vi.fn(),read=vi.fn(async()=>({html,finalUrl:c.website}));
    expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe(reason);
    expect(observe).toHaveBeenCalledExactlyOnceWith({kind:"official",reason,url:c.website});
    expect(read).toHaveBeenCalledOnce();
  };
  await check("Closed for the season.","RECHECK_REOPENING");
  await check("Open for the season.","WALK_IN");
});

it("follows the exact course's play guide and rechecks for a new public tee sheet",async()=>{
  const c={name:"Pierce Park Greens",address:"5812 N Pierce Park Ln, Boise, ID 83714, USA",
    website:"https://www.pierceparkgreens.com/"};
  const guide=c.website+"play-a-round";
  expect(outdoorReadTarget(c).website).toBe(c.website);
  for(const patch of [{address:"wrong"},{name:"Another course"},{website:"https://different.example/"},
    {detectedBookingUrl:"https://booking.example/"}]){
    const changed={...c,...patch};
    expect(outdoorReadTarget(changed).website).toBe(changed.website);
    expect(publicPlayGuide(changed)).toBeNull();
  }
  const text="<h1>Pierce Park Greens</h1>Our course is a walk-on facility. No tee time required.";
  const observe=vi.fn();
  const test=(html:string,finalUrl=guide)=>checkOutdoorSource(c,async()=>false,{observe,read:async(url,site)=>{
    expect(site).toBe(c.website);
    if(url===c.website)return {html:'<h1>Pierce Park Greens</h1><a href="/play-a-round">Play a round</a><a href="https://lessons.uschedule.com/">Book lessons</a>Closed Christmas Day.',finalUrl:c.website};
    expect(url).toBe(guide);
    return {html,finalUrl};
  }});
  expect(await test(text)).toBe("WALK_IN");
  expect(observe).toHaveBeenCalledWith({kind:"official",reason:"WALK_IN",url:guide});
  expect(await test(text+'<a href="/times">Book a Tee Time</a>')).toBe("CHECK_NEW_BOOKING_LINK");
  expect(await test(text,c.website+"different-course")).toBe("SOURCE_UNAVAILABLE");
  await test("Other venue. No tee times needed.");
  expect(observe).toHaveBeenCalledTimes(1);
});

it("gives only the exact previous play-guide strategy one early reconsideration",()=>{
  const at=Date.parse("2026-12-26T12:00:00Z");
  const item={id:"pierce",name:"Pierce Park Greens",address:"5812 N Pierce Park Ln, Boise, ID 83714, USA",
    website:"https://www.pierceparkgreens.com/",cycle:1,family:"SOURCE_MISSING",detectedBookingUrl:null};
  const other={...item,id:"other",name:"Other Course",website:"https://other.example/"};
  const reports=[item,other].map(c=>({id:c.id,cycle:1,version:4,reason:"CHECK_WALK_IN",urls:[],checked:new Date(at).toISOString()}));
  const before=[{...item,strategyVersion:"public-play-home-v2"},other];
  const prior=Object.fromEntries(chooseOutdoorWork(before,reports,{},"stable",at).map(c=>
    [c.id,recordOutdoorAttempt(undefined,c.fingerprint,"WALK_IN",at)]));
  const after=[item,other].map(c=>({...c,strategyVersion:publicPlayGuide(c)?publicPlayGuideStrategy:undefined}));
  const picked=chooseOutdoorWork(after,reports,prior,"stable",at+1);
  expect(picked.map(c=>c.id)).toEqual([item.id]);
  prior[item.id]=recordOutdoorAttempt(prior[item.id],picked[0].fingerprint,"WALK_IN",at+1);
  expect(chooseOutdoorWork(after,reports,prior,"stable",at+2)).toEqual([]);
});

it("corroborates the current branded Pierce homepage and play-guide headings with their full visible address",async()=>{
  const c={name:"Pierce Park Greens",address:"5812 N Pierce Park Ln, Boise, ID 83714, USA",
    website:"https://www.pierceparkgreens.com/"};
  const guide=c.website+"play-a-round";
  const home='<title>Pierce Park Greens | Home of First Tee - Idaho</title><h1>Pierce Park Greens:</h1>'+
    '<h2>Boise’s Par 3 Golf Course and Driving Range</h2><a href="/play-a-round">Play a Round</a>'+
    '<a href="/lessons">Book a lesson</a><p>Walk on any day with no tee time needed.</p>';
  const detail='<title>Walk-On Golf in Boise, No Tee Times | Pierce Park Greens | Pierce Park Greens home of First Tee - Idaho</title>'+
    '<h1>Play a Round at Pierce Park Greens</h1><h2>Pierce Park Greens is a walk-on facility.</h2>'+
    '<p>Our course is a walk-on facility — no tee time required.</p>';
  const footer='<h3>Pierce Park Greens</h3><p>5812 N Pierce Park Ln. Boise, Idaho 83714</p>'+
    '<p>Holiday Closure: Thanksgiving Day &amp; December 24th-January 1st</p>';
  const observe=vi.fn(),read=vi.fn(async(finalUrl:string)=>({finalUrl,html:(finalUrl===c.website?home:detail)+footer}));
  expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("WALK_IN");
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,guide]);
  expect(observe).toHaveBeenCalledExactlyOnceWith({kind:"official",reason:"WALK_IN",url:guide});
  read.mockClear();observe.mockClear();
  read.mockResolvedValueOnce({finalUrl:c.website,html:home+footer+'<a href="https://new.cps.golf/">Book Tee Times</a>'});
  expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read).toHaveBeenCalledTimes(1);expect(observe).not.toHaveBeenCalled();
  for(const html of [home+footer.replace("5812","5813"),home+footer.replace("Boise","Nampa"),
    home+footer.replace("83714","83715"),home+footer.replace("<p>5812 N Pierce Park Ln. Boise, Idaho 83714</p>",""),
    home.replace("Pierce Park Greens |","Other Course |")+footer,
    home.replace("<h1>Pierce Park Greens:</h1>","<h1>Other Course</h1>")+footer]) {
    read.mockClear();observe.mockClear();read.mockResolvedValueOnce({finalUrl:c.website,html});
    expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("NO_CORROBORATED_VENUE");
    expect(read).toHaveBeenCalledTimes(1);expect(observe).not.toHaveBeenCalled();
  }
  for(const html of [detail+footer.replace("5812","5813"),detail.replace("| Pierce Park Greens |","| Other Course |")+footer]) {
    read.mockClear();observe.mockClear();
    read.mockResolvedValueOnce({finalUrl:c.website,html:home+footer}).mockResolvedValueOnce({finalUrl:guide,html});
    expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("NO_CORROBORATED_VENUE");
    expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,guide]);
    expect(observe).not.toHaveBeenCalled();
  }
});

it("requires a named private-course statement and the right street, without contrary public play",()=>{
  const c={name:"Reflection Ridge Golf Course",address:"7700 W Reflection Rd, Wichita, KS 67205, USA",website:"https://example.org/"};
  const text="Reflection Ridge Golf Club We are a private 6,659 Yard, 18-Hole, Par 72 championship golf course. 7700 W. Reflection Rd.";
  expect(identityNotice(c,text)).toBe("PRIVATE_CLUB_NOTICE");
  for(const other of [text.replace("Ridge","Lake"),text.replace("7700","7701"),text+" Public play on Fridays",
    text.replace("a private","a semi-private"),"Reflection Ridge Golf Club Private lessons available at 7700 W Reflection Rd"])
    expect(identityNotice(c,other)).toBeUndefined();
});

it("only follows a single public membership overview and stops when tee times reappear",async()=>{
  const c={name:"Loblolly Golf Course",address:"7407 Hill Terrace, Hobe Sound, FL 33455, USA",website:"https://example.org/"};
  const detail="Loblolly is a private, member-owned Club. 7407 SE Hill Terrace.";
  const test=async(links:string)=>{
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===c.website?links:detail}));
    const result=await checkOutdoorSource(c,async()=>false,{read});
    return {result,calls:read.mock.calls.length};
  };
  const membership='<a href="/membership">Membership</a>';
  expect(await test(membership)).toEqual({result:"PRIVATE_CLUB_NOTICE",calls:2});
  expect(await test(membership+'<a href="/times">Book Tee Times</a>')).toEqual({result:"CHECK_NEW_BOOKING_LINK",calls:1});
  for(const href of ["https://other.example/membership","/membership?join=1","/member-login","/account"])
    expect((await test(membership.replace("/membership",href))).calls).toBe(1);
});

it.each(["direct","intermediate","frame"])("hands a new public membership calendar to verification (%s)",async mode=>{
  const c={name:"Loblolly Golf Course",address:"7407 Hill Terrace, Hobe Sound, FL 33455, USA",website:"https://example.org/"};
  const calendar="https://loblolly.cps.golf/",observe=vi.fn();
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===c.website?
    '<a href="/membership">Membership</a>':finalUrl===c.website+"membership"?
      'Loblolly is a private, member-owned Club. 7407 SE Hill Terrace.'+
      (mode==="frame"?`<iframe src="${calendar}"></iframe>`:
        `<a href="${mode==="direct"?calendar:"/tee-times/"}">Book Tee Times</a>`):
      `<a href="${calendar}">Book Tee Times</a>`}));
  expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read.mock.calls.map(x=>x[0])).toEqual(mode==="intermediate"?
    [c.website,c.website+"membership",c.website+"tee-times/"]:[c.website,c.website+"membership"]);
  expect(observe).not.toHaveBeenCalled();
});

it("bounds membership follow-up and rejects competing or login-only calendars",async()=>{
  const c={name:"Loblolly Golf Course",address:"7407 Hill Terrace, Hobe Sound, FL 33455, USA",website:"https://example.org/"};
  const calendar="https://loblolly.cps.golf/";
  for(const links of [`<a href="${calendar}">Book Tee Times</a><a href="https://other.cps.golf/">Book Tee Times</a>`,
    '<a href="/member-login/tee-times/">Book Tee Times</a>',
    '<a href="https://provider.example/sign-in">Book Tee Times</a>',
    '<a href="/tee-times/?token=secret">Book Tee Times</a>']) {
    const observe=vi.fn(),read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===c.website?
      '<a href="/membership">Membership</a>':
      'Loblolly is a private, member-owned Club. 7407 SE Hill Terrace.'+links}));
    expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("NEEDS_RENDERED_REVIEW");
    expect(read).toHaveBeenCalledTimes(2);expect(observe).not.toHaveBeenCalled();
  }
  const observe=vi.fn(),read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===c.website?
    '<a href="/membership">Membership</a>':finalUrl===c.website+"membership"?
    '<a href="/tee-times/">Book Tee Times</a>':finalUrl===c.website+"tee-times/"?
    '<a href="/online-tee-times/">Online Tee Times</a>':`<a href="${calendar}">Book Tee Times</a>`}));
  expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("NEEDS_RENDERED_REVIEW");
  expect(read.mock.calls.map(x=>x[0])).toEqual([c.website,c.website+"membership",c.website+"tee-times/"]);
  expect(observe).not.toHaveBeenCalled();
});

it("does not renew practice-only evidence when the official page also describes public physical golf",async()=>{
  const c={name:"Golf Learning Center",address:null,website:"https://example.org/"};
  const practice="Golf Learning Center has a putting green, practice facility and driving range. ";
  for(const text of ["Our 9-hole golf course is open to the public.","Our public 18-hole golf course welcomes visitors.",
    "Our 18-hole championship golf course offers daily-fee play."]) {
    const observe=vi.fn(),read=vi.fn(async(finalUrl:string)=>({finalUrl,html:practice+text}));
    expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("NEEDS_RENDERED_REVIEW");
    expect(read).toHaveBeenCalledTimes(1);expect(observe).not.toHaveBeenCalled();
  }
  for(const text of ["Public lessons available.","Our 18-hole putting course is open to the public.",
    "Our 9-hole golf course is private."]) {
    const observe=vi.fn();
    expect(await checkOutdoorSource(c,async()=>false,{observe,read:async finalUrl=>({finalUrl,html:practice+text})}))
      .toBe("PRACTICE_FACILITY");
    expect(observe).toHaveBeenCalledWith({kind:"official",reason:"PRACTICE_FACILITY",url:c.website});
  }
});

it.each(["book-tee-times","golf-reservations"])("checks a single course's named %s page before renewing a package listing",async path=>{
  const c={...estates,website:"https://example.org/"};
  const label="Golf packages • Lodging • 67 courses • Course guide";
  const heading="<h1>"+c.name+"</h1>";
  const offer=heading+" Public tee times available. ";
  const next=c.website+path+"/";
  const button='<a href="'+next+'">Book a Tee Time</a>';
  const check=async(home:string,detail:string)=>{
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===c.website?home:detail}));
    const result=await checkOutdoorSource(c,async()=>false,{read});
    expect(read.mock.calls.every(([url])=>url===c.website || url===next)).toBe(true);
    return result;
  };
  expect(await check(offer+label+button,offer+publicButton)).toBe("CHECK_NEW_BOOKING_LINK");
  for(const other of [publicButton,offer+publicButton+" Residents only",offer+publicButton.replace("<a ","<a hidden "),
    offer+publicButton+publicButton.replace("estates","other"),offer+label+publicButton])
    expect(await check(offer+label+button,other)).not.toBe("CHECK_NEW_BOOKING_LINK");
  expect(await check(label+button,offer+publicButton)).toBe("PACKAGE_DIRECTORY");
});

it("rechecks multi-course listings and practice sites when the same address changes purpose",async()=>{
  const c={name:"Golf site",address:null,website:"https://example.org/"};
  const source=(html:string)=>checkOutdoorSource(c,async()=>false,{read:async finalUrl=>({html,finalUrl})});
  expect(await source("Golf packages • Lodging • 67 courses • Course guide")).toBe("PACKAGE_DIRECTORY");
  expect(await source('Golf packages • Lodging • 67 courses • Course guide <a href="/book-online/">Book tee times</a>'))
    .toBe("PACKAGE_DIRECTORY");
  expect(await source("Learning center • 18-hole putting course and driving range")).toBe("PRACTICE_FACILITY");
  expect(await source("Property owners association for owner/residents")).toBe("RESIDENT_ASSOCIATION");
  expect(await source('Golf packages <a href="/times">Book Tee Times</a>')).toBe("CHECK_NEW_BOOKING_LINK");
});

it.each(["Golf packages • Lodging • 67 courses • Course guide",
  "Learning center • 18-hole putting course and driving range",
  "Property owners association for owner/residents",
  "Reflection Ridge Golf Club is a private golf course. 7700 W Reflection Rd."])(
  "checks a new rates page before renewing an identity finding for %s",async text=>{
    const c={name:"Reflection Ridge Golf Course",address:"7700 W Reflection Rd, Wichita, KS 67205, USA",website:"https://ridge.example.org/"};
    const rates=c.website+"daily-rates-and-tee-times/";
    const observe=vi.fn();
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Reflection Ridge Golf Course</h1>'+
      (finalUrl===rates?'<a href="https://reflection-ridge.book.teeitup.com/?course=42">Check openings</a>':
      text+'<a href="'+rates+'">Daily Rates &amp; Online Tee Times</a>')}));
    expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
    expect(read.mock.calls.map(x=>x[0])).toEqual([c.website,rates]);
    expect(observe).not.toHaveBeenCalled();
  });

it("follows current Pineville home navigation before the saved practice overview",async()=>{
  const c={name:"The Effortless Golf Center",address:"Pineville, NC 28134, USA",website:"https://firstteegreatercharlotte.org/"};
  const detail=c.website+"about-the-pine/";
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===detail?
    'Pineville learning center with a driving range and putting green':'<a href="/about-the-pine/">About The Pine</a>'}));
  expect(await checkOutdoorSource(c,async()=>false,{read})).toBe("PRACTICE_FACILITY");
  expect(read.mock.calls.map(x=>x[0])).toEqual([c.website,detail]);
  read.mockClear().mockResolvedValueOnce({finalUrl:c.website,html:'<a href="https://pine.cps.golf/">Book Tee Times</a>'});
  expect(await checkOutdoorSource(c,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(["/member-login/tee-times/","/checkout/tee-times/","/tee-times/?token=private",
  "/tee-times/#pay","https://other.example.org/tee-times/"])("does not pursue unsafe or competing rates links %s",async link=>{
  const c={name:"Club",address:null,website:"https://ridge.example.org/"};
  const observe=vi.fn(),read=vi.fn(async(finalUrl:string)=>({finalUrl,html:
    'Golf packages • Lodging • 67 courses • Course guide <a href="'+link+'">Daily Rates and Tee Times</a>'}));
  expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("NEEDS_RENDERED_REVIEW");
  expect(read).toHaveBeenCalledTimes(1);
  expect(observe).not.toHaveBeenCalled();
});

const venue={name:"Latah Creek Golf Course",website:"https://www.spokanecounty.org/1141/Hangman-Valley",
  address:"2210 E Hangman Valley Rd, Spokane, WA 99223, USA"};
const portal="https://spokanecounty.szenconnect.com/";
const balloon={name:"Golf & Event Center at Balloon Fiesta Park",address:"9401 Balloon Museum Dr NE, Albuquerque, NM 87113, USA",
  website:"http://www.cabq.gov/golf/golf-training-center"};
const closure="Fall/Winter 2026-2027 | November 1 to March 31 CLOSED For our golf customers seeking alternatives";
const cityHeading='<h1 class="documentFirstHeading">Golf Center at Balloon Fiesta Park</h1>';
const cityCalendar="https://golf-event-center-at-balloon-fiesta-park.book.teeitup.com/?course=41";
const cityButton='<a href="'+cityCalendar+'">Book a Tee Time</a>';
const winter=new Date("2026-12-24T12:00Z");
function seasonalCheck(html:string) {
  const page={html,finalUrl:balloonFiestaSource(balloon)!};
  const observe=vi.fn(),read=vi.fn(async()=>page);
  return {review:balloonFiestaReview(balloon,page,winter),observe,read,
    check:()=>checkOutdoorSource(balloon,async()=>false,{read,observe,now:()=>winter})};
}
it.each([closure,"Closed for the season","Online reservations are temporarily unavailable","Tee times are paused"])(
  "attributes the visible city notice before considering other booking links (%s)",async notice=>{
    for(const button of ["",cityButton]) {
      const {review,observe,check,read}=seasonalCheck(cityHeading+"<p>"+notice+"</p>"+button);
      expect(review).toEqual({kind:"closed"});
      expect(await check()).toBe("RECHECK_REOPENING");
      expect(observe).toHaveBeenCalledExactlyOnceWith({kind:"official",reason:"RECHECK_REOPENING",url:balloonFiestaSource(balloon)});
      expect(read).toHaveBeenCalledOnce();
    }
  });
it.each(["","<h1>Other Course</h1>",cityHeading+"<h1>Other Course</h1>",'<div hidden>'+cityHeading+'</div>',
  '<div class="d-none">'+cityHeading+'</div>'])("requires the visible reviewed city heading for a closure (%s)",async heading=>{
  const {review,observe,check}=seasonalCheck(heading+"<p>"+closure+"</p>"+cityButton);
  expect(review).toBeNull();
  expect(await check()).toBe("NO_CORROBORATED_VENUE");
  expect(observe).not.toHaveBeenCalled();
});
it.each(["hidden","inert",'aria-hidden="TRUE"','class="panel d-none"','style="display: none"',
  'style="visibility:hidden"','style="opacity:0 !important"'])("ignores a hidden seasonal panel on reopening (%s)",async hidden=>{
  const html=cityHeading+"<aside "+hidden+"><p>"+closure+"</p><p>Closed for the season</p>"+
    cityButton.replace("course=41","course=99")+"</aside><p>Visitors welcome.</p>";
  const {review,observe,check}=seasonalCheck(html+cityButton);
  expect(review).toMatchObject({kind:"review",facts:{links:[{url:cityCalendar}],text:expect.not.stringMatching(/closed|winter/iu)}});
  expect(await check()).toBe("CHECK_NEW_BOOKING_LINK");
  expect(observe).not.toHaveBeenCalled();
  const noLink=seasonalCheck(html);
  expect(await noLink.check()).toBe("NO_VERIFIED_CALENDAR");
  expect(noLink.observe).not.toHaveBeenCalled();
});
it("reads the exact verified Balloon Fiesta source and prioritizes its current dated closure over generic booking links",async()=>{
  const official=balloonFiestaSource(balloon)!;
  expect(outdoorReadTarget(balloon).website).toBe(official);
  expect(outdoorReadTarget({...balloon,detectedBookingUrl:"https://other.example/"}).website).toBe(balloon.website);
  expect(balloon.website).toBe("http://www.cabq.gov/golf/golf-training-center");
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:`<h1>Golf &amp; Event Center at Balloon Fiesta Park</h1><p>${closure}</p><a href="https://calendar.example/">Book Tee Times</a>`}));
  expect(await checkOutdoorSource(balloon,async()=>false,{read,now:()=>new Date("2026-12-24T12:00Z")})).toBe("RECHECK_REOPENING");
  expect(read).toHaveBeenCalledExactlyOnceWith(official,official);
  expect(await checkOutdoorSource(balloon,async()=>false,{read,now:()=>new Date("2027-04-01T12:00Z")})).toBe("CHECK_NEW_BOOKING_LINK");
  const redirect=async()=>({finalUrl:"https://www.cabq.gov/golf/",html:'<a href="https://calendar.example/">Book Tee Times</a>'});
  expect(await checkOutdoorSource(balloon,async()=>false,{read:redirect})).toBe("SOURCE_UNAVAILABLE");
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
    expect(outdoorReadTarget({...balloon,...change}).website).toBe(change.website??balloon.website);
    expect(balloonFiestaSeasonClosed({...balloon,...change},closure,new Date("2026-12-24T12:00Z"))).toBe(false);
  }
  expect(balloonFiestaSeasonClosed(balloon,closure.replace("2026-2027","2025-2026"),new Date("2026-12-24T12:00Z"))).toBe(false);
  const read=async(finalUrl:string)=>({finalUrl,html:cityHeading+'<a href="https://calendar.example/">Book Tee Times</a>'});
  expect(await checkOutdoorSource(balloon,async()=>false,{read,now:()=>new Date("2026-12-24T12:00Z")})).toBe("CHECK_NEW_BOOKING_LINK");
});
it("discovers a replacement official county link without fetching it or the obsolete portal",async()=>{
  const publicFetch=vi.fn(async()=>{throw Error("No provider reads expected");});
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl.endsWith("/tee-times")?
    '<a href="https://new.cps.golf/">Book Tee Times</a>':'<h1>Latah Creek Golf Course</h1><a href="/tee-times">Book Tee Times</a>'}));
  expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read).toHaveBeenCalledTimes(2);expect(publicFetch).not.toHaveBeenCalled();
});
it.each([false,true])("recognizes the same passive public calendar on the initial or child county page (%s)",async child=>{
  const calendar="https://bookateetime.teequest.com/course/42",observe=vi.fn();
  const publicFetch=vi.fn(async()=>{throw Error("No provider reads expected");});
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Latah Creek Golf Course</h1>'+
    (child&&!finalUrl.endsWith("/tee-times")?'<a href="/tee-times">Book Tee Times</a>':
    `<iframe src="${calendar}"></iframe><iframe src="https://assets.example/tee-times/script"></iframe>`)}));
  expect(await checkOutdoorSource(venue,async()=>false,{read,observe,publicFetch})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read).toHaveBeenCalledTimes(child?2:1);expect(publicFetch).not.toHaveBeenCalled();
  expect(observe).not.toHaveBeenCalled();
});
it("rejects conflicting initial calendars and never reads unsafe or unknown embedded destinations",async()=>{
  const calendar="https://bookateetime.teequest.com/course/42";
  const publicFetch=vi.fn(async()=>{throw Error("No provider reads expected");});
  for(const frame of [calendar,"https://other.cps.golf/"]) {
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:`<h1>Latah Creek</h1><a href="${portal}">Book Tee Times</a><iframe src="${frame}"></iframe>`}));
    expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("NEEDS_RENDERED_REVIEW");
    expect(read).toHaveBeenCalledTimes(1);
  }
  for(const frame of ["https://assets.example/tee-times/","https://bookateetime.teequest.com/course/42?token=secret",
    "https://user:pass@bookateetime.teequest.com/course/42","http://127.0.0.1/tee-times/",
    "https://bookateetime.teequest.com/account/tee-times/"]) {
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:`<h1>Latah Creek</h1><iframe src="${frame}"></iframe>`}));
    expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).not.toBe("CHECK_NEW_BOOKING_LINK");
    expect(read).toHaveBeenCalledTimes(1);
  }
  expect(publicFetch).not.toHaveBeenCalled();
});
it("checks one public membership route before renewing a phone-only finding",async()=>{
  const c={name:"Town Golf Course",address:null,website:"https://town.example/"};
  const heading="<h1>Town Golf Course</h1>",phone='<a href="tel:5555551212">Tee Times</a>';
  const home=heading+" Call for tee times. "+phone+'<a href="/membership/">Membership</a>';
  const calendar='<a href="https://town.cps.golf/">Book a Tee Time</a>';
  const publicPage=heading+" Public play "+phone;
  async function check(html:string,reason:string,menu=home,paths=["membership/"]) {
    const observe=vi.fn();
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===c.website?menu:
      finalUrl===c.website+"membership/"?html:publicPage+calendar}));
    expect(await checkOutdoorSource(c,async()=>false,{read,observe}),html).toBe(reason);
    expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,...paths.map(path=>c.website+path)]);
    if(reason==="PHONE")expect(observe).toHaveBeenCalledExactlyOnceWith({kind:"official",reason,url:c.website});
    else expect(observe).not.toHaveBeenCalled();
  }
  await check(publicPage+calendar,"CHECK_NEW_BOOKING_LINK");
  await check(publicPage+'<a href="/tee-times/">Tee Times</a>',"CHECK_NEW_BOOKING_LINK",home,["membership/","tee-times/"]);
  await check(publicPage+calendar+'<a href="https://other.cps.golf/">Book Tee Times</a>',"NEEDS_RENDERED_REVIEW");
  for(const html of [publicPage,heading+" Members only "+calendar,publicPage+"<div hidden>"+calendar+"</div>",
    publicPage+'<a href="/login">Tee Times</a>'])await check(html,"PHONE");
  for(const href of ["/member-login","/membership/?join=1","https://elsewhere.example/membership/"])
    await check(publicPage+calendar,"PHONE",home.replace("/membership/",href),[]);
});
it("keeps phone-only unless the current official page supplies a safe recognized calendar",async()=>{
  const c={name:"Town Golf Course",address:null,website:"https://town.example/"};
  for(const frame of ["","https://assets.example/tee-times/","https://town.cps.golf/"]) {
    const observe=vi.fn(),read=vi.fn(async(finalUrl:string)=>({finalUrl,html:
      '<h1>Town Golf Course</h1><p>Please call us for tee times.</p><a href="tel:123">Book Tee Times</a>'+
      (frame?`<iframe src="${frame}"></iframe>`:"")}));
    expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe(
      frame==="https://town.cps.golf/"?"CHECK_NEW_BOOKING_LINK":"PHONE");
    expect(read).toHaveBeenCalledTimes(1);
    if(frame==="https://town.cps.golf/")expect(observe).not.toHaveBeenCalled();
    else expect(observe).toHaveBeenCalledWith({kind:"official",reason:"PHONE",url:c.website});
  }
});
it("checks the portal only while the named official page still links it",async()=>{
  const publicFetch=vi.fn(async()=>new Response("missing",{status:404}));
  const read=async(finalUrl:string)=>({finalUrl,html:`<h1>Latah Creek</h1><a href="${portal}">Book Tee Times</a>`});
  expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("COUNTY_BOOKING_404");
  expect(publicFetch).toHaveBeenCalledTimes(1);expect(publicFetch).toHaveBeenCalledWith(portal,expect.objectContaining({redirect:"manual"}));
});
it("does not renew a stale county 404 when the official page failed, moved or advertises multiple choices",async()=>{
  const publicFetch=vi.fn(async()=>new Response(null,{status:404})), observe=vi.fn();
  const link=`<a href="${portal}">Book Tee Times</a>`;
  for(const mode of ["failed","moved","unnamed","competing"]){
    const read=async(url:string)=>{
      if(mode==="failed")throw Error("unavailable");
      return {finalUrl:mode==="moved"?url+"/other":url,html:(mode==="unnamed"?"":"<h1>Latah Creek</h1>")+link+
        (mode==="competing"?'<a href="https://new.cps.golf/">Check openings</a>':"")};
    };
    expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch,observe}))
      .toBe(mode==="competing"?"NEEDS_RENDERED_REVIEW":"SOURCE_UNAVAILABLE");
  }
  expect(publicFetch).not.toHaveBeenCalled();
  expect(observe).not.toHaveBeenCalled();
});
it("does not keep probing a portal removed by the current official course page",async()=>{
  const publicFetch=vi.fn(async()=>{throw Error("Obsolete source must not be read");});
  const read=async(finalUrl:string)=>({finalUrl,html:'<h1>Latah Creek Golf Course</h1><p>Please call us for tee times.</p>'});
  expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("PHONE");
  expect(publicFetch).not.toHaveBeenCalled();
});
it("keeps sign-in changes distinct from a public calendar",async()=>{
  const publicFetch=vi.fn(async()=>{throw Error("Login must not be read");});
  const read=async(finalUrl:string)=>({finalUrl,html:'<h1>Latah Creek</h1><a href="https://provider.example/sign-in">Book Tee Times</a>'});
  expect(await checkOutdoorSource(venue,async()=>false,{read,publicFetch})).toBe("SIGN_IN_LINK");
  expect(publicFetch).not.toHaveBeenCalled();
});
