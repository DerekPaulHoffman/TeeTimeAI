import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { acquireCourseMonitoringWriteLockInTransaction, getCourseMonitoringEscalationDeadline } from "./course-monitoring";

const action = "outdoor_scheduled_review_v1";
const batchSize = 3;

// Only a detached, unchanged release with no dispatch, search, request or
// proof can be retired here. Never import evidence across runtime versions.
export async function retireStaleOutdoorVerification(apply = false) {
  return prisma.$transaction(async tx => {
    const [r] = await tx.$queryRaw<{
      batch: string; entry: string; incident: string; course: string; name: string;
      cycle: number; stamp: Date;
    }[]>`
      select b.id batch, e.id entry, i.id incident, c.id course, c.name, i.cycle,
        now() at time zone 'utc' stamp
      from "CourseSupportBatch" b
      join "CourseSupportBatchIncident" e on e."batchId"=b.id
      join "CourseSupportIncident" i on i.id=e."incidentId" and i."activeBatchId"=b.id
      join "Course" c on c.id=i."courseId" and c.id=e."courseId"
      join "CourseMonitoringStatus" m on m."courseId"=c.id
      where b.status='VERIFYING' and b."completedAt" is null
        and b."leaseExpiresAt" <= (now() at time zone 'utc') - interval '5 minutes'
        and b."releaseSha"=b."baseSha" and b."deployedAt" is not null
        and b."verificationRuntimeHold" is null and b."recheckDispatchedAt" is null
        and b.summary->'plannedPaths'='[]'::jsonb and b.summary->'dispatchSourceSearchRefs'='[]'::jsonb
        and b.summary->'selectionLane'->>'lane'='BACKGROUND' and b.summary ? 'dispatchAssignmentRef'
        and b.summary->'remediation'->'allowUnchangedRuntime'='true'::jsonb
        and e.result='STALE_EVIDENCE' and e."proofSnapshot" is null and e."postProbeId" is null
        and e."verifiedIncidentUpdatedAt"=i."updatedAt" and e."verifiedAt" >= b."deployedAt"
        and i.status='AUTO_INVESTIGATING' and m.state='AUTO_INVESTIGATING' and i.cycle=e.cycle
        and i."activeRealSearchCount"=0 and i."engineeringOnly" and c."isPublic"
        and i."decisionAt" is null and i.resolution is null and i."resolvedAt" is null
        and (i."nextAttemptAt" is null or i."nextAttemptAt"<=now() at time zone 'utc')
        and exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind='OUTDOOR')
        and not exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind!='OUTDOOR')
        and not exists(select from "CoursePreference" p join "TeeSearch" t on t.id=p."teeSearchId"
          where p."courseId"=c.id and t.status in ('ACTIVE','PAUSED'))
        and not exists(select from "CourseSupportBatchSearch" s where s."batchId"=b.id)
        and not exists(select from "CourseSupportBatchIncident" x where x."batchId"=b.id and x.id<>e.id)
        and not exists(select from "CourseSupportVerificationRequest" v where v."batchIncidentId"=e.id)
        and not exists(select from "CourseMonitoringEvent" v where v."courseId"=c.id
          and v.audit->>'action'='expired_outdoor_verification' and v."occurredAt">now()-interval '1 day')
      order by b."leaseExpiresAt", b.id limit 1`;
    if (!r || !apply) return r?.name;
    await acquireCourseMonitoringWriteLockInTransaction(tx, r.course);
    const message = "Verification expired without a search or provider result. Verify again on the current release.";
    await tx.courseSupportBatch.update({where:{id:r.batch,status:"VERIFYING",completedAt:null,
      leaseExpiresAt:{lte:r.stamp}},data:{status:"RETRYABLE_FAILED",completedAt:r.stamp,revision:{increment:1}}});
    await tx.courseSupportBatchIncident.update({where:{id:r.entry,result:"STALE_EVIDENCE"},
      data:{result:"RETRY_SCHEDULED",message}});
    await tx.courseSupportIncident.update({where:{id:r.incident,activeBatchId:r.batch,cycle:r.cycle},
      data:{activeBatchId:null,nextAttemptAt:r.stamp,nextAction:message,revision:{increment:1}}});
    await tx.courseMonitoringStatus.update({where:{courseId:r.course,state:"AUTO_INVESTIGATING"},
      data:{nextAutomaticAttemptAt:r.stamp,revision:{increment:1}}});
    await tx.courseMonitoringEvent.create({data:{courseId:r.course,incidentId:r.incident,
      eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",occurredAt:r.stamp,
      fromState:"AUTO_INVESTIGATING",toState:"AUTO_INVESTIGATING",message,
      idempotencyKey:`retry-stale-outdoor-${r.batch}`,
      audit:{action:"expired_outdoor_verification",cycle:r.cycle,customerDataIncluded:false}}});
    return r.name;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:15000});
}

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
  monitoringRevision: number; reason: string; now: Date; lead: string | null; evidenceKey:string|null };

// Background reviews never restart searches. Retain old attempts in their own
// cycle. The time window is per course, independent of deploys and worker IDs.
export async function scheduleOutdoorReviews(apply = false,
  leads: {id:string; name:string; cycle:number; url:string; evidenceKey?:string; changedAt?:string|null; sourceWebsite?:string}[] = []) {
  return prisma.$transaction(async tx => {
    if (apply) {
      const [lock] = await tx.$queryRaw<{ok:boolean}[]>`select pg_try_advisory_xact_lock(833509, 1) as ok`;
      if (!lock.ok) return [];
    }
    const rows = await tx.$queryRaw<Review[]>`
      with stamp as (select now() at time zone 'utc' as ts)
      select i.id, c.id as "courseId", c.name, i.cycle, i.revision, m.revision as "monitoringRevision",
        i."humanReviewReason"::text as reason, stamp.ts as now, hint.url as lead, hint."evidenceKey"
      from "CourseSupportIncident" i join "Course" c on c.id=i."courseId"
        join "CourseMonitoringStatus" m on m."courseId"=c.id cross join stamp
        left join jsonb_to_recordset(${JSON.stringify(leads)}::jsonb)
          as hint(id text, name text, cycle integer, url text, "evidenceKey" text, "changedAt" timestamp, "sourceWebsite" text)
          on hint.id=c.id and hint.name=c.name and hint.cycle=i.cycle
          and c.website is not null
          and (hint."sourceWebsite" is null or c.website=hint."sourceWebsite")
          and i."humanReviewReason" in ('AUTOMATION_STALLED','SOURCE_UNVERIFIED')
      where i.status='NEEDS_HUMAN' and i."activeBatchId" is null and i."activeRealSearchCount"=0
        and i.resolution is null and i."decisionAt" is null and i."resolvedAt" is null
        and i."humanReviewReason" in ('AUTOMATION_STALLED','SOURCE_UNVERIFIED','OTHER_TECHNICAL_LIMITATION')
        and m.state='ENGINEERING_VERIFICATION_NEEDED' and c."isPublic"
        and (i."nextAttemptAt" is null or i."nextAttemptAt" <= stamp.ts or hint."changedAt">i."updatedAt")
        and exists(select from "CourseOffering" o where o."courseId"=c.id and o.active
          and o.kind='OUTDOOR' and o."publicAccessStatus"='PUBLIC')
        and not exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind!='OUTDOOR')
        and not exists(select from "CoursePreference" p join "TeeSearch" t on p."teeSearchId"=t.id
          where p."courseId"=c.id and t.status in ('ACTIVE','PAUSED')
          and not (t.status='PAUSED' and t."trafficClass"='TEST' and t.date < stamp.ts - interval '2 days'))
        and not exists(select from "AutomationRun" r where r.status='RUNNING'
          and r."promptVersion"='course-support-course-dispatch-v1' and r.audit->'target'->>'courseId'=c.id)
        and not exists(select from "CourseMonitoringEvent" e where e."courseId"=c.id
          and e."occurredAt" > stamp.ts - interval '30 days' and e.audit->>'action'=${action}
          and (hint.url is null or (e."evidenceUrl"=hint.url and
            (hint."evidenceKey" is null or (e.audit->>'sourceEvidenceKey'=hint."evidenceKey" and
                (hint."changedAt" is null or e."occurredAt">=hint."changedAt")) or
              (e.audit->>'sourceEvidenceKey' is null and
                (hint."changedAt" is null or e."occurredAt">=hint."changedAt"))))))
        and not exists(select from "CourseMonitoringEvent" e where e."courseId"=c.id
          and e."occurredAt" > stamp.ts - interval '7 days' and e.audit->>'action'='reviewed_outdoor_calendar'
          and e.audit->>'cycle'=i.cycle::text
          and (hint."changedAt" is null or e."occurredAt">=hint."changedAt"))
        and not exists(select from "CourseMonitoringEvent" e where e."occurredAt" >=
          date_bin(interval '10 minutes',stamp.ts,timestamp '2000-01-01') and e.audit->>'action'=${action})
      order by (c."stateCode"='CT') desc nulls last, i."updatedAt", c.id limit ${batchSize}
    `;
    if (!apply) return rows;
    for (const r of [...rows].sort((a,b)=>a.courseId.localeCompare(b.courseId))) {
      await acquireCourseMonitoringWriteLockInTransaction(tx, r.courseId);
      const cycle = r.cycle + 1;
      const message = r.lead
        ? "Recheck the new booking link on the official course site. Confirm the course and date before testing availability."
        : "Recheck the official outdoor calendar and verify both the course identity and current availability before closing.";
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
        evidenceUrl:r.lead,
        audit:{action,cycle,priorCycle:r.cycle,priorReason:r.reason,
          ...(r.evidenceKey?{sourceEvidenceKey:r.evidenceKey}:{}),customerDataIncluded:false}}});
    }
    return rows;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable, timeout:15000});
}
