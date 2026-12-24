import type { Prisma } from "@prisma/client";
import { parseMindbodyAppointmentSource } from "../course-discovery/mindbody-appointment-grid";
import { getCourseLocalDate, addIsoDateDays } from "@/lib/courses/inventory-horizon";
import { hasSimulatorSupportOwnership } from "./simulator-support-incidents";

export const backgroundVersion = "simulator-public-recovery-v1";

// Expired sources cannot authorize customer retries. Only detached public
// rentals with verified sites and no current consumer are eligible here.
export function backgroundScope(now: Date): Prisma.CourseOfferingWhereInput {
  return {
    kind:"SIMULATOR", active:true, verifiedAt:{not:null}, publicAccessStatus:"PUBLIC",
    monitoringMode:"AUTOMATIC", automationEligibility:"ALLOWED",
    supportedDurationsMinutes:{has:60}, observationToken:null, publicCalendar:null,
    monitoringState:"DEGRADED_RETRYING",
    OR:[{bookingUrl:{startsWith:"https://clients.uschedule.com/"},
        OR:[{providerFamilyKey:null},{providerFamilyKey:"USCHEDULE_SIM_BOOKING",activeAccessRecipeId:null}]},
      {bookingUrl:{startsWith:"https://clients.mindbodyonline.com/classic/ws?"},
        activeAccessRecipeId:{not:null},providerFamilyKey:null}],
    simulatorSupportIncident:{status:"AUTO_INVESTIGATING",resolvedAt:null,reason:{in:["NEEDS_ADAPTER","FETCH_FAILED"]},
      OR:[{retryAt:null},{retryAt:{lte:now}}]},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    discoveryJobs:{none:{activeTargetKey:{not:null}}},
  };
}

export async function backgroundTarget(tx:Prisma.TransactionClient,id:string) {
  const o=await tx.courseOffering.findFirst({where:{id,...backgroundScope(new Date())},
    include:{course:{select:{name:true,phone:true,website:true,address:true,timeZone:true,updatedAt:true}},
      simulatorSupportIncident:true}});
  if (!o?.bookingUrl || !o.evidenceUrl || o.course.website!==o.evidenceUrl ||
      !o.simulatorSupportIncident || o.simulatorSupportIncident.evidenceUrl!==o.evidenceUrl ||
      await hasSimulatorSupportOwnership(tx,id)) return null;
  if (!o.bookingUrl.startsWith("https://clients.uschedule.com/") &&
    !(o.activeAccessRecipeId && parseMindbodyAppointmentSource(o.bookingUrl))) return null;
  return {...o,bookingUrl:o.bookingUrl,incident:o.simulatorSupportIncident};
}

export type BackgroundTarget=NonNullable<Awaited<ReturnType<typeof backgroundTarget>>>;
export function checkDay(zone:string, now=new Date()) {
  return addIsoDateDays(getCourseLocalDate(now,zone),3);
}

export type RentalProof={observedAt:string; starts:number; date:string; runtime:string; offeringId:string; revision:number; source:string};
export function verifiedRentalPair(a:RentalProof,b:RentalProof,now=Date.now()) {
  return a.offeringId===b.offeringId && a.revision===b.revision && a.source===b.source &&
    a.date===b.date && a.runtime===b.runtime && /^[a-f0-9]{40}$/.test(a.runtime) &&
    [a,b].every(r=>Number.isInteger(r.starts) && r.starts>0 && r.starts<=500) &&
    Date.parse(a.observedAt)>=now-300000 && Date.parse(b.observedAt)<=now+5000 &&
    Date.parse(b.observedAt)>Date.parse(a.observedAt);
}
