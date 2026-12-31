import type { LocalReaderJob } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { getLocalReaderJobUrl, publicSheets } from "../local-reader/course-key";
import { lakesideOutdoorPair } from "./outdoor-lakeside-proof";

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

describe("Lakeside public opening evidence", () => {
  it("requires two jobs and their signed results to agree on the reader release",async()=>{
    const {check,jobs}=fixture("2027-01-01");
    jobs[0].readerVersion="public-sheet-v8";
    expect(await check()).toBe(false);
    jobs[0].result.readerVersion="public-sheet-v8";
    expect(await check()).toBe(false);
    jobs[1].readerVersion="public-sheet-v8";
    expect(await check()).toBe(false);
    jobs[1].result.readerVersion="public-sheet-v8";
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
