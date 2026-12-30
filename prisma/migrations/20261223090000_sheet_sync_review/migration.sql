-- AlterTable
ALTER TABLE "SheetLink" ADD COLUMN     "lastSyncIssues" JSONB;

-- AlterTable
ALTER TABLE "SheetRowLink" ADD COLUMN     "conflicts" JSONB,
ADD COLUMN     "missingAckAt" TIMESTAMP(3);

