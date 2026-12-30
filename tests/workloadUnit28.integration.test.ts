import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addProposalToDraft, authorizeSelectedDraftChangesTx, createDraft } from "../lib/workload/drafts";
import type { DependencyProposalPatch } from "../lib/workload/dependencies";
import { proposeDependencyChange } from "../lib/workload/scheduling";
import { mutateTaskWithReview } from "../lib/workload/taskReview";
import { withWorkloadSupportFixture } from "./helpers/workloadSupportFixture";
import { assertWorkloadDatabaseIdentity } from "./helpers/workloadTestDb";

test("cross-project edge proposals keep the successor source, immutable author and native progress", async () => {
  await withWorkloadSupportFixture(async (f) => {
    const [source, destination] = f.tasks;
    const rollback = new Error("Rollback dependency proposal fixture");
    await assert.rejects(f.db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      const project = await tx.project.create({ data: { ownerId: f.admin, name: "Successor fixture" } });
      const program = await tx.workloadProgram.create({ data: { canonicalKey: randomUUID() } });
      await tx.sourceBinding.create({ data: { kind: "PROJECT", sourceId: project.id, programId: program.id,
        phase: "DELIVERY", layer: "CONFIRMED", effectiveFrom: new Date("2026-01-01") } });
      await tx.projectMember.createMany({ data: [f.admin, f.helper].map((userId) => ({ userId, projectId: project.id })) });
      const successor = await tx.task.update({ where: { id: destination.id }, data: {
        projectId: project.id, assigneeId: f.admin, status: "TODO",
      } });
      await tx.workloadProgramCoordinator.create({ data: { programId: f.programId, userId: f.helper } });
      const calendar = await tx.workCalendarVersion.create({ data: { projectId: project.id, version: 1,
        effectiveFrom: new Date(f.effectiveOn), weekdays: [1, 2, 3, 4, 5], exceptions: [] } });
      const patch: DependencyProposalPatch = { operation: "UPSERT_DEPENDENCY", predecessorId: source.id,
        successorId: destination.id, calendarVersionId: calendar.id, type: "FS", lagWorkingDays: 0,
        edgeId: null, expectedEdgeVersion: null };
      const request = { patch, effectiveOn: f.effectiveOn, expectedPlanningVersion: successor.planningVersion, requestKey: randomUUID() };
      const cycle = await tx.taskDependency.create({ data: { predecessorId: destination.id, successorId: source.id,
        calendarVersionId: calendar.id, type: "FS", lagWorkingDays: 0 } });
      const deniedCycle = await proposeDependencyChange(tx, { id: f.admin }, request);
      assert.equal(deniedCycle.ok ? null : deniedCycle.code, "CYCLE");
      await tx.taskDependency.delete({ where: { id: cycle.id } });
      const proposal = await proposeDependencyChange(tx, { id: f.admin }, request);
      assert.ok(proposal.ok);
      assert.deepEqual(await proposeDependencyChange(tx, { id: f.admin }, request), proposal);
      const outsider = await createDraft(tx, { id: f.helper }, { requestKey: randomUUID() });
      assert.ok(outsider.ok);
      const attempt = await addProposalToDraft(tx, { id: f.helper }, { draftId: outsider.value.id,
        expectedDraftVersion: outsider.value.version, proposalId: proposal.value.id, requestKey: randomUUID() });
      assert.equal(attempt.ok ? null : attempt.code, "FORBIDDEN");
      const draft = await createDraft(tx, { id: f.admin }, { requestKey: randomUUID() });
      assert.ok(draft.ok);
      const attach = await addProposalToDraft(tx, { id: f.admin }, { draftId: draft.value.id,
        expectedDraftVersion: draft.value.version, proposalId: proposal.value.id, requestKey: randomUUID() });
      assert.ok(attach.ok);
      const row = await tx.draftChange.findUniqueOrThrow({ where: { id: attach.value.id } });
      assert.equal(row.kind, "DEPENDENCY");
      assert.equal(row.originAuthorId, f.admin);
      assert.equal(row.taskId, destination.id);
      const own = await authorizeSelectedDraftChangesTx(tx, { id: f.admin }, draft.value.id, [row.id], attach.value.draftVersion);
      assert.equal(own.ok ? null : own.code, "FORBIDDEN");
      const edit = await mutateTaskWithReview(tx, { id: f.admin }, { taskId: successor.id,
        expectedUpdatedAt: successor.updatedAt.toISOString(), status: "IN_PROGRESS", data: { result: "Native progress fixture" } });
      assert.ok(edit.ok);
      assert.equal(edit.current.planningVersion, successor.planningVersion);
      assert.equal(await tx.taskDependency.count({ where: { predecessorId: source.id, successorId: destination.id } }), 0);
      const saved = await tx.taskPlanProposal.findUniqueOrThrow({ where: { id: proposal.value.id } });
      assert.equal(saved.authorId, f.admin);
      assert.equal(saved.status, "PENDING");
      throw rollback;
    }, { timeout: 25_000 }), (error) => error === rollback);
  });
});
