import { expect, test } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildPreview, writePreview } from "../scripts/private-preview/build";

test("sample is reproducible and usable offline with no app or account", async ({ page, context }, info) => {
  const folder = writePreview(info.outputPath("sample"));
  expect(readdirSync(folder).sort()).toEqual(["_headers", "index.html"]);
  const files = buildPreview();
  for (const [name, content] of Object.entries(files)) {
    expect(readFileSync(join(folder, name), "utf8")).toBe(content);
  }
  expect(files._headers).toContain("Cache-Control: private, no-store");
  expect(files._headers).toContain("frame-ancestors 'none'");
  const html = files["index.html"];
  expect(html).toContain("connect-src 'none'");
  expect(html).not.toMatch(/https?:\/\/|unsafe-inline|unsafe-eval|DATABASE_URL|GITHUB_CLIENT|BETTER_AUTH|BLOB_READ_WRITE/i);
  const blocked: string[] = [];
  page.on("pageerror", error => blocked.push(error.name));
  page.on("console", msg => { if (msg.type() === "error") blocked.push("console error"); });
  await context.setOffline(true);
  await context.route(/^https?:/, route => {
    blocked.push(route.request().resourceType());
    return route.abort();
  });
  await page.goto(pathToFileURL(join(folder, "index.html")).href);
  await expect(page.locator("a, form, iframe, input, [src], [contenteditable]")).toHaveCount(0);
  const site = page.getByLabel("Marketplace", { exact: true });
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const destination of ["eBay", "Reverb", "Craigslist", "Facebook Marketplace", "OfferUp"]) {
      await site.selectOption({ label: destination });
      const panel = page.getByRole("article", { name: destination });
      await expect(panel).toContainText("Midnight chorus pedal");
      if (destination === "Craigslist") await expect(panel).toContainText("Zip code is required");
      await expect(page.getByRole("article")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  }
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Mark as posted · OfferUp").press("Enter");
  await button("Mark as posted · Craigslist").click();
  await button("Mark sold locally").click();
  const feedback = page.getByRole("status");
  await expect(feedback).toContainText("OfferUp, Craigslist");
  await expect(button("No note · Facebook Marketplace")).toBeDisabled();
  await expect(button("Clear note · OfferUp")).toBeFocused();
  await button("Clear note · OfferUp").press("Space");
  await expect(feedback).toContainText("on Craigslist");
  await button("Clear note · Craigslist").click();
  await expect(feedback).toContainText("No posting notes remain");
  await expect(button("Reset demo")).toBeFocused();
  await button("Reset demo").click();
  await expect(button("Mark sold locally")).toBeEnabled();
  await button("Mark as posted · OfferUp").click();
  await page.reload();
  await expect(feedback).toHaveText("No posting notes yet.");
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  expect(blocked).toEqual([]);
});
