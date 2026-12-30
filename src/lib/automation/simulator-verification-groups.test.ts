import {afterEach,expect,it,vi} from "vitest";
import {runSimulatorVerificationGroups} from "./simulator-verification-groups";

afterEach(()=>vi.useRealTimers());

it("starts a due independent simulator before a minute-long repair consumes the launch window",async()=>{
  vi.useFakeTimers();
  const start=Date.now();
  const repair=vi.fn(async()=>{await new Promise(resolve=>setTimeout(resolve,60000));return true;});
  const reads:{ids:string[];limit:number;elapsed:number}[]=[];
  const result=runSimulatorVerificationGroups(["repair","due","other"],[["repair"],[]],repair,
    async(ids,limit)=>{reads.push({ids,limit,elapsed:Date.now()-start});return 1;},()=>Date.now()-start);
  await vi.advanceTimersByTimeAsync(45001);
  expect(reads).toEqual([{ids:["due","other"],limit:2,elapsed:0}]);
  await vi.advanceTimersByTimeAsync(14999);
  expect(await result).toBe(true);
  expect(reads).toHaveLength(1);
  expect(repair).toHaveBeenCalledOnce();
});

it("rechecks formerly overlapping ids only after their group finishes, within the same two-pair budget",async()=>{
  const events:string[]=[];
  const repair=vi.fn(async(ids:string[])=>{await Promise.resolve();events.push("finished "+ids.join());return false;});
  const read=vi.fn(async(ids:string[],limit:number)=>{events.push("check "+ids.join()+" "+limit);return 1;});
  await expect(runSimulatorVerificationGroups(["shared","due"],[["shared","external"],["shared"]],repair,read,()=>1000))
    .resolves.toBe(false);
  expect(repair).toHaveBeenCalledOnce();
  expect(events).toEqual(["check due 2","finished shared,external","check shared 1"]);
  read.mockClear().mockResolvedValueOnce(2);
  await runSimulatorVerificationGroups(["shared","due","extra"],[["shared"]],repair,read,()=>1000);
  expect(read).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledWith(["due","extra"],2);
});

it("leaves overlapping venues alone after a group failure and waits for all the independent work",async()=>{
  vi.useFakeTimers();
  const finished:string[]=[];
  const repair=async(ids:string[])=>{
    if(ids.includes("failed"))throw Error("lost ownership");
    await new Promise(resolve=>setTimeout(resolve,2000));
    finished.push(ids[0]);
    return false;
  };
  const check=vi.fn(async(ids:string[])=>{
    await new Promise(resolve=>setTimeout(resolve,500));
    finished.push(...ids);
    return 1;
  });
  const result=expect(runSimulatorVerificationGroups(["failed","due"],[["failed"],["other"]],repair,check,()=>0))
    .rejects.toThrow("Verification group unavailable");
  await vi.advanceTimersByTimeAsync(2000);
  await result;
  expect(finished).toEqual(["due","other"]);
  expect(check).toHaveBeenCalledOnce();
});

it("lets a repair settle even if the independent check rejects, without repeating a failed claim",async()=>{
  const done=vi.fn();
  const check=vi.fn(async()=>{throw Error("release changed");});
  const repair=async()=>{await Promise.resolve();done();return true;};
  await expect(runSimulatorVerificationGroups(["shared","due"],[["shared"]],repair,check,()=>0))
    .rejects.toThrow("Verification group unavailable");
  expect(done).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledOnce();
});
