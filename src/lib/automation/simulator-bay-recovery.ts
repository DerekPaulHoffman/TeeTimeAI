import type { Prisma } from "@prisma/client";
import { executeAccessRecipe } from "@/lib/course-discovery/executor";
import { readPlaybyPoint } from "@/lib/course-discovery/playbypoint-reader";
import { parseAccessRecipe, hashAccessRecipe, accessExecutionResultSchema } from "@/lib/course-discovery/recipe";
import { getActiveAccessRecipeInTransaction, getDiscoverySourceFingerprint } from "@/lib/course-discovery/service";
import { deriveCourseTrustedContext } from "@/lib/course-discovery/trusted-context";
import { addIsoDateDays, getCourseLocalDate } from "@/lib/courses/inventory-horizon";
import { runWithProviderRequestLease as requestLease } from "./provider-request-lease";
import { hasSimulatorSupportOwnership } from "./simulator-support-incidents";
import { backgroundVersion, verifiedRentalPair, type RentalProof } from "./simulator-background-check";

export function baySource(o:{bookingUrl:string|null;evidenceUrl:string|null;course:{website:string|null}}) {
  if(!o.bookingUrl || o.evidenceUrl!==o.bookingUrl || !o.course.website) return false;
  try {
    const base=new URL(o.course.website);
    return base.protocol==="https:" && !base.port && o.course.website===base.origin+"/" &&
      ["/golf-simulator","/golf-simulators"].some(path=>o.bookingUrl===base.origin+path);
  } catch {return false;}
}

export function bayScope(now:Date):Prisma.CourseOfferingWhereInput {
  return {kind:"SIMULATOR",active:true,monitoringMode:"AUTOMATIC",monitoringState:"UNKNOWN",
    publicAccessStatus:"PUBLIC",verifiedAt:{lte:now},automationEligibility:"UNKNOWN",
    activeAccessRecipeId:null,providerFamilyKey:null,maxPartySize:null,
    supportedDurationsMinutes:{equals:[60]},observationToken:null,observationExpiresAt:null,publicCalendar:null,
    simulatorSupportIncident:{status:"AUTO_INVESTIGATING",resolvedAt:null,reason:"DISCOVERY_CODE_REPAIR",
      OR:[{retryAt:null},{retryAt:{lte:now}}]},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    discoveryJobs:{none:{activeTargetKey:{not:null}}},
  };
}

export async function bayTarget(tx:Prisma.TransactionClient,id:string) {
  const o=await tx.courseOffering.findFirst({where:{id,...bayScope(new Date())},
    include:{course:true,simulatorSupportIncident:true}});
  if(!o?.bookingUrl || !baySource(o) || !o.course.website || !o.course.address || o.providerMetadata!==null ||
    !o.simulatorSupportIncident || o.simulatorSupportIncident.evidenceUrl!==o.course.website ||
    await hasSimulatorSupportOwnership(tx,id)) return null;
  return {...o,bookingUrl:o.bookingUrl,incident:o.simulatorSupportIncident,bay:true as const};
}
type Bay=NonNullable<Awaited<ReturnType<typeof bayTarget>>>;

export function validBayPair(a:RentalProof,b:RentalProof,now:number) {
  if(!/^[a-f0-9]{64}$/.test(a.source) || !/^\d{4}-\d\d-\d\d$/.test(a.date) ||
    !Number.isFinite(Date.parse(a.date)) || new Date(a.date).toISOString().slice(0,10)!==a.date ||
    b.date!==addIsoDateDays(a.date,1)) return false;
  // Adjacent days prove the calendar responds to date changes.
  return verifiedRentalPair(a,{...b,date:a.date},now);
}

function binding(o:Bay){
  const target={kind:"SIMULATOR" as const,courseId:o.courseId,offeringId:o.id};
  const source={venueName:o.course.name,venueAddress:o.course.address!,officialUrl:o.course.website!,
    bookingUrl:o.bookingUrl,providerFamily:"PLAYBYPOINT",timeZone:o.course.timeZone};
  return {target,source};
}

export async function observeBays(o:Bay,runtime:string,date:string) {
  const {target,source}=binding(o);
  const options=()=>({requestLease,deadlineAt:new Date(Date.now()+85_000),localCapabilities:["LOCAL_CHROME" as const],
    trustedContext:deriveCourseTrustedContext(o.course)});
  const input={date,timeZone:source.timeZone,players:1,durationMinutes:60,startTime:"10:00",endTime:"12:00"};
  // Discovering the resource names alone is never a successful observation.
  const {metadata}=await readPlaybyPoint(source,input,options());
  const recipe=parseAccessRecipe({schemaVersion:1,engine:"EXISTING_ADAPTER",target,source,adapter:metadata});
  const hash=hashAccessRecipe(recipe);
  const check=async (day:string)=>{
    const parameters={...input,date:day};
    const result=accessExecutionResultSchema.parse(await executeAccessRecipe(recipe,parameters,options()));
    const evidence=result.evidence;
    if(result.status!=="AVAILABLE" || !result.complete || !result.slots.length ||
      result.sourceUrl!==source.bookingUrl || evidence.recipeHash!==hash || !evidence.completeVerified ||
      !evidence.dateVerified || !evidence.durationVerified || !evidence.venueVerified ||
      result.slots.some(s=>!s.endsAt || s.bookingUrl!==source.bookingUrl ||
        !metadata.resources.some(r=>r.id===s.resourceId) ||
        Date.parse(s.endsAt)-Date.parse(s.startsAt)!==3600000 ||
        getCourseLocalDate(new Date(s.startsAt),source.timeZone)!==day)) throw Error("BAY_CHECK_INCOMPLETE");
    const proof:RentalProof={offeringId:o.id,revision:o.monitoringRevision,source:hash,runtime,
      observedAt:result.observedAt,starts:result.slots.length,date:day};
    return {proof,parameters};
  };
  const first=await check(date);
  const second=await check(addIsoDateDays(date,1));
  return {recipe,first,second};
}

type Observations=Awaited<ReturnType<typeof observeBays>>;
export async function readyBayReader(tx:Prisma.TransactionClient,runtime:string,now:Date){
  return !!await tx.simulatorCalendar.findFirst({where:{readerVersion:runtime,failure:null,
    observedAt:{gte:new Date(+now-300000),lte:now}},select:{offeringId:true}});
}

// Detached public checks use their own scheduled reservation. They never
// impersonate a learner, create demand or initiate customer recovery.
export async function saveBayRecipe(tx:Prisma.TransactionClient,o:Bay,reads:Observations,runId:string,runtime:string,now:Date){
  const {first,second,recipe}=reads;
  const {source,target}=binding(o);
  const hash=hashAccessRecipe(recipe);
  if(!baySource(o) || [first,second].some(({proof,parameters})=>parameters.date!==proof.date ||
    parameters.timeZone!==source.timeZone || parameters.players!==1 || parameters.durationMinutes!==60 ||
    parameters.startTime!=="10:00" || parameters.endTime!=="12:00") ||
    recipe.engine!=="EXISTING_ADAPTER" || recipe.adapter.family!=="PLAYBYPOINT" ||
    hash!==hashAccessRecipe(parseAccessRecipe({...recipe,source,target})) ||
    first.proof.source!==hash || first.proof.runtime!==runtime || first.proof.offeringId!==o.id ||
    first.proof.revision!==o.monitoringRevision || !validBayPair(first.proof,second.proof,+now) ||
    !await readyBayReader(tx,runtime,now)) throw Error("BAY_BINDING_CHANGED");
  const owner=await tx.automationRun.findFirst({where:{id:runId,promptVersion:backgroundVersion,
    runtimeVersion:runtime,outcome:"verification_reserved",startedAt:{gte:new Date(+now-300000)},
    AND:Object.entries({scheduled:true,offeringId:o.id,incidentId:o.incident.id,revision:o.monitoringRevision,
      strategy:"numbered-bays-v1"}).map(([key,value])=>({audit:{path:[key],equals:value}}))},select:{id:true}});
  if(!owner) throw Error("BAY_RESERVATION_CHANGED");
  const targetKey="offering:"+o.id;
  const latest=await tx.courseAccessRecipe.findFirst({where:{targetKey},orderBy:{version:"desc"},select:{version:true}});
  const data={automationEligibility:"ALLOWED" as const,verifiedAt:now};
  const sourceFingerprint=getDiscoverySourceFingerprint(o.course,{...o,...data});
  const stored=await tx.courseAccessRecipe.create({data:{targetKey,courseId:o.courseId,offeringId:o.id,
    version:(latest?.version??0)+1,hash,sourceFingerprint,payload:recipe,
    verification:{kind:"SCHEDULED_PUBLIC_BAYS",runtime,runId,observations:[first,second]}}});
  return {...data,activeAccessRecipeId:stored.id};
}

export async function confirmSavedBays(tx:Prisma.TransactionClient,o:Bay,reads:Observations) {
  const active=await getActiveAccessRecipeInTransaction(tx,binding(o).target);
  if(!active || active.record.hash!==reads.first.proof.source) throw Error("BAY_REPLAY_UNAVAILABLE");
}
