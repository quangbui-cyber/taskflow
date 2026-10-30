import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

test("Project AI page authorizes before projecting source metadata", () => {
  const page = source("app/projects/[id]/ai/page.tsx");
  assert.ok(page.indexOf("requireAiProjectRead(user.id, id)") < page.indexOf("prisma.projectFile.findMany"));
  assert.match(page, /select: \{ id: true, name: true, mimeType: true, createdAt: true \}/);
  assert.doesNotMatch(page, /select: \{[^\n]*data: true/);
  const tabs = source("components/ProjectTabs.tsx");
  assert.match(tabs, /showAi \? \[/);
  assert.match(tabs, /active === id \? "page" : undefined/);
});

test("analysis only starts from an explicit selected-source click", () => {
  const launcher = source("components/ai/AiRunLauncher.tsx");
  assert.match(launcher, /Phân tích bằng AI/);
  assert.match(launcher, /disabled=\{!ready \|\| !providerEnabled\}/);
  assert.match(launcher, /onClick=\{launch\}/);
  assert.doesNotMatch(launcher, /useEffect/);
  assert.match(launcher, /Phạm vi đã chọn:/);
  assert.match(launcher, /AI trực tuyến chưa được bật cho môi trường này/);
  assert.match(launcher, /sources\[0\]\.businessKey === sources\[1\]\.businessKey/);
});

test("review and conflict UI keep field provenance and an explicit apply boundary", () => {
  const review = source("components/ai/AiReviewWorkspace.tsx");
  const conflict = source("components/ai/AiApplyConflictReview.tsx");
  const receipt = source("components/ai/AiApplicationReceiptView.tsx");
  assert.match(review, /AI đề xuất/);
  assert.match(review, /Người dùng sửa/);
  assert.match(review, /Người dùng nhập/);
  assert.match(review, /Mở đúng nguồn/);
  assert.match(review, /Lý do chỉnh sửa/);
  assert.match(review, /isComposing/);
  assert.match(review, /pendingCount > 0 \|\| pending/);
  assert.match(review, /lg:grid-cols-\[minmax\(300px,38%\)_minmax\(0,62%\)\]/);
  for (const label of ["trường bắt buộc còn lại", "dòng chưa hoàn tất", "cảnh báo đang mở",
    "Tất cả", "Cần xác nhận", "Đã sửa", "Nhập tay", "Có cảnh báo",
    "Đánh dấu đã rà soát dữ liệu AI"]) assert.ok(review.includes(label), label);
  assert.match(review, /Tìm trường, dòng, nguồn hoặc vị trí/);
  assert.match(conflict, /KEEP_CURRENT/);
  assert.match(conflict, /Giữ giá trị hiện có/);
  assert.match(conflict, /Áp dụng giá trị đã rà soát/);
  assert.match(conflict, /Áp dụng vào bản nháp/);
  assert.match(conflict, /prepareAiApplyConflicts/);
  assert.match(conflict, /<Table caption="So sánh dữ liệu đã rà soát với bản nháp hiện tại"/);
  assert.match(conflict, /md:hidden/);
  assert.match(conflict, /hidden md:block/);
  assert.match(receipt, /targetVersionBefore/);
  assert.match(receipt, /targetVersionAfter/);
  assert.match(receipt, /field\.decision/);
});

test("assistant, navigation and history use shared accessible and dense UI primitives", () => {
  const assistant = source("components/ai/AiAssistantWorkspace.tsx");
  const workspace = source("components/ai/ProjectAiWorkspace.tsx");
  const history = source("components/ai/AiRunHistory.tsx");
  const dialog = source("components/ui/Dialog.tsx");
  assert.match(assistant, /<Dialog open=\{citation !== null\}/);
  assert.doesNotMatch(assistant, /bg-black\/40|event\.key === "Tab"/);
  assert.match(assistant, /title="Chưa có câu hỏi"/);
  assert.match(assistant, /câu trả lời sẽ kèm nguồn có thể mở/);
  assert.match(workspace, /<ModuleTabs/);
  assert.match(workspace, /Lịch sử AI/);
  assert.match(history, /<Table caption="Lịch sử phân tích AI"/);
  assert.match(history, /actorName/);
  assert.doesNotMatch(history, /Người tạo: \{run\.actorId\}/);
  assert.match(dialog, /openerRef\.current\?\.focus\(\)/);
});

test("source download rechecks run and source authority", () => {
  const route = source("app/api/projects/[id]/ai/runs/[runId]/source/[revisionId]/route.ts");
  assert.match(route, /await readAiRun\(actor\.id, id, runId\)/);
  assert.match(route, /sourceRevisionId: revisionId/);
  assert.match(route, /metadata\.version !== revision\.originVersion/);
  assert.match(route, /digest\("hex"\) !== revision\.sha256/);
});
