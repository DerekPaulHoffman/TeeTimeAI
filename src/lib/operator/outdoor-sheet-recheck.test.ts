import { expect, it, vi } from "vitest";
import { createLocalReaderCourseVerificationKey } from "@/lib/local-reader/course-verification-key";
import { publicSheets } from "@/lib/local-reader/course-key";
import { currentReaderRechecks } from "./outdoor-sheet-recheck";

function fixture() {
  const date = (minute: number) => new Date(Date.UTC(2026,11,28,20,minute));
  const {name, url} = publicSheets.meadows, targetDate = "2026-12-29";
  const check = {createdAt: date(1), completedAt: date(2) as Date | null, courseKey: "meadows",
    verificationKey: createLocalReaderCourseVerificationKey("course", targetDate, 2), bookingUrl: url, targetDate};
  const jobs = [3,7].map(n => ({
    id: String(n), courseId: "course", teeSearchId: "search", deviceId: "reader", courseKey: "meadows",
    targetDate, bookingUrl: url, players: 2, claimedAt: date(n), completedAt: date(n+1), jobExpiresAt: date(n+2),
    result: {status: "NO_AVAILABILITY", evidenceAnchor:"SERVER_CLAIM", courseKey:"meadows",
      jobId: String(n), readerVersion: "public-sheet-v6", observedAt: date(n).toISOString(),
      pageUrl: url, pageTitle: name as string, slots: []},
  }));
  const probes = jobs.map(j => ({
    courseId: j.courseId, teeSearchId: j.teeSearchId, outcome: "NO_MATCH", automationRunId: "run"+j.id,
    observedAt: j.jobExpiresAt, runtimeVersion: "release", automationRun: {status: "COMPLETED", runtimeVersion: "release"},
    message: null, rawSummary: {providerExecution: "LOCAL_BROWSER_READER", providerObservedAt: j.result.observedAt,
      publicAvailability: {date: targetDate, confirmedAt: j.result.observedAt, times: []}},
  })).reverse();
  const course = {id: "course", name, detectedBookingUrl: url, supportIncident: {resolvedAt: date(0)},
    localReaderJobs: [check], probes};
  const db = {course: {findMany: vi.fn(async () => [course])}, localReaderJob: {findMany: vi.fn(async () => jobs)},
    courseSupportVerificationRequest: {findMany: vi.fn(async () => [])}};
  const pending = (sheets=["course"]) =>
    currentReaderRechecks(db as unknown as Parameters<typeof currentReaderRechecks>[0], ["course"], sheets, date(12));
  return {check, course, db, date, jobs, pending, probes};
}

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
