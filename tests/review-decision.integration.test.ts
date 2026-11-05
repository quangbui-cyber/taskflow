import assert from "node:assert/strict";
import test from "node:test";
import { assertApprovalToken } from "../lib/workflow/approvalEvents";

// No fixtures, seed, schema changes or mutations. Durable write-race tests remain
// a separately authorized integration task; these probes do not simulate one.
test("review projection: pinned read-only integration", { skip: process.env.COSTFLOW_REVIEW_READONLY !== "1" }, async t => {
  assert.equal(process.env.DATABASE_URL, "postgresql://postgres@127.0.0.1:55439/taskflow");
  const { prisma } = await import("../lib/prisma");
  const { loadFinance } = await import("../lib/costflow/service");
  const projectId = "cmvzac06h000hv3kss9yftwg1";
  try {
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: "admin@mycreative.vn" }, select: { id: true, role: true } });
    const [first, second] = await Promise.all([loadFinance(projectId, admin), loadFinance(projectId, admin)]);
    assert.ok(first && second);
    await t.test("two simultaneous reads have the same revision and decision previews", () => {
      assert.equal(first.version, second.version);
      assert.deepEqual(first.requests.map(r => [r.id, r.version, r.decisionPreviews]), second.requests.map(r => [r.id, r.version, r.decisionPreviews]));
      for (const request of first.requests) for (const preview of Object.values(request.decisionPreviews)) {
        assert.equal(preview.version, request.version);
        assert.ok(preview.lines.length > 0);
      }
    });
    await t.test("an old or foreign step token is rejected before any decision write", () => {
      const r = first.requests.find(r => r.currentAttemptId && r.approvalEvents.some(e => e.action === "SUBMIT" && e.attemptId === r.currentAttemptId));
      assert.ok(r, "audit dataset must contain a submitted attempt");
      const version = r.approvalEvents.find(e => e.action === "SUBMIT" && e.attemptId === r.currentAttemptId)!.submittedVersion;
      const form = new FormData();
      form.set("module", r.module); form.set("attemptId", r.currentAttemptId!); form.set("stepIndex", String(r.currentStep)); form.set("submittedVersion", String(version));
      assert.doesNotThrow(() => assertApprovalToken(r, form, version));
      form.set("submittedVersion", String(Number(version) - 1));
      assert.throws(() => assertApprovalToken(r, form, version), /thay đổi/);
      form.set("submittedVersion", String(version)); form.set("attemptId", "foreign-attempt");
      assert.throws(() => assertApprovalToken(r, form, version), /thay đổi/);
    });
    await t.test("forged Admin role cannot expose a foreign dossier", async () => {
      const outsider = await prisma.user.findUniqueOrThrow({ where: { email: "binh@mycreative.vn" }, select: { id: true, role: true } });
      assert.equal(await loadFinance(projectId, { ...outsider, role: "ADMIN" }), null);
    });
  } finally { await prisma.$disconnect(); }
});
