import { expect, test, type Page } from "@playwright/test";

const inviteUrl = "https://teetimespot.com/?ref=friend";

async function prepare(page: Page, support: "native" | "copy" | "blocked" | "cancel") {
  const events: Array<{ name: string; page: string; discoverySource: string; trafficClass: string; facebookGroup?: string }> = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(mode => {
    sessionStorage.setItem("tee-time-spot:traffic-class", "AUTOMATION");
    Object.defineProperty(navigator, "share", {
      value: mode === "native" || mode === "cancel" ? async (data: ShareData) => {
        if (mode === "cancel") throw new DOMException("Cancelled", "AbortError");
        sessionStorage.setItem("test-share", JSON.stringify(data));
      } : undefined
    });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          if (mode === "blocked") throw new Error("Clipboard disabled");
          sessionStorage.setItem("test-copy", text);
        }
      }
    });
  }, support);
  await page.route("**/api/analytics/events", async route => {
    events.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { event: { id: "mock" } } });
  });
  await page.route("**/api/searches**", route => route.abort());
  return { events, errors };
}

for (const group of ["ri-golf", "golf-ct", "ne-golfers"]) {
  test(`a ${group} video carries its tag to simulator search without click IDs`, async ({ page }) => {
    test.skip(process.env.SIMULATOR_MODE_ENABLED !== "true", "Simulator mode is gated");
    const { events, errors } = await prepare(page, "copy");
    await page.goto(`/golf-simulators?ref=facebook&group=${group}&fbclid=private`);
    await expect.poll(() => events.some(event => event.name === "referral_opened" && event.facebookGroup === group)).toBe(true);
    await page.getByRole("link", { name: "Find simulator venues" }).first().click();
    await expect(page).toHaveURL(/\/search\?mode=SIMULATOR$/);
    await expect.poll(() => events.some(event => event.page === "/search" && event.name === "page_viewed"
      && event.discoverySource === "SOCIAL_FACEBOOK" && event.facebookGroup === group)).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/private|fbclid/);
    expect(errors).toEqual([]);
  });
}

test("a friend invite keeps only its source through the search flow", async ({ page }) => {
  const { events, errors } = await prepare(page, "native");
  await page.goto("/?ref=friend&fbclid=private#sample");
  await expect.poll(() => events.some(e => e.name === "referral_opened")).toBe(true);
  await page.getByRole("button", { name: "Share Tee Time Spot" }).click();
  await expect.poll(() => events.some(e => e.name === "referral_shared")).toBe(true);
  const payload = JSON.parse(await page.evaluate(() => sessionStorage.getItem("test-share") ?? "null"));
  expect(payload.url).toBe(inviteUrl);
  expect(JSON.stringify(payload)).not.toMatch(/private|sample|fbclid/);
  await page.locator("#start").getByRole("link", { name: "Find a tee time" }).click();
  await expect.poll(() => events.some(e => e.name === "page_viewed" && e.page === "/search")).toBe(true);
  expect(events.filter(e => e.name === "referral_opened")).toHaveLength(1);
  expect(events.every(e => e.discoverySource === "REFERRAL_FRIEND" && e.trafficClass === "AUTOMATION")).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/private|sample|fbclid/);
  expect(errors).toEqual([]);
});

for (const support of ["copy", "blocked", "cancel"] as const) {
  test("Facebook link with " + support + " sharing", async ({ page }) => {
    const { events, errors } = await prepare(page, support);
    await page.goto("/how-it-works?ref=facebook&fbclid=private");
    await expect.poll(() => events.some(e => e.name === "referral_opened" && e.discoverySource === "SOCIAL_FACEBOOK")).toBe(true);
    await page.getByRole("button", { name: "Share Tee Time Spot" }).click();
    if (support === "copy") {
      await expect(page.getByText(/Invite link copied/)).toBeVisible();
      await expect.poll(() => events.filter(e => e.name === "referral_link_copied").length).toBe(1);
    } else if (support === "blocked") {
      await expect(page.getByLabel("Copy this public invite link")).toHaveValue(inviteUrl);
    } else {
      await expect(page.getByLabel("Copy this public invite link")).toHaveCount(0);
    }
    expect(await page.evaluate(() => sessionStorage.getItem("test-copy"))).toBe(support === "copy" ? inviteUrl : null);
    expect(events.some(e => e.name === "referral_shared")).toBe(false);
    expect(events.every(e => e.trafficClass === "AUTOMATION")).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(errors).toEqual([]);
  });
}
