import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statfsSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hasSimulatorSupportOwnership } from "@/lib/automation/simulator-support-incidents";
import { calendarRecoveryVersion, enrollment } from "@/lib/simulators/calendar-recovery";
import { calendarRestorationOutcome, calendarRestorationVersion } from "@/lib/simulators/calendar-restoration";
import { accountForVenues, canEnrollReviewedCalendars, countRecoveries, maxSampleGap, measure, nativeReaderProgress, overrunObservationAllowed,
  originalCalendarEvidence, progressCalendarStatus, progressVersion, rosterSchema, sampleSchema, sampleWindow,
  calendarReturnWindow, verifiedCalendarReturn } from "@/lib/automation/responder-progress";
import { completedDispatch, interveningDispatches } from "@/lib/automation/responder-dispatch-evidence";
import { assessWorkerHealth } from "@/lib/automation/responder-worker-health";
import { recentSimulatorChecks, restoredRevalidation, revalidationVersion } from "@/lib/automation/simulator-revalidation-observation";
import {loadRecurringHistory,recurringHistorySince,recurringIntervalCovered} from "@/lib/automation/responder-progress-recurring";
import {readOwnerGapsSince} from "@/lib/automation/responder-progress-owner-gaps";
import { observedSourceLimits, waitForOutdoorSchedule } from "@/lib/automation/outdoor-source-evidence";
import { sheetRechecks } from "@/lib/automation/outdoor-sheet-recheck";
import { currentOutdoorPair, loadRecoveryProofPages, recoveryProofVersions, recoveryTimes, verifyRecoveryReceipt } from "@/lib/automation/responder-progress-proof";
import { browserFamily } from "@/lib/simulators/browser-calendar";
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
const apply=overrun || process.argv[2]==="--scheduled";
async function checkRelease() {
  if(!enabled() || !process.env.AUTOMATION_API_KEY || process.env.SCHEDULED_VERIFICATION!=="1") throw Error();
  const sha=git("rev-parse","HEAD");
  const release=await (await fetch("https://teetimespot.com/api/local-reader/release",
    {redirect:"error",signal:AbortSignal.timeout(12000)})).json();
  if(!/^[a-f0-9]{40}$/.test(sha) || release.commit!==sha || release.version!==manifest.version ||
    git("status","--porcelain") || git("rev-parse","origin/main")!==sha ||
    git("branch","--show-current")!=="automation/course-support-live-recovery") throw Error();
  return sha;
}

// Only the already-upgraded calendar worker can consume a new reviewed key.
// No demand is created and no alert rechecks or deliveries are scheduled.
async function enrollReviewedCalendars(ids:string[],sha:string) {
  if (!await prisma.simulatorCalendar.findFirst({where:{readerVersion:sha,failure:null,
    observedAt:{gt:new Date(Date.now()-300000)}},select:{offeringId:true}})) return;
  const where={id:{in:ids},kind:"SIMULATOR" as const,active:true,publicCalendar:null,
    providerFamilyKey:null, observationToken:null,
    discoveryJobs:{none:{activeTargetKey:{not:null}}},
    simulatorSupportIncident:{status:"AUTO_INVESTIGATING" as const,reason:"DISCOVERY_CODE_REPAIR",resolvedAt:null,
      OR:[{retryAt:null},{retryAt:{lte:new Date()}}]},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"] as ("ACTIVE"|"PAUSED")[]}}}}};
  const rows=await prisma.courseOffering.findMany({where,include:{course:{select:{timeZone:true}}}});
  for(const row of rows) {
    if(!enrollment(row,row.course.timeZone,new Date()) || !enabled()) continue;
    await prisma.$transaction(async tx=>{
      const current=await tx.courseOffering.findFirst({where:{...where,id:row.id,updatedAt:row.updatedAt},
        include:{course:{select:{timeZone:true}}}});
      if(!current || await hasSimulatorSupportOwnership(tx,row.id)) return;
      const data=enrollment(current,current.course.timeZone,new Date());
      if(!data) return;
      await tx.courseOffering.update({where:{id:row.id,updatedAt:row.updatedAt,monitoringRevision:row.monitoringRevision},
        data:{...data,monitoringState:"VERIFYING",monitoringRevision:{increment:1}}});
      await tx.automationRun.create({data:{promptVersion:calendarRecoveryVersion,runtimeVersion:sha,
        status:"COMPLETED",completedAt:new Date(),outcome:"calendar_enrolled",audit:{offeringId:row.id,...data.providerMetadata}}});
    },{isolationLevel:"Serializable",timeout:10000});
  }
}

async function main(){
  if(process.argv.length>3 || process.argv[2] && !apply) throw Error();
  const runtimeVersion=apply ? await checkRelease() : "preview";
  const roster=rosterSchema.parse(JSON.parse(read("responder-cohort.json")));
  const start=new Date(roster.since);
  if(apply && !overrun)await waitForOutdoorSchedule(prisma).catch(()=>undefined);
  const proofUntil=new Date();
  const cohort=createHash("sha256").update(JSON.stringify(roster)).digest("hex");
  const [worker,calendars,outdoor,rentals,last,proofs,restoration]=await Promise.all([
    prisma.automationWorkerState.findUnique({where:{workerKey:"course-support-responder"}}),
    prisma.courseOffering.findMany({where:{active:true,kind:"SIMULATOR",monitoringMode:"AUTOMATIC",
      OR:[{providerFamilyKey:browserFamily},{publicCalendar:{isNot:null}}]},
      include:{publicCalendar:true,course:{select:{timeZone:true}}}}),
    prisma.course.findMany({where:{id:{in:roster.outdoor}},select:{id:true,updatedAt:true,isPublic:true,providerFamilyKey:true,
      automationEligibility:true,monitoringMode:true,bookingAccessMode:true,intelligenceVerifiedAt:true,
      preferences:{where:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}},select:{id:true},take:1},
      monitoringStatus:{select:{state:true,lastFailureAt:true}},
      supportIncident:{select:{id:true,status:true,resolution:true,cycle:true,revision:true,decisionActorId:true,decisionAt:true,
        failureClass:true,humanReviewReason:true,nextAttemptAt:true,activeBatchId:true,resolvedAt:true,activeRealSearchCount:true}}}}),
    prisma.courseOffering.findMany({where:{id:{in:roster.simulators},kind:"SIMULATOR",active:true},include:{
      course:{select:{timeZone:true,updatedAt:true}},simulatorSupportIncident:{select:{status:true}},publicCalendar:true}}),
    prisma.automationRun.findFirst({where:{promptVersion:progressVersion,status:"COMPLETED",completedAt:{lte:proofUntil}},
      orderBy:{startedAt:"desc"},select:{audit:true,startedAt:true,runtimeVersion:true}}),
    loadRecoveryProofPages(cursor=>prisma.automationRun.findMany({where:{startedAt:{gte:start,lte:proofUntil},completedAt:{lte:proofUntil},status:"COMPLETED",
      promptVersion:{in:recoveryProofVersions},outcome:{in:["outdoor_verified","public_calendar_verified","public_rental_verified",restoredRevalidation]},
      OR:[...roster.outdoor.map(id=>({audit:{path:["courseId"],equals:id}})),
        ...roster.simulators.map(id=>({audit:{path:["offeringId"],equals:id}}))]},
      orderBy:{id:"asc"},take:128,...(cursor?{cursor:{id:cursor},skip:1}:{}),
      select:{id:true,startedAt:true,outcome:true,audit:true,completedAt:true,promptVersion:true,runtimeVersion:true}})),
    // Read one indexed event on the scheduled pass. Keep the operator request
    // cheap and never substitute an older event when the newest is stale.
    prisma.automationRun.findFirst({where:{promptVersion:calendarRestorationVersion,
      outcome:calendarRestorationOutcome,status:"COMPLETED",
      startedAt:{gte:new Date(+proofUntil-calendarReturnWindow-90_000),lte:proofUntil},completedAt:{lte:proofUntil}},
      orderBy:[{startedAt:"desc"},{id:"desc"}],
      select:{startedAt:true,completedAt:true,status:true,outcome:true,audit:true,promptVersion:true,runtimeVersion:true}})
      .catch(()=>null),
  ]);
  const prev=sampleSchema.safeParse(last?.audit);
  const previous=prev.success && prev.data.cohort===cohort ? prev.data:null;
  if(overrun && !overrunObservationAllowed(Number(process.env.OUTDOOR_TICK_START),
    Date.now(),runtimeVersion,last,previous))return;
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
    teeSearch:{trafficClass:"TEST",mode:"OUTDOOR",syntheticMultiCycle:true,
      status:"CANCELLED",checkStatus:"STOPPED",emailDeliveries:{none:{}},
      user:{clerkUserId:"synthetic-outdoor-verification-v1"}}},select:{courseId:true,teeSearchId:true,
      observedAt:true,outcome:true,message:true,runtimeVersion:true,rawSummary:true,automationRunId:true,
      automationRun:{select:{status:true,runtimeVersion:true}}}}):[];
  const receipts=proofs.flatMap(p=>{const receipt=verifyRecoveryReceipt(p,checked,probes);return receipt?[receipt]:[];});
  const snapshots=calendars.map(o=>({offering:o,calendar:o.publicCalendar}));
  const calendarStatus=progressCalendarStatus(snapshots,checked,previous?.checked);
  const calendarReturn=verifiedCalendarReturn(snapshots,restoration,checked);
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
  const [sheets,workers,confirmations,readerPairs]=await Promise.all([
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
  ]);
  const pending=new Set(confirmations.filter(c=>!c.current).map(c=>c.id));
  const ownerGaps=await readOwnerGapsSince(previous?.evidenceVersion===6 && previous.ownerGapCheckedAt
    ?new Date(previous.ownerGapCheckedAt):undefined,previous?.ownerGapLastId);
  const entries=[
    ...outdoor.map(o=>({id:o.id,kind:"outdoor" as const,
      ...recoveryTimes(receipts,{courseId:o.id,cycle:o.supportIncident?.cycle}),
      pendingValidation:sheets.pending.has(o.id) || !currentOutdoorPair(receipts,o,checked),
      healthy:!sheets.failures.has(o.id) && o.monitoringStatus?.state==="HEALTHY" && o.supportIncident?.status==="RESOLVED" &&
        o.supportIncident.resolution==="MONITORING_RESTORED" && !o.supportIncident.decisionActorId})),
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
  const classifiedOutdoor=outdoor.filter(o=>o.supportIncident?.status==="RESOLVED" &&
    ["DIRECT_BOOKING_CLASSIFIED","IDENTITY_CLASSIFIED","TECHNICAL_LIMITATION_CLASSIFIED","HUMAN_VERIFIED_TECHNICAL_LIMITATION"]
      .includes(o.supportIncident.resolution??"")).length;
  const sample=measure({cohort,checked,...totals,
    ...accountForVenues(roster,entries,[...calendarEvidence.values()].map(e=>e.read),checked,watchedLimits),
    healthy:totals.regressions===0,unhealthyGap,readerGap:readerGaps.gap,readerBuildId:liveReaderBuildId,
    readerTransitionUnverified:readerGaps.unverifiedTransition,
    readerGapCheckedAt:readerGaps.checkedAt,readerObservedAt:readerGaps.observedAt,
    readerDeviceDigest:readerGaps.readerDeviceDigest,readerUpgradeId:readerGaps.readerUpgradeId,
    readerTransitionIds:readerGaps.readerTransitionIds,
    ...(readerGaps.gapId?{readerGapLastId:readerGaps.gapId}:{}),
    classifiedOutdoor,...(watchedLimits ? {watchedLimits,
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
    ...(calendarReturn?{calendarReturn}:{}),
    worktrees:readdirSync(root).filter(n=>/^support-[a-f0-9-]{36}$/.test(n)).length,
    freeGB:Math.floor(disk.bavail*disk.bsize/2**30),
    removed:read("storage.log").split(/\r?\n/).filter(line=>line.endsWith(" removed") &&
      Date.parse(line.split(" ")[0])>=checked-86400000).length,
    reviewedOutdoor:reviewed("outdoor-sources.json",roster.outdoor),
    reviewedSimulators:reviewed("simulator-sources.json",roster.simulators)},previous);
  console.log(JSON.stringify(sample));
  if(!apply || !enabled() || runtimeVersion!==git("rev-parse","HEAD")) return;
  const id="responder-progress-"+cohort.slice(0,12)+"-"+sampleWindow(checked);
  if(overrun && (!overrunObservationAllowed(Number(process.env.OUTDOOR_TICK_START),checked,runtimeVersion,last,previous) ||
    await checkRelease()!==runtimeVersion))return;
  await prisma.automationRun.createMany({skipDuplicates:true,data:[{id,promptVersion:progressVersion,runtimeVersion,
    ...(overrun?{notes:"Scheduled observation during a long verification."}:{}),
    startedAt:new Date(checked),completedAt:new Date(),status:"COMPLETED",audit:sample,
    outcome:sample.since?"observed":"interrupted"}]});
  if(!overrun && canEnrollReviewedCalendars(sample)) await enrollReviewedCalendars(roster.simulators,runtimeVersion);
}
main().catch(()=>{console.error("Responder observation unavailable");process.exitCode=1}).finally(()=>prisma.$disconnect());
