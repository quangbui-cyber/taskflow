import assert from "node:assert/strict";
import test from "node:test";
import { derivePersonalWork, pendingNormalizedCashRequestIds, personalWorkRequestScope, type PersonalWorkInput, type PersonalWorkRequest } from "../lib/costflow/personalWork";

const request = (id: string, overrides: Partial<PersonalWorkRequest> = {}): PersonalWorkRequest => ({
  id, projectId: "project", kind: "IC", title: `Hồ sơ ${id}`, state: "SUBMITTED", creatorId: "creator",
  cashAssigneeId: "cash", currentStep: 0, steps: [{ role: "MANAGER", assigneeId: "actor" }, { role: "CEO", assigneeId: "ceo" }], ...overrides,
});
const input = (overrides: Partial<PersonalWorkInput> = {}): PersonalWorkInput => ({
  projectId: "project", actor: { id: "actor", role: "ACCOUNT" }, ownerId: "owner", fullAccess: false, closed: false,
  users: [{ id: "creator", managerId: "actor" }, { id: "actor", managerId: "manager" }, { id: "manager", managerId: null }, { id: "accountant", managerId: null }, { id: "ceo", managerId: null }],
  config: { accountantId: "accountant", ceoId: "ceo" }, requests: [], ...overrides,
});

test("personal work filters before counting; only the actual current assignee gets a decision", () => {
  const result = derivePersonalWork(input({ requests: [request("mine"), request("foreign", { projectId: "another" }), request("global", { projectId: null, creatorId: "actor" }), request("not-mine", { creatorId: "other", cashAssigneeId: "other", steps: [] })] }));
  assert.deepEqual(result.items.map(item => item.id), ["DECISION:mine"]);
  assert.equal(result.actionableCount, 1);
  assert.equal(result.counts.NEW, 1);
  assert.match(result.items[0].action.href, /tab=approvals#request-mine$/);
  assert.equal(derivePersonalWork(input({ actor: { id: "outsider", role: "ACCOUNT" }, requests: [request("mine")] })).items.length, 0);
  assert.equal(derivePersonalWork(input({ actor: { id: "admin", role: "ADMIN" }, fullAccess: true, requests: [request("mine")] })).actionableCount, 0);
});

test("creator returned/draft, waiting and terminal states are distinct; members do not inherit other people's work", () => {
  const rows = [request("returned", { creatorId: "actor", state: "RETURNED" }), request("draft", { creatorId: "actor", state: "DRAFT", steps: [], editHref: "/projects/project/costflow/paired?draftId=owned" }), request("waiting", { creatorId: "actor", currentStep: 1 }), request("done", { creatorId: "actor", state: "APPROVED" })];
  const result = derivePersonalWork(input({ fullAccess: true, requests: rows }));
  assert.deepEqual(result.items.map(item => item.kind), ["RETURNED", "DRAFT", "WAITING"]);
  assert.equal(result.waitingCount, 1);
  assert.equal(result.actionableCount, 2);
  assert.equal(result.items[1].action.href, rows[1].editHref);
  assert.equal(derivePersonalWork(input({ fullAccess: true, actor: { id: "member", role: "USER" }, requests: rows })).items.length, 0);
  for (const state of ["APPROVED", "REJECTED", "WITHDRAWN", "CANCELLED"]) assert.equal(derivePersonalWork(input({ requests: [request("stale", { state })] })).items.length, 0);
});

test("setup blockers follow creator's manager, not project manager; only Admin/owner receive configuration work", () => {
  const rows = [request("draft", { state: "DRAFT", steps: [] })];
  const missing = { accountantId: "accountant", ceoId: "" };
  const admin = derivePersonalWork(input({ actor: { id: "admin", role: "ADMIN" }, fullAccess: true, requests: rows, config: missing }));
  assert.equal(admin.counts.BLOCKING, 1);
  assert.match(admin.items[0].reason, /CEO/);
  assert.equal(derivePersonalWork(input({ fullAccess: true, requests: rows, config: missing })).counts.BLOCKING, 0);
  assert.equal(derivePersonalWork(input({ actor: { id: "owner", role: "ACCOUNT" }, fullAccess: true, requests: rows, config: missing })).counts.BLOCKING, 1);
});

test("cash work needs approved request, current assignment, signing and remaining source; closed and stale tasks vanish", () => {
  const row = request("cash", { kind: "ADVANCE", state: "APPROVED", cashAssigneeId: "actor", signingEvidenceState: "DIGITAL_CONFIRMED" });
  const args = input({ requests: [row], pendingCashRequestIds: [row.id] });
  assert.equal(derivePersonalWork(args).items[0]?.kind, "CASH");
  for (const override of [{ closed: true }, { pendingCashRequestIds: [] }, { actor: { id: "actor", role: "USER" } }]) assert.equal(derivePersonalWork({ ...args, ...override }).actionableCount, 0);
  for (const state of ["RETURNED", "DRAFT"]) assert.ok(!derivePersonalWork({ ...args, requests: [{ ...row, state }] }).items.some(item => item.kind === "CASH"));
  assert.equal(derivePersonalWork({ ...args, requests: [{ ...row, signingEvidenceState: null }] }).items.length, 0);
});

test("AC and settlement/close work use their existing source capabilities, with minimal DTO and no duplicate generic decision", () => {
  const acRow = request("ac", { kind: "ACTUAL_COST_APPROVAL" });
  const ac = { state: "SUBMITTED", totalLines: 2, canDecide: true, canReview: false, ddConfigured: true, requestId: "ac" };
  const result = derivePersonalWork(input({ fullAccess: true, requests: [acRow], ac, closeDecisions: [{ id: "close", action: "CLOSE", canDecide: true }] }));
  assert.deepEqual(result.items.map(item => item.kind), ["AC_REVIEW", "CLOSE_DECISION"]);
  assert.ok(result.items.every(item => Object.keys(item).sort().join() === "action,group,id,kind,reason,title"));
  assert.equal(derivePersonalWork(input({ fullAccess: true, ac: { ...ac, state: "APPROVED" } })).items.length, 0);
  const settlement = derivePersonalWork(input({ requests: [request("settlement", { kind: "SETTLEMENT" })] }));
  assert.equal(settlement.items[0].kind, "SETTLEMENT_DECISION");
  assert.deepEqual(derivePersonalWork(input()).counts, { BLOCKING: 0, RETURNED: 0, NEW: 0, WAITING: 0 });
});

test("query scope always anchors project/module and preserves participant and explicit-reader access", () => {
  const scoped = personalWorkRequestScope("project", "actor", false, ["reader-record"]);
  assert.equal(scoped.projectId, "project");
  assert.equal(scoped.module, "COSTFLOW");
  assert.equal(scoped.OR?.length, 4);
  assert.deepEqual(personalWorkRequestScope("project", "admin", true, []), { projectId: "project", module: "COSTFLOW" });
});

test("multi-role users get only the current step; malformed positions, closed projects and reader access grant no extra decisions", () => {
  const row = request("multi", { creatorId: "actor", steps: [{ role: "MANAGER", assigneeId: "actor" }, { role: "CEO", assigneeId: "actor" }] });
  assert.equal(derivePersonalWork(input({ requests: [row] })).items.length, 1);
  assert.match(derivePersonalWork(input({ requests: [{ ...row, currentStep: 1 }] })).items[0].reason, /CEO/);
  assert.equal(derivePersonalWork(input({ requests: [{ ...row, steps: [null, { role: "CEO", assigneeId: "actor" }], creatorId: "other" }] })).actionableCount, 0);
  const closed = derivePersonalWork(input({ requests: [row], closed: true }));
  assert.equal(closed.actionableCount, 0);
  assert.equal(closed.waitingCount, 1);
  assert.equal(derivePersonalWork(input({ readerIds: ["reader"], requests: [request("reader", { steps: [], creatorId: "other" })] })).actionableCount, 0);
});

test("cash hints respect normalized source allocations, refund direction and project/recipient boundaries", () => {
  const payment = { id: "payment", projectId: "project", kind: "ADVANCE", state: "APPROVED", payload: {},
    paymentRecipients: [{ recipientKey: "person", totalAmount: "100" }], paymentLines: [{ id: "line", recipientKey: "person" }] };
  const allocation = { projectId: "project", requestId: "payment", recipientKey: "person", normalizedAllocations: [{ requestLineId: "line", amount: "100", direction: "OUT" }] };
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [payment], []), ["payment"]);
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [payment], [allocation]), []);
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [payment], [{ ...allocation, normalizedAllocations: [] }]), []);
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [payment], [{ ...allocation, projectId: "foreign" }]), ["payment"]);
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [{ ...payment, projectId: "foreign" }], []), []);
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [{ ...payment, state: "RETURNED" }], []), []);
  const refund = { ...payment, kind: "REIMBURSEMENT", payload: { refund: "100", additional: "0" } };
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [refund], []), ["payment"]);
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [refund], [{ ...allocation, normalizedAllocations: [{ requestLineId: "line", amount: "100", direction: "IN" }] }]), []);
  assert.deepEqual(pendingNormalizedCashRequestIds("project", [{ ...refund, payload: { refund: "0", additional: "0" } }], []), []);
});

test("liquidation and DD setup use existing prerequisites and never appear to partial readers", () => {
  const own = request("settlement", { kind: "SETTLEMENT", state: "APPROVED", creatorId: "actor" });
  const liquidation = { canManage: true, hasSigned: false };
  assert.equal(derivePersonalWork(input({ fullAccess: true, requests: [own], liquidation })).items[0]?.kind, "LIQUIDATION");
  assert.equal(derivePersonalWork(input({ requests: [own], liquidation })).items.length, 0);
  assert.equal(derivePersonalWork(input({ fullAccess: true, requests: [own], liquidation: { ...liquidation, hasSigned: true } })).items.length, 0);
  const ac = { state: "DRAFT", totalLines: 1, canDecide: false, canReview: false, ddConfigured: false };
  assert.equal(derivePersonalWork(input({ fullAccess: true, actor: { id: "admin", role: "ADMIN" }, ac })).counts.BLOCKING, 1);
  assert.equal(derivePersonalWork(input({ fullAccess: true, actor: { id: "admin", role: "ADMIN" }, ac })).items[0].action.href, "/workflow?tab=templates");
  assert.equal(derivePersonalWork(input({ fullAccess: true, ac })).counts.BLOCKING, 0);
});
