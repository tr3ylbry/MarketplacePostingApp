import { inventoryQuerySchema } from "../../application/inventory";
import { inventoryHref, isCanonicalInventoryLocation, readInventoryLocation } from "./inventoryNavigation";

it("trims literal Unicode, wildcard, quote and backslash searches without interpreting them", () => {
  const query = "Café 東京 🎸 50%_ O'Reilly\\case!";
  expect(readInventoryLocation({ q: `  ${query}  `, page: "2" })).toEqual({ query, page: 2, error: undefined });
  expect(readInventoryLocation({ q: " \t " })).toEqual({ query: "", page: 1, error: undefined });
  const href = inventoryHref(query, 2);
  expect(new URL(href, "https://example.test").searchParams.get("q")).toBe(query);
  expect(new URL(href, "https://example.test").searchParams.get("page")).toBe("2");
});

it.each([undefined, "", "0", "-1", "2.5", "1e3", "+2", " 2 ", "02", "NaN", "9007199254740992", "9".repeat(1000), ["2", "3"]])("normalizes invalid or repeated page %s to one", page => {
  expect(readInventoryLocation({ page }).page).toBe(1);
});

it("accepts positive safe integers for count-based clamping before OFFSET", () => {
  expect(readInventoryLocation({ page: "2" }).page).toBe(2);
  expect(readInventoryLocation({ page: String(Number.MAX_SAFE_INTEGER) }).page).toBe(Number.MAX_SAFE_INTEGER);
});

it("rejects excessive, repeated and control-character searches with bounded editable feedback", () => {
  expect(readInventoryLocation({ q: "x".repeat(100) }).error).toBeUndefined();
  const long = readInventoryLocation({ q: "x".repeat(10_000), page: "2" });
  expect(long.query).toHaveLength(100); expect(long.error).toMatch(/100/); expect(long.page).toBe(1);
  expect(readInventoryLocation({ q: ["first", "second"] })).toMatchObject({ query: "first", page: 1, error: expect.stringMatching(/single/) });
  const control = readInventoryLocation({ q: "first\u0000second" });
  expect(control.error).toMatch(/control/); expect(control.query).not.toContain("\u0000");
});

it("builds canonical search/page links and discards unsupported owner parameters", () => {
  expect(inventoryHref("", 1)).toBe("/listings");
  expect(inventoryHref("guitar", 1)).toBe("/listings?q=guitar");
  expect(isCanonicalInventoryLocation({}, "", 1)).toBe(true);
  expect(isCanonicalInventoryLocation({ q: "guitar", page: "2" }, "guitar", 2)).toBe(true);
  for (const params of [{ q: " guitar " }, { q: "" }, { page: "1" }, { page: ["2", "3"] }, { ownerId: "foreign" }]) {
    expect(isCanonicalInventoryLocation(params, params.q === "guitar" ? "guitar" : "", 1)).toBe(false);
  }
});

it("validates the application boundary independently of URL parsing", () => {
  expect(inventoryQuerySchema.parse({})).toEqual({ query: "", page: 1 });
  for (const input of [{ query: "x".repeat(101) }, { query: "bad\ninput" }, { page: 0 }, { page: 1.5 }, { page: Number.MAX_SAFE_INTEGER + 1 }, { ownerId: "foreign" }]) {
    expect(inventoryQuerySchema.safeParse(input).success).toBe(false);
  }
});

it("preserves local status alongside title and pagination and rejects ambiguous filters", () => {
  const params = { q: "guitar", status: "sold", page: "2" };
  expect(readInventoryLocation(params)).toMatchObject({ query: "guitar", status: "sold", page: 2 });
  expect(isCanonicalInventoryLocation(params, "guitar", 2, "sold")).toBe(true);
  expect(inventoryHref("guitar", 2, "sold")).toBe("/listings?q=guitar&status=sold&page=2");
  for (const status of ["unknown", ["draft", "sold"], "published"]) {
    expect(readInventoryLocation({ status }).error).toMatch(/status/);
  }
});

it("round-trips a selected destination with other filters and rejects repeated or unknown sites", () => {
  const params = { destination: "facebook-marketplace", q: "Keys", page: "2", status: "active" };
  expect(readInventoryLocation(params)).toMatchObject({ destination: "facebook-marketplace", page: 2, status: "active" });
  expect(isCanonicalInventoryLocation(params, "Keys", 2, "active", "facebook-marketplace")).toBe(true);
  expect(inventoryHref("Keys", 2, "active", "facebook-marketplace")).toBe("/listings?q=Keys&status=active&destination=facebook-marketplace&page=2");
  for (const destination of [["ebay", "reverb"], "unknown"]) {
    expect(readInventoryLocation({ destination }).error).toMatch(/destination/);
    expect(inventoryQuerySchema.safeParse({ destination }).success).toBe(false);
  }
});

it("keeps the order on every page and refuses arbitrary or ambiguous sort keys", () => {
  const params = { q: "amp", sort: "price-low", page: "3", destination: "closed-notes" };
  expect(readInventoryLocation(params)).toMatchObject({ sort: "price-low", page: 3, destination: "closed-notes" });
  expect(isCanonicalInventoryLocation(params, "amp", 3, undefined, "closed-notes", "price-low")).toBe(true);
  expect(inventoryHref("amp", 3, undefined, "closed-notes", "price-low")).toBe("/listings?q=amp&destination=closed-notes&sort=price-low&page=3");
  for (const sort of ["owner", "price", ["updated", "oldest"]]) expect(readInventoryLocation({ sort }).error).toMatch(/sort/);
});
