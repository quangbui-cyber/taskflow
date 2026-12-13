import assert from "node:assert/strict";
import test from "node:test";
import { isExternalExecutionParty, normalizeTaskExecutionParty, taskExecutionPartyAt } from "../lib/workload/taskExecutionParty";

test("execution party normalizes optional names and uses the historical company's default for old revisions", () => {
  assert.deepEqual(normalizeTaskExecutionParty("CLIENT", "  Người duyệt  "), { executionParty: "CLIENT", externalPartyName: "Người duyệt" });
  assert.deepEqual(normalizeTaskExecutionParty("SUPPLIER", " "), { executionParty: "SUPPLIER", externalPartyName: null });
  assert.deepEqual(normalizeTaskExecutionParty("COMPANY"), { executionParty: "COMPANY", externalPartyName: null });
  for (const bad of [normalizeTaskExecutionParty("VENDOR"), normalizeTaskExecutionParty("COMPANY", "Khách"),
    normalizeTaskExecutionParty("CLIENT", "a".repeat(161)), normalizeTaskExecutionParty("CLIENT", { id: "fake" })]) assert.equal(bad, null);
  assert.deepEqual(taskExecutionPartyAt({ executionParty: null, externalPartyName: null }), {
    executionParty: "COMPANY", externalPartyName: null,
  });
  assert.deepEqual(taskExecutionPartyAt({ executionParty: "SUPPLIER", externalPartyName: "Bên ngoài" }), {
    executionParty: "SUPPLIER", externalPartyName: "Bên ngoài",
  });
  assert.equal(isExternalExecutionParty("CLIENT"), true);
  assert.equal(isExternalExecutionParty("COMPANY"), false);
});
