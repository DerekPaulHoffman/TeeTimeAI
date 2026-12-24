// @vitest-environment node
import {expect,it,vi} from "vitest";
import {recordBatchOwnerGap,recordDispatchOwnerGap,readOwnerGapsSince,ownerGapVersion,ownerGapOutcome} from "./responder-progress-owner-gaps";
import {workerRecoveryGraceMs} from "./responder-worker-health";
const now=new Date("2026-12-30T12:00:00Z"),deadline=new Date(+now-workerRecoveryGraceMs-1);
function fixture() {
  let current=true;
  const raw=vi.fn(async(query:{sql?:string}|TemplateStringsArray)=>{
    const sql="sql" in query?query.sql??"":Array.from(query as TemplateStringsArray).join("?");
    if(sql.includes("clock_timestamp")) return [{now}];
    if(sql.includes('FROM "CourseSupportBatch"')) return current?[{id:"batch"}]:[];
    if(sql.includes('FROM "AutomationRun"')) return current?[{id:"dispatch"}]:[];
    return [{"?column?":1}];
  });
  const create=vi.fn(async()=>({count:1})),find=vi.fn(async()=>null as {id:string}|null);
  const tx={$queryRaw:raw,automationRun:{createMany:create,findFirst:find}};
  const transaction=vi.fn(async(work:(value:typeof tx)=>Promise<unknown>)=>work(tx));
  const batch={id:"batch",revision:4,leaseExpiresAt:deadline,heartbeatAt:new Date(+deadline-60000),verificationRuntimeHold:null as unknown};
  return {raw,create,find,transaction,batch,tx:tx as unknown as Parameters<typeof recordDispatchOwnerGap>[0],
    db:{$transaction:transaction} as unknown as Parameters<typeof recordBatchOwnerGap>[2],supersede:()=>{current=false;}};
}
it("adds no query or transaction for a healthy owner or a runtime hold",async()=>{
  const f=fixture();
  await recordBatchOwnerGap({...f.batch,leaseExpiresAt:new Date(+now+60000)},now,f.db);
  await recordBatchOwnerGap({...f.batch,verificationRuntimeHold:{version:1}},now,f.db);
  await recordDispatchOwnerGap(f.tx,"dispatch",{},new Date(+now+60000),now);
  expect(f.transaction).not.toHaveBeenCalled();expect(f.raw).not.toHaveBeenCalled();expect(f.create).not.toHaveBeenCalled();
});
it("measures grace with the acceptance database clock rather than a slow recovery caller clock",async()=>{
  const f=fixture();await recordBatchOwnerGap(f.batch,new Date(+now-5000),f.db);
  expect(f.create).toHaveBeenCalledOnce();
});
it("preserves an exact overdue deadline before recovery and uses an idempotent evidence id",async()=>{
  const f=fixture();await recordBatchOwnerGap(f.batch,now,f.db);await recordBatchOwnerGap(f.batch,now,f.db);
  expect(f.create).toHaveBeenCalledTimes(2);
  const first=f.create.mock.calls[0][0] as unknown as {skipDuplicates:boolean;data:{id:string;audit:unknown}[]};
  expect(first).toMatchObject({skipDuplicates:true,data:[{promptVersion:ownerGapVersion,outcome:ownerGapOutcome,
    startedAt:now,completedAt:now,audit:{ownerKind:"BATCH",ownerId:"batch",deadlineAt:deadline.toISOString(),gapMilliseconds:1}}]});
  expect(f.create.mock.calls[1][0]).toEqual(first);
  const queries=f.raw.mock.calls.map(([q])=>"sql" in q?q.sql:Array.from(q as TemplateStringsArray).join("?"));
  expect(queries[0]).toContain("SELECT 1 FROM pg_advisory_xact_lock");
  expect(queries[2]).toContain('"verificationRuntimeHold"');
});
it("does not record a source superseded under the lock and leaves source rows untouched",async()=>{
  const f=fixture();f.supersede();await recordBatchOwnerGap(f.batch,now,f.db);
  await recordDispatchOwnerGap(f.tx,"dispatch",{state:"CONSUMED"},deadline,now);
  expect(f.create).not.toHaveBeenCalled();
});
it("records dispatch gaps against the whole unchanged audit and fails closed on unavailable clocks",async()=>{
  const f=fixture(),audit={state:"CONSUMED",simulatorClaim:{leaseExpiresAt:deadline.toISOString()}};
  await recordDispatchOwnerGap(f.tx,"dispatch",audit,deadline,now);
  expect(f.create).toHaveBeenCalledWith(expect.objectContaining({data:[expect.objectContaining({audit:expect.objectContaining({ownerKind:"DISPATCH"})})]}));
  const sql=f.raw.mock.calls[2][0] as {sql:string;values:unknown[]};
  expect(sql.sql).toContain("audit=");expect(sql.values).toContain(JSON.stringify(audit));
  f.raw.mockResolvedValue([]);
  await expect(recordDispatchOwnerGap(f.tx,"dispatch",audit,deadline,now)).rejects.toThrow("Owner gap clock unavailable");
});
it("uses one indexed watermark query with overlap and receipt-id deduplication",async()=>{
  const f=fixture(),since=new Date(+now-600000);f.find.mockResolvedValue({id:"gap"});
  expect(await readOwnerGapsSince(since,"previous",f.db)).toEqual({gap:true,checkedAt:+now,gapId:"gap"});
  expect(f.find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    promptVersion:ownerGapVersion,startedAt:{gte:since,lte:now},id:{not:"previous"}})}));
  f.find.mockResolvedValue(null);
  expect(await readOwnerGapsSince(now,"gap",f.db)).toEqual({gap:false,checkedAt:+now,gapId:"gap"});
  await expect(readOwnerGapsSince(new Date(+now+1),undefined,f.db)).rejects.toThrow("Owner gap watermark unavailable");
});
