// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const source = (file: string) => readFileSync("tools/local-chrome-reader/" + file, "utf8");
const ignore = { addListener: () => {} };
const context = {
  URL, chrome: { runtime: { onInstalled: ignore, onStartup: ignore, onMessage: ignore },
    tabs: { onUpdated: ignore }, alarms: { onAlarm: ignore } },
  importScripts(...files: string[]) {
    for (const file of files) runInNewContext(source(file), context);
  }
};
type Snapshot = { status: string; slots: unknown[] };
const { allowed, reader } = runInNewContext(source("background.js") +
  "\n({allowed:isAllowlistedJob,reader:TeeTimeSpotWebTracReader})", context) as {
  allowed: (job: unknown) => boolean;
  reader: {
    isAllowedPageUrl: (job: unknown, url: string) => boolean;
    revealAppliedCriteria: (doc: Document, url: string, job: unknown) => boolean;
    readSnapshot: (doc: Document, url: string, job: unknown) => Snapshot;
  };
};
const base = "https://ctgreenwichweb.myvscloud.com/webtrac/web/search.html?Action=Start&begindate=07%2F31%2F2026" +
  "&begintime=12%3A00+am&display=Detail&grwebsearch_buttonsearch=yes&module=GR&numberofplayers=2&page=1&search=yes";
const design = "&interfaceparameter=WebTrac_2&webscreendesign=webtrac+golf+design+2";
const job = {
  courseKey: "webtrac:ctgreenwichweb.myvscloud.com", courseName: "Griffith E Harris Golf Course",
  bookingUrl: base + design, targetDate: "2026-07-31", players: 2, cardTextIncludes: [],
  requiredCapability: { key: "WEBTRAC_RENDERED", parserVersion: 2 }
};
const title = "Non-Member Tee Time Search - Greenwich, CT";
const filters = '<h1 id="grwebsearch_nextgenheader">Non-Member Tee Time Search</h1><button id="begindate_vm_3_button">07/31/2026</button>' +
  '<button id="numberofplayers_vm_1_button">2</button><input id="begintime_vm_4_input" value="12:00 am">';
const empty = "Your search did not return any matching results. Please try changing some of your filter settings and search again.";
const markup = (body: string) => filters + '<div id="grwebsearch_nextgenfilterresultsgroup">' +
  '<h2>Filter Your Search</h2>' + body + '<button>Search Now</button></div>';
const noRows = markup("<p>" + empty + "</p>");
const row = '<tr><td data-title="Course">Griffith E Harris Golf Course</td><td data-title="Time">8:10 am</td>' +
  '<td data-title="Date">07/31/2026</td><td data-title="Holes">18 (Front)</td>' +
  '<td data-title="Open Slots">3</td><td data-title="Item Action"><button>Add To Cart</button></td></tr>';

function read(html: string, pageTitle = title) {
  document.title = pageTitle;
  document.body.innerHTML = html;
  return reader.readSnapshot(document, job.bookingUrl, job);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.title = "";
});

it("keeps the exact public interface on both sides of the signed handoff", () => {
  const legacy = { ...job, bookingUrl: base, requiredCapability: { ...job.requiredCapability, parserVersion: 1 } };
  expect(allowed(job)).toBe(true);
  expect(allowed(legacy)).toBe(true);
  expect(allowed({ ...legacy, bookingUrl: base + "&secondarycode=2&numberofholes=18" })).toBe(true);
  expect(allowed({ ...job, requiredCapability: legacy.requiredCapability })).toBe(false);
  expect(reader.isAllowedPageUrl(legacy, job.bookingUrl)).toBe(false);
  expect(reader.isAllowedPageUrl(job, base)).toBe(false);
  expect(reader.isAllowedPageUrl(job, base + design.replaceAll("+", "%20"))).toBe(true);
  for (const bookingUrl of [
    base + "&interfaceparameter=WebTrac_2", base + "&webscreendesign=webtrac+golf+design+2",
    job.bookingUrl.replace("WebTrac_2", "WebTrac_1"), job.bookingUrl.replace("WebTrac_2", "webtrac_2"),
    job.bookingUrl.replace("design+2", "Design+2"), job.bookingUrl + "&interfaceparameter=WebTrac_2",
    job.bookingUrl + "&secondarycode=1&numberofholes=18", job.bookingUrl + "&session=private",
    job.bookingUrl.replace("07%2F31", "07%2F30"), job.bookingUrl.replace("players=2", "players=3"),
    job.bookingUrl.replace("greenwich", "other"), job.bookingUrl.replace(".com/", ".com:444/"),
    job.bookingUrl.replace("search.html", "cart.html"), job.bookingUrl + "#other"
  ]) {
    expect(allowed({ ...job, bookingUrl }), bookingUrl).toBe(false);
    expect(reader.isAllowedPageUrl(job, bookingUrl), bookingUrl).toBe(false);
  }
});

it("requires the public heading, matching municipality, exact visible filters and completed empty search", () => {
  const html = noRows;
  expect(read(html)).toMatchObject({ status: "NO_AVAILABILITY", pageTitle: title, slots: [], readerVersion: "webtrac-rendered-v2" });
  for (const wrong of ["Member Tee Time Search - Greenwich, CT", title.replace("CT", "NY"), title.replace("Greenwich", "Other")])
    expect(read(html, wrong).status).toBe("PAGE_MISMATCH");
  for (const invalid of [
    html.replace("Non-Member", "Member"), html.replace("<h1 ", "<h1 hidden "),
    html.replace("grwebsearch_nextgenheader", "other"), html.replace("<p>", "<p hidden>"),
    html + "<h2>Member Tee Time Search</h2>", html.replace("07/31", "08/01"),
    html.replace(">2<", ">1<"), html.replace("12:00 am", "12:00 pm"),
    html.replace("<input", "<input hidden"), html.replace("<button", '<button style="display:none"'),
    html.replace("<div", '<div aria-hidden="true"'), html + filters,
    markup("<p>Your search did not return any matching results.</p>"), markup(empty),
    html.replace("</p>", "</p><p>Still loading.</p>"), html.replace("</p>", "</p><p>" + empty + "</p>"),
    html + "<table>" + row + "</table>", markup(empty + "<table>" + row + "</table>")
  ]) expect(read(invalid).status, invalid).toBe("PAGE_MISMATCH");
  expect(read(html + "<p>Security verification</p>").status).toBe("ACCESS_CHALLENGE");
});

it("requires a complete, single-venue table and never actuates an action", () => {
  const click = vi.spyOn(HTMLElement.prototype, "click");
  const table = (rows: string) => markup("<table>" + rows + "</table>");
  const closed = row.replace("Add To Cart", "Unavailable").replace("8:10", "8:20");
  expect(read(table(row + closed))).toMatchObject({
    status: "AVAILABLE", slots: [{ startsAtLocal: "2026-07-31T08:10:00", availableSpots: 3, holes: [18] }]
  });
  expect(read(table(closed))).toMatchObject({ status: "NO_AVAILABILITY", slots: [] });
  expect(read(table(row).replace(">2<", ">1<")).status).toBe("PAGE_MISMATCH");
  for (const invalid of [
    row.replace(" Harris", ""), row.replace(" Golf Course", ""), row.replace("07/31", "07/30"),
    row.replace("8:10", "13:66"), row.replace(">3<", ">3+<"), row.replace("18 (Front)", "9 or 18"),
    row.replace("Add To Cart", "Check"), row.replace("<button", "<button disabled"),
    row.replace("Item Action", "Other"), row.replace("<tr>", "<tr hidden>"),
    row.replace("</tr>", '<td data-title="Course">Something else</td></tr>')
  ]) {
    const result = read(table(row + invalid));
    expect(["PAGE_MISMATCH", "READER_ERROR"]).toContain(result.status);
    expect(result.slots).toEqual([]);
  }
  expect(click).not.toHaveBeenCalled();
});

const toggleHTML = '<button class="collapse-icon filter-button" type="button" aria-haspopup="dialog">Show Tee Time Search Criteria \n4\n applied</button>';
const compact = '<form id="grwebsearch"><div id="grwebsearch_nextgengroup1">' + toggleHTML +
  '<dialog class="filters-dialog" aria-label="Search Filters">' + filters.slice(filters.indexOf("<button")) +
  '<button type="submit">Search</button></dialog></div>' + noRows.replace(filters, filters.slice(0,filters.indexOf("<button"))) + '</form>';

it("will not reveal an ambiguous, disabled, transactional or wrong-town control", () => {
  const click = vi.spyOn(HTMLElement.prototype, "click");
  for (const bad of [
    compact.replace('type="button"','type="submit"'),compact.replace("Show Tee Time Search Criteria","Add To Cart"),
    compact.replace("filter-button","search-button"),compact.replace('type="button"','type="button" disabled'),
    compact.replace('type="button"','type="button" formaction="/submit"'),compact.replace("4\n applied",""),
    compact.replace("Non-Member","Member"),compact.replace("Search Filters","Shopping Cart"),
    compact + toggleHTML,compact + "<p>Access denied</p>",compact + "<p>Verify you are human</p>",
  ]) {
    read(bad);
    expect(reader.revealAppliedCriteria(document,job.bookingUrl,job),bad).toBe(false);
  }
  read(compact,"Non-Member Tee Time Search - Windsor, CT");
  expect(reader.revealAppliedCriteria(document,job.bookingUrl,job)).toBe(false);
  read(compact);
  expect(reader.revealAppliedCriteria(document,base,job)).toBe(false);
  expect(click).not.toHaveBeenCalled();
});

async function runPackaged(html: string, expand = false, pageTitle = title) {
  vi.useFakeTimers();
  const click = vi.spyOn(HTMLElement.prototype, "click");
  document.title = pageTitle;
  document.body.innerHTML = html;
  const toggle = document.querySelector("button.filter-button");
  if (expand) toggle?.addEventListener("click", () => document.querySelector("dialog")!.setAttribute("open",""));
  const results: Snapshot[] = [];
  runInNewContext(source("webtrac-reader.js") + "\n" + source("content.js"), {
    document, window, URL, Date, location: new URL(job.bookingUrl), setTimeout, clearTimeout,
    chrome: { storage: { local: { get: async () => ({ pendingJobs: { 1: { job } } }) } },
      runtime: { onMessage: ignore, sendMessage: async (message: { type: string; result: Snapshot }) => {
        if (message.type === "LOCAL_READER_IDENTIFY_TAB") return { tabId: 1 };
        if (message.type === "LOCAL_READER_RESULT") results.push(message.result);
      } } }
  });
  await vi.advanceTimersByTimeAsync(250);
  const immediate = results.length;
  await vi.advanceTimersByTimeAsync(25_750);
  return {click,toggle,results,immediate};
}

const denied = "Reader error: The public town search returned HTTP 403.";
const challenge = "Reader error: The public town search displayed an access challenge.";
const navigation = {entryType:"navigation",name:job.bookingUrl,responseStatus:403,redirectCount:0};
function useTiming(entries: unknown[]) {
  const getEntriesByType = vi.fn((kind: string) => kind === "navigation" ? entries : []);
  vi.spyOn(window,"performance","get").mockReturnValue({getEntriesByType} as unknown as Performance);
  return getEntriesByType;
}

it.each([
  ["Access Denied - private title", "Forbidden"],
  ["Just a moment...", "private text"],
  ["private title", "Access denied - private text"],
  ["private title", "Verify you are human"],
  [title, compact+"<p>Security verification</p>"],
])("reports explicit nonmember notices before waiting for a date (%s)", async (pageTitle, html) => {
  const {click,results,immediate} = await runPackaged(html,false,pageTitle);
  expect(immediate).toBe(1);
  expect(click).not.toHaveBeenCalled();
  expect(results).toEqual([{courseKey:job.courseKey,observedAt:expect.any(String),readerVersion:"webtrac-rendered-v2",
    status:"ACCESS_CHALLENGE",pageUrl:job.bookingUrl,pageTitle:challenge,slots:[]}]);
  expect(read(html,pageTitle)).toMatchObject({status:"ACCESS_CHALLENGE",pageTitle:challenge});
});

it("recognizes an exact 403 before a date or controls appear and emits a fixed diagnostic", async () => {
  const entries = useTiming([navigation]);
  const {click,results,immediate} = await runPackaged("<p>private text</p>",false,"private title");
  expect(immediate).toBe(1);
  expect(click).not.toHaveBeenCalled();
  expect(results).toEqual([{courseKey:job.courseKey,observedAt:expect.any(String),readerVersion:"webtrac-rendered-v2",
    status:"ACCESS_CHALLENGE",pageUrl:job.bookingUrl,pageTitle:denied,slots:[]}]);
  expect(read(noRows)).toMatchObject({status:"ACCESS_CHALLENGE",pageTitle:denied,slots:[]});
  read(compact);
  expect(reader.revealAppliedCriteria(document,job.bookingUrl,job)).toBe(false);
  const legacy = {...job,bookingUrl:base};
  entries.mockReturnValue([{...navigation,name:base}]);
  document.title = "Access denied";
  expect(reader.readSnapshot(document,base,legacy).status).not.toBe("ACCESS_CHALLENGE");
});

it("ignores redirects, subresources, ambiguous or inaccessible timing, and URL differences", () => {
  const entries = useTiming([]);
  for(const rows of [[navigation,navigation],[{...navigation,redirectCount:1}],[{...navigation,entryType:"resource"}],
    [{...navigation,name:base}],[{...navigation,name:job.bookingUrl+"&token=secret"}],
    [{...navigation,responseStatus:0}],[{...navigation,responseStatus:200}],[{...navigation,responseStatus:503}],[]]) {
    entries.mockReturnValue(rows);
    expect(read(noRows).status).toBe("NO_AVAILABILITY");
  }
  entries.mockReturnValue([navigation]);
  expect(reader.readSnapshot(document,base+design.replaceAll("+","%20"),job).status).toBe("NO_AVAILABILITY");
  entries.mockImplementation(()=>{ throw Error("Timing disabled"); });
  expect(read(noRows).status).toBe("NO_AVAILABILITY");
  expect(read(noRows,"private title")).toMatchObject({status:"PAGE_MISMATCH",pageTitle:expect.not.stringContaining("private")});
  expect(read(noRows,"Access denied")).toMatchObject({status:"ACCESS_CHALLENGE",pageTitle:challenge});
});

it("does not infer blocked access from a missing town title or day alone", async () => {
  const {results,immediate} = await runPackaged("<p>Loading</p>",false,"private title");
  expect(immediate).toBe(0);
  expect(results).toMatchObject([{status:"READER_ERROR",pageTitle:"Reader error: The public town search page did not appear.",
    pageUrl:job.bookingUrl,slots:[]}]);
});

it("passes a settled empty public search through the packaged reader without changing filters", async () => {
  const {click,results}=await runPackaged(noRows);
  expect(results, JSON.stringify(results)).toMatchObject([{ status: "NO_AVAILABILITY", pageUrl: job.bookingUrl, slots: [] }]);
  expect(click).not.toHaveBeenCalled();
});

it("reveals the compact town criteria once, then verifies the visible filters and the empty result", async () => {
  const {click,toggle,results}=await runPackaged(compact,true);
  expect(click.mock.contexts).toEqual([toggle]);
  expect(results).toMatchObject([{ status:"NO_AVAILABILITY", pageUrl:job.bookingUrl, slots:[] }]);
});

it("does not repeat an ineffective toggle or accept hidden values", async () => {
  const {click,toggle,results}=await runPackaged(compact);
  expect(click.mock.contexts).toEqual([toggle]);
  expect(results).toMatchObject([{status:"READER_ERROR",slots:[],pageTitle:expect.stringContaining("after opening")}]);
});

it("does not accept a different party in a realigned dialog", async () => {
  const {click,toggle,results}=await runPackaged(compact.replace(">2<",">4<"),true);
  expect(click.mock.contexts).toEqual([toggle]);
  expect(results).toMatchObject([{status:"PAGE_MISMATCH",slots:[]}]);
});
