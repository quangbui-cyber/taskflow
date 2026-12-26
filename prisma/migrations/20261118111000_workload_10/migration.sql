BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "WorkloadSizingRole" AS ENUM ('LEAD', 'SUPPORT', 'SUPERVISE');

-- CreateEnum
CREATE TYPE "WorkloadIntensity" AS ENUM ('LIGHT', 'MEDIUM', 'HEAVY');

-- CreateEnum
CREATE TYPE "WorkloadAccountingSource" AS ENUM ('TOTAL', 'TASK');

-- CreateEnum
CREATE TYPE "WorkloadResponsibilityKind" AS ENUM ('EXECUTE', 'COORDINATE', 'REVIEW');

-- CreateTable
CREATE TABLE "WorkloadParticipation" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "phase" "WorkloadPlanningPhase" NOT NULL,
    "assigneeKey" TEXT NOT NULL,
    "userId" TEXT,
    "slotId" TEXT,
    "requiredLevel" "WorkloadStaffLevel" NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "WorkloadParticipation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ParticipationSegment" (
    "id" TEXT NOT NULL,
    "participationId" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "sizingRole" "WorkloadSizingRole" NOT NULL,
    "intensity" "WorkloadIntensity" NOT NULL,
    "adjustmentFactor" DECIMAL(12,4) NOT NULL DEFAULT 1,
    "adjustmentReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ParticipationSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountingSourceInterval" (
    "id" TEXT NOT NULL,
    "participationId" TEXT NOT NULL,
    "source" "WorkloadAccountingSource" NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "AccountingSourceInterval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkloadScope" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "WorkloadScope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScopeResponsibility" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL,
    "participationId" TEXT NOT NULL,
    "kind" "WorkloadResponsibilityKind" NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "description" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ScopeResponsibility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScopeTask" (
    "id" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL,
    "taskId" TEXT,
    "sourceSnapshot" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ScopeTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkloadParticipation_userId_idx" ON "WorkloadParticipation"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkloadParticipation_programId_phase_assigneeKey_key" ON "WorkloadParticipation"("programId", "phase", "assigneeKey");

-- CreateIndex
CREATE INDEX "ParticipationSegment_participationId_startsOn_idx" ON "ParticipationSegment"("participationId", "startsOn");

-- CreateIndex
CREATE INDEX "AccountingSourceInterval_participationId_startsOn_idx" ON "AccountingSourceInterval"("participationId", "startsOn");

-- CreateIndex
CREATE INDEX "WorkloadScope_programId_idx" ON "WorkloadScope"("programId");

-- CreateIndex
CREATE INDEX "ScopeResponsibility_scopeId_startsOn_idx" ON "ScopeResponsibility"("scopeId", "startsOn");

-- CreateIndex
CREATE INDEX "ScopeResponsibility_participationId_idx" ON "ScopeResponsibility"("participationId");

-- CreateIndex
CREATE INDEX "ScopeTask_taskId_idx" ON "ScopeTask"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "ScopeTask_scopeId_taskId_key" ON "ScopeTask"("scopeId", "taskId");

-- AddForeignKey
ALTER TABLE "WorkloadParticipation" ADD CONSTRAINT "WorkloadParticipation_programId_fkey" FOREIGN KEY ("programId") REFERENCES "WorkloadProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadParticipation" ADD CONSTRAINT "WorkloadParticipation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParticipationSegment" ADD CONSTRAINT "ParticipationSegment_participationId_fkey" FOREIGN KEY ("participationId") REFERENCES "WorkloadParticipation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingSourceInterval" ADD CONSTRAINT "AccountingSourceInterval_participationId_fkey" FOREIGN KEY ("participationId") REFERENCES "WorkloadParticipation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadScope" ADD CONSTRAINT "WorkloadScope_programId_fkey" FOREIGN KEY ("programId") REFERENCES "WorkloadProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScopeResponsibility" ADD CONSTRAINT "ScopeResponsibility_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "WorkloadScope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScopeResponsibility" ADD CONSTRAINT "ScopeResponsibility_participationId_fkey" FOREIGN KEY ("participationId") REFERENCES "WorkloadParticipation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScopeTask" ADD CONSTRAINT "ScopeTask_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "WorkloadScope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScopeTask" ADD CONSTRAINT "ScopeTask_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "WorkloadParticipation"
  ADD CONSTRAINT "WorkloadParticipation_assignee_check" CHECK (
    ("userId" IS NOT NULL AND "slotId" IS NULL AND "assigneeKey" = 'PERSON:' || "userId") OR
    ("userId" IS NULL AND "slotId" IS NOT NULL AND btrim("slotId") <> '' AND "assigneeKey" = 'SLOT:' || "slotId")
  );

ALTER TABLE "ParticipationSegment"
  ADD CONSTRAINT "ParticipationSegment_dates_and_factor_check" CHECK (
    "startsOn" <= "endsOn" AND "adjustmentFactor" > 0 AND "adjustmentFactor" <> 'NaN'::numeric AND
    ("adjustmentFactor" = 1 OR NULLIF(btrim("adjustmentReason"), '') IS NOT NULL)
  ),
  ADD CONSTRAINT "ParticipationSegment_no_overlap" EXCLUDE USING gist (
    "participationId" WITH =, daterange("startsOn", "endsOn", '[]') WITH &&
  );

ALTER TABLE "AccountingSourceInterval"
  ADD CONSTRAINT "AccountingSourceInterval_dates_check" CHECK ("startsOn" <= "endsOn"),
  ADD CONSTRAINT "AccountingSourceInterval_no_overlap" EXCLUDE USING gist (
    "participationId" WITH =, daterange("startsOn", "endsOn", '[]') WITH &&
  );

ALTER TABLE "WorkloadScope"
  ADD CONSTRAINT "WorkloadScope_title_check" CHECK (btrim("title") <> '');

ALTER TABLE "ScopeResponsibility"
  ADD CONSTRAINT "ScopeResponsibility_dates_check" CHECK ("startsOn" <= "endsOn");

COMMIT;
