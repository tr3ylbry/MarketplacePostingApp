import { z } from "zod";

// GET only. The test SKU has one fixed-price unit and no warehouse bindings.
// Never infer the total from an allocation or discard a distribution entry.
export const singleUnitShipping = z.strictObject({
  quantity: z.literal(1),
  allocationByFormat: z.strictObject({
    auction: z.literal(0),
    fixedPrice: z.literal(1),
  }).optional(),
  availabilityDistributions: z.tuple([]).optional(),
});
