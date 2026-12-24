-- Existing tasks remain top-level and existing event templates remain unlinked.
CREATE TYPE "TaskStepKind" AS ENUM ('CHECKLIST', 'SUBTASK');

ALTER TABLE "Task" ADD COLUMN "parentTaskId" TEXT;
ALTER TABLE "Task" ADD CONSTRAINT "Task_parentTaskId_fkey"
    FOREIGN KEY ("parentTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Task" ADD CONSTRAINT "Task_parentTaskId_check"
    CHECK ("parentTaskId" IS NULL OR ("parentTaskId" <> "id" AND "projectId" IS NOT NULL));
CREATE INDEX "Task_parentTaskId_idx" ON "Task"("parentTaskId");

CREATE TABLE "TaskChecklistItem" (
    "id" TEXT PRIMARY KEY,
    "taskId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "dueOn" DATE,
    "assigneeId" TEXT,
    "sortOrder" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "TaskChecklistItem_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaskChecklistItem_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TaskChecklistItem_taskId_sortOrder_key" ON "TaskChecklistItem"("taskId", "sortOrder");
CREATE INDEX "TaskChecklistItem_assigneeId_idx" ON "TaskChecklistItem"("assigneeId");

CREATE TABLE "TaskTemplate" (
    "id" TEXT PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "TaskTemplate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "TaskTemplate_ownerId_idx" ON "TaskTemplate"("ownerId");
CREATE INDEX "TaskTemplate_shared_idx" ON "TaskTemplate"("shared");

CREATE TABLE "TaskTemplateStep" (
    "id" TEXT PRIMARY KEY,
    "templateId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "kind" "TaskStepKind" NOT NULL,
    "dueOffset" INTEGER,
    "roleLabel" TEXT,
    "sortOrder" INTEGER NOT NULL,
    CONSTRAINT "TaskTemplateStep_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "TaskTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TaskTemplateStep_templateId_sortOrder_key" ON "TaskTemplateStep"("templateId", "sortOrder");

ALTER TABLE "TemplateTask" ADD COLUMN "taskTemplateId" TEXT;
ALTER TABLE "TemplateTask" ADD CONSTRAINT "TemplateTask_taskTemplateId_fkey"
    FOREIGN KEY ("taskTemplateId") REFERENCES "TaskTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "TemplateTask_taskTemplateId_idx" ON "TemplateTask"("taskTemplateId");
