import assert from "node:assert/strict";
import test from "node:test";
import { lockDocumentScroll } from "../lib/ui/scrollLock";

test("nested overlays retain the background scroll lock until the last owner closes and restore prior styles", () => {
  const doc = { documentElement: { style: { overflow: "auto", scrollbarGutter: "both-edges" } }, body: { style: { overflow: "clip" } } } as unknown as Pick<Document, "documentElement" | "body">;
  const releaseParent = lockDocumentScroll(doc);
  const releaseChild = lockDocumentScroll(doc);
  releaseParent();
  assert.equal(doc.documentElement.style.overflow, "hidden");
  releaseParent(); // idempotent cleanup cannot release another overlay's lock
  assert.equal(doc.body.style.overflow, "hidden");
  releaseChild();
  assert.equal(doc.documentElement.style.overflow, "auto");
  assert.equal(doc.documentElement.style.scrollbarGutter, "both-edges");
  assert.equal(doc.body.style.overflow, "clip");
  const releaseAgain = lockDocumentScroll(doc);
  releaseAgain();
  assert.equal(doc.body.style.overflow, "clip");
});
