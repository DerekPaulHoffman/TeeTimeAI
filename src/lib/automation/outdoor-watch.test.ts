import { describe, expect, it } from "vitest";
import { currentSourceWatch, readSourceWatches, sourceWatchPlan, sourceWatchRunId, type WatchPlan } from "./outdoor-watch";

const now = new Date("2026-12-24T06:00:00Z");
const watch: WatchPlan = { courseId: "course", incidentId: "incident", cycle: 2, revision: 9,
  reason: "CITY_BOOKING_PAUSED", checked: +now - 120_000, next: +now + 500_000 };
const incident = { id: "incident", status: "NEEDS_HUMAN", cycle: 2, revision: 9, activeRealSearchCount: 0,
  failureClass: "MISSING_SOURCE", decisionAt: null, resolvedAt: null, resolution: null, activeBatchId: null, humanReviewReason: "SOURCE_UNVERIFIED",
  nextAttemptAt: null };
const course = { id: "course", isPublic: true, supportIncident: incident,
  monitoringStatus: { state: "ENGINEERING_VERIFICATION_NEEDED" } };

describe("scheduled source rechecks", () => {
  it("publishes the final batch and leaves the next tick available after a clock boundary", () => {
    const running = sourceWatchRunId(Date.parse("2026-12-24T06:09:38Z"), true);
    const settling = Date.parse("2026-12-24T06:10:30Z");
    expect(sourceWatchRunId(settling, true)).toBe(running);
    expect(sourceWatchRunId(settling, false)).not.toBe(running);
    expect(sourceWatchRunId(Date.parse("2026-12-24T06:19:39Z"), false)).not.toBe(sourceWatchRunId(settling, false));
  });
  it("exposes only actual cooldowns from a fresh report", () => {
    const report = { completedAt: now, audit: { rows: [watch] } };
    const current = readSourceWatches(report, now).get(course.id);
    expect(currentSourceWatch(current, course, 0)).toEqual({
      message: "The city has paused online reservations.", checkedAt: new Date(watch.checked), nextAt: new Date(watch.next),
    });
    for (const completedAt of [null, new Date(+now + 1), new Date(+now - 17 * 60_000)]) {
      expect(readSourceWatches({ ...report, completedAt }, now).size).toBe(0);
    }
    for (const rows of [[watch, watch], [{ ...watch, next: +now }], [{}], [{ ...watch, reason: "WORKER_FAILED" }]]) {
      expect(readSourceWatches({ ...report, audit: { rows } }, now).size).toBe(0);
    }
    for (const patch of [{ checked: +now + 1 }, { next: +now + 8 * 86400000 }, { reason: "VERIFY_PUBLIC_ACCESS" }]) {
      expect(sourceWatchPlan({ ...watch, ...patch }, +now)).toBeNull();
    }
  });

  it("cannot hide demand, a human decision, a stale binding or another worker", () => {
    expect(currentSourceWatch(watch, course, 1)).toBeUndefined();
    for (const patch of [{ id: "other" }, { status: "AUTO_INVESTIGATING" }, { cycle: 3 }, { revision: 10 },
      { failureClass: "READER_PARSER_MISSING" }, { activeRealSearchCount: 1 }, { decisionAt: now }, { resolvedAt: now }, { activeBatchId: "worker" },
      { nextAttemptAt: new Date(watch.next+1) }, { humanReviewReason: "OTHER_TECHNICAL_LIMITATION" }]) {
      expect(currentSourceWatch(watch, { ...course, supportIncident: { ...incident, ...patch } }, 0)).toBeUndefined();
    }
  });
});
