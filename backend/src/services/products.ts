import { prisma } from "../lib/prisma";
import { assertCurrencySnapshot, MoneyError } from "../lib/money";

export class ProductError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProductError";
  }
}

export type ProductInput = {
  workspaceId: string;
  name: string;
  sku?: string | null;
  description?: string | null;
  unitPriceMinor: number;
  currency: string;
  currencyDecimals?: number;
  taxRateBasisPoints?: number;
  active?: boolean;
};

function validate(input: ProductInput) {
  const name = input.name.trim();
  if (!name) throw new ProductError("Product name is required.");
  if (name.length > 160) throw new ProductError("Product name must be 160 characters or fewer.");
  const currencyDecimals = input.currencyDecimals ?? 2;
  assertCurrencySnapshot(input.currency, currencyDecimals);
  if (!Number.isSafeInteger(input.unitPriceMinor) || input.unitPriceMinor < 0) {
    throw new MoneyError("Product price must be a non-negative safe integer.");
  }
  const taxRateBasisPoints = input.taxRateBasisPoints ?? 0;
  if (
    !Number.isInteger(taxRateBasisPoints) ||
    taxRateBasisPoints < 0 ||
    taxRateBasisPoints > 10_000
  ) {
    throw new ProductError("Tax rate must be between 0% and 100%.");
  }
  const sku = input.sku?.trim() || null;
  if (sku && sku.length > 80) throw new ProductError("SKU must be 80 characters or fewer.");
  return { name, sku, currencyDecimals, taxRateBasisPoints };
}

async function assertSkuAvailable(workspaceId: string, sku: string | null, exceptId?: string) {
  if (!sku) return;
  const existing = await prisma.product.findFirst({
    where: { workspaceId, sku, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (existing) throw new ProductError("That SKU is already used by another product.");
}

export async function createProduct(input: ProductInput) {
  const validated = validate(input);
  await assertSkuAvailable(input.workspaceId, validated.sku);
  return prisma.product.create({
    data: {
      workspaceId: input.workspaceId,
      name: validated.name,
      sku: validated.sku,
      description: input.description?.trim() || null,
      unitPriceMinor: input.unitPriceMinor,
      currency: input.currency,
      currencyDecimals: validated.currencyDecimals,
      taxRateBasisPoints: validated.taxRateBasisPoints,
      active: input.active ?? true,
    },
  });
}

export async function updateProduct(productId: string, input: ProductInput) {
  const existing = await prisma.product.findFirst({
    where: { id: productId, workspaceId: input.workspaceId },
    select: { id: true },
  });
  if (!existing) throw new ProductError("That product could not be found.");
  const validated = validate(input);
  await assertSkuAvailable(input.workspaceId, validated.sku, existing.id);
  return prisma.product.update({
    where: { id: existing.id },
    data: {
      name: validated.name,
      sku: validated.sku,
      description: input.description?.trim() || null,
      unitPriceMinor: input.unitPriceMinor,
      currency: input.currency,
      currencyDecimals: validated.currencyDecimals,
      taxRateBasisPoints: validated.taxRateBasisPoints,
      active: input.active ?? true,
    },
  });
}

export async function deleteProduct(productId: string, workspaceId: string) {
  const existing = await prisma.product.findFirst({
    where: { id: productId, workspaceId },
    select: { id: true },
  });
  if (!existing) throw new ProductError("That product could not be found.");
  await prisma.product.delete({ where: { id: existing.id } });
}
