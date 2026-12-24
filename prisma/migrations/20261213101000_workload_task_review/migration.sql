BEGIN;

ALTER TABLE "Task"
  ADD COLUMN "reviewApproverName" TEXT,
  ADD COLUMN "reviewCycleId" TEXT,
  ADD COLUMN "reviewStartedAt" TIMESTAMP(3),
  ADD CONSTRAINT "Task_review_cycle_check" CHECK (
    ("reviewCycleId" IS NULL) = ("reviewStartedAt" IS NULL)
    AND (status NOT IN ('WAITING_APPROVAL', 'CHANGES_REQUESTED')
      OR ("reviewCycleId" IS NOT NULL AND "completedAt" IS NULL))
  ),
  ADD CONSTRAINT "Task_review_approver_name_check" CHECK (
    "reviewApproverName" IS NULL OR length(btrim("reviewApproverName")) BETWEEN 1 AND 160
  );

CREATE TABLE "TaskReviewTransition" (
  id TEXT PRIMARY KEY,
  "taskId" TEXT NOT NULL,
  "liveTaskId" TEXT REFERENCES "Task"(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  "actorId" TEXT,
  "reviewCycleId" TEXT NOT NULL,
  "reviewStartedAt" TIMESTAMP(3) NOT NULL,
  "reviewApproverName" TEXT,
  "fromStatus" TEXT NOT NULL,
  "toStatus" TEXT NOT NULL,
  reason TEXT,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "taskUpdatedAt" TIMESTAMP(3) NOT NULL,
  "idempotencyKey" TEXT NOT NULL UNIQUE,
  CONSTRAINT "TaskReviewTransition_live_task_identity_check" CHECK ("liveTaskId" IS NULL OR "liveTaskId" = "taskId"),
  CONSTRAINT "TaskReviewTransition_actor_check" CHECK ("actorId" IS NOT NULL OR "toStatus" = 'CANCELLED'),
  CONSTRAINT "TaskReviewTransition_distinct_status_check" CHECK ("fromStatus" <> "toStatus"),
  CONSTRAINT "TaskReviewTransition_review_cycle_check" CHECK ("recordedAt" >= "reviewStartedAt")
);

CREATE INDEX "Task_status_reviewStartedAt_idx" ON "Task"(status, "reviewStartedAt");
CREATE INDEX "TaskReviewTransition_taskId_recordedAt_idx" ON "TaskReviewTransition"("taskId", "recordedAt");
CREATE INDEX "TaskReviewTransition_liveTaskId_idx" ON "TaskReviewTransition"("liveTaskId");

CREATE FUNCTION workload_record_review_system_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  receipt_key TEXT;
BEGIN
  IF OLD.status IN ('WAITING_APPROVAL', 'CHANGES_REQUESTED') AND NEW.status = 'CANCELLED' THEN
    receipt_key := 'system:' || OLD.id || ':' || OLD."reviewCycleId";
    INSERT INTO "TaskReviewTransition" (
      id, "taskId", "liveTaskId", "reviewCycleId", "reviewStartedAt", "reviewApproverName",
      "fromStatus", "toStatus", reason, "recordedAt", "taskUpdatedAt", "idempotencyKey"
    ) VALUES (
      md5(receipt_key), OLD.id, OLD.id, OLD."reviewCycleId", OLD."reviewStartedAt", OLD."reviewApproverName",
      OLD.status, NEW.status, NEW."closedReason", GREATEST(timezone('UTC', clock_timestamp()), OLD."reviewStartedAt"),
      NEW."updatedAt", receipt_key
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Task_review_system_cancellation"
AFTER UPDATE OF status ON "Task"
FOR EACH ROW EXECUTE FUNCTION workload_record_review_system_cancellation();

COMMIT;
