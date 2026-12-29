// @vitest-environment node
import {expect,it,vi} from "vitest";
import {acknowledgeReaderActivity,readReaderHeartbeatGapsSince,readReaderProgress,liveReaderBuildId,liveReaderVersion,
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

function upgradeFixture(age=30000) {
  const deviceId="signed-device-under-test";
  const old={readerVersion:"1.10.0",buildId:"chrome-extension-1.10.0",lastSeenAt:new Date(+now-age)};
  const live={readerVersion:liveReaderVersion,buildId:liveReaderBuildId,lastSeenAt:now};
  let registered=old;
  const events:{id:string;runtimeVersion:string;startedAt:Date;audit:Record<string,unknown>}[]=[];
  const tx={
    $queryRaw:vi.fn(async()=>[{currentTime:now}]),
    localReaderAgent:{
      findUnique:vi.fn(async()=>registered),
      findFirst:vi.fn(async({select})=>select.deviceId?{deviceId,lastSeenAt:registered.lastSeenAt}:
        registered.buildId===liveReaderBuildId?{lastSeenAt:registered.lastSeenAt}:null),
    },
    localReaderJob:{findFirst:vi.fn(async()=>null as {id:string}|null)},
    automationRun:{
      createMany:vi.fn(async({data})=>{events.push(...data);return{count:1};}),
      findFirst:vi.fn(async()=>null as {id:string}|null),
      findMany:vi.fn(async({where})=>events.filter(e=>!where.id?.notIn.includes(e.id))),
    },
  };
  const db={localReaderAgent:tx.localReaderAgent,$transaction:vi.fn(async run=>run(tx))} as unknown as
    NonNullable<NonNullable<Parameters<typeof acknowledgeReaderActivity>[2]>["database"]>;
  const poll=(next=live,write=async()=>{registered=next;})=>acknowledgeReaderActivity({
    ...next,deviceId,now:next.lastSeenAt,previous:registered},write,{runtime,database:db,acceptedAt:()=>now});
  const anchor=async()=>({
    readerBuildId:old.buildId,readerGapCheckedAt:+now-600000,chrome:+now-620000,
    readerDeviceDigest:(await readReaderProgress(null,db)).readerDeviceDigest,
  });
  return {tx,db,events,old,live,poll,anchor,deviceId};
}

it("samples the database clock after an ordinary poll without advancing the locked gap cursor",async()=>{
  const f=upgradeFixture();
  const before=new Date(+now-25),after=new Date(+now+25);
  f.tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{currentTime:before}])
    .mockResolvedValueOnce([{currentTime:after}]);
  f.tx.localReaderAgent.findFirst.mockResolvedValueOnce({deviceId:f.deviceId,lastSeenAt:now});
  expect(await readReaderProgress(null,f.db)).toMatchObject({checkedAt:+before,observedAt:+after,chrome:+now});
  const order=f.tx.$queryRaw.mock.invocationCallOrder;
  expect(f.tx.localReaderAgent.findFirst.mock.invocationCallOrder[0]).toBeGreaterThan(order[1]);
  expect(f.tx.localReaderAgent.findFirst.mock.invocationCallOrder[0]).toBeLessThan(order[2]);
});
it("detects an anchored device returning after six minutes while a second device kept polling",async()=>{
  const f=upgradeFixture(420000);
  const earlier=new Date(+now-360000);
  await f.poll({...f.live,lastSeenAt:earlier});
  f.events.length=0;
  const anchor={...await f.anchor(),chrome:+earlier,readerBuildId:liveReaderBuildId};
  f.tx.localReaderAgent.findFirst.mockResolvedValueOnce({lastSeenAt:new Date(+now-30000)});
  await f.poll();
  expect(f.events).toHaveLength(1);
  expect(f.events[0].audit).toMatchObject({device:anchor.readerDeviceDigest,eligible:false,
    from:liveReaderBuildId,to:liveReaderBuildId,before:+earlier,after:+now});
  expect(JSON.stringify(f.events)).not.toContain(f.deviceId);
  const result=await readReaderProgress(anchor,f.db);
  expect(result).toMatchObject({gap:true,gapId:null,unverifiedTransition:false,readerUpgradeId:undefined});
  expect(await readReaderProgress({...anchor,readerGapCheckedAt:+now,readerTransitionIds:result.readerTransitionIds,
    chrome:+now},f.db)).toMatchObject({gap:false});
});
it("proves a single forward signed update with the same idle device and an atomic clock cursor",async()=>{
  const f=upgradeFixture(readerHeartbeatMaxAge),anchor=await f.anchor();
  await f.poll();
  expect(f.events).toHaveLength(1);
  expect(JSON.stringify(f.events)).not.toContain(f.deviceId);
  expect(f.tx.localReaderJob.findFirst).toHaveBeenCalledWith({where:{deviceId:f.deviceId,status:"LEASED",
    jobExpiresAt:{gt:now},leaseExpiresAt:{gt:now}},select:{id:true}});
  const report=await readReaderProgress(anchor,f.db);
  expect(report).toMatchObject({gap:false,chrome:+now,readerDeviceDigest:anchor.readerDeviceDigest,
    readerUpgradeId:f.events[0].id,readerTransitionIds:[f.events[0].id]});
  expect(f.tx.automationRun.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    OR:expect.arrayContaining([{audit:{path:["buildId"],equals:f.old.buildId}}])})}));
  const next=await readReaderProgress({...anchor,readerBuildId:liveReaderBuildId,chrome:+now,readerGapCheckedAt:+now,
    readerTransitionIds:report.readerTransitionIds},f.db);
  expect(next.gap).toBe(false);
  expect(next.readerUpgradeId).toBeUndefined();
});
it("cannot bridge an outage or a stale former build that checked in before the upgrade",async()=>{
  for(const chained of [false,true]) {
    const f=upgradeFixture(7*60000),anchor=await f.anchor();
    if(chained) await f.poll({...f.old,lastSeenAt:new Date(+now-30000)});
    await f.poll();
    expect(f.events).toHaveLength(chained?2:1);
    expect(await readReaderProgress(anchor,f.db)).toMatchObject({gap:true,readerUpgradeId:undefined});
  }
});
it("detects a rollback followed by a return even when the reports show the same build",async()=>{
  const f=upgradeFixture(),anchor={...await f.anchor(),readerBuildId:liveReaderBuildId};
  await f.poll({...f.live,lastSeenAt:new Date(+now-20000)});
  f.events.length=0;
  await f.poll({...f.old,lastSeenAt:new Date(+now-10000)});
  await f.poll();
  expect(f.events).toHaveLength(2);
  expect(await readReaderProgress(anchor,f.db)).toMatchObject({gap:true,readerUpgradeId:undefined});
});
it("denies cross-build continuity for missing or mismatched identity, live leases, gaps and altered receipts",async()=>{
  const f=upgradeFixture(),anchor=await f.anchor();
  await f.poll();
  for(const patch of [{readerDeviceDigest:undefined},{readerDeviceDigest:"a".repeat(64)},{readerBuildId:"chrome-extension-1.9.0"},
      {chrome:+now-1},{readerGapCheckedAt:+now+1}]) {
    const sample=readReaderProgress({...anchor,...patch},f.db);
    if(patch.readerGapCheckedAt) await expect(sample).rejects.toThrow("watermark");
    else expect((await sample).readerUpgradeId).toBeUndefined();
  }
  f.tx.automationRun.findFirst.mockResolvedValueOnce({id:"gap-on-old-build"});
  expect(await readReaderProgress(anchor,f.db)).toMatchObject({gap:true,readerUpgradeId:undefined});
  f.events[0].runtimeVersion="c".repeat(40);
  expect(await readReaderProgress(anchor,f.db)).toMatchObject({gap:true,readerUpgradeId:undefined});
  const busy=upgradeFixture(),prior=await busy.anchor();
  busy.tx.localReaderJob.findFirst.mockResolvedValueOnce({id:"active"});
  await busy.poll();
  expect(await readReaderProgress(prior,busy.db)).toMatchObject({gap:true,readerUpgradeId:undefined});
});
it("never emits an upgrade when the heartbeat loses its conditional write",async()=>{
  const f=upgradeFixture();
  const error=Object.assign(new Error("superseded"),{code:"P2025"});
  await expect(f.poll(f.live,async()=>{throw error;})).rejects.toBe(error);
  expect(f.tx.automationRun.createMany).not.toHaveBeenCalled();
});
