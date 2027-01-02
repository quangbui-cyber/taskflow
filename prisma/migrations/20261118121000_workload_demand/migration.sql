-- CreateTable
CREATE TABLE "DemandPlanRow" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "programTypeCode" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "phase" "WorkloadPlanningPhase" NOT NULL,
    "goalCount" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "DemandPlanRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemandSourceMatch" (
    "id" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "workMonth" DATE NOT NULL,
    "phase" "WorkloadPlanningPhase" NOT NULL,
    "canonicalProgramId" TEXT NOT NULL,
    "confirmedById" TEXT NOT NULL,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "DemandSourceMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemandLevelOverride" (
    "id" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "level" "WorkloadStaffLevel" NOT NULL,
    "points" DECIMAL(12,4),
    "reason" TEXT NOT NULL,
    "baselinePoints" DECIMAL(12,4),
    "policyVersion" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "DemandLevelOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DemandPlanRow_teamId_month_programTypeCode_tier_phase_key" ON "DemandPlanRow"("teamId", "month", "programTypeCode", "tier", "phase");

-- CreateIndex
CREATE UNIQUE INDEX "DemandPlanRow_id_teamId_month_phase_key" ON "DemandPlanRow"("id", "teamId", "month", "phase");

-- CreateIndex
CREATE UNIQUE INDEX "DemandSourceMatch_rowId_canonicalProgramId_workMonth_key" ON "DemandSourceMatch"("rowId", "canonicalProgramId", "workMonth");

-- CreateIndex
CREATE UNIQUE INDEX "DemandSourceMatch_teamId_workMonth_phase_canonicalProgramId_key" ON "DemandSourceMatch"("teamId", "workMonth", "phase", "canonicalProgramId");

-- CreateIndex
CREATE UNIQUE INDEX "DemandLevelOverride_rowId_level_key" ON "DemandLevelOverride"("rowId", "level");

-- AddForeignKey
ALTER TABLE "DemandPlanRow" ADD CONSTRAINT "DemandPlanRow_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "SalesTeam"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandSourceMatch" ADD CONSTRAINT "DemandSourceMatch_rowId_teamId_workMonth_phase_fkey" FOREIGN KEY ("rowId", "teamId", "workMonth", "phase") REFERENCES "DemandPlanRow"("id", "teamId", "month", "phase") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandSourceMatch" ADD CONSTRAINT "DemandSourceMatch_canonicalProgramId_fkey" FOREIGN KEY ("canonicalProgramId") REFERENCES "WorkloadProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandSourceMatch" ADD CONSTRAINT "DemandSourceMatch_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandLevelOverride" ADD CONSTRAINT "DemandLevelOverride_rowId_fkey" FOREIGN KEY ("rowId") REFERENCES "DemandPlanRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandLevelOverride" ADD CONSTRAINT "DemandLevelOverride_policyVersion_fkey" FOREIGN KEY ("policyVersion") REFERENCES "WorkloadPolicyVersion"("version") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "DemandPlanRow"
  ADD CONSTRAINT "DemandPlanRow_values_check" CHECK (
    "month" = date_trunc('month', "month")::date AND "goalCount" >= 0 AND "version" >= 1
    AND btrim("programTypeCode") <> '' AND btrim("tier") <> ''
  );
ALTER TABLE "DemandSourceMatch"
  ADD CONSTRAINT "DemandSourceMatch_version_check" CHECK ("version" >= 1);
ALTER TABLE "DemandLevelOverride"
  ADD CONSTRAINT "DemandLevelOverride_values_check" CHECK (
    "version" >= 1 AND btrim("reason") <> '' AND ("points" IS NULL OR "points" >= 0)
    AND ("baselinePoints" IS NULL OR "baselinePoints" >= 0)
  );
