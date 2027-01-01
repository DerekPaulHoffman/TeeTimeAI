import {execFileSync} from "node:child_process";
import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {z} from "zod";
import {prisma} from "@/lib/prisma";
import {backgroundScope,backgroundTarget,backgroundVersion,verificationWindow,checkDay,canChangeWindow,verifiedRentalPair,type BackgroundTarget,type RentalProof} from "@/lib/automation/simulator-background-check";
import {bayScope,baySource,bayTarget,readyBayReader,observeBays,saveBayRecipe,confirmSavedBays} from "@/lib/automation/simulator-bay-recovery";
import {transitionPlan,transitionScope,transitionTarget} from "@/lib/automation/simulator-calendar-transition";
import {acuityCalendarRecoveryObservationSchema} from "@/lib/automation/acuity-calendar-recovery";
import {verifyAcuityCalendarRecoveryContact} from "@/lib/automation/acuity-calendar-recovery-local";
import {fiveIronEvidence,isFiveIronSource} from "@/lib/automation/five-iron-recovery";
import {hostedSource,hostedEvidence} from "@/lib/automation/hosted-simulator-rental";
import {rentalWrites,verificationTime} from "@/lib/automation/rental-verification-writes";
import {executeAccessRecipe} from "@/lib/course-discovery/executor";
import {withSimulatorRecoveryChrome} from "@/lib/course-discovery/public-browser-launch";
import {prepareSimulatorRecoveryChrome} from "./simulator-calendar-browser";
import {recoverReaderTemporary} from "./reader-temporary-recovery";
import {parseAccessRecipe,hashAccessRecipe,accessExecutionResultSchema} from "@/lib/course-discovery/recipe";
import {deriveCourseTrustedContext} from "@/lib/course-discovery/trusted-context";
import {readNativeOfficialIdentityPage} from "@/lib/course-discovery/native-official-page-reader";
import {runWithProviderRequestLease as requestLease} from "@/lib/automation/provider-request-lease";
import {getCourseLocalDate} from "@/lib/courses/inventory-horizon";
import {parseMindbodyAppointmentSource} from "@/lib/course-discovery/mindbody-appointment-grid";
import {isXGolfSource,verifyXGolfSource} from "@/lib/automation/xgolf-source";
import {rentalEvidence,poolSource,poolEvidence,unverifiedRental} from "@/lib/automation/simulator-public-rental";
import {rosterSchema} from "@/lib/automation/responder-progress";
import {reserveScheduledSimulatorRevalidation,currentSimulatorRevalidationTarget,observeSimulatorRevalidationRecipe,
  revalidationObservationSchema,settleSimulatorRevalidation,unconfirmedRevalidation,type RevalidationObservation} from "@/lib/automation/simulator-revalidation";
import {canStartSimulatorRevalidation,revalidationReadStopMs} from "@/lib/automation/simulator-revalidation-observation";
import {runSimulatorVerificationGroups} from "@/lib/automation/simulator-verification-groups";

const profile=z.object({tenant:z.string().regex(/^[a-z0-9_-]{3,100}$/),serviceName:z.literal("Simulator Booking"),
  serviceId:z.string().regex(/^[1-9]\d{0,9}$/),venueName:z.string().min(2).max(150)}).strict();
const origin="https://teetimespot.com";
const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8",windowsHide:true,timeout:10000}).trim();
function requireSchedule(){
  const config=join(process.env.USERPROFILE!, ".codex","automations","tee-time-spot-course-support-responder","automation.toml");
  const schedule=readFileSync(config,"utf8");
  if (!/^status = "ACTIVE"\r?$/m.test(schedule) || !schedule.includes("--all-courses")) throw Error("Schedule disabled");
}
function sameLocalRelease(runtime:string) {
  requireSchedule();
  const refs=execFileSync("git",["rev-parse","HEAD","refs/remotes/origin/main"],
    {encoding:"utf8",windowsHide:true,timeout:1000}).trim().split(/\r?\n/);
  return refs.length===2 && refs[0]===runtime && refs[1]===runtime;
}
async function release(){
  requireSchedule();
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
type Transition=NonNullable<Awaited<ReturnType<typeof transitionTarget>>>;
function isTransition(o:BackgroundTarget|Rental|Transition):o is Transition { return "storedRecipe" in o; }
async function publicCheck(o:BackgroundTarget|Rental|Transition,runtime:string) {
    const response=await fetch(origin+"/api/automation/simulator-support/public-check",{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json","x-automation-key":process.env.AUTOMATION_API_KEY!},
      body:JSON.stringify({id:o.id,runtime,revision:o.monitoringRevision}),signal:AbortSignal.timeout(125000)});
    if(!response.ok) throw Error("Reader unavailable");
    return response.json();
}
async function read(o:BackgroundTarget|Rental|Transition,runtime:string,window:ReturnType<typeof verificationWindow>):Promise<{
  proof:RentalProof;metadata?:z.infer<typeof profile>;rental?:z.infer<typeof rentalEvidence>;
  hosted?:z.infer<typeof hostedEvidence>;
  five?:z.infer<typeof fiveIronEvidence>;transition?:z.infer<typeof acuityCalendarRecoveryObservationSchema>
}>{
  const {date,startTime,endTime,budget}=window;
  if(isTransition(o)) {
    const transition=acuityCalendarRecoveryObservationSchema.parse(await publicCheck(o,runtime));
    return {transition,proof:transition.proof};
  }
  if (!o.activeAccessRecipeId) {
    const result=await publicCheck(o,runtime);
    const proof:RentalProof=result.proof;
    if(proof.runtime!==runtime || proof.date!==date || proof.offeringId!==o.id || proof.revision!==o.monitoringRevision ||
       proof.source!==JSON.stringify(result.metadata)) throw Error("Identity changed");
    if(o.publicAccessStatus==="UNVERIFIED"){
      if(hostedSource(o)) return {hosted:hostedEvidence.parse(result.metadata),proof};
      if(isFiveIronSource(o.bookingUrl)) return {five:fiveIronEvidence.parse(result.metadata),proof};
      const pool=poolSource(o);
      const rental=(pool?poolEvidence:rentalEvidence).parse(result.metadata);
      if(pool && new URL("/",rental.bookingUrl).href!==pool.entryUrl) throw Error("Changed calendar");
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
    date,durationMinutes:60,players:1,timeZone:o.course.timeZone,startTime,endTime,
  },{deadlineAt:new Date(Date.now()+budget),requestLease,trustedContext,localCapabilities:["LOCAL_CHROME"],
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
      r.urls.some(url=>url==="https://fiveirongolf.com/book-now" || /^https:\/\/[a-z][a-z0-9-]{1,60}\.as\.me\//.test(url))).map(r=>r.id);
  } catch { return []; }
}
async function revalidateHealthySimulators(ids:string[],runtime:string,limit:number) {
  if (!process.argv.includes("--apply") || process.env.SCHEDULED_VERIFICATION!=="1") return 0;
  let count=0;
  for(;count<limit;count++) {
    if(!canStartSimulatorRevalidation(process.uptime()*1000)) break;
    if(await release()!==runtime) throw Error("Revalidation release changed");
    if(!canStartSimulatorRevalidation(process.uptime()*1000)) break;
    const current=await reserveScheduledSimulatorRevalidation(ids,runtime,release,sameLocalRelease);
    if(!current) break;
    const r=current.reservation,observations:RevalidationObservation[]=[];
    for(let n=0;n<2;n++) {
      const remaining=revalidationReadStopMs-process.uptime()*1000;
      if(remaining<=0) break;
      const fresh=await prisma.$transaction(tx=>currentSimulatorRevalidationTarget(tx,{
        id:r.offeringId,reservationId:r.reservationId,revision:r.revision,runtime,
      }),{timeout:10000});
      if (!fresh || await release()!==runtime) break;
      const deadlineAt=new Date(Date.now()+Math.max(0,revalidationReadStopMs-process.uptime()*1000));
      if(+deadlineAt<=Date.now()) break;
      if(r.transport==="LOCAL_RECIPE") observations.push(await observeSimulatorRevalidationRecipe(fresh,n===1,{
        deadlineAt,firstRead:observations[0],
        onIncompleteGrid:detail=>console.log({incompleteGrid:current.offering.course.name,date:r.date,read:n+1,...detail}),
      }));
      else {
        try {
          const response=await fetch(origin+"/api/automation/simulator-support/revalidation",{method:"POST",redirect:"error",
            headers:{"Content-Type":"application/json","x-automation-key":process.env.AUTOMATION_API_KEY!},
            body:JSON.stringify({id:r.offeringId,reservationId:r.reservationId,revision:r.revision,runtime}),
            signal:AbortSignal.timeout(Math.max(1,Math.min(120000,+deadlineAt-Date.now())))});
          if(!response.ok) throw Error("Revalidation unavailable");
          observations.push(revalidationObservationSchema.parse(await response.json()));
        } catch {observations.push(unconfirmedRevalidation(r,r.date,"PROVIDER_UNCONFIRMED"));}
      }
    }
    if(await release()!==runtime) throw Error("Revalidation release changed");
    const result=await settleSimulatorRevalidation(r,observations);
    console.log({revalidated:current.offering.course.name,outcome:result.outcome});
  }
  return count;
}
async function main(){
  if(process.argv.slice(2).some(a=>a!=="--apply")) throw Error("Invalid arguments");
  const runtime=await release();
  if(process.platform==="win32" && process.argv.includes("--apply") && process.env.SCHEDULED_VERIFICATION==="1"){
    // No browser or verification slot is held while checking old owners.
    void recoverReaderTemporary().then(removed=>console.log({readerFoldersRemoved:removed}))
      .catch(()=>console.warn("Reader folder cleanup deferred"));
  }
  const targets=await prisma.courseOffering.findMany({where:{OR:[backgroundScope(new Date()),transitionScope(new Date())]},select:{id:true,providerFamilyKey:true},
    take:30,orderBy:{updatedAt:"asc"}});
  const roster=rosterSchema.parse(JSON.parse(readFileSync(join(process.env.USERPROFILE!, ".codex","automations",
    "tee-time-spot-course-support-responder","responder-cohort.json"),"utf8")));
  const leads=await prisma.courseOffering.findMany({where:{id:{in:roster.simulators},kind:"SIMULATOR",publicAccessStatus:"UNVERIFIED"},
    select:{id:true,bookingUrl:true,course:{select:{name:true,website:true,address:true,timeZone:true}}}});
  const bays=new Set<string>();
  if(process.env.SCHEDULED_VERIFICATION==="1" && await readyBayReader(prisma,runtime,new Date())) {
    const entries=await prisma.courseOffering.findMany({where:{...bayScope(new Date()),id:{in:roster.simulators}},
      select:{id:true,bookingUrl:true,evidenceUrl:true,course:{select:{website:true}}}});
    for(const entry of entries) if(baySource(entry)) bays.add(entry.id);
  }
  const hosted=new Set(leads.filter(hostedSource).map(o=>o.id));
  // A saved discovery hint can outlive a repair. Only currently unverified
  // offerings belong to that group. Leave resolved ones in the normal rotation.
  const freshIds=[...newRentalIds().filter(id=>leads.some(o=>o.id===id)),...hosted,
    ...leads.filter(o=>poolSource(o)||isFiveIronSource(o.bookingUrl??"")).map(o=>o.id)];
  const legacy=new Set(targets.filter(o=>o.providerFamilyKey==="ACUITY").map(o=>o.id));
  // Reserve independently, allowing at most one candidate per provider group.
  // One slow browser session must not starve other venues or spawn extra checkouts.
  const brand=new Set(leads.filter(o=>isFiveIronSource(o.bookingUrl??"")).map(o=>o.id));
  const groups=[
    [...new Set([...legacy,...freshIds.filter(id=>!brand.has(id) && !hosted.has(id))])],
    [...brand],
    [...hosted],
    [...bays],
    targets.map(o=>o.id).filter(id=>!legacy.has(id) && !freshIds.includes(id)),
  ];
  const write=rentalWrites();
  const runGroup=async (ids:string[])=>{
    for(const id of ids){
      const target=bays.has(id)?bayTarget:legacy.has(id)?transitionTarget:freshIds.includes(id)?unverifiedRental:backgroundTarget;
      const candidate=bays.has(id)?await bayTarget(prisma,id):null;
      const o=bays.has(id)?candidate:await target(prisma,id);
      if(!o) continue;
      // Server calendar reads choose their own future day. When the venue
      // is about to roll over, align both reads to the new local date.
      if(process.argv.includes("--apply") &&
         checkDay(o.course.timeZone)!==checkDay(o.course.timeZone,new Date(Date.now()+45000))) {
        await new Promise(resolve=>setTimeout(resolve,46000));
        if(await release()!==runtime) return false;
      }
      const since=new Date(Date.now()-6*3600000);
      // Keep a single date across both proofs even when the venue crosses midnight.
      const window=verificationWindow(o.bookingUrl,o.course.timeZone);
      const audit={scheduled:process.env.SCHEDULED_VERIFICATION==="1",offeringId:id,incidentId:o.incident.id,revision:o.monitoringRevision,
        strategy:candidate?"numbered-bays-v1":isTransition(o)?"named-calendars-db-time-v1":window.strategy,startTime:candidate?"10:00":window.startTime,endTime:candidate?"12:00":window.endTime};
      const recent={promptVersion:backgroundVersion,startedAt:{gte:since},audit:{path:["offeringId"],equals:id}};
      const existing=await prisma.automationRun.findFirst({where:recent,orderBy:{startedAt:"desc"},
        select:{id:true,startedAt:true,completedAt:true,audit:true,outcome:true}});
      if(existing && !canChangeWindow(existing,audit)) continue;
      const failed=await prisma.automationRun.findMany({where:{promptVersion:backgroundVersion,
        startedAt:{gte:new Date(Date.now()-86400000)},outcome:"public_rental_unconfirmed",runtimeVersion:runtime,
        AND:[{audit:{path:["offeringId"],equals:id}},{audit:{path:["revision"],equals:o.monitoringRevision}}]},
        select:{id:true},take:2});
      if(failed.length>=2) continue;
      console.log({selected:o.course.name});
      if(!process.argv.includes("--apply")) return true;
      // An incomplete attempt receives a bounded
      // cooldown even if the local process is interrupted.
      const run=await write(()=>prisma.$transaction(async tx=>{
        const current=await tx.automationRun.findFirst({where:recent,orderBy:{startedAt:"desc"},
          select:{id:true,startedAt:true,completedAt:true,audit:true,outcome:true}});
        if(current && (current.id!==existing?.id || !canChangeWindow(current,audit))) return null;
        return tx.automationRun.create({data:{promptVersion:backgroundVersion,runtimeVersion:runtime,audit,
          status:"COMPLETED",outcome:"verification_reserved",completedAt:new Date()}});
      },{isolationLevel:"Serializable",timeout:10000}));
      if(!run) continue;
      try{
        const stillOwned=await target(prisma,id);
        if(!stillOwned || +stillOwned.updatedAt!==+o.updatedAt || +stillOwned.incident.updatedAt!==+o.incident.updatedAt ||
          +stillOwned.course.updatedAt!==+o.course.updatedAt) throw Error("Ownership changed");
        const pool=poolSource(o);
        const attestation=pool && isXGolfSource(o) ? await verifyXGolfSource(o) : undefined;
        if(pool && (!attestation || attestation.entryUrl!==pool.entryUrl || attestation.officialUrl!==pool.officialUrl))
          throw Error("Unconfirmed source");
        const contact=isTransition(o) ? await verifyAcuityCalendarRecoveryContact({
          offering:o,storedRecipe:o.storedRecipe,deadlineAt:new Date(Date.now()+30000),
        },{nativeDependencies:{requestLease}}) : undefined;
        const bayReads=candidate ? await observeBays(candidate,runtime,window.date) : null;
        const a:Awaited<ReturnType<typeof read>>=bayReads?.first??await read(o,runtime,window);
        const b:Awaited<ReturnType<typeof read>>=bayReads?.second??await read(o,runtime,window);
        if(await release()!==runtime) throw Error("Proof changed");
        await write(()=>prisma.$transaction(async tx=>{
          const now=await verificationTime(tx);
          if(!bayReads && !verifiedRentalPair(a.proof,b.proof,+now)) throw Error("Proof changed");
          if(pool && (!attestation || !b.rental || b.rental.calendarId!=="any" ||
            !(Date.parse(attestation.observedAt)>=+now-300000 && Date.parse(attestation.observedAt)<=Date.parse(a.proof.observedAt))))
            throw Error("Stale identity");
          const switchPlan=contact && isTransition(o)
            ? await transitionPlan(tx,o,{first:a.transition,second:b.transition,contact,runtime,now}) : null;
          if(isTransition(o) && !switchPlan) throw Error("Missing independent contact");
          const fresh=switchPlan ? o : await target(tx,id);
          if(!fresh || +fresh.updatedAt!==+o.updatedAt || +fresh.course.updatedAt!==+o.course.updatedAt ||
             +fresh.incident.updatedAt!==+o.incident.updatedAt || fresh.incident.id!==o.incident.id) throw Error("Ownership changed");
          const bayData=candidate && bayReads ? await saveBayRecipe(tx,candidate,bayReads,run.id,runtime,now) : null;
          if(!!bayReads!==!!bayData) throw Error("Bay proof changed");
          await tx.courseOffering.update({where:{id,updatedAt:o.updatedAt,monitoringRevision:o.monitoringRevision,observationToken:null,
            activeAccessRecipeId:o.activeAccessRecipeId},
            data:{monitoringRevision:{increment:1},monitoringState:"HEALTHY",monitoringVerifiedAt:now,
              ...(bayData ?? switchPlan?.data ?? (b.hosted?{providerFamilyKey:"USCHEDULE",bookingUrl:b.hosted.bookingUrl,
                evidenceUrl:b.hosted.officialUrl,verifiedAt:now,publicAccessStatus:"PUBLIC",automationEligibility:"ALLOWED",
                maxPartySize:null,supportedDurationsMinutes:[60],providerMetadata:{tenant:b.hosted.tenant,
                  serviceId:b.hosted.serviceId,serviceName:b.hosted.serviceName}}:b.five?{providerFamilyKey:"FIVE_IRON",providerMetadata:b.five,maxPartySize:6,
                bookingUrl:"https://app.5iron.golf/book/simulators",evidenceUrl:o.course.website,verifiedAt:now,
                publicAccessStatus:"PUBLIC",automationEligibility:"ALLOWED",supportedDurationsMinutes:[60]}:b.rental?{providerFamilyKey:"ACUITY",bookingUrl:b.rental.bookingUrl,evidenceUrl:pool?.officialUrl??o.course.website,
                verifiedAt:now,publicAccessStatus:"PUBLIC",automationEligibility:"ALLOWED",supportedDurationsMinutes:[60],
                providerMetadata:{ownerKey:b.rental.tenant,rentalProductIds:[b.rental.serviceId]}}:
                b.metadata?{providerFamilyKey:"USCHEDULE_SIM_BOOKING",providerMetadata:b.metadata,maxPartySize:1}:{}))}});
          if(candidate && bayReads) await confirmSavedBays(tx,candidate,bayReads);
          await tx.simulatorSupportIncident.update({where:{id:o.incident.id,updatedAt:o.incident.updatedAt,status:"AUTO_INVESTIGATING"},
            data:{status:"RESOLVED",resolvedAt:now,retryAt:null}});
          await tx.automationRun.update({where:{id:run.id,outcome:"verification_reserved"},data:{outcome:"public_rental_verified",completedAt:now,
            audit:{...audit,date:a.proof.date,reader:switchPlan||b.hosted||b.five||b.metadata||b.rental?"deployed":"native",
              ...(attestation?{contactWitness:attestation.witness,contactObservedAt:attestation.observedAt}:{}),
              ...(switchPlan?.audit??{observations:[a.proof,b.proof]})}}});
        },{isolationLevel:"Serializable",timeout:10000}));
        console.log({verified:o.course.name,date:a.proof.date,starts:[a.proof.starts,b.proof.starts]});
      } catch (error) {
        const diagnostic=error instanceof IncompleteRead?{reason:error.reason,stage:error.stage}:{reason:
          error instanceof Error && /^(?:ACUITY_CALENDAR_RECOVERY_|XGOLF_|BAY_|PLAYBYPOINT_)[A-Z_]{1,70}$/.test(error.message)
            ? error.message:"PUBLIC_CHECK_UNAVAILABLE"};
        await prisma.automationRun.updateMany({where:{id:run.id,outcome:"verification_reserved"},
          data:{status:"FAILED",completedAt:new Date(),outcome:"public_rental_unconfirmed",audit:{...audit,diagnostic}}});
        console.warn("Rental left unresolved. New proof is required.");
        process.exitCode=1;
      }
      return true;
    }
    return false;
  };
  const selected=await runSimulatorVerificationGroups(roster.simulators,groups,runGroup,
    (ids,limit)=>revalidateHealthySimulators(ids,runtime,limit));
  if(!selected) console.log({eligible:0});
}
const recovery = process.platform === "win32" ? withSimulatorRecoveryChrome(prepareSimulatorRecoveryChrome, main) : main();
recovery.catch(()=>{console.error("Public rental verification deferred");process.exitCode=1}).finally(()=>prisma.$disconnect());
