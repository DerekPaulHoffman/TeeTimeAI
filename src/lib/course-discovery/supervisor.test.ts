// @vitest-environment node
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCourseDiscoveryClient } from "../../../scripts/automation/course-discovery-client.mjs";
import { isSafeRecipeUrl, SERVER_DOCUMENT_SELECTOR_MESSAGE } from "./recipe";
import { createCourseDiscoverySupervisor, discoveryWorkDeadline, validateClaimedDiscoveryJob, validateClaimedRecipeExecution, DISCOVERY_SUPERVISOR_WATCHDOG_MS } from "../../../scripts/automation/course-discovery-supervisor.mjs";
import { cleanupDiscoveryDirectory, createDiscoveryBrowser, createDiscoveryProcess, createDiscoverySnapshotCompactor, DISCOVERY_BROWSER_INPUT_SCHEMA, DISCOVERY_TOOLS, discoveryProcessEnvironment, prepareDiscoveryModelCatalog, readDiscoveryControllerCheckpoint, restrictedModelCatalog, runCourseDiscoveryWorker, verifyDiscoveryCandidate } from "../../../scripts/automation/course-discovery-worker.mjs";

afterEach(() => { vi.useRealTimers(); });
const now = new Date("2026-10-20T14:00:00Z").getTime();
const workerWorkDeadline = new Date(now + 12 * 60_000).toISOString();
const job = (id = "job-1") => ({ id, leaseToken: "private-lease-value", attempts: 1,
  firstPickedUpAt: new Date(now).toISOString(),
  deadlineAt: new Date(now + 15 * 60_000).toISOString(),
  request: { target: { courseId: "c1", kind: "OUTDOOR" }, identity: { name: "Public golf" }, input: { date: "2026-10-22" } },
});
const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const untilCancelled = ({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
  signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});

describe("supervisor watchdog", () => {
  it.each(["next", "nextExecution", "nextCalendar", "prepareWorker"])("stops admissions instead of overlapping a hung %s", async stage => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const pending = deferred(), onFatal = vi.fn(), onEvent = vi.fn(), startWorker = vi.fn();
    let signal: AbortSignal | undefined;
    const client = {
      next: vi.fn(async (_worker?: string, requestSignal?: AbortSignal) => {
        if (stage === "next") { signal = requestSignal; return pending.promise; }
        return { job: null };
      }),
      nextExecution: vi.fn(async (_worker?: string, requestSignal?: AbortSignal) => {
        if (stage === "nextExecution") { signal = requestSignal; return pending.promise; }
        return { job: null };
      }),
      nextCalendar: vi.fn(async (requestSignal?: AbortSignal) => {
        if (stage === "nextCalendar") { signal = requestSignal; return pending.promise; }
        return { job: null };
      }),
    };
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker, onFatal, onEvent,
      executeRecipe: vi.fn(), readCalendar: vi.fn(), runtimeVersion: "a".repeat(40),
      prepareWorker: stage === "prepareWorker" ? () => pending.promise : undefined });
    const started = supervisor.start();
    await vi.advanceTimersByTimeAsync(DISCOVERY_SUPERVISOR_WATCHDOG_MS - 1);
    expect(onFatal).not.toHaveBeenCalled();
    const calls = client[stage as "next" | "nextExecution" | "nextCalendar"]?.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1); await started;
    expect(onFatal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "DISCOVERY_POLL_WATCHDOG_EXPIRED" }));
    if (signal) expect(signal.aborted).toBe(true);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "poll_completed" }));
    // A late claim or late preparation cannot resurrect the stopped process.
    pending.resolve({ job: job("late-job") });
    await vi.advanceTimersByTimeAsync(DISCOVERY_SUPERVISOR_WATCHDOG_MS);
    await supervisor.tick(); await supervisor.stop();
    expect(startWorker).not.toHaveBeenCalled();
    if (calls !== undefined) expect(client[stage as "next" | "nextExecution" | "nextCalendar"]).toHaveBeenCalledTimes(calls);
    expect(onFatal).toHaveBeenCalledOnce();
  });

  it.each(["read", "result"])("bounds a hung calendar %s without admitting its replacement", async stage => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const pending = deferred(), onFatal = vi.fn(), signals: AbortSignal[] = [];
    const client = { next: vi.fn(async () => ({ job: null })), nextCalendar: vi.fn(async () => ({ job: { id: "calendar" } })),
      calendarResult: vi.fn(async (_job: unknown, _result: unknown, signal: AbortSignal) => {
        signals.push(signal); if (stage === "result") await pending.promise;
      }) };
    const readCalendar = vi.fn(async (_job: unknown, signal: AbortSignal) => {
      signals.push(signal); return stage === "read" ? pending.promise : { available: [] };
    });
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker: vi.fn(), readCalendar, onFatal, runtimeVersion: "a".repeat(40) });
    await supervisor.start();
    await vi.advanceTimersByTimeAsync(DISCOVERY_SUPERVISOR_WATCHDOG_MS);
    expect(onFatal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "DISCOVERY_CALENDAR_WATCHDOG_EXPIRED" }));
    expect(signals.every(signal => signal.aborted)).toBe(true);
    pending.resolve({ available: [] });
    await vi.advanceTimersByTimeAsync(DISCOVERY_SUPERVISOR_WATCHDOG_MS);
    await supervisor.tick(); await supervisor.stop();
    expect(client.nextCalendar).toHaveBeenCalledOnce();
    expect(readCalendar).toHaveBeenCalledOnce();
    expect(client.calendarResult).toHaveBeenCalledTimes(stage === "result" ? 1 : 0);
    expect(onFatal).toHaveBeenCalledOnce();
  });

  it("cancels a hung poll on shutdown without requiring the watchdog", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const onFatal = vi.fn(), pending = deferred();
    const supervisor = createCourseDiscoverySupervisor({ client: { next: () => pending.promise }, startWorker: vi.fn(), onFatal });
    const started = supervisor.start();
    await vi.advanceTimersByTimeAsync(1);
    await supervisor.stop(); await started;
    await vi.advanceTimersByTimeAsync(DISCOVERY_SUPERVISOR_WATCHDOG_MS);
    expect(onFatal).not.toHaveBeenCalled();
  });

  it("keeps owned work heartbeating until a poll timeout aborts every active worker", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const pending = deferred(), onFatal = vi.fn(), onEvent = vi.fn();
    let workerSignal: AbortSignal | undefined;
    const client = { next: vi.fn().mockResolvedValueOnce({ job: job() }).mockImplementation(() => pending.promise),
      heartbeat: vi.fn(async () => ({})), fail: vi.fn() };
    const supervisor = createCourseDiscoverySupervisor({ client, onFatal, onEvent,
      startWorker: ({ signal }: { signal: AbortSignal }) => { workerSignal = signal; return untilCancelled({ signal }); } });
    const started = supervisor.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(client.heartbeat).toHaveBeenCalled(); expect(workerSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(DISCOVERY_SUPERVISOR_WATCHDOG_MS - 60_000);
    await started; await supervisor.stop();
    expect(workerSignal?.aborted).toBe(true);
    expect(onFatal).toHaveBeenCalledOnce(); expect(client.fail).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ event: "activated" }));
  });
});

describe("controller resource guard retry disposition", () => {
  it.each(["DISCOVERY_NATIVE_TRANSPORT_FATAL", "DISCOVERY_GENERIC_BUDGET_EXHAUSTED"])("does not request a second model attempt after %s", async code => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const assigned = job("guarded-job"); let initial = true, retry = false;
    const client = { next: vi.fn(async () => {
      if (initial) { initial = false; return { job: assigned }; }
      if (retry) { retry = false; return { job: { ...assigned, attempts: 2 } }; }
      return { job: null };
    }), heartbeat: vi.fn(async () => ({})), fail: vi.fn(async (_id, _lease, _reason, retryable) => { retry = retryable; }) };
    const startWorker = vi.fn(async () => { throw Object.assign(Error(code), { code }); });
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(1);
    expect(client.fail).toHaveBeenCalledWith(assigned.id, assigned.leaseToken, "TOOL_FAILURE", false);
    await supervisor.tick(); await vi.advanceTimersByTimeAsync(1);
    expect(startWorker).toHaveBeenCalledOnce(); expect(assigned.attempts).toBe(1);
    expect(assigned.firstPickedUpAt).toBe(new Date(now).toISOString());
    expect(assigned.deadlineAt).toBe(new Date(now + 900000).toISOString());
    await supervisor.stop();
  });
});

describe("course discovery client authority", () => {
  it("signs a selected replay duration as part of the exact candidate body", async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const client = createCourseDiscoveryClient({ baseUrl: "https://example.com", deviceToken: "test-only-device-token", now: () => now, fetchImpl });
    await client.candidate("job-1", "lease", {}, undefined, undefined, 55);
    const [, options] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse(options.body as string)).toEqual({ leaseToken: "lease", recipe: {}, verificationDurationMinutes: 55 });
    const signature = createHmac("sha256", "test-only-device-token")
      .update(`POST\n/api/course-discovery/jobs/job-1/candidate\n${now}\n${options.body}`).digest("hex");
    expect(options.headers).toMatchObject({ "x-local-reader-signature": signature });
  });
  it("signs the exact method, route, timestamp and body without disclosing the device token", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"job":null}'));
    const client = createCourseDiscoveryClient({ baseUrl: "https://example.com", deviceToken: " secret-device-token ", now: () => now, fetchImpl });
    await client.next("worker-1");
    const [, options] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    const timestamp = String(now);
    const expected = createHmac("sha256", "secret-device-token").update(`POST\n/api/course-discovery/jobs/next\n${timestamp}\n${options.body}`).digest("hex");
    expect(options.headers).toMatchObject({ "x-local-reader-timestamp": timestamp, "x-local-reader-signature": expected });
    expect(JSON.stringify(options)).not.toContain("secret-device-token");
    expect(options.redirect).toBe("error");
  });

  it("rejects remote cleartext origins and hides backend error bodies", async () => {
    expect(() => createCourseDiscoveryClient({ baseUrl: "http://example.com", deviceToken: "long-device-token" })).toThrow("INVALID_DISCOVERY_ORIGIN");
    const client = createCourseDiscoveryClient({ baseUrl: "https://example.com", deviceToken: "long-device-token",
      fetchImpl: async () => new Response("secret internal error", { status: 409 }) });
    await expect(client.heartbeat("job-1", "lease")).rejects.toMatchObject({ code: "DISCOVERY_LEASE_REJECTED", status: 409 });
  });

  it("passes a fixed transport only to the trusted browser helper", () => {
    const client = createCourseDiscoveryClient({ baseUrl: "http://127.0.0.1:3000", deviceToken: "long-device-token", browserTransport: "NATIVE_CHROME" });
    expect(client.helperEnvironment("discovery", job())).toMatchObject({ COURSE_DISCOVERY_BROWSER_TRANSPORT: "NATIVE_CHROME" });
    expect(() => createCourseDiscoveryClient({ baseUrl: "http://127.0.0.1:3000", deviceToken: "long-device-token", browserTransport: "untrusted" })).toThrow("INVALID_DISCOVERY_BROWSER_TRANSPORT");
    expect(discoveryProcessEnvironment(client.helperEnvironment("discovery", job()))).toEqual({ TSX_DISABLE_CACHE: "1" });
  });
});

describe("browser snapshot progress", () => {
  it("publishes per-action required fields and opaque targets matching the fixed browser action contract", async () => {
    const { discoveryBrowserActionSchema } = await import("./browser-session");
    const uuid = "00000000-0000-4000-8000-000000000001";
    const examples = [
      { action: "open", url: "https://example.org/" }, { action: "inspect_adapter", url: "https://example.org/" },
      { action: "inspect", selector: "#calendar" }, { action: "observe" }, { action: "click", target: uuid },
      { action: "select", target: uuid, option: "60" }, { action: "fill", target: uuid, text: "2026-10-23" },
      { action: "scroll", direction: "down" }, { action: "finish" },
    ];
    expect(DISCOVERY_TOOLS.find(tool => tool.name === "discovery_browser")?.inputSchema).toBe(DISCOVERY_BROWSER_INPUT_SCHEMA);
    expect(DISCOVERY_BROWSER_INPUT_SCHEMA.oneOf).toHaveLength(examples.length);
    for (const example of examples) {
      const branch = DISCOVERY_BROWSER_INPUT_SCHEMA.oneOf.find(item => item.properties.action.const === example.action)!;
      expect(branch.additionalProperties).toBe(false);
      expect([...branch.required].sort()).toEqual(Object.keys(example).sort());
      expect(Object.keys(branch.properties).sort()).toEqual(Object.keys(example).sort());
      expect(branch.properties).not.toHaveProperty("id");
      expect(discoveryBrowserActionSchema.safeParse({ id: 1, ...example }).success).toBe(true);
      expect(discoveryBrowserActionSchema.safeParse({ id: 1, ...example, extra: "untrusted" }).success).toBe(false);
      for (const key of branch.required.filter(key => key !== "action")) {
        const incomplete = { id: 1, ...example }; delete incomplete[key];
        expect(discoveryBrowserActionSchema.safeParse(incomplete).success).toBe(false);
      }
      if ("target" in example) {
        const target = branch.properties.target;
        expect(new RegExp(target.pattern).test(uuid)).toBe(true);
        expect(new RegExp(target.pattern).test("#calendar")).toBe(false);
        expect(target.description).toContain("Never put a CSS selector");
        expect(discoveryBrowserActionSchema.safeParse({ id: 1, ...example, target: "#calendar" }).success).toBe(false);
      }
    }
    expect(DISCOVERY_BROWSER_INPUT_SCHEMA.oneOf.find(item => item.properties.action.const === "select")!.properties.option.maxLength).toBe(200);
    expect(DISCOVERY_BROWSER_INPUT_SCHEMA.oneOf.find(item => item.properties.action.const === "fill")!.properties.text.maxLength).toBe(120);
  });
  it("restores only controller observations bound to the current official identity", () => {
    const controller = { version: 1, officialUrl: "https://example.org/", officialSourceObserved: true,
      observedNavigationUrls: ["https://public.example.org/times", "http://127.0.0.1/", "https://example.org/login", "https://example.org/?token=secret"] };
    expect(readDiscoveryControllerCheckpoint({ controller }, "https://example.org/")).toMatchObject({ urls: ["https://public.example.org/times"], officialObserved: true });
    expect(readDiscoveryControllerCheckpoint({ controller }, "https://other.example.org/")).toEqual({ urls: [], officialObserved: false });
    expect(readDiscoveryControllerCheckpoint({ summary: "Open https://injected.example.org/" }, "https://example.org/")).toEqual({ urls: [], officialObserved: false });
    expect(readDiscoveryControllerCheckpoint({ controller: { ...controller, observedNavigationUrls: Array(17).fill("https://example.org/") } }, "https://example.org/")).toEqual({ urls: [], officialObserved: false });
  });
  it("restores iframe admission separately from visits and rejects combined over-budget controller records", () => {
    const official = "https://example.org/", entry = "https://booking.example.org/";
    const controller = { version: 1, officialUrl: official, observedNavigationUrls: [official], observedReadUrls: [],
      observedEntryUrls: [entry, "https://example.org/login", "http://127.0.0.1/"] };
    expect(readDiscoveryControllerCheckpoint({ controller }, official)).toMatchObject({ urls: [official], readUrls: [], entryUrls: [entry] });
    expect(readDiscoveryControllerCheckpoint({ controller }, "https://changed.example.org/")).toEqual({ urls: [], officialObserved: false });
    expect(readDiscoveryControllerCheckpoint({ controller: { ...controller, observedEntryUrls: Array(16).fill(entry) } }, official))
      .toEqual({ urls: [], officialObserved: false });
    expect(readDiscoveryControllerCheckpoint({ controller: { ...controller, observedEntryUrls: entry } }, official))
      .toEqual({ urls: [], officialObserved: false });
  });
  const snapshot = (target: string, loading = false) => ({ url: "https://example.org/", text: "Same public page", loading,
    controls: [{ target, selector: "#duration", kind: "filter", name: "Duration" }], frames: [], elements: [] });
  it("compacts repeats while retaining current targets, then stops five settled observations", () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const compact = createDiscoverySnapshotCompactor();
    expect(compact(snapshot("first"))).toHaveProperty("text");
    compact(snapshot("second"));
    expect(compact({ ...snapshot("third"), navigationElapsedMs: 1234, initialContentWaitMs: 345, pendingRequestCount: 0 }))
      .toMatchObject({ unchanged: true, controls: [{ target: "third" }], navigationElapsedMs: 1234, initialContentWaitMs: 345, pendingRequestCount: 0 });
    expect(compact(snapshot("fourth"))).not.toHaveProperty("text");
    vi.advanceTimersByTime(30_000);
    expect(() => compact(snapshot("fifth"))).toThrow("DISCOVERY_NO_BROWSER_PROGRESS");
  });
  it("allows repeated idle observations before the minimum settled wall time", () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const compact = createDiscoverySnapshotCompactor();
    for (let index = 0; index < 20; index++) compact(snapshot(String(index)));
    vi.advanceTimersByTime(29_999);
    expect(() => compact(snapshot("still-waiting"))).not.toThrow();
  });
  it("keeps recent sanitized request failures after compacting an unchanged page", () => {
    const compact = createDiscoverySnapshotCompactor();
    const state = { ...snapshot("first"), requestFailures: [{ reason: "UNSAFE_METHOD", resourceType: "fetch",
      url: "https://example.org/public-read?value=private", body: "private" }] };
    compact(state); compact(state);
    const result = compact(state);
    expect(result).toMatchObject({ unchanged: true, requestFailures: [{ reason: "UNSAFE_METHOD", resourceType: "fetch", url: "https://example.org/public-read" }] });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(compact({ ...state, requestFailures: [{ reason: "UNSAFE_REDIRECT", resourceType: "document" }] })).toHaveProperty("text");
  });
  it("delivers late response schema evidence and restarts the idle clock without changing the DOM", () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const compact = createDiscoverySnapshotCompactor();
    for (let index = 0; index < 4; index++) compact(snapshot(String(index)));
    vi.advanceTimersByTime(30_000);
    const response = { url: "https://example.org/calendar", status: 200, method: "GET", body: {}, schemaEvidence: { kind: "SAMPLED_SCHEMA_ONLY", fields: [] } };
    expect(compact({ ...snapshot("new-response"), responses: [response] })).toMatchObject({ responses: [response] });
    expect(compact(snapshot("still-current"))).toHaveProperty("text");
    for (let index = 0; index < 3; index++) compact(snapshot(String(index)));
    expect(() => compact(snapshot("same-time"))).not.toThrow();
    vi.advanceTimersByTime(30_000);
    expect(() => compact(snapshot("later"))).toThrow("DISCOVERY_NO_BROWSER_PROGRESS");
  });
  it("does not stop a pending load and resets when content changes", () => {
    const compact = createDiscoverySnapshotCompactor();
    for (let i = 0; i < 10; i++) expect(compact(snapshot(String(i), true))).toHaveProperty("text");
    for (let i = 0; i < 4; i++) compact(snapshot(String(i)));
    expect(compact({ ...snapshot("changed"), text: "New results" })).toHaveProperty("text", "New results");
  });
});

describe("bounded discovery supervisor", () => {
  it.each([2071, 2100, 2067, -2100])("accepts a valid server budget with %ims clock offset", offset => {
    const pickup = now + offset;
    const assigned = { ...job(), firstPickedUpAt: new Date(pickup).toISOString(), deadlineAt: new Date(pickup + 900_000).toISOString() };
    expect(validateClaimedDiscoveryJob(assigned, now)).toBe(assigned);
    expect(validateClaimedDiscoveryJob({ ...assigned, attempts: 2 }, now + 90_000).deadlineAt).toBe(assigned.deadlineAt);
    expect(discoveryWorkDeadline(assigned)).toBe(pickup + 720_000);
  });

  it("rejects malformed, extended or expired discovery budgets without granting a new deadline", () => {
    for (const assigned of [
      { ...job(), firstPickedUpAt: undefined }, { ...job(), firstPickedUpAt: "invalid" },
      { ...job(), deadlineAt: "invalid" }, { ...job(), deadlineAt: new Date(now + 900_001).toISOString() },
      { ...job(), firstPickedUpAt: new Date(now + 5001).toISOString(), deadlineAt: new Date(now + 905_001).toISOString() },
      { ...job(), firstPickedUpAt: new Date(now - 1000).toISOString(), deadlineAt: new Date(now).toISOString() },
      { ...job(), firstPickedUpAt: new Date(now + 1000).toISOString(), deadlineAt: new Date(now + 1000).toISOString() },
    ]) expect(() => validateClaimedDiscoveryJob(assigned, now)).toThrow("DISCOVERY_JOB_INVALID");
  });

  it("uses the saved-demand cutoff without rewriting the original pickup receipt", () => {
    const setupDeadlineAt = new Date(now + 65_000).toISOString();
    const assigned = { ...job(), setupDeadlineAt };
    expect(validateClaimedDiscoveryJob(assigned, now)).toBe(assigned);
    expect(discoveryWorkDeadline(assigned)).toBe(Date.parse(setupDeadlineAt));
    expect(Date.parse(assigned.deadlineAt) - Date.parse(assigned.firstPickedUpAt)).toBe(900_000);
    expect(() => validateClaimedDiscoveryJob(assigned, Date.parse(setupDeadlineAt))).toThrow("DISCOVERY_JOB_INVALID");
    expect(() => validateClaimedDiscoveryJob({ ...assigned, setupDeadlineAt: "invalid" }, now)).toThrow("DISCOVERY_JOB_INVALID");
  });

  it("allows bounded clock offset for warm execution while rejecting expired or overlong work", () => {
    const warm = { id: "warm", leaseToken: "lease", recipe: {}, input: {}, deadlineAt: new Date(now + 182_100).toISOString() };
    expect(validateClaimedRecipeExecution(warm, now)).toBe(warm);
    expect(warm.deadlineAt).toBe(new Date(now + 182_100).toISOString());
    for (const deadline of [now, now - 1, now + 185_001]) {
      expect(() => validateClaimedRecipeExecution({ ...warm, deadlineAt: new Date(deadline).toISOString() }, now)).toThrow("DISCOVERY_EXECUTION_INVALID");
    }
    expect(() => validateClaimedRecipeExecution({ ...warm, deadlineAt: "invalid" }, now)).toThrow("DISCOVERY_EXECUTION_INVALID");
  });

  it("does not claim cold work until a required model snapshot is available", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    let catalog = { models: [{ slug: "other-model" }] };
    const read = vi.fn(() => JSON.stringify(catalog));
    const prepareWorker = vi.fn(() => prepareDiscoveryModelCatalog({ read }));
    const client = { next: vi.fn(async () => ({ job: null })), nextExecution: vi.fn(async () => ({ job: null })), fail: vi.fn() };
    const startWorker = vi.fn();
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker, prepareWorker, executeRecipe: vi.fn() });
    await supervisor.start();
    expect(client.next).not.toHaveBeenCalled(); expect(startWorker).not.toHaveBeenCalled(); expect(client.fail).not.toHaveBeenCalled();
    catalog = { models: [{ slug: "gpt-6.3-astra" }] };
    await supervisor.tick(); await supervisor.tick();
    expect(client.next).toHaveBeenCalledTimes(2);
    expect(prepareWorker).toHaveBeenCalledTimes(2); // One failed read, one successful immutable snapshot.
    await supervisor.stop();
  });

  it("keeps independent calendars running when the Astra client cannot start", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const client = { nextCalendar: vi.fn(async () => ({ job: null })), next: vi.fn() };
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker: vi.fn(), readCalendar: vi.fn(),
      runtimeVersion: "a".repeat(40), prepareWorker: () => { throw new Error("ASTRA_DESKTOP_CLIENT_REQUIRED"); } });
    await supervisor.tick();
    expect(client.nextCalendar).toHaveBeenCalledOnce();
    expect(client.next).not.toHaveBeenCalled();
    await supervisor.stop();
  });
  it("runs warm recipes even when cold model preparation fails, without burning a cold attempt", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const warm = { id: "warm", leaseToken: "lease", recipe: {}, input: {}, deadlineAt: new Date(now + 182_100).toISOString() };
    const client = { nextExecution: vi.fn().mockResolvedValueOnce({ job: warm }).mockResolvedValue({ job: null }),
      next: vi.fn(), executionResult: vi.fn(async () => ({})), fail: vi.fn() };
    const executeRecipe = vi.fn(async () => ({ status: "EMPTY", complete: true }));
    const prepareWorker = vi.fn(() => { throw new Error("DISCOVERY_MODEL_UNAVAILABLE"); });
    const supervisor = createCourseDiscoverySupervisor({ client, prepareWorker, startWorker: vi.fn(), executeRecipe });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(1);
    expect(executeRecipe).toHaveBeenCalledOnce(); expect(client.executionResult).toHaveBeenCalledOnce();
    expect(client.next).not.toHaveBeenCalled(); expect(client.fail).not.toHaveBeenCalled();
    await supervisor.stop();
  });

  it("reserves the last three minutes without changing the durable job deadline", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const earlier = { ...job(), firstPickedUpAt: new Date(now - 11 * 60_000 - 59_000).toISOString(), deadlineAt: new Date(now + 181_000).toISOString() };
    const expiredWork = { ...earlier, id: "expired-work", firstPickedUpAt: new Date(now - 12 * 60_000 - 1000).toISOString(), deadlineAt: new Date(now + 179_000).toISOString() };
    expect(discoveryWorkDeadline(earlier)).toBe(now + 1000);
    const pending = [earlier, expiredWork];
    const client = { next: vi.fn(async () => ({ job: pending.shift() ?? null })), heartbeat: vi.fn(async () => ({})), fail: vi.fn(async () => ({})) };
    const startWorker = vi.fn(untilCancelled);
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(1001);
    expect(startWorker).toHaveBeenCalledTimes(1);
    expect(startWorker.mock.calls[0][0]).toMatchObject({ job: { deadlineAt: earlier.deadlineAt }, workDeadlineAt: new Date(now + 1000).toISOString() });
    expect(client.fail).toHaveBeenCalledWith("expired-work", earlier.leaseToken, "DEADLINE", false);
    await supervisor.stop();
  });
  it("claims at most three jobs and heartbeats while every model remains pending", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    let count = 0;
    const client = { next: vi.fn(async () => ({ job: job(`job-${++count}`) })), heartbeat: vi.fn(async () => ({})), fail: vi.fn(async () => ({})) };
    const startWorker = vi.fn(untilCancelled);
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker });
    await supervisor.start();
    expect(startWorker).toHaveBeenCalledTimes(3);
    expect(supervisor.activeCount).toBe(3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.next).toHaveBeenCalledTimes(3);
    expect(client.heartbeat).toHaveBeenCalledTimes(6);
    await supervisor.stop();
    expect(client.fail).not.toHaveBeenCalled();
    expect(supervisor.activeCount).toBe(0);
  });

  it("aborts at the original absolute deadline and never grants a fresh fifteen minutes", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const original = { ...job(), firstPickedUpAt: new Date(now).toISOString(), deadlineAt: new Date(now + 20_000).toISOString(), attempts: 2 };
    const client = { next: vi.fn().mockResolvedValueOnce({ job: original }).mockResolvedValue({ job: null }), heartbeat: vi.fn(async () => ({})), fail: vi.fn(async () => ({})) };
    const startWorker = vi.fn(untilCancelled);
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker });
    await supervisor.start();
    await vi.advanceTimersByTimeAsync(20_001);
    expect(startWorker.mock.calls[0][0].signal.aborted).toBe(true);
    expect(client.fail).toHaveBeenCalledWith(original.id, original.leaseToken, "DEADLINE", false);
    await supervisor.stop();
    expect(() => validateClaimedDiscoveryJob({ ...job(), attempts: 3 }, now)).toThrow("DISCOVERY_JOB_INVALID");
  });

  it("drops a rejected lease without rebinding or marking a different owner's job failed", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const client = { next: vi.fn().mockResolvedValueOnce({ job: job() }).mockResolvedValue({ job: null }),
      heartbeat: vi.fn(async () => { throw Object.assign(new Error("conflict"), { status: 409 }); }), fail: vi.fn() };
    const startWorker = vi.fn(untilCancelled);
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker });
    await supervisor.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(startWorker.mock.calls[0][0].signal.aborted).toBe(true);
    expect(client.fail).not.toHaveBeenCalled();
    await supervisor.stop();
  });

  it("keeps a valid lease during a transient heartbeat failure then renews normally", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const assigned = { ...job(), leaseExpiresAt: new Date(now + 90_000).toISOString() };
    const heartbeat = vi.fn().mockRejectedValueOnce(Object.assign(new Error("unavailable"), { status: 503 }))
      .mockImplementation(async () => ({ job: { leaseExpiresAt: new Date(Date.now() + 90_000).toISOString() } }));
    const client = { next: vi.fn().mockResolvedValueOnce({ job: assigned }).mockResolvedValue({ job: null }), heartbeat, fail: vi.fn(async () => ({})) };
    const startWorker = vi.fn(untilCancelled);
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(30_000);
    expect(heartbeat).toHaveBeenCalledTimes(2);
    expect(startWorker.mock.calls[0][0].signal.aborted).toBe(false);
    await supervisor.stop();
  });

  it("stops at the last acknowledged lease expiry when all heartbeats fail", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const client = { next: vi.fn().mockResolvedValueOnce({ job: { ...job(), leaseExpiresAt: new Date(now + 31_000).toISOString() } }).mockResolvedValue({ job: null }),
      heartbeat: vi.fn(async () => { throw new Error("network"); }), fail: vi.fn() };
    const startWorker = vi.fn(untilCancelled);
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(31_001);
    expect(startWorker.mock.calls[0][0].signal.reason.code).toBe("DISCOVERY_LEASE_EXPIRED");
    expect(client.fail).not.toHaveBeenCalled();
    await supervisor.stop();
  });

  it("checks for waiting browser work after staggered starts and slot release without polling idle workers faster", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const warm = (id: string) => ({ job: { id, leaseToken: "lease", recipe: {}, input: {}, deadlineAt: new Date(now + 60_000).toISOString() } });
    const work = deferred(), second = deferred();
    const client = { nextExecution: vi.fn().mockResolvedValueOnce(warm("first")).mockResolvedValueOnce({ job: null })
      .mockResolvedValueOnce(warm("second")).mockResolvedValue({ job: null }),
      next: vi.fn(async () => ({ job: null })), executionResult: vi.fn(async () => ({})) };
    const executeRecipe = vi.fn().mockReturnValueOnce(work.promise).mockReturnValueOnce(second.promise);
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker: vi.fn(), executeRecipe });
    await supervisor.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(executeRecipe).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5500);
    expect(executeRecipe).toHaveBeenCalledTimes(2);
    const attempts = client.nextExecution.mock.calls.length;
    work.resolve({ status: "EMPTY", complete: true });
    await vi.advanceTimersByTimeAsync(501);
    expect(client.nextExecution).toHaveBeenCalledTimes(attempts + 1);
    expect(client.next).toHaveBeenCalledOnce();
    second.resolve({ status: "EMPTY", complete: true });
    await vi.advanceTimersByTimeAsync(501);
    const idle = client.nextExecution.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(client.nextExecution).toHaveBeenCalledTimes(idle);
    await supervisor.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.nextExecution).toHaveBeenCalledTimes(idle);
  });

  it("prioritizes warm recipes and never launches a model for them", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const warm = { id: "warm-1", leaseToken: "lease", recipe: {}, input: {}, deadlineAt: new Date(now + 60_000).toISOString() };
    const work = deferred();
    const client = { nextExecution: vi.fn().mockResolvedValueOnce({ job: warm }).mockResolvedValue({ job: null }),
      executionResult: vi.fn(async () => ({})), next: vi.fn(async () => ({ job: null })), heartbeat: vi.fn(), fail: vi.fn() };
    const startWorker = vi.fn();
    const executeRecipe = vi.fn(() => work.promise);
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker, executeRecipe });
    await supervisor.start();
    expect(executeRecipe).toHaveBeenCalledOnce(); expect(startWorker).not.toHaveBeenCalled();
    work.resolve({ status: "EMPTY", complete: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(client.executionResult).toHaveBeenCalledWith("warm-1", "lease", { status: "EMPTY", complete: true }, expect.any(AbortSignal));
    await supervisor.stop();
  });

  it("correlates failed model usage with the owned job and original deadline", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const firstPickedUpAt = new Date(now - 10_000).toISOString();
    const assigned = { ...job(), firstPickedUpAt, deadlineAt: new Date(Date.parse(firstPickedUpAt) + 900_000).toISOString() };
    const onEvent = vi.fn();
    const metrics = { model: "gpt-6.3-astra", tokenUsage: { totalTokens: 400 } };
    const error = Object.assign(new Error("failed"), { code: "DISCOVERY_NO_VERIFIED_RECIPE", discoveryMetrics: metrics });
    const client = { next: vi.fn().mockResolvedValueOnce({ job: assigned }).mockResolvedValue({ job: null }), heartbeat: vi.fn(), fail: vi.fn(async () => ({})) };
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker: async () => { throw error; }, onEvent });
    await supervisor.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "attempt_ended", jobId: assigned.id,
      kind: "discovery", firstPickedUpAt, deadlineAt: assigned.deadlineAt, completedAt: new Date(now).toISOString(), metrics }));
    await supervisor.stop();
  });

  it("keeps two-attempt transport compatibility while distinguishing exhausted unverified work in diagnostics", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const evidence = { code: "DISCOVERY_BROWSER_INCOMPLETE", details: { action: "inspect_adapter", requests: [],
      failure: { code: "ADAPTER_IDENTITY_MISMATCH", url: "https://venue.example/calendar?private=value" } } };
    const error = Object.assign(new Error("untrusted raw provider message"), { code: "DISCOVERY_NO_VERIFIED_RECIPE",
      discoveryDiagnostic: { code: "NO_VERIFIED_RECIPE", reason: "UNTRUSTED_REASON", evidence } });
    const assigned = { ...job(), attempts: 2 };
    const client = { next: vi.fn().mockResolvedValueOnce({ job: assigned }).mockResolvedValue({ job: null }), heartbeat: vi.fn(), fail: vi.fn(async () => ({})) };
    const onEvent = vi.fn();
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker: async () => { throw error; }, onEvent });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(1);
    expect(client.fail).toHaveBeenCalledExactlyOnceWith(assigned.id, assigned.leaseToken, "TOOL_FAILURE", true);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "attempt_ended", code: "DISCOVERY_NO_VERIFIED_RECIPE",
      diagnosticCode: "NO_VERIFIED_RECIPE", diagnosticReason: "ADAPTER_IDENTITY_MISMATCH", deadlineAt: assigned.deadlineAt }));
    expect(JSON.stringify(onEvent.mock.calls)).not.toMatch(/private|untrusted|UNTRUSTED_REASON/);
    expect(client.next).toHaveBeenCalledTimes(2);
    await supervisor.stop();
  });

  it.each([1, 2])("keeps an unverified limitation on the existing bounded retry path at attempt %i", async attempts => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const assigned = { ...job(), attempts };
    const failure = Object.assign(new Error("No recipe verified"), { code: "DISCOVERY_NO_VERIFIED_RECIPE", discoveryDiagnostic: {
      evidence: { code: "DISCOVERY_CAPABILITY_UNVERIFIED", details: { reason: "CAPABILITY_LIMITATION_UNVERIFIED" } } } });
    const client = { next: vi.fn().mockResolvedValueOnce({ job: assigned }).mockResolvedValue({ job: null }),
      heartbeat: vi.fn(), fail: vi.fn(async () => ({})) };
    const startWorker = vi.fn(async (options: unknown) => { expect(options).toMatchObject({ job: assigned }); throw failure; });
    const onEvent = vi.fn();
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker, onEvent });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(1);
    expect(client.fail).toHaveBeenCalledExactlyOnceWith(assigned.id, assigned.leaseToken, "TOOL_FAILURE", true);
    expect(startWorker).toHaveBeenCalledOnce();
    expect(startWorker.mock.calls[0][0]).toMatchObject({ job: assigned });
    expect(assigned.deadlineAt).toBe(new Date(now + 900_000).toISOString());
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "attempt_ended", deadlineAt: assigned.deadlineAt,
      diagnosticReason: "CAPABILITY_LIMITATION_UNVERIFIED" }));
    await supervisor.stop();
  });

  it("persists a controller-confirmed access failure without another attempt", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const client = { next: vi.fn().mockResolvedValueOnce({ job: job() }).mockResolvedValue({ job: null }), heartbeat: vi.fn(), fail: vi.fn(async () => ({})) };
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker: async () => { throw Object.assign(new Error("access"), { code: "DISCOVERY_ACCESS_REQUIRED" }); } });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(1);
    expect(client.fail).toHaveBeenCalledWith("job-1", "private-lease-value", "ACCESS_REQUIRED", false);
    await supervisor.stop();
  });
});

describe("first-attempt model overload cooldown", () => {
  const overloaded = (category: string | undefined = "serverOverloaded", code = "DISCOVERY_TURN_FAILED") =>
    Object.assign(new Error("provider details must remain private"), { code,
      discoveryMetrics: { tokenUsage: {}, modelFailure: { turnStatus: "failed", ...(category ? { errorCategory: category } : {}) } } });
  const stagehandFailure = () => Object.assign(Error("PRIVATE"), { code: "LOCAL_MODEL_TURN_FAILED", discoveryMetrics: {
    framework: "Stagehand", frameworkRole: "SOURCE_DISCOVERY_ONLY", sourceResumed: false,
    modelFailure: { turnStatus: "failed", errorCategory: "responseTooManyFailedAttempts", httpStatusCode: 429 } } });
  async function setup(assigned = job(), error = overloaded(), heartbeat = vi.fn(async () => ({ job: { leaseExpiresAt: new Date(Date.now() + 90_000).toISOString() } }))) {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const client = { next: vi.fn().mockResolvedValueOnce({ job: assigned }).mockResolvedValue({ job: null }), heartbeat, fail: vi.fn(async () => ({})) };
    const startWorker = vi.fn(async (options: { signal: AbortSignal }) => { expect(options.signal).toBeInstanceOf(AbortSignal); throw error; }), onEvent = vi.fn();
    const supervisor = createCourseDiscoverySupervisor({ client, startWorker, onEvent });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(0);
    return { supervisor, client, startWorker, onEvent, assigned, error };
  }
  it("delays only the existing retry for a current Stagehand failed turn with explicit transient HTTP429", async () => {
    const error = stagehandFailure();
    const f = await setup(job(), error), original = structuredClone(f.assigned);
    expect(f.client.fail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(44_999); expect(f.client.fail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(f.assigned.id, f.assigned.leaseToken, "TOOL_FAILURE", true);
    expect(f.client.heartbeat.mock.calls.length).toBeGreaterThanOrEqual(2); expect(f.startWorker).toHaveBeenCalledOnce();
    expect(f.assigned).toEqual(original); await f.supervisor.stop();
  });
  it.each(["resumed", "category", "status", "missingStatus", "turn", "framework", "role", "code", "attempt2"])
  ("does not delay an unbound or inapplicable Stagehand model failure: %s", async change => {
    const error = stagehandFailure();
    if (change === "resumed") error.discoveryMetrics.sourceResumed = true;
    if (change === "category") error.discoveryMetrics.modelFailure.errorCategory = "rateLimitExceeded";
    if (change === "status") error.discoveryMetrics.modelFailure.httpStatusCode = 400;
    if (change === "missingStatus") delete (error.discoveryMetrics.modelFailure as { httpStatusCode?: number }).httpStatusCode;
    if (change === "turn") error.discoveryMetrics.modelFailure.turnStatus = "inProgress";
    if (change === "framework") error.discoveryMetrics.framework = "other";
    if (change === "role") error.discoveryMetrics.frameworkRole = "other";
    if (change === "code") error.code = "STAGEHAND_SOURCE_REPORT_INVALID";
    const f = await setup({ ...job(), attempts: change === "attempt2" ? 2 : 1 }, error);
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(f.assigned.id, f.assigned.leaseToken, "TOOL_FAILURE", true);
    expect(f.startWorker).toHaveBeenCalledOnce(); await f.supervisor.stop();
  });
  it.each(["stop", "leaseRejected"])("preserves Stagehand cooldown cancellation on %s", async change => {
    const heartbeat = change === "leaseRejected" ? vi.fn(async () => { throw Object.assign(Error("lease"), { status: 409 }); }) :
      vi.fn(async () => ({ job: { leaseExpiresAt: new Date(Date.now() + 90_000).toISOString() } }));
    const f = await setup(job(), stagehandFailure(), heartbeat);
    await vi.advanceTimersByTimeAsync(change === "stop" ? 1000 : 15000);
    if (change === "stop") await f.supervisor.stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.client.fail).not.toHaveBeenCalled(); expect(f.startWorker).toHaveBeenCalledOnce();
    expect(f.supervisor.activeCount).toBe(0); await f.supervisor.stop();
  });
  it("clips a late Stagehand cooldown to the immutable source ceiling without queuing a doomed second source attempt", async () => {
    const assigned = { ...job(), firstPickedUpAt: new Date(now - 230000).toISOString(), deadlineAt: new Date(now + 670000).toISOString() };
    const f = await setup(assigned, stagehandFailure()), original = structuredClone(assigned);
    await vi.advanceTimersByTimeAsync(9999); expect(f.client.fail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(assigned.id, assigned.leaseToken, "TOOL_FAILURE", false);
    expect(f.onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "attempt_ended", code: "STAGEHAND_SOURCE_BUDGET_EXHAUSTED",
      metrics: expect.objectContaining({ modelFailure: { turnStatus: "failed", errorCategory: "responseTooManyFailedAttempts", httpStatusCode: 429 } }) }));
    await vi.advanceTimersByTimeAsync(60000); expect(f.startWorker).toHaveBeenCalledOnce(); expect(assigned).toEqual(original);
    await f.supervisor.stop();
  });
  it("does not queue a second attempt when the worker directly reports the exhausted shared source budget", async () => {
    const error = Object.assign(stagehandFailure(), { code: "STAGEHAND_SOURCE_BUDGET_EXHAUSTED" }), f = await setup(job(), error);
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(f.assigned.id, f.assigned.leaseToken, "TOOL_FAILURE", false);
    await vi.advanceTimersByTimeAsync(60000); expect(f.startWorker).toHaveBeenCalledOnce(); await f.supervisor.stop();
  });
  it("retains lease heartbeats for 45 seconds before the ordinary first-attempt failure is queued", async () => {
    const assigned = { ...job(), leaseExpiresAt: new Date(now + 31_000).toISOString() }, original = structuredClone(assigned);
    const f = await setup(assigned);
    expect(f.client.fail).not.toHaveBeenCalled(); expect(f.supervisor.activeCount).toBe(1);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(f.client.fail).not.toHaveBeenCalled(); expect(f.startWorker).toHaveBeenCalledOnce();
    expect(f.client.heartbeat.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(f.startWorker.mock.calls[0][0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(assigned.id, assigned.leaseToken, "TOOL_FAILURE", true);
    expect(f.supervisor.activeCount).toBe(0); expect(assigned).toEqual(original);
    expect(f.onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "attempt_ended", completedAt: new Date(now + 45_000).toISOString(),
      deadlineAt: original.deadlineAt, metrics: { tokenUsage: {}, modelFailure: { turnStatus: "failed", errorCategory: "serverOverloaded" } } }));
    await f.supervisor.stop();
  });
  it("does not delay or create another model turn on the second allowed attempt", async () => {
    const f = await setup({ ...job(), attempts: 2 });
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(f.assigned.id, f.assigned.leaseToken, "TOOL_FAILURE", true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.startWorker).toHaveBeenCalledOnce(); expect(f.client.fail).toHaveBeenCalledOnce();
    expect(() => validateClaimedDiscoveryJob({ ...job(), attempts: 3 }, now)).toThrow("DISCOVERY_JOB_INVALID");
    await f.supervisor.stop();
  });
  it("retains the exact bounded generic tool reply trace after an unsupported checkpoint without page data", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-tool-trace-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const checkpoint = vi.fn(async () => ({})), replies: Array<{ result: { contentItems: Array<{ text: string }> } }> = [];
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          for (const [index, [tool, args]] of [
            ["discovery_browser", { action: "observe" }], ["discovery_browser", { action: "inspect", selector: "#PRIVATE_SELECTOR" }],
            ["discovery_recipe_schema", { engine: "BROWSER_DOM" }], ["discovery_checkpoint", { summary: "PRIVATE_SUMMARY", outcome: "UNSUPPORTED" }],
          ].entries()) await options.onMessage({ id: index + 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, reply => replies.push(reply));
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      const failure = await runCourseDiscoveryWorker({ job: job(), client: { helperEnvironment: () => ({}), checkpoint }, cwd: process.cwd(), sourceHome,
        recipeSchema: { oneOf: [{ type: "object", required: ["engine"], properties: { engine: { const: "BROWSER_DOM" } } }] }, resolveCli: () => "fake-codex", processFactory,
        browserFactory: () => ({ close: async () => {}, request: async action => {
          if (action.action === "inspect") throw Object.assign(new Error("PRIVATE_ERROR_BODY"), { code: "STALE_OR_UNKNOWN_ELEMENT",
            details: { browserDiagnostics: { staleControlReason: "CONTROL_SIGNATURE_CHANGED", selector: "#PRIVATE_SELECTOR" } } });
          return { url: "https://example.org/", text: "PRIVATE_PAGE é😀".repeat(3000), controls: [] };
        } }) }).catch(error => error);
      expect(failure.code).toBe("DISCOVERY_NO_VERIFIED_RECIPE");
      expect(failure.discoveryMetrics.genericBudget.toolOperations).toBe(4);
      const trace = failure.discoveryMetrics.genericToolTrace;
      expect(trace.lostEntries).toBe(0); expect(trace.entries.map(entry => [entry.action, entry.status])).toEqual([
        ["BROWSER_OBSERVE", "SUCCESS"], ["BROWSER_INSPECT", "ERROR"], ["SCHEMA", "SUCCESS"], ["CHECKPOINT", "SUCCESS"],
      ]);
      expect(trace.entries[0].previewOmitted).toBe(true);
      expect(trace.entries[1].errorCode).toBe("STALE_OR_UNKNOWN_ELEMENT"); expect(trace.entries[2].schemaEngine).toBe("BROWSER_DOM");
      expect(trace.entries.map(entry => entry.modelPreviewBytes)).toEqual(replies.map(reply => Buffer.byteLength(reply.result.contentItems[0].text, "utf8")));
      expect(JSON.stringify(trace)).not.toMatch(/PRIVATE|https|selector|summary|page|example/iu);
      expect(JSON.parse(replies[1].result.contentItems[0].text).details.staleControlReason).toBe("CONTROL_SIGNATURE_CHANGED");
      expect(checkpoint.mock.calls.at(-1)?.[2].genericToolTrace.entries).toHaveLength(3);
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each([
    ["rateLimitExceeded", "DISCOVERY_TURN_FAILED"], ["", "DISCOVERY_TURN_FAILED"], ["serverOverloaded", "DISCOVERY_NO_VERIFIED_RECIPE"],
  ])("leaves another model failure unchanged: %s / %s", async (category, code) => {
    const f = await setup(job(), overloaded(category, code));
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(f.assigned.id, f.assigned.leaseToken, "TOOL_FAILURE", true);
    expect(f.supervisor.activeCount).toBe(0); await f.supervisor.stop();
  });
  it.each(["DISCOVERY_TURN_FAILED", "LOCAL_MODEL_TURN_FAILED"])("hands off a refused model without retrying or blaming the venue (%s)", async code => {
    const { safeDiscoveryTurnFailure } = await import("../../../scripts/automation/course-discovery-diagnostics.mjs");
    const message = JSON.stringify({ type: "error", status: 400, error: { type: "invalid_request_error", code: "model_not_found", message: "PRIVATE" } });
    const failure = safeDiscoveryTurnFailure({ status: "failed", error: { message, codexErrorInfo: "other" } });
    expect(failure).toEqual({ turnStatus: "failed", errorCategory: "modelUnavailable", httpStatusCode: 400 });
    expect(safeDiscoveryTurnFailure({ status: "failed", error: { message: "model_not_found", codexErrorInfo: "other" } }))
      .toEqual({ turnStatus: "failed", errorCategory: "other" });
    const error = overloaded("other", code);
    Object.assign(error.discoveryMetrics, { modelFailure: failure });
    const f = await setup(job(), error);
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(f.assigned.id, f.assigned.leaseToken, "TOOL_FAILURE", false);
    expect(f.supervisor.activeCount).toBe(0); await f.supervisor.stop();
  });
  it("cancels the cooldown on supervisor stop without sending fail or leaving a delayed retry", async () => {
    const f = await setup(); await vi.advanceTimersByTimeAsync(1000);
    await f.supervisor.stop(); await vi.advanceTimersByTimeAsync(60_000);
    expect(f.client.fail).not.toHaveBeenCalled(); expect(f.supervisor.activeCount).toBe(0);
    expect(f.startWorker.mock.calls[0][0].signal.aborted).toBe(true);
  });
  it.each(["expired", "rejected"])("never fails or requeues a lease that becomes %s during cooldown", async kind => {
    const assigned = { ...job(), leaseExpiresAt: new Date(now + (kind === "expired" ? 10_000 : 90_000)).toISOString() };
    const f = await setup(assigned, overloaded(), vi.fn(async () => { throw Object.assign(new Error("lease"), { status: 409 }); }));
    await vi.advanceTimersByTimeAsync(kind === "expired" ? 10_000 : 15_000);
    expect(f.client.fail).not.toHaveBeenCalled(); expect(f.supervisor.activeCount).toBe(0);
    expect(f.onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "attempt_ended", code: kind === "expired" ? "DISCOVERY_LEASE_EXPIRED" : "DISCOVERY_LEASE_REJECTED" }));
    await vi.advanceTimersByTimeAsync(60_000); expect(f.client.fail).not.toHaveBeenCalled(); await f.supervisor.stop();
  });
  it.each(["absolute", "work"])("caps the cooldown at the original %s deadline without queuing a retry", async kind => {
    const assigned = kind === "absolute" ? { ...job(), deadlineAt: new Date(now + 20_000).toISOString() }
      : { ...job(), firstPickedUpAt: new Date(now - 710_000).toISOString(), deadlineAt: new Date(now + 190_000).toISOString() };
    const duration = kind === "absolute" ? 20_000 : 10_000, f = await setup(assigned), original = structuredClone(assigned);
    await vi.advanceTimersByTimeAsync(duration - 1); expect(f.client.fail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.client.fail).toHaveBeenCalledExactlyOnceWith(assigned.id, assigned.leaseToken, "DEADLINE", false);
    expect(assigned).toEqual(original); expect(f.supervisor.activeCount).toBe(0); await f.supervisor.stop();
  });
  it("never delays or fails an already acknowledged activation", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const assigned = job(), client = { next: vi.fn().mockResolvedValueOnce({ job: assigned }).mockResolvedValue({ job: null }), heartbeat: vi.fn(), fail: vi.fn() }, onEvent = vi.fn();
    const supervisor = createCourseDiscoverySupervisor({ client, onEvent, startWorker: async ({ beforeActivate, afterActivate }) => {
      await beforeActivate(); afterActivate({ metrics: { tokenUsage: {} } }); throw overloaded();
    } });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(0);
    expect(client.fail).not.toHaveBeenCalled(); expect(supervisor.activeCount).toBe(0);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "activated" })); await supervisor.stop();
  });
  it("never sends fail when a previously prepared activation is acknowledged during cooldown", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    let acknowledge = () => {};
    const assigned = job(), client = { next: vi.fn().mockResolvedValueOnce({ job: assigned }).mockResolvedValue({ job: null }), heartbeat: vi.fn(), fail: vi.fn() }, onEvent = vi.fn();
    const supervisor = createCourseDiscoverySupervisor({ client, onEvent, startWorker: async ({ beforeActivate, afterActivate }) => {
      await beforeActivate(); acknowledge = () => afterActivate({ metrics: { tokenUsage: {} } }); throw overloaded();
    } });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(1000);
    expect(client.fail).not.toHaveBeenCalled(); acknowledge(); await vi.advanceTimersByTimeAsync(5000);
    expect(client.fail).not.toHaveBeenCalled(); expect(supervisor.activeCount).toBe(0);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ event: "activated", activationAcknowledgedAt: new Date(now + 1000).toISOString() }));
    await vi.advanceTimersByTimeAsync(60_000); expect(client.fail).not.toHaveBeenCalled(); await supervisor.stop();
  });
  it("does not apply discovery cooldown to a warm execution error", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const client = { nextExecution: vi.fn().mockResolvedValueOnce({ job: { id: "warm", leaseToken: "private", recipe: {}, input: {}, deadlineAt: new Date(now + 60_000).toISOString() } })
      .mockResolvedValue({ job: null }), next: vi.fn(async () => ({ job: null })), executionResult: vi.fn(), fail: vi.fn() };
    const startWorker = vi.fn(), supervisor = createCourseDiscoverySupervisor({ client, startWorker, executeRecipe: async () => { throw overloaded(); } });
    await supervisor.start(); await vi.advanceTimersByTimeAsync(0);
    expect(supervisor.activeCount).toBe(0); expect(client.fail).not.toHaveBeenCalled(); expect(startWorker).not.toHaveBeenCalled(); await supervisor.stop();
  });
});

describe("controller-only verification", () => {
  beforeEach(() => {
    // Worker fixtures share the immutable pickup above. Freeze its clock while
    // leaving asynchronous process replies and cleanup timers genuinely live.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });

  it.each([720_000, 900_000])("rejects the same original job after %ims instead of refreshing its deadline", async elapsed => {
    const assigned = { ...job(), attempts: 2 }, original = structuredClone(assigned);
    const processFactory = vi.fn(), browserFactory = vi.fn(), resolveCli = vi.fn();
    vi.setSystemTime(now + elapsed);
    await expect(runCourseDiscoveryWorker({ job: assigned, client: { helperEnvironment: vi.fn() }, cwd: process.cwd(),
      recipeSchema: {}, processFactory, browserFactory, resolveCli })).rejects.toMatchObject({ code: "DISCOVERY_WORK_DEADLINE" });
    expect(assigned).toEqual(original);
    expect(processFactory).not.toHaveBeenCalled(); expect(browserFactory).not.toHaveBeenCalled(); expect(resolveCli).not.toHaveBeenCalled();
  });

  it("retries temporary Windows file locks after removing copied credentials", async () => {
    const path = join(tmpdir(), "tee-discovery-worker-fixture");
    const remove = vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw Object.assign(new Error("locked"), { code: "EBUSY" }); }).mockImplementation(() => {});
    const pause = vi.fn(async () => {});
    await expect(cleanupDiscoveryDirectory(path, { remove, pause })).resolves.toEqual({ complete: true, credentialsRemoved: true });
    expect(remove.mock.calls[0][0]).toBe(join(path, "auth.json"));
    expect(pause).toHaveBeenCalledOnce();
    const unsafeRemove = vi.fn();
    await expect(cleanupDiscoveryDirectory(resolve("."), { remove: unsafeRemove, pause })).resolves.toEqual({ complete: false, credentialsRemoved: false });
    expect(unsafeRemove).not.toHaveBeenCalled();
  });
  it("passes the trusted course timezone to the isolated browser process", async () => {
    const configurations: Array<{ args: string[] }> = [];
    const processFactory = vi.fn((options: { args: string[] }) => { configurations.push(options); return { request: vi.fn(async () => ({})), close: vi.fn(async () => {}) }; });
    const browser = createDiscoveryBrowser({ cwd: process.cwd(), deadlineAt: new Date(now + 60000).toISOString(),
      initialUrls: ["https://example.org/"], timeZone: "America/Los_Angeles", venueOfficialUrl: "https://example.org/", processFactory });
    expect(configurations[0].args.slice(-2)).toEqual(["--time-zone", "America/Los_Angeles"]);
    expect(configurations[0].args).toEqual(expect.arrayContaining(["--venue-official-url", "https://example.org/"]));
    expect(configurations[0].args).not.toContain("--requested-input");
    await browser.close();
  });
  it("passes canonical requested input only through the fixed browser constructor", async () => {
    const requestedInput = { date: "2030-01-02", players: 3, durationMinutes: 60, startTime: "08:00", endTime: "18:00", timeZone: "America/New_York" };
    const configurations: Array<{ args: string[] }> = [];
    const processFactory = vi.fn((options: { args: string[] }) => { configurations.push(options); return { request: vi.fn(async () => ({})), close: vi.fn(async () => {}) }; });
    const browser = createDiscoveryBrowser({ cwd: process.cwd(), deadlineAt: new Date(now + 60000).toISOString(), initialUrls: ["https://example.org/"],
      timeZone: requestedInput.timeZone, requestedInput, processFactory });
    const args = configurations[0].args;
    expect(JSON.parse(args[args.indexOf("--requested-input") + 1])).toEqual(requestedInput);
    expect(JSON.stringify(DISCOVERY_BROWSER_INPUT_SCHEMA)).not.toContain('"requestedInput"');
    await browser.close();
  });

  it("uses exactly the two server inputs and activates only after stored proofs", async () => {
    const recipe = { schemaVersion: 1 };
    const hash = "a".repeat(64);
    const challenges = [{ id: "a", recipeHash: hash, input: { date: "2026-10-22" } }, { id: "b", recipeHash: hash, input: { date: "2026-10-23" } }];
    const calls: string[] = [];
    const client = { candidate: vi.fn(async () => ({ recipeHash: hash, challenges })),
      verification: vi.fn(async (_id: string, challenge: string) => { calls.push(challenge); }), activate: vi.fn(async () => { calls.push("activate"); return {}; }) };
    const executeRecipe = vi.fn(async ({ input }) => ({ status: "EMPTY", complete: true, input }));
    await verifyDiscoveryCandidate({ client, job: job(), recipe, executeRecipe,
      beforeActivate: async () => { calls.push("prepare-activation"); }, afterActivate: async () => { calls.push("acknowledged"); } });
    expect(executeRecipe.mock.calls.map(([args]) => args.input)).toEqual(challenges.map(item => item.input));
    expect(calls).toEqual(["a", "b", "prepare-activation", "activate", "acknowledged"]);
  });

  it("does not activate after rejected proof or duplicate challenges", async () => {
    const hash = "a".repeat(64);
    const challenge = { id: "a", recipeHash: hash, input: {} };
    const client = { candidate: vi.fn(async () => ({ recipeHash: hash, challenges: [challenge, challenge] })), verification: vi.fn(), activate: vi.fn() };
    const executeRecipe = vi.fn();
    await expect(verifyDiscoveryCandidate({ client, job: job(), recipe: {}, executeRecipe })).rejects.toThrow("DISCOVERY_CHALLENGES_INVALID");
    expect(executeRecipe).not.toHaveBeenCalled(); expect(client.activate).not.toHaveBeenCalled();
  });

  it.each([null, false, [], 123, "unverified"])("does not acknowledge a malformed activation response: %s", async activation => {
    const hash = "b".repeat(64), afterActivate = vi.fn();
    const client = { candidate: async () => ({ recipeHash: hash, challenges: [
      { id: "a", recipeHash: hash, input: {} }, { id: "b", recipeHash: hash, input: {} },
    ] }), verification: async () => ({}), activate: async () => activation };
    await expect(verifyDiscoveryCandidate({ client, job: job(), recipe: {},
      executeRecipe: async () => ({ status: "EMPTY", complete: true }), afterActivate })).rejects.toMatchObject({ code: "DISCOVERY_ACTIVATION_INVALID" });
    expect(afterActivate).not.toHaveBeenCalled();
  });

  it("cannot activate when a fixed replay or server verification fails", async () => {
    const hash = "b".repeat(64);
    const client = { candidate: vi.fn(async () => ({ recipeHash: hash, challenges: [{ id: "a", recipeHash: hash, input: {} }, { id: "b", recipeHash: hash, input: {} }] })),
      verification: vi.fn(async () => { throw new Error("not verified"); }), activate: vi.fn() };
    await expect(verifyDiscoveryCandidate({ client, job: job(), recipe: {}, executeRecipe: async () => ({ status: "EMPTY", complete: true }) })).rejects.toThrow("not verified");
    expect(client.activate).not.toHaveBeenCalled();
    expect(client.verification).toHaveBeenCalledOnce();
  });

  it("returns safe incomplete replay feedback before posting any invalid proof", async () => {
    const hash = "b".repeat(64);
    const client = { candidate: vi.fn(async () => ({ recipeHash: hash, challenges: [{ id: "a", recipeHash: hash, input: {} }, { id: "b", recipeHash: hash, input: {} }] })),
      verification: vi.fn(), activate: vi.fn() };
    const result = { status: "INCOMPLETE", complete: false, sourceUrl: "https://private.example/path", slots: [],
      evidence: { reason: "INCOMPLETE_COLLECTION", venueVerified: true, dateVerified: false, capacityVerified: false, durationVerified: false, completeVerified: false, private: "must-not-leak" } };
    const error = await verifyDiscoveryCandidate({ client, job: job(), recipe: {}, executeRecipe: async () => result }).catch(value => value);
    expect(error).toMatchObject({ code: "DISCOVERY_REPLAY_INCOMPLETE", details: { status: "INCOMPLETE", reason: "INCOMPLETE_COLLECTION", slotCount: 0,
      proof: { venueVerified: true, dateVerified: false, capacityVerified: false, durationVerified: false, completeVerified: false } } });
    expect(JSON.stringify(error)).not.toContain("private.example");
    expect(JSON.stringify(error)).not.toContain("must-not-leak");
    expect(client.verification).not.toHaveBeenCalled(); expect(client.activate).not.toHaveBeenCalled();
  });

  it("reuses only immutable completed challenges returned by the server", async () => {
    const hash = "b".repeat(64);
    const client = { candidate: vi.fn(async () => ({ recipeHash: hash, challenges: [
      { id: "a", recipeHash: hash, input: { date: "2026-10-21" }, completed: true },
      { id: "b", recipeHash: hash, input: { date: "2026-10-22" }, completed: false },
    ] })), verification: vi.fn(async () => ({})), activate: vi.fn(async () => ({})) };
    const executeRecipe = vi.fn(async () => ({ status: "EMPTY", complete: true }));
    await verifyDiscoveryCandidate({ client, job: job(), recipe: {}, executeRecipe });
    expect(executeRecipe).toHaveBeenCalledOnce();
    expect(client.verification).toHaveBeenCalledWith("job-1", "b", "private-lease-value", expect.any(Object), undefined);
    expect(client.activate).toHaveBeenCalledOnce();
  });

  it("removes model execution capabilities and product secrets", () => {
    const restricted = restrictedModelCatalog({ models: [{ slug: "gpt-6.3-astra", apply_patch_tool_type: "freeform", shell_type: "unified_exec", experimental_supported_tools: ["clock"] }] });
    expect(restricted.models[0]).toMatchObject({ apply_patch_tool_type: null, shell_type: "disabled", experimental_supported_tools: [], supports_search_tool: false });
    expect(discoveryProcessEnvironment({ PATH: "bin", TSX_DISABLE_CACHE: "", LOCAL_READER_DEVICE_TOKEN: "private", DATABASE_URL: "private", RESEND_API_KEY: "private", AUTOMATION_API_KEY: "private" })).toEqual({ PATH: "bin", TSX_DISABLE_CACHE: "1" });
  });

  it("pins one restricted catalog before three workers even if the shared cache is replaced", async () => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-catalog-test-"));
    const cache = join(sourceHome, "models_cache.json");
    writeFileSync(cache, JSON.stringify({ models: [{ slug: "gpt-6.3-astra", shell_type: "unified_exec", experimental_supported_tools: ["shell"] }, { slug: "other-model" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "offline-auth-fixture");
    const read = vi.fn((path: string, encoding: BufferEncoding) => readFileSync(path, encoding));
    let modelCatalogJson: string;
    const catalogs: unknown[] = [];
    const processFactory = vi.fn(options => {
      catalogs.push(JSON.parse(readFileSync(join(options.environment.CODEX_HOME, "model-catalog.json"), "utf8")));
      throw Object.assign(new Error("offline stop"), { code: "OFFLINE_STOP" });
    });
    const claims = [job("catalog-1"), job("catalog-2"), job("catalog-3")];
    const client = { next: vi.fn(async () => ({ job: claims.shift() ?? null })), fail: vi.fn(async () => ({})), helperEnvironment: () => ({}) };
    const prepareWorker = vi.fn(() => {
      modelCatalogJson = prepareDiscoveryModelCatalog({ sourceHome, read });
      writeFileSync(cache, JSON.stringify({ models: [] }));
    });
    const startWorker = vi.fn(options => runCourseDiscoveryWorker({ ...options, client, cwd: process.cwd(), sourceHome,
      modelCatalogJson, recipeSchema: {}, resolveCli: () => "offline-codex", processFactory }));
    const supervisor = createCourseDiscoverySupervisor({ client, prepareWorker, startWorker, now: () => now });
    try {
      await supervisor.start(); await supervisor.stop();
      expect(prepareWorker).toHaveBeenCalledOnce(); expect(read).toHaveBeenCalledOnce(); expect(startWorker).toHaveBeenCalledTimes(3);
      expect(processFactory).toHaveBeenCalledTimes(3);
      expect(catalogs).toEqual(Array(3).fill({ models: [expect.objectContaining({ slug: "gpt-6.3-astra", shell_type: "disabled", experimental_supported_tools: [] })] }));
      expect(JSON.parse(modelCatalogJson!)).toEqual(catalogs[0]);
    } finally { await supervisor.stop(); rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each(["not json", "null", '{"models":{}}', '{"models":[]}'])
    ("fails safely on an unusable model catalog %s", value => {
      expect(() => prepareDiscoveryModelCatalog({ read: () => value })).toThrow(/DISCOVERY_MODEL_(?:CATALOG_UNAVAILABLE|UNAVAILABLE)/u);
    });

  it("shares one in-flight preparation across concurrent ticks before any cold claim", async () => {
    const ready = deferred(), prepareWorker = vi.fn(() => ready.promise);
    const client = { next: vi.fn(async () => ({ job: null })) };
    const supervisor = createCourseDiscoverySupervisor({ client, prepareWorker, startWorker: vi.fn() });
    const started = supervisor.start();
    await supervisor.tick(); await supervisor.tick();
    expect(prepareWorker).toHaveBeenCalledOnce(); expect(client.next).not.toHaveBeenCalled();
    ready.resolve(undefined); await started;
    expect(client.next).toHaveBeenCalledOnce();
    await supervisor.tick(); expect(prepareWorker).toHaveBeenCalledOnce();
    await supervisor.stop();
  });

  it("rejects unrelated native requests and routes bounded NDJSON responses", async () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, exitCode: 0, signalCode: null });
    const onMessage = vi.fn();
    const connection = createDiscoveryProcess({ executable: "fixed", args: [], cwd: ".", environment: {}, spawnProcess: () => child, onMessage });
    const result = connection.request({ action: "observe" });
    child.stdout.write('{"id":1,"ok":true,"result":{"text":"public"}}\n');
    await expect(result).resolves.toEqual({ text: "public" });
    child.stdout.write('{"id":2,"method":"unexpected"}\n');
    expect(onMessage).toHaveBeenCalled();
    await connection.close();
  });

  it("preserves bounded helper error codes while hiding arbitrary error text", async () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, exitCode: 0, signalCode: null });
    const connection = createDiscoveryProcess({ executable: "fixed", args: [], cwd: ".", environment: {}, spawnProcess: () => child });
    const expected = expect(connection.request({ action: "observe" })).rejects.toMatchObject({ code: "STALE_OR_UNKNOWN_CONTROL" });
    child.stdout.write('{"id":1,"ok":false,"error":"STALE_OR_UNKNOWN_CONTROL"}\n');
    await expected;
    const privateError = expect(connection.request({ action: "observe" })).rejects.toMatchObject({ code: "DISCOVERY_PROCESS_REQUEST_FAILED" });
    child.stdout.write('{"id":2,"ok":false,"error":"private runtime body"}\n');
    await privateError;
    await connection.close();
  });

  it("reports the vetted browser startup failure without raw stderr", async () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, exitCode: 0, signalCode: null });
    const connection = createDiscoveryProcess({ executable: "fixed", args: [], cwd: ".", environment: {}, spawnProcess: () => child });
    const pending = expect(connection.request({ action: "open" })).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
    child.stderr.write("BROWSER_UNAVAILABLE\n"); child.emit("close", 1);
    await pending;
    await connection.close();
  });

  it.each(["STAGEHAND_NATIVE_HOST_FAILED", "STAGEHAND_NATIVE_HOST_SCOPE_INVALID", "STAGEHAND_NATIVE_HOST_DEADLINE", "STAGEHAND_NATIVE_HOST_INVALID",
    "STAGEHAND_GUARDED_SOURCE_REJECTED", "OWNED_STAGEHAND_CDP_UNAVAILABLE", "OWNED_PUBLIC_CDP_UNAVAILABLE"])("retains emitted private Stagehand child startup code %s on process close", async code => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, exitCode: 0, signalCode: null });
    const connection = createDiscoveryProcess({ executable: "fixed", args: [], cwd: ".", environment: {}, spawnProcess: () => child });
    const pending = expect(connection.request({ action: "start" })).rejects.toMatchObject({ code });
    child.stderr.write(code + "\n"); child.emit("close", 1); await pending; await connection.close();
  });

  it.each(["PRIVATE_SECRET", "Error: STAGEHAND_NATIVE_HOST_FAILED private body", "STAGEHAND_NATIVE_HOST_FAILED\nPRIVATE_SECRET", "PREFIX_OWNED_PUBLIC_CDP_UNAVAILABLE"])("does not promote arbitrary child startup text %s", async text => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, exitCode: 0, signalCode: null });
    const connection = createDiscoveryProcess({ executable: "fixed", args: [], cwd: ".", environment: {}, spawnProcess: () => child });
    const pending = connection.request({ action: "start" }).catch(error => error);
    child.stderr.write(text); child.emit("close", 1); const error = await pending;
    expect(error.code).toBe("DISCOVERY_PROCESS_CLOSED"); expect(JSON.stringify(error)).not.toContain("PRIVATE_SECRET"); await connection.close();
  });

  it("carries bounded first-navigation diagnostics through a failed helper reply", async () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, exitCode: 0, signalCode: null });
    const connection = createDiscoveryProcess({ executable: "fixed", args: [], cwd: ".", environment: {}, spawnProcess: () => child });
    const pending = connection.request({ action: "open" }).catch(error => error);
    child.stdout.write(JSON.stringify({ id: 1, ok: false, error: "BROWSER_NAVIGATION_FAILED", diagnostics: {
      loading: true, pendingRequestCount: 2, text: "private text",
      requests: [{ url: "https://example.org/times?date=2026-10-23", method: "GET", resourceType: "document", blockedReason: "NATIVE_RESPONSE_TIMEOUT", body: "private" }],
    } }) + "\n");
    const error = await pending;
    expect(error).toMatchObject({ code: "BROWSER_NAVIGATION_FAILED", details: { browserDiagnostics: {
      loading: true, pendingRequestCount: 2, requests: [{ url: "https://example.org/times", method: "GET", resourceType: "document", blockedReason: "NATIVE_RESPONSE_TIMEOUT" }],
    } } });
    expect(JSON.stringify(error.details)).not.toMatch(/private|2026/);
    await connection.close();
  });

  it.each([false, true])("reports a redacted model failure and preserves Any-duration intent: %s", async anyDuration => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-turn-failure-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const client = { candidate: vi.fn(), activate: vi.fn(), helperEnvironment: () => ({}) };
    const modelInputs: Array<Record<string, unknown>> = [];
    const demand = job(), testJob = { ...demand, request: { ...demand.request, ...(anyDuration ? { durationPreference: "ANY",
      target: { ...demand.request.target, kind: "SIMULATOR", offeringId: "offering-1" }, input: { ...demand.request.input, durationMinutes: 60 } } : {}) } };
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        modelInputs.push(JSON.parse((params.input as Array<{ text: string }>)[0].text));
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: {
            id: "turn-1", status: "failed", error: { codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } },
              message: "secret provider request", additionalDetails: "private-lease-value" },
          } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      const failure = await runCourseDiscoveryWorker({ job: testJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {},
        resolveCli: () => "fixed-codex", processFactory }).catch(error => error);
      expect(modelInputs[0].durationPreference).toBe(anyDuration ? "ANY" : undefined);
      expect(failure).toMatchObject({ code: "DISCOVERY_TURN_FAILED", discoveryMetrics: {
        modelFailure: { turnStatus: "failed", errorCategory: "responseStreamDisconnected", httpStatusCode: 502 },
      } });
      expect(JSON.stringify(failure.discoveryMetrics)).not.toMatch(/secret|private-lease-value|additionalDetails/);
      expect(client.candidate).not.toHaveBeenCalled();
      expect(client.activate).not.toHaveBeenCalled();
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it("keeps controller credentials out of model input and rejects model-supplied verification", async () => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-source-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "AUTH_SECRET_SENTINEL");
    const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
    const replies: unknown[] = [];
    const client = { candidate: vi.fn(), activate: vi.fn(), helperEnvironment: vi.fn(() => ({ LOCAL_READER_DEVICE_TOKEN: "DEVICE_SECRET_SENTINEL" })) };
    let workerOptions: Record<string, unknown> = {};
    const processFactory = (options) => {
      workerOptions = options;
      return {
        notify: vi.fn(), close: vi.fn(async () => {}),
        request: async (method: string, params: Record<string, unknown>) => {
          requests.push({ method, params });
          if (method === "account/read") return { account: { type: "chatgpt" } };
          if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
          if (method === "turn/start") {
            queueMicrotask(async () => {
              await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
              await options.onMessage({ id: 7, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool: "discovery_propose_recipe",
                arguments: { recipe: {}, verification: { forged: true } } } }, reply => replies.push(reply));
              await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
            });
            return { turn: { id: "turn-1" } };
          }
          return {};
        },
      };
    };
    try {
      await expect(runCourseDiscoveryWorker({ job: job(), client, cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex", processFactory })).rejects.toThrow("DISCOVERY_NO_VERIFIED_RECIPE");
      expect(client.candidate).not.toHaveBeenCalled(); expect(client.activate).not.toHaveBeenCalled();
      expect(JSON.stringify(requests)).not.toContain("private-lease-value");
      expect(JSON.stringify(requests)).not.toContain("AUTH_SECRET_SENTINEL");
      expect(JSON.stringify(workerOptions.environment)).not.toContain("DEVICE_SECRET_SENTINEL");
      expect(JSON.stringify(replies)).toContain("DISCOVERY_PROPOSAL_INVALID");
      expect(requests.find(request => request.method === "thread/start")?.params).toMatchObject({ ephemeral: true, sandbox: "read-only", environments: [], runtimeWorkspaceRoots: [] });
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each([
    { timing: "interrupt", inputTokens: 39533, nativeFatal: false },
    { timing: "close", inputTokens: 39533, nativeFatal: false },
    { timing: "close", inputTokens: 100, nativeFatal: false },
    { timing: "close", inputTokens: 39533, nativeFatal: true },
  ])("retains final trusted cleanup guard and supervisor retry disposition: %j", async ({ timing, inputTokens, nativeFatal }) => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-late-usage-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const checkpoint = vi.fn(async () => ({})), closeBrowser = vi.fn(async () => {});
    const client = { helperEnvironment: () => ({}), checkpoint, candidate: vi.fn(), activate: vi.fn() };
    let workerHome = "", usageSent = false;
    const processFactory = options => {
      workerHome = options.environment.CODEX_HOME;
      const emitUsage = async () => {
        if (usageSent) return; usageSent = true;
        await options.onMessage({ method: "thread/tokenUsage/updated", params: { threadId: "thread-1", tokenUsage: { total: {
          totalTokens: inputTokens + 50, inputTokens, cachedInputTokens: 0, outputTokens: 50,
        } } } }, () => {});
      };
      return { notify: vi.fn(), close: vi.fn(async () => { if (timing === "close") await emitUsage(); }), request: async (method: string) => {
        if (method === "account/read") return { account: { type: "chatgpt" } };
        if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
        if (method === "turn/start") {
          queueMicrotask(async () => {
            await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
            if (nativeFatal) await options.onMessage({ id: 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1",
              tool: "discovery_browser", arguments: { action: "observe" } } }, () => {});
            await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
          });
          return { turn: { id: "turn-1" } };
        }
        if (method === "turn/interrupt" && timing === "interrupt") await emitUsage();
        return {};
      } };
    };
    try {
      const failure = await runCourseDiscoveryWorker({ job: job(), client, cwd: process.cwd(), sourceHome, recipeSchema: {},
        resolveCli: () => "fake-codex", processFactory, browserFactory: () => ({ close: closeBrowser, request: async () => ({
          url: "https://example.org/", nativeFirstFatal: { code: "NATIVE_REDIRECT_RESPONSE_TIMEOUT" },
        }) }) }).catch(error => error);
      const guarded = nativeFatal || inputTokens >= 32000;
      const code = nativeFatal ? "DISCOVERY_NATIVE_TRANSPORT_FATAL" : guarded ? "DISCOVERY_GENERIC_BUDGET_EXHAUSTED" : "DISCOVERY_NO_VERIFIED_RECIPE";
      expect(failure.code).toBe(code);
      expect(failure.discoveryMetrics).toMatchObject({ tokenUsage: { uncachedInputTokens: inputTokens },
        cleanup: { browserClosed: true, modelClosed: true, credentialsRemoved: true, directoryRemoved: true } });
      expect(existsSync(workerHome)).toBe(false);
      if (guarded) {
        expect(failure.discoveryMetrics.genericBudget.stop).toMatchObject({ code });
        expect(checkpoint.mock.calls.at(-1)?.[2]).toMatchObject({ genericGuard: { code } });
      } else expect(failure.discoveryMetrics.genericBudget).not.toHaveProperty("stop");
      expect(client.candidate).not.toHaveBeenCalled(); expect(client.activate).not.toHaveBeenCalled();
      expect(closeBrowser).toHaveBeenCalledTimes(nativeFatal ? 1 : 0);

      const ended = deferred(); let initial = true, retry = false;
      const supervisorClient = { next: vi.fn(async () => {
        if (initial) { initial = false; return { job: job() }; }
        if (retry) { retry = false; return { job: { ...job(), attempts: 2 } }; }
        return { job: null };
      }), heartbeat: vi.fn(async () => ({})), fail: vi.fn(async (_id, _lease, _reason, retryable) => { retry = retryable; }) };
      const startWorker = vi.fn(async () => { throw failure; });
      const supervisor = createCourseDiscoverySupervisor({ client: supervisorClient, startWorker,
        onEvent: event => { if (event.event === "attempt_ended") ended.resolve(event); } });
      try {
        await supervisor.start();
        expect(await ended.promise).toMatchObject({ code, metrics: { tokenUsage: { uncachedInputTokens: inputTokens } } });
        expect(supervisorClient.fail).toHaveBeenCalledWith("job-1", "private-lease-value", "TOOL_FAILURE", !guarded);
        if (guarded) { await supervisor.tick(); expect(startWorker).toHaveBeenCalledOnce(); }
      } finally { await supervisor.stop(); }
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each([false, true])("serializes legitimate batched tool calls before independent replay (late over-budget usage=%s)", async lateOverBudget => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-queue-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const order: string[] = [];
    const replies: unknown[] = [];
    const hash = "b".repeat(64);
    const inputJob = { ...job(), request: { ...job().request,
      identity: { name: "Public golf", officialUrl: "https://example.org/", bookingUrl: "https://example.org/" },
      input: { date: "2026-10-22", timeZone: "America/New_York" } } };
    const modelRecipe = { engine: "EXISTING_ADAPTER", target: { courseId: "forged", kind: "SIMULATOR", offeringId: "forged" },
      source: { venueName: "Public golf course", officialUrl: "https://wrong.example.org/", timeZone: "UTC", bookingUrl: "https://example.org/", providerFamily: "FOREUP" },
      adapter: { family: "FOREUP", facilityId: 1, scheduleId: 2, bookingClassId: 3 } };
    const expectedRecipe = { ...modelRecipe, target: inputJob.request.target,
      source: { ...modelRecipe.source, venueName: "Public golf", officialUrl: "https://example.org/", timeZone: "America/New_York" } };
    const validateRecipe = vi.fn<(input: { recipe: unknown; signal: AbortSignal }) => Promise<{ valid: boolean }>>(async () => ({ valid: true }));
    const client = {
      helperEnvironment: () => ({}),
      checkpoint: async () => { order.push("checkpoint"); },
      candidate: vi.fn(async () => { order.push("candidate"); return { recipeHash: hash, challenges: [
        { id: "a", recipeHash: hash, input: { date: "2026-10-21" } }, { id: "b", recipeHash: hash, input: { date: "2026-10-22" } },
      ] }; }),
      verification: async () => { order.push("verify"); },
      activate: async () => { order.push("activate"); return {}; },
    };
    const processFactory = (options) => ({ notify: vi.fn(), close: vi.fn(async () => {
      await options.onMessage({ method: "thread/tokenUsage/updated", params: { threadId: "thread-1", tokenUsage: { total: {
        totalTokens: lateOverBudget ? 39583 : 200, inputTokens: lateOverBudget ? 39533 : 180, cachedInputTokens: lateOverBudget ? 0 : 100, outputTokens: lateOverBudget ? 50 : 20,
      } } } }, () => {});
    }), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          await options.onMessage({ method: "thread/tokenUsage/updated", params: { threadId: "thread-1", tokenUsage: { total: {
            totalTokens: 100, inputTokens: 90, cachedInputTokens: 50, outputTokens: 10,
          } } } }, () => {});
          const inputs = [
            ["discovery_browser", { action: "observe" }],
            ["discovery_checkpoint", { summary: "Observed public page" }],
            ["discovery_propose_recipe", { recipe: modelRecipe }],
          ];
          await Promise.all(inputs.map(([tool, args], index) => options.onMessage({ id: index + 1, method: "item/tool/call",
            params: { threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, reply => replies.push(reply))));
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      const result = await runCourseDiscoveryWorker({ job: inputJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex", processFactory,
        validateRecipe,
        browserFactory: () => ({ request: async () => { order.push("browser-start"); await Promise.resolve(); order.push("browser-end"); return { url: "https://example.org/" }; }, close: async () => {} }),
        executeRecipe: async () => { order.push("replay"); return { status: "EMPTY", complete: true }; },
      });
      expect(result).toMatchObject({ outcome: "activated", metrics: { tokenUsage: { totalTokens: lateOverBudget ? 39583 : 200,
        uncachedInputTokens: lateOverBudget ? 39533 : 80, outputTokens: lateOverBudget ? 50 : 20 },
        cleanup: { browserClosed: true, modelClosed: true, credentialsRemoved: true, directoryRemoved: true } } });
      expect(result.metrics.genericBudget).not.toHaveProperty("stop");
      const workSignal = validateRecipe.mock.calls[0][0].signal;
      expect(workSignal).toBeInstanceOf(AbortSignal); expect(workSignal.aborted).toBe(false);
      expect(validateRecipe).toHaveBeenCalledWith({ recipe: expectedRecipe, signal: workSignal });
      expect(client.candidate).toHaveBeenCalledWith("job-1", "private-lease-value", expectedRecipe, workSignal,
        { officialUrl: "https://example.org/", observedBookingUrl: "https://example.org/" });
      expect(modelRecipe.target.courseId).toBe("forged");
      expect(modelRecipe.source.timeZone).toBe("UTC");
      expect(order).toEqual(["browser-start", "browser-end", "checkpoint", "checkpoint", "candidate", "replay", "verify", "replay", "verify", "activate"]);
      expect(replies).toHaveLength(3);
      expect(JSON.stringify(replies)).not.toContain("DISCOVERY_FORBIDDEN_TOOL");
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each([
    { context: "unobserved", failureCode: undefined, loading: false },
    { context: "unfinished page", failureCode: undefined, loading: true },
    { context: "stale element", failureCode: "STALE_OR_UNKNOWN_ELEMENT", loading: true },
    { context: "one unsupported adapter", failureCode: "UNSUPPORTED_ADAPTER_SOURCE", loading: false },
  ])("cannot terminalize an unsupported report based on $context", async ({ failureCode, loading }) => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-unverified-limit-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const checkpoint = vi.fn(async () => ({}));
    const client = { helperEnvironment: () => ({}), checkpoint, candidate: vi.fn(), activate: vi.fn() };
    const replies: unknown[] = [];
    const inputJob = job();
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          if (failureCode || loading) await options.onMessage({ id: 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1",
            tool: "discovery_browser", arguments: { action: "observe" } } }, () => {});
          if (failureCode) await options.onMessage({ id: 2, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1",
            tool: "discovery_browser", arguments: { action: "inspect_adapter", url: "https://example.org/" } } }, () => {});
          await options.onMessage({ id: 3, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1",
            tool: "discovery_checkpoint", arguments: { summary: "The model asserts every engine is unsupported.", outcome: "UNSUPPORTED" } } }, reply => replies.push(reply));
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      const error = await runCourseDiscoveryWorker({ job: inputJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {},
        resolveCli: () => "fixed-codex", processFactory, browserFactory: () => ({ close: async () => {}, request: async action => {
          if (action.action === "inspect_adapter") throw Object.assign(new Error("private provider text"), { code: failureCode });
          return { url: "https://example.org/", controls: [], requests: [], loading, pendingRequestCount: loading ? 1 : 0 };
        } }) }).catch(error => error);
      expect(error).toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE", discoveryDiagnostic: {
        reason: failureCode ?? "CAPABILITY_LIMITATION_UNVERIFIED" } });
      const saved = checkpoint.mock.calls.at(-1)![2];
      expect(saved).toMatchObject({ reportedOutcome: "UNSUPPORTED", controller: { terminalDiagnostic: error.discoveryDiagnostic } });
      expect(saved).not.toHaveProperty("outcome");
      const reply = replies[0] as { result: { contentItems: Array<{ text: string }> } };
      expect(JSON.parse(reply.result.contentItems[0].text)).toMatchObject({ saved: true, terminal: false, retryable: true });
      expect(JSON.stringify(saved)).not.toContain("private provider text");
      expect(client.candidate).not.toHaveBeenCalled(); expect(client.activate).not.toHaveBeenCalled();
      expect(inputJob.attempts).toBe(1); expect(inputJob.deadlineAt).toBe(new Date(now + 900_000).toISOString());
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each([
    { observed: true, failNavigation: false, reobserve: false },
    { observed: false, failNavigation: false, reobserve: false },
    { observed: true, failNavigation: true, reobserve: false },
    { observed: true, failNavigation: true, reobserve: true },
  ])("requires current browser access evidence before an access checkpoint: %j", async ({ observed, failNavigation, reobserve }) => {
    const accessAllowed = observed && (!failNavigation || reobserve);
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-access-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const checkpoint = vi.fn(async () => ({}));
    const client = { helperEnvironment: () => ({}), checkpoint, candidate: vi.fn(), activate: vi.fn() };
    const replies: unknown[] = [];
    const processFactory = (options) => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          await options.onMessage({ id: 0, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool: "discovery_browser",
            arguments: { action: "observe" } } }, () => {});
          if (failNavigation) await options.onMessage({ id: 3, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool: "discovery_browser",
            arguments: { action: "open", url: "https://example.org/other" } } }, () => {});
          if (reobserve) await options.onMessage({ id: 4, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool: "discovery_browser",
            arguments: { action: "observe" } } }, () => {});
          await options.onMessage({ id: 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool: "discovery_checkpoint",
            arguments: { summary: "The availability page requires signing in before any schedule is shown.", outcome: "ACCESS_REQUIRED" } } }, reply => replies.push(reply));
          if (!accessAllowed) await options.onMessage({ id: 2, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool: "discovery_checkpoint",
            arguments: { summary: "Public response did not expose a supported availability method.", outcome: "UNSUPPORTED" } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      await expect(runCourseDiscoveryWorker({ job: job(), client, cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex", processFactory,
        browserFactory: () => ({ close: async () => {}, request: async input => {
          if (input.action === "open") throw Object.assign(new Error("BROWSER_NAVIGATION_FAILED"), { code: "BROWSER_NAVIGATION_FAILED" });
          return { url: "https://example.org/", text: observed ? "Verify you are human" : "", controls: [], accessRequirementObserved: observed };
        } }),
      })).rejects.toMatchObject({ code: accessAllowed ? "DISCOVERY_ACCESS_REQUIRED" : "DISCOVERY_NO_VERIFIED_RECIPE" });
      expect(checkpoint).toHaveBeenCalledWith("job-1", "private-lease-value", expect.objectContaining(accessAllowed
        ? { outcome: "ACCESS_REQUIRED" } : { reportedOutcome: "UNSUPPORTED" }), expect.any(AbortSignal));
      if (!accessAllowed) {
        expect(JSON.stringify(replies)).toContain("DISCOVERY_ACCESS_NOT_CONFIRMED");
        expect(checkpoint.mock.calls.some(call => call[2].outcome === "ACCESS_REQUIRED")).toBe(false);
        expect(checkpoint.mock.calls.some(call => call[2].outcome === "UNSUPPORTED")).toBe(false);
      }
      expect(client.candidate).not.toHaveBeenCalled(); expect(client.activate).not.toHaveBeenCalled();
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it("releases a failed finish and reopens within the original deadline while retaining metrics", async () => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-reset-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const inputJob = job();
    const checkpoint = vi.fn(async () => ({}));
    const configurations: Array<{ deadlineAt: string }> = [];
    const closes: ReturnType<typeof vi.fn>[] = [];
    const replies: unknown[] = [];
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          for (const [index, args] of [{ action: "open", url: "https://example.org/" }, { action: "finish" },
            { action: "open", url: "https://example.org/" }].entries()) {
            await options.onMessage({ id: index + 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1",
              tool: "discovery_browser", arguments: args } }, reply => replies.push(reply));
          }
          await options.onMessage({ id: 4, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1",
            tool: "discovery_checkpoint", arguments: { summary: "Verified reset", outcome: "UNSUPPORTED" } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      const failure = await runCourseDiscoveryWorker({ job: inputJob, client: { helperEnvironment: () => ({}), checkpoint }, cwd: process.cwd(), sourceHome,
        recipeSchema: {}, resolveCli: () => "fixed-codex", processFactory,
        browserFactory: config => {
          configurations.push(config); const ordinal = configurations.length;
          const close = vi.fn(async () => {}); closes.push(close);
          return { close, request: async action => {
            if (action.action === "finish") throw Object.assign(new Error("Page already closed"), { code: "BROWSER_UNAVAILABLE" });
            return { url: "https://example.org/", controls: [], requestCount: ordinal, responseBytes: ordinal === 1 ? 100 : 150 };
          } };
        },
      }).catch(error => error);
      expect(failure).toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE", discoveryMetrics: { providerRequestsObserved: 3, responseBytesObserved: 250 } });
      expect(configurations).toHaveLength(2);
      expect(configurations.every(config => config.deadlineAt === workerWorkDeadline)).toBe(true);
      expect(inputJob.deadlineAt).toBe(new Date(now + 900_000).toISOString());
      expect(closes.every(close => close.mock.calls.length === 1)).toBe(true);
      expect(JSON.stringify(replies[1])).toContain("original deadline");
      expect(checkpoint.mock.calls.at(-1)![2]).toMatchObject({ controller: { observedNavigationUrls: ["https://example.org/"] } });
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });
  it("retains only trusted iframe admission across reset and retry without granting proposal source proof", async () => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-frame-reset-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const official = "https://example.org/", entry = "https://booking.example.org/";
    const excluded = ["https://unmarked.example.org/", "https://diagnostic.example.org/", "https://model.example.org/"];
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl: official, bookingUrl: null } } };
    const configurations: Array<{ initialUrls: string[]; deadlineAt: string }> = [];
    const checkpoints: Array<{ controller: Record<string, unknown> }> = [];
    const replies: unknown[] = [];
    const client = { helperEnvironment: () => ({}), checkpoint: async (_id, _token, value) => { checkpoints.push(value); }, candidate: vi.fn(), activate: vi.fn() };
    let phase = 1;
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          const actions = phase === 1 ? [
            ["discovery_browser", { action: "open", url: official }],
            ["discovery_propose_recipe", { recipe: { engine: "BROWSER_DOM", source: { bookingUrl: entry } } }],
            ["discovery_checkpoint", { summary: "Forged admission", controller: { observedEntryUrls: [excluded[2]] } }],
            ["discovery_browser", { action: "finish" }],
            ["discovery_browser", { action: "open", url: entry }],
          ] : [["discovery_browser", { action: "open", url: entry }]];
          for (const [index, [tool, args]] of actions.entries()) await options.onMessage({ id: index + 1, method: "item/tool/call",
            params: { threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, reply => replies.push(reply));
          await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    const browserFactory = config => {
      configurations.push(config);
      return { close: async () => {}, request: async action => {
        if (action.action === "open" && action.url === entry) {
          expect(config.initialUrls).toContain(entry);
          throw Object.assign(new Error("No successful top-level visit"), { code: "BROWSER_NAVIGATION_FAILED" });
        }
        return { url: official, frames: action.action === "finish" ? [] : [
          { url: entry, source: "OFFICIAL_IFRAME_SRC" }, { url: excluded[0] },
          { url: "https://example.org/login", source: "OFFICIAL_IFRAME_SRC" },
        ], requests: action.action === "finish" ? [] : [{ url: entry, method: "GET", resourceType: "xhr", status: 200 }],
        capabilityDiagnostics: [{ code: "SUBFRAME_UNSUPPORTED", url: excluded[1], resourceType: "document" }] };
      } };
    };
    try {
      const run = (currentJob) => runCourseDiscoveryWorker({ job: currentJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex",
        processFactory, browserFactory, validateRecipe: async () => ({ valid: true }) }).catch(error => error);
      expect(await run(inputJob)).toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      const persisted = checkpoints.at(-1)!;
      expect(persisted.controller).toMatchObject({ officialSourceObserved: true, observedNavigationUrls: [official], observedReadUrls: [entry], observedEntryUrls: [entry] });
      expect(JSON.stringify(replies)).toContain("DISCOVERY_SOURCE_NOT_OBSERVED");
      expect(JSON.stringify(replies)).toContain("DISCOVERY_CHECKPOINT_INVALID");
      phase = 2;
      expect(await run({ ...inputJob, attempts: 2, checkpoint: persisted })).toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      expect(configurations).toHaveLength(3);
      for (const config of configurations) {
        expect(config.deadlineAt).toBe(workerWorkDeadline);
        expect(config.initialUrls[0]).toBe(official);
        expect(config.initialUrls.length).toBeLessThanOrEqual(16);
        for (const url of excluded) expect(config.initialUrls).not.toContain(url);
      }
      expect(configurations[1].initialUrls).toContain(entry); expect(configurations[2].initialUrls).toContain(entry);
      expect(client.candidate).not.toHaveBeenCalled(); expect(client.activate).not.toHaveBeenCalled();
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each(["PUBLIC_BOOTSTRAP", "PUBLIC_AVAILABILITY"])("keeps %s and successful data reads out of navigation authority across reset and checkpoint resume", async readPurpose => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-bootstrap-authority-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const official = "https://example.org/", bootstrap = readPurpose === "PUBLIC_BOOTSTRAP" ? "https://example.org/App/GlobalTenantSettings" :
      "https://www.sevenrooms.com/api-yoa/availability/widget/range?venue=publicrental&time_slot=12:00&party_size=1&halo_size_interval=16&start_date=10-23-2026&num_days=1&channel=SEVENROOMS_WIDGET&selected_lang_code=en";
    const documentUrl = "https://example.org/committed-calendar";
    const normal = "https://example.org/api/availability?date=2026-10-23", otherPurpose = "https://example.org/api/public-options";
    const metadata = { url: bootstrap, method: "GET", resourceType: "xhr", status: 200, readPurpose };
    expect(isSafeRecipeUrl(bootstrap)).toBe(false); // This caused actual helper startup rejection when promoted.
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl: official, bookingUrl: null } } };
    const configurations: Array<{ initialUrls: string[]; deadlineAt: string }> = [];
    const resumeUrls: string[][] = [];
    const checkpoints: Array<{ controller: { observedNavigationUrls: string[]; observedReadUrls: string[]; observedEntryUrls: string[] } }> = [];
    const replies: unknown[] = [];
    const client = { helperEnvironment: () => ({ COURSE_DISCOVERY_BROWSER_TRANSPORT: "NATIVE_CHROME" }),
      checkpoint: async (_id, _token, value) => { checkpoints.push(structuredClone(value)); }, candidate: vi.fn(), activate: vi.fn() };
    let phase = 1, dataOpenDispatches = 0;
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string, params: { input?: Array<{ text: string }> } = {}) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        resumeUrls.push(JSON.parse(params.input![0].text).trustedResumeUrls);
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          const actions = phase === 1 ? [
            ["discovery_browser", { action: "open", url: official }],
            ["discovery_browser", { action: "finish" }],
            ["discovery_browser", { action: "open", url: normal }],
            ["discovery_browser", { action: "open", url: official }],
            ["discovery_propose_recipe", { recipe: { engine: "BROWSER_DOM", source: { bookingUrl: bootstrap } } }],
            ["discovery_propose_recipe", { recipe: { engine: "BROWSER_DOM", source: { bookingUrl: normal } } }],
          ] : [["discovery_browser", { action: "open", url: official }]];
          for (const [index, [tool, args]] of actions.entries()) await options.onMessage({ id: index + 1, method: "item/tool/call",
            params: { threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, reply => replies.push(reply));
          await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    const browserFactory = config => {
      configurations.push(config);
      // Mirror the unchanged fixed helper's strict startup check, without launching a process/browser.
      if (!config.initialUrls.every(isSafeRecipeUrl)) throw Object.assign(new Error("Invalid initial URL"), { code: "INVALID_INITIAL_URLS" });
      return { close: async () => {}, request: async action => {
        // Model only the fixed helper's explicit startup navigation authority;
        // no actual browser, provider dispatch or page transport is used.
        if (action.action === "open" && !config.initialUrls.includes(action.url))
          throw Object.assign(new Error("UNOBSERVED_NAVIGATION"), { code: "UNOBSERVED_NAVIGATION" });
        if (action.action === "open" && action.url === normal) dataOpenDispatches++;
        return { url: action.action === "open" && action.url === normal ? normal : documentUrl, browserTransport: "NATIVE_CHROME", controls: [], frames: [],
        requests: action.action === "finish" ? [] : [metadata,
          { url: normal, method: "GET", resourceType: "xhr", status: 200 },
          { url: otherPurpose, method: "HEAD", resourceType: "fetch", status: 200, readPurpose: "OTHER_PURPOSE" }] };
      } };
    };
    try {
      const run = currentJob => runCourseDiscoveryWorker({ job: currentJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex",
        processFactory, browserFactory, validateRecipe: async () => ({ valid: true }) }).catch(error => error);
      expect(await run(inputJob)).toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      const persisted = checkpoints.at(-1)!;
      expect(persisted.controller).toMatchObject({ observedNavigationUrls: [documentUrl], observedReadUrls: [normal, otherPurpose], observedEntryUrls: [] });
      const firstReply = replies[0] as { result: { contentItems: Array<{ text: string }> } };
      expect(JSON.parse(firstReply.result.contentItems[0].text).requests).toContainEqual(metadata);
      expect(JSON.stringify(replies)).toContain("DISCOVERY_SOURCE_NOT_OBSERVED");
      expect(JSON.stringify(replies)).toContain("UNOBSERVED_NAVIGATION");
      expect(JSON.stringify(replies)).not.toContain("INVALID_INITIAL_URLS");
      phase = 2;
      expect(await run({ ...inputJob, attempts: 2, checkpoint: persisted })).toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      expect(configurations).toHaveLength(3);
      for (const config of configurations) {
        expect(config.deadlineAt).toBe(workerWorkDeadline);
        expect(config.initialUrls.every(isSafeRecipeUrl)).toBe(true);
        expect(config.initialUrls).not.toContain(bootstrap);
      }
      for (const config of configurations.slice(1)) expect(config.initialUrls).toEqual([official, documentUrl]);
      expect(resumeUrls).toEqual([[], [documentUrl]]);
      expect(dataOpenDispatches).toBe(0);
      expect(client.candidate).not.toHaveBeenCalled(); expect(client.activate).not.toHaveBeenCalled();
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each(["current", "open", "finish", "navigation", "failed-inspect", "failed-replay"])("uses only a current fixed inspection for source evidence (%s)", async invalidation => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-inspector-source-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const officialUrl = "https://example.org/", bookingUrl = "https://booking.example.org/calendar";
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl, bookingUrl: null } } };
    const adapter = { family: "FOREUP", facilityId: 1, scheduleId: 2, bookingClassId: 3 };
    const recipe = { engine: "EXISTING_ADAPTER", source: { bookingUrl, providerFamily: "FOREUP" }, adapter };
    const hash = "a".repeat(64), requests: unknown[] = [], checkpoints: unknown[] = [], replies: unknown[] = [];
    const client = { helperEnvironment: () => ({}), checkpoint: async (_id, _token, value) => { checkpoints.push(value); },
      candidate: vi.fn(async () => ({ recipeHash: hash, challenges: [
        { id: "first", recipeHash: hash, input: { date: "2026-10-23" } }, { id: "second", recipeHash: hash, input: { date: "2026-10-24" } },
      ] })), verification: vi.fn(async () => ({})), activate: vi.fn(async () => ({})) };
    const actions: Array<[string, object]> = [["discovery_browser", { action: "open", url: officialUrl }],
      ["discovery_browser", { action: "inspect_adapter", url: bookingUrl }]];
    if (invalidation === "open") actions.push(["discovery_browser", { action: "open", url: officialUrl }]);
    if (invalidation === "finish") actions.push(["discovery_browser", { action: "finish" }]);
    if (invalidation === "navigation") actions.push(["discovery_browser", { action: "click", target: "00000000-0000-4000-8000-000000000001" }]);
    if (invalidation === "failed-inspect") actions.push(["discovery_browser", { action: "inspect_adapter", url: bookingUrl }]);
    actions.push(["discovery_propose_recipe", { recipe }]);
    let inspections = 0;
    const executeRecipe = vi.fn(async () => invalidation === "failed-replay" ? { status: "INCOMPLETE", complete: false } : { status: "EMPTY", complete: true });
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          for (const [index, [tool, args]] of actions.entries()) await options.onMessage({ id: index + 1, method: "item/tool/call",
            params: { threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, reply => replies.push(reply));
          await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
        }); return { turn: { id: "turn-1" } };
      } return {};
    } });
    try {
      const result = await runCourseDiscoveryWorker({ job: inputJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {},
        resolveCli: () => "fixed-codex", processFactory, validateRecipe: async () => ({ valid: true }), executeRecipe,
        browserFactory: () => ({ close: async () => {}, request: async action => {
          requests.push(action);
          if (action.action === "inspect_adapter") {
            if (++inspections > 1) throw Object.assign(new Error("Inspection failed"), { code: "ADAPTER_IDENTITY_MISMATCH" });
            return { url: officialUrl, text: "Public golf", controls: [], adapter };
          }
          return { url: action.action === "click" ? `${officialUrl}changed` : officialUrl, text: "Public golf", controls: [] };
        } }),
      }).catch(error => error);
      if (invalidation === "current") {
        expect(result.outcome).toBe("activated");
        expect(client.candidate).toHaveBeenCalledWith(inputJob.id, inputJob.leaseToken, expect.anything(), expect.any(AbortSignal),
          { officialUrl, observedBookingUrl: bookingUrl });
        expect(executeRecipe).toHaveBeenCalledTimes(2); expect(client.verification).toHaveBeenCalledTimes(2);
        expect(client.activate).toHaveBeenCalledOnce();
        expect(requests).toEqual([{ action: "open", url: officialUrl }, { action: "inspect_adapter", url: bookingUrl }]);
      } else {
        expect(result.code).toBe("DISCOVERY_NO_VERIFIED_RECIPE"); expect(client.activate).not.toHaveBeenCalled();
        if (invalidation === "failed-replay") { expect(client.candidate).toHaveBeenCalledOnce(); expect(executeRecipe).toHaveBeenCalledOnce(); }
        else { expect(client.candidate).not.toHaveBeenCalled(); expect(JSON.stringify(replies)).toContain("DISCOVERY_SOURCE_NOT_OBSERVED"); }
      }
      expect(checkpoints.every(value => !Object.hasOwn((value as { controller: object }).controller, "adapterObservation"))).toBe(true);
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each([false, true])("requires fresh controls after failed replay and bounds final activation (failure: %s)", async activationFails => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-replay-reopen-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const officialUrl = "https://example.org/";
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl, bookingUrl: officialUrl } } };
    const recipe = { engine: "EXISTING_ADAPTER", source: { bookingUrl: officialUrl }, adapter: { family: "FOREUP", facilityId: 1, scheduleId: 2, bookingClassId: 3 } };
    const hash = "a".repeat(64), replies: unknown[] = [], browserRequests: unknown[] = [], configurations: unknown[] = [];
    const closed: boolean[] = [];
    let checkpointsAtActivation: number | undefined;
    let failFeedbackCheckpoint = true;
    let completeTools: () => void;
    const toolsCompleted = new Promise<void>(resolve => { completeTools = resolve; });
    const client = { helperEnvironment: () => ({}), checkpoint: vi.fn((_id: string, _lease: string, payload: { controller?: { lastFeedback?: { code?: string } } }) => {
      if (failFeedbackCheckpoint && payload.controller?.lastFeedback?.code === "DISCOVERY_REPLAY_INCOMPLETE") {
        failFeedbackCheckpoint = false;
        throw new Error("SYNC_CHECKPOINT_UNAVAILABLE");
      }
      return Promise.resolve({});
    }),
      candidate: vi.fn(async () => ({ recipeHash: hash, challenges: [
        { id: "first", recipeHash: hash, input: { date: "2026-10-23" } },
        { id: "second", recipeHash: hash, input: { date: "2026-10-24" } },
      ] })), verification: vi.fn(async () => ({})), activate: vi.fn(async () => {
        checkpointsAtActivation = client.checkpoint.mock.calls.length;
        if (activationFails) throw Object.assign(new Error("Final activation unavailable"), { code: "DISCOVERY_ACTIVATION_REJECTED" });
        return {};
      }) };
    const executeRecipe = vi.fn(async () => {
      expect(closed.at(-1)).toBe(true);
      return executeRecipe.mock.calls.length === 1 ? { status: "INCOMPLETE", complete: false, evidence: { reason: "ADAPTER_READ_FAILED" } }
        : { status: "EMPTY", complete: true };
    });
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          const actions = [
            ["discovery_browser", { action: "open", url: officialUrl }],
            ["discovery_propose_recipe", { recipe }],
            ["discovery_browser", { action: "click", target: "00000000-0000-4000-8000-000000000001" }],
            ["discovery_checkpoint", { summary: "Old snapshot showed access required", outcome: "ACCESS_REQUIRED" }],
            ["discovery_browser", { action: "open", url: officialUrl }],
            ["discovery_propose_recipe", { recipe }],
            ...(activationFails ? [["discovery_browser", { action: "open", url: officialUrl }]] : []),
          ];
          for (const [index, [tool, args]] of actions.entries()) await options.onMessage({ id: index + 1, method: "item/tool/call",
            params: { threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, reply => replies.push(reply));
          await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
          completeTools();
        }); return { turn: { id: "turn-1" } };
      } return {};
    } });
    try {
      const result = await runCourseDiscoveryWorker({ job: inputJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {},
        resolveCli: () => "fixed-codex", processFactory, validateRecipe: async () => ({ valid: true }), executeRecipe,
        browserFactory: config => {
          configurations.push(config); const index = closed.length; closed.push(false);
          return { close: async () => { closed[index] = true; }, request: async action => {
            expect(closed[index]).toBe(false); browserRequests.push(action);
            return { url: officialUrl, text: "Public golf", controls: [], accessRequirementObserved: index === 0 };
          } };
        } }).catch(error => error);
      await toolsCompleted;
      if (activationFails) expect(result.code).toBe("DISCOVERY_ACTIVATION_REJECTED");
      else expect(result.outcome).toBe("activated");
      expect(client.candidate).toHaveBeenCalledTimes(2); expect(executeRecipe).toHaveBeenCalledTimes(3);
      expect(client.verification).toHaveBeenCalledTimes(2); expect(client.activate).toHaveBeenCalledOnce();
      expect(client.checkpoint).toHaveBeenCalledTimes(checkpointsAtActivation!);
      expect(failFeedbackCheckpoint).toBe(false);
      expect(replies).toHaveLength(activationFails ? 7 : 6);
      if (activationFails) expect(JSON.stringify(replies.at(-1))).toContain("DISCOVERY_CANCELLED");
      expect(browserRequests).toEqual([{ action: "open", url: officialUrl }, { action: "open", url: officialUrl }]);
      expect(configurations).toHaveLength(2);
      for (const config of configurations) expect(config).toMatchObject({ deadlineAt: workerWorkDeadline, initialUrls: [officialUrl] });
      expect(JSON.stringify(replies)).toContain("browserSessionClosed");
      expect(JSON.stringify(replies)).toContain("BROWSER_SESSION_CLOSED");
      expect(JSON.stringify(replies)).toContain("DISCOVERY_ACCESS_NOT_CONFIRMED");
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it("does not activate when the final heartbeat drain rejects or cancels", async () => {
    for (const abort of [false, true]) {
      const controller = new AbortController(), hash = "b".repeat(64);
      const client = { candidate: async () => ({ recipeHash: hash, challenges: [
        { id: "a", recipeHash: hash, input: {} }, { id: "b", recipeHash: hash, input: {} },
      ] }), verification: vi.fn(async () => ({})), activate: vi.fn() };
      const failure = Object.assign(new Error("Lease rejected"), { code: "DISCOVERY_LEASE_REJECTED" });
      const beforeActivate = async () => { if (abort) controller.abort(failure); else throw failure; };
      await expect(verifyDiscoveryCandidate({ client, job: job(), recipe: {}, signal: controller.signal,
        executeRecipe: async () => ({ status: "EMPTY", complete: true }), beforeActivate })).rejects.toBe(failure);
      expect(client.verification).toHaveBeenCalledTimes(2); expect(client.activate).not.toHaveBeenCalled();
    }
  });

  it("keeps observed controls usable when a proposal lacks booking-source evidence", async () => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-source-correction-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl: "https://example.org/", bookingUrl: null } } };
    const candidate = vi.fn(), replies: unknown[] = [];
    let closed = false, usableAfterRejection = false;
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          for (const [index, [tool, args]] of [
            ["discovery_browser", { action: "open", url: "https://example.org/" }],
            ["discovery_propose_recipe", { recipe: { source: { bookingUrl: "https://booking.example.org/" } } }],
            ["discovery_browser", { action: "observe" }],
          ].entries()) await options.onMessage({ id: index + 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, reply => replies.push(reply));
          await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      await expect(runCourseDiscoveryWorker({ job: inputJob, client: { helperEnvironment: () => ({}), checkpoint: async () => ({}), candidate },
        cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex", processFactory, validateRecipe: async () => ({ valid: true }),
        browserFactory: () => ({ request: async action => {
          if (action.action === "observe") usableAfterRejection = !closed;
          return { url: "https://example.org/", text: "Public golf", controls: [] };
        }, close: async () => { closed = true; } }),
      })).rejects.toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      expect(usableAfterRejection).toBe(true);
      expect(candidate).not.toHaveBeenCalled();
      expect(JSON.stringify(replies)).toContain("DISCOVERY_SOURCE_NOT_OBSERVED");
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it("keeps the browser open for local validation correction and carries safe feedback to the next attempt", async () => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-validation-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const checkpoint = vi.fn(async () => ({}));
    const candidate = vi.fn();
    const client = { helperEnvironment: () => ({}), checkpoint, candidate };
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl: "https://example.org/", bookingUrl: "https://example.org/" } } };
    let browserClosed = false, observedAfterValidation = false;
    const processFactory = (options) => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          for (const [index, [tool, args]] of [
            ["discovery_browser", { action: "open", url: "https://example.org/" }],
            ["discovery_propose_recipe", { recipe: {} }],
            ["discovery_browser", { action: "observe" }],
            ["discovery_checkpoint", { summary: "Needs another attempt", outcome: "UNSUPPORTED" }],
          ].entries()) await options.onMessage({ id: index + 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      await expect(runCourseDiscoveryWorker({ job: inputJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex", processFactory,
        validateRecipe: async () => ({ valid: false, issues: [{ path: "proof.venue.selector", code: "custom", message: SERVER_DOCUMENT_SELECTOR_MESSAGE }] }),
        browserFactory: () => ({ request: async action => {
          if (action.action === "observe") {
            observedAfterValidation = !browserClosed;
            return { url: "https://example.org/", text: "Public golf", controls: [],
              requests: [{ url: "https://example.org/optional", method: "GET", resourceType: "fetch", blockedReason: "UNSAFE_URL" }] };
          }
          return { url: "https://example.org/", text: "Public golf", controls: [] };
        }, close: async () => { browserClosed = true; } }),
      })).rejects.toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      expect(candidate).not.toHaveBeenCalled(); expect(observedAfterValidation).toBe(true);
      const stored = checkpoint.mock.calls.at(-1)![2];
      expect(stored).toMatchObject({ summary: "Needs another attempt", controller: {
        lastFeedback: { code: "DISCOVERY_BROWSER_INCOMPLETE", details: { requests: [{ code: "UNSAFE_URL" }] } },
        lastFailure: { code: "DISCOVERY_RECIPE_INVALID", details: { issues: [{ path: "proof.venue.selector", message: SERVER_DOCUMENT_SELECTOR_MESSAGE }] } },
      } });
      expect(readDiscoveryControllerCheckpoint(stored, "https://example.org/").lastFeedback).toEqual(stored.controller.lastFeedback);
      let retryInput: { previousDiagnostic?: unknown } | undefined;
      const retryFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string, params: { input: Array<{ text: string }> }) => {
        if (method === "account/read") return { account: { type: "chatgpt" } };
        if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "retry" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
        if (method === "turn/start") { retryInput = JSON.parse(params.input[0].text); queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "retry", turn: { id: "turn-2" } } }, () => {});
          await options.onMessage({ method: "turn/completed", params: { threadId: "retry", turn: { id: "turn-2", status: "completed" } } }, () => {});
        }); return { turn: { id: "turn-2" } }; }
        return {};
      } });
      await expect(runCourseDiscoveryWorker({ job: { ...inputJob, checkpoint: stored }, client, cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex", processFactory: retryFactory })).rejects.toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      expect(retryInput?.previousDiagnostic).toEqual(stored.controller.lastFailure);
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it("persists the underlying inspector failure after an observation with passive denials and normal model completion", async () => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-terminal-diagnostic-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const checkpoint = vi.fn(async () => ({}));
    const client = { helperEnvironment: () => ({}), checkpoint };
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl: "https://example.org/" } } };
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          for (const [index, args] of [
            { action: "open", url: "https://example.org/" },
            { action: "inspect_adapter", url: "https://example.org/" },
            { action: "observe" },
          ].entries()) await options.onMessage({ id: index + 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1",
            tool: "discovery_browser", arguments: args } }, () => {});
          await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      const failure = await runCourseDiscoveryWorker({ job: inputJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {},
        resolveCli: () => "fixed-codex", processFactory, browserFactory: () => ({ close: async () => {}, request: async action => {
          if (action.action === "inspect_adapter") throw Object.assign(new Error("private provider text"), { code: "ADAPTER_IDENTITY_MISMATCH" });
          if (action.action === "observe") return { url: "https://example.org/", text: "Public golf", controls: [], loading: false,
            requests: [{ url: "https://example.org/optional?private=value", method: "GET", resourceType: "xhr", blockedReason: "UNSAFE_URL" }] };
          return { url: "https://example.org/", text: "Public golf", controls: [], requests: [], loading: false };
        } }) }).catch(error => error);
      expect(failure).toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE", discoveryDiagnostic: {
        code: "NO_VERIFIED_RECIPE", reason: "ADAPTER_IDENTITY_MISMATCH" } });
      const stored = checkpoint.mock.calls.at(-1)![2];
      expect(stored.controller.lastFeedback).toMatchObject({ code: "DISCOVERY_BROWSER_INCOMPLETE", details: { requests: [{ code: "UNSAFE_URL" }] } });
      expect(stored.controller.terminalDiagnostic).toEqual(failure.discoveryDiagnostic);
      expect(stored.controller.lastFailure.details.failure.code).toBe("ADAPTER_IDENTITY_MISMATCH");
      expect(JSON.stringify(stored)).not.toContain("private provider text");
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each([false, true])("uses only current-context fixed-inspector proof (context reopened: %s)", async reopened => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-proof-context-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const client = { helperEnvironment: () => ({}), checkpoint: vi.fn(async () => ({})) };
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl: "https://example.org/", bookingUrl: "https://example.org/" } } };
    const observedAdapter = { family: "TEEITUP", alias: "public", facilityIds: [7], officialIdentityProof: { digest: "fixed-inspector-proof" } };
    const proposals: Array<{ adapter: { officialIdentityProof?: unknown } }> = [];
    const processFactory = options => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          const calls = [
            ["discovery_browser", { action: "open", url: "https://example.org/" }],
            ["discovery_browser", { action: "inspect_adapter", url: "https://example.org/" }],
            ...(reopened ? [["discovery_browser", { action: "open", url: "https://example.org/" }]] : []),
            ["discovery_propose_recipe", { recipe: { source: { bookingUrl: "https://example.org/" }, adapter: {
              ...observedAdapter, officialIdentityProof: { digest: "model-forged-proof" } } } }],
          ];
          for (const [index, [tool, args]] of calls.entries()) await options.onMessage({ id: index + 1, method: "item/tool/call", params: {
            threadId: "thread-1", turnId: "turn-1", tool, arguments: args } }, () => {});
          await options.onMessage({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      await expect(runCourseDiscoveryWorker({ job: inputJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {},
        resolveCli: () => "fixed-codex", processFactory, validateRecipe: async ({ recipe }) => { proposals.push(recipe); return { valid: false, issues: [] }; },
        browserFactory: () => ({ close: async () => {}, request: async action => ({ url: "https://example.org/", text: "Public course", controls: [], requests: [],
          ...(action.action === "inspect_adapter" ? { adapter: observedAdapter } : {}) }) }),
      })).rejects.toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      expect(proposals).toHaveLength(1);
      expect(proposals[0].adapter.officialIdentityProof).toEqual(reopened ? undefined : observedAdapter.officialIdentityProof);
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });

  it.each([403, 429])("retries HTTP %i only when eligible, with a fixed alternate transport and persisted observations", async status => {
    const sourceHome = mkdtempSync(join(tmpdir(), "discovery-fallback-test-"));
    writeFileSync(join(sourceHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    writeFileSync(join(sourceHome, "auth.json"), "test-auth");
    const configured: Array<{ deadlineAt: string; helperEnvironment: Record<string, string> }> = [];
    const observedUrl = "https://example.org/#teetimes";
    const openedUrls: string[] = [];
    const checkpoint = vi.fn(async () => ({}));
    const client = { helperEnvironment: () => ({ COURSE_DISCOVERY_BROWSER_TRANSPORT: "NATIVE_CHROME" }), checkpoint };
    const inputJob = { ...job(), request: { ...job().request, identity: { name: "Public golf", officialUrl: observedUrl, bookingUrl: observedUrl } } };
    const processFactory = (options) => ({ notify: vi.fn(), close: vi.fn(async () => {}), request: async (method: string) => {
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { model: "gpt-6.3-astra", thread: { id: "thread-1" }, approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") {
        queueMicrotask(async () => {
          await options.onMessage({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } }, () => {});
          await options.onMessage({ id: 1, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool: "discovery_browser", arguments: { action: "open", url: observedUrl } } }, () => {});
          await options.onMessage({ id: 2, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", tool: "discovery_checkpoint", arguments: { summary: "Bounded test complete", outcome: "UNSUPPORTED" } } }, () => {});
        });
        return { turn: { id: "turn-1" } };
      }
      return {};
    } });
    try {
      await expect(runCourseDiscoveryWorker({ job: inputJob, client, cwd: process.cwd(), sourceHome, recipeSchema: {}, resolveCli: () => "fixed-codex", processFactory,
        browserFactory: config => { configured.push(config); return { close: async () => {}, request: async input => {
          openedUrls.push(input.url);
          return { url: observedUrl, text: "Public page", controls: [], navigationStatus: status,
            browserTransport: config.helperEnvironment.COURSE_DISCOVERY_BROWSER_TRANSPORT, requestCount: 1, responseBytes: 100 };
        } }; },
      })).rejects.toMatchObject({ code: "DISCOVERY_NO_VERIFIED_RECIPE" });
      expect(configured).toHaveLength(status === 403 ? 2 : 1);
      expect(configured[0].helperEnvironment.COURSE_DISCOVERY_BROWSER_TRANSPORT).toBe("NATIVE_CHROME");
      if (status === 403) expect(configured[1].helperEnvironment.COURSE_DISCOVERY_BROWSER_TRANSPORT).toBe("PINNED_HTTP");
      expect(openedUrls).toEqual(Array.from({ length: status === 403 ? 2 : 1 }, () => observedUrl));
      expect(configured.every(config => config.deadlineAt === workerWorkDeadline)).toBe(true);
      expect(inputJob.deadlineAt).toBe(new Date(now + 900_000).toISOString());
      expect(checkpoint).toHaveBeenLastCalledWith("job-1", "private-lease-value", expect.objectContaining({ controller: expect.objectContaining({ observedNavigationUrls: [observedUrl], officialSourceObserved: true,
        browserTransport: status === 403 ? "PINNED_HTTP" : "NATIVE_CHROME", transportFallbackUsed: status === 403 }) }), expect.any(AbortSignal));
    } finally { rmSync(sourceHome, { recursive: true, force: true }); }
  });
});
