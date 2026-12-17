import { prisma } from "@/lib/prisma";

const day = 86_400_000;
const labels = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// The sampler writes one entry per start per course-local play date. Keep
// the per-course data in Postgres and cache only the eight aggregate rows.
export async function readPublicStats(now = new Date()) {
  const since = new Date(+now - 7 * day);
  const rows = await prisma.$queryRaw<Array<{
    weekday: number | null; courses: number; openings: number; foursomes: number;
  }>>`
    WITH slots AS (
      SELECT d."courseId", d."playDate", o.start,
             bool_or(o.four >= o.first AND o.four < o.start AND o.four <= ${+now}) AS fits_four
      FROM "CourseAvailabilityDay" d
      JOIN "Course" c ON c.id = d."courseId"
      CROSS JOIN LATERAL jsonb_to_recordset(d.observations) AS o(start bigint, first bigint, four bigint)
      WHERE c."isPublic" IS TRUE AND c."bookingAccessMode" = 'PUBLIC_SIGNED_OUT'
        AND c."bookingMethod" = 'PUBLIC_ONLINE' AND d."successfulReads" > 0
        AND d."playDate" BETWEEN ${new Date(+since - day)}::date AND ${new Date(+now + 15 * day)}::date
        AND o.first >= ${+since} AND o.first < ${+now} AND o.start > o.first
      GROUP BY d."courseId", d."playDate", o.start
    )
    SELECT extract(isodow FROM "playDate")::int AS weekday,
           count(DISTINCT "courseId")::int AS courses, count(*)::int AS openings,
           (count(*) FILTER (WHERE fits_four))::int AS foursomes
    FROM slots
    GROUP BY GROUPING SETS ((extract(isodow FROM "playDate")), ())
  `;
  const totals = rows.find(row => row.weekday === null);
  if (!totals?.openings) return null;
  const days = labels.map((label, index) => {
    const row = rows.find(item => item.weekday === index + 1);
    return { label, openings: row?.openings ?? 0, foursomes: row?.foursomes ?? 0 };
  });
  return {
    asOf: now.toISOString(), since: since.toISOString(), days,
    openings: totals.openings, courses: totals.courses, foursomes: totals.foursomes,
    weekend: days[5].openings + days[6].openings
  };
}
