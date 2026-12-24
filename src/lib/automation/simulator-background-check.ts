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

// A public appointment grid only proves the hours it actually renders. Use a
// bounded daytime window on the first future daytime period for detached checks. Customer
// searches always retain their own exact time window and date.
export function verificationWindow(bookingUrl:string,zone:string,now=new Date()) {
  if(parseMindbodyAppointmentSource(bookingUrl)) {
    const hour=Number(new Intl.DateTimeFormat("en-GB",{timeZone:zone,hour:"2-digit",hourCycle:"h23"}).format(now));
    return {strategy:"appointment-daytime-v1",date:addIsoDateDays(getCourseLocalDate(now,zone),hour<9?0:1),
      startTime:"10:00",endTime:"14:00",budget:120_000};
  }
  return {strategy:"public-day-v1",date:checkDay(zone,now),startTime:"00:00",endTime:"24:00",budget:90_000};
}

// Shorten the six-hour cooldown once when replacing the old all-day read.
// An unrelated release, existing lease, different incident or repeat failure
// never authorizes another early attempt.
export function canChangeWindow(prior:{outcome:string|null;startedAt:Date;completedAt:Date|null;audit:unknown},
  next:{offeringId:string;incidentId:string;revision:number;strategy:string},now=Date.now()) {
  if(prior.outcome!=="public_rental_unconfirmed" || !prior.completedAt || +prior.completedAt<+prior.startedAt ||
     !Number.isFinite(+prior.completedAt) || !Number.isFinite(+prior.startedAt)) return false;
  const row=prior.audit as {offeringId?:string;incidentId?:string;revision?:number;strategy?:string;
    diagnostic?:{reason?:string;stage?:string}}|null;
  if(row?.offeringId!==next.offeringId || row.incidentId!==next.incidentId || row.revision!==next.revision) return false;
  if(next.strategy==="named-calendars-db-time-v1") return now-+prior.completedAt>=300000 &&
    row.strategy==="public-day-v1" && row.diagnostic?.reason==="PUBLIC_CHECK_UNAVAILABLE";
  return now-+prior.completedAt>=600000 && next.strategy==="appointment-daytime-v1" &&
    row.strategy===undefined && row.diagnostic?.reason==="MINDBODY_NATIVE_CAPTURE_FAILURE" && row.diagnostic.stage==="WAIT_GRID";
}

export type RentalProof={observedAt:string; starts:number; date:string; runtime:string; offeringId:string; revision:number; source:string};
export function verifiedRentalPair(a:RentalProof,b:RentalProof,now=Date.now()) {
  return a.offeringId===b.offeringId && a.revision===b.revision && a.source===b.source &&
    a.date===b.date && a.runtime===b.runtime && /^[a-f0-9]{40}$/.test(a.runtime) &&
    [a,b].every(r=>Number.isInteger(r.starts) && r.starts>0 && r.starts<=500) &&
    Date.parse(a.observedAt)>=now-300000 && Date.parse(b.observedAt)<=now+5000 &&
    Date.parse(b.observedAt)>Date.parse(a.observedAt);
}
