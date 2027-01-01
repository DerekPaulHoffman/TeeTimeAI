import { expect, it, vi } from "vitest";
import { loadLiveOperatorSourceWatches, loadOperatorSourceWatches } from "./source-watches";
import { currentSourceWatch, outdoorWatchVersion } from "../automation/outdoor-watch";
import { sourceObservation, sourceEvidenceVersion } from "../automation/outdoor-source-evidence";
import { directories } from "../local-reader/outdoor-directory";

it("shows both county responses only from this course's saved check without reading city history",async()=>{
  const now=new Date("2027-01-01T06:00:00Z");
  const venue={id:"liberty",name:"Liberty Lake Golf Course",updatedAt:new Date(+now-3600000),
    incidentId:"incident",cycle:3,revision:7,isPublic:true,monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED"},
    supportIncident:{id:"incident",status:"NEEDS_HUMAN",cycle:3,revision:7,failureClass:"MISSING_SOURCE",
      humanReviewReason:"SOURCE_UNVERIFIED",nextAttemptAt:null,activeRealSearchCount:0,decisionAt:null,
      resolvedAt:null,resolution:null,activeBatchId:null}};
  const watch={courseId:venue.id,incidentId:venue.incidentId,cycle:3,revision:7,
    reason:"COUNTY_PAGE_DENIED" as const,checked:+now-300000,next:+now+86400000};
  const record=sourceObservation(venue,{kind:"countyProbe",reason:watch.reason,pageStatus:403,httpStatus:404,
    page:"https://www.spokanecounty.gov/1210/Liberty-Lake",url:"https://spokanecounty.szenconnect.com/"},
    watch.checked,watch.next,"a".repeat(40))!;
  const findMany=vi.fn().mockResolvedValue([record]);
  const history=vi.fn();
  const db={automationRun:{findFirst:async()=>({completedAt:now,audit:{rows:[watch]}}),findMany},
    localReaderJob:{findMany:history}} as unknown as Parameters<typeof loadOperatorSourceWatches>[0];
  const read=async()=>(await loadOperatorSourceWatches(db,now,[venue])).get(venue.id);
  const row=await read();
  expect(currentSourceWatch(row,venue,0)?.message).toMatch(/403.*booking.*404/iu);
  expect(currentSourceWatch(watch,venue,0)?.message).not.toContain("404");
  expect(currentSourceWatch(row,venue,1)).toBeUndefined();
  expect(currentSourceWatch(row,{...venue,supportIncident:{...venue.supportIncident,revision:8}},0)).toBeUndefined();
  findMany.mockResolvedValueOnce([{...record,audit:{...record.audit,source:{...record.audit.source,httpStatus:503}}}]);
  expect(await read()).toBeUndefined();
  findMany.mockResolvedValueOnce([]);
  expect(await read()).toBeUndefined();
  expect(history).not.toHaveBeenCalled();
});

it("keeps the independently observed pause beside an annual schedule only on the same incident",async()=>{
  const now=new Date("2026-12-31T12:00:00Z"),updated=new Date(+now-86400000);
  const prior=new Date(+now-60000),next=+prior+14400000;
  const website="https://city.example/river-bend/";
  const audit={courseId:"course",incident:"i",cycle:2,revision:4,updated:updated.toISOString(),
    checked:+prior,next,signal:"WINTER_SCHEDULE",year:2026,url:website+"rates/",municipalRates:true,ratesDay:15};
  const season={...audit,id:"course",name:"River Bend Golf Course",website,updated,prior,outcome:audit.signal,
    booking:"https://foreupsoftware.com/index.php/booking/1111/2222#teetimes",timeZone:"America/New_York",
    audit,runtime:"a".repeat(40)};
  const pause={id:"course",updated,incidentId:"i",cycle:2,revision:4,at:new Date(+now-3600000)};
  const db={automationRun:{findFirst:async()=>null},$queryRaw:async(parts:TemplateStringsArray)=>
    parts.join(" ").includes("with latest as")?[pause]:[season]} as unknown as Parameters<typeof loadLiveOperatorSourceWatches>[0];
  const read=async()=>(await loadLiveOperatorSourceWatches(db,now,[{id:"course",updatedAt:updated}])).get("course");
  expect(await read()).toMatchObject({reason:"RESERVATIONS_PAUSED",ratesDay:15,checked:+pause.at,next});
  pause.at=new Date(+now-86340000);
  expect(await read()).toMatchObject({reason:"RESERVATIONS_PAUSED",ratesDay:15,next:+pause.at+86400000});
  pause.revision++;
  expect(await read()).toMatchObject({reason:"RECHECK_REOPENING",ratesDay:15,next,checked:+prior});
});

it.each(["UNREAD","CAPACITY_BUSY"])("shows the earlier %s retry only beside an independently verified pause",async signal=>{
  const now=new Date("2026-12-31T12:00:00Z"),updated=new Date(+now-86400000);
  const prior=new Date(+now-60000),next=+prior+(signal==="CAPACITY_BUSY"?5:20)*60000;
  const audit={courseId:"course",incident:"i",cycle:2,revision:4,updated:updated.toISOString(),
    checked:+prior,next,signal,year:null,url:null};
  const season={id:"course",incident:"i",cycle:2,revision:4,updated,prior,outcome:signal,audit,runtime:"a".repeat(40)};
  const pause={id:"course",updated,incidentId:"i",cycle:2,revision:4,at:new Date(+now-3600000)};
  const db={automationRun:{findFirst:async()=>null},$queryRaw:async(parts:TemplateStringsArray)=>
    parts.join(" ").includes("with latest as")?[pause]:[season]} as unknown as Parameters<typeof loadLiveOperatorSourceWatches>[0];
  const read=async(at=now)=>(await loadLiveOperatorSourceWatches(db,at,[{id:"course",updatedAt:updated}])).get("course");
  expect(await read()).toMatchObject({reason:"RESERVATIONS_PAUSED",seasonRetry:signal,checked:+pause.at,next});
  expect((await read(new Date(next)))?.next).toBe(+pause.at+86400000);
  pause.revision++;
  expect((await read())?.seasonRetry).toBeUndefined();
  pause.updated=new Date(+updated+1);
  expect(await read()).toBeUndefined();
});

it("drops obsolete reopening notices without moving the daily check or inventing a closure",async()=>{
  const updated=new Date("2026-10-01T05:00Z"),at=new Date("2027-03-01T04:00Z");
  const row={id:"course",updated,incidentId:"i",cycle:3,revision:1,at,timeZone:"America/New_York"};
  const read=async(springYear:unknown,now=at)=>{
    const db={automationRun:{findFirst:async()=>null},$queryRaw:async(parts:TemplateStringsArray)=>
      parts.join(" ").includes("with latest as")?[{...row,springYear}]:[]} as unknown as Parameters<typeof loadLiveOperatorSourceWatches>[0];
    return (await loadLiveOperatorSourceWatches(db,now,[{id:"course",updatedAt:updated}])).get("course");
  };
  const pause={reason:"RESERVATIONS_PAUSED",providerPause:true,checked:+at,next:+at+86400000};
  expect(await read(2027)).toMatchObject({...pause,springYear:2027});
  for(const w of [await read("2027"),await read(2026),await read(2027,new Date("2027-03-01T05:00Z"))]) {
    expect(w).toMatchObject(pause);
    expect(w?.springYear).toBeUndefined();
  }
});

it("selects the plan visible when the page started even if another sweep commits during the read", async () => {
  const now = new Date("2026-12-29T11:20:00Z");
  const active = { courseId:"venue", incidentId:"incident", cycle:2, revision:5,
    checked:+now-300000, next:+now+300000, reason:"DIRECTORY_SERVER_DENIED" };
  const plan = (offset:number) => ({ startedAt:new Date(+now+offset), completedAt:new Date(+now+offset),
    audit:{ rows:[active] } });
  const findFirst = vi.fn(async ({where}) => [plan(1), plan(-150000)]
    .find(r => !where.startedAt || r.startedAt <= where.startedAt.lte));
  const venue = { id:active.courseId, name:"Municipal Golf", updatedAt:new Date(+now-360000),
    incidentId:active.incidentId, cycle:active.cycle, revision:active.revision };
  const receipt = sourceObservation(venue, { kind:"directoryProbe", url:"https://parks.omaha.gov/golf-course/",
    reason:"DIRECTORY_SERVER_DENIED", job:"reader", observed:active.checked-1000, readerResult:"NO_RESULT", httpStatus:403 },
    active.checked,active.next,"a".repeat(40))!;
  const findMany = vi.fn().mockResolvedValue([receipt]);
  const db = { automationRun:{findFirst,findMany} } as unknown as Parameters<typeof loadOperatorSourceWatches>[0];
  const rows = await loadOperatorSourceWatches(db,now,[venue]);
  expect(rows.get("venue")).toEqual(active);
  expect(findFirst).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where:{promptVersion:outdoorWatchVersion,status:"COMPLETED",outcome:"source_watch_planned",startedAt:{lte:now}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],
  }));
  expect((await loadOperatorSourceWatches(db,new Date(+now+1800000),[venue])).size).toBe(0);
  expect(findMany).toHaveBeenCalledTimes(1);
});

it("uses one city history read for all verified refusals and discards superseded or unrelated notices",async()=>{
  const now=new Date("2026-12-29T19:00:00Z");
  const checked=+now-600000, next=+now+3600000, previous=+now-2*86400000;
  const venues=["a","b","edited","access","missing"].map(id=>({
    id,name:id,updatedAt:new Date(previous+(id==="edited"?1:-1)),incidentId:"incident-"+id,cycle:1,revision:4,
  }));
  const receipts=venues.map(c=>sourceObservation(c,c.id==="access" ? {kind:"directoryAccessNotice",
    url:"https://parks.omaha.gov/golf-course/",reason:"DIRECTORY_ACCESS_NOTICE",job:"blocked",
    observed:checked,readerResult:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE"} : {kind:"directoryProbe",url:"https://parks.omaha.gov/golf-course/",
    reason:"DIRECTORY_SERVER_DENIED",job:"recent",observed:checked-1000,readerResult:"NO_RESULT",httpStatus:403},
    checked,next,"a".repeat(40))!);
  const rows=receipts.map(({audit:a})=>({courseId:a.courseId,incidentId:a.incidentId,cycle:a.cycle,
    revision:a.revision,reason:a.source.reason,checked,next}));
  const completed=(id:string,time:number,paused:boolean)=>{
    const at=new Date(time),expiry=new Date(time+240000);
    return {id,deviceId:"reader",createdAt:at,claimedAt:at,completedAt:at,jobExpiresAt:expiry,resultExpiresAt:expiry,
      verificationKey:"directory:omaha:v2:"+Math.floor(time/3600000),status:"COMPLETED",teeSearchId:null,players:1,
      courseKey:"directory:omaha",purpose:"OFFICIAL_SOURCE_DISCOVERY",bookingUrl:directories.omaha,
      requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",requiredParserVersion:3,readerVersion:"directory-v1",
      result:{purpose:"OUTDOOR_DIRECTORY",readerVersion:"directory-v1",directory:"omaha",jobId:id,
        observedAt:at.toISOString(),entries:[],paused}};
  };
  const notice=completed("past",previous,true);
  const later=completed("recent",checked-1000,false);
  const failed={...later,result:{...later.result,readFailure:"NO_RESULT",readDiagnostic:"STILL_LOADING"}};
  const history=vi.fn().mockResolvedValue([failed,notice]);
  const db={automationRun:{findFirst:async()=>({completedAt:now,audit:{rows}}),findMany:async()=>receipts.slice(0,-1)},
    localReaderJob:{findMany:history}} as unknown as Parameters<typeof loadOperatorSourceWatches>[0];
  const load=()=>loadOperatorSourceWatches(db,now,venues);
  const display=await load();
  expect(history).toHaveBeenCalledTimes(1);
  // One indexed lookup covers the same week, including the single
  // replacement allowed for an expired request in each hourly slot.
  expect(history.mock.calls[0][0].where.verificationKey.in).toEqual(
    Array.from({length:169},(_,i)=>{
      const key="directory:omaha:v2:"+(Math.floor(+now/3600000)-i);
      return [key,key+":retry"];
    }).flat());
  for(const id of ["a","b"])expect(display.get(id)).toMatchObject({previousPauseAt:previous,checked,next,
    readDiagnostic:"STILL_LOADING"});
  expect(display.get("edited")).not.toHaveProperty("previousPauseAt");
  expect(display.get("access")).toMatchObject({previousPauseAt:previous,checked,next,reason:"DIRECTORY_ACCESS_NOTICE"});
  expect(display.get("access")).not.toHaveProperty("readDiagnostic");
  expect(display.has("missing")).toBe(false);
  for(const other of [completed("different",checked-1000,false),completed("recent",checked-1001,false)]) {
    history.mockResolvedValueOnce([{...other,result:{...other.result,readFailure:"NO_RESULT",readDiagnostic:"NO_CALLBACK"}},notice]);
    expect((await load()).get("a")).not.toHaveProperty("readDiagnostic");
  }
  for(const jobs of [[later,notice],[{...later,deviceId:null},notice],[completed("old",+now-7*86400000,true)]]) {
    history.mockResolvedValueOnce(jobs);
    expect((await load()).get("a")).toEqual(rows[0]);
  }
  history.mockRejectedValueOnce(Error("history unavailable"));
  expect((await load()).get("a")).toEqual(rows[0]);
});

it("loads evidence in one bounded read and excludes missing, rebound and stale findings", async () => {
  const now = new Date("2026-12-29T11:20:00Z");
  const checked = +now-300000, next = +now+300000;
  const venues = ["phone","walk","missing","edited","rebound","outside"].map(id => ({
    id, name:id, updatedAt:new Date(checked-60000), incidentId:"incident-"+id, cycle:1, revision:3,
  }));
  const receipts = venues.map(c => sourceObservation(c, { kind:"official", url:"https://example.org/",
    reason:c.id==="walk"?"WALK_IN":"PHONE" }, checked,next,"a".repeat(40))!);
  const rows = receipts.map(({audit:a}) => ({courseId:a.courseId, incidentId:a.incidentId, cycle:a.cycle,
    revision:a.courseId==="rebound"?4:a.revision, reason:a.source.reason, checked, next}));
  const findFirst = vi.fn().mockResolvedValue({completedAt:now, audit:{rows}});
  const findMany = vi.fn().mockResolvedValue(receipts.filter(r => r.audit.courseId!=="missing"));
  const history = vi.fn();
  const db = { automationRun:{findFirst,findMany}, localReaderJob:{findMany:history} } as unknown as Parameters<typeof loadOperatorSourceWatches>[0];
  const courses = venues.slice(0,-1).map(c => c.id==="edited" ? {...c, updatedAt:now} : c);
  const watches = await loadOperatorSourceWatches(db,now,courses);
  expect(history).not.toHaveBeenCalled();
  expect([...watches.keys()].sort()).toEqual(["phone","walk"]);
  expect(findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where:expect.objectContaining({promptVersion:sourceEvidenceVersion,status:"COMPLETED",outcome:"source_observed"}),
  }));
  expect(findMany.mock.calls[0][0].where.id.in).not.toContain(receipts.at(-1)!.id);
});
