import { describe, expect, it } from "bun:test";
import {
  MoneyError,
  applyBasisPoints,
  assertCurrencySnapshot,
  calculateDocument,
  calculateLine,
  divideRounded,
  lineSubtotalMinor,
} from "../src/lib/money";

function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

describe("money rounding", () => {
  it("rounds halves away from zero", () => {
    expect(divideRounded(1n, 2n)).toBe(1);
    expect(divideRounded(-1n, 2n)).toBe(-1);
    expect(divideRounded(3n, 2n)).toBe(2);
    expect(divideRounded(-3n, 2n)).toBe(-2);
    expect(() => divideRounded(1n, 0n)).toThrow(MoneyError);
  });

  it("calculates GBP pence with per-line discount and tax rounding", () => {
    const line = calculateLine({
      quantityMilli: 3_000,
      unitPriceMinor: 1_999,
      discountBasisPoints: 1_000,
      taxRateBasisPoints: 2_000,
    });
    expect(line.subtotalMinor).toBe(5_997);
    expect(line.discountMinor).toBe(600);
    expect(line.taxMinor).toBe(1_079);
    expect(line.totalMinor).toBe(6_476);
  });

  it("uses basis points without floating point drift", () => {
    expect(applyBasisPoints(5, 1_000)).toBe(1);
    expect(applyBasisPoints(4, 1_000)).toBe(0);
    expect(applyBasisPoints(-5, 1_000)).toBe(-1);
    expect(lineSubtotalMinor(1_500, 333)).toBe(500);
  });

  it("supports negative credit lines without sign drift", () => {
    const credit = calculateLine({
      quantityMilli: 3_000,
      unitPriceMinor: -1_999,
      discountBasisPoints: 1_000,
      taxRateBasisPoints: 2_000,
    });
    expect(credit.subtotalMinor).toBe(-5_997);
    expect(credit.discountMinor).toBe(-600);
    expect(credit.taxMinor).toBe(-1_079);
    expect(credit.totalMinor).toBe(-6_476);

    expect(applyBasisPoints(-1_999, 250)).toBe(-50);
    expect(applyBasisPoints(1_999, 250)).toBe(50);
    expect(lineSubtotalMinor(-1_000, 1_999)).toBe(-1_999);

    const cancelled = calculateDocument([
      { quantityMilli: 1_000, unitPriceMinor: 10_000, taxRateBasisPoints: 2_000 },
      { quantityMilli: -1_000, unitPriceMinor: 10_000, taxRateBasisPoints: 2_000 },
    ]);
    expect(cancelled.subtotalMinor).toBe(0);
    expect(cancelled.discountMinor).toBe(0);
    expect(cancelled.taxMinor).toBe(0);
    expect(cancelled.totalMinor).toBe(0);
  });

  it("rejects unsafe or out-of-range inputs", () => {
    expect(() =>
      calculateLine({ quantityMilli: 1_000, unitPriceMinor: 100, discountBasisPoints: 10_001 }),
    ).toThrow(MoneyError);
    expect(() => calculateLine({ quantityMilli: Number.MAX_SAFE_INTEGER, unitPriceMinor: Number.MAX_SAFE_INTEGER })).toThrow(
      MoneyError,
    );
    expect(() => lineSubtotalMinor(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)).toThrow(MoneyError);
    expect(() => assertCurrencySnapshot("gbp", 2)).toThrow(MoneyError);
    expect(() => assertCurrencySnapshot("GBP", 4)).toThrow(MoneyError);
    expect(() => assertCurrencySnapshot("GBP", 2)).not.toThrow();
  });

  it("keeps line and document totals internally consistent across random inputs", () => {
    for (let iteration = 0; iteration < 2_500; iteration += 1) {
      const lines = Array.from({ length: randomInt(1, 5) }, () => ({
        quantityMilli: randomInt(-100_000, 100_000),
        unitPriceMinor: randomInt(-100_000, 100_000),
        discountBasisPoints: randomInt(0, 10_000),
        taxRateBasisPoints: randomInt(0, 10_000),
      }));
      const calculated = lines.map(calculateLine);
      const totals = calculateDocument(lines);

      for (const line of calculated) {
        expect(Number.isSafeInteger(line.subtotalMinor)).toBe(true);
        expect(Number.isSafeInteger(line.discountMinor)).toBe(true);
        expect(Number.isSafeInteger(line.taxMinor)).toBe(true);
        expect(Number.isSafeInteger(line.totalMinor)).toBe(true);
        expect(line.totalMinor).toBe(line.subtotalMinor - line.discountMinor + line.taxMinor);
      }

      expect(totals.subtotalMinor).toBe(calculated.reduce((sum, line) => sum + line.subtotalMinor, 0));
      expect(totals.discountMinor).toBe(calculated.reduce((sum, line) => sum + line.discountMinor, 0));
      expect(totals.taxMinor).toBe(calculated.reduce((sum, line) => sum + line.taxMinor, 0));
      expect(totals.totalMinor).toBe(calculated.reduce((sum, line) => sum + line.totalMinor, 0));
      expect(totals.totalMinor).toBe(totals.subtotalMinor - totals.discountMinor + totals.taxMinor);
    }
  });
});
