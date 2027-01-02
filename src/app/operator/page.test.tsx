import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { summarizeCourseInventory } from "@/lib/operator/course-status";
import { loadOperatorOverview, type OperatorOverview } from "@/lib/operator/overview";
import OperatorPage from "./page";

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "operator" }) }));
vi.mock("@/lib/operator/auth", () => ({ getCurrentOperator: async () => ({ email: "test@example.invalid" }) }));
vi.mock("@/lib/env", () => ({ hasClerkConfig: () => true }));
vi.mock("@/lib/operator-notifications/config", () => ({ getOperatorNotificationConfig: () => null }));
const report=vi.hoisted(()=>vi.fn().mockResolvedValue(null));
const coverage=vi.hoisted(()=>vi.fn().mockResolvedValue(null));
vi.mock("@/lib/prisma", () => ({ prisma: { automationRun: {
  findMany:async(args:unknown)=>[await report(args)],
} } }));
vi.mock("@/lib/operator/coverage", () => ({loadCoverage:coverage}));
vi.mock("@/lib/operator/overview", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/operator/overview")>(),
  loadOperatorOverview: vi.fn()
}));

type Worker = OperatorOverview["operations"]["workers"][number];
const now = new Date("2026-12-24T20:00:00Z");
const prior = new Date(+now - 300_000);
const worker: Worker = {
  workerKey: "course-support-responder",
  desiredState: "ACTIVE",
  graceSeconds: 180,
  monitoringStartedAt: prior,
  lastCompletedAt: prior,
  lastHeartbeatAt: prior,
  nextExpectedAt: new Date(+now + 300_000),
  lastOutcome: "completed",
  overdueSince: null,
  runtimeVersion: null
};
const courseId=(n:number)=>"c"+String(n).padStart(24,"0");
const watched=(id:number,name:string,minutes:number,checkedAt=prior)=>({
  id:"incident"+id,courseId:courseId(id),reference:"ref"+id,course:{name},
  sourceWatch:{message:"Call for tee times.",checkedAt,nextAt:new Date(+now+minutes*60000)}
});
async function show(patch: Partial<Worker> | null,tab="responder",incidents:ReturnType<typeof watched>[]=[],overdueRepairs=0,
    campaignHistory?:OperatorOverview["operations"]["campaignHistory"]) {
  vi.mocked(loadOperatorOverview).mockResolvedValueOnce({
    generatedAt: now, range: { days: 7 }, dailyActivity: [], incidents, resolvedIncidents: [],
    courseFleet: { courses: [], counts: summarizeCourseInventory([]) },
    health: { unresolvedFeedbackCount: 0 }, today: {activeAlerts:0}, attention: {realDemandIncidents:0},
    operations: {
      workers: patch ? [{ ...worker, ...patch }] : [], recentRuns: [], overdueRepairs, campaignHistory,
      activeSearches: { public: 0, test: 0 }, pendingDeliveries: 0
    }
  } as unknown as OperatorOverview);
  const content=await OperatorPage({ searchParams: Promise.resolve({ tab }) });
  if(campaignHistory) await act(async()=>{render(content);});
  else render(content);
  if (tab==="overview" || tab==="coverage") return;
  return screen.getByRole("link", { name: /^Responder / }).textContent;
}

afterEach(()=>{ cleanup(); vi.useRealTimers(); });

function receipt(age:number) {
  const checked=+now-age;
  return {startedAt:new Date(checked),completedAt:new Date(checked),audit:{
    checked,cohort:"test",since:null,samples:0,evidenceVersion:6,dispatch:checked,chrome:checked,
    calendars:checked,worktrees:6,freeGB:540,removed:0,interruptions:["1 overdue assignment"],
    outdoor:0,simulators:8,today:0,week:8,reviewedOutdoor:27,reviewedSimulators:8,regressions:0}};
}
function originalReport(age=0) {
  const row=receipt(age);
  return {...row,audit:{...row.audit,outdoor:25,unverifiedOutdoor:0,classifiedOutdoor:0,
    venueCoverage:{outdoor:Array.from({length:25},(_,i)=>courseId(3+i)),simulators:[],calendarReads:[]},
    watchedLimits:[1,2].map(i=>"outdoor-source-observation-v1-"+courseId(i)+"-"+(+prior))}};
}

it.each([[0,"None of the 27 selected for testing"],[4,"4 selected for testing, no results"]] as const)(
  "distinguishes no outdoor results with %i selected even after simulator repairs",async(selected,message)=>{
    vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
    const row=receipt(0);
    report.mockResolvedValueOnce({...row,audit:{...row.audit,outdoorTests:{since:+now-86400000,selected,tested:0}}});
    await show({});
    expect(screen.getByText(/No original outdoor progress/).textContent).toContain(message);
    expect(screen.getByText(/0 of 27 outdoor/)).toBeTruthy();
  });

it.each(["result","coverage","stale","legacy","missing"])("avoids a false outdoor warning for %s",async reason=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=receipt(reason==="stale"?17*60000:0);
  report.mockResolvedValueOnce({...row,audit:{...row.audit,outdoor:reason==="coverage"?1:0,
    evidenceVersion:reason==="legacy"?5:6,
    outdoorTests:reason==="missing"?undefined:{since:row.audit.checked-600000,selected:2,tested:reason==="result"?1:0}}});
  await show({});
  expect(screen.queryByText(/No original outdoor progress/)).toBeNull();
  expect(!!screen.queryByText(/Original outdoor tests/)).toBe(["coverage","result"].includes(reason));
});

it("shows other automatic outdoor repairs without increasing the original totals or hiding zero progress",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=receipt(0);
  report.mockResolvedValueOnce({...row,audit:{...row.audit,outdoorTests:{since:+now-86400000,selected:0,tested:0},
    otherOutdoorRepairs:[{id:courseId(28),name:"Meadow Hills",at:+prior},
      {id:courseId(29),name:"Lake Ridge",at:+now-3*86400000}]}});
  await show({});
  expect(screen.getByText(/None of the 27 selected/)).toBeTruthy();
  expect(screen.getByText(/0 today · 8 in 7 days/)).toBeTruthy();
  expect(screen.getByText(/1 today · 2 in 7 days/)).toBeTruthy();
  expect(screen.getByText(/Other outdoor courses/)).toBeTruthy();
  const list=screen.getByText("View verified courses").closest("details")!;
  expect(list.open).toBe(false);
  expect(list.textContent).toContain("Meadow Hills");
  expect(list.textContent).toContain("Lake Ridge");
});

it("reports a single other course by name using the day of the report across Eastern midnight",async()=>{
  const midnight=new Date("2026-12-25T05:01:00Z");
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(midnight);
  const row=receipt(+now-+midnight+120000);
  report.mockResolvedValueOnce({...row,audit:{...row.audit,otherOutdoorRepairs:[
    {id:courseId(28),name:"Elm Valley",at:row.audit.checked-10000}]}});
  await show({});
  expect(screen.getByText(/1 yesterday · 1 in 7 days/)).toBeTruthy();
  expect(screen.getByText(/Elm Valley/)).toBeTruthy();
});

it.each(["missing","legacy","stale","old","future","duplicate","invalid"])("hides unverified other repairs for %s data",async reason=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=receipt(reason==="stale"?17*60000:0);
  const proof={id:courseId(28),name:"Test Hills",at:reason==="future"?+now+1:reason==="old"?+now-7*86400000:+prior};
  report.mockResolvedValueOnce({...row,audit:{...row.audit,evidenceVersion:reason==="legacy"?5:6,
    otherOutdoorRepairs:reason==="missing"?undefined:reason==="invalid"?[{}]:reason==="duplicate"?[proof,proof]:[proof]}});
  await show({});
  expect(screen.queryByText(/Other outdoor courses|Test Hills/)).toBeNull();
  expect(screen.getByText("Original 35 venues")).toBeTruthy();
});

it.each([null,"unavailable"] as const)("shows the queue while history is still loading and distinguishes %s",async value=>{
  let finish!:(result:null|"unavailable")=>void;
  const pending=new Promise<null|"unavailable">(resolve=>{finish=resolve;});
  await show({},"responder",[watched(1,"Oak",120)],0,pending);
  expect(loadOperatorOverview).toHaveBeenCalledWith(expect.objectContaining({tab:"responder",streamCampaign:true}));
  expect(screen.getByText("Loading repair history…")).toBeTruthy();
  expect(document.querySelector(".ops-rechecks a")?.textContent).toBe("Oak");
  await act(async()=>{finish(value); await pending;});
  expect(await screen.findByText(value ? "Repair history is temporarily unavailable." : "No parked-course baseline has been captured.")).toBeTruthy();
  expect(screen.queryByText("Loading repair history…")).toBeNull();
});

it("separates the original schedule from earlier outside rechecks with one report and one link per course",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  report.mockClear().mockResolvedValueOnce(originalReport());
  await show({},"responder",[watched(1,"Oak",120),watched(28,"West",15),watched(2,"Pine",120)]);
  const groups=Array.from(document.querySelectorAll(".ops-rechecks details"));
  expect(groups).toHaveLength(2);
  expect(groups[0].querySelector("summary")?.textContent).toMatch(/Original outdoor courses.*2.*5:00 PM/);
  expect(groups[1].querySelector("summary")?.textContent).toMatch(/Other courses.*1.*3:15 PM/);
  expect(groups[0].querySelectorAll("li")).toHaveLength(1);
  expect([...groups[0].querySelectorAll("a")].map(e=>e.textContent)).toEqual(["Oak","Pine"]);
  expect(groups[1].querySelector("a")?.getAttribute("href")).toBe("/operator/courses/ref28");
  expect(document.querySelectorAll(".ops-rechecks a")).toHaveLength(3);
  expect(report).toHaveBeenCalledTimes(1);
});
it("groups current original watches by what golfers can check and keeps other venues separate",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=originalReport();
  const groups=["online","empty","offline","seasonal","listing","openings","empty","otherTimes","prompt","private"] as const;
  const list=groups.map((lookupGroup,i)=>{
    const item=watched(i+1,"Course "+(i+1),90-i*5);
    return {...item,sourceWatch:{...item.sourceWatch,lookupGroup}};
  });
  row.audit.outdoor=27-list.length;
  row.audit.venueCoverage.outdoor=Array.from({length:row.audit.outdoor},(_,i)=>courseId(list.length+i+1));
  row.audit.watchedLimits=list.map(r=>"outdoor-source-observation-v1-"+r.courseId+"-"+(+prior));
  report.mockClear().mockResolvedValueOnce(row);
  await show({},"responder",[...list,watched(28,"Separate course",10)]);
  expect(screen.getByText("Original outdoor courses · 10")).toBeTruthy();
  expect(screen.getByText(/6 responder folders · 0 cleaned in 24h/)).toBeTruthy();
  const sections=[...document.querySelectorAll(".ops-rechecks details")];
  expect(sections.map(d=>d.querySelector("strong")?.textContent)).toEqual([
    "Openings to verify · 1","Times for other groups or hours · 1","Online access unverified · 1",
    "Sign-in or email prompt · 1","No matching times · 2","Phone or walk-in · 1",
    "Seasonal or booking pause · 1","Private club or resident association · 1","Listing needs confirmation · 1","Other courses · 1",
  ]);
  expect(sections.every(section=>!section.hasAttribute("open"))).toBe(true);
  expect(sections[4].querySelector("summary")?.textContent).toContain("4:00 PM");
  expect([...sections[4].querySelectorAll("a")].map(a=>a.textContent)).toEqual(["Course 7","Course 2"]);
  expect(sections[9].querySelector("a")?.textContent).toBe("Separate course");
  expect(document.querySelectorAll(".ops-rechecks a")).toHaveLength(11);
  expect(report).toHaveBeenCalledOnce();
});

it.each(["missing","changed","stale","malformed","duplicate","incomplete","monitored"])(
  "shows one current list without guessing group membership for a %s report",async mode=>{
    vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
    const row=originalReport(mode==="stale"?17*60000:0);
    if(mode==="malformed")row.audit.watchedLimits[0]="invalid";
    if(mode==="duplicate")row.audit.watchedLimits[1]=row.audit.watchedLimits[0];
    report.mockResolvedValueOnce(mode==="missing"?null:row);
    const list=[watched(1,"Oak",120,mode==="changed"?now:prior),watched(mode==="monitored"?3:28,"West",15)];
    if(mode!=="incomplete")list.push(watched(2,"Pine",120));
    await show({},"responder",list);
    expect(document.querySelectorAll(".ops-rechecks details")).toHaveLength(1);
    expect(document.querySelector(".ops-rechecks summary")?.textContent).toMatch(/All courses.*3:15 PM/);
    expect(document.querySelectorAll(".ops-rechecks a")).toHaveLength(list.length);
    expect(!!screen.queryByText(/Showing all current rechecks/)).toBe(!["missing","stale"].includes(mode));
  });
it("explains when the last report lists rechecks but none are still confirmed",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  report.mockResolvedValueOnce(originalReport());
  await show({});
  expect(screen.getByText("No current rechecks could be confirmed.")).toBeTruthy();
  expect(document.querySelector(".ops-rechecks details")).toBeNull();
});
it.each(["fresh","expired","grace"])("limits the owner action to confirmed recovery exhaustion (%s)",async mode=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=receipt(mode==="expired"?17*60000:0);
  report.mockResolvedValueOnce({...row,audit:{...row.audit,workerEvidenceAvailable:true,overdueWorkers:mode==="grace"?0:1,
    ownerReviewCourses:["Town Golf Course"]}});
  await show({},"responder",[],1);
  const message=screen.getByRole("alert").textContent;
  expect(message).toContain("1 assignment passed its renewal deadline");
  if(mode==="fresh")expect(message).toMatch(/Town Golf Course.*original owner/);
  else {
    expect(message).not.toMatch(/original owner|Town Golf Course/);
    expect(message).toContain("Check whether the responder is running.");
  }
});
it("shows failed calendars and pending updates without implying a stale reader is active",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=receipt(0), expected="b".repeat(40);
  const snapshot={...row,audit:{...row.audit,calendars:0,interruptions:["Calendar coverage incomplete"],
    nativeReader:{expected,status:"unavailable",observed:[],pending:{target:expected,since:+now-600000}},
    calendarActivity:["concord","berlin"].map(key=>({key,observedAt:+now-10000,readerVersion:"a".repeat(40),
      failure:"CALENDAR",nextCheckAt:+now+200000}))}};
  for (const age of [0,360000,1020000]) {
    vi.setSystemTime(+now+age);
    report.mockResolvedValueOnce(snapshot);
    await show({});
    expect(!!screen.queryByText(/Recent calendar reader activity/)).toBe(age===0);
    expect(!!screen.queryByText(/Next retry due/)).toBe(age===0);
    expect(!!screen.queryByText(/Failed checks at Berlin, Concord/)).toBe(age<1020000);
    expect(!!screen.queryByText(/Calendar reader update pending for 10 min at last report/)).toBe(age<1020000);
    cleanup();
  }
});
it("shows the pending confirmation and later automatic recovery apart from original venue counts",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=receipt(0), key="concord";
  const recovering={...row,audit:{...row.audit,calendars:0,calendarActivity:[{key,observedAt:+now-30000,
    readerVersion:"a".repeat(40),failure:null,awaitingConfirmation:true}]}};
  report.mockResolvedValueOnce(recovering);
  await show({});
  expect(screen.getByText(/Waiting for a second check at Concord/)).toBeTruthy();
  expect(screen.queryByText(/calendar recovered automatically/)).toBeNull();
  cleanup();
  const verified={...row,audit:{...row.audit,calendarReturn:{key,failed:+now-400000,
    first:+now-180000,second:+now-96000,accepted:+now-80000}}};
  report.mockResolvedValueOnce(verified);
  await show({});
  expect(screen.getByText(/Concord calendar recovered automatically/)).toBeTruthy();
  expect(screen.getByText(/0 today · 8 in 7 days/)).toBeTruthy();
  cleanup();
  vi.setSystemTime(+now+17*60000);
  report.mockResolvedValueOnce(verified);
  await show({});
  expect(screen.queryByText(/calendar recovered automatically/)).toBeNull();
});
it("shares the exact report read with overview coverage and reads just one on the responder tab",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=receipt(1000);
  report.mockClear().mockResolvedValueOnce(row);
  await show({},"overview");
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({take:2}));
  expect((await coverage.mock.lastCall![1]).latest).toEqual(row.audit);
  cleanup();
  report.mockClear().mockResolvedValueOnce(row);
  await show({});
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({take:1}));
});
it("shows each restored calendar once, separate from original first repairs",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  const row=receipt(0), recovery={key:"shattuck",failed:+now-400000,
    first:+now-180000,second:+now-96000,accepted:+now-80000};
  const newer={...recovery,key:"mullys",accepted:+now-70000};
  report.mockResolvedValueOnce({...row,audit:{...row.audit,calendarReturns:[newer,recovery]}});
  await show({});
  const summary=screen.getByText("2 calendars restored · last 24h");
  const details=summary.closest("details")!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain("The Shattuck");
  expect(details.textContent).toContain("Mully’s");
  expect(screen.getByText("0 today · 8 in 7 days")).toBeTruthy();
  expect(screen.getByText("Run interrupted")).toBeTruthy();
});
it.each(["2026-12-25T05:01:00Z","2026-07-02T04:01:00Z"])("does not label a prior Eastern day's count as today at %s",async stamp=>{
  const at=Date.parse(stamp);
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(at);
  const row=receipt(+now-at+120000);
  report.mockResolvedValueOnce({...row,audit:{...row.audit,today:3}});
  await show({});
  expect(screen.getByText("3 yesterday · 8 in 7 days")).toBeTruthy();
  expect(screen.queryByText(/3 today/)).toBeNull();
});
it("accepts a concurrent report commit only for a sample already checked at page load",async()=>{
  vi.useFakeTimers({toFake:["Date"]});
  for(const [age,delay,accepted] of [[1000,1,true],[-1,10,false],[1000,21,false],[1000,-1001,false]] as const){
    vi.setSystemTime(now);
    report.mockImplementationOnce(async()=>{
      vi.setSystemTime(+now+20);
      return {...receipt(age),completedAt:new Date(+now+delay)};
    });
    await show({});
    expect(!!screen.queryByText("0 today · 8 in 7 days")).toBe(accepted);
    cleanup();
  }
});
it.each(["overdue", "unavailable", "current"])("explains %s scheduled evidence on Coverage without a second report query",async scheduledStatus=>{
  report.mockClear();
  coverage.mockResolvedValueOnce({rows:[],speed:[],trend:[],lastOutdoorAssignment:null,scheduledStatus});
  await show({},"coverage");
  expect(report).not.toHaveBeenCalled(); // The coverage loader owns this tab's read.
  const warning=screen.queryByRole("alert");
  if (scheduledStatus==="current") expect(warning).toBeNull();
  else {
    expect(warning?.textContent).toContain(scheduledStatus);
    expect(warning?.textContent).toContain("Counts exclude scheduled simulator checks");
  }
});
it("warns on the overview even when dispatch is current and another interruption is present",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  report.mockResolvedValueOnce(receipt(22*3600000));
  await show({lastHeartbeatAt:now},"overview");
  expect(screen.getByRole("alert").textContent).toMatch(/Verification overdue.*22 h 0 min ago/);
  cleanup();
  report.mockResolvedValueOnce(receipt(16*60000));
  await show({},"overview");
  expect(screen.queryByRole("alert")).toBeNull();
  cleanup();
  report.mockResolvedValueOnce(receipt(16*60000+1));
  await show({},"overview");
  expect(screen.getByRole("alert").textContent).toContain("Verification overdue");
});
it("rejects absent, future, partial and mismatched verification reports",async()=>{
  vi.useFakeTimers({toFake:["Date"]}).setSystemTime(now);
  for(const row of [null,receipt(-1),{...receipt(0),completedAt:null},{...receipt(0),startedAt:prior},
    {...receipt(0),audit:{checked:+now}},{...receipt(0),audit:{...receipt(0).audit,evidenceVersion:5}}]) {
    report.mockResolvedValueOnce(row);
    await show({},"overview");
    expect(screen.getByRole("alert").textContent).toContain("verification report unavailable");
    cleanup();
  }
});

it("shows the latest signal separately from completion and ignores a stale overdue flag", async () => {
  const summary = await show({ lastHeartbeatAt: now, overdueSince: prior });
  expect(summary).toMatch(/Scheduled · Last completed Dec 24, 2:55 PM EST · Last signal Dec 24, 3:00 PM EST · Next expected Dec 24, 3:05 PM EST/);
  expect(screen.getByText("Scheduled")).toBeTruthy();
});

it("distinguishes a due worker from an overdue worker before the next health sweep", async () => {
  expect(await show({ nextExpectedAt: now })).toContain("Due now");
  cleanup();
  const summary = await show({ nextExpectedAt: new Date(+now - 180_000), lastOutcome: "run_failed" });
  expect(summary).toContain("Overdue · Last failed");
  expect(screen.getByText("Overdue").closest(".is-warning")).toBeTruthy();
});

it("avoids promising another run while paused or when worker evidence is missing", async () => {
  const summary = await show({ desiredState: "PAUSED", overdueSince: prior, lastOutcome: "paused_by_control_plane" });
  expect(summary).toContain("Paused");
  expect(summary).not.toContain("Last completed");
  expect(summary).not.toContain("Next expected");
  cleanup();
  expect(await show(null)).toBe("Responder health unavailable");
});

it("keeps Chrome signals distinct from a completed calendar check", async () => {
  await show({ workerKey: "local-tee-time-reader", lastOutcome: "reader_heartbeat" });
  expect(screen.getByText(/^Last signal Dec 24, 2:55 PM EST/)).toBeTruthy();
  expect(screen.queryByText(/^Last completed/)).toBeNull();
});
