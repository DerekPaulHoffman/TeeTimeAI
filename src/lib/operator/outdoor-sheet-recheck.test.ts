import { expect, it, vi } from "vitest";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { publicSheets } from "@/lib/local-reader/course-key";
import { currentReaderRechecks } from "./outdoor-sheet-recheck";
import { sheetRechecks } from "@/lib/automation/outdoor-sheet-recheck";
import { dueOpeningChecks } from "@/lib/automation/outdoor-opening-check";
import { countRecoveries } from "@/lib/automation/responder-progress";

function fixture() {
  const date = (minute: number) => new Date(Date.UTC(2026,11,28,20,minute));
  const {name, url} = publicSheets.meadows, targetDate = "2026-12-29";
  const check = {id:"preflight", status:"COMPLETED", result:{status:"NO_AVAILABILITY"},
    createdAt: date(1), completedAt: date(2) as Date | null, courseKey: "meadows",
    verificationKey: createLocalReaderCourseVerificationKey("course", targetDate, 2), bookingUrl: url, targetDate};
  const jobs = [3,7].map(n => ({
    id: String(n), courseId: "course", teeSearchId: "search", deviceId: "reader", courseKey: "meadows",
    targetDate, bookingUrl: url, players: 2, claimedAt: date(n), completedAt: date(n+1), jobExpiresAt: date(n+2),
    result: {status: "NO_AVAILABILITY", evidenceAnchor:"SERVER_CLAIM", courseKey:"meadows",
      jobId: String(n), readerVersion: "public-sheet-v6", observedAt: date(n).toISOString(),
      pageUrl: url as string, pageTitle: name as string, slots: []},
  }));
  const probes = jobs.map(j => ({
    courseId: j.courseId, teeSearchId: j.teeSearchId, outcome: "NO_MATCH", automationRunId: "run"+j.id,
    observedAt: j.jobExpiresAt, runtimeVersion: "release", automationRun: {status: "COMPLETED", runtimeVersion: "release"},
    message: null, rawSummary: {providerExecution: "LOCAL_BROWSER_READER", providerObservedAt: j.result.observedAt,
      publicAvailability: {date: targetDate, confirmedAt: j.result.observedAt, times: []}},
  })).reverse();
  const course = {id: "course", name, detectedBookingUrl: url, supportIncident: {resolvedAt: date(0)},
    localReaderJobs: [check], probes};
  const row = {id:course.id, name, url, cycle:1, incidentStatus:"RESOLVED", family:"PUBLIC_SHEET"};
  const db = {$queryRaw:vi.fn(async()=>[row]), course: {findMany: vi.fn(async () => [course])}, localReaderJob: {findMany: vi.fn(async () => jobs)},
    automationRun: {findMany: vi.fn(async () => [])},
    courseSupportVerificationRequest: {findMany: vi.fn(async () => [])}};
  const pending = (sheets=["course"]) =>
    currentReaderRechecks(db as unknown as Parameters<typeof currentReaderRechecks>[0], ["course"], sheets, date(12));
  const retry = () => dueOpeningChecks(db as unknown as Parameters<typeof dueOpeningChecks>[0], [course.id]);
  const proof = () => sheetRechecks(db as unknown as Parameters<typeof sheetRechecks>[0], [course.id], date(12));
  return {check, course, db, date, jobs, pending, probes, retry, proof, row};
}

function addOpenings({jobs,probes}:ReturnType<typeof fixture>) {
  for(const job of jobs) {
    job.result.status="AVAILABLE";
    Object.assign(job.result, {slots:[{startsAtLocal:job.targetDate+"T08:00:00",timeLabel:"8:00 AM",
      holes:[18],minimumPlayers:1,availableSpots:2,priceCents:null,cartIncluded:false}]});
  }
  for(const probe of probes) {
    probe.outcome="MATCH_FOUND";
    Object.assign(probe.rawSummary.publicAvailability,{times:[{startsAt:"2026-12-29T14:00:00.000Z"}]});
  }
}

it("reopens scheduled checks after a later block and retires them only on two fresh matching reads",async()=>{
  const f=fixture();
  addOpenings(f);
  expect(await f.retry()).toEqual([]);
  expect(f.db.automationRun.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: {id:{in:["outdoor-opening-search-course","outdoor-openings-confirmed-search-course"]}},
  }));
  f.check.createdAt=f.date(10);
  f.check.completedAt=f.date(11);
  f.check.result.status="ACCESS_CHALLENGE";
  expect(await f.retry()).toEqual([f.row]);
  const evidence=await f.proof();
  const totals=countRecoveries([{kind:"outdoor", proof:+f.date(9), healthy:!evidence.failures.has("course"),
    pendingValidation:evidence.pending.has("course")}],+f.date(12));
  expect(totals).toMatchObject({outdoor:0,regressions:1,today:0,week:0});
  f.check.createdAt=f.date(1);
  f.check.completedAt=f.date(2);
  expect(await f.pending()).toEqual(new Set());
  expect((await f.proof()).failures.size).toBe(0);
  expect(await f.retry()).toEqual([]);
});

it("keeps checking for openings after two valid empty calendars without flagging an outage",async()=>{
  const f=fixture();
  expect(await f.retry()).toEqual([f.row]);
  expect(await f.pending()).toEqual(new Set());
  expect((await f.proof()).openingSearches.size).toBe(0);
  addOpenings(f);
  expect((await f.proof()).openingSearches.get("course")).toBe("search");
  f.row.incidentStatus="NEEDS_HUMAN";
  expect(await f.retry()).toEqual([f.row]);
});

it("counts a failed check that finished after restoration even if it began before it",async()=>{
  const f=fixture();
  f.check.createdAt=f.date(-1);
  f.check.completedAt=f.date(11);
  f.check.result.status="READER_ERROR";
  expect((await f.proof()).failures).toEqual(new Set(["course"]));
  f.check.completedAt=f.date(0);
  expect(await f.pending()).toEqual(new Set());
});

it("does not label a reset job with retained error JSON as a new failure",async()=>{
  const f=fixture();
  f.check.result.status="ACCESS_CHALLENGE";
  f.check.status="PENDING";
  expect(await f.proof()).toMatchObject({pending:new Set(["course"]),failures:new Set()});
});

it("looks past a newer check with another key to the failed standalone check for this course",async()=>{
  const f=fixture();
  f.check.createdAt=f.date(10);
  f.check.completedAt=f.date(11);
  f.check.result.status="ACCESS_CHALLENGE";
  f.course.localReaderJobs=[{...f.check,id:"unrelated",verificationKey:"other",createdAt:f.date(12)}];
  f.db.localReaderJob.findMany.mockResolvedValueOnce([f.check] as unknown as typeof f.jobs);
  expect((await f.proof()).failures).toEqual(new Set(["course"]));
  expect(f.db.localReaderJob.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where:expect.objectContaining({courseId:"course",courseKey:"meadows",bookingUrl:publicSheets.meadows.url}),
    cursor:{id:"unrelated"},skip:1,take:8,
  }));
});

it.each(["one job","stale day","wrong party","old provider","overlap","empty job"])(
  "rejects a claimed pair of openings for %s",async reason=>{
    const f=fixture();
    addOpenings(f);
    const [a,b]=f.jobs;
    if(reason==="one job")f.jobs.pop();
    if(reason==="stale day")Object.assign(b.result.slots[0],{startsAtLocal:"2026-12-30T08:00:00"});
    if(reason==="wrong party")Object.assign(b.result.slots[0],{availableSpots:1});
    if(reason==="old provider")b.result.readerVersion="public-sheet-v2";
    if(reason==="overlap")a.completedAt=f.date(8);
    if(reason==="empty job")Object.assign(b.result,{status:"NO_AVAILABILITY",slots:[]});
    expect(await f.retry()).toEqual([f.row]);
    expect(await f.pending()).toEqual(new Set(["course"]));
  });

it("does not load public sheets for unrelated restorations", async () => {
  const f=fixture();
  expect(await f.pending(["another"])).toEqual(new Set());
  expect(f.db.course.findMany).not.toHaveBeenCalled();
  expect(f.db.localReaderJob.findMany).not.toHaveBeenCalled();
});

it("does not count yesterday's pair after today's failed or reset standalone job", async () => {
  const f=fixture();
  f.check.createdAt=f.date(10);
  f.check.completedAt=f.date(11);
  expect(await f.pending()).toEqual(new Set(["course"]));
  f.check.completedAt=null;
  expect(await f.pending()).toEqual(new Set(["course"]));
  expect(f.db.localReaderJob.findMany).not.toHaveBeenCalled();
  expect(f.db.course.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({providerFamilyKey:"PUBLIC_SHEET",monitoringMode:"LOCAL_READER_ONLY"}),
    select: expect.objectContaining({localReaderJobs:expect.objectContaining({take:1,
      where: expect.objectContaining({purpose:"COURSE_VERIFICATION",teeSearchId:null})}),
      probes:expect.objectContaining({take:2})}),
  }));
});

it("clears after two independently observed and signed checks of the current public calendar",async()=>{
  const f=fixture();
  expect(await f.pending()).toEqual(new Set());
  expect(f.db.localReaderJob.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({purpose:"ALERT_CHECK", status:"COMPLETED"}), take:4,
  }));
});

it.each(["missing check","one job","same claim","same run","wrong URL","wrong day","wrong course","wrong search",
  "no signature","old observation","access block","lost job binding","invalid timestamp","overlap","different runtime"])(
  "keeps the warning for %s",async scenario=>{
    const f=fixture(), [a,b]=f.jobs, [second,first]=f.probes;
    switch(scenario) {
      case "missing check": f.probes.pop(); break;
      case "one job": f.jobs.pop(); break;
      case "same claim": b.claimedAt=a.claimedAt; break;
      case "same run": second.automationRunId=first.automationRunId; break;
      case "wrong URL": b.result.pageUrl=publicSheets.trailhead.url; break;
      case "wrong day": b.targetDate="2026-12-30"; break;
      case "wrong course": b.result.pageTitle="Village Green"; break;
      case "wrong search": b.teeSearchId="another"; break;
      case "no signature": b.deviceId=""; break;
      case "old observation": f.check.completedAt=f.date(4); break;
      case "access block": b.result.status="ACCESS_CHALLENGE"; break;
      case "lost job binding": b.result.jobId=a.id; break;
      case "invalid timestamp": b.result.observedAt=a.result.observedAt; break;
      case "overlap": a.completedAt=f.date(8); break;
      case "different runtime": second.runtimeVersion="new"; break;
    }
    expect(await f.pending()).toEqual(new Set(["course"]));
  });
