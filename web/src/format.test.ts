import { describe, expect, it } from "vitest";
import { formatMoney, formatOdds } from "./format";

describe("formatMoney", () => {
  it("renders minor units as two-decimal currency", () => {
    expect(formatMoney(6500)).toBe("65.00 PLN");
    expect(formatMoney(5)).toBe("0.05 PLN");
  });
  it("accepts a currency override", () => {
    expect(formatMoney(100, "EUR")).toBe("1.00 EUR");
  });
});

describe("formatOdds", () => {
  it("renders hundredths as two-decimal odds", () => {
    expect(formatOdds(650)).toBe("6.50");
    expect(formatOdds(101)).toBe("1.01");
  });
});
