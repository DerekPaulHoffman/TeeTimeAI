import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { detachedSourceCursor, runOutdoorSourceReport } from "../../../scripts/automation/outdoor-source-report";
import { outdoorSourceFacts } from "./outdoor-source-report";
import { outdoorReviewLeads } from "./outdoor-review-leads";
import { isUnprocessedOutdoorReviewSignal } from "./outdoor-responder-maintenance";

const mocks=vi.hoisted(()=>({read:vi.fn(),write:vi.fn(),rename:vi.fn(),query:vi.fn(),collect:vi.fn(),official:vi.fn(),pinned:vi.fn()}));
vi.mock("node:fs",()=>({readFileSync:mocks.read,writeFileSync:mocks.write,renameSync:mocks.rename}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:mocks.query}}));
vi.mock("@/lib/automation/search-monitoring-discovery",async importOriginal=>({
  ...await importOriginal<typeof import("./search-monitoring-discovery")>(),collectOfficialSiteEvidence:mocks.collect,
  readOfficialOutdoorPage:mocks.official,createAddressPinnedPublicFetch:()=>mocks.pinned}));

const now=new Date("2026-12-24T15:00:00Z");
const checkedBeforeExpiry=(minutes:number)=>new Date(+now-86400000+minutes*60000).toISOString();
const id=(n:number)=>"c"+String(n).padStart(24,"0");
const row=(n:number)=>({id:id(n),name:"Public Course "+n,state:"CT",website:"https://course"+n+".example/",
  address:"10 Main St, Town CT",metadata:null,timeZone:"America/New_York",cycle:1,failure:"UNSUPPORTED_FAMILY"});
const prior=(n:number,checked=now.toISOString())=>({...row(n),version:4 as const,navigationVersion:2,semanticVersion:1,
  checked,reason:"NO_PUBLIC_BOOKING_LINK",urls:[],sourceWebsite:row(n).website,
  semanticKey:JSON.stringify([JSON.stringify(outdoorSourceFacts({observedUrls:[]}))]),changedAt:null});
const output=()=>JSON.parse(mocks.write.mock.calls.at(-1)![1]) as ReturnType<typeof prior>[];
let originalArgv:string[];

beforeEach(()=>{
  vi.resetAllMocks();vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(now);
  originalArgv=process.argv;process.argv=["node","unrelated-test.ts"];
  vi.spyOn(console,"log").mockImplementation(()=>{});
  vi.stubGlobal("fetch",vi.fn(()=>{throw Error("External calls forbidden");}));
  mocks.official.mockRejectedValue(Error("Unexpected official read"));
  mocks.collect.mockResolvedValue({observedUrls:[],visibleText:"Public golf course"});
});
afterEach(()=>{process.argv=originalArgv;vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers();});

function setup(originals:number[],rows:ReturnType<typeof row>[],cache:ReturnType<typeof prior>[]=[]){
  mocks.read.mockImplementation((path:string)=>JSON.stringify(path.endsWith("outdoor-ids.json")?originals.map(id):cache));
  mocks.query.mockResolvedValue(rows);
}

it.each(["confirmed","unrelated","lookup failure","paused"])("requires exact site evidence on a first calendar hint (%s)",async mode=>{
  const course={...row(9),failure:"MISSING_METADATA"};
  const url="https://test.cps.golf/";
  setup([9],[course]);
  mocks.collect.mockResolvedValue({observedUrls:[],visibleText:mode==="paused"?"Online booking is paused":"Public golf course",
    linkCandidates:[{url,label:"Book Tee Times"}]});
  mocks.query.mockResolvedValueOnce([course]);
  if(mode==="lookup failure")mocks.query.mockRejectedValueOnce(Error("unavailable"));
  else mocks.query.mockResolvedValueOnce(mode==="confirmed"?[{matched:true}]:[]);
  await runOutdoorSourceReport();
  if(mode==="lookup failure") {
    expect(output()).toEqual([]);
    setup([9],[course]);mocks.query.mockResolvedValueOnce([course]).mockResolvedValueOnce([{matched:true}]);
    await runOutdoorSourceReport();
  }
  if(mode==="paused"){
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(output()[0].changedAt).toBeNull();
    return;
  }
  const [lead]=outdoorReviewLeads(output(),+now);
  expect(lead).toMatchObject({url,sourceWebsite:course.website,changedAt:mode==="unrelated"?null:now.toISOString()});
  expect(isUnprocessedOutdoorReviewSignal(lead,[],now)).toBe(mode!=="unrelated");
});

const pierce={...row(1),name:"Pierce Park Greens",state:"ID",timeZone:"America/Boise",failure:"MISSING_SOURCE",
  address:"5812 N Pierce Park Ln, Boise, ID 83714, USA",website:"https://www.pierceparkgreens.com/"};

it.each(["ordinary","redirect","replacement","faq"])("stops at challenged course instructions with the real collector (%s)",async mode=>{
  const {collectOfficialSiteEvidence}=await vi.importActual<typeof import("./search-monitoring-discovery")>("./search-monitoring-discovery");
  const base="https://town.ezlinksgolf.com/index.html";
  const course={...row(1),name:"Southington Country Club",failure:"CHALLENGE",detectedBookingUrl:base,
    website:"http://www.course1.example/"};
  const home=row(1).website,detail=home+(mode==="faq"?"book-now/":"book-tee-times/");
  const url=mode==="replacement"?"https://town.cps.golf/":base+"#/search";
  const html=(body:string)=>new Response("<html><body><h1>"+course.name+"</h1>"+body+"</body></html>",
    {headers:{"Content-Type":"text/html"}});
  const reads:string[]=[];
  mocks.pinned.mockImplementation(async (input:string,init:RequestInit)=>{
    reads.push(String(input));
    if(init.redirect!=="manual")throw Error("Unexpected redirect policy");
    if(String(input)==="https://www.course1.example/")return Response.redirect(home,301);
    if(String(input)===home)return html(mode==="faq"?
      '<a href="/faq/">FAQ</a><a href="'+detail+'">Book Now</a>':'<a href="'+detail+'">Book Tee Times</a>');
    if(String(input)===home+"faq/")return html('<a href="/faq/submission">Booking instructions</a>');
    if(String(input)===detail)return mode==="redirect"?Response.redirect(base,302):
      html('<a href="'+url+'">For Public – Book Tee Times</a>'+
        '<a href="https://townfull.ezlinksgolf.com/index.html#/search">For Full Members – Book Tee Times</a>');
    return html("Calendar application");
  });
  mocks.collect.mockImplementation((site,fetcher,...rest)=>collectOfficialSiteEvidence(site,fetcher??mocks.pinned,...rest));
  setup([1],[course]);
  await runOutdoorSourceReport();
  expect(reads).toEqual(["https://www.course1.example/",home,detail]);
  if(mode==="redirect") {
    expect(output()[0]).toMatchObject({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
    expect(outdoorReviewLeads(output(),+now)).toEqual([]);
  } else expect(output()[0]).toMatchObject({reason:mode==="replacement"?"CHECK_COURSE_IDENTITY":"KNOWN_CALENDAR_LINK",urls:[url]});
  expect(mocks.official).not.toHaveBeenCalled();
});

it.each([["public","https"],["book now","https"],["public","http"],["book now","http"]])(
  "recognizes the same challenged calendar behind a %s button on a saved %s home",async(mode,scheme)=>{
  const base="https://town.ezlinksgolf.com/";
  const course={...row(1),failure:"CHALLENGE",detectedBookingUrl:base+"index.html",website:scheme+"://www.course1.example/"};
  const finalUrl=mode==="public"?row(1).website+"book-tee-times/":"https://www.course1.example/book-now/";
  const links=mode==="public"?[
    {label:"For Public – Book Tee Times",url:base+"index.html#/search"},
    {label:"For Full Members – Book Tee Times",url:"https://townfull.ezlinksgolf.com/index.html#/search"},
    {label:"For Men’s Club Members – Book Tee Times",url:"https://townmc.ezlinksgolf.com/index.html#/search"},
  ]:[{label:"BOOK NOW",url:base}];
  const page={finalUrl,observedUrls:links.map(l=>l.url),visibleText:course.name+" | Golf",
    linkCandidates:[{label:mode==="public"?"Book Tee Times":"Book Now",url:finalUrl},...links]};
  setup([1],[course]);
  mocks.collect.mockResolvedValue(page);
  await runOutdoorSourceReport();
  expect(output()[0]).toMatchObject({reason:"KNOWN_CALENDAR_LINK",urls:[links[0].url]});
  expect(outdoorReviewLeads(output(),+now)).toEqual([]);
  expect(mocks.official).not.toHaveBeenCalled();
  // Only the official public button changed, not the membership links.
  const priorReport=output(),newLink="https://town.cps.golf/";
  vi.setSystemTime(+now+86400001);
  setup([1],[course],priorReport);
  links[0].url=newLink;
  mocks.collect.mockResolvedValue({...page,visibleText:course.name+" | Public tee times",
    observedUrls:links.map(l=>l.url)});
  await runOutdoorSourceReport();
  const leads=outdoorReviewLeads(output(),Date.now());
  expect(leads).toHaveLength(1);
  expect(leads[0]).toMatchObject({url:newLink,sourceWebsite:course.website,changedAt:new Date().toISOString()});
  expect(mocks.official).not.toHaveBeenCalled();
});

it.each(["competing","member","login","different name","challenge","secret","paused","different tenant","unlabeled"])(
  "keeps %s booking-page evidence out of the review queue",async mode=>{
    const course={...row(1),failure:"CHALLENGE",detectedBookingUrl:"https://town.ezlinksgolf.com/index.html"};
    const finalUrl=course.website+"book-now/";
    const url=mode==="secret"?"https://town.cps.golf/?token=123":mode==="login"?"https://town.cps.golf/login":
      mode==="different tenant"?"https://othertown.ezlinksgolf.com/":"https://town.cps.golf/";
    const label=mode==="member"?"For Members – Book Tee Times":mode==="unlabeled"?"More info":"Book Now";
    const links=[{url:finalUrl,label:"Book Now"},{url,label}];
    if(mode==="competing")links.push({label:"Book Tee Times",url:"https://other.example/tee-times/"});
    const notice=mode==="challenge"?"Verify you are human":mode==="paused"?"Online booking is paused":"";
    setup([1],[course]);
    mocks.collect.mockResolvedValue({finalUrl,observedUrls:[url],linkCandidates:links,
      visibleText:(mode==="different name"?"Other Golf Course":course.name)+" | Public tee times. "+notice});
    await runOutdoorSourceReport();
    expect(outdoorReviewLeads(output(),+now)).toEqual([]);
    expect(mocks.official).not.toHaveBeenCalled();
  });

it.each(["http://www.course1.example/book-now/","https://other.example/book-now/",
  "https://www.course1.example:8443/book-now/","https://secure@www.course1.example/book-now/",
  "https://www.course1.example/book-now/?ref=private","https://www.course1.example/book-now/#private"])(
  "rejects a downgrade or a change of site or scope to %s",async finalUrl=>{
    const course={...row(1),failure:"CHALLENGE",detectedBookingUrl:"https://town.ezlinksgolf.com/index.html",
      website:"http://www.course1.example/"};
    const url="https://town.cps.golf/";
    setup([1],[course]);
    mocks.collect.mockResolvedValue({finalUrl,observedUrls:[url],visibleText:course.name+" | Public tee times",
      linkCandidates:[{url:finalUrl,label:"Book Now"},{url,label:"Book Now"}]});
    await runOutdoorSourceReport();
    expect(output()[0]).toMatchObject({reason:"NEEDS_RENDERED_REVIEW",urls:[]});
    expect(outdoorReviewLeads(output(),+now)).toEqual([]);
  });
const guide=pierce.website+"play-a-round";
const sheet="https://pierce-park-greens.book.teeitup.com/?course=41";
const button='<a href="'+sheet+'">Book Tee Times</a>';
const home='<title>Pierce Park Greens | Boise</title><h1>Pierce Park Greens:</h1>'+
  '<p>5812 N Pierce Park Ln. Boise, Idaho 83714</p><a href="/play-a-round">Play a Round</a>';
const detail='<title>Play a Round | Pierce Park Greens</title><h1>Play a Round at Pierce Park Greens</h1>'+
  '<p>5812 N Pierce Park Ln. Boise, Idaho 83714</p>';

it.each(["home","guide"])("routes a new Pierce %s calendar from a previous walk-in report to review once",async mode=>{
  let opened=false;
  mocks.official.mockImplementation(async(finalUrl:string)=>({finalUrl,html:
    (finalUrl===guide?detail:home)+(opened && (mode==="home")===(finalUrl===pierce.website)
      ?button:"<p>Pierce Park Greens is a walk-on facility. No tee time required.</p>")}));
  setup([1],[pierce]);
  await runOutdoorSourceReport();
  expect(output()[0]).toMatchObject({reason:"CHECK_WALK_IN",sourceWebsite:pierce.website,urls:[],changedAt:null});
  opened=true;
  const changedAt=new Date(+now+86400000).toISOString();
  const history:Parameters<typeof isUnprocessedOutdoorReviewSignal>[1][number][]=[];
  for(const days of [1,2]) {
    vi.setSystemTime(new Date(+now+days*86400000));
    mocks.official.mockClear();
    setup([1],[pierce],output());
    await runOutdoorSourceReport();
    expect(mocks.official.mock.calls).toEqual(mode==="home"?[[pierce.website,pierce.website]]:
      [[pierce.website,pierce.website],[guide,pierce.website]]);
    const leads=outdoorReviewLeads(output(),Date.now());
    expect(leads).toMatchObject([{id:pierce.id,cycle:1,sourceWebsite:pierce.website,url:sheet,changedAt}]);
    expect(isUnprocessedOutdoorReviewSignal(leads[0],history,new Date())).toBe(days===1);
    history.push({courseId:pierce.id,evidenceUrl:sheet,occurredAt:new Date(),
      audit:{action:"outdoor_scheduled_review_v1",sourceEvidenceKey:leads[0].evidenceKey,sourceSemanticKey:leads[0].semanticKey}});
  }
  expect(mocks.collect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["wrong home","wrong guide","redirect","competing","login","hidden","paused"] as const)(
  "does not grant an alternate Pierce lead for a %s page",async mode=>{
    setup([1],[pierce]);
    const isHome=["wrong home","competing","login"].includes(mode);
    const html={
      "wrong home":home.replace("5812","5813")+button,
      "wrong guide":detail.replace("Boise","Nampa")+button,
      redirect:detail+button,
      competing:home+button+'<a href="https://other.cps.golf/">Book Tee Times</a>',
      login:home+'<a href="/account/tee-times/">Book Tee Times</a>',
      hidden:detail+'<section hidden>'+button+'</section>',
      paused:detail+"<p>Online reservations are paused.</p>"+button,
    }[mode];
    mocks.official.mockImplementation(async(url:string)=>({html:isHome||url===guide?html:home,
      finalUrl:mode==="redirect"&&url===guide?pierce.website+"different":url}));
    await runOutdoorSourceReport();
    expect(outdoorReviewLeads(output(),Date.now())).toEqual([]);
    expect(mocks.official.mock.calls.map(([url])=>url)).toEqual(isHome?[pierce.website]:[pierce.website,guide]);
    expect(mocks.collect).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

it.each(["winter","spring","redirect","other venue"])("checks only the reviewed seasonal page (%s)",async mode=>{
  const course={...row(1),name:"Golf & Event Center at Balloon Fiesta Park",
    address:"9401 Balloon Museum Dr NE, Albuquerque, NM 87113, USA",website:"http://www.cabq.gov/golf/golf-training-center"};
  const official="https://www.cabq.gov/parksandrecreation/recreation/golf/golf-center-at-balloon-fiesta-park";
  const link="https://golf-event-center-at-balloon-fiesta-park.book.teeitup.com/?course=41";
  vi.setSystemTime(new Date(mode==="winter"?"2027-04-01T05:59:59Z":"2027-04-01T06:00:00Z"));
  mocks.official.mockResolvedValue({finalUrl:mode==="redirect"?"https://www.cabq.gov/golf/":official,
    html:'<h1>'+(mode==="other venue"?"Other Course":"Golf Center at Balloon Fiesta Park")+'</h1>'+
      '<p>Fall/Winter 2026-2027 | November 1 to March 31 CLOSED For our golf customers seeking alternatives</p>'+
      '<a href="'+link+'">Book a Tee Time</a>'});
  setup([1],[course]);
  await runOutdoorSourceReport();
  expect(mocks.official).toHaveBeenCalledExactlyOnceWith(official,official);
  expect(mocks.collect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(output()[0]).toMatchObject({sourceWebsite:course.website,urls:mode==="spring"?[link]:[],
    reason:mode==="spring"?"CHECK_COURSE_IDENTITY":mode==="winter"?"RESERVATIONS_PAUSED":"NEEDS_RENDERED_REVIEW"});
  expect(outdoorReviewLeads(output(),Date.now()).map(lead=>lead.url)).toEqual(mode==="spring"?[link]:[]);
});

it("refreshes detached official sites without inflating original ledger counts",async()=>{
  setup([1],[row(1),row(2)]);
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([row(1).website,row(2).website]);
  expect(output().map(r=>r.id)).toEqual([id(1),id(2)]);
  const metrics=JSON.parse(vi.mocked(console.log).mock.calls[0][0] as string);
  expect(metrics).toMatchObject({open:1,reviewed:1,detached:{open:1,reviewed:1}});
  expect(Object.values(metrics.results).reduce((a,b)=>Number(a)+Number(b),0)).toBe(1);
  expect(Object.values(metrics.detached.results).reduce((a,b)=>Number(a)+Number(b),0)).toBe(1);
  const query=mocks.query.mock.calls[0][0].join("");
  expect(query).not.toContain("WHERE c.id=ANY");
  for(const gate of ['c."isPublic"','i."decisionAt" IS NULL','i."activeRealSearchCount"=0','i."activeBatchId" IS NULL',
    "o.kind='OUTDOOR'","o.kind!='OUTDOOR'","t.status='ACTIVE'","t.status='PAUSED'",'t."trafficClass" NOT IN',
    "a.status='RUNNING'","LIMIT 100"]) expect(query).toContain(gate);
});

it("keeps all five scheduled original reads ahead of extras",async()=>{
  setup([1,2,3,4,5,6],[1,2,3,4,5,6,7].map(row));
  await runOutdoorSourceReport();
  expect(mocks.collect).toHaveBeenCalledTimes(5);
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([1,2,3,4,5].map(n=>row(n).website));
});

it("uses spare capacity for due Connecticut sites before other states, then continues the rotation",async()=>{
  const courses=[row(1),...[2,3,4,5,6].map(n=>({...row(n),state:"WA"})),row(7),row(8)];
  setup([1],courses);
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(c=>c[0])).toEqual([1,7,8,2,3].map(n=>row(n).website));
  const cache=output();
  mocks.collect.mockClear();
  vi.setSystemTime(+now+600000);
  setup([1],courses,cache);
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(c=>c[0])).toEqual([4,5,6].map(n=>row(n).website));
});

it("renews all 27 synchronized reports before expiry despite three missed ten-minute ticks",async()=>{
  const originals=Array.from({length:27},(_,n)=>n+1);
  let cache=originals.map(n=>prior(n,checkedBeforeExpiry(90)));
  const reads:number[]=[];
  for(const minute of [0,10,30,50,60,80]){
    vi.setSystemTime(+now+minute*60000);
    setup(originals,originals.map(row),cache);
    const before=mocks.collect.mock.calls.length;
    await runOutdoorSourceReport();
    reads.push(mocks.collect.mock.calls.length-before);
    cache=output();
  }
  expect(reads).toEqual([5,5,5,5,5,2]);
  expect(new Set(mocks.collect.mock.calls.map(call=>call[0])).size).toBe(27);
  expect(cache).toHaveLength(27);
  expect(cache.every(r=>Date.parse(r.checked)>=+now && Date.parse(r.checked)<+now+90*60000)).toBe(true);
});

it("keeps CT first, renews the earliest deadlines within each state priority and leaves extras in cursor order",async()=>{
  const rows=[row(1),row(2),{...row(3),state:"NE"},{...row(4),state:"WA"},row(7),row(6),row(5)];
  setup([1,2,3,4],rows,[[1,80],[2,50],[3,30],[4,20],[7,10]].map(([n,minutes])=>prior(n,checkedBeforeExpiry(minutes))));
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([2,1,4,3,6].map(n=>row(n).website));
  expect(output().find(r=>r.id===id(7))?.checked).toBe(checkedBeforeExpiry(10));
  expect(detachedSourceCursor([1,2,3,4].map(id),output())).toBe(id(6));
});

it("discovers a newly published lead during early renewal without touching fresher or initial reports",async()=>{
  const url="https://www.chronogolf.com/club/public-course-1";
  mocks.collect.mockResolvedValue({observedUrls:[],visibleText:"Public Course 1 public golf course",
    linkCandidates:[{url,label:"Book Tee Times"}]});
  const rows=[{...row(1),restricted:false},row(2)];
  setup([1,2],rows,[prior(1,checkedBeforeExpiry(90)),prior(2,checkedBeforeExpiry(91))]);
  process.argv.push("--initial");
  await runOutdoorSourceReport();
  expect(mocks.collect).not.toHaveBeenCalled();
  process.argv.pop();
  await runOutdoorSourceReport();
  expect(mocks.collect).toHaveBeenCalledTimes(1);
  expect(output()[0]).not.toHaveProperty("restricted");
  expect(output()[0].checked).toBe(now.toISOString());
  expect(outdoorReviewLeads(output(),+now)).toEqual([expect.objectContaining({
    id:id(1),url,changedAt:now.toISOString()
  })]);
});

it.each(["ACCESS_LIMIT","READ_FAILED","SITE_NOT_FOUND","SIGN_IN_LINK","AUTH","CHALLENGE","RATE_LIMIT",
  "restricted","signInLink","privateMention"])("keeps the full daily interval for %s",async restriction=>{
  const failure=["AUTH","CHALLENGE","RATE_LIMIT"].includes(restriction)?restriction:row(1).failure;
  const course={...row(1),failure,restricted:restriction==="restricted"};
  const facts={...outdoorSourceFacts({observedUrls:[]}),signInLink:restriction==="signInLink",
    privateMention:restriction==="privateMention"};
  const cached={...prior(1,checkedBeforeExpiry(1)),failure,sourceFacts:[facts],semanticKey:JSON.stringify([JSON.stringify(facts)]),
    ...(["ACCESS_LIMIT","READ_FAILED","SITE_NOT_FOUND","SIGN_IN_LINK"].includes(restriction)?{reason:restriction}:{}),
    ...(restriction==="SIGN_IN_LINK"?{signInReviewVersion:1}:{})};
  setup([1],[course],[cached]);
  await runOutdoorSourceReport();
  expect(mocks.collect).not.toHaveBeenCalled();
  expect(mocks.official).not.toHaveBeenCalled();
  expect(output()[0]).toEqual(cached);
  vi.setSystemTime(+now+60000);
  await runOutdoorSourceReport();
  expect(output()[0].checked).toBe(new Date(+now+60000).toISOString());
});

it("rechecks the official Rates tab after a sign-in report expires and forwards only the new public lead",async()=>{
  const course={...row(1),name:"Riverton Golf Course",address:"10 Main St, Hartford, CT 06103, USA",
    detectedBookingUrl:"https://www.driverpos.io/fixture/sign-in"};
  const cached={...prior(1,checkedBeforeExpiry(1)),...course,reason:"SIGN_IN_LINK",signInReviewVersion:1};
  const details=course.website+"course-details/",prices=details+"?tab=Rates";
  const calendar="https://town.book.teeitup.com/?course=41";
  const nav='<h1>Riverton Golf Course</h1>10 Main Street, Hartford, CT'+
    '<a href="'+details+'">Course Details</a><a href="'+prices+'">Rates</a>';
  mocks.official.mockImplementation(async(finalUrl:string)=>({finalUrl,
    html:nav+'<a href="'+(finalUrl===prices?calendar:course.detectedBookingUrl)+'">Book a Tee Time</a>'}));
  setup([1],[course],[cached]);
  await runOutdoorSourceReport();
  expect(mocks.official).not.toHaveBeenCalled();
  vi.setSystemTime(+now+60000);
  await runOutdoorSourceReport();
  expect(mocks.official.mock.calls.map(([url])=>url)).toEqual([course.website,details,prices]);
  expect(mocks.collect).not.toHaveBeenCalled();
  expect(output()[0]).toMatchObject({reason:"CHECK_COURSE_IDENTITY",urls:[calendar]});
  expect(outdoorReviewLeads(output(),Date.now())).toEqual([expect.objectContaining({url:calendar,id:course.id})]);
});

it("prioritizes invalid, missing and expired original reports over early renewals",async()=>{
  setup([1,2,3,4,5,6],[1,2,3,4,5,6].map(row),[prior(1,checkedBeforeExpiry(1)),prior(2,"invalid"),
    prior(3,checkedBeforeExpiry(0)),{...prior(4),semanticKey:"damaged"},prior(5,new Date(+now+1).toISOString())]);
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([2,3,4,5,6].map(n=>row(n).website));
});

it("preserves --initial capacity for the original roster without initial detached reads",async()=>{
  setup([1,2,3,4,5,6],[1,2,3,4,5,6,7].map(row));process.argv.push("--initial");
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([1,2,3,4,5,6].map(n=>row(n).website));
});

it("spends remaining capacity on extras while retaining fresh original observations",async()=>{
  setup([1,2],[1,2,3,4,5,6,7].map(row),[prior(1)]);
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([2,3,4,5,6].map(n=>row(n).website));
  expect(output().find(r=>r.id===id(1))).toEqual(prior(1));
});

it("advances detached rotation using the latest checked extra, never an original or future receipt",async()=>{
  const cache=[prior(1),prior(2,new Date(+now-1000).toISOString()),prior(3),prior(4,new Date(+now+1).toISOString())];
  expect(detachedSourceCursor([id(1)],cache)).toBe(id(3));
  setup([1],[row(1),row(4),row(5)],cache);
  await runOutdoorSourceReport();
  expect(mocks.query.mock.calls[0].slice(1)).toContain(id(3));
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([row(4).website,row(5).website]);
});

it("advances by selected query order when parallel reads finish out of order or wrap",()=>{
  const tick=+now-10000;
  const early={...prior(100,new Date(+now-1).toISOString()),refreshTick:tick};
  const last={...prior(2,new Date(+now-5000).toISOString()),refreshTick:tick};
  const older={...prior(99),refreshTick:tick-600000};
  expect(detachedSourceCursor([id(1)],[prior(1),early,last,older])).toBe(id(2));
});

it("reaches detached work after the bounded original refresh backlog clears",async()=>{
  const originals=[1,2,3,4,5,6];
  let cache:ReturnType<typeof prior>[]=[];
  for(let tick=0;tick<3;tick++){
    mocks.write.mockClear();
    setup(originals,[...originals,7,8].map(row),cache);
    await runOutdoorSourceReport();
    cache=output();
    vi.setSystemTime(new Date(+now+(tick+1)*600000));
  }
  expect(cache.some(r=>r.id===id(7))).toBe(true);
  expect(cache.some(r=>r.id===id(8))).toBe(true);
});

it("rotates beyond a full bounded page without starving higher detached IDs",async()=>{
  const originals=Array.from({length:27},(_,n)=>n+1);
  const extras=Array.from({length:140},(_,n)=>n+28);
  let cache=originals.map(n=>prior(n));
  for(let tick=0;tick<28;tick++){
    mocks.read.mockImplementation((path:string)=>JSON.stringify(path.endsWith("outdoor-ids.json")?originals.map(id):cache));
    mocks.query.mockImplementation(async (_strings:unknown,...values:unknown[])=>{
      const cursor=values.find(v=>typeof v==="string") as string;
      const rotated=extras.filter(n=>id(n)>cursor).concat(extras.filter(n=>id(n)<=cursor));
      return [...originals,...rotated.slice(0,73)].map(row);
    });
    mocks.write.mockClear();
    await runOutdoorSourceReport();cache=output();
    expect(cache.length).toBeLessThanOrEqual(100);
    vi.setSystemTime(new Date(+now+(tick+1)*600000));
  }
  expect(new Set(mocks.collect.mock.calls.map(call=>call[0]))).toEqual(new Set(extras.map(n=>row(n).website)));
  expect(mocks.collect).toHaveBeenCalledTimes(140);
});

it("remembers a displaced course without replaying its old link or reading twice in one day",async()=>{
  const ids=Array.from({length:101},(_,i)=>i+1);
  const old="https://www.chronogolf.com/club/old-name",url="https://www.chronogolf.com/club/new-name";
  let cache:unknown=ids.slice(0,100).map(n=>n===2?
    {...prior(n),urls:[old],reason:"CHECK_COURSE_IDENTITY"}:prior(n));
  let hashes="[]";
  mocks.read.mockImplementation((path:string)=>path.endsWith("outdoor-ids.json")?JSON.stringify([id(1)]):
    path.endsWith("outdoor-source-comparisons.json")?hashes:JSON.stringify(cache));
  mocks.write.mockImplementation((path:string,value:string)=>{
    if(path.endsWith("outdoor-source-comparisons.json.tmp"))hashes=value;
    else cache=JSON.parse(value);
  });
  mocks.query.mockResolvedValue(ids.filter(n=>n!==2).map(row));
  await runOutdoorSourceReport();
  expect(JSON.parse(hashes)).toHaveLength(1);
  expect(hashes).not.toContain("https");
  expect(output().find(r=>r.id===id(2))).toBeUndefined();
  expect(mocks.collect).toHaveBeenCalledTimes(1);
  mocks.collect.mockClear();
  mocks.query.mockResolvedValue(ids.slice(0,100).map(row));
  vi.setSystemTime(+now+600000);
  await runOutdoorSourceReport();
  expect(mocks.collect).not.toHaveBeenCalled();
  expect(outdoorReviewLeads(cache,Date.now())).toEqual([]);
  mocks.collect.mockResolvedValue({observedUrls:[],visibleText:"Public golf course",
    linkCandidates:[{url,label:"Book Tee Times"}]});
  vi.setSystemTime(+now+86400000);
  await runOutdoorSourceReport();
  expect(outdoorReviewLeads(cache,Date.now()).find(r=>r.id===id(2))).toMatchObject({
    url,changedAt:new Date().toISOString(),sourceWebsite:row(2).website});
  expect(output().length).toBeLessThanOrEqual(100);
});

it("retains the existing evidence shape accepted by the guarded lead consumer",async()=>{
  mocks.collect.mockResolvedValue({observedUrls:[],visibleText:"Public Course 2 public golf course",
    linkCandidates:[{url:"https://www.chronogolf.com/club/public-course-2",label:"Book Tee Times"}]});
  setup([1],[row(2)]);
  await runOutdoorSourceReport();
  expect(outdoorReviewLeads(output(),+now)).toEqual([expect.objectContaining({
    id:id(2),cycle:1,sourceWebsite:row(2).website,url:"https://www.chronogolf.com/club/public-course-2",
  })]);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["overflow","duplicate"])("fails before reads or report writes on %s queue evidence",async kind=>{
  setup([1],kind==="overflow"?Array.from({length:101},(_,n)=>row(n+1)):[row(1),row(1)]);
  await expect(runOutdoorSourceReport()).rejects.toThrow("Invalid outdoor source queue");
  expect(mocks.collect).not.toHaveBeenCalled();expect(mocks.write).not.toHaveBeenCalled();
});
