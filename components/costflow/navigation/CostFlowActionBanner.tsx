"use client";

import { useMemo } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  Clock,
  FileCheck2,
  FileText,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import type { CostFlowTabId, Finance } from "@/components/CostFlowPanel";
import { StatusPill, type StatusTone } from "@/components/costflow/ui/StatusPill";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Presentation";

export type CostFlowIssue = { id: string; title: string; description: string; action: { label: string; href: string } };

type NextActionProps = {
  finance: Finance;
  user: { id: string; role: string };
  onSelectTab: (tab: CostFlowTabId) => void;
  /** @deprecated Creation now opens the paired Báo giá & IC workspace via worksheetHref. */
  onOpenCreateQuotation?: () => void;
  worksheetHref?: string;
};

/**
 * Two modes:
 * - with `finance`: the next-action strip for the current user, followed by any project issues
 * - with only `issues`: project readiness issues, distinct from the actor's assigned personal-work count
 */
type Props =
  | (NextActionProps & { issues?: CostFlowIssue[] })
  | { issues: CostFlowIssue[]; finance?: undefined };

type ActionBannerData = {
  tone: "brand" | "warning" | "danger" | "info" | "success" | "muted";
  pillTone: StatusTone;
  badgeText: string;
  title: string;
  description: string;
  icon: typeof Sparkles;
  primaryAction: {
    label: string;
    onClick?: () => void;
    href?: string;
  };
  secondaryAction?: {
    label: string;
    onClick?: () => void;
  };
};

export default function CostFlowActionBanner(props: Props) {
  if (!props.finance) return <CostFlowIssueList issues={props.issues} className="mt-5" />;
  return <>
    <NextActionStrip {...props} />
    <CostFlowIssueList issues={props.issues ?? []} />
  </>;
}

/** Project readiness is distinct from the actor's assigned personal-work count. */
function CostFlowIssueList({ issues, className = "" }: { issues: CostFlowIssue[]; className?: string }) {
  if (!issues.length) return null;
  return <section className={`tf-costflow-issues ${className}`.trim()} aria-label="Cần xử lý cho dự án">
    <h3 className="text-sm font-semibold">Cần xử lý cho dự án <Badge tone="warning">{issues.length}</Badge></h3>
    <ul className="mt-2 space-y-3">{issues.map(issue => <li key={issue.id}>
      <div><p className="text-sm font-semibold">{issue.title}</p><p className="tf-ui-help mt-1">{issue.description}</p></div>
      <a className="tf-link" href={issue.action.href}>{issue.action.label}</a>
    </li>)}</ul>
  </section>;
}

function NextActionStrip({
  finance,
  user,
  onSelectTab,
  worksheetHref,
}: NextActionProps) {
  const { data, requests, fullAccess } = finance;
  const quotations = useMemo(() => data.quotations ?? [], [data.quotations]);
  const latestQuotation = quotations.at(-1);
  const effectiveRevision = data.revisions?.find(r => r.effective);
  const isClosed = !!data.closed;
  const canCreate = fullAccess && ["ADMIN", "ACCOUNT"].includes(user.role);
  const actualCostLines = useMemo(
    () => finance.actualCosts?.lines ?? [],
    [finance.actualCosts?.lines],
  );

  const myPendingRequests = useMemo(() => {
    return requests.filter(r => {
      if (r.state !== "SUBMITTED") return false;
      const curr = r.steps[r.currentStep];
      return curr?.assigneeId === user.id;
    });
  }, [requests, user.id]);

  const myReturnedRequests = useMemo(() => {
    return requests.filter(r => r.creatorId === user.id && r.state === "RETURNED");
  }, [requests, user.id]);

  const missingEvidenceCount = useMemo(() => {
    return actualCostLines.filter(line => line.missingEvidenceWarnings.length > 0).length;
  }, [actualCostLines]);

  const bannerData: ActionBannerData | null = useMemo(() => {
    if (myPendingRequests.length > 0) {
      return {
        tone: "warning",
        pillTone: "warning",
        badgeText: "Cần bạn duyệt",
        title: `Bạn có ${myPendingRequests.length} hồ sơ đang chờ phê duyệt`,
        description: "Kiểm tra và ra quyết định để giải ngân hoặc chốt dự toán đúng tiến độ.",
        icon: Clock,
        primaryAction: {
          label: "Duyệt hồ sơ ngay",
          onClick: () => onSelectTab("approvals"),
        },
      };
    }

    if (myReturnedRequests.length > 0) {
      return {
        tone: "danger",
        pillTone: "danger",
        badgeText: "Hồ sơ bị trả về",
        title: `Có ${myReturnedRequests.length} hồ sơ bị trả về cần bạn cập nhật`,
        description: "Xem ghi chú trả lại, chỉnh sửa và nộp lại hồ sơ để tiếp tục vòng duyệt.",
        icon: RotateCcw,
        primaryAction: {
          label: "Xem hồ sơ bị trả về",
          onClick: () => onSelectTab("approvals"),
        },
      };
    }

    if (quotations.length === 0) {
      return {
        tone: "brand",
        pillTone: "brand",
        badgeText: "Khởi đầu dự án",
        title: "Bước 1: Khởi tạo Báo giá đầu tiên cho dự án",
        description: "Tạo cấu trúc hạng mục và đơn giá bán làm căn cứ lập dự toán giá vốn (IC).",
        icon: Sparkles,
        primaryAction: canCreate && worksheetHref
          ? {
              label: "Tạo Báo giá & IC",
              href: worksheetHref,
            }
          : {
              label: "Mở Báo giá & Scope",
              onClick: () => onSelectTab("scope"),
            },
      };
    }

    if (!effectiveRevision) {
      const icRequest = requests.find(r => r.kind === "IC" && r.state === "SUBMITTED");
      if (icRequest) {
        return {
          tone: "info",
          pillTone: "info",
          badgeText: "Đang xét duyệt",
          title: "Dự toán IC đã gửi và đang chờ Quản lý phê duyệt",
          description: "Ngân sách sẽ chính thức có hiệu lực sau khi Quản lý duyệt.",
          icon: Clock,
          primaryAction: {
            label: "Xem tiến độ duyệt IC",
            onClick: () => onSelectTab("approvals"),
          },
        };
      }

      return {
        tone: "brand",
        pillTone: "brand",
        badgeText: "Bước tiếp theo",
        title: `Bước 2: Lập dự toán chi phí nội bộ (IC) từ BG-${latestQuotation?.number ?? ""}`,
        description: "Hoàn thiện giá vốn mua, gắn Nhà cung cấp và trình duyệt dự toán.",
        icon: Calculator,
        primaryAction: worksheetHref
          ? {
              label: "Lập dự toán IC ngay",
              href: worksheetHref,
            }
          : {
              label: "Mở Dự toán IC",
              onClick: () => onSelectTab("ic"),
            },
        secondaryAction: {
          label: "Xem báo giá",
          onClick: () => onSelectTab("scope"),
        },
      };
    }

    if (missingEvidenceCount > 0 && canCreate) {
      return {
        tone: "warning",
        pillTone: "warning",
        badgeText: "Thiếu chứng từ",
        title: `Có ${missingEvidenceCount} khoản chi thực tế (AC) chưa đủ hóa đơn/UNC`,
        description: "Bổ sung đủ chứng từ gốc để sẵn sàng duyệt AC và quyết toán cuối kỳ.",
        icon: AlertCircle,
        primaryAction: {
          label: "Bổ sung chứng từ ngay",
          onClick: () => onSelectTab("expense"),
        },
      };
    }

    if (
      !isClosed &&
      actualCostLines.length > 0 &&
      missingEvidenceCount === 0 &&
      actualCostLines.every(line => line.reviewState === "approved")
    ) {
      return {
        tone: "brand",
        pillTone: "brand",
        badgeText: "Sẵn sàng quyết toán",
        title: "Bước 5: Dự án đã đủ điều kiện lập Quyết toán tài chính",
        description: "Toàn bộ chi phí AC đã được duyệt. Tiến hành đối soát công nợ và thu chi.",
        icon: FileCheck2,
        primaryAction: {
          label: "Mở Quyết toán & Thu chi",
          onClick: () => onSelectTab("close"),
        },
      };
    }

    if (isClosed) {
      return {
        tone: "success",
        pillTone: "success",
        badgeText: "Đã hoàn tất",
        title: "Dự án đã đóng tài chính và lưu trữ thành công",
        description: "Công nợ nội bộ và công nợ khách hàng đã đối soát về 0.",
        icon: CheckCircle2,
        primaryAction: {
          label: "Xem hồ sơ quyết toán",
          onClick: () => onSelectTab("close"),
        },
      };
    }

    return {
      tone: "muted",
      pillTone: "neutral",
      badgeText: "Đang triển khai",
      title: "Ngân sách IC đang hiệu lực — theo dõi đề nghị chi và thực chi AC",
      description: "Lập đề nghị tạm ứng, thanh toán NCC hoặc cập nhật chi phí phát sinh thực tế.",
      icon: FileText,
      primaryAction: {
        label: "Lập hồ sơ chi",
        onClick: () => {
          onSelectTab("approvals");
          if (typeof window !== "undefined") {
            const url = new URL(window.location.href);
            url.searchParams.set("tab", "approvals");
            url.searchParams.set("openCreateRequest", "1");
            window.history.pushState(null, "", `${url.pathname}${url.search}`);
            window.dispatchEvent(new Event("popstate"));
          }
        },
      },
      secondaryAction: {
        label: "Xem thực chi AC",
        onClick: () => onSelectTab("expense"),
      },
    };
  }, [
    myPendingRequests.length,
    myReturnedRequests.length,
    quotations.length,
    canCreate,
    onSelectTab,
    effectiveRevision,
    requests,
    latestQuotation?.number,
    worksheetHref,
    missingEvidenceCount,
    isClosed,
    actualCostLines,
  ]);

  if (!bannerData) return null;

  const Icon = bannerData.icon;

  return (
    <div
      className={`cf-action-strip is-${bannerData.tone}`}
      role="region"
      aria-label="Hành động tiếp theo"
    >
      <div className="cf-action-strip-main">
        <div className="cf-action-strip-icon" aria-hidden="true">
          <Icon size={18} strokeWidth={2.1} />
        </div>
        <div className="cf-action-strip-copy">
          <div className="cf-action-strip-title-row">
            <StatusPill tone={bannerData.pillTone}>{bannerData.badgeText}</StatusPill>
            <h3 className="cf-action-strip-title">{bannerData.title}</h3>
          </div>
          <p className="cf-action-strip-desc">{bannerData.description}</p>
        </div>
      </div>

      <div className="cf-action-strip-actions">
        {bannerData.secondaryAction && (
          <Button
            size="sm"
            variant="secondary"
            onClick={bannerData.secondaryAction.onClick}
          >
            {bannerData.secondaryAction.label}
          </Button>
        )}

        {bannerData.primaryAction.href ? (
          <Link
            href={bannerData.primaryAction.href}
            className="tf-button-primary tf-button-size-sm"
          >
            <span>{bannerData.primaryAction.label}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        ) : (
          <Button
            size="sm"
            variant={bannerData.tone === "danger" ? "danger" : "primary"}
            onClick={bannerData.primaryAction.onClick}
          >
            <span>{bannerData.primaryAction.label}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}
