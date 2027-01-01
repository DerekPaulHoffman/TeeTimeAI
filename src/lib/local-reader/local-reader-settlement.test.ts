import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";
import { getLocalReaderCourseRules, getLocalReaderJobUrl } from "./course-key";

type Snapshot = {
  status: "AVAILABLE" | "NO_AVAILABILITY" | "ACCESS_CHALLENGE" | "PAGE_MISMATCH" | "READER_ERROR" | "BOOKING_PAUSED";
  slots: unknown[];
};

type Reader = {
  prepareRenderedResults?: (documentRoot: Document, windowRoot: unknown) => Promise<void>;
  readSnapshot: (documentRoot: Document, pageUrl: string, job: unknown) => Snapshot;
};

type FixtureControl = {
  document: Document;
  location: URL;
};

const readerSource = readFileSync(
  resolve(process.cwd(), "tools/local-chrome-reader/tenfore-reader.js"),
  "utf8"
);
const contentSource = readFileSync(
  resolve(process.cwd(), "tools/local-chrome-reader/content.js"),
  "utf8"
);
const clockOrigin = Date.parse("2026-07-29T12:00:00.000Z");
const job = {
  bookingUrl: "https://fox.tenfore.golf/offline-fixture?date=2026-07-29",
  cardTextIncludes: [],
  courseKey: "tenfore:offline-fixture",
  courseName: "Offline reader fixture",
  players: 4,
  targetDate: "2026-07-29"
};

function card(id: string, capacity: string | null, time = "1:20 PM") {
  return `<div class="bg-white text-xl font-medium leading-none">
    <div class="text-2xl font-bold">${time}</div>
    <div id="${id}">${capacity === null ? "" : details(capacity)}</div>
    <div>Online Booking</div>
  </div>`;
}

function details(capacity = "1-4") {
  return `<span>18</span><span>${capacity}</span><span>$42.00</span>`;
}

async function runContent(options: {
  cards: string;
  calendar?: (doc: Document) => void;
  expectedClicks?: string[];
  cps?: boolean;
  prophet?: boolean;
  emptyText?: string;
  changeAtMs?: number;
  change?: (control: FixtureControl) => void;
  prepare?: (control: FixtureControl) => void;
  prepareDelayMs?: number;
}) {
  // Every case executes the full production content script, including its normal
  // storage lookup, readiness, preparation, parser call, and result submission.
  document.title = "Offline reader fixture";
  document.body.innerHTML = `
    <div class="filter-section" data-filter-key="selectedDate">
      <div class="filter-value">Jul 29, 2026</div>
    </div>
    ${options.cards}
    ${options.emptyText ?? ""}
  `;
  Object.defineProperty(document.body, "innerText", {
    configurable: true,
    get() {
      return this.textContent;
    }
  });
  const activeJob = options.prophet ? {
    ...job,
    courseName: "Simsbury Farms Golf Course",
    courseKey: "simsbury-farms",
    courseRules: getLocalReaderCourseRules("simsbury-farms"),
    bookingUrl: getLocalReaderJobUrl("simsbury-farms", job.targetDate, job.players)
  } : options.cps ? { ...job, courseKey: "cps:offline-fixture.cps.golf", bookingUrl: "https://offline-fixture.cps.golf/onlineresweb/search-teetime" } : job;
  const location = new URL(activeJob.bookingUrl);
  const control = { document, location };
  let clockMs = 0;
  let changeApplied = false;
  let timerId = 0;
  const events: { event: string; atMs: number }[] = [];
  const submissions: { snapshot: Snapshot; atMs: number }[] = [];
  let resolveResult!: (snapshot: Snapshot) => void;
  const submitted = new Promise<Snapshot>((resolveResultPromise) => {
    resolveResult = resolveResultPromise;
  });

  function advance(milliseconds: number) {
    clockMs += milliseconds;
    if (clockMs > 30_000) {
      throw new Error("Offline reader exceeded the bounded test clock");
    }
    if (!changeApplied && options.changeAtMs !== undefined && clockMs >= options.changeAtMs) {
      changeApplied = true;
      options.change?.(control);
    }
  }

  class ClockDate extends Date {
    constructor(value?: string | number) {
      super(value ?? clockOrigin + clockMs);
    }

    static now() {
      return clockOrigin + clockMs;
    }
  }

  const setTimeout = (callback: () => void, milliseconds = 0) => {
    advance(milliseconds);
    callback();
    return ++timerId;
  };
  const fetch = vi.fn(() => {
    throw new Error("Offline reader tests must not perform network requests");
  });
  const click = vi.fn();
  options.calendar?.(document);
  document.addEventListener("click", click);
  const context: Record<string, unknown> = {
    CSS: { escape: (value: string) => value },
    Date: ClockDate,
    HTMLSelectElement,
    URL,
    document,
    fetch,
    getComputedStyle: window.getComputedStyle.bind(window),
    location,
    setTimeout,
    window: { getComputedStyle: window.getComputedStyle.bind(window), setTimeout },
    chrome: {
      storage: {
        local: { get: async () => ({ pendingJobs: { "1": { job: activeJob } } }) }
      },
      runtime: {
        onMessage: { addListener: () => undefined },
        sendMessage: async (message: { type: string; result?: Snapshot }) => {
          if (message.type === "LOCAL_READER_IDENTIFY_TAB") return { tabId: 1 };
          if (message.type !== "LOCAL_READER_RESULT" || !message.result) {
            throw new Error("Unexpected offline reader message");
          }
          submissions.push({ snapshot: message.result, atMs: clockMs });
          resolveResult(message.result);
          return true;
        }
      }
    }
  };
  context.globalThis = context;
  const provider = options.prophet ? "prophet" : options.cps ? "cps" : null;
  runInNewContext(provider ? readFileSync(resolve(process.cwd(), `tools/local-chrome-reader/${provider}-reader.js`), "utf8") : readerSource, context);
  const reader = (options.prophet ? context.TeeTimeSpotProphetReader :
    options.cps ? context.TeeTimeSpotCpsReader : context.TeeTimeSpotTenForeReader) as Reader;
  const readSnapshot = reader.readSnapshot;
  reader.readSnapshot = (...args) => {
    events.push({ event: "snapshot", atMs: clockMs });
    return readSnapshot(...args);
  };
  if (options.prepare) {
    reader.prepareRenderedResults = async () => {
      events.push({ event: "prepare-start", atMs: clockMs });
      advance(options.prepareDelayMs ?? 0);
      options.prepare?.(control);
      events.push({ event: "prepare-complete", atMs: clockMs });
    };
  }

  try {
    runInNewContext(contentSource, context);
    const snapshot = await submitted;
    await Promise.resolve();
    expect(submissions).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(click.mock.calls.map(([event]) => event.target.className)).toEqual(options.expectedClicks ?? []);
    return { snapshot, submittedAtMs: submissions[0].atMs, events };
  } finally {
    document.removeEventListener("click", click);
  }
}

describe("rendered reader snapshot settlement", () => {
  it("stops before parsing a newly complete time when an access notice arrives during settlement",async()=>{
    const result=await runContent({cards:card("pending",null),changeAtMs:1250,change:({document})=>{
      document.getElementById("pending")!.innerHTML=details();
      document.body.insertAdjacentHTML("beforeend","<aside>Security verification</aside>");
    }});
    expect(result.submittedAtMs).toBe(1250);
    expect(result.snapshot).toMatchObject({status:"ACCESS_CHALLENGE",slots:[]});
    expect(result.events.some(e=>e.event==="snapshot" && e.atMs===1250)).toBe(false);
  });
  it.each(["fresh","stale"])("checks the compact TenFore picker against %s results", async mode=>{
    const result=await runContent({cards:"",calendar(doc) {
      doc.body.innerHTML='<nav class="breadcrumb"><a class="breadcrumb-link">Offline reader fixture</a></nav>'+
        '<button class="trigger" type="button"><span class="date-button">Jul 28, 2026</span></button>'+
        '<button type="button"><span class="date-button">12:00 AM</span></button> <button type="button" class="date-button">11:59 PM</button> <h3>NO TEE TIMES FOUND</h3>';
      doc.querySelector(".trigger")!.addEventListener("click",()=>{
        doc.body.insertAdjacentHTML("beforeend",'<div role="gridcell" class="dp__calendar_item" id="2026-07-29"><div class="dp__cell_inner dp__pointer">29</div></div>');
        doc.querySelector(".dp__pointer")!.addEventListener("click",()=>{
          doc.querySelector(".dp__calendar_item")!.remove();
          doc.querySelector(".date-button")!.textContent="Jul 29, 2026";
          if(mode==="fresh") doc.querySelector("h3")!.outerHTML="<h3>NO TEE TIMES FOUND</h3>";
        });
      });
    },expectedClicks:["trigger","dp__cell_inner dp__pointer"]});
    expect(result.snapshot.status,JSON.stringify(result.snapshot)).toBe(mode==="fresh"?"NO_AVAILABILITY":"READER_ERROR");
  });
  it.each(["correct", "neighbor", "unselected", "loading"])(
    "requires the selected Prophet day and visible empty notice (%s)", async (state) => {
      const { snapshot, submittedAtMs } = await runContent({
        prophet: true,
        cards: "",
        calendar(doc) {
          const dates = ["Monday July 27", "Tuesday July 28", "Wednesday July 29", "Thursday July 30"];
          const selected = state === "neighbor" ? 1 : state === "unselected" ? -1 : 2;
          doc.body.innerHTML = `
            <table><tr>${dates.map((label, i) =>
              `<td style="background-color:${i === selected ? "#337ab7" : "#999"}">${label}</td>`
            ).join("")}</tr></table>
            <div hidden><a class="teetime">8:20 AM 1-4 players 18 holes $40.00</a></div>
            <div>${state === "loading" ? "Loading" : "No tee times available, please try different criteria."}</div>
          `;
        }
      });
      if (state === "correct") {
        expect(snapshot).toMatchObject({ status: "NO_AVAILABILITY", slots: [] });
        expect(submittedAtMs).toBeGreaterThanOrEqual(5_000);
        expect(submittedAtMs).toBeLessThan(8_000);
      } else {
        expect(["PAGE_MISMATCH", "READER_ERROR"]).toContain(snapshot.status);
      }
    }
  );
  const grid = (time: string, spots = 4) => `<div class="results-grid">
    <div class="tee-time-card" role="button"><div class="tt-time">${time}</div>
      <span class="slots-icons" title="${spots} of 4 spots available"></span>
      <span class="holes-indicator" title="Supports 9 / 18 holes"></span>
      <span class="tt-price">$0.00</span></div></div>`;

  function calendar(doc: Document, mode: string) {
    const date = doc.querySelector(".filter-value")!;
    date.textContent = "Jul 28, 2026";
    doc.querySelector(".filter-section")!.addEventListener("click", () => {
      doc.body.insertAdjacentHTML("beforeend", `<div class="dropdown-panel">
        <div class="calendar-header"><span class="month-year">${mode === "wrong" ? "August" : "July"} 2026</span></div>
        <div class="calendar-grid"><button class="date-cell other-month">29</button>
          <button class="date-cell" ${mode === "disabled" ? "disabled" : ""}>29</button></div></div>`);
      doc.querySelector(".date-cell:not(.other-month)")!.addEventListener("click", () => {
        doc.querySelector(".dropdown-panel")!.remove();
        date.textContent = "Jul 29, 2026";
        if (mode !== "stale") doc.querySelector(".results-grid")!.outerHTML = grid("9:15 AM");
      });
    });
  }

  function verificationFrame(doc: Document, style = "", left = 100, attribute = 'title="reCAPTCHA challenge expires in two minutes"') {
    const wrapper = doc.createElement("div");
    wrapper.style.cssText = style;
    wrapper.innerHTML = `<iframe ${attribute}></iframe>`;
    doc.body.appendChild(wrapper);
    const frame = wrapper.querySelector("iframe")!;
    frame.getBoundingClientRect = () => new DOMRect(left, 60, 350, 400);
  }

  it.each([
    ["pause", "<div><h2>Call For Tee Time Availability</h2> <p>No online bookings available for this date. Call the pro shop for more information.</p></div>", 1000],
    ["empty sheet", "No tee times available", 1000],
    ["open slot", card("open", "1-4"), 250],
    ["incomplete slot", card("pending", null), 1250],
  ] as const)("stops when a visible verification frame covers a %s", async (_label, cards, changeAtMs) => {
    const result = await runContent({ cards, changeAtMs, change: ({ document }) => verificationFrame(document) });
    expect(result.snapshot).toMatchObject({ status: "ACCESS_CHALLENGE", slots: [] });
    expect(result.submittedAtMs).toBe(changeAtMs);
  });

  it("stops before selecting a date if an embedded prompt is already visible", async () => {
    const result = await runContent({ cards: "", calendar: doc => {
      doc.querySelector(".filter-value")!.textContent = "Jul 28, 2026";
      verificationFrame(doc, "", 20, 'src="/recaptcha/enterprise/bframe"');
    } });
    expect(result.snapshot).toMatchObject({ status: "ACCESS_CHALLENGE", slots: [] });
    expect(result.submittedAtMs).toBe(0);
  });

  it("distinguishes a badge and hidden or offscreen frames from a challenge", async () => {
    const result = await runContent({ cards: card("open", "1-4"), calendar: doc => {
      verificationFrame(doc, "", 20, 'title="reCAPTCHA" src="/recaptcha/enterprise/anchor"');
      verificationFrame(doc, "display:none");
      verificationFrame(doc, "visibility:hidden");
      verificationFrame(doc, "opacity:0");
      verificationFrame(doc, "", -500);
    } });
    expect(result.snapshot.status).toBe("AVAILABLE");
    expect(result.snapshot.slots).toHaveLength(1);
  });

  it("submits a dated pause after the notice settles without waiting for tee time cards", async () => {
    const result = await runContent({
      cards: "",
      emptyText: "<div><h2>Call For Tee Time Availability</h2> <p>No online bookings available for this date. Call the pro shop for more information.</p></div>"
    });
    expect(result.snapshot).toMatchObject({ status: "BOOKING_PAUSED", slots: [] });
    expect(result.submittedAtMs).toBe(5_000);
  });

  it("uses only the exact date filter and replaces yesterday's inventory before reading the new grid", async () => {
    const result = await runContent({ cards: grid("1:15 PM"), calendar: doc => calendar(doc, "fresh"),
      expectedClicks: ["filter-section", "date-cell"] });
    expect(result.snapshot).toMatchObject({ status: "AVAILABLE", slots: [{ startsAtLocal: "2026-07-29T09:15:00",
      availableSpots: 4, holes: [9, 18], priceCents: null }] });
  });
  it.each(["wrong", "disabled", "stale"])("rejects a %s calendar without touching any booking controls", async mode => {
    const result = await runContent({ cards: grid("1:15 PM"), calendar: doc => calendar(doc, mode),
      expectedClicks: mode === "stale" ? ["filter-section", "date-cell"] : ["filter-section"] });
    expect(result.snapshot.status).toBe("READER_ERROR");
  });
  it("ignores insufficient capacity and rejects missing grid details", async () => {
    expect((await runContent({ cards: grid("2:05 PM", 3) })).snapshot.status).toBe("NO_AVAILABILITY");
    const jobReader: Record<string, unknown> = { URL };
    document.body.innerHTML = '<div class="filter-section" data-filter-key="selectedDate"><div class="filter-value">Jul 29, 2026</div></div>' +
      grid("2:05 PM").replace("4 of 4 spots available", "");
    runInNewContext(readerSource, jobReader);
    expect((jobReader.TeeTimeSpotTenForeReader as Reader).readSnapshot(document, job.bookingUrl, job).status).toBe("READER_ERROR");
  });
  it("reports the CPS visitor challenge before touching player or date controls", async () => {
    const result = await runContent({ cps: true, cards: "<h1>Security check · Verifying</h1> <p>We sometimes confirm a visitor is human.</p> <button class='mat-button-toggle-button' name='fontStyle'>4</button>" });
    expect(result.snapshot.status).toBe("ACCESS_CHALLENGE");
    expect(result.submittedAtMs).toBe(0);
  });
  it("keeps the existing fast path when all card details are already valid", async () => {
    const result = await runContent({ cards: card("ready", "1-4") });

    expect(result.submittedAtMs).toBe(750);
    expect(result.snapshot.status).toBe("AVAILABLE");
    expect(result.snapshot.slots).toHaveLength(1);
  });

  it.each([
    { label: "all details pending", initial: "", expectedSlots: 1 },
    { label: "a qualified card and pending details", initial: card("ready", "1-4", "2:10 PM"), expectedSlots: 2 },
    { label: "an unqualified card and pending details", initial: card("ready", "1-2", "2:10 PM"), expectedSlots: 1 }
  ])("waits for $label without treating a stable label count as complete", async ({ initial, expectedSlots }) => {
    const result = await runContent({
      cards: initial + card("pending", null),
      changeAtMs: 2_000,
      change: ({ document }) => {
        document.getElementById("pending")!.innerHTML = details();
      }
    });

    expect(result.submittedAtMs).toBe(2_000);
    expect(result.snapshot.status).toBe("AVAILABLE");
    expect(result.snapshot.slots).toHaveLength(expectedSlots);
  });

  it.each([
    { label: "all malformed", initial: "" },
    { label: "qualified plus malformed", initial: card("ready", "1-4", "2:10 PM") },
    { label: "unqualified plus malformed", initial: card("ready", "1-2", "2:10 PM") }
  ])("retains READER_ERROR at the absolute deadline for $label cards", async ({ initial }) => {
    const result = await runContent({ cards: initial + card("pending", null) });

    expect(result.submittedAtMs).toBe(25_000);
    expect(result.snapshot.status).toBe("READER_ERROR");
    expect(result.snapshot.slots).toEqual([]);
  });

  it.each([
    {
      label: "route",
      expectedStatus: "PAGE_MISMATCH",
      change: ({ location }: FixtureControl) => { location.pathname = "/unsupported-route"; }
    },
    {
      label: "date",
      expectedStatus: "PAGE_MISMATCH",
      change: ({ document }: FixtureControl) => {
        document.querySelector(".filter-value")!.textContent = "Jul 30, 2026";
      }
    },
    {
      label: "challenge",
      expectedStatus: "ACCESS_CHALLENGE",
      change: ({ document }: FixtureControl) => {
        document.body.insertAdjacentHTML("beforeend", "<aside>Verify you are human</aside>");
      }
    }
  ])("terminates fail-closed when the $label changes during passive settlement", async ({ change, expectedStatus }) => {
    const result = await runContent({
      cards: card("pending", null),
      changeAtMs: 1_250,
      change
    });

    expect(result.submittedAtMs).toBe(1_250);
    expect(result.snapshot.status).toBe(expectedStatus);
    expect(result.snapshot.slots).toEqual([]);
  });

  it.each(["", "We couldn't load tee times. Please try again.", "No tee times. Please try again."])(
    "never confirms an empty calendar from a blank or failed TenFore read %#", async emptyText => {
      const result = await runContent({ cards: "", emptyText });
      expect(result.submittedAtMs).toBe(25_000);
      expect(result.snapshot.status).toBe("READER_ERROR");
      expect(result.snapshot.slots).toEqual([]);
    });

  it("preserves the existing explicit empty-state wait", async () => {
    const result = await runContent({ cards: "", emptyText: "<p>No tee times available</p>" });

    expect(result.submittedAtMs).toBe(5_000);
    expect(result.snapshot.status).toBe("NO_AVAILABILITY");
    expect(result.snapshot.slots).toEqual([]);
  });

  it("runs the existing preparation hook before the first snapshot", async () => {
    const result = await runContent({
      cards: card("pending", null),
      prepare: ({ document }) => {
        document.getElementById("pending")!.innerHTML = details();
      }
    });

    expect(result.events).toEqual([
      { event: "prepare-start", atMs: 750 },
      { event: "prepare-complete", atMs: 750 },
      { event: "snapshot", atMs: 750 }
    ]);
    expect(result.snapshot.status).toBe("AVAILABLE");
    expect(result.snapshot.slots).toHaveLength(1);
  });

  it("does not restart the absolute deadline after preparation", async () => {
    const result = await runContent({
      cards: card("pending", null),
      prepare: () => undefined,
      prepareDelayMs: 10_000
    });

    expect(result.submittedAtMs).toBe(25_000);
    expect(result.events[0]).toEqual({ event: "prepare-start", atMs: 750 });
    expect(result.events[1]).toEqual({ event: "prepare-complete", atMs: 10_750 });
    expect(result.events.filter(({ event }) => event === "prepare-start")).toHaveLength(1);
    expect(result.snapshot.status).toBe("READER_ERROR");
    expect(result.snapshot.slots).toEqual([]);
  });
});
