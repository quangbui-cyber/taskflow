BEGIN;

-- AlterTable
ALTER TABLE "WorkloadStaffLevelHistory" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "WorkloadCapacityOverride" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "WorkloadPolicyDraft" (
    "id" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "payload" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT NOT NULL,
    "publishedPolicyId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkloadPolicyDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkloadPolicyDraft_updatedById_idx" ON "WorkloadPolicyDraft"("updatedById");

-- CreateIndex
CREATE INDEX "WorkloadPolicyDraft_publishedPolicyId_idx" ON "WorkloadPolicyDraft"("publishedPolicyId");

-- AddForeignKey
ALTER TABLE "WorkloadPolicyDraft" ADD CONSTRAINT "WorkloadPolicyDraft_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadPolicyDraft" ADD CONSTRAINT "WorkloadPolicyDraft_publishedPolicyId_fkey" FOREIGN KEY ("publishedPolicyId") REFERENCES "WorkloadPolicyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "WorkloadPolicyDraft" ADD CONSTRAINT "WorkloadPolicyDraft_payload_version_check"
  CHECK (jsonb_typeof("payload") = 'object' AND "version" > 0);

COMMIT;
