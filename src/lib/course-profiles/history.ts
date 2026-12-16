import { prisma } from "@/lib/prisma";
import { getCourseLocalDate } from "@/lib/courses/inventory-horizon";
import { observations, type Opening } from "./sampling";

const day = 86_400_000;
const rowLimit = 2000;
type Course = { id: string; timeZone: string; countryCode: string | null };

export type HistoryRow = {
  startsAt: Date;
  firstSeenAt: Date;
  lastConfirmedAt: Date;
  contributor: number;
  foreup: boolean;
  availableSpots: number;
  priceCents: number | null;
  holes: number | null;
  followUpDate: string | null;
  followUpAt: string | null;
  seenAgain: boolean | null;
};

// Project only the next comparable snapshot, never a search, recipient, URL or
// raw provider response. The time range uses the search + observedAt index.
export async function getCourseHistory(course: Course, now = new Date()) {
  // Never blend demand-selected matches with scheduled snapshots. Prefer
  // the independent series as soon as it meets the coverage thresholds.
  if (process.env.COURSE_HISTORY_ENABLED === "true") {
    try {
      const days = await prisma.courseAvailabilityDay.findMany({
        where: {
          courseId: course.id, successfulReads: { gt: 0 },
          playDate: { gte: new Date(+now - 181 * day), lt: new Date(getCourseLocalDate(now, course.timeZone)) }
        },
        select: { observations: true, successfulReads: true, playDate: true }
      });
      const scheduled = summarizeScheduledHistory(days, course, now);
      if (scheduled.status === "ready") return scheduled;
    } catch {
      console.warn("[course-history:scheduled-summary-unavailable]");
    }
  }
  try {
    const rows = await prisma.$queryRaw<HistoryRow[]>`
      WITH matches AS MATERIALIZED (
        SELECT m."startsAt", m."firstSeenAt", m."lastConfirmedAt", m."teeSearchId",
               m."availableSpots", m."priceCents", m.holes,
               m."sourceId" ~ '^foreup-[0-9]+-' AS foreup,
               (dense_rank() OVER (ORDER BY s."userId"))::int AS contributor
        FROM "TeeTimeMatch" m
        JOIN "TeeSearch" s ON s.id = m."teeSearchId"
        JOIN "User" u ON u.id = s."userId"
        WHERE m."courseId" = ${course.id} AND m."offeringId" IS NULL
          AND s.mode = 'OUTDOOR' AND s."trafficClass" = 'PUBLIC'
          AND NOT s."syntheticMultiCycle" AND s."syntheticTestWindow" IS NULL
          AND concat_ws(' ', u.email, s."alertEmail") !~* '[+]tts-stress-|(@example[.](com|net|org)|@test|@invalid|[.](test|invalid|local))( |$)'
          AND m."firstSeenAt" >= ${new Date(+now - 180 * day)}
          AND m."firstSeenAt" < m."startsAt" AND m."startsAt" <= ${now}
          AND m."availableSpots" > 0
        LIMIT ${rowLimit + 1}
      )
      SELECT m."startsAt", m."firstSeenAt", m."lastConfirmedAt", m.contributor,
             m.foreup, m."availableSpots", m."priceCents", m.holes,
             f.sheet->>'date' AS "followUpDate", f.sheet->>'confirmedAt' AS "followUpAt",
             EXISTS (
               SELECT FROM jsonb_array_elements(f.sheet->'times') t
               WHERE t->>'startsAt' = to_char(m."startsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                 AND t->'availableSpots' IN ('1','2','3','4')
             ) AS "seenAgain"
      FROM matches m
      LEFT JOIN LATERAL (
        SELECT p."rawSummary"->'publicAvailability' AS sheet
        FROM "CourseProbe" p
        WHERE p."teeSearchId" = m."teeSearchId" AND p."courseId" = ${course.id}
          AND p."offeringId" IS NULL AND p.outcome IN ('MATCH_FOUND','NO_MATCH')
          AND p."observedAt" BETWEEN m."firstSeenAt" + interval '10 minutes'
                                 AND m."firstSeenAt" + interval '16 minutes'
          AND jsonb_typeof(p."rawSummary"#>'{publicAvailability,times}') = 'array'
          AND NOT (p."rawSummary" ?| array['reservationsPaused','unsafeBookingUrlCount'])
        ORDER BY p."observedAt", p.id LIMIT 1
      ) f ON true
      ORDER BY m."firstSeenAt", m."lastConfirmedAt", m."teeSearchId"
    `;
    return summarizeCourseHistory(rows, course, now);
  } catch {
    // Supplementary history must never take down a published guide.
    return { status: "unavailable" as const };
  }
}

type Sample = { date: string; observed: number; contributor: number; value: number };

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarizeCourseHistory(rows: HistoryRow[], course: Course, now: Date) {
  if (rows.length > rowLimit || !course.timeZone) return { status: "unavailable" as const };
  return summarize(rows, course, now, null);
}

export function summarizeScheduledHistory(
  days: { playDate: Date; successfulReads: number; observations: unknown }[], course: Course, now: Date
) {
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: course.timeZone });
  const openings = days.flatMap(d => {
    const playDate = d.playDate.toISOString().slice(0, 10);
    return observations.parse(d.observations).filter(o => local.format(o.start) === playDate);
  });
  return summarize([], course, now, {
    openings, checks: days.reduce((n, d) => n + d.successfulReads, 0), playDates: days.length
  });
}

function summarize(rows: HistoryRow[], course: Course, now: Date,
  scheduled: { openings: Opening[]; checks: number; playDates: number } | null) {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: course.timeZone });
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: course.timeZone, hour: "2-digit", hourCycle: "h23"
  });
  const today = date.format(now);
  const sightings = new Map<number, Sample>();
  const prices = { 9: new Map<number, Sample>(), 18: new Map<number, Sample>() };
  const listed = { 9: new Map<number, Sample>(), 18: new Map<number, Sample>() };
  const foursomes = new Map<number, Sample>();
  const repeats = new Map<number, Sample>();

  for (const item of scheduled?.openings ?? []) {
    const { start, first, four, recheck } = item;
    const playDate = date.format(start);
    if (playDate >= today || first >= start || first < +now - 180 * day) continue;
    const sample = { date: playDate, contributor: 0, observed: first };
    sightings.set(start, { ...sample, value: Number(hour.format(first)) });
    if (four && four >= first && four < start) {
      foursomes.set(start, { ...sample, observed: four, value: (start - four) / 3_600_000 });
    }
    if (recheck && recheck.at < start && recheck.at - first >= 600_000 && recheck.at - first <= 900_000) {
      repeats.set(start, { ...sample, value: Number(recheck.visible) });
    }
    if (course.countryCode !== "US" || ![0, 6].includes(new Date(playDate).getUTCDay())) continue;
    for (const holes of [9, 18] as const) {
      const fee = holes === 9 ? item.nine : item.eighteen;
      if (fee && fee.at >= first && fee.at < start) {
        const series = fee.basis === "listed" ? listed : prices;
        series[holes].set(start, { ...sample, observed: fee.at, value: fee.cents });
      }
    }
  }

  // A time can match many searches, rates and availability cycles. Pick one
  // observation per start per measure, never sum spots or count a reopening twice.
  for (const row of rows) {
    const start = +row.startsAt;
    const first = +row.firstSeenAt;
    const last = +row.lastConfirmedAt;
    const playDate = date.format(start);
    if (playDate >= today || first >= start || first < +now - 180 * day) continue;
    const sample = { date: playDate, contributor: row.contributor, observed: first };
    if (!sightings.has(start)) {
      sightings.set(start, { ...sample, value: Number(hour.format(first)) });
      const followUp = Date.parse(row.followUpAt ?? "");
      const minutes = (followUp - first) / 60_000;
      if (row.followUpDate === playDate && minutes >= 10 && minutes <= 15 &&
          followUp < start && row.seenAgain !== null) {
        repeats.set(start, { ...sample, value: Number(row.seenAgain) });
      }
    }

    // ForeUP maps available_spots and green_fee directly. Other sources may
    // echo the requested party size or quote a total with an unknown basis.
    if (!row.foreup || last >= start || last < first - 120_000) continue;
    if (row.availableSpots === 4 && last > (foursomes.get(start)?.observed ?? 0)) {
      foursomes.set(start, { ...sample, observed: last, value: (start - last) / 3_600_000 });
    }
    const weekend = [0, 6].includes(new Date(playDate).getUTCDay());
    if (weekend && course.countryCode === "US" && (row.holes === 9 || row.holes === 18) &&
        row.priceCents && row.priceCents > 0 && last > (prices[row.holes].get(start)?.observed ?? 0)) {
      prices[row.holes].set(start, { ...sample, observed: last, value: row.priceCents });
    }
  }

  function measure(samples: Map<number, Sample>) {
    const points = [...samples.values()];
    const dates = new Map<string, number[]>();
    for (const point of points) {
      if (!dates.has(point.date)) dates.set(point.date, []);
      dates.get(point.date)!.push(point.value);
    }
    if (points.length < 6 || dates.size < 3 ||
        new Set(points.map(p => date.format(p.observed))).size < 3 ||
        (!scheduled && new Set(points.map(p => p.contributor)).size < 2)) return null;
    const times = points.map(p => p.observed);
    const latest = times.reduce((a, b) => Math.max(a, b));
    if (+now - latest > 90 * day) return null;
    return {
      count: points.length, dates: dates.size,
      from: date.format(times.reduce((a, b) => Math.min(a, b))).slice(0, 7), to: date.format(latest).slice(0, 7),
      // Give each play date equal weight even if one sheet had dozens of times.
      typical: median([...dates.values()].map(median)),
      total: points.reduce((sum, point) => sum + point.value, 0)
    };
  }

  const firstSeen = measure(sightings);
  if (!firstSeen) return { status: "sparse" as const };
  function weekendRate(holes: 9 | 18) {
    const greenFee = measure(prices[holes]);
    const listedRate = measure(listed[holes]);
    if (listedRate && (!greenFee || listedRate.to > greenFee.to)) return { ...listedRate, bundled: true };
    return greenFee && { ...greenFee, bundled: false };
  }
  const hours = [...sightings.values()].map(p => p.value);
  const ranges = [0, 6, 12, 18].map(begin =>
    hours.filter(h => h >= begin && h < begin + 6).length);
  return {
    status: "ready" as const, firstSeen, ranges,
    scheduled: scheduled ? { checks: scheduled.checks, playDates: scheduled.playDates } : null,
    nine: weekendRate(9), eighteen: weekendRate(18),
    foursomes: measure(foursomes), repeats: measure(repeats)
  };
}

export type CourseHistory = Awaited<ReturnType<typeof getCourseHistory>>;
