export const COSTFLOW_BUSINESS_TABS = [
  { id: "overview", label: "Tổng quan" },
  { id: "scope", label: "Scope & Báo giá" },
  { id: "ic", label: "IC" },
  { id: "expense", label: "AC" },
  { id: "approvals", label: "Hồ sơ & Trình duyệt" },
  { id: "close", label: "Tiền & Quyết toán" },
] as const;

export type CostFlowTabId = typeof COSTFLOW_BUSINESS_TABS[number]["id"] | "settings";
const ids = new Set<string>([...COSTFLOW_BUSINESS_TABS.map(tab => tab.id), "settings"]);
export function resolveCostFlowTab(value: string | null | undefined): CostFlowTabId | null {
  if (value === "requests") return "approvals";
  return value && ids.has(value) ? value as CostFlowTabId : null;
}

export function permittedCostFlowTab(value: string | null | undefined, scope: { fullAccess: boolean; isAdmin: boolean; requestAnchor: boolean }): CostFlowTabId {
  if (scope.requestAnchor || !scope.fullAccess) return "approvals";
  const resolved = resolveCostFlowTab(value);
  return resolved === "settings" && !scope.isAdmin ? "overview" : resolved ?? "overview";
}
