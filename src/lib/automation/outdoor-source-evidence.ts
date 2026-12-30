import type { Prisma } from "@prisma/client";
import { sourceReviewDue, watchDuringSourceRefresh, type Attempt, type Review } from "./outdoor-recovery";
import { z } from "zod";
import { currentSourceWatch, outdoorWatchVersion, checkedSourceWatches, sourceWatchRunId, type WatchPlan } from "./outdoor-watch";

// A dated observation of the public source. This is never a monitoring proof,
// a change of access rights or permission to close the underlying incident.
export const sourceEvidenceVersion = "outdoor-source-observation-v1";
const release = /^[a-f0-9]{40}$/;
const timestamp = z.number().int().positive();
const url = z.string().max(512).refine(value => {
  if (!URL.canParse(value)) return false;
  const u = new URL(value);
  return u.protocol === "https:" && !u.username && !u.password && !u.port && !u.search && !u.hash &&
    !/\b(?:token|auth|password|checkout|account)\b/i.test(u.pathname);
});
const job = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const source = z.discriminatedUnion("kind", [
  z.object({ kind:z.literal("official"), url,
    reason:z.enum(["PHONE","WALK_IN","RECHECK_REOPENING","SIGN_IN_LINK","PRIVATE_CLUB_NOTICE",
      "RESIDENT_ASSOCIATION","PRACTICE_FACILITY","PACKAGE_DIRECTORY"]) }).strict(),
  z.object({ kind:z.literal("place"), reason:z.enum(["PLACE_TEMPORARILY_CLOSED","PLACE_WITHOUT_WEBSITE"]) }).strict(),
  z.object({ kind:z.literal("portal"), reason:z.literal("COUNTY_BOOKING_404"),
    url:z.literal("https://spokanecounty.szenconnect.com/"), httpStatus:z.literal(404) }).strict(),
  z.object({ kind:z.literal("countyProbe"), reason:z.literal("COUNTY_PAGE_DENIED"),
    url:z.literal("https://spokanecounty.szenconnect.com/"), httpStatus:z.literal(404),pageStatus:z.literal(403),
    page:z.enum(["https://www.spokanecounty.gov/1141/Latah-Creek","https://www.spokanecounty.gov/1210/Liberty-Lake"]) }).strict(),
  z.object({ kind:z.literal("reachablePortal"), reason:z.literal("VERIFY_REOPENED_COUNTY_PORTAL"),
    url:z.literal("https://spokanecounty.szenconnect.com/"), httpStatus:z.literal(200) }).strict(),
  z.object({ kind:z.literal("directory"), reason:z.literal("CITY_BOOKING_PAUSED"),
    url:z.literal("https://parks.omaha.gov/golf-course/"), job, observed:timestamp }).strict(),
  z.object({ kind:z.literal("directoryDenied"), reason:z.literal("DIRECTORY_READ_DENIED"),
    url:z.literal("https://parks.omaha.gov/golf-course/"), httpStatus:z.literal(403), job, observed:timestamp }).strict(),
  z.object({ kind:z.literal("directoryAccessNotice"), reason:z.literal("DIRECTORY_ACCESS_NOTICE"),
    url:z.literal("https://parks.omaha.gov/golf-course/"), readerResult:z.literal("NO_RESULT"),
    readDiagnostic:z.literal("ACCESS_NOTICE"), job, observed:timestamp }).strict(),
  z.object({ kind:z.literal("directoryProbe"), reason:z.literal("DIRECTORY_SERVER_DENIED"),
    url:z.literal("https://parks.omaha.gov/golf-course/"), httpStatus:z.literal(403),
    readerResult:z.literal("NO_RESULT"), job, observed:timestamp }).strict(),
  z.object({ kind:z.literal("redirect"), reason:z.literal("EMAIL_VERIFICATION_REQUIRED"),
    url, job, observed:timestamp }).strict(),
  z.object({ kind:z.literal("challenge"), reason:z.literal("READER_ACCESS_CHALLENGE"),
    url:url.refine(value=>/^https:\/\/[a-z0-9-]+\.cps\.golf\/onlineresweb\/search-teetime$/.test(value)),
    job, observed:timestamp }).strict(),
  z.object({ kind:z.literal("townCalendarNotice"), reason:z.literal("READER_ACCESS_CHALLENGE"),
    site:z.string().regex(/^[a-z]{3,60}web\.myvscloud\.com$/), targetDate:z.iso.date(),
    signal:z.enum(["HTTP_403","ACCESS_NOTICE"]), job, observed:timestamp }).strict(),
  z.object({kind:z.literal("noteefyNotice"),reason:z.literal("NOTEEFY_ACCESS_NOTICE"),
    url:url.refine(value=>/^https:\/\/booking\.noteefy\.app\/e\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)),
    targetDate:z.iso.date(),job,observed:timestamp}).strict(),
  z.object({ kind:z.literal("tenForeNotice"),reason:z.enum(["READER_ACCESS_CHALLENGE","RESERVATIONS_PAUSED"]),
    url:url.refine(value=>/^https:\/\/fox\.tenfore\.golf\/[a-z0-9][a-z0-9-]{0,127}$/.test(value)),
    targetDate:z.iso.date(), job, observed:timestamp }).strict(),
]);
export type SourceEvidence = z.infer<typeof source>;
type Event = { id:string; name:string; incidentId:string; cycle:number; revision:number; updatedAt:Date };
const audit = z.object({courseId:z.string(),incidentId:z.string(),cycle:z.number().int(),
  revision:z.number().int(),courseUpdated:timestamp,checked:timestamp,expires:timestamp,source}).strict();
type Store = Pick<Prisma.TransactionClient,"automationRun">;
const idFor = (courseId:string, checked:number) => sourceEvidenceVersion+"-"+courseId+"-"+checked;

export function sourceObservation(c:Event, finding:SourceEvidence, checked:number, expires:number, sha:string) {
  const row = audit.safeParse({courseId:c.id,incidentId:c.incidentId,cycle:c.cycle,revision:c.revision,
    courseUpdated:+c.updatedAt,checked,expires,source:finding});
  if (!row.success || !release.test(sha) || +c.updatedAt>checked || expires<=checked ||
      ((finding.kind==="directoryAccessNotice" || finding.kind==="townCalendarNotice" || finding.kind==="noteefyNotice") && finding.observed!==checked) ||
      (finding.kind==="countyProbe" && c.name!==(finding.page.endsWith("/Latah-Creek")
        ?"Latah Creek Golf Course":"Liberty Lake Golf Course")) ||
      expires-checked>7*86400000 || ("observed" in finding &&
        (finding.observed>checked || checked-finding.observed>3600000))) return null;
  return {id:idFor(c.id,checked),promptVersion:sourceEvidenceVersion,status:"COMPLETED" as const,
    outcome:"source_observed",startedAt:new Date(checked),completedAt:new Date(checked),runtimeVersion:sha,audit:row.data};
}

type Observation = {id:string;startedAt:Date;completedAt:Date|null;runtimeVersion:string|null;audit:unknown};
export function matchesObservation(r:Observation, watch:WatchPlan, updatedAt:Date) {
  const parsed=audit.safeParse(r.audit);
  if (!parsed.success || !r.completedAt || !release.test(r.runtimeVersion??"")) return false;
  const a=parsed.data;
  return r.id===idFor(watch.courseId,watch.checked) && +r.startedAt===watch.checked && +r.completedAt===watch.checked &&
    a.courseId===watch.courseId && a.courseUpdated===+updatedAt && a.courseUpdated<=watch.checked &&
    a.incidentId===watch.incidentId && a.cycle===watch.cycle && a.revision===watch.revision &&
    a.checked===watch.checked && a.expires===watch.next && a.source.reason===watch.reason &&
    ((a.source.kind!=="directoryAccessNotice" && a.source.kind!=="townCalendarNotice" && a.source.kind!=="noteefyNotice") || a.source.observed===watch.checked) &&
    (!("observed" in a.source) || (a.source.observed<=watch.checked && watch.checked-a.source.observed<=3600000));
}

// Ordinary website confirmation cannot renew a signed reader observation.
// On an idle sweep, give the normal dated verifier time to finish before the
// previous receipt expires. The local cache can never authorize this alone.
export async function dueReaderRefreshes(db:Store, watches:WatchPlan[],
    courses:(Event & {ct:boolean;family:string;detectedBookingUrl:string|null;lateRead:boolean;incidentStatus:string})[],
    prior:Record<string,Attempt|undefined>, now:number) {
  const pending=watches.flatMap(w=>{
    if(!["READER_ACCESS_CHALLENGE","EMAIL_VERIFICATION_REQUIRED"].includes(w.reason) ||
        w.next<=now || w.next-now>45*60000 || now-w.checked<3600000) return [];
    const a=prior[w.courseId];
    const c=courses.find(c=>c.id===w.courseId);
    if(!c || c.family!=="CPS" || !/^https:\/\/[a-z0-9-]+\.cps\.golf\/$/.test(c.detectedBookingUrl??"") ||
        c.lateRead || c.incidentStatus!=="NEEDS_HUMAN" || c.cycle!==w.cycle || c.revision!==w.revision ||
        c.incidentId!==w.incidentId || a?.sourceReview!==1 || a.checked!==w.checked ||
        a.outcome!==w.reason || (a.reviewRetryAt??0)>now) return [];
    return [{id:idFor(c.id,w.checked),c,w,fingerprint:a.fingerprint}];
  });
  if(!pending.length)return [];
  const rows=await db.automationRun.findMany({where:{id:{in:pending.map(p=>p.id)},promptVersion:sourceEvidenceVersion,
    status:"COMPLETED",outcome:"source_observed"},select:{id:true,startedAt:true,completedAt:true,runtimeVersion:true,audit:true}});
  return pending.flatMap(({id,c,w,fingerprint})=>{
    const row=rows.find(r=>r.id===id);
    if(!row || !matchesObservation(row,w,c.updatedAt))return [];
    const finding=audit.parse(row.audit).source;
    if((finding.kind!=="challenge" && finding.kind!=="redirect") ||
        finding.url!==c.detectedBookingUrl+"onlineresweb/search-teetime")return [];
    return [{id:c.id,name:c.name,ct:c.ct,next:w.next,fingerprint}];
  }).sort((a,b)=>Number(b.ct)-Number(a.ct)||a.next-b.next||a.id.localeCompare(b.id))
    .filter((c,i,all)=>all.findIndex(other=>other.name===c.name)===i).slice(0,5);
}

// A plan records work and its deadline. Prove the result separately against
// the course version the caller actually loaded, using one indexed lookup.
export async function observedWatchPlans(db:Store, watches:ReadonlyMap<string,WatchPlan>,
    courses:readonly {id:string;updatedAt:Date}[], evidence?:Map<string,SourceEvidence>) {
  const bound=new Map<string,{watch:WatchPlan;updatedAt:Date}>();
  const verified=new Map<string,WatchPlan>();
  for(const course of courses) {
    const watch=watches.get(course.id);
    if(watch && watch.courseId===course.id && +course.updatedAt<=watch.checked)
      bound.set(idFor(course.id,watch.checked),{watch,updatedAt:course.updatedAt});
  }
  if(!bound.size)return verified;
  const rows=await db.automationRun.findMany({where:{id:{in:[...bound.keys()]},promptVersion:sourceEvidenceVersion,
    status:"COMPLETED",outcome:"source_observed"},select:{id:true,startedAt:true,completedAt:true,runtimeVersion:true,audit:true}});
  for(const row of rows) {
    const b=bound.get(row.id);
    if(b && matchesObservation(row,b.watch,b.updatedAt)) {
      verified.set(b.watch.courseId,b.watch);
      evidence?.set(b.watch.courseId,audit.parse(row.audit).source);
    }
  }
  return verified;
}

// Cached attempts are bound to the original venue and incident. A planner
// can reconstruct the same fingerprint after an address edit or a revision
// change. In that case keep the old deadline, but allow a new source read
// on the next idle pass. A store failure is not evidence of a missing row.
export async function reconcileSourceWatches(db:Store, watches:WatchPlan[],
    courses:readonly {id:string;updatedAt:Date}[], prior:Record<string,Attempt>, now:number) {
  const sources=new Map<string,SourceEvidence>();
  const verified=await observedWatchPlans(db,new Map(watches.map(w=>[w.courseId,w])),courses,sources);
  const due=new Set<string>();
  const attempts={...prior};
  for(const watch of watches) {
    const previous=prior[watch.courseId];
    if(!previous || previous.checked!==watch.checked || previous.outcome!==watch.reason)continue;
    const attempt={...previous};
    if(verified.has(watch.courseId))attempt.sourceReview=1;
    else delete attempt.sourceReview;
    attempts[watch.courseId]=attempt;
    if(sourceReviewDue(attempt,watch.next,now))due.add(watch.courseId);
  }
  return {verified,due,attempts,sources};
}

export async function planScheduledSources<T extends Parameters<typeof watchDuringSourceRefresh>[0]>(
  db:Store, candidates:T[], watches:WatchPlan[], courses:readonly {id:string;updatedAt:Date}[],
  reports:Review[], prior:Record<string,Attempt>, build:string, now:number) {
  const renewing=new Set<string>();
  const proposed=[...watches];
  for(const c of candidates) {
    const row=watchDuringSourceRefresh(c,reports.find(r=>r.id===c.id),prior[c.id],build,now);
    if(row) { renewing.add(c.id); proposed.push(row); }
  }
  const review=await reconcileSourceWatches(db,proposed,courses,prior,now).catch(()=>{
    console.warn("Source history unavailable. Deferring confirmations without extending deadlines.");
    return null;
  });
  // A changed or missing receipt needs independent research. A store outage
  // defers only those uncertain renewals until the next scheduled tick.
  const work=candidates.filter(c=>!renewing.has(c.id) || (review && !review.verified.has(c.id)));
  return {review,work};
}

// A failed evidence read cannot publish a successful empty plan. The last
// published snapshot still expires under the usual age and source checks.
export function sourceWatchSnapshot(review:{verified:ReadonlyMap<string,WatchPlan>}|null,at:Date,pending:boolean,runtime:string) {
  if(!review)return null;
  return {id:sourceWatchRunId(+at,pending),promptVersion:outdoorWatchVersion,runtimeVersion:runtime,
    startedAt:at,status:"COMPLETED" as const,completedAt:at,outcome:"source_watch_planned",
    audit:{rows:[...review.verified.values()]}};
}

type Current = Parameters<typeof currentSourceWatch>[1] & {updatedAt:Date;preferences:unknown[]};
export async function observedSourceLimits(db:Store, courses:Current[], now:Date) {
  // The scheduler and progress sampler run concurrently. A plan written
  // after this sample's cutoff belongs to the next sample. Selecting it
  // would displace an otherwise current plan and create a false outage.
  const report=await db.automationRun.findFirst({where:{promptVersion:outdoorWatchVersion,
    status:"COMPLETED",outcome:"source_watch_planned",startedAt:{lte:now}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],select:{completedAt:true,audit:true}});
  const plan=checkedSourceWatches(report,now);
  if (!plan) return null;
  const eligible=new Map<string,WatchPlan>();
  for (const c of courses) {
    const watch=plan.get(c.id);
    if (watch && watch.reason!=="VERIFY_REOPENED_COUNTY_PORTAL" && currentSourceWatch(watch,c,c.preferences.length))
      eligible.set(c.id,watch);
  }
  const verified=await observedWatchPlans(db,eligible,courses);
  return Array.from(verified.values(),w=>idFor(w.courseId,w.checked));
}
