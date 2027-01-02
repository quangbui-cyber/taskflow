BEGIN;

-- CreateEnum
CREATE TYPE "WorkloadPlanProposalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'CONFLICT');

-- CreateEnum
CREATE TYPE "WorkloadDraftStatus" AS ENUM ('DRAFT', 'PARTIALLY_APPLIED', 'APPLIED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WorkloadDraftChangeKind" AS ENUM ('PLAN', 'DEPENDENCY');

-- CreateEnum
CREATE TYPE "WorkloadDraftChangeStatus" AS ENUM ('PENDING', 'APPLIED', 'CANCELLED', 'CONFLICT');

-- CreateEnum
CREATE TYPE "WorkloadPlanRevisionStatus" AS ENUM ('APPROVED_FUTURE', 'APPLIED', 'NEEDS_REVIEW', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WorkloadRevisionProvenance" AS ENUM ('BOOTSTRAP', 'PROPOSAL', 'NEW_TASK');

-- CreateEnum
CREATE TYPE "WorkloadRevisionBootstrapStatus" AS ENUM ('RUNNING', 'COMPLETE', 'FAILED');

-- CreateTable
CREATE TABLE "TaskPlanProposal" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "basePlanningVersion" INTEGER NOT NULL,
    "baseTaskUpdatedAt" TIMESTAMP(3) NOT NULL,
    "baseRelevantSnapshot" JSONB NOT NULL,
    "patch" JSONB NOT NULL,
    "effectiveOn" DATE NOT NULL,
    "status" "WorkloadPlanProposalStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT,

    CONSTRAINT "TaskPlanProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanningDraft" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "status" "WorkloadDraftStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT,

    CONSTRAINT "PlanningDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DraftChange" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "kind" "WorkloadDraftChangeKind" NOT NULL,
    "originProposalId" TEXT,
    "originAuthorId" TEXT NOT NULL,
    "basePlanningVersion" INTEGER NOT NULL,
    "baseTaskUpdatedAt" TIMESTAMP(3) NOT NULL,
    "baseRelevantSnapshot" JSONB NOT NULL,
    "patch" JSONB NOT NULL,
    "effectiveOn" DATE NOT NULL,
    "status" "WorkloadDraftChangeStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT,

    CONSTRAINT "DraftChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DraftApproval" (
    "id" TEXT NOT NULL,
    "changeId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "grantSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT,

    CONSTRAINT "DraftApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskPlanRevision" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "proposedFrom" DATE NOT NULL,
    "activatedOn" DATE,
    "validFrom" DATE,
    "validTo" DATE,
    "plannedStartOn" DATE,
    "plannedEndOn" DATE,
    "participantsSnapshot" JSONB NOT NULL,
    "workTypeCode" TEXT,
    "sourceProposalId" TEXT,
    "originAuthorId" TEXT,
    "approvedBy" TEXT,
    "basePlanningVersion" INTEGER NOT NULL,
    "baseRelevantSnapshot" JSONB NOT NULL,
    "status" "WorkloadPlanRevisionStatus" NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activationKey" TEXT,
    "provenance" "WorkloadRevisionProvenance" NOT NULL,
    "bootstrapRunId" TEXT,
    "evidenceHash" TEXT,
    "evidenceFrom" DATE,
    "evidenceTo" DATE,

    CONSTRAINT "TaskPlanRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RevisionBootstrapRun" (
    "id" TEXT NOT NULL,
    "cutoverAt" TIMESTAMP(3) NOT NULL,
    "sourceCommit" TEXT NOT NULL,
    "auditCursor" TEXT,
    "status" "WorkloadRevisionBootstrapStatus" NOT NULL DEFAULT 'RUNNING',
    "counts" JSONB,
    "checksum" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "RevisionBootstrapRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TaskPlanProposal_idempotencyKey_key" ON "TaskPlanProposal"("idempotencyKey");

-- CreateIndex
CREATE INDEX "TaskPlanProposal_taskId_status_idx" ON "TaskPlanProposal"("taskId", "status");

-- CreateIndex
CREATE INDEX "TaskPlanProposal_authorId_status_idx" ON "TaskPlanProposal"("authorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PlanningDraft_idempotencyKey_key" ON "PlanningDraft"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PlanningDraft_ownerId_status_idx" ON "PlanningDraft"("ownerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DraftChange_idempotencyKey_key" ON "DraftChange"("idempotencyKey");

-- CreateIndex
CREATE INDEX "DraftChange_draftId_status_idx" ON "DraftChange"("draftId", "status");

-- CreateIndex
CREATE INDEX "DraftChange_taskId_status_idx" ON "DraftChange"("taskId", "status");

-- CreateIndex
CREATE INDEX "DraftChange_originProposalId_idx" ON "DraftChange"("originProposalId");

-- CreateIndex
CREATE INDEX "DraftChange_originAuthorId_idx" ON "DraftChange"("originAuthorId");

-- CreateIndex
CREATE UNIQUE INDEX "DraftApproval_idempotencyKey_key" ON "DraftApproval"("idempotencyKey");

-- CreateIndex
CREATE INDEX "DraftApproval_changeId_createdAt_idx" ON "DraftApproval"("changeId", "createdAt");

-- CreateIndex
CREATE INDEX "DraftApproval_actorId_idx" ON "DraftApproval"("actorId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskPlanRevision_activationKey_key" ON "TaskPlanRevision"("activationKey");

-- CreateIndex
CREATE INDEX "TaskPlanRevision_taskId_status_validFrom_idx" ON "TaskPlanRevision"("taskId", "status", "validFrom");

-- CreateIndex
CREATE INDEX "TaskPlanRevision_status_proposedFrom_idx" ON "TaskPlanRevision"("status", "proposedFrom");

-- CreateIndex
CREATE INDEX "TaskPlanRevision_sourceProposalId_idx" ON "TaskPlanRevision"("sourceProposalId");

-- CreateIndex
CREATE INDEX "TaskPlanRevision_originAuthorId_idx" ON "TaskPlanRevision"("originAuthorId");

-- CreateIndex
CREATE INDEX "TaskPlanRevision_approvedBy_idx" ON "TaskPlanRevision"("approvedBy");

-- CreateIndex
CREATE INDEX "TaskPlanRevision_bootstrapRunId_idx" ON "TaskPlanRevision"("bootstrapRunId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskPlanRevision_taskId_bootstrapRunId_evidenceHash_key" ON "TaskPlanRevision"("taskId", "bootstrapRunId", "evidenceHash");

-- CreateIndex
CREATE INDEX "RevisionBootstrapRun_status_cutoverAt_idx" ON "RevisionBootstrapRun"("status", "cutoverAt");

-- CreateIndex
CREATE UNIQUE INDEX "RevisionBootstrapRun_cutoverAt_sourceCommit_key" ON "RevisionBootstrapRun"("cutoverAt", "sourceCommit");

-- CreateIndex
CREATE INDEX "HandoverIntent_originProposalId_idx" ON "HandoverIntent"("originProposalId");

-- AddForeignKey
ALTER TABLE "HandoverIntent" ADD CONSTRAINT "HandoverIntent_originProposalId_fkey" FOREIGN KEY ("originProposalId") REFERENCES "TaskPlanProposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskPlanProposal" ADD CONSTRAINT "TaskPlanProposal_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskPlanProposal" ADD CONSTRAINT "TaskPlanProposal_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningDraft" ADD CONSTRAINT "PlanningDraft_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftChange" ADD CONSTRAINT "DraftChange_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "PlanningDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftChange" ADD CONSTRAINT "DraftChange_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftChange" ADD CONSTRAINT "DraftChange_originProposalId_fkey" FOREIGN KEY ("originProposalId") REFERENCES "TaskPlanProposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftChange" ADD CONSTRAINT "DraftChange_originAuthorId_fkey" FOREIGN KEY ("originAuthorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftApproval" ADD CONSTRAINT "DraftApproval_changeId_fkey" FOREIGN KEY ("changeId") REFERENCES "DraftChange"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DraftApproval" ADD CONSTRAINT "DraftApproval_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskPlanRevision" ADD CONSTRAINT "TaskPlanRevision_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskPlanRevision" ADD CONSTRAINT "TaskPlanRevision_sourceProposalId_fkey" FOREIGN KEY ("sourceProposalId") REFERENCES "TaskPlanProposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskPlanRevision" ADD CONSTRAINT "TaskPlanRevision_originAuthorId_fkey" FOREIGN KEY ("originAuthorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskPlanRevision" ADD CONSTRAINT "TaskPlanRevision_approvedBy_fkey" FOREIGN KEY ("approvedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskPlanRevision" ADD CONSTRAINT "TaskPlanRevision_bootstrapRunId_fkey" FOREIGN KEY ("bootstrapRunId") REFERENCES "RevisionBootstrapRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TaskPlanRevision"
  ADD CONSTRAINT "TaskPlanRevision_planned_dates_check" CHECK (
    ("plannedStartOn" IS NULL AND "plannedEndOn" IS NULL) OR
    ("plannedStartOn" IS NOT NULL AND "plannedEndOn" IS NOT NULL AND "plannedStartOn" <= "plannedEndOn")
  ),
  ADD CONSTRAINT "TaskPlanRevision_official_validity_check" CHECK (
    ("status" = 'APPLIED' AND "validFrom" IS NOT NULL AND ("validTo" IS NULL OR "validFrom" <= "validTo")) OR
    ("status" <> 'APPLIED' AND "validFrom" IS NULL AND "validTo" IS NULL AND "activatedOn" IS NULL)
  ),
  ADD CONSTRAINT "TaskPlanRevision_evidence_check" CHECK (
    ("evidenceFrom" IS NOT NULL OR "evidenceTo" IS NULL) AND
    ("evidenceTo" IS NULL OR "evidenceFrom" <= "evidenceTo") AND
    (("bootstrapRunId" IS NULL AND "evidenceHash" IS NULL) OR ("bootstrapRunId" IS NOT NULL AND "evidenceHash" IS NOT NULL))
  ),
  ADD CONSTRAINT "TaskPlanRevision_approver_check" CHECK (
    ("sourceProposalId" IS NULL OR "originAuthorId" IS NOT NULL) AND
    ("status" <> 'APPROVED_FUTURE' OR "approvedBy" IS NOT NULL) AND
    ("approvedBy" IS NULL OR "originAuthorId" IS NULL OR "approvedBy" <> "originAuthorId")
  ),
  ADD CONSTRAINT "TaskPlanRevision_applied_no_overlap" EXCLUDE USING gist (
    "taskId" WITH =, daterange("validFrom", "validTo", '[]') WITH &&
  ) WHERE ("status" = 'APPLIED');

ALTER TABLE "RevisionBootstrapRun" ADD CONSTRAINT "RevisionBootstrapRun_complete_evidence_check" CHECK (
  "status" <> 'COMPLETE' OR ("counts" IS NOT NULL AND NULLIF(btrim("checksum"), '') IS NOT NULL)
);

CREATE FUNCTION workload_plan_proposal_author_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."authorId" IS DISTINCT FROM NEW."authorId" THEN
    RAISE EXCEPTION 'Workload plan proposal author is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "TaskPlanProposal_author_immutable"
BEFORE UPDATE OF "authorId" ON "TaskPlanProposal"
FOR EACH ROW EXECUTE FUNCTION workload_plan_proposal_author_immutable();

CREATE FUNCTION workload_draft_origin_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."originProposalId" IS DISTINCT FROM NEW."originProposalId"
    OR OLD."originAuthorId" IS DISTINCT FROM NEW."originAuthorId" THEN
    RAISE EXCEPTION 'Workload draft origin is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "DraftChange_origin_immutable"
BEFORE UPDATE OF "originProposalId", "originAuthorId" ON "DraftChange"
FOR EACH ROW EXECUTE FUNCTION workload_draft_origin_immutable();

CREATE FUNCTION workload_revision_origin_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."sourceProposalId" IS DISTINCT FROM NEW."sourceProposalId"
    OR OLD."originAuthorId" IS DISTINCT FROM NEW."originAuthorId" THEN
    RAISE EXCEPTION 'Workload revision origin is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "TaskPlanRevision_origin_immutable"
BEFORE UPDATE OF "sourceProposalId", "originAuthorId" ON "TaskPlanRevision"
FOR EACH ROW EXECUTE FUNCTION workload_revision_origin_immutable();

COMMIT;
