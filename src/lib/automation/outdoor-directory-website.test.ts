// @vitest-environment node
import type { PrismaClient } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";
import { directories } from "../local-reader/outdoor-directory";
import { recoverDirectoryWebsite } from "./outdoor-directory-website";
import { inspectOutdoorPlaceIdentity } from "./outdoor-place-identity";
import { sourceObservation } from "./outdoor-source-evidence";

vi.mock("./course-monitoring",()=>({acquireCourseMonitoringWriteLockInTransaction:vi.fn()}));
vi.mock("./outdoor-place-identity",()=>({inspectOutdoorPlaceIdentity:vi.fn()}));

const checked=Date.parse("2026-12-29T12:00:00Z"), next=checked+6*3600000;
const venue={
  id:"course",name:"Test Golf Course",address:"104 Golf Rd, Omaha, NE 68101, USA",
  website:"http://parks.cityofomaha.org/golf/test",latitude:41.2,longitude:-96.1,googlePlaceId:"ChIJ12345678",
  incidentId:"incident",cycle:3,revision:7,updatedAt:new Date(checked-3600000),incidentUpdatedAt:new Date(checked+2000),
  family:"SOURCE_MISSING",detectedBookingUrl:null,directoryEligible:true,incidentStatus:"NEEDS_HUMAN",
};
const previous={checked,outcome:"DIRECTORY_ACCESS_NOTICE",fingerprint:"directory",sourceReview:1 as const};
const notice={kind:"directoryAccessNotice",reason:"DIRECTORY_ACCESS_NOTICE",job:"current",observed:next,
  readDiagnostic:"ACCESS_NOTICE",readerResult:"NO_RESULT",url:"https://parks.omaha.gov/golf-course/"} as const;
const first={...notice,job:"prior",observed:checked};
const receipt=sourceObservation(venue,first,checked,next,"a".repeat(40))!;
const site="https://course.example.org/";
const lookup=vi.mocked(inspectOutdoorPlaceIdentity);
beforeEach(()=>{lookup.mockReset().mockResolvedValue({kind:"MATCHING_OFFICIAL_WEBSITE",website:site});});

function job(jobId:string,time:number){
  const createdAt=new Date(time-1000),expires=new Date(time+230000);
  return {id:jobId,status:"COMPLETED",deviceId:"paired",purpose:"OFFICIAL_SOURCE_DISCOVERY",
    courseKey:"directory:omaha",bookingUrl:directories.omaha,teeSearchId:null,createdAt,
    verificationKey:"directory:omaha:v2:"+Math.floor(+createdAt/3600000),requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",
    requiredParserVersion:3,readerVersion:"directory-v1",players:1,claimedAt:new Date(time),completedAt:new Date(time+1000),
    jobExpiresAt:expires,resultExpiresAt:expires,result:{jobId,directory:"omaha",purpose:"OUTDOOR_DIRECTORY",
      observedAt:new Date(time).toISOString(),paused:false,entries:[],readerVersion:"directory-v1",
      readFailure:"NO_RESULT",readDiagnostic:"ACCESS_NOTICE"}};
}

function setup(){
  const now=new Date(next+10000);
  const tx={
    $queryRaw:vi.fn().mockResolvedValue([{now}]),
    localReaderJob:{findFirst:vi.fn().mockResolvedValue(job("current",next)),findUnique:vi.fn().mockResolvedValue(job("prior",checked))},
    automationRun:{findMany:vi.fn().mockResolvedValue([receipt]),findFirst:vi.fn().mockResolvedValue(null)},
    googlePlaceReview:{findFirst:vi.fn().mockResolvedValue(null)},
    course:{findFirst:vi.fn().mockResolvedValueOnce({id:venue.id}).mockResolvedValueOnce({id:venue.id}).mockResolvedValue(null),
      updateManyAndReturn:vi.fn().mockResolvedValue([{updatedAt:now}])},
    courseAutomationDiscovery:{create:vi.fn().mockResolvedValue({id:"discovery"})},
    courseMonitoringEvent:{create:vi.fn()},
  };
  const transaction=vi.fn(async(fn:(t:typeof tx)=>Promise<boolean>)=>fn(tx));
  const db={...tx,$transaction:transaction} as unknown as PrismaClient;
  const run=()=>recoverDirectoryWebsite(db,venue,notice,previous,()=>true);
  return {...tx,db,transaction,run};
}

it("can pass a matching city listing to a calendar review without changing a website",async()=>{
  const x=setup(),check=vi.fn(async()=>{});
  x.course.findFirst.mockReset().mockResolvedValue({id:venue.id,timeZone:"America/Chicago"});
  lookup.mockImplementation(async(_,deps)=>{
    deps?.onCityWebsite?.();
    return {kind:"NO_CORROBORATED_VENUE"};
  });
  expect(await recoverDirectoryWebsite(x.db,venue,notice,previous,()=>true,check)).toBe(false);
  expect(check).toHaveBeenCalledExactlyOnceWith({checked,next,job:"current",priorJob:"prior",observed:next});
  x.googlePlaceReview.findFirst.mockResolvedValueOnce({id:"active"});
  await recoverDirectoryWebsite(x.db,venue,notice,previous,()=>true,check);
  x.course.findFirst.mockResolvedValueOnce({id:venue.id,timeZone:"America/New_York"});
  await recoverDirectoryWebsite(x.db,venue,notice,previous,()=>true,check);
  expect(check).toHaveBeenCalledTimes(1);
  expect(x.transaction).not.toHaveBeenCalled();
  expect(x.course.updateManyAndReturn).not.toHaveBeenCalled();
});

it("requires two signed directory notices and an independent site for a website-only update",async()=>{
  const db=setup();
  expect(await db.run()).toBe(true);
  expect(lookup).toHaveBeenCalledExactlyOnceWith(venue,{independentOmahaSite:true});
  expect(db.transaction).toHaveBeenCalledWith(expect.any(Function),expect.objectContaining({isolationLevel:"Serializable"}));
  expect(db.localReaderJob.findFirst).toHaveBeenCalledTimes(2);
  const where=db.course.findFirst.mock.calls[0][0].where;
  expect(where).toMatchObject({id:venue.id,website:venue.website,googlePlaceId:venue.googlePlaceId,
    detectedBookingUrl:null,activeAccessRecipeId:null,providerFamilyKey:"SOURCE_MISSING",isPublic:true,
    supportIncident:{id:venue.incidentId,revision:7,cycle:3,providerFamilyKey:"parks.cityofomaha.org",
      decisionAt:null,activeRealSearchCount:0,activeBatchId:null,bookingUrlSnapshot:venue.website},
    supportBatchIncidents:{none:{batch:{OR:expect.any(Array)}}},discoveryJobs:{none:expect.any(Object)},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},supportVerificationRequests:{none:expect.any(Object)},
    offerings:{some:{kind:"OUTDOOR",active:true,publicAccessStatus:"PUBLIC",bookingUrl:null}}});
  expect(db.course.updateManyAndReturn).toHaveBeenCalledExactlyOnceWith({where,data:{website:site},select:{updatedAt:true}});
  expect(db.courseAutomationDiscovery.create.mock.calls[0][0].data).toMatchObject({sourceUrl:site,status:"NEEDS_REVIEW",
    evidence:{previousWebsite:venue.website,directoryJob:"current",priorDirectoryJob:"prior",
      learnedFrom:"outdoor-exact-place-website",cycle:3,calendarVerified:false}});
  expect(db.courseMonitoringEvent.create.mock.calls[0][0].data).toMatchObject({eventType:"AUTOMATION_ATTEMPTED",
    evidenceUrl:site,audit:{action:"outdoor_official_site_recovered",monitoringProofRecorded:false,discoveryId:"discovery"}});
});

it("never researches unbound, same-job, stale, changed or superseded notices",async()=>{
  const x=setup();
  for(const source of [{...venue,website:site},{...venue,detectedBookingUrl:site},{...venue,cycle:4},{...venue,revision:8}])
    expect(await recoverDirectoryWebsite(x.db,source,notice,previous,()=>true)).toBe(false);
  expect(await recoverDirectoryWebsite(x.db,venue,notice,undefined,()=>true)).toBe(false);
  expect(await recoverDirectoryWebsite(x.db,venue,first,previous,()=>true)).toBe(false);
  expect(await recoverDirectoryWebsite(x.db,venue,notice,previous,()=>false)).toBe(false);
  x.localReaderJob.findFirst.mockResolvedValueOnce({...job("newer",next+2000),status:"PENDING"});
  expect(await x.run()).toBe(false);
  x.localReaderJob.findUnique.mockResolvedValueOnce({...job("prior",checked),deviceId:null});
  expect(await x.run()).toBe(false);
  x.automationRun.findMany.mockResolvedValueOnce([]);
  expect(await x.run()).toBe(false);
  x.$queryRaw.mockResolvedValueOnce([{now:new Date(next+3600000)}]);
  expect(await x.run()).toBe(false);
  expect(lookup).not.toHaveBeenCalled();
});

it.each(["notice","review","worker","binding","shared site","paused","no match","race"])(
  "abandons the write after a change in %s",async change=>{
    const x=setup();
    let enabled=true;
    lookup.mockImplementationOnce(async()=>{
      if(change==="notice")x.localReaderJob.findFirst.mockResolvedValue(job("newer",next+1000));
      if(change==="review")x.googlePlaceReview.findFirst.mockResolvedValue({id:"review"});
      if(change==="worker")x.automationRun.findFirst.mockResolvedValue({id:"dispatch"});
      if(change==="binding")x.course.findFirst.mockReset().mockResolvedValue(null);
      if(change==="shared site")x.course.findFirst.mockResolvedValue({id:"other"});
      if(change==="paused")enabled=false;
      if(change==="race")x.course.updateManyAndReturn.mockResolvedValue([]);
      return change==="no match"?{kind:"NO_CORROBORATED_VENUE"}:{kind:"MATCHING_OFFICIAL_WEBSITE",website:site};
    });
    expect(await recoverDirectoryWebsite(x.db,venue,notice,previous,()=>enabled)).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(1);
    if(change!=="race")expect(x.course.updateManyAndReturn).not.toHaveBeenCalled();
    expect(x.courseAutomationDiscovery.create).not.toHaveBeenCalled();
    expect(x.courseMonitoringEvent.create).not.toHaveBeenCalled();
  });
