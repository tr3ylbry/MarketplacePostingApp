import { test, expect } from "@playwright/test";
import { inArray } from "drizzle-orm";
import { createTestAuth } from "../src/test/auth";
import { listingFixture } from "../src/test/fixtures";
import { listingToRows } from "../src/infrastructure/repositories/listingMapping";
import * as schema from "../src/infrastructure/db/schema";

const { db, pool, auth } = createTestAuth();
const owners: string[] = [];
test.afterEach(async () => {
  if (owners.length) await db.delete(schema.listings).where(inArray(schema.listings.ownerId, owners));
  const helpers = (await auth.$context).test;
  for (const id of owners) await helpers.deleteUser(id);
  owners.length = 0;
});
test.afterAll(() => pool.end());

test("inventory title search, URL pagination/history, owner isolation and final-page deletion without provider traffic", async ({ page, context, request }, testInfo) => {
  const helpers = (await auth.$context).test;
  const owner = (await helpers.saveUser(helpers.createUser())).id;
  const other = (await helpers.saveUser(helpers.createUser())).id;
  owners.push(owner, other);
  await context.addCookies(await helpers.getCookies({ userId: owner }));
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.hostname === "127.0.0.1" && ["3100", "4311", "4312", "4313"].includes(url.port) ? route.continue() : route.abort();
  });
  const literal = "100%_\\ O'Reilly 東京 🎸";
  const titles = [
    ...Array.from({ length: 26 }, (_, index) => `Needle guitar ${String(index).padStart(2, "0")}`),
    ...Array.from({ length: 30 }, (_, index) => `Other amplifier ${String(index).padStart(2, "0")}`),
    `Literal ${literal}`, "Long inventory title " + "x".repeat(300), "<script>window.inventoryInjected=1</script>",
  ];
  const rows = titles.map((title, index) => ({ ...listingToRows({ ...listingFixture({ title }),
    id: `${owner}-${String(index).padStart(3, "0")}`, createdAt: "2026-01-01T00:00:00.000Z" }).row, ownerId: owner }));
  const foreign = Array.from({ length: 5 }, (_, index) => ({ ...listingToRows(listingFixture({ title: `Needle foreign ${index}` })).row, ownerId: other }));
  await db.insert(schema.listings).values([...rows, ...foreign]);
  const providerStats = async () => {
    const responses = await Promise.all([
      request.get("http://127.0.0.1:4313/stats", { headers: { "x-test-secret": process.env.TEST_EBAY_SECRET! } }),
      request.get("http://127.0.0.1:4312/stats", { headers: { "x-test-secret": process.env.TEST_REVERB_SECRET! } }),
      request.post("http://127.0.0.1:4311/control/stats", { headers: { authorization: `Bearer ${process.env.TEST_STORAGE_SECRET!}` }, data: {} }),
    ]);
    for (const response of responses) expect(response.ok()).toBe(true);
    return Promise.all(responses.map(response => response.json()));
  };
  const before = await providerStats();
  let imageReads = 0, inventoryRequests = 0;
  page.on("request", request => {
    const url = new URL(request.url());
    if (/\/api\/listings\/[^/]+\/images\//.test(url.pathname) || url.port === "4311") imageReads++;
    if (url.pathname === "/listings") inventoryRequests++;
  });
  await page.goto("/listings");
  const dashboard = page.getByRole("region", { name: "Saved listings" });
  await expect(dashboard.locator(".listing-card")).toHaveCount(25);
  await expect(dashboard.getByText("59 total", { exact: true })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search inventory titles" });
  const requestsBeforeTyping = inventoryRequests;
  await search.fill("Needle");
  await page.waitForTimeout(150);
  expect(inventoryRequests).toBe(requestsBeforeTyping);
  await search.press("Enter");
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Needle");
  await expect(dashboard.getByText("26 matching", { exact: true })).toBeVisible();
  await expect(dashboard.locator(".listing-card")).toHaveCount(25);
  await search.focus(); await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Local status" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Marketplace filter" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Sort by" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Apply filters" })).toBeFocused();
  await page.keyboard.press("Tab"); await expect(page.getByRole("link", { name: "Clear filters" })).toBeFocused();
  await page.getByRole("link", { name: "Next inventory page" }).click();
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Needle&page=2");
  await expect(dashboard.locator(".listing-card")).toHaveCount(1);
  await expect(dashboard.getByRole("link", { name: "Needle guitar 25", exact: true })).toBeVisible();
  await expect(dashboard.getByText("Page 2 of 2")).toHaveAttribute("aria-current", "page");
  await page.reload(); await expect(search).toHaveValue("Needle");
  await page.goBack(); await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Needle");
  await expect(dashboard.locator(".listing-card")).toHaveCount(25);
  await page.goForward(); await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Needle&page=2");
  await search.fill("Other"); await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Other");
  await expect(dashboard.getByText("30 matching", { exact: true })).toBeVisible();
  await page.goBack(); await expect(search).toHaveValue("Needle");
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Needle&page=2");
  await page.goForward(); await expect(search).toHaveValue("Other");
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings");
  await expect(dashboard.getByText("59 total", { exact: true })).toBeVisible();
  await search.fill(literal); await search.press("Enter");
  await expect(page).toHaveURL(`http://127.0.0.1:3100/listings?${new URLSearchParams({ q: literal })}`);
  await expect(dashboard.locator(".listing-card")).toHaveCount(1);
  expect(new URL(page.url()).searchParams.get("q")).toBe(literal);
  await expect(dashboard.getByRole("link", { name: `Literal ${literal}`, exact: true })).toBeVisible();
  await search.fill("<script>"); await search.press("Enter");
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=%3Cscript%3E");
  await expect(dashboard.locator(".listing-card")).toHaveCount(1);
  expect(await page.evaluate(() => "inventoryInjected" in window)).toBe(false);
  await search.fill("no matches"); await search.press("Enter");
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=no+matches");
  await expect(dashboard.getByText(/No saved listings match/)).toBeVisible();
  await expect(dashboard.getByText("0 matching", { exact: true })).toBeVisible();
  await page.goto(`/listings?q=${"z".repeat(101)}`);
  await expect(dashboard.getByRole("alert")).toHaveText(/100/);
  await expect(dashboard.locator(".listing-card")).toHaveCount(0);
  await expect(search).toHaveValue("z".repeat(100));
  await page.goto("/listings?q=Needle&q=Other");
  await expect(dashboard.getByRole("alert")).toHaveText(/single/);
  for (const suffix of ["?page=-1", "?page=2&page=3", `?page=${"9".repeat(80)}`, `?ownerId=${other}`]) {
    await page.goto(`/listings${suffix}`);
    await expect(page).toHaveURL("http://127.0.0.1:3100/listings");
    await expect(dashboard.getByText("59 total", { exact: true })).toBeVisible();
  }
  await page.goto(`/listings?page=${Number.MAX_SAFE_INTEGER}`);
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?page=3");
  await expect(dashboard.locator(".listing-card")).toHaveCount(9);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Long titles wrap without compressing the short status into vertical text.
    expect(await dashboard.locator(".status-pill").evaluateAll(elements => elements.every(element => element.getBoundingClientRect().height < 40))).toBe(true);
    if (width === 320) await page.screenshot({ animations: "disabled", path: testInfo.outputPath("inventory-mobile.png"), fullPage: true });
  }
  await page.goto("/listings?q=Needle&page=9999");
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Needle&page=2");
  page.once("dialog", dialog => dialog.accept());
  await dashboard.locator("summary").click();
  await dashboard.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Needle");
  await expect(dashboard.getByText("25 matching", { exact: true })).toBeVisible();
  await expect(dashboard.locator(".listing-card")).toHaveCount(25);
  await dashboard.getByRole("link", { name: "Needle guitar 00", exact: true }).click();
  const status = page.getByRole("region", { name: "Local inventory status" });
  await status.getByLabel("Local status").selectOption("sold");
  await status.getByRole("button", { name: "Save local status" }).click();
  await expect(status.getByText("Saved local status: sold")).toBeVisible();
  await expect(page.getByText(/Only local drafts can preview/)).toBeVisible();
  await page.goto("/listings");
  await search.fill("Needle");
  await dashboard.getByRole("combobox", { name: "Local status" }).selectOption("sold");
  await dashboard.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL("http://127.0.0.1:3100/listings?q=Needle&status=sold");
  await expect(dashboard.locator(".listing-card")).toHaveCount(1);
  await expect(dashboard.getByRole("link", { name: "Needle guitar 00", exact: true })).toBeVisible();
  await page.reload();
  await expect(dashboard.getByRole("combobox", { name: "Local status" })).toHaveValue("sold");
  const foreignContext = await context.browser()!.newContext();
  try {
    await foreignContext.addCookies(await helpers.getCookies({ userId: other }));
    const otherPage = await foreignContext.newPage(); await otherPage.goto("http://127.0.0.1:3100/listings?q=Needle");
    await expect(otherPage.getByText("5 matching", { exact: true })).toBeVisible();
    await expect(otherPage.locator(".listing-card")).toHaveCount(5);
    await expect(otherPage.getByRole("link", { name: "Needle guitar 00", exact: true })).toHaveCount(0);
  } finally { await foreignContext.close(); }
  expect(imageReads).toBe(0);
  expect(await providerStats()).toEqual(before);
});

test("manual posting notes and destination filters stay local across sale and reload", async ({ page, context, request }, testInfo) => {
  const helpers = (await auth.$context).test;
  const owner = (await helpers.saveUser(helpers.createUser({ name: "Demo seller" }))).id;
  owners.push(owner);
  await context.addCookies(await helpers.getCookies({ userId: owner }));
  await context.route("**/*", route => new URL(route.request().url()).origin === "http://127.0.0.1:3100" ? route.continue() : route.abort());
  const listings = ["Midnight chorus pedal", "Maple studio guitar", "Studio delay pedal"].map((title, i) =>
    listingFixture({ title, description: "Tested at home. Includes the original box and a short patch cable.",
      attributes: { brand: "Tempo", model: "Studio" }, askingPrice: { amount: [85, 425, 120][i], currency: "USD" },
      marketplaceDetails: { offerupCategory: "Musical Instruments" },
      selectedPlatforms: i === 0 ? ["ebay", "reverb", "craigslist", "offerup", "facebook-marketplace"] : ["ebay", "offerup"] }));
  await db.insert(schema.listings).values(listings.map(listing => ({ ...listingToRows(listing).row, ownerId: owner })));
  const counts = async () => Promise.all(["EBAY", "REVERB"].map(async name => {
    const r = await request.get("http://127.0.0.1:" + (name === "EBAY" ? 4313 : 4312) + "/stats",
      { headers: { "x-test-secret": process.env["TEST_" + name + "_SECRET"]! } });
    expect(r.ok()).toBeTruthy();
    return r.json();
  }));
  const before = await counts();
  await page.goto("/listings");
  const inventory = page.getByRole("region", { name: "Saved listings" });
  await inventory.getByLabel("Marketplace filter").selectOption("offerup");
  await inventory.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/listings\?destination=offerup$/);
  await expect(inventory.getByText("3 matching", { exact: true })).toBeVisible();
  await inventory.screenshot({ animations: "disabled", path: testInfo.outputPath("demo-inventory.png") });
  await inventory.getByRole("link", { name: listings[0].title }).click();
  const notes = page.getByRole("region", { name: "Manual posts" });
  await notes.getByRole("button", { name: "Mark as posted · OfferUp" }).click();
  await expect(notes.getByText(/Marked posted/)).toHaveCount(1);
  await page.reload();
  await expect(notes.getByRole("button", { name: "Clear note · OfferUp" })).toBeEnabled();
  await expect(notes.getByRole("button", { name: "Mark as posted · Facebook Marketplace" })).toBeEnabled();
  const progress = page.getByRole("region", { name: "Marketplace progress" });
  await progress.screenshot({ animations: "disabled", path: testInfo.outputPath("demo-progress.png") });
  await page.setViewportSize({ width: 320, height: 800 });
  await notes.getByRole("link", { name: /Review copy/ }).click();
  await page.getByRole("button", { name: "Craigslist", exact: true }).click();
  await expect(page.getByText(/Zip code is required/)).toBeVisible();
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.locator("#manual-preview").screenshot({ animations: "disabled", path: testInfo.outputPath("demo-craigslist.png") });
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const status = page.getByRole("region", { name: "Local inventory status" });
  await status.getByLabel("Local status").selectOption("sold");
  await status.getByRole("button", { name: "Save local status" }).click();
  await expect(notes.getByText(/remove any open ads/)).toBeVisible();
  await expect(notes.getByRole("button", { name: /Mark as posted/ })).toHaveCount(0);
  await notes.screenshot({ animations: "disabled", path: testInfo.outputPath("demo-sold.png") });
  await page.goto("/listings");
  await inventory.getByRole("link", { name: /Review ads/ }).click();
  await expect(page).toHaveURL(/destination=closed-notes$/);
  await expect(inventory.getByText("1 matching", { exact: true })).toBeVisible();
  await inventory.getByLabel("Sort by").selectOption("price-low");
  await inventory.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/destination=closed-notes&sort=price-low$/);
  await page.reload();
  await expect(inventory.getByLabel("Sort by")).toHaveValue("price-low");
  await page.goto("/listings");
  await inventory.getByRole("button", { name: "Search and filter", exact: true }).click();
  await inventory.getByLabel("Local status").selectOption("sold");
  await inventory.getByLabel("Marketplace filter").selectOption("manual-notes");
  await inventory.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/listings\?status=sold&destination=manual-notes$/);
  await inventory.getByRole("link", { name: "Review posting notes" }).click();
  await notes.getByRole("button", { name: "Clear note · OfferUp" }).click();
  await expect(notes.getByText("No posting note")).toHaveCount(3);
  await page.reload();
  await expect(notes.getByText("No posting note")).toHaveCount(3);
  await page.goto("/listings?status=sold&destination=manual-notes");
  await expect(inventory.getByText("0 matching", { exact: true })).toBeVisible();
  expect(await counts()).toEqual(before);
});

test("studio dashboard across desktop and phone sizes with on-demand private covers", async ({ page, context }, testInfo) => {
  const helpers = (await auth.$context).test;
  const owner = (await helpers.saveUser(helpers.createUser({ name: "Alex Morgan" }))).id;
  owners.push(owner);
  await context.addCookies(await helpers.getCookies({ userId: owner }));
  const samples = [
    ["Studio headphones", "active", 145, "#eee6da", '<path d="M117 103V84a53 53 0 0 1 106 0v19" stroke="#313844" stroke-width="12" fill="none"/><rect x="105" y="78" width="35" height="68" rx="14"/><rect x="200" y="78" width="35" height="68" rx="14"/>'],
    ["Analog delay pedal", "draft", 120, "#daeae6", '<rect x="123" y="21" width="94" height="138" rx="9" fill="#1f756d"/><circle cx="148" cy="47" r="12"/><circle cx="192" cy="47" r="12"/><path stroke="white" stroke-width="3" d="M140 81h60m-53 8h46"/><circle cx="170" cy="126" r="12" fill="silver"/>'],
    ["Bookshelf speaker", "sold", 210, "#e9e3f1", '<rect x="124" y="18" width="92" height="144" rx="6" fill="#bf8455"/><rect x="132" y="22" width="76" height="136" rx="4"/><circle cx="170" cy="53" r="17" fill="#50555c"/><circle cx="170" cy="112" r="31" stroke="#555" stroke-width="4"/><circle cx="170" cy="112" r="15" fill="#58595e"/>'],
  ] as const;
  const photos = new Map<string, string>();
  for (const [index, [title, status, amount, color, shape]] of samples.entries()) {
    const listing = listingFixture({ title, askingPrice: { currency: "USD", amount }, selectedPlatforms: ["ebay", "reverb", "offerup"] });
    await db.insert(schema.listings).values({ ...listingToRows(listing).row, ownerId: owner, status,
      marketplaceDetails: { ebayCategory: "Audio equipment" }, createdAt: new Date(Date.now() - (index + 1) * 3600000).toISOString() });
    const id = crypto.randomUUID();
    await db.insert(schema.listingImages).values({ id, listingId: listing.id, storageProvider: "vercel-blob", pathname: `images/${id}/sample.png`,
      originalFilename: "sample.png", contentType: "image/png", byteSize: 100, uploadedAt: listing.createdAt, order: 0 });
    photos.set(`/api/listings/${listing.id}/images/${id}`, `<svg xmlns="http://www.w3.org/2000/svg" width="340" height="180" fill="#242733"><rect width="340" height="180" fill="${color}"/>${shape}</svg>`);
  }
  let reads = 0;
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://127.0.0.1:3100") return route.abort();
    const body = photos.get(url.pathname);
    if (!body) return route.continue();
    reads++;
    return route.fulfill({ contentType: "image/svg+xml", body });
  });
  await page.setViewportSize({ width: 1380, height: 1040 });
  await page.goto("/listings");
  await expect(page.getByText("$265.00")).toBeVisible();
  expect(reads).toBe(0);
  await page.getByRole("button", { name: "Show photos" }).click();
  await expect.poll(() => reads).toBe(3);
  await expect(page.locator(".cover img")).toHaveCount(3);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("inventory.png"), fullPage: true });
  for (const width of [320, 768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await expect(page.getByRole("searchbox")).toBeHidden();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("phone.png"), fullPage: true });
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("mobile.png") });
  await page.getByRole("button", { name: "Search and filter", exact: true }).press("Enter");
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.getByRole("link", { name: "New listing", exact: true }).click();
  await page.getByRole("button", { name: "eBay", exact: true }).click();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("picker.png"), fullPage: true });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByLabel("Title").first()).toBeFocused();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("editor.png") });
});
