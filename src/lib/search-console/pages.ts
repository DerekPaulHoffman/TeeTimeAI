import { z } from "zod";

export const property = "https://teetimespot.com/";
const day = 86_400_000;

const pageUrl = z
  .string()
  .refine(
    (value) => value.startsWith(property) && !/[?#\\\s]/.test(value) && new URL(value).href === value
  );
const inspectionLink = z.string().startsWith("https://search.google.com/search-console/");
export const inspectionResponse = z.object({
  inspectionResult: z.object({
    inspectionResultLink: inspectionLink.optional(),
    indexStatusResult: z.object({
      verdict: z.string(),
      coverageState: z.string().max(500).optional(),
      robotsTxtState: z.string().optional(),
      indexingState: z.string().optional(),
      pageFetchState: z.string().optional(),
      lastCrawlTime: z.iso.datetime({ offset: true }).optional(),
      googleCanonical: z.string().optional(),
      userCanonical: z.string().optional()
    })
  })
});
type Inspection = z.infer<typeof inspectionResponse>["inspectionResult"];

const result = z.object({
  state: z.enum(["indexed", "candidate", "fix", "review"]),
  reason: z.string(),
  checked: z.number(),
  crawl: z.number().nullable(),
  link: inspectionLink.optional()
});
const performance = z.object({ clicks: z.number(), impressions: z.number() });
const page = z.object({
  url: pageUrl,
  modified: z.number().nullable(),
  performance: performance.nullable(),
  result: result.nullable(),
  lost: z.boolean(),
  attempted: z.boolean()
});
export type Page = z.infer<typeof page>;
export const reportSchema = z.object({
  date: z.string(),
  pages: z.array(page),
  reserved: z.number().int().nonnegative(),
  analytics: z.enum(["pending", "unavailable", "ready"]),
  issue: z.enum(["quota", "identity", "access", "temporary", "limit"]).nullable()
});
export type Report = z.infer<typeof reportSchema>;

export function prepareReport(
  entries: { url: string; lastModified?: string | Date }[],
  date: string,
  previous?: Report
): Report {
  const history = new Map(previous?.pages.map((p) => [p.url, p]));
  const pages: Page[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const url = pageUrl.parse(entry.url);
    if (seen.has(url)) continue;
    seen.add(url);
    const old = history.get(url);
    pages.push({
      url,
      modified: entry.lastModified ? new Date(entry.lastModified).getTime() : null,
      performance: null,
      result: old?.result ?? null,
      lost: old?.lost ?? false,
      attempted: false
    });
  }
  if (!pages.length) throw new Error("Empty sitemap");
  // Rotate the oldest checks first so sites larger than the daily budget do not starve.
  pages.sort((a, b) => (a.result?.checked ?? 0) - (b.result?.checked ?? 0));
  return { date, pages, reserved: 0, analytics: "pending", issue: null };
}

export function recordInspection(page: Page, inspection: Inspection, checked: number) {
  const s = inspection.indexStatusResult;
  const crawl = s.lastCrawlTime ? Date.parse(s.lastCrawlTime) : null;
  let reason = s.coverageState || "No coverage detail";
  let state: NonNullable<Page["result"]>["state"] = "review";
  if (s.robotsTxtState === "DISALLOWED" || s.indexingState?.startsWith("BLOCKED_")) {
    state = "fix";
    reason = s.robotsTxtState === "DISALLOWED" ? "Blocked by robots.txt" : "Indexing blocked by page rules";
  } else if ([s.userCanonical, s.googleCanonical].some((c) => c && c !== page.url)) {
    state = "fix";
    reason = "Canonical points to a different URL";
  } else if (
    s.pageFetchState &&
    !["SUCCESSFUL", "PAGE_FETCH_STATE_UNSPECIFIED"].includes(s.pageFetchState)
  ) {
    state = "fix";
    reason = "Fetch issue: " + s.pageFetchState.toLowerCase().replaceAll("_", " ");
  } else if (s.verdict === "PASS") {
    state = "indexed";
  } else if (
    s.verdict === "FAIL" ||
    /redirect|duplicate|alternate page|blocked|not found|soft 404|server error|noindex/i.test(reason)
  ) {
    state = "fix";
  } else if (
    s.verdict === "NEUTRAL" &&
    /^(?:(?:Crawled|Discovered)\s*[-–—]\s*(?:currently )?not indexed|URL is unknown to Google)$/i.test(
      reason
    )
  ) {
    state = "candidate";
  }
  page.lost = state !== "indexed" && (page.lost || page.result?.state === "indexed");
  page.result = {
    state,
    reason,
    checked,
    crawl,
    ...(inspection.inspectionResultLink ? { link: inspection.inspectionResultLink } : {})
  };
  page.attempted = true;
}

export function priority(p: Page, now: number) {
  const reasons: string[] = [];
  let score = 0;
  if (p.lost) {
    score += 100;
    reasons.push("Previously indexed");
  }
  if (p.modified && p.result?.crawl && p.modified > p.result.crawl) {
    score += 35;
    reasons.push("Updated since crawl");
  }
  if (p.performance?.impressions) {
    score += Math.min(30, Math.round(5 * Math.log2(p.performance.impressions + 1)));
    reasons.push("Recent impressions");
  }
  if (p.performance?.clicks) {
    score += 20;
    reasons.push("Recent clicks");
  }
  if (
    p.url === property ||
    /^\/(?:search|locations|golf-simulators|guides)(?:\/|$)|^\/courses$/.test(new URL(p.url).pathname)
  ) {
    score += 15;
    reasons.push("Discovery page");
  }
  if (!p.result?.crawl) {
    score += 10;
    reasons.push("No crawl reported");
  } else if (now - p.result.crawl > 30 * day) {
    score += 10;
    reasons.push("Crawl over 30 days ago");
  }
  return { score, reasons };
}

export function ranked(report: Report, now: number) {
  return report.pages
    .map((p) => {
      const fresh =
        p.attempted &&
        p.result &&
        p.result.checked >= now - 36 * 3_600_000 &&
        p.result.checked >= Date.parse(report.date);
      const state = fresh && p.result ? p.result.state : ("waiting" as const);
      return { ...p, state, ...priority(p, now) };
    })
    .sort(
      (a, b) =>
        b.score - a.score || (a.result?.crawl ?? 0) - (b.result?.crawl ?? 0) || a.url.localeCompare(b.url)
    );
}
