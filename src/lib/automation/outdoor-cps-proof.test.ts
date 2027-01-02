// @vitest-environment node
import {describe,expect,it} from "vitest";
import {createLocalReaderCourseVerificationKey} from "@/lib/local-reader/course-verification-key";
import {confirmsCpsRead,signedCpsCalendar} from "./outdoor-cps-proof";
import {lateCpsCalendar,readCpsTimeouts,reconcileCpsTimeout,returningCpsCalendars} from "./outdoor-source-repair";
import {chooseOutdoorWork,pendingCpsAttempt} from "./outdoor-recovery";

const at=(n:number)=>new Date(Date.UTC(2026,11,30,2,0,n));
const day="2026-12-31", sha="a".repeat(40), courseKey="cps:town.cps.golf";
const root="https://town.cps.golf/", bookingUrl=root+"onlineresweb/search-teetime";
const c={id:"v",family:"CPS",name:"Town Golf Course",updatedAt:at(0),detectedBookingUrl:root};
type Job=Parameters<typeof signedCpsCalendar>[1];
function receipt(n:number,verification=true) {
  const result={jobId:String(n),courseKey,readerVersion:"cps-rendered-v2",status:"NO_AVAILABILITY",slots:[],
    observedAt:at(n+1).toISOString(),evidenceAnchor:"SERVER_CLAIM",pageUrl:bookingUrl,pageTitle:"Town Golf"};
  return {id:result.jobId,status:"COMPLETED",courseId:c.id,courseKey,createdAt:at(n),claimedAt:at(n+1),completedAt:at(n+2),
    resultExpiresAt:at(verification?n+602:n+2),jobExpiresAt:at(n+120),teeSearchId:verification?null:"s",
    sourceContext:null,deviceId:"reader",leaseToken:null,leaseExpiresAt:null,bookingUrl,targetDate:day,players:2,
    purpose:verification?"COURSE_VERIFICATION":"ALERT_CHECK",scheduleVersion:verification?null:n,
    verificationKey:verification?createLocalReaderCourseVerificationKey(c.id,day,2):null,
    requiredCapabilityKey:"CPS_RENDERED",requiredParserVersion:1,readerVersion:result.readerVersion,result} satisfies Job;
}

describe("Public CPS calendar handoff",()=>{
  const job=receipt(1);
  const venue={...c,incidentId:"incident",cycle:4,revision:8};
  const timeout={type:"cps-access-timeout" as const,courseId:c.id,jobId:job.id,targetDate:day,created:+job.createdAt,
    since:+at(1),incidentId:venue.incidentId,cycle:4,revision:8,updated:+venue.updatedAt};
  // The verifier stopped waiting at second 91. The next rotation has 101
  // seconds of usable evidence left when it starts at second 600.
  const late={...job,claimedAt:at(96),completedAt:at(101),resultExpiresAt:at(701),jobExpiresAt:at(301),
    result:{...job.result,status:"AVAILABLE",observedAt:at(96).toISOString(),slots:[{
      startsAtLocal:day+"T11:30:00",timeLabel:"11:30 AM",holes:[18],minimumPlayers:1,
      availableSpots:4,priceCents:null,cartIncluded:false}]}};
  const dbFor=(latest:Job,time=at(600))=>({$queryRaw:async()=>[{now:time}],localReaderJob:{
    findFirst:async(query:{where:Record<string,unknown>;orderBy:unknown})=>{
      expect(query.where).toEqual({courseId:c.id,purpose:"COURSE_VERIFICATION",teeSearchId:null,players:2,
        createdAt:{gte:at(1)}});
      expect(query.orderBy).toEqual([{createdAt:"desc"},{id:"desc"}]);
      return latest;
    }}} as unknown as Parameters<typeof reconcileCpsTimeout>[0]);
  it("preserves a late calendar even when it lands before the parent checks the timeout",async()=>{
    expect(await reconcileCpsTimeout(dbFor(late,at(102)),venue,timeout,at(0))).toEqual({state:"calendar"});
    const tickets=readCpsTimeouts(JSON.stringify([timeout]),[c.id]);
    const ticket=tickets.get(c.id)!;
    expect(await lateCpsCalendar(dbFor(late),venue,ticket,day,at(600))).toEqual(late);
    const empty={...late,result:{...job.result,observedAt:at(96).toISOString()}};
    expect(await lateCpsCalendar(dbFor(empty),venue,ticket,day,at(600))).toEqual(empty);
    expect(await lateCpsCalendar(dbFor(late),venue,ticket,day,at(701))).toBeUndefined();
    expect(await lateCpsCalendar(dbFor(late),venue,ticket,"2027-01-01",at(600))).toBeUndefined();
  });
  it("interrupts only the signed job's cooldown and keeps the original ledger during a sibling failure",async()=>{
    const item={...venue,lateRead:true,website:"https://course.example/"};
    const sibling={...item,id:"sibling"};
    const research=[{id:item.id,cycle:item.cycle,reason:"RESEARCH_REQUIRED",version:4,urls:[],checked:at(1).toISOString()}];
    const select=(prior:Parameters<typeof chooseOutdoorWork>[2])=>chooseOutdoorWork([item],research,prior,"v1",+at(600));
    const initial=select({})[0];
    const prior={[item.id]:pendingCpsAttempt(initial.fingerprint,+at(91),timeout),
      sibling:pendingCpsAttempt("other",+at(91),{...timeout,courseId:sibling.id})};
    expect(select(prior)).toEqual([]);
    const db={localReaderJob:{findFirst:async({where}:{where:{courseId:string}})=>{
      if(where.courseId===sibling.id)throw Error("read unavailable");
      return late;
    }}} as unknown as Parameters<typeof returningCpsCalendars>[0];
    const {unread,returning,selectionPrior}=await returningCpsCalendars(db,[sibling,item],prior,at(600));
    expect([...unread]).toEqual([sibling.id]);
    expect([...returning]).toEqual([[item.id,timeout]]);
    expect(select(selectionPrior)).toHaveLength(1);
    expect(prior[item.id].pendingCps).toEqual(timeout);
    expect(selectionPrior.sibling).toEqual(prior.sibling);
    const expired=await returningCpsCalendars(db,[item],prior,at(701));
    expect(expired.returning.size).toBe(0);
    expect(expired.selectionPrior).toEqual(prior);
  });
  it("rejects a changed incident, replay, superseding job or unverified answer at admission",async()=>{
    for(const patch of [{incidentId:"new"},{cycle:5},{revision:9},{updatedAt:at(1)},{name:"Other Golf Course"},
      {id:"elsewhere"},{family:"OTHER"},{detectedBookingUrl:"https://different.cps.golf/"}])
      expect(await lateCpsCalendar(dbFor(late),{...venue,...patch},timeout,day,at(600))).toBeUndefined();
    for(const patch of [{id:"replacement"},{createdAt:at(4)},{sourceContext:{}},{status:"LEASED"},
      {readerVersion:"cps-access-v1"},{result:{...late.result,status:"ACCESS_CHALLENGE",slots:[]}},
      {result:{...late.result,observedAt:at(97).toISOString()}},{completedAt:at(301)},
      {targetDate:"2027-01-01"},{jobExpiresAt:at(101)}])
      expect(await lateCpsCalendar(dbFor({...late,...patch}),venue,timeout,day,at(600))).toBeUndefined();
    expect(readCpsTimeouts(undefined,[c.id]).size).toBe(0);
    for(const rows of [[timeout,timeout],[{...timeout,courseId:"other"}],[{...timeout,result:"AVAILABLE"}]])
      expect(()=>readCpsTimeouts(JSON.stringify(rows),[c.id])).toThrow();
  });
  const accept=(patch:Partial<Job>)=>signedCpsCalendar(c,{...job,...patch},day,at(1),at(5));
  const rendered=(patch:Partial<typeof job.result>)=>accept({result:{...job.result,...patch}});
  it("allows the signed full-day calendar, including a clearly empty day",()=>{
    for(const suffix of ["","?TeeOffTimeMin=0&TeeOffTimeMax=23","?TeeOffTimeMin=0&TeeOffTimeMax=23.999722222222225"])
      expect(rendered({pageUrl:bookingUrl+suffix})).toBe(true);
    for(const suffix of ["?TeeOffTimeMin=0&TeeOffTimeMax=23&course=other","?TeeOffTimeMin=1&TeeOffTimeMax=23",
      "#fragment","?auth=1"])expect(rendered({pageUrl:bookingUrl+suffix})).toBe(false);
    for(const patch of [{pageUrl:bookingUrl.replace("town","other")},{pageTitle:"West Town Golf"},
      {pageUrl:root+"onlineresweb/auth/verify-email"},{status:"ACCESS_CHALLENGE"},{status:"AVAILABLE"},
      {status:"BOOKING_PAUSED"},{jobId:"other"},{observedAt:at(3).toISOString()},{evidenceAnchor:""}])
      expect(rendered(patch)).toBe(false);
  });
  it("requires the matching course, date, capabilities, claim and unused result",()=>{
    for(const patch of [{courseId:"b"},{courseKey:"cps:other.cps.golf"},{players:1},{verificationKey:null},
      {targetDate:"2026-12-30"},{requiredParserVersion:2},{deviceId:null},{teeSearchId:"s"},
      {requiredCapabilityKey:"OTHER"},{bookingUrl:root},{leaseToken:"busy"},{claimedAt:null},
      {jobExpiresAt:at(3)},{resultExpiresAt:at(5)},{completedAt:at(8)},{createdAt:at(0)},{scheduleVersion:1}])
      expect(accept(patch)).toBe(false);
    expect(accept(receipt(1,false))).toBe(false);
  });
  it("validates players and local date on each available time",()=>{
    const slot={startsAtLocal:day+"T11:30:00",timeLabel:"11:30 AM",holes:[18],minimumPlayers:1,
      availableSpots:3,priceCents:null,cartIncluded:false};
    const slots=(change:Partial<typeof slot>)=>accept({result:{...job.result,status:"AVAILABLE",slots:[slot,{...slot,...change}]}});
    expect(slots({startsAtLocal:day+"T12:00:00"})).toBe(true);
    for(const patch of [{startsAtLocal:"2026-12-30T11:30:00"},{startsAtLocal:day+"T25:30:00"},{minimumPlayers:3},{availableSpots:1}])
      expect(slots(patch)).toBe(false);
  });
  it("leaves the first monitoring check pending and requires independent signed jobs and runs",async()=>{
    const first=receipt(10,false),second=receipt(200,false),last=first.claimedAt;
    const prior={automationRunId:"first",teeSearchId:"s",offeringId:null,runtimeVersion:sha,observedAt:at(14),outcome:"NO_MATCH",
      automationRun:{status:"COMPLETED",runtimeVersion:sha},rawSummary:{providerObservedAt:last.toISOString(),
        providerExecution:"LOCAL_BROWSER_READER",publicAvailability:{date:day,confirmedAt:last.toISOString(),times:[]}}};
    const db=(jobs:Job[]=[second,first],probe=prior)=>({courseProbe:{findFirst:async()=>probe},
      localReaderJob:{findMany:async()=>jobs}} as unknown as Parameters<typeof confirmsCpsRead>[0]);
    const next={courseId:c.id,name:c.name,searchId:"s",url:root,createdAt:at(5),run:"second",sha,day,jobId:second.id,
      at:second.claimedAt,outcome:"NO_MATCH"};
    expect(await confirmsCpsRead(db(),last,next)).toBe(true);
    expect(await confirmsCpsRead(db(),null,next)).toBe(false);
    for(const patch of [{run:"first"},{sha:"b".repeat(40)},{searchId:"x"},{jobId:first.id},{outcome:"FETCH_FAILED"},{day:"2027-01-01"}])
      expect(await confirmsCpsRead(db(),last,{...next,...patch})).toBe(false);
    for(const jobs of [[second],[second,second],[second,receipt(10)],[second,{...first,teeSearchId:"old"}]])
      expect(await confirmsCpsRead(db(jobs),last,next)).toBe(false);
    expect(await confirmsCpsRead(db(undefined,{...prior,automationRun:{status:"RUNNING",runtimeVersion:sha}}),last,next)).toBe(false);
  });
});
