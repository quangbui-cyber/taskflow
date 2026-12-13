-- Preserve reservation identities while a returned dossier is replaced.
-- Existing reservations retain their current meaning; legacy ownership is not guessed.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "AdvanceApplication"
  ADD COLUMN "state" TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "applicationRequestId" TEXT,
  ADD COLUMN "releasedAt" TIMESTAMP(3),
  ADD COLUMN "releasedById" TEXT;

ALTER TABLE "AdvanceApplication"
  ADD CONSTRAINT "AdvanceApplication_state_check" CHECK ("state" IN ('ACTIVE', 'RELEASED')),
  ADD CONSTRAINT "AdvanceApplication_applicationRequestId_fkey"
    FOREIGN KEY ("applicationRequestId") REFERENCES "WorkflowRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "AdvanceApplication_projectId_applicationRequestId_state_idx"
  ON "AdvanceApplication"("projectId", "applicationRequestId", "state");
CREATE INDEX "AdvanceApplication_advanceLineId_state_idx"
  ON "AdvanceApplication"("advanceLineId", "state");

-- Invoice replacements append immutable versions/files. One live invoice per
-- logical identity remains enforced by the database across all projects.
ALTER TABLE "VendorInvoice"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "supersedesId" TEXT,
  ADD CONSTRAINT "VendorInvoice_version_check" CHECK ("version" > 0),
  ADD CONSTRAINT "VendorInvoice_supersedesId_fkey" FOREIGN KEY ("supersedesId")
    REFERENCES "VendorInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "VendorInvoice_businessKey_version_key" ON "VendorInvoice"("businessKey", "version");
CREATE UNIQUE INDEX "VendorInvoice_active_businessKey_key" ON "VendorInvoice"("businessKey") WHERE "state" IN ('SUBMITTED', 'APPROVED');
CREATE INDEX "VendorInvoice_supersedesId_idx" ON "VendorInvoice"("supersedesId");
DROP INDEX "VendorInvoice_businessKey_key";
COMMIT;
