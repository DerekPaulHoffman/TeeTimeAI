import {createHash} from "node:crypto";
import type {Prisma,PrismaClient} from "@prisma/client";
import {z} from "zod";
import {confirmedOutdoorReadTime, independentOutdoorChecks, outdoorProofFields, type OutdoorProofProbe} from "./outdoor-monitoring-proof";
import {outdoorVerificationWhere,stoppedBeforeLaunch,unstartedOutdoorWaitMs} from "./outdoor-verification-owner";
import {sheetRechecks} from "./outdoor-sheet-recheck";
import {tenForeOutdoorPair} from "./outdoor-tenfore-proof";
import {lakesideOutdoorPair} from "./outdoor-lakeside-proof";
import {outdoorProofVersion} from "./responder-progress";

type Probe=OutdoorProofProbe & {offeringId:string|null};
const fields={...outdoorProofFields,courseId:true,offeringId:true,observedAt:true,outcome:true,runtimeVersion:true,message:true} as const;
const release=/^[a-f0-9]{40}$/;
const launchVersion="responder-opening-check-v1";
export const openingMarkerId=(search:string,course:string)=>"outdoor-opening-"+search+"-"+course;
export const openingProofId=(search:string,course:string)=>"outdoor-openings-confirmed-"+search+"-"+course;
const launch=z.object({courseId:z.string(),offeringId:z.string(),incidentId:z.string(),cycle:z.number().int().positive(),
  revision:z.number().int(),resolved:z.iso.datetime(),searchId:z.string(),timeZone:z.string().min(1).optional(),
  source:z.string().regex(/^[a-f0-9]{64}$/)});
type Launch=z.infer<typeof launch>;
const firstLaunch=launch.omit({resolved:true}).extend({initial:z.literal(true),timeZone:z.string().min(1)}).strict();
type FirstLaunch=z.infer<typeof firstLaunch>;
type CalendarChange={id:string;cycle:number;revision:number;incidentId:string;url:string};
const markerSchema=z.union([firstLaunch,launch.strict()]);
type DB=Prisma.TransactionClient;

export function latestOpeningPair(probes:readonly Probe[],target:{
  courseId:string;offeringId:string;searchId:string;runtime:string;day:string;createdAt:Date;now:Date;
}) {
  const [second,first,third]=[...probes].sort((a,b)=>+b.observedAt-+a.observedAt);
  if(!first || !second || third && +first.observedAt===+third.observedAt ||
      !release.test(target.runtime) || !independentOutdoorChecks(first,second))return null;
  for(const p of [first,second]) {
    const raw=p.rawSummary as {publicAvailability:{date:string;times:{startsAt:string}[]}};
    if(p.outcome!=="MATCH_FOUND" || p.courseId!==target.courseId || p.teeSearchId!==target.searchId ||
        p.runtimeVersion!==target.runtime || p.observedAt>target.now || raw.publicAvailability.date!==target.day ||
        !raw.publicAvailability.times.some(t=>Date.parse(t.startsAt)>+p.observedAt) ||
        +p.observedAt>+target.createdAt+15*60000 ||
        (p.offeringId!==null && p.offeringId!==target.offeringId) ||
        confirmedOutdoorReadTime(p)!<=+target.createdAt)return null;
  }
  return [first,second] as const;
}

const sourceFields={name:true,address:true,website:true,detectedBookingUrl:true,providerFamilyKey:true,
  bookingMetadata:true,monitoringMode:true,bookingAccessMode:true,automationEligibility:true} as const;
const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const restored={engineeringOnly:true,status:"RESOLVED",resolution:"MONITORING_RESTORED",decisionActorId:null,
  decisionAt:null,activeBatchId:null,activeRealSearchCount:0} as const;
const publicCourse={isPublic:true,activeAccessRecipeId:null,bookingAccessMode:"PUBLIC_SIGNED_OUT",
  OR:[{automationEligibility:"ALLOWED"},{monitoringMode:"LOCAL_READER_ONLY",
    providerFamilyKey:{in:["PUBLIC_SHEET","TENFORE"]},automationEligibility:"NEEDS_REVIEW"}],
  monitoringStatus:{state:"HEALTHY"}} satisfies Prisma.CourseWhereInput;
const stopped={...outdoorVerificationWhere,status:"CANCELLED",checkStatus:"STOPPED",nextCheckAt:null,
  emailDeliveries:{none:{}},players:2} as const;

// A new calendar may have committed just before the scheduler lost its
// launch request. Only the original untouched, stopped fixture can qualify.
// A later preference, even another failed restart, consumes the opportunity.
export async function unstartedCalendarChecks(db:DB,ids:string[],now:Date) {
  if(!ids.length)return [];
  const cutoff=new Date(+now-unstartedOutdoorWaitMs);
  const otherCutoff=new Date(+now-12*3600000);
  const rows=await db.course.findMany({where:{...publicCourse,id:{in:ids},monitoringMode:"AUTOMATIC",
    providerFamilyKey:"TEEITUP",detectedPlatform:"TEEITUP",bookingMethod:"PUBLIC_ONLINE",
    supportIncident:{...restored,status:"AUTO_INVESTIGATING",resolution:null,resolvedAt:null,
      providerFamilyKey:"TEEITUP",failureClass:"UNKNOWN",humanReviewReason:null,attemptCount:0,nextAttemptAt:{lte:now}},
    monitoringStatus:{state:"AUTO_INVESTIGATING",stateChangedAt:{lte:cutoff}},
    preferences:{none:{teeSearch:{OR:[{status:{in:["ACTIVE","PAUSED"]}},{createdAt:{gt:cutoff}}]}}}},
    select:{...sourceFields,id:true,updatedAt:true,timeZone:true,
      offerings:{where:{active:true},select:{id:true,kind:true,publicAccessStatus:true},take:2},
      supportIncident:{select:{id:true,cycle:true,revision:true,bookingUrlSnapshot:true}},
      monitoringStatus:{select:{stateChangedAt:true,lastFailureAt:true}},
      preferences:{orderBy:{teeSearch:{createdAt:"desc"}},take:2,select:{offeringId:true,teeSearchId:true,
        teeSearch:{select:{createdAt:true}}}}}});
  const due=[];
  for(const {id,offerings,updatedAt,timeZone,supportIncident:i,monitoringStatus:m,preferences,...source} of rows) {
    const url=source.detectedBookingUrl,[p,other]=preferences,[o]=offerings,at=m?.stateChangedAt;
    if(!i || !at || !url || url!==i.bookingUrlSnapshot || !p || +p.teeSearch.createdAt!==+at ||
        // Only the marked, never-started test below gets the shorter delay.
        // Even an older sibling test retains the full twelve-hour exclusion.
        (other && (other.teeSearch.createdAt>=at || other.teeSearch.createdAt>otherCutoff)) ||
        (m.lastFailureAt && m.lastFailureAt>=at) ||
        offerings.length!==1 || o.kind!=="OUTDOOR" || o.publicAccessStatus!=="PUBLIC" || o.id!==p.offeringId)continue;
    const searchId=p.teeSearchId;
    const audit:FirstLaunch={initial:true,courseId:id,offeringId:o.id,incidentId:i.id,cycle:i.cycle,
      revision:i.revision,searchId,timeZone,source:hash(source)};
    const mark=await db.automationRun.findFirst({where:{id:openingMarkerId(searchId,id),promptVersion:launchVersion,
      outcome:"opening_scheduled",status:"COMPLETED",startedAt:at,completedAt:at,audit:{equals:audit}},
      select:{runtimeVersion:true}});
    if(!mark?.runtimeVersion || !release.test(mark.runtimeVersion) ||
        !await db.teeSearch.findFirst({where:{id:searchId,...stoppedBeforeLaunch(at)},select:{id:true}}) ||
        await db.automationRun.findFirst({where:{status:"RUNNING",promptVersion:"course-support-course-dispatch-v1",
          audit:{path:["target","courseId"],equals:id}},select:{id:true}}))continue;
    const events=await db.courseMonitoringEvent.findMany({where:{courseId:id,occurredAt:{gte:at}},take:2,
      select:{incidentId:true,occurredAt:true,eventType:true,operatorActorId:true,source:true,evidenceUrl:true,audit:true}});
    const event=events[0];
    if(events.length!==1 || +event.occurredAt!==+at || event.incidentId!==i.id || event.operatorActorId ||
        event.eventType!=="REVALIDATION_REQUESTED" || event.source!=="COURSE_SUPPORT_RESPONDER" ||
        event.evidenceUrl!==url || !z.object({action:z.literal("verified_public_calendar"),cycle:z.literal(i.cycle),
          priorCycle:z.literal(i.cycle-1),monitoringProofRecorded:z.literal(false)}).safeParse(event.audit).success)continue;
    due.push({id,name:source.name,incidentId:i.id,cycle:i.cycle,revision:i.revision,url,family:"TEEITUP" as const,
      incidentStatus:"AUTO_INVESTIGATING" as const,restart:{audit,updatedAt,timeZone}});
  }
  return due;
}

type Restart=Awaited<ReturnType<typeof unstartedCalendarChecks>>[number]["restart"];

// Capture the scheduled recheck in the transaction that creates its search.
// A cancellation, a manual test or a later search cannot stand in for it.
export async function recordOpeningLaunch(db:DB,search:{id:string;createdAt:Date},runtime:string,
  courses:{courseId:string;id:string}[],checks:readonly (CalendarChange & {incidentStatus:string;restart?:Restart})[],
  changes:readonly CalendarChange[]=[]) {
  if(!release.test(runtime))return;
  for(const c of checks) {
    const prior=c.restart?.audit;
    if(!prior || !courses.some(o=>o.courseId===c.id && o.id===prior.offeringId))continue;
    await db.courseMonitoringEvent.create({data:{courseId:c.id,incidentId:c.incidentId,occurredAt:search.createdAt,
      eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",fromState:"AUTO_INVESTIGATING",
      toState:"AUTO_INVESTIGATING",evidenceUrl:c.url,idempotencyKey:"outdoor-restart-"+prior.searchId+"-"+c.id,
      message:"The scheduled check did not start. We confirmed the public calendar again.",
      audit:{action:"verified_public_calendar",cycle:c.cycle,priorCycle:c.cycle-1,
        resumesSearchId:prior.searchId,monitoringProofRecorded:false}}});
    await db.automationRun.create({data:{id:openingMarkerId(search.id,c.id),promptVersion:launchVersion,
      status:"COMPLETED",startedAt:search.createdAt,completedAt:search.createdAt,runtimeVersion:runtime,
      outcome:"opening_scheduled",audit:{...prior,searchId:search.id}}});
  }
  // A freshly installed server calendar has no resolved timestamp yet.
  // Bind it to this exact scheduled search before the transaction commits.
  const first=changes.filter(c=>courses.some(o=>o.courseId===c.id));
  if(first.length) {
    const rows=await db.course.findMany({where:{...publicCourse,id:{in:first.map(c=>c.id)},monitoringMode:"AUTOMATIC",
      providerFamilyKey:{in:["TEEITUP","QUICK18","CHRONOGOLF"]},bookingMethod:"PUBLIC_ONLINE",
      monitoringStatus:{state:"AUTO_INVESTIGATING",stateChangedAt:search.createdAt},
      supportIncident:{...restored,status:"AUTO_INVESTIGATING",resolution:null,resolvedAt:null}},
      select:{...sourceFields,id:true,timeZone:true,supportIncident:{select:{id:true,cycle:true,revision:true,bookingUrlSnapshot:true}}}});
    const markers=rows.flatMap(({supportIncident:i,id,timeZone,...source})=>{
      const c=first.find(c=>c.id===id);
      if(!c || !i || i.id!==c.incidentId || i.cycle!==c.cycle+1 || i.revision!==c.revision+1 ||
          c.url!==source.detectedBookingUrl || c.url!==i.bookingUrlSnapshot)return [];
      const audit:FirstLaunch={initial:true,courseId:id,offeringId:courses.find(o=>o.courseId===id)!.id,
        incidentId:i.id,cycle:i.cycle,revision:i.revision,searchId:search.id,timeZone,source:hash(source)};
      return [{id:openingMarkerId(search.id,id),promptVersion:launchVersion,status:"COMPLETED" as const,
        startedAt:search.createdAt,completedAt:search.createdAt,runtimeVersion:runtime,outcome:"opening_scheduled",audit}];
    });
    if(markers.length)await db.automationRun.createMany({data:markers});
  }
  const resolved=checks.filter(c=>c.incidentStatus==="RESOLVED" && courses.some(o=>o.courseId===c.id));
  if(!resolved.length)return;
  const records=await db.course.findMany({where:{...publicCourse,id:{in:resolved.map(c=>c.id)},supportIncident:restored},
    select:{...sourceFields,id:true,timeZone:true,supportIncident:{select:{id:true,cycle:true,revision:true,resolvedAt:true,bookingUrlSnapshot:true}}}});
  const data=records.flatMap(({supportIncident:i,id,timeZone,...source})=>{
    const c=resolved.find(c=>c.id===id);
    if(!c || !i?.resolvedAt || i.resolvedAt>=search.createdAt || i.id!==c.incidentId || i.cycle!==c.cycle ||
        i.revision!==c.revision || c.url!==source.detectedBookingUrl || c.url!==i.bookingUrlSnapshot)return [];
    const audit:Launch={courseId:id,offeringId:courses.find(o=>o.courseId===id)!.id,incidentId:i.id,
      cycle:i.cycle,revision:i.revision,resolved:i.resolvedAt.toISOString(),searchId:search.id,timeZone,source:hash(source)};
    return [{id:openingMarkerId(search.id,id),promptVersion:launchVersion,status:"COMPLETED" as const,
      startedAt:search.createdAt,completedAt:search.createdAt,runtimeVersion:runtime,outcome:"opening_scheduled",audit}];
  });
  if(data.length)await db.automationRun.createMany({data,skipDuplicates:true});
}

// An already resolved case needs proof of what actually restored it. Match
// the responder's source change and automatic recovery in this cycle. Keep
// that provenance separate from the clean, stopped empty-calendar evidence.
async function recoveryEvents(db:DB,a:Pick<Launch,"courseId"|"incidentId"|"cycle">,url:string,resolved:Date) {
  const events=await db.courseMonitoringEvent.findMany({where:{courseId:a.courseId,incidentId:a.incidentId,
    occurredAt:{gte:new Date(+resolved-15*60000),lte:resolved},operatorActorId:null,OR:[
      {eventType:"RECOVERED",source:"SEARCH_WORKFLOW",toState:"HEALTHY",audit:{path:["cycle"],equals:a.cycle}},
      {eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:url,toState:"AUTO_INVESTIGATING",
        audit:{path:["priorCycle"],equals:a.cycle-1}}]},
    select:{id:true,eventType:true,runtimeVersion:true,occurredAt:true,outcome:true,audit:true},orderBy:{occurredAt:"asc"},take:3});
  const [change,recovery]=events;
  if(events.length!==2 || change.eventType!=="REVALIDATION_REQUESTED" || recovery.eventType!=="RECOVERED" ||
      !recovery.runtimeVersion || !release.test(recovery.runtimeVersion) ||
      !z.object({cycle:z.literal(a.cycle),automatedFinal:z.literal(true)}).safeParse(recovery.audit).success ||
      !z.object({priorCycle:z.literal(a.cycle-1),cycle:z.literal(a.cycle).optional(),monitoringProofRecorded:z.literal(false)})
        .safeParse(change.audit).success)return null;
  return {change,recovery,runtime:recovery.runtimeVersion};
}

export async function originalRecovery(db:DB,a:Launch,url:string,before:Date) {
  const resolved=new Date(a.resolved);
  const events=await recoveryEvents(db,a,url,resolved);
  if(!events)return null;
  const {change,recovery,runtime}=events;
  // A course that recovered with openings has no empty baseline. Renew only
  // an existing scheduled repair, anchored to the original automatic recovery
  // and its two deployed reads. A later manual pair cannot establish credit.
  if(recovery.outcome==="MATCH_FOUND") {
    const initial=await db.teeSearch.findMany({where:{...stopped,createdAt:{gte:change.occurredAt,lte:resolved},
      preferences:{some:{courseId:a.courseId,offeringId:a.offeringId}}},
      take:2,select:{id:true,createdAt:true,date:true,probes:{where:{courseId:a.courseId},
        select:fields,orderBy:[{observedAt:"desc"},{id:"desc"}],take:3}}});
    const row=initial[0];
    if(initial.length!==1 || row.id===a.searchId)return null;
    const pair=latestOpeningPair(row.probes,{...a,searchId:row.id,runtime,
      day:row.date.toISOString().slice(0,10),createdAt:row.createdAt,now:before});
    // A first opening can disappear before the second read, or its parent
    // can stop before saving proof. Require the original scheduled marker
    // and actual recovery observation. Only the NEW pair earns credit.
    if(a.timeZone && +change.occurredAt===+row.createdAt && row.probes.some(p=>
        p.outcome==="MATCH_FOUND" && p.teeSearchId===row.id && p.courseId===a.courseId &&
        (p.offeringId===null || p.offeringId===a.offeringId) && p.runtimeVersion===runtime &&
        p.observedAt<before && +p.observedAt<=+row.createdAt+15*60000 &&
        confirmedOutdoorReadTime(p)===+recovery.occurredAt && +recovery.occurredAt>+row.createdAt &&
        isServerRead(p,row.date)) && await db.automationRun.findFirst({where:{
          id:openingMarkerId(row.id,a.courseId),promptVersion:launchVersion,status:"COMPLETED",
          startedAt:row.createdAt,completedAt:row.createdAt,runtimeVersion:runtime,outcome:"opening_scheduled",
          audit:{equals:{initial:true,courseId:a.courseId,offeringId:a.offeringId,incidentId:a.incidentId,
            cycle:a.cycle,revision:a.revision-1,searchId:row.id,timeZone:a.timeZone,source:a.source}}},select:{id:true}}))
      return {initialSearchId:row.id,changeId:change.id,recoveryId:recovery.id};
    if(!pair || !pair.some(p=>confirmedOutdoorReadTime(p)===+recovery.occurredAt))return null;
    const receipt=await db.automationRun.findFirst({where:{
      promptVersion:outdoorProofVersion,runtimeVersion:recovery.runtimeVersion,status:"COMPLETED",
      outcome:"outdoor_verified",completedAt:{gte:pair[1].observedAt,lt:before},
      startedAt:{gte:row.createdAt,lt:before},
      audit:{equals:{courseId:a.courseId,cycle:a.cycle,searchId:row.id,
        observations:pair.map(p=>p.observedAt.toISOString())}},
    },select:{id:true}});
    return receipt?{originalSearchId:row.id,originalProofId:receipt.id,changeId:change.id,recoveryId:recovery.id}:null;
  }
  if(recovery.outcome!=="NO_MATCH")return null;
  // Older workflows created suppressed delivery rows. They cannot supply
  // evidence. The next clean empty pair can establish the baseline instead.
  const prior=await db.teeSearch.findMany({where:{...stopped,createdAt:{gte:change.occurredAt,lt:before},
    preferences:{some:{courseId:a.courseId,offeringId:a.offeringId}},
    probes:{some:{courseId:a.courseId,outcome:"NO_MATCH"}}},take:5,orderBy:[{createdAt:"desc"},{id:"desc"}],
    select:{id:true,createdAt:true,date:true,probes:{where:{courseId:a.courseId},
      select:fields,orderBy:[{observedAt:"desc"},{id:"desc"}],take:2}}});
  for(const row of prior) {
    const [second,first]=row.probes;
    if(!first || row.id===a.searchId || !independentOutdoorChecks(first,second) || !release.test(first.runtimeVersion??"") ||
        confirmedOutdoorReadTime(first)!<+recovery.occurredAt || confirmedOutdoorReadTime(first)!<=+row.createdAt ||
        second.observedAt>=before || +second.observedAt>+row.createdAt+15*60000 ||
        !row.probes.some(p=>p.outcome==="NO_MATCH") || row.probes.some(p=>
          (p.offeringId!==null && p.offeringId!==a.offeringId) ||
          (p.rawSummary as {publicAvailability:{date:string}}).publicAvailability.date!==row.date.toISOString().slice(0,10)))continue;
    return {emptySearchId:row.id,changeId:change.id,recoveryId:recovery.id};
  }
  return null;
}

function isServerRead(p:Probe,date:Date) {
  const raw=p.rawSummary as {providerExecution?:string;publicAvailability?:{date?:string;times?:{startsAt:string}[]}};
  return raw?.providerExecution==="RUNNABLE_PROVIDER_CHECK" &&
    raw.publicAvailability?.date===date.toISOString().slice(0,10) &&
    raw.publicAvailability?.times?.some(t=>Date.parse(t.startsAt)>+p.observedAt);
}

async function initialEvidence(db:DB,a:FirstLaunch,createdAt:Date,runtime:string,now:Date) {
  const row=await db.course.findFirst({where:{...publicCourse,id:a.courseId,timeZone:a.timeZone,monitoringMode:"AUTOMATIC",
    providerFamilyKey:{in:["TEEITUP","QUICK18","CHRONOGOLF"]},bookingMethod:"PUBLIC_ONLINE",
    supportIncident:{...restored,id:a.incidentId,cycle:a.cycle,revision:a.revision+1,
      resolvedAt:{gt:createdAt,lte:new Date(Math.min(+now,+createdAt+15*60000))}},
    monitoringStatus:{state:"HEALTHY",OR:[{lastFailureAt:null},{lastFailureAt:{lt:createdAt}}]},
    offerings:{some:{id:a.offeringId,kind:"OUTDOOR",active:true,publicAccessStatus:"PUBLIC"}},
    preferences:{none:{teeSearch:{OR:[{status:{in:["ACTIVE","PAUSED"]}},{createdAt:{gt:createdAt}}]}}}},
    select:{...sourceFields,supportIncident:{select:{resolvedAt:true,bookingUrlSnapshot:true}}}});
  if(!row?.supportIncident?.resolvedAt)return false;
  const {supportIncident,...source}=row;
  if(!source.detectedBookingUrl || source.detectedBookingUrl!==supportIncident.bookingUrlSnapshot ||
      hash(source)!==a.source || await db.automationRun.findFirst({where:{status:"RUNNING",
        promptVersion:"course-support-course-dispatch-v1",audit:{path:["target","courseId"],equals:a.courseId}},
        select:{id:true}}))return false;
  const search=await db.teeSearch.findFirst({where:{...stopped,id:a.searchId,createdAt,alertGroupId:null,
      preferences:{some:{courseId:a.courseId,offeringId:a.offeringId}}},
    select:{date:true,probes:{where:{courseId:a.courseId},select:fields,orderBy:[{observedAt:"desc"},{id:"desc"}],take:3}}});
  if(!search)return false;
  const pair=latestOpeningPair(search.probes,{...a,runtime,createdAt,day:search.date.toISOString().slice(0,10),now});
  if(!pair || !pair.every(p=>isServerRead(p,search.date)))return false;
  const events=await recoveryEvents(db,a,source.detectedBookingUrl,row.supportIncident.resolvedAt);
  if(!events || +events.change.occurredAt!==+createdAt || events.runtime!==runtime ||
      events.recovery.outcome!=="MATCH_FOUND" ||
      !pair.some(p=>confirmedOutdoorReadTime(p)===+events.recovery.occurredAt))return false;
  return {courseId:a.courseId,cycle:a.cycle,searchId:a.searchId,observations:pair.map(p=>p.observedAt.toISOString())};
}

async function openingEvidence(db:DB,a:Launch|FirstLaunch,createdAt:Date,runtime:string,now:Date) {
  if("initial" in a)return initialEvidence(db,a,createdAt,runtime,now);
  const resolvedAt=new Date(a.resolved);
  const source=await db.course.findFirst({where:{...publicCourse,id:a.courseId,timeZone:a.timeZone,
    supportIncident:{...restored,id:a.incidentId,cycle:a.cycle,revision:a.revision,resolvedAt},
    monitoringStatus:{state:"HEALTHY",OR:[{lastFailureAt:null},{lastFailureAt:{lt:resolvedAt}}]},
    offerings:{some:{id:a.offeringId,kind:"OUTDOOR",active:true,publicAccessStatus:"PUBLIC"}},
    preferences:{none:{teeSearch:{OR:[{status:{in:["ACTIVE","PAUSED"]}},{createdAt:{gt:createdAt}}]}}}},
    select:sourceFields});
  if(!source?.detectedBookingUrl || hash(source)!==a.source || resolvedAt>=createdAt ||
      await db.automationRun.findFirst({where:{status:"RUNNING",promptVersion:"course-support-course-dispatch-v1",
        audit:{path:["target","courseId"],equals:a.courseId}},select:{id:true}}))return false;
  const search=await db.teeSearch.findFirst({where:{...stopped,id:a.searchId,createdAt,
      preferences:{some:{courseId:a.courseId,offeringId:a.offeringId}}},
    select:{date:true,probes:{where:{courseId:a.courseId},select:fields,orderBy:[{observedAt:"desc"},{id:"desc"}],take:3}}});
  if(!search)return false;
  const pair=latestOpeningPair(search.probes,{...a,runtime,createdAt,day:search.date.toISOString().slice(0,10),now});
  if(!pair)return false;
  if(source.monitoringMode==="LOCAL_READER_ONLY") {
    if(source.providerFamilyKey==="PUBLIC_SHEET") {
      if((await sheetRechecks(db,[a.courseId],now)).openingSearches.get(a.courseId)!==a.searchId)return false;
    } else if(source.providerFamilyKey==="GOLFNOW") {
      if(!await lakesideOutdoorPair(db,{...a,createdAt,day:search.date.toISOString().slice(0,10),now,
        name:source.name,url:source.detectedBookingUrl},pair))return false;
    } else if(source.providerFamilyKey!=="TENFORE" ||
        !await tenForeOutdoorPair(db,a.courseId,a.offeringId,source.detectedBookingUrl,a.searchId,runtime,createdAt))return false;
  } else if(source.monitoringMode!=="AUTOMATIC" ||
      pair.some(p=>(p.rawSummary as {providerExecution:string}).providerExecution!=="RUNNABLE_PROVIDER_CHECK"))return false;
  const original=await originalRecovery(db,a,source.detectedBookingUrl,createdAt);
  if(!original)return false;
  return {...a,...original,observations:pair.map(p=>p.observedAt.toISOString())};
}

async function confirm(db:DB,a:Launch|FirstLaunch,createdAt:Date,runtime:string,now:Date) {
  const audit=await openingEvidence(db,a,createdAt,runtime,now);
  if(!audit)return false;
  // Reconfirmation can supersede stale proof in the same cycle. Reporting
  // credits the earliest repair once, independent of the number of renewals.
  const result=await db.automationRun.createMany({skipDuplicates:true,data:[{
    id:openingProofId(a.searchId,a.courseId),promptVersion:outdoorProofVersion,
    runtimeVersion:runtime,status:"COMPLETED",completedAt:now,outcome:"outdoor_verified",
    audit}]});
  return result.count===1;
}

// The same-release writer has only 45 minutes to finish. After the normal
// 24-hour cooldown, a lost receipt should allow a new scheduled verification,
// never a late write or credit for the previous release. Check only the
// latest qualifying pair per course and only its exact launch and proof IDs.
export async function lostOpeningConfirmations(db:DB,searches:ReadonlyMap<string,string>,now:Date) {
  const lost=new Set<string>();
  if(!searches.size)return lost;
  const ids=[...searches].flatMap(([course,search])=>[
    openingMarkerId(search,course),openingProofId(search,course),
  ]);
  const rows=await db.automationRun.findMany({where:{id:{in:ids}},select:{
    id:true,status:true,startedAt:true,completedAt:true,promptVersion:true,outcome:true,runtimeVersion:true,audit:true,
  }});
  const present=new Set(rows.map(r=>r.id));
  for(const r of rows) {
    if(r.status!=="COMPLETED" || r.promptVersion!==launchVersion || r.outcome!=="opening_scheduled" ||
        !r.runtimeVersion || !release.test(r.runtimeVersion) || !r.completedAt || +r.startedAt!==+r.completedAt ||
        +now-+r.startedAt<24*3600000)continue;
    const a=markerSchema.safeParse(r.audit).data;
    if(!a || searches.get(a.courseId)!==a.searchId || r.id!==openingMarkerId(a.searchId,a.courseId) ||
        present.has(openingProofId(a.searchId,a.courseId)))continue;
    try {
      if(await openingEvidence(db,a,r.startedAt,r.runtimeVersion,now))lost.add(a.courseId);
    } catch {
      console.warn("Deferred interrupted opening review for one course.");
    }
  }
  return lost;
}

// A parent may exit between cleanup and writing its proof. Look back only
// over the current release's short verification window, without launching
// new searches. Each course gets its own transaction and failure boundary.
export async function confirmScheduledOpenings(db:Pick<PrismaClient,"automationRun"|"$transaction">,
  runtime:string,allowed:string[],enabled:()=>boolean,searchId?:string) {
  const now=new Date();
  if(!release.test(runtime) || !allowed.length || !enabled())return [];
  const markers=await db.automationRun.findMany({where:{promptVersion:launchVersion,status:"COMPLETED",
      outcome:"opening_scheduled",runtimeVersion:runtime,startedAt:{gte:new Date(+now-45*60000),lte:now},
      ...(searchId?{audit:{path:["searchId"],equals:searchId}}:{})},
    orderBy:[{startedAt:"desc"},{id:"desc"}],take:25,select:{id:true,startedAt:true,completedAt:true,audit:true}});
  const result:string[]=[];
  if(!markers.length)return result;
  const ready=await db.automationRun.findMany({where:{id:{in:markers.map(row=>row.id.replace(
    /^outdoor-opening-/,"outdoor-openings-confirmed-"))}},select:{id:true}});
  const done=new Set(ready.map(row=>row.id));
  for(const row of markers) {
    const a=markerSchema.safeParse(row.audit).data;
    if(!a || !row.completedAt || +row.completedAt!==+row.startedAt || !allowed.includes(a.courseId) ||
        row.id!==openingMarkerId(a.searchId,a.courseId) ||
        done.has(openingProofId(a.searchId,a.courseId)))continue;
    if(!enabled())break;
    try {
      if(await db.$transaction(tx=>confirm(tx,a,row.startedAt,runtime,now),{isolationLevel:"Serializable",timeout:8000}))
        result.push(a.courseId);
    } catch {console.warn("Opening proof deferred for one course.");}
  }
  return result;
}
