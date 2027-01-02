import type { Prisma } from "@prisma/client";
import { cpsTenantRoot,driverSignIn } from "./outdoor-calendar-verification";
import { cpsSearchRoot } from "./outdoor-cps-link";
import { cityClubName, cityWidgetId, omahaDirectorySite } from "../local-reader/omaha-profile";

type Review = {id:string; incidentId:string; cycle:number};
export type PublicReaderPage="details"|"instructions";
export type CalendarReplacement = {login:string|null;at:Date;reader?:PublicReaderPage;countyUrl?:never;cpsUrl?:never} |
  {login:null;at:Date;countyUrl:string;cpsUrl?:never;reader?:never} |
  {login:null;at:Date;countyUrl?:never;cpsUrl:string;reader?:never};

export function readerPageCalendar(reader:PublicReaderPage,url:string) {
  return reader==="details" ?
    /^https:\/\/booking\.noteefy\.app\/e\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(url) :
    cpsTenantRoot.test(url);
}

// A scheduled review is permission to investigate this exact URL. A generic
// recheck, a sibling's calendar or a superseding state transition cannot grant it.
export async function scheduledCalendarUrl(db:Prisma.TransactionClient,c:Review,stateChangedAt:Date,
  replacementAt?:Date,countyUrl?:string,cpsUrl?:string,omaha=false,reader?:PublicReaderPage) {
  const event=await db.courseMonitoringEvent.findUnique({
    where:{idempotencyKey:"outdoor-review-"+c.incidentId+"-"+c.cycle},
    select:{courseId:true,incidentId:true,source:true,eventType:true,fromState:true,toState:true,occurredAt:true,evidenceUrl:true,audit:true},
  });
  const audit=event?.audit;
  if(!event || event.courseId!==c.id || event.incidentId!==c.incidentId ||
    event.eventType!=="REVALIDATION_REQUESTED" || event.source!=="COURSE_SUPPORT_RESPONDER" ||
    event.toState!=="AUTO_INVESTIGATING" || +event.occurredAt!==+stateChangedAt ||
    !audit || typeof audit!=="object" || Array.isArray(audit) || audit.action!=="outdoor_scheduled_review_v1" ||
    audit.cycle!==c.cycle ||
    !event.evidenceUrl || (reader ?
      !replacementAt || !!countyUrl || !!cpsUrl || !readerPageCalendar(reader,event.evidenceUrl) :
      cpsUrl!==undefined ?
      !replacementAt || countyUrl!==undefined || event.evidenceUrl!==cpsUrl || !cpsSearchRoot(cpsUrl) :
      countyUrl!==undefined ?
      !replacementAt || event.evidenceUrl!==countyUrl ||
      !/^https:\/\/bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}$/.test(countyUrl) :
      !(omaha && !replacementAt && (cityClubName(event.evidenceUrl) || cityWidgetId(event.evidenceUrl)!==null)) &&
      !/^https:\/\/[a-z0-9-]+\.book\.teeitup\.(?:com|golf)\/\?course=[1-9]\d{0,8}$/.test(event.evidenceUrl)))
    return null;
  // A prior technical limitation only admits the exact newly discovered
  // sheet. Ordinary reviews, stale observations and access decisions cannot
  // authorize an alternate calendar through this path.
  if(audit.priorReason==="OTHER_TECHNICAL_LIMITATION") {
    const changed=typeof audit.sourceChangedAt==="string" ? Date.parse(audit.sourceChangedAt) : NaN;
    if((replacementAt && !countyUrl && !cpsUrl) || audit.newSourceSignal!==true || !Number.isFinite(changed) || !(changed<=+stateChangedAt &&
        +stateChangedAt-changed<=86400000) || event.fromState!=="ENGINEERING_VERIFICATION_NEEDED" ||
        audit.priorCycle!==c.cycle-1 ||
        audit.sourceEvidenceKey!==JSON.stringify(["CHECK_COURSE_IDENTITY",[event.evidenceUrl]]))return null;
  } else if(!["AUTOMATION_STALLED","SOURCE_UNVERIFIED"].includes(String(audit.priorReason))) return null;
  if(replacementAt && (!Number.isFinite(+replacementAt) || stateChangedAt>replacementAt ||
    +replacementAt-+stateChangedAt>86400000 || event.fromState!=="ENGINEERING_VERIFICATION_NEEDED" ||
    audit.priorCycle!==c.cycle-1 || audit.sourceEvidenceKey!==JSON.stringify(["CHECK_COURSE_IDENTITY",[event.evidenceUrl]])))return null;
  return event.evidenceUrl;
}

// Recheck at each authority boundary, including both sides of a Chrome handoff.
// Never transfer an assigned worker's rights to the background review.
export async function activeScheduledCalendar(db:Prisma.TransactionClient,
  c:Review & {revision:number;updatedAt:Date}, replacement?:CalendarReplacement) {
  if(replacement && replacement.login!==null &&
      (replacement.reader==="instructions" || !driverSignIn.test(replacement.login)))return null;
  const current=await db.course.findFirst({
    where:{id:c.id,updatedAt:c.updatedAt,isPublic:true,activeAccessRecipeId:null,
      monitoringMode:"AUTOMATIC",
      ...(replacement?.login ? {providerFamilyKey:"www.driverpos.io",detectedBookingUrl:replacement.login,
        bookingMethod:"PUBLIC_ONLINE",bookingAccessMode:"ACCOUNT_REQUIRED",detectedPlatform:"CUSTOM",
        automationEligibility:"NEEDS_REVIEW",automationReason:"ACCOUNT_REQUIRED"} as const :
        {providerFamilyKey:"SOURCE_MISSING",detectedBookingUrl:null,bookingMethod:"UNKNOWN",
          automationEligibility:"UNKNOWN",automationReason:"NONE"} as const),
      offerings:{some:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}},
      preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
      monitoringStatus:{state:"AUTO_INVESTIGATING"},
      supportIncident:{id:c.incidentId,cycle:c.cycle,revision:c.revision,status:"AUTO_INVESTIGATING",
        failureClass:replacement?"MISSING_SOURCE":{in:["MISSING_SOURCE","MISSING_METADATA"]},
        decisionActorId:null,humanReviewReason:null,activeBatchId:null,activeRealSearchCount:0,
        decisionAt:null,resolvedAt:null,resolution:null}},
    select:{website:true,address:true,bookingMetadata:true,monitoringStatus:{select:{stateChangedAt:true}}},
  });
  const stamp=current?.monitoringStatus?.stateChangedAt;
  if(!current?.website || !current.address || !stamp || stamp<c.updatedAt || current.bookingMetadata!==null ||
    await db.automationRun.findFirst({where:{promptVersion:"course-support-course-dispatch-v1",status:"RUNNING",
      audit:{path:["target","courseId"],equals:c.id}},select:{id:true}}))return null;
  const url=await scheduledCalendarUrl(db,c,stamp,replacement?.at,replacement?.countyUrl,replacement?.cpsUrl,
    !replacement && omahaDirectorySite(current),replacement?.reader);
  return url ? {url,website:current.website,address:current.address,stateChangedAt:stamp} : null;
}
