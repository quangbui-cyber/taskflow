/** W-64: thu gọn việc cha, giai đoạn, độ rộng bảng và lọc theo cấp trên Gantt, nhớ theo từng người dùng và từng dự án. */
export type GanttLevel = "ALL" | "TASKS" | "STEPS" | "MINE";
export type GanttStatusFilter = "ALL" | "OPEN" | "LATE";

export type GanttPrefs = {
  collapsed: string[];
  collapsedGroups: string[];
  level: GanttLevel;
  /** Người phụ trách đang lọc: rỗng là tất cả. */
  pic: string;
  status: GanttStatusFilter;
  /** Độ rộng bảng trái do người dùng kéo; null là mặc định. */
  leftWidth: number | null;
};

export const DEFAULT_GANTT_PREFS: GanttPrefs = { collapsed: [], collapsedGroups: [], level: "ALL", pic: "", status: "ALL", leftWidth: null };
export const LEFT_MIN = 300;
export const LEFT_MAX = 760;
export const clampLeftWidth = (width: number) => Math.round(Math.min(LEFT_MAX, Math.max(LEFT_MIN, width)));

const strings = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];

const LEVELS: GanttLevel[] = ["ALL", "TASKS", "STEPS", "MINE"];
const STATUSES: GanttStatusFilter[] = ["ALL", "OPEN", "LATE"];

function storageKey(userId: string | undefined, projectId: string) {
  return `tf:gantt:${userId ?? "anon"}:${projectId}`;
}

export function readGanttPrefs(userId: string | undefined, projectId: string): GanttPrefs | null {
  try {
    const raw = window.localStorage.getItem(storageKey(userId, projectId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<GanttPrefs>;
    return {
      collapsed: strings(value.collapsed),
      collapsedGroups: strings(value.collapsedGroups),
      level: LEVELS.includes(value.level as GanttLevel) ? (value.level as GanttLevel) : "ALL",
      pic: typeof value.pic === "string" ? value.pic : "",
      status: STATUSES.includes(value.status as GanttStatusFilter) ? (value.status as GanttStatusFilter) : "ALL",
      leftWidth: typeof value.leftWidth === "number" && Number.isFinite(value.leftWidth) ? clampLeftWidth(value.leftWidth) : null,
    };
  } catch {
    return null;
  }
}

export function writeGanttPrefs(userId: string | undefined, projectId: string, prefs: GanttPrefs) {
  try {
    window.localStorage.setItem(storageKey(userId, projectId), JSON.stringify(prefs));
  } catch {
    // Bộ nhớ trình duyệt đầy hoặc bị chặn: bỏ qua, Gantt vẫn chạy với trạng thái hiện tại.
  }
}
