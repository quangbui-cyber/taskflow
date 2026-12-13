BEGIN;

-- CreateEnum
CREATE TYPE "WorkloadSupportFollowUp" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "WorkloadSupportReviewKind" AS ENUM ('NOTE', 'UNCHANGED', 'CLOSE');

-- CreateEnum
CREATE TYPE "WorkloadAssignmentRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'CONFLICT');

-- CreateEnum
CREATE TYPE "WorkloadHandoverStatus" AS ENUM ('PLANNED', 'APPLIED', 'NEEDS_REVIEW', 'CANCELLED');

-- CreateTable
CREATE TABLE "SupportDecision" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "beforeRevisionIds" TEXT[],
    "afterRevisionIds" TEXT[],
    "effectiveOn" DATE NOT NULL,
    "followUp" "WorkloadSupportFollowUp" NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "SupportDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportReview" (
    "id" TEXT NOT NULL,
    "decisionId" TEXT NOT NULL,
    "kind" "WorkloadSupportReviewKind" NOT NULL,
    "actorId" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "evidenceRef" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,

    CONSTRAINT "SupportReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportSignal" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssignmentRequest" (
    "id" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "participationId" TEXT NOT NULL,
    "effectiveOn" DATE NOT NULL,
    "baseVersion" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "WorkloadAssignmentRequestStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "AssignmentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HandoverIntent" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "fromUserId" TEXT,
    "toUserId" TEXT NOT NULL,
    "expectedOwner" JSONB NOT NULL,
    "expectedAssigneeId" TEXT,
    "expectedUpdatedAt" TIMESTAMP(3) NOT NULL,
    "effectiveOn" DATE NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "originProposalId" TEXT,
    "originAuthorId" TEXT,
    "predecessorId" TEXT,
    "status" "WorkloadHandoverStatus" NOT NULL DEFAULT 'PLANNED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,

    CONSTRAINT "HandoverIntent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportDecision_programId_effectiveOn_idx" ON "SupportDecision"("programId", "effectiveOn");

-- CreateIndex
CREATE UNIQUE INDEX "SupportReview_idempotencyKey_key" ON "SupportReview"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SupportReview_decisionId_reviewedAt_idx" ON "SupportReview"("decisionId", "reviewedAt");

-- CreateIndex
CREATE INDEX "SupportReview_actorId_idx" ON "SupportReview"("actorId");

-- CreateIndex
CREATE INDEX "SupportSignal_programId_createdAt_idx" ON "SupportSignal"("programId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportSignal_authorId_idx" ON "SupportSignal"("authorId");

-- CreateIndex
CREATE INDEX "AssignmentRequest_participationId_status_idx" ON "AssignmentRequest"("participationId", "status");

-- CreateIndex
CREATE INDEX "AssignmentRequest_authorId_status_idx" ON "AssignmentRequest"("authorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "HandoverIntent_idempotencyKey_key" ON "HandoverIntent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "HandoverIntent_taskId_effectiveOn_idx" ON "HandoverIntent"("taskId", "effectiveOn");

-- CreateIndex
CREATE INDEX "HandoverIntent_status_effectiveOn_idx" ON "HandoverIntent"("status", "effectiveOn");

-- CreateIndex
CREATE INDEX "HandoverIntent_predecessorId_idx" ON "HandoverIntent"("predecessorId");

-- AddForeignKey
ALTER TABLE "SupportDecision" ADD CONSTRAINT "SupportDecision_programId_fkey" FOREIGN KEY ("programId") REFERENCES "WorkloadProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportReview" ADD CONSTRAINT "SupportReview_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "SupportDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportReview" ADD CONSTRAINT "SupportReview_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportSignal" ADD CONSTRAINT "SupportSignal_programId_fkey" FOREIGN KEY ("programId") REFERENCES "WorkloadProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportSignal" ADD CONSTRAINT "SupportSignal_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentRequest" ADD CONSTRAINT "AssignmentRequest_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentRequest" ADD CONSTRAINT "AssignmentRequest_participationId_fkey" FOREIGN KEY ("participationId") REFERENCES "WorkloadParticipation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverIntent" ADD CONSTRAINT "HandoverIntent_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverIntent" ADD CONSTRAINT "HandoverIntent_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverIntent" ADD CONSTRAINT "HandoverIntent_toUserId_fkey" FOREIGN KEY ("toUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverIntent" ADD CONSTRAINT "HandoverIntent_approvedBy_fkey" FOREIGN KEY ("approvedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverIntent" ADD CONSTRAINT "HandoverIntent_originAuthorId_fkey" FOREIGN KEY ("originAuthorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverIntent" ADD CONSTRAINT "HandoverIntent_predecessorId_fkey" FOREIGN KEY ("predecessorId") REFERENCES "HandoverIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SupportReview" ADD CONSTRAINT "SupportReview_evidence_and_note_check" CHECK (
  btrim("evidenceRef") <> '' AND ("kind" <> 'NOTE' OR NULLIF(btrim("note"), '') IS NOT NULL)
);
ALTER TABLE "SupportSignal" ADD CONSTRAINT "SupportSignal_reason_check" CHECK (btrim("reason") <> '');
ALTER TABLE "AssignmentRequest" ADD CONSTRAINT "AssignmentRequest_base_version_check" CHECK ("baseVersion" >= 1);
ALTER TABLE "HandoverIntent" ADD CONSTRAINT "HandoverIntent_actor_and_predecessor_check" CHECK (
  ("originAuthorId" IS NULL OR "approvedBy" <> "originAuthorId") AND
  ("fromUserId" IS NULL OR "fromUserId" <> "toUserId") AND
  ("predecessorId" IS NULL OR "predecessorId" <> "id") AND
  ("originProposalId" IS NULL OR "originAuthorId" IS NOT NULL)
);

CREATE FUNCTION workload_support_review_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Workload support reviews are append-only' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "SupportReview_append_only"
BEFORE UPDATE OR DELETE ON "SupportReview"
FOR EACH ROW EXECUTE FUNCTION workload_support_review_append_only();

CREATE FUNCTION workload_assignment_request_author_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."authorId" IS DISTINCT FROM NEW."authorId" THEN
    RAISE EXCEPTION 'Workload assignment request author is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "AssignmentRequest_author_immutable"
BEFORE UPDATE OF "authorId" ON "AssignmentRequest"
FOR EACH ROW EXECUTE FUNCTION workload_assignment_request_author_immutable();

CREATE FUNCTION workload_handover_origin_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."originProposalId" IS DISTINCT FROM NEW."originProposalId"
    OR OLD."originAuthorId" IS DISTINCT FROM NEW."originAuthorId" THEN
    RAISE EXCEPTION 'Workload handover origin is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "HandoverIntent_origin_immutable"
BEFORE UPDATE OF "originProposalId", "originAuthorId" ON "HandoverIntent"
FOR EACH ROW EXECUTE FUNCTION workload_handover_origin_immutable();

COMMIT;
