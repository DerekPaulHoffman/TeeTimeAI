import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  automationWorkerState: { update: vi.fn(), updateMany: vi.fn() },
  automationRun: { createMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/automation/course-support-batches", () => ({ inspectCourseSupportQueue: vi.fn() }));
vi.mock("@/lib/automation/course-support-customer-recovery", () => ({ refreshPendingCustomerRecoveries: vi.fn() }));
vi.mock("@/lib/automation/course-support-course-dispatch", () => ({
  beginCourseSupportCourseDispatch: vi.fn(),
  bindCourseSupportCourseDispatch: vi.fn(),
  cancelCourseSupportCourseDispatch: vi.fn(),
  getCourseSupportCourseDispatchAssignment: vi.fn(),
  planCourseSupportCourseDispatch: vi.fn(),
}));

import {
  courseDispatchMayInspectLegacy,
  finishScheduledDispatch,
  formatCourseDispatchFailure,
  planCourseDispatchCycle,
  readDispatchArguments,
  selectCourseDispatchLegacyHandoff,
} from "../../../scripts/automation/course-support-dispatch";

type AcquiredPlan = Extract<Parameters<typeof courseDispatchMayInspectLegacy>[0], { acquired: true }>;
const emptyPlan = {
  acquired: true,
  value: {
    launchItems: [], reservedCount: 0, eligibleCount: 0,
    attention: { startingCount: 0, boundCount: 0, expiredBatchCount: 0 },
  },
} as AcquiredPlan;

it("limits a read-only wake check to one assignment and rejects all dispatch and scheduling flags", () => {
  const ref = "course-assignment-12345678-1234-4234-8234-123456789abc";
  const check = ["check-wake", "--assignment-ref", ref];
  expect(readDispatchArguments(check)).toMatchObject({ command: "check-wake", scheduledCycle: false, assignmentRef: ref });
  for (const args of [["check-wake"], ["check-wake", "--assignment-ref", "other"], [...check, "--scheduled-cycle"],
    [...check, "--receipt-file", "unrelated"], [...check, "--confirmed-not-started"], [...check, "--max-starts", "1"]])
    expect(() => readDispatchArguments(args)).toThrow();
});

describe("scheduled dispatch completion evidence", () => {
  const input = { baseSha: "a".repeat(40), ownerThreadId: "parent-a", allCourses: true };
  const start = { lastStartedAt: new Date("2026-12-28T10:00:05Z"),
    lastCompletedAt: new Date("2026-12-28T09:50:15Z"), lastOutcome: "all_courses_dispatch_complete", runnerVersion: input.baseSha };
  const completed = { workerKey: "course-support-responder", desiredState: "ACTIVE",
    lastOutcome: "all_courses_dispatch_complete", lastCompletedAt: new Date("2026-12-28T10:00:15Z") };
  const acquired = { ...emptyPlan, value: { ...emptyPlan.value, scope: "ALL_COURSES" } } as AcquiredPlan;
  beforeEach(() => {
    vi.clearAllMocks();
    db.automationWorkerState.update.mockResolvedValue(completed);
    db.automationWorkerState.updateMany.mockResolvedValue({ count: 1 });
    db.automationRun.createMany.mockResolvedValue({ count: 1 });
  });

  it("records a busy writer as a failed attempt without a launch or completion receipt", async () => {
    const refusal = { acquired: false as const };
    await finishScheduledDispatch(refusal, start, input);
    expect(refusal).toEqual({ acquired: false });
    expect(db.automationWorkerState.updateMany).toHaveBeenCalledWith({
      where: { workerKey: completed.workerKey, desiredState: "ACTIVE", ...start },
      data: expect.objectContaining({ lastOutcome: "course_dispatch_writer_busy_failed" }),
    });
    expect(db.automationWorkerState.update).not.toHaveBeenCalled();
    expect(db.automationRun.createMany).not.toHaveBeenCalled();
  });

  it("preserves another parent's same-tick success before or during the wait", async () => {
    const refusal = { acquired: false as const };
    await finishScheduledDispatch(refusal, { ...start, lastCompletedAt: new Date("2026-12-28T10:00:03Z") }, input);
    expect(db.automationWorkerState.updateMany).not.toHaveBeenCalled();
    db.automationWorkerState.updateMany.mockResolvedValueOnce({ count: 0 });
    await finishScheduledDispatch(refusal, start, input);
    expect(db.automationWorkerState.updateMany).toHaveBeenCalledTimes(1);
    expect(db.automationWorkerState.update).not.toHaveBeenCalled();
    expect(db.automationRun.createMany).not.toHaveBeenCalled();
  });

  it("credits one acquired all-course plan even when no new assignment was needed", async () => {
    await finishScheduledDispatch(acquired, start, input);
    expect(db.automationWorkerState.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastOutcome: completed.lastOutcome }),
    }));
    expect(db.automationRun.createMany).toHaveBeenCalledTimes(1);
    expect(db.automationRun.createMany).toHaveBeenCalledWith({ skipDuplicates: true, data: [expect.objectContaining({
      runtimeVersion: input.baseSha, ownerThreadId: input.ownerThreadId,
      outcome: completed.lastOutcome, completedAt: completed.lastCompletedAt,
    })] });
  });

  it("never credits a malformed refusal, an inner refusal, or an unrelated plan", async () => {
    for (const invalid of [{ acquired: false, value: {} }, { acquired: true, value: { acquired: false } }, emptyPlan])
      await expect(finishScheduledDispatch(invalid as AcquiredPlan, start, input)).rejects.toThrow("ambiguous plan");
    expect(db.automationWorkerState.updateMany).not.toHaveBeenCalled();
    expect(db.automationWorkerState.update).not.toHaveBeenCalled();
    expect(db.automationRun.createMany).not.toHaveBeenCalled();
  });

  it("preserves a committed launch if worker completion or receipt persistence fails", async () => {
    const plan = { ...acquired, value: { ...acquired.value, launchItems: [
      { assignmentRef: "reserved", state: "RESERVED", baseSha: input.baseSha },
    ] } } as AcquiredPlan;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      db.automationWorkerState.update.mockRejectedValueOnce(new Error("write lost"));
      await finishScheduledDispatch(plan, start, input);
      expect(db.automationRun.createMany).not.toHaveBeenCalled();
      db.automationRun.createMany.mockRejectedValueOnce(new Error("receipt lost"));
      await finishScheduledDispatch(plan, start, input);
      expect(warning).toHaveBeenCalledTimes(2);
      expect(plan.value.launchItems).toEqual([{ assignmentRef: "reserved", state: "RESERVED", baseSha: input.baseSha }]);
    } finally { warning.mockRestore(); }
  });
});

function legacyInspection(overrides: Record<string, unknown>) {
  return {
    handoff: { action: "STOP", source: "NO_ACTIONABLE_WORK" },
    ownedByCurrentTask: false,
    dueRealCount: 0,
    candidateHistoryEvidenceStatus: "COMPLETE",
    activeWriter: null,
    expiredBatch: null,
    ...overrides,
  } as Parameters<typeof selectCourseDispatchLegacyHandoff>[0];
}

describe("course dispatcher command authority", () => {
  it("combines scoped work without falling through to customer recovery", async () => {
    const input = readDispatchArguments(["plan", "--scheduled-cycle", "--all-courses"]);
    expect(input).toMatchObject({ allCourses: true, scheduledCycle: true });
    expect(() => readDispatchArguments(["plan", "--all-courses"])).toThrow();
    expect(() => readDispatchArguments(["plan", "--scheduled-cycle", "--outdoor-alerts", "--all-courses"])).toThrow();
    const plan = vi.fn().mockResolvedValue(emptyPlan);
    const refresh = vi.fn(), inspect = vi.fn();
    vi.stubEnv("COURSE_DISCOVERY_ENABLED", "true");
    vi.stubEnv("COURSE_DISCOVERY_ROLLOUT_MODE", "GENERAL");
    try {
      await planCourseDispatchCycle({ ...input, ownerThreadId: "parent", baseSha: "a".repeat(40) }, { plan, refresh, inspect });
    } finally { vi.unstubAllEnvs(); }
    expect(plan).toHaveBeenCalledWith(expect.objectContaining({ allCourses: true }));
    expect(refresh).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });
  it("accepts outdoor alert repair only on the scheduled plan and never falls through to legacy work", async () => {
    const input = readDispatchArguments(["plan", "--scheduled-cycle", "--outdoor-alerts"]);
    expect(input).toMatchObject({ outdoorAlerts: true, scheduledCycle: true });
    expect(() => readDispatchArguments(["plan", "--outdoor-alerts"])).toThrow();
    expect(() => readDispatchArguments(["plan", "--scheduled-cycle", "--outdoor-background", "--outdoor-alerts"])).toThrow();
    expect(() => readDispatchArguments(["start", "--scheduled-cycle", "--outdoor-alerts"])).toThrow();
    const plan = vi.fn().mockResolvedValue({ acquired: true, value: { launchItems: [] } });
    const refresh = vi.fn(), inspect = vi.fn();
    const request = { ...input, ownerThreadId: "parent", baseSha: "a".repeat(40) };
    vi.stubEnv("COURSE_DISCOVERY_ENABLED", "true");
    try {
      vi.stubEnv("COURSE_DISCOVERY_ROLLOUT_MODE", "PILOT");
      await expect(planCourseDispatchCycle(request, { plan, refresh, inspect })).rejects.toThrow("general course discovery");
      expect(plan).not.toHaveBeenCalled();
      vi.stubEnv("COURSE_DISCOVERY_ROLLOUT_MODE", "GENERAL");
      await planCourseDispatchCycle(request, { plan, refresh, inspect });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(plan).toHaveBeenCalledWith(expect.objectContaining({ outdoorAlerts: true }));
    expect(refresh).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });
  it("limits outdoor background to scheduled plans and skips customer recovery when empty", async () => {
    expect(readDispatchArguments(["plan", "--scheduled-cycle", "--outdoor-background"])).toMatchObject({ outdoorBackground: true });
    expect(() => readDispatchArguments(["plan", "--outdoor-background"])).toThrow();
    const plan = vi.fn().mockResolvedValue({ acquired: true, value: { launchItems: [] } });
    const refresh = vi.fn(), inspect = vi.fn();
    await planCourseDispatchCycle({ ownerThreadId: "parent", baseSha: "a".repeat(40), scheduledCycle: true, outdoorBackground: true },
      { plan, refresh, inspect });
    expect(plan).toHaveBeenCalledWith(expect.objectContaining({ outdoorBackground: true }));
    expect(refresh).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });
  it("reports a redacted hard failure while retaining the assignment stop instruction", () => {
    const secret = "postgres://customer:private-password@private-host/database";
    const result = formatCourseDispatchFailure(new Error(`Unhandled operation ${secret}`));
    expect(result).not.toContain(secret);
    expect(result).not.toContain("private-password");
    expect(JSON.parse(result.split("\n")[0])).toMatchObject({ outcome: "course_dispatch_failed",
      failure: { category: "UNKNOWN", code: "UNCLASSIFIED_FAILURE" }, preserveAssignment: true });
    expect(result).toContain("Course dispatch failed; preserve assignment state and stop this launch.");
  });
  it("bounds a scheduled launch without accepting an assignment selector", () => {
    expect(readDispatchArguments(["plan", "--scheduled-cycle", "--max-starts", "15"])).toMatchObject({
      command: "plan", maxStarts: 15, scheduledCycle: true,
    });
    for (const value of ["0", "16", "1.5", "NaN", "Infinity"]) {
      expect(() => readDispatchArguments(["plan", "--max-starts", value])).toThrow();
    }
    expect(() => readDispatchArguments(["plan", "--assignment-ref", "opaque-ref"])).toThrow();
    expect(() => readDispatchArguments(["plan", "--scheduled-cycle", "--scheduled-cycle"])).toThrow();
  });

  it("keeps a controlled Sports Haus plan isolated from scheduled and legacy work", async () => {
    const ref = "course-assignment-10000000-2000-3000-4000-500000000000";
    const option = ["--retry-sports-haus-once", ref];
    expect(readDispatchArguments(["plan", ...option])).toMatchObject({ controlledRetryOf: ref });
    for (const extra of [["--scheduled-cycle"], ["--max-starts", "1"], option]) {
      expect(() => readDispatchArguments(["plan", ...option, ...extra])).toThrow();
    }
    const dependencies = { plan: vi.fn().mockResolvedValue(emptyPlan), refresh: vi.fn(), inspect: vi.fn() };
    const input = { ownerThreadId: "owner", baseSha: "a".repeat(40), controlledRetryOf: ref, scheduledCycle: false };
    expect(await planCourseDispatchCycle(input, dependencies)).toBe(emptyPlan);
    expect(dependencies.plan).toHaveBeenCalledWith(expect.objectContaining({ controlledRetryOf: ref }));
    expect(dependencies.refresh).not.toHaveBeenCalled();
    expect(dependencies.inspect).not.toHaveBeenCalled();
  });

  it("requires a real child binding selector only for the binding command", () => {
    expect(readDispatchArguments(["bind", "--assignment-ref", "opaque-ref", "--child-thread", "native-child"])).toMatchObject({
      command: "bind", assignmentRef: "opaque-ref", childThreadId: "native-child",
    });
    expect(() => readDispatchArguments(["bind", "--assignment-ref", "opaque-ref"])).toThrow();
    expect(() => readDispatchArguments(["start", "--assignment-ref", "opaque-ref", "--child-thread", "native-child"])).toThrow();
    expect(() => readDispatchArguments(["bind", "--assignment-ref", "opaque-ref", "--child-thread", "native-child", "--child-thread", "other-child"])).toThrow();
  });

  it("requires explicit evidence of no native start before cancellation", () => {
    expect(() => readDispatchArguments(["cancel", "--assignment-ref", "opaque-ref"])).toThrow();
    expect(readDispatchArguments(["cancel", "--assignment-ref", "opaque-ref", "--confirmed-not-started"])).toMatchObject({ command: "cancel" });
    expect(() => readDispatchArguments(["start", "--assignment-ref", "opaque-ref", "--confirmed-not-started"])).toThrow();
    expect(() => readDispatchArguments(["start", "--assignment-ref", "opaque-ref", "--scheduled-cycle"])).toThrow();
  });

  it("rejects unknown flags and missing assignment references before any operation", () => {
    for (const command of ["start", "bind", "assignment", "cancel"]) {
      expect(() => readDispatchArguments([command])).toThrow();
    }
    expect(() => readDispatchArguments(["start", "--assignment-ref"])).toThrow();
    expect(() => readDispatchArguments(["start", "--assignment-ref", "opaque-ref", "--apply"])).toThrow();
  });

  it("allows only a bounded private receipt for same-worker continuation commands", () => {
    expect(readDispatchArguments(["bind", "--assignment-ref", "original-assignment", "--child-thread", "original-child",
      "--launcher-receipt", "C:/private/launcher.receipt.private.json"]))
      .toMatchObject({ command: "bind", launcherReceiptPath: "C:/private/launcher.receipt.private.json" });
    expect(() => readDispatchArguments(["continue", "--assignment-ref", "original-assignment", "--receipt-file", "private.json",
      "--launcher-receipt", "C:/private/launcher.receipt.private.json"])).toThrow();
    for (const command of ["continue", "continued"]) {
      expect(readDispatchArguments([command, "--assignment-ref", "original-assignment", "--receipt-file", "private.json"]))
        .toMatchObject({ command, assignmentRef: "original-assignment", receiptFile: "private.json" });
      expect(() => readDispatchArguments([command, "--assignment-ref", "original-assignment"])).toThrow();
      expect(() => readDispatchArguments([command, "--assignment-ref", "original-assignment", "--receipt-file", "private.json", "--child-thread", "replacement"]))
        .toThrow();
      expect(() => readDispatchArguments([command, "--assignment-ref", "original-assignment", "--receipt-file", "private.json", "--scheduled-cycle"]))
        .toThrow();
      expect(() => readDispatchArguments([command, "--assignment-ref", "original-assignment", "--receipt-file", "private.json", "--receipt-file", "another.json"]))
        .toThrow();
    }
    expect(() => readDispatchArguments(["plan", "--receipt-file", "private.json"])).toThrow();
    expect(() => readDispatchArguments(["assignment", "--assignment-ref", "original-assignment", "--receipt-file", "private.json"])).toThrow();
  });
});

describe("course dispatcher legacy service fallback", () => {
  it("uses one scheduled CLI cycle and runs legacy inspection only after the settled plan", async () => {
    const events: string[] = [];
    const dependencies = {
      plan: vi.fn(async () => { events.push("plan"); return emptyPlan; }),
      refresh: vi.fn(async () => { events.push("recovery"); return {
        inspectedCount: 1, completedCount: 0, pendingCount: 1,
      }; }),
      inspect: vi.fn(async () => { events.push("inspect"); return legacyInspection({
        outcome: "ready", dueEngineeringCount: 1,
        handoff: { action: "CLAIM", source: "ORDINARY_DISPATCH", maxCourses: 1, selection: "ATOMIC_SERVER_SIDE" },
      }); }),
    };
    const result = await planCourseDispatchCycle({
      ownerThreadId: "parent", baseSha: "a".repeat(40), scheduledCycle: true,
    }, dependencies as Parameters<typeof planCourseDispatchCycle>[1]);
    expect(events).toEqual(["plan", "recovery", "inspect"]);
    expect(dependencies.inspect).toHaveBeenCalledWith({
      requestingThreadId: "parent", admissionRuntimeVersion: "a".repeat(40),
      completeParkedCampaignIfDone: true,
    });
    expect(result).toMatchObject({ acquired: true, value: { legacyInspection: {
      handoff: { action: "CLAIM", maxCourses: 1 },
      customerRecovery: { pendingCount: 1 },
    } } });
  });

  it("does not run legacy inspection or customer recovery while native work needs attention", async () => {
    const refresh = vi.fn();
    const inspect = vi.fn();
    const pending = { ...emptyPlan, value: { ...emptyPlan.value, reservedCount: 1,
      attention: { startingCount: 1, boundCount: 0, expiredBatchCount: 0 } } };
    const result = await planCourseDispatchCycle({
      ownerThreadId: "parent", baseSha: "a".repeat(40), scheduledCycle: true,
    }, { plan: vi.fn(async () => pending), refresh, inspect } as Parameters<typeof planCourseDispatchCycle>[1]);
    expect(result).toBe(pending);
    expect(refresh).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it("leaves an unacquired writer lease untouched without inspecting or refreshing", async () => {
    const refresh = vi.fn();
    const inspect = vi.fn();
    const busy = { acquired: false } as Parameters<typeof courseDispatchMayInspectLegacy>[0];
    const result = await planCourseDispatchCycle({
      ownerThreadId: "parent", baseSha: "a".repeat(40), scheduledCycle: true,
    }, { plan: vi.fn(async () => busy), refresh, inspect } as Parameters<typeof planCourseDispatchCycle>[1]);
    expect(courseDispatchMayInspectLegacy(busy)).toBe(false);
    expect(result).toBe(busy);
    expect(refresh).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it("only inspects after an empty, settled plan with no active-future candidate", () => {
    expect(courseDispatchMayInspectLegacy(emptyPlan)).toBe(true);
    for (const changed of [
      { launchItems: [{ assignmentRef: "private", state: "RESERVED" }] },
      { reservedCount: 1 }, { eligibleCount: 1 },
      { attention: { startingCount: 0, boundCount: 0, expiredBatchCount: 0, unconfirmedLaunchCount: 1 } },
      { attention: { startingCount: 1, boundCount: 0, expiredBatchCount: 0 } },
      { attention: { startingCount: 0, boundCount: 1, expiredBatchCount: 0 } },
      { attention: { startingCount: 0, boundCount: 0, expiredBatchCount: 1, expiredRecoveredImplementationCount: 1 } },
      { continuationItems: [{ mode: "SIMULATOR", assignmentRef: "original-assignment", threadId: "original-child" }] },
      { continuationAttentionCount: 1 },
    ]) {
      expect(courseDispatchMayInspectLegacy({ ...emptyPlan, value: { ...emptyPlan.value, ...changed } } as typeof emptyPlan)).toBe(false);
    }
  });

  it("keeps existing owner and expired legacy batch references exact", () => {
    expect(selectCourseDispatchLegacyHandoff(legacyInspection({
      handoff: { action: "RESUME", source: "OWNED_BATCH" },
      ownedByCurrentTask: true, activeWriter: { batchRef: "owned-batch" },
    }))).toEqual({ action: "RESUME", source: "OWNED_BATCH", batchRef: "owned-batch" });
    expect(selectCourseDispatchLegacyHandoff(legacyInspection({
      handoff: { action: "RECOVER", source: "EXPIRED_BATCH" },
      expiredBatch: { batchRef: "expired-legacy", dispatchAssigned: false },
    }))).toEqual({ action: "RECOVER", source: "EXPIRED_BATCH", batchRef: "expired-legacy" });
    expect(selectCourseDispatchLegacyHandoff(legacyInspection({
      handoff: { action: "RECOVER", source: "EXPIRED_BATCH" },
      expiredBatch: { batchRef: "assigned-worker", dispatchAssigned: true },
    }))).toBeNull();
  });

  it("admits requestless historical background and parked campaign one course at a time", () => {
    for (const source of ["ORDINARY_DISPATCH", "PARKED_CAMPAIGN"]) {
      expect(selectCourseDispatchLegacyHandoff(legacyInspection({
        handoff: { action: "CLAIM", source, maxCourses: 1, selection: "ATOMIC_SERVER_SIDE" },
      }))).toEqual({ action: "CLAIM", source, maxCourses: 1, selection: "ATOMIC_SERVER_SIDE" });
    }
  });

  it.each(["ORDINARY_DISPATCH", "PARKED_CAMPAIGN"])("retains the safe %s handoff after a different incident overflows", async source => {
    const handoff = { action: "CLAIM", source, maxCourses: 1, selection: "ATOMIC_SERVER_SIDE" };
    const inspection = legacyInspection({
      handoff, outcome: "ready", dueEngineeringCount: 5, dueRealCount: 0,
      candidateHistoryBlockedCount: 1, candidateHistoryEvidenceStatus: "PER_INCIDENT_BOUND_EXCEEDED",
    });
    expect(selectCourseDispatchLegacyHandoff(inspection)).toEqual(handoff);
    const result = await planCourseDispatchCycle({
      ownerThreadId: "parent", baseSha: "a".repeat(40), scheduledCycle: true,
    }, {
      plan: vi.fn(async () => emptyPlan),
      refresh: vi.fn(async () => ({ inspectedCount: 0, completedCount: 0, pendingCount: 0 })),
      inspect: vi.fn(async () => inspection),
    } as Parameters<typeof planCourseDispatchCycle>[1]);
    expect(result).toMatchObject({ acquired: true, value: { legacyInspection: {
      handoff, dueEngineeringCount: 5, candidateHistoryEvidenceStatus: "PER_INCIDENT_BOUND_EXCEEDED",
    } } });
  });

  it.each(["AGGREGATE_BOUND_EXCEEDED", "NOT_EVALUATED"])("withholds a new legacy handoff when history is %s", candidateHistoryEvidenceStatus => {
    for (const source of ["ORDINARY_DISPATCH", "PARKED_CAMPAIGN"]) {
      expect(selectCourseDispatchLegacyHandoff(legacyInspection({
        handoff: { action: "CLAIM", source, maxCourses: 1, selection: "ATOMIC_SERVER_SIDE" },
        dueRealCount: 0, candidateHistoryEvidenceStatus,
      }))).toBeNull();
    }
  });

  it("keeps active-demand and grouped-claim fences after an individual overflow", () => {
    const handoff = { action: "CLAIM", source: "ORDINARY_DISPATCH", maxCourses: 1, selection: "ATOMIC_SERVER_SIDE" };
    for (const overrides of [{ dueRealCount: 1 }, { handoff: { ...handoff, maxCourses: 5 } },
      { handoff: { ...handoff, action: "STOP" } }, { handoff: { ...handoff, source: "UNPROVEN" } }]) {
      expect(selectCourseDispatchLegacyHandoff(legacyInspection({
        handoff, candidateHistoryEvidenceStatus: "PER_INCIDENT_BOUND_EXCEEDED", ...overrides,
      }))).toBeNull();
    }
  });

  it("never emits a grouped active-alert claim or a claim without complete admission evidence", () => {
    const handoff = { action: "CLAIM", source: "ORDINARY_DISPATCH", maxCourses: 5, selection: "ATOMIC_SERVER_SIDE" };
    expect(selectCourseDispatchLegacyHandoff(legacyInspection({ handoff, dueRealCount: 1 }))).toBeNull();
    expect(selectCourseDispatchLegacyHandoff(legacyInspection({
      handoff: { ...handoff, maxCourses: 1 }, dueRealCount: 1,
    }))).toBeNull();
    expect(selectCourseDispatchLegacyHandoff(legacyInspection({
      handoff: { ...handoff, maxCourses: 1 }, candidateHistoryEvidenceStatus: "AGGREGATE_BOUND_EXCEEDED",
    }))).toBeNull();
  });
});
