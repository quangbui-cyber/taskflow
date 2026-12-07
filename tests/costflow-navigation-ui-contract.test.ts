import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function source(path: string) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("FinancialLifecycleBar: exposes unified Overview + 5 sequential stages", () => {
  const code = source("components/costflow/navigation/FinancialLifecycleBar.tsx");

  assert.match(code, /"Tổng quan"/, "Must include Overview in unified bar");
  assert.match(code, /"Báo giá & Scope"/, "Must have stage 1 Báo giá & Scope");
  assert.match(code, /"Dự toán IC"/, "Must have stage 2 Dự toán IC");
  assert.match(code, /"Hồ sơ & Trình duyệt"/, "Must have stage 3 Hồ sơ & Trình duyệt");
  assert.match(code, /"Chi phí thực tế \(AC\)"/, "Must have stage 4 Chi phí thực tế (AC)");
  assert.match(code, /"Quyết toán & Thu chi"/, "Must have stage 5 Quyết toán & Thu chi");

  assert.match(code, /onSelectTab\(stage\.id\)/, "Must allow user to switch tab on click");
  assert.match(code, /tf-lifecycle-steps/, "Must render accessible ordered list of steps");
  assert.match(code, /currentProjectStageIndex/, "Must calculate active organizational stage");
  assert.match(code, /myActionCount > 0 \? myActionCount : pendingRequests/, "Must prioritize myActionCount for approvals badge");
});

test("CostFlowActionBanner: role-aware smart next action guidance", () => {
  const code = source("components/costflow/navigation/CostFlowActionBanner.tsx");

  assert.match(code, /myPendingRequests/, "Must detect pending approvals for current user");
  assert.match(code, /Bạn có.*hồ sơ đang chờ phê duyệt/, "Must present urgent approval alert");
  assert.match(code, /myReturnedRequests/, "Must detect returned requests");
  assert.match(code, /Khởi tạo Báo giá đầu tiên/, "Must guide to step 1 when no quotations");
  assert.match(code, /Lập dự toán chi phí nội bộ \(IC\)/, "Must guide to step 2 when quotation exists");
  assert.match(code, /khoản chi thực tế \(AC\) chưa đủ hóa đơn/, "Must warn about missing evidence");
  assert.match(code, /Dự án đã đủ điều kiện lập Quyết toán/, "Must guide to settlement when ready");
  assert.match(code, /Dự án đã đóng tài chính/, "Must show completion when closed");
});

test("CostFlowPanel: mounts unified FinancialLifecycleBar, CostFlowOverview, and relocates Acceptance/AR under close", () => {
  const panel = source("components/CostFlowPanel.tsx");
  const overview = source("components/costflow/overview/CostFlowOverview.tsx");

  assert.match(panel, /import FinancialLifecycleBar from/, "Must import FinancialLifecycleBar");
  assert.match(panel, /import CostFlowOverview from/, "Must import CostFlowOverview");
  assert.match(panel, /<FinancialLifecycleBar/, "Must render FinancialLifecycleBar");
  assert.match(panel, /<CostFlowOverview/, "Must render CostFlowOverview on overview");
  assert.doesNotMatch(panel, /<ModuleTabs/, "Must NOT stack duplicate ModuleTabs over FinancialLifecycleBar");

  assert.match(overview, /import CostFlowActionBanner from/, "Overview must import CostFlowActionBanner");
  assert.match(overview, /<CostFlowActionBanner/, "Overview must render CostFlowActionBanner");
  assert.match(overview, /Doanh thu & Báo giá \(Bán\)/, "Overview must dual-label revenue");
  assert.match(overview, /Dự toán IC \(Ngân sách mua\)/, "Overview must dual-label IC");
  assert.match(overview, /Chi phí thực tế AC \(Phát sinh\)/, "Overview must dual-label AC");
  assert.match(overview, /Dòng tiền thực tế \(Thu \/ Chi\)/, "Overview must dual-label cash");

  assert.match(panel, /activeTab === "close"[\s\S]*SegmentedControl/, "Close tab must use unified SegmentedControl");
  assert.match(panel, /Quyết toán nội bộ & Sổ quỹ/, "Close tab must include internal settlement sub-view");
  assert.match(panel, /Nghiệm thu khối lượng/, "Close tab must include Nghiệm thu sub-view");
  assert.match(panel, /Thanh lý & Công nợ KH \(AR\)/, "Close tab must include Thanh lý & AR sub-view");
});
