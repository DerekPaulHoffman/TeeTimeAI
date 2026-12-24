import {createHash} from "node:crypto";
import {Prisma} from "@prisma/client";
import {prisma} from "@/lib/prisma";
import {getAutomationRuntimeVersion} from "./runtime-version";
import {workerRecoveryGraceMs} from "./responder-worker-health";

export const ownerGapVersion="responder-owner-overdue-gap-v1";
export const ownerGapOutcome="responder_owner_overdue_gap";
type Tx=Pick<Prisma.TransactionClient,"$queryRaw"|"automationRun">;
const validTime=(at:Date)=>at instanceof Date && Number.isFinite(+at);
const late=(deadline:Date,now:Date)=>validTime(deadline) && validTime(now) && +now>+deadline+workerRecoveryGraceMs;
const expired=(deadline:Date,now:Date)=>validTime(deadline) && validTime(now) && +now>=+deadline;
async function clock(tx:Tx) {
  const [row]=await tx.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() at time zone 'utc' AS now`;
  if(!validTime(row?.now)) throw Error("Owner gap clock unavailable");
  return row.now;
}
async function lock(tx:Tx) {
  // Writers already own their ordinary source locks. This lock guards only
  // append-only evidence; its reader never acquires an owner/source lock.
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(833511, 1)`;
}
async function append(tx:Tx,kind:"BATCH"|"DISPATCH",id:string,deadline:Date,at:Date,binding:string) {
  const digest=createHash("sha256").update(binding).digest("hex");
  const receiptId="owner-overdue-gap-"+createHash("sha256").update(JSON.stringify([kind,id,deadline.toISOString()])).digest("hex");
  await tx.automationRun.createMany({skipDuplicates:true,data:[{id:receiptId,promptVersion:ownerGapVersion,
    runtimeVersion:getAutomationRuntimeVersion(),auditSchemaVersion:1,status:"COMPLETED",outcome:ownerGapOutcome,
    startedAt:at,completedAt:at,audit:{ownerKind:kind,ownerId:id,bindingDigest:digest,
      deadlineAt:deadline.toISOString(),overdueAt:new Date(+deadline+workerRecoveryGraceMs).toISOString(),
      observedAt:at.toISOString(),gapMilliseconds:+at-+deadline-workerRecoveryGraceMs}}]});
}

/** Rare stale recovery path only. The row is rechecked after the evidence
 * lock, so a renewed/replaced owner or a runtime hold cannot create a gap. */
type BatchSnapshot={id:string;revision:number;leaseExpiresAt:Date;heartbeatAt:Date;verificationRuntimeHold:unknown};
export async function recordBatchOwnerGapInTransaction(tx:Tx,input:BatchSnapshot,now:Date) {
  if(!expired(input.leaseExpiresAt,now) || input.verificationRuntimeHold!==null) return;
  await lock(tx);const at=await clock(tx);
  if(!late(input.leaseExpiresAt,at)) return;
  const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "CourseSupportBatch" WHERE id=${input.id}
      AND revision=${input.revision} AND "leaseExpiresAt"=${input.leaseExpiresAt} AND "heartbeatAt"=${input.heartbeatAt}
      AND status IN ('CLAIMED','IMPLEMENTING','VERIFYING') AND "completedAt" IS NULL
      AND ("verificationRuntimeHold" IS NULL OR "verificationRuntimeHold"='null'::jsonb)`;
  if(rows.length!==1 || rows[0].id!==input.id) return;
  await append(tx,"BATCH",input.id,input.leaseExpiresAt,at,JSON.stringify([input.revision,input.heartbeatAt.toISOString()]));
}
export async function recordBatchOwnerGap(input:BatchSnapshot,now:Date,database:Pick<typeof prisma,"$transaction">=prisma) {
  if(!expired(input.leaseExpiresAt,now) || input.verificationRuntimeHold!==null) return;
  return database.$transaction(tx=>recordBatchOwnerGapInTransaction(tx,input,now),{timeout:10000});
}

/** Called before an existing transaction closes its exact expired dispatch.
 * Startup clocks and consumed claim clocks remain independent. */
export async function recordDispatchOwnerGap(tx:Tx,id:string,audit:unknown,deadline:Date,now:Date) {
  if(!expired(deadline,now)) return;
  const binding=JSON.stringify(audit);
  if(!binding || binding.length>262144) throw Error("Owner gap binding unavailable");
  await lock(tx);const at=await clock(tx);
  if(!late(deadline,at)) return;
  const rows=await tx.$queryRaw<{id:string}[]>(Prisma.sql`SELECT id FROM "AutomationRun" WHERE id=${id}
    AND "promptVersion"='course-support-course-dispatch-v1' AND status='RUNNING' AND "completedAt" IS NULL
    AND audit=${binding}::jsonb`);
  if(rows.length!==1 || rows[0].id!==id) return;
  await append(tx,"DISPATCH",id,deadline,at,binding);
}

/** The same rare-path lock and database watermark prevent a healed gap from
 * committing behind an already advanced report cursor. One indexed read. */
export async function readOwnerGapsSince(since:Date|undefined,lastGapId?:string,database:Pick<typeof prisma,"$transaction">=prisma) {
  return database.$transaction(async tx=>{
    await lock(tx);const until=await clock(tx);
    if(since && (!validTime(since) || since>until)) throw Error("Owner gap watermark unavailable");
    const lower=since??new Date(+until-workerRecoveryGraceMs);
    const row=await tx.automationRun.findFirst({where:{promptVersion:ownerGapVersion,status:"COMPLETED",outcome:ownerGapOutcome,
      startedAt:{gte:lower,lte:until},completedAt:{lte:until},...(lastGapId?{id:{not:lastGapId}}:{})},
      orderBy:[{startedAt:"desc"},{id:"desc"}],select:{id:true}});
    return {gap:!!row,checkedAt:+until,gapId:row?.id??lastGapId??null};
  },{timeout:10000,isolationLevel:"ReadCommitted"});
}
