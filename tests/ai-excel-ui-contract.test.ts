import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createExcelPreviewState, reduceExcelPreviewState } from "../lib/costflow/excelPreviewState";

const source = (name: string) => readFile(path.join(process.cwd(), name), "utf8");

test("mapping state precedes the existing single preview and confirm authority", async () => {
  let state = createExcelPreviewState("workbook-A");
  state = reduceExcelPreviewState(state, { type: "REQUEST_STARTED", sourceRevision: 1 });
  state = reduceExcelPreviewState(state, { type: "MAPPING_READY", sourceRevision: 1 });
  assert.equal(state.pending, false);
  assert.equal(state.actionableSessionId, null);
  assert.equal(state.currentProjection, null);
  state = reduceExcelPreviewState(state, { type: "RESPONSE_SUCCEEDED", sourceRevision: 1, sessionId: "preview-1", projection: { rows: [] } });
  assert.equal(state.actionableSessionId, "preview-1");
  const stale = reduceExcelPreviewState(state, { type: "MAPPING_READY", sourceRevision: 0 });
  assert.equal(stale.actionableSessionId, "preview-1");
  const dialog = await source("components/ExcelIntakeDialog.tsx");
  assert.match(dialog, /MAPPING_READY[\s\S]*PREVIEW_OK/);
  assert.match(dialog, /requestId !== sequence\.current/);
  assert.equal((dialog.match(/confirmExcelIntakeAction\(/g) ?? []).length, 1);
  assert.match(dialog, /reviewedMapping/);
});

test("mapping review exposes confidence, source cells, critical confirmation and every exclusion", async () => {
  const review = await source("components/ai/AiExcelMappingReview.tsx");
  for (const label of ["AI nhận diện cấu trúc", "Thiết lập thủ công", "Bắt buộc xác nhận", "Lấy nguyên từ ô nguồn",
    "Dòng và cột không nhập", "Công thức", "Vùng dữ liệu", "Hàng tiêu đề", "Dùng làm đề xuất",
    "Bản XLSX gốc", "Giới hạn quyền của AI", "Dữ liệu gửi cho AI", "Mã tệp", "Căn cứ:",
    "Đã từng dùng mapping này", "Xem mapping", "Loại và hierarchy", "Tin cậy / căn cứ"]) {
    assert.ok(review.includes(label), label);
  }
  assert.match(review, /style: "percent"/);
  assert.match(review, /proposalReason/);
  assert.match(review, /AI không có quyền duyệt hồ sơ, xác nhận thuế, cho phép chi tiền, ký chứng từ hoặc đóng tài chính/);
  assert.match(review, /Chỉ cấu trúc đã rút gọn và che dữ liệu nhạy cảm/);
  assert.match(review, /loadingLabel="Đang nhận diện cấu trúc…"/);
  assert.match(review, /<Button loading=\{pending && pendingAction === "ANALYZE"\}/);
  assert.match(review, /errorRef\.current\?\.focus\(\)/);
  assert.match(review, /document\.getElementById\(error\.targetId!/);
  assert.match(review, /sheet\.name}!\$\{row\.row}/);
  assert.match(review, /sourceId/);
  assert.match(review, /stage\.priorMappings/);
  assert.match(review, /confirmedCriticalCells/);
  assert.match(review, /onApply/);
  assert.doesNotMatch(review, /confirmExcelIntakeAction/);
  assert.doesNotMatch(review, /onKeyDown|preventDefault\(/);
  const css = await source("app/modules.css");
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*\.ai-excel-mapping-table tr/);
  assert.match(css, /@media \(max-width: 390px\)[\s\S]*calc\(100vw - 32px\)/);
  assert.match(css, /\.ai-excel-mapping-table td::before[^\n]*font-size: var\(--text-label\)/);
  assert.doesNotMatch(css, /excel-intake-dialog[^}]*calc\(100vw - 16px\)/);
});

test("manual fallback keeps source state, and workbook scope remains opt in", async () => {
  const dialog = await source("components/ExcelIntakeDialog.tsx");
  const route = await source("app/api/projects/[id]/costflow/excel-intake/preview/route.ts");
  assert.match(dialog, /mappingStage: action\.key === "resumeSessionId" \? state\.mappingStage : null/);
  assert.match(dialog, /const visiblePreview = state\.mappingStage \? null : authority\.currentProjection/);
  assert.match(dialog, /loading=\{state\.pending\} loadingLabel="Đang kiểm tra file…" disabled=\{state\.mode === "XLSX" \? !state\.file : !state\.paste\.trim\(\)\}/);
  assert.match(dialog, /onAnalyze=\{sourceId => void preview\(undefined, sourceId\)\}/);
  assert.match(dialog, /aiMappingIntent/);
  assert.match(dialog, /Chọn tệp XLSX/);
  assert.match(dialog, /excel-intake-dropzone/);
  assert.match(dialog, /editableFieldLabels/);
  assert.match(dialog, /tf-ai-tech/);
  assert.match(route, /try \{ preview = await previewWorkbookIntake/);
  assert.match(route, /aiSourceId/);
  assert.match(route, /MANUAL_MAPPING/);
  assert.match(dialog, /Đã nhận diện bằng bộ đọc chuẩn — không gọi AI/);
  assert.match(dialog, /useEffect\(\(\) => \{ if \(!state\.open\) triggerRef\.current\?\.focus\(\)/);
});

test("recognized template formula issues stay in the focused repair flow", async () => {
  const dialog = await source("components/ExcelIntakeDialog.tsx");
  const route = await source("app/api/projects/[id]/costflow/excel-intake/preview/route.ts");
  const safeRoute = await source("app/api/projects/[id]/costflow/excel-intake/safe-copy/route.ts");
  const safeCopy = await source("lib/costflow/excelSafeImport.ts");

  for (const label of ["Nhập Báo giá & IC từ Excel", "Tùy chọn nâng cao", "Chọn tệp đã sửa", "Tạo bản nhập an toàn", "Giá trị Excel đã lưu", "Tạo và kiểm tra bản mới", "SHA-256 nguồn", "SHA-256 bản mới"]) {
    assert.ok(dialog.includes(label), label);
  }
  assert.match(dialog, /const intakeStep = visiblePreview \? 3/);
  assert.match(dialog, /state\.issue\?\.code === "FORMULA_INPUT"/);
  assert.match(dialog, /sourceIssueRef\.current\?\.focus\(\)/);
  assert.match(route, /knownError instanceof ExcelIntakeSourceIssueError/);
  assert.match(route, /issue: error instanceof ExcelIntakeSourceIssueError \? error\.issue : undefined/);
  assert.match(dialog, /safeCopyConfirmed/);
  assert.match(dialog, /form\.set\("confirmed", "true"\)/);
  assert.match(dialog, /sourceRevisionOverride/);
  assert.match(safeRoute, /actor\.role === "ADMIN" \|\| actor\.role === "ACCOUNT"/);
  assert.match(safeRoute, /projectId_userId/);
  assert.match(safeRoute, /form\.get\("confirmed"\) !== "true"/);
  assert.doesNotMatch(safeRoute, /prisma\.[A-Za-z]+\.(?:create|update|delete|upsert)\(/);
  assert.match(safeCopy, /previewWorkbookIntake\(bytes, mapping, upload\)/);
  assert.match(safeCopy, /cell\.type !== ExcelJS\.ValueType\.Formula/);
  assert.match(safeCopy, /TASKFLOW_SAFE_EXCEL_IMPORT/);
  assert.match(safeCopy, /transformedSha256/);
});
