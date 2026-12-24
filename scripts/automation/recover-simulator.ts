import {execFileSync} from "node:child_process";
import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {z} from "zod";
import {prisma} from "@/lib/prisma";
import {backgroundScope,backgroundTarget,backgroundVersion,checkDay,verifiedRentalPair,type BackgroundTarget,type RentalProof} from "@/lib/automation/simulator-background-check";
import {executeAccessRecipe} from "@/lib/course-discovery/executor";
import {parseAccessRecipe,hashAccessRecipe,accessExecutionResultSchema} from "@/lib/course-discovery/recipe";
import {deriveCourseTrustedContext} from "@/lib/course-discovery/trusted-context";
import {readNativeOfficialIdentityPage} from "@/lib/course-discovery/native-official-page-reader";
import {runWithProviderRequestLease as requestLease} from "@/lib/automation/provider-request-lease";
import {getCourseLocalDate} from "@/lib/courses/inventory-horizon";
import {parseMindbodyAppointmentSource} from "@/lib/course-discovery/mindbody-appointment-grid";
import {rentalEvidence,unverifiedRental} from "@/lib/automation/simulator-public-rental";
import {rosterSchema} from "@/lib/automation/responder-progress";

const profile=z.object({tenant:z.string().regex(/^[a-z0-9_-]{3,100}$/),serviceName:z.literal("Simulator Booking"),
  serviceId:z.string().regex(/^[1-9]\d{0,9}$/),venueName:z.string().min(2).max(150)}).strict();
const origin="https://teetimespot.com";
const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8",windowsHide:true,timeout:10000}).trim();
async function release(){
  const config=join(process.env.USERPROFILE!, ".codex","automations","tee-time-spot-course-support-responder","automation.toml");
  const schedule=readFileSync(config,"utf8");
  if (!/^status = "ACTIVE"\r?$/m.test(schedule) || !schedule.includes("--all-courses")) throw Error("Schedule disabled");
  const sha=git("rev-parse","HEAD");
  const current=await (await fetch(origin+"/api/local-reader/release",{redirect:"error",signal:AbortSignal.timeout(12000)})).json();
  if(!process.env.AUTOMATION_API_KEY || current.commit!==sha || sha!==git("rev-parse","origin/main") ||
    git("status","--porcelain") || !/^[a-f0-9]{40}$/.test(sha)) throw Error("Release changed");
  return sha;
}

type Rental = NonNullable<Awaited<ReturnType<typeof unverifiedRental>>>;
class IncompleteRead extends Error {
  constructor(readonly reason:string,readonly stage:string | null) { super("Incomplete public result"); }
}
function label(value:unknown) {
  return typeof value==="string" && /^[A-Z_]{2,80}$/.test(value) ? value : null;
}
async function read(o:BackgroundTarget|Rental,runtime:string):Promise<{
  proof:RentalProof;metadata?:z.infer<typeof profile>;rental?:z.infer<typeof rentalEvidence>
}>{
  const date=checkDay(o.course.timeZone);
  if (!o.activeAccessRecipeId) {
    const response=await fetch(origin+"/api/automation/simulator-support/public-check",{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json","x-automation-key":process.env.AUTOMATION_API_KEY!},
      body:JSON.stringify({id:o.id,runtime,revision:o.monitoringRevision}),signal:AbortSignal.timeout(125000)});
    if(!response.ok) throw Error("Reader unavailable");
    const result=await response.json();
    const proof:RentalProof=result.proof;
    if(proof.runtime!==runtime || proof.date!==date || proof.offeringId!==o.id || proof.revision!==o.monitoringRevision ||
       proof.source!==JSON.stringify(result.metadata)) throw Error("Identity changed");
    if(o.publicAccessStatus==="UNVERIFIED"){
      const rental=rentalEvidence.parse(result.metadata);
      if(rental.venueName!==o.course.name) throw Error("Identity changed");
      return {rental,proof};
    }
    const metadata=profile.parse(result.metadata);
    if(metadata.venueName!==o.course.name || o.bookingUrl!=="https://clients.uschedule.com/"+metadata.tenant+"/booking")
      throw Error("Identity changed");
    return {metadata,proof};
  }
  const stored=await prisma.courseAccessRecipe.findFirstOrThrow({where:{id:o.activeAccessRecipeId,offeringId:o.id,courseId:o.courseId}});
  const recipe=parseAccessRecipe(stored.payload),trustedContext=deriveCourseTrustedContext(o.course);
  const source=parseMindbodyAppointmentSource(o.bookingUrl);
  if(recipe.engine!=="EXISTING_ADAPTER" ||
     !(source ? recipe.adapter.family==="MINDBODY" && recipe.adapter.protocol==="CLASSIC_APPOINTMENT_GRID" &&
       recipe.adapter.studioId===source.studioId && recipe.adapter.durationMinutes===60 :
       recipe.adapter.family==="USCHEDULE" && o.bookingUrl.startsWith("https://clients.uschedule.com/")) ||
     recipe.target.kind!=="SIMULATOR" || recipe.target.offeringId!==o.id || recipe.target.courseId!==o.courseId ||
     recipe.source.bookingUrl!==o.bookingUrl || recipe.source.officialUrl!==o.evidenceUrl ||
     recipe.source.venueName!==o.course.name || recipe.source.venueAddress!==o.course.address ||
     recipe.source.timeZone!==o.course.timeZone || hashAccessRecipe(recipe)!==stored.hash) throw Error("Stale recipe");
  const result=accessExecutionResultSchema.parse(await executeAccessRecipe(recipe,{
    date,durationMinutes:60,players:1,timeZone:o.course.timeZone,startTime:"00:00",endTime:"24:00",
  },{deadlineAt:new Date(Date.now()+90000),requestLease,trustedContext,localCapabilities:["LOCAL_CHROME"],
    readNativeOfficialPage:(source,url,deadline)=>readNativeOfficialIdentityPage(source,url,deadline,{requestLease,trustedContext})}));
  if(!result.complete || result.status!=="AVAILABLE" || result.evidence.recipeHash!==stored.hash ||
    result.slots.some(s=>!s.endsAt || Date.parse(s.endsAt)-Date.parse(s.startsAt)!==3600000 ||
      getCourseLocalDate(new Date(s.startsAt),o.course.timeZone)!==date)) {
    const diagnostic=result.evidence.diagnostic;
    throw new IncompleteRead(label(diagnostic?.code)??label(result.evidence.reason)??label(result.status)??"UNCONFIRMED",
      label(diagnostic?.mindbodyReplay?.stage));
  }
  return {proof:{observedAt:result.observedAt,date,runtime,offeringId:o.id,revision:o.monitoringRevision,
    starts:result.slots.length,source:stored.hash}};
}

// A fresh discovery report is only an ordering hint. The production server
// independently proves the physical venue, official link and dated inventory.
function newRentalIds() {
  const home=join(process.env.USERPROFILE!, ".codex","automations","tee-time-spot-course-support-responder");
  const path=join(home,"simulator-sources.json");
  if(!existsSync(path)) return [];
  try {
    const roster=rosterSchema.parse(JSON.parse(readFileSync(join(home,"responder-cohort.json"),"utf8")));
    const reports=z.array(z.object({id:z.string(),checked:z.iso.datetime(),reason:z.string(),urls:z.array(z.string()).max(4)}))
      .max(8).parse(JSON.parse(readFileSync(path,"utf8")));
    return reports.filter(r=>roster.simulators.includes(r.id) && r.reason==="CHECK_PUBLIC_SIMULATOR_LINKS" &&
      Date.parse(r.checked)<=Date.now() && Date.now()-Date.parse(r.checked)<86400000 &&
      r.urls.some(url=>/^https:\/\/[a-z][a-z0-9-]{1,60}\.as\.me\//.test(url))).map(r=>r.id);
  } catch { return []; }
}
async function main(){
  if(process.argv.slice(2).some(a=>a!=="--apply")) throw Error("Invalid arguments");
  const runtime=await release();
  const targets=await prisma.courseOffering.findMany({where:backgroundScope(new Date()),select:{id:true},
    take:30,orderBy:{updatedAt:"asc"}});
  const freshIds=newRentalIds();
  for(const id of new Set([...freshIds,...targets.map(o=>o.id)])){
    const target=freshIds.includes(id)?unverifiedRental:backgroundTarget;
    const o=await target(prisma,id);
    if(!o) continue;
    const since=new Date(Date.now()-6*3600000);
    const existing=await prisma.automationRun.findFirst({where:{promptVersion:backgroundVersion,
      startedAt:{gte:since},audit:{path:["offeringId"],equals:id}},select:{id:true}});
    if(existing) continue;
    const failed=await prisma.automationRun.findMany({where:{promptVersion:backgroundVersion,
      startedAt:{gte:new Date(Date.now()-86400000)},outcome:"public_rental_unconfirmed",runtimeVersion:runtime,
      AND:[{audit:{path:["offeringId"],equals:id}},{audit:{path:["revision"],equals:o.monitoringRevision}}]},
      select:{id:true},take:2});
    if(failed.length>=2) continue;
    console.log({selected:o.course.name});
    if(!process.argv.includes("--apply")) return;
    // One detached rental per turn. An incomplete attempt receives a bounded
    // cooldown even if the local process is interrupted.
    const audit={scheduled:process.env.SCHEDULED_VERIFICATION==="1",offeringId:id,incidentId:o.incident.id,revision:o.monitoringRevision};
    const run=await prisma.$transaction(async tx=>{
      if(await tx.automationRun.findFirst({where:{promptVersion:backgroundVersion,
        startedAt:{gte:since},audit:{path:["offeringId"],equals:id}}})) return null;
      return tx.automationRun.create({data:{promptVersion:backgroundVersion,runtimeVersion:runtime,audit,
        status:"COMPLETED",outcome:"verification_reserved",completedAt:new Date()}});
    },{isolationLevel:"Serializable"});
    if(!run) return;
    try{
      const a=await read(o,runtime);
      const b=await read(o,runtime);
      if(!verifiedRentalPair(a.proof,b.proof) || await release()!==runtime) throw Error("Proof changed");
      const now=new Date();
      await prisma.$transaction(async tx=>{
        const fresh=await target(tx,id);
        if(!fresh || +fresh.updatedAt!==+o.updatedAt || +fresh.course.updatedAt!==+o.course.updatedAt ||
           +fresh.incident.updatedAt!==+o.incident.updatedAt || fresh.incident.id!==o.incident.id) throw Error("Ownership changed");
        await tx.courseOffering.update({where:{id,updatedAt:o.updatedAt,monitoringRevision:o.monitoringRevision,observationToken:null},
          data:{monitoringRevision:{increment:1},monitoringState:"HEALTHY",monitoringVerifiedAt:now,
            ...(b.rental?{providerFamilyKey:"ACUITY",bookingUrl:b.rental.bookingUrl,evidenceUrl:o.course.website,
              verifiedAt:now,publicAccessStatus:"PUBLIC",automationEligibility:"ALLOWED",supportedDurationsMinutes:[60],
              providerMetadata:{ownerKey:b.rental.tenant,rentalProductIds:[b.rental.serviceId]}}:
              b.metadata?{providerFamilyKey:"USCHEDULE_SIM_BOOKING",providerMetadata:b.metadata,maxPartySize:1}:{})}});
        await tx.simulatorSupportIncident.update({where:{id:o.incident.id,updatedAt:o.incident.updatedAt,status:"AUTO_INVESTIGATING"},
          data:{status:"RESOLVED",resolvedAt:now,retryAt:null}});
        await tx.automationRun.update({where:{id:run.id},data:{outcome:"public_rental_verified",completedAt:now,
          audit:{...audit,date:a.proof.date,reader:b.metadata||b.rental?"deployed":"native",observations:[a.proof,b.proof]}}});
      },{isolationLevel:"Serializable",timeout:10000});
      console.log({verified:o.course.name,date:a.proof.date,starts:[a.proof.starts,b.proof.starts]});
    } catch (error) {
      const diagnostic=error instanceof IncompleteRead?{reason:error.reason,stage:error.stage}:{reason:"PUBLIC_CHECK_UNAVAILABLE"};
      await prisma.automationRun.updateMany({where:{id:run.id,outcome:"verification_reserved"},
        data:{status:"FAILED",completedAt:new Date(),outcome:"public_rental_unconfirmed",audit:{...audit,diagnostic}}});
      console.warn("Rental left unresolved. New proof is required.");
      process.exitCode=1;
    }
    return;
  }
  console.log({eligible:0});
}
main().catch(()=>{console.error("Public rental verification deferred");process.exitCode=1}).finally(()=>prisma.$disconnect());
