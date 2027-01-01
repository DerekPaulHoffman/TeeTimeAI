import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { prepareOwnedDesktopContinuation, readDesktopContinuationProduction } from "../../../scripts/automation/course-support-desktop-continuation.mjs";

const PARENT = "11111111-2222-4333-8444-555555555555";
const CHILD = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const TURN = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const REF = "course-assignment-12345678-1234-4234-8234-123456789abc";
const BEFORE = "a".repeat(40), CURRENT = "b".repeat(40);
const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) {
  if (!resolve(root).startsWith(join(tmpdir(), "course-desktop-continuation-"))) throw new Error("Unexpected test cleanup target");
  rmSync(root, { recursive: true, force: true });
} });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "course-desktop-continuation-")); roots.push(root);
  const selected = join(root, "selected"), worker = join(root, "worker"), common = join(root, "common");
  for (const dir of [selected, worker, common, join(selected, ".codex-artifacts"), join(selected, "docs")]) mkdirSync(dir);
  writeFileSync(join(selected, "docs", "course-support-full-repair-continuation.md"), "Trusted original-owner continuation guide.");
  writeFileSync(join(selected, "docs", "course-support-assigned-worker.md"), "Trusted original scoped assignment guide.");
  writeFileSync(join(selected, "docs", "simulator-support-continuation-worker.md"), "Trusted original simulator continuation guide.");
  const launcherPath = join(root, "launcher.receipt.private.json");
  const launcher = { schemaVersion: 1, status: "DESKTOP_REQUESTED", executionMode: "DESKTOP", threadId: CHILD,
    cwd: worker, baseSha: BEFORE, branch: "automation/course-support-test", model: "gpt-6.3-astra", authentication: "ChatGPT",
    approvalPolicy: "never", sandbox: { type: "dangerFullAccess" }, activePermissionProfile: { id: ":danger-full-access" } };
  writeFileSync(launcherPath, JSON.stringify(launcher));
  const context = { kind: "course_support_preflight_context", exactHead: true, selectedCheckout: selected };
  const item = { kind: "OWNED_OUTDOOR_FULL_REPAIR", assignmentRef: REF, threadId: CHILD,
    launcherReceiptPath: launcherPath, batchReference: "owned-batch-reference", baseSha: BEFORE, releaseSha: BEFORE };
  const request = vi.fn(async (method: string) => {
    if (method === "initialize") return {};
    if (method === "account/read") return { account: { type: "chatgpt" } };
    if (method === "thread/read") return { thread: { id: CHILD, cwd: worker, status: { type: "idle" } } };
    if (method === "thread/turns/list") return { data: [{ id: TURN, status: "completed", error: null, itemsView: "notLoaded", items: [], completedAt: 1700000000 }] };
    throw new Error("Unexpected native operation");
  });
  const client = { request, notify: vi.fn(), close: vi.fn(async () => {}) };
  const deps = { environment: { CODEX_THREAD_ID: PARENT }, approvedCheckouts: [selected], now: () => Date.parse("2030-01-01T00:00:00.000Z"),
    readWakeProof: vi.fn(async ({ item, currentSha }: { item: Record<string, unknown>; currentSha: string }) => {
      const at = deps.now();
      const keys = Object.keys(item).filter(k => k !== "sharedWriterTick").sort();
      return JSON.stringify({ outcome: "implementation_wake_checked", baseSha: currentSha, checkedAt: new Date(at).toISOString(),
        tick: "course-" + Math.floor(at / 600000), digest: createHash("sha256").update(JSON.stringify(item, keys)).digest("hex") });
    }),
    inspectCli: vi.fn(() => ({ status: "current", cliPath: join(selected, "codex.exe") })),
    resolveRuntime: vi.fn(() => ({ status: "available", nodePath: process.execPath })), clientFactory: vi.fn(() => client),
    readProductionProof: vi.fn(() => ({ source: "git", state: "READY", branch: "main", commitSha: CURRENT,
      deploymentId: "dpl_qualified", aliases: ["teetimespot.com", "www.teetimespot.com"] })),
    git: vi.fn((cwd: string, args: string[]) => {
      if (args[0] === "ls-remote") return CURRENT + "\trefs/heads/main";
      if (args[0] === "merge-base") return "";
      if (args[0] === "status") return "";
      if (args[0] === "branch") return launcher.branch;
      if (args[1] === "--git-common-dir") return common;
      if (args[1] === "--absolute-git-dir") return worker;
      return cwd === worker ? BEFORE : CURRENT;
    }),
  };
  return { root, selected, worker, launcherPath, launcher, context, item, deps, client };
}

describe("source reconciliation observes current canonical deployments", () => {
  const deployment = () => ({ id: "dpl_current", url: "current.example.vercel.app", source: "git", readyState: "READY",
    projectId: "prj_dI6LhLrDCSq06xgvtNvaKtF6Uz7Y", gitSource: { type: "github", repoId: 978781158, ref: "main", sha: CURRENT },
    env: { ignoredPrivateValue: "never-return-this" } });
  const read = (responses: ReturnType<typeof deployment>[]) => {
    const execute = vi.fn(() => JSON.stringify(responses.shift()));
    const proof = readDesktopContinuationProduction({ selected: "/approved", nodePath: process.execPath, currentSha: CURRENT },
      execute as unknown as typeof import("node:child_process").execFileSync);
    return { proof, execute };
  };
  it("checks both real alias targets and returns only bounded Git evidence", () => {
    const { proof, execute } = read([deployment(), deployment()]);
    expect(proof).toMatchObject({ commitSha: CURRENT, state: "READY", aliases: ["teetimespot.com", "www.teetimespot.com"] });
    expect(JSON.stringify(proof)).not.toContain("never-return-this");
    expect(execute.mock.calls.map(call => (call as unknown as [string, string[]])[1].slice(1)))
      .toEqual(["teetimespot.com", "www.teetimespot.com"].map(alias => ["api", `/v13/deployments/${alias}`, "--method", "GET", "--scope", "derekpaulhoffmans-projects"]));
  });
  it.each(["project", "repo", "branch", "sha", "source", "building", "split-id", "split-url"])("rejects %s deployment drift", scenario => {
    const first = deployment(), second = deployment();
    if (scenario === "project") first.projectId = "another-project";
    if (scenario === "repo") first.gitSource.repoId++;
    if (scenario === "branch") first.gitSource.ref = "feature/other";
    if (scenario === "sha") first.gitSource.sha = BEFORE;
    if (scenario === "source") first.source = "cli";
    if (scenario === "building") first.readyState = "BUILDING";
    if (scenario === "split-id") second.id = "dpl_other";
    if (scenario === "split-url") second.url = "another.example.vercel.app";
    expect(read([first, second]).proof).toBeNull();
  });
});

describe("original Desktop full-repair continuation", () => {
  async function expiredRecoveryFixture() {
    const f = fixture();
    const pending = { ...f.item, releaseSha: null, continuationMode: "PENDING_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR" };
    const wake = await prepareOwnedDesktopContinuation({ context: f.context, item: pending }, f.deps);
    expect(wake).toMatchObject({ outcome: "desktop_continuation_message_required", messageRequired: true });
    const wakeBytes = readFileSync(wake.receiptPath, "utf8"), launcherBytes = readFileSync(f.launcherPath, "utf8");
    const endedAt = Date.parse("2030-01-01T00:04:00.000Z") / 1000;
    const endedTurn = "cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa";
    f.deps.now = () => Date.parse("2030-01-01T00:20:00.000Z");
    const request = f.client.request.getMockImplementation()!;
    f.client.request.mockImplementation(async method => method === "thread/turns/list" ? { data: [{
      id: endedTurn, status: "completed", error: null, itemsView: "notLoaded", items: [], completedAt: endedAt,
    }] } : request(method));
    const item = { ...pending, observeExpiredRecovery: { revision: 1, leaseExpiresAt: "2030-01-01T00:16:00.000Z" } };
    const observation = join(f.selected, ".codex-artifacts", `desktop-recovery-observed-${REF}.private.json`);
    return { ...f, item, wake, wakeBytes, launcherBytes, endedAt, endedTurn, observation };
  }

  it("receipts an expired same-owner recovery only after a different completed native turn without waking it again", async () => {
    const f = await expiredRecoveryFixture();
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps))
      .toEqual({ outcome: "original_recovery_completed", messageRequired: false, monitoringVerified: false });
    expect(JSON.parse(readFileSync(f.observation, "utf8"))).toEqual({
      kind: "ENDED_IDLE_RECOVERY", assignmentRef: REF, owner: CHILD, batch: f.item.batchReference,
      base: BEFORE, runtime: CURRENT, expires: f.item.observeExpiredRecovery.leaseExpiresAt,
      priorTurn: TURN, turn: f.endedTurn, prepared: "2030-01-01T00:00:00.000Z",
      completed: f.endedAt, observed: f.deps.now(),
    });
    expect(readFileSync(f.wake.receiptPath, "utf8")).toBe(f.wakeBytes);
    expect(readFileSync(f.launcherPath, "utf8")).toBe(f.launcherBytes);
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
    expect(f.client.close).toHaveBeenCalledTimes(2);
  });

  it.each(["same-turn", "active", "failed", "duplicate-turns", "before-wake", "future-completion", "unexpired", "wrong-revision"])(
    "does not create an ended recovery receipt for %s evidence", async scenario => {
      const f = await expiredRecoveryFixture(), request = f.client.request.getMockImplementation()!;
      if (scenario === "unexpired") f.item.observeExpiredRecovery.leaseExpiresAt = "2030-01-01T00:21:00.000Z";
      if (scenario === "wrong-revision") f.item.observeExpiredRecovery.revision = 2;
      f.client.request.mockImplementation(async method => {
        if (scenario === "active" && method === "thread/read")
          return { thread: { id: CHILD, cwd: f.worker, status: { type: "active" } } };
        if (method === "thread/turns/list") {
          const turn = { id: scenario === "same-turn" ? TURN : f.endedTurn,
            status: scenario === "failed" ? "failed" : "completed", error: null,
            itemsView: "notLoaded", items: [], completedAt: scenario === "before-wake"
              ? Date.parse("2029-12-31T23:59:00.000Z") / 1000 : scenario === "future-completion"
              ? Date.parse("2030-01-01T00:21:00.000Z") / 1000 : f.endedAt };
          return { data: scenario === "duplicate-turns" ? [turn, turn] : [turn] };
        }
        return request(method);
      });
      const operation = prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps);
      if (["failed", "duplicate-turns"].includes(scenario))
        await expect(operation).rejects.toThrow("ORIGINAL_TERMINAL_TURN_REQUIRED");
      else await expect(operation).resolves.toMatchObject({ messageRequired: false,
        outcome: scenario === "active" ? "original_worker_active" : scenario === "same-turn"
          ? "prior_continuation_not_observed" : "original_recovery_unconfirmed" });
      expect(existsSync(f.observation)).toBe(false);
      expect(readFileSync(f.wake.receiptPath, "utf8")).toBe(f.wakeBytes);
      expect(readFileSync(f.launcherPath, "utf8")).toBe(f.launcherBytes);
      expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
    },
  );

  it.each(["gpt-6.2-astra", "gpt-6-sol"])("rejects unrecognized %s launch proof", async model => {
    const f = fixture();
    writeFileSync(f.launcherPath, JSON.stringify({ ...f.launcher, model }));
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps)).rejects.toThrow("ORIGINAL_DESKTOP_PROOF_REQUIRED");
  });

  it.each(["gpt-6.1-sol", "gpt-6.3-astra"])("returns expired implementation to its %s owner on Astra without broadening its actions", async model => {
    const f = fixture();
    f.launcher.model = model;
    writeFileSync(f.launcherPath, JSON.stringify(f.launcher));
    const item = { ...f.item, releaseSha: null, continuationMode: "PENDING_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR" };
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ outcome: "desktop_continuation_message_required", threadId: CHILD,
      monitoringVerified: false, prompt: expect.stringContaining("do not import newer main before recovery") });
    expect(result.model).toBe("gpt-6.3-astra");
    expect(result.prompt).toContain("Use only gpt-6.3-astra through the existing ChatGPT sign-in");
    expect(result.prompt).toContain("same-owner recovery");
    expect(result.prompt).toContain("course-support-assigned-worker.md");
    expect(result.prompt).toContain("no new action, public read, path, lease, source change or full-repair authority");
    expect(f.deps.readProductionProof).toHaveBeenCalledOnce();
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });

  it.each(["active", "failed-turn", "changed-base", "unqualified-production"])("preserves an unstarted implementation on %s evidence", async scenario => {
    const f = fixture(), request = f.client.request.getMockImplementation()!, git = f.deps.git.getMockImplementation()!;
    f.client.request.mockImplementation(async method => {
      if (scenario === "active" && method === "thread/read") return { thread: { id: CHILD, cwd: f.worker, status: { type: "active" } } };
      if (scenario === "failed-turn" && method === "thread/turns/list") return { data: [{ id: TURN, status: "failed", error: null,
        itemsView: "notLoaded", items: [], completedAt: 1700000000 }] };
      return request(method);
    });
    if (scenario === "changed-base") f.deps.git.mockImplementation((cwd, args) => cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD" ? CURRENT : git(cwd, args));
    if (scenario === "unqualified-production") f.deps.readProductionProof.mockReturnValue(null as never);
    const operation = prepareOwnedDesktopContinuation({ context: f.context,
      item: { ...f.item, releaseSha: null, continuationMode: "PENDING_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR" } }, f.deps);
    if (["active", "unqualified-production"].includes(scenario)) await expect(operation).resolves.toMatchObject({ messageRequired: false });
    else await expect(operation).rejects.toThrow();
    expect(existsSync(join(f.selected, ".codex-artifacts", `desktop-pending-implementation-${REF}.private.json`))).toBe(false);
  });

  describe("contract-only implementation recovery", () => {
    const path = "src/lib/automation/provider-contract-inspection.ts";
    function contract() {
      const f = fixture(), git = f.deps.git.getMockImplementation()!;
      f.deps.git.mockImplementation((cwd, args) => args[0] === "log" ? "" : git(cwd, args));
      const item = { ...f.item, continuationMode: "CONTRACT_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR",
        releaseSha: null, plannedPaths: [path] };
      const marker = join(f.selected, ".codex-artifacts", `desktop-contract-implementation-${REF}.private.json`);
      return { ...f, marker, item, run: (change = {}) =>
        prepareOwnedDesktopContinuation({ context: f.context, item: { ...item, ...change } }, f.deps) };
    }

    const tick = "course-3155760";
    function writers() {
      const first = contract(), second = fixture();
      const otherId = "dddddddd-cccc-4eee-8fff-aaaaaaaaaaaa";
      const ref = "course-assignment-12345678-1234-4234-8234-123456789abd";
      const launcher = { ...second.launcher, threadId: otherId };
      writeFileSync(second.launcherPath, JSON.stringify(launcher));
      second.deps.approvedCheckouts = [first.selected];
      const request = second.client.request.getMockImplementation()!;
      second.client.request.mockImplementation(async method => method === "thread/read"
        ? { thread: { id: otherId, cwd: second.worker, status: { type: "idle" } } } : request(method));
      const item = { ...second.item, assignmentRef: ref, threadId: otherId, batchReference: "other-batch",
        continuationMode: "PENDING_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR", releaseSha: null };
      const dir = join(first.selected, ".codex-artifacts");
      return { first, second, item, gate: join(dir, `desktop-writer-${tick}.private.json`),
        secondMarker: join(dir, `desktop-pending-implementation-${ref}.private.json`),
        runSecond: (sharedWriterTick = tick) => prepareOwnedDesktopContinuation({
          context: first.context, item: { ...item, sharedWriterTick },
        }, second.deps) };
    }

    it.each(["contract", "pending"])("keeps both markers free when a different writer starts after planning a %s wake", async kind => {
      const f = writers();
      const contract = kind === "contract";
      const target = contract ? f.first : f.second;
      const qualify = () => contract ? f.first.run({ sharedWriterTick: tick }) : f.runSecond();
      const read = target.deps.readWakeProof.getMockImplementation()!;
      target.deps.readWakeProof.mockImplementationOnce(async input => {
        expect(target.deps.readProductionProof).toHaveBeenCalledTimes(contract ? 2 : 1);
        expect(target.client.request).toHaveBeenCalledWith("thread/turns/list", expect.anything());
        return JSON.stringify({ ...JSON.parse(await read(input)), digest: null });
      });
      expect(await qualify()).toMatchObject({ outcome: "deferred_busy", messageRequired: false });
      expect(target.deps.readWakeProof).toHaveBeenCalledTimes(1);
      expect(readdirSync(join(f.first.selected, ".codex-artifacts"))).toEqual([]);
      expect(existsSync(f.first.marker) || existsSync(f.secondMarker) || existsSync(f.gate)).toBe(false);
      expect(await qualify()).toMatchObject({ messageRequired: true });
      expect(await qualify()).toMatchObject({ messageRequired: false });
      expect(target.deps.readWakeProof).toHaveBeenCalledTimes(2);
    });

    it("defers a failed eligibility read without preventing another original writer from working", async () => {
      const f = writers();
      f.first.deps.readWakeProof.mockRejectedValueOnce(Error("timeout"));
      expect(await f.first.run({ sharedWriterTick: tick })).toMatchObject({
        outcome: "implementation_qualification_unavailable", messageRequired: false });
      expect(existsSync(f.first.marker) || existsSync(f.gate)).toBe(false);
      expect(await f.runSecond()).toMatchObject({ messageRequired: true });
    });

    it.each([30001, 600000])("keeps the gate and wake open if the last native check takes us to %ims", async end => {
      const f = writers(), start = f.first.deps.now(), request = f.first.client.request.getMockImplementation()!;
      let elapsed = end === 600000 ? 599900 : 0;
      f.first.deps.now = () => start + elapsed;
      f.first.client.request.mockImplementation(async method => {
        if (method === "thread/read" && f.first.deps.readWakeProof.mock.calls.length) elapsed = end;
        return request(method);
      });
      expect(await f.first.run({ sharedWriterTick: tick })).toMatchObject({ outcome: "deferred_busy", messageRequired: false });
      expect(elapsed).toBe(end);
      expect(f.first.deps.readWakeProof).toHaveBeenCalledTimes(1);
      expect(existsSync(f.first.marker) || existsSync(f.gate)).toBe(false);
    });

    it("lets only one qualified writer consume an intent in a race and keeps the other wake for a later plan", async () => {
      const f = writers();
      const results = await Promise.all([f.first.run({ sharedWriterTick: tick }), f.runSecond()]);
      expect(results.filter((r: { messageRequired: boolean }) => r.messageRequired)).toHaveLength(1);
      const winner = results[0].messageRequired ? 0 : 1;
      const markers = [f.first.marker, f.secondMarker];
      expect(results[1 - winner]).toEqual({ outcome: "deferred_busy", messageRequired: false, monitoringVerified: false });
      expect(existsSync(markers[1 - winner])).toBe(false);
      const saved = readFileSync(markers[winner]);
      expect(JSON.parse(readFileSync(f.gate, "utf8"))).toMatchObject({ sharedWriterTick: tick,
        assignmentRef: winner === 0 ? REF : f.item.assignmentRef });
      const next = "course-3155761";
      f.first.deps.now = f.second.deps.now = () => Date.parse("2030-01-01T00:10:00.000Z");
      const runs = [(sharedWriterTick: string) => f.first.run({ sharedWriterTick }), f.runSecond];
      expect(await runs[winner](next)).toMatchObject({ outcome: "already_requested", messageRequired: false });
      expect(await runs[1 - winner](next)).toMatchObject({ messageRequired: true, receiptPath: markers[1 - winner] });
      expect(readFileSync(markers[winner])).toEqual(saved);
    });

    it("ignores an active owner, skips a spent tick before native inspection and lets data-only work proceed", async () => {
      const f = writers(), request = f.first.client.request.getMockImplementation()!;
      f.first.client.request.mockImplementation(async method => method === "thread/read"
        ? { thread: { id: CHILD, cwd: f.first.worker, status: { type: "active" } } } : request(method));
      expect(await f.first.run({ sharedWriterTick: tick })).toMatchObject({ outcome: "original_worker_active" });
      expect(existsSync(f.gate)).toBe(false);
      expect(await f.runSecond()).toMatchObject({ messageRequired: true });
      f.first.client.request.mockImplementation(request);
      expect(await f.first.run({ sharedWriterTick: tick })).toMatchObject({ outcome: "deferred_busy", messageRequired: false });
      expect(f.first.deps.clientFactory).toHaveBeenCalledOnce();
      expect(existsSync(f.first.marker)).toBe(false);
      const data = { ...f.first.item, plannedPaths: undefined, releaseSha: BEFORE, continuationMode: "DATA_ONLY" };
      const run = (change = {}) => prepareOwnedDesktopContinuation({
        context: f.first.context, item: { ...data, ...change },
      }, f.first.deps);
      await expect(run({ sharedWriterTick: tick })).rejects.toThrow("INVALID_SHARED_WRITER_TICK");
      expect(await run()).toMatchObject({ messageRequired: true });
    });

    it.each(["../outside", "course-1/other", "course-01", "course-123456789000", 123, null])(
      "refuses a malformed shared gate %j before inspecting the worker", async sharedWriterTick => {
        const f = contract();
        await expect(f.run({ sharedWriterTick })).rejects.toThrow("INVALID_SHARED_WRITER_TICK");
        expect(f.deps.clientFactory).not.toHaveBeenCalled();
        expect(existsSync(f.marker)).toBe(false);
      });

    it.each(["busy","queued","new turn","new completion"])("preserves the gate if the owner changes during qualification (%s)",async reason=>{
      const f=writers(), request=f.first.client.request.getMockImplementation()!;
      f.first.client.request.mockImplementation(async method=>{
        if(f.first.deps.readProductionProof.mock.calls.length===2) {
          if(method==="thread/read" && (reason==="busy" || reason==="queued"))
            return {thread:{id:CHILD,cwd:f.first.worker,status:{type:reason==="busy"?"active":"idle"},queuedMessages:["pending"]}};
          if(method==="thread/turns/list")return {data:[{id:reason==="new turn"?PARENT:TURN,status:"completed",
            error:null,itemsView:"notLoaded",items:[],completedAt:reason==="new completion"?1700000001:1700000000}]};
        }
        return request(method);
      });
      expect(await f.first.run({sharedWriterTick:tick})).toMatchObject({messageRequired:false,outcome:"contract_evidence_changed"});
      expect(existsSync(f.first.marker)).toBe(false);
      expect(existsSync(f.gate)).toBe(false);
      expect(await f.runSecond()).toMatchObject({messageRequired:true});
    });
    it.each(["different deployment", "changed alias", "no proof"])("preserves the single wake on %s after native observation", async reason => {
      const f = contract(), proof = f.deps.readProductionProof.getMockImplementation()!();
      f.deps.readProductionProof.mockReturnValueOnce(proof);
      if (reason === "no proof") f.deps.readProductionProof.mockImplementationOnce(() => { throw Error("timeout"); });
      else f.deps.readProductionProof.mockReturnValueOnce(reason === "changed alias"
        ? { ...proof, aliases: ["teetimespot.com"] } : { ...proof, deploymentId: "dpl_other" });
      await expect(f.run({sharedWriterTick:tick})).resolves.toMatchObject({messageRequired:false,monitoringVerified:false});
      expect(f.deps.readProductionProof).toHaveBeenCalledTimes(2);
      expect(existsSync(f.marker)).toBe(false);
      expect(existsSync(join(f.selected, ".codex-artifacts", `desktop-writer-${tick}.private.json`))).toBe(false);
      expect(f.client.close).toHaveBeenCalledOnce();
    });

    it("binds renewal, offline tests and the authorized pre-push checkpoint to the recovered owner in order", async () => {
      const f = contract();
      const guide = readFileSync(resolve("docs", "course-support-full-repair-continuation.md"));
      writeFileSync(join(f.selected, "docs", "course-support-full-repair-continuation.md"), guide);
      const { prompt } = await f.run();
      const section = guide.toString("utf8").split("## CONTRACT_IMPLEMENTATION")[1].split("## Other continuation modes")[0];
      expect(prompt).toContain(createHash("sha256").update(guide).digest("hex"));
      expect(prompt).toContain("Ready Git deployment dpl_qualified");
      for (const [text, ref] of [[prompt, f.item.batchReference], [section, "<reference>"]]) {
        let previous = -1;
        for (const step of ["Before recovery, check remote main and both production aliases", `recover --batch-ref ${ref}`,
          "After recovery, recheck remote main and both production aliases", `packet --batch-ref ${ref}`, "ownedLeaseSnapshotAt",
          `heartbeat --batch-ref ${ref} --status IMPLEMENTING`, "heartbeatRecorded=true", "releaseSha=null", "leaseExpiresAt",
          "every four minutes", "focused offline tests", "git rev-parse HEAD",
          `heartbeat --batch-ref ${ref} --status VERIFYING --release-sha <sha>`]) {
          const offset = text.indexOf(step);
          expect(offset, step).toBeGreaterThan(previous);
          previous = offset;
        }
        expect(text).toContain("send or queue email");
        for(const hint of ["renewal.checkAt","renewal.nextPollMs","same test handle","matching expiry"])
          expect(text).toContain(hint);
        expect(text).toContain("failed protected");
        expect(text).not.toMatch(/--current-runtime|--watch|git push|--force|verify-release/);
      }
      expect(section).toContain("Never renew while idle or after a stop");
      expect(section).toContain("including other edits in a claimed file");
      expect(section).toContain("Only if the original assignment already authorizes pre-push registration");
      expect(section).toContain("Never repeat a rejected or ambiguous operation");
      expect(section).toContain("Registration does not prove deployment or monitoring");
    });

    it("never spends the one wake on a missing guide or repeats it after an interrupted checkpoint", async () => {
      const f = contract();
      const guidePath = join(f.selected, "docs", "course-support-full-repair-continuation.md");
      const guide = readFileSync(guidePath);
      rmSync(guidePath);
      await expect(f.run()).rejects.toMatchObject({ code: "ENOENT" });
      expect(existsSync(f.marker)).toBe(false);
      writeFileSync(guidePath, guide);
      await expect(f.run()).resolves.toMatchObject({ messageRequired: true, monitoringVerified: false });
      const prior = readFileSync(f.marker);
      f.client.request.mockClear().mockRejectedValue(new Error("Must not inspect the interrupted original again"));
      const git = f.deps.git.getMockImplementation()!;
      f.deps.git.mockImplementation((cwd, args) => cwd === f.worker && args[1] === "HEAD" ? "c".repeat(40) : git(cwd, args));
      await expect(f.run()).resolves.toEqual({ outcome: "already_requested", messageRequired: false, monitoringVerified: false });
      expect(f.client.request).not.toHaveBeenCalled();
      expect(readFileSync(f.marker)).toEqual(prior);
    });

    it("binds one wake to the same original owner, path set and assignment across later deployments", async () => {
      const f = contract();
      writeFileSync(f.launcherPath, JSON.stringify({ ...f.launcher, model: "gpt-6.1-sol" }));
      const result = await f.run();
      expect(result).toMatchObject({ messageRequired: true, model: "gpt-6.3-astra", threadId: CHILD, receiptPath: f.marker,
        monitoringVerified: false });
      const prompt = result.prompt;
      for (const required of ["courseWorkerNativeIdentity", "Continuation mode: CONTRACT_IMPLEMENTATION", BEFORE,
        "IMPLEMENT_REUSABLE_SUPPORT", "INSPECT_PROVIDER_CONTRACT", "No additional paths, research", "customer rechecks or email",
        createHash("sha256").update(JSON.stringify([path])).digest("hex")]) expect(prompt).toContain(required);
      const recover = prompt.indexOf("recover --batch-ref " + f.item.batchReference);
      const update = prompt.indexOf("fast-forward only");
      const packet = prompt.indexOf("packet --batch-ref " + f.item.batchReference);
      expect(recover).toBeGreaterThan(0);
      expect(update).toBeGreaterThan(recover);
      expect(packet).toBeGreaterThan(update);
      expect(prompt).not.toMatch(/INVESTIGATE_PUBLIC_SOURCE|full-repair release authorization|claim the necessary paths/);
      expect(prompt).not.toContain(path);
      expect(f.deps.git).toHaveBeenCalledWith(f.selected,
        ["log", "-1", "--full-history", "--format=%H", BEFORE + ".." + CURRENT, "--", ":(icase,literal)" + path]);
      expect(f.deps.git).toHaveBeenCalledWith(f.selected, ["ls-remote", "--exit-code", "origin", "refs/heads/main"]);
      expect(JSON.parse(readFileSync(f.marker, "utf8"))).toMatchObject({ continuationMode: "CONTRACT_IMPLEMENTATION",
        plannedPathCount: 1, priorTurnId: TURN, childThreadId: CHILD, status: "REQUESTED_NOT_ACKNOWLEDGED" });
      const next = "c".repeat(40), git = f.deps.git.getMockImplementation()!;
      f.deps.git.mockImplementation((cwd, args) =>
        cwd === f.selected && args[0] === "rev-parse" && ["HEAD", "origin/main"].includes(args[1]) ? next : git(cwd, args));
      await expect(f.run()).resolves.toMatchObject({ outcome: "already_requested", messageRequired: false });
      expect(f.deps.clientFactory).toHaveBeenCalledOnce();
      expect(f.client.request.mock.calls.some(([method]) => /start|resume|steer|send/u.test(method))).toBe(false);
    });

    it.each(["imported", "dirty", "different-path", "other-owner", "wrong-base", "wrong-batch", "prior-error",
      "no-turn", "future", "legacy", "corrupt"])("withholds stale plans after an attempted wake (%s)", async scenario => {
      const f = contract();
      await f.run();
      const receipt = JSON.parse(readFileSync(f.marker, "utf8"));
      if (scenario === "other-owner") receipt.childThreadId = PARENT;
      if (scenario === "wrong-base") receipt.baseSha = CURRENT;
      if (scenario === "wrong-batch") receipt.batchReference = "another-batch";
      if (scenario === "prior-error") receipt.priorTurnError = "interrupted";
      if (scenario === "no-turn") delete receipt.priorTurnId;
      if (scenario === "future") receipt.preparedAt = "2040-01-01T00:00:00.000Z";
      if (scenario === "legacy") delete receipt.plannedPathsDigest;
      const saved = scenario === "corrupt" ? "{" : JSON.stringify(receipt);
      writeFileSync(f.marker, saved);
      const git = f.deps.git.getMockImplementation()!;
      f.deps.git.mockImplementation((cwd, args) => {
        if (cwd === f.worker && args[0] === "status" && scenario === "dirty") return " M " + path;
        if (cwd === f.worker && args[1] === "HEAD") return CURRENT;
        return git(cwd, args);
      });
      const change = scenario === "different-path" ? { plannedPaths: ["src/other.ts"] } : {};
      expect(await f.run(change)).toEqual({ messageRequired: false, monitoringVerified: false,
        outcome: ["imported", "dirty"].includes(scenario) ? "already_requested" : "original_recovery_unconfirmed" });
      expect(f.deps.clientFactory).toHaveBeenCalledOnce();
      expect(f.deps.readProductionProof).toHaveBeenCalledTimes(2);
      expect(readFileSync(f.marker, "utf8")).toBe(saved);
    });

    it.each([{ releaseSha: BEFORE }, { continuationTrigger: undefined }, { plannedPaths: [] }, { plannedPaths: [path, path] },
      { plannedPaths: ["../other.ts"] }, { plannedPaths: ["/absolute.ts"] }, { plannedPaths: [" src/unsafe.ts"] },
      { sourceReconciliationOnly: true }, { expiredDemandRecoveryOnly: true }, { failedLearningProgress: {} },
      { observeExpiredRecovery: {} }, { allowedActions: ["INVESTIGATE_PUBLIC_SOURCE"] }, { verificationRequests: [{}] },
    ])("refuses expanded or invalid contract evidence %j", async change => {
      const f = contract();
      await expect(f.run(change)).rejects.toThrow();
      expect(f.deps.clientFactory).not.toHaveBeenCalled();
      expect(existsSync(f.marker)).toBe(false);
    });

    it.each(["changed-base", "dirty", "branch", "other-worker", "active", "failed", "future", "path-history",
      "not-ready", "worker-moved", "main-moved", "dirty-after-read", "origin-moved",
      "remote-moved", "remote-absent", "remote-ambiguous", "remote-error"])("preserves the contract wake on %s", async scenario => {
      const f = contract(), git = f.deps.git.getMockImplementation()!, request = f.client.request.getMockImplementation()!;
      if (scenario === "not-ready") f.deps.readProductionProof.mockReturnValue(null as never);
      f.deps.git.mockImplementation((cwd, args) => {
        if (scenario === "path-history" && args[0] === "log") return "d".repeat(40);
        if (args[0] === "ls-remote") {
          if (scenario === "remote-error") throw Error("unavailable");
          if (scenario === "remote-absent") return "";
          if (scenario === "remote-moved") return BEFORE + "\trefs/heads/main";
          if (scenario === "remote-ambiguous") return CURRENT + "\trefs/heads/main\n" + BEFORE + "\trefs/heads/main";
        }
        if (f.deps.clientFactory.mock.calls.length && scenario === "dirty-after-read" && cwd === f.worker && args[0] === "status") return " M changed.ts";
        if (f.deps.clientFactory.mock.calls.length && scenario === "origin-moved" && args[1] === "origin/main") return BEFORE;
        if (cwd === f.worker && args[0] === "status" && scenario === "dirty") return " M changed.ts";
        if (cwd === f.worker && args[0] === "branch" && scenario === "branch") return "automation/course-support-another";
        if (args[0] === "rev-parse" && args[1] === "HEAD") {
          if (cwd === f.worker && (scenario === "changed-base" || (scenario === "worker-moved" && f.deps.clientFactory.mock.calls.length))) return CURRENT;
          if (cwd === f.selected && scenario === "main-moved" && f.deps.clientFactory.mock.calls.length) return BEFORE;
        }
        return git(cwd, args);
      });
      f.client.request.mockImplementation(async method => {
        if (method === "thread/read" && ["active", "other-worker"].includes(scenario))
          return { thread: { id: scenario === "active" ? CHILD : PARENT, cwd: f.worker, status: { type: scenario === "active" ? "active" : "idle" } } };
        if (method === "thread/turns/list" && ["failed", "future"].includes(scenario))
          return { data: [{ id: TURN, status: scenario === "failed" ? "failed" : "completed", error: null,
            itemsView: "notLoaded", items: [], completedAt: 1893456120 }] };
        return request(method);
      });
      if (["main-moved", "worker-moved"].includes(scenario)) await expect(f.run()).rejects.toThrow("CONTINUATION_RUNTIME_CHANGED");
      else if (["changed-base", "dirty", "branch", "other-worker", "failed"].includes(scenario)) await expect(f.run()).rejects.toThrow();
      else await expect(f.run()).resolves.toMatchObject({ messageRequired: false });
      if (["path-history", "not-ready"].includes(scenario)) expect(f.deps.clientFactory).not.toHaveBeenCalled();
      expect(existsSync(f.marker)).toBe(false);
    });
  });

  it("returns an unpublished simulator repair to its original clean worker for release only", async () => {
    const f = fixture(), candidate = "c".repeat(40), fingerprint = "a".repeat(64);
    const path = "src/lib/course-discovery/owned-reader.ts";
    const item = { mode: "SIMULATOR", simulatorRegisteredRelease: true, assignmentRef: REF, threadId: CHILD, branch: f.launcher.branch,
      baseSha: BEFORE, launcherReceiptPath: f.launcherPath, sourceFingerprint: fingerprint, claimToken: TURN,
      claimRevision: 9, plannedPaths: [path], releaseSha: candidate, expectedNativeContinuation: null,
      checkpoint: { kind: "EXPIRED_OWNED_STAGE", claimLeaseExpired: true, providerReadInFlight: false, ownedStage: {
        phase: "VERIFYING", sourceFingerprint: fingerprint, branch: f.launcher.branch, leaseExpiresAt: "2029-12-31T23:59:00.000Z",
        releaseSha: candidate, deployment: null, recheckQueuedAt: null, verificationCycle: 0,
        fullRepair: { kind: "FAILED_LEARNER_FULL_REPAIR", offeringSourceFingerprint: fingerprint },
      } } };
    const previousGit = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => {
      if (cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD") return candidate;
      if (args[0] === "merge-base" && args[1] === "--all") return BEFORE;
      if (args[0] === "diff") return `${path}\0`;
      return previousGit(cwd, args);
    });
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ threadId: CHILD, model: "gpt-6.3-astra", messageRequired: true,
      prompt: expect.stringContaining("Continue its release using the existing exact-head CI run") });
    expect(result.receiptPath).toContain("desktop-simulator-registered-");
    expect(result.prompt).toContain("Do not replay any failed source read");
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
  });

  it("wakes the original waiting simulator Desktop chat with actual native completion proof", async () => {
    const f = fixture();
    const fingerprint = "a".repeat(64), expired = "2029-12-31T23:59:00.000Z";
    const item = { mode: "SIMULATOR", assignmentRef: REF, threadId: CHILD, branch: f.launcher.branch, baseSha: BEFORE,
      launcherReceiptPath: f.launcherPath, sourceFingerprint: fingerprint, claimToken: TURN, claimRevision: 5,
      plannedPaths: [], releaseSha: null, expectedNativeContinuation: null, checkpoint: {
        kind: "EXPIRED_OWNED_STAGE", claimLeaseExpired: true, providerReadInFlight: false, ownedStage: {
          phase: "WAITING_IMPLEMENTATION", sourceFingerprint: fingerprint, branch: f.launcher.branch, leaseExpiresAt: expired,
        },
      },
    };
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ threadId: CHILD, model: "gpt-6.3-astra", messageRequired: true,
      prompt: expect.stringContaining("WAITING_IMPLEMENTATION revision 5") });
    expect(result.prompt).toContain("First user Chrome");
    expect(result.prompt).not.toContain("REGISTERED_RELEASE_RECONCILIATION");
    expect(result.receiptPath).toContain("desktop-simulator-wait-");
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    await expect(prepareOwnedDesktopContinuation({ context: f.context,
      item: { ...item, checkpoint: { ...item.checkpoint, providerReadInFlight: true } } }, f.deps))
      .rejects.toThrow("DESKTOP_SIMULATOR_WAIT_REQUIRED");
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
  });

  it.each(["REGISTERED_IMPLEMENTATION", "PUBLISHED_IMPLEMENTATION"] as const)("uses a separate closeout-only intent for %s and expired demand", async continuationMode => {
    const f = fixture();
    const registered = "c".repeat(40);
    const item = { ...f.item, releaseSha: registered, continuationMode,
      continuationTrigger: "UNFINISHED_FULL_REPAIR", plannedPaths: ["src/lib/course-discovery/public-calendar.ts"],
      expiredDemandRecoveryOnly: true };
    const originalGit = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => {
      if (args[0] === "merge-base" && args[1] === "--all") return registered;
      if (args[0] === "rev-parse" && args[1] === "HEAD" && cwd === f.worker) return registered;
      return originalGit(cwd, args);
    });
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ threadId: CHILD, messageRequired: true,
      prompt: expect.stringContaining("EXPIRED_DEMAND_CLOSEOUT_ONLY") });
    expect(result.prompt).toContain("--close-expired-demand");
    expect(result.prompt).not.toContain("REGISTERED_RELEASE_RECONCILIATION");
    expect(result.receiptPath).toContain("desktop-repair-expired-demand-");
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    f.deps.git.mockImplementation((cwd, args) => {
      if (args[0] === "merge-base" && args[1] === "--all") return BEFORE;
      if (continuationMode === "PUBLISHED_IMPLEMENTATION" && args[0] === "merge-base" && args[1] === "--is-ancestor" && args[2] === registered)
        throw new Error("Fixture release is absent from tested main");
      if (args[0] === "rev-parse" && args[1] === "HEAD" && cwd === f.worker) return registered;
      return originalGit(cwd, args);
    });
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .rejects.toThrow(continuationMode === "PUBLISHED_IMPLEMENTATION" ? "Fixture release is absent from tested main" : "EXPIRED_COURSE_RELEASE_NOT_PUBLISHED");
  });

  it.each(["RESEARCH", "SETTLED_READ_FAILURE"] as const)("resumes a simulator's original %s checkpoint once", async mode => {
    const f = fixture(), fingerprint = "a".repeat(64), failed = mode === "SETTLED_READ_FAILURE";
    const releaseSha = failed ? "c".repeat(40) : null;
    const plannedPaths = failed ? ["src/lib/course-discovery/test-reader.ts"] : [];
    const item = { mode: "SIMULATOR", simulatorOwnedRecovery: mode, assignmentRef: REF, threadId: CHILD,
      branch: f.launcher.branch, baseSha: BEFORE, launcherReceiptPath: f.launcherPath,
      sourceFingerprint: fingerprint, claimToken: TURN, claimRevision: 8, plannedPaths, releaseSha, expectedNativeContinuation: null,
      checkpoint: { kind: "EXPIRED_OWNED_STAGE", claimLeaseExpired: true, providerReadInFlight: false,
        readCount: failed ? 6 : 2, requestId: failed ? TURN : null, ownedStage: {
          phase: failed ? "VERIFYING" : "CLAIMED", sourceFingerprint: fingerprint, originalSourceFingerprint: fingerprint,
          branch: f.launcher.branch, leaseExpiresAt: "2029-12-31T23:59:00.000Z", plannedPaths, releaseSha,
          deployment: failed ? { commitSha: releaseSha } : null, recheckQueuedAt: null, verificationCycle: 0,
          fullRepair: { kind: "FAILED_LEARNER_FULL_REPAIR", offeringSourceFingerprint: fingerprint },
        },
      },
    };
    if (failed) {
      const git = f.deps.git.getMockImplementation()!;
      f.deps.git.mockImplementation((cwd, args) => cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD" ? CURRENT : git(cwd, args));
      await expect(prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
        .rejects.toThrow("ORIGINAL_CONTINUATION_PROVENANCE_CHANGED");
      writeFileSync(join(f.selected, ".codex-artifacts", `desktop-simulator-learning-${REF}-${releaseSha}.private.json`), JSON.stringify({
        schemaVersion: 1, kind: "OWNED_DESKTOP_CONTINUATION_REQUESTED", status: "REQUESTED_NOT_ACKNOWLEDGED",
        continuationMode: "SIMULATOR_LEARNING_RECOVERY", childThreadId: CHILD, assignmentRef: REF, runtimeSha: CURRENT,
        priorTurnId: PARENT, preparedAt: "2023-11-14T22:00:00.000Z",
      }));
    }
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ threadId: CHILD, model: "gpt-6.3-astra", messageRequired: true });
    expect(result.prompt).toContain("First user Chrome");
    expect(result.prompt).toContain(failed ? "grants no provider operation" : "fresh owner guide explicitly permits an untried observation");
    if (failed) {
      const predecessor = join(f.selected, ".codex-artifacts", `desktop-simulator-learning-${REF}-${releaseSha}.private.json`);
      writeFileSync(predecessor, JSON.stringify({ ...JSON.parse(readFileSync(predecessor, "utf8")), runtimeSha: BEFORE }));
    } else {
      const git = f.deps.git.getMockImplementation()!;
      f.deps.git.mockImplementation((cwd, args) => cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD" ? CURRENT : git(cwd, args));
    }
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: { ...item, claimRevision: 9 } }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
  });

  it("wakes a deployed simulator repair once with its original Desktop owner and no new read authority", async () => {
    const f = fixture(), fingerprint = "a".repeat(64), releaseSha = "c".repeat(40);
    const item = { mode: "SIMULATOR", simulatorLearningRecovery: true, assignmentRef: REF, threadId: CHILD,
      branch: f.launcher.branch, baseSha: BEFORE, launcherReceiptPath: f.launcherPath,
      sourceFingerprint: fingerprint, claimToken: TURN, claimRevision: 8,
      plannedPaths: ["src/lib/course-discovery/test-reader.ts"], releaseSha, expectedNativeContinuation: null,
      checkpoint: { kind: "EXPIRED_OWNED_STAGE", claimLeaseExpired: true, providerReadInFlight: false, ownedStage: {
        phase: "VERIFYING", sourceFingerprint: fingerprint, branch: f.launcher.branch, leaseExpiresAt: "2029-12-31T23:59:00.000Z",
        releaseSha, deployment: { commitSha: releaseSha },
        fullRepair: { kind: "FAILED_LEARNER_FULL_REPAIR", offeringSourceFingerprint: fingerprint },
      } } };
    const git = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD"
      ? releaseSha : git(cwd, args));
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ threadId: CHILD, model: "gpt-6.3-astra", messageRequired: true,
      prompt: expect.stringContaining("recover-learning --recipe for independent verification before considering generic discovery") });
    expect(result.prompt).toContain("First user Chrome");
    expect(result.prompt).toContain("source-read settlement receipt rules");
    expect(result.prompt).toContain("complete one unspent source-read only if a fresh inspection of your recovered claim explicitly lists it in researchGuide.suggestedReads");
    expect(result.prompt).toContain("Keep the existing read count, source, access and provider limits");
    expect(result.prompt).toContain("A reporting-only repair does not qualify an unchanged learner");
    expect(result.receiptPath).toContain("desktop-simulator-learning-");
    expect(f.deps.git).toHaveBeenCalledWith(f.selected, ["merge-base", "--is-ancestor", releaseSha, CURRENT]);
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    await expect(prepareOwnedDesktopContinuation({ context: f.context,
      item: { ...item, checkpoint: { ...item.checkpoint, ownedStage: { ...item.checkpoint.ownedStage, deployment: null } } } }, f.deps))
      .rejects.toThrow();

    const nextRuntime = "d".repeat(40), completedAt = "2030-01-01T00:02:00.000Z", jobId = "failed-simulator-child";
    f.deps.now = () => Date.parse("2030-01-01T00:03:00.000Z");
    f.deps.git.mockImplementation((cwd, args) => args[0] === "rev-parse" && !args[1].startsWith("--")
      ? cwd === f.worker ? CURRENT : nextRuntime : git(cwd, args));
    f.deps.readProductionProof.mockReturnValue({ source: "git", state: "READY", branch: "main", commitSha: nextRuntime,
      deploymentId: "dpl_qualified", aliases: ["teetimespot.com", "www.teetimespot.com"] });
    const request = f.client.request.getMockImplementation()!;
    f.client.request.mockImplementation(method => method === "thread/turns/list" ? Promise.resolve({ data: [{
      id: "cccccccc-dddd-4eee-8fff-000000000000", status: "completed", error: null, itemsView: "notLoaded", items: [],
      completedAt: 1893456180,
    }] }) : request(method));
    const followthrough = { ...item, claimRevision: 9, failedLearningProgress: { version: 1, jobId, completedAt,
      simulatorExecutionRuntime: CURRENT, simulatorRequestedAt: "2030-01-01T00:01:00.000Z",
      fingerprint: createHash("sha256").update([jobId, completedAt, REF, releaseSha].join("\0")).digest("hex") } };
    const follow = await prepareOwnedDesktopContinuation({ context: f.context, item: followthrough }, f.deps);
    expect(follow).toMatchObject({ threadId: CHILD, messageRequired: true,
      prompt: expect.stringContaining("A linked late learner just failed") });
    expect(follow.prompt).toContain(jobId);
    expect(follow.prompt).toContain("recover-learning --recipe for independent verification before considering generic discovery");
    expect(follow.prompt).toContain("This wake grants no provider reads");
    expect(follow.prompt).not.toContain("complete one unspent source-read");
    expect(follow.prompt).not.toContain("use recover-learning without a recipe");
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: followthrough }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });

    // A worker can publish another repair and admit its own late read within
    // the same turn. There was no fresh scheduler send for that release.
    f.deps.git.mockImplementation((cwd, args) => args[0] === "rev-parse" && !args[1].startsWith("--")
      ? nextRuntime : git(cwd, args));
    const nextRepair = { ...followthrough, releaseSha: nextRuntime, checkpoint: { ...followthrough.checkpoint,
      ownedStage: { ...followthrough.checkpoint.ownedStage, releaseSha: nextRuntime, deployment: { commitSha: nextRuntime } } },
      failedLearningProgress: { ...followthrough.failedLearningProgress,
        jobId: "failed-owner-admitted-simulator", simulatorExecutionRuntime: nextRuntime,
        fingerprint: createHash("sha256").update(["failed-owner-admitted-simulator", completedAt, REF, nextRuntime].join("\0")).digest("hex"),
      } };
    const currentNative = f.client.request.getMockImplementation()!;
    f.client.request.mockImplementation(async method => {
      const result = await currentNative(method);
      if ("data" in result && result.data) result.data[0].completedAt = 1893456060;
      return result;
    });
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: nextRepair }, f.deps))
      .toMatchObject({ outcome: "original_admission_turn_not_observed", messageRequired: false });
    f.client.request.mockImplementation(currentNative);
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: nextRepair }, f.deps))
      .toMatchObject({ threadId: CHILD, messageRequired: true, prompt: expect.stringContaining("failed-owner-admitted-simulator") });
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: nextRepair }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item: { ...nextRepair, failedLearningProgress: {
      ...nextRepair.failedLearningProgress, simulatorExecutionRuntime: releaseSha,
    } } }, f.deps)).rejects.toThrow("ORIGINAL_CONTINUATION_PROVENANCE_REQUIRED");
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
  });

  it("defers a stopped registered release until current main is Ready and asks its original owner only once", async () => {
    const f = fixture();
    const registered = "c".repeat(40), path = "src/lib/course-discovery/public-calendar.ts";
    const item = { ...f.item, releaseSha: registered, continuationMode: "REGISTERED_IMPLEMENTATION",
      continuationTrigger: "UNFINISHED_FULL_REPAIR", plannedPaths: [path] };
    const priorGit = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => {
      if (args[0] === "merge-base" && args[1] === "--all") return BEFORE;
      if (args[0] === "diff") return `${path}\0`;
      if (args[0] === "rev-parse" && args[1] === "HEAD" && cwd === f.worker) return registered;
      return priorGit(cwd, args);
    });
    const ready = f.deps.readProductionProof();
    f.deps.readProductionProof.mockReturnValue({ ...ready, state: "BUILDING" });
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "production_not_ready", messageRequired: false });
    expect(f.deps.clientFactory).not.toHaveBeenCalled();
    f.deps.readProductionProof.mockReturnValue(ready);
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "desktop_continuation_message_required", threadId: CHILD,
        monitoringVerified: false, prompt: expect.stringContaining("REGISTERED_RELEASE_RECONCILIATION") });
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
    f.deps.git.mockImplementation((cwd, args) => args[0] === "rev-parse" && args[1] === "HEAD" && cwd === f.worker
      ? "d".repeat(40) : priorGit(cwd, args));
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).rejects.toThrow("ORIGINAL_REGISTERED_CANDIDATE_CHANGED");
  });

  it("offers one same-owner registered continuation when current main advances after a completed turn", async () => {
    const f = fixture(), registered = "c".repeat(40), nextRuntime = "d".repeat(40);
    const path = "src/lib/course-discovery/public-calendar.ts";
    const item = { ...f.item, releaseSha: registered, continuationMode: "REGISTERED_IMPLEMENTATION",
      continuationTrigger: "UNFINISHED_FULL_REPAIR", plannedPaths: [path] };
    const git = f.deps.git.getMockImplementation()!;
    let runtime = CURRENT;
    f.deps.git.mockImplementation((cwd, args) => {
      if (args[0] === "merge-base" && args[1] === "--all") return BEFORE;
      if (args[0] === "diff") return `${path}\0`;
      if (args[0] === "rev-parse" && ["HEAD", "origin/main"].includes(args[1])) return cwd === f.worker ? registered : runtime;
      return git(cwd, args);
    });
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).toMatchObject({ messageRequired: true });

    runtime = nextRuntime;
    const ready = { ...f.deps.readProductionProof(), commitSha: nextRuntime };
    f.deps.readProductionProof.mockReturnValue({ ...ready, state: "BUILDING" });
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "production_not_ready", messageRequired: false });
    f.deps.readProductionProof.mockReturnValue(ready);
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "prior_continuation_not_observed", messageRequired: false });

    const request = f.client.request.getMockImplementation()!;
    const later = Date.parse("2030-01-01T00:01:00.000Z");
    f.deps.now = () => later;
    f.client.request.mockImplementation(async method => method === "thread/turns/list"
      ? { data: [{ id: "cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa", status: "completed", error: null, itemsView: "notLoaded", items: [], completedAt: later / 1000 }] }
      : request(method));
    const followthrough = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(followthrough).toMatchObject({ threadId: CHILD, messageRequired: true, model: "gpt-6.3-astra",
      prompt: expect.stringContaining("Inspect the recorded CI result and the shared changes") });
    expect(JSON.parse(readFileSync(followthrough.receiptPath, "utf8"))).toMatchObject({ registeredRuntimeChanged: true });
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
  });

  it.each(["building", "wrong-sha", "missing-alias", "cli-source", "unavailable"])("defers source reconciliation before consuming its intent when production is %s", async scenario => {
    const f = fixture();
    const item = { ...f.item, continuationMode: "DATA_ONLY", continuationTrigger: "UNFINISHED_FULL_REPAIR", sourceReconciliationOnly: true };
    const ready = f.deps.readProductionProof();
    if (scenario === "building") f.deps.readProductionProof.mockReturnValue({ ...ready, state: "BUILDING" });
    if (scenario === "wrong-sha") f.deps.readProductionProof.mockReturnValue({ ...ready, commitSha: BEFORE });
    if (scenario === "missing-alias") f.deps.readProductionProof.mockReturnValue({ ...ready, aliases: ["teetimespot.com"] });
    if (scenario === "cli-source") f.deps.readProductionProof.mockReturnValue({ ...ready, source: "cli" });
    if (scenario === "unavailable") f.deps.readProductionProof.mockImplementation(() => { throw Error("Do not expose private deployment diagnostics"); });
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ messageRequired: false, monitoringVerified: false });
    expect(result.outcome).toMatch(/^production_/u);
    expect(JSON.stringify(result)).not.toContain("private deployment diagnostics");
    expect(f.deps.clientFactory).not.toHaveBeenCalled();
    f.deps.readProductionProof.mockReturnValue(ready);
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "desktop_continuation_message_required", messageRequired: true });
  });

  it("wakes the same clean data-only owner solely to reconcile a changed source", async () => {
    const f = fixture();
    const item = { ...f.item, continuationMode: "DATA_ONLY", continuationTrigger: "UNFINISHED_FULL_REPAIR", sourceReconciliationOnly: true };
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ outcome: "desktop_continuation_message_required", threadId: CHILD,
      monitoringVerified: false, prompt: expect.stringContaining("SOURCE_RECONCILIATION_ONLY") });
    expect(result.prompt).toContain("Do not investigate or implement against the changed snapshot");
    expect(result.prompt).not.toContain("Obtain and validate fresh research context");
    expect(result.prompt).not.toContain("standing full-repair release authorization");
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });

  it.each(["CLAIMED_IMPLEMENTATION", "PUBLISHED_IMPLEMENTATION", "missing-mode", "wrong-trigger", "false-flag"])("rejects invalid source-reconciliation purpose %s", async scenario => {
    const f = fixture();
    const item = { ...f.item, continuationMode: "DATA_ONLY", continuationTrigger: "UNFINISHED_FULL_REPAIR", sourceReconciliationOnly: true };
    if (scenario === "missing-mode") delete (item as Partial<typeof item>).continuationMode;
    else if (scenario === "wrong-trigger") item.continuationTrigger = "RETRY_PROVIDER";
    else if (scenario === "false-flag") item.sourceReconciliationOnly = false;
    else item.continuationMode = scenario;
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).rejects.toThrow();
    expect(f.deps.clientFactory).not.toHaveBeenCalled();
  });

  it.each(["deployed-base", "first-implementation"])("continues the original clean owner after claiming tooling paths: %s", async stage => {
    const f = fixture();
    const item = { ...f.item, continuationMode: "CLAIMED_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR",
      ...(stage === "first-implementation" ? { releaseSha: null } : {}),
      plannedPaths: ["src/lib/course-discovery/public-source.ts"] };
    if (stage === "first-implementation") {
      const ready = f.deps.readProductionProof();
      f.deps.readProductionProof.mockReturnValue({ ...ready, state: "BUILDING" });
      expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
        .toMatchObject({ outcome: "production_not_ready", messageRequired: false });
      expect(f.deps.clientFactory).not.toHaveBeenCalled();
      f.deps.readProductionProof.mockReturnValue(ready);
    }
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ outcome: "desktop_continuation_message_required", threadId: CHILD,
      monitoringVerified: false, prompt: expect.stringContaining("Continuation mode: CLAIMED_IMPLEMENTATION") });
    expect(result.prompt).toContain("Finish the already claimed tooling repair");
    if (stage === "first-implementation") expect(result.prompt).toContain("Original registered release: none");
    expect(result.prompt).toContain("standing full-repair release authorization includes normal promotion");
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.deps.clientFactory).toHaveBeenCalledTimes(1);
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });

  it.each(["no-paths", "parent-traversal", "unregistered-head", "dirty", "release", "trigger"])("preserves claimed work and rejects %s continuation drift", async scenario => {
    const f = fixture();
    const item = { ...f.item, continuationMode: "CLAIMED_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR",
      plannedPaths: ["src/lib/course-discovery/public-source.ts"] };
    if (scenario === "no-paths") item.plannedPaths = [];
    if (scenario === "parent-traversal") item.plannedPaths = ["../other-repository/file.ts"];
    if (scenario === "release") item.releaseSha = "c".repeat(40);
    if (scenario === "trigger") item.continuationTrigger = "RETRY_PROVIDER";
    const previous = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => {
      if (cwd === f.worker && scenario === "unregistered-head" && args[0] === "rev-parse" && args[1] === "HEAD") return "c".repeat(40);
      if (cwd === f.worker && scenario === "dirty" && args[0] === "status") return " M owned-but-unpublished.ts";
      return previous(cwd, args);
    });
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).rejects.toThrow();
    expect(f.deps.clientFactory).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });

  function progressFixture() {
    const f = fixture(), published = "c".repeat(40);
    const item = { ...f.item, continuationMode: "PUBLISHED_IMPLEMENTATION", releaseSha: published,
      continuationTrigger: "UNFINISHED_FULL_REPAIR" };
    const originalGit = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD"
      ? published : originalGit(cwd, args));
    const completedAt = "2030-01-01T00:01:00.000Z", jobId = "new-failed-child";
    const progress = { version: 1, jobId, completedAt, fingerprint: createHash("sha256")
      .update([jobId, completedAt, item.batchReference, item.releaseSha].join("\0")).digest("hex") };
    const advance = () => {
      f.deps.now = () => Date.parse("2030-01-01T00:02:00.000Z");
      const request = f.client.request.getMockImplementation()!;
      f.client.request.mockImplementation(async method => method === "thread/turns/list" ? { data: [{
        id: "cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa", status: "completed", error: null, itemsView: "notLoaded", items: [], completedAt: 1893456120,
      }] } : request(method));
    };
    return { ...f, item, progress, advance };
  }

  it("wakes the same owner once on a new reciprocal failure without another release or changing the original receipt", async () => {
    const f = progressFixture();
    const first = await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps);
    const firstBytes = readFileSync(first.receiptPath, "utf8");
    f.advance();
    const item = { ...f.item, failedLearningProgress: f.progress };
    const follow = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(follow).toMatchObject({ outcome: "desktop_continuation_message_required", threadId: CHILD, monitoringVerified: false });
    expect(follow.prompt).toContain(`newly terminal failed learning result is available: ${f.progress.jobId}`);
    expect(follow.receiptPath).toContain(`desktop-repair-followthrough-${REF}-${f.progress.fingerprint}`);
    expect(JSON.parse(readFileSync(follow.receiptPath, "utf8"))).toMatchObject({ parentReceiptPath: first.receiptPath,
      failedLearningProgress: f.progress, observedFailureFingerprint: f.progress.fingerprint });
    expect(readFileSync(first.receiptPath, "utf8")).toBe(firstBytes);
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.deps.clientFactory).toHaveBeenCalledTimes(2);
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
  });

  it("does not resend a primary intent when no later native turn proves it ran", async () => {
    const f = progressFixture();
    await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps);
    f.deps.now = () => Date.parse("2030-01-01T00:02:00.000Z");
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: { ...f.item, failedLearningProgress: f.progress } }, f.deps))
      .toMatchObject({ outcome: "prior_continuation_not_observed", messageRequired: false });
  });

  it("does not grant a second wake for a failure already observed by the primary intent", async () => {
    const f = progressFixture(); f.advance();
    const item = { ...f.item, failedLearningProgress: f.progress };
    await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    f.deps.now = () => Date.parse("2030-01-01T00:03:00.000Z");
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.deps.clientFactory).toHaveBeenCalledTimes(1);
  });

  it.each(["foreign-release", "future", "added-url", "invalid-date"])("rejects %s diagnostic progress before native access", async scenario => {
    const f = progressFixture(); f.advance();
    const progress = { ...f.progress, ...(scenario === "added-url" ? { sourceUrl: "https://untrusted.example" } : {}) };
    if (scenario === "future") progress.completedAt = "2030-01-02T00:00:00.000Z";
    if (scenario === "invalid-date") progress.completedAt = "invalid";
    const item = { ...f.item, ...(scenario === "foreign-release" ? { releaseSha: "d".repeat(40) } : {}), failedLearningProgress: progress };
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).rejects.toThrow();
    expect(f.deps.clientFactory).not.toHaveBeenCalled();
  });

  it("preserves one-use follow-through while its original worker is active", async () => {
    const f = progressFixture();
    await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps); f.advance();
    const original = f.client.request.getMockImplementation()!;
    f.client.request.mockImplementation(async method => method === "thread/read"
      ? { thread: { id: CHILD, cwd: f.worker, status: { type: "active" } } } : original(method));
    const item = { ...f.item, failedLearningProgress: f.progress };
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).toMatchObject({ outcome: "original_worker_active", messageRequired: false });
    expect(existsSync(join(f.selected, ".codex-artifacts", `desktop-repair-followthrough-${REF}-${f.progress.fingerprint}.private.json`))).toBe(false);
  });

  it("continues only the same clean published implementation owner after proving its registered release is on main", async () => {
    const f = fixture(), published = "c".repeat(40);
    const item = { ...f.item, continuationMode: "PUBLISHED_IMPLEMENTATION", releaseSha: published };
    const priorGit = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD"
      ? published : priorGit(cwd, args));
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "desktop_continuation_message_required", threadId: CHILD,
        prompt: expect.stringContaining("Continuation mode: PUBLISHED_IMPLEMENTATION") });
    expect(f.deps.git).toHaveBeenCalledWith(f.selected, ["merge-base", "--is-ancestor", BEFORE, published]);
    expect(f.deps.git).toHaveBeenCalledWith(f.selected, ["merge-base", "--is-ancestor", published, CURRENT]);
    expect(f.deps.git.mock.calls.some(([, args]) => ["merge", "checkout", "reset", "commit"].includes(args[0]))).toBe(false);
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });

  it.each(["owned", "unplanned", "whitespace", "ambiguous-base", "wrong-release", "missing-paths", "dirty"])("preserves only the original planned unregistered candidate: %s", async scenario => {
    const f = fixture(), published = "c".repeat(40), candidate = "d".repeat(40), shared = "e".repeat(40);
    const item = { ...f.item, continuationMode: "PUBLISHED_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR",
      releaseSha: published, plannedPaths: scenario === "missing-paths" ? [] : ["src/lib/adapters/owned.ts"] };
    const priorGit = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => {
      if (cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD") return candidate;
      if (cwd === f.worker && args[0] === "status" && scenario === "dirty") return " M src/lib/adapters/owned.ts";
      if (args[0] === "merge-base" && args[1] === "--all") return scenario === "ambiguous-base" ? `${shared}\n${published}` : shared;
      if (args[0] === "merge-base" && args[2] === published && args[3] === shared && scenario === "wrong-release") throw Error("Wrong release ancestry");
      if (args[0] === "diff") return `${scenario === "unplanned" ? "src/lib/other.ts" : scenario === "whitespace" ? " src/lib/adapters/owned.ts" : "src/lib/adapters/owned.ts"}\0`;
      return priorGit(cwd, args);
    });
    if (scenario !== "owned") {
      await expect(prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).rejects.toThrow();
      expect(f.deps.clientFactory).not.toHaveBeenCalled();
    } else {
      const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
      expect(result).toMatchObject({ outcome: "desktop_continuation_message_required", monitoringVerified: false });
      expect(result.prompt).toContain(`Preserved unregistered local candidate: ${candidate}`);
      expect(JSON.parse(readFileSync(result.receiptPath, "utf8"))).toMatchObject({ localCandidate: { headSha: candidate, sharedBaseSha: shared,
        paths: ["src/lib/adapters/owned.ts"] } });
      expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).toMatchObject({ outcome: "already_requested", messageRequired: false });
      expect(f.deps.git.mock.calls.some(([, args]) => ["merge", "checkout", "reset", "commit"].includes(args[0]))).toBe(false);
      expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
    }
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });

  it("also preserves the first clean claimed candidate before its initial release registration", async () => {
    const f = fixture(), candidate = "c".repeat(40);
    const item = { ...f.item, continuationMode: "CLAIMED_IMPLEMENTATION", continuationTrigger: "UNFINISHED_FULL_REPAIR",
      plannedPaths: ["src/lib/adapters/owned.ts"] };
    const previous = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => {
      if (cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD") return candidate;
      if (args[0] === "merge-base" && args[1] === "--all") return BEFORE;
      if (args[0] === "diff") return "src/lib/adapters/owned.ts\0";
      return previous(cwd, args);
    });
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ outcome: "desktop_continuation_message_required", monitoringVerified: false });
    expect(result.prompt).toContain(`Preserved unregistered local candidate: ${candidate}`);
    expect(JSON.parse(readFileSync(result.receiptPath, "utf8"))).toMatchObject({ localCandidate: { headSha: candidate } });
    expect(f.deps.git.mock.calls.some(([, args]) => ["merge", "checkout", "reset", "commit"].includes(args[0]))).toBe(false);
  });

  it.each(["unpublished", "unregistered-head", "unchanged-release", "unknown-mode"])("rejects a %s implementation continuation", async scenario => {
    const f = fixture(), published = "c".repeat(40);
    const item = { ...f.item, continuationMode: scenario === "unknown-mode" ? "ANY_IMPLEMENTATION" : "PUBLISHED_IMPLEMENTATION",
      releaseSha: scenario === "unchanged-release" ? BEFORE : published };
    const priorGit = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => {
      if (scenario === "unpublished" && args[0] === "merge-base" && args[2] === published) throw Error("Release is not on main");
      return cwd === f.worker && args[0] === "rev-parse" && args[1] === "HEAD"
        ? scenario === "unregistered-head" ? "d".repeat(40) : published : priorGit(cwd, args);
    });
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps)).rejects.toThrow();
    expect(f.deps.clientFactory).not.toHaveBeenCalled();
  });

  it("preserves its same owner's previously advanced clean runtime across a later release", async () => {
    // CI reproduced two valid observations within the same millisecond.
    vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    const f = fixture();
    await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps);
    const priorGit = f.deps.git.getMockImplementation()!;
    const later = "c".repeat(40);
    f.deps.git.mockImplementation((cwd, args) => args[0] === "rev-parse" && ["HEAD", "origin/main"].includes(args[1])
      ? cwd === f.worker ? CURRENT : later : priorGit(cwd, args));
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps))
      .toMatchObject({ outcome: "desktop_continuation_message_required", threadId: CHILD });
    const marker = join(f.selected, ".codex-artifacts", `desktop-repair-continuation-${REF}-${CURRENT}.private.json`);
    writeFileSync(marker, JSON.stringify({ childThreadId: PARENT }));
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps))
      .rejects.toMatchObject({ code: "ORIGINAL_CONTINUATION_PROVENANCE_CHANGED" });
  });
  it("observes terminal native metadata and requests one same-owner message without starting inference or altering the old receipt", async () => {
    const f = fixture();
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps);
    expect(result).toMatchObject({ outcome: "desktop_continuation_message_required", threadId: CHILD,
      model: "gpt-6.3-astra", monitoringVerified: false });
    expect(result.prompt).toContain("courseWorkerNativeIdentity");
    expect(result.prompt).toContain("SAME owned full repair");
    expect(result.prompt).toContain(CURRENT);
    expect(f.client.request.mock.calls.map(([method]) => method)).toEqual(["initialize", "account/read", "thread/read", "thread/turns/list"]);
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
    expect(existsSync(result.receiptPath)).toBe(true);
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.deps.clientFactory).toHaveBeenCalledTimes(1);
  });

  it("leaves an active original worker alone without consuming continuation authority", async () => {
    const f = fixture();
    f.client.request.mockImplementation(async method => method === "thread/read"
      ? { thread: { id: CHILD, cwd: f.worker, status: { type: "active" } } }
      : method === "account/read" ? { account: { type: "chatgpt" } } : {});
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps))
      .toMatchObject({ outcome: "original_worker_active", messageRequired: false });
    expect(f.client.request.mock.calls.some(([method]) => method === "thread/turns/list")).toBe(false);
  });

  it.each(["failed", "interrupted"])("does not infer successful completion from a %s turn", async status => {
    const f = fixture();
    f.client.request.mockImplementation(async method => method === "thread/read"
      ? { thread: { id: CHILD, cwd: f.worker, status: { type: "idle" } } }
      : method === "account/read" ? { account: { type: "chatgpt" } }
      : method === "thread/turns/list" ? { data: [{ id: TURN, status, error: null, itemsView: "notLoaded", items: [], completedAt: 1700000000 }] } : {});
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps)).rejects.toMatchObject({ code: "ORIGINAL_TERMINAL_TURN_REQUIRED" });
  });

  it("rejects another native identity and never replaces it or sends a message", async () => {
    const f = fixture();
    f.client.request.mockImplementation(async method => method === "thread/read"
      ? { thread: { id: PARENT, cwd: f.worker, status: { type: "idle" } } }
      : method === "account/read" ? { account: { type: "chatgpt" } } : {});
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps)).rejects.toMatchObject({ code: "ORIGINAL_NATIVE_IDENTITY_CHANGED" });
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });

  it("does not repeat the same runtime or consume a model call for it", async () => {
    const f = fixture();
    const original = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => args[0] === "rev-parse" && ["HEAD", "origin/main"].includes(args[1])
      ? BEFORE : original(cwd, args));
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps))
      .toMatchObject({ outcome: "unchanged_runtime", messageRequired: false });
    expect(f.deps.clientFactory).not.toHaveBeenCalled();
  });

  it("offers exactly one unchanged-runtime diagnostic continuation for an explicitly projected unfinished mission", async () => {
    const f = fixture();
    const original = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => args[0] === "rev-parse" && ["HEAD", "origin/main"].includes(args[1])
      ? BEFORE : original(cwd, args));
    const item = { ...f.item, continuationTrigger: "UNFINISHED_FULL_REPAIR" };
    const result = await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps);
    expect(result).toMatchObject({ outcome: "desktop_continuation_message_required", monitoringVerified: false,
      model: "gpt-6.3-astra", prompt: expect.stringContaining("Do not rerun unchanged verification or an exhausted read") });
    expect(JSON.parse(readFileSync(result.receiptPath, "utf8"))).toMatchObject({ unchangedRuntime: true,
      continuationTrigger: "UNFINISHED_FULL_REPAIR", priorTurnId: TURN, runtimeSha: BEFORE, monitoringVerified: false });
    expect(await prepareOwnedDesktopContinuation({ context: f.context, item }, f.deps))
      .toMatchObject({ outcome: "already_requested", messageRequired: false });
    expect(f.deps.clientFactory).toHaveBeenCalledTimes(1);
    expect(f.client.request.mock.calls.some(([method]) => /start|resume|send|steer/u.test(method))).toBe(false);
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });

  it.each(["active", "failed", "apiKey", "unknown-trigger"])("does not continue unchanged-runtime work on %s evidence", async scenario => {
    const f = fixture();
    const original = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementation((cwd, args) => args[0] === "rev-parse" && ["HEAD", "origin/main"].includes(args[1])
      ? BEFORE : original(cwd, args));
    const request = f.client.request.getMockImplementation()!;
    f.client.request.mockImplementation(async method => {
      if (scenario === "active" && method === "thread/read") return { thread: { id: CHILD, cwd: f.worker, status: { type: "active" } } };
      if (scenario === "apiKey" && method === "account/read") return { account: { type: "apiKey" } };
      if (scenario === "failed" && method === "thread/turns/list") return { data: [{ id: TURN, status: "failed", error: null,
        itemsView: "notLoaded", items: [], completedAt: 1700000000 }] };
      return request(method);
    });
    const operation = prepareOwnedDesktopContinuation({ context: f.context,
      item: { ...f.item, continuationTrigger: scenario === "unknown-trigger" ? "RETRY_PROVIDER" : "UNFINISHED_FULL_REPAIR" } }, f.deps);
    if (scenario === "active") await expect(operation).resolves.toMatchObject({ outcome: "original_worker_active", messageRequired: false });
    else await expect(operation).rejects.toThrow();
    expect(existsSync(join(f.selected, ".codex-artifacts", `desktop-repair-continuation-${REF}-${BEFORE}.private.json`))).toBe(false);
  });

  it("preserves dirty original work and refuses API-key model authentication", async () => {
    const f = fixture();
    const original = f.deps.git.getMockImplementation()!;
    f.deps.git.mockImplementationOnce(original);
    f.deps.git.mockImplementation((cwd, args) => cwd === f.worker && args[0] === "status" ? " M customer-work" : original(cwd, args));
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps)).rejects.toMatchObject({ code: "ORIGINAL_WORKER_CHANGED" });
    f.deps.git.mockImplementation(original);
    f.client.request.mockImplementation(async method => method === "account/read" ? { account: { type: "apiKey" } } : {});
    await expect(prepareOwnedDesktopContinuation({ context: f.context, item: f.item }, f.deps)).rejects.toMatchObject({ code: "EXISTING_CHATGPT_SIGN_IN_REQUIRED" });
    expect(JSON.parse(readFileSync(f.launcherPath, "utf8"))).toEqual(f.launcher);
  });
});
