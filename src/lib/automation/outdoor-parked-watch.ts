import {Prisma} from "@prisma/client";
import {numberedTabPattern} from "./outdoor-review-leads";
import type {DisplayWatch} from "./outdoor-watch";

export const parkedSourceVersion="outdoor-stopped-source-v1";
// The provider names a spring, not an opening date. Once March begins,
// keep checking the pause but stop attributing it to the past winter.
export function upcomingSpring(timeZone:string|undefined,at:Date) {
  if(!timeZone)return;
  try {
    const parts=new Intl.DateTimeFormat("en-US",{timeZone,year:"numeric",month:"numeric"}).formatToParts(at);
    const month=Number(parts.find(p=>p.type==="month")?.value);
    const year=Number(parts.find(p=>p.type==="year")?.value);
    if(month>=10)return year+1;
    if(month<=2)return year;
  } catch { /* Keep the plain booking pause when local time is unknown. */ }
}
// A missing incident pointer doesn't release a worker's batch or a held
// runtime. Expiry alone is never permission for an independent handoff.
export const noOutdoorBatch = Prisma.sql`NOT EXISTS (
  SELECT FROM "CourseSupportBatchIncident" bi JOIN "CourseSupportBatch" b ON b.id=bi."batchId"
  WHERE bi."courseId"=c.id AND (b.status IN ('CLAIMED','IMPLEMENTING','VERIFYING')
    OR b."verificationRuntimeHold" IS NOT NULL))`;

// A dedicated FootGolf page can link to the same tee sheet as a regular
// golf course. Check both live fields before reserving a background slot.
// Never exclude a shared facility, a sibling or a corrected listing by URL alone.
export const outdoorGolfSource=Prisma.sql`not (
  c.name ~* '(^|[^a-z0-9_])footgolf([^a-z0-9_]|$)'
  and coalesce(c.website,'') ~* '^https?://[a-z0-9.-]+/footgolf([-/]|$)')`;

// Keep the read-only operator projection and the scheduled collector on the
// same ownership boundary. A provider pause does not close the incident.
export const parkedScope=Prisma.sql`e."eventType"='HUMAN_REVIEW_REQUESTED' and e.source='COURSE_SUPPORT_RESPONDER'
      and e.audit->>'reason'='ORCHESTRATION_RETRY_BUDGET_EXHAUSTED'
      and e.audit->'stoppedBackgroundImplementation'='true'::jsonb and e.audit->>'cycle'=i.cycle::text
      and i.status='NEEDS_HUMAN' and i."humanReviewReason"='AUTOMATION_STALLED'
      and i."engineeringOnly" and i."activeRealSearchCount"=0 and i."activeBatchId" is null
      and i."decisionAt" is null and i.resolution is null and i."resolvedAt" is null
      and m.state='ENGINEERING_VERIFICATION_NEEDED' and c."isPublic"
      and ${outdoorGolfSource} and ${noOutdoorBatch} and m."revalidationRequestedAt" is null
      and (c.website like 'https://%' or (c.website ~ '^http://[a-z0-9.-]+/$'
        and c."providerFamilyKey"='FOREUP' and c."detectedBookingUrl" ~ ${numberedTabPattern}))
      and c."providerFamilyKey" in ('FOREUP','CHRONOGOLF')
      and c."detectedBookingUrl" is not null and c."activeAccessRecipeId" is null
      and exists(select from "CourseOffering" o where o."courseId"=c.id and o.kind='OUTDOOR' and o.active and o."publicAccessStatus"='PUBLIC')
      and not exists(select from "CourseOffering" o where o."courseId"=c.id and o.kind!='OUTDOOR' and o.active)
      and not exists(select from "CoursePreference" p join "TeeSearch" t on t.id=p."teeSearchId"
        where p."courseId"=c.id and t.status in ('ACTIVE','PAUSED') and not
          (t.status='PAUSED' and t."trafficClass"='TEST' and t.date < (now() at time zone 'utc')-interval '2 days'))
      and not exists(select from "AutomationRun" a where a.status='RUNNING'
        and a."promptVersion"='course-support-course-dispatch-v1' and a.audit->'target'->>'courseId'=c.id)`;

export async function parkedBookingPauses(db:Pick<Prisma.TransactionClient,"$queryRaw">,
  courses:readonly {id:string;updatedAt:Date}[],now:Date) {
  const pauses=new Map<string,DisplayWatch>();
  if(!courses.length)return pauses;
  const revisions=new Map(courses.map(c=>[c.id,+c.updatedAt]));
  // Only the most recent attempt for the stopped event is relevant. Select
  // it before checking the outcome so a newer inconclusive read wins.
  const rows=await db.$queryRaw<{id:string;updated:Date;incidentId:string;cycle:number;revision:number;at:Date;
    timeZone:string;springYear:unknown}[]>`
    with latest as (
      select distinct on (r.audit->>'event') r.audit,r.outcome,r."startedAt",r."completedAt"
      from "AutomationRun" r
      where r."promptVersion"=${parkedSourceVersion} and r.status='COMPLETED'
        and r."startedAt" between ${new Date(+now-25*3600000)} and ${now} and r."completedAt"<=${now}
      order by r.audit->>'event',r."completedAt" desc,r.id desc
    )
    select c.id,c."updatedAt" updated,i.id "incidentId",i.cycle,i.revision,r."completedAt" "at",
      c."timeZone",r.audit->'springYear' as "springYear"
    from latest r join "CourseMonitoringEvent" e on e.id=r.audit->>'event'
      join "CourseSupportIncident" i on i.id=e."incidentId" and i."courseId"=e."courseId"
      join "CourseMonitoringStatus" m on m."courseId"=i."courseId" and m."stateChangedAt"=e."occurredAt"
      join "Course" c on c.id=i."courseId"
    where ${parkedScope} and r.outcome='PROVIDER_BOOKING_PAUSED'
      and r.audit->>'signal'=r.outcome and r.audit->>'courseId'=c.id and r.audit->>'incidentId'=i.id
      and r.audit->'cycle'=to_jsonb(i.cycle) and r.audit->'revision'=to_jsonb(i.revision)
      and r.audit->>'updated'=to_char(c."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      and r."startedAt">=greatest(e."occurredAt",c."updatedAt") and r."completedAt">=r."startedAt"
      and r."completedAt">${new Date(+now-86400000)}
      and r.audit->'changedLink'='false'::jsonb
      and c."detectedBookingUrl" ~ ${numberedTabPattern} and r.audit->>'url' ~ ${numberedTabPattern}
      and replace(r.audit->>'url','#/teetimes','#teetimes')=replace(c."detectedBookingUrl",'#/teetimes','#teetimes')`;
  for(const row of rows) {
    if(revisions.get(row.id)!==+row.updated)continue;
    const springYear=row.springYear;
    pauses.set(row.id,{courseId:row.id,incidentId:row.incidentId,cycle:row.cycle,revision:row.revision,
      ...(typeof springYear==="number" && springYear===upcomingSpring(row.timeZone,row.at) &&
        springYear===upcomingSpring(row.timeZone,now)?{springYear}:{}),
      reason:"RESERVATIONS_PAUSED",providerPause:true,checked:+row.at,next:+row.at+86400000});
  }
  return pauses;
}
