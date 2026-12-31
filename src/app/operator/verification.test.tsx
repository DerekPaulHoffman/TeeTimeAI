// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { OperatorOverview } from "@/lib/operator/overview";
import type { Evidence } from "@/lib/operator/coverage";
import { Verification } from "./verification";

const now = new Date("2026-12-16T15:00Z");
function report(compact: boolean, failed = 0, lastOutdoorAssignment: Date | null = now, reconfirming = false, paired = true,
  options:{affected?:number;simulator?:boolean;watched?:boolean;repair?:string;publicGap?:string;range?:string}={}) {
  const monitoringPair = paired ? { first: new Date(+now - 60_000), last: now } : undefined;
  const common = {
    mode: "OUTDOOR",
    provider: "PUBLIC_SHEET",
    state: "CT",
    testing: now,
    last: now,
    demand: 1,
    access: "PUBLIC",
    active: 0,
  };
  const rows = [
    { ...common, id: "a", name: "Empty course", outcome: "NO_MATCH", monitoringPair,
      ...(reconfirming ? {repair: "Awaiting reconfirmation", readerReconfirmationPending: true} : {}) },
    { ...common, id: "b", name: "Waiting course", outcome: "BOOKING_NOT_OPEN" },
    { ...common, id: "c", name: "Failed course", outcome: "FETCH_FAILED", repair: options.watched?"Watching source":"Queued" },
    {
      ...common,
      id: "d",
      name: "Indoor venue",
      mode: "SIMULATOR",
      active:options.simulator?2:0,
      support:options.simulator?"AUTO_INVESTIGATING":null,
      outcome: "NO_MATCH",
      monitoringPair,
    },
  ] as Evidence[];
  if (options.publicGap) {
    rows.splice(1, 2, { ...rows[0], id: "public", name: "Unrequested course", state: options.publicGap,
      testing: null, demand: 0, last: null, outcome: null, monitoringPair: undefined });
  }
  if(options.repair) {
    rows[1].repair="Awaiting confirmation";
    rows[2].repair="Waiting for change";
  }
  const overview = {
    generatedAt: now,
    courseFleet: { courses: [] },
    today: {
      activeAlerts: options.affected || options.simulator ? 2 : 0,
      openIssues: 42,
      brokenFeedback: 18,
      pageViews: 1,
      newUsers: 0,
      newAlerts: 0,
      matchesFound: 0,
      matchEmailsSent: 0,
    },
    health: {
      problemSearchCount: 0,
      problemDeliveryCount: failed,
      unresolvedFeedbackCount: 100,
    },
    attention: {
      realDemandIncidents: options.affected??0,
      problemSearches: [],
      problemDeliveries: [],
    },
    lookupMisses: [],
  } as unknown as OperatorOverview;
  return render(
    <Verification
      compact={compact}
      data={{ rows, speed: [], trend: [], lastOutdoorAssignment, scheduledStatus: "current" }}
      overview={overview}
      params={compact ? {range:options.range} : options.repair ? {mode:"OUTDOOR",repair:options.repair} : reconfirming ? {mode: "OUTDOOR", result: "Awaiting reconfirmation"} :
        { group: "requested", result: "Not verified" }}
    />,
  );
}
afterEach(cleanup);
describe("operator summary", () => {
  it.each(["CT", "NE"])("includes an unrequested public course in the displayed gaps for %s", state => {
    report(true, 0, now, false, true, { publicGap: state, range: "30d" });
    expect(screen.getByText(/Groups can overlap/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Requested outdoor · 1 of 1 verified/ })).toBeTruthy();
    expect(screen.queryByText("All listed venues verified.")).toBeNull();
    const groupUrl = "/operator?tab=coverage&range=30d&group=outdoor";
    expect(screen.getByRole("link", { name: /All public outdoor · 1 of 2 verified/ }).getAttribute("href")).toBe(groupUrl);
    expect(screen.getByRole("link", { name: /Unrequested course · All public outdoor · Untested/ })
      .getAttribute("href")).toBe(groupUrl + "&result=Not+verified");
    expect(!!screen.queryByRole("link", { name: /Unrequested course · CT public outdoor/ })).toBe(state === "CT");
  });
  it("flags active course incidents when scheduling and delivery are healthy",()=>{
    report(true,0,now,false,true,{affected:1});
    expect(screen.getByText("Customer alerts need attention")).toBeTruthy();
    expect(screen.getByText("Affected courses · 1")).toBeTruthy();
    expect(screen.getByRole("link",{name:/Review affected courses/}).getAttribute("href"))
      .toBe("/operator?tab=responder#incidents-heading");
  });
  it("links an unresolved active simulator to coverage and keeps source watches out of the stalled queue",()=>{
    report(true,0,null,false,true,{simulator:true,watched:true});
    expect(screen.getByText("Affected simulators · 1")).toBeTruthy();
    expect(screen.getByRole("link",{name:/Review active simulators/}).getAttribute("href"))
      .toBe("/operator?tab=coverage&group=active&mode=SIMULATOR");
    expect(screen.queryByText("Check the outdoor responder")).toBeNull();
  });
  it("links directly to pending browser checks without including other failed courses", () => {
    report(false, 0, now, true);
    expect(screen.getByRole("link",{name:"1 awaiting reconfirmation"}).getAttribute("href"))
      .toBe("/operator?tab=coverage&mode=OUTDOOR&result=Awaiting+reconfirmation");
    const results=screen.getByRole("combobox",{name:/Latest result/});
    expect(within(results).getByRole("option",{name:"Awaiting reconfirmation"})).toBeTruthy();
    expect(screen.getByText("Empty course")).toBeTruthy();
    expect(screen.queryByText("Failed course")).toBeNull();
  });
  it("flags idle outdoor dispatch with queued repairs", () => {
    report(true, 0, new Date(+now - 45 * 60_000));
    expect(screen.getByText("Check the outdoor responder")).toBeTruthy();
    expect(screen.getByText(/No outdoor worker has claimed a course/)).toBeTruthy();
    cleanup();
    report(true);
    expect(screen.queryByText("Check the outdoor responder")).toBeNull();
  });
  it("links to missing proof and parked repairs independently of the last check result",()=>{
    report(false,0,null,false,true,{repair:"Awaiting confirmation"});
    expect(screen.getByRole("link",{name:"1 without current proof"}).getAttribute("href"))
      .toBe("/operator?tab=coverage&mode=OUTDOOR&repair=Awaiting+confirmation");
    expect(screen.getByRole("link",{name:"1 waiting for change"}).getAttribute("href"))
      .toBe("/operator?tab=coverage&mode=OUTDOOR&repair=Waiting+for+change");
    expect(screen.getByText("Waiting course")).toBeTruthy();
    expect(screen.queryByText("Failed course")).toBeNull();
    expect(screen.queryByText("Check the outdoor responder")).toBeNull();
    cleanup();
    report(false,0,null,false,true,{repair:"Waiting for change"});
    expect(screen.getByText("Failed course")).toBeTruthy();
    expect(screen.queryByText("Waiting course")).toBeNull();
  });
  it("keeps maintenance separate from golfer issues and links to the exact coverage gaps", () => {
    report(true);
    expect(screen.getByText("No active customer alerts")).toBeTruthy();
    const gaps = screen.getByRole("link", {
      name: /Requested outdoor 2 unverified venues/,
    });
    expect(gaps.getAttribute("href")).toBe(
      "/operator?tab=coverage&group=requested&result=Not+verified",
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("link", {name: /Requested outdoor · 1 of 3 verified/})).toBeTruthy();
    expect(screen.getByRole("link", {name: /CT public simulators · 1 of 1 verified/})).toBeTruthy();
  });
  it("keeps delivery issues visible even with no active searches", () => {
    report(true, 1);
    expect(screen.getByText("Customer alerts need attention")).toBeTruthy();
    expect(screen.getByText(/Delivery issues · 1/)).toBeTruthy();
  });
  it("includes waiting and failed checks in the gaps but excludes successful empty calendars and indoor venues", () => {
    report(false);
    expect(screen.getByText("Waiting course")).toBeTruthy();
    expect(screen.getByText("Failed course")).toBeTruthy();
    expect(screen.queryByText("Empty course")).toBeNull();
    expect(screen.queryByText("Indoor venue")).toBeNull();
  });
  it("keeps a single successful reading unverified in both outdoor and simulator coverage", () => {
    report(true, 0, now, false, false);
    expect(screen.getByRole("link", {name: /Requested outdoor · 0 of 3 verified/})).toBeTruthy();
    expect(screen.getByRole("link", {name: /CT public simulators · 0 of 1 verified/})).toBeTruthy();
    expect(screen.getByRole("link", {name: /Requested outdoor 3 unverified venues/})).toBeTruthy();
    cleanup();
    report(false, 0, now, false, false);
    expect(screen.getByText("Empty course")).toBeTruthy();
    expect(screen.getByText("Awaiting confirmation", {selector:"b"})).toBeTruthy();
  });
});
