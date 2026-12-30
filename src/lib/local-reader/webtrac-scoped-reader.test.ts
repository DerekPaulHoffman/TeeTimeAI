// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { getLocalReaderJobUrl } from "./course-key";

const source = ["webtrac-reader.js", "content.js"]
  .map(file => readFileSync("tools/local-chrome-reader/" + file, "utf8")).join("\n");
const courseKey = "webtrac:nmalbuquerqueweb.myvscloud.com";
const base = "https://nmalbuquerqueweb.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=45040&numberofholes=9";
const date = "2026-12-31";
const url = getLocalReaderJobUrl(courseKey, date, 2, base);
const navigation = { entryType: "navigation", name: url, responseStatus: 403, redirectCount: 0 };
const selector = '<select name="secondarycode"><option value="45040">Puerto Del Sol</option></select>' +
  '<button id="secondarycode_vm_1_button">Puerto Del Sol</button>';
const empty = "Your search did not return any matching results. Please try changing some of your filter settings and search again.";
const page = '<form id="grwebsearch"><h1 id="grwebsearch_nextgenheader">Tee Time Search</h1>' +
  '<div id="grwebsearch_nextgengroup1"><dialog class="filters-dialog" aria-label="Search Filters">' +
  '<button id="begindate_vm_1_button">12/31/2026</button><input id="begintime_vm_1_input" value="12:00 am">' +
  '<button id="numberofplayers_vm_1_button">2</button><button id="numberofholes_vm_1_button">9 Holes</button>' +
  selector + '</dialog></div><div id="grwebsearch_nextgenfilterresultsgroup">' +
  '<h2>Filter Your Search</h2><p>' + empty + '</p><button>Search Now</button></div></form>';

type Snapshot = {status: string; pageTitle: string; pageUrl: string; slots: unknown[]};
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document.body, "innerText");
  document.body.innerHTML = "";
  document.title = "";
});

// Run the packaged wait loop too. Calling readSnapshot directly misses a timeout
// when the browser omits the applied search criteria from visible body text.
async function run(html: string, {targetDate = date, entries = [] as unknown[], title = "Tee Time Search"} = {}) {
  vi.useFakeTimers();
  const click = vi.spyOn(HTMLElement.prototype, "click");
  const job = { courseKey, courseName: "Puerto del Sol Golf Course and Learning Center",
    bookingUrl: getLocalReaderJobUrl(courseKey, targetDate, 2, base), targetDate, players: 2,
    cardTextIncludes: [], requiredCapability: { key: "WEBTRAC_RENDERED", parserVersion: 1 } };
  document.title = title;
  document.body.innerHTML = html;
  const rendered = document.body.cloneNode(true) as HTMLElement;
  rendered.querySelectorAll("dialog:not([open]),[hidden]").forEach(node => node.remove());
  Object.defineProperty(document.body, "innerText", {configurable: true, value: rendered.textContent});
  vi.spyOn(window, "performance", "get").mockReturnValue({
    getEntriesByType: (kind: string) => kind === "navigation" ? entries : []
  } as unknown as Performance);
  const results: Snapshot[] = [];
  runInNewContext(source, {
    document, window, URL, Date, location: new URL(job.bookingUrl), setTimeout, clearTimeout,
    chrome: { storage: { local: { get: async () => ({ pendingJobs: { 1: { job } } }) } },
      runtime: { onMessage: { addListener: () => {} },
        sendMessage: async (message: {type: string; result: Snapshot}) => {
          if (message.type === "LOCAL_READER_IDENTIFY_TAB") return {tabId: 1};
          if (message.type === "LOCAL_READER_RESULT") results.push(message.result);
        } } }
  });
  await vi.advanceTimersByTimeAsync(26_000);
  expect(click).not.toHaveBeenCalled();
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({pageUrl: job.bookingUrl, slots: []});
  return results[0];
}

it.each([[date, "12/31/2026"], ["2027-01-01", "01/01/2027"]])(
  "confirms a completed empty scoped search with collapsed filters on %s", async (targetDate, label) => {
    const result = await run(page.replace("12/31/2026", label), {targetDate});
    expect(result.status).toBe("NO_AVAILABILITY");
  });

it.each([
  ["no selected course", page.replace(selector, "")],
  ["different code", page.replace('value="45040"', 'value="45041"')],
  ["different course name", page.replaceAll("Puerto Del Sol", "Another Course")],
  ["wrong day", page.replace("12/31/2026", "12/30/2026")],
  ["ambiguous date", page + '<button id="begindate_vm_2_button">12/31/2026</button>'],
  ["different round", page.replace("9 Holes", "18 Holes")],
  ["different party", page.replace(">2<", ">3<")],
  ["different start time", page.replace("12:00 am", "12:00 pm")],
  ["busy results", page.replace('id="grwebsearch_nextgenfilterresultsgroup"', '$& aria-busy="true"')],
  ["hidden results", page.replace('id="grwebsearch_nextgenfilterresultsgroup"', '$& hidden')],
  ["stale rows", page + '<table><tr><td data-title="Date">12/30/2026</td></tr></table>'],
  ["unfinished results", page.replace(empty, "Loading...")],
])("keeps a scoped search unverified with %s", async (_, html) => {
  expect(["PAGE_MISMATCH", "READER_ERROR"]).toContain((await run(html)).status);
});

it("reports an exact direct navigation denial without exposing provider details", async () => {
  expect(await run("<p>Private request ID</p>", {entries: [navigation]})).toMatchObject({
    status: "ACCESS_CHALLENGE", pageTitle: "Reader error: The public course search returned HTTP 403."
  });
});

it.each(["Access denied", "Verify you are human", "Security verification"])(
  "reports a visible %s notice without exposing provider details", async notice => {
    expect(await run("<p>" + notice + " - private request ID</p>")).toMatchObject({
      status: "ACCESS_CHALLENGE", pageTitle: "Reader error: The public course search displayed an access challenge."
    });
  });

it("recognizes a challenge title without preserving the original title", async () => {
  expect(await run("<p>Loading...</p>", {title: "Access denied - private request ID"})).toMatchObject({
    status: "ACCESS_CHALLENGE", pageTitle: "Reader error: The public course search displayed an access challenge."
  });
});

it.each([
  ["absent controls", []],
  ["redirected denial", [{...navigation, redirectCount: 1}]],
  ["another search", [{...navigation, name: url.replace("45040", "45041")}]],
  ["subresource", [{...navigation, entryType: "resource"}]],
  ["unknown status", [{...navigation, responseStatus: 0}]],
  ["service outage", [{...navigation, responseStatus: 503}]],
])("does not infer a challenge or an empty calendar from %s", async (_, entries) => {
  const result = await run("<p>Loading...</p>", {entries});
  expect(["READER_ERROR", "PAGE_MISMATCH"]).toContain(result.status);
});
