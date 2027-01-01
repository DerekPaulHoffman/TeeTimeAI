import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  approvedCourseSupportResponderCheckout,
  approvedCourseSupportResponderCheckouts,
  prepareApprovedResponderCheckout,
  prepareResponderPool,
  dependenciesNeedRefresh,
  generatedPrismaSetupRequiredResult,
  getResponderCheckoutRefreshPlan,
  inspectGeneratedPrismaClient,
  inspectPlaywrightChromiumRuntime,
  isApprovedCourseSupportResponderBranch,
  launchFailureResult,
  launchWithPinnedWorkerCli,
  playwrightChromiumSetupRequiredResult,
  playwrightChromiumRuntimeSmokeTimeoutMs,
  prepareGeneratedPrismaClient,
  requiredCourseSupportIncidentScalarFields,
  responderChildLaunchOptions,
  responderInvocation,
  runPlaywrightChromiumRuntimeSmoke,
  runPlaywrightChromiumRuntimeSmokeProcess,
  selectedResponderCheckoutContext,
  selectApprovedCourseSupportResponderCheckout
} from "../../../scripts/automation/course-support-preflight.mjs";

describe("pinned launcher preflight handoff", () => {
  const workerCli = { status: "current", cliPath: "C:/approved/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
    cliVersion: "codex-cli 0.160.1", source: "pinned_package" };

  it("passes the verified native executable to the parent alongside its selected checkout", () => {
    expect(selectedResponderCheckoutContext("C:/approved", false, workerCli)).toEqual({
      kind: "course_support_preflight_context", selectedCheckout: "C:/approved", failover: false, exactHead: true, workerCli,
    });
  });

  it.each(["unavailable", "package_version_mismatch", "runtime_version_mismatch", "path_not_owned", "unsupported_platform", "artifacts_present"])(
    "never starts production planning with a %s native launcher", (status) => {
      const launch = vi.fn();
      expect(() => launchWithPinnedWorkerCli({ status }, launch)).toThrow("PINNED_WORKER_CLI_UNAVAILABLE");
      expect(launch).not.toHaveBeenCalled();
    });

  it("starts only the original planning invocation after pinned runtime verification", () => {
    const launch = vi.fn(() => ({ status: 0 }));
    expect(launchWithPinnedWorkerCli(workerCli, launch)).toEqual({ status: 0 });
    expect(launch).toHaveBeenCalledOnce();
  });
});

describe("restore a positively missing locked dispatcher dependency", () => {
  function fixture(inspection: Record<string, string>, marker: string | null = null) {
    return { exists: vi.fn(() => marker !== null), read: vi.fn(() => marker ?? ""), lockHash: vi.fn(() => "current-lock"),
      inspect: vi.fn(() => inspection) };
  }
  it.each(["PACKAGE", "NATIVE_PACKAGE", "NATIVE_EXECUTABLE"])("restores a missing %s even without a marker", artifact => {
    const deps = fixture({ status: "unavailable", missingLockedArtifact: artifact });
    expect(dependenciesNeedRefresh("approved", false, deps)).toBe(true);
    expect(deps.inspect).toHaveBeenCalledExactlyOnceWith("approved");
  });
  it("does not let a current marker hide a missing package", () => {
    expect(dependenciesNeedRefresh("approved", false,
      fixture({ status: "unavailable", missingLockedArtifact: "PACKAGE" }, "current-lock"))).toBe(true);
  });
  it.each(["artifacts_present", "unavailable", "package_version_mismatch", "path_not_owned", "unsupported_platform"])(
    "never reinstalls on %s without positive absence", status => {
      expect(dependenciesNeedRefresh("approved", false, fixture({ status }))).toBe(false);
    });
  it("retains the established stale-lock refresh without inspecting or executing a runtime", () => {
    const deps = fixture({ status: "unavailable" }, "old-lock");
    expect(dependenciesNeedRefresh("approved", false, deps)).toBe(true);
    expect(deps.inspect).not.toHaveBeenCalled();
  });
});

describe("resume a scheduled dependency refresh after interruption", () => {
  const target = "a".repeat(40);
  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "responder-install-"));
    mkdirSync(join(dir, ".vercel"));
    mkdirSync(join(dir, "node_modules"));
    for (const file of ["package.json", "package-lock.json", ".vercel/project.json"]) {
      writeFileSync(join(dir, file), "{}");
    }
    const state = { head: "b".repeat(40), branch: "automation/course-support-test", dirty: false,
      diff: "package-lock.json" as string | null, interruptMerge: false, main: target };
    const runGit = vi.fn(([cmd, arg, to]: string[]) => {
      if (cmd === "status") return state.dirty ? " M file" : "";
      if (cmd === "rev-parse") return arg === "--abbrev-ref" ? state.branch : arg === "origin/main" ? state.main : state.head;
      if (cmd === "rev-list") return state.head === target ? "0 0" : "0 1";
      if (cmd === "diff") return state.head === target ? "" : state.diff;
      if (cmd === "merge" && arg === "--ff-only") {
        state.head = to === "origin/main" ? state.main : to;
        if (state.interruptMerge) throw Error("process stopped after merge");
        return "";
      }
      throw Error("Unknown Git operation in fixture");
    });
    const npm = vi.fn<(args: string[], path: string) => boolean>(() => true);
    const inspect = vi.fn(() => ({status: "artifacts_present"}));
    const prepare = () => prepareApprovedResponderCheckout(dir, target, { runGit, npm, inspect });
    return { dir, state, runGit, npm, prepare, inspect };
  }
  function withInstall(run: (f: ReturnType<typeof fixture>) => void) {
    const f = fixture();
    try {
      run(f);
    } finally {
      rmSync(f.dir, {recursive: true, force: true});
    }
  }
  it("retries once even when npm removed the old marker and restored just the pinned launcher", () => {
    withInstall(({ dir, npm, prepare, state }) => {
      const stamp = join(dir, "node_modules", ".tee-time-spot-package-lock.sha256");
      writeFileSync(stamp, "previous-lock");
      npm.mockImplementationOnce(() => {
        unlinkSync(stamp);
        return false;
      });
      expect(prepare()).toBe(false);
      expect(state.head).toBe(target);
      expect(prepare()).toBe(true);
      expect(npm).toHaveBeenCalledTimes(2);
      expect(npm.mock.calls[1][0]).toEqual(["ci", "--include=dev", "--include=optional"]);
      expect(prepare()).toBe(true);
      expect(npm).toHaveBeenCalledTimes(2);
    });
  });
  it("remembers a changed lock on a markerless checkout even if the process dies immediately after merge", () => {
    withInstall(({ state, prepare, npm }) => {
      state.interruptMerge = true;
      expect(prepare).toThrow("process stopped after merge");
      expect(state.head).toBe(target);
      expect(npm).not.toHaveBeenCalled();
      expect(prepare()).toBe(true);
      expect(prepare()).toBe(true);
      expect(npm).toHaveBeenCalledOnce();
    });
  });
  it("restores an interrupted missing-package repair after the installing process exits", () => {
    withInstall(({ dir, state, prepare, npm }) => {
      state.head = target;
      // Only the isolated child exits. It never runs git, npm or a worker.
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import {prepareApprovedResponderCheckout} from "./scripts/automation/course-support-preflight.mjs";
        const [dir, target] = process.argv.slice(1);
        prepareApprovedResponderCheckout(dir, target, {
          runGit: ([cmd, arg]) => {
            if (cmd === "status") return "";
            if (cmd === "rev-list") return "0 0";
            if (cmd === "rev-parse") return arg === "--abbrev-ref" ? "automation/course-support-test" : target;
            throw Error("Unexpected git operation");
          },
          inspect: () => ({missingLockedArtifact:"NATIVE_PACKAGE"}),
          npm: () => process.exit(86)
        });
      `, dir, target], {timeout: 10000, windowsHide: true});
      expect(child.status).toBe(86);
      expect(prepare()).toBe(true);
      expect(prepare()).toBe(true);
      expect(npm).toHaveBeenCalledOnce();
    });
  }, 15000);
  it("retains the pending repair if the release changes during installation", () => {
    withInstall(({ state, prepare, npm }) => {
      npm.mockImplementationOnce(() => {
        state.main = "c".repeat(40);
        return true;
      });
      expect(prepare()).toBe(false);
      expect(prepare()).toBe(false);
      expect(npm).toHaveBeenCalledOnce();
      state.main = target;
      expect(prepare()).toBe(true);
      expect(prepare()).toBe(true);
      expect(npm).toHaveBeenCalledTimes(2);
    });
  });
  it("skips overlapping preparations while allowing an independent checkout to advance", () => {
    withInstall(first => withInstall(second => {
      first.npm.mockImplementationOnce(() => {
        expect(first.prepare()).toBe(false);
        expect(second.prepare()).toBe(true);
        return true;
      });
      expect(first.prepare()).toBe(true);
      expect(first.npm).toHaveBeenCalledOnce();
      expect(second.npm).toHaveBeenCalledOnce();
    }));
  });
  it("leaves a surviving installer alone until its OS guard actually closes", async () => {
    const f = fixture();
    const preload = pathToFileURL(join(process.cwd(), "scripts/automation/course-support-install-lock.mjs"));
    const child = spawn(process.execPath, ["--import", preload.href, "-e",
      'process.once("disconnect", () => process.exit(0)); process.send("ready")'], {
      cwd: f.dir, stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true, timeout: 10000
    });
    const exited = once(child, "exit");
    try {
      const [state] = await Promise.race([once(child, "message"), exited]);
      expect(state).toBe("ready");
      expect(f.prepare()).toBe(false);
      expect(f.runGit).not.toHaveBeenCalled();
      expect(f.npm).not.toHaveBeenCalled();
      child.disconnect();
      expect((await exited)[0]).toBe(0);
      expect(f.prepare()).toBe(true);
      expect(f.npm).toHaveBeenCalledOnce();
    } finally {
      if (child.connected) child.disconnect();
      await exited;
      rmSync(f.dir, {recursive: true, force: true});
    }
  }, 15000);
  it("preserves a healthy markerless installation on an unrelated advance", () => {
    withInstall(({ state, prepare, npm }) => {
      state.diff = "";
      expect(prepare()).toBe(true);
      expect(prepare()).toBe(true);
      expect(npm).not.toHaveBeenCalled();
    });
  });
  it("leaves the checkout alone if the lockfile comparison failed", () => {
    withInstall(({ state, prepare, npm }) => {
      state.diff = null;
      expect(prepare()).toBe(false);
      expect(state.head).toBe("b".repeat(40));
      expect(npm).not.toHaveBeenCalled();
    });
  });
  it("does not let a pending repair authorize a dirty, reassigned or superseded checkout", () => {
    withInstall(({ state, prepare, npm }) => {
      npm.mockReturnValueOnce(false);
      expect(prepare()).toBe(false);
      state.dirty = true;
      expect(prepare()).toBe(false);
      state.dirty = false;
      state.branch = "main";
      expect(prepare()).toBe(false);
      state.branch = "automation/course-support-test";
      state.main = "c".repeat(40);
      expect(prepare()).toBe(false);
      expect(npm).toHaveBeenCalledOnce();
    });
  });
});

describe("course support generated client repair", () => {
  it.each(["stale", "unavailable"])("rebuilds a %s client once and requires a fresh successful inspection", (status) => {
    const inspect = vi.fn().mockReturnValueOnce({ status }).mockReturnValueOnce({ status: "current" });
    const generate = vi.fn().mockReturnValue(true);
    expect(prepareGeneratedPrismaClient("approved-checkout", inspect, generate)).toEqual({ status: "current" });
    expect(generate).toHaveBeenCalledExactlyOnceWith("approved-checkout");
    expect(inspect).toHaveBeenCalledTimes(2);
  });
  it("preserves the setup fence when generation fails or still cannot prove a usable client", () => {
    const inspect = vi.fn().mockReturnValue({ status: "unavailable" });
    for (const generated of [false, true]) {
      const generate = vi.fn().mockReturnValue(generated);
      expect(prepareGeneratedPrismaClient("approved-checkout", inspect, generate)).toEqual({ status: "unavailable" });
      expect(generate).toHaveBeenCalledOnce();
    }
  });
  it("does not rebuild a current client", () => {
    const generate = vi.fn();
    expect(prepareGeneratedPrismaClient("approved-checkout", () => ({ status: "current" }), generate)).toEqual({ status: "current" });
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("course support preflight checkout selection", () => {
  const currentMain = "a".repeat(40);
  const wrongCheckout = "C:\\dev\\TeeTimeAI-clean-wrong-worktree";

  it("pins scheduled responder work to the clean approved checkout", () => {
    expect(approvedCourseSupportResponderCheckout).toBe(
      "C:\\dev\\TeeTimeAI-course-support-clean"
    );
  });

  it("isolates broken Git metadata and unreadable setup files within the approved pool", () => {
    const [primary, standby] = approvedCourseSupportResponderCheckouts;
    const unreadable = Object.assign(new Error("Unreadable fixture"), {code:"EACCES"});
    const fetchMain = vi.fn((path:string) => path === primary ? null : currentMain);
    const prepare = vi.fn((path:string) => { if(path === primary) throw unreadable; return true; });
    expect(prepareResponderPool([primary,standby], undefined, {fetchMain,prepare}))
      .toEqual({currentMain,preparedCheckouts:[standby]});
    expect(fetchMain.mock.calls.flat()).toEqual([primary,standby]);
    expect(prepareResponderPool([primary,standby], undefined, {fetchMain:()=>currentMain,
      prepare: (path:string) => { if(path===standby) throw unreadable; return true; }}))
      .toEqual({currentMain,preparedCheckouts:[primary]});
    expect(() => prepareResponderPool([primary,standby], undefined, {fetchMain:()=>currentMain,
      prepare:()=>{throw new Error("Unknown failure");}})).toThrow("Unknown failure");
  });

  it("never refreshes a different checkout when pinned or unapproved", () => {
    const [primary, standby] = approvedCourseSupportResponderCheckouts;
    const fetchMain=vi.fn(()=>currentMain), prepare=vi.fn(()=>true);
    expect(prepareResponderPool([primary,standby], wrongCheckout, {fetchMain,prepare})).toEqual({currentMain:null,preparedCheckouts:[]});
    expect(prepareResponderPool([primary,standby], standby, {fetchMain,prepare})).toEqual({currentMain,preparedCheckouts:[standby]});
    expect(fetchMain.mock.calls).toEqual([[standby]]);
    expect(prepare.mock.calls).toEqual([[standby,currentMain]]);
  });

  it("keeps an approved standby checkout available for safe failover", () => {
    expect(approvedCourseSupportResponderCheckouts).toEqual([
      "C:\\dev\\TeeTimeAI-course-support-clean",
      "C:\\dev\\TeeTimeAI-responder-self-healing"
    ]);
  });

  it("rejects a clean exact-main worktree when the approved dispatch checkout is unavailable", () => {
    expect(
      selectApprovedCourseSupportResponderCheckout({
        approvedCheckouts: approvedCourseSupportResponderCheckouts,
        preparedCheckouts: [wrongCheckout],
        currentMain,
        readHead: () => currentMain,
        platform: "win32"
      })
    ).toEqual({ outcome: "unavailable" });
  });

  it("selects only the approved dispatch checkout when another clean exact-main worktree is present", () => {
    expect(
      selectApprovedCourseSupportResponderCheckout({
        approvedCheckouts: approvedCourseSupportResponderCheckouts,
        preparedCheckouts: [wrongCheckout, approvedCourseSupportResponderCheckout],
        currentMain,
        readHead: () => currentMain,
        platform: "win32"
      })
    ).toEqual({
      outcome: "selected",
      checkout: approvedCourseSupportResponderCheckout,
      failover: false
    });
  });

  it("selects the approved standby without modifying an unavailable primary", () => {
    const standbyCheckout = approvedCourseSupportResponderCheckouts[1];
    expect(
      selectApprovedCourseSupportResponderCheckout({
        approvedCheckouts: approvedCourseSupportResponderCheckouts,
        preparedCheckouts: [standbyCheckout],
        currentMain,
        readHead: () => currentMain,
        platform: "win32"
      })
    ).toEqual({ outcome: "selected", checkout: standbyCheckout, failover: true });
  });

  it.each(["moved", "runtime", "changed during checks"])("selects only a qualified standby when primary %s", problem => {
    const [primary, standby] = approvedCourseSupportResponderCheckouts;
    let moved = problem === "moved";
    const inspectRuntime = vi.fn((path: string) => {
      if (path === primary && problem === "changed during checks") moved = true;
      return path === primary && problem === "runtime"
        ? { failure: { outcome: "setup_required" } } : { workerCli: { cliPath: path } };
    });
    const result = selectApprovedCourseSupportResponderCheckout({
      approvedCheckouts: [primary, standby], preparedCheckouts: [primary, standby], currentMain,
      readHead: (path: string) => path === primary && moved ? "b".repeat(40) : currentMain,
      inspectRuntime, platform: "win32"
    });
    expect(result).toEqual({ outcome: "selected", checkout: standby, failover: true, workerCli: {cliPath:standby} });
    expect(inspectRuntime.mock.calls.flat()).toEqual(problem === "moved" ? [standby] : [primary, standby]);
  });

  it("preserves a requested checkout and its setup error without checking a different worker", () => {
    const [primary, standby] = approvedCourseSupportResponderCheckouts;
    const failure = {outcome:"setup_required", failureClass:"PINNED_WORKER_CLI_UNAVAILABLE"};
    const inspectRuntime = vi.fn(() => ({failure}));
    expect(selectApprovedCourseSupportResponderCheckout({
      approvedCheckouts: [primary, standby], requestedCheckout:primary, preparedCheckouts: [primary, standby],
      currentMain, readHead: () => currentMain, inspectRuntime, platform:"win32"
    })).toEqual({ outcome:"unavailable", failure });
    expect(inspectRuntime).toHaveBeenCalledOnce();
    expect(inspectRuntime).toHaveBeenCalledWith(primary);
  });

  it("rejects an environment override to a different prepared checkout", () => {
    expect(
      selectApprovedCourseSupportResponderCheckout({
        approvedCheckouts: approvedCourseSupportResponderCheckouts,
        requestedCheckout: wrongCheckout,
        preparedCheckouts: [approvedCourseSupportResponderCheckout],
        currentMain,
        readHead: () => currentMain,
        platform: "win32"
      })
    ).toEqual({ outcome: "rejected_requested_checkout" });
  });
});

describe("course support checkout refresh planning", () => {
  const currentMain = "a".repeat(40);

  it("fast-forwards a clean behind checkout and refreshes dependencies when needed", () => {
    expect(
      getResponderCheckoutRefreshPlan({
        prepared: true,
        clean: true,
        currentMain,
        head: "b".repeat(40),
        aheadCount: 0,
        behindCount: 2,
        lockfileChanged: true
      })
    ).toEqual({ outcome: "fast_forward", refreshDependencies: true });
  });

  it("leaves dirty or diverged checkouts unavailable for their owner", () => {
    expect(
      getResponderCheckoutRefreshPlan({
        prepared: true,
        clean: false,
        currentMain,
        head: currentMain,
        aheadCount: 0,
        behindCount: 0,
        lockfileChanged: false
      })
    ).toEqual({ outcome: "unavailable" });
    expect(
      getResponderCheckoutRefreshPlan({
        prepared: true,
        clean: true,
        currentMain,
        head: "c".repeat(40),
        aheadCount: 1,
        behindCount: 1,
        lockfileChanged: false
      })
    ).toEqual({ outcome: "unavailable" });
  });
});

describe("course support preflight process launch", () => {
  it("forwards the unified schedule only as an exclusive course plan", () => {
    expect(responderInvocation("win32", "cmd.exe", true, true, false, false, true).args.at(-1))
      .toContain("plan --scheduled-cycle --all-courses");
    expect(() => responderInvocation("win32", "cmd.exe", true, true, false, true, true)).toThrow();
    expect(() => responderInvocation("win32", "cmd.exe", true, false, false, false, true)).toThrow();
  });
  it("forwards the alert-first outdoor scope without broadening it to all providers", () => {
    expect(responderInvocation("win32", "cmd.exe", true, true, false, true).args.at(-1))
      .toContain("plan --scheduled-cycle --outdoor-alerts");
    expect(responderInvocation("linux", undefined, true, true, false, true).args.slice(-3))
      .toEqual(["plan", "--scheduled-cycle", "--outdoor-alerts"]);
    expect(() => responderInvocation("win32", "cmd.exe", true, true, true, true)).toThrow();
    expect(() => responderInvocation("win32", "cmd.exe", false, true, false, true)).toThrow();
  });
  it("passes the outdoor-only restriction through Windows preflight", () => {
    expect(responderInvocation("win32", "cmd.exe", true, true, true).args.at(-1))
      .toContain("plan --scheduled-cycle --outdoor-background");
    expect(() => responderInvocation("win32", "cmd.exe", true, false, true)).toThrow();
  });
  it.each([
    [approvedCourseSupportResponderCheckout, false],
    [approvedCourseSupportResponderCheckouts[1], true]
  ])("surfaces selected checkout %s before the single child inspection", (checkout, failover) => {
    expect(
      selectedResponderCheckoutContext(checkout, failover)
    ).toEqual({
      kind: "course_support_preflight_context",
      selectedCheckout: checkout,
      failover,
      exactHead: true
    });
    expect(responderChildLaunchOptions(checkout)).toMatchObject({ cwd: checkout });
  });

  it("admits only responder-owned task branches", () => {
    expect(
      isApprovedCourseSupportResponderBranch("automation/course-support-self-healing")
    ).toBe(true);
    expect(isApprovedCourseSupportResponderBranch("automation/course-support-")).toBe(false);
    expect(isApprovedCourseSupportResponderBranch("fix/recover-unstarted-course-checks")).toBe(
      false
    );
    expect(isApprovedCourseSupportResponderBranch("main")).toBe(false);
  });

  it("routes the static responder command through cmd.exe on Windows", () => {
    expect(responderInvocation("win32", "C:\\Windows\\System32\\cmd.exe")).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: [
        "/d",
        "/s",
        "/c",
        "npx vercel env run -e production -- npm run automation:course-support -- inspect"
      ]
    });
  });

  it("invokes npx directly on non-Windows platforms", () => {
    expect(responderInvocation("linux")).toEqual({
      command: "npx",
      args: [
        "vercel",
        "env",
        "run",
        "-e",
        "production",
        "--",
        "npm",
        "run",
        "automation:course-support",
        "--",
        "inspect"
      ]
    });
  });

  it("can make the fast preflight inspection health-bearing for scheduled launches", () => {
    const invocation = responderInvocation("linux", undefined, true);

    expect(invocation).toEqual({
      command: "npx",
      args: [
        "vercel",
        "env",
        "run",
        "-e",
        "production",
        "--",
        "npm",
        "run",
        "automation:course-support",
        "--",
        "inspect",
        "--scheduled-cycle"
      ]
    });
    expect(invocation.args.filter((arg) => arg === "inspect")).toHaveLength(1);
    expect(invocation.args).not.toContain("claim");
  });

  it("plans course workers once through the health-bearing production preflight", () => {
    const invocation = responderInvocation("linux", undefined, true, true);
    expect(invocation.args).toEqual([
      "vercel", "env", "run", "-e", "production", "--", "npm", "run",
      "automation:course-dispatch", "--", "plan", "--scheduled-cycle"
    ]);
    expect(invocation.args.filter((arg) => arg === "plan")).toHaveLength(1);
    expect(invocation.args).not.toContain("inspect");
    expect(invocation.args).not.toContain("claim");
    expect(responderInvocation("win32", undefined, true, true).args.at(-1)).toBe(
      "npx vercel env run -e production -- npm run automation:course-dispatch -- plan --scheduled-cycle"
    );
  });

  it("reports spawn errors without exposing their message", () => {
    const result = launchFailureResult({
      error: Object.assign(new Error("sensitive local path"), { code: "EINVAL" }),
      status: null
    });

    expect(result).toMatchObject({
      outcome: "setup_required",
      failureClass: "PROCESS_LAUNCH_FAILED",
      errorCode: "EINVAL"
    });
    expect(JSON.stringify(result)).not.toContain("sensitive local path");
  });

  it("reports a missing exit status even when no spawn error is present", () => {
    expect(launchFailureResult({ error: undefined, status: null })).toMatchObject({
      outcome: "setup_required",
      failureClass: "MISSING_EXIT_STATUS"
    });
  });

  it("leaves normal child exits unchanged", () => {
    expect(launchFailureResult({ error: undefined, status: 0 })).toBeNull();
    expect(launchFailureResult({ error: undefined, status: 2 })).toBeNull();
  });
});

describe("course support preflight generated Prisma parity", () => {
  const checkout = "C:\\prepared-responder";
  const scalarFields = Object.fromEntries(
    requiredCourseSupportIncidentScalarFields.map((field) => [field, field])
  );

  it("accepts a generated client with every required incident scalar field", () => {
    const result = inspectGeneratedPrismaClient(checkout, () => scalarFields, () => "model Current {}");

    expect(result).toEqual({
      status: "current",
      schemaMatches: true,
      requiredScalarFieldCount: requiredCourseSupportIncidentScalarFields.length,
      missingScalarFieldCount: 0
    });
    expect(generatedPrismaSetupRequiredResult(result)).toBeNull();
  });

  it("fails closed when attemptLedger is missing from the generated client", () => {
    expect(requiredCourseSupportIncidentScalarFields).toContain("attemptLedger");
    const result = inspectGeneratedPrismaClient(
      checkout, () => ({ cycle: "cycle", status: "status" }), () => "model Current {}"
    );

    expect(generatedPrismaSetupRequiredResult(result)).toEqual({
      outcome: "setup_required",
      reason:
        "The responder checkout's generated Prisma client is stale for required course-support fields.",
      failureClass: "STALE_GENERATED_PRISMA_CLIENT",
      requiredScalarFieldCount: requiredCourseSupportIncidentScalarFields.length,
      missingScalarFieldCount: 1,
      nextAction:
        "Run npm run prisma:generate in the dedicated responder checkout, confirm it remains clean, then rerun the preflight."
    });
  });

  it("reports an uninspectable client without exposing loader details or paths", () => {
    const result = inspectGeneratedPrismaClient(
      "C:\\private\\responder-checkout",
      () => {
        throw new Error("sensitive loader detail");
      }
    );
    const setupRequired = generatedPrismaSetupRequiredResult(result);

    expect(setupRequired).toMatchObject({
      outcome: "setup_required",
      failureClass: "GENERATED_PRISMA_CLIENT_UNAVAILABLE",
      requiredScalarFieldCount: requiredCourseSupportIncidentScalarFields.length
    });
    expect(JSON.stringify(setupRequired)).not.toContain("sensitive loader detail");
    expect(JSON.stringify(setupRequired)).not.toContain("private");
  });

  it("detects a new reader enum despite unchanged legacy fields, then accepts regenerated schema", () => {
    const current = "enum LocalReaderJobPurpose {\n  AVAILABILITY\n  OFFICIAL_SOURCE_DISCOVERY\n}\n";
    let generated = "enum LocalReaderJobPurpose {\n  AVAILABILITY\n}\n";
    const readSchema = (path: string) => path.includes("node_modules") ? generated : current;
    const stale = inspectGeneratedPrismaClient(checkout, () => scalarFields, readSchema);
    expect(stale).toMatchObject({ status: "stale", missingScalarFieldCount: 0, schemaMatches: false });
    expect(generatedPrismaSetupRequiredResult(stale)).toMatchObject({ failureClass: "STALE_GENERATED_PRISMA_CLIENT" });
    generated = current.replace(/\n/g, "\r\n");
    expect(inspectGeneratedPrismaClient(checkout, () => scalarFields, readSchema)).toMatchObject({
      status: "current", schemaMatches: true
    });
  });

  it("accepts column alignment differences while preserving escaped strings and comments", () => {
    const source = '  name  String @default("Course \\"A\\"  // Public") // keep  note';
    let generated = source.replace("name  String ", "name    String     ");
    const readSchema = (path: string) => path.includes("node_modules")
      ? "model Course {\n" + generated + "\n}\n"
      : "model Course {\r\n" + source + "\r\n}\r\n";

    expect(inspectGeneratedPrismaClient(checkout, () => scalarFields, readSchema)).toMatchObject({
      status: "current", schemaMatches: true
    });
    generated = generated.replace("  // Public", " // Public");
    expect(inspectGeneratedPrismaClient(checkout, () => scalarFields, readSchema)).toMatchObject({
      status: "stale", schemaMatches: false
    });
    generated = source.replace("keep  note", "keep note");
    expect(inspectGeneratedPrismaClient(checkout, () => scalarFields, readSchema)).toMatchObject({
      status: "stale", schemaMatches: false
    });
  });

  it("rechecks the regenerated runtime even if the first load found missing fields", () => {
    const tempCheckout = mkdtempSync(join(tmpdir(), "course-preflight-prisma-"));
    try {
      const packageDir = join(tempCheckout, "node_modules", "@prisma", "client");
      mkdirSync(packageDir, { recursive: true });
      const clientFile = join(packageDir, "index.js");
      writeFileSync(clientFile, "exports.Prisma = {};");
      const inspect = (directory: string) =>
        inspectGeneratedPrismaClient(directory, undefined, () => "model Current {}");
      const regenerate = vi.fn(() => {
        const prisma = { CourseSupportIncidentScalarFieldEnum: scalarFields };
        writeFileSync(clientFile, "exports.Prisma = " + JSON.stringify(prisma) + ";");
        return true;
      });

      expect(prepareGeneratedPrismaClient(tempCheckout, inspect, regenerate)).toMatchObject({ status: "current" });
      expect(regenerate).toHaveBeenCalledOnce();
    } finally {
      rmSync(tempCheckout, { recursive: true, force: true });
    }
  });
});

describe("course support preflight Playwright Chromium readiness", () => {
  it("keeps a checkout eligible when its resolved Chromium executable exists", () => {
    const runRuntimeSmoke = vi.fn(() => true);
    const result = inspectPlaywrightChromiumRuntime(
      "C:\\prepared-responder",
      () => ({ chromium: { executablePath: () => "C:\\browsers\\chromium.exe" } }),
      () => true,
      runRuntimeSmoke
    );

    expect(result).toEqual({ status: "current" });
    expect(runRuntimeSmoke).toHaveBeenCalledExactlyOnceWith(
      "C:\\prepared-responder"
    );
    expect(playwrightChromiumSetupRequiredResult(result)).toBeNull();
  });

  it("fails closed without exposing loader details when Playwright cannot be resolved", () => {
    const result = inspectPlaywrightChromiumRuntime(
      "C:\\private\\responder-checkout",
      () => {
        throw new Error("sensitive module resolution detail");
      }
    );
    const setupRequired = playwrightChromiumSetupRequiredResult(result);

    expect(setupRequired).toEqual({
      outcome: "setup_required",
      reason: "The responder checkout's Playwright runtime could not be loaded.",
      failureClass: "PLAYWRIGHT_MODULE_UNAVAILABLE",
      nextAction:
        "Restore the responder checkout's installed dependencies, then rerun the preflight."
    });
    expect(JSON.stringify(setupRequired)).not.toContain("sensitive");
    expect(JSON.stringify(setupRequired)).not.toContain("private");
  });

  it("fails closed without exposing the configured path when Chromium is missing", () => {
    const result = inspectPlaywrightChromiumRuntime(
      "C:\\prepared-responder",
      () => ({ chromium: { executablePath: () => "C:\\private\\missing.exe" } }),
      () => false
    );
    const setupRequired = playwrightChromiumSetupRequiredResult(result);

    expect(setupRequired).toEqual({
      outcome: "setup_required",
      reason: "The responder checkout's configured Chromium executable is unavailable.",
      failureClass: "PLAYWRIGHT_CHROMIUM_EXECUTABLE_UNAVAILABLE",
      nextAction:
        "Install the responder checkout's configured Playwright Chromium browser, then rerun the preflight."
    });
    expect(JSON.stringify(setupRequired)).not.toContain("missing.exe");
    expect(JSON.stringify(setupRequired)).not.toContain("private");
  });

  it("treats an unusable Chromium runtime API as unavailable", () => {
    expect(
      inspectPlaywrightChromiumRuntime(
        "C:\\prepared-responder",
        () => ({ chromium: {} }),
        () => true
      )
    ).toEqual({ status: "executable_unavailable" });
  });

  it("fails closed with a distinct safe result when the launch smoke fails", () => {
    const result = inspectPlaywrightChromiumRuntime(
      "C:\\private\\prepared-responder",
      () => ({ chromium: { executablePath: () => "C:\\browsers\\chromium.exe" } }),
      () => true,
      () => {
        throw new Error("sensitive browser launch detail");
      }
    );
    const setupRequired = playwrightChromiumSetupRequiredResult(result);

    expect(result).toEqual({ status: "runtime_smoke_failed" });
    expect(setupRequired).toEqual({
      outcome: "setup_required",
      reason:
        "The responder checkout's Chromium runtime could not complete its private headless readiness check.",
      failureClass: "PLAYWRIGHT_CHROMIUM_RUNTIME_SMOKE_FAILED",
      nextAction:
        "Repair the responder checkout's headless Chromium runtime, then rerun the preflight."
    });
    expect(JSON.stringify(setupRequired)).not.toContain("sensitive");
    expect(JSON.stringify(setupRequired)).not.toContain("private\\prepared");
  });

  it("launches a network-blocked headless browser and closes the blank page cleanly", async () => {
    const events: string[] = [];
    const route = { abort: vi.fn(async () => undefined) };
    const page = {
      url: vi.fn(() => "about:blank"),
      close: vi.fn(async () => {
        events.push("page.close");
      })
    };
    const context = {
      route: vi.fn(async (_pattern, handler) => {
        events.push("context.route");
        await handler(route);
      }),
      newPage: vi.fn(async () => {
        events.push("context.newPage");
        return page;
      }),
      close: vi.fn(async () => {
        events.push("context.close");
      })
    };
    const browser = {
      newContext: vi.fn(async () => {
        events.push("browser.newContext");
        return context;
      }),
      close: vi.fn(async () => {
        events.push("browser.close");
      })
    };
    const playwright = {
      chromium: {
        launch: vi.fn(async () => {
          events.push("chromium.launch");
          return browser;
        })
      }
    };

    await expect(runPlaywrightChromiumRuntimeSmoke(playwright)).resolves.toBe(
      true
    );
    expect(playwright.chromium.launch).toHaveBeenCalledWith({
      headless: true,
      timeout: 20_000
    });
    expect(browser.newContext).toHaveBeenCalledWith({ serviceWorkers: "block" });
    expect(context.route).toHaveBeenCalledWith("**/*", expect.any(Function));
    expect(route.abort).toHaveBeenCalledTimes(1);
    expect(page.url).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      "chromium.launch",
      "browser.newContext",
      "context.route",
      "context.newPage",
      "page.close",
      "context.close",
      "browser.close"
    ]);
  });

  it("runs the smoke in a silent child process with a hard timeout", () => {
    const spawn = vi.fn(() => ({ status: 0, error: undefined }));

    expect(
      runPlaywrightChromiumRuntimeSmokeProcess(
        "C:\\prepared-responder",
        spawn
      )
    ).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[2]).toMatchObject({
      cwd: "C:\\prepared-responder",
      timeout: playwrightChromiumRuntimeSmokeTimeoutMs,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "ignore", "ignore"]
    });
  });
});
