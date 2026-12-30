import type { Prisma } from "@prisma/client";
import type { ActiveAutomationSearch } from "./db-service";
import { isOutdoorVerification } from "./outdoor-verification-owner";
import { clubBinding, clubReading, confirmedClubCalendar, type ClubVenue } from "./outdoor-club-calendar";

type ReadStore=Pick<Prisma.TransactionClient,"courseMonitoringEvent"|"localReaderJob">;

// Older restored clubs and independent read paths have their own proofs.
// Require the new aggregate receipt only for a club enrolled by this path.
export async function clubCalendarEnrolled(db:Pick<ReadStore,"courseMonitoringEvent">,courseId:string,
  incident:{id:string;cycle:number}|null) {
  if(!incident)return false;
  const event=await db.courseMonitoringEvent.findFirst({where:{
    courseId,incidentId:incident.id,source:"COURSE_SUPPORT_RESPONDER",eventType:"AUTOMATION_ATTEMPTED",
    AND:[{audit:{path:["action"],equals:"verify_club_calendar"}},{audit:{path:["cycle"],equals:incident.cycle}}]},
    select:{id:true}});
  return !!event;
}

// This receipt can route the dedicated test to Chrome. Its slots cannot
// satisfy that test. Each check needs its own newly claimed ALERT_CHECK.
export async function authorizedClubCheck(db:ReadStore,search:ActiveAutomationSearch,
  preference:ActiveAutomationSearch["preferences"][number],now:Date) {
  const {course:c,courseId,offeringId,offering}=preference;
  const i=c.supportIncident,m=c.monitoringStatus;
  if(!isOutdoorVerification(search) || search.status!=="ACTIVE" || search.players!==2 ||
      search.requestedLayoutHoles!=null || !(search.createdAt<=now && +now- +search.createdAt<900000) ||
      !offering || offering.id!==offeringId || offeringId!=="outdoor-"+courseId || offering.courseId!==courseId ||
      offering.kind!=="OUTDOOR" || !offering.active || offering.publicAccessStatus!=="PUBLIC" ||
      offering.providerFamilyKey!=="CHRONOGOLF" || offering.bookingUrl!==c.detectedBookingUrl ||
      offering.activeAccessRecipeId || c.activeAccessRecipeId || !c.detectedBookingUrl ||
      !i?.engineeringOnly || i.activeRealSearchCount!==0 || i.escalatedAt || i.activeBatchId ||
      i.status!=="AUTO_INVESTIGATING" || m?.state!=="AUTO_INVESTIGATING" || !m.revalidationRequestedAt ||
      !m.nextAutomaticAttemptAt || m.nextAutomaticAttemptAt>now ||
      (m.lastFailureAt && m.lastFailureAt>=m.revalidationRequestedAt))return false;
  const event=await db.courseMonitoringEvent.findFirst({where:{
    courseId,incidentId:i.id,source:"COURSE_SUPPORT_RESPONDER",eventType:"AUTOMATION_ATTEMPTED",
    evidenceUrl:c.detectedBookingUrl,audit:{path:["action"],equals:"verify_club_calendar"}},
    orderBy:[{occurredAt:"desc"},{id:"desc"}],select:{audit:true}});
  const a=event?.audit;
  if(!a || typeof a!=="object" || Array.isArray(a) || a.cycle!==i.cycle || a.offeringId!==offeringId ||
      a.verificationStartedAt!==search.createdAt.toISOString() || typeof a.jobId!=="string")return false;
  if(typeof a.clubBinding!=="string" || a.clubBinding!==clubBinding(c) || typeof a.checkedSourceAt!=="string" ||
      !(Date.parse(a.checkedSourceAt)<=+c.updatedAt))return false;
  const job=await db.localReaderJob.findFirst({where:{id:a.jobId,courseId,createdAt:m.revalidationRequestedAt}});
  return !!job && confirmedClubCalendar({...c,updatedAt:new Date(a.checkedSourceAt)},job,
    search.date.toISOString().slice(0,10),m.revalidationRequestedAt,search.createdAt);
}

export async function currentClubRead(db:Pick<ReadStore,"localReaderJob">,c:ClubVenue,
  search:{id:string;players:number;requestedLayoutHoles:number|null},day:string,jobId:string,at:Date) {
  if(search.requestedLayoutHoles!=null)return false;
  const job=await db.localReaderJob.findFirst({where:{id:jobId,courseId:c.id,purpose:"ALERT_CHECK",
    teeSearchId:search.id,claimedAt:at,verificationKey:null,scheduleVersion:{not:null}}});
  return !!job && clubReading(c,job,day,search.players);
}
