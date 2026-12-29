import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { createTestAuth } from "../src/test/auth";

const { pool, auth } = createTestAuth();
test.afterAll(() => pool.end());
const photo = async (color: string) => ({
  name: "camera.jpg", mimeType: "image/jpeg",
  buffer: await sharp({ create: { width: 96, height: 120, channels: 3, background: color } }).jpeg().toBuffer(),
});

test("capture offline, choose a cover, transfer to a signed-in editor and add a missing photo", async ({ browser, page, context }) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const helpers = (await auth.$context).test;
  const user = await helpers.saveUser(helpers.createUser());
  const requests: string[] = [];
  phone.on("request", request => {
    if (!request.url().startsWith("blob:")) requests.push(request.method() + " " + request.url());
  });
  try {
    const capture = await phone.newPage();
    await capture.goto("/capture/index.html");
    await expect(capture.getByText("Offline ready", { exact: true })).toBeVisible();
    // A browser may retain the worker while evicting just the cached files.
    await capture.evaluate(async () => {
      const key = (await caches.keys()).find(name => name.startsWith("listing-studio-capture:shell:"));
      if (!key || !await caches.delete(key)) throw new Error("Missing shell");
    });
    await capture.reload();
    await expect(capture.getByText("Offline ready", { exact: true })).toBeVisible();
    await phone.setOffline(true);
    await capture.reload();
    await expect(capture.getByText("Offline ready", { exact: true })).toBeVisible();
    await expect(capture.getByLabel("Take photo")).toHaveAttribute("capture", "environment");
    for (const width of [320, 375, 390, 430, 768]) {
      await capture.setViewportSize({ width, height: 740 });
      expect(await capture.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await capture.setViewportSize({ width: 320, height: 640 });
    const cover = await photo("blue");
    const rear = await photo("teal");
    await capture.getByLabel("Take photo").setInputFiles(rear);
    await expect(capture.locator("li canvas")).toHaveCount(1);
    await capture.getByLabel("Choose photos").setInputFiles(cover);
    await capture.getByRole("button", { name: "Make photo 2 cover" }).click();
    await capture.getByRole("button", { name: "Remove photo 2" }).click();
    await capture.getByRole("button", { name: "Undo removal" }).click();
    await capture.getByLabel("Item name").fill("Blue delay pedal");
    await capture.getByRole("button", { name: /Create photo pack/ }).click();
    await expect(capture.getByText("Blue delay pedal · 2 photos")).toBeVisible();
    expect(await capture.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320);
    const [download] = await Promise.all([
      capture.waitForEvent("download"),
      capture.getByRole("link", { name: "Save photo pack" }).click(),
    ]);
    const file = { name: download.suggestedFilename(), mimeType: "application/octet-stream",
      buffer: await readFile(await download.path()) };
    expect(file.name).toMatch(/\.lsphotos$/);
    expect(file.buffer.subarray(-rear.buffer.length)).toEqual(rear.buffer);
    const allowed = new Set(["index.html", "capture.css", "capture.mjs", "packet.mjs", "sw.js",
      "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"]
      .map(name => "GET " + new URL(name, capture.url()).href));
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter(text => !allowed.has(text))).toEqual([]);
    capture.once("dialog", dialog => dialog.accept());
    await capture.getByRole("button", { name: "Next item" }).click();
    await expect(capture.getByLabel("Item name")).toHaveValue("");
    await expect(capture.locator("li canvas")).toHaveCount(0);

    await context.addCookies(await helpers.getCookies({ userId: user.id }));
    await page.goto("/listings/new");
    await expect(page.getByLabel("Open photo pack")).toBeEnabled();
    await page.getByLabel("Open photo pack").setInputFiles(file);
    await expect(page.getByLabel(/^Title/)).toHaveValue("Blue delay pedal");
    await expect(page.getByRole("checkbox", { name: "Photo 1" })).toBeChecked();
    await page.getByRole("checkbox", { name: "Photo 2" }).uncheck();
    await page.getByRole("checkbox", { name: "eBay" }).check();
    await page.getByLabel(/^Description/).fill("Blue case with original box and power adapter.");
    await page.getByLabel(/^Price/).fill("125");
    expect((await pool.query("SELECT id FROM listings WHERE owner_id=$1", [user.id])).rowCount).toBe(0);
    await page.getByRole("button", { name: "Save listing & upload 1" }).click();
    await expect(page).toHaveURL(/\/listings\/[^/]+\/edit$/);
    const photos = page.locator("[data-image-id]");
    await expect(photos).toHaveCount(1);
    const photoUrl = await photos.first().getByRole("img").getAttribute("src");
    expect(await (await context.request.get(photoUrl!)).body()).toEqual(cover.buffer);
    await expect(page.getByLabel("Open photo pack")).toBeEnabled();
    await page.getByLabel("Open photo pack").setInputFiles(file);
    await expect(page.getByRole("checkbox", { name: "Photo 1" })).not.toBeChecked();
    await expect(page.getByRole("button", { name: "Upload selected photos (0)" })).toBeDisabled();
    await page.getByRole("checkbox", { name: "Photo 2" }).check();
    await page.getByRole("button", { name: "Upload selected photos (1)" }).click();
    await expect(photos).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Download Photo Bundle" })).toBeEnabled();
    await page.reload();
    await expect(photos).toHaveCount(2);
    await expect(page.getByLabel(/^Title/)).toHaveValue("Blue delay pedal");
    expect((await pool.query("SELECT id FROM listings WHERE owner_id=$1", [user.id])).rowCount).toBe(1);
  } finally {
    await phone.close();
    await pool.query("DELETE FROM listings WHERE owner_id=$1", [user.id]);
    await helpers.deleteUser(user.id);
  }
});

test("invalid files never replace earlier photos and unsupported sharing keeps file save available", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: () => { throw new Error(); } });
    Object.defineProperty(navigator, "canShare", { value: () => { throw new Error(); } });
  });
  await page.goto("/capture/index.html");
  await page.getByLabel("Choose photos").setInputFiles(await photo("green"));
  await expect(page.locator("li canvas")).toHaveCount(1);
  await page.getByLabel("Choose photos").setInputFiles({
    name: "broken.heic", mimeType: "image/heic", buffer: Buffer.from([255, 216, 255, 0]),
  });
  await expect(page.getByRole("alert")).toContainText("could not be opened");
  await expect(page.locator("li canvas")).toHaveCount(1);
  await page.getByLabel("Item name").fill("Practice amp");
  await page.getByRole("button", { name: /Create photo pack/ }).click();
  await expect(page.getByRole("link", { name: "Save photo pack" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Share photo pack" })).toBeHidden();
  await page.getByRole("button", { name: "Edit photos" }).click();
  await expect(page.getByLabel("Item name")).toHaveValue("Practice amp");
});

test("a failed action preserves Undo and cancelling share leaves the pack available", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", { value: () => true });
    Object.defineProperty(navigator, "share", { value: async () => {
      throw new DOMException("Dismissed", "AbortError");
    } });
  });
  await page.goto("/capture/index.html");
  const converted = { ...await photo("red"), name: "converted.heic", mimeType: "image/heic" };
  await page.getByLabel("Choose photos").setInputFiles([converted, await photo("blue")]);
  await expect(page.locator("li canvas")).toHaveCount(2);
  await page.getByRole("button", { name: "Remove photo 1" }).click();
  await page.getByLabel("Item name").fill("Invalid/name");
  await page.getByRole("button", { name: /Create photo pack/ }).click();
  await expect(page.getByRole("alert")).toContainText("short label");
  await page.getByRole("button", { name: "Undo removal" }).click();
  await expect(page.locator("li canvas")).toHaveCount(2);
  await page.getByLabel("Item name").fill("Red pedal");
  await page.getByRole("button", { name: /Create photo pack/ }).click();
  await page.getByRole("button", { name: "Share photo pack" }).click();
  await expect(page.getByText(/Sharing cancelled/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Save photo pack" })).toBeVisible();
  await page.getByRole("button", { name: "Edit photos" }).click();
  await expect(page.locator("li canvas")).toHaveCount(2);
});
