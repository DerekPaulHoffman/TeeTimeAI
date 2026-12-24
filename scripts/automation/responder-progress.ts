import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statfsSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hasSimulatorSupportOwnership } from "@/lib/automation/simulator-support-incidents";
import { backgroundVersion } from "@/lib/automation/simulator-background-check";
import { calendarRecoveryVersion, enrollment } from "@/lib/simulators/calendar-recovery";
import { countRecoveries, measure, outdoorProofVersion, progressVersion, rosterSchema, sampleSchema, sampleWindow } from "@/lib/automation/responder-progress";
import manifest from "../../tools/local-chrome-reader/manifest.json";

const home=join(process.env.USERPROFILE!, ".codex");
const dir=join(home,"automations","tee-time-spot-course-support-responder");
const file=(name:string)=>join(dir,name);
const read=(name:string)=>readFileSync(file(name),"utf8");
const enabled=()=>/^status = "ACTIVE"\r?$/m.test(read("automation.toml")) && read("automation.toml").includes("--all-courses");
const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8",windowsHide:true,timeout:10000}).trim();
const apply=process.argv[2]==="--scheduled";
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
  const cohort=createHash("sha256").update(JSON.stringify(roster)).digest("hex");
  const [worker,reader,calendar,outdoor,rentals,last,proofs]=await Promise.all([
    prisma.automationWorkerState.findUnique({where:{workerKey:"course-support-responder"}}),
    prisma.localReaderAgent.findFirst({where:{buildId:"chrome-extension-"+manifest.version},orderBy:{lastSeenAt:"desc"},select:{lastSeenAt:true}}),
    prisma.simulatorCalendar.findFirst({where:{observedAt:{not:null},failure:null},orderBy:{observedAt:"desc"},select:{observedAt:true}}),
    prisma.course.findMany({where:{id:{in:roster.outdoor}},select:{id:true,monitoringStatus:{select:{state:true}},
      supportIncident:{select:{status:true,resolution:true,cycle:true,decisionActorId:true,decisionAt:true}}}}),
    prisma.courseOffering.findMany({where:{id:{in:roster.simulators},kind:"SIMULATOR",active:true},select:{
      id:true,monitoringState:true,monitoringRevision:true,simulatorSupportIncident:{select:{status:true}},
      publicCalendar:{select:{observedAt:true,failure:true}}}}),
    prisma.automationRun.findFirst({where:{promptVersion:progressVersion},orderBy:{startedAt:"desc"},select:{audit:true}}),
    prisma.automationRun.findMany({where:{startedAt:{gte:start},status:"COMPLETED",
      promptVersion:{in:[outdoorProofVersion,calendarRecoveryVersion,backgroundVersion]},
      outcome:{in:["outdoor_verified","public_calendar_verified","public_rental_verified"]}},
      orderBy:{startedAt:"desc"},take:256,select:{audit:true,completedAt:true,promptVersion:true,runtimeVersion:true}}),
  ]);
  const checked=Date.now();
  const prev=sampleSchema.safeParse(last?.audit);
  const previous=prev.success && prev.data.cohort===cohort ? prev.data:null;
  const receipts=proofs.flatMap(p=>{
    if(!p.completedAt || !/^[a-f0-9]{40}$/.test(p.runtimeVersion??"")) return [];
    const a=z.object({scheduled:z.boolean().optional(),courseId:z.string().optional(),offeringId:z.string().optional(),cycle:z.number().optional(),
      revision:z.number().optional(),version:z.string().optional(),observations:z.array(z.unknown()).length(2).optional(),
      previous:z.iso.datetime().optional(),current:z.iso.datetime().optional()}).safeParse(p.audit);
    if(!a.success || p.promptVersion===backgroundVersion && !a.data.scheduled) return [];
    if(p.promptVersion===calendarRecoveryVersion) {
      if(!a.data.previous || !a.data.current || a.data.previous>=a.data.current || a.data.version!==p.runtimeVersion) return [];
    } else if(!a.data.observations) return [];
    return [{...a.data,version:p.promptVersion,at:+p.completedAt}];
  });
  const totals=countRecoveries([
    ...outdoor.map(o=>({kind:"outdoor" as const,
      proof:receipts.find(p=>p.courseId===o.id && p.cycle===o.supportIncident?.cycle)?.at??null,
      healthy:o.monitoringStatus?.state==="HEALTHY" && o.supportIncident?.status==="RESOLVED" &&
        o.supportIncident.resolution==="MONITORING_RESTORED" && !o.supportIncident.decisionActorId})),
    ...rentals.map(o=>({kind:"simulator" as const,proof:receipts.find(p=>p.offeringId===o.id &&
      (p.revision??-2)+(p.version===backgroundVersion?1:0)===o.monitoringRevision)?.at??null,
      healthy:o.monitoringState==="HEALTHY" && o.simulatorSupportIncident?.status==="RESOLVED" &&
        (!o.publicCalendar || !!o.publicCalendar.observedAt && !o.publicCalendar.failure &&
          checked-+o.publicCalendar.observedAt<=300000)})),
  ],checked);
  const root=join(home,"worktrees"),disk=statfsSync(root);
  const reviewed=(name:string,ids:string[])=>{
    if(!existsSync(file(name))) return 0;
    const rows=z.array(z.object({id:z.string(),checked:z.iso.datetime()})).max(150).parse(JSON.parse(read(name)));
    return ids.filter(id=>rows.some(r=>r.id===id && Date.parse(r.checked)>=+start && Date.parse(r.checked)<=checked)).length;
  };
  const sample=measure({cohort,checked,...totals,complete:outdoor.length===27 && rentals.length===8,
    intervention:outdoor.some(o=>o.supportIncident?.decisionActorId && +(o.supportIncident.decisionAt??0)>(previous?.checked??+start)),
    paused:worker?.desiredState!=="ACTIVE",
    dispatch:worker?.lastOutcome==="all_courses_dispatch_complete"?+(worker.lastCompletedAt??0):0,
    chrome:+(reader?.lastSeenAt??0),calendars:+(calendar?.observedAt??0),
    worktrees:readdirSync(root).filter(n=>/^support-[a-f0-9-]{36}$/.test(n)).length,
    freeGB:Math.floor(disk.bavail*disk.bsize/2**30),
    removed:read("storage.log").split(/\r?\n/).filter(line=>line.endsWith(" removed") &&
      Date.parse(line.split(" ")[0])>=checked-86400000).length,
    reviewedOutdoor:reviewed("outdoor-sources.json",roster.outdoor),
    reviewedSimulators:reviewed("simulator-sources.json",roster.simulators)},previous);
  console.log(JSON.stringify(sample));
  if(!apply || !enabled() || runtimeVersion!==git("rev-parse","HEAD")) return;
  const id="responder-progress-"+cohort.slice(0,12)+"-"+sampleWindow(checked);
  await prisma.automationRun.createMany({skipDuplicates:true,data:[{id,promptVersion:progressVersion,runtimeVersion,
    startedAt:new Date(checked),completedAt:new Date(),status:"COMPLETED",audit:sample,
    outcome:sample.since?"observed":"interrupted"}]});
  if(!sample.interruptions.length) await enrollReviewedCalendars(roster.simulators,runtimeVersion);
}
main().catch(()=>{console.error("Responder observation unavailable");process.exitCode=1}).finally(()=>prisma.$disconnect());
