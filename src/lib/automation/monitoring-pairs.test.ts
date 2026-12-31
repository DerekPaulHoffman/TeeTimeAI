// @vitest-environment node
import { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { calendars } from "@/lib/simulators/browser-calendar";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { currentPair, currentSimulatorSources, monitoringHistory, monitoringPair } from "./monitoring-pairs";

type Observation = Parameters<typeof monitoringPair>[0];
const now = new Date("2026-12-29T15:00:00Z");
const day = 86_400_000;
const at = (offset: number) => new Date(+now + offset);
const runtime = "a".repeat(40);
const otherRuntime = "b".repeat(40);
const week = new Date("2026-12-28T00:00:00Z");
const lastWeek = new Date("2026-12-21T00:00:00Z");
const targetDate = "2026-12-30";
const offering = {
  id: "berlin-simulator", courseId: "venue", kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC",
  providerFamilyKey: "PUBLIC_BROWSER_SIMULATOR", providerMetadata: { calendar: "berlin" },
  bookingUrl: calendars.berlin.booking, evidenceUrl: calendars.berlin.booking, verifiedAt: at(-10 * day),
  supportedDurationsMinutes: [60], maxPartySize: 4, bookingWindowDaysAhead: 7, bookingReleaseTimeLocal: null,
  monitoringMode: "AUTOMATIC", lastFailureAt: at(-7 * day),
};
const source = { fingerprint: getSimulatorOfferingSourceFingerprint(offering), courseId: offering.courseId,
  lastFailureAt: offering.lastFailureAt };

function probe(offset: number) {
  return { courseId: offering.courseId, teeSearchId: "outdoor-search", offeringId: null, week,
    automationRun: { status: "COMPLETED", runtimeVersion: runtime }, automationRunId: "run-" + offset,
    runtimeVersion: runtime, observedAt: at(offset), message: null };
}

// Match the two writers. Outdoor result persistence can lag the provider,
// whereas a browser simulator snapshot is stamped with its read time.
function outdoor(offset: number, match = false) {
  const observed = at(offset - 1500).toISOString();
  return { ...probe(offset), mode: "OUTDOOR", outcome: match ? "MATCH_FOUND" : "NO_MATCH",
    message: match ? "Confirmed 1 qualifying tee times." : "No qualifying tee times in the requested window",
    rawSummary: { providerExecution: "RUNNABLE_PROVIDER_CHECK", providerObservedAt: observed,
      publicAvailability: { date: targetDate, confirmedAt: observed, times: match ? [{
        startsAt: "2026-12-30T16:30:00.000Z", availableSpots: 2, holes: 18, priceCents: null,
        bookingUrl: "https://example.org/public/tee-times",
      }] : [] } },
  } satisfies Observation;
}

function simulator(offset: number, match = false) {
  return { ...probe(offset), mode: "SIMULATOR", teeSearchId: "simulator-search", offeringId: offering.id,
    outcome: match ? "MATCH_FOUND" : "NO_MATCH",
    rawSummary: { mode: "SIMULATOR", sourceFingerprint: source.fingerprint, durationMinutes: 60,
      matchingSessions: match ? 1 : 0, targetDate, providerObservedAt: at(offset).toISOString(),
      evidenceUrl: offering.evidenceUrl },
  } satisfies Observation;
}

it("accepts two deployed reads including empty calendars and dates a pair from the provider's first read", () => {
  const a = outdoor(-600000), b = outdoor(0, true);
  expect(monitoringPair(a, b, now)).toEqual({ first: at(-601500), last: now, readAt: at(-1500) });
  const local = (p: typeof a) => ({ ...p, rawSummary: { ...p.rawSummary, providerExecution: "LOCAL_BROWSER_READER" } });
  expect(monitoringPair(local(a), local(outdoor(0)), now)).toEqual({ first: at(-601500), last: now, readAt: at(-1500) });
  expect(monitoringPair(simulator(-600000, true), simulator(0), now, source)).toEqual({ first: at(-600000), last: now });
});

it.each([outdoor, simulator])("rejects a different binding, bad run, nonrelease runtime, replay or failed check", make => {
  const a = make(-600000), b = make(-1000);
  for (const change of [
    { teeSearchId: "another-search" }, { courseId: "other" }, { offeringId: "other-offering" },
    { mode: a.mode === "OUTDOOR" ? "SIMULATOR" as const : "OUTDOOR" as const },
    { automationRunId: a.automationRunId }, { automationRunId: null }, { automationRun: null },
    { automationRun: { status: "FAILED", runtimeVersion: runtime } },
    { automationRun: { status: "COMPLETED", runtimeVersion: otherRuntime } },
    { runtimeVersion: otherRuntime, automationRun: { status: "COMPLETED", runtimeVersion: otherRuntime } },
    { observedAt: a.observedAt }, { rawSummary: a.rawSummary }, { rawSummary: null }, { outcome: "FETCH_FAILED" },
  ]) expect(monitoringPair(a, { ...b, ...change }, now, source), JSON.stringify(change)).toBeUndefined();
  const preview = { runtimeVersion: "preview", automationRun: { status: "COMPLETED", runtimeVersion: "preview" } };
  expect(monitoringPair({ ...a, ...preview }, { ...b, ...preview }, now, source)).toBeUndefined();
  expect(monitoringPair(b, a, now, source)).toBeUndefined();
  expect(monitoringPair(a, make(1), now, source)).toBeUndefined();
  expect(monitoringPair({ ...a, outcome: "NEEDS_ADAPTER" }, b, now, source)).toBeUndefined();
});

it("rejects switched outdoor providers, different dates, gated pages and unsubstantiated availability", () => {
  const a = outdoor(-600000), b = outdoor(-1000, true);
  const sheet = b.rawSummary.publicAvailability;
  for (const change of [
    { providerExecution: "LOCAL_BROWSER_READER" }, { providerExecution: "SKIPPED" },
    { reservationsPaused: true }, { bookingWindow: { opensAt: at(day).toISOString() } }, { unsafeBookingUrlCount: 1 },
    { publicAvailability: { ...sheet, date: "2026-12-31" } }, { publicAvailability: { ...sheet, times: [] } },
    { publicAvailability: { ...sheet, confirmedAt: a.rawSummary.providerObservedAt } },
    { providerObservedAt: now.toISOString(), publicAvailability: { ...sheet, confirmedAt: now.toISOString() } },
  ]) expect(monitoringPair(a, { ...b, rawSummary: { ...b.rawSummary, ...change } }, now)).toBeUndefined();
  for (const message of ["Booking for this course opens at noon", "Public calendar checked. Online reservations are paused."])
    expect(monitoringPair({ ...a, message }, b, now)).toBeUndefined();
});

it("binds simulator reads to the active venue, source, date, result, and latest failure", () => {
  const a = simulator(-600000), b = simulator(-1000, true);
  expect(monitoringPair(a, b, now)).toBeUndefined();
  expect(monitoringPair({ ...a, offeringId: null }, { ...b, offeringId: null }, now, source)).toBeUndefined();
  for (const change of [{ fingerprint: "c".repeat(64) }, { courseId: "other" },
    { lastFailureAt: a.observedAt }, { lastFailureAt: at(-50000) }])
    expect(monitoringPair(a, b, now, { ...source, ...change })).toBeUndefined();
  for (const change of [
    { sourceFingerprint: "c".repeat(64) }, { mode: "OUTDOOR" }, { targetDate: "2026-12-31" },
    { targetDate: "invalid" }, { providerObservedAt: at(-1001).toISOString() }, { matchingSessions: 0 },
    { matchingSessions: -1 }, { matchingSessions: 0.5 }, { bookingNotOpen: true }, { failureStage: "CALENDAR" },
    { reservationsPaused: true },
  ]) expect(monitoringPair(a, { ...b, rawSummary: { ...b.rawSummary, ...change } }, now, source)).toBeUndefined();
  expect(monitoringPair(a, { ...b, outcome: "NO_MATCH" }, now, source)).toBeUndefined();
});

it("includes the exact period boundaries and excludes stale provider timestamps, future and unordered pairs", () => {
  for (const days of [1, 7, 30]) {
    const first = at(-days * day);
    expect(currentPair({ first, last: now }, now, days)).toBe(true);
    expect(currentPair({ first: new Date(+first - 1), last: now }, now, days)).toBe(false);
  }
  expect(currentPair(monitoringPair(outdoor(-30 * day), outdoor(0), now), now)).toBe(false);
  expect(currentPair(undefined, now)).toBe(false);
  expect(currentPair({ first: now, last: now }, now)).toBe(false);
  expect(currentPair({ first: at(-1), last: at(1) }, now)).toBe(false);
  expect(currentPair({ first: now, last: at(-1) }, now)).toBe(false);
});

function historyDb(rows: Observation[]) {
  const query = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = Prisma.sql(strings, ...values);
    expect(sql.text).toContain('PARTITION BY p."courseId",s.mode');
    expect(sql.text).toContain('ORDER BY p."observedAt" DESC,p.id DESC');
    expect(sql.text).toContain("k.n<=2");
    expect(sql.text).toContain("k.n=3 AND k.mode='OUTDOOR' AND k.different_searches");
    expect(sql.text.replace(/\s+/g," ")).toContain('lag(p."teeSearchId",2) OVER recent IS DISTINCT FROM lag(p."teeSearchId") OVER recent');
    expect(sql.text).toContain("jsonb_array_elements");
    expect(sql.text).toContain("jsonb_agg(jsonb_build_object('startsAt',slot->'startsAt'))");
    expect(sql.text).not.toMatch(/WHERE[^)]*p\.outcome\s+(?:IN|=)/i);
    return rows.map(({ automationRun, ...row }) => ({ ...row,
      runStatus: automationRun?.status ?? null, runVersion: automationRun?.runtimeVersion ?? null }));
  });
  return { $queryRaw: query } as unknown as Parameters<typeof monitoringHistory>[0];
}

it("separates modes and weekly outdoor totals, and never resurrects a prior success after a newer failure", async () => {
  const rows = [
    { ...outdoor(-1000), outcome: "FETCH_FAILED" }, simulator(-2000, true),
    { ...outdoor(-3000), courseId: "second" }, { ...outdoor(-4000), courseId: "single" },
    outdoor(-600000), simulator(-602000), { ...outdoor(-603000), courseId: "second" },
    { ...outdoor(-7 * day), week: lastWeek }, { ...outdoor(-7 * day - 600000), week: lastWeek },
  ];
  const data = await monitoringHistory(historyDb(rows), now, new Map([[offering.id, source]]));
  expect([...data.outdoor.keys()]).toEqual(["second"]);
  expect(data.indoor.get(offering.courseId)).toEqual({ first: at(-602000), last: at(-2000) });
  expect(data.trend).toEqual([{ week, checked: 3, passed: 1 }, { week: lastWeek, checked: 1, passed: 1 }]);
  expect((await monitoringHistory(historyDb(rows), now, new Map())).indoor.size).toBe(0);
});

it("uses consecutive reads across a week boundary for current coverage without inflating either weekly rate", async () => {
  const midnight = Date.parse("2026-12-28T05:00:00Z") - +now;
  const rows = [outdoor(midnight + 300000), { ...outdoor(midnight - 300000), week: lastWeek }];
  const data = await monitoringHistory(historyDb(rows), now, new Map());
  expect(data.outdoor.size).toBe(1);
  expect(data.trend).toEqual([{ week, checked: 1, passed: 0 }, { week: lastWeek, checked: 1, passed: 0 }]);
  const fleet = await monitoringHistory(historyDb(rows.map(p => ({ ...p, week: null }))), now);
  expect(fleet.outdoor).toEqual(data.outdoor);
  expect(fleet.trend).toEqual([]);
});

it("matches the newest date across another successful search and counts a course only once", async () => {
  const [last,other,first]=[outdoor(0,true),outdoor(-30000),outdoor(-240000,true)];
  other.teeSearchId="another-date";
  other.rawSummary.publicAvailability.date="2026-12-31";
  const rows=[last,other,first];
  const report=await monitoringHistory(historyDb(rows),now,new Map());
  expect(report.outdoor.get(last.courseId)).toEqual(monitoringPair(first,last,now));
  expect(report.trend).toEqual([{week,checked:1,passed:1}]);
  const split=await monitoringHistory(historyDb([last,other,{...first,week:lastWeek}]),now,new Map());
  expect(split.outdoor.size).toBe(1);
  expect(split.trend.map(w=>w.passed)).toEqual([0,0]);
});

it("keeps a third search failure in front of last week's successful read",async()=>{
  const rows=[outdoor(0),{...outdoor(-30000),teeSearchId:"other"},
    {...outdoor(-240000),teeSearchId:"third",outcome:"FETCH_FAILED"},
    {...outdoor(-7*day),week:lastWeek}];
  const report=await monitoringHistory(historyDb(rows),now,new Map());
  expect(report.outdoor.size).toBe(0);
  expect(report.trend.map(w=>w.passed)).toEqual([0,0]);
});

it("never looks past a failure, replay, provider change or different search to grant coverage",async()=>{
  const last=outdoor(0,true),first=outdoor(-240000);
  const middle={...outdoor(-30000),teeSearchId:"other"};
  for(const replacement of [
    {outcome:"FETCH_FAILED"},{rawSummary:{}},{rawSummary:first.rawSummary},
    {rawSummary:{...middle.rawSummary,providerExecution:"LOCAL_BROWSER_READER"}},
    {automationRunId:last.automationRunId},{automationRunId:first.automationRunId},
    {runtimeVersion:otherRuntime,automationRun:{status:"COMPLETED",runtimeVersion:otherRuntime}},
  ]){
    const report=await monitoringHistory(historyDb([last,{...middle,...replacement},first]),now,new Map());
    expect(report.outdoor.size).toBe(0);
    expect(report.trend).toEqual([{week,checked:1,passed:0}]);
  }
  for(const rows of [[last,middle,{...first,teeSearchId:"third"}],
      [last,{...middle,teeSearchId:last.teeSearchId,outcome:"FETCH_FAILED"},first],
      [{...last,outcome:"FETCH_FAILED"},middle,first]]){
    expect((await monitoringHistory(historyDb(rows),now)).outdoor.size).toBe(0);
  }
});

it("derives simulator fingerprints from the current public offering and looks them up by offering ID", async () => {
  const findMany = vi.fn().mockResolvedValue([offering]);
  const db = { courseOffering: { findMany } } as unknown as Parameters<typeof currentSimulatorSources>[0];
  const sources = await currentSimulatorSources(db);
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC",
      automationEligibility: "ALLOWED", monitoringMode: { not: "CONTACT_ONLY" },
      monitoringState: { in: ["HEALTHY", "VERIFYING"] },
    }),
  }));
  expect(sources.get(offering.id)).toEqual(source);
  expect(sources.has(offering.courseId)).toBe(false);
});
