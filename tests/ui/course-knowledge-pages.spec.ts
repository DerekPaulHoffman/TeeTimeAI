import { expect, test, type Page } from "@playwright/test";

const coursePath = "/courses/tashua-knolls-golf-course-trumbull-ct";
const knownBookingWindowCoursePath = "/courses/cedar-ridge-golf-course-east-lyme-ct";
const directCoursePath = "/courses/goose-run-golf-course-groton-ct";
const locationPaths = [
  "/locations/connecticut",
  "/locations/connecticut/fairfield-county",
  "/locations/connecticut/hartford-county",
  "/locations/connecticut/new-haven-county"
] as const;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem("tee-time-spot:traffic-class", "AUTOMATION");
  });
  await page.route("**/api/analytics/events", (route) => route.fulfill({ status: 201, json: {} }));
});

test("renders a facility-first supported course guide without browser errors", async ({ page }, testInfo) => {
  const errors = watchForBrowserErrors(page);
  const response = await page.goto(coursePath, { waitUntil: "networkidle" });

  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Tashua Knolls Golf Course tee time alerts" })).toBeVisible();
  await expect(page.getByText("Public golf tee time alerts", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "About Tashua Knolls Golf Course" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Facility highlights" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Booking at Tashua Knolls Golf Course" })).toBeVisible();
  await expect(page.getByText("7-day booking window", { exact: true })).toBeVisible();
  await expect(page.getByText(/Public tee times open up to 7 days ahead at 5:30 a\.m\. course-local time/)).toBeVisible();
  await expect(page.getByRole("link", { name: "View official booking details" })).toHaveAttribute(
    "href",
    "https://www.tashuaknolls.com/tee-times-fees/reservations/"
  );
  await expect(page.getByRole("heading", { name: "Tee time alerts for Tashua Knolls Golf Course", exact: true })).toBeVisible();
  await expect(page.getByText("Get notified when a public tee time matches your date, time, group size, and course preference.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "References" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "At a glance" })).toBeVisible();
  await expect(page.locator(".course-hero").getByRole("link", { name: "Official course website" })).toBeVisible();
  await expect(page.locator(".course-hero").getByRole("button", { name: "Create an alert here" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Tee time alerts for Tashua Knolls Golf Course", exact: true }).locator("xpath=ancestor::section").getByRole("button", { name: "Create an alert here" })).toBeVisible();
  await expect(page.getByRole("link", { name: /About Tashua Knolls/ }).last()).toBeVisible();
  const publicCopy = await page.locator("main").innerText();
  for (const forbidden of ["Source-backed profile", "supporting source", "What Tee Time Spot understands", "Where these course facts come from", "supports these profile claims", "accessed Jul", "not enough evidence"]) {
    expect(publicCopy).not.toContain(forbidden);
  }
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`${coursePath}$`));
  await expect(page.getByRole("heading", { name: "Tashua Knolls Golf Course tee time alert FAQs" })).toBeVisible();
  expect(await structuredDataTypes(page)).toEqual(expect.arrayContaining(["GolfCourse", "WebPage", "BreadcrumbList", "FAQPage"]));
  await expectNoOverflowOrOverlay(page);
  await expectPrimaryTargetsAreUsable(page);
  await page.screenshot({ path: testInfo.outputPath("tashua-profile.png"), fullPage: true });
  expect(errors).toEqual([]);
});

test("renders the public course alert directory with indexable course links", async ({ page }) => {
  const errors = watchForBrowserErrors(page);
  const response = await page.goto("/courses", { waitUntil: "networkidle" });

  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Public golf course tee time alerts" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Find tee time alerts by course" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Tashua Knolls Golf Course tee time alerts/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Explore public courses without alerts" })).toBeVisible();
  await expect(page.getByText("These public courses do not currently offer Tee Time Spot alerts.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Goose Run Golf Course Guide/ })).toHaveAttribute(
    "href",
    directCoursePath
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/courses$/);
  expect(await structuredDataTypes(page)).toEqual(expect.arrayContaining(["CollectionPage", "ItemList", "BreadcrumbList"]));
  await expectNoOverflowOrOverlay(page);
  expect(errors).toEqual([]);
});

test("labels a direct-only public course as a Course Guide without promising alerts", async ({ page }) => {
  const errors = watchForBrowserErrors(page);
  const response = await page.goto(directCoursePath, { waitUntil: "networkidle" });

  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(/Goose Run Golf Course Guide in Groton, CT/);
  await expect(page.getByRole("heading", { level: 1, name: "Goose Run Golf Course Guide" })).toBeVisible();
  await expect(page.getByText("Course guide only · Alerts unavailable", { exact: true })).toBeVisible();
  await expect(page.getByText("Walk-in play", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "View official course details" })).toHaveAttribute("href", /^https?:\/\//);
  const guide = await page.locator("main").textContent();
  expect(guide).not.toMatch(/Course Course Guide|official booking page|sends an alert|releases public tee times/i);
  expect(guide).toContain("Can I get tee time alerts for Goose Run Golf Course?");
  await expect(page.getByRole("button", { name: "Create an alert here" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Browse courses with alerts" }).first()).toBeVisible();
  expect(await structuredDataTypes(page)).toEqual(expect.arrayContaining(["GolfCourse", "WebPage", "BreadcrumbList", "FAQPage"]));
  await expectNoOverflowOrOverlay(page);
  expect(errors).toEqual([]);
});

test("course CTA transfers the selected course through session storage", async ({ page }) => {
  const errors = watchForBrowserErrors(page);
  await page.route("**/api/courses/discover?**", async (route) => {
    await route.fulfill({
      body: JSON.stringify({
        courses: [
          {
            googlePlaceId: "ChIJ4fPLr0MI6IkR_Dq6ichUi0U",
            name: "Tashua Knolls Golf Course",
            publicAccessStatus: "PUBLIC",
            address: "40 Tashua Knolls Ln, Trumbull, CT",
            city: "Trumbull",
            stateCode: "CT",
            stateName: "Connecticut",
            county: "Greater Bridgeport Planning Region",
            countryCode: "US",
            latitude: 41.242,
            longitude: -73.209,
            timeZone: "America/New_York",
            distanceMeters: 0,
            website: "https://www.tashuaknolls.com/",
            profileUrl:
              "/courses/tashua-knolls-golf-course-trumbull-ct"
          }
        ]
      }),
      contentType: "application/json",
      status: 200
    });
  });
  await page.goto(coursePath, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Create an alert here" }).first().click();

  await expect(page).toHaveURL(/\/search$/);
  await expect(page.getByRole("heading", { level: 3, name: "Tashua Knolls Golf Course" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Notify me.*for Tashua Knolls Golf Course/ }).first()).toBeVisible();
  expect(new URL(page.url()).searchParams.has("course")).toBe(false);
  expect(errors).toEqual([]);
});

test("keeps Course Guide supporting text at AA contrast colors", async ({ page }) => {
  await page.goto(coursePath, { waitUntil: "networkidle" });

  await expect(page.locator(".knowledge-reference-list span").first()).toHaveCSS(
    "color",
    "rgb(92, 108, 100)"
  );
  await expect(page.locator(".knowledge-aside dt").first()).toHaveCSS(
    "color",
    "rgb(92, 108, 100)"
  );
  await expect(page.locator(".knowledge-related-list span").first()).toHaveCSS(
    "color",
    "rgb(92, 108, 100)"
  );
  await expect(page.locator(".knowledge-related-list small").first()).toHaveCSS(
    "color",
    "rgb(92, 108, 100)"
  );
  await expect(page.locator(".knowledge-final-cta p:not(.eyebrow)")).toHaveCSS(
    "color",
    "rgb(199, 208, 204)"
  );
});

test("renders a verified booking window as a direct course fact", async ({ page }) => {
  const errors = watchForBrowserErrors(page);
  const response = await page.goto(knownBookingWindowCoursePath, { waitUntil: "networkidle" });

  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Cedar Ridge Golf Course tee time alerts" })).toBeVisible();
  await expect(page.getByText("14-day booking window", { exact: true })).toBeVisible();
  await expect(page.getByText(/Public tee times open up to 14 days ahead/)).toBeVisible();
  await expect(page.getByRole("link", { name: "View official booking details" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("renders the four qualified Connecticut location hubs", async ({ page }, testInfo) => {
  const errors = watchForBrowserErrors(page);
  for (const path of locationPaths) {
    const response = await page.goto(path, { waitUntil: "networkidle" });
    expect(response?.status(), path).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: /Golf tee time alerts in/ })).toBeVisible();
    await expect(page.getByText(/\d+ public courses covered/).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Public courses with tee time alerts" })).toBeVisible();
    await expect(page.getByText("Free local golf tee time alerts", { exact: true })).toBeVisible();
    const publicCopy = await page.locator("main").innerText();
    expect(publicCopy).not.toMatch(
      /Meaningful local coverage|Coverage with substance|source-backed profile|public monitoring path/
    );
    if (path === "/locations/connecticut") {
      await expect(page.locator('meta[name="description"]')).toHaveAttribute(
        "content",
        "Get free email alerts when tee times open at public golf courses in Connecticut. Choose your courses and time window, then book directly on the course's official site."
      );
      await expect(page.getByRole("heading", { name: "Find public course alerts near you" })).toBeVisible();
      await expect(page.getByRole("link", { name: /Fairfield County/ })).toHaveAttribute(
        "href",
        "/locations/connecticut/fairfield-county"
      );
      await expect(page.getByRole("link", { name: /New Haven County/ })).toHaveAttribute(
        "href",
        "/locations/connecticut/new-haven-county"
      );
    } else {
      await expect(page.getByRole("heading", { name: "Find public course alerts near you" })).toHaveCount(0);
    }
    expect(await structuredDataTypes(page)).toEqual(expect.arrayContaining(["CollectionPage", "ItemList", "BreadcrumbList"]));
    await expectNoOverflowOrOverlay(page);
  }
  await page.screenshot({ path: testInfo.outputPath("new-haven-location.png"), fullPage: true });
  expect(errors).toEqual([]);

  const missing = await page.goto("/locations/connecticut/unknown-county", { waitUntil: "networkidle" });
  expect(missing?.status()).toBe(404);
});

async function structuredDataTypes(page: Page) {
  return page.locator('script[type="application/ld+json"]').evaluateAll((scripts) =>
    scripts.flatMap((script) => {
      const value = JSON.parse(script.textContent || "{}") as { "@type"?: string; "@graph"?: Array<{ "@type"?: string }> };
      return [value["@type"], ...(value["@graph"]?.map((item) => item["@type"]) ?? [])].filter(Boolean);
    })
  );
}

function watchForBrowserErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
  page.on("response", (response) => {
    if (response.url().startsWith(page.context().pages()[0]?.url().split("/").slice(0, 3).join("/") ?? "") && response.status() >= 400) {
      errors.push(`response: ${response.status()} ${response.url()}`);
    }
  });
  return errors;
}

async function expectNoOverflowOrOverlay(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await expect(page.locator("[data-nextjs-dialog], .vite-error-overlay, #webpack-dev-server-client-overlay")).toHaveCount(0);
  expect((await page.locator("body").innerText()).trim().length).toBeGreaterThan(300);
}

async function expectPrimaryTargetsAreUsable(page: Page) {
  const targets = page.locator(".knowledge-actions .button, .knowledge-final-cta .button");
  for (let index = 0; index < await targets.count(); index += 1) {
    const box = await targets.nth(index).boundingBox();
    if (box) expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
  }
}
