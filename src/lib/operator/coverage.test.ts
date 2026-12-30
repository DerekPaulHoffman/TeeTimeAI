import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { applySignedConfirmation, applySimulatorConfirmation, applySourceSchedule, loadCoverage, lookupFields, verdict, type Evidence } from "./coverage";

const queries = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    courseOffering: {findMany: async()=>[]},
    courseSupportIncident: {findMany: async()=>[]},
    automationRun: {findMany: async()=>[], findFirst: async()=>null},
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
    expect(history).toContain("latest.outcome IN ('NO_MATCH','MATCH_FOUND') AND latest.paused IS NOT TRUE");
    expect(history).toContain('s.mode=t.mode AND p."observedAt"=t.last ORDER BY p.id DESC LIMIT 1');
    expect(history).toContain('p."observedAt"<=t.last AND s.mode=t.mode');
    expect(history).toContain("IS NOT TRUE AND (CASE WHEN p.outcome");
    expect(history).not.toContain("array_agg(");
    expect(weekly).toContain('WHERE p."courseId"=c.id');
    expect(weekly).toContain('PARTITION BY p."courseId",s.mode,date_trunc');
    expect(weekly).toContain('ORDER BY p."observedAt" DESC,p.id DESC');
    expect(weekly).toContain("WHERE k.n<=2");
    expect(weekly).not.toContain("WHERE p.outcome");
  });
  it("keeps source rechecks distinct from assignments and uses only the current unowned revision", () => {
    const course = { ...row, mode: "OUTDOOR" as const, support:"NEEDS_HUMAN", repair:"Needs review",
      incidentId:"incident", revision:4, active:0, retry:null };
    const state = {incidentId:"incident",revision:4,parked:false,nextReview:new Date(+now+120000)};
    const watched={...course};
    applySourceSchedule(watched,state,now);
    expect(watched).toMatchObject({repair:"Watching source",retry:state.nextReview});
    const seasonal={...course,support:"AUTO_INVESTIGATING",repair:"Queued"};
    applySourceSchedule(seasonal,state,now);
    expect(seasonal).toMatchObject({repair:"Watching source",retry:state.nextReview});
    const parked={...course};
    applySourceSchedule(parked,{...state,parked:true,nextReview:undefined},now);
    expect(parked.repair).toBe("Waiting for change");
    for(const change of [{active:1},{incidentId:"changed"},{revision:5},{mode:"SIMULATOR" as const},
      {support:"RESOLVED"},{repair:"In progress"},{repair:"Expired"}]) {
      const value={...course,...change};
      applySourceSchedule(value,state,now);
      expect(value).toEqual({...course,...change});
    }
    applySourceSchedule(course,{...state,nextReview:now},now);
    expect(course.repair).toBe("Needs review");
  });
  it("shows a validated simulator calendar without manufacturing an alert, overwriting a failure or claiming a repair", () => {
    const old = new Date(+now-90*86400000);
    const sim = { ...row, mode:"SIMULATOR" as const, support:"RESOLVED", monitoringPair:undefined,
      active:0, customer:null, testing:old, last:old, success:null, outcome:"FETCH_FAILED" };
    const pair = {first:new Date(+now-60000),last:now};
    for (const last of [old,null]) {
      const value={...sim,last};
      applySimulatorConfirmation(value,pair,now);
      expect(value).toMatchObject({monitoringPair:pair,source:"Scheduled",success:now,last:now,customer:null,testing:old});
      expect(verdict(value,now)).toBe("Verified");
      expect(value.repair).toBeUndefined();
    }
    for(const change of [{active:1},{support:"NEEDS_HUMAN"},{mode:"OUTDOOR" as const},{access:"MEMBERS_ONLY"},
      {last:pair.first},{last:now},{failedAt:pair.first}]) {
      const value={...sim,...change};
      applySimulatorConfirmation(value,pair,now);
      expect(value).toEqual({...sim,...change});
    }
    applySimulatorConfirmation(sim,{first:now,last:now},now);
    expect(verdict(sim,now)).toBe("Stale");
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
