import { shouldContinueOutdoorWork } from "./course-support-course-dispatch";
import { describe, expect, it } from "vitest";

it("continues a routed implementation after two discovery starts even across a release", () => {
  const handoff = { pendingOutdoorImplementation: true, pendingOutdoorProof: false };
  expect(shouldContinueOutdoorWork(handoff, 0, 2)).toBe(true);
  expect(shouldContinueOutdoorWork(handoff, 1, 3)).toBe(false);
  const proof = { pendingOutdoorImplementation: false, pendingOutdoorProof: true };
  expect(shouldContinueOutdoorWork(proof, 0, 2)).toBe(false);
  expect(shouldContinueOutdoorWork(proof, 1, 1)).toBe(true);
});

import { collectCurrentCourseDispatchSourceUsage, isOwnedFullRepairContinuationReady, parseCourseDispatchAudit, selectCourseDispatchTargets } from "./course-support-course-dispatch";
import { createCourseDispatchIntentDigest } from "./course-support-dispatch-intent";
import { createSimulatorSupportIntentDigest, type SimulatorEngineeringAuthority, type SimulatorSupportSource } from "./simulator-support-policy";

const source = (id: string) => [{ id, scheduleVersion: 1, alertGeneration: 1, trafficClass: "PUBLIC" }];

it("finishes one eligible release-bound read beside the oldest course without taking alert capacity", () => {
  const base = { activeRealSearchCount: 0, engineeringOnly: true, incidentFingerprint: "a".repeat(64) };
  const candidates = [{...base,courseId:"a"},{...base,courseId:"b"},
    {...base,courseId:"busy",finishOutdoorProof:true,lastOutdoorAttemptMs:1},
    {...base,courseId:"later",finishOutdoorProof:true,lastOutdoorAttemptMs:2},
    {...base,courseId:"ct",connecticut:true,finishOutdoorProof:true,lastOutdoorAttemptMs:3},
    {...base,courseId:"real",activeRealSearchCount:1}];
  const select = (maxStarts: number) => selectCourseDispatchTargets({ candidates, maxStarts,
    occupiedCourses: new Set(["busy"]), priorSearchIds: new Set(),
    sourceSearchesByCourse: new Map([["real",source("s")]]) }).selected.map(x => x.candidate.courseId);
  expect(select(3)).toEqual(["real","a","ct"]);
  expect(select(2)).toEqual(["real","a"]);
  expect(select(1)).toEqual(["real"]);
});

it("requires an explicit fingerprinted outdoor synthetic assignment for an empty source list", () => {
  const timestamp = new Date().toISOString();
  const target = { incidentId: "i", courseId: "c", cycle: 1, providerFamilyKey: "FOREUP", failureFingerprint: "f",
    updatedAt: timestamp, incidentFingerprint: "a".repeat(64), trafficClass: "SYNTHETIC", searchRefs: [], detachedOutdoor: true };
  const audit = { schemaVersion: 1, assignmentRef: "a", tickRef: "t", ownerThreadId: "owner", childThreadId: null,
    reservedAt: timestamp, expiresAt: timestamp, baseSha: "a".repeat(40), state: "RESERVED", target };
  expect(parseCourseDispatchAudit(audit)).toEqual(audit);
  for (const patch of [{ detachedOutdoor: undefined }, { trafficClass: "REAL" }, { incidentFingerprint: undefined },
    { mode: "SIMULATOR" }, { searchRefs: source("unexpected") }]) {
    expect(parseCourseDispatchAudit({ ...audit, target: { ...target, ...patch } })).toBeNull();
  }
});

it("works through the outdoor list after CT without reassigning busy or recently attempted courses", () => {
  const base = {activeRealSearchCount:0,engineeringOnly:false,formerDemand:true,incidentFingerprint:"a".repeat(64)};
  const candidates = [
    {...base,courseId:"other"}, {...base,courseId:"target",outdoorPriority:1},
    {...base,courseId:"busy",outdoorPriority:1}, {...base,courseId:"ct",connecticut:true},
    {...base,courseId:"retry",outdoorPriority:1,lastOutdoorAttemptMs:123},
    {...base,courseId:"blocked",formerDemand:false,outdoorPriority:1}
  ];
  const {selected}=selectCourseDispatchTargets({candidates,maxStarts:5,occupiedCourses:new Set(["busy"]),
    priorSearchIds:new Set(),sourceSearchesByCourse:new Map()});
  expect(selected.map(x=>x.candidate.courseId)).toEqual(["ct","target"]);
});

it("visits all 82 eligible outdoor courses before repeating either Connecticut course even if every retry is due", () => {
  const candidates = Array.from({ length: 82 }, (_, i) => ({
    courseId: String(i), activeRealSearchCount: 0, engineeringOnly: true, incidentFingerprint: "a".repeat(64),
    connecticut: i >= 80, lastOutdoorAttemptMs: undefined as number | undefined,
  }));
  const visited: string[] = [];
  for (let tick = 1; tick <= 42; tick++) {
    const { selected } = selectCourseDispatchTargets({ candidates, maxStarts: 5, occupiedCourses: new Set(),
      priorSearchIds: new Set(), sourceSearchesByCourse: new Map() });
    expect(selected).toHaveLength(2);
    for (const { candidate } of selected) {
      visited.push(candidate.courseId);
      candidate.lastOutdoorAttemptMs = tick * 600000;
    }
  }
  expect(visited.slice(0, 2)).toEqual(["80", "81"]);
  expect(new Set(visited.slice(0, 82)).size).toBe(82);
  expect(visited.slice(82)).toEqual(["80", "81"]);
});

it("admits fingerprinted outdoor engineering work after the test expires without reviving it or displacing live demand", () => {
  const incident = { courseId: "ended", activeRealSearchCount: 0, engineeringOnly: true, incidentFingerprint: "a".repeat(64) };
  const input = { candidates: [incident, { ...incident, courseId: "missing", incidentFingerprint: undefined },
    { ...incident, courseId: "real", engineeringOnly: false }, { ...incident, courseId: "occupied" },
    { ...incident, courseId: "active", activeRealSearchCount: 1, engineeringOnly: false }],
    sourceSearchesByCourse: new Map([["active", source("live")]]),
    occupiedCourses: new Set(["occupied"]), priorSearchIds: new Set<string>(), maxStarts: 2 };
  const result = selectCourseDispatchTargets(input);
  expect(result.selected.map(({candidate}) => candidate.courseId)).toEqual(["active", "ended"]);
  expect(result.selected[1].source).toBeUndefined();
  expect(result.admittedSearchCount).toBe(1);
  const former = { ...incident, courseId: "old", engineeringOnly: false, formerDemand: true, interrupted: true };
  const ct = { ...incident, courseId: "ct", connecticut: true };
  const winter = selectCourseDispatchTargets({ ...input, candidates: [
    ...input.candidates.map(row=>({...row,seasonReviewPending:true})),
    {...former,finishOutdoorProof:true,seasonReviewPending:true},ct] });
  expect(winter.selected.map(row=>row.candidate.courseId)).toEqual(["active","ct"]);
  expect(winter.eligibleCount).toBe(2);
  const crowded = selectCourseDispatchTargets({ ...input, maxStarts: 5, candidates: [...input.candidates, former, ct] });
  expect(crowded.selected.map(x => x.candidate.courseId)).toEqual(["active", "ct", "old"]);
  expect(crowded.eligibleCount).toBe(4);
  expect(selectCourseDispatchTargets({...input, maxStarts:1,
    candidates:[{...ct,recentlyAssigned:true},incident]}).selected[0].candidate.courseId).toBe("ended");
  expect(selectCourseDispatchTargets({ ...input, candidates: [...input.candidates, former, ct] })
    .selected.map(x => x.candidate.courseId)).toEqual(["active", "ct"]);
  expect(selectCourseDispatchTargets({ ...input, candidates: [...input.candidates, former] })
    .selected.map(x => x.candidate.courseId)).toEqual(["active", "old"]);
  expect(selectCourseDispatchTargets({ ...input, candidates: [{ ...former, activeRealSearchCount: 1 }] })
    .selected).toHaveLength(0);
  expect(selectCourseDispatchTargets({ ...input, maxStarts: 1 }).selected.map(x => x.candidate.courseId)).toEqual(["active"]);
});

describe("same-owner continuation waits for recovery capacity", () => {
  const now = new Date("2030-01-01T12:00:00Z");
  const batch = (id: string, path: string | null) => ({
    id, status: "VERIFYING" as const, leaseExpiresAt: new Date("2030-01-01T12:15:00Z"),
    providerFamilyKey: id, failureFingerprint: id,
    summary: {
      dispatchAssignmentRef: `course-assignment-${id === "waiting" ? "11111111" : "22222222"}-2222-4333-8444-555555555555`,
      dispatchCourseDigest: (id === "waiting" ? "a" : "b").repeat(64),
      plannedPaths: path ? [path] : [],
    },
  });

  it("keeps a code repair's continuation available until the other code owner finishes", () => {
    const waiting = batch("waiting", "src/lib/first-provider.ts");
    const occupied = batch("occupied", "src/lib/another-provider.ts");
    const before = JSON.stringify([waiting, occupied]);
    // Different courses, families and files still share exclusive implementation.
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, occupied], now)).toBe(false);
    expect(JSON.stringify([waiting, occupied])).toBe(before);
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, { ...occupied, status: "PARTIAL" }], now)).toBe(true);
    // The waiting mission itself and its published runtime never changed.
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting], now)).toBe(true);
  });

  it("reconsiders after an expired competing lease without transferring it", () => {
    const waiting = batch("waiting", "src/lib/first-provider.ts");
    const occupied = batch("occupied", "src/lib/another-provider.ts");
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, occupied], now)).toBe(false);
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, occupied], occupied.leaseExpiresAt)).toBe(true);
    expect(occupied.status).toBe("VERIFYING");
    expect(occupied.leaseExpiresAt.toISOString()).toBe("2030-01-01T12:15:00.000Z");
  });

  it.each([
    ["src/lib/repair.ts", "src/lib/repair.ts"],
    ["src/lib/repair.ts", "src/lib/Repair.ts"],
    ["src/lib/tee-times/adapters/cps/read.ts", "src/lib/tee-times/providers/cps/config.ts"],
  ])("saves the one-use continuation for %s while an expired owner retains %s", (path, retained) => {
    const waiting = { ...batch("waiting", path), leaseExpiresAt: now };
    const occupied = { ...batch("occupied", retained), status: "IMPLEMENTING" as const, leaseExpiresAt: now };
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, occupied], now)).toBe(false);
    const later = new Date(+now + 600_000);
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, occupied], later)).toBe(false);
    for (const status of ["PARTIAL", "COMPLETED"] as const) {
      expect(isOwnedFullRepairContinuationReady(waiting, [waiting, { ...occupied, status }], later)).toBe(true);
    }
  });

  it("keeps unrelated data-only workers eligible and does not mistake its own lease for competition", () => {
    const waiting = batch("waiting", null);
    const occupied = batch("occupied", "src/lib/another-provider.ts");
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, occupied], now)).toBe(true);
  });

  it("retains a legacy provider conflict even without code ownership", () => {
    const waiting = batch("waiting", null);
    const occupied = { ...batch("occupied", null), providerFamilyKey: waiting.providerFamilyKey,
      summary: { plannedPaths: [] } };
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, occupied], now)).toBe(false);
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, { ...occupied, status: "COMPLETED" }], now)).toBe(true);
  });

  it("does not ignore a conflict with an unknown lease or admit on an invalid clock", () => {
    const waiting = batch("waiting", "src/lib/first-provider.ts");
    const occupied = { ...batch("occupied", "src/lib/another-provider.ts"), leaseExpiresAt: new Date(NaN) };
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting, occupied], now)).toBe(false);
    expect(isOwnedFullRepairContinuationReady(waiting, [waiting], new Date(NaN))).toBe(false);
  });
});

describe("course support course dispatch selection", () => {
  it("admits fifteen distinct courses from three active alerts and excludes a fourth cohort", () => {
    const candidates = Array.from({ length: 16 }, (_, index) => ({
      courseId: `course-${String(index).padStart(2, "0")}`,
      activeRealSearchCount: 1,
    }));
    const sourceSearchesByCourse = new Map(candidates.map((candidate, index) => [
      candidate.courseId,
      source(`alert-${Math.floor(index / 5)}`),
    ]));
    const result = selectCourseDispatchTargets({
      candidates,
      sourceSearchesByCourse,
      occupiedCourses: new Set(),
      priorSearchIds: new Set(),
      maxStarts: 15,
    });
    expect(result.selected).toHaveLength(15);
    expect(result.eligibleCount).toBe(15);
    expect(result.admittedSearchCount).toBe(3);
    expect(result.selected.map((entry) => entry.candidate.courseId)).not.toContain("course-15");
  });

  it("limits starts even when more courses from the same three alerts are eligible", () => {
    const candidates = Array.from({ length: 15 }, (_, index) => ({
      courseId: `course-${String(index).padStart(2, "0")}`,
      activeRealSearchCount: 1,
    }));
    const result = selectCourseDispatchTargets({
      candidates,
      sourceSearchesByCourse: new Map(candidates.map((candidate, index) => [
        candidate.courseId, source(`alert-${Math.floor(index / 5)}`),
      ])),
      occupiedCourses: new Set(),
      priorSearchIds: new Set(),
      maxStarts: 14,
    });
    expect(result.eligibleCount).toBe(15);
    expect(result.selected).toHaveLength(14);
  });

  it("deduplicates shared courses and respects already admitted alert cohorts", () => {
    const result = selectCourseDispatchTargets({
      candidates: [
        { courseId: "shared", activeRealSearchCount: 2 },
        { courseId: "shared", activeRealSearchCount: 2 },
        { courseId: "new", activeRealSearchCount: 1 },
        { courseId: "occupied", activeRealSearchCount: 1 },
      ],
      sourceSearchesByCourse: new Map([
        ["shared", source("alert-b")],
        ["new", source("alert-c")],
        ["occupied", source("alert-a")],
      ]),
      occupiedCourses: new Set(["occupied"]),
      priorSearchIds: new Set(["alert-a", "alert-b"]),
      maxStarts: 15,
    });
    expect(result.selected.map((entry) => entry.candidate.courseId).sort()).toEqual(["new", "shared"]);
    expect(result.admittedSearchCount).toBe(3);
  });

  it("does not dispatch an old engineering incident without an active source alert", () => {
    const result = selectCourseDispatchTargets({
      candidates: [{ courseId: "ended-alert-course", activeRealSearchCount: 0 }],
      sourceSearchesByCourse: new Map(),
      occupiedCourses: new Set(),
      priorSearchIds: new Set(),
      maxStarts: 15,
    });
    expect(result.selected).toEqual([]);
  });

  it("uses remaining physical capacity for proven engineering incidents without admitting expired alert cohorts", () => {
    const authority: SimulatorEngineeringAuthority = { schemaVersion: 1, originRunId: "origin", originAssignmentRef: "original", originSourceFingerprint: "a".repeat(64),
      lineageRunId: "origin", lineageAssignmentRef: "original", sourceFingerprint: "a".repeat(64) };
    const candidates = [{ courseId: "a-engineering", activeRealSearchCount: 0, engineeringAuthority: authority },
      { courseId: "z-real", activeRealSearchCount: 1 }, { courseId: "b-engineering", activeRealSearchCount: 0, engineeringAuthority: authority }];
    const result = selectCourseDispatchTargets({ candidates, sourceSearchesByCourse: new Map([["z-real", source("active-a")]]),
      occupiedCourses: new Set(), priorSearchIds: new Set(["active-a", "active-b", "active-c"]), maxStarts: 2 });
    expect(result.selected.map(entry => entry.candidate.courseId)).toEqual(["z-real", "a-engineering"]);
    expect(result.selected[1].source).toBeUndefined();
    expect(result.admittedSearchCount).toBe(3);
    expect(result.eligibleCount).toBe(3);
  });
});

const now = new Date("2026-10-07T18:00:00.000Z");
function currentSearch(id = "search", mode: "OUTDOOR" | "SIMULATOR" = "OUTDOOR"): SimulatorSupportSource {
  return {
    id, mode, userId: "owner", user: { id: "owner", clerkUserId: "clerk", email: "owner@example.test", pendingEmail: null },
    alertEmail: "owner@example.test", additionalEmails: [], date: new Date("2026-10-08T00:00:00.000Z"),
    startTime: "09:00", endTime: "18:00", userTimeZone: "America/New_York", players: 4,
    requestedLayoutHoles: null, cadenceMinutes: 15, trafficClass: "PUBLIC", syntheticMultiCycle: false,
    syntheticTestWindow: null, createdAt: now, status: "ACTIVE", scheduleVersion: 2, alertGeneration: 1,
    durationMinutes: mode === "SIMULATOR" ? 60 : null, checkStatus: "WAITING", checkLeaseExpiresAt: null,
    remediationDispatchKey: null, remediationDispatchVersion: null,
    preferences: Array.from({ length: 5 }, (_, rank) => ({ courseId: `course-${rank}`, offeringId: mode === "SIMULATOR" ? `offering-${rank}` : null, rank: rank + 1 })),
  };
}
function priorSource(search: SimulatorSupportSource, courseId = "course-0") {
  return {
    courseId, ...(search.mode === "SIMULATOR" ? { mode: "SIMULATOR" as const, offeringId: "offering-0" } : {}),
    trafficClass: (search.trafficClass === "TEST" ? "SYNTHETIC" : "REAL") as "SYNTHETIC" | "REAL",
    ref: { id: search.id, scheduleVersion: search.scheduleVersion, alertGeneration: search.alertGeneration,
      intentDigest: search.mode === "SIMULATOR" ? createSimulatorSupportIntentDigest(search) : createCourseDispatchIntentDigest(search) },
  };
}
function usage(search: SimulatorSupportSource, prior = priorSource(search), timeZone = "America/New_York") {
  return collectCurrentCourseDispatchSourceUsage({ priorSources: [prior], searches: new Map([[search.id, search]]),
    courseTimeZones: new Map([[prior.courseId, timeZone]]), now });
}

describe("current alert cohorts remain separate from physical worker ownership", () => {
  it.each(["COMPLETED", "CANCELLED", "PAUSED"] as const)("does not admit a %s source", status => {
    const search = currentSearch();
    const prior = priorSource(search);
    search.status = status;
    expect(usage(search, prior).priorSearchIds.size).toBe(0);
  });

  it.each(["OUTDOOR", "SIMULATOR"] as const)("excludes expired %s synthetic demand even when the requested date remains future", mode => {
    const search = currentSearch("expired", mode);
    search.trafficClass = "TEST"; search.syntheticMultiCycle = true;
    search.createdAt = new Date(now.getTime() - 18 * 60 * 60_000);
    expect(usage(search).priorSearchIds.size).toBe(0);
  });

  it("evaluates the original course-local end instead of server midnight", () => {
    const search = currentSearch();
    search.date = new Date("2026-10-07T00:00:00.000Z"); search.endTime = "13:00";
    const prior = priorSource(search);
    expect(usage(search, prior, "America/New_York").priorSearchIds.size).toBe(0);
    expect(usage(search, prior, "America/Los_Angeles").priorSearchIds.has(search.id)).toBe(true);
  });

  it("counts a current simulator only for its selected course and offering", () => {
    const search = currentSearch("sim", "SIMULATOR"); const prior = priorSource(search);
    expect(usage(search, prior).priorSearchIds.has(search.id)).toBe(true);
    expect(usage(search, { ...prior, courseId: "course-1" }).priorSearchIds.size).toBe(0);
    expect(usage(search, { ...prior, offeringId: "removed-offering" }).priorSearchIds.size).toBe(0);
  });

  it("rejects changed intent and removed courses while accepting a schedule-only recovery", () => {
    const search = currentSearch(); const prior = priorSource(search);
    search.scheduleVersion += 2;
    expect(usage(search, prior).priorSearchIds.has(search.id)).toBe(true);
    search.players = 2;
    expect(usage(search, prior).priorSearchIds.size).toBe(0);
    search.players = 4;
    search.preferences = search.preferences.filter(preference => preference.courseId !== prior.courseId);
    expect(usage(search, { ...prior, ref: { ...prior.ref, intentDigest: undefined, scheduleVersion: search.scheduleVersion } }).priorSearchIds.size).toBe(0);
  });

  it("admits three fresh cohorts while ended sources still occupy their course slots", () => {
    const old = [currentSearch("ended-a"), currentSearch("ended-b"), currentSearch("ended-c")];
    const priorSources = old.map(search => priorSource(search));
    old.forEach(search => { search.status = "COMPLETED"; });
    const priorUsage = collectCurrentCourseDispatchSourceUsage({ priorSources,
      searches: new Map(old.map(search => [search.id, search])), courseTimeZones: new Map([["course-0", "America/New_York"]]), now });
    const result = selectCourseDispatchTargets({ candidates: ["course-0", "fresh-a", "fresh-b", "fresh-c", "fresh-d"].map(courseId => ({ courseId, activeRealSearchCount: 1 })),
      sourceSearchesByCourse: new Map(["course-0", "fresh-a", "fresh-b", "fresh-c", "fresh-d"].map(courseId => [courseId, source(courseId)])),
      occupiedCourses: new Set(["course-0"]), ...priorUsage, maxStarts: 15 });
    expect(result.selected.map(entry => entry.candidate.courseId)).toEqual(["fresh-a", "fresh-b", "fresh-c"]);
    expect(result.admittedSearchCount).toBe(3);
  });

  it("counts distinct courses once across live runs, this tick, and batch summaries", () => {
    const search = currentSearch();
    const priors = search.preferences.map(preference => priorSource(search, preference.courseId));
    const priorUsage = collectCurrentCourseDispatchSourceUsage({ priorSources: [...priors, ...priors, ...priors],
      searches: new Map([[search.id, search]]), courseTimeZones: new Map(search.preferences.map(preference => [preference.courseId, "America/New_York"])), now });
    expect(priorUsage.priorSearchCounts.get(search.id)).toBe(5);
    const result = selectCourseDispatchTargets({ candidates: [{ courseId: "sixth", activeRealSearchCount: 1 }],
      sourceSearchesByCourse: new Map([["sixth", source(search.id)]]), occupiedCourses: new Set(), ...priorUsage, maxStarts: 15 });
    expect(result.selected).toEqual([]);
  });
});
