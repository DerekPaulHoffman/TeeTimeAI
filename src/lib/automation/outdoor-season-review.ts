import {Prisma} from "@prisma/client";
import {z} from "zod";
import {linkedMunicipalRates,municipalRatesCandidate,municipalWinter} from "./outdoor-season-rates";

const version="outdoor-season-review-v1";
const hour=3600000;
type Store=Pick<Prisma.TransactionClient,"$queryRaw"|"automationRun">;
type Venue={id:string;name:string;address:string;website:string;booking:string;timeZone:string;updated:Date;
  incident:string;cycle:number;revision:number;prior:Date|null;outcome:string|null;audit:unknown;runtime:string|null};
const observation=z.object({courseId:z.string(),incident:z.string(),cycle:z.number().int(),revision:z.number().int(),
  updated:z.string(),checked:z.number().int(),next:z.number().int(),signal:z.enum(["COURSE_CLOSED","WINTER_SCHEDULE","UNCONFIRMED","UNREAD","CAPACITY_BUSY"]),
  year:z.number().int().nullable(),url:z.string().max(512).nullable(),municipalRates:z.literal(true).optional(),
  ratesDay:z.number().int().min(1).max(31).optional()}).strict();
// A missed slot is eligible at the next ten-minute tick, even when the last
// claim ended a few seconds after the tick. A failed request still backs off.
const delay=(signal:string)=>signal==="COURSE_CLOSED"?24*hour:signal==="WINTER_SCHEDULE"?4*hour:
  signal==="CAPACITY_BUSY"?5*60000:signal==="UNREAD"?20*60000:6*hour;

// Use the same unowned, no-demand boundary at collection and inside the
// serializable planner. A notice cannot authorize an implementation or be
// used as availability evidence. A newly assigned owner always wins.
async function venues(db:Store,ids?:string[]) {
  return db.$queryRaw<Venue[]>`
    select c.id,c.name,c.address,c.website,c."detectedBookingUrl" booking,c."timeZone",c."updatedAt" updated,
      i.id incident,i.cycle,i.revision,last."completedAt" prior,last.outcome,last.audit,last."runtimeVersion" runtime
    from "CourseSupportIncident" i join "Course" c on i."courseId"=c.id
    join "CourseMonitoringStatus" m on m."courseId"=c.id
    left join lateral (
      select a."completedAt",a.outcome,a.audit,a."runtimeVersion" from "AutomationRun" a
      where a."promptVersion"=${version} and a.status='COMPLETED' and a.audit->>'courseId'=c.id
        and a."completedAt" > (now() at time zone 'utc')-interval '24 hours'
      order by a."completedAt" desc,a.id desc limit 1
    ) last on true
    where ((i.status='AUTO_INVESTIGATING' and m.state='AUTO_INVESTIGATING')
      or (i.status='NEEDS_HUMAN' and i."humanReviewReason"='AUTOMATION_STALLED'
        and m.state='ENGINEERING_VERIFICATION_NEEDED'))
      and i."activeRealSearchCount"=0 and i."activeBatchId" is null
      and i."decisionAt" is null and i."resolvedAt" is null and i.resolution is null
      and exists(select from "CourseSupportBatchIncident" e join "CourseSupportBatch" b on b.id=e."batchId"
        where e."incidentId"=i.id and e."courseId"=c.id and e.cycle=i.cycle and b."completedAt" is not null
          and b.summary#>>'{remediation,workMode}'='IMPLEMENT_REUSABLE_SUPPORT'
          and b.summary#>>'{remediation,attempts,0,approach,playbookStage}'='OFFICIAL_IDENTITY'
          and b.summary#>>'{selectionLane,lane}'='BACKGROUND' and b.summary->'dispatchSourceSearchRefs'='[]'::jsonb)
      and c."activeAccessRecipeId" is null and c.website is not null and c.address is not null
      and i."providerFamilyKey"=c."providerFamilyKey"
      and ((c."providerFamilyKey"='FOREUP' and c."isPublic" and c."detectedBookingUrl" like 'https://foreupsoftware.com/index.php/booking/%'
          and exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind='OUTDOOR' and o."publicAccessStatus"='PUBLIC'))
        or (c."providerFamilyKey"='CPS' and c."isPublic" is not false and c."detectedBookingUrl" like 'https://%.cps.golf/'))
      and not exists(select from "CourseOffering" o where o."courseId"=c.id and o.active and o.kind!='OUTDOOR')
      and not exists(select from "CoursePreference" p join "TeeSearch" t on t.id=p."teeSearchId"
        where p."courseId"=c.id and t.status in ('ACTIVE','PAUSED'))
      and not exists(select from "AutomationRun" a where a."promptVersion"='course-support-course-dispatch-v1'
        and a.status='RUNNING' and a.audit->'target'->>'courseId'=c.id)
      ${ids ? Prisma.sql`and c.id=any(${ids}::text[])` : Prisma.empty}
    order by (last."completedAt" is not null),(c."stateCode"='CT') desc nulls last,i."engineeringOnly",last."completedAt",c.id limit 100`;
}

function current(v:Venue,now:Date) {
  const result=observation.safeParse(v.audit);
  if(!result.success || !v.prior || !/^[a-f0-9]{40}$/.test(v.runtime??""))return;
  const r=result.data;
  if(r.courseId!==v.id || r.incident!==v.incident || r.cycle!==v.cycle || r.revision!==v.revision ||
     r.updated!==v.updated.toISOString() || r.signal!==v.outcome || r.checked!==+v.prior ||
     r.checked<+v.updated || r.checked>+now || r.next<=+now || r.next-r.checked!==delay(r.signal))return;
  if(r.ratesDay!==undefined || (r.municipalRates && r.signal==="WINTER_SCHEDULE")) {
    if(!r.municipalRates || r.signal!=="WINTER_SCHEDULE" || !r.ratesDay || !r.year || !r.url ||
      !linkedMunicipalRates(v,r.url) || !municipalWinter(v,v.prior,r.year,r.ratesDay) ||
      !municipalWinter(v,now,r.year,r.ratesDay))return;
  }
  return r;
}

export async function deferredOutdoorImplementations(db:Store,ids:string[],now:Date) {
  // An annual rates notice has no publication year. Show it to operators,
  // but never let it postpone a repair or override a newly available sheet.
  const current=await currentOutdoorSeasonReviews(db,ids,now);
  return new Set([...current].filter(([,row])=>!row.ratesDay).map(([id])=>id));
}

// Use the dispatcher's exact eligibility, source and expiry checks for the
// operator display. An old closure notice must not hide a new assignment.
export async function currentOutdoorSeasonReviews(db:Store,ids:string[],now:Date) {
  return (await outdoorSeasonStatus(db,ids,now)).notices;
}

// Reuse the same lookup for retry timing. A missed slot or failed read
// cannot create a notice, defer implementation or renew earlier evidence.
export async function outdoorSeasonStatus(db:Store,ids:string[],now:Date) {
  const deferred=new Map<string,z.infer<typeof observation>>();
  const retries=new Map<string,{incident:string;revision:number;cycle:number;updated:string;
    reason:"CAPACITY_BUSY"|"UNREAD";next:number}>();
  if(ids.length) for(const v of await venues(db,ids)){
    const r=current(v,now);
    if(r && (r.signal==="CAPACITY_BUSY" || r.signal==="UNREAD") && r.url===null && r.year===null) {
      retries.set(v.id,{incident:r.incident,revision:r.revision,cycle:r.cycle,updated:r.updated,
        reason:r.signal,next:r.next});
      continue;
    }
    if(!r?.url || !r.year || !["COURSE_CLOSED","WINTER_SCHEDULE"].includes(r.signal) ||
       !URL.canParse(r.url) || !URL.canParse(v.website))continue;
    const url=new URL(r.url);
    if(url.protocol==="https:" && url.hostname===new URL(v.website).hostname && !url.port && !url.username &&
        !url.password && !url.search && !url.hash && /^\/[a-zA-Z0-9/-]*$/.test(url.pathname))deferred.set(v.id,r);
  }
  return {notices:deferred,retries};
}

export async function checkOutdoorSeasons(db:Store,runtime:string,enabled:()=>boolean,
  inspect?:typeof import("./outdoor-season-notice").outdoorSeasonNotice) {
  if(!/^[a-f0-9]{40}$/.test(runtime) || !enabled())return;
  const now=new Date();
  if(!inspect && now.getUTCMonth()>2 && now.getUTCMonth()<9)return;
  const {outdoorSeasonNotice,OutdoorCapacityBusy}=await import("./outdoor-season-notice");
  const read=inspect??outdoorSeasonNotice;
  const targets=(await venues(db)).filter(v=>{
    const previous=current(v,now);
    // A formerly inconclusive home page can now supply one new rates
    // review. Preserve active watches, busy-site backoff and other sites.
    return !previous || (previous.signal==="UNCONFIRMED" && !previous.municipalRates && municipalRatesCandidate(v));
  }).slice(0,2);
  for(const v of targets){
    if(!enabled())return;
    const startedAt=new Date();
    try{
      // Rotate even on a busy slot or a failed site. Only the notice reader
      // backs off. The normal implementation queue remains eligible.
      const result=await read(v,startedAt).catch((error:unknown)=>
        error instanceof OutdoorCapacityBusy?"CAPACITY_BUSY" as const:"UNREAD" as const);
      if(!enabled())return;
      const notice=typeof result==="string"?null:result;
      const checked=Date.now(),signal=typeof result==="string"?result:result?.signal??"UNCONFIRMED";
      if(checked<startedAt.getTime() || checked-+startedAt>90000)continue;
      const audit=observation.parse({courseId:v.id,incident:v.incident,cycle:v.cycle,revision:v.revision,
        updated:v.updated.toISOString(),checked,next:checked+delay(signal),signal,year:notice?.year??null,url:notice?.url??null,
        ...(notice?.ratesDay ? {municipalRates:true as const,ratesDay:notice.ratesDay} :
          !notice && municipalRatesCandidate(v) ? {municipalRates:true as const}:{})});
      await db.automationRun.createMany({skipDuplicates:true,data:[{
        id:version+"-"+v.id+"-"+Math.floor(checked/600000),promptVersion:version,status:"COMPLETED",
        startedAt,completedAt:new Date(checked),runtimeVersion:runtime,outcome:signal,audit
      }]});
    }catch{/* Failed reads and busy slots cannot qualify or block other sources. */}
  }
}
