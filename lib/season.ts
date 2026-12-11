// Theme theo mùa (hiện có Giáng sinh). Hàm thuần, không đọc cookie hay env
// trực tiếp để test được; phần đọc request nằm ở lib/seasonServer.ts.

export type Season = "christmas";
export type SeasonMode = "auto" | "christmas" | "off";

export const SEASON_OFF_COOKIE = "tf_season_off";

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function vietnamParts(now: Date) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return { year: vn.getUTCFullYear(), month: vn.getUTCMonth() + 1, day: vn.getUTCDate() };
}

export function parseSeasonMode(value: string | undefined | null): SeasonMode {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "christmas" || normalized === "off") return normalized;
  return "auto";
}

/** Mùa Giáng sinh: 01/12 đến hết 06/01 (Lễ Hiển Linh), theo giờ Việt Nam. */
export function isChristmasWindow(now: Date): boolean {
  const { month, day } = vietnamParts(now);
  return month === 12 || (month === 1 && day <= 6);
}

export function resolveSeason(
  now: Date,
  mode: SeasonMode,
  userOptedOut: boolean
): Season | null {
  if (userOptedOut || mode === "off") return null;
  if (mode === "christmas") return "christmas";
  return isChristmasWindow(now) ? "christmas" : null;
}

/** Số ngày còn lại đến 25/12 theo giờ Việt Nam; 0 vào đúng ngày, null nếu đã qua. */
export function daysUntilChristmas(now: Date): number | null {
  const { year, month, day } = vietnamParts(now);
  if (month !== 12 || day > 25) return null;
  const today = Date.UTC(year, month - 1, day);
  const christmas = Date.UTC(year, 11, 25);
  return Math.round((christmas - today) / DAY_MS);
}

export const CHRISTMAS_INSPIRATIONS = [
  "Món quà đẹp nhất mùa này là thời gian dành cho nhau.",
  "Cuối năm rồi, hãy khép lại những việc dang dở thật nhẹ nhàng.",
  "Một lời cảm ơn hôm nay có thể sưởi ấm cả mùa đông của ai đó.",
  "Giáng sinh nhắc ta rằng điều nhỏ bé cũng có thể tỏa sáng.",
  "Hãy trao đi sự tử tế, như cách cây thông trao đi ánh sáng.",
  "Năm nay bạn đã cố gắng nhiều, hãy tự hào về điều đó.",
  "Làm xong việc sớm, về nhà sớm, ấm áp bên người thân.",
  "Mỗi ý tưởng hay là một món quà gửi đến khách hàng.",
  "Chậm lại một chút để thấy những điều đẹp quanh mình.",
  "Cùng nhau về đích năm nay, cùng nhau bắt đầu năm mới.",
  "Niềm vui nhân lên khi được chia sẻ với đồng đội.",
  "Gói ghém những bài học của năm, mở ra những cơ hội mới.",
  "Hôm nay hãy làm một việc khiến đồng nghiệp mỉm cười.",
  "Ánh đèn nhỏ cũng đủ làm sáng cả một góc phòng.",
] as const;

export function christmasInspiration(seedHash: number): string {
  return CHRISTMAS_INSPIRATIONS[(seedHash >>> 0) % CHRISTMAS_INSPIRATIONS.length];
}
