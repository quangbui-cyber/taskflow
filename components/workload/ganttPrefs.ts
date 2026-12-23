/** W-64: thu gọn việc cha và lọc theo cấp trên Gantt, nhớ theo từng người dùng và từng dự án. */
export type GanttLevel = "ALL" | "TASKS" | "STEPS" | "MINE";

export type GanttPrefs = { collapsed: string[]; level: GanttLevel };

const LEVELS: GanttLevel[] = ["ALL", "TASKS", "STEPS", "MINE"];

function storageKey(userId: string | undefined, projectId: string) {
  return `tf:gantt:${userId ?? "anon"}:${projectId}`;
}

export function readGanttPrefs(userId: string | undefined, projectId: string): GanttPrefs | null {
  try {
    const raw = window.localStorage.getItem(storageKey(userId, projectId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<GanttPrefs>;
    return {
      collapsed: Array.isArray(value.collapsed) ? value.collapsed.filter((id): id is string => typeof id === "string") : [],
      level: LEVELS.includes(value.level as GanttLevel) ? (value.level as GanttLevel) : "ALL",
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
