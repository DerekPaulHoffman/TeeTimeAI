import { expect, test } from "@playwright/test";

test("shows existing times on course results", async ({ page }) => {
  await page.addInitScript(() => window.sessionStorage.setItem("tee-time-spot:traffic-class", "AUTOMATION"));
  await page.route("**/api/analytics/events", (route) => route.fulfill({ json: { event: { id: "test" } } }));
  await page.route("**/api/courses/known-times?**", route => route.fulfill({ json: { courses: {} } }));
  await page.route("**/api/location/geocode?**", (route) => route.fulfill({ json: { formattedAddress: "Trumbull, CT", latitude: 41.24, longitude: -73.2 } }));
  let finishDiscovery: (() => void) | undefined;
  await page.route("**/api/courses/discover?**", async (route) => {
    await new Promise<void>(resolve => { finishDiscovery = resolve; });
    return route.fulfill({ json: { courses: [{
    courseId: "public-course", googlePlaceId: "public-place", name: "Public Golf Course",
    address: "Trumbull, CT", latitude: 41.24, longitude: -73.2, timeZone: "America/New_York",
    monitoringReadiness: "VERIFYING", monitoringReadinessObservedAt: "2026-08-30T11:55:33.756Z",
    }] } });
  });
  let finishCheck: (() => void) | undefined;
  await page.route("**/api/courses/check-times?**", async (route) => {
    const date = new URL(route.request().url()).searchParams.get("date");
    await new Promise<void>(resolve => { finishCheck = resolve; });
    return route.fulfill({ json: { status: "CHECKED", times: [{
      startsAt: `${date}T15:00:00Z`, availableSpots: 4, holes: 18, priceCents: 4500,
      bookingUrl: "https://example.com/official-booking", confirmedAt: `${date}T14:55:00Z`
    }] } });
  });
  await page.goto("/search");
  await page.getByRole("textbox", { name: "Location", exact: true }).fill("Trumbull, CT");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const discovery = page.getByRole("status").filter({ hasText: "Searching public courses" });
  await expect(discovery.locator(".course-check-spinner")).toBeVisible();
  await expect.poll(() => Boolean(finishDiscovery)).toBe(true);
  finishDiscovery!();
  const loading = page.getByRole("status").filter({ hasText: "Checking latest tee times…" });
  await expect(loading).toBeVisible();
  await expect(page.getByText(/Automatic alerts unconfirmed/)).toBeVisible();
  const spinner = loading.locator(".course-check-spinner");
  await expect(spinner).toBeVisible();
  await expect(spinner).toHaveAttribute("aria-hidden", "true");
  expect(await spinner.evaluate(el => getComputedStyle(el).animationName)).toBe("course-check-spin");
  await page.locator(".course-row").screenshot({ path: `test-results/course-loading-${test.info().project.name}.png` });
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await spinner.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(() => Boolean(finishCheck)).toBe(true);
  finishCheck!();
  const times = page.getByRole("region", { name: "Previously checked tee times" });
  await expect(page.getByText("Tee times checked just now", { exact: true })).toBeVisible();
  await expect(spinner).toHaveCount(0);
  await expect(page.getByText("Alert availability after first check", { exact: true })).toHaveCount(0);
  await expect(times).toBeVisible();
  await expect(times.getByRole("link")).toHaveAttribute("href", "https://example.com/official-booking");
  await expect(times.getByRole("link")).toHaveAttribute("title", /4 spots · 18 holes · \$45\.00/);
  const date = new URL(times.page().url()).searchParams.get("date");
  const displayedDate = date ?? (await times.innerText()).match(/\d{4}-\d{2}-\d{2}/)![0];
  const expectedTime = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })
    .format(new Date(`${displayedDate}T15:00:00Z`));
  await expect(times.getByRole("link")).toHaveText(expectedTime);
  const pill = await times.getByRole("link").boundingBox();
  expect(pill!.height).toBeLessThanOrEqual(30);
  expect(pill!.width).toBeLessThanOrEqual(100);
  await expect(times).toContainText("You book direct");
  await expect(page.getByText("$45 · Matching times")).toBeVisible();
  await expect(page.getByRole("button", { name: "Notify me for Public Golf Course" })).toBeVisible();
  await expect(page.getByText("Your courses", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: `test-results/known-times-${test.info().project.name}.png`, fullPage: true });
});

test("distinguishes paused online booking from an empty or failed tee sheet", async ({ page }) => {
  await page.route("**/api/searches", route => route.abort());
  await page.route("**/api/analytics/events", route => route.fulfill({ json: {} }));
  await page.route("**/api/location/geocode?**", route => route.fulfill({ json: { latitude: 41.55, longitude: -73.04 } }));
  await page.route("**/api/courses/discover?**", route => route.fulfill({ json: { courses: [{
    courseId: "paused-course", googlePlaceId: "paused-place", name: "Seasonal Golf Course",
    address: "Waterbury, CT", latitude: 41.55, longitude: -73.04, timeZone: "America/New_York",
  }] } }));
  await page.route("**/api/courses/known-times?**", route => route.fulfill({ json: { courses: {} } }));
  await page.route("**/api/courses/check-times?**", route => route.fulfill({ json: { status: "BOOKING_PAUSED", times: [] } }));
  await page.goto("/search");
  await page.getByRole("textbox", { name: "Location", exact: true }).fill("Waterbury, CT");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("Online booking is paused for this date. Check the official site or call the course.")).toBeVisible();
  await expect(page.getByText(/Tee times checked just now|couldn't check current tee times/i)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("offers notifications when a check has no current times", async ({ page }) => {
  await page.route("**/api/searches", route => route.abort());
  await page.route("**/api/analytics/events", route => route.fulfill({ json: { event: { id: "test" } } }));
  await page.route("**/api/location/geocode?**", route => route.fulfill({ json: { latitude: 41.24, longitude: -73.2 } }));
  await page.route("**/api/courses/discover?**", route => route.fulfill({ json: { courses: [{ courseId: "empty-course", googlePlaceId: "empty-place", name: "Empty Public Course", address: "Trumbull, CT", latitude: 41.24, longitude: -73.2, timeZone: "America/New_York" }] } }));
  await page.route("**/api/courses/known-times?**", route => route.fulfill({ json: { courses: {} } }));
  await page.route("**/api/courses/check-times?**", route => route.fulfill({ json: { status: "CHECKED", times: [] } }));
  await page.goto("/search");
  await page.getByRole("textbox", { name: "Location", exact: true }).fill("Trumbull, CT");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const notify = page.getByRole("button", { name: "Notify me when new times become available for Empty Public Course" });
  await expect(notify).toBeVisible();
  await expect(notify).toHaveText("Notify me when new times become available");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: `test-results/empty-times-${test.info().project.name}.png`, fullPage: true });
});

test("shows live prices and guides mobile golfers through a date-resetting booking page", async ({ page }) => {
  await page.route("**/api/searches", route => route.abort());
  await page.route("**/api/analytics/events", route => route.fulfill({ json: {} }));
  await page.route("**/api/location/geocode?**", route => route.fulfill({ json: { latitude: 41.24, longitude: -73.2 } }));
  await page.route("**/api/courses/discover?**", route => route.fulfill({ json: { courses: [{
    courseId: "verified", googlePlaceId: "public", name: "Public Golf Course", timeZone: "America/New_York",
    monitoringReadiness: "READY", monitoringSupport: "AUTOMATIC", latitude: 41.24, longitude: -73.2
  }] } }));
  await page.route("**/api/courses/known-times?**", route => route.fulfill({ json: { courses: {} } }));
  await page.route("**/api/courses/check-times?**", route => {
    const date = new URL(route.request().url()).searchParams.get("date");
    return route.fulfill({ json: { status: "CHECKED", times: Array.from({ length: 10 }, (_, i) => ({
      startsAt: `${date}T15:${String(i * 5).padStart(2, "0")}:00Z`, availableSpots: 4, holes: 18,
      priceCents: i ? 11500 : 10500, bookingUrl: "https://foreupsoftware.com/index.php/booking/123#/teetimes",
      confirmedAt: `${date}T14:55:00Z`
    })) } });
  });
  await page.goto("/search");
  await page.getByRole("textbox", { name: "Location", exact: true }).fill("Trumbull, CT");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText(/Automatic alerts supported/)).toBeVisible();
  await expect(page.getByText("$105–$115 · Matching times")).toBeVisible();
  await expect(page.getByText(/choose the public rate/)).toBeVisible();
  const list = page.getByRole("region", { name: "Previously checked tee times" });
  await expect(list.getByText("10 available start times")).toBeVisible();
  await expect(list.getByRole("link")).toHaveCount(0);
  await page.locator(".course-row").screenshot({ path: `test-results/booking-guide-${test.info().project.name}.png` });
  await list.getByRole("button", { name: "View times" }).click();
  await expect(list.getByRole("link")).toHaveCount(10);
  await expect(list.getByText("Morning")).toBeVisible();
  await list.getByRole("button", { name: "Show fewer times" }).click();
  await expect(list.getByRole("link")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("keeps phone-only instructions distinct from a failed availability check", async ({ page }) => {
  await page.route("**/api/searches", route => route.abort());
  await page.route("**/api/analytics/events", route => route.fulfill({ json: { event: { id: "test" } } }));
  await page.route("**/api/location/geocode?**", route => route.fulfill({ json: { latitude: 41.24, longitude: -73.2 } }));
  await page.route("**/api/courses/discover?**", route => route.fulfill({ json: { courses: [
    { courseId: "phone-course", googlePlaceId: "phone-place", name: "Phone-only Public Course", alertSupport: "PHONE_ONLY", address: "Trumbull, CT", latitude: 41.24, longitude: -73.2, timeZone: "America/New_York" },
    { courseId: "failed-course", googlePlaceId: "failed-place", name: "Unavailable Public Course", address: "Trumbull, CT", latitude: 41.25, longitude: -73.21, timeZone: "America/New_York" }
  ] } }));
  await page.route("**/api/courses/known-times?**", route => route.fulfill({ json: { courses: {} } }));
  await page.route("**/api/courses/check-times?**", route => route.fulfill({ json: { status: new URL(route.request().url()).searchParams.get("courseId") === "phone-course" ? "UNAVAILABLE" : "FAILED", times: [] } }));
  await page.goto("/search");
  await page.getByRole("textbox", { name: "Location", exact: true }).fill("Trumbull, CT");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("Call the course for tee times.", { exact: true })).toBeVisible();
  await expect(page.getByText("We couldn't check current tee times. Use the official site.", { exact: true })).toBeVisible();
  await expect(page.getByText(/No matching public tee times/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: `test-results/negative-states-${test.info().project.name}.png`, fullPage: true });
});
