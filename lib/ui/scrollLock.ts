type ScrollDocument = Pick<Document, "documentElement" | "body">;
const locks = new WeakMap<ScrollDocument, { count: number; rootOverflow: string; bodyOverflow: string; gutter: string }>();

export function lockDocumentScroll(doc: ScrollDocument = document) {
  let lock = locks.get(doc);
  if (!lock) {
    lock = { count: 0, rootOverflow: doc.documentElement.style.overflow, bodyOverflow: doc.body.style.overflow, gutter: doc.documentElement.style.scrollbarGutter };
    locks.set(doc, lock);
    doc.documentElement.style.scrollbarGutter = "stable";
    doc.documentElement.style.overflow = "hidden";
    doc.body.style.overflow = "hidden";
  }
  lock.count++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--lock.count > 0) return;
    doc.documentElement.style.overflow = lock.rootOverflow;
    doc.documentElement.style.scrollbarGutter = lock.gutter;
    doc.body.style.overflow = lock.bodyOverflow;
    locks.delete(doc);
  };
}
