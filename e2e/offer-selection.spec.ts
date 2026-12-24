import { test, expect } from "@playwright/test";
import { createTestAuth } from "../src/test/auth";
import { listingFixture } from "../src/test/fixtures";
import { testFingerprint } from "../src/test/ebay/fingerprint";
import { inventoryDigest } from "../src/application/ebayInventoryPersistence";
import { EBAY_OFFER_SCOPES } from "../src/application/ebayConnection";
import { DrizzleListingRepository } from "../src/infrastructure/repositories/drizzleListingRepository";
import { ebayConnections } from "../src/infrastructure/db/schema";

const { pool, db, auth } = createTestAuth();
test.afterAll(() => pool.end());

const scenarios = {
  Blue_001: "existing offer blocks creation",
  Blue_002: "only the selected SKU is used and a new session verifies the saved ID",
  Blue_003: "404 with 25713 does not establish absence",
  Blue_004: "lost response holds the seller across reload",
};

for (const [sku, scenario] of Object.entries(scenarios)) {
  test(scenario, async ({ page, context }) => {
    const h = (await auth.$context).test;
    const owner = (await h.saveUser(h.createUser())).id;
    const seller = inventoryDigest(owner);
    await context.addCookies(await h.getCookies({ userId: owner }));
    await context.route("**/*", route => new URL(route.request().url()).origin === "http://127.0.0.1:3100"
      ? route.continue() : route.abort());
    const listing = await new DrizzleListingRepository(db).create(owner, listingFixture({ title: "Studio chorus" }));
    const envelope = { ciphertext: "synthetic", iv: "synthetic", tag: "synthetic", keyVersion: 1 as const };
    const now = Date.now();
    await db.insert(ebayConnections).values({
      ownerId: owner, id: crypto.randomUUID(), version: crypto.randomUUID(), sellerId: seller, sellerLabel: "Synthetic",
      configHash: testFingerprint, status: "connected", scopes: [...EBAY_OFFER_SCOPES], access: envelope, refresh: envelope,
      connectedAt: new Date(now).toISOString(), accessExpiresAt: new Date(now + 3600_000).toISOString(),
      refreshExpiresAt: new Date(now + 86400_000).toISOString(),
    });
    const records = async () => (await pool.query(
      "SELECT operation,value FROM offer_test.selection_dispatch WHERE listing_id=$1 ORDER BY operation", [listing.id],
    )).rows;

    await page.setViewportSize({ width: 390, height: 844 });
    const box = page.getByRole("region", { name: "Unpublished offer rehearsal" });
    const click = (name: RegExp) => box.getByRole("button", { name }).click();
    await page.goto("/listings/" + listing.id + "/ebay");
    await expect(page.getByRole("heading", { name: "Unpublished offer preview" })).toBeVisible();
    await expect(box).toHaveCount(0);
    await pool.query("INSERT INTO offer_test.selection_pin VALUES ($1,$2,$3)", [listing.id, owner, seller]);
    await page.reload();
    await click(/Check for/);
    await expect(box.getByRole("radio")).toHaveCount(4);
    await box.getByRole("radio", { name: "SKU " + sku, exact: true }).check();
    await click(/Review selected/);
    const consent = box.getByRole("checkbox");
    await expect(consent).toHaveCount(2);
    const create = box.getByRole("button", { name: /Simulate creating/ });
    await consent.first().check();
    await expect(create).toBeDisabled();
    await consent.last().check();
    expect(await records()).toEqual([]);
    await create.click();

    const status = box.getByRole("status");
    const dispatch = { operation: "create", value: sku };
    if (sku === "Blue_002") {
      await expect(status).toContainText("Offer reference saved");
      expect(await records()).toEqual([dispatch]);
      await context.clearCookies();
      await context.addCookies(await h.getCookies({ userId: owner }));
      await page.reload();
      await click(/Check for/);
      await click(/Verify only/);
      await expect(status).toContainText("was unpublished");
      expect(await records()).toEqual([dispatch, { operation: "verify", value: "100" }]);
      return;
    }

    await expect(status).toContainText("Do not create another");
    if (sku === "Blue_004") {
      const holds = await pool.query("SELECT hold FROM ebay_inventory_resources WHERE owner_id=$1", [owner]);
      expect(holds.rows).toEqual([{ hold: "seller" }]);
      await page.reload();
      await click(/Check for/);
      await expect(status).toContainText("cannot continue");
      expect(await records()).toEqual([dispatch]);
      return;
    }
    const attempts = await pool.query(
      "SELECT intent_at IS NOT NULL AS has_intent FROM ebay_inventory_attempts WHERE owner_id=$1", [owner],
    );
    expect(attempts.rows).toEqual([{ has_intent: false }]);
    expect(await records()).toEqual([]);
  });
}
