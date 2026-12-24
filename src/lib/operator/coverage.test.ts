import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { loadCoverage, lookupFields, verdict, type Evidence } from "./coverage";

const queries = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: async (strings: TemplateStringsArray, ...values: Prisma.Sql[]) => {
      queries.push(Prisma.sql(strings, ...values).sql.replace(/\s+/gu, " "));
      return [];
    },
  },
}));

const now = new Date("2026-12-16T15:00Z");
const row = { last: now, access: "PUBLIC", outcome: "NO_MATCH" } as Evidence;
describe("operator verification", () => {
  it("keeps the latest pause in the gaps even if a prior calendar was readable", () => {
    const paused = { ...row, mode: "OUTDOOR" as const, reservationsPaused: true, success: new Date(+now - 60000) };
    for (const days of [7, 30, 90]) {
      expect(verdict(paused, now, days)).toBe("Online reservations paused");
      expect(verdict({ ...paused, reservationsPaused: false }, now, days)).toBe("Verified");
    }
    expect(verdict({ ...paused, readerReconfirmationPending: true }, now)).toBe("Awaiting reconfirmation");
    expect(verdict({ ...paused, access: "NOT_PUBLIC" }, now)).toBe("Restricted");
    expect(verdict({ ...paused, last: new Date(0) }, now)).toBe("Stale");
  });
  it("filters only successful counts after selecting observations, retaining null pause flags", async () => {
    queries.length = 0;
    await loadCoverage(now);
    const history = queries.find(sql => sql.includes("WITH venues"));
    const weekly = queries.find(sql => sql.includes("WITH latest"));
    for (const sql of [history, weekly]) {
      expect(sql).toContain("s.mode='OUTDOOR' AND p.outcome='NO_MATCH'");
      expect(sql).toContain('p."rawSummary"->>\'reservationsPaused\'=\'true\'');
    }
    expect(history).toContain("max(at) FILTER (WHERE outcome IN ('NO_MATCH','MATCH_FOUND') AND paused IS NOT TRUE) AS success");
    expect(history).toContain("array_agg(paused ORDER BY at DESC,id DESC)");
    expect(weekly).toContain('ORDER BY 1,p."courseId",s.mode,p."observedAt" DESC,p.id DESC)');
    expect(weekly).toContain("count(*)::int AS checked,count(*) FILTER(WHERE outcome IN ('MATCH_FOUND','NO_MATCH') AND paused IS NOT TRUE");
  });
  it("distinguishes empty calendars from unopened windows and failed reads", () => {
    expect(verdict(row, now)).toBe("Verified");
    expect(verdict({ ...row, readerReconfirmationPending: true }, now)).toBe("Awaiting reconfirmation");
    expect(verdict({ ...row, outcome: "BOOKING_NOT_OPEN" }, now)).toBe(
      "Waiting for release",
    );
    expect(
      verdict({ ...row, outcome: "FETCH_FAILED", success: now }, now),
    ).toBe("Review");
    expect(verdict({ ...row, last: null }, now)).toBe("Untested");
    expect(verdict({ ...row, last: new Date(0) }, now)).toBe("Stale");
    expect(verdict({ ...row, access: "NOT_PUBLIC" }, now)).toBe("Restricted");
  });
  it("displays only bounded fields from lookup reports", () => {
    expect(
      lookupFields(
        '[COURSE_LOOKUP_MISS] {"query":"Club","location":"CT","latitude":42}',
      ),
    ).toEqual(["Club", "CT", "Unspecified"]);
    expect(lookupFields("broken")[0]).toBe("Unparsed report");
  });
});
