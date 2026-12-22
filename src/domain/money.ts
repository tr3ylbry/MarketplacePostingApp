import { z } from "zod";

export const moneySchema = z.object({
  amount: z.number().finite().nonnegative(),
  currency: z.literal("USD"),
});
export type Money = z.infer<typeof moneySchema>;

export function createMoney(amount: number): Money {
  return moneySchema.parse({ amount, currency: "USD" });
}

export function formatMoney(money: Money | undefined): string {
  return money ? money.amount.toFixed(2) : "";
}

// Parse the complete USD amount. Never strip a sign, merge digits around
// invalid punctuation or round a third decimal place into a different price.
export function parseListingAmount(value: string | number): number {
  const raw = String(value).trim();
  if (raw.length > 35 || !/^\$?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?|\.\d{1,2})$/.test(raw)) {
    return NaN;
  }
  const [whole, fraction = ""] = raw.replace(/[$,]/g, "").split(".");
  const dollars = whole.replace(/^0+/, "") || "0";
  const cents = fraction.padEnd(2, "0");
  const canonical = dollars + "." + cents;
  const amount = Number(canonical);
  // Both the displayed cents and the serialized number must round-trip.
  const serialized = canonical.replace(/0+$/, "").replace(/\.$/, "");
  return Number.isSafeInteger(Number(dollars + cents)) && amount.toFixed(2) === canonical &&
    String(amount) === serialized ? amount : NaN;
}
