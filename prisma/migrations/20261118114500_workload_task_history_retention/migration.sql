BEGIN;

-- A source Task can be removed without erasing its Workload records.
-- taskId is the durable identity and liveTaskId is the nullable source relation.
CREATE FUNCTION workload_keep_task_history_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."liveTaskId" := NEW."taskId";
  ELSIF NEW."taskId" IS DISTINCT FROM OLD."taskId" THEN
    RAISE EXCEPTION 'Workload task history identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE "TaskParticipation" ADD COLUMN "liveTaskId" TEXT;
UPDATE "TaskParticipation" SET "liveTaskId" = "taskId";
ALTER TABLE "TaskParticipation" DROP CONSTRAINT "TaskParticipation_taskId_fkey";
ALTER TABLE "TaskParticipation"
  ADD CONSTRAINT "TaskParticipation_liveTaskId_fkey" FOREIGN KEY ("liveTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE RESTRICT,
  ADD CONSTRAINT "TaskParticipation_live_task_identity_check" CHECK ("liveTaskId" IS NULL OR "liveTaskId" = "taskId");
CREATE INDEX "TaskParticipation_liveTaskId_idx" ON "TaskParticipation" ("liveTaskId");
CREATE TRIGGER "TaskParticipation_keep_task_identity"
BEFORE INSERT OR UPDATE OF "taskId" ON "TaskParticipation"
FOR EACH ROW EXECUTE FUNCTION workload_keep_task_history_identity();

ALTER TABLE "HandoverIntent" ADD COLUMN "liveTaskId" TEXT;
UPDATE "HandoverIntent" SET "liveTaskId" = "taskId";
ALTER TABLE "HandoverIntent" DROP CONSTRAINT "HandoverIntent_taskId_fkey";
ALTER TABLE "HandoverIntent"
  ADD CONSTRAINT "HandoverIntent_liveTaskId_fkey" FOREIGN KEY ("liveTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE RESTRICT,
  ADD CONSTRAINT "HandoverIntent_live_task_identity_check" CHECK ("liveTaskId" IS NULL OR "liveTaskId" = "taskId");
CREATE INDEX "HandoverIntent_liveTaskId_idx" ON "HandoverIntent" ("liveTaskId");
CREATE TRIGGER "HandoverIntent_keep_task_identity"
BEFORE INSERT OR UPDATE OF "taskId" ON "HandoverIntent"
FOR EACH ROW EXECUTE FUNCTION workload_keep_task_history_identity();

ALTER TABLE "TaskPlanProposal" ADD COLUMN "liveTaskId" TEXT;
UPDATE "TaskPlanProposal" SET "liveTaskId" = "taskId";
ALTER TABLE "TaskPlanProposal" DROP CONSTRAINT "TaskPlanProposal_taskId_fkey";
ALTER TABLE "TaskPlanProposal"
  ADD CONSTRAINT "TaskPlanProposal_liveTaskId_fkey" FOREIGN KEY ("liveTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE RESTRICT,
  ADD CONSTRAINT "TaskPlanProposal_live_task_identity_check" CHECK ("liveTaskId" IS NULL OR "liveTaskId" = "taskId");
CREATE INDEX "TaskPlanProposal_liveTaskId_idx" ON "TaskPlanProposal" ("liveTaskId");
CREATE TRIGGER "TaskPlanProposal_keep_task_identity"
BEFORE INSERT OR UPDATE OF "taskId" ON "TaskPlanProposal"
FOR EACH ROW EXECUTE FUNCTION workload_keep_task_history_identity();

ALTER TABLE "DraftChange" ADD COLUMN "liveTaskId" TEXT;
UPDATE "DraftChange" SET "liveTaskId" = "taskId";
ALTER TABLE "DraftChange" DROP CONSTRAINT "DraftChange_taskId_fkey";
ALTER TABLE "DraftChange"
  ADD CONSTRAINT "DraftChange_liveTaskId_fkey" FOREIGN KEY ("liveTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE RESTRICT,
  ADD CONSTRAINT "DraftChange_live_task_identity_check" CHECK ("liveTaskId" IS NULL OR "liveTaskId" = "taskId");
CREATE INDEX "DraftChange_liveTaskId_idx" ON "DraftChange" ("liveTaskId");
CREATE TRIGGER "DraftChange_keep_task_identity"
BEFORE INSERT OR UPDATE OF "taskId" ON "DraftChange"
FOR EACH ROW EXECUTE FUNCTION workload_keep_task_history_identity();

ALTER TABLE "TaskPlanRevision" ADD COLUMN "liveTaskId" TEXT;
UPDATE "TaskPlanRevision" SET "liveTaskId" = "taskId";
ALTER TABLE "TaskPlanRevision" DROP CONSTRAINT "TaskPlanRevision_taskId_fkey";
ALTER TABLE "TaskPlanRevision"
  ADD CONSTRAINT "TaskPlanRevision_liveTaskId_fkey" FOREIGN KEY ("liveTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE RESTRICT,
  ADD CONSTRAINT "TaskPlanRevision_live_task_identity_check" CHECK ("liveTaskId" IS NULL OR "liveTaskId" = "taskId");
CREATE INDEX "TaskPlanRevision_liveTaskId_idx" ON "TaskPlanRevision" ("liveTaskId");
CREATE TRIGGER "TaskPlanRevision_keep_task_identity"
BEFORE INSERT OR UPDATE OF "taskId" ON "TaskPlanRevision"
FOR EACH ROW EXECUTE FUNCTION workload_keep_task_history_identity();

COMMIT;
