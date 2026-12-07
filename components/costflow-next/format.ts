import { displayMoney } from "@/lib/costflow/money";

export function shortMoney(raw: string | number | null | undefined): string {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n === 0) return "0 ₫";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) {
    const val = (abs / 1_000_000_000).toFixed(abs % 1_000_000_000 === 0 ? 0 : 2).replace(/\.?0+$/, "").replace(".", ",");
    return `${sign}${val} tỷ`;
  }
  if (abs >= 1_000_000) {
    const val = (abs / 1_000_000).toFixed(abs % 1_000_000 === 0 ? 0 : 1).replace(/\.0$/, "").replace(".", ",");
    return `${sign}${val} tr`;
  }
  if (abs >= 1_000) {
    return `${sign}${Math.round(abs / 1_000).toLocaleString("vi-VN")}k`;
  }
  return displayMoney(String(Math.round(n)));
}

export function exactMoney(raw: string | number | null | undefined): string {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n)) return "0 ₫";
  return displayMoney(String(Math.round(n)));
}

export function toneClass(tone?: string): string {
  if (tone === "success" || tone === "ok") return "is-ok";
  if (tone === "warning" || tone === "warn") return "is-warn";
  if (tone === "danger") return "is-danger";
  if (tone === "info") return "is-info";
  return "";
}
