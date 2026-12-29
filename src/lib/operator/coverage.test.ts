import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { applySignedConfirmation, loadCoverage, lookupFields, verdict, type Evidence } from "./coverage";

const queries = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    courseOffering: {findMany: async()=>[]},
    $queryRaw: async (strings: TemplateStringsArray, ...values: Prisma.Sql[]) => {
      queries.push(Prisma.sql(strings, ...values).sql.replace(/\s+/gu, " "));
      return [];
    },
  },
}));

const now = new Date("2026-12-16T15:00Z");
const row = { last: now, access: "PUBLIC", outcome: "NO_MATCH", monitoringPair: {first:new Date(+now-60000),last:now} } as Evidence;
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
    const weekly = queries.find(sql => sql.includes("WITH ranked"));
    expect(history).toContain("s.mode='OUTDOOR' AND p.outcome='NO_MATCH'");
    expect(history).toContain('p."rawSummary"->>\'reservationsPaused\'=\'true\'');
    expect(history).toContain("max(at) FILTER (WHERE outcome IN ('NO_MATCH','MATCH_FOUND') AND paused IS NOT TRUE) AS success");
    expect(history).toContain("array_agg(paused ORDER BY at DESC,id DESC)");
    expect(weekly).toContain('PARTITION BY p."courseId",s.mode,date_trunc');
    expect(weekly).toContain('ORDER BY p."observedAt" DESC,p.id DESC');
    expect(weekly).toContain("WHERE k.n<=2");
    expect(weekly).not.toContain("WHERE p.outcome");
  });
  it("distinguishes empty calendars from unopened windows and failed reads", () => {
    expect(verdict(row, now)).toBe("Verified");
    expect(verdict({...row,monitoringPair:undefined},now)).toBe("Awaiting confirmation");
    expect(verdict({...row,monitoringPair:{first:now,last:now}},now)).toBe("Awaiting confirmation");
    expect(verdict({...row,last:new Date(+now-1000)},now)).toBe("Awaiting confirmation");
    const older={...row,monitoringPair:{first:new Date(+now-8*86400000),last:now}};
    expect(verdict(older,now,7)).toBe("Awaiting confirmation");
    expect(verdict(older,now,30)).toBe("Verified");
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
  it("recognizes two signed reads after a failure without inventing a customer check or erasing newer failures", () => {
    const past = new Date(+now - 240000);
    const failed = { ...row, mode: "OUTDOOR" as const, incidentStart: past, last: past,
      outcome: "FETCH_FAILED", failedAt: past, monitoringPair: undefined, customer: null };
    const recovered = { ...failed };
    applySignedConfirmation(recovered, row.monitoringPair, now);
    expect(verdict(recovered, now)).toBe("Verified");
    expect(recovered).toMatchObject({ source: "Reader", outcome: "CALENDAR_VERIFIED", customer: null, last: now });
    for (const overrides of [{last: now}, {failedAt: now}, {incidentStart: now}, {readerReconfirmationPending: true},
      {mode: "SIMULATOR" as const}]) {
      const current = { ...failed, ...overrides };
      applySignedConfirmation(current, row.monitoringPair, now);
      expect(current.outcome).toBe("FETCH_FAILED");
      expect(verdict(current, now)).not.toBe("Verified");
    }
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
