import { chromium, expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { createTestAuth } from "../src/test/auth";
import { captureCertificate } from "../src/test/captureCertificate";
import { readPairingCode } from "../src/test/readPairingCode";

const { auth, pool } = createTestAuth();
test.afterAll(() => pool.end());
// Even the disposable pairing link and QR should stay out of recorded traces.
test.use({ trace: "off", screenshot: "off", video: "off" });

test("one local QR pairs once, receives two separate items and opens one for review", async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  const directory = process.env.TEST_CAPTURE_DIRECTORY!;
  if (dirname(directory) !== tmpdir()) throw new Error("Unexpected test folder.");
  mkdirSync(directory, { mode: 0o700 });
  const helpers = (await auth.$context).test;
  const user = await helpers.saveUser(helpers.createUser());
  const other = await helpers.saveUser(helpers.createUser());
  let phoneBrowser;
  try {
    const { pin } = captureCertificate(directory);
    const original = await helpers.getCookies({ userId: user.id });
    await context.addCookies(original);
    await page.goto("/listings/new");
    await page.getByRole("button", { name: "Connect phone" }).click();
    const code = page.getByAltText("Scan to connect your phone");
    await expect(code).toBeVisible();
    const url = await readPairingCode((await code.getAttribute("src"))!);
    phoneBrowser = await chromium.launch({ args: ["--ignore-certificate-errors-spki-list=" + pin] });
    const mobile = await phoneBrowser.newContext({ viewport: {width: 375, height: 810}, hasTouch: true, isMobile: true });
    const calls: string[] = [];
    const localOnly: boolean[] = [];
    await mobile.route("**/*", async route => {
      const request = route.request();
      const target = new URL(request.url());
      if (target.protocol === "blob:") return route.continue();
      if (target.origin !== url.origin || target.search) return route.abort();
      if (request.method() === "POST") {
        calls.push(target.pathname);
        const headers = await request.allHeaders();
        localOnly.push(headers.origin === url.origin && (!headers.referer || headers.referer === url.origin + "/") &&
          !headers.cookie);
      }
      return route.continue();
    });
    const phone = await mobile.newPage();
    await phone.goto(url.href);
    await expect(phone.getByText("Paired with Mac", {exact: true})).toBeVisible();
    expect(new URL(phone.url()).hash).toBe("");
    await phone.screenshot({ path: testInfo.outputPath("paired.png"), fullPage: true });
    const replay = await mobile.newPage();
    await replay.goto(url.href);
    await expect(replay.getByText("Not paired", {exact: true})).toBeVisible();
    await replay.close();
    for (const [i, name] of ["Blue delay pedal", "Green chorus pedal"].entries()) {
      const buffer = await sharp({ create: { width: 128, height: 180, channels: 3, background: i ? "green" : "blue" } })
        .jpeg().toBuffer();
      await phone.getByLabel("Take photo").setInputFiles({ name: "original.jpg", mimeType: "image/jpeg", buffer });
      await phone.getByLabel("Item name").fill(name);
      await phone.getByRole("button", { name: "Send to Mac" }).click();
      await expect(phone.getByRole("heading", { name: "Received on Mac" })).toBeVisible();
      if (!i) {
        phone.once("dialog", dialog => dialog.accept());
        await phone.getByRole("button", { name: "Next item" }).click();
      }
    }
    expect(calls).toEqual(["/pair", "/pair", "/send", "/send"]);
    expect(localOnly).toEqual([true, true, true, true]);
    expect(await mobile.cookies()).toEqual([]);
    const inbox = page.getByRole("region", { name: "Phone inbox" });
    await expect(inbox.locator("strong[dir]")).toHaveText(["Blue delay pedal", "Green chorus pedal"], { timeout: 12_000 });
    await expect(code).toHaveCount(0);
    await inbox.screenshot({ path: testInfo.outputPath("inbox.png") });
    await inbox.getByRole("button", { name: "Stop receiving" }).click();
    await expect(inbox.getByText(/Receiving stopped/).first()).toBeVisible();
    // A third pack after disconnect must stay available for manual transfer.
    phone.once("dialog", dialog => dialog.accept());
    await phone.getByRole("button", { name: "Next item" }).click();
    const photo = await sharp({ create: { width: 90, height: 90, channels: 3, background: "red" } }).png().toBuffer();
    await phone.getByLabel("Take photo").setInputFiles({ name: "manual.png", mimeType: "image/png", buffer: photo });
    await phone.getByLabel("Item name").fill("Red compressor");
    await phone.getByRole("button", { name: "Send to Mac" }).click();
    await expect(phone.getByText(/Couldn’t confirm delivery/)).toBeVisible();
    const [saved] = await Promise.all([
      phone.waitForEvent("download"), phone.getByRole("link", { name: "Save photo pack" }).click(),
    ]);
    expect(readFileSync(await saved.path()).subarray(-photo.length)).toEqual(photo);
    expect(calls).toEqual(["/pair", "/pair", "/send", "/send", "/send"]);
    const [backup] = await Promise.all([
      page.waitForEvent("download"), inbox.getByRole("button", { name: "Save file Blue delay pedal" }).click(),
    ]);
    expect(backup.suggestedFilename()).toMatch(/\.lsphotos$/);
    await inbox.getByRole("button", { name: "Open Blue delay pedal" }).click();
    await expect(page.getByLabel(/^Title/)).toHaveValue("Blue delay pedal");
    await expect(page.getByRole("checkbox", { name: "Photo 1" })).toBeChecked();
    expect((await pool.query("SELECT id FROM listings WHERE owner_id=$1", [user.id])).rowCount).toBe(0);
    // Another tab changes the signed-in account after importing. Neither
    // account may get a listing or even a reservation from that stale tab.
    await page.getByRole("checkbox", { name: "eBay" }).check();
    await page.getByLabel(/^Description/).fill("Blue case, power supply and box.");
    await page.getByLabel(/^Price/).fill("125");
    const save = page.getByRole("button", { name: "Save listing & upload 1" });
    await context.addCookies(await helpers.getCookies({ userId: other.id }));
    await save.click();
    await expect(page.getByRole("alert").filter({ hasText: "Your sign-in changed" })).toBeVisible();
    expect((await pool.query("SELECT id FROM listings WHERE owner_id IN ($1, $2)", [user.id, other.id])).rowCount).toBe(0);
    await context.addCookies(original);
    await save.click();
    await expect(page).toHaveURL(/\/listings\/[^/]+\/edit$/);
    await expect(page.locator("[data-image-id]")).toHaveCount(1);
    expect((await pool.query("SELECT id FROM listings WHERE owner_id=$1", [user.id])).rowCount).toBe(1);
    await page.goto("/listings/new");
    for (const name of ["Green chorus pedal", "Blue delay pedal"]) {
      page.once("dialog", dialog => dialog.accept());
      await inbox.getByRole("button", { name: "Remove " + name }).click();
      await expect(inbox.getByText(name, {exact:true})).toHaveCount(0);
    }
    await expect(page.getByRole("button", { name: "Connect phone" })).toBeVisible();
  } finally {
    await phoneBrowser?.close();
    await pool.query("DELETE FROM listings WHERE owner_id IN ($1, $2)", [user.id, other.id]);
    await helpers.deleteUser(other.id);
    await helpers.deleteUser(user.id);
    rmSync(directory, { recursive: true, force: true });
  }
});
