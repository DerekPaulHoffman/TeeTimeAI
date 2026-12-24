import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "@/lib/prisma";
import { collectOfficialSiteEvidence } from "@/lib/automation/search-monitoring-discovery";
import { followOutdoorSourceHints, outdoorSourceReportDue, outdoorSourceFacts, outdoorSemanticObservation, type OutdoorSourceFacts } from "@/lib/automation/outdoor-source-report";
import { isForeupMetadata } from "@/lib/adapters/foreup";
import { ReservationsPausedError } from "@/lib/adapters/fetch-with-timeout";
import { readForeupStandardPublicSchedule } from "@/lib/automation/foreup-public-configuration";
import { outdoorEvidenceObservation } from "@/lib/automation/outdoor-review-leads";
import { countyCoursePage } from "@/lib/automation/outdoor-followup";

type Row = {
  id: string;
  name: string;
  state: string;
  website: string | null;
  address: string | null;
  metadata: unknown;
  timeZone: string;
  cycle: number;
  failure: string;
};
type Result = Omit<Row, "website" | "address" | "metadata" | "timeZone"> & {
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
};
const dir = join(
  process.env.USERPROFILE!,
  ".codex",
  "automations",
  "tee-time-spot-course-support-responder",
);
const output = join(dir, "outdoor-sources.json");

async function main() {
  const ids: string[] = JSON.parse(
    readFileSync(join(dir, "outdoor-ids.json"), "utf8"),
  );
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 100 ||
    ids.some((id) => typeof id !== "string" || !/^c[a-z0-9]{20,32}$/.test(id))
  )
    throw Error("Invalid outdoor roster");
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT c.id,c.name,coalesce(c."stateCode",substring(c.address from ', ([A-Z]{2}) [0-9]{5}')) state,
      c.website,c.address,c."timeZone",CASE WHEN c."providerFamilyKey"='FOREUP' AND c."detectedPlatform"='FOREUP'
        AND c."automationEligibility"='ALLOWED' AND c."automationReason"='NONE'
        AND c."bookingMethod"='PUBLIC_ONLINE' THEN c."bookingMetadata" END metadata,
      i.cycle,i."failureClass"::text failure
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    WHERE c.id=ANY(${ids}::text[]) AND c."isPublic" AND i.resolution IS NULL AND i."decisionAt" IS NULL
      AND i.status IN ('AUTO_INVESTIGATING','NEEDS_HUMAN') AND i."activeRealSearchCount"=0
      AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
      AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId" WHERE p."courseId"=c.id AND t.status='ACTIVE')
    ORDER BY (coalesce(c."stateCode",substring(c.address from ', ([A-Z]{2}) [0-9]{5}'))='CT') DESC NULLS LAST,
      (i."failureClass"='MISSING_SOURCE') DESC,c.id`;
  const cache = new Map<string, Result>();
  const observations = new Map<string, Result>();
  try {
    const prior: Result[] = JSON.parse(readFileSync(output, "utf8"));
    for (const r of prior) {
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
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const pending = rows
    .filter(
      (c) =>
        outdoorSourceReportDue(cache.get(c.id)),
    )
    .slice(0, process.argv.includes("--initial") ? 100 : 5);
  const pages = new Map(),
    wp = new Map();
  const stats: Record<string, number> = {};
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
      const { website, address, metadata, timeZone, ...course } = pending.shift()!;
      const official=countyCoursePage({website,address,name:course.name})??website;
      let hints: { reason: string; urls: string[] } = {
        reason: "NO_SITE",
        urls: [],
      };
      const facts:OutdoorSourceFacts[]=[];
      if (official)
        try {
          const evidence = await collectOfficialSiteEvidence(
            official,
            undefined,
            course.name,
            pages,
            wp,
            official,
          );
          hints = await followOutdoorSourceHints(official, course.name, evidence,undefined,
            page=>facts.push(outdoorSourceFacts(page,course.name)));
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
      stats[hints.reason] = (stats[hints.reason] ?? 0) + 1;
      const checked = new Date().toISOString();
      const previous=observations.get(course.id),observation=outdoorEvidenceObservation(hints,previous,checked);
      cache.set(course.id, {
        ...course,
        version: 4,
        navigationVersion: 2,
        sourceWebsite: website,
        ...hints,
        ...observation,
        ...outdoorSemanticObservation(facts,previous,checked,observation.changedAt),
        semanticVersion:1,sourceFacts:facts,
        checked,
      });
      save();
    }
  }
  save();
  await Promise.all([worker(), worker(), worker()]);
  console.log(
    JSON.stringify({ open: rows.length, reviewed: cache.size, results: stats }),
  );
}
main()
  .catch(() => {
    console.error("Outdoor source report failed");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
