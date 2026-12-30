"use server";

import { revalidatePath } from "next/cache";
import { requireFeatureUser } from "@/lib/featureAccess";
import { workloadEnabled } from "@/lib/features";
import { googleSheetGateway } from "@/lib/googleSheets";
import { prisma } from "@/lib/prisma";
import { devFixtureGateway } from "@/lib/sheets/devFixtureGateway";
import type { MasterfileColumnMap } from "@/lib/sheets/masterfile";
import { applySheetImport, previewSheetImport, type SheetImportPreviewDTO } from "@/lib/sheets/masterfileImport";
import { syncSheetLink, type SheetSyncResult } from "@/lib/sheets/masterfileSync";
import type { ActionResult } from "@/lib/workload/stageAContract";
import { projectTimelineAccess } from "@/lib/workload/timelineAccess";

const gateway = () => devFixtureGateway() ?? googleSheetGateway;
const unavailable = { ok: false, code: "UNAVAILABLE", message: "Chưa nhập được từ Google Sheet" } as const;

export type SheetLinkSummary = { url: string; spreadsheetTitle: string; sheetTitle: string; lastImportedAt: string | null } | null;

export async function getSheetLinkAction(projectId: string): Promise<ActionResult<SheetLinkSummary>> {
  if (!workloadEnabled()) return unavailable;
  const { id } = await requireFeatureUser("WORKLOAD");
  return prisma.$transaction(async (tx) => {
    if (!await projectTimelineAccess(tx, { id }, projectId)) return { ok: false, code: "FORBIDDEN", message: "Bạn không có quyền xem dự án này" };
    const link = await tx.sheetLink.findUnique({ where: { projectId } });
    return { ok: true, data: link ? {
      url: `https://docs.google.com/spreadsheets/d/${link.spreadsheetId}/edit#gid=${link.sheetGid}`,
      spreadsheetTitle: link.spreadsheetTitle, sheetTitle: link.sheetTitle, lastImportedAt: link.lastImportedAt?.toISOString() ?? null,
    } : null };
  });
}

export async function previewSheetImportAction(input: {
  projectId: string; url: string; tabGid?: number | null; columnMap?: Partial<MasterfileColumnMap>;
}): Promise<ActionResult<SheetImportPreviewDTO>> {
  if (!workloadEnabled()) return unavailable;
  const { id } = await requireFeatureUser("WORKLOAD");
  try {
    return await previewSheetImport(prisma, gateway(), { id }, input);
  } catch {
    return unavailable;
  }
}

export async function applySheetImportAction(input: {
  projectId: string; url: string; tabGid?: number | null; columnMap?: Partial<MasterfileColumnMap>; fingerprint: string; requestId: string;
}) {
  if (!workloadEnabled()) return unavailable;
  const { id } = await requireFeatureUser("WORKLOAD");
  let result: Awaited<ReturnType<typeof applySheetImport>>;
  try {
    result = await applySheetImport(prisma, gateway(), { id }, input);
  } catch {
    return unavailable;
  }
  if (result.ok && /^[A-Za-z0-9_-]{1,128}$/.test(input.projectId)) {
    revalidatePath("/projects/" + input.projectId);
    revalidatePath("/tasks");
    revalidatePath("/workload");
    revalidatePath("/workload/schedule");
  }
  return result;
}

/** GS-08: đồng bộ sheet → app khi mở Gantt (force=false, bỏ qua nếu file không đổi) hoặc khi bấm Đồng bộ (force=true). */
export async function syncSheetAction(projectId: string, force = false): Promise<ActionResult<SheetSyncResult & { lastSyncedAt: string }>> {
  if (!workloadEnabled()) return unavailable;
  const { id } = await requireFeatureUser("WORKLOAD");
  let result: Awaited<ReturnType<typeof syncSheetLink>>;
  try {
    result = await syncSheetLink(prisma, gateway(), { projectId, actorId: id, force });
  } catch {
    return unavailable;
  }
  if (!result.ok) return result;
  const changed = result.data.createdTaskIds.length || result.data.updatedTasks || result.data.renamedGroups;
  if (changed && /^[A-Za-z0-9_-]{1,128}$/.test(projectId)) {
    revalidatePath("/projects/" + projectId);
    revalidatePath("/tasks");
    revalidatePath("/workload");
  }
  return { ok: true, data: { ...result.data, lastSyncedAt: new Date().toISOString() } };
}
