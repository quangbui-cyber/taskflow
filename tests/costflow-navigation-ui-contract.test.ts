import test from "node:test";
import { COSTFLOW_BUSINESS_TABS, permittedCostFlowTab, resolveCostFlowTab } from "../lib/costflow/navigation";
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
  assert.match(code, /data-stage-id=\{stage\.id\}/, "Stage buttons must be addressable for reveal-on-select");
  assert.match(code, /scroller\.scrollTo/, "Must reveal an off-screen active stage on narrow screens");
  assert.match(code, /trước VAT/, "IC summary must state its VAT basis");
  assert.match(code, /requestSummary/, "Approvals summary must break down request states");
  assert.doesNotMatch(code, /Giai đoạn hiện tại/, "Must not repeat the current stage as a separate badge");
});

test("business navigation preserves destinations and permissions for legacy links", () => {
  assert.deepEqual(COSTFLOW_BUSINESS_TABS.map(tab => tab.id), ["overview", "scope", "ic", "expense", "approvals", "close"]);
  assert.equal(resolveCostFlowTab("requests"), "approvals");
  const full = { fullAccess: true, isAdmin: true, requestAnchor: false };
  assert.equal(permittedCostFlowTab("settings", full), "settings");
  assert.equal(permittedCostFlowTab("settings", { ...full, isAdmin: false }), "overview");
  assert.equal(permittedCostFlowTab("ic", { ...full, requestAnchor: true }), "approvals");
  assert.equal(permittedCostFlowTab("ic", { ...full, fullAccess: false }), "approvals");
  assert.equal(permittedCostFlowTab(null, full), "overview");
  assert.equal(permittedCostFlowTab("unknown", full), "overview");
});

test("overview separates projected personal work from supplied project readiness issues", () => {
  const code = source("components/costflow/navigation/CostFlowActionBanner.tsx");

  assert.match(code, /myPendingRequests/, "Must detect pending approvals for current user");
  assert.match(code, /Bạn có.*hồ sơ đang chờ phê duyệt/, "Must present urgent approval alert");
  assert.match(code, /myReturnedRequests/, "Must detect returned requests");
  assert.match(code, /Khởi tạo Báo giá đầu tiên/, "Must guide to step 1 when no quotations");
  assert.match(code, /Lập dự toán chi phí nội bộ \(IC\)/, "Must guide to step 2 when quotation exists");
  assert.match(code, /khoản chi thực tế \(AC\) chưa đủ hóa đơn/, "Must warn about missing evidence");
  assert.match(code, /Dự án đã đủ điều kiện lập Quyết toán/, "Must guide to settlement when ready");
  assert.match(code, /Dự án đã đóng tài chính/, "Must show completion when closed");
  assert.match(code, /label: "Tạo Báo giá & IC"[\s\S]*href: worksheetHref/, "Step 1 must open the paired Báo giá & IC workspace");
  assert.doesNotMatch(code, /Tạo báo giá mới/);

  // Project readiness issues are supplied by the caller and rendered separately from personal work
  assert.match(code, /export type CostFlowIssue/, "Must export the project issue shape");
  assert.match(code, /Cần xử lý cho dự án/, "Must render supplied project issues");
  assert.match(code, /issue\.action\.href/, "Each project issue must link to its fix");

  const work = source("components/costflow/overview/PersonalWorkList.tsx");
  assert.match(work, /work\.items\.filter/);
  assert.match(work, /Chưa tải được danh sách việc cá nhân/);
  assert.match(work, /item\.action\.href/);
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
  assert.match(panel, /useSearchParams\(\)/, "URL is the source for tab changes, links and browser history");
});

test("CostFlow overview: source-backed before-VAT metrics and supplied project issues", () => {
  const panel = source("components/CostFlowPanel.tsx");
  const overview = source("components/costflow/overview/CostFlowOverview.tsx");
  const cards = source("components/costflow/overview/FinancialSummaryCards.tsx");

  for (const label of ["Doanh thu · Trước VAT", "IC · Trước VAT", "AC phát sinh · Trước VAT", "Lợi nhuận dự kiến · Trước VAT"]) assert.ok(cards.includes(label));
  assert.match(cards, /displayFinancialMetric\(summary\[card\.key\]\)/);
  assert.match(cards, /financialMetricHint\(summary\[card\.key\]\)/);
  assert.match(`${panel}\n${overview}`, /CostFlowIssue/, "Project readiness issues must be computed and passed to the banner");
});

test("CostFlow navigation: reveals active destinations inside horizontal scrollers", () => {
  const moduleTabs = source("components/ui/ModuleUI.tsx");
  const styles = source("app/modules.css");

  assert.match(moduleTabs, /navRef/, "Module tabs must retain their horizontal scroller");
  assert.match(moduleTabs, /button\[aria-pressed="true"\]/, "Module tabs must locate the active destination");
  assert.match(moduleTabs, /scroller\.scrollTo/, "Module tabs must reveal an off-screen active destination");
  assert.match(styles, /\.tf-module-tabs::\-webkit-scrollbar/, "Module tabs must expose a horizontal scroll affordance");
  assert.match(styles, /overscroll-behavior-inline:\s*contain/, "Horizontal navigation must contain touch overscroll");
});
