import { Prisma } from "@prisma/client";
import {countySites} from "./outdoor-county-sites";
import { inOverrunWindow, maxSampleGap } from "./responder-progress";
import { sourceReviewDue, watchDuringSourceRefresh, type Attempt, type Review } from "./outdoor-recovery";
import { z } from "zod";
import { currentSourceWatch, outdoorWatchVersion, checkedSourceWatches, sourcePlanMaxAge, sourceWatchRunId, type WatchPlan } from "./outdoor-watch";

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
    page:z.enum(countySites.map(site=>site.page)) }).strict(),
  z.object({ kind:z.literal("reachablePortal"), reason:z.literal("VERIFY_REOPENED_COUNTY_PORTAL"),
    url:z.literal("https://spokanecounty.szenconnect.com/"), httpStatus:z.literal(200) }).strict(),
  z.object({ kind:z.literal("directory"), reason:z.literal("CITY_BOOKING_PAUSED"),
    url:z.literal("https://parks.omaha.gov/golf-course/"), job, observed:timestamp }).strict(),
  z.object({ kind:z.literal("directoryDenied"), reason:z.literal("DIRECTORY_READ_DENIED"),
    url:z.literal("https://parks.omaha.gov/golf-course/"), httpStatus:z.literal(403), job, observed:timestamp }).strict(),
  z.object({ kind:z.literal("directoryAccessNotice"), reason:z.literal("DIRECTORY_ACCESS_NOTICE"),
    url:z.literal("https://parks.omaha.gov/golf-course/"), readerResult:z.literal("NO_RESULT"),
    calendar:z.object({day:z.iso.date(),emptyDay:z.iso.date().optional(),
      status:z.enum(["IDENTITY_UNCONFIRMED","UNCONFIRMED","NO_OPENINGS","OPENINGS"])}).strict()
      .refine(c=>!c.emptyDay || ((c.status==="NO_OPENINGS" || c.status==="OPENINGS") &&
        Date.parse(c.day)-Date.parse(c.emptyDay)===86400000)).optional(),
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
      (finding.kind==="countyProbe" && !countySites.some(site=>site.name===c.name && site.page===finding.page)) ||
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
function latestSchedule(db:Store,now:Date) {
  return db.automationRun.findFirst({where:{promptVersion:outdoorWatchVersion,
    status:"COMPLETED",outcome:"source_watch_planned",startedAt:{lte:now}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],select:{id:true,startedAt:true,completedAt:true,runtimeVersion:true,audit:true}});
}

// The planner and observer start together. After an interruption the new plan
// can arrive just behind the observer. Wait before taking ANY sample inputs.
// The final read still rejects a plan written after the new sample cutoff.
export async function waitForOutdoorSchedule(db:Store,clock=Date.now,
    sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))) {
  const until=clock()+6000;
  for (const delay of [1000,2000,3000]) {
    const now=new Date(clock());
    if(+now>=until)return;
    const plan=await latestSchedule(db,now);
    // A plan about to age out can expire while the observer gathers its
    // other inputs. Wait for its replacement within the same six seconds.
    if(checkedSourceWatches(plan,now) && checkedSourceWatches(plan,new Date(until)))return;
    const remaining=until-clock();
    if(remaining<=0)return;
    await sleep(Math.min(remaining,delay));
  }
}

function currentPlans(plan:ReadonlyMap<string,WatchPlan>,courses:Current[]) {
  const eligible=new Map<string,WatchPlan>();
  for (const c of courses) {
    const watch=plan.get(c.id);
    if (watch && watch.reason!=="VERIFY_REOPENED_COUNTY_PORTAL" && currentSourceWatch(watch,c,c.preferences.length))
      eligible.set(c.id,watch);
  }
  return eligible;
}

// A busy verifier can't start more work. Re-plan unaffected venues once,
// only while both the previous schedule and individual receipts are current.
// Never roll a deferral into another deferral or renew an original deadline.
export async function deferredSourceSchedule(db:Store & Pick<Prisma.TransactionClient,"course">,
    now:Date,runtime:string,overrun?:{start:number;first:number}) {
  const last=await latestSchedule(db,now);
  if(!last || last.id.endsWith("-deferred") || !release.test(runtime))return null;
  if(overrun) {
    // The observer already verified this task's first report and cohort.
    // Only its original schedule can bridge the skipped Windows launch.
    const {start,first}=overrun, planned=+last.startedAt;
    if(last.runtimeVersion!==runtime || !inOverrunWindow(start,+now,first) || !inOverrunWindow(start,+now,planned) ||
      !last.completedAt || +last.completedAt!==planned ||
      ![sourceWatchRunId(planned,true),sourceWatchRunId(planned,false)].includes(last.id))return null;
  }
  const plan=checkedSourceWatches(last,now);
  if(!plan?.size)return null;
  const courses=await db.course.findMany({where:{id:{in:[...plan.keys()]},
    offerings:{some:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}},
    supportBatchIncidents:{none:{batch:{OR:[{status:{in:["CLAIMED","IMPLEMENTING","VERIFYING"]}},
      {verificationRuntimeHold:{not:Prisma.DbNull}}]}}}},
    select:{id:true,isPublic:true,updatedAt:true,monitoringStatus:{select:{state:true}},
      preferences:{where:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}},select:{id:true},take:1},
      supportIncident:{select:{id:true,status:true,cycle:true,revision:true,activeRealSearchCount:true,
        decisionAt:true,resolvedAt:true,resolution:true,activeBatchId:true,failureClass:true,humanReviewReason:true,nextAttemptAt:true}}}});
  const eligible=currentPlans(plan,courses);
  if(!eligible.size)return null;
  const owners=await db.automationRun.findMany({where:{status:"RUNNING",promptVersion:"course-support-course-dispatch-v1",
    OR:[...eligible.keys()].map(id=>({audit:{path:["target","courseId"],equals:id}}))},select:{audit:true},take:101});
  if(owners.length>100)return null;
  for(const owner of owners) {
    const target=z.object({target:z.object({courseId:z.string()})}).safeParse(owner.audit);
    if(!target.success)return null;
    eligible.delete(target.data.target.courseId);
  }
  const verified=await observedWatchPlans(db,eligible,courses);
  if(!verified.size)return null;
  const snapshot=sourceWatchSnapshot({verified},now,true,runtime)!;
  return {...snapshot,id:snapshot.id+"-deferred"};
}

export async function observedSourceLimits(db:Store, courses:Current[], now:Date) {
  const plan=checkedSourceWatches(await latestSchedule(db,now),now);
  if(!plan)return null;
  const verified=await observedWatchPlans(db,currentPlans(plan,courses),courses);
  return Array.from(verified.values(),w=>idFor(w.courseId,w.checked));
}

// Two good endpoints can hide an expired watch or a sweep that dropped a
// course. Only the scheduled observer reads the intervening plans. Keep
// today's coverage independent of whether this interval can be proved.
export async function observedSourceInterval(db:Store,courses:Current[],
    previous:{checked:number;watchedLimits?:string[]},limits:string[],now:Date) {
  const from=previous.checked, prior=previous.watchedLimits;
  if(!prior || !Number.isSafeInteger(from) || !(from<+now && +now-from<=maxSampleGap) ||
      prior.length!==limits.length || limits.length>27 ||
      new Set(prior).size!==prior.length || new Set(limits).size!==limits.length)return false;
  if(!limits.length)return true;
  // A 32-minute lookback can touch five ten-minute slots. Each can have
  // a running, settled and deferred plan. Do not truncate a longer history.
  const limit=15;
  const history=await db.automationRun.findMany({where:{promptVersion:outdoorWatchVersion,
    status:"COMPLETED",outcome:"source_watch_planned",startedAt:{gt:new Date(from-sourcePlanMaxAge),lte:now}},
    orderBy:[{startedAt:"desc"},{id:"desc"}],take:limit+1,
    select:{startedAt:true,completedAt:true,runtimeVersion:true,audit:true}});
  if(history.length>limit)return false;
  const anchor=history.findIndex(r=>+r.startedAt<=from);
  if(anchor<0 || +history[anchor].startedAt===history[anchor+1]?.startedAt.getTime())return false;
  const versions=new Map(courses.map(c=>[c.id,c.updatedAt]));
  const required=new Map<string,WatchPlan[]>();
  let ids:Set<string>|undefined;
  for(let i=0;i<=anchor;i++) {
    const row=history[i];
    // A replacement takes effect at its own timestamp. The prior schedule
    // must cover every millisecond up to, but excluding, that instant.
    const through=i===0 ? +now : +history[i-1].startedAt-1;
    if(!row.completedAt || +row.completedAt!==+row.startedAt || !release.test(row.runtimeVersion??""))return false;
    const plan=checkedSourceWatches(row,new Date(through));
    if(!plan)return false;
    const covered=currentPlans(plan,courses);
    ids??=new Set(covered.keys());
    if(covered.size!==limits.length)return false;
    for(const watch of covered.values()) {
      const key=idFor(watch.courseId,watch.checked);
      if(!ids.has(watch.courseId) || (i===0 && !limits.includes(key)) || (i===anchor && !prior.includes(key)))return false;
      const checks=required.get(key)??[];
      checks.push(watch);
      required.set(key,checks);
    }
  }
  // Repeated schedules can share a receipt, never a changed expiry or
  // revision. Revalidate every reference with one indexed read.
  const rows=await db.automationRun.findMany({where:{id:{in:[...required.keys()]},promptVersion:sourceEvidenceVersion,
    status:"COMPLETED",outcome:"source_observed"},select:{id:true,startedAt:true,completedAt:true,runtimeVersion:true,audit:true}});
  for(const row of rows) {
    const checks=required.get(row.id);
    if(!checks || !checks.every(w=>{
      const updated=versions.get(w.courseId);
      return updated && matchesObservation(row,w,updated);
    }))return false;
    required.delete(row.id);
  }
  return !required.size;
}
