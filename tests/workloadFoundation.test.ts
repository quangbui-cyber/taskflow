import assert from "node:assert/strict";
import { test } from "node:test";
import { workloadEnabled } from "../lib/features";
import {
  workloadCan, type WorkloadAction, type WorkloadActor, type WorkloadResource,
} from "../lib/workload/policy";
import { toWorkloadSourceSummary } from "../lib/workload/sourceSummary";
import type { WorkloadSourceRef } from "../lib/workload/types";

const user: WorkloadActor = {
  id: "staff-a", role: "USER", isActive: true, deletedAt: null,
  managedTeamIds: [], coordinatedProgramIds: [],
};
const admin = { ...user, role: "ADMIN" };
const resource: WorkloadResource = {
  programId: "program-a", teamId: "team-a", assigneeUserId: user.id,
  requestAuthorUserId: user.id, requestStatus: "PENDING",
};
const actions: WorkloadAction[] = [
  "VIEW", "CONFIGURE", "MANAGE_ACCESS", "SET_STAFF_PROFILE", "LOCK_PERIOD",
  "ASSIGN", "REQUEST_CHANGE", "VIEW_REQUEST", "RESOLVE_REQUEST", "CANCEL_OWN_REQUEST",
];

test("workload is opt-in even in production; malformed values do not enable it", () => {
  for (const value of [undefined, "", "false", "0", "yes", "enabled", "2"]) {
    assert.equal(workloadEnabled({ NODE_ENV: "production", VERCEL_ENV: "production", WORKLOAD_ENABLED: value }), false);
  }
  for (const value of ["true", " TRUE ", "1"]) {
    assert.equal(workloadEnabled({ NODE_ENV: "test", WORKLOAD_ENABLED: value }), true);
  }
});

test("flag-off, missing, inactive and deleted actors cannot use any action, including Admin", () => {
  for (const action of actions) {
    assert.equal(workloadCan(false, admin, action, resource), false);
    for (const actor of [null, { ...admin, isActive: false },
      { ...admin, deletedAt: new Date() }, { ...admin, id: "" }]) {
      assert.equal(workloadCan(true, actor, action, resource), false);
    }
  }
});

test("all active roles can view company summary without membership or mutation rights", () => {
  for (const role of ["USER", "ACCOUNT", "ACCOUNTANT", "AD", "AM"]) {
    const actor = { ...user, role };
    assert.equal(workloadCan(true, actor, "VIEW"), true);
    assert.equal(workloadCan(true, actor, "ASSIGN", resource), false);
    assert.equal(workloadCan(true, actor, "MANAGE_ACCESS"), false);
  }
});

test("only Admin configures policy, staff capacity, access and locked periods", () => {
  const manager = { ...user, managedTeamIds: ["team-a"] };
  for (const action of ["CONFIGURE", "MANAGE_ACCESS", "SET_STAFF_PROFILE", "LOCK_PERIOD"] as const) {
    assert.equal(workloadCan(true, admin, action), true);
    assert.equal(workloadCan(true, manager, action, resource), false);
  }
});

test("manager grant matches program team exactly and revocation applies next call", () => {
  const manager = { ...user, managedTeamIds: ["team-a"] };
  assert.equal(workloadCan(true, manager, "ASSIGN", resource), true);
  assert.equal(workloadCan(true, manager, "ASSIGN", { ...resource, teamId: "team-b" }), false);
  assert.equal(workloadCan(true, manager, "ASSIGN", { ...resource, teamId: null }), false);
  assert.equal(workloadCan(true, user, "ASSIGN", resource), false);
});

test("coordinator grant is scoped to program, including programs without a sales team", () => {
  const coordinator = { ...user, coordinatedProgramIds: ["program-a"] };
  assert.equal(workloadCan(true, coordinator, "ASSIGN", { ...resource, teamId: null }), true);
  assert.equal(workloadCan(true, coordinator, "ASSIGN", { ...resource, programId: "program-b" }), false);
  assert.equal(workloadCan(true, admin, "ASSIGN"), false);
  assert.equal(workloadCan(true, coordinator, "ASSIGN", { ...resource, programId: "" }), false);
});

test("requesting a change requires own assignment, without authorizing direct edits", () => {
  assert.equal(workloadCan(true, user, "REQUEST_CHANGE", resource), true);
  assert.equal(workloadCan(true, user, "ASSIGN", resource), false);
  assert.equal(workloadCan(true, user, "REQUEST_CHANGE", { ...resource, assigneeUserId: "other" }), false);
  assert.equal(workloadCan(true, user, "REQUEST_CHANGE", { ...resource, assigneeUserId: null }), false);
  assert.equal(workloadCan(true, user, "REQUEST_CHANGE"), false);
});

test("requests are private to author and assigned managers; only pending requests can be resolved", () => {
  const manager = { ...user, id: "manager", managedTeamIds: ["team-a"] };
  const stranger = { ...user, id: "other" };
  assert.equal(workloadCan(true, user, "VIEW_REQUEST", resource), true);
  assert.equal(workloadCan(true, manager, "VIEW_REQUEST", resource), true);
  assert.equal(workloadCan(true, stranger, "VIEW_REQUEST", resource), false);
  assert.equal(workloadCan(true, user, "RESOLVE_REQUEST", resource), false);
  assert.equal(workloadCan(true, manager, "RESOLVE_REQUEST", resource), true);
  assert.equal(workloadCan(true, manager, "RESOLVE_REQUEST", { ...resource, teamId: "team-b" }), false);
  for (const requestStatus of ["APPROVED", "REJECTED", "CANCELLED"] as const) {
    assert.equal(workloadCan(true, admin, "RESOLVE_REQUEST", { ...resource, requestStatus }), false);
  }
  assert.equal(workloadCan(true, admin, "RESOLVE_REQUEST", { ...resource, requestAuthorUserId: null }), false);
});

test("only request author can withdraw their pending request; unknown actions are denied", () => {
  assert.equal(workloadCan(true, user, "CANCEL_OWN_REQUEST", resource), true);
  assert.equal(workloadCan(true, { ...admin, id: "other" }, "CANCEL_OWN_REQUEST", resource), false);
  assert.equal(workloadCan(true, user, "CANCEL_OWN_REQUEST", { ...resource, requestStatus: "APPROVED" }), false);
  assert.equal(workloadCan(true, admin, "forged" as WorkloadAction, resource), false);
});

test("company view does not grant access to restricted CRM labels, IDs, clients or links", () => {
  for (const source of [
    { kind: "OPPORTUNITY", opportunityId: "private-opportunity" },
    { kind: "EXPECTED_EVENT", expectedEventId: "private-event" },
  ] satisfies WorkloadSourceRef[]) {
    const dto = toWorkloadSourceSummary({
      programId: "program-a", label: "Secret deal", clientName: "Secret client", teamId: "team-a", source,
    }, { canOpenProject: true, canAccessCrm: false });
    assert.deepEqual(dto, {
      programId: "program-a", label: "Chương trình CRM", clientName: null,
      teamId: "team-a", sourceKind: source.kind, sourceId: null, href: null,
    });
  }
});

test("source DTO whitelist excludes raw extra business, personnel and credential fields", () => {
  const internal = {
    programId: "program-a", label: "Visible project", clientName: "Client", teamId: "team-a",
    source: { kind: "PROJECT" as const, projectId: "project-a" },
    revenue: 12345678, budget: 87654321, passwordHash: "private-hash", hrNote: "private-note",
  };
  const dto = toWorkloadSourceSummary(internal, { canOpenProject: false, canAccessCrm: false });
  assert.deepEqual(Object.keys(dto).sort(), [
    "clientName", "href", "label", "programId", "sourceId", "sourceKind", "teamId",
  ]);
  assert.equal(dto.label, internal.label);
  assert.equal(dto.href, null);
  assert.equal(dto.sourceId, null);
});

test("authorized source links use existing routes and encode IDs; events have no invented route", () => {
  const source = { programId: "p", label: "Deal", clientName: null, teamId: null };
  const access = { canOpenProject: true, canAccessCrm: true };
  assert.equal(toWorkloadSourceSummary({ ...source, source: { kind: "PROJECT", projectId: "p/1" } }, access).href, "/projects/p%2F1");
  assert.equal(toWorkloadSourceSummary({ ...source, source: { kind: "OPPORTUNITY", opportunityId: "o/1" } }, access).href, "/crm/opportunities/o%2F1");
  assert.equal(toWorkloadSourceSummary({ ...source, source: { kind: "EXPECTED_EVENT", expectedEventId: "e1" } }, access).href, null);
});
