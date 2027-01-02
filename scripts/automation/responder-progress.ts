import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statfsSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { enrollReviewedCalendars } from "@/lib/automation/responder-calendar-enrollment";
import { calendarRestorationOutcome, calendarRestorationVersion } from "@/lib/simulators/calendar-restoration";
import { accountForVenues, canEnrollReviewedCalendars, countRecoveries, maxSampleGap, measure, nativeReaderProgress, overrunObservationAllowed,
  originalCalendarEvidence, originalOutdoorTests, progressCalendarStatus, progressVersion, releaseObservationWindow, rosterSchema, sampleSchema, sampleWindow, scheduledObservationWindow,
  calendarHistoryLimit, calendarReturnWindow, verifiedCalendarReturns } from "@/lib/automation/responder-progress";
import { completedDispatch, interveningDispatches } from "@/lib/automation/responder-dispatch-evidence";
import { assessWorkerHealth } from "@/lib/automation/responder-worker-health";
import { recentSimulatorChecks, restoredRevalidation, revalidationVersion } from "@/lib/automation/simulator-revalidation-observation";
import {loadRecurringHistory,recurringHistorySince,recurringIntervalCovered} from "@/lib/automation/responder-progress-recurring";
import {readOwnerGapsSince} from "@/lib/automation/responder-progress-owner-gaps";
import { deferredSourceSchedule, observedSourceInterval, observedSourceLimits, waitForOutdoorSchedule } from "@/lib/automation/outdoor-source-evidence";
import { sheetRechecks } from "@/lib/automation/outdoor-sheet-recheck";
import { currentOpeningSearches } from "@/lib/automation/outdoor-opening-check";
import { outdoorVerificationWhere } from "@/lib/automation/outdoor-verification-owner";
import { otherOutdoorRepairs } from "@/lib/automation/other-outdoor-repairs";
import { currentOutdoorPair, loadRecoveryProofPages, recoveryProofVersions, recoveryTimes, verifyRecoveryReceipt } from "@/lib/automation/responder-progress-proof";
import { browserFamily } from "@/lib/simulators/browser-calendar";
import { loadResponderSimulatorSnapshot } from "@/lib/automation/responder-simulator-snapshot";
import { previousCalendarReads } from "@/lib/simulators/calendar-reader-transition";
import { readCalendarInterruptions } from "@/lib/simulators/calendar-coverage-gap";
import { readReaderProgress, liveReaderBuildId } from "@/lib/local-reader/heartbeat-gap";
import manifest from "../../tools/local-chrome-reader/manifest.json";

const home=join(process.env.USERPROFILE!, ".codex");
const dir=join(home,"automations","tee-time-spot-course-support-responder");
const file=(name:string)=>join(dir,name);
const read=(name:string)=>readFileSync(file(name),"utf8");
const enabled=()=>/^status = "ACTIVE"\r?$/m.test(read("automation.toml")) && read("automation.toml").includes("--all-courses");
const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8",windowsHide:true,timeout:10000}).trim();
function isReleaseAncestor(from:string,to:string) {
  if(![from,to].every(sha=>/^[a-f0-9]{40}$/.test(sha))) return false;
  try {
    execFileSync("git",["merge-base","--is-ancestor",from,to],{windowsHide:true,timeout:2000,stdio:"ignore"});
    return true;
  } catch { return false; }
}
const overrun=process.argv[2]==="--verification-overrun";
const late=process.argv[2]==="--release-observation";
const scheduled=process.argv[2]==="--scheduled";
const apply=overrun || late || scheduled;
const tick=Number(process.env.OUTDOOR_TICK_START);
async function checkRelease() {
  if(!enabled() || !process.env.AUTOMATION_API_KEY || process.env.SCHEDULED_VERIFICATION!=="1") throw Error();
  const sha=git("rev-parse","HEAD");
  const response=await fetch("https://teetimespot.com/api/local-reader/release",
    {redirect:"error",cache:"no-store",signal:AbortSignal.timeout(12000)});
  if(!response.ok) throw Error();
  const release=await response.json();
  if(!/^[a-f0-9]{40}$/.test(sha) || release.commit!==sha || release.version!==manifest.version ||
    git("status","--porcelain") || git("rev-parse","origin/main")!==sha || git("rev-parse","HEAD")!==sha ||
    git("branch","--show-current")!=="automation/course-support-live-recovery" || !enabled()) throw Error();
  if(late && (process.env.OUTDOOR_EXPECTED_RELEASE!==sha ||
    JSON.parse(readFileSync("C:/dev/TeeTimeAI/tools/local-chrome-reader/manifest.json","utf8")).version!==manifest.version))
    throw Error();
  return sha;
}

async function main(){
  if(process.argv.length>3 || process.argv[2] && !apply) throw Error();
  if(late && releaseObservationWindow(tick,Date.now(),null)===null) throw Error();
  const runtimeVersion=apply ? await checkRelease() : "preview";
  const roster=rosterSchema.parse(JSON.parse(read("responder-cohort.json")));
  const start=new Date(roster.since);
  // Share one settling window across both scheduled checks. Time spent on
  // simulator publication must not age a current outdoor plan out of view.
  const [{calendars,rentals}]=await Promise.all([
    loadResponderSimulatorSnapshot(prisma,roster.simulators,scheduled),
    scheduled ? waitForOutdoorSchedule(prisma).catch(()=>undefined) : undefined,
  ]);
  const proofUntil=new Date();
  const cohort=createHash("sha256").update(JSON.stringify(roster)).digest("hex");
  const [worker,outdoor,last,proofs,restorations]=await Promise.all([
    prisma.automationWorkerState.findUnique({where:{workerKey:"course-support-responder"}}),
    prisma.course.findMany({where:{id:{in:roster.outdoor}},select:{id:true,name:true,updatedAt:true,isPublic:true,providerFamilyKey:true,
      automationEligibility:true,monitoringMode:true,bookingAccessMode:true,intelligenceVerifiedAt:true,detectedBookingUrl:true,
      preferences:{where:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}},select:{id:true},take:1},
      monitoringStatus:{select:{state:true,lastFailureAt:true}},
      supportIncident:{select:{id:true,status:true,resolution:true,cycle:true,revision:true,decisionActorId:true,decisionAt:true,
        failureClass:true,humanReviewReason:true,nextAttemptAt:true,activeBatchId:true,resolvedAt:true,activeRealSearchCount:true}}}}),
    prisma.automationRun.findFirst({where:{promptVersion:progressVersion,status:"COMPLETED",completedAt:{lte:proofUntil}},
      orderBy:{startedAt:"desc"},select:{id:true,audit:true,startedAt:true,runtimeVersion:true,
        promptVersion:true,status:true,completedAt:true,outcome:true,notes:true}}),
    loadRecoveryProofPages(cursor=>prisma.automationRun.findMany({where:{startedAt:{gte:start,lte:proofUntil},completedAt:{lte:proofUntil},status:"COMPLETED",
      promptVersion:{in:recoveryProofVersions},outcome:{in:["outdoor_verified","public_calendar_verified","public_rental_verified",restoredRevalidation]},
      OR:[...roster.outdoor.map(id=>({audit:{path:["courseId"],equals:id}})),
        ...roster.simulators.map(id=>({audit:{path:["offeringId"],equals:id}}))]},
      orderBy:{id:"asc"},take:128,...(cursor?{cursor:{id:cursor},skip:1}:{}),
      select:{id:true,startedAt:true,outcome:true,audit:true,completedAt:true,promptVersion:true,runtimeVersion:true}})),
    // Bound history on the scheduled pass. Operator requests read the saved
    // summaries without looking up individual venues or restoration events.
    prisma.automationRun.findMany({where:{promptVersion:calendarRestorationVersion,
      outcome:calendarRestorationOutcome,status:"COMPLETED",
      startedAt:{gte:new Date(+proofUntil-calendarReturnWindow-90_000),lte:proofUntil},completedAt:{lte:proofUntil}},
      orderBy:[{startedAt:"desc"},{id:"desc"}],take:calendarHistoryLimit+1,
      select:{startedAt:true,completedAt:true,status:true,outcome:true,audit:true,promptVersion:true,runtimeVersion:true}})
      .catch(()=>[]),
  ]);
  const prev=sampleSchema.safeParse(last?.audit);
  const previous=prev.success && prev.data.cohort===cohort ? prev.data:null;
  if(overrun && !overrunObservationAllowed(tick,
    Date.now(),runtimeVersion,last,cohort))return;
  const readerGaps=await readReaderProgress(previous && (previous.evidenceVersion??0)>=4?previous:null);
  const checked=Date.now();
  const dispatch=worker?.lastOutcome===completedDispatch?+(worker.lastCompletedAt??0):0;
  const completions=previous?.since && checked-previous.checked<=maxSampleGap && dispatch<=checked
    ? await interveningDispatches(prisma,previous.dispatch,dispatch,maxSampleGap).catch(()=>[]) : [];
  const searchIds=[...new Set(proofs.flatMap(p=>{
    const a=z.object({searchId:z.string()}).safeParse(p.audit);
    return p.promptVersion===recoveryProofVersions[0] && a.success?[a.data.searchId]:[];
  }))];
  const probes=searchIds.length?await prisma.courseProbe.findMany({where:{courseId:{in:roster.outdoor},
    teeSearchId:{in:searchIds},observedAt:{gte:start,lte:new Date(checked)},
    teeSearch:{...outdoorVerificationWhere,status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,
      emailDeliveries:{none:{}}}},select:{courseId:true,teeSearchId:true,
      observedAt:true,outcome:true,message:true,runtimeVersion:true,rawSummary:true,automationRunId:true,
      automationRun:{select:{status:true,runtimeVersion:true}}}}):[];
  const receipts=proofs.flatMap(p=>{const receipt=verifyRecoveryReceipt(p,checked,probes);return receipt?[receipt]:[];});
  const snapshots=calendars.map(o=>({offering:o,calendar:o.publicCalendar}));
  const calendarStatus=progressCalendarStatus(snapshots,checked,previous?.checked);
  const calendarReturns=verifiedCalendarReturns(snapshots,restorations,checked);
  const nativeReader=apply ? nativeReaderProgress({expected:runtimeVersion,checked,previous:previous?.nativeReader,
    versions:calendarStatus.healthy?calendars.map(o=>o.publicCalendar?.readerVersion):[]},isReleaseAncestor) : undefined;
  const verifiedOutdoor=outdoor.filter(o=>receipts.some(p=>p.courseId===o.id));
  const calendarGaps=await readCalendarInterruptions({since:new Date(previous?.calendarGapCheckedAt??previous?.checked??checked),
    seenIds:previous?.calendarGapSeenIds,continuitySince:new Date(previous?.since??previous?.checked??checked)});
  const unhealthyGap=!!previous && (verifiedOutdoor.some(o=>+(o.monitoringStatus?.lastFailureAt??0)>previous.checked) ||
    rentals.some(o=>receipts.some(p=>p.offeringId===o.id) && +(o.lastFailureAt??0)>previous.checked) ||
    calendarStatus.unhealthyGap || calendarGaps.gap ||
    !!await prisma.courseMonitoringEvent.findFirst({where:{courseId:{in:verifiedOutdoor.map(o=>o.id)},occurredAt:{gt:new Date(previous.checked),lte:new Date(checked)},
      toState:{not:"HEALTHY"}},select:{id:true}}));
  // A historical rescue is not ongoing verification. The browser calendars
  // already carry a signed five-minute observation. Other providers need a
  // fresh scheduled pair against the same venue, recipe and source.
  const recurring=rentals.filter(o=>!o.publicCalendar && o.providerFamilyKey!==browserFamily &&
    o.monitoringState==="HEALTHY" && o.simulatorSupportIncident?.status==="RESOLVED");
  const calendarEvidence=new Map(rentals.flatMap(o=>{
    const evidence=originalCalendarEvidence(o,o.publicCalendar,o.course.timeZone,checked,previous,receipts);
    return evidence ? [[o.id,evidence] as const] : [];
  }));
  const rentalCoverageSince=previous?.checked??checked;
  const [sheets,workers,confirmations,readerPairs,dated,outdoorTests,otherRepairs]=await Promise.all([
    sheetRechecks(prisma,outdoor.filter(o=>o.providerFamilyKey==="PUBLIC_SHEET").map(o=>o.id),new Date(checked)),
    assessWorkerHealth(prisma,{...roster,checked,previousChecked:previous?.checked??+start}).catch(()=>null),
    Promise.all(recurring.map(async o=>{
      const history=await loadRecurringHistory((cursor,take)=>prisma.automationRun.findMany({where:{promptVersion:revalidationVersion,status:"COMPLETED",
        completedAt:{gte:recurringHistorySince(rentalCoverageSince),lte:new Date(checked)},audit:{path:["offeringId"],equals:o.id}},
        orderBy:[{completedAt:"desc"},{id:"desc"}],take,...(cursor?{cursor:{id:cursor},skip:1}:{}),
        select:{id:true,status:true,outcome:true,completedAt:true,runtimeVersion:true,audit:true}})).catch(()=>null);
      const result=recentSimulatorChecks(history??[],o,new Date(checked));
      return {id:o.id,current:result.proof,delayed:result.delayed,
        covered:!!history && recurringIntervalCovered(history,o,rentalCoverageSince,checked)};
    })),
    previousCalendarReads(prisma,[...calendarEvidence.values()].flatMap(e=>e.transition?[e.transition]:[]),checked),
    currentOpeningSearches(prisma,verifiedOutdoor.flatMap(o=>o.monitoringMode==="LOCAL_READER_ONLY" &&
      (o.providerFamilyKey==="TENFORE" || o.providerFamilyKey==="GOLFNOW") && o.detectedBookingUrl
        ? [{id:o.id,name:o.name,family:o.providerFamilyKey,url:o.detectedBookingUrl}]:[]),new Date(checked)),
    outdoor.length===27 ? originalOutdoorTests(prisma,roster.outdoor,start,checked).catch(()=>undefined) : undefined,
    otherOutdoorRepairs(prisma,roster.outdoor,checked).catch(()=>undefined),
  ]);
  const pending=new Set(confirmations.filter(c=>!c.current).map(c=>c.id));
  const ownerGaps=await readOwnerGapsSince(previous?.evidenceVersion===6 && previous.ownerGapCheckedAt
    ?new Date(previous.ownerGapCheckedAt):undefined,previous?.ownerGapLastId);
  const entries=[
    ...outdoor.map(o=>({id:o.id,kind:"outdoor" as const,
      ...recoveryTimes(receipts,{courseId:o.id,cycle:o.supportIncident?.cycle}),
      pendingValidation:sheets.pending.has(o.id) ||
        !currentOutdoorPair(receipts,o,checked,sheets.openingSearches.get(o.id)??dated.get(o.id)),
      healthy:!sheets.failures.has(o.id) && o.monitoringStatus?.state==="HEALTHY" && o.supportIncident?.status==="RESOLVED" &&
        o.supportIncident.resolution==="MONITORING_RESTORED" && !o.supportIncident.decisionActorId && !o.supportIncident.decisionAt})),
    ...rentals.map(o=>({id:o.id,kind:"simulator" as const,...recoveryTimes(receipts,{offeringId:o.id,revision:o.monitoringRevision,
      ...(o.providerFamilyKey===browserFamily?{source:o.publicCalendar?.sourceFingerprint??""}:{})}),
      pendingValidation:o.providerFamilyKey===browserFamily ? !calendarEvidence.get(o.id)?.paired && !readerPairs.has(o.id) :
        !confirmations.some(c=>c.id===o.id && c.current),
      healthy:o.monitoringState==="HEALTHY" && o.simulatorSupportIncident?.status==="RESOLVED" &&
        (o.providerFamilyKey!==browserFamily && !o.publicCalendar || calendarEvidence.has(o.id))})),
  ];
  const totals=countRecoveries(entries,checked);
  const root=join(home,"worktrees"),disk=statfsSync(root);
  const reviewed=(name:string,ids:string[])=>{
    if(!existsSync(file(name))) return 0;
    const rows=z.array(z.object({id:z.string(),checked:z.iso.datetime()})).max(150).parse(JSON.parse(read(name)));
    return ids.filter(id=>rows.some(r=>r.id===id && Date.parse(r.checked)>=+start && Date.parse(r.checked)<=checked)).length;
  };
  const watchedLimits=await observedSourceLimits(prisma,outdoor,new Date(checked)).catch(()=>null);
  const sourceCoverageSince=previous && watchedLimits &&
    await observedSourceInterval(prisma,outdoor,previous,watchedLimits,new Date(checked)).catch(()=>false)
      ? previous.checked : checked;
  const classifiedOutdoor=outdoor.filter(o=>o.supportIncident?.status==="RESOLVED" &&
    ["DIRECT_BOOKING_CLASSIFIED","IDENTITY_CLASSIFIED","TECHNICAL_LIMITATION_CLASSIFIED","HUMAN_VERIFIED_TECHNICAL_LIMITATION"]
      .includes(o.supportIncident.resolution??"")).length;
  const sample=measure({cohort,checked,...totals,
    ...(outdoorTests?{outdoorTests}:{}),
    ...(otherRepairs?{otherOutdoorRepairs:otherRepairs}:{}),
    ...accountForVenues(roster,entries,[...calendarEvidence.values()].map(e=>e.read),checked,watchedLimits,rentals),
    healthy:totals.regressions===0,unhealthyGap,readerGap:readerGaps.gap,readerBuildId:liveReaderBuildId,
    readerTransitionUnverified:readerGaps.unverifiedTransition,
    readerGapCheckedAt:readerGaps.checkedAt,readerObservedAt:readerGaps.observedAt,
    readerDeviceDigest:readerGaps.readerDeviceDigest,readerUpgradeId:readerGaps.readerUpgradeId,
    readerTransitionIds:readerGaps.readerTransitionIds,
    ...(readerGaps.gapId?{readerGapLastId:readerGaps.gapId}:{}),
    classifiedOutdoor,...(watchedLimits ? {watchedLimits,sourceCoverageSince,
      unverifiedOutdoor:outdoor.length-totals.outdoor-classifiedOutdoor-watchedLimits.length} : {}),
    workerEvidenceAvailable:!!workers,...(workers?{overdueWorkers:workers.overdue}:{}),
    ...(workers?.ownerReviewCourses?{ownerReviewCourses:workers.ownerReviewCourses}:{}),
    revalidatedRentals:recurring.length-pending.size,unconfirmedRentals:pending.size,
    rentalCoverageSince,rentalIntervalCovered:confirmations.every(c=>c.covered),
    ownerGap:ownerGaps.gap,ownerGapCheckedAt:ownerGaps.checkedAt,
    ...(ownerGaps.gapId?{ownerGapLastId:ownerGaps.gapId}:{}),
    calendarGapCheckedAt:calendarGaps.checkedAt,calendarGapSeenIds:calendarGaps.seenIds,
    deferredRentals:confirmations.filter(c=>c.delayed && c.current).length,
    intervention:!!workers?.intervention || outdoor.some(o=>o.supportIncident?.decisionActorId && +(o.supportIncident.decisionAt??0)>(previous?.checked??+start)),
    paused:worker?.desiredState!=="ACTIVE",
    dispatch,...(completions.length?{interveningDispatches:completions}:{}),
    chrome:readerGaps.chrome,calendars:calendarStatus.calendars,nativeReader,
    ...(!calendarStatus.healthy ? {calendarActivity:calendarStatus.calendarActivity} : {}),
      ...(calendarReturns.length?{calendarReturns}:{}),
    worktrees:readdirSync(root).filter(n=>/^support-[a-f0-9-]{36}$/.test(n)).length,
    freeGB:Math.floor(disk.bavail*disk.bsize/2**30),
    removed:read("storage.log").split(/\r?\n/).filter(line=>line.endsWith(" removed") &&
      Date.parse(line.split(" ")[0])>=checked-86400000).length,
    reviewedOutdoor:reviewed("outdoor-sources.json",roster.outdoor),
    reviewedSimulators:reviewed("simulator-sources.json",roster.simulators)},previous);
  if(!late) console.log(JSON.stringify(sample));
  if(!apply || !enabled() || runtimeVersion!==git("rev-parse","HEAD")) return;
  const slot=late ? releaseObservationWindow(tick,checked,last) :
    scheduled ? scheduledObservationWindow(tick,checked) ?? sampleWindow(checked) : sampleWindow(checked);
  if(slot===null) return;
  const id="responder-progress-"+cohort.slice(0,12)+"-"+slot;
  // Save a single forward-looking deferral with the overrun sample. It
  // cannot change this report or turn a source review into proof of play.
  const deferred=overrun && previous && watchedLimits
    ? await deferredSourceSchedule(prisma,new Date(checked),runtimeVersion,
        {start:tick,report:last,cohort}).catch(()=>null)
    : null;
  if(overrun && !overrunObservationAllowed(tick,checked,runtimeVersion,last,cohort))return;
  if(await checkRelease()!==runtimeVersion) throw Error();
  if(overrun && !overrunObservationAllowed(tick,Date.now(),runtimeVersion,last,cohort))return;
  if(late && releaseObservationWindow(tick,Date.now(),last)!==slot) return;
  const saved=await prisma.automationRun.createMany({skipDuplicates:true,data:[{id,promptVersion:progressVersion,runtimeVersion,
    ...(late?{notes:"Deployment settled late. Status only. Venue checks deferred."}:{}),
    ...(overrun?{notes:"Scheduled observation during a long verification."}:{}),
    startedAt:new Date(checked),completedAt:new Date(),status:"COMPLETED",audit:sample,
    outcome:sample.since?"observed":"interrupted"},...(deferred?[deferred]:[])]});
  if(late && saved.count===1) console.log("release_observed");
  if(scheduled && saved.count===1 && canEnrollReviewedCalendars(sample,workers))
    await enrollReviewedCalendars(prisma,roster.simulators,runtimeVersion,enabled);
}
main().catch(()=>{console.error("Responder observation unavailable");process.exitCode=1}).finally(()=>prisma.$disconnect());
