import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { blankPairedRow } from "../lib/costflow/pairedDraft";
import { emptyFinance, type FinanceData, type IcRevision, type PairedDraft } from "../lib/costflow/types";

test("IC draft discard keeps audit history, releases its worksheet and rejects ineligible drafts", { skip: !process.env.COSTFLOW_TEST_DATABASE_URL }, async () => {
  const url = new URL(process.env.COSTFLOW_TEST_DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/costflow_test");
  process.env.DATABASE_URL = process.env.COSTFLOW_TEST_DATABASE_URL;
  const { prisma } = await import("../lib/prisma");
  const { executeFinance } = await import("../lib/costflow/service");
  const prefix = `ic-discard-${randomUUID()}`;
  const users: string[] = [];
  let projectId = "";

  try {
    const creator = await prisma.user.create({ data: { name: "IC Draft Creator", email: `${prefix}@example.test`, passwordHash: "unused", role: "ACCOUNT" } });
    const other = await prisma.user.create({ data: { name: "Other Account", email: `${prefix}-other@example.test`, passwordHash: "unused", role: "ACCOUNT" } });
    users.push(creator.id, other.id);
    const project = await prisma.project.create({
      data: { name: `IC draft discard ${prefix}`, ownerId: creator.id, members: { create: [{ userId: creator.id }, { userId: other.id }] } },
    });
    projectId = project.id;

    const request = await prisma.workflowRequest.create({
      data: { projectId, module: "COSTFLOW", kind: "IC", title: "IC disposable draft", creatorId: creator.id, cashAssigneeId: creator.id, state: "DRAFT", steps: [], payload: {} },
    });
    const revision: IcRevision = { id: `${prefix}-revision`, number: 1, requestId: request.id, effective: false, lines: [], poIds: [], createdBy: creator.id };
    const draft: PairedDraft = {
      id: `${prefix}-worksheet`, version: 1, createdBy: creator.id, title: "Reusable worksheet", clientId: "", customer: "", notes: "", rows: [blankPairedRow(`${prefix}-row`)],
      icRevisionId: revision.id, globalEvidenceIds: [], workspaceMode: "paired",
    };
    const finance: FinanceData = { ...emptyFinance(), revisions: [revision], quotationDrafts: [draft] };
    await prisma.costFlowWorkspace.create({ data: { projectId, data: finance as never } });

    const version = async () => (await prisma.costFlowWorkspace.findUniqueOrThrow({ where: { projectId } })).version;
    const act = async (actor: typeof creator, reason: string) => {
      const form = new FormData();
      form.set("command", "DISCARD_IC_DRAFT");
      form.set("requestId", request.id);
      form.set("reason", reason);
      return executeFinance(projectId, await version(), actor, form, null);
    };

    await assert.rejects(() => act(other, "Không còn dùng"), /Chỉ người lập/);
    await assert.rejects(() => act(creator, ""), /lý do hủy bản nháp IC/);
    assert.equal((await prisma.workflowRequest.findUniqueOrThrow({ where: { id: request.id } })).state, "DRAFT");

    await prisma.workflowApprovalEvent.create({
      data: { requestId: request.id, module: "COSTFLOW", mutationVersion: 0, stepIndex: 0, role: "MANAGER", actorId: creator.id, action: "SUBMIT", submittedVersion: 0 },
    });
    await assert.rejects(() => act(creator, "Đã gửi trước đó"), /đã từng gửi duyệt/);
    await prisma.workflowApprovalEvent.deleteMany({ where: { requestId: request.id } });

    finance.revisions[0].effective = true;
    await prisma.costFlowWorkspace.update({ where: { projectId }, data: { data: finance as never } });
    await assert.rejects(() => act(creator, "Không được hủy baseline"), /đang hiệu lực/);
    finance.revisions[0].effective = false;
    await prisma.costFlowWorkspace.update({ where: { projectId }, data: { data: finance as never } });

    const result = await act(creator, "Không tiếp tục dùng dự toán này");
    assert.match(result.success, /Đã hủy bản nháp IC-R1/);
    const savedRequest = await prisma.workflowRequest.findUniqueOrThrow({ where: { id: request.id } });
    assert.equal(savedRequest.state, "WITHDRAWN");
    assert.equal(savedRequest.version, 1);
    const decision = await prisma.workflowDecision.findUniqueOrThrow({ where: { requestId_version: { requestId: request.id, version: 1 } } });
    assert.equal(decision.actorId, creator.id);
    assert.equal(decision.action, "WITHDRAW");
    assert.equal(decision.reason, "Hủy nháp chưa gửi: Không tiếp tục dùng dự toán này");
    const savedFinance = (await prisma.costFlowWorkspace.findUniqueOrThrow({ where: { projectId } })).data as unknown as FinanceData;
    assert.equal(savedFinance.revisions[0].id, revision.id);
    assert.equal(savedFinance.revisions[0].effective, false);
    assert.equal(savedFinance.quotationDrafts?.[0].id, draft.id);
    assert.equal(savedFinance.quotationDrafts?.[0].icRevisionId, undefined);
  } finally {
    if (projectId) {
      await prisma.workflowNotificationDelivery.deleteMany({ where: { event: { request: { projectId } } } });
      await prisma.workflowApprovalEvent.deleteMany({ where: { request: { projectId } } });
      await prisma.workflowDecision.deleteMany({ where: { request: { projectId } } });
      await prisma.workflowRequest.deleteMany({ where: { projectId } });
      await prisma.costFlowHistory.deleteMany({ where: { projectId } });
      await prisma.costFlowWorkspace.deleteMany({ where: { projectId } });
      await prisma.projectMember.deleteMany({ where: { projectId } });
      await prisma.project.deleteMany({ where: { id: projectId } });
    }
    if (users.length) await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  }
});
