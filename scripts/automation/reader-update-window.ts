import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { calendarPreflightDelay, calendarWindow, freshMaintenanceHeartbeat, managedCalendarLease, ownsReaderWindow, readerCalendarQueries } from "@/lib/automation/reader-update-window";

// Read-only gate for the native PowerShell updater. No provider calls, new
// assignments, schedule writes, customer searches or delivery operations.
async function windowStatus() {
  const [stage,installed,target]=process.argv.slice(2);
  const owner=process.env.CODEX_THREAD_ID;
  const home=process.env.USERPROFILE;
  if(!home || !owner || !/^[a-f0-9-]{36}$/.test(owner) || !["before","calendar","drained"].includes(stage) ||
      ![installed,target].every(s=>/^[a-f0-9]{40}$/.test(s)) || installed===target) return "INVALID_REQUEST";
  const settings=join(home,".codex","automations","tee-time-spot-course-support-responder","automation.toml");
  const enabled=()=>/^status = "ACTIVE"\r?$/m.test(readFileSync(settings,"utf8"));
  if(!enabled()) return "PAUSED";
  for(const k of Object.keys(process.env)) if(/RESEND|EMAIL|SMTP|GOOGLE|DATABASE_URL/.test(k))delete process.env[k];
  const url=parseEnv(readFileSync("C:/dev/TeeTimeAI/.env.production.local","utf8")).DATABASE_URL?.trim();
  if(!url || !/^postgres(ql)?:$/.test(new URL(url).protocol) || !new URL(url).hostname.endsWith(".neon.tech")) return "DATABASE_REQUIRED";
  process.env.DATABASE_URL=url;
  const { prisma:p }=await import("@/lib/prisma");
  const started=Date.now();
  let requireCalendar=stage==="calendar";
  try {
    for(;;) {
      const now=new Date();
      const checks=readerCalendarQueries(now);
      const [worker,receipt,chrome,repair,batch,discovery,job,offerings,calendarLease,clock]=await p.$transaction([
        p.automationWorkerState.findUnique({where:{workerKey:"course-support-responder"},
          select:{desiredState:true,lastStartedAt:true,lastCompletedAt:true,lastOutcome:true,runnerVersion:true}}),
        p.automationRun.findFirst({where:{promptVersion:"responder-dispatch-completed-v1"},orderBy:{startedAt:"desc"},
          select:{id:true,ownerThreadId:true,startedAt:true,completedAt:true,status:true,outcome:true,runtimeVersion:true}}),
        p.localReaderAgent.findFirst(checks.chrome),
        p.automationRun.findFirst({where:{promptVersion:"course-support-course-dispatch-v1",status:"RUNNING"},select:{id:true}}),
        p.courseSupportBatch.findFirst({where:{status:{in:["CLAIMED","IMPLEMENTING","VERIFYING"]},
          leaseExpiresAt:{gt:now}},select:{id:true}}),
        p.courseDiscoveryJob.findFirst({where:{status:"RUNNING",OR:[{deadlineAt:{gt:now}},
          {deadlineAt:null},{leaseExpiresAt:{gt:now}}]},select:{id:true}}),
        p.localReaderJob.findFirst({where:{status:"LEASED",OR:[{jobExpiresAt:{gt:now}},{leaseExpiresAt:{gt:now}}]},select:{id:true}}),
        p.courseOffering.findMany(checks.offerings),
        p.simulatorCalendar.findFirst(checks.lease),
        p.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS "now"`,
      ],{isolationLevel:"RepeatableRead"});
      if(!enabled() || !ownsReaderWindow(worker,receipt,owner,target,Date.now()))return "DISPATCH_REQUIRED";
      if(!freshMaintenanceHeartbeat(chrome,clock[0]?.now))return "CHROME_REQUIRED";
      if(repair || batch || discovery || job)return "WORK_ACTIVE";
      if(requireCalendar){
        if(!managedCalendarLease(offerings,calendarLease,clock[0].now))return "WORK_ACTIVE";
        requireCalendar=false;
      }
      if(calendarWindow(offerings,installed,Date.now(),stage==="drained",calendarLease))return "IDLE";
      // Waiting is read-only. Never wait here once the supervisor is
      // drained, and never reuse a successful gate from a previous poll.
      if(stage==="drained")return "WAIT_FOR_CALENDARS";
      const wait=calendarPreflightDelay(offerings,started,worker?.lastCompletedAt,Date.now(),clock[0].now,!!calendarLease);
      if(!wait)return "WAIT_FOR_CALENDARS";
      await delay(wait);
    }
  } finally {await p.$disconnect();}
}
windowStatus().then(code=>console.log(code)).catch(()=>console.log("INSPECTION_FAILED"));
