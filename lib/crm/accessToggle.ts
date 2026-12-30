import type { PrismaClient } from "@prisma/client";
import { CRM_ACCESS_SETTING_KEY, parseCrmAccessUsers } from "../features";
import { crmLimitedAccessActive } from "./access";
import { saveCrmSetting } from "./settings";

/** Thêm hoặc bớt một người trong danh sách "Người dùng CRM", giữ nguyên lịch sử và kiểm tra phiên bản sẵn có. */
export async function setCrmAccessForUser(
  db: PrismaClient,
  { userId, enabled, actor }: { userId: string; enabled: boolean; actor: { id: string; name: string } },
): Promise<{ ok: true } | { error: string }> {
  const row = await db.crmSetting.findUnique({ where: { key: CRM_ACCESS_SETTING_KEY }, select: { value: true, version: true } });
  const current = parseCrmAccessUsers(row?.value) ?? [];
  // Người đã nghỉ còn sót trong danh sách sẽ làm lần lưu bị từ chối, nên chỉ giữ người đang hoạt động.
  const active = new Set((await db.user.findMany({
    where: { id: { in: [...current, userId] }, isActive: true, deletedAt: null }, select: { id: true },
  })).map(({ id }) => id));
  if (enabled && !active.has(userId)) return { error: "Tài khoản không tồn tại hoặc đã bị vô hiệu hóa." };
  if (current.includes(userId) === enabled) return { ok: true };
  const next = current.filter((id) => id !== userId && active.has(id));
  if (enabled) next.push(userId);
  const result = await saveCrmSetting(db, {
    key: CRM_ACCESS_SETTING_KEY, value: next, expectedVersion: row?.version ?? 0, actor, limitedAccess: crmLimitedAccessActive(),
  });
  return "error" in result ? result : { ok: true };
}
