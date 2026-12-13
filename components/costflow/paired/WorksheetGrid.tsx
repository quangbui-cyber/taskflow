"use client";

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  Plus,
  ChevronDown,
  ChevronRight,
  Paperclip,
  GripVertical,
  Settings2,
  Copy,
  Trash2,
  MoreHorizontal
} from "lucide-react";
import { worksheetTargetCell } from "@/lib/ui/worksheetNavigation";
import { displayMoney } from "@/lib/costflow/money";
import { childrenOf, groupAmount } from "@/lib/costflow/pairedPricing";
import type { PairedRow } from "@/lib/costflow/types";
import { PairedPriceInput, calcRowMargin } from "./WorksheetHelpers";

export interface WorksheetGridProps {
  rows: PairedRow[];
  visibleRows: { row: PairedRow; depth: number }[];
  outlineById: Map<string, { numberLabel: string; role: string }>;
  mode: "quote" | "paired" | "ic";
  viewFilter: "ALL" | "SELL" | "BUY";
  locked: boolean;
  activeDetailId?: string | null;
  beneficiaryOptions: { id: string; name: string }[];
  selected: string[];
  onSelectAll: (checked: boolean) => void;
  onSelectRow: (id: string, checked: boolean) => void;
  collapsed: string[];
  onToggleCollapse: (id: string) => void;
  onOpenDetail: (id: string, target?: "general" | "buy") => void;
  onUpdate: (id: string, value: Partial<PairedRow>) => void;
  onSide: (row: PairedRow, scope: "sell" | "buy", field: string, value: string) => void;
  onAdd: (rowType: "GROUP" | "ITEM", parent?: string | null, after?: string) => void;
  onDuplicate: (id: string) => void;
  onRequestDelete: (id: string) => void;
  onCreateBeneficiaryClick: (itemId: string) => void;
  onOpenEvidence: (targets: string[]) => void;
  displayedTotals: {
    id: string;
    label: string;
    sell?: string;
    buy?: string;
    incompleteSell?: boolean;
    incompleteBuy?: boolean;
  }[];
  marginPercent: string | null;
  marginReady: boolean;
  estimatedMargin: { numerator: bigint; denominator: bigint };
  drop: { id: string; position: "before" | "inside" | "after" } | null;
  dragId: string | null;
  onDragOver: (e: DragEvent, id: string) => void;
  onPerformDrop: (e: DragEvent, target: PairedRow) => void;
  onDragStart: (id: string, e: DragEvent) => void;
  onDragEnd: () => void;
  focusNextPrice: (rowId: string, scope: "sell" | "buy") => void;
  focusNextCell: (rowId: string, col: string) => void;
}

export default function WorksheetGrid({
  rows,
  visibleRows,
  outlineById,
  mode,
  viewFilter,
  locked,
  activeDetailId,
  beneficiaryOptions,
  selected,
  onSelectAll,
  onSelectRow,
  collapsed,
  onToggleCollapse,
  onOpenDetail,
  onUpdate,
  onSide,
  onAdd,
  onDuplicate,
  onRequestDelete,
  onCreateBeneficiaryClick,
  onOpenEvidence,
  displayedTotals,
  marginPercent,
  marginReady,
  estimatedMargin,
  drop,
  onDragOver,
  onPerformDrop,
  onDragStart,
  onDragEnd,
  focusNextPrice,
  focusNextCell
}: WorksheetGridProps) {
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);

  useEffect(() => {
    if (!rowMenuId) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-paired-menu]")) {
        setRowMenuId(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setRowMenuId(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [rowMenuId]);

  const handleGridKeyDown = (event: ReactKeyboardEvent<HTMLTableSectionElement>) => {
    if (event.nativeEvent.isComposing) return;
    const cell = (event.target as HTMLElement | null)?.closest<HTMLInputElement | HTMLSelectElement>(
      "[data-grid-row][data-grid-col]"
    );
    if (!cell || !tbodyRef.current) return;

    const rowId = cell.dataset.gridRow!;
    const col = cell.dataset.gridCol!;
    const isSelect = cell.tagName === "SELECT";

    const getEditableCells = () =>
      Array.from(
        tbodyRef.current!.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
          "[data-grid-row][data-grid-col]:not(:disabled)"
        )
      );

    const focusTarget = (target: HTMLInputElement | HTMLSelectElement | undefined) => {
      if (!target) return false;
      target.focus();
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (target.tagName === "INPUT" && target.dataset.gridCol !== "name") {
        (target as HTMLInputElement).select();
      }
      return true;
    };

    const moveVertical = (delta: 1 | -1) => {
      const colCells = getEditableCells().filter(el => el.dataset.gridCol === col);
      const index = colCells.indexOf(cell);
      if (index < 0) return false;
      return focusTarget(colCells[index + delta]);
    };

    const moveHorizontal = (delta: 1 | -1, wrapRows: boolean) => {
      const cells = wrapRows
        ? getEditableCells()
        : getEditableCells().filter(el => el.dataset.gridRow === rowId);
      const index = cells.indexOf(cell);
      if (index < 0) return false;
      return focusTarget(cells[index + delta]);
    };

    if (event.key === "Tab") {
      if (moveHorizontal(event.shiftKey ? -1 : 1, true)) {
        event.preventDefault();
      }
      return;
    }

    if (event.key === "Enter") {
      if ((event.ctrlKey || event.metaKey) && mode !== "ic") {
        event.preventDefault();
        const currentRow = rows.find(r => r.itemId === rowId);
        if (currentRow?.rowType === "GROUP") {
          onAdd("ITEM", currentRow.itemId);
        } else {
          onAdd("ITEM", currentRow?.parentItemId ?? null, rowId);
        }
        return;
      }
      if (!isSelect) {
        event.preventDefault();
        moveVertical(event.shiftKey ? -1 : 1);
      }
      return;
    }

    if (event.key === "ArrowDown" && (!isSelect || event.altKey)) {
      event.preventDefault();
      moveVertical(1);
      return;
    }

    if (event.key === "ArrowUp" && (!isSelect || event.altKey)) {
      event.preventDefault();
      moveVertical(-1);
      return;
    }

    if (event.key === "ArrowRight") {
      if (isSelect) {
        if (event.altKey || event.ctrlKey) {
          event.preventDefault();
          moveHorizontal(1, false);
        }
        return;
      }
      const input = cell as HTMLInputElement;
      const atEnd =
        input.selectionStart === null ||
        (input.selectionStart === input.value.length && input.selectionEnd === input.value.length);
      if (event.altKey || event.ctrlKey || atEnd) {
        if (moveHorizontal(1, false)) event.preventDefault();
      }
      return;
    }

    if (event.key === "ArrowLeft") {
      if (isSelect) {
        if (event.altKey || event.ctrlKey) {
          event.preventDefault();
          moveHorizontal(-1, false);
        }
        return;
      }
      const input = cell as HTMLInputElement;
      const atStart =
        input.selectionStart === null || (input.selectionStart === 0 && input.selectionEnd === 0);
      if (event.altKey || event.ctrlKey || atStart) {
        if (moveHorizontal(-1, false)) event.preventDefault();
      }
      return;
    }

    if (event.key === "Escape") {
      cell.blur();
    }
  };

  const showMarginCol = (mode === "paired" && viewFilter === "ALL") || mode === "ic";
  const totalColSpan =
    4 +
    (viewFilter !== "BUY" ? 4 : 0) +
    (viewFilter === "BUY" ? 3 : 0) +
    (viewFilter !== "SELL" ? (mode === "ic" ? 3 : 2) : 0) +
    (showMarginCol ? 1 : 0);

  const vendorNameById = new Map(beneficiaryOptions.map(b => [b.id, b.name]));

  const tableRef = useRef<HTMLTableElement>(null);
  const activeCell = useRef<HTMLTableCellElement | null>(null);
  const editingCell = useRef<HTMLTableCellElement | null>(null);
  const editSnapshot = useRef<{ row: PairedRow; scope: "sell" | "buy"; field: string } | null>(null);
  const controls = (cell: Element) => Array.from(cell.querySelectorAll<HTMLElement>("input,button,select,textarea,a[href]")).filter(el => !el.matches(":disabled") && el.getClientRects().length > 0);
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    const cells = Array.from(table.querySelectorAll<HTMLTableCellElement>("th,td")).filter(cell => cell.getClientRects().length > 0 && !cell.closest("dialog"));
    if (!activeCell.current?.isConnected) activeCell.current = cells[0] ?? null;
    for (const cell of cells) {
      cell.tabIndex = cell === activeCell.current ? 0 : -1;
      for (const control of controls(cell)) control.tabIndex = editingCell.current === cell ? 0 : -1;
    }
  });
  const beginEdit = (cell: HTMLTableCellElement, target: HTMLElement) => {
    editingCell.current = cell;
    const rowId = cell.closest("tr")?.getAttribute("data-worksheet-row");
    const row = rows.find(row => row.itemId === rowId);
    const label = target.getAttribute("aria-label") ?? "";
    const scope = target.getAttribute("data-price-scope") ?? (label.includes("bán") ? "sell" : null);
    const field = target.hasAttribute("data-price-row") ? "unitPrice" : label.startsWith("ĐVT bán") ? "unit" : label.startsWith("Số lượng bán") ? "quantity" : null;
    editSnapshot.current = row && field && (scope === "sell" || scope === "buy") ? { row: structuredClone(row), scope, field } : null;
    for (const control of controls(cell)) control.tabIndex = 0;
  };
  const navigate = (event: ReactKeyboardEvent<HTMLTableElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    if (target.closest("dialog,[role=menu]")) return;
    const cell = target.closest<HTMLTableCellElement>("td,th");
    if (!cell) return;
    if (target !== cell) {
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        const saved = editSnapshot.current;
        if (saved) onSide(saved.row, saved.scope, saved.field, String(saved.row[saved.scope][saved.field as keyof typeof saved.row.sell] ?? ""));
        editingCell.current = null; editSnapshot.current = null;
        for (const control of controls(cell)) control.tabIndex = -1;
        cell.focus();
      }
      return; // Text editing, paste and input caret keys keep their native behavior.
    }
    if (event.key === "Enter" || event.key === "F2") {
      const first = controls(cell)[0];
      if (first) { event.preventDefault(); event.stopPropagation(); beginEdit(cell, first); first.focus(); }
      return;
    }
    const visible = Array.from(tableRef.current!.rows).map(row => Array.from(row.cells).filter(cell => cell.getClientRects().length > 0)).filter(row => row.length > 0);
    const rowIndex = visible.findIndex(row => row.includes(cell));
    const next = worksheetTargetCell(visible.map(row => row.length), rowIndex, visible[rowIndex]?.indexOf(cell) ?? 0, event.key);
    if (!next) return;
    event.preventDefault(); event.stopPropagation();
    if (activeCell.current) activeCell.current.tabIndex = -1;
    activeCell.current = visible[next.row][next.column]; activeCell.current.tabIndex = 0; editingCell.current = null;
    activeCell.current.focus();
  };


  return (
    <div className="tf-worksheet-table-container">
      <p className="sr-only" id="worksheet-keyboard-help">Dùng phím mũi tên để chuyển ô, Enter để thao tác hoặc nhập, Escape để hủy sửa ô. Khi đang nhập, Tab hoặc Enter sang ô nhập kế tiếp, Ctrl+Enter thêm dòng. Tab ở ô chưa sửa để rời bảng.</p>
      <table ref={tableRef} aria-describedby="worksheet-keyboard-help" onBlurCapture={event => { const cell = editingCell.current; if (cell && (!(event.relatedTarget instanceof Node) || !cell.contains(event.relatedTarget))) { for (const control of controls(cell)) control.tabIndex = -1; editingCell.current = null; editSnapshot.current = null; } }} onKeyDownCapture={navigate} onFocusCapture={event => { const target = event.target as HTMLElement; if (target.closest("dialog")) return; const cell = target.closest<HTMLTableCellElement>("td,th"); if (!cell) return; if (activeCell.current && activeCell.current !== cell) activeCell.current.tabIndex = -1; if (editingCell.current && editingCell.current !== cell) { for (const control of controls(editingCell.current)) control.tabIndex = -1; editingCell.current = null; editSnapshot.current = null; } activeCell.current = cell; cell.tabIndex = 0; if (target !== cell && editingCell.current !== cell) beginEdit(cell,target); }} className="w-full border-collapse text-sm tf-quotation-hierarchy-table">
        <caption className="sr-only">Bảng tính Báo giá và IC song song</caption>
        <thead>
          <tr className="text-xs font-semibold text-[var(--color-brand-900)] bg-[var(--primary)] border-b border-[var(--border-strong)]">
            <th scope="col" className="p-2 text-center w-11">
              <label className="inline-flex items-center cursor-pointer" title="Chọn tất cả">
                <input
                  type="checkbox"
                  aria-label="Chọn tất cả các dòng"
                  checked={rows.length > 0 && selected.length === rows.length}
                  onChange={e => onSelectAll(e.target.checked)}
                  className="rounded border-[var(--border)] text-[var(--primary)] focus:ring-[var(--focus-ring)] h-3.5 w-3.5"
                />
              </label>
            </th>
            <th scope="col" className="p-2 text-center w-11">STT</th>
            <th scope="col" className="p-2 text-left min-w-[260px]">Hạng mục & Mô tả chi tiết</th>

            {/* Sell Columns */}
            {viewFilter !== "BUY" && (
              <>
                <th scope="col" className="p-2 text-center w-20 border-l border-[var(--border)]">ĐVT</th>
                <th scope="col" className="p-2 text-center w-16">SL</th>
                <th scope="col" className="p-2 text-right w-28">Đơn giá bán</th>
                <th scope="col" className="p-2 text-right w-32 font-bold">Thành tiền bán</th>
              </>
            )}

            {/* Buy-only context columns (ĐVT mua, SL mua, Nhà cung cấp) */}
            {viewFilter === "BUY" && (
              <>
                <th scope="col" className="p-2 text-center w-20 border-l border-[var(--border)]">ĐVT mua</th>
                <th scope="col" className="p-2 text-center w-16">SL mua</th>
                <th scope="col" className="p-2 text-left w-40">Nhà cung cấp</th>
              </>
            )}

            {/* Buy Columns */}
            {viewFilter !== "SELL" && (
              <>
                <th
                  scope="col"
                  className={`p-2 text-right w-28 ${viewFilter !== "BUY" ? "border-l border-[var(--border)]" : ""}`}
                >
                  {mode === "ic" ? "Đơn giá vốn" : "Giá vốn"}
                </th>
                <th scope="col" className="p-2 text-right w-32 font-bold whitespace-nowrap">
                  Thành tiền IC
                </th>
                {mode === "ic" && (
                  <th scope="col" className="p-2 text-center w-24 whitespace-nowrap">
                    Minh chứng
                  </th>
                )}
              </>
            )}

            {/* Margin Column */}
            {showMarginCol && (
              <th scope="col" className="p-2 text-right w-24 border-l border-[var(--border)] whitespace-nowrap">
                Tỷ suất dự toán (%)
              </th>
            )}

            <th scope="col" className="p-2 text-center w-14 border-l border-[var(--border)] whitespace-nowrap">
              Chi tiết
            </th>
          </tr>
        </thead>
        <tbody ref={tbodyRef} onKeyDown={handleGridKeyDown}>
          {visibleRows.length === 0 && (
            <tr>
              <td
                colSpan={totalColSpan}
                className="p-8 text-center text-xs text-[var(--text-secondary)] bg-[var(--surface)]"
              >
                Chưa có hạng mục nào trong bảng tính. Bấm &ldquo;Thêm dòng&rdquo; để bắt đầu lập báo giá.
              </td>
            </tr>
          )}
          {visibleRows.map(({ row }, i) => {
            const group = childrenOf(rows, row.itemId).length > 0;
            const structuralGroup = row.rowType === "GROUP";
            const outlineEntry = outlineById.get(row.itemId);
            const numberLabel = outlineEntry?.numberLabel ?? "";
            const role = outlineEntry?.role ?? (structuralGroup ? "GROUP" : "ITEM");
            const sellAmount = groupAmount(rows, row, "sell")?.net;
            const buyAmount = groupAmount(rows, row, "buy")?.net;
            const collapsedRow = collapsed.includes(row.itemId);
            const rowMargin = calcRowMargin(groupAmount(rows, row, "sell"), groupAmount(rows, row, "buy"));
            const isActiveDetail = activeDetailId === row.itemId;

            // ==========================================
            // CASE 1: GROUP LEVEL 1 (A, B, C...)
            // ==========================================
            if (structuralGroup) {
              const isChecked = selected.includes(row.itemId);
              return (
                <tr
                  key={row.itemId}
                  data-worksheet-row={row.itemId}
                  className={`bg-[var(--primary-soft)] font-bold border-t-2 border-[var(--color-brand-300)] border-b border-[var(--border)] group hover:bg-[var(--color-brand-100)] transition-colors ${
                    isActiveDetail ? "tf-worksheet-row-active" : ""
                  }`}
                  data-drop-position={drop?.id === row.itemId ? drop.position : undefined}
                  onDragOver={event => onDragOver(event, row.itemId)}
                  onDrop={event => onPerformDrop(event, row)}
                >
                  <td className="p-1 text-center w-11">
                    <div className="flex items-center justify-center gap-0.5">
                      <button
                        type="button"
                        className="p-0.5 rounded text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] cursor-grab active:cursor-grabbing transition-opacity opacity-0 group-hover:opacity-100 focus:opacity-100"
                        draggable={!locked && mode !== "ic"}
                        onDragStart={event => onDragStart(row.itemId, event)}
                        onDragEnd={onDragEnd}
                        title="Kéo để sắp xếp nhóm"
                        aria-label={`Kéo để sắp xếp nhóm ${row.name || numberLabel}`}
                      >
                        <GripVertical size={13} aria-hidden="true" />
                      </button>
                      <label className="inline-flex items-center cursor-pointer p-0.5">
                        <input
                          type="checkbox"
                          disabled={locked}
                          checked={isChecked}
                          onChange={e => onSelectRow(row.itemId, e.target.checked)}
                          className={`rounded border-[var(--border)] text-[var(--primary)] focus:ring-[var(--focus-ring)] h-3.5 w-3.5 transition-opacity ${
                            isChecked ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                          }`}
                        />
                      </label>
                    </div>
                  </td>
                  <td className="p-2 text-center text-xs font-mono font-bold text-[var(--color-brand-900)]">
                    <span className="tf-worksheet-outline-badge tf-worksheet-outline-level-1">{numberLabel}</span>
                  </td>
                  <td className="p-1.5">
                    <div className="w-full min-w-0">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          className="p-1 hover:bg-[var(--surface-muted)] rounded text-[var(--foreground)] shrink-0"
                          aria-label={(collapsedRow ? "Mở rộng nhóm " : "Thu gọn nhóm ") + row.name}
                          onClick={() => onToggleCollapse(row.itemId)}
                        >
                          {collapsedRow ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                        </button>
                        {mode === "ic" ? (
                          <button
                            type="button"
                            className="font-bold text-[var(--foreground)] text-sm hover:underline text-left uppercase"
                            onClick={() => onOpenDetail(row.itemId)}
                          >
                            {row.name || "Tên nhóm…"}
                          </button>
                        ) : (
                          <input
                            type="text"
                            data-item-id={row.itemId}
                            data-grid-row={row.itemId}
                            data-grid-col="name"
                            data-cell-row={row.itemId}
                            data-cell-col="name"
                            aria-label={`Tên nhóm ${numberLabel || i + 1}`}
                            value={row.name}
                            placeholder="Nhập tên nhóm…"
                            className="tf-worksheet-inline-name font-bold uppercase text-sm text-[var(--foreground)] w-full min-w-0 py-1 px-1.5 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors"
                            onChange={e => onUpdate(row.itemId, { name: e.target.value })}
                          />
                        )}
                      </div>
                      {row.description && (
                        <div className="text-xs text-[var(--text-secondary)] italic font-normal pl-7 pr-1.5 w-full whitespace-normal break-words leading-snug">
                          {row.description}
                        </div>
                      )}
                    </div>
                  </td>

                  {/* Sell Columns */}
                  {viewFilter !== "BUY" && (
                    <>
                      <td className="p-2 text-center text-xs text-[var(--muted)] border-l border-[var(--border)]">—</td>
                      <td className="p-2 text-center text-xs text-[var(--muted)]">—</td>
                      <td className="p-2 text-right text-xs text-[var(--muted)]">—</td>
                      <td className="p-2 text-right font-bold text-[var(--foreground)] whitespace-nowrap tabular-nums">
                        {sellAmount === undefined ? "—" : displayMoney(sellAmount)}
                      </td>
                    </>
                  )}

                  {/* Buy-only context columns */}
                  {viewFilter === "BUY" && (
                    <>
                      <td className="p-2 text-center text-xs text-[var(--muted)] border-l border-[var(--border)]">—</td>
                      <td className="p-2 text-center text-xs text-[var(--muted)]">—</td>
                      <td className="p-2 text-left text-xs text-[var(--muted)]">—</td>
                    </>
                  )}

                  {/* Buy Columns */}
                  {viewFilter !== "SELL" && (
                    <>
                      <td className={`p-2 text-right text-xs text-[var(--muted)] ${viewFilter !== "BUY" ? "border-l border-[var(--border)]" : ""}`}>—</td>
                      <td className="p-2 text-right font-bold text-[var(--foreground)] whitespace-nowrap tabular-nums">
                        {buyAmount === undefined ? "—" : displayMoney(buyAmount)}
                      </td>
                      {mode === "ic" && <td className="p-2 text-center text-xs text-[var(--muted)]">—</td>}
                    </>
                  )}

                  {/* Margin Group Indicator */}
                  {showMarginCol && (
                    <td className="p-2 text-right font-mono text-xs border-l border-[var(--border)] whitespace-nowrap">
                      {rowMargin && rowMargin.hasData ? (
                        <span
                          className={`tf-worksheet-margin-badge ${
                            rowMargin.percentNum >= 30
                              ? "is-high"
                              : rowMargin.percentNum >= 15
                              ? "is-medium"
                              : "is-low"
                          }`}
                        >
                          {rowMargin.percentDisplay}
                        </span>
                      ) : (
                        <span className="text-[var(--muted)]">—</span>
                      )}
                    </td>
                  )}

                  <td className="p-1 text-center border-l border-[var(--border)]">
                    <div className="inline-flex items-center justify-center gap-0.5 relative" data-paired-menu>
                      <button
                        type="button"
                        onClick={() => onOpenDetail(row.itemId)}
                        className="p-1 text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] rounded transition-colors opacity-60 group-hover:opacity-100 focus:opacity-100"
                        title="Thiết lập nhóm"
                        aria-label="Thiết lập nhóm"
                      >
                        <Settings2 size={14} aria-hidden="true" />
                      </button>
                      {mode !== "ic" && (
                        <>
                          <button
                            type="button"
                            onClick={() => setRowMenuId(rowMenuId === row.itemId ? null : row.itemId)}
                            className={`p-1 rounded text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] transition-opacity ${
                              rowMenuId === row.itemId ? "opacity-100 bg-[var(--surface-muted)]" : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                            }`}
                            title="Thao tác nhóm"
                            aria-label={`Thao tác nhóm ${row.name || numberLabel}`}
                            aria-haspopup="menu"
                            aria-expanded={rowMenuId === row.itemId}
                          >
                            <MoreHorizontal size={14} aria-hidden="true" />
                          </button>
                          {rowMenuId === row.itemId && (
                            <div className="absolute right-0 top-full mt-1 z-50 bg-[var(--surface)] border border-[var(--border)] rounded-md shadow-lg py-1 min-w-[195px] text-left text-xs whitespace-nowrap" role="menu">
                              <button
                                type="button"
                                role="menuitem"
                                className="w-full text-left px-3 py-1.5 text-[var(--foreground)] hover:bg-[var(--surface-soft)] flex items-center gap-2"
                                onClick={() => {
                                  onAdd("ITEM", row.itemId);
                                  setRowMenuId(null);
                                }}
                              >
                                <Plus size={13} className="text-[var(--muted)]" aria-hidden="true" /> Thêm hạng mục trong nhóm
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="w-full text-left px-3 py-1.5 text-[var(--foreground)] hover:bg-[var(--surface-soft)] flex items-center gap-2"
                                onClick={() => {
                                  onAdd("GROUP", null, row.itemId);
                                  setRowMenuId(null);
                                }}
                              >
                                <Plus size={13} className="text-[var(--muted)]" aria-hidden="true" /> Thêm nhóm bên dưới
                              </button>
                              <div className="my-1 border-t border-[var(--border)]" />
                              <button
                                type="button"
                                role="menuitem"
                                className="w-full text-left px-3 py-1.5 text-[#dc2626] hover:bg-rose-50 flex items-center gap-2"
                                onClick={() => {
                                  onRequestDelete(row.itemId);
                                  setRowMenuId(null);
                                }}
                              >
                                <Trash2 size={13} aria-hidden="true" /> Xóa nhóm
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            }

            // ==========================================
            // CASE 2: ITEM WITH CHILDREN (LEVEL 2)
            // ==========================================
            if (group) {
              const isPackagePriced = row.pricingMode === "PACKAGE" && !row.saleRemoved;
              const isChecked = selected.includes(row.itemId);
              return (
                <tr
                  key={row.itemId}
                  data-worksheet-row={row.itemId}
                  className={`bg-[var(--surface-soft)] font-semibold border-t border-[var(--border)] hover:bg-[var(--surface-muted)] group transition-colors ${
                    isActiveDetail ? "tf-worksheet-row-active" : ""
                  }`}
                  data-drop-position={drop?.id === row.itemId ? drop.position : undefined}
                  onDragOver={event => onDragOver(event, row.itemId)}
                  onDrop={event => onPerformDrop(event, row)}
                >
                  <td className="p-1 text-center w-11">
                    <div className="flex items-center justify-center gap-0.5">
                      <button
                        type="button"
                        className="p-0.5 rounded text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] cursor-grab active:cursor-grabbing transition-opacity opacity-0 group-hover:opacity-100 focus:opacity-100"
                        draggable={!locked && mode !== "ic"}
                        onDragStart={event => onDragStart(row.itemId, event)}
                        onDragEnd={onDragEnd}
                        title="Kéo để sắp xếp hạng mục"
                        aria-label={`Kéo để sắp xếp ${row.name || numberLabel}`}
                      >
                        <GripVertical size={13} aria-hidden="true" />
                      </button>
                      <label className="inline-flex items-center cursor-pointer p-0.5">
                        <input
                          type="checkbox"
                          disabled={locked}
                          checked={isChecked}
                          onChange={e => onSelectRow(row.itemId, e.target.checked)}
                          className={`rounded border-[var(--border)] text-[var(--primary)] focus:ring-[var(--focus-ring)] h-3.5 w-3.5 transition-opacity ${
                            isChecked ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                          }`}
                        />
                      </label>
                    </div>
                  </td>
                  <td className="p-2 text-center text-xs font-mono font-semibold text-[var(--foreground)]">
                    <span className="tf-worksheet-outline-badge tf-worksheet-outline-level-2">{numberLabel}</span>
                  </td>
                  <td className="p-1.5">
                    <div className="w-full min-w-0" style={{ paddingLeft: "16px" }}>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          className="p-1 hover:bg-[var(--surface-muted)] rounded text-[var(--foreground)] shrink-0"
                          aria-label={(collapsedRow ? "Mở rộng " : "Thu gọn ") + row.name}
                          onClick={() => onToggleCollapse(row.itemId)}
                        >
                          {collapsedRow ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                        </button>
                        {mode === "ic" ? (
                          <button
                            type="button"
                            className="font-semibold text-[var(--foreground)] text-sm hover:underline text-left"
                            onClick={() => onOpenDetail(row.itemId)}
                          >
                            {row.name || "Tên hạng mục…"}
                          </button>
                        ) : (
                          <input
                            type="text"
                            data-item-id={row.itemId}
                            data-grid-row={row.itemId}
                            data-grid-col="name"
                            data-cell-row={row.itemId}
                            data-cell-col="name"
                            aria-label={`Tên hạng mục ${numberLabel || i + 1}`}
                            value={row.name}
                            placeholder="Nhập tên hạng mục…"
                            className="tf-worksheet-inline-name font-semibold text-sm text-[var(--foreground)] w-full min-w-0 py-1 px-1.5 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors"
                            onChange={e => onUpdate(row.itemId, { name: e.target.value })}
                          />
                        )}
                        {row.pricingMode === "PACKAGE" && (
                          <span className="text-xs font-medium text-[var(--info)] bg-[var(--info-soft)] rounded px-1.5 py-0.5 shrink-0">
                            Gói
                          </span>
                        )}
                      </div>
                      {row.description && (
                        <div className="text-xs text-[var(--text-secondary)] font-normal pl-7 pr-1.5 w-full whitespace-normal break-words leading-snug">
                          {row.description}
                        </div>
                      )}
                    </div>
                  </td>

                  {/* Sell Columns (editable when pricingMode === PACKAGE) */}
                  {viewFilter !== "BUY" && (
                    <>
                      {isPackagePriced ? (
                        <>
                          <td className="p-1 border-l border-[var(--border)] text-center text-xs">
                            <input
                              aria-label={"ĐVT bán " + (i + 1)}
                              data-grid-row={row.itemId}
                              data-grid-col="sell-unit"
                              data-cell-row={row.itemId}
                              data-cell-col="sell-unit"
                              value={row.sell.unit}
                              disabled={mode === "ic"}
                              placeholder="Gói"
                              className="w-full text-center text-xs py-1 px-1 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors"
                              onChange={e => onSide(row, "sell", "unit", e.target.value)}
                            />
                          </td>
                          <td className="p-1 text-center text-xs">
                            <input
                              aria-label={"Số lượng bán " + (i + 1)}
                              data-grid-row={row.itemId}
                              data-grid-col="sell-qty"
                              data-cell-row={row.itemId}
                              data-cell-col="sell-qty"
                              inputMode="decimal"
                              value={row.sell.quantity}
                              disabled={mode === "ic"}
                              placeholder="1"
                              className="w-full text-center text-xs py-1 px-1 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors tabular-nums"
                              onChange={e => onSide(row, "sell", "quantity", e.target.value)}
                            />
                          </td>
                          <td className="p-1 text-right">
                            <div className="w-28 ml-auto flex items-center justify-end gap-1">
                              <PairedPriceInput
                                label={"Đơn giá bán " + (i + 1)}
                                value={row.sell.unitPrice}
                                disabled={mode === "ic"}
                                rowId={row.itemId}
                                scope="sell"
                                onChange={val => onSide(row, "sell", "unitPrice", val)}
                              />
                            </div>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="p-2 text-center text-xs text-[var(--muted)] border-l border-[var(--border)]">—</td>
                          <td className="p-2 text-center text-xs text-[var(--muted)]">—</td>
                          <td className="p-2 text-right text-xs text-[var(--muted)]">—</td>
                        </>
                      )}
                      <td className="p-2 text-right font-bold text-[var(--foreground)] whitespace-nowrap tabular-nums">
                        {sellAmount === undefined ? "—" : displayMoney(sellAmount)}
                      </td>
                    </>
                  )}

                  {/* Buy-only context columns */}
                  {viewFilter === "BUY" && (
                    <>
                      <td className="p-2 text-center text-xs text-[var(--muted)] border-l border-[var(--border)]">—</td>
                      <td className="p-2 text-center text-xs text-[var(--muted)]">—</td>
                      <td className="p-2 text-left text-xs text-[var(--muted)]">—</td>
                    </>
                  )}

                  {/* Buy Columns */}
                  {viewFilter !== "SELL" && (
                    <>
                      <td className={`p-2 text-right text-xs text-[var(--muted)] ${viewFilter !== "BUY" ? "border-l border-[var(--border)]" : ""}`}>—</td>
                      <td className="p-2 text-right font-bold text-[var(--foreground)] whitespace-nowrap tabular-nums">
                        {buyAmount === undefined ? "—" : displayMoney(buyAmount)}
                      </td>
                      {mode === "ic" && <td className="p-2 text-center text-xs text-[var(--muted)]">—</td>}
                    </>
                  )}

                  {/* Margin Item Indicator */}
                  {showMarginCol && (
                    <td className="p-2 text-right font-mono text-xs border-l border-[var(--border)] whitespace-nowrap">
                      {rowMargin && rowMargin.hasData ? (
                        <span
                          className={`tf-worksheet-margin-badge ${
                            rowMargin.percentNum >= 30
                              ? "is-high"
                              : rowMargin.percentNum >= 15
                              ? "is-medium"
                              : "is-low"
                          }`}
                        >
                          {rowMargin.percentDisplay}
                        </span>
                      ) : (
                        <span className="text-[var(--muted)]">—</span>
                      )}
                    </td>
                  )}

                  <td className="p-1 text-center border-l border-[var(--border)]">
                    <div className="inline-flex items-center justify-center gap-0.5 relative" data-paired-menu>
                      <button
                        type="button"
                        onClick={() => onOpenDetail(row.itemId)}
                        className="p-1 text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] rounded transition-colors opacity-60 group-hover:opacity-100 focus:opacity-100"
                        title={`Mở chi tiết ${row.name || ""}`}
                        aria-label={`Mở chi tiết ${row.name || ""}`}
                      >
                        <Settings2 size={14} aria-hidden="true" />
                      </button>
                      {mode !== "ic" && (
                        <>
                          <button
                            type="button"
                            onClick={() => setRowMenuId(rowMenuId === row.itemId ? null : row.itemId)}
                            className={`p-1 rounded text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] transition-opacity ${
                              rowMenuId === row.itemId ? "opacity-100 bg-[var(--surface-muted)]" : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                            }`}
                            title="Thao tác hạng mục"
                            aria-label={`Thao tác ${row.name || numberLabel}`}
                            aria-haspopup="menu"
                            aria-expanded={rowMenuId === row.itemId}
                          >
                            <MoreHorizontal size={14} aria-hidden="true" />
                          </button>
                          {rowMenuId === row.itemId && (
                            <div className="absolute right-0 top-full mt-1 z-50 bg-[var(--surface)] border border-[var(--border)] rounded-md shadow-lg py-1 min-w-[195px] text-left text-xs whitespace-nowrap" role="menu">
                              <button
                                type="button"
                                role="menuitem"
                                className="w-full text-left px-3 py-1.5 text-[var(--foreground)] hover:bg-[var(--surface-soft)] flex items-center gap-2"
                                onClick={() => {
                                  onAdd("ITEM", row.itemId);
                                  setRowMenuId(null);
                                }}
                              >
                                <Plus size={13} className="text-[var(--muted)]" aria-hidden="true" /> Thêm chi tiết con
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="w-full text-left px-3 py-1.5 text-[var(--foreground)] hover:bg-[var(--surface-soft)] flex items-center gap-2"
                                onClick={() => {
                                  onAdd("ITEM", row.parentItemId, row.itemId);
                                  setRowMenuId(null);
                                }}
                              >
                                <Plus size={13} className="text-[var(--muted)]" aria-hidden="true" /> Thêm hạng mục cùng cấp
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="w-full text-left px-3 py-1.5 text-[var(--foreground)] hover:bg-[var(--surface-soft)] flex items-center gap-2"
                                onClick={() => {
                                  onAdd("GROUP", null, row.itemId);
                                  setRowMenuId(null);
                                }}
                              >
                                <Plus size={13} className="text-[var(--muted)]" aria-hidden="true" /> Thêm nhóm bên dưới
                              </button>
                              <div className="my-1 border-t border-[var(--border)]" />
                              <button
                                type="button"
                                role="menuitem"
                                className="w-full text-left px-3 py-1.5 text-[#dc2626] hover:bg-rose-50 flex items-center gap-2"
                                onClick={() => {
                                  onRequestDelete(row.itemId);
                                  setRowMenuId(null);
                                }}
                              >
                                <Trash2 size={13} aria-hidden="true" /> Xóa hạng mục
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            }

            // ==========================================
            // CASE 3: LEAF DETAIL ITEM (LEVEL 3 OR STANDALONE)
            // ==========================================
            const indentPx = role === "DETAIL" ? "36px" : "16px";
            const usesParameterBinding =
              (!!row.sell.parameterBinding && row.sell.parameterBinding.mode !== "MANUAL") ||
              (!!row.buy.parameterBinding && row.buy.parameterBinding.mode !== "MANUAL");
            const buyDivergesFromSell =
              mode !== "quote" &&
              viewFilter === "ALL" &&
              ((row.buy.quantity && row.sell.quantity && row.buy.quantity !== row.sell.quantity) ||
                (row.buy.days && row.sell.days && row.buy.days !== row.sell.days));
            const assignedVendorName = row.buy.vendorId ? vendorNameById.get(row.buy.vendorId) : undefined;
            const isChecked = selected.includes(row.itemId);

            return (
              <tr
                key={row.itemId}
                data-worksheet-row={row.itemId}
                className={`border-b border-[var(--border)] hover:bg-[var(--surface-soft)] transition-colors group ${
                  isActiveDetail ? "tf-worksheet-row-active" : ""
                }`}
                data-drop-position={drop?.id === row.itemId ? drop.position : undefined}
                onDragOver={event => onDragOver(event, row.itemId)}
                onDrop={event => onPerformDrop(event, row)}
              >
                <td className="p-1 text-center w-11">
                  <div className="flex items-center justify-center gap-0.5">
                    <button
                      type="button"
                      className="p-0.5 rounded text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] cursor-grab active:cursor-grabbing transition-opacity opacity-0 group-hover:opacity-100 focus:opacity-100"
                      draggable={!locked && mode !== "ic"}
                      onDragStart={event => onDragStart(row.itemId, event)}
                      onDragEnd={onDragEnd}
                      title="Kéo để sắp xếp dòng"
                      aria-label={`Kéo để sắp xếp ${row.name || numberLabel}`}
                    >
                      <GripVertical size={13} aria-hidden="true" />
                    </button>
                    <label className="inline-flex items-center cursor-pointer p-0.5">
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={isChecked}
                        onChange={e => onSelectRow(row.itemId, e.target.checked)}
                        className={`rounded border-[var(--border)] text-[var(--primary)] focus:ring-[var(--focus-ring)] h-3.5 w-3.5 transition-opacity ${
                          isChecked ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                        }`}
                      />
                    </label>
                  </div>
                </td>
                <td className="p-2 text-center text-xs font-mono text-[var(--text-secondary)]">
                  <span className="tf-worksheet-outline-badge tf-worksheet-outline-level-3">{numberLabel}</span>
                </td>
                <td className="p-1.5">
                  <div className="w-full min-w-0" style={{ paddingLeft: indentPx }}>
                    <div className="flex items-center gap-1.5">
                      {mode === "ic" ? (
                        <button
                          type="button"
                          className="text-[var(--foreground)] text-sm hover:text-[var(--primary)] text-left font-normal"
                          onClick={() => onOpenDetail(row.itemId, "buy")}
                        >
                          {row.name || "Tên chi tiết…"}
                        </button>
                      ) : (
                        <input
                          type="text"
                          data-item-id={row.itemId}
                          data-grid-row={row.itemId}
                          data-grid-col="name"
                          data-cell-row={row.itemId}
                          data-cell-col="name"
                          aria-label={`Tên hạng mục ${numberLabel || i + 1}`}
                          value={row.name}
                          placeholder="Nhập tên hạng mục…"
                          className="tf-worksheet-inline-name text-sm text-[var(--foreground)] w-full min-w-0 py-1 px-1.5 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors font-normal"
                          onChange={e => onUpdate(row.itemId, { name: e.target.value })}
                        />
                      )}
                      {row.saleRemoved && (
                        <span className="text-xs text-[var(--warning)] bg-[var(--warning-soft)] rounded px-1.5 py-0.5 border border-[var(--warning)] shrink-0">
                          Đã bỏ khỏi báo giá
                        </span>
                      )}
                    </div>
                    {row.description && row.description.trim() !== (row.name || "").trim() && (
                      <div className="text-xs text-[var(--text-secondary)] px-1.5 mt-0.5 w-full whitespace-normal break-words leading-snug">
                        {row.description}
                      </div>
                    )}
                    {(assignedVendorName || buyDivergesFromSell) && (
                      <div className="flex items-center gap-2 mt-0.5 px-1.5 flex-wrap">
                        {viewFilter !== "BUY" && assignedVendorName && mode !== "quote" && (
                          <button
                            type="button"
                            onClick={() => onOpenDetail(row.itemId, "buy")}
                            className="text-xs text-[var(--text-secondary)] hover:text-[var(--foreground)]"
                            title={`NCC: ${assignedVendorName}`}
                          >
                            NCC: {assignedVendorName}
                          </button>
                        )}
                        {buyDivergesFromSell && (
                          <button
                            type="button"
                            onClick={() => onOpenDetail(row.itemId, "buy")}
                            className="text-xs text-[var(--info)] hover:underline"
                            title={`Mua: ${row.buy.quantity || "—"} ${row.buy.unit || ""} × ${row.buy.days || "1"} ngày`}
                          >
                            SL/Ngày mua khác bán ({row.buy.quantity || "—"}×{row.buy.days || "1"}ng)
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </td>

                {/* Sell Columns */}
                {viewFilter !== "BUY" && (
                  <>
                    <td className="p-1 border-l border-[var(--border)] text-center text-xs">
                      <input
                        aria-label={"ĐVT bán " + (i + 1)}
                        data-grid-row={row.itemId}
                        data-grid-col="sell-unit"
                        data-cell-row={row.itemId}
                        data-cell-col="sell-unit"
                        value={row.sell.unit}
                        disabled={mode === "ic" || !!row.saleRemoved}
                        placeholder="—"
                        className="w-full text-center text-xs py-1 px-1 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors"
                        onChange={e => onSide(row, "sell", "unit", e.target.value)}
                      />
                    </td>
                    <td className="p-1 text-center text-xs">
                      <input
                        aria-label={"Số lượng bán " + (i + 1)}
                        data-grid-row={row.itemId}
                        data-grid-col="sell-qty"
                        data-cell-row={row.itemId}
                        data-cell-col="sell-qty"
                        inputMode="decimal"
                        value={row.sell.quantity}
                        disabled={mode === "ic" || !!row.saleRemoved}
                        placeholder="—"
                        title={usesParameterBinding ? "Dòng dùng tham số cấu hình quy mô" : undefined}
                        className={`w-full text-center text-xs py-1 px-1 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors tabular-nums ${usesParameterBinding ? "tf-worksheet-parameter-quantity" : ""}`}
                        onChange={e => onSide(row, "sell", "quantity", e.target.value)}
                      />
                    </td>
                    <td className="p-1 text-right">
                      <div className="w-28 ml-auto flex items-center justify-end gap-1">
                        <PairedPriceInput
                          label={"Đơn giá bán " + (i + 1)}
                          value={row.sell.unitPrice}
                          disabled={mode === "ic" || !!row.saleRemoved}
                          rowId={row.itemId}
                          scope="sell"
                          onChange={val => onSide(row, "sell", "unitPrice", val)}
                        />
                      </div>
                    </td>
                    <td className="p-2 text-right text-xs font-bold text-[var(--color-brand-800)] whitespace-nowrap tabular-nums">
                      {sellAmount === undefined ? "—" : displayMoney(sellAmount)}
                    </td>
                  </>
                )}

                {/* Buy-only context columns: ĐVT mua, SL mua, Nhà cung cấp */}
                {viewFilter === "BUY" && (
                  <>
                    <td className="p-1 border-l border-[var(--border)] text-center text-xs">
                      <input
                        aria-label={"ĐVT mua " + (i + 1)}
                        data-grid-row={row.itemId}
                        data-grid-col="buy-unit"
                        data-cell-row={row.itemId}
                        data-cell-col="buy-unit"
                        value={row.buy.unit}
                        disabled={locked}
                        placeholder={row.sell.unit || "—"}
                        className="w-full text-center text-xs py-1 px-1 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors"
                        onChange={e => onSide(row, "buy", "unit", e.target.value)}
                      />
                    </td>
                    <td className="p-1 text-center text-xs">
                      <input
                        aria-label={"Số lượng mua " + (i + 1)}
                        data-grid-row={row.itemId}
                        data-grid-col="buy-qty"
                        data-cell-row={row.itemId}
                        data-cell-col="buy-qty"
                        inputMode="decimal"
                        value={row.buy.quantity}
                        disabled={locked}
                        placeholder={row.sell.quantity || "—"}
                        className={`w-full text-center text-xs py-1 px-1 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors tabular-nums ${usesParameterBinding ? "tf-worksheet-parameter-quantity" : ""}`}
                        onChange={e => onSide(row, "buy", "quantity", e.target.value)}
                      />
                    </td>
                    <td className="p-1 text-left text-xs">
                      <select
                        aria-label={"Nhà cung cấp " + (i + 1)}
                        data-grid-row={row.itemId}
                        data-grid-col="buy-vendor"
                        value={row.buy.vendorId}
                        disabled={locked}
                        className="w-full text-xs py-1 px-1.5 rounded border border-transparent hover:border-[var(--border)] focus:border-[var(--focus-ring)] focus:bg-[var(--surface)] bg-transparent transition-colors text-[var(--foreground)] truncate"
                        onChange={e => {
                          if (e.target.value === "__CREATE_BENEFICIARY__") {
                            onCreateBeneficiaryClick(row.itemId);
                            return;
                          }
                          onSide(row, "buy", "vendorId", e.target.value);
                        }}
                      >
                        <option value="">Chưa chọn NCC</option>
                        {beneficiaryOptions.map(b => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                        <option value="__CREATE_BENEFICIARY__">＋ Tạo NCC mới…</option>
                      </select>
                    </td>
                  </>
                )}

                {/* Buy Columns */}
                {viewFilter !== "SELL" && (
                  <>
                    <td className={`p-1 text-right ${viewFilter !== "BUY" ? "border-l border-[var(--border)]" : ""}`}>
                      <div className="w-28 ml-auto flex items-center justify-end gap-1">
                        <PairedPriceInput
                          label={"Giá vốn " + (i + 1)}
                          value={row.buy.unitPrice}
                          disabled={locked}
                          rowId={row.itemId}
                          scope="buy"
                          onChange={val => onSide(row, "buy", "unitPrice", val)}
                        />
                      </div>
                    </td>
                    <td className="p-2 text-right text-xs font-bold text-[var(--info)] whitespace-nowrap tabular-nums">
                      {buyAmount === undefined ? "—" : displayMoney(buyAmount)}
                    </td>
                    {mode === "ic" && (
                      <td className="p-1 text-center">
                        <button
                          type="button"
                          onClick={() => onOpenEvidence([row.itemId])}
                          className={`p-1 rounded text-xs inline-flex items-center gap-1 ${
                            row.buy.evidenceIds.length
                              ? "text-[var(--info)] bg-[var(--info-soft)]"
                              : row.buy.evidenceReason
                              ? "text-[var(--warning)] bg-[var(--warning-soft)]"
                              : "text-[var(--muted)] hover:text-[var(--foreground)]"
                          }`}
                          title={
                            row.buy.evidenceIds.length
                              ? `${row.buy.evidenceIds.length} file minh chứng`
                              : row.buy.evidenceReason
                              ? `Lý do: ${row.buy.evidenceReason}`
                              : "Gắn minh chứng"
                          }
                          aria-label={
                            row.buy.evidenceIds.length
                              ? `${row.buy.evidenceIds.length} file minh chứng`
                              : row.buy.evidenceReason
                              ? `Lý do: ${row.buy.evidenceReason}`
                              : "Gắn minh chứng"
                          }
                        >
                          <Paperclip size={13} aria-hidden="true" />
                          {row.buy.evidenceIds.length > 0 && <span>{row.buy.evidenceIds.length}</span>}
                        </button>
                      </td>
                    )}
                  </>
                )}

                {/* Margin Leaf Indicator */}
                {showMarginCol && (
                  <td className="p-2 text-right font-mono text-xs border-l border-[var(--border)]">
                    {rowMargin && rowMargin.hasData ? (
                      <span
                        className={`tf-worksheet-margin-badge ${
                          rowMargin.percentNum >= 30
                            ? "is-high"
                            : rowMargin.percentNum >= 15
                            ? "is-medium"
                            : "is-low"
                        }`}
                      >
                        {rowMargin.percentDisplay}
                      </span>
                    ) : (
                      <span className="text-[var(--muted)]">—</span>
                    )}
                  </td>
                )}

                {/* Row Quick Actions */}
                <td className="p-1 text-center border-l border-[var(--border)]">
                  <div className="inline-flex items-center justify-center gap-0.5 relative" data-paired-menu>
                    <button
                      type="button"
                      onClick={() => onOpenDetail(row.itemId, viewFilter === "BUY" ? "buy" : "general")}
                      className="p-1 text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] rounded transition-colors opacity-60 group-hover:opacity-100 focus:opacity-100"
                      title={`Mở chi tiết ${row.name || ""}`}
                      aria-label={`Mở chi tiết ${row.name || ""}`}
                    >
                      <Settings2 size={14} aria-hidden="true" />
                    </button>
                    {mode !== "ic" && (
                      <>
                        <button
                          type="button"
                          onClick={() => setRowMenuId(rowMenuId === row.itemId ? null : row.itemId)}
                          className={`p-1 rounded text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)] transition-opacity ${
                            rowMenuId === row.itemId ? "opacity-100 bg-[var(--surface-muted)]" : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                          }`}
                          title="Thao tác dòng"
                          aria-label={`Thao tác ${row.name || numberLabel}`}
                          aria-haspopup="menu"
                          aria-expanded={rowMenuId === row.itemId}
                        >
                          <MoreHorizontal size={14} aria-hidden="true" />
                        </button>
                        {rowMenuId === row.itemId && (
                          <div className="absolute right-0 top-full mt-1 z-50 bg-[var(--surface)] border border-[var(--border)] rounded-md shadow-lg py-1 min-w-[195px] text-left text-xs whitespace-nowrap" role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              className="w-full text-left px-3 py-1.5 text-[var(--foreground)] hover:bg-[var(--surface-soft)] flex items-center gap-2"
                              onClick={() => {
                                onAdd("ITEM", row.parentItemId, row.itemId);
                                setRowMenuId(null);
                              }}
                            >
                              <Plus size={13} className="text-[var(--muted)]" aria-hidden="true" /> Thêm hạng mục cùng cấp
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="w-full text-left px-3 py-1.5 text-[var(--foreground)] hover:bg-[var(--surface-soft)] flex items-center gap-2"
                              onClick={() => {
                                onAdd("GROUP", null, row.itemId);
                                setRowMenuId(null);
                              }}
                            >
                              <Plus size={13} className="text-[var(--muted)]" aria-hidden="true" /> Thêm nhóm bên dưới
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="w-full text-left px-3 py-1.5 text-[var(--foreground)] hover:bg-[var(--surface-soft)] flex items-center gap-2"
                              onClick={() => {
                                onDuplicate(row.itemId);
                                setRowMenuId(null);
                              }}
                            >
                              <Copy size={13} className="text-[var(--muted)]" aria-hidden="true" /> Nhân bản dòng
                            </button>
                            <div className="my-1 border-t border-[var(--border)]" />
                            <button
                              type="button"
                              role="menuitem"
                              className="w-full text-left px-3 py-1.5 text-[#dc2626] hover:bg-rose-50 flex items-center gap-2"
                              onClick={() => {
                                onRequestDelete(row.itemId);
                                setRowMenuId(null);
                              }}
                            >
                              <Trash2 size={13} aria-hidden="true" /> Xóa dòng
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}

          {/* Quick inline add bar at bottom of table */}
          {mode !== "ic" && (
            <tr className="bg-[var(--surface)] border-b border-[var(--border)]">
              <td colSpan={totalColSpan} className="py-1.5 px-3">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onAdd("ITEM")}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--foreground)] py-1 px-2 rounded hover:bg-[var(--surface-soft)] transition-colors"
                  >
                    <Plus size={13} aria-hidden="true" />
                    Thêm hạng mục mới
                  </button>
                  <button
                    type="button"
                    onClick={() => onAdd("GROUP")}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--foreground)] py-1 px-2 rounded hover:bg-[var(--surface-soft)] transition-colors"
                  >
                    <Plus size={13} aria-hidden="true" />
                    Thêm nhóm mới
                  </button>
                  <span className="text-xs text-[var(--muted)] ml-auto hidden sm:inline">
                    Phím tắt: ↑ ↓ ← → hoặc Tab chuyển ô · Enter xuống · Shift+Enter lên · Ctrl+Enter thêm dòng · Ctrl+S lưu
                  </span>
                </div>
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          {displayedTotals.map(row => {
            return (
              <tr
                key={row.id}
                className={
                  row.id === "SYSTEM_GROSS"
                    ? "bg-[var(--surface-soft)] font-bold border-t-2 border-[var(--border-strong)]"
                    : "bg-[var(--surface)] border-t border-[var(--border)]"
                }
              >
                <td colSpan={3} className="py-2.5 px-3 text-[var(--foreground)] font-semibold text-right">
                  {row.label}:
                </td>
                {viewFilter !== "BUY" && (
                  <>
                    <td colSpan={3} className="border-l border-[var(--border)]" />
                    <td className="text-right font-bold text-xs py-2.5 px-3 text-[var(--color-brand-900)]">
                      {row.sell === undefined ? (
                        <span className="text-[var(--warning)] text-xs font-normal">Chưa đủ dữ liệu</span>
                      ) : (
                        <>{displayMoney(row.sell)}{row.incompleteSell && <span className="block text-[var(--warning)] font-normal">Tạm tính · còn dòng thiếu dữ liệu</span>}</>
                      )}
                    </td>
                  </>
                )}
                {viewFilter === "BUY" && (
                  <td colSpan={3} className="border-l border-[var(--border)]" />
                )}
                {viewFilter !== "SELL" && (
                  <>
                    <td className={viewFilter !== "BUY" ? "border-l border-[var(--border)]" : ""} />
                    <td className="text-right font-bold text-xs py-2.5 px-3 text-[var(--info)]">
                      {row.buy === undefined ? (
                        "—"
                      ) : row.incompleteBuy ? (
                        <span className="text-[var(--warning)] text-xs font-normal">{displayMoney(row.buy)} · Tạm tính</span>
                      ) : (
                        displayMoney(row.buy)
                      )}
                    </td>
                    {mode === "ic" && <td className="border-l border-[var(--border)]" />}
                  </>
                )}
                {showMarginCol && (
                  <td className="text-right font-mono font-bold text-xs py-2.5 px-3 border-l border-[var(--border)]">
                    {row.id === "SYSTEM_NET" && marginPercent !== null ? (
                      <span
                        className={`tf-worksheet-margin-badge ${
                          marginReady && estimatedMargin.numerator >= BigInt(0) ? "is-high" : "is-low"
                        }`}
                      >
                        {marginPercent}
                      </span>
                    ) : null}
                  </td>
                )}
                <td className="border-l border-[var(--border)]" />
              </tr>
            );
          })}
        </tfoot>
      </table>
    </div>
  );
}
