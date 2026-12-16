import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { getCourseHistory, summarizeCourseHistory, type HistoryRow } from "./history";

vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: vi.fn() } }));

const course = { id: "course", timeZone: "America/Los_Angeles", countryCode: "US" };
const now = new Date("2026-12-16T19:00:00Z");
const hour = 3_600_000;

// Monday UTC is still a Sunday round in California.
function rows(): HistoryRow[] {
  return [2, 9, 16].flatMap((day, i) => [1, 2].map(h => {
    const start = Date.UTC(2026, 10, day, h);
    return {
      startsAt: new Date(start), firstSeenAt: new Date(start - 24 * hour),
      lastConfirmedAt: new Date(start - 2 * hour), contributor: i + 1,
      foreup: true, availableSpots: 4, holes: 18, priceCents: 5000 + 1000 * i,
      followUpDate: new Date(start - 8 * hour).toISOString().slice(0, 10),
      followUpAt: new Date(start - 24 * hour + 12 * 60_000).toISOString(),
      seenAgain: h === 1
    };
  }));
}

function summarize(data: HistoryRow[]) {
  return summarizeCourseHistory(data, course, now);
}

describe("public course history", () => {
  it("uses local play dates and observation hours across DST, and the confirmation tied to the spot count", () => {
    const data = rows();
    const result = summarize([...data, ...data.map(row => ({ ...row, firstSeenAt: row.lastConfirmedAt }))]);
    expect(result).toMatchObject({
      status: "ready", ranges: [0, 0, 2, 4],
      firstSeen: { count: 6, dates: 3, from: "2026-10", to: "2026-11" },
      eighteen: { count: 6, typical: 6000 }, nine: null,
      foursomes: { count: 6, typical: 2 }, repeats: { count: 6, total: 3 }
    });
    expect(JSON.stringify(result)).not.toMatch(/contributor|startsAt|firstSeenAt|followUpAt/);
  });

  it("gives a busy play date one vote and separates round lengths", () => {
    const data = rows();
    const extra = Array.from({ length: 10 }, (_, i) => ({
      ...data[0], startsAt: new Date(+data[0].startsAt + (i + 1) * 60000)
    }));
    expect(summarize([...data, ...extra, ...data.map(row => ({ ...row, holes: 9, priceCents: 2800 }))]))
      .toMatchObject({ eighteen: { typical: 6000 }, nine: { typical: 2800 }, firstSeen: { count: 16 } });
  });

  it("excludes unknown prices, group-size echoes and ambiguous round lengths", () => {
    expect(summarize(rows().map(row => ({ ...row, foreup: false }))))
      .toMatchObject({ status: "ready", foursomes: null, eighteen: null });
    expect(summarize(rows().map(row => ({ ...row, holes: null, availableSpots: 2 }))))
      .toMatchObject({ foursomes: null, eighteen: null, nine: null });
    expect(summarizeCourseHistory(rows(), { ...course, countryCode: "CA" }, now))
      .toMatchObject({ eighteen: null });
  });

  it.each([{ followUpAt: null }, { followUpDate: "2026-11-17" }, { seenAgain: null }])(
    "leaves incomplete rechecks out of the denominator %j", changed => {
      const data = rows();
      Object.assign(data[0], changed);
      expect(summarize(data)).toMatchObject({ repeats: null });
    }
  );

  it("never interprets a later sighting after a gap as continuous visibility", () => {
    expect(summarize(rows().map(row => ({ ...row, followUpAt: row.lastConfirmedAt.toISOString() }))))
      .toMatchObject({ repeats: null });
  });

  it("suppresses tiny, concentrated, stale, future and truncated samples", () => {
    const data = rows();
    for (const sample of [[], data.slice(1), data.map(row => ({ ...row, contributor: 1 })),
      data.map(row => ({ ...row, firstSeenAt: data[0].firstSeenAt }))]) {
      expect(summarize(sample)).toEqual({ status: "sparse" });
    }
    for (const date of ["2027-03-01", "2026-10-30"]) {
      expect(summarizeCourseHistory(data, course, new Date(date))).toEqual({ status: "sparse" });
    }
    expect(summarize(Array(2001).fill(data[0]))).toEqual({ status: "unavailable" });
  });

  it("keeps the guide usable if the history query fails", async () => {
    vi.mocked(prisma.$queryRaw).mockRejectedValueOnce(new Error("private error detail"));
    expect(await getCourseHistory(course, now)).toEqual({ status: "unavailable" });
  });
});
