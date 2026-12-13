import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";

const source = (name: string) => readFile(path.join(process.cwd(), name), "utf8");

test("intake launcher exposes only the two business source choices", async () => {
  const dialog = await source("components/ExcelIntakeDialog.tsx");
  const route = await source("app/api/projects/[id]/costflow/intake-runs/route.ts");
  assert.equal((dialog.match(/Dán dữ liệu/g) ?? []).length, 1);
  assert.equal((dialog.match(/Tải file Excel/g) ?? []).length, 1);
  assert.match(dialog, /Đọc và sắp xếp dữ liệu/);
  assert.match(dialog, /intake-runs/);
  assert.match(dialog, /Tiếp tục kết quả này/);
  assert.match(dialog, /Phân tích lại/);
  assert.match(dialog, /rerunReason/);
  assert.doesNotMatch(dialog, /AiExcelMappingReview|safe-copy|reviewedMapping|aiMappingIntent/);
  assert.doesNotMatch(dialog, /label="(?:Sheet|Vùng dữ liệu|Hàng tiêu đề|Cột|Hierarchy|Mapping)"/i);
  assert.match(dialog, /projectFileId/);
  assert.match(route, /snapshotProjectFileForIntake/);
});

test("durable cards keep progress and cancellation outside the dialog", async () => {
  const dialog = await source("components/ExcelIntakeDialog.tsx");
  const card = await source("components/ai/intake/AiIntakeRunCard.tsx");
  for (const label of ["Đang đọc nguồn", "Đang sắp xếp dữ liệu", "Đang kiểm tra"]) assert.ok(card.includes(label), label);
  assert.match(dialog, /<AiIntakeRunCard/);
  assert.match(dialog, /window\.addEventListener\("focus"/);
  assert.match(dialog, /setInterval/);
  assert.doesNotMatch(dialog, /onClose=\{[^}]*cancel/i);
  assert.match(card, /canCancel[\s\S]*Dừng yêu cầu/);
  assert.match(card, /stage === "CANCELLED" \? null/);
});

test("review is exception-first and only server canApply controls the final action", async () => {
  const review = await source("components/ai/intake/AiIntakeReview.tsx");
  for (const label of ["Lỗi cần xử lý", "Nội dung chưa phân loại", "Cảnh báo", "Công thức", "Xem toàn bộ", "Xem nguồn", "Chuyển dữ liệu vào hệ thống"]) assert.ok(review.includes(label), label);
  assert.match(review, /validRowsCollapsed/);
  assert.match(review, /review\.canApply/);
  assert.doesNotMatch(review, /confirm.*cell|perCell/i);
  assert.match(review, /onCompositionStart/);
  assert.match(review, /onCompositionEnd/);
  for (const label of ["Tạo dòng", "Không phải dòng dữ liệu", "Người dùng nhập", "Cùng dòng", "Dòng mới"]) {
    assert.ok(review.includes(label), label);
  }
  assert.match(review, /CLASSIFY_AS_ROW/);
  assert.match(review, /MARK_NOT_DATA/);
  assert.match(review, /Object\.values\(rowResolutions\)/);
  assert.doesNotMatch(review, /rowResolutions:\s*\[\]/);
  assert.doesNotMatch(review, /body:\s*JSON\.stringify\(\{\s*canApply/, "client must not submit canApply");
});

test("conflicts and history preserve grouped, immutable successor decisions", async () => {
  const conflicts = await source("components/ai/intake/AiIntakeConflictReview.tsx");
  const history = await source("components/ai/intake/AiIntakeHistory.tsx");
  for (const group of ["Danh tính", "Cấu trúc", "Số lượng / ngày", "Đơn giá", "VAT", "Ghi chú"]) assert.ok(conflicts.includes(group), group);
  assert.match(conflicts, /Giữ tất cả hiện có/);
  assert.match(conflicts, /Dùng tất cả từ nguồn mới/);
  assert.match(conflicts, /KEEP_CURRENT/);
  assert.match(history, /predecessorRunId/);
  assert.match(history, /rowsAdded|rowsChanged|moneyDelta|warningsResolved/);
  assert.match(history, /Đã lược bỏ nội dung chi tiết/);
});

test("responsive contract uses semantic tables and 390px cards without document overflow", async () => {
  const review = await source("components/ai/intake/AiIntakeReview.tsx");
  const css = await source("app/modules.css");
  assert.match(review, /<Table/);
  assert.match(review, /scope="col"/);
  assert.match(css, /@media \(max-width: 390px\)[\s\S]*\.ai-intake-responsive-table/);
  assert.match(css, /\.ai-intake-card-grid/);
  assert.doesNotMatch(css, /\.ai-intake[^}]*width:\s*100vw/);
});
