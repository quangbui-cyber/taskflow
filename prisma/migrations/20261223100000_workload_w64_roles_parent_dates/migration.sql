BEGIN;

CREATE TYPE "ParentDatesMode" AS ENUM ('AUTO', 'MANUAL');

ALTER TABLE "Task" ADD COLUMN "parentDatesMode" "ParentDatesMode";

CREATE TABLE "WorkRole" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "nameKey" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkRole_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkRole_name_key_check" CHECK ("nameKey" <> '' AND "nameKey" = lower(btrim("name")))
);
CREATE UNIQUE INDEX "WorkRole_nameKey_key" ON "WorkRole"("nameKey");

CREATE TABLE "ProjectWorkRole" (
  "projectId" TEXT NOT NULL,
  "roleId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectWorkRole_pkey" PRIMARY KEY ("projectId", "roleId"),
  CONSTRAINT "ProjectWorkRole_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ProjectWorkRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "WorkRole"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProjectWorkRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ProjectWorkRole_userId_idx" ON "ProjectWorkRole"("userId");

ALTER TABLE "TaskStepTemplateStep" ADD COLUMN "roleId" TEXT,
  ADD CONSTRAINT "TaskStepTemplateStep_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "WorkRole"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "TaskStepTemplateStep_roleId_idx" ON "TaskStepTemplateStep"("roleId");

COMMIT;
