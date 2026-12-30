// @vitest-environment node
import {describe,expect,it} from "vitest";
import {createLocalReaderCourseVerificationKey} from "@/lib/local-reader/course-verification-key";
import {confirmsCpsRead,signedCpsCalendar} from "./outdoor-cps-proof";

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
