import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { dispatchWorkloadSettings, queryWorkloadSettings } from "../lib/workload/settings";
import type { WorkloadPolicyPayload } from "../lib/workload/types";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("settings DTO keeps blank and zero distinct without returning private reasons to a member", () =>
  withReviewTransaction(async (tx, ids) => {
    const admin = { id: ids.admin };
    const lead = { id: ids.lead };
    const setup = await queryWorkloadSettings(tx, admin);
    assert.ok(setup.ok && setup.value.admin);
    const version = setup.value.admin.draft?.version ?? 0;
    const payload: WorkloadPolicyPayload = {
      calendarVersionIds: [], hoursToPoints: 0, staffing: { allowedLevels: ["AM", "AE"] },
      monthlyPoints: [
        { tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "LIGHT", points: 0 },
        { tier: "A", phase: "DELIVERY", sizingRole: "LEAD", intensity: "MEDIUM", points: null },
      ],
      actualCapacity: [{ level: "AM", month: "2091-03", points: 0 }, { level: "AE", month: "2091-03", points: null }],
      onboardingTemplates: [{ templateId: "MauAE", level: "AE", monthOffset: 0, expectedCapacity: null }],
    };
    const save = { kind: "save" as const, data: { expectedVersion: version, effectiveFrom: "2091-03-01", payload, requestKey: randomUUID() } };
    const forbidden = await dispatchWorkloadSettings(tx, lead, save);
    assert.ok(!forbidden.ok && forbidden.code === "FORBIDDEN");
    assert.equal((await tx.workloadPolicyDraft.findUnique({ where: { id: "workload-policy" } }))?.version ?? 0, version);
    const saved = await dispatchWorkloadSettings(tx, admin, save);
    assert.ok(saved.ok);
    const newDraft = await queryWorkloadSettings(tx, admin);
    assert.ok(newDraft.ok && newDraft.value.admin?.draft);
    assert.deepEqual(newDraft.value.admin.draft.payload, payload);
    const conflict = await dispatchWorkloadSettings(tx, admin, { ...save, data: { ...save.data, requestKey: randomUUID() } });
    assert.ok(!conflict.ok && conflict.code === "STALE");
    assert.ok((await dispatchWorkloadSettings(tx, admin, { kind: "publish", data: {
      expectedVersion: newDraft.value.admin.draft.version, requestKey: randomUUID(),
    } })).ok);
    const dated = { userId: ids.lead, effectiveOn: "2091-03-01", expected: null, requestKey: randomUUID() };
    assert.ok((await dispatchWorkloadSettings(tx, admin, { kind: "staff", data: { ...dated, level: "AM" } })).ok);
    assert.ok((await dispatchWorkloadSettings(tx, admin, { kind: "capacity", data: { ...dated,
      requestKey: randomUUID(), points: 0, reason: "wl33-private-capacity-reason",
    } })).ok);
    const publicData = await queryWorkloadSettings(tx, lead, new Date("2091-03-02T01:00:00Z"));
    assert.ok(publicData.ok);
    assert.equal(publicData.value.admin, null);
    assert.equal(publicData.value.policy?.hoursToPoints, 0);
    assert.deepEqual(publicData.value.policy?.actualCapacity.map(({ points }) => points), [0, null]);
    assert.ok(!JSON.stringify(publicData.value).includes("wl33-private-capacity-reason"));
  }));
