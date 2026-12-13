-- CreateEnum
CREATE TYPE "MilestoneTaskBoundary" AS ENUM ('START', 'FINISH');

-- CreateEnum
CREATE TYPE "MilestoneTaskRelation" AS ENUM ('ON_OR_BEFORE', 'ON_OR_AFTER');

-- CreateTable
CREATE TABLE "MilestoneTaskConstraint" (
    "id" TEXT NOT NULL,
    "milestoneId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "boundary" "MilestoneTaskBoundary" NOT NULL,
    "relation" "MilestoneTaskRelation" NOT NULL,
    "calendarVersionId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "MilestoneTaskConstraint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MilestoneTaskConstraint_taskId_idx" ON "MilestoneTaskConstraint"("taskId");

-- CreateIndex
CREATE INDEX "MilestoneTaskConstraint_calendarVersionId_idx" ON "MilestoneTaskConstraint"("calendarVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "MilestoneTaskConstraint_target_key" ON "MilestoneTaskConstraint"("milestoneId", "taskId", "boundary", "relation");

-- AddForeignKey
ALTER TABLE "MilestoneTaskConstraint" ADD CONSTRAINT "MilestoneTaskConstraint_milestoneId_fkey" FOREIGN KEY ("milestoneId") REFERENCES "ProjectMilestone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MilestoneTaskConstraint" ADD CONSTRAINT "MilestoneTaskConstraint_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MilestoneTaskConstraint" ADD CONSTRAINT "MilestoneTaskConstraint_calendarVersionId_fkey" FOREIGN KEY ("calendarVersionId") REFERENCES "WorkCalendarVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
