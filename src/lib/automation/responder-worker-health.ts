import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { readCourseSupportVerificationRuntimeHold } from "./course-support-runtime-hold";

// One ten-minute scheduled recovery opportunity, plus its normal jitter. These
// are observation deadlines only; this module never releases or renews an owner.
export const workerRecoveryGraceMs = 16 * 60_000;
const startupMs = 15 * 60_000;
const reservationMs = 10 * 60_000;
const leaseMs = 15 * 60_000;
const clockTolerance = 5_000;
const limit = 100;
const dispatchVersion = "course-support-course-dispatch-v1";
const activeBatches = ["CLAIMED", "IMPLEMENTING", "VERIFYING"] as const;
const id = z.string().min(1).max(128);
const instant = z.date().refine(value => Number.isFinite(+value));
const iso = z.string().datetime();
const inputSchema = z.object({outdoor:z.array(id).max(27),simulators:z.array(id).max(8),
  checked:z.number().int().positive(),previousChecked:z.number().int().nonnegative()})
  .refine(value => value.previousChecked <= value.checked && value.outdoor.length + value.simulators.length > 0 &&
    new Set([...value.outdoor,...value.simulators]).size === value.outdoor.length + value.simulators.length);
const batchSchema = z.object({id,status:z.enum(activeBatches),completedAt:z.null(),
  ownerThreadId:id.nullable(),baseSha:z.string(),releaseSha:z.string().nullable(),deployedAt:instant.nullable(),
  leaseExpiresAt:instant,heartbeatAt:instant,summary:z.unknown(),verificationRuntimeHold:z.unknown(),
  incidents:z.array(z.object({courseId:id,incidentId:id,cycle:z.number().int().positive()})).min(1).max(32)});
// This is a health projection, not an assignment authorization parser. Retain
// only the clocks and identities needed to observe an outstanding owner.
const dispatchSchema = z.object({schemaVersion:z.literal(1),assignmentRef:id,
  state:z.enum(["RESERVED","STARTING","BOUND","CONSUMED"]),reservedAt:iso,expiresAt:iso,
  launchStartedAt:iso.optional(),boundAt:iso.optional(),childThreadId:id.nullable(),
  target:z.object({courseId:id,mode:z.literal("SIMULATOR").optional(),offeringId:id.optional()}),
  simulatorClaim:z.object({token:id,claimedAt:iso,leaseExpiresAt:iso}).optional()});
type Batch = z.infer<typeof batchSchema>;
type Database = Pick<Prisma.TransactionClient,"courseSupportBatch"|"automationRun"|"courseOffering"|"courseMonitoringEvent">;
const unavailable = () => new Error("Responder worker health unavailable");
const uniqueRows = (rows:readonly {id:string}[]) => rows.length <= limit && new Set(rows.map(row=>row.id)).size === rows.length;
const targetKey = (courseId:string,offeringId?:string) => offeringId ? "simulator:"+offeringId : "course:"+courseId;

function runtimeHeld(batch:Batch, checked:number) {
  const hold=readCourseSupportVerificationRuntimeHold(batch.verificationRuntimeHold);
  const paths=batch.summary && typeof batch.summary==="object" && !Array.isArray(batch.summary)
    ? (batch.summary as Record<string,unknown>).plannedPaths : null;
  return !!hold && batch.status==="VERIFYING" && hold.ownerThreadId===batch.ownerThreadId &&
    hold.releaseSha===batch.releaseSha && hold.runtimeVersion===batch.releaseSha &&
    /^[a-f0-9]{40}$/.test(batch.baseSha) && batch.releaseSha!==batch.baseSha &&
    Array.isArray(paths) && paths.length>0 && paths.length<=32 && paths.every(path=>typeof path==="string" && path.length>0 && path.length<=300) &&
    !!batch.deployedAt && +batch.deployedAt<=Date.parse(hold.observedAt) &&
    Date.parse(hold.observedAt)<=Date.parse(hold.heldAt) && Date.parse(hold.heldAt)<=checked+clockTolerance &&
    batch.incidents.some(entry=>entry.incidentId===hold.incidentId && entry.cycle===hold.cycle);
}

export type WorkerHealth = {
  overdue:number; intervention:boolean; ownerReviewCourses?:string[];
  // Only for this scheduled observation. Never persist as enrollment authority.
  independentOutdoorDelayAt?:number;
};

/** Global outstanding owners can block this cohort's shared slots. Historical
 * terminal owners are irrelevant. Operator intervention is scoped to the cohort.
 * Missing, corrupt or truncated evidence throws; callers must report UNKNOWN. */
export async function assessWorkerHealth(database:Database, input:{outdoor:string[];simulators:string[];
  checked:number;previousChecked:number}):Promise<WorkerHealth> {
  try {
    const scope=inputSchema.parse(input);
    const [batches,runs,offerings]=await Promise.all([
      database.courseSupportBatch.findMany({where:{status:{in:[...activeBatches]},completedAt:null},
        orderBy:[{leaseExpiresAt:"asc"},{id:"asc"}],take:limit+1,
        select:{id:true,status:true,completedAt:true,ownerThreadId:true,baseSha:true,releaseSha:true,deployedAt:true,
          leaseExpiresAt:true,heartbeatAt:true,summary:true,verificationRuntimeHold:true,
          incidents:{select:{courseId:true,incidentId:true,cycle:true,result:true,
            incident:{select:{activeBatchId:true,cycle:true}},course:{select:{name:true}}},take:33}}}),
      database.automationRun.findMany({where:{promptVersion:dispatchVersion,status:"RUNNING",completedAt:null},
        orderBy:[{startedAt:"asc"},{id:"asc"}],take:limit+1,
        select:{id:true,status:true,completedAt:true,audit:true}}),
      scope.simulators.length ? database.courseOffering.findMany({where:{id:{in:scope.simulators},kind:"SIMULATOR"},
        select:{id:true,courseId:true},take:9}) : [],
    ]);
    if(!uniqueRows(batches) || !uniqueRows(runs) || offerings.length!==scope.simulators.length ||
        new Set(offerings.map(row=>row.id)).size!==offerings.length ||
        offerings.some(row=>!scope.simulators.includes(row.id) || !id.safeParse(row.courseId).success)) throw unavailable();
    const overdue=new Set<string>();
    const simulatorParents=new Set(offerings.map(row=>row.courseId));
    let independentOutdoorOnly=simulatorParents.size>0;
    const ownerReviewCourses=new Set<string>();
    const late=(deadline:number)=>scope.checked>deadline+workerRecoveryGraceMs;
    for(const value of batches) {
      // Never interpret obsolete audit documents belonging to terminal owners.
      if(!activeBatches.includes(value.status as typeof activeBatches[number]) || value.completedAt!==null) continue;
      const batch=batchSchema.parse(value);
      if(+batch.heartbeatAt>scope.checked+clockTolerance || +batch.leaseExpiresAt>scope.checked+leaseMs+clockTolerance) throw unavailable();
      if(runtimeHeld(batch,scope.checked)) continue;
      if(+batch.leaseExpiresAt>scope.checked) continue;
      // Only recoverable owners get a recovery window. A proven second
      // expiry already needs attention at the next scheduled observation.
      const pending=batch.status==="IMPLEMENTING" && batch.releaseSha===null && batch.summary &&
          batch.verificationRuntimeHold===null ? value.incidents.filter(entry=>entry.result==="PENDING" &&
            entry.incident?.activeBatchId===value.id && entry.incident.cycle===entry.cycle) : [];
      const exhausted=pending.length>0 && (await import("./course-support-course-dispatch"))
        .countExpiredRecoveredImplementations([value],new Date(scope.checked))===1;
      const pastGrace=late(+batch.leaseExpiresAt);
      if(!exhausted && !pastGrace) continue;
      for(const entry of pastGrace?batch.incidents:pending) {
        overdue.add(targetKey(entry.courseId));
        if(simulatorParents.has(entry.courseId)) independentOutdoorOnly=false;
      }
      // Use the planner's exact replay veto. The public-facing report carries
      // course names only, never thread ids, paths or private batch summaries.
      if(exhausted && ownerReviewCourses.size<3) {
        for(const entry of pending) {
          const name=entry.course?.name?.replace(/\s+/gu," ").trim();
          if(name) ownerReviewCourses.add(name.slice(0,120));
          if(ownerReviewCourses.size===3) break;
        }
      }
    }
    for(const run of runs) {
      if(run.status!=="RUNNING" || run.completedAt!==null) continue;
      const raw=run.audit && typeof run.audit==="object" && !Array.isArray(run.audit) ? run.audit as Record<string,unknown> : null;
      if(raw && ["EXPIRED","CANCELLED"].includes(String(raw.state))) continue;
      if(JSON.stringify(run.audit)?.length>262144) throw unavailable();
      const a=dispatchSchema.parse(run.audit),reserved=Date.parse(a.reservedAt),expires=Date.parse(a.expiresAt);
      if(reserved>scope.checked+clockTolerance || expires<reserved || expires-reserved>reservationMs+clockTolerance) throw unavailable();
      let deadline:number;
      if(a.state==="CONSUMED") {
        // Outdoor consumption completes the dispatch row atomically with its
        // batch. Only a simulator retains a running consumed assignment.
        if(a.target.mode!=="SIMULATOR" || !a.target.offeringId || !a.simulatorClaim || !a.childThreadId) throw unavailable();
        const claimed=Date.parse(a.simulatorClaim.claimedAt);
        deadline=Date.parse(a.simulatorClaim.leaseExpiresAt);
        if(claimed<reserved || claimed>scope.checked+clockTolerance || deadline<claimed || deadline>scope.checked+leaseMs+clockTolerance) throw unavailable();
      } else if(a.state==="RESERVED") {
        if(a.childThreadId!==null) throw unavailable();
        deadline=expires;
      } else {
        const started=Date.parse(a.launchStartedAt??"");
        const bound=Date.parse(a.boundAt??"");
        if(!Number.isFinite(started) || started<reserved || started>scope.checked+clockTolerance ||
            a.state==="STARTING" && a.childThreadId!==null ||
            a.state==="BOUND" && (!a.childThreadId || !Number.isFinite(bound) || bound<started || bound>scope.checked+clockTolerance)) throw unavailable();
        deadline=(a.state==="BOUND"?bound:started)+startupMs;
      }
      if(late(deadline)) {
        independentOutdoorOnly=false;
        overdue.add(targetKey(a.target.courseId,a.target.mode==="SIMULATOR"?a.target.offeringId:undefined));
      }
    }
    const courseIds=[...new Set([...scope.outdoor,...offerings.map(row=>row.courseId)])];
    const operator=await database.courseMonitoringEvent.findFirst({where:{courseId:{in:courseIds},
      occurredAt:{gt:new Date(scope.previousChecked),lte:new Date(scope.checked)},
      OR:[{operatorActorId:{not:null}},{source:{in:["OPERATOR_DASHBOARD","OPERATOR_CLI"]}}]},
      orderBy:[{occurredAt:"desc"},{id:"desc"}],
      select:{courseId:true,occurredAt:true,source:true,operatorActorId:true}});
    if(operator && (!courseIds.includes(operator.courseId) || !instant.safeParse(operator.occurredAt).success ||
        +operator.occurredAt<=scope.previousChecked || +operator.occurredAt>scope.checked ||
        !operator.operatorActorId && !["OPERATOR_DASHBOARD","OPERATOR_CLI"].includes(operator.source))) throw unavailable();
    return {overdue:overdue.size,intervention:!!operator,
      ...(overdue.size && independentOutdoorOnly && !operator ? {independentOutdoorDelayAt:scope.checked}:{}),
      ...(ownerReviewCourses.size?{ownerReviewCourses:[...ownerReviewCourses]}:{})};
  } catch { throw unavailable(); }
}
