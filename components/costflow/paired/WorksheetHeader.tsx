"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Plus, ChevronsDownUp, ChevronsUpDown, Paperclip, Split } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { displayMoney } from "@/lib/costflow/money";
import type { Quotation } from "@/lib/costflow/types";
import { PairedInsertMenu } from "./WorksheetHelpers";

export interface WorksheetHeaderProps {
  mode: "quote" | "paired" | "ic";
  title: string;
  source?: Quotation;
  clientId: string;
  clientName?: string;
  targetRevenue?: number;
  embedded?: boolean;
  versionAction?: ReactNode;
  roundTripAction?: ReactNode;
  pending: boolean;
  locked: boolean;
  viewFilter: "ALL" | "SELL" | "BUY";
  onViewFilterChange: (filter: "ALL" | "SELL" | "BUY") => void;
  visibleRowsCount: number;
  totalRowsCount: number;
  groupRowsCount: number;
  selectedCount: number;
  globalEvidenceCount: number;
  projectId: string;
  onCollapseGroups: () => void;
  onExpandAll: () => void;
  onAddRow: (rowType: "GROUP" | "ITEM") => void;
  onOpenEvidenceTargets: (targets: string[]) => void;
  onOpenGlobalEvidence: () => void;
  onOpenSettings: () => void;
  onOpenIcStructure?: () => void;
  onFinalize: () => void;
  onBack: () => void;
}

export default function WorksheetHeader({
  mode,
  title,
  source,
  clientName,
  targetRevenue,
  embedded = false,
  versionAction,
  roundTripAction,
  pending,
  locked,
  viewFilter,
  onViewFilterChange,
  visibleRowsCount,
  totalRowsCount,
  groupRowsCount,
  selectedCount,
  globalEvidenceCount,
  projectId,
  onCollapseGroups,
  onExpandAll,
  onAddRow,
  onOpenEvidenceTargets,
  onOpenGlobalEvidence,
  onOpenSettings,
  onOpenIcStructure,
  onFinalize
}: WorksheetHeaderProps) {
  const [addOpen, setAddOpen] = useState(false);

  const isCollapsedAny = visibleRowsCount < totalRowsCount;

  return (
    <>
      {/* SECTION HEADING */}
      <div className="tf-section-heading tf-paired-workspace-heading">
        <div>
          {mode !== "paired" && (
            <div className="flex items-center gap-2">
              <p className="tf-paired-eyebrow">{mode === "quote" ? "Scope / Báo giá" : "IC từ báo giá"}</p>
            </div>
          )}
          <h2>{title || "Chưa đặt tên báo giá"}</h2>
          <p className="tf-ui-help mt-1">
            {mode === "ic"
              ? source
                ? `Báo giá nguồn: BG-${source.number} · ${source.title}`
                : "Chưa chọn báo giá nguồn"
              : `Khách hàng: ${clientName || "Chưa chọn khách hàng"}`}
            {targetRevenue ? ` · Doanh thu mục tiêu PO: ${displayMoney(String(targetRevenue))}` : ""}
          </p>
        </div>
        {embedded && mode === "quote" && source ? (
          <div className="tf-scope-version-actions" aria-label="Thao tác phiên bản báo giá">
            <Button variant="secondary" size="sm" disabled={pending} onClick={onOpenSettings}>
              Thiết lập báo giá
            </Button>
            <Link
              className="tf-button-secondary tf-button-size-sm"
              href={`/projects/${projectId}/costflow/quotations/${source.id}/print`}
            >
              Xuất báo giá
            </Link>
            <Link
              className="tf-button-secondary tf-button-size-sm"
              href={`/projects/${projectId}/costflow/quotations/${source.id}/ic`}
            >
              Lập IC từ Báo giá #{source.number}
            </Link>
            {versionAction}
            <details><summary>Thao tác báo giá</summary><Button variant="secondary" size="sm" disabled={pending} onClick={onFinalize}>Chốt phiên bản báo giá</Button></details>
          </div>
        ) : !embedded && (
          <div className="tf-scope-version-actions" aria-label="Thao tác worksheet">
            {roundTripAction}
            {mode !== "ic" && (
              <Button variant="secondary" size="sm" disabled={pending} onClick={onOpenSettings}>
                Thiết lập báo giá
              </Button>
            )}
          </div>
        )}
      </div>

      {/* WORKSHEET TOOLBAR — SIMPLIFIED FOCUS MODE */}
      <div className="tf-worksheet-toolbar">
        {/* Zone 1: View segmented control (mode paired) & Primary Actions */}
        <div className="tf-worksheet-toolbar-group">
          {mode === "paired" && (
            <div className="tf-worksheet-view-segmented" role="radiogroup" aria-label="Góc nhìn">
              <button
                type="button"
                className={`tf-worksheet-view-btn ${viewFilter === "ALL" ? "is-active" : ""}`}
                onClick={() => onViewFilterChange("ALL")}
              >
                Song song
              </button>
              <button
                type="button"
                className={`tf-worksheet-view-btn ${viewFilter === "SELL" ? "is-active" : ""}`}
                onClick={() => onViewFilterChange("SELL")}
              >
                Báo giá
              </button>
              <button
                type="button"
                className={`tf-worksheet-view-btn ${viewFilter === "BUY" ? "is-active" : ""}`}
                onClick={() => onViewFilterChange("BUY")}
              >
                Giá vốn IC
              </button>
            </div>
          )}

          {/* Zone 2: Add row action */}
          {mode !== "ic" && (
            <div className="tf-quotation-add-wrap tf-paired-add-wrap" data-paired-menu>
              <button
                type="button"
                className="tf-worksheet-btn-pill"
                aria-haspopup="menu"
                aria-expanded={addOpen}
                onClick={() => setAddOpen(v => !v)}
              >
                <Plus size={14} aria-hidden="true" /> Thêm
              </button>
              {addOpen && (
                <PairedInsertMenu
                  actions={[
                    {
                      label: "Thêm nhóm",
                      onSelect: () => {
                        onAddRow("GROUP");
                        setAddOpen(false);
                      }
                    },
                    {
                      label: "Thêm hạng mục",
                      onSelect: () => {
                        onAddRow("ITEM");
                        setAddOpen(false);
                      }
                    }
                  ]}
                />
              )}
            </div>
          )}

          {/* Single smart toggle for collapse/expand groups */}
          {groupRowsCount > 0 && (
            <button
              type="button"
              className="tf-worksheet-btn-pill"
              onClick={isCollapsedAny ? onExpandAll : onCollapseGroups}
              title={isCollapsedAny ? "Mở rộng toàn bộ các nhóm" : `Thu gọn ${groupRowsCount} nhóm`}
            >
              {isCollapsedAny ? (
                <>
                  <ChevronsUpDown size={14} aria-hidden="true" /> Mở rộng ({visibleRowsCount}/{totalRowsCount})
                </>
              ) : (
                <>
                  <ChevronsDownUp size={14} aria-hidden="true" /> Thu gọn
                </>
              )}
            </button>
          )}
        </div>

        {/* Right Zone: IC tools & selection actions */}
        <div className="tf-worksheet-toolbar-group tf-worksheet-toolbar-right">
          {selectedCount > 0 && mode !== "quote" && (
            <button
              type="button"
              className="tf-worksheet-btn-pill is-accent"
              disabled={locked}
              onClick={() => onOpenEvidenceTargets([])}
              title={`Gắn file minh chứng cho ${selectedCount} dòng đang chọn`}
            >
              <Paperclip size={14} aria-hidden="true" /> Gắn ({selectedCount})
            </button>
          )}
          {onOpenIcStructure && (
            <button
              type="button"
              className="tf-worksheet-btn-pill"
              disabled={pending}
              onClick={onOpenIcStructure}
              title="Tách 1 dòng IC ra nhiều NCC hoặc gộp nhiều dòng IC thành 1 gói"
            >
              <Split size={14} aria-hidden="true" /> Tách / gộp IC
            </button>
          )}
          {mode !== "quote" && (
            <button
              type="button"
              className="tf-worksheet-btn-pill"
              onClick={onOpenGlobalEvidence}
              title="Tài liệu minh chứng dùng chung cho toàn bộ IC"
            >
              <Paperclip size={14} aria-hidden="true" /> Minh chứng ({globalEvidenceCount})
            </button>
          )}
        </div>
      </div>
    </>
  );
}
