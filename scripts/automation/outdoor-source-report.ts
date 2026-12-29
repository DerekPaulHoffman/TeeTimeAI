import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prisma } from "@/lib/prisma";
import { collectOfficialSiteEvidence, readOfficialOutdoorPage } from "@/lib/automation/search-monitoring-discovery";
import { followOutdoorSourceHints, outdoorSourceReportDue, outdoorSourceFacts, outdoorSemanticObservation, type OutdoorSourceFacts } from "@/lib/automation/outdoor-source-report";
import { isForeupMetadata } from "@/lib/adapters/foreup";
import { ReservationsPausedError } from "@/lib/adapters/fetch-with-timeout";
import { readForeupStandardPublicSchedule } from "@/lib/automation/foreup-public-configuration";
import { outdoorEvidenceObservation } from "@/lib/automation/outdoor-review-leads";
import { balloonFiestaReview, balloonFiestaSource, outdoorReadTarget } from "@/lib/automation/outdoor-followup";
import { signInSourceReport } from "@/lib/automation/outdoor-login-calendar";
import { driverSignIn } from "@/lib/automation/outdoor-calendar-verification";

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
  const pending = rows.flatMap(({ restricted, ...course }) => {
    const original = ids.includes(course.id);
    if (initial && !original) return [];
    const cached = cache.get(course.id);
    const due = outdoorSourceReportDue(cached, refreshTick) ||
      (cached?.reason === "SIGN_IN_LINK" && cached.signInReviewVersion !== 1);
    const deadline = due || !cached ? 0 : Date.parse(cached.checked) + 86400000;
    if (!due && (initial || !original || restricted || !cached ||
        deadline > refreshTick + refreshLeadMs || !canRefreshEarly(course, cached))) return [];
    // Retain query order for due work, tied deadlines and the detached cursor.
    return [{ course, priority: original ? (course.state === "CT" ? 0 : 1) : 2, deadline }];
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
          else {
            const evidence = await collectOfficialSiteEvidence(official,undefined,course.name,pages,wp,official);
            hints = await followOutdoorSourceHints(official,course.name,evidence,undefined,observe);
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
      cache.set(course.id, {
        ...course,
        version: 4,
        navigationVersion: 2,
        sourceWebsite: website,
        ...hints,
        ...observation,
        ...outdoorSemanticObservation(facts,previous,checked,observation.changedAt),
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
