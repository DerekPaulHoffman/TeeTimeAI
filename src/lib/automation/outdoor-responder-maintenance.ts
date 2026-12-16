import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { acquireCourseMonitoringWriteLockInTransaction, getCourseMonitoringEscalationDeadline } from "./course-monitoring";

const action = "outdoor_scheduled_review_v1";
const batchSize = 3;

export async function findExpiredOutdoorAssignment() {
  const [row] = await prisma.$queryRaw<{ id: string }[]>`
    select b.id from "CourseSupportBatch" b
      join "CourseSupportBatchIncident" e on e."batchId"=b.id
      join "CourseSupportIncident" i on i.id=e."incidentId" and i."activeBatchId"=b.id
    where b.status='CLAIMED' and b.revision=0 and b."completedAt" is null
      and b."leaseExpiresAt" <= now() at time zone 'utc'
      and b."verificationRuntimeHold" is null and b."releaseSha" is null and b."deployedAt" is null
      and b.summary->'plannedPaths'='[]'::jsonb and b.summary->'dispatchSourceSearchRefs'='[]'::jsonb
      and b.summary->'selectionLane'->>'lane'='BACKGROUND' and b.summary ? 'dispatchAssignmentRef'
      and e.result='PENDING' and e."proofSnapshot" is null and i."activeRealSearchCount"=0
      and i.status='AUTO_INVESTIGATING' and i.cycle=e.cycle
      and exists(select from "CourseOffering" o where o."courseId"=i."courseId" and o.active and o.kind='OUTDOOR')
      and not exists(select from "CourseOffering" o where o."courseId"=i."courseId" and o.active and o.kind!='OUTDOOR')
      and not exists(select from "CourseSupportVerificationRequest" v where v."batchIncidentId"=e.id)
    order by b."leaseExpiresAt", b.id limit 1`;
  return row?.id;
}
type Review = { id: string; courseId: string; name: string; cycle: number; revision: number;
  monitoringRevision: number; reason: string; now: Date };

// Background reviews never restart searches. Retain old attempts in their own
// cycle. The time window is per course, independent of deploys and worker IDs.
export async function scheduleOutdoorReviews(apply = false) {
  return prisma.$transaction(async tx => {
    if (apply) {
      const [lock] = await tx.$queryRaw<{ok:boolean}[]>`select pg_try_advisory_xact_lock(833509, 1) as ok`;
      if (!lock.ok) return [];
    }
    const rows = await tx.$queryRaw<Review[]>`
      with stamp as (select now() at time zone 'utc' as ts)
      select i.id, c.id as "courseId", c.name, i.cycle, i.revision, m.revision as "monitoringRevision",
        i."humanReviewReason"::text as reason, stamp.ts as now
      from "CourseSupportIncident" i join "Course" c on c.id=i."courseId"
        join "CourseMonitoringStatus" m on m."courseId"=c.id cross join stamp
      where i.status='NEEDS_HUMAN' and i."activeBatchId" is null and i."activeRealSearchCount"=0
        and i.resolution is null and i."decisionAt" is null and i."resolvedAt" is null
        and i."humanReviewReason" in ('AUTOMATION_STALLED','SOURCE_UNVERIFIED','OTHER_TECHNICAL_LIMITATION')
        and m.state='ENGINEERING_VERIFICATION_NEEDED' and c."isPublic"
        and (i."nextAttemptAt" is null or i."nextAttemptAt" <= stamp.ts)
        and exists(select from "CourseOffering" o where o."courseId"=c.id and o.active
          and o.kind='OUTDOOR' and o."publicAccessStatus"='PUBLIC')
        and not exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind!='OUTDOOR')
        and not exists(select from "CoursePreference" p join "TeeSearch" t on p."teeSearchId"=t.id
          where p."courseId"=c.id and t.status in ('ACTIVE','PAUSED')
          and not (t.status='PAUSED' and t."trafficClass"='TEST' and t.date < stamp.ts - interval '2 days'))
        and not exists(select from "AutomationRun" r where r.status='RUNNING'
          and r."promptVersion"='course-support-course-dispatch-v1' and r.audit->'target'->>'courseId'=c.id)
        and not exists(select from "CourseMonitoringEvent" e where e."courseId"=c.id
          and e."occurredAt" > stamp.ts - interval '30 days' and e.audit->>'action'=${action})
        and not exists(select from "CourseMonitoringEvent" e where e."occurredAt" >=
          date_bin(interval '10 minutes',stamp.ts,timestamp '2000-01-01') and e.audit->>'action'=${action})
      order by (c."stateCode"='CT') desc nulls last, i."updatedAt", c.id limit ${batchSize}
    `;
    if (!apply) return rows;
    for (const r of [...rows].sort((a,b)=>a.courseId.localeCompare(b.courseId))) {
      await acquireCourseMonitoringWriteLockInTransaction(tx, r.courseId);
      const cycle = r.cycle + 1;
      const message = "Recheck the official outdoor calendar and verify both the course identity and current availability before closing.";
      await tx.courseSupportIncident.update({where:{id:r.id, revision:r.revision, cycle:r.cycle,
        status:"NEEDS_HUMAN", activeBatchId:null, activeRealSearchCount:0}, data:{
        cycle, status:"AUTO_INVESTIGATING", confirmedAt:r.now, humanReviewReason:null,
        nextAttemptAt:r.now, nextAction:message, nextReminderAt:null, revision:{increment:1},
        escalationDeadlineAt:getCourseMonitoringEscalationDeadline(r.now,0)
      }});
      await tx.courseMonitoringStatus.update({where:{courseId:r.courseId, revision:r.monitoringRevision,
        state:"ENGINEERING_VERIFICATION_NEEDED"}, data:{state:"AUTO_INVESTIGATING", stateChangedAt:r.now,
        revalidationRequestedAt:r.now, nextAutomaticAttemptAt:r.now, revision:{increment:1}}});
      await tx.courseMonitoringEvent.create({data:{courseId:r.courseId,incidentId:r.id,
        eventType:"REVALIDATION_REQUESTED", source:"COURSE_SUPPORT_RESPONDER", occurredAt:r.now,
        fromState:"ENGINEERING_VERIFICATION_NEEDED",toState:"AUTO_INVESTIGATING",message,
        idempotencyKey:`outdoor-review-${r.id}-${cycle}`,
        audit:{action,cycle,priorCycle:r.cycle,priorReason:r.reason,customerDataIncluded:false}}});
    }
    return rows;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable, timeout:15000});
}
