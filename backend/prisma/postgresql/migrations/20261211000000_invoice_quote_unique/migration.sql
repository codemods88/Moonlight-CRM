-- A quote can be converted into at most one invoice. The unique index also
-- closes the race where two concurrent conversions both pass the pre-check.
DROP INDEX IF EXISTS "Invoice_quoteId_idx";
CREATE UNIQUE INDEX "Invoice_quoteId_key" ON "Invoice"("quoteId");
