import assert from "node:assert/strict";
import test from "node:test";

// Deliberate read-only probe of existing authorized local audit data. No fixture writes.
test("personal work: pinned local read-only integration", { skip: process.env.COSTFLOW_PERSONAL_WORK_READONLY !== "1" }, async t => {
  assert.equal(process.env.DATABASE_URL, "postgresql://postgres@127.0.0.1:55439/taskflow");
  const { prisma } = await import("../lib/prisma");
  const { loadFinance } = await import("../lib/costflow/service");
  const { personalWorkRequestScope } = await import("../lib/costflow/personalWork");
  const project1 = "cmvza36lg0001v3ks0tf6o8qm";
  const project2 = "cmvzac06h000hv3kss9yftwg1";
  const project3 = "cmw08mf5q0003v3ccyxgkdzap";
  try {
    const actors = await prisma.user.findMany({ where: { email: { in: ["admin@mycreative.vn", "lan@mycreative.vn", "ha@mycreative.vn", "binh@mycreative.vn"] }, isActive: true }, select: { id: true, email: true, role: true } });
    assert.equal(actors.length, 4);
    const actor = (email: string) => actors.find(user => user.email === email)!;
    await t.test("PostgreSQL JSON participant scope matches former read policy and excludes foreign-project reader IDs", async () => {
      const records = await prisma.workflowRequest.findMany({ where: { projectId: project2, module: "COSTFLOW" }, select: { id: true, projectId: true, creatorId: true, cashAssigneeId: true, steps: true } });
      const foreign = await prisma.workflowRequest.findFirstOrThrow({ where: { projectId: project3, module: "COSTFLOW" }, select: { id: true } });
      for (const user of actors) {
        const readerIds = (await prisma.workflowRequestReader.findMany({ where: { userId: user.id, request: { projectId: project2, module: "COSTFLOW" } }, select: { requestId: true } })).map(row => row.requestId);
        const expected = records.filter(row => row.creatorId === user.id || row.cashAssigneeId === user.id || readerIds.includes(row.id)
          || (Array.isArray(row.steps) && row.steps.some(step => step && typeof step === "object" && !Array.isArray(step) && step.assigneeId === user.id))).map(row => row.id).sort();
        const actual = await prisma.workflowRequest.findMany({ where: personalWorkRequestScope(project2, user.id, false, [...readerIds, foreign.id]), select: { id: true, projectId: true } });
        assert.deepEqual(actual.map(row => row.id).sort(), expected);
        assert.ok(actual.every(row => row.projectId === project2));
      }
    });
    await t.test("unrelated actor and forged Admin parameter receive no project payload or counts", async () => {
      const outsider = actor("binh@mycreative.vn");
      assert.equal(await loadFinance(project2, outsider), null);
      assert.equal(await loadFinance(project2, { id: outsider.id, role: "ADMIN" }), null);
    });
    await t.test("Lan sees her durable H4 replacement draft with an exact edit link; Admin does not inherit it", async () => {
      const lan = await loadFinance(project1, actor("lan@mycreative.vn"));
      assert.ok(lan);
      const own = lan.personalWork.items.find(item => item.id === "DRAFT:cmw0gsn2g0009v3pgwsney7os");
      assert.ok(own);
      assert.match(own.action.href, /costflow\/(?:quotations\/[^/]+\/ic|paired\?)/);
      const admin = await loadFinance(project1, actor("admin@mycreative.vn"));
      assert.ok(admin);
      assert.ok(!admin.personalWork.items.some(item => item.id === own.id));
      assert.ok(lan.personalWork.items.every(item => item.action.href.startsWith(`/projects/${project1}/costflow`) || item.action.href.startsWith("/admin?")));
    });
    await t.test("terminal audit2 decisions stay absent and queue DTO contains no money/signature payload", async () => {
      for (const email of ["admin@mycreative.vn", "lan@mycreative.vn", "ha@mycreative.vn"]) {
        const finance = await loadFinance(project2, actor(email));
        assert.ok(finance);
        assert.ok(!finance.personalWork.items.some(item => ["DECISION", "SETTLEMENT_DECISION", "AC_REVIEW"].includes(item.kind)));
        assert.doesNotMatch(JSON.stringify(finance.personalWork), /accountNumber|signatureData|signingEvidenceState|"payload"|"paymentRecipients"/);
        assert.equal(finance.personalWork.items.length, Object.values(finance.personalWork.counts).reduce((sum, count) => sum + count, 0));
      }
    });
  } finally { await prisma.$disconnect(); }
});
