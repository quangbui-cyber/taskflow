import assert from "node:assert/strict";
import test from "node:test";

process.env.SESSION_SECRET ??= "test-only-session-secret-0123456789";

const file = { name: "hop-dong.pdf", mimeType: "application/pdf", size: 10, folderId: "folder", userId: "user" };

test("a dossier upload ticket verifies without a work owner", async () => {
  const { signUploadTicket, verifyUploadTicket } = await import("../lib/driveUpload");
  const token = await signUploadTicket({ ...file, target: { type: "dossier", dossierId: "d1", step: "CONTRACT" as never }, projectId: "" });
  const ticket = await verifyUploadTicket(token);
  assert.equal(ticket.target.type, "dossier");
  assert.equal(ticket.ownerKind, undefined);
});

test("a non-dossier ticket without an owner is still refused", async () => {
  const { signUploadTicket, verifyUploadTicket } = await import("../lib/driveUpload");
  const token = await signUploadTicket({ ...file, target: { type: "opportunity", id: "o1" }, projectId: null });
  await assert.rejects(verifyUploadTicket(token), /Invalid upload owner/);
});
