import { expect, it, vi } from "vitest";
import { checkOutdoorSource } from "./outdoor-followup";
import { currentSignInRead, readDetailsNoteefy, signInSourceReport } from "./outdoor-login-calendar";
import { outdoorEvidenceObservation, outdoorReviewLeads } from "./outdoor-review-leads";
import { matchesScheduledCalendar, readCandidateCalendar } from "./outdoor-public-calendar";

type Db=Parameters<typeof readCandidateCalendar>[0];
const now=new Date("2026-12-28T16:00:00Z");
const login="https://www.driverpos.io/fixture/sign-in";
const sheet="https://blank-golf.book.teeitup.com/?course=41";
const site="https://golfblank.com/";
const detail=site+"course-details/";
const c={
  id:"course",incidentId:"incident",revision:9,cycle:2,updatedAt:new Date(+now-10000),
  website:"https://www.golfblank.com/",family:"www.driverpos.io",detectedBookingUrl:login,loginReview:true,
  name:"A.H. Blank Golf Course",address:"808 County Line Rd, Des Moines, IA 50320, USA",
  timeZone:"America/Chicago",incidentStatus:"NEEDS_HUMAN" as const,
};
const facility={id:41,name:c.name,address:c.address,timeZone:c.timeZone};
const address="808 County Line Road, Des Moines, Iowa";
const button=(url:string,label="Book a Tee Time")=>'<a href="'+url+'">'+label+'</a>';
const homepage="<h1>Welcome to The Blank Golf Course</h1>"+address+button(detail,"Course Details");
const details="<h3>Blank Golf Course</h3>"+address;
const pages=(home=homepage+button(login),child=details+button(sheet))=>vi.fn(async(url:string)=>{
  if(url===c.website)return {finalUrl:site,html:home};
  if(url===detail)return {finalUrl:url,html:child};
  throw Error("unexpected public read");
});
const directory=()=>vi.fn(async()=>Response.json([facility]));

const rates=site+"daily-rates-and-tee-times/";
const ratesLink=button(rates,"Daily Rates &amp; Online Tee Times");
const pricesTab=detail+"?tab=Rates",pricesControl=button(pricesTab,"Rates");
function courseTabs(prices:string,home=homepage+button(login)+pricesControl,
    child=details+button(login)+pricesControl,finalUrl=pricesTab) {
  const primary=pages(home,child);
  return vi.fn(async(url:string)=>url===pricesTab?{html:prices,finalUrl}:primary(url));
}

it.each([true,false])("looks for a new public facility on the official Rates tab, saved sign-in %s",async saved=>{
  const course=saved?c:{...c,family:"SOURCE_MISSING",detectedBookingUrl:null};
  const read=courseTabs(details+pricesControl+button(sheet)),provider=directory();
  expect(await signInSourceReport(course,vi.fn(),read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
  expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(await readCandidateCalendar({} as Db,course,now,read,provider)).toMatchObject({
    signInReviewAt:now,sheet:{metadata:{bookingBaseUrl:sheet,facilityIds:[41]}}});
  expect(read.mock.calls.map(([url])=>url)).toEqual(Array(3).fill([c.website,detail,pricesTab]).flat());
  expect(provider).toHaveBeenCalledOnce();
});
it("checks the named Rates tab once without opening sign-in, account, policy or checkout links",async()=>{
  const nav=pricesControl+button(detail+"?tab=Tee_Time_Policies","Tee Time Policies")+button(login);
  const read=courseTabs(details+nav,homepage+nav,details+nav);
  expect(await signInSourceReport(c,vi.fn(),read)).toEqual({reason:"SIGN_IN_LINK",urls:[]});
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail,pricesTab]);
  for(const bad of [pricesTab+"&redirect=checkout",pricesTab+"#login",pricesTab.replace("golfblank","other"),
      pricesTab.replace("Rates","Members"),pricesTab.replace("https:","http:")]) {
    const dirty=button(bad,"Rates")+button(login);
    const invalid=courseTabs(details+button(sheet),homepage+dirty,details+dirty);
    expect((await signInSourceReport(c,vi.fn(),invalid))?.urls).toEqual([]);
    expect(invalid.mock.calls.every(([url])=>url===c.website||url===detail)).toBe(true);
  }
});
it("rejects unsafe or conflicting rate tabs before requesting a facility",async()=>{
  const provider=directory(),publicTab=details+button(sheet);
  for(const read of [courseTabs(publicTab,undefined,undefined,pricesTab+"#changed"),
    courseTabs(publicTab.replace("808","1808")),courseTabs(publicTab+"Sign in required"),
    courseTabs(publicTab+button(sheet+"2")),courseTabs(publicTab+button(login.replace("fixture","other"))),
    courseTabs(publicTab,homepage+button(login)+pricesControl+ratesLink),
    courseTabs(details+button(login),homepage+pricesControl+button(sheet)+button(login)),
    ...['onclick="cancel()"','download','aria-label="Members only"','title="Sign in"'].map(attr=>
      courseTabs(publicTab,homepage+button(login)+pricesControl.replace("<a ","<a "+attr+" ")))]) {
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  }
  expect(provider).not.toHaveBeenCalled();
});
it("requires agreement across home, details and a linked Rates tab before replacing a retired login",async()=>{
  const calendar="https://booking.noteefy.app/e/00112233-4455-4677-8899-aabbccddeeff";
  const course={...c,humanReviewReason:"SOURCE_UNVERIFIED"};
  const control=pricesControl+button(calendar);
  for(const extra of ["",button(login),button(calendar.replace("0011","1111")),"Verification required. Access denied"]) {
    const read=courseTabs(details+control+extra,homepage+control,details+control);
    expect(await readDetailsNoteefy(course,read)).toEqual(extra?null:{url:calendar,source:site});
    expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail,pricesTab]);
  }
});

function publicPages(home:string,child:string,prices:string,finalRates=rates) {
  const source=pages(home,child);
  return vi.fn(async(url:string)=>url===rates?{finalUrl:finalRates,html:prices}:source(url));
}

it.each(["Please verify you are a human","Security verification","Request blocked","Login required",
  "Members only",button("https://other.example/reserve","Reserve Now"),button("https://other.example","Book Online Here")])(
  "stops public replacement at the first visible conflict on any page (%s)",async conflict=>{
    for(const stop of [0,1,2]){
      const html=[homepage+button(login),details+ratesLink,details+button(sheet)];
      html[stop]+=" "+conflict;
      const read=publicPages(html[0],html[1],html[2]),provider=directory();
      expect(await signInSourceReport(c,vi.fn(),read)).toEqual({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
      expect(await checkOutdoorSource(c,async()=>false,{read})).toBe("NEEDS_RENDERED_REVIEW");
      expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
      expect(read.mock.calls.map(([url])=>url)).toEqual(Array(3).fill([c.website,detail,rates].slice(0,stop+1)).flat());
      expect(provider).not.toHaveBeenCalled();
    }
  });

it.each(["Rates &amp; Tee Times","Rates and Online Tee Times"])("follows the official %s tab next to sign-in",async label=>{
  const tab=button(rates,label);
  const unrelated='<a href="/members/" aria-label="Member sign in">Members</a>';
  for(const course of [c,{...c,family:"SOURCE_MISSING",detectedBookingUrl:null}]) {
    const read=publicPages(homepage+button(login)+unrelated,details+tab,details+tab+button(sheet));
    const provider=directory();
    expect(await signInSourceReport(course,vi.fn(),read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
    expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
    expect(await readCandidateCalendar({} as Db,course,now,read,provider)).toMatchObject({
      signInReviewAt:now,sheet:{metadata:{bookingBaseUrl:sheet,facilityIds:[41]}}});
    expect(read.mock.calls.map(([url])=>url)).toEqual(Array(3).fill([c.website,detail,rates]).flat());
    expect(provider).toHaveBeenCalledOnce();
  }
});

it.each(["download",'onclick="return false;"','aria-label="Residents only"',
  'aria-label="Sign in to book"','title="Login required"','class="is-disabled"',
  'style="pointer-events:none"'])("rejects a restricted rates or calendar control with %s",async attr=>{
  const restrict=(link:string)=>link.replace("<a ","<a "+attr+" ");
  const provider=directory();
  for(const [tab,booking] of [[restrict(ratesLink),button(sheet)],[ratesLink,restrict(button(sheet))]]) {
    const read=publicPages(homepage+button(login),details+tab,details+booking);
    expect((await signInSourceReport(c,vi.fn(),read))?.urls).toEqual([]);
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
    expect(read.mock.calls.some(([url])=>url===login)).toBe(false);
  }
  expect(provider).not.toHaveBeenCalled();
});

it("rejects a short rates label on an unsafe route or a second unconfirmed calendar",async()=>{
  const provider=directory(),tab=(url:string)=>button(url,"Rates &amp; Tee Times");
  for(const url of [site+"members/tee-times/",rates+"?venue=2","https://other.example/tee-times/"]) {
    const read=publicPages(homepage+button(login),details+tab(url)+button(sheet),details+button(sheet));
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
    expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail]);
  }
  for(const prices of [details+button(sheet+"2"),details.replace("808","1808")+button(sheet)]) {
    const read=publicPages(homepage+button(login),details+tab(rates)+button(sheet),prices);
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  }
  expect(provider).not.toHaveBeenCalled();
});

it.each(["home","details","both"])("verifies a shared public button beside rates navigation on %s",async where=>{
  const link=ratesLink+button(sheet);
  const home=homepage+button(login)+(where==="details"?"":link);
  const child=details+button(login)+(where==="home"?"":link);
  const read=publicPages(home,child,details+ratesLink+button(sheet)),provider=directory();
  expect(await signInSourceReport(c,vi.fn(),read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail,rates]);
  read.mockClear();
  expect(await checkOutdoorSource(c,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail,rates]);
  read.mockClear();
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toMatchObject({
    signInReviewAt:now,sheet:{metadata:{bookingBaseUrl:sheet,facilityIds:[41]}}});
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail,rates]);
  expect(provider).toHaveBeenCalledOnce();
});
it("never promotes a competing or unconfirmed public button beside rates navigation",async()=>{
  const home=homepage+button(login)+ratesLink+button(sheet),provider=directory();
  for(const prices of ["",button(login),button(sheet+"2"),button(sheet,"Members only"),
    "<div hidden>"+button(sheet)+"</div>",button(sheet)+"Access denied",button(sheet)+button(site+"tee-times/")]){
    const read=publicPages(home,details+button(login),details+ratesLink+prices);
    expect(await signInSourceReport(c,vi.fn(),read)).toEqual({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  }
  expect(provider).not.toHaveBeenCalled();
});

it.each([true,false])("rechecks named details and a linked public rates page with a saved sign-in %s",async saved=>{
  const course=saved?c:{...c,family:"SOURCE_MISSING",detectedBookingUrl:null};
  const home=homepage.replace(address,"")+button(login)+(saved?ratesLink:"");
  const read=publicPages(home,details+button(login)+ratesLink,details+ratesLink+button(sheet));
  const observe=vi.fn(),provider=directory();
  const expected=[c.website,detail,rates];
  expect(await signInSourceReport(course,observe,read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
  expect(observe).toHaveBeenCalledTimes(3);
  expect(read.mock.calls.map(([url])=>url)).toEqual(expected);
  read.mockClear();
  expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(read.mock.calls.map(([url])=>url)).toEqual(expected);
  read.mockClear();
  expect(await readCandidateCalendar({} as Db,course,now,read,provider)).toMatchObject({
    signInReviewAt:now,sheet:{metadata:{bookingBaseUrl:sheet,facilityIds:[41]}}});
  expect(read.mock.calls.map(([url])=>url)).toEqual(expected);
  expect(provider).toHaveBeenCalledOnce();
  provider.mockResolvedValueOnce(Response.json([{...facility,address:"123 Another Street"}]));
  expect(await readCandidateCalendar({} as Db,course,now,read,provider)).toBeNull();
});

it("does not let a rates page override missing identity, restricted access or a competing sheet",async()=>{
  const home=homepage+button(login)+ratesLink,provider=directory();
  for(const read of [
    publicPages(home,details,details.replace("Blank","Other")+button(sheet)),
    publicPages(home,details,details.replace("808","1808")+button(sheet)),
    publicPages(home,details,details.replace(address,"")+button(sheet)),
    publicPages(home,details,details+button(sheet)+"Verify you are human"),
    publicPages(home,details,details+button(sheet)+"Online reservations temporarily suspended"),
    publicPages(home,details,details+button(sheet,"Members only")),
    publicPages(home,details,details+button(login.replace("fixture","other"))+button(sheet)),
    publicPages(home,details,details+button(sheet)+button(site+"tee-times/")),
    publicPages(home,details,details+ratesLink+button(rates,"Members only")+button(sheet)),
    publicPages(home,details+button(sheet+"2"),details+button(sheet)),
    publicPages(home,details,details+button(sheet),site+"account/"),
  ]) {
    expect(await signInSourceReport(c,vi.fn(),read)).toEqual({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
    expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail,rates,c.website,detail,rates]);
  }
  expect(provider).not.toHaveBeenCalled();
});

it("stops before an unsafe, hidden or conflicting second public page",async()=>{
  const provider=directory();
  for(const [home,child] of [
    [homepage+ratesLink,details.replace("808","1808")],
    [homepage+ratesLink,details+button(site+"tee-times/")],
    [homepage,details+button(rates+"?token=1")],
    [homepage,details+button(rates+"#login")],
    [homepage,details+button("https://other.example/tee-times/")],
    [homepage,details+button(site+"account/tee-times/")],
    [homepage,details+ratesLink+button(rates,"Members only")],
    [homepage,details+"<div hidden>"+ratesLink+"</div>"],
    [homepage,details+'<iframe src="'+rates+'"></iframe>'],
  ]) {
    const read=publicPages(home+button(login),child,details+button(sheet));
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
    expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail]);
  }
  expect(provider).not.toHaveBeenCalled();
});

it.each([true,false])("corroborates an unlocated named DriverPOS homepage on its exact public details page (saved login %s)",async saved=>{
  const course=saved?c:{...c,family:"SOURCE_MISSING",detectedBookingUrl:null};
  const read=pages(homepage.replace(address,"")+button(login)),provider=directory(),observe=vi.fn();
  expect(await signInSourceReport(course,observe,read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail]);
  read.mockClear();observe.mockClear();
  expect(await checkOutdoorSource(course,async()=>false,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(observe).not.toHaveBeenCalled();
  read.mockClear();
  expect(await readCandidateCalendar({} as Db,course,now,read,provider)).toMatchObject({
    signInReviewAt:now,sheet:{metadata:{bookingBaseUrl:sheet,facilityIds:[41]}}});
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail]);
  expect(provider).toHaveBeenCalledOnce();
  expect(course.detectedBookingUrl).toBe(saved?login:null);
  provider.mockResolvedValueOnce(Response.json([{...facility,address:"123 Another Street"}]));
  expect(await readCandidateCalendar({} as Db,course,now,read,provider)).toBeNull();
});

it.each([true,false])("corroborates a layout description and visible facility openings before sign-in (saved login %s)",async saved=>{
  const course=saved?c:{...c,family:"SOURCE_MISSING",detectedBookingUrl:null};
  for(const [addressText,label] of [[address,"Available Tee Times"],["18 hole public golf course","Book a Tee Time"],
    ["9 hole golf course","Available Tee Times"]]) {
    const read=pages(homepage.replace(address,addressText)+button(login),details+button(sheet,label)),provider=directory();
    expect(await signInSourceReport(course,vi.fn(),read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
    expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
    expect(await readCandidateCalendar({} as Db,course,now,read,provider)).toMatchObject({
      signInReviewAt:now,sheet:{metadata:{bookingBaseUrl:sheet,facilityIds:[41]}}});
    expect(provider).toHaveBeenCalledOnce();
    expect(read.mock.calls.map(([url])=>url)).toEqual(Array(3).fill([c.website,detail]).flat());
  }
});
it("keeps wrong addresses and ambiguous, restricted or hidden openings out of the public handoff",async()=>{
  const openings=button(sheet,"Available Tee Times"),provider=directory();
  for(const [addressText,link] of [["18 hole public golf course at 123 West St, Des Moines",openings],
    ["18 Hole Road, Des Moines",openings],[address,openings.replace("<a ","<a hidden ")],
    [address,button(sheet,"Members Only Available Tee Times")],[address,openings+button(sheet+"1")],
    [address,button("https://other.example/","Available Tee Times")]]) {
    const read=pages(homepage.replace(address,addressText)+button(login),details+link);
    expect((await signInSourceReport(c,vi.fn(),read))?.urls).toEqual([]);
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  }
  expect(provider).not.toHaveBeenCalled();
});
it("renews an unchanged sign-in only after the public details page proves the missing location",async()=>{
  const read=pages(homepage.replace(address,"")+button(login),details+button(login)),observe=vi.fn(),provider=directory();
  expect(await signInSourceReport(c,observe,read)).toEqual({reason:"SIGN_IN_LINK",urls:[]});
  read.mockClear();
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail]);
  expect(provider).not.toHaveBeenCalled();
});

it("does not use public details to repair contradictory homepage identity or unsafe navigation",async()=>{
  const unlocated=homepage.replace(address,"");
  const provider=directory();
  for(const home of [
    unlocated.replace("Blank","B.H. Blank"),
    '<h1>Other Golf Course</h1>'+unlocated,
    unlocated+'1808 County Line Road, Des Moines, Iowa',
    unlocated+'808 County Line Road, Other City, Iowa',
    unlocated+'Checking your browser',unlocated+'Verify you are human',
    unlocated.replace(detail,site+"account/course-details/"),
    unlocated.replace(detail,detail+"?token=secret"),
    unlocated.replace(detail,detail+"#login"),
    unlocated.replace(detail,"https://other.example/course-details/"),
    unlocated.replace(button(detail,"Course Details"),""),
    unlocated+button("https://other.example/course-details/","Course Details"),
    unlocated+button(login.replace("fixture","sibling")),
  ]) {
    const read=pages(home+button(login));
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
    expect(read.mock.calls.map(([url])=>url)).toEqual([c.website]);
  }
  expect(provider).not.toHaveBeenCalled();
});

it("requires full, unambiguous identity and safe public evidence on the details page",async()=>{
  const provider=directory();
  for(const child of [
    details.replace(address,"")+button(sheet),details.replace("808","1808")+button(sheet),
    details.replace("Des Moines","Other City")+button(sheet),details.replace("Blank","B.H. Blank")+button(sheet),
    details+button(sheet)+button(sheet+"2"),details+button(sheet,"Members Only"),
    details+button(sheet)+"Online reservations temporarily suspended",
    details+button(sheet)+"Access denied",details+button(sheet)+"Waiting room",
    details+button("https://other.example/calendar","Book Tee Times"),
  ]) {
    const read=pages(homepage.replace(address,"")+button(login),child);
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
    expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail]);
  }
  const read=pages(homepage.replace(address,"")+button(login)).mockResolvedValueOnce({finalUrl:site,html:homepage.replace(address,"")+button(login)})
    .mockResolvedValueOnce({finalUrl:site+"account/",html:details+button(sheet)});
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail]);
  expect(provider).not.toHaveBeenCalled();
});

it("identifies a dated public replacement without altering the evidence or treating day changes as a new lead",async()=>{
  const target="https://booking.noteefy.app/e/00000000-0000-4000-a000-000000000002";
  const observe=vi.fn();
  const dated=(day:string)=>pages(homepage+button(target+"?date="+day),details+button(target));
  const first=await signInSourceReport(c,observe,dated("2024-02-29"));
  expect(first).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[target]});
  expect(observe.mock.calls[0][0].linkCandidates).toContainEqual({label:"Book a Tee Time",url:target+"?date=2024-02-29"});
  const later=await signInSourceReport(c,observe,dated("2026-07-31"));
  expect(later).toEqual(first);
  expect(outdoorEvidenceObservation(later!,first!,now.toISOString()).changedAt).toBeNull();
  expect(await signInSourceReport(c,observe,dated("2026-02-29"))).toEqual({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
});

const foreupSheet="https://foreupsoftware.com/index.php/booking/123/456";
it("hands off a tracked ForeUP sheet from the named details page without promoting it or changing evidence",async()=>{
  const tracked=foreupSheet+"?utm_source=course&utm_medium=web";
  const read=pages(homepage+button(login),details+button(tracked)),observe=vi.fn(),provider=directory();
  const report=await signInSourceReport(c,observe,read);
  expect(report).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[foreupSheet]});
  expect(observe.mock.calls[1][0].linkCandidates).toContainEqual({label:"Book a Tee Time",url:tracked});
  const change=outdoorEvidenceObservation(report!,{reason:"SIGN_IN_LINK",urls:[]},now.toISOString());
  const item={version:4,navigationVersion:2,id:"c"+"a".repeat(21),name:c.name,sourceWebsite:c.website,
    checked:now.toISOString(),cycle:1,...report,...change};
  expect(outdoorReviewLeads([item],+now)).toEqual([expect.objectContaining({url:foreupSheet,changedAt:now.toISOString()})]);
  expect(await checkOutdoorSource(c,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  expect(provider).not.toHaveBeenCalled();
  expect(read.mock.calls.map(([url])=>url)).toEqual(Array(3).fill([c.website,detail]).flat());
  const clean=await signInSourceReport(c,vi.fn(),pages(homepage+button(login),details+button(foreupSheet)));
  expect(clean).toEqual(report);
});

it("keeps conflicting sheets, wrong locations, restricted controls and unsafe queries out of the tracked handoff",async()=>{
  const tracked=foreupSheet+"?utm_source=course",link=button(tracked),provider=directory();
  for(const child of [
    details+link+button(foreupSheet+"1"),details.replace("808","1808")+link,
    details+link.replace("<a ","<a title='Members only' "),details+button(tracked+"&session=foo"),
    details+button(foreupSheet+"?utm_redirect=login"),details+link+button(tracked+"&token=abc"),
  ]) {
    const read=pages(homepage+button(login),child);
    expect((await signInSourceReport(c,vi.fn(),read))?.urls).toEqual([]);
    expect(await checkOutdoorSource(c,async()=>false,{read})).not.toBe("CHECK_NEW_BOOKING_LINK");
    expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
    expect(read.mock.calls.every(([url])=>url===c.website || url===detail)).toBe(true);
  }
  expect(provider).not.toHaveBeenCalled();
});

it("reports a details-only change as one exact new lead, never the old account URL",async()=>{
  const observe=vi.fn();
  const report=await signInSourceReport(c,observe,pages());
  expect(report).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
  expect(observe).toHaveBeenCalledTimes(2);
  const prior=await signInSourceReport(c,observe,pages(homepage+button(login),details+button(login)));
  expect(prior).toEqual({reason:"SIGN_IN_LINK",urls:[]});
  const change=outdoorEvidenceObservation(report!,prior!,now.toISOString());
  const item={version:4,navigationVersion:2,id:"c"+"a".repeat(21),name:c.name,sourceWebsite:c.website,
    checked:now.toISOString(),cycle:1,...report,...change};
  expect(outdoorReviewLeads([item],+now)).toEqual([expect.objectContaining({
    url:sheet,changedAt:now.toISOString(),evidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[sheet]])})]);
});

it("does not pass a conflicting heading or an address mismatch to a more permissive reader",async()=>{
  const mixed="<h1>B.H. Blank Golf Course</h1>"+homepage+button(login);
  const observe=vi.fn();
  expect(await checkOutdoorSource(c,async()=>false,{read:pages(mixed),observe})).toBe("NEEDS_RENDERED_REVIEW");
  expect(observe).not.toHaveBeenCalled();
  const course={...c,website:site,family:"SOURCE_MISSING",detectedBookingUrl:null,name:"Waveland Golf Course"};
  const target="https://waveland.book.teeitup.com/?course=41";
  const page=async()=>({finalUrl:site,html:"<h1>"+course.name+"</h1>99 Wrong Road, Des Moines"+button(login)+button(target)});
  const provider=vi.fn(async()=>Response.json([{...facility,name:course.name}])),handled=vi.fn();
  expect(await readCandidateCalendar({} as Db,course,now,page,provider,handled)).toBeNull();
  expect(handled).toHaveBeenCalledOnce();
  expect(provider).not.toHaveBeenCalled();
});

it.each([true,false])("replaces only a verified public calendar on the linked details page, login retained %s",async shown=>{
  const read=pages(homepage+(shown?button(login):"")),provider=directory(),observe=vi.fn();
  expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(observe).not.toHaveBeenCalled();
  const found=await readCandidateCalendar({} as Db,c,now,read,provider);
  expect(found).toMatchObject({signInReviewAt:now,city:null,sheet:{family:"TEEITUP",
    metadata:{facilityIds:[41],bookingBaseUrl:sheet}}});
  expect(read.mock.calls.map(([u])=>u)).toEqual([c.website,detail,c.website,detail]);
  expect(provider).toHaveBeenCalledOnce();
  expect(c.detectedBookingUrl).toBe(login);
});

it.each([
  ["Waveland","4908 University Ave","4908 University Ave. Des Moines, 50311","h5"],
  ["Bright Grandview","2401 E 29th St","2401 East 29th Street, Des Moines, Iowa 50317","h6"],
])("checks %s without requiring an existing saved destination", async(name,street,location,tag)=>{
  const course={...c,family:"SOURCE_MISSING",detectedBookingUrl:null,name:name+" Golf Course",
    address:street+", Des Moines, IA, USA"};
  const html="<"+tag+">"+course.name+"</"+tag+">"+location;
  const read=pages(html+button(login)+button(detail,"Course Details"),html+button(sheet));
  const provider=async()=>Response.json([{...facility,name:course.name,address:course.address}]);
  expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(await readCandidateCalendar({} as Db,course,now,read,provider)).toMatchObject({signInReviewAt:now});
});

it("checks both pages before renewing the sign-in observation and never visits the login",async()=>{
  const read=pages(homepage+button(login),details+button(login)),provider=directory(),observe=vi.fn();
  expect(await checkOutdoorSource(c,async()=>false,{read,observe})).toBe("SIGN_IN_LINK");
  expect(observe).toHaveBeenCalledWith({kind:"official",reason:"SIGN_IN_LINK",url:site});
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  expect(provider).not.toHaveBeenCalled();
  expect(read.mock.calls.map(([u])=>u)).toEqual([c.website,detail,c.website,detail]);
});

it("never verifies a hidden booking alternative even when the matching provider would confirm it",async()=>{
  const read=pages(homepage+button(login),details+"<div hidden>"+button(sheet)+"</div>");
  const provider=directory();
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  expect(provider).not.toHaveBeenCalled();
  expect(await signInSourceReport(c,vi.fn(),read)).toEqual({reason:"SIGN_IN_LINK",urls:[]});
  expect(await checkOutdoorSource(c,async()=>false,{read})).toBe("SIGN_IN_LINK");
});

it.each([
  '<div hidden>', '<div inert>', '<div style="display:none!important">', '<div style="visibility: hidden">',
  '<div style="opacity:0">', '<div aria-hidden="true">', '<div class="card d-none">',
  '<div aria-disabled="true">', '<fieldset disabled>', '<form action="/login">',
])("ignores a stale or disabled alternative under %s on the official homepage",async wrapper=>{
  const end=wrapper.includes("fieldset")?"fieldset":wrapper.includes("form")?"form":"div";
  const home=homepage+button(login)+wrapper+button(sheet)+"</"+end+">";
  const read=pages(home,details+button(login)),provider=directory();
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  expect(provider).not.toHaveBeenCalled();
  expect((await signInSourceReport(c,vi.fn(),read))?.urls).toEqual([]);
  expect(await checkOutdoorSource(c,async()=>false,{read})).not.toBe("CHECK_NEW_BOOKING_LINK");
});

it("still verifies a visible sheet beside stale hidden accounts and alternatives",async()=>{
  const stale='<div hidden>'+button(login.replace("fixture","formerly"))+button(sheet+"2")+'</div>';
  const read=pages(homepage+button(login)+stale,details+stale+button(sheet)),provider=directory();
  expect(await signInSourceReport(c,vi.fn(),read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
  expect(await checkOutdoorSource(c,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toMatchObject({
    signInReviewAt:now,sheet:{metadata:{bookingBaseUrl:sheet}}});
  expect(provider).toHaveBeenCalledOnce();
  expect(read.mock.calls.every(([url])=>url===c.website || url===detail)).toBe(true);
});

it("recognizes visible CMS button labels despite a screen-reader annotation",async()=>{
  const course={...c,family:"SOURCE_MISSING",detectedBookingUrl:null};
  const cms=(url:string,label:string)=>'<a href="'+url+'" class="elementor-button"><span>'+label+
    '</span><span class="screen-reader-text">opens in a new tab</span></a>';
  const read=pages("<h1>Blank Golf Course</h1>"+address+cms(login,"Book Tee Times")+cms(detail,"Course Details"),
    details+cms(sheet,"Book a Tee Time"));
  expect(await signInSourceReport(course,vi.fn(),read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
  expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("CHECK_NEW_BOOKING_LINK");
  expect(await readCandidateCalendar({} as Db,course,now,read,directory())).toMatchObject({signInReviewAt:now});
  expect(read.mock.calls.map(([url])=>url)).toEqual([c.website,detail,c.website,detail,c.website,detail]);
});

it("keeps a hidden-only account and calendar out of the less restrictive fallback",async()=>{
  const course={...c,family:"SOURCE_MISSING",detectedBookingUrl:null};
  const read=pages("<h1>Blank Golf Course</h1>"+address+"<div hidden>"+button(login)+button(sheet)+"</div>");
  const provider=directory(),handled=vi.fn();
  expect(await signInSourceReport(course,vi.fn(),read)).toEqual({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
  expect(await checkOutdoorSource(course,async()=>false,{read})).toBe("NEEDS_RENDERED_REVIEW");
  expect(await readCandidateCalendar({} as Db,course,now,read,provider,handled)).toBeNull();
  expect(handled).toHaveBeenCalledOnce();
  expect(provider).not.toHaveBeenCalled();
});

it.each([
  details.replace("<h3>","<h3 hidden>")+button(sheet),
  details.replace(address,'<span aria-hidden="true">'+address+"</span>")+button(sheet),
  details.replace(address,'<title>'+address+"</title>")+button(sheet),
  details+button(sheet).replace("<a ","<a aria-label='Indoor simulator tee times' "),
  details+button(sheet).replace("<a ","<a title='Members only' "),
  details+button(sheet)+'<iframe src="https://challenges.cloudflare.com/widget"></iframe>',
])("requires visible identity and an unambiguous public button on the child page %#",async child=>{
  const read=pages(homepage+button(login),child),provider=directory();
  expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  expect(provider).not.toHaveBeenCalled();
  expect((await signInSourceReport(c,vi.fn(),read))?.urls).toEqual([]);
  expect(await checkOutdoorSource(c,async()=>false,{read})).not.toBe("CHECK_NEW_BOOKING_LINK");
});

it("never accepts a different club, ambiguous buttons, a paused source or a changed child page",async()=>{
  const provider=directory();
  for(const read of [
    pages(homepage.replace("Blank","B.H. Blank")),
    pages("<h1>B.H. Blank Golf Course</h1>"+homepage),
    pages(homepage+button(sheet,"Members Only")),
    pages(homepage,details+button(sheet,"Members Only")+button(sheet)),
    pages(homepage.replace("808","1808")),
    pages(homepage.replace("Des Moines","Other City")),
    pages(homepage+button(sheet+"1")),
    pages(homepage+button(login.replace("fixture","sibling"))),
    pages(homepage+button(login+"?redirect=book")),
    pages(homepage+button("https://other.cps.golf/","Book online")),
    pages(homepage+'<iframe src="https://other.cps.golf/"></iframe>'),
    pages(homepage+button("https://example.org/unknown","View public tee times")),
    pages(homepage+"Closed for the season"),
    pages(homepage,details.replace("Blank","B.H. Blank")+button(sheet)),
    pages(homepage,details+button(sheet,"Members Only")),
    pages(homepage,details+button(sheet)+"Online reservations temporarily suspended"),
    pages().mockResolvedValueOnce({finalUrl:"https://other.example/",html:homepage+button(sheet)}),
    pages().mockResolvedValueOnce({finalUrl:site,html:homepage}).mockResolvedValueOnce({finalUrl:site,html:details+button(sheet)}),
  ]) expect(await readCandidateCalendar({} as Db,c,now,read,provider)).toBeNull();
  expect(provider).not.toHaveBeenCalled();
});

it("requires one matching provider facility before the dated public read",async()=>{
  for(const rows of [[],[{...facility,id:42}],[facility,{...facility,id:42}],
    [{...facility,timeZone:"America/New_York"}],[{...facility,address:"123 Another Street"}],
    [{...facility,name:"B.H. Blank Golf Course"}],[{...facility,name:"A.H. Blank 9 Hole Golf Course"}]])
    expect(await readCandidateCalendar({} as Db,c,now,pages(),async()=>Response.json(rows))).toBeNull();
});

it("rejects stale or transferred authority and never treats a generic saved link as a replaceable sign-in",async()=>{
  const read=pages();
  for(const edit of [{loginReview:false},{detectedBookingUrl:login+"?account=1"},{detectedBookingUrl:null},
    {detectedBookingUrl:"https://other.example/sign-in"}]){
    expect(await readCandidateCalendar({} as Db,{...c,...edit},now,read,directory())).toBeNull();
    expect(currentSignInRead(c,{...c,...edit},now,now)).toBe(false);
  }
  expect(read).not.toHaveBeenCalled();
  for(const edit of [{updatedAt:now},{website:site},{timeZone:"UTC"},{address:"another"},{family:"SOURCE_MISSING"}])
    expect(currentSignInRead(c,{...c,...edit},now,now)).toBe(false);
  for(const stamp of [undefined,new Date(+now+1),new Date(+now-301000),new Date(NaN)])
    expect(currentSignInRead(c,c,stamp,now)).toBe(false);
  expect(currentSignInRead(c,c,now,new Date(+now+300001))).toBe(false);
  expect(currentSignInRead(c,c,now,new Date(+now+1000))).toBe(true);
});

it("requires the exact scheduled event before a provider read and again after a handoff",async()=>{
  const course={...c,incidentStatus:"AUTO_INVESTIGATING" as const};
  const event={courseId:c.id,incidentId:c.incidentId,eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",
    fromState:"ENGINEERING_VERIFICATION_NEEDED",toState:"AUTO_INVESTIGATING",occurredAt:now,evidenceUrl:sheet,
    audit:{action:"outdoor_scheduled_review_v1",cycle:2,priorCycle:1,priorReason:"AUTOMATION_STALLED",
      sourceEvidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[sheet]])}};
  const find=vi.fn(async()=>({website:c.website,address:c.address,bookingMetadata:null,monitoringStatus:{stateChangedAt:now}}));
  const reserved=vi.fn(async():Promise<null|{id:string}>=>null);
  const db={course:{findFirst:find},automationRun:{findFirst:reserved},courseMonitoringEvent:{findUnique:async()=>event}} as unknown as Db;
  const provider=directory(), read=pages();
  const bind=()=>matchesScheduledCalendar(db,course,sheet,now,{login,at:now});
  expect(await readCandidateCalendar(db,course,now,read,provider)).toMatchObject({signInReviewAt:now});
  expect(await bind()).toBe(true);
  expect(find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    providerFamilyKey:c.family,detectedBookingUrl:login,bookingAccessMode:"ACCOUNT_REQUIRED",
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    supportIncident:expect.objectContaining({revision:9,cycle:2,activeBatchId:null,activeRealSearchCount:0,decisionActorId:null}),
  })}));
  reserved.mockResolvedValueOnce({id:"worker"});
  expect(await bind()).toBe(false);
  expect(await readCandidateCalendar(db,course,new Date(+now+86400001),read,provider)).toBeNull();
  event.audit.priorCycle=2;
  expect(await bind()).toBe(false);
  event.audit.priorCycle=1;
  event.evidenceUrl=sheet+"2";
  expect(await bind()).toBe(false);
  event.audit.sourceEvidenceKey=JSON.stringify(["CHECK_COURSE_IDENTITY",[event.evidenceUrl]]);
  expect(await readCandidateCalendar(db,course,now,read,provider)).toBeNull();
  expect(provider).toHaveBeenCalledOnce();
});
