import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveIcEntryAction } from "../lib/costflow/icEntryAction";
import { icSubmissionReadiness } from "../lib/costflow/icSubmissionReadiness";
import { blankPairedRow } from "../lib/costflow/pairedDraft";
import { emptyFinance, type IcRevision } from "../lib/costflow/types";
import { icStatusProjection } from "../lib/costflow/icEffectiveness";

const revision = (id: string, effective = false): IcRevision => ({ id, requestId: "request-" + id, number: 1, effective, lines: [], poIds: [], createdBy: "owner" });
function model(state: string, { own = true, effective = false, closed = false, role = "ACCOUNT" } = {}) {
  const data = emptyFinance(); data.closed = closed; data.revisions = [revision("current", effective)];
  return { projectId: "project", data, actorId: own ? "owner" : "admin", actorRole: role, fullAccess: true,
    requests: [{ id: "request-current", state, creatorId: "owner" }], people: [{ id: "owner", name: "Lan" }] };
}
test("IC primary is one authorized state action without an Admin draft override", () => {
  assert.equal(deriveIcEntryAction(model("DRAFT")).primary?.label, "Tiếp tục nháp");
  const foreign = deriveIcEntryAction(model("DRAFT", { own: false, role: "ADMIN" }));
  assert.equal(foreign.primary?.label, "Xem hồ sơ IC"); assert.match(foreign.notice, /Lan/);
  assert.equal(deriveIcEntryAction(model("SUBMITTED", { effective: true })).primary?.label, "Xem hồ sơ đang duyệt");
  assert.equal(deriveIcEntryAction(model("APPROVED", { effective: true })).primary?.label, "Lập điều chỉnh");
  assert.equal(deriveIcEntryAction(model("RETURNED")).primary?.label, "Lập điều chỉnh");
  assert.equal(deriveIcEntryAction(model("RETURNED", { own: false })).primary?.label, "Xem hồ sơ IC");
  assert.equal(deriveIcEntryAction(model("APPROVED", { effective: true, closed: true })).primary?.label, "Xem hồ sơ IC");
  assert.equal(deriveIcEntryAction(model("APPROVED", { effective: true, role: "USER" })).primary?.label, "Xem hồ sơ IC");
});
test("IC projection fails closed on inconsistent state while retaining effective budget", () => {
  const input = model("DRAFT", { effective: true });
  assert.equal(deriveIcEntryAction(input).primary, null);
  const projection = icStatusProjection(input.data.revisions[0], { ...input.requests[0], currentStep: 0, steps: [] }, input.data.revisions);
  assert.doesNotMatch(projection.approvalLabel, /Nháp/); assert.equal(projection.budgetLabel, "Đang có hiệu lực");
  input.data.revisions.push({ ...revision("second", true), number: 2 });
  assert.equal(deriveIcEntryAction(input).primary, null);
});
test("effective budget coexists with one adjustment draft and remains the budget source", () => {
  const input = model("DRAFT"); input.data.revisions.push({ ...revision("baseline", true), number: 2 });
  input.requests.push({ id: "request-baseline", state: "APPROVED", creatorId: "owner" });
  const action = deriveIcEntryAction(input);
  assert.equal(action.primary?.label, "Tiếp tục nháp"); assert.match(action.notice, /IC-R2/);
  input.data.revisions.push(revision("another-draft"));
  input.requests.push({ id: "request-another-draft", state: "DRAFT", creatorId: "owner" });
  assert.equal(deriveIcEntryAction(input).primary, null);
});
test("worksheet lists missing data and per-line files together; draft reason is not submission evidence", () => {
  const row = blankPairedRow("row"); row.name = "Âm thanh"; row.buy.evidenceReason = "Bổ sung sau";
  const missing = icSubmissionReadiness([row], undefined, []);
  assert.deepEqual(missing.incomplete, ["Âm thanh"]); assert.deepEqual(missing.missingFiles, ["Âm thanh"]);
  row.buy = { ...row.buy, quantity: "1", days: "1", unitPrice: "100", vatPercent: "8", evidenceIds: ["file"] };
  assert.equal(icSubmissionReadiness([row], undefined, []).invalidFiles, 1);
  const ready = icSubmissionReadiness([row], undefined, ["file"]);
  assert.equal(ready.incomplete.length, 0); assert.equal(ready.missingFiles.length, 0); assert.equal(ready.invalidFiles, 0);
});
test("save handoff stays in the project dossier and retains every save scope", () => {
  const source = readFileSync(new URL("../components/costflow/paired/WorksheetSaveBar.tsx", import.meta.url), "utf8");
  assert.match(source, /costflow\?tab=approvals#request-/); assert.doesNotMatch(source, /workflow#request-/);
  for (const scope of ["BOTH", "QUOTE", "IC"]) assert.ok(source.includes(`runSave("${scope}")`));
  assert.match(source, /quoteActionsOpen &&/); assert.match(source, /quoteActionsTrigger\.current\?\.focus/);
});
