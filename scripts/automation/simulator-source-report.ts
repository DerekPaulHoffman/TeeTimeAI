import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { inspectSimulatorSource } from "@/lib/automation/simulator-source-review";
import { rosterSchema } from "@/lib/automation/responder-progress";
import { hasSimulatorSupportOwnership } from "@/lib/automation/simulator-support-incidents";

const dir=join(process.env.USERPROFILE!, ".codex","automations","tee-time-spot-course-support-responder");
const file=join(dir,"simulator-sources.json");
const enabled=()=>{
  const schedule=readFileSync(join(dir,"automation.toml"),"utf8");
  return /^status = "ACTIVE"\r?$/m.test(schedule) && schedule.includes("--all-courses");
};
const report=z.object({id:z.string(),name:z.string(),binding:z.string(),reason:z.string(),urls:z.array(z.string()).max(4),
  fingerprint:z.string(),checked:z.iso.datetime(),changedAt:z.iso.datetime()});
async function main(){
  if(!enabled() || process.argv.length>3 || process.argv[2] && process.argv[2]!=="--scheduled") return;
  const scheduled=process.argv[2]==="--scheduled";
  const roster=rosterSchema.parse(JSON.parse(readFileSync(join(dir,"responder-cohort.json"),"utf8")));
  const cache=new Map((existsSync(file)?report.array().max(8).parse(JSON.parse(readFileSync(file,"utf8"))):[])
    .filter(row=>roster.simulators.includes(row.id)).map(row=>[row.id,row]));
  const rows=await prisma.courseOffering.findMany({where:{id:{in:roster.simulators},kind:"SIMULATOR",active:true,
    publicAccessStatus:{in:["PUBLIC","UNVERIFIED"]},monitoringMode:"AUTOMATIC",
    observationToken:null,publicCalendar:null,simulatorSupportIncident:{status:"AUTO_INVESTIGATING",resolvedAt:null},
    discoveryJobs:{none:{activeTargetKey:{not:null}}},preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}}},
    select:{id:true,bookingUrl:true,monitoringRevision:true,course:{select:{name:true,address:true,website:true}}}});
  const ct=(address:string|null)=>Number(/, CT \d{5}/.test(address??""));
  const queue=rows.sort((a,b)=>ct(b.course.address)-ct(a.course.address)||a.id.localeCompare(b.id));
  const worker=async()=>{
    while(enabled() && queue.length){
      const o=queue.shift();
      if(!o) return;
      const prior=cache.get(o.id);
      const binding=createHash("sha256").update(JSON.stringify([o.course,o.bookingUrl,o.monitoringRevision])).digest("hex");
      if(prior?.binding===binding && Date.now()-Date.parse(prior.checked)<86400000 && Date.now()>=Date.parse(prior.checked)) continue;
      if(await hasSimulatorSupportOwnership(prisma,o.id)) continue;
      const result=await inspectSimulatorSource({...o.course,bookingUrl:o.bookingUrl});
      const checked=new Date().toISOString();
      const changedAt=prior?.binding===binding && prior.fingerprint===result.fingerprint ? prior.changedAt : checked;
      cache.set(o.id,{id:o.id,name:o.course.name,binding,...result,checked,changedAt});
      if(scheduled && enabled()){
        writeFileSync(file+".tmp",JSON.stringify([...cache.values()],null,2),{mode:0o600});
        renameSync(file+".tmp",file);
      }
      console.log(o.course.name,result.reason,result.urls.length);
    }
  };
  await Promise.all([worker(),worker()]);
}
main().catch(()=>{console.error("Simulator source refresh incomplete");process.exitCode=1}).finally(()=>prisma.$disconnect());
