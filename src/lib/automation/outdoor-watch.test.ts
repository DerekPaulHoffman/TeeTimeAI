import { describe, expect, it } from "vitest";
import { currentSourceWatch, readSourceWatches, sourceWatchPlan, sourceWatchRunId, type WatchPlan } from "./outdoor-watch";

const now = new Date("2026-12-24T06:00:00Z");
const watch: WatchPlan = { courseId: "course", incidentId: "incident", cycle: 2, revision: 9,
  reason: "CITY_BOOKING_PAUSED", checked: +now - 120_000, next: +now + 500_000 };
const incident = { id: "incident", status: "NEEDS_HUMAN", cycle: 2, revision: 9, activeRealSearchCount: 0,
  failureClass: "MISSING_SOURCE", decisionAt: null, resolvedAt: null, resolution: null, activeBatchId: null, humanReviewReason: "SOURCE_UNVERIFIED",
  nextAttemptAt: null };
const course = { id: "course", isPublic: true, supportIncident: incident,
  monitoringStatus: { state: "ENGINEERING_VERIFICATION_NEEDED" } };

describe("scheduled source rechecks", () => {
  it.each([
    ["PHONE","offline"], ["WALK_IN","offline"], ["SIGN_IN_LINK","prompt"], ["EMAIL_VERIFICATION_REQUIRED","prompt"],
    ["PRIVATE_CLUB_NOTICE","private"], ["RESIDENT_ASSOCIATION","private"], ["RECHECK_REOPENING","seasonal"],
    ["PLACE_TEMPORARILY_CLOSED","listing"], ["PLACE_WITHOUT_WEBSITE","listing"],
    ["PRACTICE_FACILITY","listing"], ["PACKAGE_DIRECTORY","listing"],
    ["COUNTY_PAGE_DENIED","online"], ["READER_ACCESS_CHALLENGE","online"], ["DIRECTORY_SERVER_DENIED","online"],
  ] as const)("groups %s only when the current incident still qualifies",(reason,expected)=>{
    const row={...watch,reason};
    expect(currentSourceWatch(row,course,0)?.lookupGroup).toBe(expected);
    expect(currentSourceWatch({...row,revision:10},course,0)).toBeUndefined();
    expect(currentSourceWatch(row,course,1)).toBeUndefined();
  });
    it("distinguishes an empty provider from times that do not match the check",()=>{
      const row={...watch,reason:"DIRECTORY_ACCESS_NOTICE" as const};
      const calendar={day:"2027-01-03",emptyDay:"2027-01-02",status:"NO_OPENINGS" as const,firstReason:"NO_TIMES" as const};
      const current=(reason:"NO_TIMES"|"OTHER_PARTIES"|"OUTSIDE_HOURS")=>
        currentSourceWatch({...row,calendar:{...calendar,reason}},course,0)!;
      expect(current("NO_TIMES").message).toContain("No tee times listed on 2027-01-02 or 2027-01-03");
      expect(current("OTHER_PARTIES").message).toMatch(/No tee times listed on 2027-01-02.*other party sizes on 2027-01-03/);
      expect(current("OUTSIDE_HOURS").message).toMatch(/No tee times listed on 2027-01-02.*outside.*2027-01-03/);
      expect(current("NO_TIMES").lookupGroup).toBe("empty");
      expect(currentSourceWatch({...row,calendar:{...calendar,status:"OPENINGS"}},course,0)?.message)
        .toMatch(/No tee times listed on 2027-01-02.*openings for 2027-01-03/);
    });
  it.each(["OTHER_PARTIES","OUTSIDE_HOURS"] as const)("shows times outside the check on either date for %s",reason=>{
    const row={...watch,reason:"DIRECTORY_ACCESS_NOTICE" as const};
    const calendar={day:"2027-01-03",status:"NO_OPENINGS" as const};
    const paired={...calendar,emptyDay:"2027-01-02"};
    for(const result of [{...calendar,reason},{...paired,reason,firstReason:"NO_TIMES" as const},
      {...paired,firstReason:reason,reason:"NO_TIMES" as const}]) {
      expect(currentSourceWatch({...row,calendar:result},course,0)?.lookupGroup).toBe("otherTimes");
    }
    expect(currentSourceWatch({...row,calendar:{...paired,firstReason:reason,status:"OPENINGS"}},course,0)?.lookupGroup).toBe("openings");
    expect(currentSourceWatch({...row,calendar:{...calendar,firstReason:reason}},course,0)?.lookupGroup).toBe("empty");
  });
  it("distinguishes an unreadable directory, a mismatched listing, empty dates and an opening",()=>{
    const row={...watch,reason:"DIRECTORY_ACCESS_NOTICE" as const};
    expect(currentSourceWatch(row,course,0)?.lookupGroup).toBe("online");
    for(const [status,expected] of [["IDENTITY_UNCONFIRMED","listing"],["UNCONFIRMED","online"],
      ["NO_OPENINGS","empty"],["OPENINGS","openings"]] as const) {
      const calendar={day:"2027-01-03",status};
      const read=currentSourceWatch({...row,calendar},course,0)!;
      expect(read.lookupGroup).toBe(expected);
      expect(read.message).not.toContain("2027-01-02");
      if(status==="NO_OPENINGS" || status==="OPENINGS") {
        const paired=currentSourceWatch({...row,calendar:{...calendar,emptyDay:"2027-01-02"}},course,0)!;
        expect(paired.message).toMatch(/2027-01-02.*2027-01-03/);
        expect(paired.lookupGroup).toBe(expected);
        expect(currentSourceWatch({...row,calendar,reason:"PHONE"},course,0)?.lookupGroup).toBe("offline");
      }
    }
  });
  it("keeps provider rechecks separate from active monitoring and unrelated source notices",()=>{
    const calendar={day:"2027-01-01",status:"NO_OPENINGS" as const};
    const w={...watch,reason:"DIRECTORY_ACCESS_NOTICE" as const,calendar};
    expect(currentSourceWatch(w,course,0)?.message).toContain("No two-player openings from 6 a.m. to 5 p.m. local time on 2027-01-01");
    expect(currentSourceWatch({...w,calendar:{...calendar,status:"OPENINGS"}},course,0)?.message)
      .toContain("Monitoring still needs verification");
    expect(currentSourceWatch({...w,reason:"PHONE"},course,0)?.message).not.toContain("provider calendar");
    expect(currentSourceWatch(w,course,1)).toBeUndefined();
  });
  it("shows current provider pauses for detached reviews only and never converts a generic failure into a pause",()=>{
    const held={...incident,humanReviewReason:"AUTOMATION_STALLED",failureClass:"UNKNOWN"};
    const source={...course,supportIncident:held};
    const pause={...watch,reason:"RESERVATIONS_PAUSED" as const,providerPause:true as const};
    expect(currentSourceWatch(pause,source,0)).toEqual({message:"Online reservations are paused.",lookupGroup:"seasonal",
      checkedAt:new Date(watch.checked),nextAt:new Date(watch.next)});
    expect(currentSourceWatch({...pause,ratesDay:15},source,0)?.message)
      .toBe("Online reservations are paused. The course lists December 15 as its usual closing date.");
    expect(currentSourceWatch({...pause,springYear:2027},source,0)).toEqual({
      message:"Closed for the season. The booking page says the course expects to reopen in spring 2027.",lookupGroup:"seasonal",
      checkedAt:new Date(watch.checked),nextAt:new Date(watch.next)});
    expect(currentSourceWatch({...pause,springYear:2027},source,1)).toBeUndefined();
    expect(currentSourceWatch({...pause,seasonRetry:"CAPACITY_BUSY"},source,0)?.message)
      .toBe("Online reservations are paused. The seasonal check is waiting for a free reader.");
    expect(currentSourceWatch({...pause,seasonRetry:"UNREAD"},source,0)?.message)
      .toBe("Online reservations are paused. The seasonal notice could not be refreshed.");
    const annual={...watch,reason:"RECHECK_REOPENING" as const,seasonal:"WINTER_SCHEDULE" as const,ratesDay:15};
    expect(currentSourceWatch(annual,source,0)?.message).toContain("Current availability is unconfirmed.");
    expect(currentSourceWatch(annual,source,1)).toBeUndefined();
    expect(currentSourceWatch({...pause,providerPause:undefined},source,0)).toBeUndefined();
    expect(currentSourceWatch({...pause,reason:"PHONE"},source,0)).toBeUndefined();
    expect(currentSourceWatch(pause,source,1)).toBeUndefined();
    for(const change of [{activeBatchId:"new"},{humanReviewReason:"SOURCE_UNVERIFIED"},{revision:10},{cycle:3},
      {activeRealSearchCount:1},{status:"RESOLVED"}])
      expect(currentSourceWatch(pause,{...source,supportIncident:{...held,...change}},0)).toBeUndefined();
  });
  it("publishes the final batch and leaves the next tick available after a clock boundary", () => {
    const running = sourceWatchRunId(Date.parse("2026-12-24T06:09:38Z"), true);
    const settling = Date.parse("2026-12-24T06:10:30Z");
    expect(sourceWatchRunId(settling, true)).toBe(running);
    expect(sourceWatchRunId(settling, false)).not.toBe(running);
    expect(sourceWatchRunId(Date.parse("2026-12-24T06:19:39Z"), false)).not.toBe(sourceWatchRunId(settling, false));
  });
  it("exposes only actual cooldowns from a fresh report", () => {
    const report = { completedAt: now, audit: { rows: [watch] } };
    const current = readSourceWatches(report, now).get(course.id);
    expect(currentSourceWatch(current, course, 0)).toEqual({
      message: "The city has paused online reservations.", lookupGroup:"seasonal", checkedAt: new Date(watch.checked), nextAt: new Date(watch.next),
    });
    for (const completedAt of [null, new Date(+now + 1), new Date(+now - 17 * 60_000)]) {
      expect(readSourceWatches({ ...report, completedAt }, now).size).toBe(0);
    }
    for (const rows of [[watch, watch], [{ ...watch, next: +now }], [{}], [{ ...watch, reason: "WORKER_FAILED" }]]) {
      expect(readSourceWatches({ ...report, audit: { rows } }, now).size).toBe(0);
    }
    for (const patch of [{ checked: +now + 1 }, { next: +now + 8 * 86400000 }, { reason: "VERIFY_PUBLIC_ACCESS" }]) {
      expect(sourceWatchPlan({ ...watch, ...patch }, +now)).toBeNull();
    }
  });

  it("keeps the dated city notice separate from the latest unknown result and the scheduler", () => {
    const previousPauseAt=Date.parse("2026-12-22T03:00:00Z");
    const denied={...watch,reason:"DIRECTORY_SERVER_DENIED" as const,previousPauseAt};
    const result=currentSourceWatch(denied,course,0)!;
    expect(result.message).toContain("unknown. On Dec 21, 2026, the city reported a pause");
    expect(result.checkedAt).toEqual(new Date(watch.checked));
    expect(result.nextAt).toEqual(new Date(watch.next));
    const detail=currentSourceWatch({...denied,readDiagnostic:"ACCESS_NOTICE"},course,0)!;
    expect(detail.message).toContain("verification prompt");
    expect(detail.message).toContain("status is unknown");
    expect(detail.nextAt).toEqual(result.nextAt);
    expect(currentSourceWatch({...denied,readDiagnostic:"DIRECTORY_IDENTITY_UNCONFIRMED"},course,0)?.message)
      .toContain("heading or course listings");
    expect(currentSourceWatch({...denied,readDiagnostic:"EMPTY_DOCUMENT"},course,0)?.message)
      .toContain("did not display any text");
    expect(currentSourceWatch({...denied,reason:"PHONE",readDiagnostic:"ACCESS_NOTICE"},course,0)?.message)
      .not.toContain("verification prompt");
    expect(sourceWatchPlan(denied,+now)).toBeNull();
    expect(currentSourceWatch({...denied,previousPauseAt:+now},course,0)?.message).not.toContain("reported");
    expect(currentSourceWatch({...denied,reason:"PHONE"},course,0)?.message).not.toContain("reported");
  });

  it("cannot hide demand, a human decision, a stale binding or another worker", () => {
    expect(currentSourceWatch(watch, course, 1)).toBeUndefined();
    for (const patch of [{ id: "other" }, { status: "AUTO_INVESTIGATING" }, { cycle: 3 }, { revision: 10 },
      { failureClass: "READER_PARSER_MISSING" }, { activeRealSearchCount: 1 }, { decisionAt: now }, { resolvedAt: now }, { activeBatchId: "worker" },
      { nextAttemptAt: new Date(watch.next+1) }, { humanReviewReason: "OTHER_TECHNICAL_LIMITATION" }]) {
      expect(currentSourceWatch(watch, { ...course, supportIncident: { ...incident, ...patch } }, 0)).toBeUndefined();
    }
  });
  it("labels a browser access notice separately from a historical pause and never infers a server refusal", () => {
    const blocked = { ...watch, reason:"DIRECTORY_ACCESS_NOTICE" as const };
    const row = readSourceWatches({completedAt:now,audit:{rows:[blocked]}},now).get(course.id);
    expect(row).toEqual(blocked);
    const message = currentSourceWatch(row,course,0)?.message;
    expect(message).toContain("access notice");
    expect(message).not.toMatch(/paused|403|server/);
    const previousPauseAt = Date.parse("2026-12-22T03:00:00Z");
    const display = currentSourceWatch({...blocked,previousPauseAt},course,0)!;
    expect(display.message).toContain("unverified. On Dec 21, 2026, the city reported a pause");
    expect(display.checkedAt).toEqual(new Date(watch.checked));
    expect(display.nextAt).toEqual(new Date(watch.next));
    expect(currentSourceWatch(blocked,course,1)).toBeUndefined();
    expect(currentSourceWatch(blocked,{...course,supportIncident:{...incident,activeBatchId:"owned"}},0)).toBeUndefined();
  });
  it("shows observed barriers on their actual schedule without excusing generic technical errors",()=>{
    const technical={...course,supportIncident:{...incident,humanReviewReason:"OTHER_TECHNICAL_LIMITATION"}};
    for(const reason of ["EMAIL_VERIFICATION_REQUIRED","READER_ACCESS_CHALLENGE","PLACE_TEMPORARILY_CLOSED","PLACE_WITHOUT_WEBSITE"] as const){
      const row=sourceWatchPlan({...watch,reason},+now)!;
      expect(currentSourceWatch(row,technical,0)?.nextAt).toEqual(new Date(watch.next));
      expect(currentSourceWatch(row,technical,1)).toBeUndefined();
      expect(currentSourceWatch(row,{...technical,supportIncident:{...technical.supportIncident,decisionAt:now}},0)).toBeUndefined();
    }
    for(const reason of ["PRIVATE_CLUB_NOTICE","PRACTICE_FACILITY","RESIDENT_ASSOCIATION","PACKAGE_DIRECTORY"] as const){
      const row=sourceWatchPlan({...watch,reason},+now)!;
      expect(currentSourceWatch(row,course,0)?.message).toBeTruthy();
      expect(currentSourceWatch(row,technical,0)).toBeUndefined();
    }
  });
});
