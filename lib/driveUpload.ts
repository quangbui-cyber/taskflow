import { jwtVerify, SignJWT } from "jose";
import { prisma } from "@/lib/prisma";
import { MAX_DRIVE_FILE_SIZE, validateUploadMeta, type UploadMeta } from "@/lib/projectFiles";
import { canViewDossiers, isDossierProcess, isDossierStep, type DossierStepKey } from "@/lib/dossiers";
import { isTaskFileKind } from "@/lib/taskFiles";
import { assertTaskAccess, assertOwnerAccess } from "./taskAccess";
import { parseOwnerInput, type WorkOwnerKind } from "./workOwner";
import { crmAllowed } from "./crm/access";

/**
 * Tải file thẳng từ trình duyệt lên Drive:
 * 1. app kiểm quyền và mở phiên tải lên Drive, trả kèm một vé có chữ ký;
 * 2. trình duyệt đẩy file lên Drive;
 * 3. trình duyệt gửi lại vé + mã file, app kiểm file trên Drive đúng thư mục, đúng dung lượng rồi mới lưu.
 */

const AUDIENCE = "drive-upload";
const TICKET_MAX_AGE = 2 * 60 * 60;

export type UploadTarget =
  | { type: "project"; projectId: string }
  | { type: "opportunity" | "client"; id: string }
  | { type: "task"; taskId: string; kind: "BRIEF" | "RESULT" }
  | { type: "dossier"; dossierId: string; step: DossierStepKey };

export type UploadTicket = UploadMeta & {
  target: UploadTarget;
  /** Null với hồ sơ thanh toán (không nằm trong thư mục dự án) và với khách/cơ hội. */
  projectId?: string | null;
  ownerKind?: WorkOwnerKind;
  ownerId?: string;
  folderId: string;
  userId: string;
};

function secret() {
  const raw = process.env.SESSION_SECRET;
  if (!raw) throw new Error("SESSION_SECRET is required.");
  return new TextEncoder().encode(raw);
}

export async function signUploadTicket(ticket: UploadTicket) {
  return new SignJWT({ ticket })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("mycreative")
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${TICKET_MAX_AGE}s`)
    .sign(secret());
}

export async function verifyUploadTicket(token: string): Promise<UploadTicket> {
  const { payload } = await jwtVerify(token, secret(), { issuer: "mycreative", audience: AUDIENCE });
  const ticket = payload.ticket as UploadTicket | undefined;
  if (!ticket || typeof ticket.folderId !== "string" || typeof ticket.userId !== "string") {
    throw new Error("Invalid upload ticket.");
  }
  // Hồ sơ thanh toán không thuộc dự án, cơ hội hay khách nên vé không có owner.
  if (ticket.target?.type === "dossier") return ticket;
  const owner = parseOwnerInput(ticket.ownerKind ?? "PROJECT", ticket.ownerId ?? ticket.projectId);
  if (!owner) throw new Error("Invalid upload owner.");
  ticket.ownerKind = owner.kind;
  ticket.ownerId = owner.id;
  return ticket;
}

/** Đọc yêu cầu tải lên từ trình duyệt. */
export function parseUploadRequest(body: unknown): { target: UploadTarget; meta: UploadMeta } {
  const input = (body ?? {}) as Record<string, unknown>;
  const meta = validateUploadMeta(
    { name: String(input.name ?? ""), type: String(input.mimeType ?? ""), size: Number(input.size) },
    MAX_DRIVE_FILE_SIZE,
    { allowXml: input.target === "dossier" }
  );
  if (input.target === "project" && typeof input.projectId === "string") {
    return { target: { type: "project", projectId: input.projectId }, meta };
  }
  const kind = input.target ?? input.kind;
  if (kind === "opportunity" || kind === "client") {
    const id = input.id ?? (kind === "opportunity" ? input.opportunityId : input.clientId);
    if (parseOwnerInput(kind.toUpperCase(), id)) return { target: { type: kind, id: id as string }, meta };
  }
  if (input.target === "task" && typeof input.taskId === "string" && isTaskFileKind(input.kind)) {
    return { target: { type: "task", taskId: input.taskId, kind: input.kind }, meta };
  }
  if (input.target === "dossier" && typeof input.dossierId === "string" && typeof input.step === "string") {
    // Bước có đúng với quy trình của hồ sơ hay không được kiểm trong uploadAccess.
    return { target: { type: "dossier", dossierId: input.dossierId, step: input.step as DossierStepKey }, meta };
  }
  throw new Error("Nơi lưu tệp không hợp lệ.");
}

/** Người dùng có được tải file vào dự án / task này không; trả về dự án và task (nếu có). */
export async function uploadAccess(target: UploadTarget, user: { id: string; role: string }) {
  if (target.type === "dossier") {
    if (!canViewDossiers(user.role)) return null;
    const dossier = await prisma.dossier.findUnique({ where: { id: target.dossierId }, select: { process: true } });
    return dossier && isDossierProcess(dossier.process) && isDossierStep(dossier.process, target.step)
      ? { owner: null, projectId: "", task: null }
      : null;
  }
  if (target.type === "project") {
    const project = await prisma.project.findFirst({
      where: user.role === "ADMIN" ? { id: target.projectId } : { id: target.projectId, members: { some: { userId: user.id } } },
      select: { id: true },
    });
    const owner = project ? parseOwnerInput("PROJECT", project.id) : null;
    return project && owner ? { owner, projectId: project.id, task: null } : null;
  }
  if (target.type === "task") {
    const access = await assertTaskAccess(prisma, user, target.taskId, "EDIT");
    if (!("task" in access) || (access.task.owner.kind !== "PROJECT" && !(await crmAllowed(user)))) return null;
    return { owner: access.task.owner, projectId: access.task.projectId, task: access.task };
  }
  const owner = parseOwnerInput(target.type.toUpperCase(), target.id);
  if (!owner || (owner.kind !== "PROJECT" && !(await crmAllowed(user)))) return null;
  const access = await assertOwnerAccess(prisma, user, owner, "CREATE_TASK");
  return "ok" in access ? { owner, projectId: null, task: null } : null;
}

