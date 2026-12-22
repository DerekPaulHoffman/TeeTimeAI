import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { prisma } from "@/lib/prisma";
import { calendarLead, chooseOutdoorWork, repeatOutdoorProof, type Attempt, type Review } from "@/lib/automation/outdoor-recovery";
import manifest from "../../tools/local-chrome-reader/manifest.json";
import {dueOpeningChecks} from "@/lib/automation/outdoor-opening-check";

const dir = join(process.env.USERPROFILE!, ".codex","automations","tee-time-spot-course-support-responder");
const read = (file:string) => readFileSync(join(dir,file),"utf8");
const enabled = () => /^status = "ACTIVE"\r?$/m.test(read("automation.toml"));
const file = "outdoor-recovery-results.json";
const apply = process.argv.includes("--apply");

async function main() {
  if (!enabled() || process.argv.slice(2).some(arg=>arg!=="--apply")) return;
  const ids:string[] = JSON.parse(read("outdoor-recovery-ids.json"));
  const roster:string[] = JSON.parse(read("outdoor-ids.json"));
  if (!Array.isArray(ids) || ids.length>100 || ids.some(id=>!/^c[a-z0-9]{20,32}$/.test(id)||!roster.includes(id))) throw Error("Invalid outdoor list");
  const report:Review[]=JSON.parse(read("outdoor-sources.json"));
  const leads=report.filter(r=>ids.includes(r.id) && calendarLead(r)).map(r=>r.id+":"+r.cycle);
  const prior:Record<string,Attempt>=existsSync(join(dir,file))?JSON.parse(read(file)):{};
  const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8",windowsHide:true,timeout:10000}).trim();
  if (apply) {
    const release=await (await fetch("https://teetimespot.com/api/local-reader/release",
      {redirect:"error",signal:AbortSignal.timeout(12000)})).json();
    if (release.commit!==git("rev-parse","HEAD") || release.version!==manifest.version ||
        git("status","--porcelain") || !process.env.AUTOMATION_API_KEY) throw Error("Awaiting clean production runtime");
    const session=await prisma.localReaderAgent.findFirst({where:{lastSeenAt:{gt:new Date(Date.now()-120000)},
      buildId:"chrome-extension-"+manifest.version},select:{deviceId:true}});
    if (!session) throw Error("Awaiting current reader");
    if (await prisma.teeSearch.count({where:{trafficClass:"TEST",mode:"OUTDOOR",syntheticMultiCycle:true,
      status:"ACTIVE",user:{clerkUserId:"synthetic-outdoor-verification-v1"}}})) {
      console.log({eligible:0,deferred:"Outdoor verification in progress"});
      return;
    }
  }
  const courses=await prisma.$queryRaw<{id:string;name:string;website:string|null;cycle:number;
    family:string;detectedBookingUrl:string|null;lateRead:boolean}[]>`
    SELECT c.id,c.name,c.website,i.cycle,c."providerFamilyKey" family,c."detectedBookingUrl",
      EXISTS (SELECT FROM "LocalReaderJob" j WHERE j."courseId"=c.id AND j.purpose='COURSE_VERIFICATION'
        AND j.status='COMPLETED' AND j."deviceId" IS NOT NULL AND j."teeSearchId" IS NULL AND j.players=2
        AND j."completedAt" > (now() AT TIME ZONE 'UTC') - interval '1 hour'
        AND j.result->>'status' IN ('AVAILABLE','NO_AVAILABILITY')) AS "lateRead"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    WHERE c.id=ANY(${ids}::text[]) AND c."isPublic" AND i.resolution IS NULL AND i."decisionAt" IS NULL
    AND i."activeBatchId" IS NULL AND i."activeRealSearchCount"=0
    AND ((i.status='NEEDS_HUMAN' AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt"<=now()
      OR ((c.id||':'||i.cycle::text)=ANY(${leads}::text[]) AND c."providerFamilyKey"='SOURCE_MISSING'
        AND c."detectedBookingUrl" IS NULL AND i."humanReviewReason"='AUTOMATION_STALLED'
        AND i."failureClass" IN ('MISSING_SOURCE','MISSING_METADATA'))))
      OR (i.status='AUTO_INVESTIGATING' AND i."nextAttemptAt"<=now()))
    AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
    AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
    AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
      WHERE p."courseId"=c.id AND t.status IN ('ACTIVE','PAUSED'))
    AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
      AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
  `;
  const work=chooseOutdoorWork(courses,report,prior,manifest.version);
  const follow=(await dueOpeningChecks(prisma,ids)).map(c=>({...c,reason:"awaiting_openings",
    fingerprint:JSON.stringify(["openings",c.cycle,c.url,manifest.version])}))
    .filter(c=>prior[c.id]?.fingerprint!==c.fingerprint || Date.now()-prior[c.id].checked>=86400000);
  const picks=follow.length?follow:work.filter((c,i)=>c.rank===work[0].rank &&
    work.findIndex(v=>v.name===c.name)===i).slice(0,5);
  console.log({apply,eligible:work.length+follow.length,selected:picks.map(c=>c.name)});
  if(!picks.length||!apply||!enabled()) return;
  const before=new Date();
  const run = (batch:typeof picks) => new Promise<void>((resolve,reject)=>{
    const child=spawn(process.execPath,["--import","tsx","scripts/automation/verify-outdoor.ts",
      "--responder","--rotation","--apply",...batch.map(c=>c.name)],{windowsHide:true,stdio:"inherit",
      env:{...process.env,OUTDOOR_RECOVERY_IDS:batch.map(c=>c.id).join(",")}});
    child.once("error",reject);
    child.once("exit",(code,signal)=>signal?reject(Error("Verification interrupted")):
      code===0?resolve():reject(Error("Verification did not complete")));
  });
  // The suppressed synthetic owner has room for one multi-course search.
  await run(picks);
  for(const c of picks) {
    const probes=await prisma.courseProbe.findMany({where:{courseId:c.id,observedAt:{gte:before},
      teeSearch:{trafficClass:"TEST",mode:"OUTDOOR",syntheticMultiCycle:true,createdAt:{gte:before},
        user:{clerkUserId:"synthetic-outdoor-verification-v1"}}},
      select:{courseId:true,teeSearchId:true,observedAt:true,outcome:true,runtimeVersion:true,message:true}});
    const status=await prisma.courseMonitoringStatus.findUnique({where:{courseId:c.id}});
    const confirmed=status?.state==="HEALTHY" && probes.length>0 &&
      probes.every(p=>p.teeSearchId===probes[0].teeSearchId) && repeatOutdoorProof(probes,c.id);
    const stillEmpty=(follow.length || ("website" in c && c.website==="https://www.papillion.org/1088/Eagle-Tara-Golf-Courses")) &&
      probes.filter(p=>p.outcome==="MATCH_FOUND").length<2;
    const outcome=confirmed?(stillEmpty?"awaiting_openings":"verified"):probes.length?"incomplete":c.reason;
    console.log(c.name,outcome);
    prior[c.id]={checked:Date.now(),fingerprint:c.fingerprint,outcome};
  }
  writeFileSync(join(dir,file+".tmp"),JSON.stringify(prior,null,2));
  renameSync(join(dir,file+".tmp"),join(dir,file));
}
main().catch(e=>{console.error(e instanceof Error?e.message.split("\n")[0]:"Outdoor verification unavailable");process.exitCode=1})
  .finally(()=>prisma.$disconnect());
