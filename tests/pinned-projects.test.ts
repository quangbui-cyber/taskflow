import assert from "node:assert/strict";
import test from "node:test";
import { MAX_PINNED_PROJECTS, projectInitials, togglePinnedProject } from "../lib/pinnedProjects";

test("pinning appends in order and unpinning removes only that project", () => {
  const first = togglePinnedProject([], "a");
  assert.deepEqual(first, { ok: true, pinned: true, ids: ["a"] });
  const second = togglePinnedProject(["a", "b", "c"], "b");
  assert.deepEqual(second, { ok: true, pinned: false, ids: ["a", "c"] });
});

test("pinning stops at the limit but unpinning still works when full", () => {
  const full = Array.from({ length: MAX_PINNED_PROJECTS }, (_, i) => `p${i}`);
  const blocked = togglePinnedProject(full, "new");
  assert.equal(blocked.ok, false);
  const removed = togglePinnedProject(full, "p0");
  assert.equal(removed.ok, true);
  assert.equal(removed.ok && removed.ids.length, MAX_PINNED_PROJECTS - 1);
});

test("project initials use the first two words, Vietnamese aware", () => {
  assert.equal(projectInitials("Annual Report TechWave 2026"), "AR");
  assert.equal(projectInitials("đại hội cổ đông"), "ĐH");
  assert.equal(projectInitials("Tết"), "TẾ");
  assert.equal(projectInitials("   "), "?");
});
