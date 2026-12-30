import { crmEnabled, workloadEnabled } from "./features";

/**
 * Tính năng mới bật/tắt cho từng tài khoản (Nhân sự → Tài khoản → Tính năng).
 * Biến môi trường (CRM_ENABLED, WORKLOAD_ENABLED) vẫn là công tắc tổng.
 * CRM lưu ở danh sách "Người dùng CRM" sẵn có; các mục còn lại lưu ở User.enabledFeatures.
 */
export const STORED_FEATURES = ["WORKLOAD", "COSTFLOW", "AI"] as const;
export type StoredFeature = (typeof STORED_FEATURES)[number];
export type AccountFeature = StoredFeature | "CRM";

export const ACCOUNT_FEATURES: { key: AccountFeature; label: string; description: string }[] = [
  { key: "CRM", label: "Khách hàng", description: "Khách hàng, cơ hội, chiến dịch và pipeline." },
  { key: "WORKLOAD", label: "Điều phối", description: "Lịch điều phối, Gantt của dự án và đồng bộ Master File." },
  { key: "COSTFLOW", label: "CostFlow & Trình duyệt", description: "Báo giá, IC/AC, thanh toán, hồ sơ trình duyệt và NCC đã xác minh." },
  { key: "AI", label: "Trợ lý AI", description: "Tra cứu nội bộ và tab AI của dự án." },
];

export function isAccountFeature(value: unknown): value is AccountFeature {
  return ACCOUNT_FEATURES.some((feature) => feature.key === value);
}

/** Công tắc tổng của máy chủ; tắt thì không tài khoản nào dùng được. */
export function featureAvailable(feature: AccountFeature, env: NodeJS.ProcessEnv = process.env): boolean {
  if (feature === "CRM") return crmEnabled(env);
  if (feature === "WORKLOAD") return workloadEnabled(env);
  return true;
}

export function hasFeature(
  user: { enabledFeatures: readonly string[] } | null | undefined,
  feature: StoredFeature,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(user?.enabledFeatures.includes(feature)) && featureAvailable(feature, env);
}
