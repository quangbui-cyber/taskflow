import { cookies } from "next/headers";
import { parseSeasonMode, resolveSeason, SEASON_OFF_COOKIE, type Season } from "@/lib/season";

/** Đọc env SEASONAL_THEME (auto|christmas|off) và lựa chọn tắt của người dùng. */
export async function getActiveSeason(now = new Date()): Promise<Season | null> {
  const mode = parseSeasonMode(process.env.SEASONAL_THEME);
  if (mode === "off") return null;
  const cookieStore = await cookies();
  return resolveSeason(now, mode, cookieStore.get(SEASON_OFF_COOKIE)?.value === "1");
}

/** Mùa có đang diễn ra không (bỏ qua lựa chọn cá nhân), để hiện nút bật/tắt. */
export function seasonAvailable(now = new Date()): boolean {
  return resolveSeason(now, parseSeasonMode(process.env.SEASONAL_THEME), false) !== null;
}
