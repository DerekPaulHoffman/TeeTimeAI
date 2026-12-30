import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAutomationRuntimeVersion } from "@/lib/automation/runtime-version";
import manifest from "../../../tools/local-chrome-reader/manifest.json";

export const readerHeartbeatGapVersion="live-reader-heartbeat-gap-v1";
export const readerHeartbeatGapOutcome="live_reader_heartbeat_gap";
export const liveReaderVersion=manifest.version;
export const liveReaderBuildId="chrome-extension-"+liveReaderVersion;
export const readerHeartbeatMaxAge=5*60_000;
const transitionVersion="signed-reader-transition-v1";
const transitionOutcome="reader_build_transition";
const runtimeSha=/^[a-f0-9]{40}$/;
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const deviceDigest=(id:string)=>hash("signed-reader-device:"+id);
const transitionSchema=z.object({
  device:z.string().regex(/^[a-f0-9]{64}$/),from:z.string().max(100),to:z.string().max(100),
  before:z.number().int().positive(),after:z.number().int().positive(),accepted:z.number().int().positive(),
  eligible:z.boolean(),
}).strict();
const transitionId=(runtime:string,event:z.infer<typeof transitionSchema>)=>
  "reader-transition-"+hash(JSON.stringify([runtime,event.device,event.from,event.to,event.before,event.after,event.accepted,event.eligible]));
function forwardUpgrade(from:string) {
  const version=from.match(/^chrome-extension-((?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4}))$/)?.[1];
  return !!version && version.localeCompare(liveReaderVersion,"en",{numeric:true})<0;
}
type PreviousReader={readerVersion:string;buildId:string;lastSeenAt?:Date};

// Look up an idle update that arrived while an investigation still held its
// course. A recent heartbeat alone cannot prove a change of reader.
export async function signedUpdateAfter(tx:Prisma.TransactionClient,deviceId:string,completed:Date,
  before:Date,now:Date) {
  const device=deviceDigest(deviceId);
  const row=await tx.automationRun.findFirst({where:{promptVersion:transitionVersion,
    audit:{path:["device"],equals:device},startedAt:{gte:completed}},orderBy:[{startedAt:"desc"},{id:"desc"}]});
  const event=transitionSchema.safeParse(row?.audit).data;
  if(!row || !event?.eligible || row.status!=="COMPLETED" || row.outcome!==transitionOutcome ||
     !row.runtimeVersion || !runtimeSha.test(row.runtimeVersion) || row.auditSchemaVersion!==1 ||
     row.id!==transitionId(row.runtimeVersion,event) || +row.startedAt!==event.accepted ||
     !row.completedAt || +row.completedAt!==event.accepted || event.device!==device ||
     !forwardUpgrade(event.from) || event.to!==liveReaderBuildId || event.before<+completed ||
     event.before>=event.after || event.after>event.accepted+5000 || event.accepted<=event.before ||
     event.accepted>+before || event.accepted>+now || event.after-event.before>readerHeartbeatMaxAge ||
     event.accepted-event.before>readerHeartbeatMaxAge)return null;
  return {id:row.id,from:event.from,to:event.to,at:row.completedAt};
}
type ActivityWriter=Pick<Prisma.TransactionClient,"localReaderAgent">;
type GapDatabase=Pick<typeof prisma,"localReaderAgent"|"$transaction">;
async function databaseClock(tx:Pick<Prisma.TransactionClient,"$queryRaw">) {
  const [clock]=await tx.$queryRaw<Array<{currentTime:Date}>>`SELECT clock_timestamp() at time zone 'UTC' AS "currentTime"`;
  if (!(clock?.currentTime instanceof Date) || !Number.isFinite(+clock.currentTime)) throw Error("Reader heartbeat gap clock unavailable");
  return clock.currentTime;
}

export function isVerifiedLiveReader(reader:{readerVersion:string;buildId:string},runtime=getAutomationRuntimeVersion()) {
  return /^[a-f0-9]{40}$/.test(runtime) && reader.readerVersion===liveReaderVersion && reader.buildId===liveReaderBuildId;
}
const stale=(seen:Date,at:Date)=>Number.isFinite(+seen) && +seen>0 && +at-+seen>readerHeartbeatMaxAge;

/** Ordinary fresh polls retain their conditional acknowledgement without a new
 * transaction. A returning stale reader is compared with the entire live build,
 * so an unrelated idle device cannot manufacture an outage. Only the slow path
 * serializes, rechecks and commits acknowledgement plus gap evidence together.
 * Provider result acknowledgements never enter this manifest/build path. */
export async function acknowledgeReaderActivity<T>(input:{deviceId?:string;readerVersion:string;buildId:string;now:Date;previous:PreviousReader|null},
  write:(database:ActivityWriter)=>Promise<T>,options:{database?:GapDatabase;runtime?:string;acceptedAt?:()=>Date}={}) {
  const database=options.database??prisma,runtime=options.runtime??getAutomationRuntimeVersion();
  const live=isVerifiedLiveReader(input,runtime);
  const changed=input.previous?.readerVersion!==input.readerVersion || input.previous.buildId!==input.buildId;
  const expired=input.previous?.lastSeenAt && stale(input.previous.lastSeenAt,input.now);
  // After a deploy, an old build may still poll while the installer drains.
  // Never let it erase a gap or a rollback by replacing the device row.
  const watch=runtimeSha.test(runtime) && input.deviceId && (changed || expired);
  if (!Number.isFinite(+input.now) || !watch && (!live || !changed && input.previous?.lastSeenAt && !expired))
    return write(database);
  const latest=()=>({where:{readerVersion:liveReaderVersion,buildId:liveReaderBuildId},
    orderBy:[{lastSeenAt:"desc" as const},{deviceId:"asc" as const}],select:{lastSeenAt:true as const}});
  if(!watch) {
    const prior=await database.localReaderAgent.findFirst(latest());
    if (!prior || !stale(prior.lastSeenAt,input.now)) return write(database);
  }
  return database.$transaction(async tx=>{
    // Shared by rare stale polls and the progress watermark. The lock does
    // not cover incident requeueing, browser reads, or ordinary fresh polling.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(833510, 1)`;
    const previous=live && await tx.localReaderAgent.findFirst(latest());
    const device=watch && await tx.localReaderAgent.findUnique({where:{deviceId:input.deviceId},
      select:{readerVersion:true,buildId:true,lastSeenAt:true}});
    const change=device && (device.readerVersion!==input.readerVersion || device.buildId!==input.buildId);
    const result=await write(tx);
    const acceptedAt=options.acceptedAt?options.acceptedAt():await databaseClock(tx);
    if (!Number.isFinite(+acceptedAt)) throw Error("Reader heartbeat acceptance clock unavailable");
    const aggregateGap=previous && stale(previous.lastSeenAt,input.now);
    // A second reader may have kept the build alive during this device's
    // absence. Preserve the break only for reports bound to this device.
    if(device && input.deviceId && (change || !aggregateGap && stale(device.lastSeenAt,input.now))) {
      const eligible=!!change && live && device.buildId==="chrome-extension-"+device.readerVersion &&
        forwardUpgrade(device.buildId) && !await tx.localReaderJob.findFirst({where:{deviceId:input.deviceId,status:"LEASED",
          jobExpiresAt:{gt:acceptedAt},leaseExpiresAt:{gt:acceptedAt}},select:{id:true}});
      const event={device:deviceDigest(input.deviceId),from:device.buildId,to:input.buildId,
        before:+device.lastSeenAt,after:+input.now,accepted:+acceptedAt,eligible};
      await tx.automationRun.createMany({skipDuplicates:true,data:[{id:transitionId(runtime,event),promptVersion:transitionVersion,
        runtimeVersion:runtime,auditSchemaVersion:1,status:"COMPLETED",outcome:transitionOutcome,
        startedAt:acceptedAt,completedAt:acceptedAt,audit:event}]});
    }
    if (!previous || !aggregateGap) return result;
    const expiredAt=new Date(+previous.lastSeenAt+readerHeartbeatMaxAge);
    const id="reader-heartbeat-gap-"+createHash("sha256").update(JSON.stringify([
      liveReaderBuildId,previous.lastSeenAt.toISOString(),input.now.toISOString(),
    ])).digest("hex");
    await tx.automationRun.createMany({skipDuplicates:true,data:[{id,promptVersion:readerHeartbeatGapVersion,
      runtimeVersion:runtime,auditSchemaVersion:1,status:"COMPLETED",outcome:readerHeartbeatGapOutcome,
      startedAt:acceptedAt,completedAt:acceptedAt,audit:{readerVersion:liveReaderVersion,buildId:liveReaderBuildId,
        previousSeenAt:previous.lastSeenAt.toISOString(),expiredAt:expiredAt.toISOString(),
        resumedAt:input.now.toISOString(),acceptedAt:acceptedAt.toISOString(),gapMilliseconds:+input.now-+expiredAt}}]});
    return result;
  },{timeout:10000});
}

async function lockedGaps(tx:Prisma.TransactionClient,since:Date|undefined,lastGapId?:string,priorBuild?:string) {
    // Serialize with gap acceptance, not ordinary polling. An accepted gap
    // cannot commit just after this read with a pre-sample timestamp and vanish
    // from the following sample's strictly bounded interval.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(833510, 1)`;
    const until=await databaseClock(tx);
    if (since && (!Number.isFinite(+since) || since>until)) throw Error("Reader heartbeat gap watermark unavailable");
    // Include the watermark millisecond: a gap may be committed just after the
    // previous read in that same millisecond. Exclude the already observed gap
    // so this overlap never interrupts two samples for the same receipt.
    const current={AND:[{audit:{path:["buildId"],equals:liveReaderBuildId}},{audit:{path:["readerVersion"],equals:liveReaderVersion}}]};
    const gap=since && await tx.automationRun.findFirst({where:{promptVersion:readerHeartbeatGapVersion,status:"COMPLETED",
      outcome:readerHeartbeatGapOutcome,startedAt:{gte:since,lte:until},completedAt:{lte:until},
      ...(lastGapId?{id:{not:lastGapId}}:{}),
      ...(priorBuild && priorBuild!==liveReaderBuildId ? {OR:[current,{audit:{path:["buildId"],equals:priorBuild}}]} : current)},
      orderBy:[{startedAt:"desc"},{id:"desc"}],select:{id:true}});
    return {gap:!!gap,checkedAt:+until,gapId:gap?.id??lastGapId??null};
}

export async function readReaderHeartbeatGapsSince(since:Date|undefined,database:Pick<typeof prisma,"$transaction">=prisma,lastGapId?:string) {
  return database.$transaction(tx=>lockedGaps(tx,since,lastGapId),{timeout:10000,isolationLevel:"ReadCommitted"});
}

type ReaderAnchor={chrome:number;readerBuildId?:string;readerGapCheckedAt?:number;readerGapLastId?:string;
  readerDeviceDigest?:string;readerTransitionIds?:string[]};

/** Read the current device under the same lock as transition acceptance. A
 * signed heartbeat proves reader activity, never that a specific job succeeded.
 * No earlier sample lacking a device binding can receive cross-build credit. */
export async function readReaderProgress(anchor:ReaderAnchor|null,database:Pick<typeof prisma,"$transaction">=prisma) {
  return database.$transaction(async tx=>{
    const since=anchor?.readerGapCheckedAt ? new Date(anchor.readerGapCheckedAt) : undefined;
    const gaps=await lockedGaps(tx,since,anchor?.readerGapLastId,anchor?.readerBuildId);
    const agent=await tx.localReaderAgent.findFirst({where:{buildId:liveReaderBuildId,readerVersion:liveReaderVersion},
      orderBy:[{lastSeenAt:"desc"},{deviceId:"asc"}],select:{lastSeenAt:true,deviceId:true}});
    // A normal poll may commit after the locked gap scan. Timestamp the
    // observation separately without moving the cursor past unseen gaps.
    const observedAt=+await databaseClock(tx);
    const device=agent && deviceDigest(agent.deviceId);
    const chrome=+(agent?.lastSeenAt??0);
    const devices=[...new Set([device,anchor?.readerDeviceDigest].filter((d):d is string=>!!d))];
    const rows=since && devices.length ? await tx.automationRun.findMany({where:{
      promptVersion:transitionVersion,startedAt:{gte:since,lte:new Date(gaps.checkedAt)},
      OR:devices.map(d=>({audit:{path:["device"],equals:d}})),
      ...(anchor?.readerTransitionIds?.length?{id:{notIn:anchor.readerTransitionIds}}:{})},
      orderBy:[{startedAt:"asc"},{id:"asc"}],take:5,
      select:{id:true,status:true,outcome:true,startedAt:true,completedAt:true,runtimeVersion:true,audit:true}}) : [];
    const row=rows.length===1?rows[0]:null;
    const event=row && transitionSchema.safeParse(row.audit).data;
    const valid=anchor && since && row && event && event.eligible && !gaps.gap &&
      row.status==="COMPLETED" && row.outcome===transitionOutcome && row.runtimeVersion && runtimeSha.test(row.runtimeVersion) &&
      row.id===transitionId(row.runtimeVersion,event) && +row.startedAt===event.accepted && +(row.completedAt??0)===event.accepted &&
      event.accepted>=+since && event.accepted<=gaps.checkedAt && event.device===anchor.readerDeviceDigest && event.device===device &&
      event.from===anchor.readerBuildId && forwardUpgrade(event.from) && event.to===liveReaderBuildId &&
      anchor.chrome>0 && anchor.chrome<=event.before && event.before<event.after && event.after<=chrome &&
      event.after-event.before<=readerHeartbeatMaxAge && event.accepted-event.before<=readerHeartbeatMaxAge &&
      event.after<=event.accepted+5000;
    const deviceGap=event && event.from===event.to && event.after-event.before>readerHeartbeatMaxAge;
    const unverifiedTransition=!gaps.gap && !deviceGap && rows.length>0 && !valid;
    return {...gaps,chrome,observedAt,unverifiedTransition,gap:gaps.gap || !!deviceGap || unverifiedTransition,
      readerDeviceDigest:device??undefined,readerUpgradeId:valid?row.id:undefined,
      readerTransitionIds:rows.filter(r=>+r.startedAt===gaps.checkedAt).map(r=>r.id)};
  },{timeout:10000,isolationLevel:"ReadCommitted"});
}
