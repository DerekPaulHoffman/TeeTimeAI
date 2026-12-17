import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import StatsPage from "./page";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: query } }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  query.mockReset();
});

it("uses the distinct course total and fills only missing days with zeros", async () => {
  vi.stubEnv("COURSE_HISTORY_ENABLED", "true");
  query.mockResolvedValue([
    { weekday: 6, courses: 2, openings: 7, foursomes: 3 },
    { weekday: null, courses: 2, openings: 10, foursomes: 5 },
    { weekday: 1, courses: 1, openings: 3, foursomes: 2 }
  ]);
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(await StatsPage());
  expect([...root.querySelectorAll("dd")].map(cell => cell.textContent)).toEqual(["10", "2", "7", "5"]);
  const days = root.querySelectorAll("tbody tr");
  expect(days).toHaveLength(7);
  expect(days[1].textContent).toBe("Tuesday00");
  expect(days[5].textContent).toBe("Saturday73");
  expect(query).toHaveBeenCalledTimes(1);
});

it("does not read history while collection is disabled", async () => {
  vi.stubEnv("COURSE_HISTORY_ENABLED", "false");
  expect(renderToStaticMarkup(await StatsPage())).toContain("temporarily unavailable");
  expect(query).not.toHaveBeenCalled();
});

it("distinguishes a week without starts from a failed read and hides internal errors", async () => {
  vi.stubEnv("COURSE_HISTORY_ENABLED", "true");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  query.mockResolvedValueOnce([{ weekday: null, courses: 0, openings: 0, foursomes: 0 }])
    .mockRejectedValueOnce(new Error("internal detail"));
  expect(renderToStaticMarkup(await StatsPage())).toContain("No openings recorded");
  const html = renderToStaticMarkup(await StatsPage());
  expect(html).toContain("temporarily unavailable");
  expect(html).not.toContain("internal detail");
  expect(html).not.toContain("<table");
});
