BEGIN;

-- CreateEnum
CREATE TYPE "TimelineGroupKind" AS ENUM ('PHASE', 'SCOPE');

-- CreateEnum
CREATE TYPE "TimelineDependencyType" AS ENUM ('FS', 'SS', 'FF', 'SF');

-- CreateEnum
CREATE TYPE "EventTemplateKind" AS ENUM ('CONFERENCE', 'LAUNCH', 'ROADSHOW', 'GALA', 'ACTIVATION', 'OTHER');

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "plannedEndOn" DATE,
ADD COLUMN     "plannedStartOn" DATE,
ADD COLUMN     "planningVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "timelineGroupId" TEXT;

-- CreateTable
CREATE TABLE "TaskTimelineGroup" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "parentId" TEXT,
    "kind" "TimelineGroupKind" NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "TaskTimelineGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectMilestone" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "onDate" DATE NOT NULL,
    "isFixed" BOOLEAN NOT NULL DEFAULT false,
    "isEventDay" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ProjectMilestone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkCalendarVersion" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "weekdays" JSONB NOT NULL,
    "exceptions" JSONB NOT NULL,
    "version" INTEGER NOT NULL,

    CONSTRAINT "WorkCalendarVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskDependency" (
    "id" TEXT NOT NULL,
    "predecessorId" TEXT NOT NULL,
    "successorId" TEXT NOT NULL,
    "type" "TimelineDependencyType" NOT NULL,
    "lagWorkingDays" INTEGER NOT NULL DEFAULT 0,
    "calendarVersionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "TaskDependency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimelineAudit" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "sourceTaskId" TEXT,
    "projectId" TEXT,
    "kind" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT NOT NULL,

    CONSTRAINT "TimelineAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimelineTemplate" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "EventTemplateKind" NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "TimelineTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplateGroup" (
    "templateId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "parentKey" TEXT,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TemplateGroup_pkey" PRIMARY KEY ("templateId","key")
);

-- CreateTable
CREATE TABLE "TemplateTask" (
    "templateId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "groupKey" TEXT,
    "title" TEXT NOT NULL,
    "startOffset" INTEGER NOT NULL,
    "endOffset" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TemplateTask_pkey" PRIMARY KEY ("templateId","key")
);

-- CreateTable
CREATE TABLE "TemplateMilestone" (
    "templateId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "offset" INTEGER NOT NULL,
    "isFixed" BOOLEAN NOT NULL DEFAULT false,
    "isEventDay" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "TemplateMilestone_pkey" PRIMARY KEY ("templateId","key")
);

-- CreateTable
CREATE TABLE "TemplateDependency" (
    "templateId" TEXT NOT NULL,
    "predecessorKey" TEXT NOT NULL,
    "successorKey" TEXT NOT NULL,
    "type" "TimelineDependencyType" NOT NULL,
    "lagWorkingDays" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TemplateDependency_pkey" PRIMARY KEY ("templateId","predecessorKey","successorKey","type")
);

-- CreateIndex
CREATE INDEX "TaskTimelineGroup_projectId_parentId_sortOrder_idx" ON "TaskTimelineGroup"("projectId", "parentId", "sortOrder");

-- CreateIndex
CREATE INDEX "ProjectMilestone_projectId_onDate_idx" ON "ProjectMilestone"("projectId", "onDate");

-- CreateIndex
CREATE INDEX "WorkCalendarVersion_projectId_effectiveFrom_idx" ON "WorkCalendarVersion"("projectId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "WorkCalendarVersion_projectId_version_key" ON "WorkCalendarVersion"("projectId", "version");

-- CreateIndex
CREATE INDEX "TaskDependency_successorId_idx" ON "TaskDependency"("successorId");

-- CreateIndex
CREATE INDEX "TaskDependency_calendarVersionId_idx" ON "TaskDependency"("calendarVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskDependency_predecessorId_successorId_type_key" ON "TaskDependency"("predecessorId", "successorId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "TimelineAudit_idempotencyKey_key" ON "TimelineAudit"("idempotencyKey");

-- CreateIndex
CREATE INDEX "TimelineAudit_projectId_createdAt_idx" ON "TimelineAudit"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "TimelineAudit_sourceTaskId_createdAt_idx" ON "TimelineAudit"("sourceTaskId", "createdAt");

-- CreateIndex
CREATE INDEX "TimelineTemplate_ownerId_idx" ON "TimelineTemplate"("ownerId");

-- CreateIndex
CREATE INDEX "TimelineTemplate_shared_idx" ON "TimelineTemplate"("shared");

-- CreateIndex
CREATE INDEX "TemplateGroup_templateId_parentKey_idx" ON "TemplateGroup"("templateId", "parentKey");

-- CreateIndex
CREATE INDEX "TemplateTask_templateId_groupKey_idx" ON "TemplateTask"("templateId", "groupKey");

-- CreateIndex
CREATE INDEX "TemplateDependency_templateId_successorKey_idx" ON "TemplateDependency"("templateId", "successorKey");

-- CreateIndex
CREATE INDEX "Task_projectId_plannedStartOn_plannedEndOn_idx" ON "Task"("projectId", "plannedStartOn", "plannedEndOn");

-- CreateIndex
CREATE INDEX "Task_timelineGroupId_idx" ON "Task"("timelineGroupId");

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_timelineGroupId_fkey" FOREIGN KEY ("timelineGroupId") REFERENCES "TaskTimelineGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskTimelineGroup" ADD CONSTRAINT "TaskTimelineGroup_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskTimelineGroup" ADD CONSTRAINT "TaskTimelineGroup_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "TaskTimelineGroup"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMilestone" ADD CONSTRAINT "ProjectMilestone_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkCalendarVersion" ADD CONSTRAINT "WorkCalendarVersion_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_predecessorId_fkey" FOREIGN KEY ("predecessorId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_successorId_fkey" FOREIGN KEY ("successorId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_calendarVersionId_fkey" FOREIGN KEY ("calendarVersionId") REFERENCES "WorkCalendarVersion"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimelineTemplate" ADD CONSTRAINT "TimelineTemplate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateGroup" ADD CONSTRAINT "TemplateGroup_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "TimelineTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateGroup" ADD CONSTRAINT "TemplateGroup_templateId_parentKey_fkey" FOREIGN KEY ("templateId", "parentKey") REFERENCES "TemplateGroup"("templateId", "key") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateTask" ADD CONSTRAINT "TemplateTask_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "TimelineTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateTask" ADD CONSTRAINT "TemplateTask_templateId_groupKey_fkey" FOREIGN KEY ("templateId", "groupKey") REFERENCES "TemplateGroup"("templateId", "key") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateMilestone" ADD CONSTRAINT "TemplateMilestone_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "TimelineTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateDependency" ADD CONSTRAINT "TemplateDependency_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "TimelineTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateDependency" ADD CONSTRAINT "TemplateDependency_templateId_predecessorKey_fkey" FOREIGN KEY ("templateId", "predecessorKey") REFERENCES "TemplateTask"("templateId", "key") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateDependency" ADD CONSTRAINT "TemplateDependency_templateId_successorKey_fkey" FOREIGN KEY ("templateId", "successorKey") REFERENCES "TemplateTask"("templateId", "key") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "Task" ADD CONSTRAINT "Task_planned_range_valid" CHECK (
  ("plannedStartOn" IS NULL AND "plannedEndOn" IS NULL) OR
  ("plannedStartOn" IS NOT NULL AND "plannedEndOn" IS NOT NULL AND "plannedStartOn" <= "plannedEndOn")
);
ALTER TABLE "Task" ADD CONSTRAINT "Task_planning_version_nonnegative" CHECK ("planningVersion" >= 0);
ALTER TABLE "TaskTimelineGroup" ADD CONSTRAINT "TaskTimelineGroup_no_self" CHECK ("parentId" <> "id");
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_no_self" CHECK ("predecessorId" <> "successorId");
ALTER TABLE "TemplateGroup" ADD CONSTRAINT "TemplateGroup_no_self" CHECK ("parentKey" <> "key");
ALTER TABLE "TemplateTask" ADD CONSTRAINT "TemplateTask_offset_range_valid" CHECK ("startOffset" <= "endOffset");
ALTER TABLE "TemplateDependency" ADD CONSTRAINT "TemplateDependency_no_self" CHECK ("predecessorKey" <> "successorKey");

COMMIT;
