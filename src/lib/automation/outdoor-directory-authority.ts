import type { Prisma } from "@prisma/client";

type Review = {id:string; incidentId:string; cycle:number};

// A scheduled review is permission to investigate this exact URL. A generic
// recheck, a sibling's calendar or a superseding state transition cannot grant it.
export async function scheduledCalendarUrl(db:Prisma.TransactionClient,c:Review,stateChangedAt:Date) {
  const event=await db.courseMonitoringEvent.findUnique({
    where:{idempotencyKey:"outdoor-review-"+c.incidentId+"-"+c.cycle},
    select:{courseId:true,incidentId:true,source:true,eventType:true,toState:true,occurredAt:true,evidenceUrl:true,audit:true},
  });
  const audit=event?.audit;
  if(!event || event.courseId!==c.id || event.incidentId!==c.incidentId ||
    event.eventType!=="REVALIDATION_REQUESTED" || event.source!=="COURSE_SUPPORT_RESPONDER" ||
    event.toState!=="AUTO_INVESTIGATING" || +event.occurredAt!==+stateChangedAt ||
    !audit || typeof audit!=="object" || Array.isArray(audit) || audit.action!=="outdoor_scheduled_review_v1" ||
    audit.cycle!==c.cycle || !["AUTOMATION_STALLED","SOURCE_UNVERIFIED"].includes(String(audit.priorReason)) ||
    !event.evidenceUrl || !/^https:\/\/[a-z0-9-]+\.book\.teeitup\.(?:com|golf)\/\?course=[1-9]\d{0,8}$/.test(event.evidenceUrl))
    return null;
  return event.evidenceUrl;
}

// Recheck at each authority boundary, including both sides of a Chrome handoff.
// Never transfer an assigned worker's rights to the background review.
export async function activeScheduledCalendar(db:Prisma.TransactionClient,
  c:Review & {revision:number;updatedAt:Date}) {
  const current=await db.course.findFirst({
    where:{id:c.id,updatedAt:c.updatedAt,isPublic:true,activeAccessRecipeId:null,
      providerFamilyKey:"SOURCE_MISSING",detectedBookingUrl:null,bookingMethod:"UNKNOWN",
      monitoringMode:"AUTOMATIC",automationEligibility:"UNKNOWN",automationReason:"NONE",
      offerings:{some:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}},
      preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
      monitoringStatus:{state:"AUTO_INVESTIGATING"},
      supportIncident:{id:c.incidentId,cycle:c.cycle,revision:c.revision,status:"AUTO_INVESTIGATING",
        // A review preserves the original failure class. Both incomplete
        // states require the same empty course record and exact review URL.
        failureClass:{in:["MISSING_SOURCE","MISSING_METADATA"]},humanReviewReason:null,activeBatchId:null,activeRealSearchCount:0,
        decisionAt:null,resolvedAt:null,resolution:null}},
    select:{website:true,address:true,bookingMetadata:true,monitoringStatus:{select:{stateChangedAt:true}}},
  });
  const stamp=current?.monitoringStatus?.stateChangedAt;
  if(!current?.website || !current.address || !stamp || stamp<c.updatedAt || current.bookingMetadata!==null ||
    await db.automationRun.findFirst({where:{promptVersion:"course-support-course-dispatch-v1",status:"RUNNING",
      audit:{path:["target","courseId"],equals:c.id}},select:{id:true}}))return null;
  const url=await scheduledCalendarUrl(db,c,stamp);
  return url ? {url,website:current.website,address:current.address,stateChangedAt:stamp} : null;
}
