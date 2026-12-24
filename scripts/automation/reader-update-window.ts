import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { calendarWindow, ownsReaderWindow, readerCalendarQueries } from "@/lib/automation/reader-update-window";
import manifest from "../../tools/local-chrome-reader/manifest.json";

// Read-only gate for the native PowerShell updater. No provider calls, new
// assignments, schedule writes, customer searches or delivery operations.
async function windowStatus() {
  const [stage,installed,target]=process.argv.slice(2);
  const owner=process.env.CODEX_THREAD_ID;
  const home=process.env.USERPROFILE;
  if(!home || !owner || !/^[a-f0-9-]{36}$/.test(owner) || !["before","drained"].includes(stage) ||
      ![installed,target].every(s=>/^[a-f0-9]{40}$/.test(s)) || installed===target) return "INVALID_REQUEST";
  const settings=join(home,".codex","automations","tee-time-spot-course-support-responder","automation.toml");
  const enabled=()=>/^status = "ACTIVE"\r?$/m.test(readFileSync(settings,"utf8"));
  if(!enabled()) return "PAUSED";
  for(const k of Object.keys(process.env)) if(/RESEND|EMAIL|SMTP|GOOGLE|DATABASE_URL/.test(k))delete process.env[k];
  const url=parseEnv(readFileSync("C:/dev/TeeTimeAI/.env.production.local","utf8")).DATABASE_URL?.trim();
  if(!url || !/^postgres(ql)?:$/.test(new URL(url).protocol) || !new URL(url).hostname.endsWith(".neon.tech")) return "DATABASE_REQUIRED";
  process.env.DATABASE_URL=url;
  const { prisma:p }=await import("@/lib/prisma");
  const deadline=Date.now()+120000;
  try {
    for(;;) {
      const now=new Date();
      const checks=readerCalendarQueries(now);
      const [worker,receipt,chrome,repair,batch,discovery,job,offerings,calendarLease]=await p.$transaction([
        p.automationWorkerState.findUnique({where:{workerKey:"course-support-responder"},
          select:{desiredState:true,lastStartedAt:true,lastCompletedAt:true,lastOutcome:true,runnerVersion:true}}),
        p.automationRun.findFirst({where:{promptVersion:"responder-dispatch-completed-v1"},orderBy:{startedAt:"desc"},
          select:{id:true,ownerThreadId:true,startedAt:true,completedAt:true,status:true,outcome:true,runtimeVersion:true}}),
        p.localReaderAgent.findFirst({where:{lastSeenAt:{lte:now,gte:new Date(+now-120000)},
          buildId:"chrome-extension-"+manifest.version},select:{lastSeenAt:true}}),
        p.automationRun.findFirst({where:{promptVersion:"course-support-course-dispatch-v1",status:"RUNNING"},select:{id:true}}),
        p.courseSupportBatch.findFirst({where:{status:{in:["CLAIMED","IMPLEMENTING","VERIFYING"]},
          leaseExpiresAt:{gt:now}},select:{id:true}}),
        p.courseDiscoveryJob.findFirst({where:{status:"RUNNING",OR:[{deadlineAt:{gt:now}},
          {deadlineAt:null},{leaseExpiresAt:{gt:now}}]},select:{id:true}}),
        p.localReaderJob.findFirst({where:{status:"LEASED",OR:[{jobExpiresAt:{gt:now}},{leaseExpiresAt:{gt:now}}]},select:{id:true}}),
        p.courseOffering.findMany(checks.offerings),
        p.simulatorCalendar.findFirst(checks.lease),
      ],{isolationLevel:"RepeatableRead"});
      if(!enabled() || !ownsReaderWindow(worker,receipt,owner,target,Date.now()))return "DISPATCH_REQUIRED";
      if(!chrome || Date.now()-+chrome.lastSeenAt>120000)return "CHROME_REQUIRED";
      if(repair || batch || discovery || job)return "WORK_ACTIVE";
      if(calendarWindow(offerings,installed,Date.now(),stage==="drained",calendarLease))return "IDLE";
      if(stage==="drained" || Date.now()>=deadline)return "WAIT_FOR_CALENDARS";
      await delay(4000);
    }
  } finally {await p.$disconnect();}
}
windowStatus().then(code=>console.log(code)).catch(()=>console.log("INSPECTION_FAILED"));
