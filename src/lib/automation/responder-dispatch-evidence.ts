import type { AutomationWorkerState, Prisma } from "@prisma/client";

type Store = Pick<Prisma.TransactionClient, "automationRun">;
const version = "responder-dispatch-completed-v1";
export const completedDispatch = "all_courses_dispatch_complete";
const receiptId = (at: Date) => version + "-" + at.getTime();
const release = /^[0-9a-f]{40}$/;

// The latest worker row is overwritten by the next dispatch. Keep the exact
// completion time also on quiet cycles when no assignment was created.
export async function saveDispatchCompletion(db: Store, worker: Pick<AutomationWorkerState,
  "workerKey" | "desiredState" | "lastOutcome" | "lastCompletedAt">, sha: string, ownerThreadId?: string) {
  const at = worker.lastCompletedAt;
  if (!at || worker.workerKey !== "course-support-responder" || worker.desiredState !== "ACTIVE" ||
      worker.lastOutcome !== completedDispatch || !release.test(sha)) return;
  await db.automationRun.createMany({ skipDuplicates: true, data: [{
    id: receiptId(at), promptVersion: version, runtimeVersion: sha,
    ...(ownerThreadId ? { ownerThreadId } : {}),
    startedAt: at, completedAt: at, status: "COMPLETED", outcome: completedDispatch,
  }] });
}

// A report can see the previous dispatch just before this cycle finishes,
// then see the next dispatch before the next report. Look only between the
// observed endpoints. An assignment, heartbeat or partial plan is insufficient.
export async function interveningDispatches(db: Store, from: number, to: number, maxGap: number) {
  if (!(from > 0 && to - from > maxGap && to - from <= 2 * maxGap)) return [];
  const rows = await db.automationRun.findMany({
    where: { promptVersion: version, status: "COMPLETED", outcome: completedDispatch,
      startedAt: { gt: new Date(from), lt: new Date(to) } },
    select: { id: true, runtimeVersion: true, startedAt: true, completedAt: true },
    orderBy: { startedAt: "asc" }, take: 5,
  });
  if (rows.length > 4 || rows.some(r => !r.completedAt || +r.completedAt !== +r.startedAt ||
      +r.startedAt <= from || +r.startedAt >= to || r.id !== receiptId(r.startedAt) ||
      !release.test(r.runtimeVersion ?? ""))) return [];
  return rows.map(r => +r.startedAt);
}
