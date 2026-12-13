import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { stat } from "node:fs/promises";

const source = (name: string) => readFile(path.join(process.cwd(), name), "utf8");

test("legacy mapping and safe-copy UI are retired from visible wiring", async () => {
  const dialog = await source("components/ExcelIntakeDialog.tsx");
  const panel = await source("components/QuotationPanel.tsx");
  assert.doesNotMatch(dialog, /AiExcelMappingReview|MANUAL_MAPPING|safe-copy|Tạo bản nhập an toàn|Thiết lập thủ công/);
  assert.doesNotMatch(panel, /AiExcelMappingReview/);
  await assert.rejects(stat(path.join(process.cwd(), "components/ai/AiExcelMappingReview.tsx")));
});

test("new visible flow retains server-owned authority boundaries", async () => {
  const dialog = await source("components/ExcelIntakeDialog.tsx");
  const card = await source("components/ai/intake/AiIntakeRunCard.tsx");
  assert.match(dialog, /\/costflow\/intake-runs/);
  assert.match(card, /canApply/);
  assert.match(card, /canReview/);
  assert.doesNotMatch(dialog, /confirmExcelIntakeAction/);
  assert.match(dialog, /AI không duyệt, xác nhận thuế, cho phép chi tiền, ký hoặc đóng tài chính/);
});
