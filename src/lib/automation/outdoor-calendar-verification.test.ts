import { afterEach, describe, expect, it, vi } from "vitest";
import { exactPublicSheet, findNamedReader, linkedClubPage, namedPublicCalendar, namedTenForeOutdoorPage, noteefyCalendarLink, proveOutdoorCalendar } from "./outdoor-calendar-verification";

const { read,countyRequest } = vi.hoisted(() => ({
  countyRequest:vi.fn<typeof fetch>(async()=>{throw Error("Unexpected public navigation");}),
  read: vi.fn<(url: string, website: string) => Promise<{finalUrl: string; html: string}>>(),
}));
vi.mock("./search-monitoring-discovery", async importOriginal => ({
  ...await importOriginal<typeof import("./search-monitoring-discovery")>(),
  readOfficialOutdoorPage: read,
  createAddressPinnedPublicFetch: () => countyRequest,
}));

it("requires one public calendar across all dated Noteefy booking buttons",()=>{
  const url="https://booking.noteefy.app/e/00000000-0000-4000-a000-000000000002";
  const button=(href:string)=>({url:href,label:"Book a Tee Time"});
  expect(noteefyCalendarLink([button(url),button(url+"?date=2024-02-29")])).toBe(url);
  for(const other of [url+"?date=2025-02-29",url+"?date=2024-02-29&x=1",url+"#account",
      url.slice(0,-1)+"3?date=2024-02-29"])
    expect(noteefyCalendarLink([button(url),button(other)])).toBeNull();
});

describe("public calendars beside a telephone button",()=>{
  const site="https://town.example/",name="Town Golf Course",url="https://town.cps.golf/";
  const heading="<h1>Town Golf Course</h1>",phone='<a href="tel:+15555551212">Book Tee Times</a>';
  const button='<a href="'+url+'">Book a Tee Time</a>';
  it.each(["Reserve a Tee Time","Reserve Tee Times"])("confirms a visible %s button for the same public CPS tenant",async label=>{
    const reserve=button.replace("Book a Tee Time",label);
    const html=heading+phone+reserve;
    expect(await findNamedReader(html,site,name,read)).toEqual({family:"CPS",url});
    expect(namedPublicCalendar(html,site,name,url)).toBe(true);
    for(const body of [html+" Members only",html+" Online reservations are paused.",heading+phone+"<div hidden>"+reserve+"</div>",
      html.replace(url,"https://fox.tenfore.golf/town"),html.replace(url,url+"?course=2"),
      html.replace(label,"Member "+label),html+button.replace(url,"https://other.cps.golf/"),
      html.replace("Town Golf","Different Golf"),html+'<a href="/elsewhere">Tee Times</a>']){
      expect(await findNamedReader(body,site,name,read),body).toBeNull();
      expect(namedPublicCalendar(body,site,name,url),body).toBe(false);
    }
    expect(read).not.toHaveBeenCalled();
  });
  it.each(["tee-times/","membership/"])("accepts Reserve on the verified %s child only",async path=>{
    const label=path==="membership/"?"Membership":"Tee Times";
    const home=heading+phone+'<a href="/'+path+'">'+label+'</a>';
    const linked=vi.fn(async(finalUrl:string)=>({finalUrl,html:heading+" Public play "+phone+button.replace("Book","Reserve")}));
    expect(await findNamedReader(home,site,name,linked)).toEqual({family:"CPS",url});
    expect(linked).toHaveBeenCalledExactlyOnceWith(site+path,site);
  });
  it.each(["/Tee Times.html","/Tee%20Times.html"])("rechecks the exact named instructions at %s",async path=>{
    const nav='<a href="'+path+'">Tee Times</a>';
    const instructions=site+"Tee%20Times.html";
    const html=heading+nav+"Please call the golf shop to reserve a tee time."+button;
    const check=(child=html,finalUrl=instructions,parent=heading+nav)=>
      findNamedReader(parent,site,name,async target=>{
        expect(target).toBe(instructions);
        return {finalUrl,html:child};
      });
    expect(await check()).toEqual({family:"CPS",url,instructions});
    expect(await findNamedReader(html,instructions,name,read)).toBeNull();
    expect(await check(html,site+"tee-times/")).toBeNull();
    expect(await check(html,instructions,heading+nav.replace("<a ","<a onclick='go()' "))).toBeNull();
    for(const child of [html.replace("Town","Other"),html.replace(button,""),html+" Members only",
      html+" Online booking is not currently available.",html+" Walk-ins only.",html+" We do not take tee times.",
      html.replace(button,"<div hidden>"+button+"</div>"),html+'<a href="/other">Reserve Tee Times</a>'])
      expect(await check(child)).toBeNull();
  });
  it("requires a visible, unrestricted calendar even when no telephone button is present",async()=>{
    const read=vi.fn(async()=>{throw Error("Unexpected navigation");});
    for(const body of ['<div hidden>'+button+'</div>','<dialog>'+button+'</dialog>','<div popover>'+button+'</div>',
      '<div style="content-visibility:hidden">'+button+'</div>',button+" Online reservations are paused.",
      button+" Members only",button+" Login required",button+'<a href="https://other.cps.golf/">Reserve Tee Times</a>',
      button+'<a href="https://other.cps.golf/">Book Now</a>',button.replace("<a ","<a disabled ")]) {
      expect(await findNamedReader(heading+body,site,name,read),body).toBeNull();
      expect(namedPublicCalendar(heading+body,site,name,url),body).toBe(false);
    }
    expect(read).not.toHaveBeenCalled();
  });
  it("rediscovers a unique public tenant on the initial read and checks it again before dispatch",async()=>{
    const read=vi.fn(async()=>{throw Error("Unexpected navigation");});
    const html=heading+phone+button;
    expect(await findNamedReader(html,site,name,read)).toEqual({family:"CPS",url});
    expect(namedPublicCalendar(html,site,name,url)).toBe(true);
    for(const bad of [heading+phone,phone+button,heading+phone+"<div hidden>"+button+"</div>",
      html+'<a href="https://other.cps.golf/">Reserve Tee Times</a>',
      html+'<div hidden><a href="/other">Tee Times</a></div>',html+" Members only"]) {
      expect(await findNamedReader(bad,site,name,read),bad).toBeNull();
      expect(namedPublicCalendar(bad,site,name,url),bad).toBe(false);
    }
    expect(read).not.toHaveBeenCalled();
  });
  it.each(["tee-times/","membership/"])("rechecks the single official %s route without calling a number",async path=>{
    const label=path==="membership/"?"Membership":"Tee Times";
    const html=heading+phone+'<a href="/'+path+'">'+label+'</a>';
    const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:heading+" Public play "+phone+button}));
    expect(await findNamedReader(html,site,name,read)).toEqual({family:"CPS",url});
    expect(await findNamedReader(html+'<a href="https://other.example/">Tee Times</a>',site,name,read)).toBeNull();
    expect(read.mock.calls.map(([target])=>target)).toEqual([site+path]);
  });
  it("does not detour through a restricted path or past a hidden competing calendar",async()=>{
    const read=vi.fn(async()=>{throw Error("Unexpected navigation");});
    for(const links of ['<a href="/sign-in/tee-times/">Tee Times</a>', '<a href="/members/tee-times/">Tee Times</a>',
      '<a href="/membership">Membership</a><div hidden>'+button+'</div>',
      '<a href="/tee-times/">Tee Times</a><a href="/other">Reserve a Tee Time</a>'])
      expect(await findNamedReader(heading+phone+links,site,name,read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
  it("keeps a named TenFore tenant distinct from a phone contact",async()=>{
    const tenant="https://fox.tenfore.golf/town";
    const html="<title>"+name+"</title>"+phone.replace("Book Tee Times","Tee Times")+
      '<a href="'+tenant+'">Tee Times</a>';
    expect(await findNamedReader(html,site,name,read)).toEqual({url:tenant,family:"TENFORE"});
    expect(namedPublicCalendar(html,site,name,tenant)).toBe(true);
    expect(namedPublicCalendar(html+'<a href="/other">Book Tee Times</a>',site,name,tenant)).toBe(false);
  });
});

it("rediscovers an explicitly public, named calendar on the exact membership overview",async()=>{
  const site="https://town.example/",name="Town Golf Course",url="https://town.cps.golf/";
  const home='<h1>Town Golf Course</h1><a href="/membership">Membership</a>';
  const html='<h1>Town Golf Course</h1>Public play <a href="'+url+'">Book Tee Times</a>';
  const check=(body:string,landing=site+"membership")=>findNamedReader(home,site,name,async target=>{
    expect(target).toBe(site+"membership");
    return {html:body,finalUrl:landing};
  });
  expect(await check(html)).toEqual({family:"CPS",url});
  expect(await check(html,site+"member-login")).toBeNull();
  for(const bad of [html.replace("Public play","Members only"),html.replace("Town","Other"),
      html+" Private club",html+'<a href="/other">Tee Times</a>'])
    expect(await check(bad)).toBeNull();
});

describe("official outdoor TenFore booking links",()=>{
  const venue={name:"Raceway Golf Club",website:"https://racewaygolf.com/",
    address:"205 E Thompson Rd, Thompson, CT 06277, USA",detectedBookingUrl:"https://fox.tenfore.golf/raceway"};
  const heading="<h2>Raceway Golf Club</h2>";
  const address="<footer>205 East Thompson Road<br>Thompson, CT 06277</footer>";
  const link='<a href="https://fox.tenfore.golf/raceway/"><span>Book a Tee Time</span></a>';
  const body=heading+address+link;
  const check=(html:string,finalUrl=venue.website)=>namedTenForeOutdoorPage(venue,{html,finalUrl});
  it("corroborates the named root and one tenant with either displayed slash form",()=>{
    const home=body+link.replace("Book a","Book");
    expect(check(home)).toBe(true);
    expect(check(body.replace("raceway/","raceway").replace("East Thompson Road","E. Thompson Rd."))).toBe(true);
    expect(namedPublicCalendar(home,venue.website,venue.name,venue.detectedBookingUrl)).toBe(false);
  });
  it("does not rely on a tenant or course exception",()=>{
    const other={name:"Pines Golf Course",website:"https://pines.example/",
      address:"34 Pine Rd, Perry, GA 31069, USA",detectedBookingUrl:"https://fox.tenfore.golf/pines"};
    expect(namedTenForeOutdoorPage(other,{finalUrl:other.website,
      html:'<h1>Pines Golf Course</h1>34 Pine Road Perry GA 31069<a href="https://fox.tenfore.golf/pines">Book Tee Time</a>'})).toBe(true);
  });
  it("separates that tenant's labelled shop and indoor bays from its outdoor tee sheet",()=>{
    const shop='<a href="https://fox.tenfore.golf/raceway/shop/">Online Store</a>';
    const memberships='<a href="https://fox.tenfore.golf/raceway/shop">Memberships</a>';
    const indoor='<a href="https://fox.tenfore.golf/raceway/activities/simulator-bays">Book A Sim</a>';
    expect(check(body+shop+memberships+indoor)).toBe(true);
    expect(check(heading+address+shop+memberships+indoor)).toBe(false);
    expect(check(body+shop.replace("Online Store","Book Tee Time"))).toBe(false);
    expect(check(body+indoor.replace("Book A Sim","Book A Tee Time"))).toBe(false);
    expect(check(body+indoor.replace("raceway","other"))).toBe(false);
    expect(check(body+indoor.replace("<a ","<a aria-label='Tee Times' "))).toBe(false);
  });
  it.each(["http://racewaygolf.com/","https://www.racewaygolf.com/","https://racewaygolf.com:443/",
    venue.website+"?lang=en",venue.website+"#book",venue.website+"login/","https://user@racewaygolf.com/"])
    ("rejects changed or noncanonical landings %#",finalUrl=>expect(check(body,finalUrl)).toBe(false));
  it.each([null,"http://racewaygolf.com/","https://user@racewaygolf.com/",venue.website+"book",venue.website+"?x"])
    ("requires a secure official root %#",website=>expect(namedTenForeOutdoorPage({...venue,website},
      {html:body,finalUrl:website??venue.website})).toBe(false));
  it.each([null,venue.detectedBookingUrl+"/",venue.detectedBookingUrl+"?x","https://fox.tenfore.golf/other"])
    ("requires the canonical stored tenant %#",detectedBookingUrl=>expect(namedTenForeOutdoorPage({...venue,detectedBookingUrl},
      {html:body,finalUrl:venue.website})).toBe(false));
  it.each([
    body.replace("Raceway Golf Club","Other Golf Club"),body+"<h2>Other Golf Club</h2>",
    body.replace(heading,"<title>Raceway Golf Club</title>"),
    body.replace("205","1205"),body.replace("East","West"),body.replace("Road","Street"),
    body.replace("Thompson,","East Thompson,"),body.replace("CT","MA"),body.replace("06277","06278"),
    body.replace("06277","062771"),body.replace(address,""),body.replace("Book a","Indoor Simulator"),
    body.replace("Book a Tee Time","Book Online"),body.replace("Book a Tee Time","Tee Times"),
    body.replace("<a ","<a aria-label='Book a Simulator' "),body.replace("<a ","<a aria-disabled='true' "),
    body.replace("<h2>","<h2 hidden>"),body.replace("<footer>","<footer style='display: none'>"),
    heading+address+'<div aria-hidden="true">'+link+"</div>",heading+address+'<div class="d-none">'+link+"</div>",
    heading+address+'<template>'+link+"</template>",body+" Verify you are human.",body+" Members only.",
    body+"<iframe src='https://challenges.cloudflare.com/widget'></iframe>",body+" Access denied.",
    body+'<form action="/challenge/verify"></form>',body+'<div class="cf-turnstile"></div>',
    body+" Online booking is temporarily suspended.",heading+address+'<section aria-label="Golf Simulators">'+link+'</section>',
    body.replace("Book a Tee Time","Book Simulator Tee Time"),body.replace("<a ","<a title='Virtual Golf' "),
    body+link.replace("raceway","other"),body+'<a href="/other">Reserve a Tee Time</a>',
    body+'<a href="https://fox.tenfore.golf/other">Calendar</a>',
    body.replace("raceway/","raceway//"),body.replace("raceway/","other/../raceway"),
    body.replace("raceway/","raceway?date=2026-12-30"),body.replace("raceway/","raceway#times"),
    body.replace("https:","http:"),body.replace("fox.","user@fox."),body.replace(".golf/",".golf:443/"),
  ])("rejects missing, hidden, competing or restricted evidence %#",html=>expect(check(html)).toBe(false));
});

describe("municipal club calendars", () => {
  const venue = { id: "test", name: "North Golf Course", address: "123 Main St, Town, CO 80001, USA", website: "https://town.example/" };
  const page = venue.website + "north/";
  const html = `<h2>North Golf Course</h2><p>123 Main St<br>Town, CO 80001</p>
    <a href="https://app.membersports.com/custom/12/34/19">Book a Tee Time</a>
    <a href="http://app.membersports.com/book-linked-clubs-tee-time/12/34/1">Book A Tee Time</a>`;
  it("corroborates both published group identifiers and the physical facility", () => {
    expect(linkedClubPage(html, page, venue)?.bookingUrl).toBe("https://app.membersports.com/tee-times/12/34/0/1/0");
  });
  it.each([html.replace("North", "South"), html.replace("123", "9123"),
    html.replace("12/34", "12/55"), html.replace("https:", "http:"),
    html + '<a href="https://other.example/">Book A Tee Time</a>'])("rejects conflicting evidence %#", input => {
    expect(linkedClubPage(input, page, venue)).toBeUndefined();
  });
});

describe("shared golf calendars", () => {
  const page = new URL(
    "https://golfwithaccess.com/course/example-golf/reserve-tee-time?filterFacilities=north&filterFacilities=north-back",
  );
  const row =
    '{id:"11111111-1111-4111-8111-111111111111",name:"North",facilityName:"Example Golf",slug:"north",holeCount:18,isBookable:!0,';
  const back = row
    .replace('"North"', '"North - Back 9"')
    .replace('"north"', '"north-back"')
    .replace("18", "9");
  it("binds only the full course and retains no session data", () => {
    expect(exactPublicSheet(back + row, "North Golf Course", page)).toEqual({
      provider: "GOLF_WITH_ACCESS",
      bookingBaseUrl: page.origin + page.pathname,
      courseIds: ["11111111-1111-4111-8111-111111111111"],
    });
  });
  it.each([
    row + row,
    back,
    row.replace("Example Golf", "Other Club"),
    row.replace('"north"', '"south"'),
    row.replace("!0", "!1"),
  ])("rejects ambiguous, disabled or mismatched selections %#", (html) => {
    expect(exactPublicSheet(html, "North Golf Course", page)).toBeNull();
  });
});

describe("county TeeQuest calendars", () => {
  const course = {
    id: "latah", name: "Latah Creek Golf Course",
    address: "2210 E Hangman Valley Rd, Spokane, WA 99223, USA",
    website: "https://www.spokanecounty.gov/1141/Latah-Creek",
  };
  const date = new Date("2026-12-19");
  const child = "https://www.spokanecounty.gov/tee-times";
  const heading = "<h1>Latah Creek Golf Course</h1>";
  const button = '<a href="/tee-times">Book Tee Times</a>';
  const url = "https://bookateetime.teequest.com/course/42";
  const frame = '<iframe src="' + url + '"></iframe>';
  const direct = '<a href="' + url + '">Book Tee Times</a>';
  const page = heading + frame + '<iframe src="https://assets.example/tee-times/script"></iframe>';
  const search = "https://bookateetime.teequest.com/search/42-1/2026-12-19?selectedPlayers=2&selectedHoles=18&resetMember=true";
  const provider = '<input name="selectedCourse" id="course" checked value="42-1"><label for="course">Latah Creek</label>' +
    '<input name="selectedHoles" checked value="18"><address>2210 E Hangman Valley Road, Spokane, WA 99223</address>';
  const dated = provider + '<input id="teeDate" value="12/19/2026"><div id="search" data-initial-players="2">Booking as Public</div>' +
    '<div id="teeTimes"><div class="tee-time" data-date-time="202612191030" data-available="3"></div></div>';

  function stub(first: string, second = page, site = course.website, next = child, identity = provider, sheet = dated) {
    countyRequest.mockReset();
    read.mockReset().mockResolvedValueOnce({html:first,finalUrl:site}).mockResolvedValueOnce({html:second,finalUrl:next});
    const transport = vi.fn(async (request: string) => {
      if (request === url) return new Response(identity);
      if (request === search) return new Response(sheet);
      throw Error("Unexpected provider request");
    });
    vi.stubGlobal("fetch", transport);
    return transport;
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  const portal="https://spokanecounty.szenconnect.com/";
  const portalButton=button.replace("/tee-times",portal);
  const htmlHeaders={"content-type":"text/html; charset=utf-8"};
  it("keeps unrelated county footer links from hiding a public booking route",async()=>{
    const root="https://golfwithaccess.com/course/latah-creek/reserve-tee-time";
    const access='<a href="'+root+'?filterFacilities=north">Book a Tee Time</a>';
    const local='<a href="/book-a-tee-time">Book a Tee Time</a>';
    const footer='<footer><a href="'+portal+'">Gift Cards</a></footer>';
    for(const control of [direct,portalButton]) {
      const calendar=stub(heading+control+footer);
      if(control===portalButton)countyRequest.mockResolvedValueOnce(new Response(page,{headers:htmlHeaders}));
      expect(await proveOutdoorCalendar(course,date)).toMatchObject({bookingUrl:url});
      expect(calendar.mock.calls.map(([request])=>request)).toEqual([url,search]);
    }
    const transport=stub(heading+access+footer);
    transport.mockResolvedValueOnce(new Response(null,{status:404}));
    expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
    expect(transport.mock.calls.map(([request])=>request)).toEqual([root]);
    expect(countyRequest).not.toHaveBeenCalled();
    stub(heading+local+footer);
    countyRequest.mockResolvedValueOnce(new Response(null,{status:404}));
    expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
    expect(countyRequest.mock.calls.map(([request])=>request)).toEqual(["https://www.spokanecounty.gov/book-a-tee-time"]);
    for(const control of [portalButton,portalButton.replace("Book Tee Times","Reserve Now"),
      "<div hidden>"+portalButton+"</div>",portalButton.replace("<a ","<a disabled ")]) {
      for(const lead of [local,access]) {
        const other=stub(heading+lead+control);
        expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
        expect(other).not.toHaveBeenCalled();
        expect(countyRequest).not.toHaveBeenCalled();
      }
    }
  });
  it.each([heading+direct,page])("requires a fresh named portal behind the exact county button %#",async html=>{
    const transport=stub(heading+portalButton);
    countyRequest.mockResolvedValueOnce(new Response(html,{headers:htmlHeaders}));
    expect(await proveOutdoorCalendar(course,date)).toMatchObject({
      sourceUrl:portal,bookingUrl:url,apiMetadata:{sheet:"42-1"},
      evidence:{observedUrls:[course.website,portal,url],courseIdentityCorroboration:{
        officialWebsiteUrl:course.website,officialPageUrl:portal,providerUrl:url}},
    });
    expect(countyRequest).toHaveBeenCalledExactlyOnceWith(portal,expect.objectContaining({
      redirect:"manual",credentials:"omit",cache:"no-store",
    }));
    expect(transport.mock.calls.map(([request])=>request)).toEqual([url,search]);
  });
  it("stops at an inaccessible, ambiguous or unverified shared page",async()=>{
    for(const response of [new Response(page),new Response(null,{status:404}),new Response(null,{status:302}),
      ...[page+" Sign in required",page+" Verify you are a human",page+" Page not found",heading,
        "<h1>Spokane County</h1>"+direct,page.replace("Latah Creek","Liberty Lake"),page+direct,
        heading+"<div hidden>"+direct+"</div>",heading+direct.replace("<a ","<a disabled "),
        page+direct.replace("/42","/43"),heading+button].map(body=>new Response(body,{headers:htmlHeaders}))]) {
      const transport=stub(heading+portalButton);
      countyRequest.mockResolvedValueOnce(response);
      expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
      expect(countyRequest).toHaveBeenCalledOnce();
      expect(transport).not.toHaveBeenCalled();
    }
  });
  it("never carries a portal link forward after a failed address or dated inventory check",async()=>{
    const differentCourse=stub(heading+portalButton,page,course.website,child,provider.replace("2210","3000"));
    countyRequest.mockResolvedValueOnce(new Response(page,{headers:htmlHeaders}));
    expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
    expect(differentCourse.mock.calls.map(([request])=>request)).toEqual([url]);
    const wrongDay=stub(heading+portalButton,page,course.website,child,provider,dated.replace("12/19","12/18"));
    countyRequest.mockResolvedValueOnce(new Response(page,{headers:htmlHeaders}));
    await expect(proveOutdoorCalendar(course,date)).rejects.toThrow("TeeQuest returned a different public search");
    expect(wrongDay.mock.calls.map(([request])=>request)).toEqual([url,search]);
  });
  it.each(["Reserve a Tee Time","Reserve Tee Times","Tee Times","Book Your Tee Time","Find Tee Times","View Tee Times",
    "Online Tee Times"])("requires fresh named evidence behind %s",async label=>{
    const link=direct.replace("Book Tee Times",label);
    for(const first of [heading+link,heading+button.replace("Book Tee Times",label)]) {
      const providerPage=provider.replace("2210 E Hangman","2210 East Hangman");
      const transport=stub(first,heading+link,course.website,child,providerPage,dated.replace(provider,providerPage));
      expect(await proveOutdoorCalendar(course,date)).toMatchObject({apiMetadata:{sheet:"42-1"}});
      expect(transport.mock.calls.map(([request])=>request)).toEqual([url,search]);
    }
    const conflict=stub(heading+link+direct.replace("/42","/43"));
    expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
    expect(conflict).not.toHaveBeenCalled();
  });

  it("accepts repeated visible county buttons for one destination and verifies the provider only once", async () => {
    const controls = heading + direct + direct + direct.replace("Book Tee Times","View Tee Times");
    for (const linked of [false,true]) {
      const transport = stub(linked ? heading + button + button : controls,controls);
      expect(await proveOutdoorCalendar(course,date)).toMatchObject({
        sourceUrl: linked ? child : course.website, bookingUrl:url, apiMetadata:{sheet:"42-1"},
      });
      expect(read).toHaveBeenCalledTimes(linked ? 2 : 1);
      expect(transport.mock.calls.map(([request])=>request)).toEqual([url,search]);
    }
  });

  it.each(["Access denied","Verify you are a human","Request blocked","Security verification","Waiting room"])(
    "stops at a visible county notice before following the calendar or child page (%s)", async notice => {
      for (const controls of [button,direct,frame]) {
        const transport = stub(heading + controls + "<p>" + notice + "</p>");
        expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
        expect(read).toHaveBeenCalledTimes(1);
        expect(transport).not.toHaveBeenCalled();
      }
      const transport = stub(heading + button,heading + direct + "<p>" + notice + "</p>");
      expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
      expect(read).toHaveBeenCalledTimes(2);
      expect(transport).not.toHaveBeenCalled();
    });

  it.each([[false,page],[true,page],[false,heading+direct],[true,heading+direct]] as const)(
    "proves the exact named, signed-out sheet on the current or linked page %#", async (linked,landing) => {
    const transport = stub(linked ? heading + button : landing,landing);
    const source = linked ? child : course.website;
    expect(await proveOutdoorCalendar(course,date)).toMatchObject({
      courseId: course.id, status: "LEARNED", detectedPlatform: "CUSTOM", bookingMethod: "PUBLIC_ONLINE",
      sourceUrl: source, bookingUrl: url, automationEligibility: "ALLOWED", automationReason: "NONE",
      apiMetadata: {provider:"TEEQUEST", bookingBaseUrl:url, sheet:"42-1", label:"Latah Creek", holes:18},
      evidence: {finalUrl:url, learnedFrom:"teequest-public-availability", observedUrls:[source,url],
        courseIdentityCorroboration: {kind:"OFFICIAL_COURSE_PROVIDER_LINK", courseName:course.name,
          officialWebsiteUrl:course.website, officialPageUrl:source, providerUrl:url}},
    });
    expect(read.mock.calls).toEqual([[course.website,course.website], ...(linked ? [[child,course.website]] : [])]);
    expect(transport.mock.calls.map(([request]) => request)).toEqual([url,search]);
  });

  it.each([page,heading+direct])("accepts Liberty Lake only with its own named page and provider address %#", async source => {
    const liberty = {
      id: "liberty", name: "Liberty Lake Golf Course",
      address: "24403 E Sprague Ave, Liberty Lake, WA 99019, USA",
      website: "https://www.spokanecounty.gov/1210/Liberty-Lake",
    };
    const landing = source.replace("Latah Creek","Liberty Lake");
    const identity = provider.replace("Latah Creek","Liberty Lake")
      .replace("2210 E Hangman Valley Road, Spokane, WA 99223","24403 E Sprague Ave, Liberty Lake, WA 99019");
    const mismatch = stub(landing,page,liberty.website);
    expect(await proveOutdoorCalendar(liberty,date)).toBeUndefined();
    expect(mismatch).toHaveBeenCalledTimes(1);
    stub(landing,page,liberty.website,child,identity,dated.replace(provider,identity));
    expect(await proveOutdoorCalendar(liberty,date)).toMatchObject({
      courseId:liberty.id, sourceUrl:liberty.website, apiMetadata:{label:"Liberty Lake"},
    });
  });

  it.each([
    '<div hidden>'+direct+'</div>', '<div class="d-none">'+direct+'</div>',
    '<div aria-disabled="true">'+direct+'</div>', '<div style="display:none">'+direct+'</div>',
    ...['disabled','class="disabled"','aria-hidden="true"','style="pointer-events:none"',
      'aria-label="Members Only"','aria-label="Book Liberty Lake"','title="Simulator"','onclick="return false"','download']
      .map(attr=>direct.replace("<a ","<a "+attr+" ")),
    direct.replace("</a>","<span hidden>Members only</span></a>"),
    direct.replace("Book Tee Times","Members Only"), direct.replace("https:",""),
    direct.replace("/42","/42?token=secret"), direct.replace("/42","/42#login"),
    direct+frame, direct+button, direct+direct.replace("/42","/43"),
    direct+'<div hidden>'+direct+'</div>', direct+direct.replace("<a ","<a disabled "),
    direct+direct.replace("<a ",'<a onmousedown="return false" '),
    direct+direct.replace("Book Tee Times","Book Liberty Lake"), direct+direct.replace("<a ",'<a aria-label="Book Liberty Lake" '),
    direct+direct.replace("Book Tee Times","Book <span hidden>Your</span> Tee Times"),
    direct+'<a href="https://other.example/">Reserve Online Here</a>',
    direct+'<a href="https://spokanecounty.szenconnect.com/">Book Tee Times</a>',
    direct+'<a href="/other">Book Now</a>', direct+'<div hidden>'+direct.replace("/42","/43")+'</div>',
    direct+'<a href="https://other.example/tee-times" disabled>Book Tee Times</a>',
  ])("rejects hidden, disabled, unsafe or competing direct links on either county page %#", async control=>{
    for(const linked of [false,true]) {
      const transport=stub(linked?heading+button:heading+control,heading+control);
      expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
      expect(transport).not.toHaveBeenCalled();
    }
  });

  it.each([
    page.replace("Latah Creek", "Liberty Lake"), frame, "<div hidden>" + heading + "</div>" + frame,
    heading + '<div aria-hidden="true">' + frame + "</div>", heading + '<script>' + frame + "</script>",
    heading + frame.replace("<iframe", '<iframe style="display: none"'),
    heading + frame.replace("<iframe", '<iframe srcdoc="unrelated"'),
    page + "<h2>Liberty Lake Golf Course</h2>", page + " Members only", page + " Online booking paused",
    page + " Sign in required", page + frame, page + frame.replace("/42", "/43"),
    page + '<a href="https://spokanecounty.szenconnect.com/">Book Tee Times</a>',
    page + '<a href="/book-a-tee-time">Book a Tee Time</a>',
    page + '<a href="https://www.driverpos.io/county/sign-in">Book Tee Times</a>',
    page + '<iframe src="https://other.cps.golf/"></iframe>', page + button,
    page.replace("/42", "/42?token=invalid"), page.replace("https:", "http:"),
    page.replace("https://", "https://user:pass@"),
    heading + button.replace("/tee-times","https://other.example/tee-times"),
    heading + button + '<div hidden>' + button + '</div>',
    heading + button + button.replace("Book Tee Times","Book Liberty Lake"),
    heading + button.replace("/tee-times","/account/tee-times"), heading + button.replace("/tee-times","/tee-times?login=1"),
    heading + '<a href="/teetimes">Book a Tee Time</a>',
  ])("never follows an unsafe, hidden or competing source %#", async first => {
    const transport = stub(first);
    expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    expect(transport).not.toHaveBeenCalled();
  });

  it("requires the exact named venue, official destination and visible identity again on the child", async () => {
    for (const [first,second,site,next] of [
      [heading + button,page,course.website,child+"/other"],
      [heading + button,page.replace("Latah Creek","Liberty Lake"),course.website,child],
      [heading + button,page + button,course.website,child],
      [heading + button,page + " Private club",course.website,child],
      [page,page,course.website.replace("1141/Latah-Creek","1210/Liberty-Lake"),child],
    ]) {
      const transport = stub(first,second,site,next);
      expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
      expect(transport).not.toHaveBeenCalled();
    }
    for (const change of [
      {address:course.address.replace("2210","2211")},
      {website:"https://www.spokanecounty.org/1141/Hangman-Valley"},
      {website:"https://www.spokanecounty.gov/1210/Liberty-Lake"},
      {website:"https://other.example/1141/Latah-Creek"},
      {website:course.website+"?account=1"},
    ]) {
      const transport = stub(page);
      expect(await proveOutdoorCalendar({...course,...change},date)).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    }
  });

  it("requires provider corroboration of the course, sheet and full address before requesting a date", async () => {
    for (const changed of [provider.replace("2210","2211"),provider.replace("Latah Creek","Liberty Lake"),provider.replace("42-1","43-1")]) {
      const transport = stub(page,page,course.website,child,changed);
      expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
      expect(transport).toHaveBeenCalledTimes(1);
    }
  });

  it("requires an actual public opening for two players on that date", async () => {
    stub(page,page,course.website,child,provider,dated.replace('available="3"','available="1"'));
    expect(await proveOutdoorCalendar(course,date)).toBeUndefined();
    for (const changed of [dated.replace("Booking as Public","Sign in"),dated.replace("12/19/2026","12/20/2026")]) {
      stub(page,page,course.website,child,provider,changed);
      await expect(proveOutdoorCalendar(course,date)).rejects.toThrow("different public search");
    }
  });

  it("requires MeadowWood's own full county address, dates and provider identity",async()=>{
    const website="https://www.spokanecounty.gov/1234/MeadowWood";
    const venue={id:"meadow",name:"MeadowWood Golf Course",
      address:"24501 E Valleyway Ave, Liberty Lake, WA 99019, USA",website};
    const first=page.replace("Latah Creek","MeadowWood");
    const identity=provider.replace("Latah Creek","MeadowWood")
      .replace("2210 E Hangman Valley Road, Spokane, WA 99223","24501 E Valleyway Ave, Liberty Lake, WA 99019");
    stub(first,first,website,child,identity,dated.replace(provider,identity));
    expect(await proveOutdoorCalendar(venue,date)).toMatchObject({sourceUrl:website,bookingUrl:url});
    const transport=stub(first,first,website);
    expect(await proveOutdoorCalendar({...venue,address:"123 Main St, Town, CO 80001, USA"},date)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    stub(first,first,website);
    expect(await proveOutdoorCalendar(venue,date)).toBeUndefined();
  });
  it.each(["https://town.example/", "https://www.spokanecounty.gov/5678/Other-Page"])(
    "preserves unrelated /teetimes routes on %s but rejects redirects into a reviewed county venue", async website => {
    const first = '<h1>MeadowWood Golf Course</h1><a href="/teetimes">Book a Tee Time</a>';
    const identity = provider.replace("Latah Creek","MeadowWood")
      .replace("2210 E Hangman Valley Road, Spokane, WA 99223","123 Main St, Town, CO 80001");
    const target = new URL("/teetimes",website).href;
    const town = { id: "town", name: "MeadowWood Golf Course", address: "123 Main St, Town, CO 80001, USA", website };
    stub(first,frame,website,target,identity,dated.replace(provider,identity));
    expect(await proveOutdoorCalendar(town,date)).toMatchObject({
      sourceUrl:target, bookingUrl:url, apiMetadata:{provider:"TEEQUEST"},
    });
    for (const [root,next] of [[course.website,target],[website,course.website]]) {
      const transport = stub(first,frame,root,next,identity,dated.replace(provider,identity));
      expect(await proveOutdoorCalendar(town,date)).toBeUndefined();
      expect(transport).not.toHaveBeenCalled();
    }
  });
});
