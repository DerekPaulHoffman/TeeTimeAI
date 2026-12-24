// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSimulatorBrowserRequestQueue } from "./simulator-browser-request-queue";

afterEach(() => vi.useRealTimers());
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };

describe("interactive browser request capacity", () => {
  it("rechecks capacity before the next asset when one slow read spends the turn", async () => {
    vi.useFakeTimers();
    const origin = "https://clients.mindbodyonline.com";
    let leases = 0;
    const queue = createSimulatorBrowserRequestQueue(async (_host, work) => {
      leases++;
      return { acquired: true, value: await work() };
    }, new AbortController().signal);
    const slow = queue.run("host", async () => {
      await Promise.resolve();
      vi.setSystemTime(Date.now() + 1500);
      return leases;
    }, undefined, origin);
    const next = queue.run("host", async () => leases, undefined, origin);
    expect(await Promise.all([slow, next])).toEqual([1, 2]);
    await queue.waitForIdle();
    queue.dispose();
  });
  it("keeps up to four queued same-origin assets serial without passing a data read or another origin", async () => {
    const controller = new AbortController();
    let turns = 0, active = 0;
    const queue = createSimulatorBrowserRequestQueue(async (_host, work) => {
      turns++;
      return { acquired: true, value: await work() };
    }, controller.signal);
    const read = (origin?: string) => queue.run("shared", async () => {
      expect(++active).toBe(1);
      await Promise.resolve();
      active--;
      return turns;
    }, undefined, origin);
    const a = "https://assets.example.org";
    const b = "https://scripts.example.org";
    expect(await Promise.all([read(a), read(a), read(a), read(a), read(a), read(), read(a), read(b), read(b)]))
      .toEqual([1, 1, 1, 1, 2, 3, 4, 5, 5]);
    await queue.waitForIdle();
    queue.dispose();
  });

  it("rejects the entire asset batch if releasing its lease fails and never replays it", async () => {
    const controller = new AbortController();
    const queue = createSimulatorBrowserRequestQueue(async (_host, work) => {
      await work();
      throw new Error("lease lost");
    }, controller.signal);
    const load = vi.fn(async () => "body");
    const tasks = [1, 2].map(() => queue.run("cdn", load, undefined, "https://cdn.test"));
    await Promise.all(tasks.map(task => expect(task).rejects.toThrow("lease lost")));
    expect(load).toHaveBeenCalledTimes(2);
    queue.dispose();
  });

  it("does not run a canceled asset while another asset holds the lease", async () => {
    const controller = new AbortController(), retired = new AbortController();
    const queue = createSimulatorBrowserRequestQueue(async (_host, work) =>
      ({ acquired: true, value: await work() }), controller.signal);
    const first = queue.run("cdn", async () => 1, undefined, "https://cdn.test");
    const load = vi.fn(async () => 2);
    const canceled = queue.run("cdn", load, retired.signal, "https://cdn.test");
    retired.abort(new Error("retired document"));
    await Promise.all([expect(canceled).rejects.toThrow("retired document"), expect(first).resolves.toBe(1)]);
    expect(load).not.toHaveBeenCalled();
    queue.dispose();
  });

  it("does not finish browser shutdown until an observed response's durable lease is released", async () => {
    const controller = new AbortController(), observed = deferred(), release = deferred();
    let occupied = 0;
    const queue = createSimulatorBrowserRequestQueue(async (_host, run) => {
      occupied++;
      try { const value = await run(); await release.promise; return { acquired: true as const, value }; }
      finally { occupied--; }
    }, controller.signal);
    const result = expect(queue.run("public.test", async () => { observed.resolve(); return "body already read"; }))
      .rejects.toThrow("browser closed");
    await observed.promise;
    controller.abort(new Error("browser closed")); queue.dispose();
    let finished = false;
    const shutdown = queue.waitForIdle().then(() => { finished = true; });
    await Promise.resolve();
    expect(finished).toBe(false); expect(occupied).toBe(1);
    release.resolve(); await shutdown; await result;
    expect(occupied).toBe(0); expect(finished).toBe(true);
    await expect(queue.waitForIdle()).resolves.toBeUndefined();
  });

  it("serializes a host while allowing a second host and never exceeds two active lanes", async () => {
    const controller = new AbortController();
    const release = deferred();
    const starts: string[] = [];
    let active = 0, maximum = 0;
    const lease = async <T>(host: string, work: () => Promise<T>) => {
      starts.push(host); active++; maximum = Math.max(maximum, active);
      try { return { acquired: true as const, value: await work() }; } finally { active--; }
    };
    const queue = createSimulatorBrowserRequestQueue(lease, controller.signal);
    try {
      const first = queue.run("same.test", async () => { await release.promise; return 1; });
      const second = queue.run("same.test", async () => 2);
      const other = queue.run("other.test", async () => { await release.promise; return 3; });
      const thirdHost = queue.run("third.test", async () => 4);
      expect(starts).toEqual(["same.test", "other.test"]);
      release.resolve();
      expect(await Promise.all([first, second, other, thirdHost])).toEqual([1, 2, 3, 4]);
      expect(starts.filter(host => host === "same.test")).toHaveLength(2);
      expect(maximum).toBe(2);
    } finally { controller.abort(); queue.dispose(); }
  });

  it("waits for external capacity without executing or replaying provider I/O", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let available = false;
    const work = vi.fn(async () => "calendar");
    const lease = vi.fn(async <T>(_host: string, run: () => Promise<T>) => available
      ? { acquired: true as const, value: await run() } : { acquired: false as const });
    const queue = createSimulatorBrowserRequestQueue(lease, controller.signal);
    try {
      const result = queue.run("same.test", work);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(work).not.toHaveBeenCalled();
      available = true;
      await vi.advanceTimersByTimeAsync(500);
      expect(await result).toBe("calendar");
      expect(work).toHaveBeenCalledOnce();
    } finally { controller.abort(); queue.dispose(); }
  });

  it("cancels queued and capacity-waiting work without starting another request", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const work = vi.fn(async () => "must not run");
    const lease = vi.fn(async () => ({ acquired: false as const }));
    const queue = createSimulatorBrowserRequestQueue(lease, controller.signal);
    try {
      const first = expect(queue.run("same.test", work)).rejects.toThrow("original deadline");
      const second = expect(queue.run("same.test", work)).rejects.toThrow("original deadline");
      await vi.advanceTimersByTimeAsync(0);
      controller.abort(new Error("original deadline"));
      await Promise.all([first, second]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(lease).toHaveBeenCalledOnce();
      expect(work).not.toHaveBeenCalled();
    } finally { queue.dispose(); }
  });

  it("does not start network work when cancellation occurs during lease acquisition", async () => {
    const controller = new AbortController();
    const work = vi.fn(async () => "must not run");
    const lease = async <T>(_host: string, run: () => Promise<T>) => {
      controller.abort(new Error("owner stopped"));
      return { acquired: true as const, value: await run() };
    };
    const queue = createSimulatorBrowserRequestQueue(lease, controller.signal);
    try {
      await expect(queue.run("same.test", work)).rejects.toThrow("owner stopped");
      expect(work).not.toHaveBeenCalled();
    } finally { queue.dispose(); }
  });

  it("cancels only a retired document's queued work and preserves current peers and the original session signal", async () => {
    const session = new AbortController(), old = new AbortController(), release = deferred();
    const work = vi.fn(async () => "retired must not dispatch");
    const queue = createSimulatorBrowserRequestQueue(async (_host, run) => ({ acquired: true as const, value: await run() }), session.signal);
    try {
      const holding = queue.run("same.test", async () => { await release.promise; return "old terminal ACK"; });
      const retired = expect(queue.run("same.test", work, old.signal)).rejects.toThrow("retired document");
      const current = queue.run("same.test", async () => "new document");
      old.abort(new Error("retired document")); release.resolve();
      await expect(holding).resolves.toBe("old terminal ACK"); await retired;
      await expect(current).resolves.toBe("new document");
      expect(work).not.toHaveBeenCalled(); expect(session.signal.aborted).toBe(false);
    } finally { session.abort(); queue.dispose(); }
  });

  it("checks exact request cancellation after real lease acquisition before dispatch", async () => {
    const session = new AbortController(), old = new AbortController(), work = vi.fn();
    const queue = createSimulatorBrowserRequestQueue(async (_host, run) => {
      old.abort(new Error("terminal old read")); return { acquired: true as const, value: await run() };
    }, session.signal);
    try { await expect(queue.run("same.test", work, old.signal)).rejects.toThrow("terminal old read"); expect(work).not.toHaveBeenCalled(); }
    finally { session.abort(); queue.dispose(); }
  });
});
