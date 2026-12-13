BEGIN;

ALTER TYPE "WorkloadDraftChangeKind" ADD VALUE 'EXECUTION_PARTY';

CREATE TYPE "TaskExecutionParty" AS ENUM ('COMPANY', 'CLIENT', 'SUPPLIER');

ALTER TABLE "Task"
  ADD COLUMN "executionParty" "TaskExecutionParty" NOT NULL DEFAULT 'COMPANY',
  ADD COLUMN "externalPartyName" TEXT,
  ADD CONSTRAINT "Task_execution_party_assignee_check" CHECK ("executionParty" = 'COMPANY' OR "assigneeId" IS NOT NULL),
  ADD CONSTRAINT "Task_external_party_name_check" CHECK (
    "externalPartyName" IS NULL OR ("executionParty" <> 'COMPANY' AND length(btrim("externalPartyName")) BETWEEN 1 AND 160)
  );

ALTER TABLE "TaskPlanRevision"
  ADD COLUMN "executionParty" "TaskExecutionParty",
  ADD COLUMN "externalPartyName" TEXT,
  ADD CONSTRAINT "TaskPlanRevision_external_party_name_check" CHECK (
    "externalPartyName" IS NULL OR ("executionParty" IS NOT NULL AND "executionParty" <> 'COMPANY'
      AND length(btrim("externalPartyName")) BETWEEN 1 AND 160)
  );

COMMIT;
