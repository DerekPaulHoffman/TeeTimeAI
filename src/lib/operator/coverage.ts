import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { outdoorReaderReconfirmationCampaignStart } from "./reader-reconfirmation";
import { currentReaderRechecks } from "./outdoor-sheet-recheck";
import { currentOpeningSearches } from "@/lib/automation/outdoor-opening-check";
import { publicSheets } from "@/lib/local-reader/course-key";
import { loadOutdoorQueue, type QueueDisposition } from "./outdoor-queue";
import { loadScheduledSimulatorCoverage } from "./scheduled-simulator-coverage";
import type { ProgressReports } from "./progress-reports";
import { currentPair, currentSimulatorSources, monitoringHistory, type MonitoringPair } from "@/lib/automation/monitoring-pairs";

export type Evidence = {
  id: string;
  mode: "OUTDOOR" | "SIMULATOR";
  name: string;
  state: string | null;
  provider: string;
  access: string;
  last: Date | null;
  success: Date | null;
  customer: Date | null;
  testing: Date | null;
  outcome: string | null;
  reservationsPaused?: boolean;
  source: string | null;
  demand: number;
  active: number;
  retry: Date | null;
  support: string | null;
  incidentId?: string | null;
  revision?: number | null;
  repair?: string | null;
  repairedAt?: Date | null;
  readerReconfirmationPending?: boolean;
  verificationSearch?: string | null;
  monitoringPair?: MonitoringPair;
  incidentStart?: Date | null;
  failedAt?: Date | null;
};

// Keep a paused check in the history and denominator. Filtering it out before
// choosing the latest observation would revive a previous successful read.
const pausedObservation = Prisma.sql`CASE WHEN s.mode='OUTDOOR' AND p.outcome='NO_MATCH'
  THEN p."rawSummary"->>'reservationsPaused'='true' ELSE false END`;
const displayedOutcome = Prisma.sql`CASE WHEN p.outcome='NO_MATCH' AND (
  p.message LIKE 'Booking for % opens at %' OR p.message LIKE 'Booking for % is expected to open%' OR
  p.message LIKE 'Based on recent releases, online tee times%' OR
  (s.mode='SIMULATOR' AND p."rawSummary"->>'bookingNotOpen'='true'))
  THEN 'BOOKING_NOT_OPEN' ELSE p.outcome::text END`;

function restricted(row: Evidence) {
  return row.access === "NOT_PUBLIC" || row.access === "MEMBERS_ONLY";
}

export async function loadCoverage(now: Date, progress?: ProgressReports) {
  const since = new Date(now.getTime() - 60 * 86400000);
  const [dispatch, rows, speed, history, queue, scheduled] = await Promise.all([
    prisma.$queryRaw<{ completedAt: Date }[]>`
      SELECT "completedAt" FROM "AutomationRun"
      WHERE "promptVersion" = 'course-support-course-dispatch-v1'
        AND status='COMPLETED' AND outcome='claimed' AND audit->>'state'='CONSUMED'
        AND "completedAt" BETWEEN "startedAt" AND ${now}
        AND nullif(audit->'target'->>'courseId','') IS NOT NULL
        AND audit->'target'->>'mode' IS DISTINCT FROM 'SIMULATOR'
      ORDER BY "completedAt" DESC LIMIT 1`,
    prisma.$queryRaw<Evidence[]>`
      WITH venues AS (
        SELECT c.id, c.name, coalesce(c."stateCode",substring(c.address from ', ([A-Z]{2}) [0-9]{5}')) AS state, o.kind AS mode,
          coalesce(o."providerFamilyKey", c."providerFamilyKey") AS provider,
          o."publicAccessStatus"::text AS access, i.status::text AS support, i."retryAt" AS retry,
          null::text AS repair, null::timestamp AS "repairedAt", null::timestamp AS "incidentStart", o."lastFailureAt" AS "failedAt",
          null::text AS "incidentId", null::int AS revision
        FROM "CourseOffering" o JOIN "Course" c ON c.id=o."courseId"
        LEFT JOIN "SimulatorSupportIncident" i ON i."offeringId"=o.id
        WHERE o.active AND o.kind='SIMULATOR'
        UNION ALL
        SELECT c.id,c.name, coalesce(c."stateCode",substring(c.address from ', ([A-Z]{2}) [0-9]{5}')) AS state,'OUTDOOR',c."providerFamilyKey",
          -- An exact identity correction can supersede the stored outdoor
          -- offering. Keep its history and demand, independently of rentals.
          CASE WHEN m.state='FINAL_IDENTITY' THEN 'NOT_PUBLIC'
               ELSE coalesce(o."publicAccessStatus"::text,'LEGACY') END, i.status::text,i."nextAttemptAt",
          CASE WHEN i.status='RESOLVED' AND i.resolution='MONITORING_RESTORED' THEN 'Restored'
               WHEN i.status IN ('AUTO_INVESTIGATING','NEEDS_HUMAN') THEN
                 CASE WHEN b."verificationRuntimeHold" IS NOT NULL THEN 'On hold'
                      WHEN b.id IS NOT NULL AND b."leaseExpiresAt" <= ${now} THEN 'Expired'
                      WHEN b.id IS NOT NULL THEN 'In progress'
                      WHEN i.status='NEEDS_HUMAN' THEN 'Needs review'
                      WHEN i."nextAttemptAt" > ${now} THEN 'Scheduled'
                      ELSE 'Queued' END END,
          i."resolvedAt", i."firstSeenAt", m."lastFailureAt", i.id, i.revision
        FROM "Course" c LEFT JOIN "CourseOffering" o ON o."courseId"=c.id AND o.kind='OUTDOOR'
        LEFT JOIN "CourseMonitoringStatus" m ON m."courseId"=c.id
        LEFT JOIN "CourseSupportIncident" i ON i."courseId"=c.id
        LEFT JOIN "CourseSupportBatch" b ON b.id=i."activeBatchId" AND b."completedAt" IS NULL
        WHERE o.active OR NOT EXISTS (SELECT FROM "CourseOffering" x WHERE x."courseId"=c.id)
      ), demand AS (
        SELECT p."courseId", s.mode, count(*) FILTER (WHERE s."createdAt">=${since})::int AS demand,
          count(*) FILTER (WHERE s.status='ACTIVE')::int AS active
        FROM "CoursePreference" p JOIN "TeeSearch" s ON s.id=p."teeSearchId"
        WHERE s."trafficClass"='PUBLIC' GROUP BY 1,2
      ), last_per_search AS (
        -- Keep the first pass narrow. Joining and sorting every message and
        -- calendar payload spills the full probe history to disk.
        SELECT "courseId","teeSearchId",max("observedAt") AS at
        FROM "CourseProbe" WHERE "observedAt" <= ${now} GROUP BY 1,2
      ), times AS (
        SELECT p."courseId",s.mode,max(p.at) AS last,
          max(p.at) FILTER (WHERE s."trafficClass"='PUBLIC') AS customer,
          max(p.at) FILTER (WHERE s."trafficClass"='TEST') AS testing
        FROM last_per_search p JOIN "TeeSearch" s ON s.id=p."teeSearchId" GROUP BY 1,2
      ), observations AS (
        SELECT t.*, latest.*,
          CASE WHEN latest.outcome IN ('NO_MATCH','MATCH_FOUND') AND latest.paused IS NOT TRUE
            THEN t.last ELSE prior.success END AS success
        FROM times t
        CROSS JOIN LATERAL (
          SELECT s."trafficClass"::text AS source, ${pausedObservation} AS paused, ${displayedOutcome} AS outcome,
            CASE WHEN s.mode='OUTDOOR' AND s."trafficClass"='TEST' AND s."syntheticMultiCycle" THEN s.id END AS "verificationSearch"
          FROM "CourseProbe" p JOIN "TeeSearch" s ON s.id=p."teeSearchId"
          WHERE p."courseId"=t."courseId" AND s.mode=t.mode AND p."observedAt"=t.last
          ORDER BY p.id DESC LIMIT 1
        ) latest
        -- Keep the latest failure or pause visible. Only look back for the
        -- separate last success, including equal timestamps with other IDs.
        LEFT JOIN LATERAL (
          SELECT p."observedAt" AS success
          FROM "CourseProbe" p JOIN "TeeSearch" s ON s.id=p."teeSearchId"
          WHERE (latest.outcome NOT IN ('NO_MATCH','MATCH_FOUND') OR latest.paused IS TRUE)
            AND p."courseId"=t."courseId" AND p."observedAt"<=t.last AND s.mode=t.mode
            AND (${pausedObservation}) IS NOT TRUE AND (${displayedOutcome}) IN ('NO_MATCH','MATCH_FOUND')
          ORDER BY p."observedAt" DESC LIMIT 1
        ) prior ON true
      )
      SELECT v.*,e.last,e.success,e.customer,e.testing,e.outcome,e.source,e."verificationSearch",
        coalesce(e.paused,false) AS "reservationsPaused",
        coalesce(d.demand,0) AS demand,coalesce(d.active,0) AS active
      FROM venues v LEFT JOIN observations e ON e."courseId"=v.id AND e.mode=v.mode
      LEFT JOIN demand d ON d."courseId"=v.id AND d.mode=v.mode
      ORDER BY active DESC,demand DESC,v.name,v.id,v.mode`,
    prisma.$queryRaw<{ source: string; total: number; fast: number }[]>`
      SELECT source,count(*)::int AS total,count(*) FILTER (WHERE elapsed BETWEEN interval '0' AND interval '60 seconds')::int AS fast
      FROM (SELECT s."trafficClass"::text AS source, min(p."observedAt")-s."createdAt" AS elapsed
        FROM "TeeSearch" s LEFT JOIN "CourseProbe" p ON p."teeSearchId"=s.id
        WHERE s."trafficClass" IN ('PUBLIC','TEST') AND s."createdAt" BETWEEN ${since} AND ${new Date(now.getTime() - 60000)}
        GROUP BY s.id) t GROUP BY source`,
    monitoringHistory(prisma, now, currentSimulatorSources(prisma)),
    loadOutdoorQueue(now),
    loadScheduledSimulatorCoverage(now,progress).catch(() => null),
  ]);
  const confirmed = new Map<string,MonitoringPair>();
  const outdoor = rows.filter(row => row.mode === "OUTDOOR" && !restricted(row));
  // Check the same signed pair used by the scheduled repair. A replacement
  // search cannot supply a missing job for the observation shown here.
  const checks = outdoor.filter(row => row.provider === "GOLFNOW" && row.name === publicSheets.lakeside.name &&
    row.repair === "Restored" && row.source === "TEST" && row.verificationSearch &&
    (row.outcome === "MATCH_FOUND" || row.outcome === "NO_MATCH"));
  const [pending, openings] = await Promise.all([currentReaderRechecks(prisma, outdoor.filter(row =>
    row.repair === "Restored" && row.repairedAt && row.repairedAt <= now &&
    (row.provider === "PUBLIC_SHEET" || +row.repairedAt >= Date.parse(outdoorReaderReconfirmationCampaignStart))).map(row => row.id),
    outdoor.filter(row => row.provider === "PUBLIC_SHEET").map(row => row.id), now, confirmed),
    checks.length ? currentOpeningSearches(prisma, checks.map(row => ({
      id: row.id, family: row.provider, name: row.name, url: publicSheets.lakeside.url,
    })), now).catch(() => new Map<string,string>()) : new Map<string,string>(),
  ]);
  for (const row of checks) if (openings.get(row.id) !== row.verificationSearch) pending.add(row.id);
  for (const row of rows) {
    delete row.verificationSearch;
    applySourceSchedule(row, queue.dispositions.get(row.id), now);
    if (row.mode === "OUTDOOR" && restricted(row)) {
      if (row.repair === "Restored") row.repair = null;
      continue;
    }
    if (pending.has(row.id) && row.mode === "OUTDOOR") {
      row.readerReconfirmationPending = true;
      row.repair = "Awaiting reconfirmation";
      continue;
    }
    const pair = (row.mode==="OUTDOOR" ? history.outdoor : history.indoor).get(row.id);
    if (pair && row.last && +pair.last===+row.last && (!row.failedAt || pair.first>row.failedAt) &&
        (row.mode!=="OUTDOOR" || (!row.incidentStart ? row.repair!=="Restored" : pair.first>row.incidentStart)))
      row.monitoringPair=pair;
    applySimulatorConfirmation(row, scheduled?.pairs.get(row.id), now);
    if (row.repair === "Restored") {
      const reader = confirmed.get(row.id);
      applySignedConfirmation(row, reader, now);
      const evidence = row.monitoringPair;
      if (!evidence || !currentPair(evidence,now) || !row.incidentStart || evidence.first<=row.incidentStart ||
          row.failedAt && evidence.first<=row.failedAt) row.repair="Awaiting confirmation";
    }
  }
  return { rows, speed, trend: history.trend, scheduledStatus: scheduled?.status ?? "unavailable",
    lastOutdoorAssignment: dispatch.at(0)?.completedAt ?? null };
}

export function applySourceSchedule(row: Evidence, state: QueueDisposition | undefined, now: Date) {
  if (!state || row.mode !== "OUTDOOR" || !(
      row.support === "NEEDS_HUMAN" && row.repair === "Needs review" ||
      row.support === "AUTO_INVESTIGATING" && (row.repair === "Queued" || row.repair === "Scheduled")
    ) ||
      row.active > 0 || row.incidentId !== state.incidentId || row.revision !== state.revision) return;
  if (state.parked) row.repair = "Waiting for change";
  else if (state.nextReview && state.nextReview > now) {
    row.retry = state.nextReview;
    row.repair = "Watching source";
  }
}

// Scheduled evidence describes the public venue, never a golfer's own
// search. Any newer or overlapping search result takes precedence.
export function applySimulatorConfirmation(row: Evidence, pair: MonitoringPair | undefined, now: Date) {
  if (!pair || row.mode !== "SIMULATOR" || row.access !== "PUBLIC" || row.support !== "RESOLVED" ||
      row.active > 0 || !currentPair(pair, now) || (row.last && pair.first <= row.last) ||
      (row.failedAt && pair.first <= row.failedAt)) return;
  row.monitoringPair = pair;
  row.last = row.success = pair.last;
  row.source = "Scheduled";
  row.outcome = "CALENDAR_VERIFIED";
  row.reservationsPaused = false;
}

// Detached verification jobs are independent signed checks with no customer
// search. Attribute them explicitly and never overwrite a newer observation.
export function applySignedConfirmation(row: Evidence, reader: MonitoringPair | undefined, now: Date) {
  if (!reader || row.mode !== "OUTDOOR" || restricted(row) || row.readerReconfirmationPending || !currentPair(reader, now) ||
      !row.incidentStart || reader.first <= row.incidentStart || (row.last && reader.first <= row.last) ||
      (row.failedAt && reader.first <= row.failedAt)) return;
  row.monitoringPair = reader;
  row.last = row.success = reader.last;
  row.source = "Reader";
  row.outcome = "CALENDAR_VERIFIED";
  row.reservationsPaused = false;
}

export function verdict(r: Evidence, now: Date, days = 30) {
  if (restricted(r)) return "Restricted";
  if (r.readerReconfirmationPending) return "Awaiting reconfirmation";
  if (!r.last) return "Untested";
  if (r.last.getTime() < now.getTime() - days * 86400000) return "Stale";
  if (r.outcome === "BOOKING_NOT_OPEN") return "Waiting for release";
  if (r.reservationsPaused && r.outcome === "NO_MATCH") return "Online reservations paused";
  if (r.outcome === "NO_MATCH" || r.outcome === "MATCH_FOUND" || r.outcome === "CALENDAR_VERIFIED") {
    const pair = r.monitoringPair;
    return pair && +pair.last === +r.last && currentPair(pair, now, days) ? "Verified" : "Awaiting confirmation";
  }
  return "Review";
}

export function lookupFields(message: string | null) {
  try {
    const value = JSON.parse(
      message?.replace(/^\[COURSE_LOOKUP_MISS\]\s*/, "") ?? "",
    );
    const safe = (s: unknown) =>
      typeof s === "string" && !s.includes("@") ? s.slice(0, 80) : "";
    return [
      safe(value.query) || "Unknown course",
      safe(value.location),
      safe(value.mode) || "Unspecified",
    ];
  } catch {
    return ["Unparsed report", "", ""];
  }
}
