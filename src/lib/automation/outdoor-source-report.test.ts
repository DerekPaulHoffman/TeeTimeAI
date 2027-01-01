import { describe, expect, it } from "vitest";
import { buildBrowserDiscovery } from "./browser-discovery";
import { collectOfficialSiteEvidence } from "./search-monitoring-discovery";
import { outdoorSourceHints, followOutdoorSourceHints, outdoorSourceFacts, outdoorSemanticObservation, outdoorSourceReportDue } from "./outdoor-source-report";
import { outdoorEvidenceObservation,outdoorReviewLeads } from "./outdoor-review-leads";

const base = "https://city.myvscloud.com/webtrac/web/search.html?module=gr";
it("keeps public calendars through a sitewide restroom closure without hiding a course closure", async () => {
  const url="https://minneapolishiawatha.cps.golf/onlineresweb/search-teetime";
  const website="https://www.minneapolisparks.org/golf/courses/hiawatha_golf_club/";
  const notice="Restrooms at Regional Park facilities are closed for the season";
  const evidence=(visibleText:string)=>({observedUrls:[],visibleText,finalUrl:website,
    linkCandidates:[{url,label:"Book a Tee Time"}]});
  for(const text of ["Tee Times. "+notice+" Explore Our Parks", "Restrooms are closed for winter.",
    "Hours Open for the season. Restrooms at Regional Park facilities are\nclosed for the season."]) {
    const page=evidence(text);
    expect(outdoorSourceFacts(page).paused).toBe(false);
    expect(await followOutdoorSourceHints(website,"Hiawatha Golf Course",page)).toEqual({
      reason:"CHECK_COURSE_IDENTITY",urls:[url]});
  }
  for (const text of ["Hours Closed for the season. "+notice, notice+". Golf course closed for winter.",
    "Course and restrooms are closed for the season.", "Online reservations are paused. "+notice,
    "Closed for the 2026 season.", "Tee times temporarily suspended. "+notice]) {
    expect(outdoorSourceFacts(evidence(text)).paused).toBe(true);
    expect(outdoorSourceHints(evidence(text)).reason).toBe("RESERVATIONS_PAUSED");
  }
});
it("keeps exact linked all-day public searches through the next scheduled review", () => {
  const home="https://example.org/golf/", path="https://town.cps.golf/onlineresweb/search-teetime";
  const hint=(url:string,label="Book a Tee Time")=>outdoorSourceHints({observedUrls:[url],
    visibleText:"Call for tee times",linkCandidates:[{url,label}]});
  for (const suffix of ["23","23.999722222222225"]) {
    const url=path+"?TeeOffTimeMin=0&TeeOffTimeMax="+suffix;
    const h=hint(url);
    expect(h).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[url]});
    const report={...h,version:4,navigationVersion:2,id:"c"+"a".repeat(24),name:"Town Golf Course",
      cycle:2,sourceWebsite:home,checked:new Date().toISOString(),evidenceKey:JSON.stringify([h.reason,h.urls])};
    expect(outdoorReviewLeads([report])).toMatchObject([{url,sourceWebsite:home}]);
    for(const label of ["","Sign In","Members Only","Shop","Waitlist"])expect(hint(url,label).urls).toEqual([]);
    for(const bad of [url+"&course=1",url+"&TeeOffTimeMin=0",url+"0",url.replace("https:","http:"),
      url.replace("Min=0","Min=9"),url.replace(".golf/",".golf:443/")])
      expect(hint(bad).urls).toEqual([]);
  }
});

it("keeps explicit public booking calendars without stale dates, waitlists or extra parameters", () => {
  const url = "https://booking.noteefy.app/e/9fbb9fe9-28e1-45f1-9a13-3b4df8bf6326";
  const get = (label:string, suffix:string) => outdoorSourceHints({observedUrls:[],
    linkCandidates:[{label,url:url+suffix}]}).urls;
  expect(get("Book a Tee Time","?date=2026-08-07")).toEqual([url]);
  expect(get("Join Waitlist","")).toEqual([]);
  expect(get("Book a Tee Time","?token=value")).toEqual([]);
  const round=base+"&NumberOfPlayers=4&secondarycode=45040&numberofholes=9";
  expect(outdoorSourceHints({observedUrls:[round,round+"0"]}).urls).toEqual([round]);
});

describe("bounded official booking navigation", () => {
  const home = "https://town.example/";
  const calendar = "https://town.cps.golf/";
  const initial = (urls = [home + "tee-times/"]) => ({ finalUrl: home, observedUrls: [],
    linkCandidates: urls.map(url => ({ url, label: "Book Tee Times" })) });

  it.each(["direct","rates"])("discovers a new public calendar while a call button remains (%s)",async mode=>{
    const landing=initial(["tel:5555551212"]);
    landing.linkCandidates.push({url:home+"membership/",label:"Membership"});
    const reads:string[]=[];
    const result=await followOutdoorSourceHints(home,"Town Golf Course",
      {...landing,visibleText:"Town Golf Course. Call for tee times."},async url=>{
        reads.push(url);
        const destination=mode==="rates" && url===home+"membership/" ? "/tee-times/" : calendar;
        return {finalUrl:url,html:'<h1>Town Golf Course</h1>Public play. Call for tee times.'+
          '<a href="tel:5555551212">Tee Times</a><a href="'+destination+'">Book Tee Times</a>'};
      });
    expect(reads).toEqual([home+"membership/",...(mode==="rates"?[home+"tee-times/"]:[])]);
    expect(result).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
  });

  it("keeps the phone finding when a public overview cannot establish a unique named link",async()=>{
    const start={...initial([]),visibleText:"Town Golf Course. Call for tee times.",
      linkCandidates:[{url:home+"membership/",label:"Membership"}]};
    for(const markup of ["",'<h1>Other Course</h1>Public play','<h1>Town Golf Course</h1>Members only',
      '<h1>Town Golf Course</h1>Public play. Online reservations temporarily suspended.',
      '<h1>Town Golf Course</h1>Public play<a href="https://other.cps.golf/">Tee Times</a>',
      '<h1>Town Golf Course</h1>Public play<a href="/login">Tee Times</a>']){
      const result=await followOutdoorSourceHints(home,"Town Golf Course",start,async url=>({
        finalUrl:url,html:markup+'<a href="'+calendar+'">Book Tee Times</a>'}));
      expect(result).toEqual({reason:"CHECK_PHONE",urls:[]});
    }
    for(const text of ["Other Course","Town Golf Course. Private Golf Club","Town Golf Course. Members only"]){
      let count=0;
      await followOutdoorSourceHints(home,"Town Golf Course",{...start,visibleText:text+". Call for tee times."},
        async()=>{count++;throw Error("should not navigate");});
      expect(count).toBe(0);
    }
  });

  it.each(["direct","frame","intermediate"])("hands off one new public calendar from a membership overview (%s)",async mode=>{
    const name="Town Golf Course",checked="2030-01-01T12:00:00.000Z";
    const reads:string[]=[];
    const page=await collectOfficialSiteEvidence(home,async input=>{
      reads.push(String(input));
      return new Response('<h1>Town Golf Course</h1><a href="/membership">Membership</a>',
        {headers:{"Content-Type":"text/html"}});
    },name);
    const result=await followOutdoorSourceHints(home,name,page,async url=>{
      reads.push(url);
      const html=mode==="intermediate" && url===home+"membership" ? '<a href="/tee-times/">Tee Times</a>' :
        mode==="frame" ? `<iframe src="${calendar}"></iframe>` : `<a href="${calendar}">Book Tee Times</a>`;
      return {finalUrl:url,html};
    });
    expect(reads).toEqual([home,home+"membership",...(mode==="intermediate"?[home+"tee-times/"]:[])]);
    expect(result).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
    const observation=outdoorEvidenceObservation(result,{reason:"NEEDS_RENDERED_REVIEW",urls:[]},checked);
    const row={id:"c"+"b".repeat(24),cycle:1,checked,name,sourceWebsite:home,version:4,navigationVersion:2,...result,...observation};
    expect(observation.changedAt).toBe(checked);
    expect(outdoorReviewLeads([row],Date.parse(checked))).toEqual([expect.objectContaining({url:calendar,sourceWebsite:home})]);
  });

  it("keeps the saved HTTP identity when its official home upgrades to HTTPS",async()=>{
    const saved="http://town.example/",overview=home+"membership/";
    const requests:string[]=[];
    const result=await followOutdoorSourceHints(saved,"Town Golf Course",{
      finalUrl:home,observedUrls:[],linkCandidates:[{url:overview,label:"Membership"}],
    },async url=>{
      requests.push(url);
      return {finalUrl:url,html:`<a href="${calendar}">Book Tee Times</a>`};
    });
    expect(requests).toEqual([overview]);
    expect(result).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
  });

  it("keeps public membership research bounded and rejects login, competing, redirected and private leads",async()=>{
    const overview=home+"membership";
    const landing=(urls:string[])=>({...initial([]),linkCandidates:urls.map(url=>({url,label:"Membership"}))});
    for(const urls of [[overview,overview+"/"],[home+"members/"],[home+"membership?join=1"],
      ["https://other.example/membership"],[home+"account/membership"]]) {
      const reads:string[]=[];
      await followOutdoorSourceHints(home,"Town Golf Course",landing(urls),async url=>{
        reads.push(url);return {finalUrl:url,html:""};
      });
      expect(reads).toEqual([]);
    }
    for(const [html,redirect] of [
      ['<a href="/sign-in">Book Tee Times</a>',false],
      ['<a href="/members/tee-times/">Book Tee Times</a>',false],
      [`<a href="${calendar}">Member Tee Times</a>`,false],
      [`<a href="${calendar}">Book Tee Times</a><a href="https://other.cps.golf/">Book Tee Times</a>`,false],
      [`<a href="${calendar}">Book Tee Times</a>`,true],
      [`<a href="${calendar}?token=private">Book Tee Times</a>`,false],
      ['<a href="/tee-times/">Tee Times</a>',false],
    ] as const) {
      const reads:string[]=[];
      const result=await followOutdoorSourceHints(home,"Town Golf Course",landing([overview]),async url=>{
        reads.push(url);
        return {finalUrl:redirect?home+"sign-in":url,html:url===overview?html:'<a href="/third/">Tee Times</a>'};
      });
      expect(result.urls).toEqual([]);
      expect(reads).toEqual(html.includes('"/tee-times/"')?[overview,home+"tee-times/"]:[overview]);
    }
  });

  it("follows the encoded-space official tee-time page and retains only a newly advertised calendar", async () => {
    const detail = home + "Tee%20Times.html", reads: string[] = [];
    expect(outdoorSourceHints(initial([detail])).urls).toEqual([detail]);
    const result = await followOutdoorSourceHints(home, "Town Golf Course", {
      ...initial([detail]), visibleText: "Call the golf shop for tee times.",
    }, async url => {
      reads.push(url);
      return { finalUrl: url, html: `<h1>Town Golf Course</h1><a href="${calendar}">Book Tee Times</a>` };
    });
    expect(reads).toEqual([detail]);
    expect(result).toEqual({ reason: "CHECK_COURSE_IDENTITY", urls: [calendar] });
  });

  it("keeps a single CPS lead through its own public search redirect, never a second menu choice",async()=>{
    const detail=home+"Tee%20Times.html",tenant="https://town.cps.golf/",search=tenant+"onlineresweb/search-teetime";
    const name="Town Golf Course",menu='<h1>Town Golf Course</h1><a href="/Tee Times.html">Tee Times</a>';
    const html=menu+'<a href="'+tenant+'">Book a Tee Time</a>';
    const initial=await collectOfficialSiteEvidence(home,async input=>String(input)===tenant?
      new Response(null,{status:302,headers:{Location:search}}):new Response(
        String(input)===home?menu:String(input)===detail?html:"",{headers:{"Content-Type":"text/html"}}),name);
    expect(initial.finalUrl).toBe(search);
    const read=async(finalUrl:string)=>({html,finalUrl});
    expect(await followOutdoorSourceHints(home,name,initial,read)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[tenant]});
    for(const other of [{finalUrl:search+"?account=1"},{finalUrl:search.replace("town.","other.")},
      {linkCandidates:[...initial.linkCandidates??[],{url:search,label:"Reserve Tee Times"}]}])
      expect((await followOutdoorSourceHints(home,name,{...initial,...other},read)).urls).toEqual([]);
  });

  it.each([["https://town.book.teeitup.com/?course=41","Find Tee Times"],
    ["https://town.cps.golf/","Book a Tee Time"],
    ["https://town.cps.golf/","Reserve a Tee Time"]])("checks collected phone instructions for %s labelled %s",async(sheet,label)=>{
    const detail=home+"Tee%20Times.html";
    const name="Town Golf Course",menu='<h1>Town Golf Course</h1><a href="/Tee Times.html">Tee Times</a>';
    const html=menu+'Please call the pro shop to reserve tee times.<a href="'+sheet+'">'+label+'</a>';
    const initial=await collectOfficialSiteEvidence(home,async input=>new Response(
      String(input)===home?menu:String(input)===detail?html:"",{headers:{"Content-Type":"text/html"}}),name);
    const reads:string[]=[];
    const report=await followOutdoorSourceHints(home,name,initial,async finalUrl=>{
      reads.push(finalUrl);return {html,finalUrl};
    });
    expect(reads).toEqual([detail]);
    expect(report).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[sheet]});
    for(const page of [html.replace("<a href=\"https:","<a hidden href=\"https:"),html.replace("Town Golf","Other Golf"),
      html.replace("town.","other."),html+"Closed for the season.",
      html+'<a href="https://other.example/times">Tee Times</a>']) {
      const stale=await followOutdoorSourceHints(home,name,initial,async finalUrl=>({html:page,finalUrl}));
      expect(stale.urls,page).toEqual([]);
    }
    const redirect=await followOutdoorSourceHints(home,name,initial,async()=>({html,finalUrl:home+"other"}));
    expect(redirect.urls).toEqual([]);
    const conflict=await followOutdoorSourceHints(home,name,{...initial,
      linkCandidates:[...initial.linkCandidates??[],{label:"Tee Times",url:"https://other.example/times"}]},
      async finalUrl=>{reads.push(finalUrl);return {html,finalUrl};});
    expect(conflict.urls).toEqual([]);
    expect(reads).toEqual([detail]);
  });

  it("preserves phone-only evidence when the encoded page still requests a call or cannot be read", async () => {
    const source = { ...initial([home + "Tee%20Times.html"]), visibleText: "Call the golf shop for tee times." };
    for (const html of ["Please call the shop to reserve tee times.", '<a href="tel:5555551212">Book Tee Times</a><p>Call for tee times.</p>']) {
      expect(await followOutdoorSourceHints(home, "Town Golf Course", source, async finalUrl => ({ finalUrl, html })))
        .toEqual({ reason: "CHECK_PHONE", urls: [] });
    }
    expect(await followOutdoorSourceHints(home, "Town Golf Course", source, async () => { throw Error("unavailable"); }))
      .toEqual({ reason: "CHECK_PHONE", urls: [] });
  });

  it("keeps the existing two-page budget for encoded-space navigation", async () => {
    const reads: string[] = [];
    const result = await followOutdoorSourceHints(home, "Town Golf Course", initial([home + "Tee%20Times.html"]), async url => {
      reads.push(url);
      return { finalUrl: url, html: `<a href="/More%20Tee%20Times${reads.length}.html">Book Tee Times</a>` };
    });
    expect(reads).toEqual([home + "Tee%20Times.html", home + "More%20Tee%20Times1.html"]);
    expect(result.urls).not.toContain(calendar);
  });

  it.each(["/../tee-times/", "/golf/./tee-times/", "/golf/../tee-times/", "/%2e%2e/tee-times/",
    "/%252e%252e/tee-times/", "/tee%2ftimes/", "/tee%2Ftimes/", "/tee%5ctimes/", "/tee%255ctimes/",
    "/tee%00times/", "/tee%0atimes/", "/tee%09times/", "/Tee%2520Times.html", "/%20..%20/tee-times/",
    "/golf//tee-times/", "/golf\\tee-times/", "/sign%20in/tee-times/"])("rejects unsafe encoded or traversing navigation %s", async path => {
    const url = home.slice(0, -1) + path, reads: string[] = [];
    expect(outdoorSourceHints(initial([url])).urls).toEqual([]);
    await followOutdoorSourceHints(home, "Town Golf Course", initial([url]), async finalUrl => {
      reads.push(finalUrl); return { finalUrl, html: `<a href="${calendar}">Book Tee Times</a>` };
    });
    expect(reads).toEqual([]);
  });

  it.each(["https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://town.local/", "https://town.internal/",
    "https://town..example/", "https://user:pass@town.example/", "https://town.example:8443/"])("does not follow an unsafe source authority %s", async unsafeHome => {
    const url = unsafeHome + "Tee%20Times.html", reads: string[] = [];
    expect(outdoorSourceHints({ observedUrls: [], linkCandidates: [{ url, label: "Book Tee Times" }] }).urls).toEqual([]);
    await followOutdoorSourceHints(unsafeHome, "Town Golf Course", { finalUrl: unsafeHome, observedUrls: [],
      linkCandidates: [{ url, label: "Book Tee Times" }] }, async finalUrl => {
      reads.push(finalUrl); return { finalUrl, html: `<a href="${calendar}">Book Tee Times</a>` };
    });
    expect(reads).toEqual([]);
  });

  it("rejects an encoded-space intermediate page that redirects off site", async () => {
    const source = { ...initial([home + "Tee%20Times.html"]), visibleText: "Call for tee times." };
    expect(await followOutdoorSourceHints(home, "Town Golf Course", source, async () => ({
      finalUrl: "https://other.example/Tee%20Times.html", html: `<a href="${calendar}">Book Tee Times</a>`,
    }))).toEqual({ reason: "CHECK_PHONE", urls: [] });
  });

  it("observes a pause separately from a still-advertised link and notices reopening at the same URL", async () => {
    const linked={...initial([calendar]),visibleText:"Online reservations will be paused for the next several months."};
    expect(outdoorSourceHints(linked)).toEqual({reason:"RESERVATIONS_PAUSED",urls:[calendar]});
    expect(outdoorSourceHints({...linked,visibleText:"Book online tee times."}))
      .toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
    expect(outdoorSourceHints({...linked,visibleText:"Tee times are not currently available for the selected date."}))
      .toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
    const observations:ReturnType<typeof outdoorSourceFacts>[]=[];
    expect(await followOutdoorSourceHints(home,"Town Golf Course",{...initial(),visibleText:linked.visibleText},async(finalUrl)=>({
      finalUrl,html:`<h1>Town Golf Course</h1><a href="${calendar}">Book Tee Times</a>`,
    }),evidence=>observations.push(outdoorSourceFacts(evidence,"Town Golf Course"))))
      .toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
    expect(observations.some(fact=>fact.paused)).toBe(true);
    expect(await followOutdoorSourceHints(home,"Town Golf Course",linked)).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
  });

  it.each(["Gift Card", "Gift Cards", "Join Waitlist"])("keeps account evidence when %s shares the official booking URL", label => {
    const url = "https://www.driverpos.io/ixUNO1vB/sign-in";
    expect(outdoorSourceHints({ observedUrls: [url], linkCandidates: [
      { url, label }, { url, label: "Special Events Registration" },
      { url, label: "Book Tee Time" },
    ] })).toEqual({ reason: "SIGN_IN_LINK", urls: [] });
    expect(outdoorSourceHints({ observedUrls: [calendar], linkCandidates: [
      { url: calendar, label: "Gift Cards" }, { url: calendar, label: "Book Tee Times" },
    ] }).urls).toEqual([calendar]);
  });

  it("returns a public calendar through two linked official pages without fetching the provider", async () => {
    const reads: string[] = [];
    const result = await followOutdoorSourceHints(home, "Town Golf Course", initial(), async url => {
      reads.push(url);
      return { finalUrl: url, html: reads.length === 1
        ? '<a href="/online-tee-times/">Online Tee Times</a>'
        : `<a href="${calendar}">Book Tee Times</a>` };
    });
    expect(reads).toEqual([home + "tee-times/", home + "online-tee-times/"]);
    expect(result).toEqual({ reason: "CHECK_COURSE_IDENTITY", urls: [calendar] });
  });

  it("keeps embedded recognized calendars as passive evidence without reading the frame", async () => {
    const reads: string[] = [];
    const result = await followOutdoorSourceHints(home, "Town Golf Course", initial(), async url => {
      reads.push(url);
      return { finalUrl: url, html: `<iframe src="${calendar}"></iframe><iframe src="https://assets.example/tee-times/script"></iframe>` };
    });
    expect(reads).toEqual([home + "tee-times/"]);
    expect(result).toEqual({ reason: "CHECK_COURSE_IDENTITY", urls: [calendar] });
  });

  it.each(["https://other.example/tee-times/", home + "account/tee-times/",
    home + "tee-times/?token=secret", home + "tee-times/#login", "https://user:pass@town.example/tee-times/"])(
    "does not follow unsafe or off-site navigation %s", async url => {
      let reads = 0;
      await followOutdoorSourceHints(home, "Town Golf Course", initial([url]), async () => {
        reads++; throw Error("must not read");
      });
      expect(reads).toBe(0);
    });

  it("rejects competing links and ambiguous provider calendars", async () => {
    const read = async (url: string) => ({ finalUrl: url,
      html: `<a href="${calendar}">Book Tee Times</a><a href="https://other.cps.golf/">Book Tee Times</a>` });
    expect(await followOutdoorSourceHints(home, "Town Golf Course", initial(), read))
      .toEqual({ reason: "NEEDS_RENDERED_REVIEW", urls: [] });
    expect(await followOutdoorSourceHints(home, "Town Golf Course", initial([home + "one/", home + "two/"]),
      async () => { throw Error("must not read"); }))
      .toEqual({ reason: "NEEDS_RENDERED_REVIEW", urls: [] });
  });

  it.each(["tel:5555551212", "https://www.driverpos.io/fixture/sign-in", home + "account/tee-times/"])(
    "retains one public calendar beside an old non-calendar destination %s without fetching either", async old => {
      let reads = 0;
      const result = await followOutdoorSourceHints(home, "Town Golf Course", initial([old, calendar]), async () => {
        reads++; throw Error("No provider or account reads allowed");
      });
      expect(result).toEqual({ reason: "CHECK_COURSE_IDENTITY", urls: [calendar] });
      expect(reads).toBe(0);
      const row = {version:4,navigationVersion:2,id:"c"+"a".repeat(24),name:"Town Golf Course",cycle:2,
        sourceWebsite:home,checked:"2030-01-01T12:00:00.000Z",...result,
        ...outdoorEvidenceObservation(result,undefined,"2030-01-01T12:00:00.000Z")};
      expect(outdoorReviewLeads([row], Date.parse(row.checked))).toEqual([
        expect.objectContaining({url:calendar,sourceWebsite:home}),
      ]);
    },
  );

  it("follows a single official intermediate page beside a phone link and keeps real calendar competition unresolved", async () => {
    const reads: string[] = [];
    const result = await followOutdoorSourceHints(home, "Town Golf Course", initial(["tel:5555551212", home+"tee-times/"]), async url => {
      reads.push(url);
      return {finalUrl:url,html:`<a href="https://www.driverpos.io/fixture/sign-in">Book Tee Times</a><a href="${calendar}">Book Tee Times</a>`};
    });
    expect(reads).toEqual([home+"tee-times/"]);
    expect(result).toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
    expect(await followOutdoorSourceHints(home,"Town Golf Course",initial([
      "tel:5555551212",calendar,"https://other.cps.golf/",
    ]))).toEqual({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
  });

  it("bounds cycles and failed reads, and rejects redirected evidence", async () => {
    let reads = 0;
    await followOutdoorSourceHints(home, "Town Golf Course", initial(), async url => {
      reads++; return { finalUrl: url, html: '<a href="/tee-times/">Book Tee Times</a>' };
    });
    expect(reads).toBe(1);
    expect(await followOutdoorSourceHints(home, "Town Golf Course", initial(), async () => {
      throw Error("unavailable");
    })).toEqual(outdoorSourceHints(initial()));
    expect(await followOutdoorSourceHints(home, "Town Golf Course", initial(), async () => ({
      finalUrl: "https://other.example/tee-times/", html: `<a href="${calendar}">Book Tee Times</a>`,
    }))).toEqual(outdoorSourceHints(initial()));
  });
});

it("refreshes invalid, future and obsolete cache rows without repeatedly refreshing current observations",()=>{
  const now=Date.parse("2026-12-24T12:00Z"),fresh={navigationVersion:2,semanticVersion:1,semanticKey:"[]",checked:new Date(now).toISOString()};
  expect(outdoorSourceReportDue(fresh,now)).toBe(false);
  for(const row of [undefined,{...fresh,checked:"invalid"},{...fresh,checked:new Date(now+1000).toISOString()},
    {...fresh,checked:new Date(now-86400000).toISOString()},{...fresh,semanticVersion:undefined},{...fresh,navigationVersion:1},
    {...fresh,semanticKey:'["PRIVATE_VALUE"]'}])
    expect(outdoorSourceReportDue(row,now)).toBe(true);
});
it("baselines all migrated reports without a retry storm and dates only later stable semantic changes",()=>{
  const checked="2026-12-24T12:00:00Z",oldChange="2026-12-01T12:00:00Z";
  const privateFacts=outdoorSourceFacts({observedUrls:[],visibleText:"Town Golf Course is a private golf club and learning center."},"Town Golf Course");
  const publicFacts=outdoorSourceFacts({observedUrls:[],visibleText:"Town Golf Course is a public golf course. 18-hole play. Visitors welcome."},"Town Golf Course");
  for(let index=0;index<27;index++)expect(outdoorSemanticObservation([privateFacts],{changedAt:oldChange},checked,oldChange).changedAt).toBe(oldChange);
  const baseline=outdoorSemanticObservation([privateFacts],undefined,checked);
  expect(baseline.changedAt).toBeNull();
  expect(outdoorSemanticObservation([privateFacts,privateFacts],baseline,checked)).toEqual(baseline);
  const changed=outdoorSemanticObservation([publicFacts],baseline,checked);
  expect(changed.changedAt).toBe(checked);expect(changed.semanticKey).not.toBe(baseline.semanticKey);
  const later="2026-12-25T12:00:00Z";
  expect(outdoorSemanticObservation([publicFacts],changed,later,changed.changedAt)).toEqual(changed);
  expect(outdoorSourceFacts({observedUrls:[],visibleText:"Town Golf Course is a public golf course. 18-hole play. Visitors welcome. Weather advertisement updated."},"Town Golf Course")).toEqual(publicFacts);
});
it("passes only validated stable semantics to the existing generic lead handoff",()=>{
  const checked=new Date().toISOString(),hints={reason:"CHECK_COURSE_IDENTITY",urls:["https://town.cps.golf/"]};
  const facts=[outdoorSourceFacts({observedUrls:[],visibleText:"Town Golf Course is a public golf course."},"Town Golf Course")];
  const row={id:"c"+"a".repeat(24),name:"Town Golf Course",cycle:1,version:4,navigationVersion:2,
    sourceWebsite:"https://town.example/",checked,...hints,...outdoorEvidenceObservation(hints,undefined,checked),
    ...outdoorSemanticObservation(facts,undefined,checked)};
  expect(outdoorReviewLeads([row])[0]).toMatchObject({semanticKey:row.semanticKey,changedAt:null});
  const invalid=outdoorReviewLeads([{...row,semanticKey:'["PRIVATE_VALUE"]'}])[0];
  expect(invalid).not.toHaveProperty("semanticKey");expect(JSON.stringify(invalid)).not.toContain("PRIVATE_VALUE");
});
it("retains an official WebTimes facility code without accepting arbitrary query strings", () => {
  const url = "https://book.cgsteetimes.com/asp/default.asp?abc";
  const linkCandidates = [url, url + "&session=foo", url.replace("abc", "key=secret")]
    .map(url => ({ url, label: "Book a Tee Time" }));
  expect(outdoorSourceHints({ observedUrls: [], linkCandidates }).urls).toEqual([url]);
});
function discover(url: string) {
  return buildBrowserDiscovery({
    courseId: "test",
    courseName: "Town Golf Course",
    sourceUrl: "https://town.example/",
    finalUrl: "https://town.example/",
    observedUrls: [url],
    linkCandidates: [{ label: "Book Tee Times", url }],
  });
}
describe("outdoor source recovery", () => {
  it("excludes calendar assets and unlabeled requests from course leads", () => {
    const asset = "https://assets.example.com/public-teetime/manifest.json";
    expect(outdoorSourceHints({
      observedUrls: [asset, "https://assets.example.com/tee-times/script"],
      linkCandidates: [{url:asset,label:"Book tee times"}],
    }).urls).toEqual([]);
  });
  it("preserves the WebTrac facility selector while ignoring detail view", () => {
    expect(
      discover(base + "&display=detail&secondarycode=2").apiMetadata,
    ).toMatchObject({
      provider: "WEBTRAC",
      courseCode: "2",
      bookingBaseUrl: base + "&secondarycode=2",
    });
  });
  it.each([
    "&display=detail",
    "&display=detail&secondarycode=1&action=checkout",
    "&secondarycode=1&display=detail&display=detail",
    "&display=other&secondarycode=2",
  ])("does not broaden authorization for %s", (query) => {
    expect(discover(base + query).apiMetadata).toBeUndefined();
  });
  it("finds an embedded course calendar without issuing requests to the frame", async () => {
    const fetched: string[] = [];
    const url = "https://bookateetime.teequest.com/course/48";
    const page = await collectOfficialSiteEvidence(
      "https://town.example/",
      async (input) => {
        fetched.push(String(input));
        return new Response(
          '<h1>Town Golf Course</h1><iframe src="' +
            url +
            '"></iframe><a href="/yardage-book/">Yardage Book</a><a href="/reserve-a-shelter/">Reserve a shelter</a>',
          { headers: { "Content-Type": "text/html" } },
        );
      },
      "Town Golf Course",
    );
    expect(outdoorSourceHints(page).urls).toEqual([url]);
    expect(fetched).toHaveLength(1);
  });
  it("rejects private links and unrelated products even when repeated without a label", () => {
    const linkCandidates = [
      "/members/tee-times",
      "/tee-times?token=abc",
      "/reserve-a-shelter",
      "/outing",
      "/tee-times",
    ].map((path) => ({
      url: "https://example.com" + path,
      label: "Members Only Tee Times",
    }));
    expect(
      outdoorSourceHints({
        linkCandidates,
        observedUrls: linkCandidates.map((x) => x.url),
      }).urls,
    ).toEqual([]);
  });
  it("recognizes a walk-on facility with an explicit instruction and still reads a new booking link",()=>{
    const visibleText="Pierce Park Greens is a walk-on facility. There’s no need for tee\ntimes.";
    const guide={observedUrls:[],visibleText};
    expect(outdoorSourceFacts(guide).walkIn).toBe(true);
    expect(outdoorSourceHints(guide)).toEqual({reason:"CHECK_WALK_IN",urls:[]});
    const url="https://public.book.teeitup.com/?course=1234";
    expect(outdoorSourceHints({...guide,linkCandidates:[{label:"Book Tee Times",url}]}))
      .toEqual({reason:"CHECK_COURSE_IDENTITY",urls:[url]});
    for(const text of ["No tee time required for practice","Walk-on facility near public golf",
      "No longer a walk-on facility. No tee time required for lessons."]) {
      expect(outdoorSourceFacts({...guide,visibleText:text}).walkIn).toBe(false);
      expect(outdoorSourceHints({...guide,visibleText:text}).reason).not.toBe("CHECK_WALK_IN");
    }
  });
  it("keeps phone and walk-in clues separate from calendar proof", () => {
    expect(
      outdoorSourceHints({
        observedUrls: [],
        visibleText: "Call today for tee times!",
      }).reason,
    ).toBe("CHECK_PHONE");
    expect(
      outdoorSourceHints({
        observedUrls: [],
        visibleText: "We don't take tee times",
      }).reason,
    ).toBe("CHECK_WALK_IN");
  });
});
