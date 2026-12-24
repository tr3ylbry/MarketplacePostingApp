import { inventoryDigest } from "../../application/ebayInventoryPersistence";

// Both isolated offer simulations use the same synthetic connection format.
export const testFingerprint = inventoryDigest("fake-ebay-test-config");
