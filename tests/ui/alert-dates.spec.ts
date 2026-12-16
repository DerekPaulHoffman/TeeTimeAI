import { expect, test } from "@playwright/test";

test("chooses, restores and edits dates across months without changing single-date behavior", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto("/search", { waitUntil: "networkidle" });
  const input = page.getByLabel("Date", { exact: true });
  await input.fill("2080-05-18");
  await page.getByRole("button", { name: "Choose alert date" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose alert date" });
  await dialog.getByRole("button", { name: "Choose multiple dates" }).click();
  await dialog.getByRole("button", { name: /May 16, 2080/ }).click();
  await dialog.locator('button[slot="next"]').click();
  await dialog.getByRole("button", { name: /June 2, 2080/ }).click();
  await expect(dialog).toContainText("3 of");
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({ path: testInfo.outputPath("multiple-dates.png") });
  await dialog.getByRole("button", { name: "Apply dates" }).click();
  const selected = page.getByRole("button", { name: "3 dates", exact: true });
  await expect(selected).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const draft = sessionStorage.getItem("tee-time-spot:search-draft:v1");
    return draft && JSON.parse(draft).dates;
  })).toEqual(["2080-05-16", "2080-05-18", "2080-06-02"]);
  await page.reload({ waitUntil: "networkidle" });
  await selected.click();
  await dialog.getByRole("button", { name: "Clear" }).click();
  await expect(dialog.getByRole("button", { name: "Apply dates" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await selected.click();
  await expect(dialog).toContainText("3 of");
  await dialog.getByRole("button", { name: "Clear" }).click();
  await dialog.getByRole("button", { name: /May 20, 2080/ }).press("Enter");
  await dialog.getByRole("button", { name: "Apply dates" }).click();
  await expect(input).toHaveValue("2080-05-20");
  await page.getByRole("button", { name: "Choose alert date" }).click();
  await dialog.getByRole("button", { name: "Choose multiple dates" }).click();
  for (let day = 1; day <= 11; day++) {
    await dialog.getByRole("button", { name: new RegExp(`May ${day}, 2080`) }).click();
  }
  await expect(dialog).toContainText("12 of 12");
  await expect(dialog.getByRole("button", { name: /May 12, 2080/ })).toBeDisabled();
  await dialog.getByRole("button", { name: /May 1, 2080/ }).click();
  await expect(dialog).toContainText("11 of 12");
  await expect(dialog.getByRole("button", { name: /May 12, 2080/ })).toBeEnabled();
  await dialog.getByRole("button", { name: "Apply dates" }).click();
  await expect(page.getByRole("button", { name: "11 dates", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
