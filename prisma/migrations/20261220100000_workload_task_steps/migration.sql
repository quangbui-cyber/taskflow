BEGIN;

-- Retire the earlier prototype only when none of its records or links would be lost.
LOCK TABLE "TaskChecklistItem", "TaskTemplate", "TaskTemplateStep", "TemplateTask"
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT FROM "TaskChecklistItem")
     OR EXISTS (SELECT FROM "TaskTemplate")
     OR EXISTS (SELECT FROM "TaskTemplateStep")
     OR EXISTS (SELECT FROM "TemplateTask" WHERE "taskTemplateId" IS NOT NULL) THEN
    RAISE EXCEPTION 'wl-46 requires an explicit data migration for populated legacy step tables';
  END IF;
END
$$;

ALTER TABLE "TemplateTask" DROP COLUMN "taskTemplateId";
DROP TABLE "TaskChecklistItem";
DROP TABLE "TaskTemplateStep";
DROP TABLE "TaskTemplate";
DROP TYPE "TaskStepKind";

ALTER TABLE "Task"
  DROP CONSTRAINT "Task_parentTaskId_fkey",
  DROP CONSTRAINT "Task_parentTaskId_check",
  ADD COLUMN "shellFrom" DATE,
  ADD CONSTRAINT "Task_parentTaskId_fkey" FOREIGN KEY ("parentTaskId")
    REFERENCES "Task"("id") ON DELETE NO ACTION ON UPDATE CASCADE,
  ADD CONSTRAINT "Task_parent_task_not_self_check" CHECK ("parentTaskId" <> "id");

CREATE TABLE "TaskStepTemplate" (
  "id" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "shared" BOOLEAN NOT NULL DEFAULT false,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "TaskStepTemplate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TaskStepTemplate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "TaskStepTemplate_ownerId_idx" ON "TaskStepTemplate"("ownerId");
CREATE INDEX "TaskStepTemplate_shared_idx" ON "TaskStepTemplate"("shared");

CREATE TABLE "TaskStepTemplateStep" (
  "templateId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "dueOffset" INTEGER,
  "roleLabel" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "TaskStepTemplateStep_pkey" PRIMARY KEY ("templateId", "key"),
  CONSTRAINT "TaskStepTemplateStep_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "TaskStepTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

COMMIT;
