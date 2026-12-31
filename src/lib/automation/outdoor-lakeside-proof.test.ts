import type { LocalReaderJob } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { getLocalReaderJobUrl, publicSheets } from "../local-reader/course-key";
import { createLocalReaderCourseVerificationKey } from "../local-reader/course-verification-key";
import { outdoorFinding } from "./outdoor-recovery";
import { alternateOpeningDay, lakesideOutdoorPair } from "./outdoor-lakeside-proof";

function fixture(day = "2026-12-24", utc = "15:00") {
  const {name, url} = publicSheets.lakeside;
  const at = (second: number) => new Date(Date.parse(day + "T12:00:00Z") + second * 1000);
  const input = {name, url, day, courseId: "course", searchId: "search", createdAt: at(0), now: at(60)};
  const bookingUrl = getLocalReaderJobUrl("lakeside", day, 2);
  const runtimeVersion = "a".repeat(40);
  const jobs = [20,10].map(n => ({
    id: "job"+n, courseId: input.courseId, teeSearchId: input.searchId, purpose: "ALERT_CHECK",
    courseKey: "lakeside", targetDate: day, players: 2, bookingUrl, scheduleVersion: n,
    verificationKey: null, sourceContext: null, leaseToken: null, leaseExpiresAt: null, deviceId: "device",
    requiredCapabilityKey: "PUBLIC_SHEET_RENDERED", requiredParserVersion: 1, status: "COMPLETED",
    resumeFromScheduleVersion: n, resumeScheduleVersion: n+1, readerVersion: "public-sheet-v5",
    createdAt: at(n), claimedAt: at(n+1), completedAt: at(n+2), updatedAt: at(n+3),
    resultExpiresAt: at(n+2), jobExpiresAt: at(n+90),
    result: {jobId: "job"+n, courseKey: "lakeside", pageUrl: bookingUrl, pageTitle: name,
      status: "AVAILABLE", readerVersion: "public-sheet-v5", evidenceAnchor: "SERVER_CLAIM",
      observedAt: at(n+1).toISOString(), slots: [{startsAtLocal: day+"T09:00:00", timeLabel: "9:00 AM",
        holes: [9], availableSpots: n===10 ? 4 : 2, minimumPlayers: 1, priceCents: null, cartIncluded: false}]},
  } satisfies LocalReaderJob));
  const probes = [...jobs].reverse().map(job => ({
    courseId: input.courseId, teeSearchId: input.searchId, observedAt: at(job.scheduleVersion+3),
    outcome: "MATCH_FOUND", message: null, runtimeVersion, automationRunId: "run"+job.id,
    automationRun: {status: "COMPLETED",runtimeVersion},
    rawSummary: {providerExecution: "LOCAL_BROWSER_READER", providerObservedAt: job.result.observedAt,
      publicAvailability: {date: day, confirmedAt: job.result.observedAt,
        times: [{startsAt: day+"T"+utc+":00.000Z", bookingUrl, holes: 9,
          availableSpots: job.result.slots[0].availableSpots, priceCents: null}]}},
  }));
  const findMany = vi.fn().mockResolvedValue(jobs);
  const db = {localReaderJob: {findMany}} as unknown as Parameters<typeof lakesideOutdoorPair>[0];
  const check = () => lakesideOutdoorPair(db,input,[probes[0],probes[1]]);
  return {at, input, jobs, probes, findMany, check};
}

function calendar() {
  const {at,input,jobs}=fixture("2026-12-31");
  const course={name:input.name,id:input.courseId,url:input.url,incidentStatus:"NEEDS_HUMAN",family:"GOLFNOW",
    incidentId:"incident",revision:4,cycle:8};
  function detached(day:string,n:number) {
    const bookingUrl=getLocalReaderJobUrl("lakeside",day,2);
    const id="job-"+day;
    return {...jobs[0],id,bookingUrl,teeSearchId:null,purpose:"COURSE_VERIFICATION",scheduleVersion:null,
      verificationKey:createLocalReaderCourseVerificationKey(course.id,day,2),targetDate:day,
      readerVersion:"public-sheet-v9",createdAt:at(n),claimedAt:at(n+1),completedAt:at(n+2),jobExpiresAt:at(n+90),
      resultExpiresAt:at(n+602),result:{...jobs[0].result,jobId:id,pageUrl:bookingUrl,observedAt:at(n+1).toISOString(),
        readerVersion:"public-sheet-v9",slots:[{...jobs[0].result.slots[0],startsAtLocal:day+"T09:00:00"}]}};
  }
  const first=detached("2027-01-01",10),second=detached("2027-01-02",810);
  Object.assign(first.result,{status:"READER_ERROR",renderFlags:"1000000",slots:[]});
  const record={...course,detectedBookingUrl:input.url,updatedAt:at(1),timeZone:"America/Chicago",
    offerings:[{kind:"OUTDOOR",bookingWindowDaysAhead:null}],bookingWindowDaysAhead:null,
    monitoringStatus:{stateChangedAt:at(3),lastFailureAt:at(3)},
    supportIncident:{id:course.incidentId,cycle:course.cycle,revision:course.revision,status:course.incidentStatus,
      activeBatchId:null,activeRealSearchCount:0,updatedAt:at(2)},localReaderJobs:[first]};
  const db={course:{findUnique:vi.fn().mockResolvedValue(record)}} as unknown as Parameters<typeof alternateOpeningDay>[0];
  const plan={day:"2027-01-02",priorId:first.id,priorKey:first.verificationKey,observedAt:first.result.observedAt};
  const check=(now=at(800))=>alternateOpeningDay(db,course,now);
  const confirm=(now=at(840))=>alternateOpeningDay(db,course,now,{plan,since:at(809),id:second.id});
  return {at,course,record,first,second,plan,check,confirm};
}

describe("one scheduled alternate date",()=>{
  it("uses the no-row diagnostic only to pick the next date and requires a fresh independent preflight",async()=>{
    const f=calendar();
    expect(await f.check()).toEqual(f.plan);
    expect(await f.confirm()).toBeNull();
    f.record.localReaderJobs.unshift(f.second);
    expect(await f.check(f.at(860))).toBe("defer");
    expect(await f.confirm()).toEqual(f.plan);
    expect(await f.confirm(f.at(1600))).toBe("defer");
    expect(await f.confirm(f.at(86400))).toBeNull();
    f.first.result.status="ACCESS_CHALLENGE";
    expect(await f.confirm()).toBeNull();
  });
  it("tolerates only the immediate responder note and leaves a later monitoring failure alone",async()=>{
    const f=calendar();
    const incident=f.record.supportIncident;
    Object.assign(incident,outdoorFinding("READER_UNCONFIRMED"),{updatedAt:f.at(13),lastSeenAt:f.at(1)});
    expect(await f.check()).toEqual(f.plan);
    incident.updatedAt=f.at(180);
    expect(await f.check()).toBeNull();
    incident.updatedAt=f.at(13);
    f.record.monitoringStatus.lastFailureAt=f.at(12);
    expect(await f.check()).toBeNull();
    f.record.monitoringStatus.lastFailureAt=f.at(3);
    Object.assign(incident,{latestMessage:"Different incident"});
    expect(await f.check()).toBeNull();
  });
  it("excludes challenges, mixed identity, promotion errors, unrelated days and claimed jobs",async()=>{
    for(const patch of [{status:"ACCESS_CHALLENGE"},{status:"NO_AVAILABILITY"},{renderFlags:"1001001"},
      {renderFlags:"0000000"},{evidenceAnchor:null},{jobId:"other"},{pageTitle:"Another club"}]) {
      const f=calendar();
      Object.assign(f.first.result,patch);
      expect(await f.check()).toBeNull();
    }
    for(const patch of [{courseId:"wrong"},{targetDate:"2026-12-31"},{teeSearchId:"customer"},
      {verificationKey:null},{status:"LEASED"},{readerVersion:"public-sheet-v8"},{deviceId:null}]) {
      const f=calendar();
      Object.assign(f.first,patch);
      expect(await f.check()).toBeNull();
    }
    const f=calendar();
    f.course.incidentStatus="RESOLVED";
    expect(await f.check()).toBeNull();
  });
  it("leaves a changed course, assignment, incident or closed window alone",async()=>{
    for(const patch of [{revision:5},{cycle:9},{activeBatchId:"owner"},{activeRealSearchCount:1}]) {
      const f=calendar();
      Object.assign(f.record.supportIncident,patch);
      expect(await f.check()).toBe("defer");
    }
    for(const source of ["course","offering"]) {
      const f=calendar();
      Object.assign(source==="course"?f.record:f.record.offerings[0],{bookingWindowDaysAhead:1});
      expect(await f.check()).toBe("defer");
    }
    const f=calendar();
    f.record.updatedAt=f.at(70);
    expect(await f.check()).toBeNull();
  });
  it("rejects a second diagnostic without real openings on that same date",async()=>{
    for(const patch of [{status:"NO_AVAILABILITY",slots:[]},{status:"READER_ERROR",renderFlags:"1000000",slots:[]},
      {status:"ACCESS_CHALLENGE",slots:[]},{jobId:"old"},{pageUrl:"https://example.org"},{readerVersion:"public-sheet-v8"}]) {
      const f=calendar();
      f.record.localReaderJobs.unshift(f.second);
      Object.assign(f.second.result,patch);
      expect(await f.confirm()).toBe("defer");
    }
    const f=calendar();
    f.record.localReaderJobs.unshift(f.second);
    f.second.result.slots[0].startsAtLocal="2027-01-01T09:00:00";
    expect(await f.confirm()).toBe("defer");
  });
});

describe("Lakeside public opening evidence", () => {
  it.each(["public-sheet-v8","public-sheet-v9"])("requires two jobs and their signed results to agree on %s",async version=>{
    const {check,jobs}=fixture("2027-01-01");
    jobs[0].readerVersion=version;
    expect(await check()).toBe(false);
    jobs[0].result.readerVersion=version;
    expect(await check()).toBe(false);
    jobs[1].readerVersion=version;
    expect(await check()).toBe(false);
    jobs[1].result.readerVersion=version;
    expect(await check()).toBe(true);
  });

  it.each([["2026-12-24","15:00"],["2026-07-15","14:00"]])(
    "binds two consumed signed reads and nine-hole local slots on %s",async(day,utc)=>{
      const {check,findMany,input}=fixture(day,utc);
      expect(await check()).toBe(true);
      expect(findMany).toHaveBeenCalledExactlyOnceWith({
        where:{courseId:input.courseId,createdAt:{gte:input.createdAt}},
        orderBy:[{createdAt:"desc"},{id:"desc"}],take:3,
      });
    });

  it("rejects a different source, search, date, run, or provider before consulting jobs",async()=>{
    for(const change of [{name:"Other"}, {url:publicSheets.lakeside.url+"#date=Dec+24+2026"},
      {day:"2026-02-30"}, {courseId:"other"}, {searchId:"other"}, {now:new Date(0)}]) {
      const {input,check,findMany}=fixture();
      Object.assign(input,change);
      expect(await check()).toBe(false);
      expect(findMany).not.toHaveBeenCalled();
    }
    for(const change of [{outcome:"NO_MATCH"},{teeSearchId:"prior"},{courseId:"other"},
      {automationRunId:"runjob10"},{runtimeVersion:"b".repeat(40)}]) {
      const {probes,check,findMany}=fixture();
      Object.assign(probes[1],change);
      expect(await check()).toBe(false);
      expect(findMany).not.toHaveBeenCalled();
    }
  });

  it("does not skip newer unsuccessful, unrelated, pending, missing, overlapping or tied jobs",async()=>{
    const {jobs,check,findMany,at}=fixture();
    for(const change of [{purpose:"COURSE_VERIFICATION"},{teeSearchId:"other"},{status:"FAILED"},
      {status:"LEASED"},{targetDate:"2026-12-25"}]) {
      findMany.mockResolvedValueOnce([{...jobs[0],id:"new",createdAt:at(30),...change},...jobs]);
      expect(await check()).toBe(false);
    }
    for(const rows of [[],jobs.slice(0,1),[...jobs,jobs[1]],jobs.slice().reverse()]) {
      findMany.mockResolvedValueOnce(rows);
      expect(await check()).toBe(false);
    }
    jobs[0].createdAt=at(12);
    expect(await check()).toBe(false);
  });

  it("requires exact job ownership, source, capability, dates and consumption on both reads",async()=>{
    const {at}=fixture();
    for(const change of [{purpose:"COURSE_VERIFICATION"},{teeSearchId:"prior"},{courseId:"other"},
      {courseKey:"meadows"},{bookingUrl:publicSheets.lakeside.url},{targetDate:"2026-12-25"},
      {players:1},{requiredCapabilityKey:"CPS_RENDERED"},{requiredParserVersion:2},
      {readerVersion:"public-sheet-v4"},{status:"EXPIRED"},{sourceContext:{}},{deviceId:null},
      {verificationKey:"detached"},{scheduleVersion:null},{leaseToken:"busy"},{leaseExpiresAt:at(60)},
      {createdAt:at(-1)},{claimedAt:null},{claimedAt:at(1)},{completedAt:at(40),resultExpiresAt:at(40)},
      {completedAt:null},{jobExpiresAt:at(12)},{resultExpiresAt:null},{resultExpiresAt:at(200)}]) {
      for(const index of [0,1]) {
        const {jobs,check}=fixture();
        Object.assign(jobs[index],change);
        expect(await check(),JSON.stringify(change)).toBe(false);
      }
    }
    const {jobs,check}=fixture();
    jobs[0].scheduleVersion=jobs[1].scheduleVersion;
    expect(await check()).toBe(false);
  });

  it("rejects unsigned, stale or unbound results and altered public slots",async()=>{
    for(const change of [{jobId:"other"},{courseKey:"trailhead"},{pageUrl:publicSheets.lakeside.url},
      {pageTitle:"Other"},{observedAt:fixture().at(22).toISOString()},{readerVersion:"public-sheet-v4"},
      {evidenceAnchor:undefined},{status:"NO_AVAILABILITY",slots:[]},{status:"ACCESS_CHALLENGE",slots:[]}]) {
      const {jobs,check}=fixture();
      Object.assign(jobs[0].result,change);
      expect(await check(),JSON.stringify(change)).toBe(false);
    }
    for(const change of [{holes:[18]},{holes:[9,18]},{minimumPlayers:3},{availableSpots:1},
      {startsAtLocal:"2026-12-23T09:00:00"},{startsAtLocal:"2026-12-24T24:00:00"},
      {priceCents:1200},{cartIncluded:true}]) {
      const {jobs,check}=fixture();
      Object.assign(jobs[1].result.slots[0],change);
      expect(await check(),JSON.stringify(change)).toBe(false);
    }
    for(const change of [{bookingUrl:publicSheets.lakeside.url},{holes:18},{availableSpots:4},
      {startsAt:"2026-12-24T14:00:00.000Z"},{priceCents:1200}]) {
      const {probes,check}=fixture();
      Object.assign(probes[1].rawSummary.publicAvailability.times[0],change);
      expect(await check(),JSON.stringify(change)).toBe(false);
    }
  });

  it("requires the exact local observation and a future opening on each probe",async()=>{
    const {jobs,probes,check}=fixture();
    const read=probes[0].rawSummary;
    read.providerExecution="RUNNABLE_PROVIDER_CHECK";
    expect(await check()).toBe(false);
    read.providerExecution="LOCAL_BROWSER_READER";
    read.publicAvailability.date="2026-12-25";
    expect(await check()).toBe(false);
    read.publicAvailability.date="2026-12-24";
    const times=read.publicAvailability.times, slots=jobs[1].result.slots;
    times.push(times[0]);
    expect(await check()).toBe(false);
    slots.push(slots[0]);
    expect(await check()).toBe(false);
    slots.pop(); times.pop();
    slots[0].startsAtLocal="2026-12-24T05:00:00";
    times[0].startsAt="2026-12-24T11:00:00.000Z";
    expect(await check()).toBe(false);
  });
});
