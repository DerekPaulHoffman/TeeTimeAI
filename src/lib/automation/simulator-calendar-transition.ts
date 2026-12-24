import type { Prisma } from "@prisma/client";
import { getDiscoverySourceFingerprint } from "@/lib/course-discovery/service";
import { assertAcuityCalendarRecoveryPair, assertAcuityCalendarRecoverySource,
  type AcuityCalendarRecoveryContact } from "./acuity-calendar-recovery";
import { hasSimulatorSupportOwnership } from "./simulator-support-incidents";

// A legacy named method can coexist with an outdated direct catalog. The
// transition is authorized only for the previously verified public venue.
export function transitionScope(now:Date):Prisma.CourseOfferingWhereInput {
  return {
    kind:"SIMULATOR",active:true,monitoringMode:"AUTOMATIC",monitoringState:"DEGRADED_RETRYING",
    publicAccessStatus:"PUBLIC",verifiedAt:{lte:now},automationEligibility:"UNKNOWN",
    activeAccessRecipeId:{not:null},providerFamilyKey:"ACUITY",maxPartySize:null,
    supportedDurationsMinutes:{equals:[60]},observationToken:null,observationExpiresAt:null,publicCalendar:null,
    simulatorSupportIncident:{status:"AUTO_INVESTIGATING",resolvedAt:null,reason:"NEEDS_ADAPTER",
      OR:[{retryAt:null},{retryAt:{lte:now}}]},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    discoveryJobs:{none:{activeTargetKey:{not:null}}},
  };
}
export async function transitionTarget(tx:Prisma.TransactionClient,id:string) {
  const o=await tx.courseOffering.findFirst({where:{id,...transitionScope(new Date())},
    include:{course:true,simulatorSupportIncident:true}});
  if(!o?.bookingUrl || !o.activeAccessRecipeId || !o.course.website || !o.simulatorSupportIncident ||
    o.simulatorSupportIncident.evidenceUrl!==o.course.website || await hasSimulatorSupportOwnership(tx,id)) return null;
  const storedRecipe=await tx.courseAccessRecipe.findUnique({where:{id:o.activeAccessRecipeId}});
  if(!storedRecipe || storedRecipe.targetKey!=="offering:"+id) return null;
  // Prior recipe activation preceded direct-provider enrollment. Reconstruct
  // only those three historical fields. Every other source field must match.
  const prior=getDiscoverySourceFingerprint(o.course,{...o,providerFamilyKey:null,providerMetadata:null,automationEligibility:"ALLOWED"});
  if(storedRecipe.sourceFingerprint!==prior) return null;
  try { assertAcuityCalendarRecoverySource({offering:o,storedRecipe}); }
  catch { return null; }
  return {...o,incident:o.simulatorSupportIncident,bookingUrl:o.bookingUrl,storedRecipe};
}
type Transition=NonNullable<Awaited<ReturnType<typeof transitionTarget>>>;
export async function transitionPlan(tx:Prisma.TransactionClient,o:Transition,input:{
  first:unknown;second:unknown;contact:AcuityCalendarRecoveryContact;runtime:string;now:Date;
}) {
  const fresh=await transitionTarget(tx,o.id);
  if(!fresh || +fresh.updatedAt!==+o.updatedAt || +fresh.course.updatedAt!==+o.course.updatedAt ||
     fresh.incident.id!==o.incident.id || +fresh.incident.updatedAt!==+o.incident.updatedAt ||
     fresh.activeAccessRecipeId!==o.activeAccessRecipeId || fresh.monitoringRevision!==o.monitoringRevision)
    throw Error("ACUITY_CALENDAR_RECOVERY_OWNERSHIP_CHANGED");
  const pair=assertAcuityCalendarRecoveryPair({...input,offering:fresh,storedRecipe:fresh.storedRecipe});
  return { data:{providerMetadata:pair.metadata,automationEligibility:"ALLOWED" as const,
    verifiedAt:input.now,activeAccessRecipeId:null},audit:pair.audit };
}
