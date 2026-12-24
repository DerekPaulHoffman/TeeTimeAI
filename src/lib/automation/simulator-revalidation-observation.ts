import type {CourseOffering} from "@prisma/client";
import {z} from "zod";
import {getSimulatorOfferingSourceFingerprint} from "@/lib/simulators/source-fingerprint";
import {addIsoDateDays} from "@/lib/courses/inventory-horizon";

export const revalidationVersion="simulator-scheduled-revalidation-v1";
export const restoredRevalidation="simulator_revalidation_restored";
export const revalidationIntervalMs=60*60_000;
export const revalidationMaxAgeMs=100*60_000;
export const revalidationLeaseMs=5*60_000;
export const revalidationReadStopMs=270000;
export function canStartSimulatorRevalidation(elapsedMs:number) {return Number.isFinite(elapsedMs) && elapsedMs>=0 && elapsedMs<=45000;}
export const revalidationOutcomes={VERIFIED:"simulator_revalidation_verified",UNCONFIRMED:"simulator_revalidation_unconfirmed",
  REGRESSION:"simulator_revalidation_regression"} as const;
export const revalidationFinalOutcomes=[...Object.values(revalidationOutcomes),restoredRevalidation];
const id=z.string().min(1).max(128),hash=z.string().regex(/^[a-f0-9]{64}$/),runtime=z.string().regex(/^[a-f0-9]{40}$/);
export const revalidationReason=z.enum(["PROVIDER_CONFIG_CHANGED","PUBLIC_ACCESS_CHANGED","PROVIDER_UNCONFIRMED",
  "CAPACITY_BUSY","LOCAL_RECIPE_REQUIRED","UNSUPPORTED_SOURCE","RESERVATION_EXPIRED","SOURCE_SUPERSEDED"]);
const binding={offeringId:id,revision:z.number().int().nonnegative(),sourceFingerprint:hash,courseUpdatedAt:z.iso.datetime(),
  recipeId:id.nullable(),recipeHash:hash.nullable(),runtime};
export const revalidationReservationSchema=z.object({...binding,kind:z.literal("SIMULATOR_REVALIDATION_V1"),scheduled:z.literal(true),
  restore:z.object({incidentId:id,incidentAt:z.iso.datetime(),failedAt:z.iso.datetime(),failedRun:id}).strict().optional(),
  reservationId:id,date:z.iso.date(),deadlineAt:z.iso.datetime(),nextCheckAt:z.iso.datetime(),
  transport:z.enum(["DIRECT_PUBLIC","LOCAL_RECIPE"]),adjacentDays:z.boolean(),failureCount:z.number().int().min(0).max(6),
}).strict();
export type RevalidationReservation=z.infer<typeof revalidationReservationSchema>;
export const revalidationObservationSchema=z.object({...binding,kind:z.literal("SIMULATOR_REVALIDATION_OBSERVATION_V1"),
  reservationId:id,observationId:z.uuid(),date:z.iso.date(),observedAt:z.iso.datetime(),
  status:z.enum(["VERIFIED","REJECTED","UNCONFIRMED"]),starts:z.number().int().min(0).max(500),reason:revalidationReason.optional(),
}).strict();
export type RevalidationObservation=z.infer<typeof revalidationObservationSchema>;
// Only a complete, structurally verified pair can describe scheduling
// contention. A failed read, an empty receipt or any rejection takes priority.
export function capacityOnlyRevalidation(pair:readonly RevalidationObservation[]|null) {
  return !!pair && pair.length===2 && pair.some(p=>p.status==="UNCONFIRMED" && p.reason==="CAPACITY_BUSY") &&
    pair.every(p=>p.status==="VERIFIED" && !p.reason ||
      p.status==="UNCONFIRMED" && p.reason==="CAPACITY_BUSY" && p.starts===0);
}
export const revalidationReceiptSchema=revalidationReservationSchema.extend({checkedAt:z.iso.datetime(),
  outcome:z.enum(["VERIFIED","UNCONFIRMED","REGRESSION"]),reason:revalidationReason.optional(),
  observations:z.array(revalidationObservationSchema).max(2),
}).strict();
export function validRevalidationPair(reservation:RevalidationReservation,observations:unknown,now:Date) {
  const parsed=z.array(revalidationObservationSchema).length(2).safeParse(observations);
  if (!parsed.success) return null;
  const [a,b]=parsed.data;
  const keys=Object.keys(binding) as (keyof typeof binding)[];
  if (a.observationId===b.observationId || keys.some(k=>a[k]!==reservation[k] || b[k]!==reservation[k]) ||
      [a,b].some(p=>p.reservationId!==reservation.reservationId || Date.parse(p.observedAt)>+now+5000 ||
        +now-Date.parse(p.observedAt)>300000) || Date.parse(a.observedAt)>=Date.parse(b.observedAt) ||
      a.date!==reservation.date || b.date!==(reservation.adjacentDays?addIsoDateDays(reservation.date,1):reservation.date)) return null;
  return [a,b] as const;
}
export function revalidationBackoff(failures:number) {return Math.min(revalidationIntervalMs,15*60_000*2**Math.max(0,failures-1));}
export type RevalidationCurrentOffering=CourseOffering & {course:{timeZone:string;updatedAt:Date};publicCalendar:unknown|null;
  simulatorSupportIncident:{status:string}|null};

/** Read-only reporting. A normal successful search can advance monitoringRevision
 * without changing the verified source, so freshness binds source/method instead. */
export function currentSimulatorRevalidation(run:{status:string;outcome:string|null;runtimeVersion:string|null;
  completedAt:Date|null;audit:unknown}|null,current:RevalidationCurrentOffering,now:Date) {
  const parsed=revalidationReceiptSchema.safeParse(run?.audit);
  if (!run || !parsed.success || run.status!=="COMPLETED" ||
      run.outcome!==(parsed.data.restore?restoredRevalidation:revalidationOutcomes.VERIFIED) ||
      !run.completedAt || run.completedAt>now || !current.active || current.kind!=="SIMULATOR" ||
      current.publicAccessStatus!=="PUBLIC" || current.monitoringMode!=="AUTOMATIC" || current.automationEligibility!=="ALLOWED" ||
      current.monitoringState!=="HEALTHY" || current.publicCalendar || current.simulatorSupportIncident?.status!=="RESOLVED") return null;
  const receipt=parsed.data,checked=new Date(receipt.checkedAt),pair=validRevalidationPair(receipt,receipt.observations,checked);
  if (!pair || receipt.outcome!=="VERIFIED" || pair.some(p=>p.status!=="VERIFIED" || p.reason) ||
      receipt.restore && pair.some(p=>!p.starts || Date.parse(p.observedAt)<=Date.parse(receipt.restore!.failedAt)) ||
      receipt.runtime!==run.runtimeVersion || +checked!==+run.completedAt || receipt.offeringId!==current.id ||
      +checked>=Date.parse(receipt.deadlineAt) || receipt.recipeId!==null && !receipt.recipeHash ||
      receipt.sourceFingerprint!==getSimulatorOfferingSourceFingerprint(current) || receipt.recipeId!==current.activeAccessRecipeId ||
      receipt.courseUpdatedAt!==current.course.updatedAt.toISOString() || !current.verifiedAt || current.verifiedAt>now) return null;
  const verifiedAt=new Date(Math.min(...pair.map(p=>Date.parse(p.observedAt))));
  const expiresAt=new Date(+verifiedAt+revalidationMaxAgeMs);
  if (verifiedAt>now || expiresAt<=now || current.lastFailureAt && current.lastFailureAt>=verifiedAt) return null;
  return {verifiedAt,expiresAt};
}

type ScheduledRead=NonNullable<Parameters<typeof currentSimulatorRevalidation>[0]> & {id:string};
/** Receipts must be supplied newest first without gaps. A missed lease has
 * no bearing on a prior check and can never move its expiration forward. */
export function recentSimulatorChecks(runs:readonly ScheduledRead[],current:RevalidationCurrentOffering,now:Date) {
  let baseline: z.infer<typeof revalidationReceiptSchema>|undefined;
  let previous=+now+1;
  for(const run of runs) {
    const parsed=revalidationReceiptSchema.safeParse(run.audit);
    if (!parsed.success || run.status!=="COMPLETED" || !run.completedAt || +run.completedAt>=previous) break;
    const r=parsed.data,checked=run.completedAt;
    if (run.id!==r.reservationId || r.offeringId!==current.id || run.runtimeVersion!==r.runtime ||
        Date.parse(r.checkedAt)!==+checked || +checked>=Date.parse(r.deadlineAt) ||
        baseline && (r.sourceFingerprint!==baseline.sourceFingerprint || r.courseUpdatedAt!==baseline.courseUpdatedAt ||
          r.recipeId!==baseline.recipeId || r.recipeHash!==baseline.recipeHash || r.transport!==baseline.transport ||
          r.adjacentDays!==baseline.adjacentDays || r.revision+(r.restore?1:0)!==baseline.revision)) break;
    previous=+checked;
    const proof=currentSimulatorRevalidation(run,current,now);
    if(proof) return {proof,delayed:!!baseline,verifiedRun:run.id};
    if (r.restore || r.outcome!=="UNCONFIRMED" || run.outcome!==revalidationOutcomes.UNCONFIRMED ||
        r.revision!==current.monitoringRevision || r.transport!=="DIRECT_PUBLIC" ||
        !capacityOnlyRevalidation(validRevalidationPair(r,r.observations,checked))) break;
    baseline=r;
  }
  return {proof:null,delayed:!!baseline,verifiedRun:null};
}
