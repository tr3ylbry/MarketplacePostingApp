import { parseListingAmount } from "./money";

it.each([
  ["0", 0], ["0.00", 0], [".05", 0.05], ["00.29", 0.29], ["3.", 3],
  [" $1,234,567.80 ", 1234567.8], ["$7", 7], [19.95, 19.95], [0.29, 0.29],
])("preserves USD amounts including cents (%s)", (value, expected) => {
  expect(parseListingAmount(value)).toBe(expected);
});

it.each(["", " ", ".", "$", "-100", "0.001", "1.2.3", "99,99", "1 2", "3e2", "0x20",
  "1,00,000", "$3 USD", "NaN", Infinity, 0.015, "90071992547409.91", "90071992547409.92",
])("refuses ambiguous amounts and lost precision (%s)", value => {
  expect(parseListingAmount(value)).toBeNaN();
});
