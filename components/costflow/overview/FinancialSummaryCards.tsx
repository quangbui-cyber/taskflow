import { Coins, Calculator, ReceiptText, TrendingUp } from "lucide-react";
import { MetricCard } from "@/components/ui/ModuleUI";
import { Alert } from "@/components/ui/Presentation";
import { COSTFLOW_TERMS } from "@/lib/costflow/terminology";
import { displayFinancialMetric, financialMetricHint, type FinancialSummary } from "@/lib/costflow/financialSummary";

export default function FinancialSummaryCards({ summary }: { summary?: FinancialSummary }) {
  if (!summary) return <Alert tone="warning" title="Chưa có bản tổng hợp tài chính">Cần tải được nguồn dữ liệu và phạm vi chi phí trước khi đối chiếu số liệu.</Alert>;
  const cards = [
    { key: "revenue" as const, label: "Doanh thu · Trước VAT", icon: Coins },
    { key: "ic" as const, label: "IC · Trước VAT", icon: Calculator, explanation: COSTFLOW_TERMS.IC.explanation },
    { key: "ac" as const, label: "AC phát sinh · Trước VAT", icon: ReceiptText, explanation: COSTFLOW_TERMS.AC.explanation },
    { key: "profit" as const, label: "Lợi nhuận dự kiến · Trước VAT", icon: TrendingUp, explanation: COSTFLOW_TERMS.PROFIT.explanation },
  ];
  return <section aria-label="Tóm tắt tài chính" className="tf-metric-grid tf-costflow-financial-cards">
    {cards.map(card => <MetricCard key={card.key} label={card.label} icon={card.icon} explanation={card.explanation}
      value={displayFinancialMetric(summary[card.key])} hint={financialMetricHint(summary[card.key])}
      accent={card.key === "profit" && summary.profit.value !== null && !summary.profit.value.startsWith("-")} />)}
  </section>;
}
