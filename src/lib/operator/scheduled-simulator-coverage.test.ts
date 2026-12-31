import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { maxSampleGap, progressVersion, type Progress } from "@/lib/automation/responder-progress";
import {
  restoredRevalidation, revalidationMaxAgeMs, revalidationOutcomes, revalidationVersion,
} from "@/lib/automation/simulator-revalidation-observation";
import { browserFamily, calendarMaxAge, calendars, venueClock } from "@/lib/simulators/browser-calendar";
import { getSimulatorOfferingSourceFingerprint as fingerprint } from "@/lib/simulators/source-fingerprint";
import { loadScheduledSimulatorCoverage, loadScheduledSimulatorPairs } from "./scheduled-simulator-coverage";
import { loadProgressReports } from "./progress-reports";
import { calendarReaderTransition } from "@/lib/simulators/calendar-reader-transition";

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  automationRun: { findMany: vi.fn() }, courseOffering: { findMany: vi.fn() },
  courseAccessRecipe: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const now = new Date("2026-12-20T16:00:00Z"), minute = 60_000, checked = +now - minute;
const runtime = "a".repeat(40), hash = "d".repeat(64), date = "2026-12-24";
const [direct, local, berlin] = [1, 2, 3].map(n => "c" + String(n).repeat(24));
type Read = NonNullable<Progress["venueCoverage"]>["calendarReads"][number];
function report(simulators: string[], calendarReads: Read[] = [], at = checked) {
  return {
    startedAt: new Date(at), completedAt: new Date(at + 1000),
    audit: {
      cohort: "f".repeat(64), checked: at, since: null, samples: 0, evidenceVersion: 6,
      dispatch: at, chrome: at, calendars: at, worktrees: 1, freeGB: 30, removed: 0,
      interruptions: ["Responder dispatch overdue"], outdoor: 0, simulators: simulators.length,
      today: 0, week: 0, reviewedOutdoor: 0, reviewedSimulators: 0, regressions: 0,
      venueCoverage: { outdoor: [], simulators, calendarReads },
    },
  };
}
function offering(id: string) {
  const bookingUrl = id === berlin ? calendars.berlin.booking : "https://example.org/rentals";
  return {
    id, courseId: "course-" + id, kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC",
    providerFamilyKey: id === berlin ? browserFamily : "ACUITY",
    providerMetadata: id === berlin ? { calendar: "berlin" } : null,
    verifiedAt: new Date(+now - 86400000), bookingUrl, evidenceUrl: bookingUrl,
    activeAccessRecipeId: id === local ? "recipe" : null, maxPartySize: null, supportedDurationsMinutes: [60],
    bookingWindowDaysAhead: null, bookingReleaseTimeLocal: null, monitoringMode: "AUTOMATIC",
    automationEligibility: "ALLOWED", monitoringState: "HEALTHY", monitoringRevision: 4,
    lastFailureAt: null, course: { timeZone: venueClock, updatedAt: new Date(+now - 86400000) },
    simulatorSupportIncident: { status: "RESOLVED" }, publicCalendar: null,
  };
}
function run(id: string, at = +now - 30 * minute) {
  const row = offering(id);
  const binding = {
    offeringId: id, revision: row.monitoringRevision, sourceFingerprint: fingerprint(row),
    courseUpdatedAt: row.course.updatedAt.toISOString(), recipeId: row.activeAccessRecipeId,
    recipeHash: row.activeAccessRecipeId ? hash : null, runtime, reservationId: randomUUID(), date,
  };
  const audit = {
    ...binding, kind: "SIMULATOR_REVALIDATION_V1", scheduled: true, outcome: "VERIFIED",
    transport: row.activeAccessRecipeId ? "LOCAL_RECIPE" : "DIRECT_PUBLIC",
    deadlineAt: new Date(at + 240000).toISOString(), nextCheckAt: new Date(at + 3600000).toISOString(),
    adjacentDays: false, failureCount: 0, checkedAt: new Date(at).toISOString(),
    observations: [2000, 1000].map(offset => ({
      ...binding, kind: "SIMULATOR_REVALIDATION_OBSERVATION_V1", observationId: randomUUID(),
      observedAt: new Date(at - offset).toISOString(), status: "VERIFIED", starts: 0,
    })),
  };
  return { id: binding.reservationId, runtimeVersion: runtime, status: "COMPLETED", startedAt: new Date(at - minute),
    completedAt: new Date(at), outcome: revalidationOutcomes.VERIFIED, audit };
}
const recipe = { id: "recipe", hash, courseId: offering(local).courseId, offeringId: local };
function pending(id:string) {
  const entry=offering(id),latest=report([]);
  return {...latest,audit:{...latest.audit,pendingSimulatorChecks:[{
    offeringId:id,source:fingerprint(entry),revision:entry.monitoringRevision,calendar:id===berlin,
  }]}};
}
function seed(reports: unknown[], rows: unknown[] = [], history: unknown[] = [], recipes: unknown[] = []) {
  db.automationRun.findMany.mockImplementation(async ({ where }) => where.promptVersion === progressVersion ? reports : history);
  db.courseOffering.findMany.mockResolvedValue(rows);
  db.courseAccessRecipe.findMany.mockResolvedValue(recipes);
}
beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async(callback)=>callback(db));
});

it("distinguishes an empty current report, overdue evidence and an unavailable report in one read",async()=>{
  for (const [snapshot,status] of [
    [report([],[],+now-maxSampleGap),"current"],
    [report([direct],[],+now-maxSampleGap-1),"overdue"],
    [null,"unavailable"],
  ] as const) {
    seed([snapshot],[offering(direct)],[run(direct)]);
    db.automationRun.findMany.mockClear();
    expect(await loadScheduledSimulatorCoverage(now)).toEqual({status,pairs:new Map()});
    expect(db.automationRun.findMany).toHaveBeenCalledTimes(1);
    expect(db.courseOffering.findMany).not.toHaveBeenCalled();
  }
});
it("uses one shared read for coverage and never substitutes a later sample on failure",async()=>{
  const row=offering(direct);
  seed([report([direct])],[row],[run(direct)]);
  const read=loadProgressReports(now);
  expect((await loadScheduledSimulatorPairs(now,read)).has(row.courseId)).toBe(true);
  expect((await read).latest?.simulators).toBe(1);
  expect(await loadScheduledSimulatorPairs(now,Promise.resolve(null))).toEqual(new Map());
  const queries=db.automationRun.findMany.mock.calls.filter(([q])=>q.where.promptVersion===progressVersion);
  expect(queries).toHaveLength(1);
});
it("shows a new rental pair between reports without reusing pre-report proof or stale nominations",async()=>{
  const nomination=pending(local),row=offering(local),pair=run(local,+now-5000);
  const [item]=nomination.audit.pendingSimulatorChecks;
  seed([nomination],[row],[pair],[recipe]);
  expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)).toEqual({
    first:new Date(+now-7000),last:new Date(+now-6000),
  });
  for(const history of [[],[run(local)],[run(local,checked+2000)],[{...pair,status:"FAILED"}]]) {
    seed([nomination],[row],history,[recipe]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
  }
  for(const changes of [[item,item],[{...item,revision:5}],[{...item,source:hash}],[{...item,calendar:true}]]) {
    seed([{...nomination,audit:{...nomination.audit,pendingSimulatorChecks:changes}}],[row],[pair],[recipe]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
  }
  const other=run(direct),confirmed=report([direct]);
  for(const bad of [[item,item],[{...item,source:"invalid"}],[{...item,offeringId:direct}]]) {
    seed([{...confirmed,audit:{...confirmed.audit,pendingSimulatorChecks:bad}}],[offering(direct)],[other]);
    expect((await loadScheduledSimulatorPairs(now)).has(offering(direct).courseId)).toBe(true);
  }
});

describe("scheduled simulator coverage", () => {
  it("batches only nominated offerings and reports provider observations rather than completion or report times", async () => {
    seed([report([direct, local])], [offering(direct), offering(local)], [run(direct), run(local)], [recipe]);
    const pairs = await loadScheduledSimulatorPairs(now);
    const pair = { first: new Date(+now - 30 * minute - 2000), last: new Date(+now - 30 * minute - 1000) };
    expect(pairs).toEqual(new Map([[offering(direct).courseId, pair], [offering(local).courseId, pair]]));
    expect(db.automationRun.findMany).toHaveBeenCalledTimes(2);
    expect(db.automationRun.findMany.mock.calls[0][0]).toMatchObject({
      where: { promptVersion: progressVersion, status: "COMPLETED" }, take: 2,
    });
    expect(db.automationRun.findMany.mock.calls[1][0]).toMatchObject({
      where: { promptVersion: revalidationVersion, OR: [direct, local].map(id => ({ audit: { path: ["offeringId"], equals: id } })) },
      orderBy: [{ completedAt: "desc" }, { id: "desc" }], take: expect.any(Number),
    });
    expect(db.courseOffering.findMany).toHaveBeenCalledTimes(1);
    expect(db.courseOffering.findMany.mock.calls[0][0].where).toMatchObject({
      id: { in: [direct, local] }, active: true, kind: "SIMULATOR", simulatorSupportIncident: { status: "RESOLVED" },
    });
    expect(db.courseAccessRecipe.findMany).toHaveBeenCalledTimes(1);
  });

  it("does not fall back to an older report or infer proof from a count", async () => {
    const valid = report([direct]);
    for (const latest of [
      report([direct], [], +now - maxSampleGap - 1), report([direct], [], +now + 1),
      report([direct, direct]), { ...valid, completedAt: null }, { ...valid, startedAt: now },
      { ...valid, audit: { ...valid.audit, evidenceVersion: 5 } },
      { ...valid, audit: { ...valid.audit, simulators: 8, venueCoverage: undefined } },
      { ...valid, audit: { ...report([]).audit, simulators: 8 } },
    ]) {
      seed([latest, valid], [offering(direct)], [run(direct)]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
    expect(db.courseOffering.findMany).not.toHaveBeenCalled();
  });

  it("fails closed on later failure, changed binding, duplicate reads and original expiry", async () => {
    const success = run(local), newer = run(local, checked - minute);
    const { audit } = success;
    for (const [row, history, recipes] of [
      [offering(local), [], [recipe]],
      [offering(local), [{ ...newer, status: "FAILED" }, success], [recipe]],
      [offering(local), [{ ...newer, audit: { offeringId: local } }, success], [recipe]],
      [offering(local), [{ ...newer, outcome: revalidationOutcomes.REGRESSION }, success], [recipe]],
      [offering(local), [run(local, +now - revalidationMaxAgeMs + 2000)], [recipe]],
      [offering(local), [{ ...success, audit: { ...audit, observations: audit.observations.slice(1) } }], [recipe]],
      [offering(local), [{ ...success, audit: { ...audit, observations: audit.observations.map(() => audit.observations[0]) } }], [recipe]],
      [offering(local), [success], [{ ...recipe, hash: "e".repeat(64) }]],
      [offering(local), [success], [{ ...recipe, offeringId: direct }]],
      ...[{ lastFailureAt: success.completedAt }, { monitoringRevision: 5 }, { activeAccessRecipeId: null },
        { bookingUrl: "https://example.org/changed" }, { course: { timeZone: venueClock, updatedAt: now } },
        { simulatorSupportIncident: { status: "AUTO_INVESTIGATING" } },
      ].map(change => [{ ...offering(local), ...change }, [success], [recipe]] as const),
    ] as const) {
      seed([report([local])], [row], [...history], [...recipes]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
  });

  it("keeps a valid restoration's one revision increment and never refreshes its TTL on contention", async () => {
    const success = run(direct), busy = run(direct, checked - minute), failedAt = new Date(+now - 40 * minute);
    const row = { ...offering(direct), monitoringRevision: 5, lastFailureAt: failedAt };
    const restored = { ...success, outcome: restoredRevalidation, audit: { ...success.audit,
      restore: { incidentId: "incident", incidentAt: failedAt.toISOString(), failedAt: failedAt.toISOString(), failedRun: "failed" },
      observations: success.audit.observations.map(o => ({ ...o, starts: 1 })) } };
    const blocked = { ...busy, outcome: revalidationOutcomes.UNCONFIRMED, audit: { ...busy.audit, revision: 5,
      outcome: "UNCONFIRMED", reason: "CAPACITY_BUSY", observations: busy.audit.observations.map(o =>
        ({ ...o, revision: 5, status: "UNCONFIRMED", reason: "CAPACITY_BUSY" })) } };
    seed([report([direct])], [row], [blocked, restored]);
    expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)?.last).toEqual(new Date(+success.completedAt - 1000));
    seed([report([direct])], [row], [blocked, success]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
  });
});

function calendar(observedAt: number) {
  const row = offering(berlin), source = fingerprint(row);
  const read = { offeringId: berlin, source, revision: row.monitoringRevision, observedAt, readerVersion: runtime, dates: [date] };
  return { read, row: { ...row, monitoringVerifiedAt: new Date(observedAt), publicCalendar: {
    offeringId: berlin, sourceFingerprint: source, observedAt: new Date(observedAt), readerVersion: runtime,
    failure: null, days: [{ date, starts: [] }],
  } } };
}

describe("rolling calendar coverage", () => {
  const live = calendar(checked - minute), earlier = calendar(checked - 11 * minute);
  const latest = report([berlin], [live.read]), prior = report([berlin], [earlier.read], checked - 10 * minute);

  it("recognizes a second completed lease that was in flight when the report retained its first observation",async()=>{
    const first=calendar(checked-184000),second=calendar(checked-4000);
    const waiting=pending(berlin);
    waiting.audit.venueCoverage.calendarReads.push(first.read);
    seed([waiting],[second.row]);
    expect((await loadScheduledSimulatorPairs(now)).get(second.row.courseId)).toEqual({
      first:first.row.publicCalendar.observedAt,last:second.row.publicCalendar.observedAt,
    });
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function),expect.objectContaining({isolationLevel:"RepeatableRead"}));
    for(const other of [first.row,calendar(checked-80001).row,
      {...second.row,monitoringRevision:5},
      {...second.row,publicCalendar:{...second.row.publicCalendar,readerVersion:"b".repeat(40)}},
      {...second.row,publicCalendar:{...second.row.publicCalendar,failure:"READ_FAILED"}},
      {...second.row,lastFailureAt:new Date(checked-60000)}]){
      seed([waiting],[other]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
    for(const calendarReads of [[],[first.read,first.read],[{...first.read,dates:["2026-12-25"]}]]){
      seed([{...waiting,audit:{...waiting.audit,venueCoverage:{...waiting.audit.venueCoverage,calendarReads}}}],[second.row]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
  });

  it("requires two post-failure reads from one reader even while the server version is ahead",async()=>{
    const lastFailure=checked-6*minute;
    const returned=calendar(checked-3*minute);
    const receipt={promptVersion:"simulator-calendar-first-return-v1",outcome:"calendar_first_return",status:"COMPLETED",
      auditSchemaVersion:1,runtimeVersion:"b".repeat(40),startedAt:new Date(returned.read.observedAt),
      completedAt:new Date(returned.read.observedAt+5000),audit:{...returned.read,lastFailure}};
    const row={...live.row,lastFailureAt:new Date(lastFailure)};
    const expected={first:receipt.startedAt,last:live.row.publicCalendar.observedAt};
    seed([prior],[row],[receipt]);
    expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)).toEqual(expected);
    seed([latest,prior],[row],[receipt]);
    expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)).toEqual(expected);
    const outage={...prior,audit:{...pending(berlin).audit,checked:prior.audit.checked}};
    seed([latest,outage],[row],[receipt]);
    expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)).toEqual(expected);
    seed([latest],[row],[receipt]);
    expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)).toEqual(expected);
    const old={...receipt,startedAt:new Date(lastFailure-20000),completedAt:new Date(lastFailure-15000),
      audit:{...receipt.audit,lastFailure:lastFailure-60000,observedAt:lastFailure-20000}};
    seed([prior],[row],[old,receipt]);
    expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)).toEqual(expected);
    seed([pending(berlin)],[{...calendar(+now-1000).row,lastFailureAt:row.lastFailureAt}],[receipt]);
    expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)?.first).toEqual(receipt.startedAt);
    seed([prior],[{...returned.row,lastFailureAt:row.lastFailureAt}],[receipt]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    for(const history of [[],[receipt,receipt],[{...receipt,status:"FAILED"}],[{...receipt,completedAt:expected.last}],
      [{...receipt,promptVersion:"simulator-calendar-recovery-v1"}],
      ...[{lastFailure:lastFailure-1},{offeringId:direct},{readerVersion:"b".repeat(40)},{source:hash},
        {revision:1},{observedAt:live.read.observedAt},{dates:["2026-12-23"]}].map(diff=>[{...receipt,audit:{...receipt.audit,...diff}}])]) {
      seed([prior],[row],history);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
  });

  it("keeps both kinds of paired evidence when the report finishes during the operator read", async () => {
    const overlap = { ...report([berlin, direct], [live.read]), completedAt: new Date(+now + 108) };
    const receipt = run(direct);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const read = async (current: typeof overlap, rental = receipt) => {
        vi.setSystemTime(now);
        seed([current, prior], [live.row, offering(direct)], [rental]);
        db.automationRun.findMany.mockImplementationOnce(async () => {
          vi.setSystemTime(+now + 120);
          return [current, prior];
        });
        return loadScheduledSimulatorPairs(now);
      };
      const pairs = await read(overlap);
      expect(pairs.get(live.row.courseId)).toEqual({
        first: new Date(earlier.read.observedAt), last: new Date(live.read.observedAt),
      });
      expect(pairs.has(offering(direct).courseId)).toBe(true);
      // Only the report write may overlap. Never move the provider cutoff.
      expect((await read(overlap, run(direct, +now + 50))).has(offering(direct).courseId)).toBe(false);
      expect(await read({ ...overlap, completedAt: new Date(+now + 121) })).toEqual(new Map());
      expect(await read({ ...report([direct], [], +now + 1), completedAt: overlap.completedAt })).toEqual(new Map());
      vi.setSystemTime(+now + 1000);
      seed([overlap, prior], [live.row, offering(direct)], [receipt]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the preceding retained observation when live is the latest report's snapshot", async () => {
    seed([latest, prior], [live.row]);
    expect((await loadScheduledSimulatorPairs(now)).get(live.row.courseId)).toEqual({
      first: new Date(earlier.read.observedAt), last: new Date(live.read.observedAt),
    });
    expect(db.automationRun.findMany).toHaveBeenCalledTimes(1);
    expect(db.courseAccessRecipe.findMany).not.toHaveBeenCalled();
  });

  it("pairs a newer live snapshot directly with the latest retained observation", async () => {
    const next = calendar(+now - 1000);
    seed([latest], [next.row]);
    expect((await loadScheduledSimulatorPairs(now)).get(live.row.courseId)).toEqual({
      first: new Date(live.read.observedAt), last: new Date(next.read.observedAt),
    });
  });

  it("requires two distinct fresh snapshots of the same calendar, reader, revision and date after any failure", async () => {
    const other = (change: Partial<Read>) => report([berlin], [{ ...earlier.read, ...change }], prior.audit.checked);
    for (const previous of [
      undefined, latest, { ...prior, audit: { ...prior.audit, cohort: "1".repeat(64) } },
      report([berlin], [earlier.read, earlier.read], prior.audit.checked),
      report([berlin], [calendar(checked - maxSampleGap - 1000).read], checked - maxSampleGap - 1),
      other({ readerVersion: "b".repeat(40) }), other({ revision: 3 }), other({ source: "b".repeat(64) }),
      other({ dates: ["2026-12-23"] }), other({ observedAt: prior.audit.checked - calendarMaxAge - 1 }),
    ]) {
      seed([latest, previous], [live.row]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
    for (const row of [calendar(+now - calendarMaxAge - 1).row,
      { ...live.row, lastFailureAt: new Date(earlier.read.observedAt) },
      { ...live.row, publicCalendar: { ...live.row.publicCalendar, failure: "TIMEOUT" } }]) {
      seed([latest, prior], [row]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
    for (const change of [{ readerVersion: "b".repeat(40) }, { source: "b".repeat(64) }, { dates: ["2026-12-23"] }]) {
      seed([report([berlin], [{ ...live.read, ...change }]), prior], [live.row]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
  });

  it("counts only the new reader's pair when the calendar recovers and upgrades between reports", async () => {
    const lastFailure = checked - 8 * minute, before = "b".repeat(40);
    const row = { ...live.row, lastFailureAt: new Date(lastFailure) };
    const returned = calendar(checked - 6 * minute).read;
    const original = { promptVersion: "simulator-calendar-first-return-v1", outcome: "calendar_first_return",
      status: "COMPLETED", auditSchemaVersion: 1, runtimeVersion: runtime, startedAt: new Date(returned.observedAt),
      completedAt: new Date(returned.observedAt + 5000), audit: { ...returned, readerVersion: before, lastFailure } };
    const first = calendar(checked - 4 * minute);
    const change = calendarReaderTransition({ ...first.read, previousVersion: before, lastFailure },
      new Date(first.read.observedAt + 5000), runtime)!;
    const expected = { first: first.row.publicCalendar.observedAt, last: live.row.publicCalendar.observedAt };
    const outage = { ...prior, audit: { ...pending(berlin).audit, checked: prior.audit.checked } };
    for (const reports of [[prior], [latest, outage], [latest]]) {
      seed(reports, [row], [change, original]);
      expect((await loadScheduledSimulatorPairs(now)).get(row.courseId)).toEqual(expected);
    }
    seed([prior], [{ ...first.row, lastFailureAt: row.lastFailureAt }], [change, original]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    for (const entries of [[change, change], [{ ...change, status: "FAILED" }],
      [{ ...change, completedAt: expected.last }],
      ...[{ lastFailure: undefined }, { lastFailure: lastFailure - 1 }, { revision: 1 }, { source: hash },
        { readerVersion: before }, { dates: ["2026-12-23"] }].map(diff =>
        [{ ...change, audit: { ...change.audit, ...diff } }])]) {
      seed([prior], [row], [...entries, original]);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
  });

  it("confirms the next read after a reader update before a second ten-minute report", async () => {
    const before = "b".repeat(40);
    const old = report([berlin], [{...earlier.read,readerVersion:before}], checked - 10 * minute);
    const first = calendar(checked - 4 * minute);
    const receipt = calendarReaderTransition({...first.read,previousVersion:before},
      new Date(first.read.observedAt + 8000), "d".repeat(40))!;
    const pair = {first:new Date(first.read.observedAt),last:new Date(live.read.observedAt)};
    seed([old], [first.row], [receipt]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    seed([old], [live.row], [receipt]);
    expect((await loadScheduledSimulatorPairs(now)).get(live.row.courseId)).toEqual(pair);
    seed([latest,old], [live.row], [receipt]);
    expect((await loadScheduledSimulatorPairs(now)).get(live.row.courseId)).toEqual(pair);
    seed([latest,old], [live.row], [receipt, {...receipt,audit:{offeringId:local}}]);
    expect((await loadScheduledSimulatorPairs(now)).get(live.row.courseId)).toEqual(pair);
    seed([latest,old], [live.row], [receipt, {...receipt,audit:{offeringId:receipt.audit.offeringId}}]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    // An intermediate sample can have the first new reading only.
    const waiting = report([], [first.read], checked - 3 * minute);
    seed([waiting,old], [live.row]);
    expect((await loadScheduledSimulatorPairs(now)).get(live.row.courseId)).toEqual(pair);
    seed([waiting], [live.row]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
  });

  it("rejects duplicate, wrong, stale or failed transition evidence without hiding other coverage", async () => {
    const before = "b".repeat(40), first = calendar(checked - 4 * minute);
    const old = report([berlin], [{...earlier.read,readerVersion:before}], checked - 10 * minute);
    const receipt = calendarReaderTransition({...first.read,previousVersion:before},
      new Date(first.read.observedAt + 8000), "d".repeat(40))!;
    const stale = calendar(live.read.observedAt - 2 * calendarMaxAge - 1);
    for (const history of [
      [], [receipt, receipt], [{...receipt,status:"FAILED"}], [{...receipt,completedAt:new Date(live.read.observedAt)}],
      [calendarReaderTransition({...stale.read,previousVersion:before},new Date(stale.read.observedAt+8000),runtime)],
      ...[{offeringId:local},{source:"e".repeat(64)},{revision:1},{previousVersion:runtime},
        {previousVersion:"e".repeat(40)},{readerVersion:"e".repeat(40)},{dates:["2026-12-25"]},
        {observedAt:live.read.observedAt}].map(change=>[{...receipt,audit:{...receipt.audit,...change}}]),
    ]) {
      seed([latest, old], [live.row], history);
      expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    }
    seed([latest,old], [{...live.row,lastFailureAt:receipt.startedAt}], [receipt]);
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
    seed([latest,old], [live.row]);
    db.automationRun.findMany.mockResolvedValueOnce([latest,old]).mockRejectedValueOnce(new Error("unavailable"));
    expect(await loadScheduledSimulatorPairs(now)).toEqual(new Map());
  });
});
