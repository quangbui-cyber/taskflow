-- CreateEnum
CREATE TYPE "SheetRowKind" AS ENUM ('GROUP', 'TASK');

-- CreateTable
CREATE TABLE "SheetLink" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "spreadsheetId" TEXT NOT NULL,
    "sheetGid" INTEGER NOT NULL,
    "spreadsheetTitle" TEXT NOT NULL,
    "sheetTitle" TEXT NOT NULL,
    "columnMap" JSONB NOT NULL,
    "createdById" TEXT,
    "lastImportedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SheetLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SheetRowLink" (
    "id" TEXT NOT NULL,
    "sheetLinkId" TEXT NOT NULL,
    "rowKey" TEXT NOT NULL,
    "kind" "SheetRowKind" NOT NULL,
    "taskId" TEXT,
    "groupId" TEXT,
    "lastSyncedHash" TEXT NOT NULL,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SheetRowLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SheetLink_projectId_key" ON "SheetLink"("projectId");

-- CreateIndex
CREATE INDEX "SheetLink_spreadsheetId_sheetGid_idx" ON "SheetLink"("spreadsheetId", "sheetGid");

-- CreateIndex
CREATE UNIQUE INDEX "SheetRowLink_taskId_key" ON "SheetRowLink"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "SheetRowLink_groupId_key" ON "SheetRowLink"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "SheetRowLink_sheetLinkId_rowKey_kind_key" ON "SheetRowLink"("sheetLinkId", "rowKey", "kind");

-- AddForeignKey
ALTER TABLE "SheetLink" ADD CONSTRAINT "SheetLink_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SheetLink" ADD CONSTRAINT "SheetLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SheetRowLink" ADD CONSTRAINT "SheetRowLink_sheetLinkId_fkey" FOREIGN KEY ("sheetLinkId") REFERENCES "SheetLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SheetRowLink" ADD CONSTRAINT "SheetRowLink_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SheetRowLink" ADD CONSTRAINT "SheetRowLink_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "TaskTimelineGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

