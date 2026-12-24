import { describe, expect, it } from "vitest";
import {
  inspectionResponse,
  prepareReport,
  property,
  ranked,
  recordInspection,
  reportSchema
} from "./pages";

const date = "2026-12-24";
const now = Date.parse(date + "T13:00:00Z");
const entries = ["courses/one", "courses/two", "locations/ct", "courses/other"].map((path) => ({
  url: property + path
}));
const neutral = {
  verdict: "NEUTRAL",
  coverageState: "Crawled - currently not indexed",
  lastCrawlTime: "2026-12-16T00:00:00Z"
};

describe("Google coverage decisions", () => {
  it("prioritizes losses, updates and search traffic and drops removed URLs", () => {
    const old = prepareReport(entries, date);
    recordInspection(old.pages[0], { indexStatusResult: { verdict: "PASS" } }, now - 86400000);
    const report = prepareReport([...entries.slice(0, 3), entries[0]], date, old);
    for (const p of report.pages) {
      recordInspection(p, { indexStatusResult: neutral }, now);
      if (p.url === entries[1].url) {
        p.modified = now;
        p.performance = { impressions: 25, clicks: 3 };
      }
    }
    const list = ranked(reportSchema.parse(report), now);
    expect(list.map((p) => p.url)).toEqual(entries.slice(0, 3).map((p) => p.url));
    expect(list[0].reasons).toContain("Previously indexed");
    expect(list[1].reasons).toEqual(["Updated since crawl", "Recent impressions", "Recent clicks"]);
    expect(list[2].reasons).toContain("Discovery page");
    expect(list.every((p) => p.state === "candidate")).toBe(true);
    expect(ranked(report, now + 2 * 86400000).every((p) => p.state === "waiting")).toBe(true);
    expect(ranked(prepareReport(entries, date, report), now).every((p) => p.state === "waiting")).toBe(
      true
    );
  });
  it.each([
    [{ verdict: "PASS" }, "indexed"],
    [{ verdict: "FAIL" }, "fix"],
    [{ coverageState: "Discovered – currently not indexed" }, "candidate"],
    [{ coverageState: "URL is unknown to Google" }, "candidate"],
    [{ coverageState: "Page with redirect" }, "fix"],
    [{ coverageState: "Duplicate without user-selected canonical" }, "fix"],
    [{ coverageState: "Unfamiliar status" }, "review"],
    [{ robotsTxtState: "DISALLOWED" }, "fix"],
    [{ indexingState: "BLOCKED_BY_META_TAG" }, "fix"],
    [{ pageFetchState: "SOFT_404" }, "fix"],
    [{ googleCanonical: property }, "fix"],
    [{ userCanonical: property + "other", verdict: "PASS" }, "fix"]
  ] as const)("classifies %j as %s", (status, expected) => {
    const report = prepareReport(entries, date);
    recordInspection(report.pages[0], { indexStatusResult: { ...neutral, ...status } }, now);
    expect(report.pages[0].result?.state).toBe(expected);
  });
  it("rejects outside URLs and unsafe Google links", () => {
    for (const url of [
      "https://teetimespot.com.fake/",
      "https://other.com/",
      property + "?key=x",
      property + "#fragment"
    ]) {
      expect(() => prepareReport([{ url }], date)).toThrow();
    }
    expect(() =>
      inspectionResponse.parse({
        inspectionResult: { inspectionResultLink: "javascript:alert(1)", indexStatusResult: neutral }
      })
    ).toThrow();
    expect(() => inspectionResponse.parse({ inspectionResult: {} })).toThrow();
  });
});
