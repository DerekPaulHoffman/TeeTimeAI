import { z } from "zod";
import { independentOutdoorChecks, type OutdoorProofProbe } from "./outdoor-monitoring-proof";
import { acuityCalendarRecoveryObservationSchema } from "./acuity-calendar-recovery";
import { verifiedRentalPair } from "./simulator-background-check";
import { addIsoDateDays } from "@/lib/courses/inventory-horizon";
import { restoredRevalidation, revalidationReceiptSchema, revalidationVersion, validRevalidationPair } from "./simulator-revalidation-observation";

const runtime = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.string().min(1).max(128);
const revision = z.number().int().nonnegative();
export const recoveryProofVersions = ["responder-outdoor-proof-v1", "simulator-calendar-recovery-v1", "simulator-public-recovery-v1",revalidationVersion];
export type StoredRecoveryProof = {
  id: string; promptVersion: string; runtimeVersion: string | null; outcome: string | null;
  startedAt: Date; completedAt: Date | null; audit: unknown;
};
export type { OutdoorProofProbe } from "./outdoor-monitoring-proof";
export type RecoveryReceipt = {
  courseId?: string; offeringId?: string; cycle?: number; revision?: number; source?:string; at: number;
  outdoorReadAt?: number;
  signedOpeningSearch?: string;
  calendarPair?: {first:number; second:number; date:string; readerVersion:string};
};
const outdoorAudit = z.object({courseId:identity,cycle:z.number().int().positive(),searchId:identity,
  observations:z.tuple([z.iso.datetime(),z.iso.datetime()])});
const rentalProof = z.object({offeringId:identity,revision,date:z.iso.date(),runtime,
  observedAt:z.iso.datetime(),starts:z.number().int().min(1).max(500),source:z.string().min(1).max(32768)});
const rentalAudit = z.object({scheduled:z.literal(true),offeringId:identity,revision,
  observations:z.tuple([rentalProof,rentalProof])});
const calendarAudit = z.object({offeringId:identity,revision,source:digest,date:z.iso.date(),version:runtime,
  previous:z.iso.datetime(),current:z.iso.datetime()});

/** Validate persisted writer formats, including the older timestamp-only outdoor
 * receipt. Those timestamps require their original, independent deployed probes. */
export function verifyRecoveryReceipt(run: StoredRecoveryProof, checked: number,
  probes: readonly OutdoorProofProbe[] = []): RecoveryReceipt | null {
  const completed = +(run.completedAt ?? NaN);
  if (!runtime.safeParse(run.runtimeVersion).success || !Number.isFinite(+run.startedAt) ||
      !Number.isFinite(completed) || completed > checked) return null;
  const ordered = (a:string,b:string,maxAge?:number) => Date.parse(a)>0 && Date.parse(a)<Date.parse(b) &&
    Date.parse(b)<=completed && (maxAge===undefined || completed-Date.parse(a)<=maxAge);
  if (run.promptVersion===revalidationVersion) {
    const parsed=revalidationReceiptSchema.safeParse(run.audit);
    if (!parsed.success || run.outcome!==restoredRevalidation) return null;
    const r=parsed.data,pair=validRevalidationPair(r,r.observations,new Date(completed));
    if (!r.restore || r.outcome!=="VERIFIED" || r.reason || r.reservationId!==run.id ||
        r.runtime!==run.runtimeVersion || Date.parse(r.checkedAt)!==completed || completed>=Date.parse(r.deadlineAt) ||
        Date.parse(r.restore.failedAt)>=+run.startedAt || r.restore.failedRun===run.id ||
        !pair || pair.some(p=>p.status!=="VERIFIED" || p.reason || p.starts<1 ||
          Date.parse(p.observedAt)<+run.startedAt-5000 || Date.parse(p.observedAt)<=Date.parse(r.restore!.failedAt) ||
          Date.parse(p.observedAt)>completed)) return null;
    return {offeringId:r.offeringId,revision:r.revision+1,at:completed};
  }
  if (run.promptVersion===recoveryProofVersions[0] && run.outcome==="outdoor_verified") {
    const parsed=outdoorAudit.safeParse(run.audit);
    if (!parsed.success) return null;
    const a=parsed.data;
    if (!ordered(...a.observations)) return null;
    const pair=a.observations.map(at=>probes.filter(p=>p.courseId===a.courseId && p.teeSearchId===a.searchId &&
      +p.observedAt===Date.parse(at) && p.runtimeVersion===run.runtimeVersion));
    if (pair.some(p=>p.length!==1) || !independentOutdoorChecks(pair[0][0],pair[1][0])) return null;
    // independentOutdoorChecks validated the provider timestamps. A delayed
    // probe insert must not move a pre-failure read past the outage.
    const first=pair[0][0].rawSummary as {providerObservedAt:string};
    const signed=pair.every(([p])=>p.outcome==="MATCH_FOUND" &&
      (p.rawSummary as {providerExecution:string}).providerExecution==="LOCAL_BROWSER_READER");
    return {courseId:a.courseId,cycle:a.cycle,at:completed,outdoorReadAt:Date.parse(first.providerObservedAt),
      ...(signed?{signedOpeningSearch:a.searchId}:{})};
  }
  if (run.promptVersion===recoveryProofVersions[1] && run.outcome==="public_calendar_verified") {
    const parsed=calendarAudit.safeParse(run.audit);
    if (!parsed.success || parsed.data.version!==run.runtimeVersion || !ordered(parsed.data.previous,parsed.data.current) ||
        Date.parse(parsed.data.current)-Date.parse(parsed.data.previous)>600000) return null;
    const a=parsed.data;
    return {offeringId:a.offeringId,revision:a.revision,source:a.source,at:completed,
      calendarPair:{first:Date.parse(a.previous),second:Date.parse(a.current),date:a.date,readerVersion:a.version}};
  }
  if (run.promptVersion!==recoveryProofVersions[2] || run.outcome!=="public_rental_verified") return null;
  // Rentals reserve the run before either read. Outdoor/calendar receipts are
  // created afterwards, with database-default startedAt potentially later than
  // the writer's explicit completedAt. That timestamp is not their check start.
  if (completed<+run.startedAt) return null;
  const parsed=rentalAudit.safeParse(run.audit);
  if (!parsed.success) return null;
  const a=parsed.data, [first,second]=a.observations;
  const raw=run.audit as Record<string,unknown>;
  // The numbered-bay writer deliberately checks adjacent dates to prove that
  // changing the calendar date changes its response. Other rentals repeat one
  // date. Keep this exception tied to that writer's exact strategy/hash shape.
  const datedPair=raw.strategy==="numbered-bays-v1"
    ? digest.safeParse(first.source).success && second.date===addIsoDateDays(first.date,1)
    : first.date===second.date;
  if (![first,second].every(p=>p.offeringId===a.offeringId && p.revision===a.revision &&
      p.runtime===run.runtimeVersion && Date.parse(p.observedAt)>=+run.startedAt-5000 && Date.parse(p.observedAt)<=checked) ||
      !datedPair || !verifiedRentalPair(first,{...second,date:first.date},completed)) return null;
  // Methuen's direct-provider transition retains a different, richer proof.
  // Never reduce it to the common fields and thereby accept a partial binding.
  if (raw.strategy==="named-calendars-db-time-v1" || "oldMethodId" in raw ||
      (raw.observations as Record<string,unknown>[]).some(p=>"kind" in p)) {
    const proofs=(raw.observations as unknown[]).map(proof=>acuityCalendarRecoveryObservationSchema.shape.proof.safeParse(proof));
    if (!proofs[0].success || !proofs[1].success) return null;
    const [x,y]=[proofs[0].data,proofs[1].data];
    const contact=z.iso.datetime().safeParse(raw.contactObservedAt);
    if (!contact.success || !digest.safeParse(raw.contactWitnessSha256).success || x.observationId===y.observationId ||
        [x,y].some(p=>Date.parse(p.observedAt)>completed) ||
        Date.parse(contact.data)>Date.parse(x.observedAt) || completed-Date.parse(contact.data)>300000 ||
        ["oldMethodId","recipeHash","oldSourceFingerprint","sourceFingerprint","contactWitnessSha256"].some(key=>
          raw[key]!==x[key as keyof typeof x] || raw[key]!==y[key as keyof typeof y]) ||
        JSON.stringify(x.calendarIds)!==JSON.stringify(y.calendarIds)) return null;
  }
  return {offeringId:a.offeringId,revision:a.revision+1,at:completed};
}

export function recoveryTimes(receipts: readonly RecoveryReceipt[], target:
  {courseId:string;cycle:number|undefined}|{offeringId:string;revision:number;source?:string}) {
  const history=receipts.filter(p=>"courseId" in target?p.courseId===target.courseId:p.offeringId===target.offeringId);
  const current=history.filter(p=>"courseId" in target?p.cycle===target.cycle:
    p.revision===target.revision && (target.source===undefined || p.source===target.source));
  return {proof:current.length?Math.min(...current.map(p=>p.at)):null,
    firstRepair:history.length?Math.min(...history.map(p=>p.at)):null};
}

// Use the operator's 30-day outdoor coverage window, measured from the
// earlier provider read. Keep firstRepair immutable when a later pair renews
// that evidence. A classification, a new source, or a pre-outage pair cannot
// stand in for the two checks.
export function currentOutdoorPair(receipts:readonly RecoveryReceipt[],course:{
  id:string; isPublic:boolean|null; bookingAccessMode:string; automationEligibility:string;providerFamilyKey?:string|null;
  monitoringMode:string; intelligenceVerifiedAt:Date|null;
  monitoringStatus:{lastFailureAt:Date|null}|null; supportIncident:{cycle:number}|null;
},checked:number,signedOpeningSearch?:string) {
  // These browser calendars can remain NEEDS_REVIEW for server-side checks.
  // Only the independently validated signed job pair for this search qualifies.
  const browser=course.monitoringMode==="LOCAL_READER_ONLY" &&
    ["PUBLIC_SHEET","TENFORE","GOLFNOW"].includes(course.providerFamilyKey??"");
  if(!course.isPublic || course.bookingAccessMode!=="PUBLIC_SIGNED_OUT" ||
      (browser && !signedOpeningSearch) ||
      (course.automationEligibility!=="ALLOWED" && !(browser && course.automationEligibility==="NEEDS_REVIEW")) ||
      course.monitoringMode==="CONTACT_ONLY" ||
      !course.monitoringStatus || !course.supportIncident) return false;
  const failed=+(course.monitoringStatus.lastFailureAt??0);
  const floor=Math.max(checked-30*86400000,+(course.intelligenceVerifiedAt??0));
  return receipts.some(p=>p.courseId===course.id && p.cycle===course.supportIncident?.cycle &&
    (!browser || p.signedOpeningSearch===signedOpeningSearch) &&
    p.at<=checked && p.outdoorReadAt!==undefined && p.outdoorReadAt>failed &&
    p.outdoorReadAt>=floor && p.outdoorReadAt<p.at);
}

/** Cursor paging keeps all campaign receipts without a silently truncated tail. */
export async function loadRecoveryProofPages(read:(cursor:string|undefined)=>Promise<StoredRecoveryProof[]>) {
  const rows:StoredRecoveryProof[]=[];
  let cursor:string|undefined;
  for (;;) {
    const page=await read(cursor);
    if (!page.length) return rows;
    const next=page[page.length-1].id;
    if (next===cursor) throw Error("Recovery proof cursor did not advance");
    rows.push(...page);
    cursor=next;
  }
}
