import { expect, test } from "@playwright/test";

test("public statistics link, weekly report and alert path", async ({ page, baseURL }) => {
  await page.addInitScript(() => window.sessionStorage.setItem("tee-time-spot:traffic-class", "AUTOMATION"));
  await page.route("**/api/analytics/events", route => route.fulfill({ status: 201, json: { event: { id: "smoke" } } }));
  await page.goto("/stats");
  await expect(page.getByRole("heading", { level: 1, name: "Public tee time statistics" })).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/stats$/);
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "Tee time statistics" })).toHaveAttribute("href", "/stats");
  const nav = await page.locator("header.topbar").boundingBox();
  const report = await page.locator("main header").boundingBox();
  expect(report!.y).toBeGreaterThanOrEqual(nav!.y + nav!.height);
  const table = page.getByRole("table", { name: "Openings by day of play" });
  if (new URL(baseURL!).hostname === "teetimespot.com" || await table.isVisible()) {
    await expect(table.locator("tbody tr")).toHaveCount(7);
    const numbers = (cells: string[]) => cells.map(text => Number(text.replaceAll(",", "")));
    const [openings, courses, weekend, foursomes] = numbers(await page.locator("main dd").allTextContents());
    const cells = numbers(await table.locator("td").allTextContents());
    expect(courses).toBeGreaterThan(0);
    expect(openings).toBeGreaterThanOrEqual(courses);
    expect(weekend).toBe(cells[10] + cells[12]);
    expect(openings).toBe(cells.reduce((sum, n, i) => sum + (i % 2 ? 0 : n), 0));
    expect(foursomes).toBe(cells.reduce((sum, n, i) => sum + (i % 2 ? n : 0), 0));
    expect(foursomes).toBeLessThanOrEqual(openings);
  } else {
    await expect(page.getByText(/Statistics are temporarily unavailable|No openings recorded/)).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("link", { name: "Set a free alert" })).toHaveAttribute("href", "/search");
  await expect(page.getByRole("link", { name: "Read our methodology" })).toHaveAttribute("href", "/methodology");
});
