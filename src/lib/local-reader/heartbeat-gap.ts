import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getAutomationRuntimeVersion } from "@/lib/automation/runtime-version";
import manifest from "../../../tools/local-chrome-reader/manifest.json";

export const readerHeartbeatGapVersion="live-reader-heartbeat-gap-v1";
export const readerHeartbeatGapOutcome="live_reader_heartbeat_gap";
export const liveReaderVersion=manifest.version;
export const liveReaderBuildId="chrome-extension-"+liveReaderVersion;
export const readerHeartbeatMaxAge=5*60_000;
type PreviousReader={readerVersion:string;buildId:string;lastSeenAt?:Date};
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
export async function acknowledgeReaderActivity<T>(input:{readerVersion:string;buildId:string;now:Date;previous:PreviousReader|null},
  write:(database:ActivityWriter)=>Promise<T>,options:{database?:GapDatabase;runtime?:string;acceptedAt?:()=>Date}={}) {
  const database=options.database??prisma,runtime=options.runtime??getAutomationRuntimeVersion();
  if (!isVerifiedLiveReader(input,runtime) || !Number.isFinite(+input.now) ||
      input.previous?.readerVersion===input.readerVersion && input.previous.buildId===input.buildId &&
      input.previous.lastSeenAt && !stale(input.previous.lastSeenAt,input.now)) return write(database);
  const latest=()=>({where:{readerVersion:liveReaderVersion,buildId:liveReaderBuildId},
    orderBy:[{lastSeenAt:"desc" as const},{deviceId:"asc" as const}],select:{lastSeenAt:true as const}});
  const prior=await database.localReaderAgent.findFirst(latest());
  if (!prior || !stale(prior.lastSeenAt,input.now)) return write(database);
  return database.$transaction(async tx=>{
    // Shared by rare stale polls and the progress watermark. The lock does
    // not cover incident requeueing, browser reads, or ordinary fresh polling.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(833510, 1)`;
    const previous=await tx.localReaderAgent.findFirst(latest());
    const acceptedAt=options.acceptedAt?options.acceptedAt():await databaseClock(tx);
    if (!Number.isFinite(+acceptedAt)) throw Error("Reader heartbeat acceptance clock unavailable");
    const result=await write(tx);
    if (!previous || !stale(previous.lastSeenAt,input.now)) return result;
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

/** One indexed latest-since query for the current build. The watermark uses the
 * writer's database clock, independent of the local reporter's wall clock. */
export async function readReaderHeartbeatGapsSince(since:Date|undefined,database:Pick<typeof prisma,"$transaction">=prisma,lastGapId?:string) {
  return database.$transaction(async tx=>{
    // Serialize with gap acceptance, not ordinary polling. An accepted gap
    // cannot commit just after this read with a pre-sample timestamp and vanish
    // from the following sample's strictly bounded interval.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(833510, 1)`;
    const until=await databaseClock(tx);
    if (since && (!Number.isFinite(+since) || since>until)) throw Error("Reader heartbeat gap watermark unavailable");
    // Include the watermark millisecond: a gap may be committed just after the
    // previous read in that same millisecond. Exclude the already observed gap
    // so this overlap never interrupts two samples for the same receipt.
    const gap=since && await tx.automationRun.findFirst({where:{promptVersion:readerHeartbeatGapVersion,status:"COMPLETED",
      outcome:readerHeartbeatGapOutcome,startedAt:{gte:since,lte:until},completedAt:{lte:until},
      ...(lastGapId?{id:{not:lastGapId}}:{}),
      AND:[{audit:{path:["buildId"],equals:liveReaderBuildId}},{audit:{path:["readerVersion"],equals:liveReaderVersion}}]},
      orderBy:[{startedAt:"desc"},{id:"desc"}],select:{id:true}});
    return {gap:!!gap,checkedAt:+until,gapId:gap?.id??lastGapId??null};
  },{timeout:10000,isolationLevel:"ReadCommitted"});
}
