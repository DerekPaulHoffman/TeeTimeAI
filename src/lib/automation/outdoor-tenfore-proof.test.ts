import type { LocalReaderJob } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { confirmsReopenedCalendar, tenForeOutdoorPair, validTenForeReading } from "./outdoor-tenfore-proof";
import { outdoorVerificationWhere } from "./outdoor-verification-owner";

const root = "https://fox.tenfore.golf/raceway";
const targetDate = "2026-01-02", bookingUrl = root + "?date=" + targetDate;
const sha = "a".repeat(40);
const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, second));

function fixture() {
  const jobs = [20, 10].map(n => ({
    id: String(n), courseId: "course", teeSearchId: "search", purpose: "ALERT_CHECK", scheduleVersion: n,
    courseKey: "tenfore:raceway", players: 2, targetDate, bookingUrl, sourceContext: null,
    status: "COMPLETED", deviceId: "reader", leaseToken: null, leaseExpiresAt: null,
    verificationKey: null, resumeFromScheduleVersion: null, resumeScheduleVersion: null, updatedAt: at(n+2),
    createdAt: at(n), claimedAt: at(n+1), completedAt: at(n+2), resultExpiresAt: at(n+2), jobExpiresAt: at(n+60),
    requiredCapabilityKey: "TENFORE_RENDERED", requiredParserVersion: 2, readerVersion: "tenfore-rendered-v5",
    result: {
      jobId: String(n), courseKey: "tenfore:raceway", status: "AVAILABLE", evidenceAnchor: "SERVER_CLAIM",
      observedAt: at(n+1).toISOString(), readerVersion: "tenfore-rendered-v5", pageUrl: bookingUrl,
      pageTitle: "Raceway Golf Club", slots: [{ startsAtLocal: targetDate+"T09:00:00", timeLabel: "9:00 AM",
        minimumPlayers: 1, availableSpots: 3, holes: [18], priceCents: null, cartIncluded: false }],
    },
  }));
  const probes = jobs.map(job => ({
    courseId: "course", offeringId: null as string | null, teeSearchId: "search", outcome: "MATCH_FOUND",
    message: null, runtimeVersion: sha, observedAt: at(Number(job.id)+3), automationRunId: "run"+job.id,
    automationRun: { status: "COMPLETED", runtimeVersion: sha },
    rawSummary: { providerExecution: "LOCAL_BROWSER_READER", providerObservedAt: job.result.observedAt,
      publicAvailability: { date: targetDate, confirmedAt: job.result.observedAt,
        times: [{ startsAt: targetDate+"T14:00:00.000Z", bookingUrl, holes: 18, priceCents: null, availableSpots: 3 }] } },
  }));
  const db = {
    teeSearch: { findFirst: vi.fn().mockResolvedValue({ createdAt: at(1), date: new Date(targetDate), players: 2,
      preferences: [{ course: { timeZone: "America/New_York" } }] }) },
    courseProbe: { findMany: vi.fn().mockResolvedValue(probes) },
    localReaderJob: { findMany: vi.fn().mockResolvedValue(jobs) },
  };
  return { db, jobs, probes, pair: () => tenForeOutdoorPair(db as unknown as Parameters<typeof tenForeOutdoorPair>[0],
    "course", "outdoor-course", root, "search", sha, at(0)) };
}

describe("TenFore outdoor proof", () => {
  it("requires a separate completed opening before the current signed check can recover monitoring",async()=>{
    const {probes,jobs,db}=fixture();
    const read={courseProbe:{findFirst:vi.fn().mockResolvedValue(probes[1])},localReaderJob:db.localReaderJob};
    const input={courseId:"course",searchId:"search",run:"run20",sha,day:targetDate,jobId:"20",url:root,
      createdAt:at(1),at:at(21),outcome:"MATCH_FOUND"};
    const run=(last:Date|null,changes:Partial<typeof input>={})=>confirmsReopenedCalendar(
      read as unknown as Parameters<typeof confirmsReopenedCalendar>[0],last,{...input,...changes});
    expect(await run(null)).toBe(false);
    expect(await run(at(11))).toBe(true);
    for(const changes of [{run:"run10"},{jobId:"10"},{day:"2026-01-03"},{searchId:"another"},
        {sha:"b".repeat(40)},{outcome:"NO_MATCH"}])expect(await run(at(11),changes)).toBe(false);
    probes[1].automationRun.status="RUNNING";
    expect(await run(at(11))).toBe(false);
    probes[1].automationRun.status="COMPLETED";
    jobs[0].result.status="ACCESS_CHALLENGE";
    expect(await run(at(11))).toBe(false);
  });
  it("accepts a detached verification and two consumed alert jobs bound to the new test", async () => {
    const { jobs, db, pair } = fixture();
    const detached = { ...jobs[0], purpose: "COURSE_VERIFICATION", scheduleVersion: null, teeSearchId: null };
    expect(validTenForeReading(detached as LocalReaderJob, root, 2)).toBe(true);
    expect(await pair()).toBe(true);
    expect(db.teeSearch.findFirst.mock.calls[0][0].where).toMatchObject({
      ...outdoorVerificationWhere, id: "search", createdAt: { gte: at(0) }, emailDeliveries: { none: {} },
      preferences: { some: { courseId: "course", offeringId: "outdoor-course", offering: { kind: "OUTDOOR", bookingUrl: root } } },
    });
    expect(db.localReaderJob.findMany.mock.calls[0][0].where).toEqual({
      courseId: "course", createdAt: { gte: at(1) }, purpose: { in: ["COURSE_VERIFICATION", "ALERT_CHECK"] },
    });
    expect(db.courseProbe.findMany.mock.calls[0][0].where).toEqual({
      courseId: "course", observedAt: { gte: at(1) }, teeSearch: { mode: "OUTDOOR" },
    });
  });

  it.each([
    { claimedAt: at(19) }, { deviceId: null }, { courseKey: "tenfore:other" }, { requiredParserVersion: 1 },
    { jobExpiresAt: at(22) }, { sourceContext: {} }, { status: "LEASED" }, { players: 3 },
  ])("rejects invalid job metadata %j", async change => {
    const { jobs, pair } = fixture();
    Object.assign(jobs[0], change);
    expect(await pair()).toBe(false);
  });

  it.each([
    { status: "BOOKING_PAUSED", slots: [] }, { status: "NO_AVAILABILITY", slots: [] }, { slots: [] },
    { jobId: "other" }, { courseKey: "tenfore:other" }, { evidenceAnchor: undefined },
    { readerVersion: "tenfore-rendered-v4" }, { pageUrl: root }, { pageUrl: root+"/activities/simulator-bays" },
  ])("rejects a later pause or mismatched result %j", async change => {
    const { jobs, pair } = fixture();
    Object.assign(jobs[0].result, change);
    expect(await pair()).toBe(false);
  });

  it.each([{ minimumPlayers: 3 }, { availableSpots: 1 }, { startsAtLocal: targetDate+"T24:90:00" },
    { startsAtLocal: "2026-01-03T09:00:00" }])("rejects invalid openings %j", change => {
    const { jobs } = fixture();
    Object.assign(jobs[0].result.slots[0], change);
    expect(validTenForeReading(jobs[0] as LocalReaderJob, root, 2)).toBe(false);
  });

  it("rejects a recycled run, unrelated search, simulator or altered slot", async () => {
    for (const change of [
      { automationRunId: "run10" }, { teeSearchId: "old" }, { offeringId: "bays" },
      { outcome: "NO_MATCH" }, { runtimeVersion: "b".repeat(40) }, { observedAt: at(15) },
    ]) {
      const { probes, pair } = fixture();
      Object.assign(probes[0], change);
      expect(await pair()).toBe(false);
    }
    const { probes, pair } = fixture();
    probes[0].rawSummary.publicAvailability.times[0].startsAt = targetDate+"T15:00:00.000Z";
    expect(await pair()).toBe(false);
  });
});
