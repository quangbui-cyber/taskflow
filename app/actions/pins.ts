"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { togglePinnedProject } from "@/lib/pinnedProjects";

export async function toggleProjectPin(
  projectId: string,
): Promise<{ pinned?: boolean; error?: string }> {
  const user = await requireUser();
  const [project, profile] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, members: { where: { userId: user.id }, select: { userId: true } } },
    }),
    prisma.user.findUnique({ where: { id: user.id }, select: { pinnedProjectIds: true } }),
  ]);
  if (!project) return { error: "Dự án không tồn tại." };
  if (project.members.length === 0 && user.role !== "ADMIN") {
    return { error: "Bạn không thuộc dự án này." };
  }

  const result = togglePinnedProject(profile?.pinnedProjectIds ?? [], projectId);
  if (!result.ok) return { error: result.error };

  await prisma.user.update({ where: { id: user.id }, data: { pinnedProjectIds: result.ids } });
  // Thanh bên nằm trên mọi trang nên làm mới toàn bộ layout.
  revalidatePath("/", "layout");
  return { pinned: result.pinned };
}
