import { setTimeout as delay } from "node:timers/promises";

/** Wait only for a confirmed read-only mutex denial. The successful claim
 * itself extends the lease. Never run a renewal concurrently with that write
 * or its returned expiry and revision may already be stale. */
export async function waitForCourseSupportPathAdmission<T>(attempt: () => Promise<T>, input: {
  signal?: AbortSignal; budgetMs?: number; now?: () => number;
  heartbeat?: { intervalMs: number; renew: () => Promise<void> };
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
} = {}): Promise<T> {
  const now = input.now ?? (() => performance.now());
  const budget = input.budgetMs ?? 20 * 60_000;
  if (!Number.isFinite(budget) || budget < 0 || budget > 20 * 60_000) throw Error("Invalid implementation-admission wait budget.");
  const heartbeat = input.heartbeat;
  if (heartbeat && (!Number.isInteger(heartbeat.intervalMs) || heartbeat.intervalMs < 1))
    throw Error("Course-support heartbeat interval must be positive.");
  input.signal?.throwIfAborted();
  let renewAt = now() + (heartbeat?.intervalMs ?? Infinity);
  if (heartbeat) await heartbeat.renew();
  const deadline = now() + budget;
  const wait = input.wait ?? ((ms, signal) => delay(ms, undefined, { signal }));
  for (;;) {
    input.signal?.throwIfAborted();
    const result = await attempt();
    const value = result as Record<string, unknown> | null;
    if (value?.outcome !== "deferred_busy" || value.pathRecorded !== false ||
        !["EXCLUSIVE_IMPLEMENTATION_AUTHORITY_HELD", "WRITER_TRANSITION_LANE_BUSY"].includes(String(value.reasonCode))) return result;
    const denied = now();
    if (denied >= deadline) return result;
    const retryAt = Math.min(deadline, denied + 30_000);
    // Split a long wait around renewal. Keep both schedules anchored to
    // their own start times even when a writer or heartbeat is slow.
    for (;;) {
      input.signal?.throwIfAborted();
      const at = now();
      if (at > deadline) return result;
      if (heartbeat && at >= renewAt) {
        if (at >= deadline) return result;
        renewAt = at + heartbeat.intervalMs;
        await heartbeat.renew();
        continue;
      }
      if (at >= retryAt) break;
      await wait(Math.min(retryAt, renewAt) - at, input.signal);
    }
  }
}
