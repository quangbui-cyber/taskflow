-- Existing receipts remain nullable and are not trusted as replay matches.
ALTER TABLE "AiApplicationReceipt"
  ADD COLUMN "operation" TEXT,
  ADD COLUMN "commandHash" TEXT,
  ADD COLUMN "sourceReceiptId" TEXT;

CREATE INDEX "AiApplicationReceipt_sourceReceiptId_idx"
  ON "AiApplicationReceipt"("sourceReceiptId");
