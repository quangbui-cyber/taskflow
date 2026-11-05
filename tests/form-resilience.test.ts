import assert from "node:assert/strict";
import test from "node:test";
import { formFingerprint, safeSubmittedValues, submissionOutcome, invokeFormAction } from "../lib/ui/formValues";

test("uncertain transport outcomes preserve the form without leaking the thrown payload or claiming rollback", async () => {
  const result = await invokeFormAction(async () => { throw new Error("private-provider-detail test-secret"); });
  assert.equal(submissionOutcome(result).preserveValues, true);
  assert.equal(submissionOutcome(result).clearDirty, false);
  assert.doesNotMatch(JSON.stringify(result), /private-provider|test-secret|chưa lưu|đã hoàn tác/);
  assert.match(result.error ?? "", /Kiểm tra hồ sơ đã lưu/);
  assert.deepEqual(await invokeFormAction(async () => ({ success: "Đã lưu" })), { success: "Đã lưu" });
});

test("rejected action preserves ordinary values and never includes transport or secrets", () => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ title: "Chi phí tại điểm", amount: "1250000", signaturePin: "test-secret", signatureData: "test-image", password: "test-password", command: "CREATE", version: "9", approvalToken: "test-token", "$ACTION_ID_test": "internal" })) form.set(name, value);
  form.append("recipient", "one"); form.append("recipient", "two");
  form.set("proof", new File(["test"], "proof.pdf", { type: "application/pdf" }));
  assert.deepEqual(safeSubmittedValues(form), { title: ["Chi phí tại điểm"], amount: ["1250000"], recipient: ["one", "two"] });
  assert.deepEqual(submissionOutcome({ error: "Chưa đủ chứng từ" }), { preserveValues: true, clearSecrets: true, clearDirty: false });
});

test("only a complete successful save clears dirty state", () => {
  assert.equal(submissionOutcome({ success: "Đã lưu" }).clearDirty, true);
  assert.equal(submissionOutcome({ success: "Đã lưu Báo giá", savedScopes: ["QUOTE"] }, ["QUOTE", "IC"]).clearDirty, false);
  assert.equal(submissionOutcome({ success: "Đã lưu", savedScopes: ["QUOTE", "IC"] }, ["QUOTE", "IC"]).clearDirty, true);
  assert.equal(submissionOutcome({ success: "Một phần", savedScopes: ["QUOTE"] }).preserveValues, true);
  assert.equal(submissionOutcome({ success: "Một phần", error: "IC chưa lưu" }).clearDirty, false);
});

test("dirty fingerprint tracks file selection and repeated inputs, excluding secret/transport changes", () => {
  const form = new FormData(); form.set("title", "draft"); form.set("version", "1"); form.set("signaturePin", "one");
  const initial = formFingerprint(form);
  form.set("version", "2"); form.set("signaturePin", "two");
  assert.equal(formFingerprint(form), initial);
  form.set("proof", new File(["test"], "proof.pdf", { lastModified: 1 }));
  assert.notEqual(formFingerprint(form), initial);
  assert.equal(JSON.stringify(safeSubmittedValues(form)).includes("test"), false);
  form.set("title", "changed"); assert.notEqual(formFingerprint(form), initial);
});
