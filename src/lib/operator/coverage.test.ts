import { Prisma } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as pairs from "@/lib/automation/monitoring-pairs";
import * as rechecks from "./outdoor-sheet-recheck";
import * as openings from "@/lib/automation/outdoor-opening-check";
import { publicSheets } from "@/lib/local-reader/course-key";
import { applySignedConfirmation, applySimulatorConfirmation, applySourceSchedule, loadCoverage, lookupFields, verdict, type Evidence } from "./coverage";

const queries = vi.hoisted(() => [] as string[]);
const venueRows = vi.hoisted(() => vi.fn().mockReturnValue([]));
const claims = vi.hoisted(() => vi.fn().mockReturnValue([]));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    courseOffering: {findMany: async()=>[]},
    courseSupportIncident: {findMany: async()=>[]},
    automationRun: {findMany: async()=>[], findFirst: async()=>null},
    $queryRaw: async (strings: TemplateStringsArray, ...values: Prisma.Sql[]) => {
      const sql = Prisma.sql(strings, ...values).sql.replace(/\s+/gu, " ");
      queries.push(sql);
      if (sql.includes("course-support-course-dispatch-v1")) return claims();
      return sql.includes("WITH venues") ? venueRows() : [];
    },
  },
}));

const now = new Date("2026-12-16T15:00Z");
const row = { last: now, access: "PUBLIC", outcome: "NO_MATCH", monitoringPair: {first:new Date(+now-60000),last:now} } as Evidence;
describe("operator verification", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("reports a failed scheduled lookup without crediting a simulator or losing the other rows", async () => {
    venueRows.mockReturnValueOnce([{id:"indoor", mode:"SIMULATOR", access:"PUBLIC", support:"RESOLVED",
      last:null, active:0}, {id:"outdoor", mode:"OUTDOOR", access:"PUBLIC", last:now, outcome:"FETCH_FAILED"}]);
    const result = await loadCoverage(now, Promise.reject(new Error("report read failed")));
    expect(result.scheduledStatus).toBe("unavailable");
    expect(result.rows.map(r => verdict(r, now))).toEqual(["Untested", "Review"]);
  });

  it("keeps a synthetic Lakeside repair unverified until the displayed search has two matching reader jobs",async()=>{
    const pair={first:new Date(+now-60000),last:now};
    const current={id:"golf",mode:"OUTDOOR",access:"PUBLIC",provider:"GOLFNOW",support:"RESOLVED",
      name:publicSheets.lakeside.name,source:"TEST",verificationSearch:"current",repair:"Restored",
      incidentStart:new Date(+now-120000),repairedAt:now,last:now,success:now,active:0,outcome:"MATCH_FOUND"};
    const verify=vi.spyOn(openings,"currentOpeningSearches");
    for(const [source,id,expected] of [["TEST","other","Awaiting reconfirmation"],["TEST","current","Verified"],
      ["PUBLIC","other","Verified"]]){
      vi.spyOn(pairs,"monitoringHistory").mockResolvedValueOnce({outdoor:new Map([["golf",pair]]),indoor:new Map(),trend:[]});
      vi.spyOn(rechecks,"currentReaderRechecks").mockResolvedValueOnce(new Set());
      verify.mockResolvedValueOnce(new Map([["golf",id]]));
      venueRows.mockReturnValueOnce([{...current,source,active:id==="other"?1:0}]);
      const {rows}=await loadCoverage(now);
      expect(verdict(rows[0],now)).toBe(expected);
      expect(rows[0]).not.toHaveProperty("verificationSearch");
    }
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it("dates outdoor activity by a completed claim, excluding reservations and simulator dispatch",async()=>{
    queries.length=0;
    const done=new Date(+now-10000);
    claims.mockReturnValueOnce([{startedAt:new Date(+now-3600000),completedAt:done}]);
    expect((await loadCoverage(now)).lastOutdoorAssignment).toEqual(done);
    expect((await loadCoverage(now)).lastOutdoorAssignment).toBeNull();
    const sql=queries.find(q=>q.includes("course-support-course-dispatch-v1"));
    expect(sql).toContain("status='COMPLETED' AND outcome='claimed' AND audit->>'state'='CONSUMED'");
    expect(sql).toContain("audit->'target'->>'mode' IS DISTINCT FROM 'SIMULATOR'");
    expect(sql).toContain('"completedAt" BETWEEN "startedAt" AND');
    expect(sql).toContain('ORDER BY "completedAt" DESC LIMIT 1');
  });

  it("never borrows the first read from a previous incident, even with a longer lookback",async()=>{
    const pair={first:new Date(+now-60000),last:now};
    const cases=[null,new Date(+now-30000),pair.first,new Date(+pair.first-1)];
    vi.spyOn(pairs,"monitoringHistory").mockResolvedValueOnce({
      outdoor:new Map(cases.map((_,i)=>[String(i),pair])),indoor:new Map(),trend:[],
    });
    vi.spyOn(rechecks,"currentReaderRechecks").mockResolvedValueOnce(new Set());
    venueRows.mockReturnValueOnce(cases.map((incidentStart,i)=>({id:String(i),mode:"OUTDOOR",access:"PUBLIC",
      support:"RESOLVED",repair:"Restored",repairedAt:now,incidentStart,last:now,outcome:"NO_MATCH"})));
    const {rows}=await loadCoverage(now);
    for(const r of rows.slice(0,3)) {
      expect(r.monitoringPair).toBeUndefined();
      expect(r.repair).toBe("Awaiting confirmation");
      for (const days of [7,30,90]) expect(verdict(r,now,days)).toBe("Awaiting confirmation");
    }
    expect(verdict(rows[3],now)).toBe("Verified");
    expect(rows[3].repair).toBe("Restored");
  });

  it("excludes an identity final from outdoor monitoring and repair credit while preserving demand, history and simulator coverage", async () => {
    queries.length = 0;
    const pair = { first: new Date(+now - 60000), last: now };
    const trend = [{ week: new Date(+now - 86400000), checked: 1, passed: 1 }];
    vi.spyOn(pairs, "monitoringHistory").mockResolvedValueOnce({
      outdoor: new Map([["venue", pair], ["control", pair]]), indoor: new Map([["venue", pair]]), trend,
    });
    const reader = vi.spyOn(rechecks, "currentReaderRechecks").mockResolvedValueOnce(new Set());
    const current = { id: "venue", mode: "OUTDOOR", access: "PUBLIC", provider: "PUBLIC_SHEET", support: "RESOLVED",
      repair: "Restored", incidentStart: new Date(+now - 300000), repairedAt: now, last: now, success: now,
      customer: now, testing: pair.first, outcome: "MATCH_FOUND", active: 1, demand: 3 };
    venueRows.mockReturnValueOnce([
      { ...current, access: "NOT_PUBLIC" },
      { ...current, mode: "SIMULATOR", repair: null, active: 0, demand: 0 },
      { ...current, id: "control" },
    ]);
    const result = await loadCoverage(now);
    const [indoorSql, outdoorSql] = queries.find(sql => sql.includes("WITH venues"))!.split("UNION ALL");
    expect(indoorSql).not.toContain("FINAL_IDENTITY");
    expect(outdoorSql).toContain(`CASE WHEN m.state='FINAL_IDENTITY' THEN 'NOT_PUBLIC' ELSE coalesce(o."publicAccessStatus"::text,'LEGACY') END`);
    expect(reader.mock.calls[0].slice(1, 3)).toEqual([["control"], ["control"]]);
    const [excluded, rental, control] = result.rows;
    expect(excluded).toMatchObject({ ...current, access: "NOT_PUBLIC", repair: null });
    expect(excluded.monitoringPair).toBeUndefined();
    expect(verdict(excluded, now)).toBe("Restricted");
    expect(result.trend).toEqual(trend);
    expect(verdict(rental, now)).toBe("Verified");
    expect(verdict(control, now)).toBe("Verified");
    expect(control.repair).toBe("Restored");
  });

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
      {mode: "SIMULATOR" as const}, {access:"NOT_PUBLIC"}, {access:"MEMBERS_ONLY"}]) {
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
