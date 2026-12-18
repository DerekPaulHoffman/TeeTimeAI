import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import path from "node:path";

import { expectInteractiveElementsAreUsable } from "./helpers/interactive-geometry";

const smokeBaseUrl =
  process.env.UI_SMOKE_BASE_URL ?? `http://127.0.0.1:${process.env.UI_SMOKE_PORT ?? "3100"}`;
const smokeOrigin = new URL(smokeBaseUrl).origin;
const useIsolatedPreviewProviders = process.env.UI_SMOKE_ISOLATED_PROVIDERS === "true";
const smokeHostname = new URL(smokeBaseUrl).hostname;
const useMockedSearchProviders =
  useIsolatedPreviewProviders || smokeHostname === "127.0.0.1" || smokeHostname === "localhost";

const smokeCourses = [
  "Tashua Knolls Golf Course",
  "H. Smith Richardson Golf Course",
  "Longshore Golf Course",
  "Sterling Farms Golf Course",
  "Oak Hills Park Golf Course",
  "Smithtown Landing Golf Course",
  "Fairchild Wheeler Golf Course"
].map((name, index) => ({
  address: `${100 + index} Public Links Rd, Trumbull, CT`,
  bookableHoleCounts: index === 1 ? [9] : index === 0 ? [9, 18] : [18],
  distanceMeters: [3.2, 5.1, 6.4, 8.9, 11.2, 12.7, 14.3][index] * 1_609.344,
  googlePlaceId: `ui-smoke-course-${index + 1}`,
  layoutHoleCounts: [18],
  latitude: 41.24 + index * 0.002,
  longitude: -73.2 - index * 0.002,
  name,
  monitoringSupport: index === 0 ? "AUTOMATIC" : "UNCONFIRMED",
  monitoringReadiness: index === 0 ? "READY" : "VERIFYING",
  par: [72, 72, 71, 70, 71, 72, 72][index],
  photoReference: `ui-smoke-photo-${index + 1}`,
  ...(index === 0
    ? { profileUrl: "/courses/tashua-knolls-golf-course-trumbull-ct" }
    : {}),
  priceEstimate: {
    currency: "USD",
    ...(index === 1
      ? {
          nineHoles: {
            maxPriceCents: 2500,
            minPriceCents: 2500,
            sampleSize: 1
          }
        }
      : {
          eighteenHoles: {
            maxPriceCents: [4800, 6200, 4400, 5100, 5700, 4900, 5400][index],
            minPriceCents: [4800, 6200, 4400, 5100, 5700, 4900, 5400][index],
            sampleSize: 1
          }
        }),
    observedAt: "2026-07-15T12:00:00.000Z"
  },
  rating: [4.3, 4.5, 4.1, 4.2, 4.0, 3.9, 4.2][index],
  timeZone: "America/New_York",
  website: `https://example.com/course-${index + 1}`
}));

test.describe("Tee Time Spot UI smoke", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.sessionStorage.setItem("tee-time-spot:traffic-class", "AUTOMATION");
    });
    await page.route("**/api/analytics/events", async (route) => {
      await route.fulfill({
        body: JSON.stringify({ event: { id: "ui-smoke-event" } }),
        contentType: "application/json",
        status: 201
      });
    });
  });

  test("explains missing search details in a toast for clicks and Enter", async ({ page }) => {
    let discoveryRequests = 0;
    await page.route("**/api/location/geocode**", async route => {
      discoveryRequests += 1;
      await route.fulfill({ status: 200, json: { latitude: 41.24, longitude: -73.2 } });
    });
    await page.route("**/api/courses/discover**", async route => {
      discoveryRequests += 1;
      await route.fulfill({ status: 200, json: { courses: [] } });
    });
    await page.goto("/search");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const toast = page.locator('#search-validation-error[role="alert"]');
    await expect(toast).toContainText("Enter a city and state, ZIP code, or street address");
    const dismissBox = await toast.getByRole("button", { name: "Dismiss search error" }).boundingBox();
    expect(dismissBox!.width).toBeGreaterThanOrEqual(24);
    expect(dismissBox!.height).toBeGreaterThanOrEqual(24);
    const box = await toast.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.getByRole("button", { name: "Dismiss search error" }).click();
    await expect(toast).toHaveCount(0);
    const location = page.getByRole("textbox", { name: "Location", exact: true });
    await location.fill("   ");
    await location.press("Enter");
    await expect(toast).toBeVisible();
    expect(discoveryRequests).toBe(0);
    await location.fill("Trumbull, CT");
    await page.getByLabel("Date", { exact: true }).fill("2000-01-01");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(toast).toContainText("Choose a future date");
    expect(discoveryRequests).toBe(0);
    await page.getByLabel("Date", { exact: true }).fill("2099-01-01");
    await location.press("Enter");
    await expect(toast).toHaveCount(0);
    await expect.poll(() => discoveryRequests).toBe(2);
  });

  test("selects an alert time range without resizing the box", async ({ page }, testInfo) => {
    const issues = collectPageIssues(page);
    await page.goto("/search?startTime=08%3A10&endTime=12%3A05");
    const timeField = page.getByRole("group", { name: "Time window", exact: true });
    const summary = timeField.locator("[aria-controls='mobile-time-editor']");
    const toolbar = page.locator("form[aria-label='Course search filters']");
    const popup = page.getByRole("group", { name: "Choose time window", exact: true });
    await expect(summary).toHaveText("8:10 AM – 12:05 PM");
    const originalToolbar = await toolbar.boundingBox();
    const originalTimeField = await timeField.boundingBox();
    await summary.click();

    const from = popup.getByRole("combobox", { name: "From (start time)" });
    const to = popup.getByRole("combobox", { name: "To (end time)" });
    await expect(from).toBeFocused();
    await expect(from).toHaveValue("08:10");
    await expect(to).toHaveValue("12:05");
    await expect(from.locator('option[value="12:00"]')).toHaveText("12:00 PM");
    await expect(to.locator('option[value="00:00"]')).toHaveText("12:00 AM");
    const popupBox = await popup.boundingBox();
    // Existing popup geometry: two 40px controls, 8px gap, 12px padding, 1px border.
    expect(popupBox!.height).toBeGreaterThanOrEqual(120);
    expect(popupBox!.width).toBeCloseTo(
      page.viewportSize()!.width <= 620 ? Math.min(300, page.viewportSize()!.width - 62) : 300,
      0
    );
    expect(popupBox!.x).toBeGreaterThanOrEqual(0);
    expect(popupBox!.x + popupBox!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await toolbar.boundingBox()).toMatchObject({
      width: originalToolbar!.width, height: originalToolbar!.height
    });
    expect(await timeField.boundingBox()).toMatchObject({
      width: originalTimeField!.width, height: originalTimeField!.height
    });
    await captureUiElementScreenshot(popup, testInfo, "alert-time-range");

    await from.selectOption("15:00");
    await expect(popup.getByRole("button", { name: "Choose a later end time" })).toBeDisabled();
    await expect(to).toHaveAttribute("aria-invalid", "true");
    await expect(to.locator('option[value="15:00"]')).toHaveAttribute("disabled", "");
    await to.selectOption("17:15");
    await expect(to).toHaveAttribute("aria-invalid", "false");
    await popup.getByRole("button", { name: "Done" }).click();
    await expect(popup).toBeHidden();
    await expect(summary).toBeFocused();
    await expect(summary).toHaveText("3:00 – 5:15 PM");
    expect(await toolbar.boundingBox()).toMatchObject({
      width: originalToolbar!.width, height: originalToolbar!.height
    });
    expect(await timeField.boundingBox()).toMatchObject({
      width: originalTimeField!.width, height: originalTimeField!.height
    });

    await summary.click();
    await from.press("ArrowDown");
    await expect(from).toHaveValue("15:15");
    await from.press("Escape");
    await expect(popup).toBeHidden();
    await expect(summary).toBeFocused();
    await summary.click();
    await page.getByRole("textbox", { name: "Location", exact: true }).click();
    await expect(popup).toBeHidden();
    await summary.click();
    await from.press("Tab");
    await expect(to).toBeFocused();
    await to.press("Tab");
    await expect(popup.getByRole("button", { name: "Done" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(popup).toBeHidden();

    await page.goto("/search");
    await expect(summary).toHaveText("3:15 – 5:15 PM");
    await summary.click();
    await from.selectOption("00:00");
    await to.selectOption("23:59");
    await expect(summary).toHaveText("12 AM – 11:59 PM");
    await expect(popup.getByRole("button", { name: "Done" })).toBeEnabled();
    await expectNoPageIssues(issues, testInfo);
  });

  test("keeps simulator today selectable and ends at midnight by keyboard", async ({ page }, testInfo) => {
    const issues = collectPageIssues(page);
    await page.goto("/search?mode=SIMULATOR&startTime=22%3A00&endTime=23%3A59");
    const date = page.getByLabel("Date", { exact: true });
    const today = await page.evaluate(() => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    });
    await expect(date).toHaveAttribute("min", today);
    await date.fill(today);
    await expect(date).toHaveValue(today);
    const time = page.getByRole("group", { name: "Time window", exact: true });
    await time.locator("[aria-controls='mobile-time-editor']").click();
    const from = time.getByRole("combobox", { name: "From (start time)" });
    const to = time.getByRole("combobox", { name: "To (end time)" });
    await expect(from.locator('option[value="24:00"]')).toHaveAttribute("disabled", "");
    await expect(to.locator('option[value="24:00"]')).toHaveText("Midnight");
    await to.focus();
    await to.press("End");
    await expect(to).toHaveValue("24:00");
    await expect(time.locator("[aria-controls='mobile-time-editor']")).toHaveText("10 PM – 12 AM");
    await expect(date).toHaveValue(today);
    await expectNoHorizontalOverflow(page, testInfo);
    await expectNoPageIssues(issues, testInfo);
    if (process.env.SIMULATOR_UI_EVIDENCE_DIR) {
      await page.screenshot({ path: path.join(process.env.SIMULATOR_UI_EVIDENCE_DIR, `simulator-today-midnight-${testInfo.project.name}.png`), fullPage: true });
    }
  });

  test("opens the alert calendar and selects future dates with mouse and keyboard", async ({
    page
  }, testInfo) => {
    const issues = collectPageIssues(page);
    // Hydrate against the server clock before moving only the browser clock forward.
    await page.goto("/search", { waitUntil: "networkidle" });
    await page.clock.install({ time: new Date("2030-05-15T12:00:00.000Z") });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const date = page.getByLabel("Date", { exact: true });
    await expect(date).toHaveAttribute("min", "2030-05-16");
    await date.fill("2030-05-18");
    const dateGeometry = await date.evaluate((input) => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d")!;
      context.font = getComputedStyle(input).font;
      return {
        width: input.getBoundingClientRect().width,
        textWidth: context.measureText("05/18/2030").width
      };
    });
    expect(dateGeometry.width).toBeGreaterThanOrEqual(dateGeometry.textWidth + 6);
    const trigger = page.getByRole("button", { name: "Choose alert date" });
    await trigger.click();
    const calendar = page.getByRole("dialog", { name: "Choose alert date" });
    await expect(calendar).toBeVisible();
    await expect(calendar.getByRole("heading", { name: "May 2030" })).toBeVisible();
    await expect(calendar.getByRole("button", { name: /May 15, 2030/ })).toBeDisabled();
    await expect(calendar.getByRole("button", { name: /May 18, 2030/ })).toBeFocused();
    const calendarBox = await calendar.boundingBox();
    expect(calendarBox!.x).toBeGreaterThanOrEqual(0);
    expect(calendarBox!.x + calendarBox!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.screenshot({ path: testInfo.outputPath("alert-calendar.png") });
    await calendar.screenshot({ path: testInfo.outputPath("alert-calendar-detail.png") });

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(date).toHaveValue("2030-05-19");
    await expect(calendar).toBeHidden();
    await expect(trigger).toBeFocused();

    await trigger.click();
    await calendar.locator('button[slot="next"]').click();
    await expect(calendar.getByRole("heading", { name: "June 2030" })).toBeVisible();
    await calendar.getByRole("button", { name: /June 2, 2030/ }).click();
    await expect(date).toHaveValue("2030-06-02");
    await expect(calendar).toBeHidden();

    await trigger.click();
    await page.keyboard.press("Escape");
    await expect(calendar).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.mouse.click(8, 8);
    await expect(calendar).toBeHidden();
    await expect(date).toHaveValue("2030-06-02");
    await date.fill("");
    await trigger.click();
    await expect(calendar.getByRole("button", { name: /May 16, 2030/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(date).toHaveValue("2030-05-16");
    await page.screenshot({ path: testInfo.outputPath("alert-date-field.png") });
    await expectNoPageIssues(issues, testInfo);
    await expectNoHorizontalOverflow(page, testInfo);
  });

  test("publishes the Discord community for feedback and product suggestions", async ({
    page
  }, testInfo) => {
    await page.goto("/");

    const discordLinks = page.locator('a[href="https://discord.gg/ThexF85xCd"]');
    await expect(discordLinks).toHaveCount(3);
    const navDiscordLink = page.locator(
      'a[aria-label="Join Tee Time Spot Discord for feedback and product suggestions"]'
    );
    if (testInfo.project.name.includes("mobile")) {
      await expect(navDiscordLink).toBeHidden();
    } else {
      await expect(navDiscordLink).toBeVisible();
    }
    await expect(
      page.getByRole("heading", { name: "Golf tee time alerts for the courses you want to play." })
    ).toBeVisible();
    const heroCards = page.locator(".hero-strip-item");
    await expect(heroCards).toHaveCount(3);
    const brandLogo = page.locator(".brand img");
    await expect(brandLogo).toBeVisible();
    await expect(brandLogo).toHaveAttribute("src", /icon\.svg/);
    await expect(page.locator('.hero-strip-item[href="/search"]')).toHaveCount(3);
    await expect(page.getByText("Tell us your courses", { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        "Pick the public courses you want to play and rank them by priority.",
        { exact: true }
      )
    ).toBeVisible();
    await expect(page.getByText("Book what you can now", { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        "See what's currently available and grab a tee time to hold your day.",
        { exact: true }
      )
    ).toBeVisible();
    await expect(
      page.getByText("We'll alert you when a priority opens", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText(
        "If your top picks are full, we check their public booking pages and email you when a matching spot opens.",
        { exact: true }
      )
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /Connecticut golf tee time alerts/ })
    ).toHaveAttribute("href", "/locations/connecticut");
    if (testInfo.project.name.includes("mobile")) {
      const [topbarBox, heroHeadingBox] = await Promise.all([
        page.locator(".topbar").boundingBox(),
        page.locator(".hero h1").boundingBox()
      ]);
      expect(topbarBox).not.toBeNull();
      expect(heroHeadingBox).not.toBeNull();
      expect(heroHeadingBox!.y).toBeGreaterThan(
        topbarBox!.y + topbarBox!.height + 24
      );

      const cardRects = await heroCards.evaluateAll((cards) =>
        cards.map((card) => {
          const rect = card.getBoundingClientRect();
          return {
            bottom: rect.bottom,
            top: rect.top,
            width: rect.width
          };
        })
      );
      expect(Math.abs(cardRects[0].top - cardRects[1].top)).toBeLessThanOrEqual(1);
      expect(cardRects[2].top).toBeGreaterThan(cardRects[0].bottom);
      expect(cardRects[2].width).toBeGreaterThan(cardRects[0].width * 1.9);
    } else {
      const [brandBox, heroContentBox] = await Promise.all([
        page.locator(".brand").boundingBox(),
        page.locator(".hero-content").boundingBox()
      ]);
      const moduleBoxes = await Promise.all(
        [
          ".scenario-inner",
          ".home-search-cta",
          ".how-steps-grid",
          ".home-trust-inner",
          ".community-card"
        ].map((selector) => page.locator(selector).boundingBox())
      );
      const viewport = page.viewportSize();
      expect(brandBox).not.toBeNull();
      expect(heroContentBox).not.toBeNull();
      expect(viewport).not.toBeNull();
      expect(Math.abs(brandBox!.x - heroContentBox!.x)).toBeLessThanOrEqual(1);
      for (const moduleBox of moduleBoxes) {
        expect(moduleBox).not.toBeNull();
        expect(Math.abs(moduleBox!.x - heroContentBox!.x)).toBeLessThanOrEqual(1);
        expect(
          Math.abs(moduleBox!.width - (viewport!.width - moduleBox!.x * 2))
        ).toBeLessThanOrEqual(1);
      }
    }
    await captureUiScreenshot(page, testInfo, "home-viewport");
    await expect(
      page.getByRole("heading", { name: "Built with golfers, not just for them." })
    ).toBeVisible();
    await expect(page.locator(".home-search-form")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Find public golf tee times near you." })
    ).toBeVisible();
    await expect(
      page.getByText(
        "Choose your preferred courses, date, time, and group size. Tee Time Spot checks public booking pages and emails you a direct link to the official booking page.",
        { exact: true }
      )
    ).toBeVisible();
    await expect(
      page.locator("#start").getByRole("link", { name: "Find a tee time" })
    ).toHaveAttribute("href", "/search");
    await expect(
      page.getByText(
        "Share feedback, suggest features, swap public-course tips, and help us make Tee Time Spot more useful.",
        { exact: true }
      )
    ).toBeVisible();

    const feedbackLauncher = page.getByRole("button", { name: "Open feedback form" });
    await feedbackLauncher.focus();
    await feedbackLauncher.press("Enter");
    const feedbackDialog = page.getByRole("dialog", { name: "Send feedback" });
    await expect(feedbackDialog).toBeVisible();
    await expect(page.getByRole("button", { name: "Close feedback" })).toBeFocused();
    await expect(page.getByText("Have a product suggestion?", { exact: true })).toBeVisible();
    await expect(page.locator('a[href="https://discord.gg/ThexF85xCd"]')).toHaveCount(4);
    await feedbackDialog.getByRole("button", { name: "Send feedback" }).focus();
    await page.keyboard.press("Tab");
    expect(
      await feedbackDialog.evaluate((dialog) => dialog.contains(document.activeElement)),
      "the intentionally non-modal panel should still close after focus moves back to the page"
    ).toBe(false);
    await page.keyboard.press("Escape");
    await expect(feedbackDialog).toBeHidden();
    await expect(feedbackLauncher).toBeFocused();

    if (testInfo.project.name.includes("mobile")) {
      const actionMetrics = await page.locator(".home-search-cta-button").evaluate((button) => ({
        clientWidth: button.clientWidth,
        right: button.getBoundingClientRect().right,
        scrollWidth: button.scrollWidth
      }));
      const viewportWidth = page.viewportSize()?.width ?? 0;
      expect(actionMetrics.scrollWidth).toBeLessThanOrEqual(actionMetrics.clientWidth + 1);
      expect(actionMetrics.right).toBeLessThanOrEqual(viewportWidth + 1);
    }

    await page.evaluate(() => {
      document.documentElement.style.scrollBehavior = "auto";
      window.scrollTo(0, 0);
    });
    await captureUiScreenshot(page, testInfo, "home", true);

    await expectNoHorizontalOverflow(page, testInfo);
  });

  test("publishes canonical trust and golf guide pages without layout regressions", async ({
    page
  }, testInfo) => {
    const issues = collectPageIssues(page);
    const publicPages = [
      ["/how-it-works", "How golf tee time alerts work."],
      ["/about", "Public golf openings should not require constant refreshing."],
      ["/methodology", "How Tee Time Spot decides where alerts are available."],
      ["/guides", "Golf tee time and indoor golf booking guides."],
      ["/guides/tee-time-cancellation-alerts", "How golf tee time cancellation alerts work."],
      ["/guides/public-golf-booking-windows", "When do golf courses release tee times?"],
      ["/guides/tee-time-alerts-vs-auto-booking", "Tee time alerts vs. auto-booking."],
      ["/contact", "Questions, corrections, and course tips are welcome."],
      ["/privacy", "A plain-language privacy notice for Tee Time Spot."],
      ["/terms", "Terms for an alert service—not a booking transaction."]
    ] as const;

    for (const [route, heading] of publicPages) {
      await page.goto(route, { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `https://teetimespot.com${route}`
      );
      await expectNoHorizontalOverflow(page, testInfo);
    }

    await expectNoPageIssues(issues, testInfo);
  });

  test("keeps compact navigation accessible and prioritizes the search hero", async ({
    page
  }, testInfo) => {
    await page.goto("/search");

    const navigation = page.locator(".nav-actions");
    await expect(navigation.getByRole("link", { name: "My alerts" })).toHaveAttribute(
      "href",
      "/dashboard"
    );
    await expect(navigation.getByRole("link", { name: "Find a tee time" })).toHaveAttribute(
      "href",
      "/search"
    );

    const heroImage = page.locator(".search-page-header-image");
    await expect(heroImage).toHaveAttribute("alt", "");
    await expect(heroImage).toHaveAttribute("fetchpriority", "high");
    await expect(heroImage).toHaveAttribute("loading", "eager");
    await expect(heroImage).toHaveAttribute("sizes", "100vw");

    const headerHeroSeam = await page.evaluate(() => {
      const topbar = document.querySelector<HTMLElement>(".topbar")?.getBoundingClientRect();
      const hero = document
        .querySelector<HTMLElement>(".search-page-header")
        ?.getBoundingClientRect();

      return topbar && hero ? hero.top - topbar.bottom : null;
    });
    expect(headerHeroSeam).not.toBeNull();
    expect(headerHeroSeam ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(1);

    if (testInfo.project.name.includes("mobile")) {
      await expect(page.locator(".feedback-widget")).toHaveCSS("position", "static");
    }
  });

  test("sends homepage visitors to the dedicated tee time search", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".home-search-form")).toHaveCount(0);
    await page.locator("#start").getByRole("link", { name: "Find a tee time" }).click();

    await expect(page).toHaveURL(/\/search$/);
    expect(new URL(page.url()).search).toBe("");
    await expect(
      page.getByRole("heading", { name: /^(Find public golf tee times and set a free alert\.|Find golf tee times or simulator sessions\.)$/ })
    ).toBeVisible();
  });

  test("restores an unfinished course search after navigation and refresh", async ({ page }) => {
    test.skip(!useMockedSearchProviders, "This persistence check uses deterministic course fixtures.");
    await page.route("**/api/location/geocode?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({ latitude: 41.24, longitude: -73.2 }),
        contentType: "application/json",
        status: 200
      });
    });
    await page.route("**/api/courses/discover?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({ courses: smokeCourses }),
        contentType: "application/json",
        status: 200
      });
    });
    await mockSmokeCoursePhotos(page);

    await page.goto("/search");
    await page.getByRole("textbox", { name: "Location", exact: true }).fill("Trumbull, CT");
    await page.getByRole("button", { name: /^Search$/i }).click();
    await expect(page.getByRole("heading", { name: smokeCourses[0].name }).first()).toBeVisible();
    await page.getByRole("button", { name: `Notify me for ${smokeCourses[1].name}` }).click();
    const dialog = page.getByRole("dialog", { name: "Notify me" });
    const signedOutAccount = await page.getByRole("button", {
      name: "Sign in", exact: true, includeHidden: true
    }).count() > 0;
    if (signedOutAccount) {
      await expect(page.locator(".cl-signIn-root")).toBeVisible();
      await page.getByRole("button", { name: "Close modal", exact: true }).click();
    } else {
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Close notification setup" }).click();
    }
    const selectedCourseNames = page.locator(".notify-course-name");
    await expect(selectedCourseNames).toHaveText(smokeCourses[1].name);
    await expect.poll(() =>
      page.evaluate(() => window.sessionStorage.getItem("tee-time-spot:search-draft:v1"))
    ).toContain("ui-smoke-course-2");

    await page.goto("/about");
    await page.goto("/search");
    await expect(page.getByRole("textbox", { name: "Location", exact: true })).toHaveValue(
      "Trumbull, CT"
    );
    await expect(selectedCourseNames).toHaveText(smokeCourses[1].name);

    await page.reload();
    await expect(selectedCourseNames).toHaveText(smokeCourses[1].name);
    if (signedOutAccount) {
      await expect(dialog).toBeHidden();
      await page.getByRole("button", { name: `Notify me for ${smokeCourses[1].name}` }).click();
      await expect(page.locator(".cl-signIn-root")).toBeVisible();
      await page.getByRole("button", { name: "Close modal", exact: true }).click();
    } else {
      await expect(dialog).toBeVisible();
    }
  });

  test("restores validated direct-link search details on the static route", async ({ page }) => {
    const issues = collectPageIssues(page);
    await page.route("**/api/location/geocode?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({ latitude: 38.9399, longitude: -119.9772 }),
        contentType: "application/json",
        status: 200
      });
    });
    await mockSmokeCoursePhotos(page);
    await page.route("**/api/courses/discover?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({ courses: smokeCourses }),
        contentType: "application/json",
        status: 200
      });
    });

    const date = nextSaturdayDateInputValue();
    await page.goto(
      `/search?location=South%20Lake%20Tahoe%2C%20CA&players=2&date=${date}&startTime=08%3A30&endTime=12%3A00&holes=18&radius=25&latitude=38.9399&longitude=-119.9772`
    );

    await expect(page.getByRole("textbox", { name: "Location", exact: true })).toHaveValue(
      "South Lake Tahoe, CA"
    );
    await expect(page.locator("#players")).toHaveValue("2");
    await expect(page.locator("#date")).toHaveValue(date);
    await expect(page.locator("#startTime")).toHaveValue("08:30");
    await expect(page.locator("#endTime")).toHaveValue("12:00");
    await expect(page.locator("#searchRadius")).toHaveValue("25");
    await expect(page.getByRole("button", { name: "18-hole" })).toHaveAttribute("aria-pressed", "true");

    const discoveryRequest = page.waitForRequest((request) =>
      request.url().includes("/api/courses/discover?")
    );
    await page.getByRole("button", { name: /^Search$/i }).click();
    const discoveryUrl = new URL((await discoveryRequest).url());
    expect(discoveryUrl.searchParams.get("latitude")).toBe("38.9399");
    expect(discoveryUrl.searchParams.get("longitude")).toBe("-119.9772");
    expect(discoveryUrl.searchParams.get("radiusMeters")).toBe("40234");
    await expectNoPageIssues(issues, test.info());
  });

  test("keeps search labels and supporting copy at AA contrast colors", async ({ page }) => {
    if (useMockedSearchProviders) {
      await mockSmokeCourseSearch(page);
    }
    await page.goto("/search");

    await expect(page.locator("form[aria-label='Course search filters'] [data-filter] > label").first()).toHaveCSS(
      "color",
      "rgb(82, 107, 98)"
    );
    await expect(page.locator("[aria-label='Course layout'] button").filter({ hasText: "9-hole" })).toHaveCSS(
      "color",
      "rgb(82, 107, 98)"
    );
    await expect(page.locator("[data-filter='distance'] [class*='range'] > span").first()).toHaveCSS(
      "color",
      "rgb(82, 107, 98)"
    );
    await expect(page.locator(".missing-course-heading > p")).toHaveCSS(
      "color",
      "rgb(83, 109, 101)"
    );
    await expect(page.locator(".site-footer-bottom p")).toHaveCSS(
      "color",
      "rgba(255, 255, 255, 0.65)"
    );
    await expect(page.getByText("Your courses", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Course layout" })).toBeVisible();
    await expect(page.locator("form[aria-label='Course search filters'] button[type='submit']")).toHaveCSS(
      "background-color",
      "rgb(179, 95, 16)"
    );

    if (useMockedSearchProviders) {
      await page.getByRole("textbox", { name: "Location", exact: true }).fill("Trumbull, CT");
      await page.getByRole("button", { name: /^Search$/i }).click();
      const firstCourse = page.locator(".course-row").first();
      await expect(firstCourse).toBeVisible();
      await expect(firstCourse.locator(".figma-course-pill.is-detail").first()).toHaveCSS(
        "color",
        "rgb(82, 107, 96)"
      );
      await expect(firstCourse.locator(".course-address-link")).toHaveCSS(
        "color",
        "rgb(82, 107, 96)"
      );
      await expect(firstCourse.locator(".course-monitoring-status small")).toHaveCSS(
        "color",
        "rgb(82, 107, 96)"
      );
      await expect(page.locator(".course-pricing-note").first()).toHaveCSS(
        "color",
        "rgb(82, 107, 96)"
      );
    }
  });

  test("keeps homepage supporting text at AA contrast colors", async ({ page }) => {
    await page.goto("/");

    await expect(page.locator(".scenario-section .eyebrow")).toHaveCSS(
      "color",
      "rgb(109, 191, 156)"
    );
    await expect(page.locator(".scenario-plan > .scenario-label")).toHaveCSS(
      "color",
      "rgb(163, 170, 167)"
    );
    await expect(page.locator(".scenario-result > .scenario-label")).toHaveCSS(
      "color",
      "rgb(109, 191, 156)"
    );
    await expect(page.locator(".home-search-cta-copy")).toHaveCSS(
      "color",
      "rgb(69, 103, 93)"
    );
    await expect(page.locator(".community-eyebrow > p")).toHaveCSS(
      "color",
      "rgb(255, 255, 255)"
    );
    await expect(page.locator(".community-action > span")).toHaveCSS(
      "color",
      "rgb(255, 255, 255)"
    );
  });

  test("shows when the current location has been selected", async ({ context, page }) => {
    await context.grantPermissions(["geolocation"], { origin: smokeOrigin });
    await context.setGeolocation({ latitude: 41.242, longitude: -73.209 });
    let discoveryRequests = 0;
    let geocodeRequests = 0;
    await page.route("**/api/courses/discover?**", async (route) => {
      discoveryRequests += 1;
      await route.fulfill({
        body: JSON.stringify({ courses: [] }),
        contentType: "application/json",
        status: 200
      });
    });
    await page.route("**/api/location/geocode?**", async (route) => {
      geocodeRequests += 1;
      await route.abort();
    });

    await page.goto("/search");
    const searchLocation = page.getByRole("textbox", { name: "Location", exact: true });
    await page.getByRole("button", { name: "Use current location" }).click();
    await expect(searchLocation).toHaveValue("Current location");
    await expect(
      page.getByRole("status").filter({ hasText: "Current location selected" })
    ).toBeVisible();
    expect(discoveryRequests).toBe(0);

    await page.getByLabel("Players").selectOption("2");
    await page.getByRole("button", { name: /^Search$/i }).click();
    await expect.poll(() => discoveryRequests).toBe(1);
    expect(geocodeRequests).toBe(0);
  });

  test("describes an invalid location without exposing an API payload", async ({ page }) => {
    await page.route("**/api/location/geocode?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({
          error:
            "We couldn't find that location. Check the city, state, or ZIP code and try again."
        }),
        contentType: "application/json",
        status: 404
      });
    });

    await page.goto("/search");
    const locationInput = page.getByRole("textbox", { name: "Location", exact: true });
    await locationInput.fill("zzzz invalid location 00000");
    await page.getByRole("button", { name: /^Search$/i }).click();

    const error = page.locator("#location-search-error");
    await expect(error).toHaveText(
      "We couldn't find that location. Check the city, state, or ZIP code and try again."
    );
    await expect(error).not.toContainText('{"error"');
    await expect(locationInput).toHaveAttribute("aria-invalid", "true");
    await expect(locationInput).toHaveAttribute("aria-describedby", "location-search-error");
  });

  test("turns a zero-result search into a bounded wider search", async ({ page }) => {
    const requestedRadii: string[] = [];
    let releaseWiderSearch!: () => void;
    const widerSearchRelease = new Promise<void>((resolve) => {
      releaseWiderSearch = resolve;
    });
    await page.route("**/api/location/geocode?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({ latitude: 45.52, longitude: -109.44 }),
        contentType: "application/json",
        status: 200
      });
    });
    await page.route("**/api/courses/discover?**", async (route) => {
      const requestedRadius = new URL(route.request().url()).searchParams.get("radiusMeters") ?? "";
      requestedRadii.push(requestedRadius);
      if (requestedRadius === "48280") {
        await widerSearchRelease;
      }
      await route.fulfill({
        body: JSON.stringify({ courses: [] }),
        contentType: "application/json",
        status: 200
      });
    });

    await page.goto("/search");
    const distance = page.getByRole("slider", { name: "Distance from me" });
    await expect(distance).toHaveAttribute("min", "5");
    await expect(distance).toHaveAttribute("max", "30");
    await expect(distance).toHaveAttribute("step", "5");
    await expect(distance).toHaveValue("15");

    await page.getByRole("textbox", { name: "Location", exact: true }).fill("59001");
    await page.getByRole("button", { name: /^Search$/i }).click();
    await expect(
      page.getByRole("heading", { name: "No public courses found within 15 miles." })
    ).toBeVisible();

    await page.getByRole("button", { name: "Search 30 miles" }).click();
    await expect(distance).toHaveValue("30");
    await expect(page.getByRole("status").filter({ hasText: "Searching public courses" })).toHaveText(
      "Searching public courses within 30 miles…"
    );
    await expect(
      page.getByRole("heading", { name: "No public courses found within 30 miles." })
    ).toHaveCount(0);

    releaseWiderSearch();
    await expect(
      page.getByRole("heading", { name: "No public courses found within 30 miles." })
    ).toBeVisible();
    await expect(
      page.getByText("You searched the full 30-mile range.", { exact: false })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Search", exact: true })).toBeEnabled();
    expect(requestedRadii).toEqual(["24140", "48280"]);
  });

  test("uses singular result copy and keeps mobile search controls readable", async ({
    context,
    page
  }, testInfo) => {
    await context.grantPermissions(["geolocation"], { origin: smokeOrigin });
    await context.setGeolocation({ latitude: 43.7667, longitude: -103.5988 });
    await page.route("**/api/courses/discover?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({
          courses: [
            {
              googlePlaceId: "ui-smoke-single-course",
              name: "Rocky Knolls Golf Course",
              address: "25153 Wazi Ln, Custer, SD 57730",
              latitude: 43.7667,
              longitude: -103.5988,
              distanceMeters: 3100,
              website: "https://example.com/rocky-knolls"
            }
          ]
        }),
        contentType: "application/json",
        status: 200
      });
    });

    await page.goto("/search");

    const filterLayout = await page.locator("form[aria-label='Course search filters']").evaluate((toolbar) => {
      const box = (selector: string) => {
        const element = toolbar.querySelector<HTMLElement>(selector);
        const rect = element?.getBoundingClientRect();
        return rect
          ? { bottom: rect.bottom, height: rect.height, left: rect.left, top: rect.top, width: rect.width }
          : null;
      };

      return {
        dateField: box("[data-filter='date']"),
        distance: box("[data-filter='distance']"),
        hasSimulator: toolbar.querySelector("[aria-label='Venue type']") !== null,
        holes: box("[data-filter='layout']"),
        location: box("[data-filter='location']"),
        players: box('label[for="players"]'),
        search: box("button[type='submit']"),
        time: box("[data-filter='time']"),
        toolbar: toolbar.getBoundingClientRect().toJSON()
      };
    });

    expect(filterLayout.location).not.toBeNull();
    expect(filterLayout.players).not.toBeNull();
    expect(filterLayout.dateField).not.toBeNull();
    expect(filterLayout.time).not.toBeNull();
    expect(filterLayout.holes).not.toBeNull();
    expect(filterLayout.distance).not.toBeNull();
    expect(filterLayout.search).not.toBeNull();
    const width = page.viewportSize()!.width;
    if (width <= 620) {
      expect(filterLayout.location!.width).toBeGreaterThan(filterLayout.players!.width * 1.9);
      expect(filterLayout.players!.top).toBeGreaterThan(filterLayout.location!.bottom - 2);
      expect(filterLayout.distance!.top).toBeGreaterThan(filterLayout.holes!.bottom - 2);
      expect(filterLayout.search!.top).toBeGreaterThan(filterLayout.distance!.bottom - 2);
      expect(filterLayout.search!.width).toBeGreaterThan(filterLayout.location!.width * 0.9);
    } else if (width <= 1120) {
      expect(filterLayout.location!.top).toBeCloseTo(filterLayout.dateField!.top, 0);
      expect(filterLayout.time!.top).toBeCloseTo(filterLayout.players!.top, 0);
      expect(filterLayout.holes!.top).toBeGreaterThan(filterLayout.time!.bottom);
    } else {
      expect(filterLayout.location!.top).toBeCloseTo(filterLayout.players!.top, 0);
      expect(filterLayout.time!.top).toBeCloseTo(filterLayout.dateField!.top, 0);
      expect(filterLayout.holes!.top).toBeGreaterThan(filterLayout.time!.bottom);
      expect(filterLayout.search!.top).toBeCloseTo(filterLayout.time!.top, 0);
    }
    await expect(page.locator("form[aria-label='Course search filters'] button[type='submit']")).toHaveCSS(
      "background-color",
      "rgb(179, 95, 16)"
    );
    await expect(page.locator("form[aria-label='Course search filters'] button[type='submit']")).toHaveCSS("color", "rgb(255, 255, 255)");

    await page.getByRole("button", { name: "Use current location" }).click();
    await page.getByRole("button", { name: /^Search$/i }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "1 course near Current location" })
    ).toBeVisible();
  });

  test("matches the Figma card font, photo, and metadata row", async ({ page }, testInfo) => {
    test.skip(!useMockedSearchProviders, "This visual contract uses deterministic course fixtures.");
    const issues = collectPageIssues(page);
    await mockSmokeCourseSearch(page);
    await page.goto("/search");

    const locationInput = page.getByRole("textbox", { name: "Location", exact: true });
    await locationInput.fill("Trumbull, CT");
    await locationInput.press("Enter");

    const firstCourse = page.locator(".course-row").first();
    await expect(firstCourse).toBeVisible();
    await expect.poll(async () =>
      firstCourse.locator("img.course-thumbnail").evaluate((image) => {
        const element = image as HTMLImageElement;
        return element.complete && element.naturalWidth > 0;
      })
    ).toBe(true);
    await expect(firstCourse.getByText("Public", { exact: true })).toBeVisible();
    await expect(firstCourse.getByText("4.3", { exact: true })).toBeVisible();
    await expect(firstCourse.getByText(/3\.2 mi/)).toBeVisible();
    await expect(firstCourse.getByText(/18H/)).toBeVisible();
    await expect(firstCourse.getByText(/9H/)).toHaveCount(0);
    await expect(firstCourse.getByText(/Par 72/)).toBeVisible();
    await expect(firstCourse.getByLabel("Estimated 18-hole course cost $48")).toBeVisible();
    const addButton = firstCourse.getByRole("button", { name: /Notify me.*for Tashua Knolls/i });
    await expect(addButton).toHaveText("Notify me");
    expect(await addButton.evaluate((button) => ({
      backgroundColor: window.getComputedStyle(button).backgroundColor,
      color: window.getComputedStyle(button).color
    }))).toEqual({
      backgroundColor: "rgb(18, 30, 39)",
      color: "rgb(255, 255, 255)"
    });
    const notifyCaption = firstCourse.locator(".course-notify-caption");
    if (testInfo.project.name.includes("mobile")) {
      await expect(notifyCaption).toBeHidden();
    } else {
      await expect(notifyCaption).toHaveText("when new tee times become available");
      await expect(notifyCaption).toBeVisible();
      await expect(addButton.locator("svg")).toHaveCSS("color", "rgb(226, 138, 47)");
      const { guideBox, siteBox, notifyBox, captionBox } = await firstCourse.evaluate((card) => {
        const box = (selector: string) => {
          const element = card.querySelector(selector);
          if (!element) return null;
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y, width, height };
        };
        return {
          guideBox: box(".course-profile-button"),
          siteBox: box('.course-actions a[target="_blank"]'),
          notifyBox: box(".figma-add-button"),
          captionBox: box(".course-notify-caption")
        };
      });
      expect(guideBox).not.toBeNull();
      expect(siteBox).not.toBeNull();
      expect(notifyBox).not.toBeNull();
      expect(captionBox).not.toBeNull();
      expect(Math.abs(guideBox!.width - siteBox!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(siteBox!.width - notifyBox!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(guideBox!.x - notifyBox!.x)).toBeLessThanOrEqual(1);
      expect(siteBox!.y).toBeGreaterThanOrEqual(guideBox!.y + guideBox!.height);
      expect(notifyBox!.y).toBeGreaterThanOrEqual(siteBox!.y + siteBox!.height);
      expect(captionBox!.y).toBeGreaterThanOrEqual(notifyBox!.y + notifyBox!.height);
    }
    expect(await firstCourse.evaluate((card) => window.getComputedStyle(card).fontFamily)).toMatch(
      /Inter/i
    );
    const verifiedEighteenHoleCourse = page.locator(".course-row").filter({
      hasText: "H. Smith Richardson Golf Course"
    });
    await expect(verifiedEighteenHoleCourse.getByText(/18H/)).toBeVisible();
    await expect(verifiedEighteenHoleCourse.getByText(/9H/)).toHaveCount(0);
    await expect(verifiedEighteenHoleCourse.getByText(/Par 72/)).toBeVisible();
    await expect(verifiedEighteenHoleCourse.locator(".figma-course-pill.is-price")).toHaveCount(0);
    await captureUiElementScreenshot(firstCourse, testInfo, "course-alert-actions");
    await expectNoPageIssues(issues, testInfo);
  });

  test("routes a course access inaccuracy to feedback instead of the shortlist", async ({
    page
  }, testInfo) => {
    test.skip(!useMockedSearchProviders, "This interaction uses deterministic course fixtures.");
    const issues = collectPageIssues(page);

    await page.route("**/api/location/geocode?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({ latitude: 41.24, longitude: -73.2 }),
        contentType: "application/json",
        status: 200
      });
    });
    await page.route("**/api/courses/discover?**", async (route) => {
      await route.fulfill({
        body: JSON.stringify({
          courses: [
            {
              address: "1 Review Rd, Trumbull, CT",
              googlePlaceId: "ui-smoke-access-review",
              latitude: 41.24,
              longitude: -73.2,
              monitoringSupport: "MANUAL_ONLY",
              name: "Review This Golf Course",
              publicAccessStatus: "REVIEW_REQUIRED",
              timeZone: "America/New_York"
            }
          ]
        }),
        contentType: "application/json",
        status: 200
      });
    });

    await page.goto("/search");
    const locationInput = page.getByRole("textbox", { name: "Location", exact: true });
    await locationInput.fill("Trumbull, CT");
    await locationInput.press("Enter");

    const courseCard = page.locator(".course-row").filter({
      hasText: "Review This Golf Course"
    });
    await expect(courseCard).toBeVisible();
    await expect(courseCard.getByText("Needs review", { exact: true })).toHaveCount(0);
    await expect(
      courseCard.getByText(
        "Our current information says this course may not be public.",
        { exact: true }
      )
    ).toHaveCount(0);
    await expect(
      courseCard.getByRole("button", { name: "Notify me for Review This Golf Course" })
    ).toHaveCount(0);
    await expect(courseCard.getByText("Private or invalid course record")).toBeVisible();
    await expect(
      courseCard.getByText(
        "Current exact identity evidence shows that this is private, not a playable public course, or no longer a valid course record."
      )
    ).toBeVisible();
    await expect(
      courseCard.getByText(/cannot check this course automatically yet/i)
    ).toHaveCount(0);

    await courseCard
      .getByRole("button", {
        name: "Report inaccuracy for Review This Golf Course"
      })
      .click();

    const feedbackDialog = page.getByRole("dialog", { name: "Send feedback" });
    await expect(feedbackDialog).toBeVisible();
    await expect(feedbackDialog.getByLabel("Details")).toHaveValue(
      /I think Review This Golf Course at 1 Review Rd, Trumbull, CT is a public golf course/
    );
    await expectNoPageIssues(issues, testInfo);
  });

  test("course notifications preserve filters and offer group recipients", async ({ page }, testInfo) => {
    const issues = collectPageIssues(page);
    if (useMockedSearchProviders) await mockSmokeCourseSearch(page);
    let savedPayload: Record<string, unknown> | undefined;
    let savedReferral: string | undefined;
    // Every alert write is intercepted: this test never starts a customer workflow.
    await page.route("**/api/searches", async route => {
      savedPayload = route.request().postDataJSON();
      savedReferral = route.request().headers()["x-tee-time-spot-referral"];
      await route.fulfill({ status: 201, json: { search: { id: "ui-notify-alert" } } });
    });
    if (smokeHostname === "127.0.0.1" || smokeHostname === "localhost") {
      // Chromium treats a fulfilled document as public-network traffic; allow its local dev socket.
      if (smokeHostname === "127.0.0.1") {
        await page.context().grantPermissions(["local-network-access"], { origin: smokeOrigin });
      }
      await page.addInitScript(() => {
        sessionStorage.setItem("tee-time-spot:discovery-source", "SOCIAL_FACEBOOK");
        Object.defineProperty(navigator, "share", {
          value: async (data: ShareData) => sessionStorage.setItem("test-invite", JSON.stringify(data))
        });
      });
      await page.route("**/api/favorites", route => route.fulfill({ json: { favorites: [] } }));
      // Supply signed-in component props only in this intercepted local document.
      // Server authentication stays unchanged and every alert write is mocked above.
      await page.route(`${smokeOrigin}/search`, async route => {
        const response = await route.fetch();
        const body = await response.text();
        const accountProps = '\\"accountEmail\\":\\"$undefined\\",\\"accountEnabled\\":false,\\"accountSignedIn\\":false';
        expect(body).toContain(accountProps);
        const dialogStart = body.indexOf('<dialog class="notify-alert-dialog"');
        const dialogEnd = body.indexOf("</dialog>", dialogStart);
        expect(dialogStart).toBeGreaterThan(-1);
        const dialogHtml = body.slice(dialogStart, dialogEnd);
        const signedInDialog = dialogHtml
          .replace("Account access unavailable", "Start getting alerts")
          .replace("Account access is temporarily unavailable, so alerts cannot be created.",
            "We&#x27;ll email matching openings. You can manage this alert from My alerts.");
        await route.fulfill({ response, body: body
          .replace(dialogHtml, signedInDialog)
          .replace(accountProps,
            '\\"accountEmail\\":\\"golfer@example.com\\",\\"accountEnabled\\":true,\\"accountSignedIn\\":true') });
      });
    }
    // Wait for hydration itself. Background prefetches can keep this page busy.
    const hydrated = page.waitForRequest(request =>
      request.url() === smokeOrigin + "/api/analytics/events" &&
      request.postDataJSON()?.name === "page_viewed"
    );
    await page.goto("/search", { waitUntil: "domcontentloaded" });
    await hydrated;
    await expect(page.getByText("Your courses", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Notify me" })).toBeHidden();
    const location = page.getByRole("textbox", { name: "Location", exact: true });
    await location.fill("Trumbull, CT");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.locator(".course-row").first()).toBeVisible();
    const chosenCard = page.locator(".course-row").filter({ has: page.getByRole("button", { name: /Notify me.*for / }) }).first();
    const courseName = await chosenCard.getByRole("heading").innerText();
    const date = await page.locator("#date").inputValue();
    await chosenCard.getByRole("button", { name: /Notify me.*for / }).click();
    const dialog = page.getByRole("dialog", { name: "Notify me" });
    // Hosted signed-out users go directly to Clerk. Local setup mode shows a safe disabled dialog.
    if (!(await dialog.isVisible())) {
      await expect(page.locator(".cl-signIn-root")).toBeVisible();
      expect(savedPayload).toBeUndefined();
      await expect.poll(() => page.evaluate(() => window.sessionStorage.getItem("tee-time-spot:search-draft:v1"))).toContain(courseName);
      return;
    }
    await expect(dialog.locator(".notify-course-name")).toHaveText(courseName);
    await expect(dialog.locator(".figma-alert-preview")).toContainText("4 players");
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.width).toBeLessThanOrEqual(420);
    expect(dialogBox!.height).toBeLessThan(600);
    await captureUiScreenshot(page, testInfo, "notify-popup");
    await dialog.getByRole("textbox", { name: "Additional recipient 1" }).fill("friend@example.com");
    await dialog.getByRole("button", { name: "Add another recipient" }).click();
    await dialog.getByRole("textbox", { name: "Additional recipient 2" }).fill("second@example.com");
    await expect(dialog.locator("#alertEmail")).toHaveAttribute("readonly", "");
    expect(savedPayload).toBeUndefined();
    const submit = dialog.getByRole("button", { name: /Start getting alerts|Account access unavailable/ });
    if (await submit.isEnabled()) {
      await submit.click();
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/\/search$/);
      await expect(page.getByText("Your alert is created", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "View my alerts" })).toHaveAttribute("href", "/dashboard?created=ui-notify-alert");
      expect(savedPayload?.date).toBe(date);
      expect(savedPayload?.additionalEmails).toEqual(["friend@example.com", "second@example.com"]);
      expect((savedPayload?.courses as unknown[])).toHaveLength(1);
      await captureUiScreenshot(page, testInfo, "alert-created");
      const invite = page.getByRole("button", { name: "Invite a golf buddy" });
      await expect(invite).toBeVisible();
      if (smokeHostname === "127.0.0.1" || smokeHostname === "localhost") {
        expect(savedReferral).toBe("SOCIAL_FACEBOOK");
        await invite.click();
        const data = await page.evaluate(() => JSON.parse(sessionStorage.getItem("test-invite") ?? "null"));
        expect(data.url).toBe("https://teetimespot.com/?ref=friend");
        expect(JSON.stringify(data)).not.toMatch(/example.com|ui-notify-alert|Trumbull|dashboard/);
        expect(JSON.stringify(data)).not.toContain(courseName);
        await expectNoHorizontalOverflow(page, testInfo);
      }
      await page.getByRole("button", { name: "Select more courses" }).click();
      await expect(page.getByText("Your alert is created", { exact: true })).toBeHidden();
      await expect(page).toHaveURL(/\/search$/);
      await expect(location).toHaveValue("Trumbull, CT");
      await expect(page.getByLabel("Date", { exact: true })).toHaveValue(date);
      await chosenCard.getByRole("button", { name: /Notify me.*for / }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("textbox", { name: "Additional recipient 1" })).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    } else {
      await dialog.getByRole("button", { name: "Close notification setup" }).press("Enter");
      await expect(dialog).toBeHidden();
      await chosenCard.getByRole("button", { name: /Notify me.*for / }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("textbox", { name: "Additional recipient 1" })).toHaveValue("friend@example.com");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
    await expectNoHorizontalOverflow(page, testInfo);
    await expectNoPageIssues(issues, testInfo);
  });

  test("keeps the untouched alert date valid across a local-day rollover", async ({
    page
  }, testInfo) => {
    const issues = collectPageIssues(page);
    await page.goto("/search");
    const dateInput = page.getByLabel("Date", { exact: true });
    const originalDate = await dateInput.inputValue();
    const futureTime = await page.evaluate(() => Date.now() + 14 * 24 * 60 * 60 * 1_000);

    await page.clock.setFixedTime(futureTime);
    const expected = await page.evaluate(() => {
      const format = (value: Date) => {
        const year = value.getFullYear();
        const month = String(value.getMonth() + 1).padStart(2, "0");
        const day = String(value.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
      };
      const now = new Date();
      const minimum = new Date(now);
      minimum.setDate(minimum.getDate() + 1);
      const nextSaturday = new Date(now);
      nextSaturday.setDate(
        nextSaturday.getDate() + ((6 - nextSaturday.getDay() + 7) % 7 || 7)
      );
      return {
        minimum: format(minimum),
        nextSaturday: format(nextSaturday)
      };
    });

    await page.evaluate(() => window.dispatchEvent(new Event("focus")));

    await expect(dateInput).toHaveAttribute("min", expected.minimum);
    await expect(dateInput).toHaveValue(expected.nextSaturday);
    expect(await dateInput.inputValue()).not.toBe(originalDate);
    expect(await dateInput.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(
      true
    );
    await expectNoPageIssues(issues, testInfo);
  });

  test.describe("course-local date picker", () => {
    test.use({ timezoneId: "Asia/Tokyo" });

    test.beforeEach(async ({ page }) => {
      await page.clock.setFixedTime(new Date("2026-09-30T03:16:30.000Z"));
      const newYork = { ...smokeCourses[0], photoReference: undefined };
      const tokyo = {
        ...smokeCourses[1],
        googlePlaceId: "date-picker-tokyo",
        name: "Tokyo Public Course",
        photoReference: undefined,
        timeZone: "Asia/Tokyo"
      };
      await page.addInitScript(({ courses, selectedCourses }) => {
        window.sessionStorage.setItem("tee-time-spot:search-draft:v1", JSON.stringify({
          date: "2026-09-30", courses, selectedCourses
        }));
      }, { courses: [newYork, tokyo], selectedCourses: [newYork] });
      // Fence application APIs so these picker checks cannot create alerts or query providers.
      await page.route((url) =>
        url.origin === smokeOrigin && url.pathname.startsWith("/api/"), async (route) => {
        expect(new URL(route.request().url()).pathname).toBe("/api/analytics/events");
        await route.fulfill({
          body: JSON.stringify({ event: { id: "date-picker-event" } }),
          contentType: "application/json",
          status: 201
        });
      });
    });

    test("allows course-local tomorrow in a browser already on that date", async ({ page }) => {
      await page.goto("/search");
      await expect(page.getByRole("heading", { name: "Tashua Knolls Golf Course" }).first())
        .toBeVisible();
      expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(
        "Asia/Tokyo"
      );
      expect(await page.evaluate(() => new Date().getDate())).toBe(30);
      const close = page.getByRole("button", { name: "Close notification setup" });
      if (await close.isVisible()) await close.click();
      const dateInput = page.getByLabel("Date", { exact: true });
      await expect(dateInput).toHaveAttribute("min", "2026-09-30");
      await expect(dateInput).toHaveValue("2026-09-30");
      expect(await dateInput.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
      await dateInput.fill("2026-09-30");
      await dateInput.press("Tab");

      await page.clock.setFixedTime(new Date("2026-09-30T04:00:01.000Z"));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(dateInput).toHaveAttribute("min", "2026-10-01");
      await expect(dateInput).toHaveValue("2026-09-30");
      await expect(dateInput).toHaveAttribute("aria-invalid", "true");
      expect(await dateInput.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(false);
    });

    test("uses the notification course's date floor when switching courses", async ({ page }) => {
      await page.addInitScript(() => Object.defineProperty(window, "Clerk", { value: { openSignIn: async () => {} }, configurable: true }));
      await page.goto("/search");
      await expect(page.getByRole("heading", { name: "Tashua Knolls Golf Course" }).first()).toBeVisible();
      const close = page.getByRole("button", { name: "Close notification setup" });
      if (await close.isVisible()) await close.click();
      const dateInput = page.getByLabel("Date", { exact: true });
      await expect(dateInput).toHaveAttribute("min", "2026-09-30");
      await dateInput.fill("2026-09-30");
      await dateInput.press("Tab");
      await page.getByRole("button", { name: "Notify me for Tokyo Public Course" }).click();
      if (await close.isVisible()) await close.click();
      await expect(dateInput).toHaveAttribute("min", "2026-10-01");
      await expect(dateInput).toHaveValue("2026-09-30");
      expect(await dateInput.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(false);
      await page.getByRole("button", { name: "Notify me for Tashua Knolls Golf Course" }).click();
      if (await close.isVisible()) await close.click();
      await expect(dateInput).toHaveAttribute("min", "2026-09-30");
      await expect(dateInput).toHaveValue("2026-09-30");
      expect(await dateInput.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
    });
  });

  test("dashboard access state is clear and layout is stable", async ({ page }, testInfo) => {
    const issues = collectPageIssues(page);

    await page.goto("/dashboard");

    await expect(
      page.getByRole("heading", {
        name: /My Alerts|Sign in to manage searches|Dashboard setup needed|Account access is temporarily unavailable/i
      })
    ).toBeVisible();
    await expect(
      page
        .getByRole("main")
        .getByRole("link", {
          name: /Find a tee time|Find another course|Back to search|Preview intake/i
        })
        .first()
    ).toBeVisible();

    const signedOutHeading = page.getByRole("heading", { name: "Sign in to manage searches" });
    if (await signedOutHeading.isVisible()) {
      await expect(page.getByRole("main").getByRole("button", { name: "Sign in" })).toBeVisible();
      await expect(
        page.getByRole("main").getByRole("link", { name: "Back to search" })
      ).toBeVisible();

      if (testInfo.project.name.includes("mobile")) {
        await expect(page.locator(".topbar").getByRole("button", { name: "Sign in" })).toBeVisible();
      }
    }

    const feedbackWidget = page.locator(".feedback-widget");
    await expect(feedbackWidget).toHaveCSS("position", "static");
    const feedbackLauncher = page.getByRole("button", { name: "Open feedback form" });
    const feedbackPlacement = await page.evaluate(() => ({
      mainBottom: document.querySelector("main")!.getBoundingClientRect().bottom,
      launcherTop: document.querySelector(".feedback-launcher")!.getBoundingClientRect().top
    }));
    expect(feedbackPlacement.launcherTop).toBeGreaterThanOrEqual(feedbackPlacement.mainBottom);
    await feedbackLauncher.click();
    const feedbackDialog = page.getByRole("dialog", { name: "Send feedback" });
    await expect(feedbackDialog).toBeVisible();
    await expect(page.getByRole("button", { name: "Close feedback" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(feedbackDialog).toBeHidden();
    await expect(feedbackLauncher).toBeFocused();

    if (testInfo.project.name.includes("mobile")) {
      await expect(
        page.getByRole("button", { name: "Open feedback form" }).getByText("Feedback")
      ).toBeVisible();

      const alertRows = page.locator(".dashboard-alert-summary");
      if (await alertRows.count() > 0) {
        const mobileCourseLayout = await alertRows.first().evaluate((row) => {
          const image = row.querySelector<HTMLElement>(".dashboard-course-image");
          const rowRect = row.getBoundingClientRect();
          const imageRect = image?.getBoundingClientRect();

          return {
            imageAspectRatio:
              imageRect && imageRect.width > 0 ? imageRect.height / imageRect.width : 0,
            imageWidth: imageRect?.width ?? 0,
            rowHeight: rowRect.height
          };
        });
        expect(mobileCourseLayout.imageWidth).toBe(48);
        expect(mobileCourseLayout.imageAspectRatio).toBe(1);
        expect(mobileCourseLayout.rowHeight).toBeLessThan(180);
        await alertRows.first().click();
        await expect(page.locator(".dashboard-alert-body").first()).toBeVisible();
      }
    }

    const bodyText = await page.locator("body").innerText();
    expect(
      bodyText,
      "dashboard should explain whether searches are manageable, signed out, or setup-blocked"
    ).toMatch(/My Alerts|sign in|account|setup needed/i);
    expect(bodyText, "dashboard should avoid implementation jargon").not.toMatch(
      /\b(Codex|Postgres|Clerk|Neon|DATABASE_URL|Prisma|POC)\b/i
    );
    expect(bodyText, "public dashboard should not expose recipient email addresses").not.toMatch(
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
    );
    expect(bodyText, "dashboard should not imply Tee Time Spot completes tee times itself").not.toMatch(
      /Tee Time Spot books|we book|books tee times/i
    );

    await expectNoHorizontalOverflow(page, testInfo);
    await expectInteractiveElementsAreUsable(page, testInfo);
    await expectNoPageIssues(issues, testInfo);
  });

  test("private operator overview is concealed while signed out", async ({ page }, testInfo) => {
    const response = await page.goto("/operator");

    if (smokeHostname === "127.0.0.1" || smokeHostname === "localhost") {
      expect(response?.status()).toBe(404);
    } else {
      expect(page.url()).toMatch(/^https:\/\/accounts\.teetimespot\.com\/sign-in(?:\?|$)/);
      expect(response?.status()).toBe(200);
    }
    await expect(page.getByRole("link", { name: "Site overview" })).toHaveCount(0);
    expect(
      await page.locator("body").innerText(),
      "the signed-out response must not expose operator identity or registered-user data"
    ).not.toMatch(/derekpaulhoffman@gmail\.com/i);

    await expectNoHorizontalOverflow(page, testInfo);
  });

  test("alert email preview is accessible and stable", async ({ page }, testInfo) => {
    const issues = collectPageIssues(page);

    await page.goto("/email-preview");

    await expect(page.getByRole("heading", { name: "Instant alert" })).toBeVisible();
    await expect(page.locator("body")).toContainText("Match and status alerts");
    await expect(page.locator("body")).toContainText(
      "Daily morning emails are disabled"
    );
    const instantFrame = page.frameLocator("iframe[title='Rendered instant alert email']");
    await expect(instantFrame.locator("body")).toContainText("NEW TEE TIME ALERT");
    await expect(instantFrame.locator("body")).toContainText("Pinebrook Golf Club");
    await expect(instantFrame.locator("body")).toContainText("18 holes");
    const teeTimes = instantFrame.locator(".time-pill-cell");
    await expect(teeTimes.filter({ hasText: "9:30 AM" }).locator("[data-round-length]")).toHaveText("18 holes");
    await expect(teeTimes.filter({ hasText: "12:28 PM" }).locator("[data-round-length]")).toHaveText("9 holes");
    await expect(
      instantFrame.getByRole("link", { name: "Open official booking page" }).first()
    ).toBeVisible();
    await expect(instantFrame.locator("body")).not.toContainText("What we're watching for you");

    const instantFrameLocator = page.locator("iframe[title='Rendered instant alert email']");
    await expect
      .poll(async () =>
        instantFrameLocator.evaluate((element) => {
          const frame = element as HTMLIFrameElement;
          const document = frame.contentDocument;
          const contentHeight = Math.max(
            document?.documentElement.scrollHeight ?? 0,
            document?.body?.scrollHeight ?? 0
          );
          return frame.getBoundingClientRect().height - contentHeight;
        })
      )
      .toBeGreaterThanOrEqual(-2);
    const instantMetrics = await instantFrameLocator.evaluate((element) => {
        const frame = element as HTMLIFrameElement;
        const document = frame.contentDocument;
        return {
          contentHeight: Math.max(
            document?.documentElement.scrollHeight ?? 0,
            document?.body?.scrollHeight ?? 0
          ),
          contentWidth: document?.documentElement.scrollWidth ?? 0,
          frameHeight: frame.getBoundingClientRect().height,
          viewportWidth: document?.documentElement.clientWidth ?? 0
        };
      });
    expect(instantMetrics.contentWidth).toBeLessThanOrEqual(instantMetrics.viewportWidth + 2);
    await captureUiElementScreenshot(
      instantFrameLocator,
      testInfo,
      "email-preview-instant"
    );

    await page.getByRole("link", { name: "Alert setup", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Alert setup" })).toBeVisible();
    const setupFrame = page.frameLocator("iframe[title='Rendered alert setup email']");
    await expect(setupFrame.locator("body")).toContainText("WAITING FOR BOOKING TO OPEN");
    await expect(setupFrame.locator("body")).toContainText("Booking opens Friday, July 17 at 7:00 AM EDT");
    await expect(setupFrame.locator("body")).toContainText("Booking for your date hasn't opened yet");
    await expect(setupFrame.locator("body")).toContainText("notify you by email when matching tee times are available");
    await captureUiElementScreenshot(
      page.locator("iframe[title='Rendered alert setup email']"),
      testInfo,
      "email-preview-booking-window"
    );

    await page.getByRole("link", { name: "Retired morning" }).click();
    await expect(page).toHaveURL(/\/email-preview\?variant=morning$/);
    await expect(page.getByRole("heading", { name: "Retired morning update" })).toBeVisible();
    await expect(page.getByText(/historical status template.*not sent/i)).toBeVisible();

    await captureUiScreenshot(page, testInfo, "email-preview");

    await expectNoHorizontalOverflow(page, testInfo);
    await expectInteractiveElementsAreUsable(page, testInfo);
    await expectNoPageIssues(issues, testInfo);

    await page.goto("/alerts/stop?token=preview-booked");
    await expect(page.getByRole("heading", { name: "Nice—did you book a tee time?" })).toBeVisible();
    await expect(page.getByText(/No alert will be changed from this page/i)).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to email preview" })).toBeVisible();

    await page.goto("/alerts/stop?token=preview-cancelled");
    await expect(page.getByRole("heading", { name: "Cancel this tee-time alert?" })).toBeVisible();
    await expect(page.getByText(/No alert will be changed from this page/i)).toBeVisible();

    await expectNoHorizontalOverflow(page, testInfo);
    await expectInteractiveElementsAreUsable(page, testInfo);
  });
});

function nextSaturdayDateInputValue(from = new Date()) {
  const date = new Date(from);
  const daysUntilSaturday = (6 - date.getDay() + 7) % 7 || 7;
  date.setDate(date.getDate() + daysUntilSaturday);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

async function mockSmokeCourseSearch(page: Page) {
  await page.route("**/api/location/geocode?**", async (route) => {
    await route.fulfill({
      body: JSON.stringify({ latitude: 41.242, longitude: -73.209 }),
      contentType: "application/json",
      status: 200
    });
  });
  await page.route("**/api/courses/discover?**", async (route) => {
    await route.fulfill({
      body: JSON.stringify({ courses: smokeCourses }),
      contentType: "application/json",
      status: 200
    });
  });
  await mockSmokeCoursePhotos(page);
}

async function mockSmokeCoursePhotos(page: Page) {
  await page.route("**/api/courses/photo?**", async (route) => {
    const photoReference = new URL(route.request().url()).searchParams.get("ref") ?? "";
    const photoIndex = Number(photoReference.match(/ui-smoke-photo-(\d+)/)?.[1] ?? "1") - 1;
    await route.fulfill({
      body: getSmokeCoursePhotoSvg(photoIndex),
      contentType: "image/svg+xml",
      status: 200
    });
  });
}

function getSmokeCoursePhotoSvg(index: number) {
  const palettes = [
    ["#b9d7ef", "#507d3a", "#1f5b2c", "#d7c292"],
    ["#9dcbe8", "#6f9d43", "#315e31", "#e3cf9b"],
    ["#7ebee8", "#7fa54a", "#285737", "#d9c48a"],
    ["#b8d8e7", "#476d37", "#234b32", "#ead6a8"],
    ["#a9d0ed", "#789c45", "#355e35", "#d7be80"],
    ["#c2dced", "#5c843d", "#254e31", "#e5ce99"],
    ["#91c4e4", "#6d9746", "#2c5836", "#dcc58b"]
  ];
  const [sky, fairway, tree, sand] = palettes[index % palettes.length];

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 220">
    <rect width="220" height="220" fill="${sky}"/>
    <circle cx="178" cy="38" r="18" fill="#fff4c7" opacity=".9"/>
    <path d="M0 96 C35 72 66 88 104 78 C146 67 181 75 220 58 V220 H0 Z" fill="${tree}"/>
    <path d="M0 126 C55 99 91 111 126 97 C162 83 194 91 220 82 V220 H0 Z" fill="${fairway}"/>
    <path d="M94 101 C127 107 157 132 172 220 H55 C69 165 82 128 94 101 Z" fill="#86b958"/>
    <path d="M143 148 C167 140 189 146 195 159 C184 173 158 176 139 165 Z" fill="${sand}"/>
    <path d="M115 103 V151" stroke="#f6f4ea" stroke-width="3"/>
    <path d="M116 104 L145 113 L116 123 Z" fill="#e36f43"/>
    <ellipse cx="115" cy="153" rx="27" ry="9" fill="#a6cf78"/>
  </svg>`;
}

async function captureUiScreenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
  fullPage = false
) {
  const outputDirectory = process.env.UI_CAPTURE_SCREENSHOTS_DIR;
  if (!outputDirectory) {
    return;
  }

  await page.screenshot({
    fullPage,
    path: path.join(outputDirectory, `${name}-${testInfo.project.name}.png`)
  });
}

async function captureUiElementScreenshot(
  locator: Locator,
  testInfo: TestInfo,
  name: string
) {
  const outputDirectory = process.env.UI_CAPTURE_SCREENSHOTS_DIR;
  if (!outputDirectory) {
    return;
  }

  await locator.screenshot({
    path: path.join(outputDirectory, `${name}-${testInfo.project.name}.png`)
  });
}

function collectPageIssues(page: Page) {
  const issues: string[] = [];

  page.on("console", (message) => {
    if (message.type() === "error") {
      if (message.text().includes("Google Maps JavaScript API error: ApiNotActivatedMapError")) {
        return;
      }
      if (message.text().includes("/_next/webpack-hmr") && message.text().includes("WebSocket")) {
        return;
      }

      issues.push(`console:${message.text()}`);
    }
  });

  page.on("pageerror", (error) => {
    issues.push(`pageerror:${error.message}`);
  });

  page.on("requestfailed", (request) => {
    const failureText = request.failure()?.errorText ?? "";
    if (request.url().includes("/api/analytics/events") && failureText.includes("ERR_ABORTED")) {
      return;
    }
    if (request.url().includes("?_rsc=") && failureText.includes("ERR_ABORTED")) {
      return;
    }
    // Date/party/location changes cancel stale availability reads deliberately.
    if (/\/api\/courses\/(check-times|known-times)\?/.test(request.url()) && failureText.includes("ERR_ABORTED")) {
      return;
    }

    if (isSameOrigin(request.url())) {
      issues.push(`requestfailed:${request.method()} ${request.url()} ${failureText}`);
    }
  });

  page.on("response", (response) => {
    if (isSameOrigin(response.url()) && response.status() >= 400) {
      issues.push(`response:${response.status()} ${response.url()}`);
    }
  });

  return issues;
}

async function expectNoPageIssues(issues: string[], testInfo: TestInfo) {
  await testInfo.attach("page-issues.json", {
    body: JSON.stringify(issues, null, 2),
    contentType: "application/json"
  });

  expect(issues).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page, testInfo: TestInfo) {
  const result = await page.evaluate(() => {
    const viewportWidth = document.documentElement.clientWidth;
    const scrollWidth = document.documentElement.scrollWidth;
    const offenders = Array.from(document.body.querySelectorAll<HTMLElement>("*"))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        const insideGoogleMap =
          Boolean(element.closest(".course-results-map")) ||
          Boolean(element.closest(".gm-style")) ||
          Boolean(element.closest("gmp-map")) ||
          Boolean(element.closest("gmp-advanced-marker")) ||
          Boolean(element.closest(".leaflet-container"));
        return {
          tag: element.tagName.toLowerCase(),
          className: typeof element.className === "string" ? element.className : "",
          text: element.textContent?.replace(/\s+/g, " ").trim().slice(0, 80) ?? "",
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          insideGoogleMap,
          visible:
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== "none" &&
            style.visibility !== "hidden"
        };
      })
      .filter(
        (entry) =>
          entry.visible &&
          !entry.insideGoogleMap &&
          (entry.left < -2 || entry.right > viewportWidth + 2)
      )
      .slice(0, 10);

    return { offenders, scrollWidth, viewportWidth };
  });

  await testInfo.attach("horizontal-overflow.json", {
    body: JSON.stringify(result, null, 2),
    contentType: "application/json"
  });

  expect(result.scrollWidth, JSON.stringify(result.offenders, null, 2)).toBeLessThanOrEqual(
    result.viewportWidth + 2
  );
  expect(result.offenders).toEqual([]);
}

function isSameOrigin(url: string) {
  try {
    return new URL(url).origin === smokeOrigin;
  } catch {
    return false;
  }
}
