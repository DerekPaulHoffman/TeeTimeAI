import { expect, test } from "@playwright/test";

test("search records steps without typed details or a visit code for automation", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("tee-time-spot:traffic-class", "AUTOMATION"));
  const events: { name: string; trafficClass: string; visit?: unknown; metadata?: { step?: string } }[] = [];
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/analytics/events") events.push(route.request().postDataJSON());
    await route.fulfill({ json: path === "/api/location/geocode"
      ? { formattedAddress: "Bethany, CT", latitude: 41.421, longitude: -73.005 }
      : { courses: [] } });
  });
  await page.goto("/search?ref=facebook");
  await expect.poll(() => events.some(event => event.name === "referral_opened")).toBe(true);
  await page.getByRole("textbox", { name: "Location", exact: true }).fill("Bethany, CT");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect.poll(() => events.some(event => event.name === "course_discovery_completed")).toBe(true);
  await expect.poll(() => events.map(event => event.metadata?.step))
    .toEqual(expect.arrayContaining(["location_entered", "search_started"]));
  expect(events.every(event => event.trafficClass === "AUTOMATION" && !event.visit)).toBe(true);
  expect(JSON.stringify(events)).not.toContain("Bethany");
  expect(await page.evaluate(() => sessionStorage.getItem("tee-time-spot:visit"))).toBeNull();
});
