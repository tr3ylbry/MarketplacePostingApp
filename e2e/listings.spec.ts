import { test, expect } from "@playwright/test";
import { createTestAuth } from "../src/test/auth";
import { listingFixture } from "../src/test/fixtures";
import { readFile } from "node:fs/promises";
import { readStoredZip } from "../src/test/readStoredZip";

const { pool, auth } = createTestAuth();
let userId: string;
test.beforeEach(async ({ context }) => {
  const helpers = (await auth.$context).test;
  const user = await helpers.saveUser(helpers.createUser());
  userId = user.id;
  await context.addCookies(await helpers.getCookies({ userId }));
});
const ownedIds = new Set<string>();
test.afterEach(async () => {
  for (const id of ownedIds) await pool.query("DELETE FROM listings WHERE id = $1", [id]);
  ownedIds.clear();
  await (await auth.$context).test.deleteUser(userId);
});
test.afterAll(() => pool.end());

test("create, reload, edit, preview warnings and delete a database-backed listing", async ({ page }) => {
  await page.goto("/listings/new");
  await page.getByRole("button", { name: /eBay/ }).click();
  await page.getByRole("button", { name: /Reverb/ }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Title", { exact: false }).first().fill("E2E Guitar");
  await page.getByLabel("Description", { exact: false }).fill("Clean guitar with a hard case and working electronics.");
  await page.getByLabel("Price", { exact: false }).first().fill("250");
  await page.getByLabel("Brand", { exact: false }).first().fill("Fender");
  await page.getByLabel("Model", { exact: false }).first().fill("Strat");
  await page.getByLabel("Shipping Rate", { exact: false }).fill("0");
  await page.getByRole("button", { name: "Save Listing", exact: true }).click();
  await expect(page).toHaveURL(/\/listings\/[^/]+\/edit$/);
  const segments = page.url().split("/");
  ownedIds.add(segments[segments.length - 2]);
  const result = await pool.query<{ owner_id: string }>("SELECT owner_id FROM listings WHERE id = $1", [segments[segments.length - 2]]);
  expect(result.rows[0].owner_id).toBe(userId);
  const fixture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6jWQAAAAASUVORK5CYII=", "base64");
  await expect(page.getByLabel("Upload photos")).toBeEnabled();
  await page.getByLabel("Upload photos").setInputFiles(["front.png", "rear.png"].map(name => ({ name, mimeType: "image/png", buffer: fixture })));
  await expect(page.getByRole("button", { name: "Remove rear.png", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Download Photo Bundle" })).toBeEnabled();
  await page.reload();
  await expect(page.getByLabel("Title", { exact: false }).first()).toHaveValue("E2E Guitar");
  for (const name of ["front.png", "rear.png"]) {
    await expect(page.getByRole("img", { name, exact: true })).toBeVisible();
    await expect.poll(() => page.getByRole("img", { name, exact: true }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  }
  const images = page.locator("[data-image-id]");
  const firstId = await images.first().getAttribute("data-image-id");
  const foreignContext = await page.context().browser()!.newContext();
  const helpers = (await auth.$context).test;
  const other = await helpers.saveUser(helpers.createUser());
  try {
    const readPath = `/api/listings/${segments[segments.length - 2]}/images/${firstId}`;
    expect((await foreignContext.request.get(`http://127.0.0.1:3100${readPath}`)).status()).toBe(401);
    await foreignContext.addCookies(await helpers.getCookies({ userId: other.id }));
    expect((await foreignContext.request.get(`http://127.0.0.1:3100${readPath}`)).status()).toBe(404);
  } finally { await foreignContext.close(); await helpers.deleteUser(other.id); }
  await page.getByLabel("Title", { exact: false }).first().fill("Unsaved while reordering");
  await page.getByRole("button", { name: "Move rear.png earlier" }).click();
  await expect(images.first()).toContainText("rear.png");
  await expect(page.getByLabel("Title", { exact: false }).first()).toHaveValue("Unsaved while reordering");
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await expect(signOut).toBeDisabled();
  const warning = page.waitForEvent("dialog");
  const reload = page.reload();
  const dialog = await warning;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.accept();
  await reload;
  await expect(signOut).toBeEnabled();
  await expect(page.getByLabel(/^Title/)).toHaveValue("E2E Guitar");
  await expect(images.first()).toContainText("rear.png");
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: "Remove rear.png", exact: true }).click();
  await expect(images).toHaveCount(2);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Remove rear.png", exact: true }).click();
  await expect(images).toHaveCount(1);
  await page.reload();
  await expect(images).toHaveCount(1);
  await expect(images.first()).toContainText("front.png");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Photo Bundle" }).click();
  const archive = await download;
  expect(archive.suggestedFilename()).toBe("E2E Guitar_PhotoBundle.zip");
  const entries = readStoredZip(await readFile((await archive.path())!));
  expect(entries.map(entry => entry.path)).toEqual(["E2E_Guitar_eBayPhotos/01_front.png", "E2E_Guitar_ReverbPhotos/01_front.png"]);
  for (const entry of entries) expect(entry.data).toEqual(fixture);
  await page.getByLabel("Title", { exact: false }).first().fill("Edited E2E Guitar");
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("1 / 2")).toBeVisible();
  await expect(page.getByText("1. front.png").first()).toBeVisible();
  // Exercise the browser UI without reading or writing a system clipboard.
  const copied: string[] = [];
  await page.exposeFunction("recordCopy", (value: string) => { copied.push(value); });
  await page.evaluate(() => {
    const target = window as Window & { recordCopy?: (value: string) => Promise<void> };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: target.recordCopy } });
  });
  const copyTitle = page.getByRole("button", { name: "Copy Item Title", exact: true });
  await copyTitle.click();
  await expect(copyTitle).toHaveText("Copied");
  expect(copied).toEqual(["Edited E2E Guitar"]);
  await page.getByRole("button", { name: "Next marketplace preview", exact: true }).click();
  await expect(page.getByText(/Category is required for Reverb/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Edited E2E Guitar", exact: true })).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(/\/listings$/);
  await expect(page.getByRole("link", { name: "Edited E2E Guitar", exact: true })).toHaveCount(0);
});

test("photo bundles cancel on navigation, recover from click failure and deliver intact Unicode archives", async ({ page, context }) => {
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.hostname === "127.0.0.1" && ["3100", "4311"].includes(url.port) ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    const active = new Set<string>();
    const probe = { created: 0, revoked: 0, active, restoreClick: () => {} };
    (window as unknown as { zipProbe: typeof probe }).zipProbe = probe;
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); if (blob instanceof Blob && blob.type === "application/zip") { active.add(url); probe.created++; } return url; };
    URL.revokeObjectURL = url => { if (active.delete(url)) probe.revoked++; revoke(url); };
  });
  const stats = () => page.evaluate(() => {
    const probe = (window as unknown as { zipProbe: { created: number; revoked: number; active: Set<string> } }).zipProbe;
    return { created: probe.created, revoked: probe.revoked, active: probe.active.size };
  });
  await page.goto("/listings/new");
  await page.getByRole("button", { name: /eBay/ }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Title", { exact: false }).first().fill("Synthetic ZIP Guitar");
  await page.getByLabel("Description", { exact: false }).fill("Disposable synthetic guitar for isolated photo bundle tests.");
  await page.getByLabel("Price", { exact: false }).first().fill("25");
  await page.getByRole("button", { name: "Save Listing", exact: true }).click();
  await expect(page).toHaveURL(/\/listings\/[^/]+\/edit$/);
  const editPath = new URL(page.url()).pathname;
  const id = editPath.split("/")[2]; ownedIds.add(id);
  const fixture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6jWQAAAAASUVORK5CYII=", "base64");
  await page.getByLabel("Upload photos").setInputFiles(["front.雪", "rear.png"].map(name => ({ name, mimeType: "image/png", buffer: fixture })));
  await expect(page.getByRole("button", { name: "Remove rear.png", exact: true })).toBeEnabled();
  let hold = true;
  let release: (() => void) | undefined;
  let reads = 0;
  await page.route(`**/api/listings/${id}/images/*`, async route => {
    if (route.request().resourceType() !== "fetch") { await route.continue(); return; }
    reads++;
    if (hold) await new Promise<void>(resolve => { release = resolve; });
    try { await route.fulfill({ status: 200, contentType: "image/png", body: fixture }); } catch { /* The operation may already have aborted this request. */ }
  });
  await page.getByRole("button", { name: "Download Photo Bundle" }).click();
  await expect.poll(() => reads).toBe(1);
  await page.getByRole("button", { name: "Cancel photo bundle" }).click();
  await expect(page.getByRole("status")).toHaveText("Photo bundle cancelled.");
  await expect(page.getByRole("button", { name: "Download Photo Bundle" })).toBeFocused();
  release!();
  expect(await stats()).toEqual({ created: 0, revoked: 0, active: 0 });

  await page.getByRole("button", { name: "Download Photo Bundle" }).click();
  await expect.poll(() => reads).toBe(2);
  await page.getByLabel(/^Title/).fill("Unsaved during download");
  await page.getByRole("button", { name: "Close editor", exact: true }).click();
  await page.getByRole("button", { name: "Exit Without Saving", exact: true }).click();
  await expect(page).toHaveURL(/\/listings$/);
  release!();
  await expect.poll(async () => (await stats()).created).toBe(0);
  expect(reads).toBe(2);

  hold = false;
  await page.goto(editPath);
  await page.evaluate(() => {
    const click = HTMLAnchorElement.prototype.click;
    (window as unknown as { zipProbe: { restoreClick: () => void } }).zipProbe.restoreClick = () => { HTMLAnchorElement.prototype.click = click; };
    HTMLAnchorElement.prototype.click = function () {
      if (this.download.endsWith("_PhotoBundle.zip")) throw new Error("Synthetic download click failure");
      click.call(this);
    };
  });
  await page.getByRole("button", { name: "Download Photo Bundle" }).click();
  await expect(page.getByRole("region", { name: "Listing photos" }).getByRole("alert")).toHaveText("Photo bundle failed. Try again.");
  expect(await stats()).toEqual({ created: 1, revoked: 1, active: 0 });
  await expect(page.locator("a[download]")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { zipProbe: { restoreClick: () => void } }).zipProbe.restoreClick());
  const next = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Photo Bundle" }).click();
  const download = await next;
  expect(download.suggestedFilename()).toBe("Synthetic ZIP Guitar_PhotoBundle.zip");
  const entries = readStoredZip(await readFile((await download.path())!));
  expect(entries.map(entry => entry.path)).toEqual(["Synthetic_ZIP_Guitar_eBayPhotos/01_front.雪", "Synthetic_ZIP_Guitar_eBayPhotos/02_rear.png"]);
  expect(entries[0].utf8).toBe(true);
  for (const entry of entries) expect(entry.data).toEqual(fixture);
  await expect.poll(stats).toEqual({ created: 2, revoked: 2, active: 0 });
  await page.goto(`/listings/${id}`);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(/\/listings$/);
});

test("sign out revokes access and an unauthenticated user reaches only sign-in", async ({ page, context }) => {
  const response = await page.goto("/listings");
  expect(response?.headers()).toMatchObject({
    "content-security-policy": expect.stringContaining("frame-ancestors 'none'"),
    "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "same-origin",
  });
  await expect(page.getByText(/Signed in as/)).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  const session = await context.request.get("/api/auth/get-session");
  expect(await session.json()).toBeNull();
  for (const route of ["/listings", "/listings/new", "/listings/known-id", "/listings/known-id/edit", "/listings/known-id/similar"]) {
    await page.goto(route);
    await expect(page).toHaveURL(/\/sign-in$/);
  }
});

test("another authenticated user cannot read or edit a known foreign listing ID", async ({ page }) => {
  const helpers = (await auth.$context).test;
  const other = await helpers.saveUser(helpers.createUser());
  const listing = listingFixture({ title: "Private other-user guitar" });
  const { DrizzleListingRepository } = await import("../src/infrastructure/repositories/drizzleListingRepository");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const schema = await import("../src/infrastructure/db/schema");
  const repository = new DrizzleListingRepository(drizzle(pool, { schema }));
  try {
    await repository.create(other.id, listing);
    await page.goto("/listings");
    await expect(page.getByText(listing.title)).toHaveCount(0);
    for (const suffix of ["", "/edit", "/similar", "/reverb"]) {
      await page.goto(`/listings/${listing.id}${suffix}`);
      await expect(page.getByRole("heading", { name: "Listing not found" })).toBeVisible();
      await expect(page.getByText(listing.title)).toHaveCount(0);
    }
    expect(await repository.getById(other.id, listing.id)).toEqual(listing);
  } finally { await repository.delete(other.id, listing.id); await helpers.deleteUser(other.id); }
});

test("explicit Reverb actions create, check, delete and replace; passive navigation and local saves never call Reverb", async ({ page, request }) => {
  const stats = async () => await (await request.get("http://127.0.0.1:4312/stats", { headers: { "X-Test-Secret": process.env.TEST_REVERB_SECRET! } })).json() as { posts: number; deletes: number; calls: number; active: number };
  const before = await stats();
  await page.goto("/settings/integrations/reverb");
  await expect(page.getByRole("heading", { name: "Reverb integration — SANDBOX" })).toBeVisible();
  await page.getByLabel("Reverb Personal Access Token").fill(`fake-reverb-${userId}`);
  await page.getByRole("button", { name: "Connect Reverb", exact: true }).click();
  await expect(page.getByText(/Connected to Sandbox Test Shop/)).toBeVisible();
  await expect(page.getByLabel("Reverb Personal Access Token")).toHaveValue("");
  const listing = listingFixture({ title: "Reverb E2E guitar" }); ownedIds.add(listing.id);
  const { DrizzleListingRepository } = await import("../src/infrastructure/repositories/drizzleListingRepository");
  const { drizzle } = await import("drizzle-orm/node-postgres"); const schema = await import("../src/infrastructure/db/schema");
  await new DrizzleListingRepository(drizzle(pool, { schema })).create(userId, listing);
  await page.goto(`/listings/${listing.id}/edit`);
  const fixture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6jWQAAAAASUVORK5CYII=", "base64");
  await expect(page.getByLabel("Upload photos")).toBeEnabled();
  await page.getByLabel("Upload photos").setInputFiles({ name: "reverb.png", mimeType: "image/png", buffer: fixture });
  await expect(page.getByRole("button", { name: "Remove reverb.png", exact: true })).toBeEnabled();
  await page.reload();
  await page.getByLabel("Title", { exact: false }).first().fill("Reverb E2E updated guitar");
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
  expect((await stats()).posts).toBe(before.posts);
  for (let attempt = 0; attempt < 2; attempt++) {
    const passive = await stats();
    await page.goto(`/listings/${listing.id}/reverb`);
    await expect(page.getByRole("heading", { name: "Reverb — SANDBOX" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Load Reverb Options" })).toBeEnabled();
    expect(await stats()).toEqual(passive);
    await page.getByRole("button", { name: "Load Reverb Options" }).click();
    await page.getByLabel("Reverb category").selectOption({ label: "Guitars / Electric" });
    await page.getByLabel("Reverb condition").selectOption({ label: "Good" });
    await page.getByLabel("Reverb shipping").selectOption({ label: "Test shipping profile" });
    await page.getByRole("button", { name: "Review Reverb Draft" }).click();
    const review = page.getByRole("region", { name: "Reverb draft review" });
    await expect(review).toContainText("Reverb E2E updated guitar"); await expect(review).toContainText("Sandbox Test Shop");
    await expect(review).toContainText("250.00 USD"); await expect(review).toContainText("crosslist-");
    expect((await stats()).posts).toBe(before.posts + attempt);
    await page.getByRole("button", { name: "Create Reverb Draft", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Reverb draft saved locally" })).toBeVisible();
    expect((await stats()).posts).toBe(before.posts + 1);
  }
  const rows = await pool.query("SELECT status,published_at,external_listing_id,provider_environment FROM marketplace_listings WHERE listing_id=$1", [listing.id]);
  expect(rows.rows).toHaveLength(1); expect(rows.rows[0]).toMatchObject({ status: "draft", published_at: null, provider_environment: "sandbox" });
  expect(rows.rows[0].external_listing_id).toBeTruthy();
  await page.getByRole("button", { name: "Refresh Reverb Status" }).click();
  await expect(page.getByRole("status")).toContainText("Reverb status checked");
  const refreshed = await pool.query("SELECT provider_state,provider_checked_at FROM marketplace_listings WHERE listing_id=$1", [listing.id]);
  expect(refreshed.rows[0].provider_state).toBe("draft"); expect(refreshed.rows[0].provider_checked_at).toBeTruthy();
  page.once("dialog", async dialog => { expect(dialog.message()).toContain("local MarketplacePostingApp listing and photos will remain"); await dialog.accept(); });
  await page.getByRole("button", { name: "Delete Reverb Draft" }).click();
  await expect(page.getByRole("status")).toContainText("Reverb draft is missing");
  expect((await stats()).deletes).toBe(before.deletes + 1);
  expect((await pool.query("SELECT id FROM listings WHERE id=$1", [listing.id])).rowCount).toBe(1);
  expect((await pool.query("SELECT id FROM listing_images WHERE listing_id=$1", [listing.id])).rowCount).toBe(1);
  expect((await pool.query("SELECT owner_id FROM reverb_connections WHERE owner_id=$1", [userId])).rowCount).toBe(1);
  await page.getByRole("button", { name: "Load Reverb Options" }).click();
  await page.getByLabel("Reverb category").selectOption({ label: "Guitars / Electric" });
  await page.getByLabel("Reverb condition").selectOption({ label: "Good" });
  await page.getByLabel("Reverb shipping").selectOption({ label: "Test shipping profile" });
  await page.getByRole("button", { name: "Review Reverb Draft" }).click();
  await page.getByRole("button", { name: "Create Reverb Draft", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Reverb draft saved locally" })).toBeVisible();
  const replacement = await pool.query("SELECT external_listing_id FROM marketplace_listings WHERE listing_id=$1", [listing.id]);
  expect(replacement.rows[0].external_listing_id).not.toBe(rows.rows[0].external_listing_id);
  expect((await stats()).posts).toBe(before.posts + 2); expect((await stats()).active).toBe(before.active + 1);
  // The same saved listing can be prepared for eBay without changing
  // a Reverb draft, even after its preview selection changes.
  const localOnly = await stats();
  const ebayStats = async () => (await request.get("http://127.0.0.1:4313/stats", {
    headers: { "X-Test-Secret": process.env.TEST_EBAY_SECRET! },
  })).json();
  const beforePreview = await ebayStats();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole("link", { name: "Back to listing" }).click();
  const progress = page.getByRole("region", { name: "Marketplace progress" });
  await expect(progress.getByText("Draft on file")).toBeVisible();
  await expect(progress.locator("time")).toHaveCount(1);
  await expect(progress.getByText("Local preview only")).toBeVisible();
  await expect(progress.getByRole("link", { name: "photo bundle" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await progress.getByRole("link", { name: "Prepare eBay review" }).press("Enter");
  const preview = page.getByRole("region", { name: "Unpublished offer preview" });
  await expect(preview).toContainText("Reverb E2E updated guitar");
  await expect(preview).toContainText("No item or offer is sent");
  await preview.getByRole("link", { name: "Back to listing" }).click();
  await page.getByRole("link", { name: "Edit listing", exact: true }).click();
  await page.getByRole("button", { name: /marketplaces Change/ }).click();
  await page.getByRole("checkbox", { name: "Reverb", exact: true }).uncheck();
  await page.getByLabel("Title", { exact: false }).first().fill("Local change after Reverb draft");
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(progress.getByText("Draft on file")).toBeVisible();
  await expect(page.getByRole("status", { name: "Marketplace preview position" })).toHaveText("1 / 1");
  await expect(page.getByRole("img", { name: "reverb.png", exact: true })).toBeVisible();
  await progress.getByRole("link", { name: "Review Reverb status" }).click();
  await expect(page.getByRole("button", { name: "Delete Reverb Draft" })).toBeEnabled();
  expect((await pool.query("SELECT external_listing_id FROM marketplace_listings WHERE listing_id=$1", [listing.id])).rows).toEqual(replacement.rows);
  expect(await ebayStats()).toEqual(beforePreview);
  expect(await stats()).toEqual(localOnly);
  await page.goto("/settings/integrations/reverb"); await page.getByRole("button", { name: "Disconnect Reverb", exact: true }).click();
  await expect(page.getByText("Not connected", { exact: true })).toBeVisible();
});

test("explicit local import persists and repeated import skips existing records", async ({ page }) => {
  const listing = listingFixture({ title: "Imported E2E Guitar" });
  ownedIds.add(listing.id);
  await page.goto("/listings");
  await page.evaluate(value => localStorage.setItem("marketplace-posting-assistant:listings:v2", JSON.stringify({ version: 2, listings: [value] })), listing);
  await page.reload();
  await expect(page.getByRole("link", { name: listing.title, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Import local listings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Imported" })).toContainText("Imported 1; skipped 0");
  await page.reload();
  await expect(page.getByRole("link", { name: listing.title, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Import local listings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Imported" })).toContainText("Imported 0; skipped 1");
  expect(await page.evaluate(() => localStorage.getItem("marketplace-posting-assistant:listings:v2"))).toContain(listing.id);
});

test("two editors reconcile changes explicitly and stale deletion leaves the newer copy intact", async ({ page, context }, testInfo) => {
  const listing = listingFixture();
  const { DrizzleListingRepository } = await import("../src/infrastructure/repositories/drizzleListingRepository");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const schema = await import("../src/infrastructure/db/schema");
  const repository = new DrizzleListingRepository(drizzle(pool, { schema }));
  await repository.create(userId, listing);
  ownedIds.add(listing.id);
  const second = await context.newPage();
  const path = `/listings/${listing.id}/edit`;
  await page.goto(path);
  await second.goto(path);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByLabel(/Title/).first().fill("My own title");
  await second.getByLabel(/Title/).first().fill("A newer title");
  const otherDescription = "This description was saved in the other tab.";
  await second.getByLabel(/Description/).fill(otherDescription);
  await second.getByRole("button", { name: "Save Changes" }).click();
  await expect(second.getByText("Saved!", { exact: true })).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "review it before continuing" })).toBeVisible();
  await page.getByRole("button", { name: "Save Changes" }).click();
  await expect(page.getByRole("heading", { name: "Review newer changes" })).toBeFocused();
  await page.locator(".listing-changes").screenshot({ path: testInfo.outputPath("conflict.png") });
  const warning = page.waitForEvent("dialog");
  const leaving = page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Inventory" }).click();
  const blocked = await warning;
  const explanation = blocked.message();
  await blocked.dismiss();
  await leaving;
  expect(explanation).toContain("Review the newer changes");
  await expect(page).toHaveURL(path);
  const apply = page.getByRole("button", { name: "Apply to editor" });
  await expect(apply).toBeDisabled();
  await page.getByRole("radio", { name: /My edit · My own title/ }).check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await apply.click();
  await expect(page.getByLabel(/Description/)).toHaveValue(otherDescription);
  expect((await repository.getById(userId, listing.id))?.title).toBe("A newer title");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await expect(page.getByText("Saved!", { exact: true })).toBeVisible();
  expect(await repository.getById(userId, listing.id)).toMatchObject({ title: "My own title", description: otherDescription });
  await second.close();
});

test("typing cents and leaving a dirty editor preserve the intended listing", async ({ page, context }) => {
  await context.route("**/*", route => new URL(route.request().url()).origin === "http://127.0.0.1:3100"
    ? route.continue() : route.abort());
  await page.setViewportSize({ width: 360, height: 810 });
  await page.goto("/listings/new");
  await page.getByRole("button", { name: "Reverb", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const title = page.getByLabel(/^Title/);
  const price = page.getByLabel(/^Price/);
  const rate = page.getByLabel(/Shipping Rate/);
  const paid = page.getByLabel(/What You Paid/);
  const dialog = page.getByRole("dialog", { name: "Save Before Leaving?" });
  await page.getByRole("button", { name: "Reverb Change" }).click();
  await expect(page.getByRole("checkbox", { name: "Reverb" })).toBeChecked();
  await page.getByRole("button", { name: "Reverb Done" }).click();
  await title.fill("Studio chorus pedal");
  await page.getByRole("button", { name: "Back to inventory" }).click();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(title).toHaveValue("Studio chorus pedal");
  await page.getByLabel(/^Description/).fill("Synthetic pedal with two working channels.");
  await page.getByLabel(/^Brand/).fill("Tempo");
  await page.getByLabel(/^Model/).fill("Studio");
  await price.pressSequentially("19.95");
  await expect(price).toHaveValue("19.95");
  await rate.fill("-1.00");
  await paid.fill("$1,234.56");
  await page.getByRole("button", { name: "Back to inventory" }).click();
  await dialog.getByRole("button", { name: "Save And Exit" }).click();
  await expect(page.getByRole("alert", { name: "Complete These Fields" })).toBeFocused();
  await expect(rate).toHaveValue("-1.00");
  await page.getByRole("alert").getByRole("button", { name: /shipping rate/i }).click();
  await expect(rate).toBeFocused();
  await expect(rate).toBeInViewport();
  await rate.fill("0");
  await page.getByRole("button", { name: "Save Listing" }).click();
  await expect(page).toHaveURL(/\/listings\/[^/]+\/edit$/);
  const segments = page.url().split("/");
  const id = segments[segments.length - 2];
  ownedIds.add(id);
  await page.reload();
  await expect(price).toHaveValue("19.95");
  await expect(rate).toHaveValue("0.00");
  await expect(paid).toHaveValue("1234.56");
  await price.fill("29.90");
  const startNew = page.getByRole("button", { name: "Start another listing", exact: true });
  await startNew.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(startNew).toBeFocused();
  await expect(price).toHaveValue("29.9");
  await startNew.click();
  await dialog.getByRole("button", { name: "Save And Exit" }).click();
  await expect(page).toHaveURL(/\/listings\/new$/);
  await page.goto("/listings");
  const card = page.getByRole("article").filter({ hasText: "Studio chorus pedal" });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("$29.90");
});

test("studio links protect edits and respect the chosen exit on desktop and mobile", async ({ page, context }) => {
  await context.route("**/*", route => new URL(route.request().url()).origin === "http://127.0.0.1:3100"
    ? route.continue() : route.abort());
  const listing = listingFixture();
  const { DrizzleListingRepository } = await import("../src/infrastructure/repositories/drizzleListingRepository");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const schema = await import("../src/infrastructure/db/schema");
  const repository = new DrizzleListingRepository(drizzle(pool, { schema }));
  await repository.create(userId, listing);
  ownedIds.add(listing.id);
  await page.goto(`/listings/${listing.id}/edit`);
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const dialog = page.getByRole("dialog", { name: "Save Before Leaving?" });
  const title = page.getByLabel(/^Title/);
  await title.fill("Studio bass");
  for (const name of ["New listing", "eBay", "Reverb"]) {
    const link = nav.getByRole("link", { name, exact: true });
    await link.press("Enter");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(link).toBeFocused();
    await expect(title).toHaveValue("Studio bass");
  }
  await page.setViewportSize({ width: 360, height: 800 });
  await nav.getByRole("link", { name: "Inventory" }).click();
  await dialog.getByRole("button", { name: "Save And Exit" }).click();
  await expect(page.getByRole("link", { name: "Studio bass" })).toBeVisible();
  expect((await repository.getById(userId, listing.id))?.title).toBe("Studio bass");
  await nav.getByRole("link", { name: "New listing" }).click();
  await page.getByRole("button", { name: "Reverb", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await title.fill("Discard me");
  await nav.getByRole("link", { name: "New listing" }).click();
  await expect(title).toHaveValue("Discard me");
  await nav.getByRole("link", { name: "Reverb" }).click();
  await dialog.getByRole("button", { name: "Exit Without Saving" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations\/reverb$/);
  await nav.getByRole("link", { name: "Inventory" }).click();
  await expect(page.getByRole("link", { name: "Studio bass" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Discard me" })).toHaveCount(0);
});

test("sell a similar item requires a fresh save and never copies identity, price or history", async ({ page }) => {
  const { DrizzleListingRepository } = await import("../src/infrastructure/repositories/drizzleListingRepository");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const schema = await import("../src/infrastructure/db/schema");
  const repository = new DrizzleListingRepository(drizzle(pool, { schema }));
  const source = listingFixture({ selectedPlatforms: ["ebay", "offerup"], acquisitionCost: { amount: 85, currency: "USD" },
    marketplaceDetails: { craigslistPhoneNumber: "555-0100" } });
  ownedIds.add(source.id);
  await repository.create(userId, source);
  await repository.setManualPost(userId, source.id, "offerup", true, source.updatedAt);
  const original = await repository.getById(userId, source.id);
  await page.goto("/listings/" + source.id);
  await page.getByRole("link", { name: "Sell a similar item" }).click();
  await expect(page.getByText(/New unsaved draft/)).toBeVisible();
  await expect(page.getByLabel(/^Title/)).toHaveValue(source.title);
  await expect(page.getByLabel(/^Description/)).toHaveValue(source.description);
  await expect(page.getByLabel(/^Price/)).toHaveValue("");
  expect((await repository.listInventory(userId, { query: "", page: 1 })).matchingCount).toBe(1);
  await page.getByLabel(/^Price/).fill("48.75");
  await page.getByRole("button", { name: "Save Listing", exact: true }).click();
  await expect(page).toHaveURL(/\/listings\/[^/]+\/edit$/);
  const id = new URL(page.url()).pathname.split("/")[2];
  ownedIds.add(id);
  expect(id).not.toBe(source.id);
  const created = await repository.getById(userId, id);
  expect(created).toMatchObject({ status: "draft", images: [], marketplaceListings: [], askingPrice: { amount: 48.75 },
    marketplaceDetails: { craigslistPhoneNumber: "" }, selectedPlatforms: source.selectedPlatforms });
  expect(created?.shippingRate).toBeUndefined();
  expect(created?.acquisitionCost).toBeUndefined();
  expect(await repository.getById(userId, source.id)).toEqual(original);
});
