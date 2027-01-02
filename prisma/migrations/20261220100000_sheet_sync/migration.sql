-- AlterTable
ALTER TABLE "SheetLink" ADD COLUMN     "lastModifiedTime" TEXT,
ADD COLUMN     "lastSyncError" TEXT,
ADD COLUMN     "lastSyncedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "SheetRowLink" ADD COLUMN     "missingSince" TIMESTAMP(3),
ADD COLUMN     "snapshot" JSONB;

