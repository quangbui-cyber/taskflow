import test from "node:test";
import { COSTFLOW_BUSINESS_TABS, permittedCostFlowTab, resolveCostFlowTab } from "../lib/costflow/navigation";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function source(path: string) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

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
  const work = source("components/costflow/overview/PersonalWorkList.tsx");
  assert.doesNotMatch(code, /requests\.filter|currentStep|đủ điều kiện lập Quyết toán/);
  assert.match(work, /work\.items\.filter/);
  assert.match(work, /Chưa tải được danh sách việc cá nhân/);
  assert.match(work, /item\.action\.href/);
});

test("CostFlowPanel: one navigation layer with desktop tabs and mobile selector", () => {
  const code = source("components/CostFlowPanel.tsx");

  assert.match(code, /useSearchParams\(\)/, "URL is the source for tab changes, links and browser history");
  assert.match(code, /import CostFlowActionBanner/, "Must import project issue rendering");
  assert.doesNotMatch(code, /<FinancialLifecycleBar/);
  assert.match(code, /tf-costflow-tabs-mobile/);
  assert.match(code, /label="Chọn mục CostFlow"/);
  assert.match(code, /Thiết lập/);
  assert.match(code, /<CostFlowActionBanner/, "Must render CostFlowActionBanner on overview");
});

test("CostFlowPanel: Sprint 2 UX - Scope sub-views, dual-labeling and prioritized approvals badge", () => {
  const code = source("components/CostFlowPanel.tsx");

  // Scope sub-navigation
  assert.match(code, /scopeSubTab/, "Must have scopeSubTab state");
  assert.match(code, /Báo giá & Căn cứ/, "Must offer Báo giá sub-tab");
  assert.match(code, /Nghiệm thu khối lượng/, "Must offer Nghiệm thu sub-tab");
  assert.match(code, /Thanh lý & Công nợ AR/, "Must offer Thanh lý sub-tab");

  // Overview keeps the four confirmed before-VAT metrics.
  const cards = source("components/costflow/overview/FinancialSummaryCards.tsx");
  for (const label of ["Doanh thu · Trước VAT", "IC · Trước VAT", "AC phát sinh · Trước VAT", "Lợi nhuận dự kiến · Trước VAT"]) assert.ok(cards.includes(label));
  assert.match(cards, /displayFinancialMetric\(summary\[card\.key\]\)/);
  assert.match(cards, /financialMetricHint\(summary\[card\.key\]\)/);
  assert.doesNotMatch(code, /metrics\.incurredNet|cashTotal|latestQuotationGross/);

  // Prioritized approvals badge
  assert.match(code, /myActionCount/, "Must calculate pending approvals for current user");
  assert.match(code, /myActionCount > 0 \? myActionCount : pendingRequests/, "Must prioritize myActionCount for approvals badge");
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
