import { expect, it, vi } from "vitest";
import { dueReaderRefreshes, matchesObservation, observedSourceInterval, observedSourceLimits, planScheduledSources, reconcileSourceWatches, sourceObservation, sourceWatchSnapshot, type SourceEvidence } from "./outdoor-source-evidence";
import { chooseOutdoorWork, outdoorFinding, outdoorRetryDelay, recordSourceReview, sourceReviewDue, sourceReviewResult, unchangedOutdoorSource } from "./outdoor-recovery";
import { checkedSourceWatches, type WatchPlan } from "./outdoor-watch";
import { checkOutdoorSource, countyCoursePage } from "./outdoor-followup";
import { OfficialSiteHttpError } from "./search-monitoring-discovery";
import { dueCityLayoutReview,inspectDirectories,lateDirectoryNotices,signedCityNotice,sourceConfirmationGroup } from "./outdoor-directory-recovery";
import { directoryResult } from "../local-reader/outdoor-directory";
import type { LocalReaderJob } from "@prisma/client";

const sha="a".repeat(40), checked=Date.parse("2026-12-24T08:00:00Z"), next=checked+21600000;
const current=new Date(checked+60000);
const venue={id:"course",name:"Range Golf Course",incidentId:"support",cycle:2,revision:3,updatedAt:new Date(checked-1000)};
const watch:WatchPlan={courseId:venue.id,incidentId:venue.incidentId,cycle:2,revision:3,checked,next,reason:"PHONE"};
const evidence:SourceEvidence={kind:"official",reason:"PHONE",url:"https://example.org/"};
const receipt=sourceObservation(venue,evidence,checked,next,sha)!;

function delayedScan() {
  const expired=Date.parse("2026-12-29T15:29:00Z");
  const rows=["Benson Championship","Elmwood 18 Hole","Spring Lake 9 Hole"].map((name,i)=>({
    ...venue,name:name+" Golf Course",id:"city-"+i,incidentId:"incident-"+i,
    incidentStatus:"NEEDS_HUMAN",family:"SOURCE_MISSING",detectedBookingUrl:null,
    website:"https://parks.omaha.gov/golf-course/",strategyVersion:"directory",outdoor:null,lateRead:false,
  }));
  const reports=rows.map(c=>({id:c.id,cycle:c.cycle,version:4,sourceWebsite:c.website,
    checked:new Date(expired-86400000).toISOString(),reason:"ACCESS_LIMIT",urls:[],evidenceKey:"same",changedAt:null}));
  const stamp=expired-4*3600000;
  const picked=chooseOutdoorWork(rows,reports,{},"calendar",stamp);
  const prior=Object.fromEntries(picked.map(c=>[c.id,{checked:stamp,outcome:"DIRECTORY_SERVER_DENIED",
    fingerprint:c.fingerprint,sourceReview:1 as const}]));
  const receipts=rows.map(c=>sourceObservation(c,{kind:"directoryProbe",reason:"DIRECTORY_SERVER_DENIED",
    url:"https://parks.omaha.gov/golf-course/",httpStatus:403,readerResult:"NO_RESULT",job:"reader",observed:stamp-2000},
    stamp,stamp+21600000,sha)!);
  const findMany=vi.fn().mockResolvedValue(receipts);
  const db={automationRun:{findMany}} as unknown as Parameters<typeof planScheduledSources>[0];
  const workAt=(time:number)=>chooseOutdoorWork(rows,rows.map(c=>({id:c.id,cycle:c.cycle,reason:"RESEARCH_REQUIRED",
    version:4,checked:new Date(time).toISOString(),urls:[]})),prior,"calendar",time);
  return {expired,rows,reports,stamp,prior,receipts,findMany,db,workAt};
}

it("keeps three current city observations through a late daily scan without reusing a discovery link",async()=>{
  const {expired,rows,reports,stamp,prior,db,workAt}=delayedScan();
  for(const minutes of [0,10,20,59]) {
    const time=expired+minutes*60000;
    const candidates=workAt(time);
    expect(candidates).toHaveLength(3);
    const {work,review}=await planScheduledSources(db,candidates,[],rows,reports,prior,"calendar",time);
    expect(work).toEqual([]);
    const plan=sourceWatchSnapshot(review,new Date(time),false,sha)!;
    expect(plan.audit.rows).toHaveLength(3);
    expect(plan.audit.rows.every(r=>r.checked===stamp && r.next===stamp+21600000)).toBe(true);
    expect(JSON.stringify(plan.audit)).not.toContain("https:");
  }
  const time=expired+3600000;
  const late=await planScheduledSources(db,workAt(time),[],rows,reports,prior,"calendar",time);
  expect(late.work).toHaveLength(3);
  expect(late.review?.verified.size).toBe(0);
  const fresh=reports.map(r=>({...r,checked:new Date(time).toISOString()}));
  expect(chooseOutdoorWork(rows,fresh,prior,"calendar",time)).toEqual([]);
  fresh[0].reason="CHECK_COURSE_IDENTITY";
  expect(chooseOutdoorWork(rows,fresh,prior,"calendar",time).map(r=>r.id)).toEqual([rows[0].id]);
});

it.each(["missing","revision","source","cycle","strategy","late","lead","receipt","expired","changed hint","no cache"])(
  "does not defer a %s case because of another valid city observation",async change=>{
    const {expired,rows,reports,stamp,prior,receipts,findMany,db,workAt}=delayedScan();
    const work=workAt(expired);
    const c=work[0];
    const index=rows.findIndex(row=>row.id===c.id);
    if(change==="missing")findMany.mockResolvedValue(receipts.filter((_,i)=>i!==index));
    if(change==="revision")c.revision++;
    if(change==="source")rows[index].updatedAt=new Date(stamp+1);
    if(change==="cycle")c.cycle++;
    if(change==="strategy")c.strategyVersion="v2";
    if(change==="late")c.lateRead=true;
    if(change==="lead")c.reason="CHECK_COURSE_IDENTITY";
    if(change==="receipt")prior[c.id].checked++;
    if(change==="expired")prior[c.id].checked=expired-21600000;
    if(change==="changed hint")reports[index].evidenceKey="new";
    if(change==="no cache")reports.splice(index,1);
    const result=await planScheduledSources(db,work,[],rows,reports,prior,"calendar",expired);
    expect(result.work).toEqual([c]);
    expect(result.review?.verified.size).toBe(2);
  });

it("publishes no snapshot on store failure and still publishes a proven empty schedule",async()=>{
  const {expired,rows,reports,prior,findMany,db,workAt}=delayedScan();
  const at=new Date(expired);
  const valid=await planScheduledSources(db,workAt(expired),[],rows,reports,prior,"calendar",expired);
  const latest=sourceWatchSnapshot(valid.review,at,false,sha);
  findMany.mockRejectedValueOnce(Error("unavailable"));
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  try {
    const candidates=workAt(expired);
    candidates[2].reason="NEW_LEAD";
    const failed=await planScheduledSources(db,candidates,[],rows,reports,prior,"calendar",expired);
    expect(failed.work).toEqual([candidates[2]]);
    expect(sourceWatchSnapshot(failed.review,at,true,sha)).toBeNull();
    expect(checkedSourceWatches(latest,new Date(expired+600000))?.size).toBe(3);
    expect(checkedSourceWatches(latest,new Date(expired+16*60000))).toBeNull();
    const empty=await planScheduledSources(db,[],[],[],[],{},"calendar",expired);
    expect(sourceWatchSnapshot(empty.review,at,false,sha)?.audit.rows).toEqual([]);
  } finally {warn.mockRestore();}
});

it("immediately rechecks a stale local cooldown without hiding the course or resetting its neighbors",async()=>{
  const attempt={fingerprint:"same-homepage",checked,outcome:"PHONE",sourceReview:1 as const,unchangedAttempts:5};
  const deadline=checked+outdoorRetryDelay(attempt);
  const cases=["current","revision","identity","incident","missing","writeFailed","browser","renewed"];
  const venues=cases.map(id=>({...venue,id}));
  const watches=venues.map(c=>({...watch,courseId:c.id,next:deadline}));
  const prior=Object.fromEntries(cases.map(id=>[id,{...attempt}]));
  const receipts=venues.filter(v=>!["missing","browser","writeFailed"].includes(v.id))
    .map(c=>sourceObservation(c,evidence,checked,deadline,sha)!);
  watches[1].revision++;
  venues[2].updatedAt=new Date(+venue.updatedAt+1);
  watches[3].incidentId="new";
  watches[6].reason="READER_ACCESS_CHALLENGE";
  prior.browser.outcome=watches[6].reason;
  const attempts={...prior,writeFailed:{...attempt,reviewRetryAt:+current+3600000},
    renewed:{...attempt,sourceReview:undefined}};
  const findMany=vi.fn().mockResolvedValue(receipts);
  const db={automationRun:{findMany}} as unknown as Parameters<typeof reconcileSourceWatches>[0];
  const result=await reconcileSourceWatches(db,watches,venues,attempts,+current);
  expect(findMany).toHaveBeenCalledOnce();
  expect([...result.verified.keys()]).toEqual(["current","renewed"]);
  expect([...result.due]).toEqual(["revision","identity","incident","missing"]);
  expect(result.attempts.renewed.sourceReview).toBe(1);
  expect(result.attempts.revision.sourceReview).toBeUndefined();
  expect(prior.revision.sourceReview).toBe(1);
  const renewed=recordSourceReview(result.attempts.revision,attempt.fingerprint,attempt.outcome,+current,true);
  expect(renewed.checked+outdoorRetryDelay(renewed)).toBe(deadline);
  expect(renewed.unchangedAttempts).toBe(attempt.unchangedAttempts);
  const later=await reconcileSourceWatches(db,watches,venues,attempts,+current+3600000);
  expect(later.due.has("writeFailed")).toBe(true);
  expect(later.due.has("browser")).toBe(false);
});

it("returns to ordinary verification after a stale watch discovers a public calendar",async()=>{
  const previous={fingerprint:"source",checked,outcome:"PHONE",sourceReview:1 as const};
  const db={automationRun:{findMany:vi.fn().mockResolvedValue([])}} as unknown as Parameters<typeof reconcileSourceWatches>[0];
  const review=await reconcileSourceWatches(db,[watch],[venue],{[venue.id]:previous},+current);
  expect(review.due.has(venue.id)).toBe(true);
  const changed=recordSourceReview(review.attempts[venue.id],"source","CHECK_NEW_BOOKING_LINK",+current,true);
  expect(sourceReviewResult(changed,false,review.attempts[venue.id]).fingerprint).toBe("source-changed:source");
});

it("never treats a database timeout as proof that every source is missing",async()=>{
  const findMany=vi.fn().mockRejectedValue(Error("store unavailable"));
  const db={automationRun:{findMany}} as unknown as Parameters<typeof reconcileSourceWatches>[0];
  const prior={course:{fingerprint:"source",checked,outcome:"PHONE",sourceReview:1 as const}};
  await expect(reconcileSourceWatches(db,[watch],[venue],prior,+current)).rejects.toThrow("store unavailable");
  expect(prior.course.sourceReview).toBe(1);
  await reconcileSourceWatches(db,[],[venue],prior,+current);
  expect(findMany).toHaveBeenCalledOnce();
});

it("keeps the previous portal 404 separate from a refused county page",async()=>{
  const course={...venue,name:"Latah Creek Golf Course",address:"2210 E Hangman Valley Rd, Spokane, WA 99223, USA",
    website:"https://www.spokanecounty.org/1141/Hangman-Valley"};
  const page=countyCoursePage(course)!,observe=vi.fn();
  const read=async()=>{throw new OfficialSiteHttpError(403,page);};
  const publicFetch=vi.fn(async()=>new Response(null,{status:404}));
  const reason=await checkOutdoorSource(course,async()=>false,{read,publicFetch,observe});
  expect(reason).toBe("COUNTY_PAGE_DENIED");
  const finding=observe.mock.calls[0][0];
  expect(finding).toEqual({reason,kind:"countyProbe",httpStatus:404,url:"https://spokanecounty.szenconnect.com/",
    page,pageStatus:403});
  expect(sourceObservation({...course,name:"Liberty Lake Golf Course"},finding,checked,next,sha)).toBeNull();
  expect(sourceObservation(course,{...finding,pageStatus:500},checked,next,sha)).toBeNull();
  const saved=sourceObservation(course,finding,checked,next,sha)!;
  expect(matchesObservation(saved,{...watch,reason:"COUNTY_PAGE_DENIED"},venue.updatedAt)).toBe(true);
  expect(matchesObservation(saved,{...watch,reason:"COUNTY_BOOKING_404"},venue.updatedAt)).toBe(false);
  const old={outcome:reason,fingerprint:"county",checked};
  expect(outdoorRetryDelay(old)).toBe(21600000);
  expect(outdoorRetryDelay({...old,unchangedAttempts:6})).toBe(86400000);
  expect(unchangedOutdoorSource(old,"VERIFY_REOPENED_COUNTY_PORTAL")).toBe(false);
  expect(unchangedOutdoorSource(old,"CHECK_NEW_BOOKING_LINK")).toBe(false);
  expect(outdoorFinding(reason)?.latestMessage).toMatch(/current link is unverified/);
  observe.mockClear();publicFetch.mockClear();
  for(const error of [new OfficialSiteHttpError(403,page+"/elsewhere"),new OfficialSiteHttpError(503,page),Error("403")]){
    expect(await checkOutdoorSource(course,async()=>false,{read:async()=>{throw error;},publicFetch,observe})).toBe("SOURCE_UNAVAILABLE");
  }
  expect(publicFetch).not.toHaveBeenCalled();expect(observe).not.toHaveBeenCalled();
  expect(await checkOutdoorSource(course,async()=>false,{read,publicFetch:async()=>new Response("<h1>Spokane County Golf</h1>"),observe}))
    .toBe("VERIFY_REOPENED_COUNTY_PORTAL");
  expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({kind:"reachablePortal",httpStatus:200}));
});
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
it("proves each deadline between reports, including a renewal with a different receipt",async()=>{
  const minute=60000, start=+current+20*minute, end=new Date(start+10*minute);
  const renewal={...watch,checked:start+8*minute};
  const fresh=sourceObservation(venue,evidence,renewal.checked,renewal.next,sha)!;
  const snapshot=(time:number,rows:WatchPlan[])=>({startedAt:new Date(time),completedAt:new Date(time),
    runtimeVersion:sha,audit:{rows}});
  const last=snapshot(start+9*minute,[renewal]);
  const run=async(nextAt:number,planned=start,between:ReturnType<typeof snapshot>[]=[],lost=false)=>{
    const old=sourceObservation(venue,evidence,watch.checked,nextAt,sha)!;
    const history=[last,...between,snapshot(planned,[{...watch,next:nextAt}])];
    const findMany=vi.fn().mockResolvedValueOnce(history).mockResolvedValueOnce(lost?[fresh]:[old,fresh]);
    const db={automationRun:{findMany}} as unknown as Parameters<typeof observedSourceInterval>[0];
    return observedSourceInterval(db,[course],{checked:start,watchedLimits:[old.id]},[fresh.id],end);
  };
  expect(await run(next)).toBe(true);
  expect(await run(start+9*minute)).toBe(true);
  expect(await run(start+9*minute-1)).toBe(false);
  expect(await run(start+minute)).toBe(false);
  expect(await run(next,start-8*minute)).toBe(false);
  expect(await run(next,start-7*minute)).toBe(true);
  expect(await run(next,start,[],true)).toBe(false);
  for(const rows of [[],[watch,watch],[{...watch,revision:watch.revision+1}],
      [{...watch,next:next+1}],[{...watch,checked:watch.checked+1}],[{...watch,reason:"WALK_IN" as const}]])
    expect(await run(next,start,[snapshot(start+5*minute,rows)])).toBe(false);
  expect(await run(next,start,[snapshot(start+5*minute,[watch])])).toBe(true);
});

it("never extends a streak on a truncated, ambiguous or mismatched series of plans",async()=>{
  const plan={startedAt:current,completedAt:current,runtimeVersion:sha,audit:{rows:[watch]}};
  const now=new Date(+current+600000);
  const test=async(rows:unknown[],prior=receipt.id,latest=receipt.id)=>{
    const findMany=vi.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce([receipt]);
    const db={automationRun:{findMany}} as unknown as Parameters<typeof observedSourceInterval>[0];
    return observedSourceInterval(db,[course],{checked:+current,watchedLimits:[prior]},[latest],now);
  };
  expect(await test([plan])).toBe(true);
  const crowded=Array.from({length:16},(_,index)=>{
    const at=new Date(+current+(15-index)*1000);
    return {...plan,startedAt:at,completedAt:at};
  });
  expect(await test(crowded.slice(1))).toBe(true);
  for(const history of [[],[plan,plan],crowded,[{...plan,runtimeVersion:null}],
    [{...plan,completedAt:now}],[{...plan,startedAt:now,completedAt:now}]])
    expect(await test(history)).toBe(false);
  expect(await test([plan],"different")).toBe(false);
  expect(await test([plan],receipt.id,"different")).toBe(false);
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

it("schedules a real dated reader check while the signed barrier still covers the prior check",async()=>{
  const reason="READER_ACCESS_CHALLENGE", url="https://town.cps.golf/onlineresweb/search-teetime";
  const c={...venue,ct:false,incidentStatus:"NEEDS_HUMAN",lateRead:false,family:"CPS",
    detectedBookingUrl:"https://town.cps.golf/"};
  const a={fingerprint:"source",checked,outcome:reason,sourceReview:1 as const};
  const row:WatchPlan={...watch,reason};
  const old=sourceObservation(c,{kind:"challenge",url,observed:checked-20,job:"reader",reason},checked,next,sha)!;
  const findMany=vi.fn().mockResolvedValue([old]);
  const db={automationRun:{findMany}} as unknown as Parameters<typeof dueReaderRefreshes>[0];
  const at=next-45*60000;
  const select=(t=at,course=c,attempt:typeof a|undefined=a)=>
    dueReaderRefreshes(db,[row],[course],{[c.id]:attempt},t);
  expect(await select(at-1)).toEqual([]);
  expect(await select(next)).toEqual([]);
  expect(await select(at,{...c,lateRead:true})).toEqual([]);
  expect(await select(at,{...c,incidentStatus:"AUTO_INVESTIGATING"})).toEqual([]);
  expect(await select(at,{...c,family:"PUBLIC_SHEET"})).toEqual([]);
  expect(await dueReaderRefreshes(db,[row],[c],{},at)).toEqual([]);
  expect(await dueReaderRefreshes(db,[row],[c],{[c.id]:{...a,reviewRetryAt:next}},at)).toEqual([]);
  expect(findMany).not.toHaveBeenCalled();
  expect(await select()).toEqual([{id:c.id,name:c.name,ct:false,next,fingerprint:a.fingerprint}]);
  expect(findMany.mock.calls[0][0].where).toMatchObject({id:{in:[old.id]},status:"COMPLETED",outcome:"source_observed"});
  expect(await select(at,{...c,detectedBookingUrl:"https://other.cps.golf/"})).toEqual([]);
  expect(await select(at,{...c,updatedAt:new Date(checked+1)})).toEqual([]);
  findMany.mockResolvedValueOnce([{...old,audit:{...old.audit,revision:4}}]);
  expect(await select()).toEqual([]);
  findMany.mockResolvedValueOnce([]);
  expect(await select()).toEqual([]);
  const redirect="EMAIL_VERIFICATION_REQUIRED";
  findMany.mockResolvedValueOnce([sourceObservation(c,{kind:"redirect",reason:redirect,url,
    observed:checked-10,job:"second"},checked,next,sha)]);
  expect(await dueReaderRefreshes(db,[{...row,reason:redirect}],[c],{[c.id]:{...a,outcome:redirect}},at)).toHaveLength(1);
  expect(old.audit.expires).toBe(next);
  const rechecked=recordSourceReview(a,a.fingerprint,reason,at,false);
  expect(sourceReviewResult(rechecked,false,a)).toEqual({...a,reviewRetryAt:next});
  expect(sourceReviewResult(rechecked,true,a)).toEqual({...rechecked,sourceReview:1});
  expect(sourceReviewResult({...rechecked,outcome:"CHECK_NEW_BOOKING_LINK"},false,a).sourceReview).toBeUndefined();
  expect(sourceReviewResult({...rechecked,checked:next},false,a).sourceReview).toBeUndefined();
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
  const read=vi.fn(async(finalUrl:string)=>({finalUrl,html:'<h1>Liberty Lake</h1><a href="https://spokanecounty.szenconnect.com/">Book a Tee Time</a>'}));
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
const url="https://parks.omaha.gov/golf-course/";
const city={...venue,website:url,address:"123 Parks Dr, Omaha, NE 68000, USA",detectedBookingUrl:null,
  incidentStatus:"NEEDS_HUMAN",directoryEligible:true,incidentUpdatedAt:new Date(checked-500)};
const result={purpose:"OUTDOOR_DIRECTORY",jobId:"signed",directory:"omaha",entries:[],paused:true,
  observedAt:new Date(checked+10000).toISOString(),readerVersion:"directory-v1"};
const row={id:"signed",deviceId:"reader",claimedAt:new Date(result.observedAt),completedAt:current,
  bookingUrl:url,teeSearchId:null,result,status:"COMPLETED",purpose:"OFFICIAL_SOURCE_DISCOVERY",courseKey:"directory:omaha",
  readerVersion:"directory-v1",requiredParserVersion:3,requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",players:1,
  verificationKey:"directory:omaha:v2:"+Math.floor(checked/3600000),createdAt:new Date(checked),
  jobExpiresAt:new Date(checked+240000),resultExpiresAt:new Date(checked+240000)};
const store=(job:unknown)=>({localReaderJob:{findFirst:async()=>job},
  $queryRaw:async()=>[{now:current}]} as unknown as Parameters<typeof inspectDirectories>[0]);
it("tries new city layout evidence once for the exact, unchanged group with the older heading failure",async()=>{
  const legacy={...row,result:{...result,paused:false,readFailure:"NO_RESULT",readDiagnostic:"MISSING_HEADING"}};
  const now=new Date(checked+2*3600000);
  const venues=Array.from({length:7},(_,i)=>({...city,id:"city"+i,incidentId:"support"+i}));
  const attempts=Object.fromEntries(venues.map(c=>[c.id,{checked:+current,outcome:"DIRECTORY_SERVER_DENIED",fingerprint:"same"}]));
  const watches=venues.map(c=>({...watch,courseId:c.id,incidentId:c.incidentId,checked:+current,reason:"DIRECTORY_SERVER_DENIED" as const}));
  const observations=venues.map(c=>sourceObservation(c,{kind:"directoryProbe",reason:"DIRECTORY_SERVER_DENIED",
    url,httpStatus:403,readerResult:"NO_RESULT",job:row.id,observed:+row.claimedAt},+current,next,sha)!);
  const db={automationRun:{findMany:vi.fn().mockResolvedValue(observations)}} as unknown as Parameters<typeof reconcileSourceWatches>[0];
  const review=await reconcileSourceWatches(db,watches,venues,attempts,+now);
  const eligible=await dueCityLayoutReview(store(legacy),venues,review,now);
  expect([...eligible]).toEqual(venues.map(c=>c.id));
  for(const changed of [null,row,{...legacy,status:"PENDING"},{...legacy,deviceId:null},
    {...legacy,id:"later",result:{...legacy.result,jobId:"later"}},
    {...legacy,result:{...legacy.result,readDiagnostic:"DIRECTORY_IDENTITY_UNCONFIRMED"}}])
    expect((await dueCityLayoutReview(store(changed),venues,review,now)).size).toBe(0);
  for(const time of [checked+30000,checked+3599999,next,checked+86400001])
    expect((await dueCityLayoutReview(store(legacy),venues,review,new Date(time))).size).toBe(0);
  review.attempts.city0.reviewRetryAt=+now-1;
  review.verified.delete("city1");
  review.sources.delete("city2");
  venues[3].revision++;
  venues[4].incidentUpdatedAt=current;
  venues[5].directoryEligible=false;
  expect([...(await dueCityLayoutReview(store(legacy),venues,review,now))]).toEqual(["city6"]);
  const map=new Map<string,SourceEvidence>();
  expect((await inspectDirectories(store(legacy),venues,map,"browser-only")).get("city6")).toBe("DIRECTORY_UNAVAILABLE");
  expect(map.size).toBe(0);
});

it("confirms a shared city notice once without splitting the seven courses or delaying Connecticut",()=>{
  const venues=Array.from({length:10},(_,i)=>({...city,id:"city"+i}));
  const due=venues.map((c,i)=>({id:c.id,ct:false,next:checked+i}));
  const other=Array.from({length:7},(_,i)=>({id:"independent"+i,ct:false,next:checked-50+i}));
  const ct={id:"ct",ct:true,next:checked+500};
  expect(sourceConfirmationGroup([...due,ct],venues)).toEqual([ct]);
  expect(sourceConfirmationGroup([...due,...other],venues)).toEqual(other.slice(0,5));
  expect(sourceConfirmationGroup([...due.slice(0,7)].reverse(),venues)).toEqual(due.slice(0,7));
  expect(sourceConfirmationGroup(due,venues)).toEqual(due.slice(0,8));
  const blocked=venues.map((c,i)=>i===1?{...c,directoryEligible:false}:c);
  expect(sourceConfirmationGroup(due.slice(0,7),blocked)).toEqual(due.slice(0,7).filter(r=>r.id!=="city1"));
});

it("receives a single slow signed city response after the old 48 second limit",async()=>{
  vi.useFakeTimers();
  try{
    vi.setSystemTime(checked);
    const venues=Array.from({length:7},(_,i)=>({...city,id:"city"+i}));
    const claimedAt=new Date(checked+30000),completedAt=new Date(checked+62500);
    const delayed={...row,claimedAt,completedAt,
      result:{...result,observedAt:claimedAt.toISOString(),paused:false,readFailure:"NO_RESULT"}};
    const upsert=vi.fn(async()=>row);
    const db={course:{findFirst:async()=>city},localReaderJob:{findFirst:async()=>null,upsert,
      findUnique:async()=>Date.now()<+completedAt?{...delayed,status:"LEASED"}:delayed},
      $queryRaw:async()=>[{now:new Date()}]} as unknown as Parameters<typeof inspectDirectories>[0];
    const request=vi.fn(async()=>({status:403,url,redirected:false,body:null} as Response));
    const evidence=new Map<string,SourceEvidence>();
    const checking=inspectDirectories(db,venues,evidence,request);
    await vi.advanceTimersByTimeAsync(49000);
    expect(request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20000);
    const notes=await checking;
    expect(upsert).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    expect([...notes.values()]).toEqual(venues.map(()=>"DIRECTORY_SERVER_DENIED"));
    expect(evidence.size).toBe(7);
    expect(new Set(evidence.values()).size).toBe(1);
  } finally {vi.useRealTimers();}
});

it("retains the original expiry while a delayed refresh is pending and accepts only a newer signed result",async()=>{
  const prior={checked:checked-3600000,fingerprint:"city",outcome:"DIRECTORY_SERVER_DENIED",sourceReview:1 as const};
  const attempt=recordSourceReview(prior,"city","DIRECTORY_UNAVAILABLE",checked+48000,true);
  const waiting=sourceReviewResult(attempt,false,prior);
  expect(waiting.checked+outdoorRetryDelay(waiting)).toBe(prior.checked+outdoorRetryDelay(prior));
  expect(waiting.awaitingDirectoryAt).toBe(checked+48000);
  const late=await lateDirectoryNotices(store(row),[city],{[city.id]:waiting},new Date(checked+10*60000));
  expect(late.get(city.id)?.reason).toBe("CITY_BOOKING_PAUSED");
  const stale=store({...row,completedAt:new Date(checked+47000)});
  expect((await lateDirectoryNotices(stale,[city],{[city.id]:waiting},current)).size).toBe(0);
  const renewed=recordSourceReview(waiting,"city","CITY_BOOKING_PAUSED",+row.claimedAt,true);
  expect(sourceReviewResult(renewed,true,waiting).awaitingDirectoryAt).toBeUndefined();
});

it("requires a signed, dated city notice with no competing booking link",async()=>{
  for (const patch of [{deviceId:null},{claimedAt:null},{result:{...result,jobId:"other"}},
    {result:{...result,bookingLinks:[{name:"Another Course",url:"https://other.cps.golf/"}]}},{}]) {
    const db=store({...row,...patch});
    const evidence=new Map<string,SourceEvidence>();
    await inspectDirectories(db,[city],evidence);
    expect(evidence.size).toBe(Object.keys(patch).length?0:1);
  }
});

it("shares a late signed city result across eligible groups without issuing a new read",async()=>{
  const courses=Array.from({length:7},(_,i)=>({...city,id:"city"+i}));
  const prior=Object.fromEntries(courses.map((c,i)=>[c.id,{checked:checked+(i<5?48000:-600000),outcome:"DIRECTORY_UNAVAILABLE"}]));
  const tick=new Date(checked+600000);
  for(const seconds of [49,239]) {
    const replies=await lateDirectoryNotices(store({...row,completedAt:new Date(checked+seconds*1000)}),courses,prior,tick);
    expect(replies.size).toBe(7);
    for(const proof of replies.values()) expect(proof).toMatchObject({job:row.id,observed:+row.claimedAt,reason:"CITY_BOOKING_PAUSED"});
  }
  const changed=courses.map((v,i)=>({...v,...[{directoryEligible:false},{incidentUpdatedAt:current},
    {updatedAt:current},{incidentStatus:"AUTO_INVESTIGATING"},{website:"https://example.org/"},{detectedBookingUrl:url},{}][i]}));
  expect([...(await lateDirectoryNotices(store(row),changed,prior,tick)).keys()]).toEqual(["city6"]);
  const duplicate={...prior,city6:{checked:+current,outcome:"DIRECTORY_UNAVAILABLE"}};
  expect((await lateDirectoryNotices(store(row),changed,duplicate,tick)).size).toBe(0);
  expect((await lateDirectoryNotices(store(row),courses,prior,new Date(checked+3600000))).size).toBe(0);
  expect((await lateDirectoryNotices(store({...row,status:"EXPIRED"}),courses,prior,tick)).size).toBe(0);
  const link={name:"Benson",url:"https://town.cps.golf/"};
  expect((await lateDirectoryNotices(store({...row,result:{...result,bookingLinks:[link]}}),courses,prior,tick)).size).toBe(0);
});

it("distinguishes a signed directory refusal from a missing answer or reservation pause",async()=>{
  const denied={...result,paused:false,readFailure:"HTTP_403"};
  const proof=signedCityNotice({...row,result:denied} as unknown as LocalReaderJob,current);
  expect(proof).toMatchObject({kind:"directoryDenied",httpStatus:403,reason:"DIRECTORY_READ_DENIED"});
  expect(sourceObservation(city,proof!,+row.claimedAt,next,sha)?.audit.source).toEqual(proof);
  expect(outdoorFinding(proof!.reason)?.latestMessage).toContain("unverified");
  const evidence=new Map<string,SourceEvidence>();
  expect((await inspectDirectories(store({...row,result:denied}),[city],evidence)).get(city.id)).toBe("DIRECTORY_READ_DENIED");
  expect(evidence.get(city.id)).toEqual(proof);
  for(const patch of [{paused:true},{readFailure:"HTTP_200"},{bookingLinks:[]},{directory:"albuquerque"}])
    expect(directoryResult.safeParse({...denied,...patch}).success).toBe(false);
  for(const patch of [{deviceId:null},{status:"LEASED"},{teeSearchId:"alert"},{verificationKey:"stale"},
    {jobExpiresAt:current},{claimedAt:new Date(checked-1)},{completedAt:new Date(+current+1)},
    {bookingUrl:url+"other"},{purpose:"COURSE_VERIFICATION"},{requiredParserVersion:1},
    {courseKey:"directory:other"},{result:{...denied,readFailure:"NO_RESULT"}}])
    expect(signedCityNotice({...row,result:denied,...patch} as unknown as LocalReaderJob,current)).toBeUndefined();
});

it("shares a signed city access notice without probing the server or treating it as a reservation pause",async()=>{
  const blocked={...row,result:{...result,paused:false,readFailure:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE"}};
  const request=vi.fn(async()=>{throw Error("No server request expected");});
  const courses=Array.from({length:7},(_,i)=>({...city,id:"city"+i}));
  const evidence=new Map<string,SourceEvidence>();
  const observed=+row.claimedAt;
  const reason="DIRECTORY_ACCESS_NOTICE";
  const notes=await inspectDirectories(store(blocked),courses,evidence,request);
  expect([...notes.values()]).toEqual(courses.map(()=>reason));
  expect(evidence.size).toBe(7);
  expect(new Set(evidence.values()).size).toBe(1);
  const finding=evidence.get("city0")!;
  expect(finding).toEqual({kind:"directoryAccessNotice",reason,url,job:row.id,observed,
    readerResult:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE"});
  const saved=sourceObservation(courses[0],finding,observed,next,sha)!;
  const plan={...watch,courseId:courses[0].id,checked:observed,reason} as const;
  expect(matchesObservation(saved,plan,city.updatedAt)).toBe(true);
  if(finding.kind!=="directoryAccessNotice")throw Error("Expected the signed city notice");
  const calendar={day:"2027-01-03",emptyDay:"2027-01-02",status:"NO_OPENINGS" as const};
  const both=sourceObservation(courses[0],{...finding,calendar},observed,next,sha)!;
  expect(both?.audit.source).toMatchObject({calendar});
  expect(matchesObservation(both,plan,city.updatedAt)).toBe(true);
  const detail={...calendar,reason:"OTHER_PARTIES" as const,firstReason:"NO_TIMES" as const};
  const detailed=sourceObservation(courses[0],{...finding,calendar:detail},observed,next,sha)!;
  expect(detailed?.audit.source).toMatchObject({calendar:detail});
  expect(matchesObservation(detailed,plan,city.updatedAt)).toBe(true);
  for(const change of [{emptyDay:undefined},{status:"OPENINGS" as const},{status:"UNCONFIRMED" as const}]){
    expect(sourceObservation(courses[0],{...finding,calendar:{...detail,...change}},observed,next,sha)).toBeNull();
  }
  for(const patch of [{emptyDay:"2027-01-03"},{emptyDay:"2027-01-01"},{emptyDay:"2027-01-04"},
    {emptyDay:"2027-02-29"},{status:"UNCONFIRMED" as const},{status:"IDENTITY_UNCONFIRMED" as const}]) {
    expect(sourceObservation(courses[0],{...finding,calendar:{...calendar,...patch}},observed,next,sha)).toBeNull();
  }
  expect(matchesObservation(saved,{...plan,revision:4},city.updatedAt)).toBe(false);
  expect(matchesObservation(saved,{...plan,reason:"DIRECTORY_SERVER_DENIED"},city.updatedAt)).toBe(false);
  expect(sourceObservation(courses[0],finding,observed+1,next,sha)).toBeNull();
  for(const change of [{httpStatus:403},{readDiagnostic:"MISSING_HEADING"},{readerResult:"HTTP_403"},
    {url:url+"?private"},{job:""},{observed:observed-1}]) {
    expect(matchesObservation({...saved,audit:{...saved.audit,source:{...finding,...change}}},plan,city.updatedAt)).toBe(false);
  }
  const attempt={outcome:reason,fingerprint:"city",checked:observed};
  expect(outdoorRetryDelay(attempt)).toBe(6*3600000);
  expect(outdoorRetryDelay({...attempt,unchangedAttempts:30})).toBe(86400000);
  expect(unchangedOutdoorSource(attempt,reason)).toBe(true);
  expect(unchangedOutdoorSource(attempt,"CHECK_NEW_BOOKING_LINK")).toBe(false);
  expect(unchangedOutdoorSource(attempt,"CHECK_CITY_REOPENING")).toBe(false);
  const prior=Object.fromEntries(courses.map(c=>[c.id,{...attempt,sourceReview:1 as const,
    checked:checked-3600000,awaitingDirectoryAt:checked+48000}]));
  const late=await lateDirectoryNotices(store(blocked),courses,prior,new Date(checked+600000),request);
  expect([...late.values()]).toEqual(courses.map(()=>finding));
  expect((await lateDirectoryNotices(store(blocked),courses,prior,new Date(checked+3600000),request)).size).toBe(0);
  expect(request).not.toHaveBeenCalled();
});

it("rejects an unbound, changed, or equivocal city access notice",async()=>{
  const blocked={...row,result:{...result,paused:false,readFailure:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE"}};
  const request=vi.fn(async()=>{throw Error("No server request expected");});
  for (const patch of [{deviceId:null},{teeSearchId:"alert"},{verificationKey:"other"},{claimedAt:current},
    {bookingUrl:url+"other"},{requiredParserVersion:1},{jobExpiresAt:current},{completedAt:new Date(+current+1)},
    ...[{jobId:"stale"},{paused:true},{directory:"albuquerque"},{bookingLinks:[]},{readFailure:"HTTP_403"},
      {entries:[{name:"Municipal Golf",code:"1",holes:18}]}].map(r=>({result:{...blocked.result,...r}}))]) {
    const invalid={...blocked,...patch};
    expect(signedCityNotice(invalid as unknown as LocalReaderJob,current)).toBeUndefined();
    const evidence=new Map<string,SourceEvidence>();
    expect((await inspectDirectories(store(invalid),[city],evidence,request)).get(city.id)).toBe("DIRECTORY_UNAVAILABLE");
    expect(evidence.size).toBe(0);
  }
  const changed=[{directoryEligible:false},{incidentStatus:"AUTO_INVESTIGATING"},{updatedAt:current},
    {incidentUpdatedAt:current}].map((patch,i)=>({...city,...patch,id:"changed"+i}));
  const evidence=new Map<string,SourceEvidence>();
  const notes=await inspectDirectories(store(blocked),changed,evidence,request);
  expect([...notes.values()]).toEqual(changed.map(()=>"DIRECTORY_UNAVAILABLE"));
  expect(evidence.size).toBe(0);
  expect(request).not.toHaveBeenCalled();
});

it("requires an independent direct server refusal after an authenticated browser timeout",async()=>{
  const missing={...row,result:{...result,paused:false,readFailure:"NO_RESULT"}};
  const answer=(status=403,finalUrl=url,redirected=false)=>vi.fn(async()=>({
    status,url:finalUrl,redirected,body:null,
  } as Response));
  const request=answer(),evidence=new Map<string,SourceEvidence>();
  const venues=[city,{...city,id:"second"}];
  const findings=await inspectDirectories(store(missing),venues,evidence,request);
  expect(request).toHaveBeenCalledExactlyOnceWith(url,expect.objectContaining({credentials:"omit",redirect:"manual"}));
  expect([...findings.values()]).toEqual(["DIRECTORY_SERVER_DENIED","DIRECTORY_SERVER_DENIED"]);
  expect(evidence.get(city.id)).toMatchObject({kind:"directoryProbe",httpStatus:403,readerResult:"NO_RESULT",job:row.id});
  expect(outdoorFinding(findings.get(city.id)!)?.latestMessage).toContain("unknown");
  for(const other of [answer(302),answer(403,url+"moved"),answer(403,url,true),answer(200),
      vi.fn(async()=>{throw Error("network");})]){
    const map=new Map<string,SourceEvidence>();
    expect((await inspectDirectories(store(missing),venues,map,other)).get(city.id)).toBe("DIRECTORY_UNAVAILABLE");
    expect(map.size).toBe(0);
  }
  const skip=answer();
  for(const invalid of [{...missing,deviceId:null},{...missing,teeSearchId:"other"},{...missing,claimedAt:null},row])
    await inspectDirectories(store(invalid),venues,new Map(),skip);
  await inspectDirectories(store(missing),[{...city,directoryEligible:false}],new Map(),skip);
  const prior={[city.id]:{checked:checked+48000,outcome:"DIRECTORY_UNAVAILABLE"}};
  await lateDirectoryNotices(store(missing),[city],prior,new Date(+current+16*60000),skip);
  expect(skip).not.toHaveBeenCalled();
  expect((await lateDirectoryNotices(store(missing),[city],prior,new Date(+current+600000))).size).toBe(0);
  expect((await lateDirectoryNotices(store(missing),[city],prior,new Date(+current+600000),skip)).get(city.id)?.reason)
    .toBe("DIRECTORY_SERVER_DENIED");
  expect(skip).toHaveBeenCalledOnce();
});

it("never waits twice for an existing directory job and backs off without losing a week",async()=>{
  for(const status of ["PENDING","LEASED"]) {
    const upsert=vi.fn();
    const db=store({...row,status,jobExpiresAt:new Date(Date.now()+150000)});
    db.localReaderJob.upsert=upsert;
    expect((await inspectDirectories(db,[city])).get(city.id)).toBe("DIRECTORY_UNAVAILABLE");
    expect(upsert).not.toHaveBeenCalled();
  }
  const failed={fingerprint:"city",outcome:"DIRECTORY_UNAVAILABLE",checked};
  expect(outdoorRetryDelay(failed)).toBe(3600000);
  expect(outdoorRetryDelay({...failed,unchangedAttempts:10})).toBe(6*3600000);
  expect(outdoorRetryDelay({...failed,outcome:"DIRECTORY_READ_DENIED",unchangedAttempts:10})).toBe(86400000);
});
