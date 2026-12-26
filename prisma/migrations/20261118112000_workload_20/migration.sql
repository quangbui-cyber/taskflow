BEGIN;

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "workTypeCode" TEXT;

-- CreateTable
CREATE TABLE "TaskParticipation" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "participationId" TEXT,
    "role" "WorkloadSizingRole" NOT NULL,
    "intensity" "WorkloadIntensity" NOT NULL,
    "templateOverrideId" TEXT,
    "overrideReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "TaskParticipation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EffortTemplateVersion" (
    "id" TEXT NOT NULL,
    "programTypeCode" TEXT NOT NULL,
    "workTypeCode" TEXT NOT NULL,
    "role" "WorkloadSizingRole" NOT NULL,
    "intensity" "WorkloadIntensity" NOT NULL,
    "tier" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,
    "hoursPerWorkingDay" DECIMAL(12,4),
    "version" INTEGER NOT NULL DEFAULT 1,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EffortTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskWorkIntensityInterval" (
    "id" TEXT NOT NULL,
    "taskParticipationId" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "intensity" "WorkloadIntensity" NOT NULL,
    "overrideRate" DECIMAL(12,4),
    "reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "TaskWorkIntensityInterval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TaskParticipation_userId_idx" ON "TaskParticipation"("userId");

-- CreateIndex
CREATE INDEX "TaskParticipation_participationId_idx" ON "TaskParticipation"("participationId");

-- CreateIndex
CREATE INDEX "TaskParticipation_templateOverrideId_idx" ON "TaskParticipation"("templateOverrideId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskParticipation_taskId_userId_key" ON "TaskParticipation"("taskId", "userId");

-- CreateIndex
CREATE INDEX "EffortTemplateVersion_workTypeCode_role_intensity_startsOn_idx" ON "EffortTemplateVersion"("workTypeCode", "role", "intensity", "startsOn");

-- CreateIndex
CREATE INDEX "TaskWorkIntensityInterval_taskParticipationId_startsOn_idx" ON "TaskWorkIntensityInterval"("taskParticipationId", "startsOn");

-- AddForeignKey
ALTER TABLE "TaskParticipation" ADD CONSTRAINT "TaskParticipation_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskParticipation" ADD CONSTRAINT "TaskParticipation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskParticipation" ADD CONSTRAINT "TaskParticipation_participationId_fkey" FOREIGN KEY ("participationId") REFERENCES "WorkloadParticipation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskParticipation" ADD CONSTRAINT "TaskParticipation_templateOverrideId_fkey" FOREIGN KEY ("templateOverrideId") REFERENCES "EffortTemplateVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskWorkIntensityInterval" ADD CONSTRAINT "TaskWorkIntensityInterval_taskParticipationId_fkey" FOREIGN KEY ("taskParticipationId") REFERENCES "TaskParticipation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Task" ADD CONSTRAINT "Task_workTypeCode_check"
  CHECK ("workTypeCode" IS NULL OR btrim("workTypeCode") <> '');

ALTER TABLE "TaskParticipation" ADD CONSTRAINT "TaskParticipation_override_check" CHECK (
  "templateOverrideId" IS NULL OR NULLIF(btrim("overrideReason"), '') IS NOT NULL
);

ALTER TABLE "EffortTemplateVersion"
  ADD CONSTRAINT "EffortTemplateVersion_dates_rate_and_key_check" CHECK (
    ("endsOn" IS NULL OR "startsOn" <= "endsOn") AND
    ("hoursPerWorkingDay" IS NULL OR ("hoursPerWorkingDay" >= 0 AND "hoursPerWorkingDay" <> 'NaN'::numeric)) AND
    btrim("programTypeCode") <> '' AND btrim("workTypeCode") <> '' AND btrim("tier") <> ''
  ),
  ADD CONSTRAINT "EffortTemplateVersion_no_overlap" EXCLUDE USING gist (
    "programTypeCode" WITH =, "workTypeCode" WITH =, "role" WITH =, "intensity" WITH =, "tier" WITH =,
    daterange("startsOn", "endsOn", '[]') WITH &&
  );

ALTER TABLE "TaskWorkIntensityInterval"
  ADD CONSTRAINT "TaskWorkIntensityInterval_dates_and_rate_check" CHECK (
    "startsOn" <= "endsOn" AND ("overrideRate" IS NULL OR
    ("overrideRate" >= 0 AND "overrideRate" <> 'NaN'::numeric AND NULLIF(btrim("reason"), '') IS NOT NULL))
  ),
  ADD CONSTRAINT "TaskWorkIntensityInterval_no_overlap" EXCLUDE USING gist (
    "taskParticipationId" WITH =, daterange("startsOn", "endsOn", '[]') WITH &&
  );

COMMIT;
