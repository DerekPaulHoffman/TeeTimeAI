import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { getCurrentOperator } from "@/lib/operator/auth";
import { latestReport } from "@/lib/search-console/scan";
import { prepareReport, property, recordInspection } from "@/lib/search-console/pages";
import SearchConsolePage from "./page";
import { IndexReport } from "./report";

vi.mock("@/lib/operator/auth", () => ({ getCurrentOperator: vi.fn() }));
vi.mock("@/lib/search-console/scan", () => ({ latestReport: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  }
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("refuses non-operators before loading private results", async () => {
  vi.mocked(getCurrentOperator).mockResolvedValue(null);
  await expect(SearchConsolePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("not found");
  expect(latestReport).not.toHaveBeenCalled();
});
it("shows setup status without leaking data when disabled", async () => {
  vi.mocked(getCurrentOperator).mockResolvedValue({ clerkUserId: "example", email: "test@example.org" });
  vi.stubEnv("GSC_PROVIDER", "");
  const result = await SearchConsolePage({ searchParams: Promise.resolve({}) });
  expect(renderToStaticMarkup(result)).toContain("Monitoring is off");
  expect(latestReport).not.toHaveBeenCalled();
});
it("filters, orders and paginates the site without mixing fixes or indexed pages into requests", () => {
  const report = prepareReport(
    Array.from({ length: 28 }, (_, i) => ({ url: property + "courses/club-" + i })),
    "2026-12-24"
  );
  const now = Date.parse("2026-12-24T11:00:00Z");
  report.pages.forEach((p, i) =>
    recordInspection(
      p,
      {
        inspectionResultLink: "https://search.google.com/search-console/inspect?id=" + i,
        indexStatusResult: {
          verdict: i === 0 ? "PASS" : i === 1 ? "FAIL" : "NEUTRAL",
          coverageState: "Discovered - currently not indexed"
        }
      },
      now
    )
  );
  report.pages[26].performance = { impressions: 20, clicks: 1 };
  const html = (params: Record<string, string>) =>
    renderToStaticMarkup(<IndexReport report={report} params={params} now={now} />);
  const result = html({});
  expect(result).toContain("Next");
  expect(result.indexOf("/courses/club-26")).toBeLessThan(result.indexOf("/courses/club-10"));
  expect(result).not.toContain("/courses/club-0<");
  expect(result).not.toContain("/courses/club-1<");
  expect(html({ view: "fix" })).toContain("/courses/club-1<");
  expect(html({ view: "all", q: "club-0" })).toContain("/courses/club-0<");
  expect(html({ page: "3" })).toContain("Previous");
  expect(html({ q: "does-not-exist" })).toContain("No matching pages");
});
