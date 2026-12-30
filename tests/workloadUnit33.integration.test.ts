import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { dispatchWorkloadSettings, queryWorkloadSettings } from "../lib/workload/settings";
import { resolveEffortTemplate } from "../lib/workload/templates";
import { withReviewTransaction } from "./helpers/workloadReviewFixture";

test("dated effort and calendar use version locks, and matrix lookup reports exact, missing and ambiguous", () =>
  withReviewTransaction(async (tx, ids) => {
    const admin = { id: ids.admin };
    const template = { programTypeCode: "EVENT", tier: "A", workTypeCode: "WL33-" + ids.program,
      role: "LEAD" as const, intensity: "HEAVY" as const, effectiveFrom: "2091-03-01", hours: 0,
      reason: "Định mức ban đầu", expected: null, requestKey: randomUUID() };
    const first = await dispatchWorkloadSettings(tx, admin, { kind: "effort", data: template });
    assert.ok(first.ok);
    const calendar = { projectId: ids.project, effectiveFrom: "2091-03-01", expectedVersion: 0, weekdays: [1, 2, 3, 4, 5],
      exceptions: [{ date: "2091-03-09", working: false, label: "Ngoại lệ" }], reason: "Lịch phiên bản đầu", requestKey: randomUUID() };
    assert.ok((await dispatchWorkloadSettings(tx, admin, { kind: "calendar", data: calendar })).ok);
    const conflict = await dispatchWorkloadSettings(tx, admin, { kind: "calendar", data: { ...calendar, requestKey: randomUUID() } });
    assert.ok(!conflict.ok && conflict.code === "STALE");

    const loaded = await queryWorkloadSettings(tx, admin);
    assert.ok(loaded.ok && loaded.value.admin);
    const rows = loaded.value.templates.filter(({ workTypeCode }) => workTypeCode === template.workTypeCode);
    const prior = rows[0];
    assert.ok(prior);
    assert.deepEqual(resolveEffortTemplate(rows, template, template.effectiveFrom),
      { status: "MATCHED", templateId: prior.id, hoursPerWorkingDay: 0 });
    assert.deepEqual(resolveEffortTemplate(rows, { ...template, tier: "B" }, template.effectiveFrom), { status: "MISSING_TEMPLATE" });
    assert.deepEqual(resolveEffortTemplate([...rows, { ...prior, id: "duplicate" }], template, template.effectiveFrom), { status: "AMBIGUOUS_TEMPLATE" });

    assert.ok((await dispatchWorkloadSettings(tx, admin, { kind: "lock", data: { month: "2091-04", reason: "Kỳ đã đối soát", requestKey: randomUUID() } })).ok);
    const versioned = { ...template, effectiveFrom: "2091-04-01", expected: { id: prior.id, version: prior.version }, hours: null, requestKey: randomUUID() };
    const denied = await dispatchWorkloadSettings(tx, admin, { kind: "effort", data: versioned });
    assert.ok(!denied.ok && denied.code === "PERIOD_LOCKED");
    const old = await tx.effortTemplateVersion.findUniqueOrThrow({ where: { id: prior.id } });
    assert.equal(old.endsOn, null);
    assert.equal(old.hoursPerWorkingDay?.toNumber(), 0);
    assert.equal(await tx.workCalendarVersion.count({ where: { projectId: ids.project } }), 1);
    const lock = await tx.workloadPeriodLock.findFirstOrThrow({ where: { month: new Date("2091-04-01") } });
    assert.ok((await dispatchWorkloadSettings(tx, admin, { kind: "reopen", data: { month: "2091-04", reason: "Mở kỳ để cập nhật định mức",
      expectedOpenedAuditId: lock.openedAuditId, requestKey: randomUUID(),
    } })).ok);
    assert.ok((await dispatchWorkloadSettings(tx, admin, { kind: "effort", data: { ...versioned, requestKey: randomUUID() } })).ok);
    const current = await queryWorkloadSettings(tx, admin);
    assert.ok(current.ok);
    assert.deepEqual(resolveEffortTemplate(current.value.templates, template, "2091-04-02"), { status: "MISSING_RATE" });
    assert.deepEqual(resolveEffortTemplate(current.value.templates, template, "2091-03-31"),
      { status: "MATCHED", templateId: prior.id, hoursPerWorkingDay: 0 });
  }));
