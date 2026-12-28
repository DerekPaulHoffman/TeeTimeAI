import { expect, it, vi } from "vitest";
import { matchesObservation, observedSourceLimits, sourceObservation, type SourceEvidence } from "./outdoor-source-evidence";
import { outdoorFinding, outdoorRetryDelay, recordSourceReview, sourceReviewDue, sourceReviewResult, unchangedOutdoorSource } from "./outdoor-recovery";
import type { WatchPlan } from "./outdoor-watch";
import { checkOutdoorSource, countyCoursePage } from "./outdoor-followup";
import { inspectDirectories } from "./outdoor-directory-recovery";

const sha="a".repeat(40), checked=Date.parse("2026-12-24T08:00:00Z"), next=checked+21600000;
const current=new Date(checked+60000);
const venue={id:"course",name:"Range Golf Course",incidentId:"support",cycle:2,revision:3,updatedAt:new Date(checked-1000)};
const watch:WatchPlan={courseId:venue.id,incidentId:venue.incidentId,cycle:2,revision:3,checked,next,reason:"PHONE"};
const evidence:SourceEvidence={kind:"official",reason:"PHONE",url:"https://example.org/"};
const receipt=sourceObservation(venue,evidence,checked,next,sha)!;
const course={id:venue.id,updatedAt:venue.updatedAt,isPublic:true,monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED"},
  preferences:[],supportIncident:{id:venue.incidentId,cycle:2,revision:3,status:"NEEDS_HUMAN",activeRealSearchCount:0,
    decisionAt:null,resolution:null,resolvedAt:null,activeBatchId:null,nextAttemptAt:null,
    humanReviewReason:"SOURCE_UNVERIFIED",failureClass:"MISSING_SOURCE"}};

it("binds an observation to one incident, venue version, reason and scheduled deadline",()=>{
  expect(matchesObservation(receipt,watch,venue.updatedAt)).toBe(true);
  expect(matchesObservation(receipt,watch,current)).toBe(false);
  for (const change of [{courseId:"other"},{incidentId:"other"},{revision:4},{cycle:3},{checked:checked-1},
    {reason:"WALK_IN" as const},{next:next+1000}]) {
    expect(matchesObservation(receipt,{...watch,...change},venue.updatedAt)).toBe(false);
  }
  for(const change of [{completedAt:null},{id:"other"},{runtimeVersion:"preview"},{audit:null},
    {audit:{...receipt.audit,source:{...evidence,url:"https://example.org/?token=example"}}}])
    expect(matchesObservation({...receipt,...change},watch,venue.updatedAt)).toBe(false);
});
it("rejects stale browser observations and never stores customer-specific URLs",()=>{
  const city={kind:"directory",url:"https://parks.omaha.gov/golf-course/",job:"signed",
    observed:checked-1000,reason:"CITY_BOOKING_PAUSED"} as const;
  expect(sourceObservation(venue,city,checked,next,sha)).not.toBeNull();
  for (const observed of [checked+1, checked-3600001])
    expect(sourceObservation(venue,{...city,observed},checked,next,sha)).toBeNull();
  for(const url of ["https://person@example.org/","http://example.org/","https://example.org/account",
    "https://example.org/?recipient=abc","https://example.org/#session"])
    expect(sourceObservation(venue,{...evidence,url},checked,next,sha)).toBeNull();
  expect(sourceObservation(venue,evidence,checked,checked,sha)).toBeNull();
});
it("keeps the last eligible schedule when another worker writes 330 ms after the cutoff",async()=>{
  const plans=[330,-660000].map(delta=>({startedAt:new Date(+current+delta),
    completedAt:new Date(+current+delta),audit:{rows:[]}}));
  const findFirst=vi.fn(async({where}:{where:{startedAt?:{lte:Date}}})=>
    plans.find(row=>!where.startedAt || row.startedAt<=where.startedAt.lte)??null);
  const db={automationRun:{findFirst}} as unknown as Parameters<typeof observedSourceLimits>[0];
  expect(await observedSourceLimits(db,[course],current)).toEqual([]);
  plans.pop();
  expect(await observedSourceLimits(db,[course],current)).toBeNull();
  expect(await observedSourceLimits(db,[course],plans[0].startedAt)).toEqual([]);
});
it("requires both a durable observation and a fresh watch without customer or worker ownership",async()=>{
  const report={completedAt:current,audit:{rows:[watch]}};
  const findFirst=vi.fn().mockResolvedValue(report),findMany=vi.fn().mockResolvedValue([receipt]);
  const db={automationRun:{findFirst,findMany}} as unknown as Parameters<typeof observedSourceLimits>[0];
  expect(await observedSourceLimits(db,[course],current)).toEqual([receipt.id]);
  findMany.mockResolvedValueOnce([]);
  expect(await observedSourceLimits(db,[course],current)).toEqual([]);
  findFirst.mockResolvedValueOnce(null);
  expect(await observedSourceLimits(db,[course],current)).toBeNull();
  expect(await observedSourceLimits(db,[course],new Date(+current+16*60000))).toBeNull();
  for (const rows of [[watch,watch],[{}],[{...watch,checked:+current+1}]]) {
    findFirst.mockResolvedValueOnce({...report,audit:{rows}});
    expect(await observedSourceLimits(db,[course],current)).toBeNull();
  }
  findFirst.mockResolvedValueOnce({...report,audit:{rows:[]}});
  expect(await observedSourceLimits(db,[course],current)).toEqual([]);
  const reason="VERIFY_REOPENED_COUNTY_PORTAL";
  findFirst.mockResolvedValueOnce({...report,audit:{rows:[{...watch,reason}]}});
  findMany.mockResolvedValue([sourceObservation(venue,{kind:"reachablePortal",reason,
    url:"https://spokanecounty.szenconnect.com/",httpStatus:200},checked,next,sha)]);
  expect(await observedSourceLimits(db,[course],current)).toEqual([]);
  findMany.mockResolvedValue([receipt]);
  expect(await observedSourceLimits(db,[{...course,preferences:[{}]}],current)).toEqual([]);
  for(const change of [{decisionAt:current},{activeBatchId:"claimed"},{activeRealSearchCount:1},
    {status:"RESOLVED"},{resolution:"MONITORING_RESTORED"}]){
    expect(await observedSourceLimits(db,[{...course,supportIncident:{...course.supportIncident,...change}}],current)).toEqual([]);
  }
});
it("keeps signed challenge observations temporary and requires another dated read",()=>{
  const reason="READER_ACCESS_CHALLENGE";
  const source={kind:"challenge",url:"https://town.cps.golf/onlineresweb/search-teetime",reason,job:"job",observed:checked-10} as const;
  const entry=sourceObservation(venue,source,checked,next,sha)!;
  expect(matchesObservation(entry,{...watch,reason},venue.updatedAt)).toBe(true);
  expect(sourceObservation(venue,{...source,url:"https://town.example/"},checked,next,sha)).toBeNull();
  const attempt=recordSourceReview(undefined,"official",reason,checked,false);
  expect(outdoorRetryDelay(attempt)).toBe(21600000);
  expect(sourceReviewDue(attempt,next,next-1)).toBe(false);
  expect(unchangedOutdoorSource(attempt,"NO_VERIFIED_CALENDAR")).toBe(false);
  expect(unchangedOutdoorSource({...attempt,outcome:"EMAIL_VERIFICATION_REQUIRED"},"NO_VERIFIED_CALENDAR")).toBe(false);
});

it("renews only after a fresh observation, without postponing changes, failures or seasonal reopening",()=>{
  const old={fingerprint:"page",outcome:"COUNTY_BOOKING_404",checked,sourceReview:1 as const};
  const due=checked+outdoorRetryDelay(old),early=due-45*60000;
  expect(sourceReviewDue(old,due,early-1)).toBe(false);
  expect(sourceReviewDue(old,due,early)).toBe(true);
  expect(sourceReviewDue(old,due,due)).toBe(false);
  expect(sourceReviewDue({...old,outcome:"EMAIL_VERIFICATION_REQUIRED"},due,early)).toBe(false);
  const check=(reason:string)=>recordSourceReview(old,old.fingerprint,reason,early,true);
  for(const failure of [old.outcome,"COUNTY_PORTAL_UNAVAILABLE","SOURCE_UNAVAILABLE"]){
    const deferred=sourceReviewResult(check(failure),false,old);
    expect(deferred.checked+outdoorRetryDelay(deferred)).toBe(due);
    expect(sourceReviewDue(deferred,due,early+1)).toBe(false);
    expect(sourceReviewDue(deferred,due,early+600000)).toBe(true);
  }
  const renewed=sourceReviewResult(check(old.outcome),true,old);
  expect(renewed.checked+outdoorRetryDelay(renewed)).toBe(early+12*3600000);
  const lead=sourceReviewResult(check("CHECK_NEW_BOOKING_LINK"),false,old);
  expect(lead.fingerprint).not.toBe(old.fingerprint);
  expect(lead.sourceReview).toBeUndefined();
  const winter={...old,outcome:"RECHECK_REOPENING"};
  const capped=recordSourceReview(winter,winter.fingerprint,winter.outcome,early,true,due);
  expect(capped.checked+outdoorRetryDelay(capped)).toBe(due);
  expect(sourceReviewDue({...capped,sourceReview:1},due,early+600000)).toBe(false);
});
it("preserves the existing cooldown on confirmation and visits seasonal reopenings on time",()=>{
  const old={fingerprint:"page",outcome:"WALK_IN",checked,unchangedAttempts:3};
  const updated=recordSourceReview(old,old.fingerprint,old.outcome,+current,true);
  expect(sourceReviewResult(updated,true)).toMatchObject({sourceReview:1,unchangedAttempts:3});
  const failed=sourceReviewResult(updated,false);
  expect(failed.sourceReview).toBeUndefined();
  expect(failed.reviewRetryAt).toBe(+current+3600000);
  expect(updated.checked+outdoorRetryDelay(updated)).toBe(checked+outdoorRetryDelay(old));
  const opening=recordSourceReview(old,old.fingerprint,"RECHECK_REOPENING",+current,false,next);
  expect(opening.checked+outdoorRetryDelay(opening)).toBe(next);
  const publicLink=recordSourceReview(old,old.fingerprint,"CHECK_NEW_BOOKING_LINK",+current,true);
  expect(publicLink.fingerprint).not.toBe(old.fingerprint);
});
it.each([-1,0,1])("never pushes an inspection back when confirmation finishes %i ms from its deadline",delta=>{
  const old={fingerprint:"page",outcome:"WALK_IN",checked};
  const due=checked+outdoorRetryDelay(old);
  const result=recordSourceReview(old,old.fingerprint,old.outcome,due+delta,true);
  expect(outdoorRetryDelay(result)).toBe(Math.max(0,-delta));
});
it("recognizes a newly published public provider alongside a phone or sign-in button",async()=>{
  for(const old of ["tel:1234567890","https://www.driverpos.io/abc/sign-in"]){
    const observe=vi.fn();
    const read=async(finalUrl:string)=>({finalUrl,html:'<h1>Range Golf Course</h1><a href="'+old+
      '">Book Tee Time</a><a href="https://range.cps.golf/">Check openings</a>'});
    const status=await checkOutdoorSource({...venue,website:evidence.url,address:null},async()=>false,{read,observe});
    expect(status).toBe("CHECK_NEW_BOOKING_LINK");
    expect(observe).not.toHaveBeenCalled();
  }
});
it("corroborates a shortened title with the existing booking destination and rejects a different source",async()=>{
  const target="https://www.driverpos.io/abc/sign-in";
  const v={name:"A.H. Blank Golf Course",website:evidence.url,address:null,detectedBookingUrl:target};
  const read=async(finalUrl:string)=>({finalUrl,html:'Blank Golf Course <a href="'+target+'">Book Tee Time</a>'});
  const observe=vi.fn();
  await checkOutdoorSource({...v,detectedBookingUrl:null},async()=>false,{read,observe});
  await checkOutdoorSource(v,async()=>false,{read:()=>read("https://another.example/"),observe});
  expect(observe).not.toHaveBeenCalled();
  await checkOutdoorSource(v,async()=>false,{read,observe});
  expect(observe).toHaveBeenCalledWith({...evidence,reason:"SIGN_IN_LINK"});
});
it("uses the current published county course page and distinguishes a missing portal from a network fault",async()=>{
  const c={name:"Liberty Lake Golf Course",address:"24403 E Sprague Ave, Liberty Lake, WA 99019, USA",
    website:"http://www.spokanecounty.org/1210/Liberty-Lake"};
  const official=countyCoursePage(c);
  expect(official).toBe("https://www.spokanecounty.gov/1210/Liberty-Lake");
  expect(countyCoursePage({...c,address:null})).toBeNull();
  const observe=vi.fn();
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<a href="https://spokanecounty.szenconnect.com/">Book a Tee Time</a>'}));
  for (const status of [503,404]) await checkOutdoorSource(c,async()=>false,{observe,read,publicFetch:async()=>new Response("",{status})});
  expect(read).toHaveBeenCalledWith(official,official);
  expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({httpStatus:404,reason:"COUNTY_BOOKING_404"}));
  for(const status of [204,302,503]) {
    expect(await checkOutdoorSource(c,async()=>false,{read,observe,publicFetch:async()=>new Response(null,{status})}))
      .toBe("COUNTY_PORTAL_UNAVAILABLE");
  }
  expect(observe).toHaveBeenCalledTimes(1);
  const reason="VERIFY_REOPENED_COUNTY_PORTAL";
  expect(await checkOutdoorSource(c,async()=>false,{read,observe,publicFetch:async()=>new Response("Shared portal")})).toBe(reason);
  const changed=observe.mock.calls[1][0];
  expect(changed).toEqual({kind:"reachablePortal",url:"https://spokanecounty.szenconnect.com/",httpStatus:200,reason});
  const saved=sourceObservation(venue,changed,checked,next,sha)!;
  expect(matchesObservation(saved,{...watch,reason},venue.updatedAt)).toBe(true);
  expect(matchesObservation(saved,{...watch,reason:"COUNTY_BOOKING_404"},venue.updatedAt)).toBe(false);
  expect(sourceObservation(venue,{...changed,httpStatus:404},checked,next,sha)).toBeNull();
  const old={fingerprint:"page",outcome:"COUNTY_BOOKING_404",checked:checked-60000};
  const first=recordSourceReview(old,"page",reason,checked,true);
  expect(unchangedOutdoorSource(old,reason)).toBe(false);
  expect(unchangedOutdoorSource(first,reason)).toBe(true);
  expect(first.fingerprint).toBe("source-changed:page");
  expect(recordSourceReview(first,"page",reason,checked+60000,true).fingerprint).toBe("page");
  expect(outdoorFinding(reason)?.latestMessage).toContain("still needs verification");
});
it("requires a signed, dated city notice with no competing booking link",async()=>{
  const url="https://parks.omaha.gov/golf-course/";
  const city={...venue,website:url,address:"123 Parks Dr, Omaha, NE 68000, USA",detectedBookingUrl:null};
  const result={purpose:"OUTDOOR_DIRECTORY",jobId:"signed",directory:"omaha",entries:[],paused:true,
    observedAt:current.toISOString(),readerVersion:"directory-v1"};
  const row={id:"signed",deviceId:"reader",claimedAt:current,completedAt:current,bookingUrl:url,teeSearchId:null,result};
  for (const patch of [{deviceId:null},{claimedAt:null},{result:{...result,jobId:"other"}},
    {result:{...result,bookingLinks:[{name:"Another Course",url:"https://other.cps.golf/"}]}},{}]) {
    const db={localReaderJob:{findFirst:async()=>({...row,...patch})}} as unknown as Parameters<typeof inspectDirectories>[0];
    const evidence=new Map<string,SourceEvidence>();
    await inspectDirectories(db,[city],evidence);
    expect(evidence.size).toBe(Object.keys(patch).length?0:1);
  }
});
