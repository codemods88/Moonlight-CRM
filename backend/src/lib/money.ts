/**
 * Integer-only money arithmetic for commercial documents.
 *
 * Every amount is an integer in the currency's minor unit (pence, cents).
 * Quantities are integer thousandths (1.5 = 1500) and rates are basis points
 * (20% = 2000). Quantities and unit prices may be negative for credits; tax
 * and discount rates stay non-negative. Rounding is half away from zero, so
 * 0.5p rounds to 1p and -0.5p rounds to -1p consistently.
 */

export const QUANTITY_SCALE = 1_000;
export const BASIS_POINT_SCALE = 10_000;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

function assertInteger(
  value: number,
  label: string,
  { min = 0, max = Number.MAX_SAFE_INTEGER }: { min?: number; max?: number } = {},
): void {
  if (!Number.isSafeInteger(value)) throw new MoneyError(`${label} must be a safe integer.`);
  if (value < min || value > max) throw new MoneyError(`${label} must be between ${min} and ${max}.`);
}

function addSafe(left: number, right: number, label: string): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) throw new MoneyError(`${label} exceeds the safe integer range.`);
  return sum;
}

/** Round numerator / denominator to the nearest integer, halves away from zero. */
export function divideRounded(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) throw new MoneyError("The rounding denominator must be positive.");
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const quotient = absolute / denominator;
  const remainder = absolute % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  const result = Number(negative ? -rounded : rounded);
  if (!Number.isSafeInteger(result)) throw new MoneyError("The rounded amount is not a safe integer.");
  return result;
}

export function lineSubtotalMinor(quantityMilli: number, unitPriceMinor: number): number {
  assertInteger(quantityMilli, "Quantity", { min: Number.MIN_SAFE_INTEGER });
  assertInteger(unitPriceMinor, "Unit price", { min: Number.MIN_SAFE_INTEGER });
  return divideRounded(BigInt(quantityMilli) * BigInt(unitPriceMinor), BigInt(QUANTITY_SCALE));
}

/** Apply a basis-point rate (2000 = 20%) to an integer minor-unit amount. */
export function applyBasisPoints(amountMinor: number, basisPoints: number): number {
  assertInteger(amountMinor, "Amount", { min: Number.MIN_SAFE_INTEGER });
  assertInteger(basisPoints, "Rate", { max: BASIS_POINT_SCALE });
  return divideRounded(BigInt(amountMinor) * BigInt(basisPoints), BigInt(BASIS_POINT_SCALE));
}

export type MoneyLineInput = {
  quantityMilli: number;
  unitPriceMinor: number;
  discountBasisPoints?: number;
  taxRateBasisPoints?: number;
};

export type CalculatedLine = {
  quantityMilli: number;
  unitPriceMinor: number;
  discountBasisPoints: number;
  taxRateBasisPoints: number;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
};

export type DocumentTotals = {
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
};

/** Calculate one line. Tax is charged on the discounted subtotal. */
export function calculateLine(line: MoneyLineInput): CalculatedLine {
  const subtotalMinor = lineSubtotalMinor(line.quantityMilli, line.unitPriceMinor);
  const discountBasisPoints = line.discountBasisPoints ?? 0;
  const taxRateBasisPoints = line.taxRateBasisPoints ?? 0;
  const discountMinor = applyBasisPoints(subtotalMinor, discountBasisPoints);
  const taxableMinor = subtotalMinor - discountMinor;
  const taxMinor = applyBasisPoints(taxableMinor, taxRateBasisPoints);
  return {
    quantityMilli: line.quantityMilli,
    unitPriceMinor: line.unitPriceMinor,
    discountBasisPoints,
    taxRateBasisPoints,
    subtotalMinor,
    discountMinor,
    taxMinor,
    totalMinor: addSafe(taxableMinor, taxMinor, "Line total"),
  };
}

/** Calculate and aggregate every line of a quote or invoice. */
export function calculateDocument(lines: MoneyLineInput[]): DocumentTotals {
  return lines.reduce<DocumentTotals>(
    (totals, line) => {
      const calculated = calculateLine(line);
      return {
        subtotalMinor: addSafe(totals.subtotalMinor, calculated.subtotalMinor, "Document subtotal"),
        discountMinor: addSafe(totals.discountMinor, calculated.discountMinor, "Document discount"),
        taxMinor: addSafe(totals.taxMinor, calculated.taxMinor, "Document tax"),
        totalMinor: addSafe(totals.totalMinor, calculated.totalMinor, "Document total"),
      };
    },
    { subtotalMinor: 0, discountMinor: 0, taxMinor: 0, totalMinor: 0 },
  );
}

/** Assert the currency snapshot is usable by a commercial document. */
export function assertCurrencySnapshot(currency: string, decimals: number): void {
  if (!/^[A-Z]{3}$/.test(currency)) throw new MoneyError("Currency must be a three-letter uppercase code.");
  assertInteger(decimals, "Currency decimals", { max: 3 });
}
