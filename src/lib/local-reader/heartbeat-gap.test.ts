// @vitest-environment node
import {expect,it,vi} from "vitest";
import {acknowledgeReaderActivity,readReaderHeartbeatGapsSince,liveReaderBuildId,liveReaderVersion,
  readerHeartbeatGapOutcome,readerHeartbeatGapVersion,readerHeartbeatMaxAge} from "./heartbeat-gap";

const now=new Date("2026-12-30T17:00:00Z"),runtime="a".repeat(40);
const input=(age:number)=>({readerVersion:liveReaderVersion,buildId:liveReaderBuildId,now,
  previous:{readerVersion:liveReaderVersion,buildId:liveReaderBuildId,lastSeenAt:new Date(+now-age)}});
function fixture(age=readerHeartbeatMaxAge+1000) {
  let seen=new Date(+now-age),chain=Promise.resolve();
  const receipts:unknown[]=[];
  const tx={localReaderAgent:{findFirst:vi.fn(async()=>({lastSeenAt:seen}))},
    $queryRaw:vi.fn(async()=>[]),automationRun:{createMany:vi.fn(async(args:unknown)=>{receipts.push(args);return{count:1};})}};
  const database={localReaderAgent:{findFirst:vi.fn(async()=>({lastSeenAt:seen}))},
    $transaction:vi.fn((worker:(tx:unknown)=>Promise<unknown>)=>{
      const run=chain.then(async()=>{const previous=seen,before=receipts.length;
        try{return await worker(tx);}catch(error){seen=previous;receipts.length=before;throw error;}});
      chain=run.then(()=>undefined,()=>undefined);return run;
    })};
  const write=vi.fn(async()=>{seen=now;return{count:1};});
  const options={runtime,acceptedAt:()=>now,database:database as unknown as NonNullable<Parameters<typeof acknowledgeReaderActivity>[2]>["database"]};
  return {database,tx,receipts,write,options,seen:()=>seen};
}
it("keeps normal short heartbeats on the existing acknowledgement path",async()=>{
  const f=fixture(1000);
  await acknowledgeReaderActivity(input(1000),f.write,f.options);
  expect(f.write).toHaveBeenCalledExactlyOnceWith(f.database);
  expect(f.database.localReaderAgent.findFirst).not.toHaveBeenCalled();
  expect(f.database.$transaction).not.toHaveBeenCalled();
});
it.each([readerHeartbeatMaxAge-1,readerHeartbeatMaxAge])("has no gap at %i ms",async age=>{
  const f=fixture(age);await acknowledgeReaderActivity(input(age),f.write,f.options);
  expect(f.tx.automationRun.createMany).not.toHaveBeenCalled();
});
it("records exactly one aggregate outage for simultaneous stale returning readers",async()=>{
  const f=fixture();
  await Promise.all([acknowledgeReaderActivity(input(readerHeartbeatMaxAge+1000),f.write,f.options),
    acknowledgeReaderActivity(input(readerHeartbeatMaxAge+1000),f.write,f.options)]);
  expect(f.tx.automationRun.createMany).toHaveBeenCalledTimes(1);
  expect(f.tx.automationRun.createMany).toHaveBeenCalledWith({skipDuplicates:true,data:[expect.objectContaining({
    id:expect.stringMatching(/^reader-heartbeat-gap-[a-f0-9]{64}$/),promptVersion:readerHeartbeatGapVersion,
    runtimeVersion:runtime,status:"COMPLETED",outcome:readerHeartbeatGapOutcome,
    audit:expect.objectContaining({readerVersion:liveReaderVersion,buildId:liveReaderBuildId,gapMilliseconds:1000}),
  })]});
});
it("does not count inactive devices, other builds, unverified runtimes or first sightings",async()=>{
  const f=fixture(1000);
  await acknowledgeReaderActivity(input(86400000),f.write,f.options);
  expect(f.database.$transaction).not.toHaveBeenCalled();
  await acknowledgeReaderActivity({...input(86400000),buildId:"inactive-build"},f.write,f.options);
  await acknowledgeReaderActivity(input(86400000),f.write,{...f.options,runtime:"local"});
  f.database.localReaderAgent.findFirst.mockResolvedValueOnce(null as never);
  await acknowledgeReaderActivity({...input(86400000),previous:null},f.write,f.options);
  expect(f.tx.automationRun.createMany).not.toHaveBeenCalled();
  expect(f.database.localReaderAgent.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where:{readerVersion:liveReaderVersion,buildId:liveReaderBuildId},
  }));
});
it("rolls back acknowledgement on evidence failure and retries without losing the outage",async()=>{
  const f=fixture(),before=f.seen(),error=new Error("gap evidence unavailable");
  f.tx.automationRun.createMany.mockRejectedValueOnce(error);
  await expect(acknowledgeReaderActivity(input(readerHeartbeatMaxAge+1000),f.write,f.options)).rejects.toBe(error);
  expect(f.seen()).toBe(before);
  await acknowledgeReaderActivity(input(readerHeartbeatMaxAge+1000),f.write,f.options);
  expect(f.tx.automationRun.createMany).toHaveBeenCalledTimes(2);
  expect(f.receipts).toHaveLength(1);
});
it("never records a gap for a superseded heartbeat CAS",async()=>{
  const f=fixture(),error=Object.assign(new Error("superseded"),{code:"P2025"});
  await expect(acknowledgeReaderActivity(input(readerHeartbeatMaxAge+1000),async()=>{throw error;},f.options)).rejects.toBe(error);
  expect(f.tx.automationRun.createMany).not.toHaveBeenCalled();
});
it("serializes one bounded live-build lookup with gap acceptance",async()=>{
  const findFirst=vi.fn().mockResolvedValue({id:"gap"}),lock=vi.fn().mockResolvedValue([{currentTime:now}]);
  const database={$transaction:vi.fn(async(callback:(tx:unknown)=>Promise<boolean>)=>callback({$queryRaw:lock,automationRun:{findFirst}}))};
  const since=new Date(+now-600000);
  expect(await readReaderHeartbeatGapsSince(since,database as unknown as Parameters<typeof readReaderHeartbeatGapsSince>[1]))
    .toEqual({gap:true,checkedAt:+now,gapId:"gap"});
  expect(lock).toHaveBeenCalledTimes(2);
  expect(findFirst).toHaveBeenCalledExactlyOnceWith({where:{promptVersion:readerHeartbeatGapVersion,status:"COMPLETED",
    outcome:readerHeartbeatGapOutcome,startedAt:{gte:since,lte:now},completedAt:{lte:now},AND:[
      {audit:{path:["buildId"],equals:liveReaderBuildId}},{audit:{path:["readerVersion"],equals:liveReaderVersion}}]},
    orderBy:[{startedAt:"desc"},{id:"desc"}],select:{id:true}});
});
it("establishes its initial database watermark without replaying old gaps, and fails on an unavailable clock",async()=>{
  const findFirst=vi.fn(),query=vi.fn().mockResolvedValue([{currentTime:now}]);
  const database={$transaction:vi.fn(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({$queryRaw:query,automationRun:{findFirst}}))};
  const db=database as unknown as Parameters<typeof readReaderHeartbeatGapsSince>[1];
  expect(await readReaderHeartbeatGapsSince(undefined,db)).toEqual({gap:false,checkedAt:+now,gapId:null});
  expect(findFirst).not.toHaveBeenCalled();
  query.mockResolvedValue([]);
  await expect(readReaderHeartbeatGapsSince(undefined,db)).rejects.toThrow("gap clock unavailable");
});
it("detects a newly committed gap in the watermark millisecond without replaying that receipt",async()=>{
  const findFirst=vi.fn().mockResolvedValue({id:"same-ms-gap"}),query=vi.fn().mockResolvedValue([{currentTime:now}]);
  const database={$transaction:vi.fn(async(callback:(tx:unknown)=>Promise<unknown>)=>callback({$queryRaw:query,automationRun:{findFirst}}))};
  const db=database as unknown as Parameters<typeof readReaderHeartbeatGapsSince>[1];
  expect(await readReaderHeartbeatGapsSince(now,db)).toEqual({gap:true,checkedAt:+now,gapId:"same-ms-gap"});
  findFirst.mockResolvedValue(null);
  expect(await readReaderHeartbeatGapsSince(now,db,"same-ms-gap")).toEqual({gap:false,checkedAt:+now,gapId:"same-ms-gap"});
  expect(findFirst).toHaveBeenLastCalledWith(expect.objectContaining({where:expect.objectContaining({
    startedAt:{gte:now,lte:now},id:{not:"same-ms-gap"},
  })}));
});
