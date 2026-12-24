import { expect, it, vi } from "vitest";
import { completedDispatch, interveningDispatches, saveDispatchCompletion } from "./responder-dispatch-evidence";
import { maxSampleGap } from "./responder-progress";

const sha = "e".repeat(40);
const at = new Date("2026-12-24T07:49:39.893Z");
const from = +at - 600000;
const to = +at + 600000;
const worker = { workerKey: "course-support-responder", desiredState: "ACTIVE" as const,
  lastOutcome: completedDispatch, lastCompletedAt: at };
function database() {
  const createMany = vi.fn().mockResolvedValue({ count: 1 });
  const findMany = vi.fn();
  const db = { automationRun: { createMany, findMany } } as unknown as Parameters<typeof saveDispatchCompletion>[0];
  return { db, createMany, findMany };
}
it("records a full scheduled dispatch even with no assignments and reads only completed receipts", async () => {
  const { db, createMany, findMany } = database();
  await saveDispatchCompletion(db, worker, sha);
  const entry = createMany.mock.calls[0][0].data[0];
  await saveDispatchCompletion(db, worker, sha, "native-parent");
  expect(createMany.mock.calls[1][0].data[0]).toEqual({...entry, ownerThreadId:"native-parent"});
  expect(entry).toEqual({ id: "responder-dispatch-completed-v1-" + +at,
    promptVersion: "responder-dispatch-completed-v1", runtimeVersion: sha,
    startedAt: at, completedAt: at, outcome: completedDispatch, status: "COMPLETED" });
  findMany.mockResolvedValue([entry]);
  expect(await interveningDispatches(db, from, to, maxSampleGap)).toEqual([+at]);
  expect(findMany.mock.calls[0][0].where).toEqual({ promptVersion: entry.promptVersion,
    status: "COMPLETED", outcome: completedDispatch, startedAt: { gt: new Date(from), lt: new Date(to) } });
  for (const invalid of [{completedAt:null},{runtimeVersion:null},{runtimeVersion:"pending"},
    {id:"course-assignment"},{completedAt:new Date(+at+1)}]) {
    findMany.mockResolvedValue([{...entry,...invalid}]);
    expect(await interveningDispatches(db, from, to, maxSampleGap)).toEqual([]);
  }
  findMany.mockResolvedValue([entry]);
  expect(await interveningDispatches(db, +at, to+600000, maxSampleGap)).toEqual([]);
  findMany.mockResolvedValue(Array(5).fill(entry));
  expect(await interveningDispatches(db, from, to, maxSampleGap)).toEqual([]);
});
it("never certifies a paused, failed, partial or unrelated cycle", async () => {
  const { db, createMany } = database();
  for (const change of [{desiredState:"PAUSED" as const},{workerKey:"other"},{lastCompletedAt:null},
    {lastOutcome:"course_dispatch_failed"},{lastOutcome:"outdoor_alert_dispatch_complete"}]) {
    await saveDispatchCompletion(db, {...worker,...change}, sha);
  }
  await saveDispatchCompletion(db, worker, "development");
  expect(createMany).not.toHaveBeenCalled();
});
it("skips history reads for normal cadence and unprovable gaps", async () => {
  const { db, findMany } = database();
  for (const time of [from-1,from,from+maxSampleGap,from+2*maxSampleGap+1]) {
    expect(await interveningDispatches(db, from, time, maxSampleGap)).toEqual([]);
  }
  expect(findMany).not.toHaveBeenCalled();
});
