import { describe, expect, it, vi } from "vitest";
import { waitForCourseSupportPathAdmission } from "./course-support-path-admission";
import { createBoundedCourseSupportRenewal } from "./course-support-verification-watch";
const busy = { outcome: "deferred_busy", pathRecorded: false, reasonCode: "EXCLUSIVE_IMPLEMENTATION_AUTHORITY_HELD" };
describe("owned implementation admission", () => {
  it("finishes the four-minute renewal before claiming and leaves the packet expiry intact", async () => {
    let clock=0, expires=0, writing=false;
    const renew=vi.fn(async()=>{
      writing=true;
      await Promise.resolve();
      clock+=25;
      expires=clock+900_000;
      writing=false;
    });
    const claim=vi.fn(async()=>{
      expect(writing).toBe(false);
      if(clock<240_000)return busy;
      expect(renew).toHaveBeenCalledTimes(2);
      expires=clock+900_000;
      return {outcome:"ready",pathRecorded:true,expires};
    });
    const result=await waitForCourseSupportPathAdmission(claim,{
      now:()=>clock,wait:async ms=>{clock+=ms;},heartbeat:{intervalMs:240_000,renew},
    });
    expect(result).toEqual({outcome:"ready",pathRecorded:true,expires});
    expect(renew).toHaveBeenCalledTimes(2);
    expect(claim).toHaveBeenCalledTimes(9);
  });
  it("stops on a lost renewal, and never replays an unconfirmed write",async()=>{
    let clock=0;
    const renew=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("ownership lost"));
    const attempt=vi.fn(async()=>busy);
    await expect(waitForCourseSupportPathAdmission(attempt,{now:()=>clock,
      wait:async ms=>{clock+=ms;},heartbeat:{intervalMs:30_000,renew}})).rejects.toThrow("ownership lost");
    expect(attempt).toHaveBeenCalledTimes(1);
  });
  it("renews during a busy backoff without moving the next admission forward",async()=>{
    let clock=0;
    const renewals:number[]=[],attempts:number[]=[];
    const heartbeat={intervalMs:240_000,renew:async()=>{renewals.push(clock);clock+=1000;}};
    const result=await waitForCourseSupportPathAdmission(async()=>{
      attempts.push(clock);
      clock+=1000;
      return clock>=486_000?{outcome:"ready",pathRecorded:true}:busy;
    },{now:()=>clock,wait:async ms=>{clock+=ms;},heartbeat});
    expect(result.outcome).toBe("ready");
    expect(renewals).toEqual([0,240_000,480_000]);
    expect(attempts.slice(-2)).toEqual([466_000,497_000]);
  });
  it("does not start a new write after a renewal runs past the wait budget",async()=>{
    let clock=0;
    const renew=vi.fn(async()=>{if(clock)clock+=20_000;});
    const attempt=vi.fn(async()=>busy);
    expect(await waitForCourseSupportPathAdmission(attempt,{now:()=>clock,budgetMs:45_000,
      wait:async ms=>{clock+=ms;},heartbeat:{intervalMs:30_000,renew}})).toBe(busy);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(attempt).toHaveBeenCalledTimes(1);
  });
  it("aborts a stalled initial renewal without requesting a path",async()=>{
    const claim=vi.fn(async()=>busy);
    const expired=vi.fn();
    const renew=createBoundedCourseSupportRenewal({
      renew:signal=>new Promise<void>(()=>{signal.addEventListener("abort",expired);}),
      renewalTimeoutMs:20,
    });
    await expect(waitForCourseSupportPathAdmission(claim,{heartbeat:{renew,intervalMs:240_000}}))
      .rejects.toThrow("timed out");
    expect(claim).not.toHaveBeenCalled();
    expect(expired).toHaveBeenCalledOnce();
  });
  it("waits for a confirmed mutex release within one command", async () => {
    let clock = 0;
    const ready = { outcome: "ready", pathRecorded: true };
    const attempt = vi.fn().mockResolvedValueOnce(busy).mockResolvedValueOnce(busy).mockResolvedValue(ready);
    const wait = vi.fn(async (ms: number) => { clock += ms; });
    expect(await waitForCourseSupportPathAdmission(attempt, { now: () => clock, wait, budgetMs: 90_000 })).toBe(ready);
    expect(attempt).toHaveBeenCalledTimes(3); expect(wait).toHaveBeenCalledTimes(2);
  });
  it("keeps a bounded busy outcome instead of transferring the other owner's claim", async () => {
    let clock = 0; const attempt = vi.fn(async () => busy);
    expect(await waitForCourseSupportPathAdmission(attempt, { now: () => clock, budgetMs: 45_000,
      wait: async ms => { clock += ms; } })).toBe(busy);
    expect(clock).toBe(45_000); expect(attempt).toHaveBeenCalledTimes(3);
  });
  it("waits through a writer-lane miss that never entered the mutation", async () => {
    let clock = 0;
    const writerBusy = { ...busy, reasonCode: "WRITER_TRANSITION_LANE_BUSY" };
    const ready = { outcome: "ready", pathRecorded: true };
    const attempt = vi.fn().mockResolvedValueOnce(writerBusy).mockResolvedValueOnce(busy).mockResolvedValue(ready);
    expect(await waitForCourseSupportPathAdmission(attempt, { now: () => clock, budgetMs: 90_000,
      wait: async ms => { clock += ms; } })).toBe(ready);
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(clock).toBe(60_000);
  });
  it.each([{ outcome: "recovery_required", pathRecorded: false }, { ...busy, reasonCode: "SOURCE_CHANGED" },
    { ...busy, pathRecorded: true }, { outcome: "command_failed" }])("does not retry another result %j", async result => {
    const attempt = vi.fn(async () => result), wait = vi.fn();
    expect(await waitForCourseSupportPathAdmission(attempt, { wait })).toBe(result);
    expect(attempt).toHaveBeenCalledTimes(1); expect(wait).not.toHaveBeenCalled();
  });
  it("never retries a failed mutation or lost heartbeat authority", async () => {
    const attempt = vi.fn(async () => { throw Error("unknown mutation result"); });
    await expect(waitForCourseSupportPathAdmission(attempt)).rejects.toThrow("unknown mutation");
    expect(attempt).toHaveBeenCalledTimes(1);
    const controller = new AbortController(), waiting = vi.fn(async () => busy);
    await expect(waitForCourseSupportPathAdmission(waiting, { signal: controller.signal,
      wait: async () => { controller.abort(Error("ownership lost")); } })).rejects.toThrow("ownership lost");
    expect(waiting).toHaveBeenCalledTimes(1);
  });
});
