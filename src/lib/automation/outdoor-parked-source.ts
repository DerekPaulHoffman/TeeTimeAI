import type {Prisma} from "@prisma/client";
import {z} from "zod";
import {inspectPage,retainedBookingControls,teeTimeDestinations} from "./outdoor-calendar-verification";
import {hasDisabledPublicCalendar,parseForeupPublicConfiguration} from "./foreup-public-configuration";
import {readOfficialOutdoorPage} from "./search-monitoring-discovery";
import {tryScheduledRevalidationRead} from "./provider-request-lease";
import {getKnownProviderFamilyForHostname} from "./provider-capabilities";
import {outdoorSourceHints} from "./outdoor-source-report";
import {calendarKey,numberedTabPattern} from "./outdoor-review-leads";
import {outdoorGolfSource,parkedScope,parkedSourceVersion,noOutdoorBatch,upcomingSpring} from "./outdoor-parked-watch";
export {parkedSourceVersion,noOutdoorBatch};

// Stopped implementation assignments have no monitoring evidence. Revisit the
// official site independently. A change can authorize research, never a new
// binding, a terminal decision, a customer search or an availability claim.
const foreup=/^https:\/\/foreupsoftware\.com\/index\.php\/booking\/([1-9]\d{0,8})(?:\/([1-9]\d{0,8}))?\/?(?:#\/?teetimes)?$/;
const chrono=/^https:\/\/www\.chronogolf\.com\/club\/([a-z0-9-]{2,110})$/;
const site=(s:string)=>{
  const u=new URL(s);
  if(u.protocol!=="https:" || u.username || u.password || u.port) throw Error("Invalid site");
  return u.hostname.replace(/^www\./,"");
};
type Source={name:string;website:string;booking:string;timeZone?:string};
type Row=Source & {id:string;incident:string;cycle:number;revision:number;event:string;updated:Date};
const changed="PUBLIC_CALENDAR_FOR_REVIEW";
const paused="PROVIDER_BOOKING_PAUSED";
const unknown="UNCONFIRMED";
const busy="CAPACITY_BUSY";
class ParkedCapacityBusy extends Error {}
// The legacy website remains part of the database binding. Only upgrade a
// plain root link to an HTTPS read of the identical host. Never request HTTP.
function secureSource(source:Source) {
  if(!/^http:\/\/[a-z0-9.-]+\/$/.test(source.website))return source;
  return {...source,website:source.website.replace(/^http:/,"https:")};
}
export function parkedCalendarLink(source:Source,html:string,landing:string) {
  if (site(source.website)!==site(landing)) return null;
  const page=inspectPage(html,landing,source.name);
  if (source.name.trim().length<5 || !page.text.toLowerCase().includes(source.name.toLowerCase())) return null;
  const links=[...new Set(page.links.filter(l=>/^(?:book|reserve)(?: a)? tee ?times?$/i.test(l.label.trim())).map(l=>l.url))];
  if (new Set(links.map(calendarKey)).size!==1) return null;
  const url=links.includes(source.booking)?source.booking:links[0];
  if (!outdoorSourceHints({observedUrls:[],linkCandidates:[{url,label:"Book Tee Times"}]}).urls.includes(url)) return null;
  return chrono.test(url) || foreup.test(url) ? url : null;
}

export function parkedProviderSignal(source:Source,url:string,html:string) {
  return providerFinding(source,url,html,new Date()).signal;
}

function providerFinding(source:Source,url:string,html:string,at:Date):{signal:string;springYear?:number} {
  try {
    const slug=chrono.exec(url)?.[1];
    if (slug) {
      // Read only the linked public club. Translation dictionaries often
      // contain closed and open wording for every club on this platform.
      const tags=[...html.matchAll(/<script id="__NEXT_DATA__" type="application\/json">([^<]+)<\/script>/g)];
      if(tags.length!==1) return {signal:unknown};
      const club=JSON.parse(tags[0][1])?.props?.pageProps?.club;
      if(club?.name!==source.name || club.slug!==slug || site(club.website)!==site(source.website) ||
          typeof club.features?.onlineBookingEnabled!=="boolean") return {signal:unknown};
      // Published profiles can retain the booking switch after the club
      // deactivates. Require the same live status as the public reader.
      if(!club.features.onlineBookingEnabled) return {signal:paused};
      if(club.state!=="published" || typeof club.active!=="boolean") return {signal:unknown};
      return {signal:club.active ? changed : paused};
    }
    const [,facility,sheet]=foreup.exec(url)??[];
    if(!facility) return {signal:unknown};
    const records=[...html.matchAll(/^[ \t]*COURSE\s*=\s*(\{[^\r\n]+\});[ \t]*\r?$/gm)];
    if(records.length!==1) return {signal:unknown};
    const data=JSON.parse(records[0][1]);
    if(String(data.course_id)!==facility || data.online_booking_protected!=="0") return {signal:unknown};
    const raw=typeof data.online_booking_welcome_message==="string"?data.online_booking_welcome_message:"";
    const notice=raw.replace(/<[^>]*>|&#(?:65279|160);/gu," ").replace(/\s+/g," ").trim();
    if(sheet && hasDisabledPublicCalendar(html,Number(facility),source.name)) {
      // Only the named course's own disabled sheet can explain a pause.
      // Never turn a general facility notice into a reopening date or proof.
      const springYear=upcomingSpring(source.timeZone,at);
      if(springYear && calendarKey(source.booking)===calendarKey(url) &&
        /^[ \t]*SCHEDULES\s*=\s*false;[ \t]*\r?$/m.test(html) &&
        !/<(?:script|style|template)\b/i.test(raw) &&
        notice===source.name+" is closed for the season and online booking is disabled. "+
          "We look forward to welcoming golfers again in the spring of "+springYear+".")
        return {signal:paused,springYear};
      return {signal:paused};
    }
    // A shared facility pause does not identify the specific course sheet.
    if(data.online_booking==="0" && /online booking disabled for the year/i.test(notice) &&
        /call the golf shop to schedule your tee time/i.test(notice)) return {signal:paused};
    if(data.online_booking!=="1")return {signal:unknown};
    const config=parseForeupPublicConfiguration({bookingUrl:url,courseName:source.name,html});
    return {signal:config && (!sheet || Number(sheet)===config.scheduleId) ? changed : unknown};
  } catch {return {signal:unknown};}
}

async function read(url:string) {
  const host=site(url);
  const result=await tryScheduledRevalidationRead(getKnownProviderFamilyForHostname(host)??host,()=>readOfficialOutdoorPage(url,url));
  if (!result.acquired) throw new ParkedCapacityBusy();
  return result.value;
}
type Load=(url:string)=>Promise<{html:string;finalUrl:string}>;

// Never infer a replacement from generic text. These two layouts can
// only reconfirm an already known, numbered course schedule.
async function retainedSheet(source:Source,home:Awaited<ReturnType<Load>>,load:Load) {
  if(!new RegExp(numberedTabPattern).test(source.booking) || home.finalUrl!==source.website)return null;
  const facts=retainedBookingControls(home.html,home.finalUrl,source.name);
  if(facts.ambiguous || !facts.text.toLowerCase().includes(source.name.toLowerCase()))return null;
  const same=(url:string)=>calendarKey(url)===calendarKey(source.booking);
  const all=teeTimeDestinations(inspectPage(home.html,home.finalUrl,source.name).links);
  if(facts.buttons.length)
    return facts.buttons.length===1 && !all.length && same(facts.buttons[0]) ? facts.buttons[0] : null;
  const links=teeTimeDestinations(facts.links);
  const direct=links.find(same);
  const guide=links.find(url=>!same(url));
  if(!direct || !guide || all.length!==2 || links.length!==2 || !all.includes(direct) || !all.includes(guide) ||
      !/^\/tee-?times?\/?$/.test(new URL(guide).pathname) ||
      guide!==new URL(home.finalUrl).origin+new URL(guide).pathname || guide===home.finalUrl)return null;
  const detail=await load(guide);
  if(detail.finalUrl!==guide)return null;
  const shown=retainedBookingControls(detail.html,guide,source.name);
  const targets=teeTimeDestinations(inspectPage(detail.html,guide,source.name).links);
  return !shown.ambiguous && targets.every(url=>url===guide || same(url)) &&
    shown.links.some(l=>/^book (?:a )?tee times?$/i.test(l.label) && same(l.url)) ? direct : null;
}

export async function observeParkedSource(stored:Source,load:Load=read,at=new Date()):
  Promise<{url:string|null;signal:string;springYear?:number}> {
  let url:string|null=null;
  try {
    const source=secureSource(stored);
    site(source.website);
    const home=await load(source.website);
    url=parkedCalendarLink(source,home.html,home.finalUrl) ?? await retainedSheet(source,home,load);
    if(url){
      const provider=await load(url);
      if(provider.finalUrl===url) return {url,...providerFinding(source,url,provider.html,at)};
    }
  }catch(error){
    if(error instanceof ParkedCapacityBusy)return {url,signal:busy};
    // A failed read never qualifies as a change.
  }
  return {url,signal:unknown};
}

// Review only currently parked, detached outdoor targets. Do not reopen a
// historical test search. New demand and existing owners always take priority.
type Store=Pick<Prisma.TransactionClient,"$queryRaw"|"automationRun">;
export async function dueParkedSources(db:Store,excluded:readonly string[]=[]) {
  return db.$queryRaw<Row[]>`
    select c.id,c.name,c.website,c."timeZone",c."detectedBookingUrl" booking,i.id incident,i.cycle,i.revision,e.id event,
      c."updatedAt" as updated
    from "CourseMonitoringEvent" e
      join "CourseSupportIncident" i on i.id=e."incidentId" and i."courseId"=e."courseId"
      join "CourseMonitoringStatus" m on m."courseId"=i."courseId" and m."stateChangedAt"=e."occurredAt"
      join "Course" c on c.id=i."courseId"
    where ${parkedScope} and not (c.id=any(${[...excluded]}::text[]))
      -- Only the latest observation can supply a lead. A late reply for an
      -- obsolete revision cannot start a new cooldown on the current one.
      and not exists(select from (
        select r.audit,r.outcome,r."startedAt",r."completedAt" from "AutomationRun" r
        where r."promptVersion"=${parkedSourceVersion} and r.status='COMPLETED' and r.audit->>'event'=e.id
        order by r."completedAt" desc nulls last,r.id desc limit 1
      ) a where a.audit->>'courseId'=c.id and a.audit->>'incidentId'=i.id
        and a.audit->>'cycle'=i.cycle::text and a.audit->>'revision'=i.revision::text
        and a.audit->>'updated'=to_char(c."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        and a."startedAt">=greatest(e."occurredAt",c."updatedAt")
        and a."completedAt" between a."startedAt" and (now() at time zone 'utc')
        and a."completedAt" > (now() at time zone 'utc')-case when a.outcome='CAPACITY_BUSY' then interval '20 minutes'
          when a.outcome='UNCONFIRMED' then interval '2 hours' else interval '24 hours' end)
    order by (c."stateCode"='CT') desc nulls last,e."occurredAt",c.id limit 2`;
}

export async function reserveParkedSourceSlot(db:Store,selected:readonly {id:string}[],
  research:readonly {id:string;ct:boolean;lateRead:boolean;incidentStatus:string}[]) {
  if(selected.length!==5 || !research.some(c=>c.id===selected[4].id && c.ct===false &&
      !c.lateRead && c.incidentStatus==="NEEDS_HUMAN"))return false;
  return (await dueParkedSources(db,selected.map(c=>c.id))).length>0;
}

export async function checkParkedSources(db:Store,runtime:string,enabled:()=>boolean,excluded:readonly string[]=[]) {
  if (!/^[a-f0-9]{40}$/.test(runtime) || !enabled()) return;
  const due=await dueParkedSources(db,excluded);
  for(const row of due.slice(0,excluded.length ? 1 : 2)) {
    if (!enabled()) return;
    const startedAt=new Date();
    const {url,signal,springYear}=await observeParkedSource(row,read,startedAt);
    if(!enabled()) return;
    const completedAt=new Date();
    const audit={courseId:row.id,cycle:row.cycle,incidentId:row.incident,event:row.event,revision:row.revision,
      updated:row.updated.toISOString(),url,signal,...(springYear?{springYear}:{}),
      changedLink:!!url && calendarKey(row.booking)!==calendarKey(url)};
    await db.automationRun.createMany({skipDuplicates:true,data:[{id:[parkedSourceVersion,row.event,row.revision,+row.updated,Math.floor(+startedAt/600000)].join("-"),
      startedAt,completedAt,promptVersion:parkedSourceVersion,runtimeVersion:runtime,status:"COMPLETED",outcome:signal,audit}]});
  }
}

const evidence=z.object({courseId:z.string(),event:z.string(),incidentId:z.string(),cycle:z.number().int(),
  updated:z.iso.datetime(),revision:z.number().int(),signal:z.literal(changed),url:z.string().max(500),changedLink:z.boolean()});
export async function parkedSourceLeads(db:Store) {
  const rows=await db.$queryRaw<{audit:unknown;name:string;website:string;booking:string;updated:Date;completed:Date;pause:Date|null}[]>`
    select a.audit,c.name,c.website,c."detectedBookingUrl" as booking,c."updatedAt" as updated,
      a."completedAt" as completed,previous.pause
    from "AutomationRun" a join "Course" c on c.id=a.audit->>'courseId'
      join "CourseSupportIncident" i on i.id=a.audit->>'incidentId' and i."courseId"=c.id
      join "CourseMonitoringEvent" e on e.id=a.audit->>'event' and e."incidentId"=i.id and e."courseId"=c.id
      join "CourseMonitoringStatus" m on m."courseId"=c.id and m."stateChangedAt"=e."occurredAt"
      left join lateral (
        select prior."completedAt" as pause from "AutomationRun" prior
        where prior."promptVersion"=${parkedSourceVersion} and prior.status='COMPLETED' and prior.outcome=${paused}
          and prior.audit->>'signal'=${paused} and prior.audit->>'event'=e.id
          and prior.audit->>'courseId'=c.id and prior.audit->>'incidentId'=i.id
          and prior.audit->'cycle'=a.audit->'cycle' and prior.audit->'revision'=a.audit->'revision'
          and prior.audit->>'updated'=a.audit->>'updated'
          and (prior.audit->>'url'=a.audit->>'url' or (
            (a.audit->>'url') ~ ${numberedTabPattern} and prior.audit->>'url' in (
              replace(a.audit->>'url','#/teetimes','#teetimes'),replace(a.audit->>'url','#teetimes','#/teetimes'))))
          and prior."startedAt">=greatest(e."occurredAt",c."updatedAt")
          and prior."completedAt">=prior."startedAt" and prior."completedAt"<a."startedAt"
        order by prior."completedAt" desc limit 1
      ) previous on true
    where a."promptVersion"=${parkedSourceVersion} and a.status='COMPLETED' and a.outcome=${changed}
      and a."completedAt" between (now() at time zone 'utc')-interval '24 hours' and now() at time zone 'utc'
      and a."startedAt" between greatest(e."occurredAt",c."updatedAt") and a."completedAt"
      and c.website is not null and c."detectedBookingUrl" is not null and c."activeAccessRecipeId" is null
      and c."providerFamilyKey" in ('FOREUP','CHRONOGOLF') and m.state='ENGINEERING_VERIFICATION_NEEDED'
      and ${outdoorGolfSource} and ${noOutdoorBatch} and m."revalidationRequestedAt" is null
      and i.status='NEEDS_HUMAN' and i."engineeringOnly" and i."activeRealSearchCount"=0 and i."activeBatchId" is null
      and i."humanReviewReason"='AUTOMATION_STALLED' and i."decisionAt" is null and i.resolution is null and i."resolvedAt" is null
      and i.revision::text=a.audit->>'revision' and i.cycle::text=a.audit->>'cycle'
      and e."eventType"='HUMAN_REVIEW_REQUESTED' and e.source='COURSE_SUPPORT_RESPONDER'
      and e.audit->>'reason'='ORCHESTRATION_RETRY_BUDGET_EXHAUSTED' and e.audit->>'cycle'=i.cycle::text
      and e.audit->'stoppedBackgroundImplementation'='true'::jsonb
      and (a.audit->'changedLink'='true'::jsonb or previous.pause is not null)
      and not exists(select from "AutomationRun" newer where newer."promptVersion"=${parkedSourceVersion}
        and newer.status='COMPLETED' and newer.audit->>'event'=e.id and newer.id<>a.id
        and newer."completedAt">=a."completedAt")
    order by a."completedAt" desc limit 20`;
  return rows.flatMap(r=>{
    const result=evidence.safeParse(r.audit);
    if(!result.success || result.data.updated!==r.updated.toISOString()) return [];
    const {courseId:id,cycle,url}=result.data;
    if((!chrono.test(url) && !foreup.test(url)) || result.data.changedLink!==(calendarKey(r.booking)!==calendarKey(url)) ||
       (!result.data.changedLink && !r.pause)) return [];
    return [{id,cycle,url,name:r.name,sourceWebsite:r.website,evidenceKey:JSON.stringify(["CHECK_COURSE_IDENTITY",[url]]),
      changedAt:r.completed.toISOString(),pauseAt:r.pause?.toISOString()}];
  });
}
