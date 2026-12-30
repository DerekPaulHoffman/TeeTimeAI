import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localReaderResultSchema, validateLocalReaderResultForJob, type LocalReaderResult } from "./contracts";

const readerSource = readFileSync(resolve("tools/local-chrome-reader/chronogolf-reader.js"), "utf8");
const contentSource = readFileSync(resolve("tools/local-chrome-reader/content.js"), "utf8");

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

async function readPublicPage(options: {
  players?: number; delayed?: boolean; challenge?: boolean; malformed?: boolean;
  nativeButtons?: boolean;
  suspendedDialog?: "open" | "closed";
  calendar?: "mobile" | "desktop" | "wrong" | "absent";
  empty?: "waiting" | "no-times" | "blank" | "sold-out" | "window";
  history?: boolean;
  query?: string;
  change?: (sheet: Element) => void;
  setup?: () => void;
} = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-16T16:00:00Z"));
  const pageUrl = "https://www.chronogolf.com/club/overlook-golf-club?date=2026-09-19&step=teetimes";
  const job = { id: "controlled-job", courseKey: "chronogolf:overlook-golf-club",
    courseName: "Overlook Golf Club", bookingUrl: pageUrl, targetDate: "2026-09-19",
    historyWindowCheck: options.history, players: options.players ?? 3, cardTextIncludes: [] };
  const calendar = options.calendar === "desktop"
    ? '<div aria-selected="true" aria-label="Choose Saturday, September 19th, 2026">19</div>'
    : options.calendar === "absent" ? ""
    : `<input readonly value="${options.calendar === "wrong" ? "Fri, September 18" : "Sat, September 19"}">`;
  document.body.innerHTML = `<button id="filters">Filters</button>${calendar}<div id="sheet"></div>
    ${options.challenge ? "Verify you are human" : ""}`;
  Object.defineProperty(document.body, "innerText", { configurable: true, get() {
    return Array.from(document.body.childNodes, child => child.textContent).join("\n");
  } });
  const clicked = vi.fn();
  document.querySelector("#filters")!.addEventListener("click", clicked);
  function renderCards() {
    if (options.empty) {
      const sheet = document.querySelector("#sheet")!;
      if (options.empty === "no-times") sheet.textContent = "No tee times found";
      if (options.empty === "window" || options.empty === "waiting" || options.empty === "sold-out") {
        if (options.empty === "window") {
          sheet.innerHTML = '<div aria-selected="true" aria-disabled="true" aria-label="Not available Saturday, September 19th, 2026">19</div>' +
            '<span>Public players can book up to 2 days in advance at this course.</span>' +
            '<h3>Reservations available soon</h3> <p>As a public player, you can book up to 2 days in advance with this course, and this selected date is outside of your booking range. Select another date, or come back later to book your spot!</p>';
          Object.defineProperty(sheet.querySelector("[aria-selected]")!, "getClientRects", { value: () => [{}] });
        } else if (options.empty === "sold-out") {
          sheet.innerHTML = "<h3>Sold out</h3> <p>Select another date to check available tee times.</p>";
        } else sheet.innerHTML = "<h3>New tee times coming soon</h3><p>New tee times will be released for booking shortly.</p>";
        const heading = sheet.querySelector("h3")!;
        Object.defineProperty(heading, "getClientRects", { value: () => [{}] });
        for (const element of [sheet, heading]) {
          Object.defineProperty(element, "innerText", { get() { return this.textContent; } });
        }
        options.change?.(sheet);
      }
      return;
    }
    document.querySelector("#sheet")!.innerHTML = options.malformed
      ? `<div data-testid="teeTimeCard" role="button">Loading tee-time details</div>`
      : [
          ["12:51 PM", "2 - 4"], ["1:00 PM", "3"], ["1:09 PM", "4"], ["2:39 PM", "1"]
        ].map(([time, capacity]) => `<div data-testid="teeTimeCard" role="button">${time} $39
          <span title="# of players available">${capacity}</span><span title="Hole count">9, 18</span>
        </div>`).join("");
    if (options.nativeButtons) {
      for (const card of document.querySelectorAll("[data-testid='teeTimeCard']")) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.testid = "teeTimeCard";
        button.innerHTML = card.innerHTML;
        card.replaceWith(button);
      }
    }
    if (options.suspendedDialog) {
      const sheet = document.querySelector("#sheet")!;
      sheet.setAttribute("role", "dialog");
      sheet.setAttribute("data-state", options.suspendedDialog);
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      for (const card of sheet.querySelectorAll("button")) {
        Object.defineProperty(card, "checkVisibility", {
          value: (flags: CheckVisibilityOptions) => flags.checkVisibilityCSS && !flags.checkOpacity,
        });
      }
    }
    for (const card of document.querySelectorAll("[data-testid='teeTimeCard']")) card.addEventListener("click", clicked);
  }
  if (options.delayed) setTimeout(renderCards, 12_000);
  else renderCards();
  options.setup?.();
  const results: Array<Omit<LocalReaderResult,"jobId">> = [];
  runInNewContext(readerSource + "\n" + contentSource, {
    document, location: new URL(pageUrl + (options.query ?? "")), URL, Date, CSS: { escape: (s: string) => s },
    setTimeout, window: { setTimeout }, HTMLSelectElement,
    chrome: { storage: { local: { get: async () => ({ pendingJobs: { "1": { job } } }) } },
      runtime: { onMessage: { addListener: vi.fn() }, sendMessage: async (message: {type: string; result?: typeof results[number]}) => {
        if (message.type === "LOCAL_READER_IDENTIFY_TAB") return { tabId: 1 };
        if (message.result) results.push(message.result);
        return {};
      } } },
  });
  await vi.advanceTimersByTimeAsync(40_000);
  expect(clicked).not.toHaveBeenCalled();
  expect(results).toHaveLength(1);
  return results[0];
}

describe("Chronogolf group capacity through the complete content reader", () => {
  it.each([3, 4])("reads public cards for %i players without opening filters or booking", async players => {
    const result = await readPublicPage({ players });
    expect(result.status).toBe("AVAILABLE");
    expect(result.slots.map(slot => slot.startsAtLocal)).toEqual([
      "2026-09-19T12:51:00", players === 3 ? "2026-09-19T13:00:00" : "2026-09-19T13:09:00"
    ]);
  });
  it.each(["open", "closed"] as const)("handles a suspended Chrome animation in a %s dialog", async suspendedDialog => {
    try {
      const result = await readPublicPage({ nativeButtons: true, suspendedDialog, calendar: "desktop" });
      expect(result.status).toBe(suspendedDialog === "open" ? "AVAILABLE" : "READER_ERROR");
    } finally {
      vi.restoreAllMocks();
    }
  });
  it("waits for delayed public cards without depending on hydrated filters", async () => {
    expect((await readPublicPage({delayed: true, calendar: "desktop"})).status).toBe("AVAILABLE");
  });
  it.each(["mobile", "desktop"] as const)("reads native tee time buttons on %s without clicking", async calendar => {
    const result = await readPublicPage({ nativeButtons: true, delayed: true, calendar });
    expect(result.status).toBe("AVAILABLE");
    expect(result.slots.map(slot => slot.startsAtLocal)).toEqual([
      "2026-09-19T12:51:00", "2026-09-19T13:00:00"
    ]);
  });
  it.each(["wrong", "absent"] as const)("rejects cards when the selected day is %s", async calendar => {
    expect(await readPublicPage({calendar})).toMatchObject({status: "READER_ERROR", slots: []});
  });
  it.each(["waiting", "no-times", "sold-out"] as const)("accepts a dated %s notice without claiming openings", async empty => {
    expect(await readPublicPage({calendar: "desktop", empty})).toMatchObject({status: "NO_AVAILABILITY", slots: []});
  });
  it("requires a dated unfiltered sellout message with its exact supporting text", async () => {
    for (const options of [{query:"&coursesIds=another"}, {calendar:"wrong" as const},
      {change:(sheet:Element) => sheet.querySelector("p")!.remove()}]) {
      expect(await readPublicPage({empty:"sold-out", ...options})).toMatchObject({status:"READER_ERROR", slots:[]});
    }
  });
  it("forwards only a stable disabled public date to the history collector, with no availability", async () => {
    const result = await readPublicPage({empty:"window", history:true, query:"&holes=&coursesIds=&deals=false&groupSize=0"});
    expect(result).toMatchObject({status:"READER_ERROR", slots:[], historyWindowDaysAhead:2,
      pageUrl:"https://www.chronogolf.com/club/overlook-golf-club?date=2026-09-19&step=teetimes",
      observedAt:"2026-09-16T16:00:02.000Z", readerVersion:"chronogolf-history-window-v1"});
  });
  it("keeps conflicting, transient and unscoped notices out of availability and scheduling", async () => {
    for (const options of [{history:false}, {calendar:"wrong" as const}, {calendar:"desktop" as const},
      {query:"&date=2026-09-18"}, {query:"&groupSize=4"},
      {change:(sheet:Element) => {sheet.querySelector("span")!.textContent = "Public players can book up to 7 days in advance at this course.";}},
      {change:(sheet:Element) => sheet.querySelector("[aria-selected]")!.setAttribute("aria-disabled","false")},
      {change:(sheet:Element) => setTimeout(() => sheet.querySelector("h3")!.remove(), 1_500)}]) {
      const result = await readPublicPage({empty:"window", history:true, ...options});
      expect(result).toMatchObject({status:"READER_ERROR", slots:[]});
      expect(result).not.toHaveProperty("historyWindowDaysAhead");
    }
    expect(await readPublicPage({empty:"window", history:true, challenge:true})).toMatchObject({status:"ACCESS_CHALLENGE"});
  });
  it("keeps a blank calendar unverified", async () => {
    expect(await readPublicPage({empty: "blank"})).toMatchObject({status: "READER_ERROR", slots: []});
  });
  it("does not treat malformed card details as no availability", async () => {
    expect(await readPublicPage({malformed: true})).toMatchObject({status: "READER_ERROR", slots: []});
  });
  it("stops at an access challenge", async () => {
    expect(await readPublicPage({challenge: true})).toMatchObject({status: "ACCESS_CHALLENGE", slots: []});
  });
});

describe("Chronogolf whole-club evidence", () => {
  const courses = [
    {uuid:"cccccccc-1234-4abc-8def-0123456789ab", name:"South", holes:18},
    {uuid:"AAAAAAAA-1234-4ABC-8DEF-0123456789AB", name:"North", holes:18},
    {uuid:"bbbbbbbb-1234-4abc-8def-0123456789ab", name:"Orchard Nine", holes:9},
  ];
  const profile = {id:42, slug:"overlook-golf-club", name:"Overlook Golf Club", active:true,
    features:{onlineBookingEnabled:true}, state:"published", courses};
  const proof = {clubId:42, courseIds:courses.map(c => c.uuid.toLowerCase()).sort()};
  const job = {id:"controlled-job", courseKey:"chronogolf:overlook-golf-club" as const, targetDate:"2026-09-19",
    courseName:profile.name, bookingUrl:"https://www.chronogolf.com/club/overlook-golf-club?date=2026-09-19&step=teetimes",
    players:3, requestedAt:"2026-09-16T16:00:00.000Z", expiresAt:"2026-09-16T16:01:00.000Z", cardTextIncludes:[]};
  const hydrated = "&coursesIds=&holes=&groupSize=0&deals=false";
  function render(club:unknown = profile) {
    const data = document.createElement("script");
    data.id = "__NEXT_DATA__";
    data.type = "application/json";
    data.textContent = JSON.stringify({props:{pageProps:{club}}});
    document.body.append(data);
    for (const control of document.querySelectorAll("input[readonly], [aria-selected], [data-testid='teeTimeCard']")) {
      if (!Object.hasOwn(control,"getClientRects"))
        Object.defineProperty(control,"getClientRects",{value:() => [{}], configurable:true});
    }
    return data;
  }
  const snapshot = async (options:Parameters<typeof readPublicPage>[0] = {}) => ({
    jobId:job.id, ...await readPublicPage({setup:() => render(),...options}),
  });

  it.each(["mobile","desktop"] as const)("signs only the sorted club set on a dated %s calendar", async calendar => {
    const observation = await snapshot({calendar, query:hydrated, nativeButtons:true});
    expect(observation.chronogolfClub).toEqual(proof);
    expect(observation.status).toBe("AVAILABLE");
    expect(observation.slots).toHaveLength(2);
    for (const slot of observation.slots) {
      expect(slot.priceCents).toBeNull();
      expect(slot).not.toHaveProperty("courseId");
      expect(slot).not.toHaveProperty("resourceId");
    }
    expect(validateLocalReaderResultForJob(job,observation).result).toEqual(observation);
  });
  it("allows the suspended opening animation only for rendered controls in an open background dialog", async () => {
    try {
      const result = await snapshot({nativeButtons:true, calendar:"desktop", suspendedDialog:"open"});
      expect(result.chronogolfClub).toEqual(proof);
    } finally { vi.restoreAllMocks(); }
  });
  it("accepts a dated sold-out calendar without assigning availability to any layout", async () => {
    const observation = await snapshot({empty:"sold-out",query:hydrated});
    expect(validateLocalReaderResultForJob(job,observation).result).toMatchObject({
      status:"NO_AVAILABILITY",slots:[],chronogolfClub:proof,
    });
    expect(() => validateLocalReaderResultForJob(job,{...observation,
      pageUrl:job.bookingUrl.replace("09-19","09-20")})).toThrow(/date/);
    expect(() => validateLocalReaderResultForJob({...job,historyWindowCheck:true},observation)).toThrow(/job/);
    expect(() => validateLocalReaderResultForJob({...job,bookingUrl:job.bookingUrl+"&holes=9"},observation)).toThrow();
  });
  it("accepts only a visible explicit empty state and the complete catalog at both supported sizes", async () => {
    for (const size of [2,8]) {
      const layouts = Array.from({length:size},(_,i) => ({
        ...courses[0], uuid:i+courses[0].uuid.slice(1), name:"Layout "+i,
      }));
      const result = await snapshot({empty:"no-times", setup:() => {
        render({...profile,courses:layouts});
        Object.defineProperties(document.querySelector("#sheet")!,{
          innerText:{value:"No tee times found"}, getClientRects:{value:() => [{}]},
        });
      }});
      expect(validateLocalReaderResultForJob(job,result).result).toMatchObject({
        status:"NO_AVAILABILITY",slots:[],chronogolfClub:{clubId:42,courseIds:layouts.map(c=>c.uuid)},
      });
    }
    expect((await snapshot({empty:"no-times"})).chronogolfClub).toBeUndefined();
  });
  it("keeps history, challenges, partial calendars and active filters out of the proof", async () => {
    for (const options of [
      {history:true}, {challenge:true}, {malformed:true}, {calendar:"wrong"}, {empty:"waiting"}, {empty:"blank"},
      {query:"&coursesIds="+courses[0].uuid}, {query:"&holes=18"}, {query:"&deals=true"}, {query:"&groupSize=3"},
      {query:"&step=teetimes"}, {query:"&coursesIds=&coursesIds="}, {query:"&extra=something"},
    ] as const) expect((await snapshot(options)).chronogolfClub).toBeUndefined();
  });
  it("keeps unverified profile data out of otherwise readable public cards", async () => {
    const badCourse = (patch:object) => [...courses.slice(1),{...courses[0],...patch}];
    for (const change of [
      {slug:"other"}, {id:"42"}, {id:0}, {active:"true"}, {active:false}, {state:"unpublished"},
      {features:{}}, {features:{onlineBookingEnabled:1}}, {features:{onlineBookingEnabled:false}},
      {courses:null}, {courses:courses.slice(0,1)},
      {courses:Array.from({length:9},(_,i)=>({...courses[0],uuid:i+courses[0].uuid.slice(1)}))},
      {courses:badCourse({uuid:courses[1].uuid.toLowerCase()})}, {courses:badCourse({uuid:"bad"})},
      {courses:badCourse({holes:6})}, {courses:badCourse({holes:"18"})}, {courses:badCourse({name:""})},
      {courses:badCourse({isIndoor:true})}, {courses:badCourse({active:false})}, {courses:badCourse({name:"Simulator_Bay"})},
      ...["Indoor Golf","Simulator 2","Bay #2","Driving Range","Golf Lessons","Members Only"].map(name=>({courses:badCourse({name})})),
    ]) {
      const observation = await snapshot({setup:() => render({...profile,...change})});
      expect(observation.status).toBe("AVAILABLE");
      expect(observation.slots[0].priceCents).toBe(3900);
      expect(observation).not.toHaveProperty("chronogolfClub");
    }
  });
  it("rejects invisible date controls, duplicate or malformed scripts, incomplete or indoor cards", async () => {
    for (const change of [
      () => document.querySelector("input")!.setAttribute("hidden",""),
      () => document.querySelector("input")!.setAttribute("inert",""),
      () => document.querySelector("input")!.setAttribute("aria-disabled","true"),
      () => Object.defineProperty(document.querySelector("input")!,"getClientRects",{value:() => []}),
      () => document.querySelector("#sheet")!.setAttribute("aria-busy","true"),
      () => document.querySelector("[data-testid]")!.append("Indoor Simulator"),
      () => document.querySelector("[title='Hole count']")!.remove(),
      () => document.querySelector("#__NEXT_DATA__")!.remove(),
      () => document.body.append(document.querySelector("#__NEXT_DATA__")!.cloneNode(true)),
      () => document.querySelector("#__NEXT_DATA__")!.setAttribute("src","https://other.example/data"),
      () => { document.querySelector("#__NEXT_DATA__")!.textContent = "invalid"; },
    ]) expect((await snapshot({setup:() => {render();change();}})).chronogolfClub).toBeUndefined();
  });
  it("checks club, URL, parser, status and slot scope when accepting evidence", async () => {
    const observation = await snapshot();
    expect(localReaderResultSchema.safeParse(observation).success).toBe(true);
    for (const change of [
      {courseKey:"chronogolf:other"}, {readerVersion:"chronogolf-rendered-v2"},
      {status:"READER_ERROR",slots:[]}, {status:"ACCESS_CHALLENGE",slots:[]},
      {pageUrl:job.bookingUrl+"&holes=18"}, {pageUrl:job.bookingUrl+"&coursesIds="+courses[0].uuid},
      {pageUrl:job.bookingUrl+"&date=2026-09-19"}, {pageUrl:job.bookingUrl.split("&")[0]},
      {pageUrl:job.bookingUrl.replace("09-19","09-20")}, {pageUrl:job.bookingUrl.replace("09-19","09-31")},
      {slots:[{...observation.slots[0], priceCents:3900}]}, {slots:[{...observation.slots[0], courseId:courses[0].uuid}]},
      ...[{clubId:0},{clubId:"42"},{extra:true},{courseIds:proof.courseIds.slice(1,2)},
        {courseIds:[...proof.courseIds].reverse()},{courseIds:[proof.courseIds[0],proof.courseIds[0]]},
        {courseIds:["bad",proof.courseIds[1]]}].map(patch => ({chronogolfClub:{...proof,...patch}})),
    ]) expect(localReaderResultSchema.safeParse({...observation,...change}).success).toBe(false);
  });
});
