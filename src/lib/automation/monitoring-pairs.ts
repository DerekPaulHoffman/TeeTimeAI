import { Prisma } from "@prisma/client";
import { z } from "zod";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { confirmedOutdoorReadTime, independentOutdoorChecks, type OutdoorProofProbe } from "./outdoor-monitoring-proof";

// last binds the proof to the newest row. A delayed database write must
// never make the provider's actual read look fresher for an active alert.
export type MonitoringPair = { first: Date; last: Date; readAt?: Date };

export function latestPair(probe: MonitoringPair | undefined, signed: MonitoringPair | undefined,
  latest: { observedAt: Date; outcome: string } | undefined) {
  if (signed && (!latest || signed.first > latest.observedAt)) return signed;
  return probe && latest && +probe.last === +latest.observedAt &&
    ["MATCH_FOUND","NO_MATCH"].includes(latest.outcome) ? probe : undefined;
}
type Observation = OutdoorProofProbe & {
  mode: "OUTDOOR" | "SIMULATOR";
  offeringId: string | null;
  week: Date | null;
};
type Stored = Omit<Observation, "automationRun"> & { runStatus: string | null; runVersion: string | null };
type SimSource = { fingerprint: string; courseId: string; lastFailureAt: Date | null };
const simulatorRead = z.object({
  mode: z.literal("SIMULATOR"), sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  targetDate: z.iso.date(), providerObservedAt: z.iso.datetime(), matchingSessions: z.number().int().nonnegative(),
  bookingNotOpen: z.never().optional(), failureStage: z.never().optional(), reservationsPaused: z.never().optional(),
});

// Never filter failures before picking the last two. Two rows for a cached
// provider observation, different venues or one execution are not two reads.
export function monitoringPair(older: Observation, newer: Observation, now: Date, source?: SimSource): MonitoringPair | undefined {
  if (!older.teeSearchId || older.teeSearchId !== newer.teeSearchId || older.mode !== newer.mode ||
      older.courseId !== newer.courseId || older.offeringId !== newer.offeringId ||
      !older.runtimeVersion || !/^[a-f0-9]{40}$/.test(older.runtimeVersion) || older.runtimeVersion !== newer.runtimeVersion ||
      !older.automationRunId || !newer.automationRunId || older.automationRunId === newer.automationRunId ||
      !(older.observedAt < newer.observedAt && newer.observedAt <= now)) return;
  if (newer.mode === "OUTDOOR") {
    if (!independentOutdoorChecks(older,newer)) return;
    const a = older.rawSummary as { providerObservedAt: string; providerExecution: string; publicAvailability: { date: string } };
    const b = newer.rawSummary as typeof a;
    if (a.providerExecution !== b.providerExecution || a.publicAvailability.date !== b.publicAvailability.date) return;
    return { first: new Date(a.providerObservedAt), last: newer.observedAt, readAt: new Date(b.providerObservedAt) };
  }
  if (!newer.offeringId || !source || source.courseId !== newer.courseId ||
      source.lastFailureAt && source.lastFailureAt >= older.observedAt) return;
  for (const p of [older,newer]) {
    const read = simulatorRead.safeParse(p.rawSummary);
    if (p.automationRun?.status !== "COMPLETED" || p.automationRun.runtimeVersion !== p.runtimeVersion ||
        !["MATCH_FOUND","NO_MATCH"].includes(p.outcome) || !read.success ||
        read.data.sourceFingerprint !== source.fingerprint || Date.parse(read.data.providerObservedAt) !== +p.observedAt ||
        (p.outcome === "MATCH_FOUND") !== (read.data.matchingSessions > 0)) return;
  }
  if ((older.rawSummary as { targetDate: string }).targetDate !== (newer.rawSummary as { targetDate: string }).targetDate) return;
  return { first: older.observedAt, last: newer.observedAt };
}

export function currentPair(pair: MonitoringPair | undefined, now: Date, days = 30) {
  const readAt = pair?.readAt ?? pair?.last;
  return !!pair && !!readAt && pair.first < readAt && readAt <= pair.last &&
    pair.last <= now && +pair.first >= +now - days * 86400000;
}

// Two dates at one course may alternate A, B, A. Match only the newest
// search with its own previous check. The intervening check must also be a
// distinct, successful read on the same release and provider.
function acrossOtherSearch(first: Observation, middle: Observation, last: Observation, now: Date) {
  if (last.mode !== "OUTDOOR" || middle.mode !== last.mode || middle.courseId !== last.courseId ||
      middle.offeringId !== last.offeringId || !middle.teeSearchId || middle.teeSearchId === last.teeSearchId ||
      middle.runtimeVersion !== last.runtimeVersion || middle.automationRunId === first.automationRunId ||
      middle.automationRunId === last.automationRunId || !(first.observedAt < middle.observedAt && middle.observedAt < last.observedAt)) return;
  const pair = monitoringPair(first,last,now);
  const read = confirmedOutdoorReadTime(middle);
  if (pair?.readAt && read && +pair.first < read && read < +pair.readAt &&
      (middle.rawSummary as {providerExecution:string}).providerExecution ===
        (last.rawSummary as {providerExecution:string}).providerExecution) return pair;
}

// Fetch row three when the newest two outdoor searches differ. Always
// keep that row regardless of its search or outcome. Otherwise a failure
// could disappear and an older week could supply a false confirmation.
export async function monitoringHistory(db: Pick<Prisma.TransactionClient,"$queryRaw">, now: Date,
  simulatorSources?: ReadonlyMap<string, SimSource> | Promise<ReadonlyMap<string, SimSource>>) {
  const week = simulatorSources ? Prisma.sql`date_trunc('week',p."observedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/New_York')`
    : Prisma.sql`NULL::timestamp`;
  const since = new Date(+now - (simulatorSources ? 90 : 30) * 86400000);
  const [sources, rows] = await Promise.all([simulatorSources, db.$queryRaw<Stored[]>`
    WITH ranked AS (
      -- Rank one course at a time using the course/date index. This avoids a
      -- global sort of every probe while retaining the same weekly boundaries.
      SELECT by_course.* FROM "Course" c CROSS JOIN LATERAL (
        SELECT p.id,p."courseId",s.mode,${week} AS week,
          row_number() OVER recent AS n,
          (lag(p."teeSearchId",2) OVER recent IS DISTINCT FROM
           lag(p."teeSearchId") OVER recent) AS different_searches
        FROM "CourseProbe" p JOIN "TeeSearch" s ON s.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND p."observedAt" BETWEEN ${since} AND ${now}
          ${simulatorSources ? Prisma.empty : Prisma.sql`AND s.mode='OUTDOOR'`}
        WINDOW recent AS (PARTITION BY p."courseId",s.mode,${week} ORDER BY p."observedAt" DESC,p.id DESC)
      ) by_course
    )
    SELECT k.week,k.mode::text AS mode,p."courseId",p."teeSearchId",p."offeringId",p."runtimeVersion",p."observedAt",
      p.outcome::text AS outcome,p.message,
      -- Keep every start for validation, including missing or malformed times.
      -- The operator needs no slot prices, booking URLs or party-size details.
      CASE WHEN k.mode='OUTDOOR' AND jsonb_typeof(p."rawSummary"#>'{publicAvailability,times}')='array'
        THEN jsonb_set(p."rawSummary", '{publicAvailability,times}', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('startsAt',slot->'startsAt'))
          FROM jsonb_array_elements(p."rawSummary"#>'{publicAvailability,times}') AS slot
        ),'[]'::jsonb))
        ELSE p."rawSummary" END AS "rawSummary",
      p."automationRunId",r.status::text AS "runStatus",r."runtimeVersion" AS "runVersion"
    FROM ranked k
    JOIN LATERAL (SELECT * FROM "CourseProbe" WHERE id=k.id LIMIT 1) p ON true
    LEFT JOIN LATERAL (SELECT status,"runtimeVersion" FROM "AutomationRun" WHERE id=p."automationRunId" LIMIT 1) r ON true
    WHERE k.n<=2 OR (k.n=3 AND k.mode='OUTDOOR' AND k.different_searches)
    ORDER BY p."observedAt" DESC,p.id DESC`]);
  const outdoor = new Map<string,MonitoringPair>(), indoor = new Map<string,MonitoringPair>();
  const weeks = new Map<number,{week: Date; checked: number; passed: number}>();
  const latest = new Map<string,{newest:Observation; middle?:Observation} | null>();
  function collect(key:string,row:Observation) {
    const saved=latest.get(key);
    if (saved===undefined) {
      latest.set(key,{newest:row});
      return;
    }
    if (!saved) return;
    const {newest,middle}=saved;
    if (!middle && row.mode==="OUTDOOR" && row.teeSearchId!==newest.teeSearchId) {
      saved.middle=row;
      return;
    }
    latest.set(key,null);
    return middle ? acrossOtherSearch(row,middle,newest,now) :
      monitoringPair(row,newest,now,sources?.get(newest.offeringId ?? ""));
  }
  for (const {runStatus,runVersion,...data} of rows) {
    const row = {...data, automationRun: runStatus ? {status:runStatus,runtimeVersion:runVersion} : null};
    const key = row.mode + ":" + row.courseId;
    const pair = collect(key,row);
    if (pair) (row.mode === "OUTDOOR" ? outdoor : indoor).set(row.courseId,pair);
    if (!row.week || row.mode !== "OUTDOOR") continue;
    const bucket = weeks.get(+row.week) ?? {week:row.week,checked:0,passed:0};
    const weeklyKey = key + ":" + +row.week;
    if (!latest.has(weeklyKey)) bucket.checked++;
    if (collect(weeklyKey,row)) bucket.passed++;
    weeks.set(+row.week,bucket);
  }
  return { outdoor, indoor, trend: [...weeks.values()] };
}

export async function currentSimulatorSources(db: Pick<Prisma.TransactionClient,"courseOffering">) {
  const offerings = await db.courseOffering.findMany({
    where: {
      kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC",
      automationEligibility: "ALLOWED", monitoringMode: { not: "CONTACT_ONLY" },
      monitoringState: { in: ["HEALTHY", "VERIFYING"] },
    },
    select:{id:true,courseId:true,lastFailureAt:true,kind:true,active:true,publicAccessStatus:true,bookingUrl:true,
      evidenceUrl:true,verifiedAt:true,providerFamilyKey:true,providerMetadata:true,maxPartySize:true,
      supportedDurationsMinutes:true,bookingWindowDaysAhead:true,bookingReleaseTimeLocal:true,monitoringMode:true},
  });
  return new Map(offerings.map(o=>[o.id,{courseId:o.courseId,lastFailureAt:o.lastFailureAt,
    fingerprint:getSimulatorOfferingSourceFingerprint(o)}]));
}
