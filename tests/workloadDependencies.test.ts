import assert from "node:assert/strict";
import test from "node:test";
import { checkDependencyGraph, dependencyConflict } from "../lib/workload/dependencies";
import type { DependencyDTO, WorkCalendarDTO } from "../lib/workload/stageAContract";
import { normalizeCalendar, shiftWorkingBoundary } from "../lib/workload/workCalendar";

const weekdays = [1, 2, 3, 4, 5];
const calendar: WorkCalendarDTO = { weekdays, versionId: "cal", exceptions: [], effectiveFrom: "2026-11-01" };
const holiday: WorkCalendarDTO = { ...calendar, exceptions: [{ date: "2026-11-23", working: false, label: "Holiday" }] };

test("workday boundaries roll through weekends and exceptions in the direction of lead or lag", () => {
  assert.equal(shiftWorkingBoundary("2026-11-21", 0, calendar), "2026-11-23");
  assert.equal(shiftWorkingBoundary("2026-11-21", 0, holiday), "2026-11-24");
  assert.equal(shiftWorkingBoundary("2026-11-20", 1, holiday), "2026-11-24");
  assert.equal(shiftWorkingBoundary("2026-11-23", -1, calendar), "2026-11-20");
  assert.equal(shiftWorkingBoundary("2026-11-23", 1000, calendar), null);
  assert.equal(normalizeCalendar({ projectId: "P", effectiveFrom: "2026-11-01", weekdays: [1, 1], exceptions: [] }), null);
});

test("FS, SS, FF and SF compare the correct start/finish-exclusive boundaries", () => {
  const before = { taskId: "A", plannedStartOn: "2026-11-16", plannedEndOn: "2026-11-20" };
  const after = (start: string, end: string) => ({ taskId: "B", plannedStartOn: start, plannedEndOn: end });
  const edge = (type: DependencyDTO["type"], lagWorkingDays = 0) =>
    ({ id: "edge", predecessorId: "A", successorId: "B", type, lagWorkingDays });
  assert.equal(dependencyConflict(before, after("2026-11-23", "2026-11-23"), edge("FS"), calendar), null);
  assert.equal(dependencyConflict(before, after("2026-11-23", "2026-11-23"), edge("FS"), holiday)?.kind, "DEPENDENCY");
  assert.equal(dependencyConflict(before, after("2026-11-16", "2026-11-16"), edge("SS"), calendar), null);
  assert.equal(dependencyConflict(before, after("2026-11-16", "2026-11-16"), edge("SS", 1), calendar)?.kind, "DEPENDENCY");
  assert.equal(dependencyConflict(before, after("2026-11-16", "2026-11-22"), edge("FF"), calendar), null);
  assert.equal(dependencyConflict(before, after("2026-11-16", "2026-11-19"), edge("FF"), calendar)?.kind, "DEPENDENCY");
  assert.equal(dependencyConflict(before, after("2026-11-13", "2026-11-15"), edge("SF"), calendar), null);
  assert.equal(dependencyConflict(before, after("2026-11-13", "2026-11-14"), edge("SF"), calendar)?.kind, "DEPENDENCY");
  assert.equal(dependencyConflict(before, after("2026-11-23", "2026-11-23"), edge("FS"), null)?.kind, "MISSING_CALENDAR");
});

test("graph validation rejects self cycles, transitive cycles, mismatched owners and oversize graphs", () => {
  const a = { predecessorId: "A", successorId: "B" };
  const b = { predecessorId: "B", successorId: "C" };
  assert.equal(checkDependencyGraph(["A", "B", "C"], [a, b]), "OK");
  assert.equal(checkDependencyGraph(["A", "B", "C"], [a, b, { predecessorId: "C", successorId: "A" }]), "CYCLE");
  assert.equal(checkDependencyGraph(["A"], [{ predecessorId: "A", successorId: "A" }]), "CYCLE");
  assert.equal(checkDependencyGraph(["A"], [a]), "INVALID");
  assert.equal(checkDependencyGraph(Array.from({ length: 2001 }, (_, i) => String(i)), []), "LIMIT");
});
