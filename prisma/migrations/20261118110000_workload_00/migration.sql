BEGIN;

-- CreateEnum
CREATE TYPE "WorkloadSourceKind" AS ENUM ('PROJECT', 'OPPORTUNITY', 'EXPECTED_EVENT');

-- CreateEnum
CREATE TYPE "WorkloadPlanningPhase" AS ENUM ('BIDDING', 'DELIVERY');

-- CreateEnum
CREATE TYPE "WorkloadLoadLayer" AS ENUM ('CONFIRMED', 'BIDDING', 'FORECAST');

-- CreateEnum
CREATE TYPE "WorkloadStaffLevel" AS ENUM ('AD', 'AM', 'AS', 'AE', 'AI', 'OPS');

-- CreateTable
CREATE TABLE "WorkloadProgram" (
    "id" TEXT NOT NULL,
    "canonicalKey" TEXT NOT NULL,
    "teamId" TEXT,
    "tier" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "WorkloadProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceBinding" (
    "id" TEXT NOT NULL,
    "kind" "WorkloadSourceKind" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "phase" "WorkloadPlanningPhase" NOT NULL,
    "layer" "WorkloadLoadLayer" NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "SourceBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkloadStaffLevelHistory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "level" "WorkloadStaffLevel" NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,

    CONSTRAINT "WorkloadStaffLevelHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkloadPolicyVersion" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" JSONB NOT NULL,

    CONSTRAINT "WorkloadPolicyVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkloadCapacityOverride" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "points" DECIMAL(12,4),
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,
    "reason" TEXT NOT NULL,

    CONSTRAINT "WorkloadCapacityOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkloadPeriodLock" (
    "month" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "openedAuditId" TEXT NOT NULL,

    CONSTRAINT "WorkloadPeriodLock_pkey" PRIMARY KEY ("month")
);

-- CreateTable
CREATE TABLE "WorkloadTeamManager" (
    "teamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "WorkloadTeamManager_pkey" PRIMARY KEY ("teamId","userId")
);

-- CreateTable
CREATE TABLE "WorkloadProgramCoordinator" (
    "programId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "WorkloadProgramCoordinator_pkey" PRIMARY KEY ("programId","userId")
);

-- CreateTable
CREATE TABLE "WorkloadAudit" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT NOT NULL,

    CONSTRAINT "WorkloadAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkloadProgram_canonicalKey_key" ON "WorkloadProgram"("canonicalKey");

-- CreateIndex
CREATE INDEX "WorkloadProgram_teamId_idx" ON "WorkloadProgram"("teamId");

-- CreateIndex
CREATE INDEX "SourceBinding_kind_sourceId_effectiveFrom_idx" ON "SourceBinding"("kind", "sourceId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "SourceBinding_programId_effectiveFrom_idx" ON "SourceBinding"("programId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "WorkloadStaffLevelHistory_userId_startsOn_key" ON "WorkloadStaffLevelHistory"("userId", "startsOn");

-- CreateIndex
CREATE UNIQUE INDEX "WorkloadPolicyVersion_version_key" ON "WorkloadPolicyVersion"("version");

-- CreateIndex
CREATE INDEX "WorkloadPolicyVersion_effectiveFrom_version_idx" ON "WorkloadPolicyVersion"("effectiveFrom", "version");

-- CreateIndex
CREATE UNIQUE INDEX "WorkloadCapacityOverride_userId_startsOn_key" ON "WorkloadCapacityOverride"("userId", "startsOn");

-- CreateIndex
CREATE UNIQUE INDEX "WorkloadPeriodLock_openedAuditId_key" ON "WorkloadPeriodLock"("openedAuditId");

-- CreateIndex
CREATE INDEX "WorkloadTeamManager_userId_idx" ON "WorkloadTeamManager"("userId");

-- CreateIndex
CREATE INDEX "WorkloadProgramCoordinator_userId_idx" ON "WorkloadProgramCoordinator"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkloadAudit_idempotencyKey_key" ON "WorkloadAudit"("idempotencyKey");

-- CreateIndex
CREATE INDEX "WorkloadAudit_entityType_entityId_createdAt_idx" ON "WorkloadAudit"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "WorkloadAudit_actorId_createdAt_idx" ON "WorkloadAudit"("actorId", "createdAt");

-- AddForeignKey
ALTER TABLE "WorkloadProgram" ADD CONSTRAINT "WorkloadProgram_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "SalesTeam"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceBinding" ADD CONSTRAINT "SourceBinding_programId_fkey" FOREIGN KEY ("programId") REFERENCES "WorkloadProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadStaffLevelHistory" ADD CONSTRAINT "WorkloadStaffLevelHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadCapacityOverride" ADD CONSTRAINT "WorkloadCapacityOverride_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadPeriodLock" ADD CONSTRAINT "WorkloadPeriodLock_openedAuditId_fkey" FOREIGN KEY ("openedAuditId") REFERENCES "WorkloadAudit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadTeamManager" ADD CONSTRAINT "WorkloadTeamManager_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "SalesTeam"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadTeamManager" ADD CONSTRAINT "WorkloadTeamManager_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadProgramCoordinator" ADD CONSTRAINT "WorkloadProgramCoordinator_programId_fkey" FOREIGN KEY ("programId") REFERENCES "WorkloadProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadProgramCoordinator" ADD CONSTRAINT "WorkloadProgramCoordinator_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkloadAudit" ADD CONSTRAINT "WorkloadAudit_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "WorkloadProgram"
  ADD CONSTRAINT "WorkloadProgram_key_and_version_check"
  CHECK (btrim("canonicalKey") <> '' AND "version" >= 1);

ALTER TABLE "SourceBinding"
  ADD CONSTRAINT "SourceBinding_source_and_dates_check"
  CHECK (btrim("sourceId") <> '' AND "version" >= 1 AND ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom"));
CREATE UNIQUE INDEX "SourceBinding_current_source_key" ON "SourceBinding"("kind", "sourceId") WHERE "effectiveTo" IS NULL;

ALTER TABLE "WorkloadStaffLevelHistory"
  ADD CONSTRAINT "WorkloadStaffLevelHistory_dates_check"
  CHECK ("endsOn" IS NULL OR "endsOn" >= "startsOn");
CREATE UNIQUE INDEX "WorkloadStaffLevelHistory_active_user_key" ON "WorkloadStaffLevelHistory"("userId") WHERE "endsOn" IS NULL;

ALTER TABLE "WorkloadPolicyVersion"
  ADD CONSTRAINT "WorkloadPolicyVersion_payload_check"
  CHECK ("version" >= 1 AND jsonb_typeof("payload") = 'object');
CREATE FUNCTION workload_reject_published_policy_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Published Workload policy versions are immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER "WorkloadPolicyVersion_immutable" BEFORE UPDATE OR DELETE ON "WorkloadPolicyVersion"
FOR EACH ROW EXECUTE FUNCTION workload_reject_published_policy_change();

ALTER TABLE "WorkloadCapacityOverride"
  ADD CONSTRAINT "WorkloadCapacityOverride_points_and_dates_check"
  CHECK (("points" IS NULL OR ("points" >= 0 AND "points" <> 'NaN'::numeric))
    AND btrim("reason") <> '' AND ("endsOn" IS NULL OR "endsOn" >= "startsOn"));
CREATE UNIQUE INDEX "WorkloadCapacityOverride_active_user_key" ON "WorkloadCapacityOverride"("userId") WHERE "endsOn" IS NULL;

ALTER TABLE "WorkloadPeriodLock"
  ADD CONSTRAINT "WorkloadPeriodLock_month_and_reason_check"
  CHECK (extract(day FROM "month") = 1 AND btrim("reason") <> '');

ALTER TABLE "WorkloadAudit"
  ADD CONSTRAINT "WorkloadAudit_identifiers_check"
  CHECK (btrim("kind") <> '' AND btrim("entityType") <> '' AND btrim("entityId") <> '' AND btrim("idempotencyKey") <> '');

COMMIT;


