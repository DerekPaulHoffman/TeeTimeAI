import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

// The persisted action-plan parser has separate contract tests. Keep this
// test focused on scheduled selection and its original-owner/source fences.
vi.mock("./course-support-batches", async importOriginal => {
  const actual = await importOriginal<typeof import("./course-support-batches")>();
  return { ...actual,
    readCourseSupportRemediationDirective: (summary: { remediation: unknown }) => summary.remediation,
    readCourseSupportRemediationClaimAttempt: ({ summary }: { summary: { claim: unknown } }) => summary.claim,
  };
});
import { collectOwnedFullRepairContinuations, countExpiredRecoveredImplementations, currentImplementationWake,
  readImplementationWake } from "./course-support-course-dispatch";
import { matchesImplementationWake } from "../../../scripts/automation/course-support-desktop-continuation.mjs";
import { appendCourseSupportLineage, createCourseSupportLineage } from "./course-support-lineage";
import { assessWorkerHealth,workerRecoveryGraceMs } from "./responder-worker-health";
import { buildCourseSupportProviderSnapshotFingerprint } from "./course-support-verification";

function fixture() {
  const now = new Date("2030-01-01T12:00:00Z"), baseSha = "a".repeat(40);
  const course = { id: "course", providerFamilyKey: "FOREUP", timeZone: "America/New_York", updatedAt: now };
  const claim = { failureFingerprint: "failure", providerSnapshotFingerprint: buildCourseSupportProviderSnapshotFingerprint(course as never),
    actionPlan: { primaryAction: "IMPLEMENT_REUSABLE_SUPPORT", allowedActions: ["IMPLEMENT_REUSABLE_SUPPORT"] } };
  const batch = { id: "batch", reference: "original-batch", ownerThreadId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    status: "CLAIMED", baseSha, releaseSha: null, deployedAt: null, completedAt: null,
    createdAt: new Date(now.getTime() - 3600000), leaseExpiresAt: new Date(now.getTime() - 60000),
    providerFamilyKey: "FOREUP", failureFingerprint: "failure", verificationRuntimeHold: null,
    recheckDispatchKey: null, recheckDispatchStartedAt: null, recheckDispatchedAt: null,
    summary: { plannedPaths: [] as string[], searchExecutionFence: null,
      dispatchAssignmentRef: "course-assignment-12345678-1234-4234-8234-123456789abc",
      remediation: { reason: "IMPLEMENTATION_REQUIRED", workMode: "IMPLEMENT_REUSABLE_SUPPORT" }, claim },
    incidents: [{ courseId: course.id, incidentId: "incident", cycle: 1, result: "PENDING", course,
      verificationRequests: [] as { id: string }[],
      incident: { status: "AUTO_INVESTIGATING", activeBatchId: "batch", cycle: 1, engineeringOnly: true,
        providerFamilyKey: "FOREUP", failureFingerprint: "failure" } }],
  };
  const audit = { schemaVersion: 1, assignmentRef: batch.summary.dispatchAssignmentRef, tickRef: "original-tick",
    ownerThreadId: "parent", childThreadId: batch.ownerThreadId, launcherReceiptPath: "/private/launcher.receipt.private.json",
    state: "CONSUMED", baseSha, reservedAt: batch.createdAt.toISOString(), expiresAt: batch.createdAt.toISOString(),
    target: { courseId: course.id, incidentId: "incident", cycle: 1, providerFamilyKey: "FOREUP", failureFingerprint: "failure",
      updatedAt: now.toISOString(), incidentFingerprint: "b".repeat(64), trafficClass: "SYNTHETIC", searchRefs: [], detachedOutdoor: true } };
  const tx = { courseSupportBatch: { findMany: vi.fn(async () => [batch]) },
    automationRun: { findMany: vi.fn(async () => [{ audit }]) },
    coursePreference: { findMany: vi.fn(async () => []) }, providerRequestLease: { findFirst: vi.fn(async () => null) } };
  const run = () => collectOwnedFullRepairContinuations(tx as unknown as Prisma.TransactionClient, [batch] as never, now);
  return { batch, audit, tx, run, now };
}

describe("scheduled implementation follow-through", () => {
  function contractFixture() {
    const f = fixture();
    const { batch, audit } = f;
    batch.status = "IMPLEMENTING";
    Object.assign(batch.summary, { ownershipLineageV1: createCourseSupportLineage("run-1", batch.ownerThreadId, batch.createdAt) });
    batch.summary.plannedPaths.push("src/lib/automation/provider-contract-inspection.ts");
    const route = { workMode: "IMPLEMENT_REUSABLE_SUPPORT", strategyAction: "REPAIR_PROVIDER_ADAPTER", playbookStage: "OFFICIAL_IDENTITY" };
    Object.assign(batch.summary.remediation, { ...route, requiresImplementationPath: true, allowUnchangedRuntime: false });
    Object.assign(batch.summary.claim.actionPlan, { route });
    batch.summary.claim.actionPlan.allowedActions.push("INSPECT_PROVIDER_CONTRACT");
    const entry = batch.incidents[0];
    Object.assign(entry, { postProbeId: null, verifiedAt: null });
    Object.assign(entry.incident, { engineeringOnly: false, activeRealSearchCount: 0, resolvedAt: null, decisionAt: null });
    Object.assign(audit.target, { formerDemand: true });
    return f;
  }

  it.each(["pending", "contract"])("checks the current %s assignment again with all competing writers before spending a wake", async mode => {
    const f = mode === "contract" ? contractFixture() : fixture();
    const { batch, audit, tx, now } = f;
    const [item] = await f.run();
    const other = { ...batch, id: "other", status: "IMPLEMENTING", providerFamilyKey: "OTHER", failureFingerprint: "other",
      summary: { plannedPaths: ["src/another.ts"] }, leaseExpiresAt: new Date(+now + 60000) };
    const check = () => currentImplementationWake(tx as unknown as Prisma.TransactionClient, audit.assignmentRef, now);
    tx.courseSupportBatch.findMany.mockResolvedValueOnce([batch, other as never]);
    expect(await check()).toBeNull();
    const digest = await check();
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    const tick = "course-" + Math.floor(+now / 600000);
    const proof = { outcome: "implementation_wake_checked", baseSha: batch.baseSha, checkedAt: now.toISOString(), tick, digest };
    const output = "npm run automation:course-dispatch\n" + JSON.stringify(proof);
    const reordered = Object.fromEntries(Object.entries(item).reverse());
    const verify = (changes = {}) => matchesImplementationWake(output, { ...reordered, ...changes }, batch.baseSha, +now);
    expect(verify()).toBe(true);
    expect(verify({ sharedWriterTick: tick })).toBe(true);
    for (const changes of [{ threadId: "different" }, { plannedPaths: ["unrelated.ts"] }, { sharedWriterTick: "course-0" },
      { baseSha: "b".repeat(40) }, { batchReference: "changed" }, { launcherReceiptPath: "changed" }])
      expect(verify(changes)).toBe(false);
    for (const bad of ["", output + "\n" + output, JSON.stringify({ ...proof, baseSha: "c".repeat(40) })])
      expect(() => matchesImplementationWake(bad, item, batch.baseSha, +now)).toThrow("IMPLEMENTATION_WAKE_PROOF_UNAVAILABLE");
    expect(() => matchesImplementationWake(output, item, batch.baseSha, +now + 30001)).toThrow("IMPLEMENTATION_WAKE_PROOF_UNAVAILABLE");
    tx.providerRequestLease.findFirst.mockResolvedValueOnce({ slot: 1 } as never);
    expect(await check()).toBeNull();
    audit.childThreadId = "another-owner";
    expect(await check()).toBeNull();
    audit.childThreadId = batch.ownerThreadId;
    batch.summary.claim.providerSnapshotFingerprint = "c".repeat(64);
    expect(await check()).toBeNull();
  });

  it("uses a read-only snapshot and does not inspect assignments on a paused or superseded responder", async () => {
    const { batch, audit, tx, now } = contractFixture();
    const calls: string[] = [];
    const active = { desiredState: "ACTIVE", runnerVersion: batch.baseSha };
    const worker = vi.fn(async () => active);
    const db = { $transaction: vi.fn(async run => run({
      ...tx, automationWorkerState: { findUnique: worker },
      $executeRaw: async (sql: TemplateStringsArray) => { calls.push(sql.join("")); },
      $queryRaw: async () => { calls.push("clock"); return [{ now }]; },
    })) };
    const check = () => readImplementationWake(audit.assignmentRef, batch.baseSha, db as never);
    worker.mockResolvedValueOnce({ ...active, desiredState: "PAUSED" }).mockResolvedValueOnce({ ...active, runnerVersion: "b".repeat(40) });
    expect((await check()).digest).toBeNull();
    expect((await check()).digest).toBeNull();
    expect(tx.courseSupportBatch.findMany).not.toHaveBeenCalled();
    const proof = await check();
    expect(proof.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(proof)).not.toContain(audit.launcherReceiptPath);
    expect(calls).toEqual(Array(3).fill(["SET TRANSACTION READ ONLY", "clock"]).flat());
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "RepeatableRead", timeout: 10000 });
  });

  it("does not expand a missing, ambiguous, or already recovered contract owner into another worker inspection", async () => {
    const { batch, audit, tx, now } = contractFixture();
    const check = () => currentImplementationWake(tx as unknown as Prisma.TransactionClient, audit.assignmentRef, now);
    tx.courseSupportBatch.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([batch, batch]);
    expect(await check()).toBeNull();
    expect(await check()).toBeNull();
    const owner = batch.ownerThreadId;
    Object.assign(batch, { summary: appendCourseSupportLineage(batch.summary, {
      kind: "RECOVERY_TRANSFER", actorThreadId: owner, ownerThreadId: owner, previousOwnerThreadId: owner,
    }, new Date(+now - 3600000)) });
    expect(await check()).toBeNull();
    expect(tx.courseSupportBatch.findMany).toHaveBeenCalledTimes(3);
    expect(tx.automationRun.findMany).not.toHaveBeenCalled();
  });

  it("wakes just the original contract owner with the existing paths, no release and no public research", async () => {
    const f = contractFixture(), before = structuredClone(f.batch);
    expect(await f.run()).toEqual([{ kind: "OWNED_OUTDOOR_FULL_REPAIR", continuationMode: "CONTRACT_IMPLEMENTATION",
      continuationTrigger: "UNFINISHED_FULL_REPAIR", threadId: f.batch.ownerThreadId, baseSha: f.batch.baseSha, releaseSha: null,
      plannedPaths: before.summary.plannedPaths, assignmentRef: f.audit.assignmentRef,
      batchReference: f.batch.reference, launcherReceiptPath: f.audit.launcherReceiptPath }]);
    expect(f.batch).toEqual(before);
  });

  it.each([
    ["tests/contracts.ts"], ["src/lib/provider.test.ts"], ["src/lib/__tests__/provider.ts", "scripts/Provider.SPEC.js"],
  ])("preserves the one-use wake and reports an incomplete contract plan for %s", async (...paths) => {
    const { batch, tx, now } = contractFixture();
    batch.summary.plannedPaths = paths;
    const before = structuredClone(batch);
    const attention = { contractMissingRuntimePathCount: 0 };
    expect(await collectOwnedFullRepairContinuations(tx as unknown as Prisma.TransactionClient,
      [batch] as never, now, attention)).toEqual([]);
    expect(attention.contractMissingRuntimePathCount).toBe(1);
    expect(batch).toEqual(before);
    expect(tx.providerRequestLease.findFirst).not.toHaveBeenCalled();
  });

  it("keeps a mixed runtime and regression scope intact without waking a previously recovered owner", async () => {
    const { batch, tx, now } = contractFixture();
    batch.summary.plannedPaths.unshift("src/lib/provider.test.ts");
    const attention = { contractMissingRuntimePathCount: 0 };
    const plan = () => collectOwnedFullRepairContinuations(tx as unknown as Prisma.TransactionClient,
      [batch] as never, now, attention);
    expect(await plan()).toMatchObject([{ continuationMode: "CONTRACT_IMPLEMENTATION",
      plannedPaths: batch.summary.plannedPaths, threadId: batch.ownerThreadId }]);
    const owner = batch.ownerThreadId;
    batch.summary = appendCourseSupportLineage(batch.summary, {
      kind: "RECOVERY_TRANSFER", actorThreadId: owner, ownerThreadId: owner, previousOwnerThreadId: owner,
    }, new Date(+batch.leaseExpiresAt - 1000)) as typeof batch.summary;
    const recovered = structuredClone(batch);
    expect(await plan()).toEqual([]);
    expect(batch).toEqual(recovered);
    expect(countExpiredRecoveredImplementations([batch] as never, now)).toBe(1);
    expect(attention.contractMissingRuntimePathCount).toBe(0);
  });

  it("names only current overdue repairs with proven same-owner recovery in the operator report",async()=>{
    const {batch,now}=contractFixture();
    const owner=batch.ownerThreadId;
    const summary=appendCourseSupportLineage(batch.summary,{
      kind:"RECOVERY_TRANSFER",actorThreadId:owner,ownerThreadId:owner,previousOwnerThreadId:owner,
    },new Date(+now-3600000));
    const candidate={...batch,summary,leaseExpiresAt:new Date(+now-workerRecoveryGraceMs-1),
      heartbeatAt:new Date(+now-1800000)};
    const incident={...batch.incidents[0],course:{name:"Town   Golf Course"}};
    const observe=async (entry:typeof incident,patch={})=>{
      const db={courseSupportBatch:{findMany:async()=>[{...candidate,incidents:[entry],...patch}]},
        automationRun:{findMany:async()=>[]},courseMonitoringEvent:{findFirst:async()=>null}};
      return assessWorkerHealth(db as unknown as Parameters<typeof assessWorkerHealth>[0],{
        outdoor:[entry.courseId],simulators:[],checked:+now,previousChecked:+now-600000});
    };
    expect(await observe(incident)).toEqual({overdue:1,intervention:false,ownerReviewCourses:["Town Golf Course"]});
    for(const patch of [{summary:batch.summary},{releaseSha:"a".repeat(40)},{ownerThreadId:"different"}])
      expect(await observe(incident,patch)).toEqual({overdue:1,intervention:false});
    for(const change of [{cycle:2},{activeBatchId:"other"}])
      expect(await observe({...incident,incident:{...incident.incident,...change}})).toEqual({overdue:1,intervention:false});
    const exhausted={overdue:1,intervention:false,ownerReviewCourses:["Town Golf Course"]};
    expect(await observe(incident,{leaseExpiresAt:now})).toEqual(exhausted);
    expect(await observe(incident,{leaseExpiresAt:new Date(+now-600000)})).toEqual(exhausted);
    const grace={overdue:0,intervention:false};
    expect(await observe(incident,{leaseExpiresAt:new Date(+now+1)})).toEqual(grace);
    for(const change of [{summary:batch.summary},{ownerThreadId:"other"},{releaseSha:"a".repeat(40)},
      {verificationRuntimeHold:{unknown:true}}])
      expect(await observe(incident,{leaseExpiresAt:now,...change})).toEqual(grace);
    for(const change of [{activeBatchId:"other"},{cycle:2}])
      expect(await observe({...incident,incident:{...incident.incident,...change}},{leaseExpiresAt:now})).toEqual(grace);
    expect(await observe(incident,{leaseExpiresAt:now,incidents:[incident,{...incident,courseId:"sibling",
      result:"RESOLVED",course:{name:"Resolved Golf Course"}}]})).toEqual(exhausted);
  });

  it("keeps a recovered original owner visible after expiry without issuing a second wake", async () => {
    const f = contractFixture(), { batch, now } = f;
    const count = () => countExpiredRecoveredImplementations([batch] as never, now);
    expect(count()).toBe(0);
    for (const background of [false, true]) {
      const owner = batch.ownerThreadId;
      const at = new Date(+now - 1000);
      batch.leaseExpiresAt = new Date(+now + 1);
      const summary = appendCourseSupportLineage(contractFixture().batch.summary, {
        kind: "RECOVERY_TRANSFER", actorThreadId: owner, ownerThreadId: owner, previousOwnerThreadId: owner,
      }, at);
      if (background) summary.backgroundRecoveryRunV1 = { schemaVersion: 1, ownerThreadId: owner, recoveredAt: at.toISOString() };
      Object.assign(batch, { summary });
      expect(count()).toBe(0);
      expect(await f.run()).toEqual([]);
      batch.leaseExpiresAt = now;
      const before = structuredClone(batch);
      expect(count()).toBe(1);
      expect(await f.run()).toEqual([]);
      expect(await f.run()).toEqual([]);
      expect(batch).toEqual(before);
      expect(countExpiredRecoveredImplementations([{ ...batch, releaseSha: "a".repeat(40) }] as never, now)).toBe(0);
    }
  });

  it.each(["missing", "foreign", "future", "incomplete", "unpaired-recovery", "invalid"])
  ("does not treat %s ownership evidence as a first wake or a proven recovery", async scenario => {
    const f = contractFixture(), { batch, now } = f;
    const lineage = createCourseSupportLineage("run-1", batch.ownerThreadId, batch.createdAt);
    if (scenario === "foreign") Object.assign(lineage.events[0], { ownerThreadId: "other", actorThreadId: "other" });
    if (scenario === "future") lineage.events[0].observedAt = new Date(+now + 1).toISOString();
    if (scenario === "incomplete") Object.assign(lineage, { completeness: "INVALID_EVENT_INCOMPLETE", omittedEventCount: 1 });
    if (scenario === "unpaired-recovery") Object.assign(batch.summary, { backgroundRecoveryRunV1: { ownerThreadId: batch.ownerThreadId } });
    if (scenario === "invalid") lineage.events[0].sequence = 4;
    Object.assign(batch.summary, { ownershipLineageV1: scenario === "missing" ? undefined : lineage });
    expect(await f.run()).toEqual([]);
    expect(countExpiredRecoveredImplementations([batch] as never, now)).toBe(0);
  });

  it.each(["live", "missing-path", "traversal", "duplicate-path", "verification", "probe", "execution", "request",
    "release", "imported-base", "deployed", "unchecked", "wrong-stage", "extra-action", "missing-action", "wrong-primary",
    "foreign-owner", "foreign-base", "duplicate-receipt", "stale-source", "changed-provider", "changed-cycle", "changed-failure",
    "new-demand", "missing-demand", "busy-provider", "resolved", "other-assignment", "busy-writer"])
  ("does not consume a contract continuation when the claim is %s", async scenario => {
    const f = contractFixture(), { batch, audit, now, tx } = f, { summary } = batch;
    const entry = batch.incidents[0], plan = summary.claim.actionPlan;
    if (scenario === "live") batch.leaseExpiresAt = new Date(+now + 1);
    if (scenario === "missing-path") summary.plannedPaths.length = 0;
    if (scenario === "traversal") summary.plannedPaths.push("src/../unowned.ts");
    if (scenario === "duplicate-path") summary.plannedPaths.push(summary.plannedPaths[0].replace("provider", "Provider"));
    if (scenario === "verification") entry.verificationRequests.push({ id: "previous" });
    if (scenario === "probe") Object.assign(entry, { postProbeId: "previous" });
    if (scenario === "execution") Object.assign(summary, { searchExecutionFence: { settled: false } });
    if (scenario === "request") Object.assign(batch, { recheckDispatchStartedAt: now });
    if (scenario === "release") Object.assign(batch, { releaseSha: "c".repeat(40) });
    if (scenario === "imported-base") Object.assign(batch, { releaseSha: batch.baseSha });
    if (scenario === "deployed") Object.assign(batch, { deployedAt: now });
    if (scenario === "unchecked") Object.assign(summary.remediation, { allowUnchangedRuntime: true });
    if (scenario === "wrong-stage") Object.assign(summary.remediation, { playbookStage: "CALENDAR" });
    if (scenario === "extra-action") plan.allowedActions.push("INVESTIGATE_PUBLIC_SOURCE");
    if (scenario === "missing-action") plan.allowedActions.pop();
    if (scenario === "wrong-primary") plan.primaryAction = "VERIFY_CURRENT_RUNTIME";
    if (scenario === "foreign-owner") audit.childThreadId = "foreign";
    if (scenario === "foreign-base") audit.baseSha = "d".repeat(40);
    if (scenario === "duplicate-receipt") tx.automationRun.findMany.mockResolvedValue([{ audit }, { audit }]);
    if (scenario === "stale-source") summary.claim.providerSnapshotFingerprint = "d".repeat(64);
    if (scenario === "changed-provider") entry.course.providerFamilyKey = "OTHER";
    if (scenario === "changed-cycle") entry.incident.cycle++;
    if (scenario === "changed-failure") summary.claim.failureFingerprint = "new";
    if (scenario === "new-demand") Object.assign(entry.incident, { activeRealSearchCount: 1 });
    if (scenario === "missing-demand") audit.target.detachedOutdoor = false;
    if (scenario === "busy-provider") tx.providerRequestLease.findFirst.mockResolvedValue({ slot: 1 } as never);
    if (scenario === "resolved") Object.assign(entry.incident, { resolvedAt: now });
    if (scenario === "other-assignment") entry.incident.activeBatchId = "other";
    if (scenario === "busy-writer") {
      const active = { ...batch, id: "other", leaseExpiresAt: new Date(+now + 1000) };
      expect(await collectOwnedFullRepairContinuations(tx as unknown as Prisma.TransactionClient, [batch, active] as never, now)).toEqual([]);
    } else if (scenario === "foreign-owner" || scenario === "foreign-base" || scenario === "duplicate-receipt") {
      const attention = {contractMissingRuntimePathCount:0, unconfirmedLaunchCount:0};
      expect(await collectOwnedFullRepairContinuations(tx as unknown as Prisma.TransactionClient, [batch] as never, now, attention)).toEqual([]);
      expect(attention.unconfirmedLaunchCount).toBe(1);
    } else expect(await f.run()).toEqual([]);
  });

  function cohort(count: number, create = fixture) {
    const members = Array.from({ length: count }, (_, index) => {
      const f = create(), suffix = String(index + 1).padStart(12, "0");
      f.batch.id += suffix;
      f.batch.reference += suffix;
      f.batch.ownerThreadId = `aaaaaaaa-bbbb-4ccc-8ddd-${suffix}`;
      if ("ownershipLineageV1" in f.batch.summary) {
        f.batch.summary.ownershipLineageV1 = createCourseSupportLineage("run-" + suffix, f.batch.ownerThreadId, f.batch.createdAt);
      }
      const entry = f.batch.incidents[0];
      entry.course.id += suffix;
      entry.courseId = entry.course.id;
      entry.incidentId += suffix;
      entry.incident.activeBatchId = f.batch.id;
      f.batch.summary.dispatchAssignmentRef = `course-assignment-12345678-1234-4234-8234-${suffix}`;
      f.batch.summary.claim.providerSnapshotFingerprint = buildCourseSupportProviderSnapshotFingerprint(entry.course as never);
      f.audit.assignmentRef = f.batch.summary.dispatchAssignmentRef;
      f.audit.childThreadId = f.batch.ownerThreadId;
      f.audit.target.courseId = entry.courseId;
      f.audit.target.incidentId = entry.incidentId;
      return f;
    });
    const tx = members[0].tx;
    tx.courseSupportBatch.findMany.mockResolvedValue(members.map(f => f.batch));
    tx.automationRun.findMany.mockResolvedValue(members.map(f => ({ audit: f.audit })));
    const attention = { contractMissingRuntimePathCount: 0, unconfirmedLaunchCount: 0 };
    return { members, attention, run: () => collectOwnedFullRepairContinuations(tx as unknown as Prisma.TransactionClient,
      members.map(f => f.batch) as never, members[0].now, attention) };
  }

  it.each(["missing peer", "valid peer", "malformed duplicate", "truncated peer"] as const)(
    "isolates duplicate launch receipts before validating their contents (%s)", async scenario => {
      const { members, run, attention } = cohort(2);
      const [a,b] = members;
      const dup = scenario === "malformed duplicate" ? { ...a.audit, state: "INVALID" } : a.audit;
      const results = [{ audit: a.audit }, { audit: dup }];
      if (scenario === "truncated peer") results.push({audit: a.audit});
      else if (scenario !== "missing peer") results.push({audit: b.audit});
      const before = structuredClone(members.map(m => m.batch));
      a.tx.automationRun.findMany.mockResolvedValueOnce(results as never)
        .mockImplementation(async (...args: unknown[]) => {
          const query = args[0] as { where: { audit?: { equals: string } } };
          return query?.where.audit?.equals === b.audit.assignmentRef ? [{audit: b.audit}] : [];
        });
      expect((await run()).map(item=>item.assignmentRef)).toEqual(scenario === "missing peer" ? [] : [b.audit.assignmentRef]);
      expect(attention.unconfirmedLaunchCount).toBe(scenario === "missing peer" ? 2 : 1);
      expect(members.map(m=>m.batch)).toEqual(before);
    });

  it.each([6, 15])("keeps every current owner visible in a %i-owner inventory before local native qualification", async count => {
    const f = cohort(count), before = f.members.map(member => structuredClone(member.batch));
    const first = await f.run();
    expect(first.map(item => item.assignmentRef)).toEqual(f.members.map(member => member.audit.assignmentRef));
    for (const item of first) expect(item).toMatchObject({ sharedWriterTick: "course-" + Math.floor(+f.members[0].now / 600000) });
    // The server cannot see that the local helper already requested the first
    // five wakes. Repeated projection must still expose the sixth and later.
    expect(await f.run()).toEqual(first);
    expect(f.members.map(member => member.batch)).toEqual(before);
  });

  it("offers an active alert the first chance at the shared checkout even with unrelated expired contract paths", async () => {
    const f = cohort(2, contractFixture), [ct, active] = f.members;
    const entry = ct.batch.incidents[0];
    Object.assign(entry.course, { stateCode: "CT" });
    ct.batch.summary.claim.providerSnapshotFingerprint = buildCourseSupportProviderSnapshotFingerprint(entry.course as never);
    active.batch.summary.plannedPaths = ["src/independent.ts"];
    const ref = { id: "active", scheduleVersion: 1, alertGeneration: 1 };
    Object.assign(active.audit.target, { detachedOutdoor: undefined, formerDemand: undefined, trafficClass: "REAL", searchRefs: [ref] });
    Object.assign(active.batch.incidents[0].incident, { activeRealSearchCount: 1 });
    ct.tx.coursePreference.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ teeSearch: {
      ...ref, status: "ACTIVE", mode: "OUTDOOR", trafficClass: "PUBLIC", date: new Date("2030-01-02T00:00:00Z"),
      endTime: "16:00", userTimeZone: "America/New_York", syntheticMultiCycle: false,
    } }] as never);
    expect(await f.run()).toMatchObject([active, ct].map(member => ({
      assignmentRef: member.audit.assignmentRef, continuationMode: "CONTRACT_IMPLEMENTATION",
      sharedWriterTick: "course-" + Math.floor(+ct.now / 600000),
    })));
  });

  it("gates only competing writers and gives Connecticut priority over other background repairs", async () => {
    const f = cohort(4);
    const [first, observation, data, priority] = f.members.map(member => member.batch);
    Object.assign(observation, { revision: 1 });
    Object.assign(observation.summary, { backgroundRecoveryRunV1: { ownerThreadId: observation.ownerThreadId } });
    Object.assign(data, { status: "VERIFYING", deployedAt: data.createdAt, releaseSha: data.baseSha });
    data.summary.remediation.reason = "FAILED_LEARNER_IMPLEMENTATION_HANDOFF";
    data.summary.claim.actionPlan.allowedActions.push("INVESTIGATE_PUBLIC_SOURCE");
    data.incidents[0].result = "STALE_EVIDENCE";
    Object.assign(priority.incidents[0].course, { stateCode: "CT" });
    priority.summary.claim.providerSnapshotFingerprint = buildCourseSupportProviderSnapshotFingerprint(priority.incidents[0].course as never);
    const items = await f.run();
    expect(items.map(item => item.batchReference)).toEqual([priority, observation, data, first].map(batch => batch.reference));
    expect(items[0]).toMatchObject({ sharedWriterTick: "course-" + Math.floor(+f.members[0].now / 600000) });
    expect(items[1]).toHaveProperty("observeExpiredRecovery");
    expect(items[2].continuationMode).toBe("DATA_ONLY");
    expect(items[1]).not.toHaveProperty("sharedWriterTick");
    expect(items[2]).not.toHaveProperty("sharedWriterTick");
    priority.summary.claim.providerSnapshotFingerprint = "f".repeat(64);
    expect((await f.run()).find(item => item.batchReference === first.reference)).not.toHaveProperty("sharedWriterTick");
  });

  it("preserves the first pathless wake while another checkout is live without blocking an idle observation", async () => {
    const { batch, now, tx } = fixture();
    Object.assign(batch.summary, { dispatchCourseDigest: "a".repeat(64) });
    const other = { ...batch, id: "other", status: "IMPLEMENTING", providerFamilyKey: "OTHER", failureFingerprint: "other",
      summary: { plannedPaths: ["src/another.ts"] }, leaseExpiresAt: new Date(+now + 60000) };
    const run = () => collectOwnedFullRepairContinuations(tx as unknown as Prisma.TransactionClient, [batch, other] as never, now);
    expect(await run()).toEqual([]);
    other.leaseExpiresAt = now;
    expect(await run()).toEqual([]);
    other.leaseExpiresAt = new Date(+now - 1);
    expect(await run()).toMatchObject([{ continuationMode: "PENDING_IMPLEMENTATION" }]);
    other.leaseExpiresAt = new Date(+now + 60000);
    Object.assign(batch, { revision: 1 });
    Object.assign(batch.summary, { backgroundRecoveryRunV1: { ownerThreadId: batch.ownerThreadId } });
    expect(await run()).toMatchObject([{ observeExpiredRecovery: { revision: 1 } }]);
  });

  it("retains source and original-owner rejection after the fifth projected repair", async () => {
    const f = cohort(8);
    f.members[5].batch.summary.claim.providerSnapshotFingerprint = "c".repeat(64);
    f.members[6].audit.childThreadId = "foreign-owner";
    const items = await f.run();
    expect(items.map(item => item.assignmentRef)).toEqual(f.members
      .filter((_, index) => index !== 5 && index !== 6).map(member => member.audit.assignmentRef));
    expect(items.at(-1)?.threadId).toBe(f.members[7].batch.ownerThreadId);
  });

  it("returns the acknowledged original owner for an expired independent implementation with no progress", async () => {
    const f = fixture(), before = structuredClone(f.batch);
    expect(await f.run()).toEqual([expect.objectContaining({ threadId: f.batch.ownerThreadId,
      batchReference: f.batch.reference, continuationMode: "PENDING_IMPLEMENTATION", releaseSha: null })]);
    expect(f.batch).toEqual(before);
  });
  it.each(["live-lease", "changed-action", "claimed-path", "source-drift", "foreign-owner", "provider-busy", "verification"])
    ("does not wake or transfer a claim on %s", async scenario => {
      const f = fixture();
      if (scenario === "live-lease") f.batch.leaseExpiresAt = new Date(f.now.getTime() + 60000);
      if (scenario === "changed-action") f.batch.summary.claim.actionPlan.primaryAction = "VERIFY_CURRENT_RUNTIME";
      if (scenario === "claimed-path") f.batch.summary.plannedPaths.push("src/lib/owned.ts");
      if (scenario === "source-drift") f.batch.summary.claim.providerSnapshotFingerprint = "c".repeat(64);
      if (scenario === "foreign-owner") f.audit.childThreadId = "another-owner";
      if (scenario === "provider-busy") f.tx.providerRequestLease.findFirst.mockResolvedValue({ slot: 1 } as never);
      if (scenario === "verification") f.batch.incidents[0].verificationRequests.push({ id: "request" });
      expect(await f.run()).toEqual([]);
    });
});
