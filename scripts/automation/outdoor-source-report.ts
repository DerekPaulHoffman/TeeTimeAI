import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prisma } from "@/lib/prisma";
import { outdoorGolfSource } from "@/lib/automation/outdoor-parked-watch";
import { collectOfficialSiteEvidence, readOfficialOutdoorPage } from "@/lib/automation/search-monitoring-discovery";
import { followOutdoorSourceHints, outdoorSourceReportDue, outdoorSourceFacts, outdoorSemanticObservation, validOutdoorSemanticKey, type OutdoorSourceFacts } from "@/lib/automation/outdoor-source-report";
import { isForeupMetadata } from "@/lib/adapters/foreup";
import { ReservationsPausedError } from "@/lib/adapters/fetch-with-timeout";
import { readForeupStandardPublicSchedule } from "@/lib/automation/foreup-public-configuration";
import { calendarKey, outdoorEvidenceKey, outdoorEvidenceObservation } from "@/lib/automation/outdoor-review-leads";
import { balloonFiestaReview, balloonFiestaSource, outdoorReadTarget, publicPlayGuide, readPublicPlayStart } from "@/lib/automation/outdoor-followup";
import { signInSourceReport } from "@/lib/automation/outdoor-login-calendar";
import { bookingInstructions, bookingSiteFetch, publicBookingLanding } from "@/lib/automation/outdoor-public-landing";
import { recentlyRestoredWebsite } from "@/lib/automation/outdoor-source-repair";
import { driverSignIn, inspectSignInPage, teeTimeDestinations } from "@/lib/automation/outdoor-calendar-verification";

type Row = {
  id: string;
  name: string;
  state: string;
  website: string | null;
  address: string | null;
  detectedBookingUrl: string | null;
  metadata: unknown;
  timeZone: string;
  cycle: number;
  failure: string;
};
type Result = Omit<Row, "website" | "address" | "metadata" | "timeZone" | "detectedBookingUrl"> & {
  version: 4;
  navigationVersion?: number;
  checked: string;
  reason: string;
  urls: string[];
  sourceWebsite?: string|null;
  evidenceKey?: string;
  changedAt?: string|null;
  semanticVersion?:number;
  semanticKey?:string;
  sourceFacts?:OutdoorSourceFacts[];
  signInReviewVersion?:1;
  refreshTick?:number;
};
const dir = join(
  process.env.USERPROFILE || homedir(),
  ".codex",
  "automations",
  "tee-time-spot-course-support-responder",
);
const output = join(dir, "outdoor-sources.json");

// A rotating report must stay within the consumer's 100-row limit. When
// the window moves, keep only comparison hashes for displaced sites. They
// cannot supply a URL or a watch. Only a new site read can generate a lead.
type Comparison={site:string;facts:string;checked:number};
const digest=(values:unknown[])=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
const siteKey=(c:Pick<Row,"id"|"name"|"cycle"|"failure">,website:string|null)=>
  digest([c.id,c.name,c.cycle,c.failure,website]);
const factsKey=(r:Pick<Result,"reason"|"urls"|"semanticKey">)=>
  digest([outdoorEvidenceKey({reason:r.reason,urls:r.urls.map(calendarKey)}),r.semanticKey]);
function displacedSources(rows:Row[],ids:string[],prior:Result[],now:number) {
  const path=join(dir,"outdoor-source-comparisons.json");
  const saved=new Map<string,Comparison>();
  try {
    const data=JSON.parse(readFileSync(path,"utf8"));
    if(Array.isArray(data) && data.length<=720) for(const row of data) {
      if(row && /^[0-9a-f]{64}$/.test(row.site) && /^[0-9a-f]{64}$/.test(row.facts) &&
          Number.isSafeInteger(row.checked) && row.checked<=now && now-row.checked<=7*86400000)
        saved.set(row.site,{site:row.site,facts:row.facts,checked:row.checked});
    }
  } catch { /* First rotation or unavailable comparison. Never infer a change. */ }
  let displaced=false;
  if(rows.length===100) for(const r of prior) {
    if(!r || r.version!==4 || !r.sourceWebsite || ids.includes(r.id) || rows.some(c=>c.id===r.id) ||
        !Array.isArray(r.urls) || !r.urls.every(u=>typeof u==="string") || typeof r.reason!=="string" ||
        r.navigationVersion!==2 || r.semanticVersion!==1 || !validOutdoorSemanticKey(r.semanticKey) ||
        !Number.isFinite(Date.parse(r.checked)) || Date.parse(r.checked)>now ||
        now-Date.parse(r.checked)>7*86400000)continue;
    const site=siteKey(r,r.sourceWebsite);
    saved.set(site,{site,checked:Date.parse(r.checked),facts:factsKey(r)});
    displaced=true;
  }
  if(displaced) {
    const latest=[...saved.values()].sort((a,b)=>b.checked-a.checked).slice(0,720);
    try {
      writeFileSync(path+".tmp",JSON.stringify(latest),{mode:0o600});
      renameSync(path+".tmp",path);
    } catch { console.warn("Source comparisons unavailable. Continuing current website checks."); }
  }
  return saved;
}

// Twenty-seven original reports take six ten-minute passes at five per pass.
// Leave three more passes for delays without extending the validity of a read.
const refreshLeadMs = 90 * 60_000;
const publicFindings = new Set([
  "CHECK_COURSE_IDENTITY", "CHECK_PHONE", "CHECK_WALK_IN", "NEEDS_RENDERED_REVIEW",
  "NO_PUBLIC_BOOKING_LINK", "RESERVATIONS_PAUSED",
]);

function canRefreshEarly(course: Row, report: Result) {
  return !!course.website && publicFindings.has(report.reason) && Array.isArray(report.urls) &&
    !["AUTH", "RATE_LIMIT", "CHALLENGE"].includes(course.failure) &&
    !driverSignIn.test(course.detectedBookingUrl ?? "") && !report.signInReviewVersion &&
    (!report.sourceFacts || (Array.isArray(report.sourceFacts) &&
      report.sourceFacts.every(f => f && !f.signInLink && !f.privateMention)));
}

export function detachedSourceCursor(ids: readonly string[], prior: readonly Result[], now = Date.now()) {
  const extra=prior.filter(r => r?.version === 4 && !ids.includes(r.id) && /^c[a-z0-9]{20,32}$/.test(r.id) &&
    Number.isFinite(Date.parse(r.checked)) && Date.parse(r.checked) <= now);
  const ticks=extra.filter(r=>Number.isSafeInteger(r.refreshTick) && r.refreshTick!>0 && r.refreshTick!<=Date.parse(r.checked));
  const latest=ticks.length?Math.max(...ticks.map(r=>r.refreshTick!)):null;
  // Output retains query order, even when parallel reads finish out of order.
  // Advance past the last actual selection in the newest tick, including wrap.
  return latest!==null?ticks.filter(r=>r.refreshTick===latest).at(-1)!.id:
    extra.sort((a,b) => Date.parse(b.checked)-Date.parse(a.checked) || b.id.localeCompare(a.id))[0]?.id ?? "";
}

export async function runOutdoorSourceReport() {
  const ids: string[] = JSON.parse(
    readFileSync(join(dir, "outdoor-ids.json"), "utf8"),
  );
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 100 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== "string" || !/^c[a-z0-9]{20,32}$/.test(id))
  )
    throw Error("Invalid outdoor roster");
  let prior: Result[] = [];
  try {
    prior = JSON.parse(readFileSync(output, "utf8"));
    if (!Array.isArray(prior) || prior.length > 100) throw Error("Invalid outdoor source cache");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const cursor = detachedSourceCursor(ids, prior);
  const rows = await prisma.$queryRaw<(Row & { restricted: boolean })[]>`
    SELECT c.id,c.name,coalesce(c."stateCode",substring(c.address from ', ([A-Z]{2}) [0-9]{5}')) state,
      c.website,c.address,c."timeZone",c."detectedBookingUrl",CASE WHEN c."providerFamilyKey"='FOREUP' AND c."detectedPlatform"='FOREUP'
        AND c."automationEligibility"='ALLOWED' AND c."automationReason"='NONE'
        AND c."bookingMethod"='PUBLIC_ONLINE' THEN c."bookingMetadata" END metadata,
      i.cycle,i."failureClass"::text failure,
      (c."automationEligibility"='BLOCKED' OR c."automationReason" IN ('ACCOUNT_REQUIRED','CAPTCHA_OR_QUEUE')
        OR c."bookingAccessMode" IN ('ACCOUNT_REQUIRED','ACCOUNT_SELF_SERVICE','ACCOUNT_STAFF_PROVISIONED','CAPTCHA_OR_QUEUE')
        OR coalesce(i."humanReviewReason" IN ('ACCOUNT_REQUIRED','CAPTCHA_OR_QUEUE','OTHER_TECHNICAL_LIMITATION'),false)) AS "restricted"
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    WHERE c."isPublic" AND i.resolution IS NULL AND i."decisionAt" IS NULL
      AND i.status IN ('AUTO_INVESTIGATING','NEEDS_HUMAN') AND i."activeRealSearchCount"=0
      AND ${outdoorGolfSource}
      AND (c.id=ANY(${ids}::text[]) OR (i."activeBatchId" IS NULL AND NOT EXISTS (
        SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
          AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)))
      AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
      AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId" WHERE p."courseId"=c.id
        AND (t.status='ACTIVE' OR (t.status='PAUSED' AND t."trafficClass" NOT IN ('TEST','AUTOMATION'))))
    ORDER BY (c.id=ANY(${ids}::text[])) DESC,
      CASE WHEN c.id=ANY(${ids}::text[]) THEN
        (coalesce(c."stateCode",substring(c.address from ', ([A-Z]{2}) [0-9]{5}'))='CT') END DESC NULLS LAST,
      CASE WHEN c.id=ANY(${ids}::text[]) THEN i."failureClass"='MISSING_SOURCE' END DESC NULLS LAST,
      CASE WHEN NOT c.id=ANY(${ids}::text[]) THEN c.id>${cursor} END DESC NULLS LAST,c.id LIMIT 100`;
  if (rows.length > 100 || new Set(rows.map(r=>r.id)).size !== rows.length) throw Error("Invalid outdoor source queue");
  const cache = new Map<string, Result>();
  const observations = new Map<string, Result>();
  for (const r of prior) {
      if (!r) continue;
      if (r.version===4 && Array.isArray(r.urls) && typeof r.reason==="string" &&
          rows.some(c=>c.id===r.id && c.website===r.sourceWebsite)) observations.set(r.id,r);
      if (
        r.version === 4 &&
        rows.some(
          (c) =>
            c.id === r.id && c.cycle === r.cycle && c.failure === r.failure && c.website===r.sourceWebsite,
        )
      )
        cache.set(r.id, r);
  }
  const initial = process.argv.includes("--initial");
  const refreshTick = Date.now();
  const comparisons=displacedSources(rows,ids,prior,refreshTick);
  const pending = rows.flatMap(({ restricted, ...course }) => {
    const original = ids.includes(course.id);
    if (initial && !original) return [];
    const cached = cache.get(course.id);
    if(!original && !cached) {
      const displaced=comparisons.get(siteKey(course,course.website));
      if(displaced && refreshTick-displaced.checked<86400000)return [];
    }
    const due = outdoorSourceReportDue(cached, refreshTick) ||
      (cached?.reason === "SIGN_IN_LINK" && cached.signInReviewVersion !== 1);
    const deadline = due || !cached ? 0 : Date.parse(cached.checked) + 86400000;
    if (!due && (initial || !original || restricted || !cached ||
        deadline > refreshTick + refreshLeadMs || !canRefreshEarly(course, cached))) return [];
    // Protect imminent roster deadlines. Give Connecticut the first spare
    // reads on this page, keeping cursor order within each group.
    return [{ course, priority: (original ? 0 : 2) + (course.state === "CT" ? 0 : 1), deadline }];
  }).sort((a, b) => a.priority - b.priority || a.deadline - b.deadline)
    .slice(0, initial ? 100 : 5).map(item => item.course);
  const pages = new Map(),
    wp = new Map();
  const stats: Record<string, number> = {};
  const detachedStats: Record<string, number> = {};
  function save() {
    writeFileSync(
      output + ".tmp",
      JSON.stringify(
        rows.flatMap((c) => cache.get(c.id) ?? observations.get(c.id) ?? []),
        null,
        2,
      ),
      { mode: 0o600 },
    );
    renameSync(output + ".tmp", output);
  }
  async function worker() {
    while (pending.length) {
      const { website, address, detectedBookingUrl, metadata, timeZone, ...course } = pending.shift()!;
      const venue={website,address,name:course.name,detectedBookingUrl};
      const official=outdoorReadTarget(venue).website;
      let hints: { reason: string; urls: string[] } = {
        reason: "NO_SITE",
        urls: [],
      };
      const facts:OutdoorSourceFacts[]=[];
      const observe=(page:Parameters<typeof outdoorSourceFacts>[0])=>facts.push(outdoorSourceFacts(page,course.name));
      const previous=observations.get(course.id);
      const readStarted=new Date();
      const signInSite=driverSignIn.test(detectedBookingUrl??"") || previous?.reason==="SIGN_IN_LINK" ||
        previous?.signInReviewVersion===1;
      if (official)
        try {
          const seasonal=!detectedBookingUrl && balloonFiestaSource(venue);
          const inspected=!seasonal && signInSite ? await signInSourceReport(venue,observe) : null;
          if(seasonal) {
            // Read the named page before following any city navigation. The
            // report still binds to the original stored website below.
            const page=await readOfficialOutdoorPage(official,official);
            const review=balloonFiestaReview(venue,page,new Date());
            if(!review)hints={reason:"NEEDS_RENDERED_REVIEW",urls:[]};
            else if(review.kind==="closed")hints={reason:"RESERVATIONS_PAUSED",urls:[]};
            else hints=await followOutdoorSourceHints(official,course.name,{
              finalUrl:page.finalUrl, observedUrls:review.facts.frames,
              linkCandidates:review.facts.links, visibleText:review.facts.text,
            },undefined,observe);
          } else if(inspected) hints=inspected;
          else if(publicPlayGuide(venue)) {
            // "Play a Round" is not generic booking navigation. Use the
            // verifier's exact homepage-first decision, including its vetoes.
            const start=await readPublicPlayStart(venue,readOfficialOutdoorPage);
            if(!start || "reason" in start) {
              hints={reason:start?.reason==="SOURCE_UNAVAILABLE"?"READ_FAILED":"NEEDS_RENDERED_REVIEW",urls:[]};
            } else {
              const {html,finalUrl}=start.page;
              const page=inspectSignInPage(html,finalUrl,course.name);
              const evidence={finalUrl,observedUrls:page.frames,linkCandidates:page.links,visibleText:page.text};
              if(page.ambiguous || teeTimeDestinations(page.links).length>1) {
                hints={reason:"NEEDS_RENDERED_REVIEW",urls:[]};
              } else if(outdoorSourceFacts(evidence).paused) {
                observe(evidence);
                hints={reason:"RESERVATIONS_PAUSED",urls:[]};
              } else hints=await followOutdoorSourceHints(official,course.name,evidence,readOfficialOutdoorPage,observe);
            }
          } else {
            const target={name:course.name,website:official,detectedBookingUrl,failure:course.failure};
            const scoped=bookingSiteFetch(target);
            // Never reuse a provider response (or cache a rejected hop) across read scopes.
            const evidence = await collectOfficialSiteEvidence(official,scoped,course.name,
              scoped?undefined:pages,scoped?undefined:wp,official,[],scoped?bookingInstructions:undefined);
            const landing=publicBookingLanding(target,evidence);
            if(landing) {
              observe(evidence);
              hints=landing;
            } else hints = await followOutdoorSourceHints(official,course.name,evidence,undefined,observe);
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : "";
          hints.reason = /403|429|waiting room|challenge/i.test(msg)
            ? "ACCESS_LIMIT"
            : /404/.test(msg)
              ? "SITE_NOT_FOUND"
              : "READ_FAILED";
        }
      if (
        isForeupMetadata(metadata) &&
        hints.urls.includes(metadata.bookingBaseUrl)
      ) {
        try {
          await readForeupStandardPublicSchedule({
            timeZone,
            courseName: course.name,
            bookingUrl: metadata.bookingBaseUrl,
            scheduleId: metadata.scheduleId,
            bookingClassId: metadata.bookingClassId,
          });
        } catch (error) {
          if (error instanceof ReservationsPausedError)
            hints.reason = "RESERVATIONS_PAUSED";
          // Other catalog failures supply no evidence about booking access.
        }
      }
      const counts = ids.includes(course.id) ? stats : detachedStats;
      counts[hints.reason] = (counts[hints.reason] ?? 0) + 1;
      const checked = new Date().toISOString();
      const observation=outdoorEvidenceObservation(hints,previous,checked);
      const semantic=outdoorSemanticObservation(facts,previous,checked,observation.changedAt);
      if(!previous && !detectedBookingUrl && website && official===website &&
          hints.reason==="CHECK_COURSE_IDENTITY" && hints.urls.length===1 && facts.length &&
          !facts.some(f=>f.paused || f.privateMention || f.signInLink)) {
        // Never cache a failed evidence lookup as a permanent baseline.
        const restored=await recentlyRestoredWebsite(prisma,course,website,readStarted).catch(()=>null);
        if(restored===null) continue;
        if(restored) semantic.changedAt=checked;
      }
      if(!previous && !ids.includes(course.id)) {
        const displaced=comparisons.get(siteKey(course,website));
        if(displaced && displaced.facts!==factsKey({...hints,...semantic}))semantic.changedAt=checked;
      }
      cache.set(course.id, {
        ...course,
        version: 4,
        navigationVersion: 2,
        sourceWebsite: website,
        ...hints,
        ...observation,
        ...semantic,
        semanticVersion:1,sourceFacts:facts,
        ...(signInSite?{signInReviewVersion:1}:{}),
        checked,
        ...(!ids.includes(course.id)?{refreshTick}:{}),
      });
      save();
    }
  }
  save();
  await Promise.all([worker(), worker()]);
  console.log(
    JSON.stringify({ open: rows.filter(r=>ids.includes(r.id)).length,
      reviewed: [...cache.keys()].filter(id=>ids.includes(id)).length, results: stats,
      detached: {open: rows.filter(r=>!ids.includes(r.id)).length,
        reviewed: [...cache.keys()].filter(id=>!ids.includes(id)).length, results: detachedStats} }),
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) runOutdoorSourceReport()
  .catch(() => {
    console.error("Outdoor source report failed");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
