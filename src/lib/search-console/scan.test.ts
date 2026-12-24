// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { GoogleIssue } from "./google";
import { prepareReport, property } from "./pages";
import { dayKey, inspectBatch } from "./scan";

vi.mock("@/app/sitemap", () => ({ default: vi.fn() }));
const init = (n: number) =>
  prepareReport(
    Array.from({ length: n }, (_, i) => ({ url: property + "courses/" + i })),
    "2026-12-24"
  );
const indexed = { indexStatusResult: { verdict: "PASS" } };
afterEach(() => vi.restoreAllMocks());

it("starts a new budget at the Pacific day boundary", () => {
  expect(dayKey(new Date("2026-12-24T07:59:00Z"))).toBe("2026-12-23");
  expect(dayKey(new Date("2026-12-24T08:00:00Z"))).toBe("2026-12-24");
});
it("stops on quota before the next group and retains confirmed checks", async () => {
  const report = init(50);
  const save = vi.fn(async () => {
    expect(report.reserved).toBe(40);
  });
  const inspect = vi.fn().mockRejectedValueOnce(new GoogleIssue("quota")).mockResolvedValue(indexed);
  await expect(
    inspectBatch(report, { inspect, traffic: async () => new Map() }, save, Date.now() + 5000)
  ).rejects.toThrow("quota");
  expect(save).toHaveBeenCalledOnce();
  expect(inspect).toHaveBeenCalledTimes(4);
  expect(report.pages.filter((p) => p.attempted)).toHaveLength(3);
});
it("respects the local cap across retries and keeps no-data distinct from zero", async () => {
  const report = init(8);
  report.reserved = 1499;
  report.pages[0].attempted = true;
  const inspect = vi.fn().mockResolvedValue(indexed);
  const api = {
    inspect,
    traffic: async () => {
      throw new Error("unavailable");
    }
  };
  await inspectBatch(report, api, async () => {}, Date.now() + 5000);
  await inspectBatch(report, api, async () => {}, Date.now() + 5000);
  expect(inspect).toHaveBeenCalledExactlyOnceWith(report.pages[1].url);
  expect(report.reserved).toBe(1500);
  expect(report.analytics).toBe("unavailable");
  expect(report.pages[1].performance).toBeNull();
});
it("rotates previously uninspected URLs to the front on the next day", () => {
  const report = init(3);
  report.pages[0].result = { checked: 1, state: "indexed", reason: "Indexed", crawl: null };
  const next = prepareReport(report.pages, "2026-12-25", report);
  expect(next.pages[0].url).toEqual(report.pages[1].url);
  expect(next.pages[2].url).toEqual(report.pages[0].url);
});
