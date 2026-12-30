import { cache } from "react";
import { notFound } from "next/navigation";
import { getCurrentUser, requireUser } from "@/lib/auth";
import { hasFeature, type StoredFeature } from "@/lib/accountFeatures";

/** Trang và server action: chưa đăng nhập thì về /login, chưa được bật tính năng thì 404. */
export async function requireFeatureUser(feature: StoredFeature) {
  const user = await requireUser();
  if (!hasFeature(user, feature)) notFound();
  return user;
}

/** API route và action trả lỗi: chưa được bật tính năng thì coi như không có quyền. */
export async function getFeatureUser(feature: StoredFeature) {
  const user = await getCurrentUser();
  return hasFeature(user, feature) ? user : null;
}

/** Cờ của người đang xem, đọc một lần mỗi lượt tải trang; dùng cho thanh điều hướng. */
export const viewerFeatures = cache(async () => {
  const user = await getCurrentUser();
  return {
    workload: hasFeature(user, "WORKLOAD"),
    costflow: hasFeature(user, "COSTFLOW"),
    ai: hasFeature(user, "AI"),
  };
});
