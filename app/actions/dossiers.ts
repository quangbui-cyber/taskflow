"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireUser } from "@/lib/auth";
import {
  DOSSIER_LIMITS,
  canManageDossiers,
  canViewDossiers,
  dateFromKey,
  isDossierProcess,
  isMilestoneStep,
  parseDateKey,
  parseMoney,
  readDossierInput,
  readText,
  todayKey,
  type DossierInput,
} from "@/lib/dossiers";
import { driveFolderKeys, renameDriveFolderSafe, trashDossierFolderSafe } from "@/lib/driveStorage";
import { prisma } from "@/lib/prisma";

export type DossierState = { error?: string; success?: string; savedId?: string };

const FORBIDDEN = { error: "Bạn không có quyền cập nhật hồ sơ." };

function refresh(id?: string) {
  revalidatePath("/dossiers");
  if (id) revalidatePath(`/dossiers/${id}`);
}

/** Khách, dự án, người phụ trách gửi lên phải có thật. */
async function checkReferences(input: DossierInput) {
  const [client, project, owner] = await Promise.all([
    prisma.client.findUnique({ where: { id: input.clientId }, select: { id: true } }),
    input.projectId ? prisma.project.findUnique({ where: { id: input.projectId }, select: { id: true } }) : true,
    input.ownerId ? prisma.user.findFirst({ where: { id: input.ownerId, deletedAt: null }, select: { id: true } }) : true,
  ]);
  if (!client) return "Khách hàng không còn trong danh mục.";
  if (!project) return "Dự án không còn tồn tại.";
  if (!owner) return "Người phụ trách không còn tài khoản.";
  return null;
}

function toData(input: DossierInput) {
  return { ...input, eventStart: dateFromKey(input.eventStart), eventEnd: dateFromKey(input.eventEnd) };
}

function saveError(error: unknown): DossierState {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") return { error: "Mã PO này đã có trong một hồ sơ khác." };
    if (error.code === "P2025") return { error: "Hồ sơ không còn tồn tại." };
  }
  throw error;
}

export async function saveDossier(_prev: DossierState, formData: FormData): Promise<DossierState> {
  const user = await requireUser();
  if (!canViewDossiers(user.role)) return FORBIDDEN;
  const input = readDossierInput(formData);
  if ("error" in input) return input;
  const problem = await checkReferences(input);
  if (problem) return { error: problem };

  const id = readText(formData.get("id"));
  // Có mã PO nghĩa là đã nhận PO.
  const hasPo = input.process === "PO" && input.poNumber !== null;
  try {
    if (!id) {
      const created = await prisma.dossier.create({
        data: { ...toData(input), createdById: user.id, ...(hasPo ? { milestones: { create: { step: "PO" } } } : {}) },
        select: { id: true },
      });
      refresh();
      return { success: "Đã thêm hồ sơ.", savedId: created.id };
    }
    await prisma.$transaction([
      prisma.dossier.update({ where: { id }, data: toData(input) }),
      ...(hasPo
        ? [
            prisma.dossierMilestone.upsert({
              where: { dossierId_step: { dossierId: id, step: "PO" } },
              create: { dossierId: id, step: "PO" },
              update: {},
            }),
          ]
        : []),
    ]);
  } catch (error) {
    return saveError(error);
  }
  after(() => renameDriveFolderSafe(driveFolderKeys.dossier(id), input.name));
  refresh(id);
  return { success: "Đã lưu hồ sơ.", savedId: id };
}

async function editableDossier(id: string) {
  const user = await requireUser();
  if (!canViewDossiers(user.role)) return FORBIDDEN;
  const dossier = await prisma.dossier.findUnique({ where: { id }, select: { id: true, process: true } });
  if (!dossier || !isDossierProcess(dossier.process)) return { error: "Hồ sơ không còn tồn tại." };
  return { user, id: dossier.id, process: dossier.process };
}

/** Ngày trong quá khứ hoặc hôm nay; mốc đã xong không thể ở tương lai. */
function readPastDate(value: unknown) {
  const date = parseDateKey(value);
  if (date === undefined) return { error: "Ngày không hợp lệ." };
  if (date && date > todayKey()) return { error: "Ngày không được ở tương lai." };
  return { date };
}

export async function completeDossierStep(_prev: DossierState, formData: FormData): Promise<DossierState> {
  const dossier = await editableDossier(readText(formData.get("dossierId")));
  if ("error" in dossier) return dossier;
  const step = formData.get("step");
  if (!isMilestoneStep(dossier.process, step)) return { error: "Bước không hợp lệ." };
  const read = readPastDate(formData.get("date"));
  if ("error" in read) return read;
  const doneOn = dateFromKey(read.date);
  await prisma.dossierMilestone.upsert({
    where: { dossierId_step: { dossierId: dossier.id, step } },
    create: { dossierId: dossier.id, step, doneOn },
    update: { doneOn },
  });
  refresh(dossier.id);
  return { success: "Đã cập nhật bước." };
}

export async function reopenDossierStep(dossierId: string, step: string): Promise<DossierState> {
  const dossier = await editableDossier(dossierId);
  if ("error" in dossier) return dossier;
  await prisma.dossierMilestone.deleteMany({ where: { dossierId: dossier.id, step } });
  refresh(dossier.id);
  return { success: "Đã mở lại bước." };
}

/** Thêm hoặc sửa một hoá đơn / một khoản tiền về. */
export async function saveDossierMoney(_prev: DossierState, formData: FormData): Promise<DossierState> {
  const dossier = await editableDossier(readText(formData.get("dossierId")));
  if ("error" in dossier) return dossier;
  const kind = formData.get("kind");
  if (kind !== "invoice" && kind !== "receipt") return { error: "Loại khoản tiền không hợp lệ." };
  const amount = parseMoney(formData.get("amount"));
  if (amount === null || Number.isNaN(amount) || amount <= 0) return { error: "Hãy nhập số tiền lớn hơn 0." };
  const read = readPastDate(formData.get("date"));
  if ("error" in read) return read;
  const date = dateFromKey(read.date);
  const id = readText(formData.get("id"));

  if (kind === "invoice") {
    const number = readText(formData.get("number"));
    if (number.length > DOSSIER_LIMITS.invoiceNumber) return { error: "Số hoá đơn quá dài." };
    const data = { number: number || null, issuedOn: date, amount };
    if (id) {
      const updated = await prisma.dossierInvoice.updateMany({ where: { id, dossierId: dossier.id }, data });
      if (updated.count === 0) return { error: "Hoá đơn không còn tồn tại." };
    } else {
      await prisma.dossierInvoice.create({ data: { dossierId: dossier.id, ...data } });
    }
  } else {
    const data = { receivedOn: date, amount };
    if (id) {
      const updated = await prisma.dossierReceipt.updateMany({ where: { id, dossierId: dossier.id }, data });
      if (updated.count === 0) return { error: "Khoản tiền không còn tồn tại." };
    } else {
      await prisma.dossierReceipt.create({ data: { dossierId: dossier.id, ...data } });
    }
  }
  refresh(dossier.id);
  return { success: kind === "invoice" ? "Đã lưu hoá đơn." : "Đã ghi nhận tiền về." };
}

export async function deleteDossierMoney(dossierId: string, kind: "invoice" | "receipt", id: string): Promise<DossierState> {
  const dossier = await editableDossier(dossierId);
  if ("error" in dossier) return dossier;
  const where = { id, dossierId: dossier.id };
  if (kind === "invoice") await prisma.dossierInvoice.deleteMany({ where });
  else await prisma.dossierReceipt.deleteMany({ where });
  refresh(dossier.id);
  return { success: kind === "invoice" ? "Đã xoá hoá đơn." : "Đã xoá khoản tiền." };
}

export async function clearDossierBlocker(dossierId: string): Promise<DossierState> {
  const dossier = await editableDossier(dossierId);
  if ("error" in dossier) return dossier;
  await prisma.dossier.update({ where: { id: dossier.id }, data: { blocker: null } });
  refresh(dossier.id);
  return { success: "Đã gỡ vướng mắc." };
}

export async function setDossierCancelled(dossierId: string, cancelled: boolean): Promise<DossierState> {
  const dossier = await editableDossier(dossierId);
  if ("error" in dossier) return dossier;
  await prisma.dossier.update({ where: { id: dossier.id }, data: { cancelledAt: cancelled ? new Date() : null } });
  refresh(dossier.id);
  return { success: cancelled ? "Đã huỷ hồ sơ." : "Đã mở lại hồ sơ." };
}

export async function deleteDossier(dossierId: string): Promise<DossierState> {
  const dossier = await editableDossier(dossierId);
  if ("error" in dossier) return dossier;
  if (!canManageDossiers(dossier.user.role)) return { error: "Chỉ Admin và Kế toán được xoá hồ sơ." };
  await prisma.dossier.delete({ where: { id: dossier.id } });
  after(() => trashDossierFolderSafe(dossier.id));
  refresh();
  return { success: "Đã xoá hồ sơ." };
}
