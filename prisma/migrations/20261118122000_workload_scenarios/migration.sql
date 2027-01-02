-- CreateEnum
CREATE TYPE "ScenarioCapacityKind" AS ENUM ('REALLOCATION', 'ADDITION', 'HIRE');

-- CreateTable
CREATE TABLE "ResourceScenario" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ResourceScenario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScenarioCapacityLine" (
    "id" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "level" "WorkloadStaffLevel" NOT NULL,
    "readyMonth" DATE NOT NULL,
    "kind" "ScenarioCapacityKind" NOT NULL,
    "existingUserId" TEXT,
    "onboardingTemplateVersionId" TEXT,
    "templateKey" TEXT,
    "assumptions" TEXT NOT NULL,
    "pendingRealization" JSONB,

    CONSTRAINT "ScenarioCapacityLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScenarioCapacityMonth" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "points" DECIMAL(12,4),
    "templatePoints" DECIMAL(12,4),
    "reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ScenarioCapacityMonth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScenarioRealization" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "effectiveOn" DATE NOT NULL,
    "month" DATE NOT NULL,
    "actualCapacity" DECIMAL(12,4) NOT NULL,
    "confirmedById" TEXT NOT NULL,
    "capacityVersionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ScenarioRealization_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResourceScenario_teamId_name_idx" ON "ResourceScenario"("teamId", "name");

-- CreateIndex
CREATE INDEX "ScenarioCapacityLine_scenarioId_idx" ON "ScenarioCapacityLine"("scenarioId");

-- CreateIndex
CREATE UNIQUE INDEX "ScenarioCapacityMonth_lineId_month_key" ON "ScenarioCapacityMonth"("lineId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "ScenarioRealization_lineId_month_key" ON "ScenarioRealization"("lineId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "ScenarioRealization_userId_month_key" ON "ScenarioRealization"("userId", "month");

-- AddForeignKey
ALTER TABLE "ResourceScenario" ADD CONSTRAINT "ResourceScenario_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "SalesTeam"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScenarioCapacityLine" ADD CONSTRAINT "ScenarioCapacityLine_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "ResourceScenario"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScenarioCapacityLine" ADD CONSTRAINT "ScenarioCapacityLine_existingUserId_fkey" FOREIGN KEY ("existingUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScenarioCapacityLine" ADD CONSTRAINT "ScenarioCapacityLine_onboardingTemplateVersionId_fkey" FOREIGN KEY ("onboardingTemplateVersionId") REFERENCES "WorkloadPolicyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScenarioCapacityMonth" ADD CONSTRAINT "ScenarioCapacityMonth_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "ScenarioCapacityLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScenarioRealization" ADD CONSTRAINT "ScenarioRealization_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "ScenarioCapacityLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScenarioRealization" ADD CONSTRAINT "ScenarioRealization_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScenarioRealization" ADD CONSTRAINT "ScenarioRealization_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScenarioRealization" ADD CONSTRAINT "ScenarioRealization_capacityVersionId_fkey" FOREIGN KEY ("capacityVersionId") REFERENCES "WorkloadCapacityOverride"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ResourceScenario" ADD CONSTRAINT "ResourceScenario_values_check"
  CHECK ("version" >= 1 AND btrim("name") <> '');
ALTER TABLE "ScenarioCapacityLine" ADD CONSTRAINT "ScenarioCapacityLine_values_check"
  CHECK ("readyMonth" = date_trunc('month', "readyMonth")::date AND btrim("assumptions") <> ''
    AND ("kind" <> 'REALLOCATION' OR "existingUserId" IS NOT NULL)
    AND (("onboardingTemplateVersionId" IS NULL) = ("templateKey" IS NULL)));
ALTER TABLE "ScenarioCapacityMonth" ADD CONSTRAINT "ScenarioCapacityMonth_values_check"
  CHECK ("month" = date_trunc('month', "month")::date AND "version" >= 1 AND ("points" IS NULL OR "points" >= 0)
    AND ("templatePoints" IS NULL OR "templatePoints" >= 0) AND ("reason" IS NULL OR btrim("reason") <> ''));
ALTER TABLE "ScenarioRealization" ADD CONSTRAINT "ScenarioRealization_values_check"
  CHECK ("month" = date_trunc('month', "effectiveOn")::date AND "actualCapacity" >= 0 AND "version" >= 1);
