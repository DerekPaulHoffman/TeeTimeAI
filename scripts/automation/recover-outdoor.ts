import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { checkParkedSources, reserveParkedSourceSlot } from "@/lib/automation/outdoor-parked-source";
import { checkOutdoorSeasons } from "@/lib/automation/outdoor-season-review";
import { detachedCpsReview } from "@/lib/automation/outdoor-cps-calendar";
import { municipalCalendarReview, municipalDeferralReason } from "@/lib/automation/outdoor-municipal-calendar";
import { municipalCheck, signedMunicipalBarrier, type MunicipalCheck } from "@/lib/automation/outdoor-municipal-barrier";
import { outdoorProofFields } from "@/lib/automation/outdoor-monitoring-proof";
import { tenForeReopening } from "@/lib/automation/outdoor-tenfore-reopening";
import { scheduledTenForeNotices } from "@/lib/automation/outdoor-tenfore-notice";
import { tenForeOutdoorPair } from "@/lib/automation/outdoor-tenfore-proof";
import { reconfirmLegacyOutdoorReaders } from "@/lib/automation/outdoor-reader-reconfirmation";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { sourceWatchPlan, type WatchPlan } from "@/lib/automation/outdoor-watch";
import { outdoorProofVersion } from "@/lib/automation/responder-progress";
import { openingCheckFingerprint, openingCheckRetryDelay, openingReaderBarrier, partitionOutdoorChecks, pendingCpsAttempt, readerCandidate, scheduledOutdoorSearch } from "@/lib/automation/outdoor-recovery";
import { prisma } from "@/lib/prisma";
import { preferredSourceFinding, changedOutdoorSource, unchangedOutdoorSource, recordSourceReview, sourceReviewResult, isolateOutdoorFailures, outdoorFinding, chooseOutdoorWork, repeatOutdoorProof, outdoorRetryDelay, type Attempt, type Review } from "@/lib/automation/outdoor-recovery";
import {deferredSourceSchedule,dueReaderRefreshes,planScheduledSources,sourceObservation,sourceWatchSnapshot,type SourceEvidence} from "@/lib/automation/outdoor-source-evidence";
import manifest from "../../tools/local-chrome-reader/manifest.json";
import {dueCityLayoutReview,inspectDirectories,lateDirectoryNotices,sourceConfirmationGroup} from "@/lib/automation/outdoor-directory-recovery";
import {createAddressPinnedPublicFetch} from "@/lib/automation/search-monitoring-discovery";
import {directoryFor} from "@/lib/local-reader/outdoor-directory";
import {reviewedPublicCalendar} from "@/lib/automation/outdoor-public-calendar";
import {currentOpeningSearches,dueOpeningChecks} from "@/lib/automation/outdoor-opening-check";
import {alternateOpeningDay} from "@/lib/automation/outdoor-lakeside-proof";
import {cityCalendarRechecks,cityCalendarSweep,cityContact,cityPrimaryDate,cityReleaseToday,cityReleaseDeadline,deferredCityTickets,
  readCityAlternate,reviewCityAlternates,retryCityHandoff,saveCityObservation,signedCityConflicts,isolateSignedCityRetry,
  type CityAlternateReview,type CityTicket} from "@/lib/automation/outdoor-city-calendar";
import {confirmScheduledOpenings,openingMarkerId,openingProofId} from "@/lib/automation/outdoor-opening-proof";
import {interruptedOutdoorChecks} from "@/lib/automation/outdoor-interrupted-checks";
import {reviewLateReaderUpdate} from "@/lib/automation/outdoor-reader-update";
import {outdoorVerificationWhere,retireUnstartedOutdoorTest} from "@/lib/automation/outdoor-verification-owner";
import {monitoringPair} from "@/lib/automation/monitoring-pairs";
import {balloonFiestaSource,checkOutdoorSource,countyPortal,countyPortalSweep,publicPlayGuide} from "@/lib/automation/outdoor-followup";
import {countyRosterReview} from "@/lib/automation/outdoor-county-roster";
import {clubReview,clubDeferralReason} from "@/lib/automation/outdoor-club-admission";
import {currentOutdoorReviews,currentSourceKey,sourceReviewKey} from "@/lib/automation/outdoor-current-reviews";
import {calendarBuild,calendarVersion,outdoorReviewStrategy} from "@/lib/automation/outdoor-review-strategy";
import {inspectOutdoorPlaceIdentity} from "@/lib/automation/outdoor-place-identity";
import {recoverDirectoryWebsite} from "@/lib/automation/outdoor-directory-website";
import {noteefyRechecks,noteefyNotice,readerResultTime,type NoteefyNotice} from "@/lib/automation/outdoor-noteefy-recheck";
import {cpsCheck,cpsTimeout,returningCpsCalendars,reconcileCpsTimeout,readCpsBarrier,saveCorroboratedWebsite,type CpsCheck,type CpsTimeout} from "@/lib/automation/outdoor-source-repair";

const dir = join(process.env.USERPROFILE!, ".codex","automations","tee-time-spot-course-support-responder");
const read = (file:string) => readFileSync(join(dir,file),"utf8");
const enabled = () => /^status = "ACTIVE"\r?$/m.test(read("automation.toml"));
const file = "outdoor-recovery-results.json";
const apply = process.argv.includes("--apply");

async function main() {
  if (!enabled() || process.argv.slice(2).some(arg=>arg!=="--apply")) return;
  const ids:string[] = JSON.parse(read("outdoor-recovery-ids.json"));
  const roster:string[] = JSON.parse(read("outdoor-ids.json"));
  if(!Array.isArray(roster) || roster.length>100 || new Set(roster).size!==roster.length ||
      roster.some(id=>typeof id!=="string" || !/^c[a-z0-9]{20,32}$/.test(id)))throw Error("Invalid outdoor roster");
  if (!Array.isArray(ids) || ids.length>100 || ids.some(id=>!/^c[a-z0-9]{20,32}$/.test(id)||!roster.includes(id))) throw Error("Invalid outdoor list");
  const report:Review[]=JSON.parse(read("outdoor-sources.json"));
  const leads=[...currentOutdoorReviews(report.filter(r=>ids.includes(r.id))).leads.keys()];
  const prior:Record<string,Attempt>=existsSync(join(dir,file))?JSON.parse(read(file)):{};
  const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8",windowsHide:true,timeout:10000}).trim();
  const runtime=apply ? git("rev-parse","HEAD") : "";
  if (apply) {
    const release=await (await fetch("https://teetimespot.com/api/local-reader/release",
      {redirect:"error",signal:AbortSignal.timeout(12000)})).json();
    if (release.commit!==runtime || release.version!==manifest.version ||
        git("status","--porcelain") || !process.env.AUTOMATION_API_KEY) throw Error("Awaiting clean production runtime");
    const session=await prisma.localReaderAgent.findFirst({where:{lastSeenAt:{gt:new Date(Date.now()-120000)},
      buildId:"chrome-extension-"+manifest.version},select:{deviceId:true}});
    const active=()=>prisma.teeSearch.count({where:{trafficClass:"TEST",mode:"OUTDOOR",syntheticMultiCycle:true,
      status:"ACTIVE",user:{clerkUserId:"synthetic-outdoor-verification-v1"}}});
    let pending=await active();
    if(session && pending===1 && process.env.SCHEDULED_VERIFICATION==="1") {
      const retired=await prisma.$transaction(tx=>retireUnstartedOutdoorTest(tx,
        ()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain")),
        {isolationLevel:"Serializable",timeout:8000}).catch(()=>false);
      if(retired) {
        console.log("Stopped one expired outdoor test that never launched.");
        pending=await active();
      }
    }
    if (!session || pending) {
      if(process.env.SCHEDULED_VERIFICATION==="1") {
        const plan=await deferredSourceSchedule(prisma,new Date(),runtime).catch(()=>null);
        if(plan && enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"))
          await prisma.automationRun.createMany({skipDuplicates:true,data:[plan]})
            .catch(()=>console.warn("Could not retain unfinished source reviews."));
      }
      if (!session) throw Error("Awaiting current reader");
      console.log({eligible:0,deferred:"Outdoor verification in progress"});
      return;
    }
  }
  if(apply && process.env.SCHEDULED_VERIFICATION==="1") {
    await confirmScheduledOpenings(prisma,runtime,roster,()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"))
      .catch(()=>console.warn("Scheduled opening proof will be checked on the next rotation."));
    await reconfirmLegacyOutdoorReaders(prisma,runtime,()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"))
      .catch(()=>console.warn("Detached reader reconfirmation deferred."));
  }
  const courses=await prisma.$queryRaw<{id:string;name:string;website:string|null;address:string|null;cycle:number;revision:number;
    incidentId:string;incidentStatus:string;family:string;detectedBookingUrl:string|null;lateRead:boolean;noteefyChallenge:boolean;
    incidentUpdatedAt:Date;directoryEligible:boolean;outdoor:string|null;notice:string|null;club:string|null;
    googlePlaceId:string|null;updatedAt:Date;latitude:number;longitude:number;identityReview:boolean;ct:boolean}[]>`
    SELECT c.id,c.name,c.website,c.address,i.cycle,i.revision,i.id AS "incidentId",i.status::text AS "incidentStatus",
      (c."providerFamilyKey"='NOTEEFY' AND i."failureClass"='CHALLENGE' AND i."engineeringOnly"
        AND i.status='NEEDS_HUMAN' AND i."humanReviewReason"='AUTOMATION_STALLED'
        AND i.kind='READER_CANDIDATE' AND EXISTS (
          SELECT FROM "CourseMonitoringEvent" e WHERE e."courseId"=c.id AND e."incidentId"=i.id
            AND e.source='COURSE_SUPPORT_RESPONDER' AND e."evidenceUrl"=c."detectedBookingUrl"
            AND e.audit->>'action'='verify_dated_outdoor_sheet' AND e.audit->>'cycle'=(i.cycle-1)::text)) AS "noteefyChallenge",
      c."providerFamilyKey" family,c."detectedBookingUrl",reopening.outdoor,reopening.notice,shared.club,
      i."updatedAt" AS "incidentUpdatedAt",
      (i.status='NEEDS_HUMAN' AND c."providerFamilyKey"='SOURCE_MISSING' AND c."detectedBookingUrl" IS NULL
        AND c."activeAccessRecipeId" IS NULL AND i."decisionActorId" IS NULL AND i."resolvedAt" IS NULL
        AND i."failureClass" IN ('MISSING_SOURCE','MISSING_METADATA')
        AND i."humanReviewReason" IN ('SOURCE_UNVERIFIED','AUTOMATION_STALLED')) AS "directoryEligible",
      c."googlePlaceId",c."updatedAt",c.latitude,c.longitude,coalesce(c."stateCode"='CT',c.address like '%, CT %',false) as ct,
      (i.status='NEEDS_HUMAN' AND c."providerFamilyKey"='SOURCE_MISSING' AND c."detectedBookingUrl" IS NULL
        AND i."failureClass" IN ('MISSING_SOURCE','MISSING_METADATA')
        AND i."humanReviewReason" IN ('SOURCE_UNVERIFIED','AUTOMATION_STALLED','OTHER_TECHNICAL_LIMITATION')) AS "identityReview",
      EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."courseId"=c.id AND j.purpose='COURSE_VERIFICATION'
        AND j.status='COMPLETED' AND j."deviceId" IS NOT NULL AND j."teeSearchId" IS NULL
        AND j.players=2
        AND (c."providerFamilyKey"<>'SOURCE_MISSING' OR (j."createdAt">c."updatedAt"
          AND j."resultExpiresAt">now() AND j.result->>'status'='AVAILABLE'))
        AND j."completedAt" > (now() AT TIME ZONE 'UTC') - interval '1 hour'
        AND j.result->>'status' IN ('AVAILABLE','NO_AVAILABILITY')) AS "lateRead"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    ${tenForeReopening(process.env.SCHEDULED_VERIFICATION==="1",true)}
    CROSS JOIN LATERAL (SELECT ${clubReview(apply && process.env.SCHEDULED_VERIFICATION==="1")} AS club OFFSET 0) shared
    WHERE (c.id=ANY(${ids}::text[]) OR reopening.outdoor IS NOT NULL OR shared.club IS NOT NULL OR
      ${countyRosterReview(process.env.SCHEDULED_VERIFICATION==="1",roster)} OR
      ${detachedCpsReview(process.env.SCHEDULED_VERIFICATION==="1")} OR
      ${municipalCalendarReview(process.env.SCHEDULED_VERIFICATION==="1")})
    AND c."isPublic" AND i.resolution IS NULL AND i."decisionAt" IS NULL
    AND i."activeBatchId" IS NULL AND i."activeRealSearchCount"=0
    AND ((i.status='NEEDS_HUMAN' AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt"<=now()
      OR (${currentSourceKey}=ANY(${leads}::text[]) AND c."providerFamilyKey"='SOURCE_MISSING'
        AND c."detectedBookingUrl" IS NULL AND i."humanReviewReason"='AUTOMATION_STALLED'
        AND i."failureClass" IN ('MISSING_SOURCE','MISSING_METADATA'))))
      OR (i.status='AUTO_INVESTIGATING' AND i."nextAttemptAt"<=now()))
    AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
    AND (reopening.outdoor IS NOT NULL OR shared.club IS NOT NULL OR NOT EXISTS
      (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR'))
    AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
      WHERE p."courseId"=c.id AND t.status IN ('ACTIVE','PAUSED'))
    AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
      AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
  `;
  const openings=await dueOpeningChecks(prisma,ids,apply && process.env.SCHEDULED_VERIFICATION==="1"?roster:[]);
  const plannedAt = new Date();
  // Missing/stale discovery cannot supply a link. Still run independent
  // discovery against the current course, without reusing the expired URLs.
  const currentReports=currentOutdoorReviews(report,+plannedAt).reviews;
  const research=courses.map(c=>currentReports.get(sourceReviewKey(c)) ??
    {id:c.id,version:4,cycle:c.cycle,reason:"RESEARCH_REQUIRED",urls:[],checked:plannedAt.toISOString()});
  const late=await lateDirectoryNotices(prisma,courses,prior,plannedAt,
    apply && process.env.SCHEDULED_VERIFICATION==="1" ? createAddressPinnedPublicFetch() : undefined)
    .catch(()=>new Map<string,never>());
  const proposed: WatchPlan[] = [];
  if(apply && process.env.SCHEDULED_VERIFICATION==="1") {
    proposed.push(...await scheduledTenForeNotices(prisma,courses,plannedAt,runtime,
      ()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"))
      .catch(()=>{console.warn("Outdoor reader notice unavailable. Keeping the existing cooldown.");return [];}));
  }
  const deferred:{id:string;name:string;fingerprint:string;ct:boolean;next:number}[]=[];
  const notices:NoteefyNotice[]=[];
  const noteefy=await noteefyRechecks(prisma,process.env.SCHEDULED_VERIFICATION==="1" ?
    courses.filter(c=>c.noteefyChallenge).map(c=>c.id):[],plannedAt,undefined,notices).catch(()=>{
      console.warn("Could not verify prior reader evidence. Deferring Noteefy checks.");
      return new Map<string,never>();
    });
  // A result may arrive after the verifier returned. Reconstruct only the
  // remaining cooldown on the latest signed job. Never launch a second tab.
  if(notices.length && apply && enabled() && runtime===git("rev-parse","HEAD")) {
    const data=notices.flatMap(({watch,source})=>{
      const venue=courses.find(c=>c.id===watch.courseId && c.cycle===watch.cycle &&
        c.revision===watch.revision && c.incidentId===watch.incidentId && c.detectedBookingUrl===source.url);
      const record=venue && sourceObservation(venue,source,watch.checked,watch.next,runtime);
      if(!record)return [];
      proposed.push(watch);
      return [record];
    });
    if(data.length)await prisma.automationRun.createMany({skipDuplicates:true,data})
      .catch(()=>console.warn("Could not save signed calendar notices. Existing deadlines still apply."));
  }
  // Give a completed preflight its remaining lifetime instead of resetting
  // the same job when another rotation starts. A stale local marker or an
  // unrelated success in the last hour cannot bypass the retry interval.
  const {returning,unread,selectionPrior}=await returningCpsCalendars(prisma,
    apply && process.env.SCHEDULED_VERIFICATION==="1" ? courses : [],prior,plannedAt);
  const candidates=chooseOutdoorWork(courses.filter(c=>!c.notice && !unread.has(c.id) && !openings.some(o=>o.id===c.id) &&
    (!c.noteefyChallenge || noteefy.has(c.id))).map(c=>({...c,
    strategyVersion:outdoorReviewStrategy(c,prior[c.id],noteefy.has(c.id)),
    priority:returning.has(c.id)?-10:directoryFor(c)?-8:reviewedPublicCalendar(c)?-7:countyPortal(c)?-6:
    c.family==="TENFORE"?-5:(!c.website || ["www.tucsonestates.com","www.greensatlakeside.apartments",
      "firstteegreatercharlotte.org"].includes(URL.canParse(c.website)?new URL(c.website).hostname:""))?-4:undefined})),research,selectionPrior,calendarBuild,+plannedAt,(id,attempt,next)=>{
      const c=courses.find(row=>row.id===id);
      if(!c || c.outdoor) return;
      const row=sourceWatchPlan({courseId:id,incidentId:c.incidentId,cycle:c.cycle,revision:c.revision,
        reason:attempt.outcome,checked:attempt.checked,next},+plannedAt);
      if(row) proposed.push(row);
      if(!c.lateRead && c.incidentStatus==="NEEDS_HUMAN" && (late.has(id) || row || attempt.pendingCps))
        deferred.push({id,name:c.name,fingerprint:attempt.fingerprint,ct:c.ct,next:late.has(id)?attempt.checked:next});
    });
  const {review,work}=process.env.SCHEDULED_VERIFICATION==="1"
    ? await planScheduledSources(prisma,candidates,proposed,courses,report,prior,calendarBuild,+plannedAt)
    : {review:null,work:candidates};
  const watches=review ? [...review.verified.values()] : [];
  // Only unchanged, deferred courses can reconcile a late signed reply.
  // A new lead, assignment or successful read keeps its ordinary priority.
  const arrived=new Map<string,Extract<Awaited<ReturnType<typeof reconcileCpsTimeout>>,{state:"observed"}>>();
  if(review) for(const c of deferred) {
    const previous=review.attempts[c.id];
    if(!previous?.pendingCps)continue;
    const pending=cpsTimeout.safeParse(previous?.pendingCps);
    if(!pending.success || pending.data.since>+plannedAt || +plannedAt-pending.data.since>15*60000 ||
        (previous.outcome!=="READER_UNCONFIRMED" && !review.verified.has(c.id))) continue;
    const venue=courses.find(row=>row.id===c.id);
    const result=venue && await reconcileCpsTimeout(prisma,venue,pending.data,new Date(pending.data.since))
      .catch(()=>undefined);
    if(result?.state==="observed" && result.checked>previous.checked) arrived.set(c.id,result);
  }
  const confirmations=review ? deferred.filter(c=>late.has(c.id) || arrived.has(c.id) || review.due.has(c.id)) : [];
  const alternate=new Map<string,string>();
  if(apply && process.env.SCHEDULED_VERIFICATION==="1") {
    for(const c of openings.filter(row=>row.family==="GOLFNOW" && row.incidentStatus==="NEEDS_HUMAN")) {
      const plan=await alternateOpeningDay(prisma,c,plannedAt).catch(()=>"defer" as const);
      if(plan)alternate.set(c.id,plan==="defer"?plan:plan.observedAt);
    }
  }
  const follow=openings.filter(c=>alternate.get(c.id)!=="defer").map(c=>({...c,reason:"awaiting_openings",
    fingerprint:openingCheckFingerprint(c,calendarVersion)+(alternate.has(c.id)?"|alternate-day":"")}))
    .filter(c=>(prior[c.id]?.fingerprint!==c.fingerprint && prior[c.id]?.outcome!=="READER_ACCESS_CHALLENGE") ||
      Date.now()-prior[c.id].checked>=openingCheckRetryDelay(prior[c.id].outcome));
  // Give failed preflight checks an hour to recover before looking
  // for more links. Do not let a duplicate work item bypass its cooldown.
  const repairs=follow.filter(c=>c.incidentStatus!=="RESOLVED");
  // A scheduled diagnostic on another day must never move a sibling's date.
  const restartZone=repairs[0]?.restart?.timeZone;
  const group=repairs.length?(alternate.has(repairs[0].id)?repairs.slice(0,1):
    repairs.filter(c=>!alternate.has(c.id) && c.restart?.timeZone===restartZone).slice(0,5)):
    follow.length && !work.length?follow.slice(0,5):work.filter((c,i)=>c.rank===work[0].rank &&
    work.findIndex(v=>v.name===c.name)===i).slice(0,5);
  // Consume short-lived replies before another browser launch can outlast
  // them. This database-only pass returns immediately to the rotation.
  const refreshes=!arrived.size && !group.length && process.env.SCHEDULED_VERIFICATION==="1"
    ? await dueReaderRefreshes(prisma,watches,courses,review?.attempts??prior,+plannedAt)
      .catch(()=>{console.warn("Reader refresh deferred to the normal check.");return [];}) : [];
  // Use idle capacity only. Never reset a city cooldown for a release or
  // turn the new layout check into another request to a denied endpoint.
  const layout=review && !group.length && !confirmations.length && !refreshes.length && !arrived.size
    ? await dueCityLayoutReview(prisma,courses,review,plannedAt).catch(()=>new Set<string>()) : null;
  if(layout?.size)confirmations.push(...deferred.filter(c=>layout.has(c.id)));
  const confirming=arrived.size>0 || (!group.length && !refreshes.length && confirmations.length>0);
  const selected=arrived.size ? confirmations.filter(c=>arrived.has(c.id)) :
    confirming ? sourceConfirmationGroup(confirmations,courses)
    : refreshes.length ? refreshes : isolateOutdoorFailures<(typeof group)[number]>(
      repairs.length || !work.length ? group : isolateSignedCityRetry<(typeof group)[number]>(group,prior),prior);
  const scheduled=apply && process.env.SCHEDULED_VERIFICATION==="1" && !arrived.size && enabled();
  // Only an ordinary nationwide research item may yield the fifth slot.
  // Repairs, reader replies, renewals and grouped confirmations stay intact.
  const reserve=scheduled && !confirming && !refreshes.length && !repairs.length &&
    await reserveParkedSourceSlot(prisma,selected,work).catch(()=>false);
  const picks=reserve ? selected.slice(0,-1) : selected;
  console.log({apply,eligible:work.length+follow.length+confirmations.length+refreshes.length,confirming,selected:picks.map(c=>c.name)});
  if(!apply||!enabled()) return;
  if(process.env.SCHEDULED_VERIFICATION==="1") {
    // Save only the actual scheduler's deferred work. A missing/stale snapshot
    // puts responsibility back in the incident queue, without hiding failures.
    const snapshot=sourceWatchSnapshot(review,plannedAt,picks.length>0,runtime);
    if(snapshot)await prisma.automationRun.createMany({skipDuplicates:true,data:[snapshot]})
      .catch(()=>console.warn("Source check schedule unavailable. Continuing verification."));
  }
  const checkParked=async()=>{
    if(scheduled && picks.length<5)
      await checkParkedSources(prisma,runtime,()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"),
        selected.map(c=>c.id)).catch(()=>console.warn("Parked course source check deferred."));
  };
  const before=new Date();
  const accessChecks=new Map<string,CpsCheck|CpsTimeout|MunicipalCheck|null>();
  const blockedSheets=new Set<string>();
  const cityTickets:CityTicket[]=[];
  const cityRechecks=cityCalendarRechecks();
  const cityWaiting=new Set<string>();
  const conflicts=signedCityConflicts();
  const municipalDeferrals=new Map<string,ReturnType<typeof municipalDeferralReason>>();
  const clubDeferrals=new Map<string,ReturnType<typeof clubDeferralReason>>();
  const run = (batch:{id:string;name:string}[],reconfirm=false) => new Promise<string|null>((resolve,reject)=>{
    const receipts:unknown[]=[];
    const dispatched=!reconfirm && scheduled ? cityTickets.filter(row=>batch.some(c=>c.id===row.id)) : [];
    const verificationEnv={...process.env};
    delete verificationEnv.GOOGLE_PLACES_API_KEY;
    const timeouts=scheduled && !reconfirm && !confirming
      ? batch.flatMap(row=>returning.get(row.id)??[]) : [];
    const child=spawn(process.execPath,["--import","tsx","scripts/automation/verify-outdoor.ts",
      "--responder","--rotation","--apply",...batch.map(c=>c.name)],{windowsHide:true,stdio:["inherit","inherit","inherit","ipc"],
      env:{...verificationEnv,OUTDOOR_RECOVERY_IDS:batch.map(c=>c.id).join(","),
        OUTDOOR_CITY_REVIEWS:dispatched.length?JSON.stringify(dispatched):"",
        OUTDOOR_CPS_TIMEOUTS:timeouts.length?JSON.stringify(timeouts):"",
        OUTDOOR_OPENING_RELEASE:!reconfirm && scheduled ? runtime : "",
        OUTDOOR_ALTERNATE_OPENING:!reconfirm && scheduled && !confirming && batch.length===1
          ? alternate.get(batch[0].id)??"" : "",
        OUTDOOR_NOTEEFY_RECHECK:reconfirm?"":batch.filter(c=>noteefy.has(c.id)).map(c=>c.id).join(","),
        OUTDOOR_INTERRUPTED_RELEASE:reconfirm?runtime:""}});
    child.once("error",reject);
    child.on("message",message=>{
      if(scheduled && !reconfirm && !confirming && conflicts.receive(message,batch,courses,new Date()))return;
      if(cityRechecks.receive(message,dispatched,new Date()))return;
      if(message && typeof message==="object" && "type" in message && message.type==="club-calendar-deferred") {
        for(const {id} of batch) {
          const venue=courses.find(v=>v.id===id);
          const reason=venue && clubDeferralReason(message,venue);
          if(reason)clubDeferrals.set(id,clubDeferrals.has(id)?null:reason);
        }
        return;
      }
      if(message && typeof message==="object" && "type" in message && message.type==="municipal-calendar-deferred") {
        for(const {id} of batch) {
          const venue=courses.find(v=>v.id===id);
          const reason=venue && municipalDeferralReason(message,venue);
          if(reason) municipalDeferrals.set(id,municipalDeferrals.has(id)?null:reason);
        }
        return;
      }
      if(message && typeof message==="object" && "type" in message && message.type==="public-sheet-blocked" &&
          "courseId" in message && typeof message.courseId==="string" && batch.some(v=>v.id===message.courseId) &&
          follow.some(v=>v.id===message.courseId && openingReaderBarrier(v))) {
        blockedSheets.add(message.courseId);
        return;
      }
      const check=cpsCheck.or(cpsTimeout).or(municipalCheck).safeParse(message);
      if(check.success && batch.some(v=>v.id===check.data.courseId)) {
        const id=check.data.courseId;
        accessChecks.set(id,accessChecks.has(id)?null:check.data);
      } else if(receipts.length<2) receipts.push(message);
    });
    child.once("close",(code,signal)=>signal?reject(Error("Verification interrupted")):
      code===0?resolve(scheduledOutdoorSearch(receipts,code)):reject(Error("Verification did not complete")));
  });
  // A shared calendar or a non-golf listing cannot prove course identity.
  if(!picks.length) {
    if(process.env.SCHEDULED_VERIFICATION==="1") {
      await checkParked();
      await checkOutdoorSeasons(prisma,runtime,()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"))
        .catch(()=>console.warn("Course season review deferred."));
    }
    // No writes to the recovery ledger or credit for a new repair. This
    // separate pass replaces interrupted evidence for already closed cases.
    if(!scheduled || !enabled()) return;
    const batch=await interruptedOutdoorChecks(prisma);
    if(!batch.length) {
      await reviewLateReaderUpdate(prisma,runtime,()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"));
      return;
    }
    if(!enabled() || git("rev-parse","HEAD")!==runtime || git("status","--porcelain"))return;
    console.log({recheckingAfterRelease:batch.map(c=>c.name)});
    const id=await run(batch,true);
    if(!id)return;
    const result=await prisma.teeSearch.findFirstOrThrow({where:{...outdoorVerificationWhere,id,createdAt:{gte:before},
      status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,emailDeliveries:{none:{}}},
      select:{createdAt:true,probes:{select:{...outdoorProofFields,courseId:true,offeringId:true,observedAt:true,
        message:true,outcome:true,runtimeVersion:true},orderBy:[{observedAt:"desc"},{id:"desc"}]}}});
    const now=new Date();
    for(const c of batch) {
      const [b,a]=result.probes.filter(p=>p.courseId===c.id).map(p=>({...p,mode:"OUTDOOR" as const,week:null}));
      const pair=a && b && b.runtimeVersion===runtime && monitoringPair(a,b,now);
      console.log({course:c.name,confirmedAfterRelease:!!pair && pair.first>result.createdAt});
    }
    return;
  }
  // A failed home page says nothing about a separately verified booking
  // calendar. Never let the source cooldown intercept its scheduled check.
  const {direct,research:actionable}=partitionOutdoorChecks(
    picks.filter(c=>!(/\bFootGolf\b/i.test(c.name))),follow,confirming);
  const evidence=new Map<string,SourceEvidence>();
  // Reconcile late signed findings during idle sweeps only. This path must
  // never enqueue a second directory job or launch a test search.
  const directory=await inspectDirectories(prisma,courses.filter(c=>actionable.some(a=>a.id===c.id) &&
    !(confirming && (late.has(c.id) || arrived.has(c.id)))),evidence,layout?.size?"browser-only":undefined);
  // Date one server observation once. The signed reader claim has its own
  // timestamp and remains mandatory for each eligible course in this group.
  const directoryCheckedAt=Date.now();
  const sources=new Map<string,string>();
  const lookupVenue=async(venue:(typeof courses)[number])=> {
    if(!venue.address) return false;
    return !!await prisma.course.findFirst({where:{id:{not:venue.id},name:venue.name,address:venue.address,
      website:{not:null},isPublic:true,offerings:{some:{kind:"OUTDOOR",active:true,publicAccessStatus:"PUBLIC"},
        none:{kind:{not:"OUTDOOR"},active:true}}},select:{id:true}});
  };
  let runnable=[...direct];
  const countyRead=countyPortalSweep();
  const citySweep=cityCalendarSweep();
  const secondDates:CityAlternateReview[]=[];
  const reviewWindows=new Map<string,Pick<CityTicket,"checked"|"next">>();
  const incompleteDates=new Map<string,number|undefined>();
  const inspectSource=(venue:(typeof courses)[number])=>checkOutdoorSource(venue,()=>lookupVenue(venue),
    {countyRead,observe:source=>evidence.set(venue.id,source),
      unavailable:stage=>console.warn("Public source unconfirmed",stage)}).catch(()=>"SOURCE_UNAVAILABLE");
  for(const c of actionable) {
    const previous=review?.attempts[c.id]??prior[c.id], venue=courses.find(v=>v.id===c.id);
    if(confirming && arrived.has(c.id))continue;
    if(venue?.outdoor) {
      if(!confirming) runnable.push(c);
      continue;
    }
    const cached=confirming && late.get(c.id);
    if(cached) {
      evidence.set(c.id,cached);
      directory.set(c.id,cached.reason);
    }
    const notice=evidence.get(c.id);
    if(scheduled && venue && notice?.kind==="directoryAccessNotice" &&
        await recoverDirectoryWebsite(prisma,venue,notice,previous,
          ()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"),async proof=>{
            const contact=await cityContact(prisma,venue);
            if(!contact)return;
            const place={...venue,...contact};
            type Read=Awaited<ReturnType<typeof citySweep>>;
            const record=async(found:Read,first?:Extract<Read,{status:"NO_OPENINGS"}>)=>{
              const emptyDay=first?.day;
              evidence.set(c.id,{...notice,calendar:{day:found.day,status:found.status,
                ...(first?{emptyDay:first.day,firstReason:first.reason}:{}),
                ...(found.status==="NO_OPENINGS"?{reason:found.reason}:{})}});
              if(found.status!=="OPENINGS")return;
              // Up to eight reviews can share a directory. Only five can
              // start checks. Leave overflow due for the next rotation.
              cityWaiting.add(c.id);
              if(runnable.length>=5 || runnable.some(pick=>pick.name===c.name) || !enabled() ||
                  git("rev-parse","HEAD")!==runtime || git("status","--porcelain"))return;
              const ticket={...proof,id:c.id,incidentId:venue.incidentId,cycle:venue.cycle,revision:venue.revision,
                day:found.day,...(emptyDay?{emptyDay}:{}),readAt:Date.now(),
                facility:found.facility,providerCourse:found.providerCourse};
              if(!await saveCityObservation(prisma,ticket,venue.updatedAt,runtime,new Date()))return;
              cityWaiting.delete(c.id);
              cityTickets.push(ticket);
              runnable.push(c);
            };
            const now=new Date(),cityDate=cityPrimaryDate(now,contact);
            if(!cityDate) {
              const opens=cityReleaseToday(now,contact);
              if(opens!==undefined) {
                reviewWindows.set(c.id,proof);
                incompleteDates.set(c.id,opens);
              }
              return;
            }
            const primary=await citySweep(place,cityDate);
            await record(primary);
            if("timedOut" in primary && primary.timedOut) {
              reviewWindows.set(c.id,proof);
              incompleteDates.set(c.id,undefined);
            }
            if(primary.status==="NO_OPENINGS") {
              reviewWindows.set(c.id,proof);
              secondDates.push({id:c.id,emptyDay:primary.day,contact,read:async signal=>{
                const next=await readCityAlternate(citySweep,place,contact,primary,new Date(),signal);
                if(next?.status==="OPENINGS" || next?.status==="NO_OPENINGS")await record(next,primary);
                return next?.status;
              }});
            }
          }).catch(()=>{
            console.warn("Alternate course website unconfirmed",venue.name);
            return false;
          })) {
      evidence.delete(c.id);
      directory.delete(c.id);
      sources.set(c.id,"MATCHING_OFFICIAL_WEBSITE");
      continue;
    }
    if(notice?.kind==="directory" || notice?.kind==="directoryDenied" || notice?.kind==="directoryAccessNotice" || notice?.kind==="directoryProbe") {
      sources.set(c.id,notice.reason);
      continue;
    }
    // A shared-source refresh must not turn a missing reply into a separate
    // fetch of every old course URL. Changed links return to normal review.
    if(confirming && venue?.directoryEligible && directoryFor(venue)==="omaha" && directory.has(c.id)) {
      sources.set(c.id,directory.get(c.id)!);
      continue;
    }
    if(venue?.identityReview && !venue.website) {
      const result=await inspectOutdoorPlaceIdentity(venue).catch(()=>({kind:"SOURCE_UNAVAILABLE" as const}));
      let source:string=result.kind;
      if(result.kind==="PLACE_TEMPORARILY_CLOSED" || result.kind==="PLACE_WITHOUT_WEBSITE")
        evidence.set(c.id,{kind:"place",reason:result.kind});
      if(result.kind==="MATCHING_OFFICIAL_WEBSITE") {
        const attached=await saveCorroboratedWebsite(prisma,venue,result.website,
          ()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain")).catch(()=>false);
        source=attached?"MATCHING_OFFICIAL_WEBSITE":"SOURCE_UNAVAILABLE";
      }
      sources.set(c.id,source);
      continue;
    }
    // Check a county page only once when it still refuses public access.
    // A changed destination still requires a fresh, named provider read.
    if(venue?.identityReview && countyPortal(venue)) {
      const source=await inspectSource(venue);
      sources.set(c.id,source);
      if(["COUNTY_PAGE_DENIED","COUNTY_BOOKING_404","COUNTY_PORTAL_UNAVAILABLE","SOURCE_UNAVAILABLE"].includes(source))
        continue;
    }
    // Re-evaluate multi-course package sites rather than excluding a domain
    // forever. A changed page can return to normal calendar discovery.
    if(venue?.identityReview && !directory.has(c.id) && !directoryFor(venue) && !countyPortal(venue)) {
      const source=await inspectSource(venue);
      sources.set(c.id,source);
      if(["PRIVATE_CLUB_NOTICE","PRACTICE_FACILITY","RESIDENT_ASSOCIATION","PACKAGE_DIRECTORY"].includes(source) ||
          (publicPlayGuide(venue) && source==="WALK_IN" && evidence.has(c.id)))continue;
    }
    if(venue && !venue.club && !noteefy.has(c.id) && (confirming || (unchangedOutdoorSource(previous,previous?.outcome) &&
        !changedOutdoorSource(previous,research.find(r=>r.id===c.id))))) {
      const entry=directory.get(c.id);
      const source=entry && entry!=="NO_DIRECTORY_MATCH" && entry!=="DIRECTORY_UNAVAILABLE" ? entry :
        preferredSourceFinding(entry,sources.get(c.id) ?? await inspectSource(venue));
      sources.set(c.id,source);
      if(unchangedOutdoorSource(previous,source,c.fingerprint)) continue;
    }
    if(!confirming)runnable.push(c);
  }
  // Only a completed review can renew the directory cooldown. Carry over
  // uninspected courses just like overflow from the five-course limit.
  for(const id of await reviewCityAlternates(secondDates,runnable.length>0,enabled,(id,opens)=>incompleteDates.set(id,opens)))
    cityWaiting.add(id);
  for(const id of deferredCityTickets(cityTickets,runnable.length,new Date()))cityWaiting.add(id);
  runnable=runnable.filter(c=>!cityWaiting.has(c.id));
  let failed=false;
  let verifiedSearch:string|null=null;
  if(runnable.length) {
    try { verifiedSearch=await run(runnable); }
    catch {
      if(await prisma.teeSearch.count({where:{trafficClass:"TEST",mode:"OUTDOOR",status:"ACTIVE",
        user:{clerkUserId:"synthetic-outdoor-verification-v1"}}})) throw Error("Check synthetic cleanup");
      failed=true;
      console.warn("Outdoor verification failed. Retaining unresolved courses for retry.");
    }
  }
  if(scheduled && verifiedSearch) {
    await confirmScheduledOpenings(prisma,runtime,runnable.map(c=>c.id),
      ()=>enabled() && git("rev-parse","HEAD")===runtime && !git("status","--porcelain"),verifiedSearch)
      .catch(()=>console.warn("Opening confirmation deferred to the next rotation."));
  }
  for(const c of picks) {
    if(cityWaiting.has(c.id))continue;
    const candidateFailed=failed && runnable.some(v=>v.id===c.id);
    const probes=verifiedSearch && runnable.some(v=>v.id===c.id) ?
      await prisma.courseProbe.findMany({where:{teeSearchId:verifiedSearch,courseId:c.id,observedAt:{gte:before,lte:new Date()},
      teeSearch:{...outdoorVerificationWhere,createdAt:{gte:before},
        status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,emailDeliveries:{none:{}}}},
      orderBy:[{observedAt:"desc"},{id:"desc"}],take:3,
      select:{...outdoorProofFields,courseId:true,observedAt:true,outcome:true,runtimeVersion:true,message:true}}):[];
    const status=await prisma.courseMonitoringStatus.findUnique({where:{courseId:c.id}});
    const previous=review?.attempts[c.id]??prior[c.id];
    // Even if the sibling drops out too, the skipped course had no search.
    // Retry it alone after the normal ownership and source checks.
    const conflict=!probes.length && conflicts.retry(c,previous,Date.now());
    if(conflict) {
      prior[c.id]=conflict;
      console.log(c.name,"The batch used another date. A fresh check is due next rotation.");
      continue;
    }
    // Neither date's timeout should renew a full-day directory cooldown.
    // Both share the one retry with failed handoffs.
    const ticket=cityTickets.find(row=>row.id===c.id);
    const timing=incompleteDates.has(c.id)?reviewWindows.get(c.id):ticket;
    const opens=incompleteDates.get(c.id);
    const retry=retryCityHandoff(previous,timing,probes.length,status?.state,Date.now(),opens);
    if(retry) {
      prior[c.id]=retry;
      console.log(c.name,opens===undefined ? "Calendar check incomplete. A fresh review is due on the next rotation."
        : "Calendar release pending. The responder will recheck the current booking window.");
      continue;
    }
    const venue=courses.find(v=>v.id===c.id);
    const browser=follow.find(v=>v.id===c.id && v.family==="GOLFNOW");
    const confirmed=status?.state==="HEALTHY" && probes.length>0 &&
      probes.every(p=>p.teeSearchId===probes[0].teeSearchId) && repeatOutdoorProof(probes,c.id) &&
      (probes.length<3 || +probes[1].observedAt!==+probes[2].observedAt) &&
      (!browser || (await currentOpeningSearches(prisma,[browser],new Date())
        .catch(()=>new Map<string,string>())).get(c.id)===verifiedSearch) &&
      (!venue?.outdoor || (venue.detectedBookingUrl && verifiedSearch &&
        await tenForeOutdoorPair(prisma,c.id,venue.outdoor,venue.detectedBookingUrl,verifiedSearch,runtime,before)));
    const stillEmpty=(follow.some(v=>v.id===c.id) || ("website" in c && c.website==="https://www.papillion.org/1088/Eagle-Tara-Golf-Courses") ||
      courses.some(v=>v.id===c.id && (v.family==="TENFORE" || directoryFor(v)==="omaha" || reviewedPublicCalendar(v)))) &&
      probes.slice(0,2).some(p=>p.outcome!=="MATCH_FOUND");
    // This signal only extends the normal retry interval. It cannot establish
    // monitoring, approve a source, or change the incident.
    let outcome=confirmed?(stillEmpty?"awaiting_openings":"verified"):probes.length?"incomplete":
      blockedSheets.has(c.id)?"READER_ACCESS_CHALLENGE":candidateFailed?"WORKER_FAILED":"READER_UNCONFIRMED";
    // A scheduled source change must pass the same proof checks on the
    // immediate and the interrupted path. Never fall through on a mismatch.
    if (outcome==="verified" && scheduled && verifiedSearch && !follow.some(f=>f.id===c.id && f.incidentStatus==="RESOLVED") &&
        !await prisma.automationRun.findUnique({where:{id:openingMarkerId(verifiedSearch,c.id)},select:{id:true}})) {
      const sha=git("rev-parse","HEAD");
      const incident=await prisma.courseSupportIncident.findUnique({where:{courseId:c.id}});
      if (incident?.status==="RESOLVED" && incident.resolution==="MONITORING_RESTORED" &&
          !incident.decisionActorId && !incident.decisionAt && !incident.activeBatchId && !incident.activeRealSearchCount &&
          incident.resolvedAt && incident.resolvedAt>=before && sha===runtime && enabled() &&
          probes.slice(0,2).every(p=>p.runtimeVersion===sha) && /^[a-f0-9]{40}$/.test(sha)) {
        await prisma.automationRun.createMany({skipDuplicates:true,data:[{
          id:openingProofId(verifiedSearch,c.id),promptVersion:outdoorProofVersion,
          runtimeVersion:sha,status:"COMPLETED",completedAt:new Date(),outcome:"outdoor_verified",
          audit:{courseId:c.id,cycle:incident.cycle,searchId:probes[0].teeSearchId,
            observations:probes.map(p=>p.observedAt.toISOString()).sort().slice(-2)}}]});
      }
    }
    let barrierChecked:number|undefined;
    const check=accessChecks.get(c.id);
    const delayed=confirming ? arrived.get(c.id) :
      !probes.length && !candidateFailed && venue && check?.type==="cps-access-timeout"
        ? await reconcileCpsTimeout(prisma,venue,check,before).catch(()=>undefined) : undefined;
    if((delayed?.state==="pending" || delayed?.state==="calendar") && check?.type==="cps-access-timeout") {
      prior[c.id]=pendingCpsAttempt(c.fingerprint,Date.now(),check,refreshes.length?previous:undefined);
      console.log(c.name,delayed.state==="calendar"?"Browser result ready for independent checks":"Awaiting the original browser result");
      continue;
    }
    if(delayed?.state==="observed") {
      const {reason,observed,url,job}=delayed;
      outcome=reason;
      barrierChecked=delayed.checked;
      evidence.set(c.id,reason==="READER_ACCESS_CHALLENGE" ? {kind:"challenge",reason,observed,url,job}
        : {kind:"redirect",reason,observed,url,job});
    }
    else if(confirming && sources.has(c.id) && !probes.length && !candidateFailed) outcome=sources.get(c.id)!;
    else if(!probes.length && venue && !candidateFailed) {
      const job=await prisma.localReaderJob.findFirst({where:{courseId:c.id,purpose:"COURSE_VERIFICATION",teeSearchId:null,players:2,
        claimedAt:{gte:before}},select:{id:true,courseKey:true,status:true,deviceId:true,bookingUrl:true,
          createdAt:true,jobExpiresAt:true,sourceContext:true,
          claimedAt:true,completedAt:true,result:true,courseId:true,players:true,targetDate:true,purpose:true,teeSearchId:true,
          resultExpiresAt:true,verificationKey:true,readerVersion:true,requiredCapabilityKey:true,requiredParserVersion:true},
        orderBy:[{claimedAt:"desc"},{id:"desc"}]});
      const barrier=job && check?.type==="cps-access-observation" && await readCpsBarrier(prisma,venue,job,check,before);
      const retained=noteefy.get(c.id);
      if(retained) {
        // A site lookup cannot explain a reader failure. Keep the signed
        // reason or a neutral diagnostic until there is dated evidence.
        const clock=job && await readerResultTime(prisma).catch(()=>null);
        const notice=job && clock && job.createdAt>=before && noteefyNotice(retained,job,clock);
        outcome=notice ? notice.watch.reason : "READER_UNCONFIRMED";
        if(notice) {
          barrierChecked=notice.watch.checked;
          evidence.set(c.id,notice.source);
        }
      }
      else if(job && check?.type==="cps-access-observation" && barrier){
        outcome=barrier.reason;
        barrierChecked=barrier.checked;
        const proof={url:job.bookingUrl,job:job.id,observed:check.observed};
        evidence.set(c.id,barrier.reason==="READER_ACCESS_CHALLENGE"
          ? {kind:"challenge",reason:barrier.reason,...proof} : {kind:"redirect",reason:barrier.reason,...proof});
      }
      else if(job && check?.type==="municipal-access-observation" && venue.family==="WEBTRAC" && readerCandidate(venue)) {
        const [clock]=await prisma.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS "now"`.catch(()=>[]);
        const notice=clock && signedMunicipalBarrier(job,check,venue,clock.now,before);
        if(notice) {
          outcome=notice.reason;
          barrierChecked=notice.observed;
          evidence.set(c.id,notice);
        }
      }
      else if(venue.club) {
        // A missing reader result is not evidence of a new booking link.
        outcome=clubDeferrals.get(c.id) ?? "READER_UNCONFIRMED";
      }
      else if(!job && venue.family==="WEBTRAC" && readerCandidate(venue)) {
        outcome=municipalDeferrals.get(c.id) ?? "READER_UNCONFIRMED";
      }
      else if(!job && !venue.outdoor && !direct.some(item=>item.id===c.id)) {
        if(/\bFootGolf\b/i.test(c.name)) outcome="LISTING_MISMATCH";
        else outcome=sources.get(c.id) ?? await inspectSource(venue);
      }
    }
    const finding=directory.get(c.id);
    if(finding && !candidateFailed && !probes.length)
      outcome=preferredSourceFinding(finding,outcome);
    const note = blockedSheets.has(c.id) ? null : outdoorFinding(outcome);
    let noted=0;
    if (note && venue && !candidateFailed && !probes.length && enabled()) {
      const identityResult=venue.identityReview && !venue.website &&
        ["PLACE_TEMPORARILY_CLOSED","PLACE_WITHOUT_WEBSITE","PLACE_IDENTITY_CHANGED","NO_CORROBORATED_VENUE"].includes(outcome);
      const updated=await prisma.courseSupportIncident.updateMany({
        where:{courseId:c.id, cycle:venue.cycle, revision:venue.revision, status:"NEEDS_HUMAN",
          decisionAt:null, decisionActorId:null, resolution:null, resolvedAt:null, activeBatchId:null, activeRealSearchCount:0,
          humanReviewReason:{in:["AUTOMATION_STALLED","SOURCE_UNVERIFIED",
            ...(identityResult || ["EMAIL_VERIFICATION_REQUIRED","READER_ACCESS_CHALLENGE"].includes(outcome)
              ? ["OTHER_TECHNICAL_LIMITATION" as const]:[])]},
          OR:[{latestMessage:null},{latestMessage:{not:note.latestMessage}}],
          course:{isPublic:true, name:venue.name, website:venue.website, updatedAt:venue.updatedAt, detectedBookingUrl:venue.detectedBookingUrl,
            monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED"},
            preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
            offerings:{some:{kind:"OUTDOOR",active:true,publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}}}},
        data:{...note,revision:{increment:1}},
      });
      noted=updated.count;
    }
    console.log(c.name,outcome);
    const reopen=venue && balloonFiestaSource(venue) && outcome==="RECHECK_REOPENING"
      ? Date.parse("2027-04-01T00:00:00-06:00"):undefined;
    const source=evidence.get(c.id);
    const observed=ticket && source?.kind==="directoryAccessNotice" && !probes.length && !candidateFailed
      ? {...source,calendar:cityRechecks.calendar(ticket)} : source;
    const directoryStamp=observed?.kind==="directoryProbe"?directoryCheckedAt:
      observed?.kind==="directory" || observed?.kind==="directoryDenied" || observed?.kind==="directoryAccessNotice" ? observed.observed : undefined;
    const release=opens!==undefined && observed?.kind==="directoryAccessNotice" && outcome===observed.reason &&
      status?.state==="ENGINEERING_VERIFICATION_NEEDED" && !probes.length && !candidateFailed
      ? cityReleaseDeadline(opens,observed.observed,Date.now()) : undefined;
    const attempt=recordSourceReview(previous,c.fingerprint,outcome,directoryStamp??barrierChecked??Date.now(),confirming,reopen??release);
    let saved=false;
    if(venue && observed && observed.reason===outcome && !probes.length && !candidateFailed &&
        process.env.SCHEDULED_VERIFICATION==="1" && enabled() && runtime===git("rev-parse","HEAD")) {
      const record=sourceObservation({...venue,revision:venue.revision+noted},observed,
        attempt.checked,attempt.checked+outdoorRetryDelay(attempt),runtime);
      if (record) saved=await prisma.automationRun.createMany({skipDuplicates:true,data:[record]})
        .then(r=>r.count===1).catch(()=>false);
      if (!saved) console.warn("Source evidence unavailable. Keep this course unconfirmed.");
    }
    prior[c.id]=sourceReviewResult(attempt,saved,confirming || refreshes.length ? previous:undefined);
    // A failed write must not keep selecting the same reply ahead of
    // unrelated work on every pass through this tick.
    if(arrived.has(c.id))delete prior[c.id].pendingCps;
  }
  writeFileSync(join(dir,file+".tmp"),JSON.stringify(prior,null,2));
  renameSync(join(dir,file+".tmp"),join(dir,file));
  if(failed) process.exitCode=1;
  // Save the primary pass first. Recheck eligibility instead of using any
  // earlier candidate after a long browser run or a change of ownership.
  await checkParked();
}
main().catch(e=>{console.error(e instanceof Error?e.message.split("\n")[0]:"Outdoor verification unavailable");process.exitCode=1})
  .finally(()=>prisma.$disconnect());
