-- Phase 15 redesigned intake is additive. It does not modify approval, cash,
-- signing, task completion, or financial-close state.

ALTER TABLE "AiRun"
  ADD COLUMN "predecessorRunId" TEXT,
  ADD COLUMN "predecessorScopeKey" TEXT,
  ADD COLUMN "rerunReason" TEXT;

CREATE TABLE "AiIntakePayload" (
  "runId" TEXT NOT NULL,
  "scopeKey" TEXT NOT NULL,
  "sourceKind" TEXT NOT NULL,
  "targetKind" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "progressCompleted" INTEGER NOT NULL DEFAULT 0,
  "progressTotal" INTEGER NOT NULL DEFAULT 3,
  "snapshot" JSONB,
  "candidate" JSONB,
  "unclassified" JSONB,
  "summary" JSONB,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "redactedAt" TIMESTAMP(3),
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "leaseOwner" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "nextAttemptAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiIntakePayload_pkey" PRIMARY KEY ("runId", "scopeKey")
);

CREATE INDEX "AiRun_predecessorRunId_predecessorScopeKey_idx"
  ON "AiRun"("predecessorRunId", "predecessorScopeKey");
CREATE INDEX "AiIntakePayload_stage_nextAttemptAt_leaseExpiresAt_idx"
  ON "AiIntakePayload"("stage", "nextAttemptAt", "leaseExpiresAt");
CREATE INDEX "AiIntakePayload_expiresAt_redactedAt_idx"
  ON "AiIntakePayload"("expiresAt", "redactedAt");

ALTER TABLE "AiRun"
  ADD CONSTRAINT "AiRun_predecessorRunId_predecessorScopeKey_fkey"
  FOREIGN KEY ("predecessorRunId", "predecessorScopeKey")
  REFERENCES "AiRun"("id", "scopeKey") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AiIntakePayload"
  ADD CONSTRAINT "AiIntakePayload_runId_scopeKey_fkey"
  FOREIGN KEY ("runId", "scopeKey")
  REFERENCES "AiRun"("id", "scopeKey") ON DELETE RESTRICT ON UPDATE CASCADE;
