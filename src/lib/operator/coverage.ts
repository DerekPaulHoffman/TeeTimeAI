import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { outdoorReaderReconfirmationCampaignStart } from "./reader-reconfirmation";
import { currentReaderRechecks } from "./outdoor-sheet-recheck";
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
  repair?: string | null;
  repairedAt?: Date | null;
  readerReconfirmationPending?: boolean;
  monitoringPair?: MonitoringPair;
  incidentStart?: Date | null;
  failedAt?: Date | null;
};

// Keep a paused check in the history and denominator. Filtering it out before
// choosing the latest observation would revive a previous successful read.
const pausedObservation = Prisma.sql`CASE WHEN s.mode='OUTDOOR' AND p.outcome='NO_MATCH'
  THEN p."rawSummary"->>'reservationsPaused'='true' ELSE false END`;

export async function loadCoverage(now: Date) {
  const since = new Date(now.getTime() - 60 * 86400000);
  const [dispatch, rows, speed, history] = await Promise.all([
    prisma.$queryRaw<{ startedAt: Date }[]>`
      SELECT "startedAt" FROM "AutomationRun"
      WHERE "promptVersion" = 'course-support-course-dispatch-v1'
        AND audit->'target'->>'courseId' IS NOT NULL
        AND audit->'target'->>'mode' IS DISTINCT FROM 'SIMULATOR'
      ORDER BY "startedAt" DESC LIMIT 1`,
    prisma.$queryRaw<Evidence[]>`
      WITH venues AS (
        SELECT c.id, c.name, coalesce(c."stateCode",substring(c.address from ', ([A-Z]{2}) [0-9]{5}')) AS state, o.kind AS mode,
          coalesce(o."providerFamilyKey", c."providerFamilyKey") AS provider,
          o."publicAccessStatus"::text AS access, i.status::text AS support, i."retryAt" AS retry,
          null::text AS repair, null::timestamp AS "repairedAt", null::timestamp AS "incidentStart", o."lastFailureAt" AS "failedAt"
        FROM "CourseOffering" o JOIN "Course" c ON c.id=o."courseId"
        LEFT JOIN "SimulatorSupportIncident" i ON i."offeringId"=o.id
        WHERE o.active AND o.kind='SIMULATOR'
        UNION ALL
        SELECT c.id,c.name, coalesce(c."stateCode",substring(c.address from ', ([A-Z]{2}) [0-9]{5}')) AS state,'OUTDOOR',c."providerFamilyKey",
          coalesce(o."publicAccessStatus"::text,'LEGACY'), i.status::text,i."nextAttemptAt",
          CASE WHEN i.status='RESOLVED' AND i.resolution='MONITORING_RESTORED' THEN 'Restored'
               WHEN i.status='NEEDS_HUMAN' AND i."nextAttemptAt" IS NULL THEN 'Needs review'
               WHEN i.status IN ('AUTO_INVESTIGATING','NEEDS_HUMAN') THEN
                 CASE WHEN b."verificationRuntimeHold" IS NOT NULL THEN 'On hold'
                      WHEN b.id IS NOT NULL AND b."leaseExpiresAt" <= ${now} THEN 'Expired'
                      WHEN b.id IS NOT NULL THEN 'In progress'
                      WHEN i."nextAttemptAt" > ${now} THEN 'Scheduled'
                      ELSE 'Queued' END END,
          i."resolvedAt", i."firstSeenAt", m."lastFailureAt"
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
      ), evidence AS (
        SELECT p."courseId",s.mode,p."observedAt" AS at, p.id, s."trafficClass"::text AS source,
          ${pausedObservation} AS paused,
          CASE WHEN p.outcome='NO_MATCH' AND (p.message LIKE 'Booking for % opens at %' OR p.message LIKE 'Booking for % is expected to open%' OR p.message LIKE 'Based on recent releases, online tee times%' OR (s.mode='SIMULATOR' AND p."rawSummary"->>'bookingNotOpen'='true'))
            THEN 'BOOKING_NOT_OPEN' ELSE p.outcome::text END AS outcome
        FROM "CourseProbe" p JOIN "TeeSearch" s ON s.id=p."teeSearchId"
        WHERE p."observedAt" <= ${now}
      ), observations AS (
        SELECT "courseId", mode, max(at) AS last,
          max(at) FILTER (WHERE outcome IN ('NO_MATCH','MATCH_FOUND') AND paused IS NOT TRUE) AS success,
          max(at) FILTER (WHERE source='PUBLIC') AS customer,
          max(at) FILTER (WHERE source='TEST') AS testing,
          (array_agg(outcome ORDER BY at DESC,id DESC))[1] AS outcome,
          (array_agg(paused ORDER BY at DESC,id DESC))[1] AS paused,
          (array_agg(source ORDER BY at DESC,id DESC))[1] AS source
        FROM evidence GROUP BY 1,2
      )
      SELECT v.*,e.last,e.success,e.customer,e.testing,e.outcome,e.source,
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
  ]);
  const confirmed = new Map<string,MonitoringPair>();
  const pending = await currentReaderRechecks(prisma, rows.filter(row => row.mode === "OUTDOOR" &&
    row.repair === "Restored" && row.repairedAt && row.repairedAt <= now &&
    (row.provider === "PUBLIC_SHEET" || +row.repairedAt >= Date.parse(outdoorReaderReconfirmationCampaignStart))).map(row => row.id),
    rows.filter(row => row.mode === "OUTDOOR" && row.provider === "PUBLIC_SHEET").map(row => row.id), now, confirmed);
  for (const row of rows) {
    if (pending.has(row.id) && row.mode === "OUTDOOR") {
      row.readerReconfirmationPending = true;
      row.repair = "Awaiting reconfirmation";
      continue;
    }
    const pair = (row.mode==="OUTDOOR" ? history.outdoor : history.indoor).get(row.id);
    if (pair && row.last && +pair.last===+row.last && (!row.failedAt || pair.first>row.failedAt))
      row.monitoringPair=pair;
    if (row.repair === "Restored") {
      const reader = confirmed.get(row.id);
      applySignedConfirmation(row, reader, now);
      const evidence = row.monitoringPair;
      if (!evidence || !currentPair(evidence,now) || !row.incidentStart || evidence.first<=row.incidentStart ||
          row.failedAt && evidence.first<=row.failedAt) row.repair="Awaiting confirmation";
    }
  }
  return { rows, speed, trend: history.trend, lastOutdoorAssignment: dispatch[0]?.startedAt ?? null };
}

// Detached verification jobs are independent signed checks with no customer
// search. Attribute them explicitly and never overwrite a newer observation.
export function applySignedConfirmation(row: Evidence, reader: MonitoringPair | undefined, now: Date) {
  if (!reader || row.mode !== "OUTDOOR" || row.readerReconfirmationPending || !currentPair(reader, now) ||
      !row.incidentStart || reader.first <= row.incidentStart || (row.last && reader.first <= row.last) ||
      (row.failedAt && reader.first <= row.failedAt)) return;
  row.monitoringPair = reader;
  row.last = row.success = reader.last;
  row.source = "Reader";
  row.outcome = "CALENDAR_VERIFIED";
  row.reservationsPaused = false;
}

export function verdict(r: Evidence, now: Date, days = 30) {
  if (r.access === "NOT_PUBLIC" || r.access === "MEMBERS_ONLY") return "Restricted";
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
