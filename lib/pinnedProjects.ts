export const MAX_PINNED_PROJECTS = 5;

/** Ghim hoặc bỏ ghim một dự án, giữ thứ tự ghim. Trả lỗi khi đã đủ số dự án ghim. */
export function togglePinnedProject(
  current: readonly string[],
  projectId: string,
): { ok: true; pinned: boolean; ids: string[] } | { ok: false; error: string } {
  if (current.includes(projectId)) {
    return { ok: true, pinned: false, ids: current.filter((id) => id !== projectId) };
  }
  if (current.length >= MAX_PINNED_PROJECTS) {
    return { ok: false, error: `Chỉ ghim được ${MAX_PINNED_PROJECTS} dự án. Bỏ ghim một dự án khác trước.` };
  }
  return { ok: true, pinned: true, ids: [...current, projectId] };
}

/** Hai ký tự đại diện cho dự án trên thanh bên, lấy từ hai chữ đầu của tên. */
export function projectInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0];
  return letters.toLocaleUpperCase("vi");
}
