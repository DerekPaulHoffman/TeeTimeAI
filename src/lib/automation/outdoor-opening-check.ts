import type {Prisma} from "@prisma/client";
import {publicSheets} from "../local-reader/course-key";
import {cityClubName} from "../local-reader/omaha-profile";
import {sheetRechecks} from "./outdoor-sheet-recheck";
import {outdoorProofFields} from "./outdoor-monitoring-proof";
import {latestOpeningPair,lostOpeningConfirmations,unstartedCalendarChecks} from "./outdoor-opening-proof";
import {tenForeOutdoorPair} from "./outdoor-tenfore-proof";
import {lakesideOutdoorPair} from "./outdoor-lakeside-proof";
import {outdoorVerificationWhere} from "./outdoor-verification-owner";

// These sites first showed only empty calendars. Keep verifying the
// ordinary production path until two observations confirm open times.
export async function dueOpeningChecks(db:Prisma.TransactionClient,ids:string[],restartIds:string[]=[]) {
  const restarts=await unstartedCalendarChecks(db,restartIds,new Date());
  if(!ids.length)return restarts;
  const rows=await db.$queryRaw<{id:string;name:string;url:string;cycle:number;incidentId:string;family:string;
    revision:number;incidentStatus:"RESOLVED"|"AUTO_INVESTIGATING"|"NEEDS_HUMAN";restart?:undefined}[]>`
    SELECT c.id,c.name,c."providerFamilyKey" family,c."detectedBookingUrl" url,i.cycle,i.id "incidentId",i.revision,i.status "incidentStatus"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    JOIN "CourseMonitoringStatus" m ON m."courseId"=c.id
    WHERE c.id=ANY(${ids}::text[]) AND c."isPublic" AND ((c."monitoringMode"='AUTOMATIC'
      AND (c."providerFamilyKey" IN ('QUICK18','TEEITUP') OR
        (c."providerFamilyKey"='CHRONOGOLF' AND c."bookingMetadata"->'requireCourseIdentity'='true'::jsonb))
      AND i.status='RESOLVED'
      AND c."bookingMetadata"->>'bookingBaseUrl'=c."detectedBookingUrl"
      AND c."automationEligibility"='ALLOWED' AND c."bookingMethod"='PUBLIC_ONLINE'
      AND EXISTS(SELECT FROM "CourseMonitoringEvent" e WHERE e."courseId"=c.id AND e."incidentId"=i.id
        AND e."evidenceUrl"=c."detectedBookingUrl" AND e.source='COURSE_SUPPORT_RESPONDER'
        AND e.audit->>'action'='verified_public_calendar' AND e.audit->>'cycle'=i.cycle::text))
      OR (c."monitoringMode"='LOCAL_READER_ONLY'
      AND (c."providerFamilyKey"='PUBLIC_SHEET' OR
        (c."providerFamilyKey"='GOLFNOW' AND c."detectedBookingUrl"=${publicSheets.lakeside.url}
          AND c."bookingMetadata"->>'facilityId'='15905'
          AND c."bookingMetadata"->>'bookingBaseUrl'=c."detectedBookingUrl")
        OR (c."providerFamilyKey"='TENFORE' AND i.status='RESOLVED'
        AND c."detectedBookingUrl" ~ '^https://fox[.]tenfore[.]golf/[a-z0-9-]+$'
        AND EXISTS(SELECT FROM "CourseMonitoringEvent" e WHERE e."courseId"=c.id AND e."incidentId"=i.id
          AND e."evidenceUrl"=c."detectedBookingUrl" AND e.source='COURSE_SUPPORT_RESPONDER'
          AND e.audit->>'action'='verify_dated_outdoor_sheet' AND e.audit->>'cycle'=i.cycle::text)))))
      AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT'
      AND c."activeAccessRecipeId" IS NULL
      AND ((m.state='HEALTHY' AND i.status='RESOLVED' AND i.resolution='MONITORING_RESTORED')
        OR (i."engineeringOnly" AND i.resolution IS NULL
          AND i."decisionAt" IS NULL AND i."failureClass"='READER_PARSER_MISSING'
          AND i."resolvedAt" IS NULL AND (
            (i.status='AUTO_INVESTIGATING' AND i."nextAttemptAt"<=(now() AT TIME ZONE 'UTC')
              AND m.state IN ('DEGRADED_RETRYING','AUTO_INVESTIGATING') AND i."humanReviewReason" IS NULL)
            OR (i.status='NEEDS_HUMAN' AND m.state='ENGINEERING_VERIFICATION_NEEDED'
              AND i."humanReviewReason"='AUTOMATION_STALLED' AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt"<=(now() AT TIME ZONE 'UTC'))
              AND ((c."providerFamilyKey"='PUBLIC_SHEET'
                AND (c."detectedBookingUrl" IN (${publicSheets.trailhead.url},${publicSheets.meadows.url}) OR
                  (c."detectedBookingUrl"=${publicSheets.papillion.url} AND i."bookingUrlSnapshot"=c."detectedBookingUrl")))
                OR (c."providerFamilyKey"='GOLFNOW' AND c."detectedBookingUrl"=${publicSheets.lakeside.url}
                  AND c."automationEligibility"='ALLOWED' AND i."bookingUrlSnapshot"=c."detectedBookingUrl"))))))
      AND i."activeBatchId" IS NULL AND i."activeRealSearchCount"=0
      AND (c."detectedBookingUrl"<>${publicSheets.papillion.url} OR
        (c.website='https://www.papillion.org/1088/Eagle-Tara-Golf-Courses'
          AND c.address='501 Eagle Hills Dr, Papillion, NE 68133, USA'
          AND (i.status='RESOLVED' OR i."bookingUrlSnapshot"=c."detectedBookingUrl")))
      AND i."decisionAt" IS NULL AND i."decisionActorId" IS NULL
      AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active
        AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
      AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
      AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
        AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (t.status IN ('ACTIVE','PAUSED') OR
          (t."trafficClass"='TEST' AND t."createdAt">(now() AT TIME ZONE 'UTC')-
            CASE WHEN i.status IN ('AUTO_INVESTIGATING','NEEDS_HUMAN') AND t."syntheticMultiCycle" AND t.status='CANCELLED'
              AND t."checkStatus"='STOPPED' THEN interval '1 hour' ELSE interval '24 hours' END AND
            (c."monitoringMode"='AUTOMATIC' OR t."createdAt">(now() AT TIME ZONE 'UTC')-interval '2 minutes' OR EXISTS (SELECT FROM "LocalReaderJob" j
              WHERE j."teeSearchId"=t.id AND j."courseId"=c.id AND j.result->>'readerVersion'=
                CASE WHEN c."providerFamilyKey"='TENFORE' THEN 'tenfore-rendered-v5'
                  WHEN j."courseKey"='lakeside' THEN 'public-sheet-v9'
                  WHEN j."courseKey"='papillion' THEN 'public-sheet-v10'
                  WHEN j."courseKey"='trailhead' THEN 'public-sheet-v7'
                  WHEN j."courseKey"='meadows' THEN 'public-sheet-v6' ELSE 'public-sheet-v2' END)))))
    ORDER BY c.id`;
  const allowed=rows.filter(c=>["TENFORE","QUICK18","TEEITUP"].includes(c.family) ||
    (c.family==="CHRONOGOLF" && !!cityClubName(c.url)) ||
    (c.family==="GOLFNOW" ? c.name===publicSheets.lakeside.name && c.url===publicSheets.lakeside.url :
      c.family==="PUBLIC_SHEET" && [publicSheets.meadows,publicSheets.trailhead,publicSheets.papillion]
        .some(s=>s.name===c.name && s.url===c.url)));
  // An older pair cannot retire a newer failed check. The planner and the
  // pre-write eligibility check both require the same two signed reads.
  const idsToCheck=allowed.filter(c=>c.family==="PUBLIC_SHEET" && c.incidentStatus==="RESOLVED").map(c=>c.id);
  const now=new Date();
  const {openingSearches}=await sheetRechecks(db,idsToCheck,now);
  const other=allowed.filter(c=>c.family!=="PUBLIC_SHEET" && c.incidentStatus==="RESOLVED");
  const verified=await currentOpeningSearches(db,other,now);
  const searches=new Map([...openingSearches,...verified]);
  const lost=await lostOpeningConfirmations(db,searches,now);
  return [...restarts,...allowed.filter(c=>!searches.has(c.id) || lost.has(c.id))];
}

// Select before checking outcomes. Filtering the history to matches first
// could silently retire a reopened course on two old successes. The reporter
// uses the same search binding for dated browser calendars as the planner.
export async function currentOpeningSearches(db:Prisma.TransactionClient,
  other:readonly {id:string;name:string;family:string;url:string}[],now:Date) {
  const verified=new Map<string,string>();
  if(other.length) {
    const candidates=await db.course.findMany({where:{id:{in:other.map(c=>c.id)}},select:{
      id:true,name:true,providerFamilyKey:true,detectedBookingUrl:true,monitoringMode:true,
      supportIncident:{select:{resolvedAt:true}},monitoringStatus:{select:{lastFailureAt:true}},
      probes:{where:{teeSearch:{mode:"OUTDOOR"}},orderBy:[{observedAt:"desc"},{id:"desc"}],take:3,
        select:{...outdoorProofFields,courseId:true,offeringId:true,runtimeVersion:true,observedAt:true,outcome:true,message:true}}}});
    const searches=await db.teeSearch.findMany({where:{...outdoorVerificationWhere,
      id:{in:candidates.flatMap(c=>c.probes.length?[c.probes[0].teeSearchId]:[])},
      status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,emailDeliveries:{none:{}},players:2},
      select:{id:true,date:true,createdAt:true,preferences:{where:{offering:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}},
        select:{courseId:true,offeringId:true}}}});
    for(const c of candidates) {
      const latest=c.probes[0],resolved=c.supportIncident?.resolvedAt,source=other.find(row=>row.id===c.id);
      if(!source || !latest?.runtimeVersion || !resolved || latest.observedAt<resolved)continue;
      if(source.family==="GOLFNOW" && (c.name!==source.name || c.detectedBookingUrl!==source.url ||
          c.providerFamilyKey!==source.family || c.monitoringMode!=="LOCAL_READER_ONLY"))continue;
      const search=searches.find(s=>s.id===latest.teeSearchId);
      const offeringId=search?.preferences.find(o=>o.courseId===c.id)?.offeringId;
      if(!search || !offeringId || +search.createdAt<+resolved-15*60000)continue;
      const target={courseId:c.id,offeringId,searchId:search.id,runtime:latest.runtimeVersion,
        day:search.date.toISOString().slice(0,10),createdAt:search.createdAt,now};
      const pair=latestOpeningPair(c.probes,target);
      if(!pair || pair.some(p=>Date.parse((p.rawSummary as {providerObservedAt:string}).providerObservedAt)
          <=Math.max(+(c.monitoringStatus?.lastFailureAt??0),+now-30*86400000)))continue;
      const valid=source.family==="GOLFNOW"
        ? await lakesideOutdoorPair(db,{...target,name:source.name,url:source.url},pair)
        : source.family==="TENFORE"
          ? await tenForeOutdoorPair(db,c.id,offeringId,source.url,search.id,target.runtime,search.createdAt)
          : pair.every(p=>(p.rawSummary as {providerExecution:string}).providerExecution==="RUNNABLE_PROVIDER_CHECK");
      if(valid)verified.set(c.id,search.id);
    }
  }
  return verified;
}
