import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {Prisma} from "@prisma/client";
import {z} from "zod";
import {prisma} from "@/lib/prisma";
import {getSimulatorOfferingSourceFingerprint as fingerprint} from "@/lib/simulators/source-fingerprint";
import {browserFamily} from "@/lib/simulators/browser-calendar";
import {fetchSimulatorAvailability,SimulatorAvailabilityError} from "@/lib/simulators/providers";
import {readAcuityPublicConfiguration} from "@/lib/simulators/providers/acuity";
import {discoverUScheduleDefaultSimulatorBooking} from "@/lib/simulators/providers/uschedule";
import {read as readJson} from "@/lib/simulators/providers/public-bay-calendars";
import {getActiveAccessRecipeInTransaction} from "@/lib/course-discovery/service";
import {getCourseLocalDate,addIsoDateDays} from "@/lib/courses/inventory-horizon";
import {tryScheduledSimulatorResource} from "./provider-request-lease";
import {hasSimulatorSupportOwnership,reconcileSimulatorSupportIncidentFailure} from "./simulator-support-incidents";
import {verificationTime} from "./rental-verification-writes";
import {verificationWindow} from "./simulator-background-check";
import {rentalVenueMatches,hostedEvidence,hostedSource} from "./hosted-simulator-rental";
import {isFiveIronSource,fiveIronEvidence} from "./five-iron-recovery";
import {readOfficialOutdoorPage} from "./search-monitoring-discovery";
import {executeAccessRecipe} from "@/lib/course-discovery/executor";
import {accessExecutionResultSchema} from "@/lib/course-discovery/recipe";
import {readNativeOfficialIdentityPage} from "@/lib/course-discovery/native-official-page-reader";
import {parseMindbodyAppointmentSource} from "@/lib/course-discovery/mindbody-appointment-grid";
import {canStartSimulatorRevalidation,revalidationVersion,revalidationIntervalMs,revalidationMaxAgeMs,revalidationLeaseMs,revalidationReservationSchema,restoredRevalidation,
  revalidationObservationSchema,revalidationReceiptSchema,revalidationOutcomes,revalidationBackoff,validRevalidationPair,capacityOnlyRevalidation,
  type RevalidationReservation,type RevalidationObservation} from "./simulator-revalidation-observation";
export * from "./simulator-revalidation-observation";

const reserved="revalidation_reserved";
const include={course:true,publicCalendar:true,simulatorSupportIncident:true} as const;
export function simulatorRevalidationScope(ids:readonly string[],now:Date):Prisma.CourseOfferingWhereInput {
  if (!ids.length || ids.length>8 || new Set(ids).size!==ids.length) throw Error("SIMULATOR_REVALIDATION_ROSTER");
  return {id:{in:[...ids]},active:true,kind:"SIMULATOR",monitoringMode:"AUTOMATIC",publicAccessStatus:"PUBLIC",
    verifiedAt:{lte:now},automationEligibility:"ALLOWED",monitoringState:"HEALTHY",supportedDurationsMinutes:{has:60},
    observationToken:null,observationExpiresAt:null,publicCalendar:null,providerFamilyKey:{not:browserFamily},
    simulatorSupportIncident:{status:"RESOLVED",resolvedAt:{not:null}},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},discoveryJobs:{none:{activeTargetKey:{not:null}}}};
}
// Null provider families can carry a verified immutable native method.
const familyScope=(ids:readonly string[],now:Date):Prisma.CourseOfferingWhereInput=>({
  ...simulatorRevalidationScope(ids,now),providerFamilyKey:undefined,monitoringState:undefined,simulatorSupportIncident:undefined,
  AND:[
    {OR:[{providerFamilyKey:{not:browserFamily}},{providerFamilyKey:null,activeAccessRecipeId:{not:null}}]},
    {OR:[{monitoringState:"HEALTHY",simulatorSupportIncident:{status:"RESOLVED",resolvedAt:{not:null}}},
      {monitoringState:"DEGRADED_RETRYING",lastFailureAt:{not:null},simulatorSupportIncident:{
        status:"AUTO_INVESTIGATING",reason:"FETCH_FAILED",resolvedAt:null,retryAt:{lte:now}}}]},
  ],
});
async function target(tx:Prisma.TransactionClient,id:string,now:Date) {
  const offering=await tx.courseOffering.findFirst({where:familyScope([id],now),include});
  if (!offering?.bookingUrl || !offering.evidenceUrl || !offering.course.website || !offering.course.address ||
      !offering.simulatorSupportIncident || await hasSimulatorSupportOwnership(tx,id)) return null;
  const active=offering.activeAccessRecipeId?await getActiveAccessRecipeInTransaction(tx,{courseId:offering.courseId,offeringId:id}):null;
  if (offering.activeAccessRecipeId && (!active || active.recipe.engine!=="EXISTING_ADAPTER" ||
      !["PLAYBYPOINT","USCHEDULE","MINDBODY"].includes(active.recipe.adapter.family))) return null;
  if (active?.recipe.engine==="EXISTING_ADAPTER" && active.recipe.adapter.family==="MINDBODY") {
    const source=parseMindbodyAppointmentSource(offering.bookingUrl);
    if (!source || active.recipe.adapter.protocol!=="CLASSIC_APPOINTMENT_GRID" ||
        active.recipe.adapter.studioId!==source.studioId || active.recipe.adapter.durationMinutes!==60) return null;
  }
  let restore:RevalidationReservation["restore"];
  if(offering.monitoringState==="DEGRADED_RETRYING"){
    // Only our own two conclusive failures can authorize this repair. An
    // unrelated failure, changing source or ordinary support handoff cannot.
    const failed=offering.lastFailureAt,incident=offering.simulatorSupportIncident;
    if(!failed || incident.evidenceUrl!==offering.evidenceUrl || incident.retryAt?.getTime()!==+failed) return null;
    const previous=await tx.automationRun.findFirst({where:{...latest(id),status:"COMPLETED",
      completedAt:failed,outcome:revalidationOutcomes.REGRESSION},select:{audit:true,id:true,runtimeVersion:true}});
    const receipt=revalidationReceiptSchema.safeParse(previous?.audit);
    if(!previous || !receipt.success) return null;
    const r=receipt.data,pair=validRevalidationPair(r,r.observations,failed);
    if(r.restore || r.outcome!=="REGRESSION" || r.checkedAt!==failed.toISOString() || r.reservationId!==previous.id ||
        r.runtime!==previous.runtimeVersion || r.revision+1!==offering.monitoringRevision || r.offeringId!==id ||
        r.sourceFingerprint!==fingerprint(offering) || r.courseUpdatedAt!==offering.course.updatedAt.toISOString() ||
        r.recipeId!==(active?.record.id??null) || r.recipeHash!==(active?.record.hash??null) ||
        !pair || !pair.every(o=>o.status==="REJECTED" && o.reason===r.reason) ||
        !["PUBLIC_ACCESS_CHANGED","PROVIDER_CONFIG_CHANGED"].includes(r.reason??"")) return null;
    restore={incidentId:incident.id,incidentAt:incident.updatedAt.toISOString(),failedAt:r.checkedAt,failedRun:previous.id};
  }
  return {offering,active,...(restore?{restore}:{})};
}
export type SimulatorRevalidationTarget=NonNullable<Awaited<ReturnType<typeof target>>>;
const latest=(id:string)=>({promptVersion:revalidationVersion,audit:{path:["offeringId"],equals:id}});
const runFields={id:true,status:true,audit:true,startedAt:true,completedAt:true,runtimeVersion:true,outcome:true} as const;
type GridRun=Prisma.AutomationRunGetPayload<{select:typeof runFields}>;
const same=(o:SimulatorRevalidationTarget,r:RevalidationReservation)=>o.offering.id===r.offeringId &&
  isDeepStrictEqual(o.restore,r.restore) &&
  o.offering.monitoringRevision===r.revision && fingerprint(o.offering)===r.sourceFingerprint &&
  o.offering.course.updatedAt.toISOString()===r.courseUpdatedAt && (o.active?.record.id??null)===r.recipeId &&
  (o.active?.record.hash??null)===r.recipeHash;

type RecentCheck={id:string;attempted:Date;due?:string|null;outcome?:string|null;completedAt?:Date|null;
  runId?:string;runtimeVersion?:string|null;retry?:unknown};
const rotationMs=10*60_000;

function providerIncomplete(pair:readonly RevalidationObservation[]) {
  return pair.some(p=>p.status==="UNCONFIRMED") && pair.every(p=>
    p.status==="VERIFIED" && !p.reason ||
    p.status==="UNCONFIRMED" && p.reason==="PROVIDER_UNCONFIRMED" && p.starts===0);
}

// Give the first eligible provider retry one turn ahead of recently due
// hourly refreshes. A missed claim, stale owner, rejection or partial
// receipt cannot confer priority. The actual cooldown never moves.
function firstProviderRetry(row:RecentCheck,now:Date) {
  if(row.outcome!==revalidationOutcomes.UNCONFIRMED || !row.completedAt || row.completedAt>now)return false;
  const r=revalidationReceiptSchema.safeParse(row.retry).data;
  if(!r || r.restore || r.offeringId!==row.id || r.reservationId!==row.runId || r.runtime!==row.runtimeVersion ||
     r.outcome!=="UNCONFIRMED" || r.reason!=="PROVIDER_UNCONFIRMED" || r.failureCount!==1 ||
     r.checkedAt!==row.completedAt.toISOString() || Date.parse(r.deadlineAt)<=+row.completedAt ||
     r.nextCheckAt!==row.due || Date.parse(r.nextCheckAt)!==+row.completedAt+revalidationBackoff(1) ||
     Date.parse(r.nextCheckAt)>+now)return false;
  const pair=validRevalidationPair(r,r.observations,row.completedAt);
  const completed=+row.completedAt;
  return !!pair && providerIncomplete(pair) && pair.every(p=>
    Date.parse(p.observedAt)>=+row.attempted && Date.parse(p.observedAt)<=completed);
}

// These are ordering hints only. Recheck the latest receipt under the lock.
export function orderSimulatorRevalidations<T extends {id:string;course:{stateCode:string|null}}>(
  candidates:readonly T[],recent:readonly RecentCheck[],now=new Date()) {
  const last=new Map(recent.map(r=>{
    const due=z.iso.datetime().safeParse(r.due);
    const at=due.success?Math.max(+r.attempted,Date.parse(due.data)):+r.attempted;
    return [r.id,{attempted:+r.attempted,due:at,retry:firstProviderRetry(r,now),
      routine:r.outcome===revalidationOutcomes.VERIFIED && !!r.completedAt &&
        at===+r.completedAt+revalidationIntervalMs && at>+now-rotationMs}];
  }));
  const ordered=[...candidates].sort((a,b)=>(last.get(a.id)?.due??0)-(last.get(b.id)?.due??0) ||
    (last.get(a.id)?.attempted??0)-(last.get(b.id)?.attempted??0) ||
    Number(b.course.stateCode==="CT")-Number(a.course.stateCode==="CT"));
  // Move through a contiguous group only. Never displace untried venues,
  // other repairs, a refresh waiting a full tick, or Connecticut for another state.
  for(let i=1;i<ordered.length;i++) {
    const candidate=ordered[i];
    if(!last.get(candidate.id)?.retry)continue;
    let j=i;
    while(j>0 && last.get(ordered[j-1].id)?.routine &&
        (candidate.course.stateCode==="CT" || ordered[j-1].course.stateCode!=="CT"))j--;
    if(j<i)ordered.splice(j,0,...ordered.splice(i,1));
  }
  return ordered;
}
// Detached health checks have no customer date. A holiday can publish no
// verifiable grid at all. Try one adjacent day at the next normal opportunity,
// keeping both independent reads on that same date. Never label the first
// date empty. Stay on the proven alternate until the local window advances.
function scheduledGridDate(current:SimulatorRevalidationTarget,base:string,now:Date,
  run:{id:string;status:string;completedAt:Date|null;runtimeVersion:string|null;outcome:string|null}|null,
  receipt?:z.infer<typeof revalidationReceiptSchema>) {
  const recipe=current.active?.recipe;
  if (current.restore || recipe?.engine!=="EXISTING_ADAPTER" || recipe.adapter.family!=="MINDBODY" ||
      !receipt || receipt.transport!=="LOCAL_RECIPE" || receipt.adjacentDays || !same(current,receipt) ||
      run?.status!=="COMPLETED" || !run.completedAt || run.id!==receipt.reservationId ||
      run.runtimeVersion!==receipt.runtime || run.outcome!==revalidationOutcomes[receipt.outcome] ||
      +run.completedAt!==Date.parse(receipt.checkedAt) || +run.completedAt>=Date.parse(receipt.deadlineAt) ||
      run.completedAt>now || +now-+run.completedAt>revalidationMaxAgeMs) return base;
  const pair=validRevalidationPair(receipt,receipt.observations,run.completedAt);
  if (!pair) return base;
  const alternate=addIsoDateDays(base,1);
  if (receipt.date===base && receipt.outcome==="UNCONFIRMED" && receipt.reason==="PROVIDER_UNCONFIRMED" &&
      pair.every(p=>p.status==="UNCONFIRMED" && p.reason==="PROVIDER_UNCONFIRMED" && p.starts===0)) return alternate;
  if (receipt.date===alternate && receipt.outcome==="VERIFIED" && !receipt.reason &&
      pair.every(p=>p.status==="VERIFIED" && !p.reason)) return alternate;
  // One readable grid is enough to choose a retry date, never to prove
  // coverage. Don't return to the failed day after one interrupted read.
  if (receipt.date===alternate && receipt.outcome==="UNCONFIRMED" && receipt.reason==="PROVIDER_UNCONFIRMED" &&
      receipt.failureCount===1 && providerIncomplete(pair) && pair.some(p=>p.status==="VERIFIED")) return alternate;
  return base;
}
// A deployment or a stopped worker may leave the next release to settle the
// lease. Time already spent waiting after expiry counts toward the cooldown.
function expiredRevalidation(reservation:RevalidationReservation,now:Date) {
  const failureCount=Math.min(6,reservation.failureCount+1);
  const due=Date.parse(reservation.deadlineAt)+revalidationBackoff(failureCount);
  return revalidationReceiptSchema.parse({...reservation,checkedAt:now.toISOString(),
    nextCheckAt:new Date(Math.max(+now,due)).toISOString(),failureCount,
    outcome:"UNCONFIRMED",reason:"RESERVATION_EXPIRED",observations:[]});
}

// A lease lost during a rollout says nothing about the provider's day.
// Look back exactly one row under the offering lock. Only the date can
// survive the interruption. Neither observations nor credit carry over.
async function nextGridDate(tx:Prisma.TransactionClient,current:SimulatorRevalidationTarget,base:string,now:Date,
    prior:GridRun|null,receipt?:z.infer<typeof revalidationReceiptSchema>) {
  if(receipt?.reason!=="RESERVATION_EXPIRED")return scheduledGridDate(current,base,now,prior,receipt);
  const recipe=current.active?.recipe;
  const deadline=Date.parse(receipt.deadlineAt);
  if(current.restore || recipe?.engine!=="EXISTING_ADAPTER" || recipe.adapter.family!=="MINDBODY" ||
      receipt.transport!=="LOCAL_RECIPE" || receipt.adjacentDays || receipt.date!==addIsoDateDays(base,1) ||
      !same(current,receipt) || receipt.outcome!=="UNCONFIRMED" || receipt.failureCount!==1 || receipt.observations.length ||
      !prior?.completedAt || prior.status!=="COMPLETED" || prior.outcome!==revalidationOutcomes.UNCONFIRMED ||
      prior.id!==receipt.reservationId || prior.runtimeVersion!==receipt.runtime ||
      deadline!==+prior.startedAt+revalidationLeaseMs || deadline>+prior.completedAt || prior.completedAt>now ||
      Date.parse(receipt.checkedAt)!==+prior.completedAt ||
      Date.parse(receipt.nextCheckAt)!==Math.max(+prior.completedAt,deadline+revalidationBackoff(1)))return base;
  const earlier=await tx.automationRun.findFirst({where:{...latest(receipt.offeringId),id:{not:prior.id}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],select:runFields});
  const proof=revalidationReceiptSchema.safeParse(earlier?.audit).data;
  if(!earlier?.completedAt || !proof || earlier.id===prior.id || proof.outcome!=="VERIFIED" ||
      proof.failureCount!==0 || proof.date!==receipt.date || earlier.startedAt>=earlier.completedAt ||
      Date.parse(proof.deadlineAt)!==+earlier.startedAt+revalidationLeaseMs ||
      Date.parse(proof.nextCheckAt)!==+earlier.completedAt+revalidationIntervalMs ||
      Date.parse(proof.nextCheckAt)>+prior.startedAt ||
      proof.observations.some(p=>Date.parse(p.observedAt)<+earlier.startedAt ||
        Date.parse(p.observedAt)>Date.parse(proof.checkedAt)))return base;
  return scheduledGridDate(current,base,now,earlier,proof);
}

export async function reserveSimulatorRevalidation(ids:readonly string[],runtime:string,mayStart=()=>true,
  upcoming?:(delayMs:number)=>void,localRelease?:(runtime:string)=>boolean) {
  if (!/^[a-f0-9]{40}$/.test(runtime)) throw Error("SIMULATOR_REVALIDATION_RUNTIME");
  const candidates=await prisma.courseOffering.findMany({where:familyScope(ids,new Date()),orderBy:[{updatedAt:"asc"},{id:"asc"}],
    select:{id:true,course:{select:{stateCode:true}}},take:8});
  if(!mayStart()) return null;
  const recent=candidates.length<2?[]:await prisma.$queryRaw<(RecentCheck & {observed:Date})[]>`
    SELECT DISTINCT ON (audit->>'offeringId') audit->>'offeringId' AS id, "startedAt" AS attempted,
      "AutomationRun".id AS "runId", "runtimeVersion", "completedAt", (now() at time zone 'utc') AS observed,
      CASE WHEN status='COMPLETED' THEN outcome END AS outcome,
      CASE WHEN status='COMPLETED' AND outcome=${revalidationOutcomes.UNCONFIRMED} THEN audit END AS retry,
      CASE WHEN status='COMPLETED' THEN audit->>'nextCheckAt' END AS due FROM "AutomationRun"
    WHERE "promptVersion"=${revalidationVersion} AND "startedAt" >= (now() at time zone 'utc')-interval '1 day'
      AND audit->>'offeringId'=ANY(${candidates.map(c=>c.id)}::text[])
    ORDER BY audit->>'offeringId', "startedAt" DESC, "AutomationRun".id DESC`;
  for(const candidate of orderSimulatorRevalidations(candidates,recent,recent[0]?.observed)) {
    if (!mayStart()) return null;
    const claimed=await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "CourseOffering" WHERE id=${candidate.id} FOR UPDATE`;
      const now=await verificationTime(tx),current=await target(tx,candidate.id,now);
      if (!current) return null;
      let prior=await tx.automationRun.findFirst({where:latest(candidate.id),orderBy:[{startedAt:"desc"},{id:"desc"}],
        select:runFields});
      let receipt:z.infer<typeof revalidationReceiptSchema>|undefined;
      if (prior?.status==="RUNNING") {
        const old=revalidationReservationSchema.safeParse(prior.audit);
        if (!old.success || old.data.reservationId!==prior.id || old.data.offeringId!==candidate.id ||
            prior.runtimeVersion!==old.data.runtime || prior.outcome!==reserved || prior.completedAt!==null ||
            Date.parse(old.data.deadlineAt)!==+prior.startedAt+revalidationLeaseMs ||
            Date.parse(old.data.deadlineAt)>+now) return null;
        receipt=expiredRevalidation(old.data,now);
        await tx.automationRun.update({where:{id:prior.id,status:"RUNNING",outcome:reserved,runtimeVersion:old.data.runtime},
          data:{status:"COMPLETED",completedAt:now,outcome:revalidationOutcomes.UNCONFIRMED,audit:receipt}});
        prior={...prior,status:"COMPLETED",completedAt:now,outcome:revalidationOutcomes.UNCONFIRMED,audit:receipt};
        // Only a fully elapsed cooldown can continue under this same row lock.
        // The replacement always gets a fresh binding, date and observation pair.
      } else if (prior) {
        const parsed=revalidationReceiptSchema.safeParse(prior.audit);
        if(!parsed.success) return null;
        receipt=parsed.data;
      }
      if (receipt && Date.parse(receipt.nextCheckAt)>+now) {
        return upcoming && same(current,receipt) && receipt.reservationId===prior?.id &&
          receipt.runtime===prior.runtimeVersion ? {delayMs:Date.parse(receipt.nextCheckAt)-(+now)} : null;
      }
      if (!prior && current.offering.monitoringVerifiedAt && +now-+current.offering.monitoringVerifiedAt<revalidationIntervalMs) return null;
      if (!mayStart()) return null;
      const {offering:o,active}=current,window=verificationWindow(o.bookingUrl!,o.course.timeZone,now);
      const id="simulator-revalidation-"+randomUUID();
      const audit=revalidationReservationSchema.parse({kind:"SIMULATOR_REVALIDATION_V1",scheduled:true,offeringId:o.id,
        ...(current.restore?{restore:current.restore}:{}),
        reservationId:id,runtime,revision:o.monitoringRevision,sourceFingerprint:fingerprint(o),courseUpdatedAt:o.course.updatedAt.toISOString(),
        recipeId:active?.record.id??null,recipeHash:active?.record.hash??null,
        date:await nextGridDate(tx,current,window.date,now,prior,receipt),
        deadlineAt:new Date(+now+revalidationLeaseMs).toISOString(),nextCheckAt:new Date(+now+revalidationIntervalMs).toISOString(),
        transport:active?"LOCAL_RECIPE":"DIRECT_PUBLIC",adjacentDays:active?.recipe.engine==="EXISTING_ADAPTER" && active.recipe.adapter.family==="PLAYBYPOINT",
        failureCount:receipt?.failureCount??0});
      // A push can advance origin/main during candidate selection or the
      // insert. Reject inside this transaction so no unstarted claim survives.
      // Only bounded local checks belong here. Never fetch under the lock.
      const guard=()=>{
        if((localRelease && !localRelease(runtime)) || !mayStart()) throw Error("Revalidation claim changed");
      };
      guard();
      await tx.automationRun.create({data:{id,promptVersion:revalidationVersion,runtimeVersion:runtime,auditSchemaVersion:1,
        status:"RUNNING",outcome:reserved,startedAt:now,heartbeatAt:now,audit}});
      guard();
      return {reservation:audit,...current};
    },{timeout:10000,isolationLevel:"Serializable"});
    if (claimed?.delayMs!==undefined) upcoming?.(claimed.delayMs);
    else if (claimed) return claimed;
  }
  return null;
}

// A ten-minute tick may land just before a cooldown ends. Only wait after
// checking every other candidate, with no transaction, browser or lease held.
// Treat the timer as a hint. The second scan rechecks the database clock,
// source, customer demand and ownership, and may issue only a fresh claim.
export async function reserveScheduledSimulatorRevalidation(ids:readonly string[],runtime:string,release:()=>Promise<string>,
  localRelease:(runtime:string)=>boolean,elapsed=()=>process.uptime()*1000,
  wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))) {
  const mayStart=()=>canStartSimulatorRevalidation(elapsed());
  let earliest=Infinity;
  const current=await reserveSimulatorRevalidation(ids,runtime,mayStart,delay=>{
    earliest=Math.min(earliest,elapsed()+delay);
  },localRelease);
  if(current || !canStartSimulatorRevalidation(earliest) || !mayStart()) return current;
  const delay=Math.ceil(earliest-elapsed());
  if(delay>0) await wait(delay);
  if(!mayStart() || await release()!==runtime || !mayStart()) return null;
  return reserveSimulatorRevalidation(ids,runtime,mayStart,undefined,localRelease);
}

/** Exact current reservation only. No body-supplied URL, catalog or identity. */
export async function currentSimulatorRevalidationTarget(tx:Prisma.TransactionClient,input:{id:string;reservationId:string;revision:number;runtime:string}) {
  const now=await verificationTime(tx),run=await tx.automationRun.findFirst({where:{id:input.reservationId,promptVersion:revalidationVersion,
    runtimeVersion:input.runtime,status:"RUNNING",outcome:reserved},select:{audit:true}});
  const parsed=revalidationReservationSchema.safeParse(run?.audit);
  if (!parsed.success || parsed.data.offeringId!==input.id || parsed.data.revision!==input.revision ||
      parsed.data.runtime!==input.runtime || parsed.data.reservationId!==input.reservationId || Date.parse(parsed.data.deadlineAt)<=+now) return null;
  const current=await target(tx,input.id,now);
  return current && same(current,parsed.data)?{...current,reservation:parsed.data}:null;
}
export function unconfirmedRevalidation(reservation:RevalidationReservation,date:string,reason:RevalidationObservation["reason"],now=new Date()):RevalidationObservation {
  return revalidationObservationSchema.parse({...Object.fromEntries(["offeringId","revision","sourceFingerprint","courseUpdatedAt","recipeId","recipeHash","runtime","reservationId"]
    .map(k=>[k,reservation[k as keyof RevalidationReservation]])),kind:"SIMULATOR_REVALIDATION_OBSERVATION_V1",observationId:randomUUID(),
    date,observedAt:now.toISOString(),status:"UNCONFIRMED",starts:0,reason});
}
function rejected(r:RevalidationReservation,date:string,reason:"PROVIDER_CONFIG_CHANGED"|"PUBLIC_ACCESS_CHANGED",now=new Date()):RevalidationObservation {
  return {...unconfirmedRevalidation(r,date,reason,now),status:"REJECTED"};
}
const locationSchema=z.object({id:z.uuid(),name:z.string(),urlSlug:z.string(),address:z.string(),timezone:z.string(),bookingEnabled:z.boolean(),experiences:z.array(z.string())});
const address=(s:string)=>s.trim().replace(/, USA$/," ").replace(/\s+/g," ").trim();
class RevalidationIdentityChanged extends Error {}
function matchesAcuityRevalidationName(o:SimulatorRevalidationTarget["offering"],providerName:string,ownerKey:string) {
  if (providerName===o.course.name) return true;
  // The original official-contact certification deliberately binds the short
  // X-Golf provider name to a Places name ending in "Indoor Golf & Bar".
  // Preserve that exact relationship only on its matching official location
  // and tenant routes; this is not a fuzzy name or arbitrary alias allowance.
  const match=/^X-Golf ([A-Za-z]{3,40}) Indoor Golf & Bar$/u.exec(o.course.name);
  if (!match || providerName!=="X-Golf "+match[1]) return false;
  const location=match[1].toLowerCase();
  return o.course.website==="https://playxgolf.com/locations/"+location+"/" &&
    o.bookingUrl==="https://xgolf"+location+".as.me/schedule/"+ownerKey && o.evidenceUrl===o.bookingUrl;
}
async function verifyDirectIdentity(current:SimulatorRevalidationTarget,fetchImpl:typeof fetch) {
  const o=current.offering,booking=o.bookingUrl!;
  if (o.providerFamilyKey==="ACUITY") {
    const meta=z.object({ownerKey:z.string().regex(/^[a-zA-Z0-9]{4,40}$/u),
      rentalProductIds:z.array(z.string().regex(/^[1-9]\d{0,11}$/u)).min(1).max(20)
        .refine(ids=>new Set(ids).size===ids.length)}).strict().parse(o.providerMetadata);
    const cfg=await readAcuityPublicConfiguration({bookingUrl:booking,fetchImpl});
    if (!cfg) throw Error("UNCONFIRMED");
    if (cfg.configuration.ownerKey!==meta.ownerKey || cfg.configuration.timeZone!==o.course.timeZone ||
        !meta.rentalProductIds.every(id=>cfg.configuration.rentals.filter(r=>r.id===id && r.durationMinutes===60).length===1))
      throw new RevalidationIdentityChanged();
    // An unexplained marketing/display-name difference is uncertain evidence,
    // not proof that the certified public tenant or service stopped working.
    if (!matchesAcuityRevalidationName(o,cfg.venueName,meta.ownerKey)) throw Error("UNCONFIRMED");
  } else if(o.providerFamilyKey==="USCHEDULE_SIM_BOOKING") {
    const fresh=await discoverUScheduleDefaultSimulatorBooking(booking,o.course.name,fetchImpl);
    if (!isDeepStrictEqual(fresh,o.providerMetadata)) throw new RevalidationIdentityChanged();
  } else if(o.providerFamilyKey==="USCHEDULE") {
    const meta=hostedEvidence.safeParse({...o.providerMetadata as object,bookingUrl:booking,officialUrl:o.evidenceUrl});
    if (!meta.success || !hostedSource({bookingUrl:o.course.website,course:o.course})) throw Error("UNSUPPORTED_SOURCE");
    const page=await readOfficialOutdoorPage(meta.data.officialUrl,meta.data.officialUrl);
    if (page.finalUrl!==meta.data.officialUrl || !rentalVenueMatches(page.html))
      throw new RevalidationIdentityChanged();
  } else if(o.providerFamilyKey==="FIVE_IRON") {
    const meta=fiveIronEvidence.parse(o.providerMetadata),official=o.course.website!;
    if (!isFiveIronSource(official) || booking!=="https://app.5iron.golf/book/simulators" || o.evidenceUrl!==official || o.course.name!=="Five Iron Golf") throw Error("UNSUPPORTED_SOURCE");
    const rows=await readJson(fetchImpl,"https://api.5iron.golf/api/v2/location?brandSlug=fiveirongolf",z.array(locationSchema).max(500));
    const slug=new URL(official).pathname.split("/")[2],matches=rows.filter(r=>r.id===meta.locationId || r.urlSlug===slug || address(r.address)===address(o.course.address!));
    if (matches.length!==1 || matches[0].id!==meta.locationId || matches[0].name!==meta.name || matches[0].urlSlug!==slug ||
        matches[0].name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")!==slug ||
        address(matches[0].address)!==address(o.course.address!) || matches[0].timezone!==o.course.timeZone ||
        !matches[0].bookingEnabled || !matches[0].experiences.includes("Golf"))
      throw new RevalidationIdentityChanged();
  } else throw Error("UNSUPPORTED_SOURCE");
}
function waitForRevalidationCapacity(ms:number,signal:AbortSignal):Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve=>{
    const finish=(ready:boolean)=>{clearTimeout(timer);signal.removeEventListener("abort",aborted);resolve(ready);};
    const aborted=()=>finish(false),timer=setTimeout(()=>finish(true),ms);
    signal.addEventListener("abort",aborted,{once:true});
    if (signal.aborted) aborted();
  });
}
export async function verifySimulatorRevalidationProvider(current:SimulatorRevalidationTarget & {reservation:RevalidationReservation},deps:{fetchImpl?:typeof fetch;now?:()=>Date;signal?:AbortSignal}={}) {
  const r=current.reservation,now=deps.now??(()=>new Date());
  if (!same(current,r) || r.transport!=="DIRECT_PUBLIC") return unconfirmedRevalidation(r,r.date,"LOCAL_RECIPE_REQUIRED",now());
  const started=now(),budget=AbortSignal.timeout(90000),deadline=deps.signal?AbortSignal.any([budget,deps.signal]):budget;let requests=0;
  // A USchedule rental grid refreshes its date and service filters and
  // then loads up to 16 pages (one refresh and one read per page).
  const maxRequests=current.offering.providerFamilyKey==="USCHEDULE"?40:12;
  const fetchImpl:typeof fetch=(url,init)=>{
    if (++requests>maxRequests || deadline.aborted || +now()-+started>90000) throw Error("REVALIDATION_READ_BUDGET");
    return (deps.fetchImpl??fetch)(url,{...init,signal:init?.signal?AbortSignal.any([init.signal,deadline]):deadline});
  };
  const read=async()=>{
    if (deadline.aborted || +now()-+started>=90000 || Date.parse(r.deadlineAt)<=+now())
      return unconfirmedRevalidation(r,r.date,"PROVIDER_UNCONFIRMED",now());
    let identityVerified=false;
    try {
      await verifyDirectIdentity(current,fetchImpl);
      identityVerified=true;
      const o=current.offering,result=await fetchSimulatorAvailability({offering:{...o,bookingUrl:o.bookingUrl!},
        date:r.date,timeZone:o.course.timeZone,durationMinutes:60,partySize:1},fetchImpl),end=now();
      if (!result.complete || result.observedAt<started || result.observedAt>end || result.slots.length>500 ||
          result.slots.some(s=>s.offeringId!==o.id || s.bookingUrl!==o.bookingUrl || !s.resourceId || !s.productId ||
            o.providerFamilyKey==="USCHEDULE" && (s.resourceId!=="ANY" || s.productId!==(o.providerMetadata as {serviceId:string}).serviceId) ||
            +s.endsAt-+s.startsAt!==3600000 || s.startsAt<=end || getCourseLocalDate(s.startsAt,o.course.timeZone)!==r.date)) throw Error("UNCONFIRMED");
      const proof=unconfirmedRevalidation(r,r.date,"PROVIDER_UNCONFIRMED",result.observedAt);
      return revalidationObservationSchema.parse({...proof,status:"VERIFIED",starts:result.slots.length,reason:undefined});
    } catch(error) {
      if(error instanceof RevalidationIdentityChanged) return rejected(r,r.date,"PROVIDER_CONFIG_CHANGED",now());
      // Acuity's public catalog is independently verified above. A subsequent
      // session/schema/availability error does not prove that its unchanged
      // certified service was withdrawn; retain it as unconfirmed instead.
      if(identityVerified && current.offering.providerFamilyKey!=="ACUITY" && error instanceof SimulatorAvailabilityError &&
          ["INVALID_SOURCE","SCHEMA_CHANGED","PUBLIC_SESSION_REQUIRED"].includes(error.code))
        return rejected(r,r.date,error.code==="PUBLIC_SESSION_REQUIRED"?"PUBLIC_ACCESS_CHANGED":"PROVIDER_CONFIG_CHANGED",now());
      return unconfirmedRevalidation(r,r.date,error instanceof Error && error.message==="UNSUPPORTED_SOURCE"?"UNSUPPORTED_SOURCE":"PROVIDER_UNCONFIRMED",now());
    }
  };
  // The same priority rules apply to direct calendars and saved browser
  // methods. Re-evaluate pending work on each claim, including the second
  // independent check. A wait holds neither the provider nor a global slot.
  for(let attempt=0;attempt<=5;attempt++) {
    if (deadline.aborted || +now()-+started>=90000 || Date.parse(r.deadlineAt)<=+now())
      return unconfirmedRevalidation(r,r.date,"PROVIDER_UNCONFIRMED",now());
    const leased=await tryScheduledSimulatorResource(new URL(current.offering.bookingUrl!).hostname,read);
    // An acquired lease is the only provider action; never retry its result.
    if (leased.acquired) return leased.value;
    if (!deps.signal || attempt===5) break;
    const wait=1000+Math.floor(Math.random()*800);
    if (+now()-+started+wait>=90000 || +now()+wait>=Date.parse(r.deadlineAt) ||
        !await waitForRevalidationCapacity(wait,deadline))
      return unconfirmedRevalidation(r,r.date,"PROVIDER_UNCONFIRMED",now());
  }
  return unconfirmedRevalidation(r,r.date,"CAPACITY_BUSY",now());
}

type GridIssue={category:"DEADLINE"|"INCOMPLETE"|"INVALID_RESULT"|"EXCEPTION"|"CLIENT_UNVERIFIED";totalMs:number;budgetMs:number;
  stage?:string;pendingReads?:number;elapsedMs?:number};
export async function observeSimulatorRevalidationRecipe(current:SimulatorRevalidationTarget & {reservation:RevalidationReservation},second=false,
  deps:{execute?:typeof executeAccessRecipe;now?:()=>Date;deadlineAt?:Date;firstRead?:RevalidationObservation;
    onIncompleteGrid?:(detail:GridIssue)=>void}={}) {
  const r=current.reservation,o=current.offering,now=deps.now??(()=>new Date());
  const date=second && r.adjacentDays?addIsoDateDays(r.date,1):r.date;
  if (!same(current,r) || !current.active || r.transport!=="LOCAL_RECIPE") return unconfirmedRevalidation(r,date,"UNSUPPORTED_SOURCE",now());
  const started=now(), window=verificationWindow(o.bookingUrl!,o.course.timeZone,started);
  const adapter=current.active.recipe.engine==="EXISTING_ADAPTER"?current.active.recipe.adapter:null;
  const leaseEnd=Date.parse(r.deadlineAt), reservedAt=leaseEnd-revalidationLeaseMs;
  const limit=Math.min(leaseEnd,deps.deadlineAt?+deps.deadlineAt:Infinity);
  const normalEnd=+started+(r.adjacentDays?85_000:window.budget);
  // Allow the second independent appointment grid to use up to 40 unused
  // seconds from the first. Both must still fit the original two read
  // budgets, the process watchdog and the same reservation.
  const first=deps.firstRead;
  const share=second && !r.adjacentDays && adapter?.family==="MINDBODY" &&
    window.strategy==="appointment-daytime-v1" && deps.deadlineAt && Number.isFinite(limit) &&
    first?.status==="VERIFIED" && !first.reason && first.reservationId===r.reservationId &&
    first.offeringId===r.offeringId && first.revision===r.revision && first.runtime===r.runtime &&
    first.date===date && first.sourceFingerprint===r.sourceFingerprint &&
    first.recipeId===r.recipeId && first.recipeHash===r.recipeHash && first.courseUpdatedAt===r.courseUpdatedAt &&
    Date.parse(first.observedAt)>=reservedAt && Date.parse(first.observedAt)<=+started;
  const deadline=Math.min(limit,share
    ? Math.min(normalEnd+40_000,reservedAt+2*window.budget)
    : normalEnd);
  if(!Number.isFinite(deadline) || deadline<=+started) return unconfirmedRevalidation(r,date,"RESERVATION_EXPIRED",started);
  const unconfirmed=(category:GridIssue["category"],grid?:Pick<GridIssue,"stage"|"pendingReads"|"elapsedMs">)=>{
    const at=now();
    if((adapter?.family==="MINDBODY" || adapter?.family==="PLAYBYPOINT") && deps.onIncompleteGrid) {
      try {
        deps.onIncompleteGrid({category:+at>=deadline?"DEADLINE":category,totalMs:Math.max(0,+at-+started),
          budgetMs:deadline-+started,...(grid?{stage:grid.stage,pendingReads:grid.pendingReads,elapsedMs:grid.elapsedMs}:{})});
      } catch { /* Local diagnostics must not change the verification result. */ }
    }
    return unconfirmedRevalidation(r,date,"PROVIDER_UNCONFIRMED",at);
  };
  try {
    const result=accessExecutionResultSchema.parse(await (deps.execute??executeAccessRecipe)(current.active.recipe,{
      date,timeZone:o.course.timeZone,players:1,durationMinutes:60,
      startTime:r.adjacentDays?"10:00":window.startTime,endTime:r.adjacentDays?"12:00":window.endTime,
    },{deadlineAt:new Date(deadline),...(deadline>normalEnd?{mindbodySecondRead:true as const}:{}),
      requestLease:tryScheduledSimulatorResource,
      trustedContext:current.active.trustedContext,localCapabilities:["LOCAL_CHROME"],
      readNativeOfficialPage:(source,url,deadline)=>readNativeOfficialIdentityPage(source,url,deadline,{
        requestLease:tryScheduledSimulatorResource,trustedContext:current.active!.trustedContext,
      })}));
    if(adapter?.family==="MINDBODY" && (+now()>=deadline || Date.parse(result.observedAt)<+started))
      return unconfirmed("INVALID_RESULT",result.evidence.diagnostic?.mindbodyReplay);
    if(result.sourceUrl!==o.bookingUrl || result.evidence.recipeHash!==r.recipeHash) return unconfirmedRevalidation(r,date,"SOURCE_SUPERSEDED",now());
    if (result.status==="ACCESS_REQUIRED") return rejected(r,date,"PUBLIC_ACCESS_CHANGED",now());
    const code=result.evidence.diagnostic?.simulatorError?.code;
    if (code && ["INVALID_SOURCE","SCHEMA_CHANGED","PUBLIC_SESSION_REQUIRED"].includes(code))
      return rejected(r,date,code==="PUBLIC_SESSION_REQUIRED"?"PUBLIC_ACCESS_CHANGED":"PROVIDER_CONFIG_CHANGED",now());
    // PlaybyPoint identifies a numbered bay by facility, resource and start.
    // Its signed-out rental grid does not publish a separate service ID.
    // Keep this diagnostic local. Never put URLs or raw errors in scheduled
    // output or change the proof or retry decision based on pending assets.
    if(!result.complete && adapter?.family==="PLAYBYPOINT" &&
        result.evidence.reason==="PLAYBYPOINT_CLIENT_UNVERIFIED")return unconfirmed("CLIENT_UNVERIFIED");
    const grid=adapter?.family==="MINDBODY"?result.evidence.diagnostic?.mindbodyReplay:undefined;
    if(!result.complete)return unconfirmed("INCOMPLETE",grid);
    if (!["AVAILABLE","EMPTY"].includes(result.status) || Date.parse(result.observedAt)>+now() ||
        result.slots.some(s=>!s.endsAt || !s.resourceId || s.bookingUrl!==o.bookingUrl ||
          (adapter?.family==="PLAYBYPOINT" ?
            !r.adjacentDays || !adapter.resources.some(resource=>resource.id===s.resourceId) ||
            s.sourceId!==["playbypoint",adapter.facilityId,s.resourceId,s.startsAt].join("-") :
            !s.productId) ||
          Date.parse(s.endsAt)-Date.parse(s.startsAt)!==3600000 || Date.parse(s.startsAt)<=+now() ||
          getCourseLocalDate(new Date(s.startsAt),o.course.timeZone)!==date)) return unconfirmed("INVALID_RESULT");
    const proof=unconfirmedRevalidation(r,date,"PROVIDER_UNCONFIRMED",new Date(result.observedAt));
    return revalidationObservationSchema.parse({...proof,status:"VERIFIED",starts:result.slots.length,reason:undefined});
  } catch {return unconfirmed("EXCEPTION");}
}

export async function settleSimulatorRevalidation(reservation:RevalidationReservation,observations:unknown) {
  return prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "CourseOffering" WHERE id=${reservation.offeringId} FOR UPDATE`;
    const now=await verificationTime(tx),current=await currentSimulatorRevalidationTarget(tx,{id:reservation.offeringId,
      reservationId:reservation.reservationId,revision:reservation.revision,runtime:reservation.runtime});
    if (!current || !isDeepStrictEqual(current.reservation,reservation)) {
      const owner=await tx.automationRun.findFirst({where:{id:reservation.reservationId,promptVersion:revalidationVersion,
        runtimeVersion:reservation.runtime,status:"RUNNING",outcome:reserved},select:{audit:true}});
      const saved=revalidationReservationSchema.safeParse(owner?.audit);
      if (saved.success && isDeepStrictEqual(saved.data,reservation)) {
        const failures=Math.min(6,reservation.failureCount+1);
        await tx.automationRun.update({where:{id:reservation.reservationId,status:"RUNNING",outcome:reserved},data:{status:"COMPLETED",
          completedAt:now,outcome:revalidationOutcomes.UNCONFIRMED,audit:Date.parse(reservation.deadlineAt)<=+now?
            expiredRevalidation(reservation,now):{...reservation,checkedAt:now.toISOString(),outcome:"UNCONFIRMED",
            observations:[],failureCount:failures,nextCheckAt:new Date(+now+revalidationBackoff(failures)).toISOString(),
            reason:"SOURCE_SUPERSEDED"}}});
      }
      return {outcome:"SUPERSEDED" as const};
    }
    const pair=validRevalidationPair(reservation,observations,now),verified=!!pair && pair.every(p=>p.status==="VERIFIED" &&
      !p.reason && (!current.restore || (p.starts>0 && Date.parse(p.observedAt)>Date.parse(current.restore.failedAt))));
    const regression=!current.restore && !!pair && pair.every(p=>p.status==="REJECTED" && p.reason===pair[0].reason) &&
      ["PROVIDER_CONFIG_CHANGED","PUBLIC_ACCESS_CHANGED"].includes(pair[0].reason??"");
    const capacityOnly=capacityOnlyRevalidation(pair);
    const outcome=verified?"VERIFIED":regression?"REGRESSION":"UNCONFIRMED",
      failures=verified?0:capacityOnly?reservation.failureCount:Math.min(6,reservation.failureCount+1);
    const parsed=z.array(revalidationObservationSchema).max(2).safeParse(observations);
    const audit=revalidationReceiptSchema.parse({...reservation,checkedAt:now.toISOString(),outcome,failureCount:failures,
      nextCheckAt:new Date(+now+(verified?revalidationIntervalMs:capacityOnly?6*60000:revalidationBackoff(failures))).toISOString(),
      observations:parsed.success?parsed.data:[],...(verified?{}:{reason:capacityOnly?"CAPACITY_BUSY":pair?.[0].reason??"PROVIDER_UNCONFIRMED"})});
    if (regression) {
      await tx.courseOffering.update({where:{id:reservation.offeringId,updatedAt:current.offering.updatedAt,
        monitoringRevision:reservation.revision,observationToken:null},data:{monitoringState:"DEGRADED_RETRYING",lastFailureAt:now,monitoringRevision:{increment:1}}});
      await reconcileSimulatorSupportIncidentFailure(tx,{offeringId:reservation.offeringId,reason:"FETCH_FAILED",
        evidenceUrl:current.offering.evidenceUrl!,now,eligible:true});
    }
    if(verified && current.restore) {
      await tx.courseOffering.update({where:{id:reservation.offeringId,updatedAt:current.offering.updatedAt,
        monitoringState:"DEGRADED_RETRYING",monitoringRevision:reservation.revision,observationToken:null,
        lastFailureAt:new Date(current.restore.failedAt)},data:{monitoringState:"HEALTHY",monitoringVerifiedAt:now,
          monitoringRevision:{increment:1}}});
      await tx.simulatorSupportIncident.update({where:{id:current.restore.incidentId,offeringId:reservation.offeringId,
        updatedAt:new Date(current.restore.incidentAt),status:"AUTO_INVESTIGATING",reason:"FETCH_FAILED",resolvedAt:null},
        data:{status:"RESOLVED",resolvedAt:now,retryAt:null}});
    }
    await tx.automationRun.update({where:{id:reservation.reservationId,status:"RUNNING",outcome:reserved},
      data:{status:"COMPLETED",completedAt:now,outcome:verified && current.restore?restoredRevalidation:revalidationOutcomes[outcome],audit}});
    return {outcome};
  },{timeout:10000,isolationLevel:"Serializable"});
}
