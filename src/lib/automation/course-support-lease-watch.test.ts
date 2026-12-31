import { describe, expect, it, vi } from "vitest";

import { contractRenewalTiming, runCourseSupportLeaseWatch } from "@/lib/automation/course-support-lease-watch";
import { sanitizeResponderValue } from "./course-support-responder-policy";

describe("active implementation renewal timing",()=>{
  const at=Date.parse("2026-12-30T12:00:00.000Z");
  const expiry="2026-12-30T12:15:00.000Z";
  it("subtracts time already spent recovering and bounds waits on the existing test handle",()=>{
    const expected={action:"CHECK_BEFORE_WAIT",checkAt:"2026-12-30T12:03:00.000Z",
      renewByAt:"2026-12-30T12:04:00.000Z",nextPollMs:60000};
    expect(contractRenewalTiming(expiry,at)).toEqual(expected);
    expect(sanitizeResponderValue({renewal:contractRenewalTiming(expiry,at+170000)}))
      .toEqual({renewal:{...expected,nextPollMs:10000}});
    expect(contractRenewalTiming(expiry,at+180000)).toEqual({...expected,action:"RENEW_IF_ACTIVE",nextPollMs:0});
    expect(contractRenewalTiming(expiry,at+899999)).toEqual({...expected,action:"RENEW_IF_ACTIVE",nextPollMs:0});
    expect(contractRenewalTiming("2026-12-30T12:18:00.000Z",at+180000))
      .toMatchObject({checkAt:"2026-12-30T12:06:00.000Z",nextPollMs:60000});
  });
  it("keeps a single sixteen-minute offline test within its lease and stops on idle",()=>{
    let now=at, snapshot=expiry;
    const checkpoints:number[]=[];
    const finish=at+16*60_000;
    while(now<finish) {
      const hint=contractRenewalTiming(snapshot,now);
      if(hint.action==="RENEW_IF_ACTIVE") {
        checkpoints.push((now-at)/60_000);
        snapshot=new Date(now+15*60_000).toISOString();
      } else {
        expect(hint.action).toBe("CHECK_BEFORE_WAIT");
        expect(hint.nextPollMs).toBeGreaterThan(0);
        now+=hint.nextPollMs;
        expect(now).toBeLessThanOrEqual(Date.parse(hint.checkAt!));
      }
    }
    expect(checkpoints).toEqual([3,6,9,12,15]);
    expect(contractRenewalTiming(snapshot,now+15*60_000)).toEqual({action:"STOP",nextPollMs:0});
  });
  it("gives no more time on sleep through expiry, clock rollback or invalid proof",()=>{
    for(const time of [at-1,at+900000,at+3600000,NaN]){
      expect(contractRenewalTiming(expiry,time)).toEqual({action:"STOP",nextPollMs:0});
    }
    for(const value of ["",null,"invalid","2026-12-30T12:15:00"]){
      expect(contractRenewalTiming(value,at)).toEqual({action:"STOP",nextPollMs:0});
    }
  });
});

describe("runCourseSupportLeaseWatch", () => {
  it("returns the exact initial no-write path precondition instead of claiming ownership loss or retrying it", async () => {
    const correction = { outcome: "implementation_path_required", heartbeatRecorded: false, stateChanged: false,
      requiredAction: "CLAIM_IMPLEMENTATION_PATH" };
    const renew = vi.fn(async () => correction), sleep = vi.fn(async () => {}), onRenewed = vi.fn();
    expect(await runCourseSupportLeaseWatch({ maxMinutes: 5, renew, sleep, onRenewed }))
      .toMatchObject({ ...correction, renewalCount: 0 });
    expect(renew).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(onRenewed).not.toHaveBeenCalled();
  });

  it.each([{ stateChanged: true, requiredAction: "CLAIM_IMPLEMENTATION_PATH" },
    { stateChanged: false, requiredAction: "RETRY_WRITE" }])("rejects uncertain correction receipts: %j", async correction => {
    await expect(runCourseSupportLeaseWatch({ maxMinutes: 5,
      renew: async () => ({ outcome: "implementation_path_required", heartbeatRecorded: false, ...correction }) }))
      .rejects.toThrow("lost durable batch ownership");
  });
  it("renews immediately and at a bounded cadence", async () => {
    let now = 0;
    const renew = vi.fn(async () => ({
      heartbeatRecorded: true,
      leaseExpiresAt: new Date(now + 15 * 60_000).toISOString()
    }));

    const result = await runCourseSupportLeaseWatch({
      maxMinutes: 10,
      intervalMs: 4 * 60_000,
      renew,
      now: () => now,
      sleep: async (milliseconds) => {
        now += milliseconds;
      }
    });

    expect(result.renewalCount).toBe(3);
    expect(result).toMatchObject({
      outcome: "lease_watch_complete",
      leaseExpiresAt: new Date(23 * 60_000).toISOString()
    });
    expect(renew).toHaveBeenCalledTimes(3);
  });

  it.each([5, 45])("stops on resume after expiry with a %i-minute watch", async maxMinutes => {
    let now = 0;
    const renew = vi.fn(async () => ({
      heartbeatRecorded: true, leaseExpiresAt: new Date(now + 15 * 60_000).toISOString()
    }));
    const onRenewed = vi.fn();
    await expect(runCourseSupportLeaseWatch({
      maxMinutes, renew, onRenewed, now: () => now,
      sleep: async () => { now += 16 * 60_000; }
    })).rejects.toThrow("lease expired");
    expect(renew).toHaveBeenCalledOnce();
    expect(onRenewed).toHaveBeenCalledOnce();
  });

  it.each([undefined, null, "", "invalid", "2030-02-30T00:00:00.000Z",
    "2030-01-01T00:00:00.000Z", "2029-12-31T23:59:59.999Z"])(
    "rejects an invalid or stale renewal receipt with expiry %s", async leaseExpiresAt => {
      const renew = vi.fn(async () => ({ outcome: "ready", heartbeatRecorded: true, leaseExpiresAt }));
      const onRenewed = vi.fn(), sleep = vi.fn(async () => { throw new Error("unexpected sleep"); });
      await expect(runCourseSupportLeaseWatch({
        renew, onRenewed, sleep, now: () => Date.parse("2030-01-01T00:00:00.000Z")
      })).rejects.toThrow("ownership is unconfirmed");
      expect(renew).toHaveBeenCalledOnce();
      expect(onRenewed).not.toHaveBeenCalled();
      expect(sleep).not.toHaveBeenCalled();
    }
  );

  it("cancels a pending read at the deadline without issuing a write or replay", async () => {
    vi.useFakeTimers();
    try {
      const write = vi.fn();
      const renew = vi.fn(async (signal: AbortSignal) => {
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
        signal.throwIfAborted();
        write();
        return { heartbeatRecorded: true };
      });
      const result = expect(runCourseSupportLeaseWatch({ maxMinutes: 5, renew }))
        .rejects.toThrow("watch deadline");
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await result;
      expect(renew).toHaveBeenCalledOnce();
      expect(write).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for an in-flight renewal to settle and rejects its late receipt without replay", async () => {
    let now = 0;
    const renew = vi.fn(async () => {
      now += 5 * 60_000;
      return { heartbeatRecorded: true, leaseExpiresAt: new Date(now + 15 * 60_000).toISOString() };
    });
    const onRenewed = vi.fn();
    await expect(runCourseSupportLeaseWatch({ maxMinutes: 5, renew, onRenewed, now: () => now }))
      .rejects.toThrow("watch deadline");
    expect(onRenewed).not.toHaveBeenCalled();
    expect(renew).toHaveBeenCalledOnce();
  });

  it("checks the last recorded expiry again before reporting success", async () => {
    let now = 0;
    const renew = vi.fn(async () => ({
      heartbeatRecorded: true, leaseExpiresAt: new Date(now + 15 * 60_000).toISOString()
    }));
    await expect(runCourseSupportLeaseWatch({
      maxMinutes: 5, intervalMs: 5 * 60_000, renew, now: () => now,
      onRenewed: () => { now += 15 * 60_000; }
    })).rejects.toThrow("lease expired");
    expect(renew).toHaveBeenCalledOnce();
  });

  it("keeps the configured interval between renewals when responses take time", async () => {
    let now = 0;
    const starts: number[] = [];
    await runCourseSupportLeaseWatch({
      maxMinutes: 10, now: () => now,
      renew: async () => {
        starts.push(now);
        now += 25_000;
        return { outcome: "ready", heartbeatRecorded: true, leaseExpiresAt: new Date(now + 900_000).toISOString() };
      },
      sleep: async delay => { now += delay; }
    });
    expect(starts).toEqual([0, 240_000, 480_000]);
  });

  it.each([NaN, 999])("stops without another write when the clock becomes invalid or rolls back", async after => {
    let now = 1000;
    const renew = vi.fn(async () => ({ heartbeatRecorded: true, leaseExpiresAt: new Date(900_000).toISOString() }));
    await expect(runCourseSupportLeaseWatch({
      now: () => now, renew, sleep: async () => { now = after; }
    })).rejects.toThrow("clock is invalid");
    expect(renew).toHaveBeenCalledOnce();
  });

  it("distinguishes writer contention from ownership loss and never replays a renewal", async () => {
    const renew = vi.fn(async () => ({ outcome: "writer_busy", heartbeatRecorded: false }));
    await expect(runCourseSupportLeaseWatch({ renew })).rejects.toThrow("writer admission remained busy");
    expect(renew).toHaveBeenCalledOnce();
  });

  it("stops immediately when durable ownership is lost", async () => {
    await expect(
      runCourseSupportLeaseWatch({
        maxMinutes: 5,
        renew: async () => ({ heartbeatRecorded: false }),
        sleep: async () => undefined
      })
    ).rejects.toThrow("lost durable batch ownership");
  });
});
