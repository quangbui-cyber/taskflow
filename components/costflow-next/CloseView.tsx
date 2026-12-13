"use client";

import dynamic from "next/dynamic";
import type { CostFlowCloseSubTab, Finance } from "@/components/CostFlowPanel";
import { exactMoney, shortMoney } from "./format";

const SettlementPanel = dynamic(() => import("@/components/SettlementPanel"));
const CustomerAcceptanceExport = dynamic(
  () => import("@/components/costflow/customer/CustomerAcceptanceExport"),
);
const CustomerLiquidationPanel = dynamic(
  () => import("@/components/costflow/customer/CustomerLiquidationPanel"),
);

type Props = {
  finance: Finance;
  user: { id: string; role: string };
  canCreate: boolean;
  subTab: CostFlowCloseSubTab;
  onSubTabChange: (sub: CostFlowCloseSubTab) => void;
};

export default function CloseView({ finance, user, canCreate, subTab, onSubTabChange }: Props) {
  const { receivable } = finance.customerAccounting;
  const collected = Number(receivable.collectedGross ?? 0);
  const target = Number(receivable.targetGross ?? 0);
  const outstanding = Number(receivable.outstandingGross ?? 0);

  return (
    <div>
      <div className="cfn-switch-bar">
        <div className="cfn-switch" role="tablist" aria-label="Phân mục quyết toán">
          {(
            [
              { id: "settlement", label: "Close Job & Sổ quỹ" },
              { id: "acceptance", label: "Nghiệm thu (≤ 2 ngày)" },
              { id: "liquidation", label: "Thanh lý & Thu KH (≤ 7 ngày)" },
            ] as const
          ).map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={subTab === item.id}
              onClick={() => onSubTabChange(item.id)}
              className={`cfn-switch-btn ${subTab === item.id ? "is-active" : ""}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Calm 1-line summary matching PlanView & SpendingView */}
      <div className="cfn-summary-line">
        <span>
          Trạng thái:{" "}
          <strong>{finance.data.closed ? "Đã đóng tài chính" : "Đang mở"}</strong>
        </span>
        <span>
          Đã thu khách:{" "}
          <strong title={exactMoney(collected)}>{shortMoney(collected)}</strong>
          {target > 0 && (
            <span className="text-[#9ca3af]" title={exactMoney(target)}>
              {" "}/ {shortMoney(target)}
            </span>
          )}
        </span>
        <span>
          Còn phải thu:{" "}
          <strong
            className={outstanding > 0 ? "text-[#d97706]" : "text-[#059669]"}
            title={exactMoney(outstanding)}
          >
            {shortMoney(outstanding)}
          </strong>
        </span>
        <span className="text-xs text-[#9ca3af]">Hạn Close Job: ≤ 30 ngày sau event</span>
      </div>

      <div className="cfn-flat-host cfn-close-host">
        {subTab === "settlement" && <SettlementPanel finance={finance} user={user} canCreate={canCreate} />}
        {subTab === "acceptance" && (
          <CustomerAcceptanceExport finance={finance} canManage={finance.canManageCustomerAccounting} />
        )}
        {subTab === "liquidation" && (
          <CustomerLiquidationPanel finance={finance} canManage={finance.canManageCustomerAccounting} />
        )}
      </div>
    </div>
  );
}
