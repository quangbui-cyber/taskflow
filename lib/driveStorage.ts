import { Prisma, type PrismaClient } from "@prisma/client";
import { ownerOf, ownerWhere, type WorkOwner } from "./workOwner";
import { loadClientResource, loadOpportunityResource } from "./crm/actor";
import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  DOCX_MIME,
  DriveNotConnectedError,
  GOOGLE_DOC_MIME_TYPE,
  createDriveFolder,
  driveConnected,
  driveFolderName,
  listDirectPermissions,
  recordDriveError,
  renameDriveItem,
  shareDriveItem,
  sharedDriveId,
  trashDriveItem,
  unshareDriveItem,
  uploadDriveFile,
} from "@/lib/googleDrive";

/**
 * Lưu file dự án và file task trên Shared Drive:
 *
 *   <năm>/<Tên dự án>/Tài liệu/          ← tab Tài liệu dự án, biên bản họp (Google Doc)
 *   <năm>/<Tên dự án>/Công việc/<task>/  ← tệp giao việc và tệp kết quả
 *
 * File luôn được ghi vào database trước (như cũ), rồi đẩy lên Drive và xoá nội dung khỏi database.
 * Nhờ vậy khi Drive chưa kết nối hoặc Google lỗi, app vẫn chạy và lần sau đẩy tiếp.
 */

const SYNC_STALE_MS = 10 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
export const DOCS_FOLDER_NAME = "Tài liệu";
export const TASKS_FOLDER_NAME = "Công việc";
export const COMPANY_DOCS_FOLDER_NAME = "Tài liệu công ty";
export const DOSSIERS_FOLDER_NAME = "Hồ sơ thanh toán";
export const MEETING_RECAPS_FOLDER_NAME = "Biên bản họp";

export const driveFolderKeys = {
  year: (year: number) => `year:${year}`,
  project: (projectId: string) => `project:${projectId}`,
  docs: (projectId: string) => `project:${projectId}:docs`,
  tasks: (projectId: string) => `project:${projectId}:tasks`,
  task: (taskId: string) => `task:${taskId}`,
  companyDocs: () => "company:docs",
  docSet: (setId: string) => `docset:${setId}`,
  dossiers: () => "dossiers",
  dossierClient: (clientId: string) => `dossiers:client:${clientId}`,
  dossier: (dossierId: string) => `dossier:${dossierId}`,
  meetingRecaps: () => "meeting-recaps",
  meetingRecapsYear: (year: number) => `meeting-recaps:${year}`,
};
export function ownerFolderKeys(owner: WorkOwner) {
  const root = `${owner.kind.toLowerCase()}:${owner.id}`;
  return { root, docs: `${root}:docs`, tasks: `${root}:tasks` };
}
export function rekeyPlan(from: WorkOwner, to: WorkOwner) {
  const a = ownerFolderKeys(from), b = ownerFolderKeys(to);
  return (["root", "docs", "tasks"] as const).map((key) => ({ from: a[key], to: b[key] }));
}
export async function rekeyOwnerFolders(db: PrismaClient | Prisma.TransactionClient, from: WorkOwner, to: WorkOwner) {
  let renamed = 0, skipped = 0;
  for (const pair of rekeyPlan(from, to)) {
    if (pair.from === pair.to || await db.driveFolder.findUnique({ where: { key: pair.to } })) { skipped++; continue; }
    try {
      const changed = await db.driveFolder.updateMany({ where: { key: pair.from }, data: { key: pair.to } });
      renamed += changed.count;
      if (!changed.count) skipped++;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") skipped++;
      else throw error;
    }
  }
  return { renamed, skipped };
}

/** Năm của dự án theo giờ Việt Nam (thư mục năm). */
export function projectYear(createdAt: Date) {
  return new Date(createdAt.getTime() + VN_OFFSET_MS).getUTCFullYear();
}

/** Biên bản họp lưu dạng .docx trong app, lên Drive thì thành Google Doc (bỏ đuôi .docx). */
export function googleDocName(name: string) {
  return name.replace(/\.docx$/i, "");
}

async function ensureFolder(key: string, name: string, parentId: string): Promise<string> {
  const existing = await prisma.driveFolder.findUnique({ where: { key } });
  if (existing) return existing.folderId;
  const folderId = await createDriveFolder(name, parentId);
  try {
    await prisma.driveFolder.create({ data: { key, folderId, name: driveFolderName(name) } });
    return folderId;
  } catch (error) {
    // Hai lượt cùng tạo một thư mục: giữ thư mục đã lưu trước, bỏ thư mục vừa tạo.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      await trashDriveItem(folderId).catch(() => undefined);
      const winner = await prisma.driveFolder.findUnique({ where: { key } });
      if (winner) return winner.folderId;
    }
    throw error;
  }
}

export async function projectYearFolder(createdAt: Date) {
  const year = projectYear(createdAt);
  return ensureFolder(driveFolderKeys.year(year), String(year), sharedDriveId());
}

async function projectFolder(projectId: string) {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { id: true, name: true, createdAt: true },
  });
  const yearId = await projectYearFolder(project.createdAt);
  const folderId = await ensureFolder(driveFolderKeys.project(project.id), project.name, yearId);
  return folderId;
}

export async function projectDocsFolder(projectId: string) {
  const root = await projectFolder(projectId);
  return ensureFolder(driveFolderKeys.docs(projectId), DOCS_FOLDER_NAME, root);
}
async function ownerRootFolder(owner: WorkOwner): Promise<string> {
  if (owner.kind === "PROJECT") return projectFolder(owner.id);
  const row = owner.kind === "OPPORTUNITY" ? await prisma.opportunity.findUniqueOrThrow({ where: { id: owner.id }, select: { name: true, createdAt: true } }) : await prisma.client.findUniqueOrThrow({ where: { id: owner.id }, select: { name: true, createdAt: true } });
  const category = owner.kind === "OPPORTUNITY" ? "Cơ hội" : "Khách hàng";
  let parent = await ensureFolder(`crm:${owner.kind.toLowerCase()}`, category, sharedDriveId());
  if (owner.kind === "OPPORTUNITY") {
    const year = projectYear(row.createdAt);
    parent = await ensureFolder(`crm:opportunity:year:${year}`, String(year), parent);
  }
  return ensureFolder(ownerFolderKeys(owner).root, row.name, parent);
}
export async function ownerDocsFolder(owner: WorkOwner) {
  if (owner.kind === "PROJECT") return projectDocsFolder(owner.id);
  const root = await ownerRootFolder(owner);
  return owner.kind === "CLIENT" ? root : ensureFolder(ownerFolderKeys(owner).docs, DOCS_FOLDER_NAME, root);
}
export async function ownerTasksFolder(owner: WorkOwner) {
  const root = await ownerRootFolder(owner);
  return ensureFolder(ownerFolderKeys(owner).tasks, TASKS_FOLDER_NAME, root);
}

export async function taskFolder(taskId: string) {
  const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId }, select: { id: true, title: true, projectId: true, opportunityId: true, clientId: true } });
  const tasksId = await ownerTasksFolder(ownerOf(task));
  return ensureFolder(driveFolderKeys.task(task.id), task.title, tasksId);
}

export async function companyDocsFolder() {
  return ensureFolder(driveFolderKeys.companyDocs(), COMPANY_DOCS_FOLDER_NAME, sharedDriveId());
}

/** Biên bản của cuộc họp không gắn dự án: "Biên bản họp/<năm họp>". */
export async function meetingRecapsFolder(year: number) {
  const root = await ensureFolder(driveFolderKeys.meetingRecaps(), MEETING_RECAPS_FOLDER_NAME, sharedDriveId());
  return ensureFolder(driveFolderKeys.meetingRecapsYear(year), String(year), root);
}

export async function documentSetFolder(setId: string) {
  const set = await prisma.documentSet.findUniqueOrThrow({
    where: { id: setId },
    select: { id: true, name: true },
  });
  const root = await companyDocsFolder();
  return ensureFolder(driveFolderKeys.docSet(set.id), set.name, root);
}

/** Tệp của hồ sơ thanh toán: "Hồ sơ thanh toán/<khách>/<hồ sơ>", không share theo thành viên dự án. */
export async function dossierFolder(dossierId: string) {
  const dossier = await prisma.dossier.findUniqueOrThrow({
    where: { id: dossierId },
    select: { id: true, name: true, client: { select: { id: true, name: true } } },
  });
  const root = await ensureFolder(driveFolderKeys.dossiers(), DOSSIERS_FOLDER_NAME, sharedDriveId());
  const clientId = await ensureFolder(driveFolderKeys.dossierClient(dossier.client.id), dossier.client.name, root);
  return ensureFolder(driveFolderKeys.dossier(dossier.id), dossier.name, clientId);
}

// ---------- Đẩy file lên Drive ----------

type PushResult = { pushed: number; failed: number; notConnected: boolean };

function staleBefore() {
  return new Date(Date.now() - SYNC_STALE_MS);
}

const pendingWhere = () => ({
  data: { not: null },
  OR: [{ driveSyncStartedAt: null }, { driveSyncStartedAt: { lt: staleBefore() } }],
});

async function pushProjectFile(id: string): Promise<boolean> {
  const claimedAt = new Date();
  const claim = await prisma.projectFile.updateMany({ where: { id, ...pendingWhere() }, data: { driveSyncStartedAt: claimedAt } });
  if (claim.count === 0) return false;
  try {
    const file = await prisma.projectFile.findUniqueOrThrow({
      where: { id },
      select: { id: true, projectId: true, opportunityId: true, clientId: true, name: true, mimeType: true, data: true, driveFileId: true },
    });
    if (!file.data) {
      await prisma.projectFile.updateMany({ where: { id, driveSyncStartedAt: claimedAt }, data: { driveSyncStartedAt: null } });
      return false;
    }
    const isRecap = Boolean(await prisma.meetingRecap.findFirst({ where: { projectFileId: id }, select: { id: true } }));
    const asDoc = isRecap && (file.mimeType === DOCX_MIME || file.mimeType === GOOGLE_DOC_MIME_TYPE);
    const name = asDoc ? googleDocName(file.name) : file.name;
    const driveFileId = await uploadDriveFile({
      name,
      mimeType: file.mimeType === GOOGLE_DOC_MIME_TYPE ? DOCX_MIME : file.mimeType,
      data: file.data,
      fileId: file.driveFileId ?? undefined,
      parentId: file.driveFileId ? undefined : await ownerDocsFolder(ownerOf(file)),
      convertTo: asDoc ? GOOGLE_DOC_MIME_TYPE : undefined,
    });
    // Chỉ xoá nội dung khỏi database nếu không ai ghi bản mới trong lúc đang đẩy.
    const done = await prisma.projectFile.updateMany({
      where: { id, driveSyncStartedAt: claimedAt },
      data: {
        driveFileId,
        data: null,
        driveSyncStartedAt: null,
        ...(asDoc ? { mimeType: GOOGLE_DOC_MIME_TYPE, name } : {}),
      },
    });
    return done.count > 0;
  } catch (error) {
    await prisma.projectFile.updateMany({ where: { id, driveSyncStartedAt: claimedAt }, data: { driveSyncStartedAt: null } });
    throw error;
  }
}

async function pushTaskFile(id: string): Promise<boolean> {
  const claimedAt = new Date();
  const claim = await prisma.taskFile.updateMany({ where: { id, ...pendingWhere() }, data: { driveSyncStartedAt: claimedAt } });
  if (claim.count === 0) return false;
  try {
    const file = await prisma.taskFile.findUniqueOrThrow({
      where: { id },
      select: { id: true, taskId: true, name: true, mimeType: true, data: true, driveFileId: true },
    });
    if (!file.data) {
      await prisma.taskFile.updateMany({ where: { id, driveSyncStartedAt: claimedAt }, data: { driveSyncStartedAt: null } });
      return false;
    }
    const driveFileId = await uploadDriveFile({
      name: file.name,
      mimeType: file.mimeType,
      data: file.data,
      fileId: file.driveFileId ?? undefined,
      parentId: file.driveFileId ? undefined : await taskFolder(file.taskId),
    });
    const done = await prisma.taskFile.updateMany({
      where: { id, driveSyncStartedAt: claimedAt },
      data: { driveFileId, data: null, driveSyncStartedAt: null },
    });
    return done.count > 0;
  } catch (error) {
    await prisma.taskFile.updateMany({ where: { id, driveSyncStartedAt: claimedAt }, data: { driveSyncStartedAt: null } });
    throw error;
  }
}

export async function pushDocumentFile(id: string): Promise<boolean> {
  const claimedAt = new Date();
  const claim = await prisma.documentFile.updateMany({ where: { id, ...pendingWhere() }, data: { driveSyncStartedAt: claimedAt } });
  if (claim.count === 0) return false;
  try {
    const file = await prisma.documentFile.findUniqueOrThrow({
      where: { id },
      select: { id: true, setId: true, fileName: true, mimeType: true, data: true, driveFileId: true },
    });
    if (!file.data) {
      await prisma.documentFile.updateMany({ where: { id, driveSyncStartedAt: claimedAt }, data: { driveSyncStartedAt: null } });
      return false;
    }
    const driveFileId = await uploadDriveFile({
      name: file.fileName,
      mimeType: file.mimeType,
      data: file.data,
      fileId: file.driveFileId ?? undefined,
      parentId: file.driveFileId ? undefined : await documentSetFolder(file.setId),
    });
    const done = await prisma.documentFile.updateMany({
      where: { id, driveSyncStartedAt: claimedAt },
      data: { driveFileId, data: null, driveSyncStartedAt: null },
    });
    return done.count > 0;
  } catch (error) {
    await prisma.documentFile.updateMany({ where: { id, driveSyncStartedAt: claimedAt }, data: { driveSyncStartedAt: null } });
    throw error;
  }
}

async function pushDossierFile(id: string): Promise<boolean> {
  const claimedAt = new Date();
  const claim = await prisma.dossierFile.updateMany({ where: { id, ...pendingWhere() }, data: { driveSyncStartedAt: claimedAt } });
  if (claim.count === 0) return false;
  const release = () =>
    prisma.dossierFile.updateMany({ where: { id, driveSyncStartedAt: claimedAt }, data: { driveSyncStartedAt: null } });
  try {
    const file = await prisma.dossierFile.findUniqueOrThrow({
      where: { id },
      select: { dossierId: true, name: true, mimeType: true, data: true, driveFileId: true },
    });
    if (!file.data) {
      await release();
      return false;
    }
    const driveFileId = await uploadDriveFile({
      name: file.name,
      mimeType: file.mimeType,
      data: file.data,
      fileId: file.driveFileId ?? undefined,
      parentId: file.driveFileId ? undefined : await dossierFolder(file.dossierId),
    });
    const done = await prisma.dossierFile.updateMany({
      where: { id, driveSyncStartedAt: claimedAt },
      data: { driveFileId, data: null, driveSyncStartedAt: null },
    });
    return done.count > 0;
  } catch (error) {
    await release();
    throw error;
  }
}

/**
 * Đẩy các file còn nằm trong database lên Drive. Gọi sau mỗi lần tải lên (trong `after`),
 * trong cron hằng đêm và từ nút "Chuyển file cũ" của Admin. Không bao giờ ném lỗi ra ngoài.
 */
export async function pushPendingFiles(options: { projectId?: string; owner?: WorkOwner; limit?: number; deadline?: number } = {}): Promise<PushResult> {
  const result: PushResult = { pushed: 0, failed: 0, notConnected: false };
  if (!(await driveConnected())) return { ...result, notConnected: true };
  const limit = options.limit ?? 50;
  const deadline = options.deadline ?? Date.now() + 45_000;
  const scope = options.owner ? ownerWhere(options.owner) : options.projectId ? { projectId: options.projectId } : {};

  const projectFiles = await prisma.projectFile.findMany({
    where: { ...pendingWhere(), ...scope },
    select: { id: true, projectId: true, opportunityId: true, clientId: true },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  const taskFiles = await prisma.taskFile.findMany({
    where: { ...pendingWhere(), task: scope },
    select: { id: true, task: { select: { projectId: true, opportunityId: true, clientId: true } } },
    orderBy: { createdAt: "asc" },
    take: Math.max(0, limit - projectFiles.length),
  });
  const docFiles = options.projectId || options.owner
    ? []
    : await prisma.documentFile.findMany({
        where: pendingWhere(),
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: Math.max(0, limit - projectFiles.length - taskFiles.length),
      });

  const dossierFiles = options.projectId
    ? []
    : await prisma.dossierFile.findMany({
        where: pendingWhere(),
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: Math.max(0, limit - projectFiles.length - taskFiles.length - docFiles.length),
      });

  const jobs = [
    ...projectFiles.map((row) => ({ owner: ownerOf(row), run: () => pushProjectFile(row.id) })),
    ...taskFiles.map((row) => ({ owner: ownerOf(row.task), run: () => pushTaskFile(row.id) })),
    ...docFiles.map((row) => ({ owner: null, run: () => pushDocumentFile(row.id) })),
    ...dossierFiles.map((row) => ({ owner: null, run: () => pushDossierFile(row.id) })),
  ];
  // Dự án có file vừa lên Drive (thư mục có thể mới tạo) thì share quyền xem ngay.
  const touchedOwners = new Map<string, WorkOwner>();
  let lastError: string | null = null;
  for (const job of jobs) {
    if (Date.now() > deadline) break;
    try {
      if (await job.run()) {
        result.pushed += 1;
        if (job.owner) touchedOwners.set(`${job.owner.kind}:${job.owner.id}`, job.owner);
      }
    } catch (error) {
      if (error instanceof DriveNotConnectedError) return { ...result, notConnected: true };
      result.failed += 1;
      lastError = error instanceof Error ? error.message : "Không rõ lỗi";
      console.error("Drive upload failed", error);
    }
  }
  if (lastError) await recordDriveError(`Không đẩy được ${result.failed} file lên Drive: ${lastError}`);
  for (const owner of touchedOwners.values()) await syncOwnerSharingSafe(owner);
  return result;
}

export async function pendingDriveFileCounts() {
  const [projectFiles, taskFiles, docFiles, dossierFiles, onDrive] = await Promise.all([
    prisma.projectFile.count({ where: { data: { not: null } } }),
    prisma.taskFile.count({ where: { data: { not: null } } }),
    prisma.documentFile.count({ where: { data: { not: null } } }),
    prisma.dossierFile.count({ where: { data: { not: null } } }),
    Promise.all([
      prisma.projectFile.count({ where: { driveFileId: { not: null }, data: null } }),
      prisma.taskFile.count({ where: { driveFileId: { not: null }, data: null } }),
      prisma.documentFile.count({ where: { driveFileId: { not: null }, data: null } }),
      prisma.dossierFile.count({ where: { driveFileId: { not: null }, data: null } }),
    ]).then((counts) => counts.reduce((total, count) => total + count, 0)),
  ]);
  return { pending: projectFiles + taskFiles + docFiles + dossierFiles, onDrive };
}

// ---------- Xoá ----------

/** Xoá file trong app thì đưa file trên Drive vào thùng rác. */
export async function trashDriveFileSafe(driveFileId: string | null | undefined) {
  if (!driveFileId) return;
  try {
    await trashDriveItem(driveFileId);
  } catch (error) {
    if (!(error instanceof DriveNotConnectedError)) console.error("Drive trash failed", error);
  }
}

async function trashFolderKeys(keys: string[]) {
  const folders = await prisma.driveFolder.findMany({ where: { key: { in: keys } } });
  for (const folder of folders) await trashDriveFileSafe(folder.folderId);
  await prisma.driveFolder.deleteMany({ where: { key: { in: keys } } });
}

export async function trashProjectFolderSafe(projectId: string, taskIds: string[]) {
  try {
    const root = await prisma.driveFolder.findUnique({ where: { key: driveFolderKeys.project(projectId) } });
    // Thùng rác thư mục dự án là đủ (thư mục con đi theo); chỉ dọn bản ghi trong database.
    if (root) await trashDriveFileSafe(root.folderId);
    await prisma.driveFolder.deleteMany({
      where: {
        key: {
          in: [
            driveFolderKeys.project(projectId),
            driveFolderKeys.docs(projectId),
            driveFolderKeys.tasks(projectId),
            ...taskIds.map(driveFolderKeys.task),
          ],
        },
      },
    });
  } catch (error) {
    console.error("Drive project cleanup failed", error);
  }
}

export async function trashTaskFolderSafe(taskId: string) {
  try {
    await trashFolderKeys([driveFolderKeys.task(taskId)]);
  } catch (error) {
    console.error("Drive task cleanup failed", error);
  }
}

export async function trashDocumentSetFolderSafe(setId: string) {
  try {
    await trashFolderKeys([driveFolderKeys.docSet(setId)]);
  } catch (error) {
    console.error("Drive document set cleanup failed", error);
  }
}

export async function trashDossierFolderSafe(dossierId: string) {
  try {
    await trashFolderKeys([driveFolderKeys.dossier(dossierId)]);
  } catch (error) {
    console.error("Drive dossier cleanup failed", error);
  }
}

// ---------- Quyền xem ----------

/** Việc cần làm để quyền trên Drive khớp với danh sách người được xem trong app. */
export function sharingChanges(
  current: { id: string; email: string; inherited: boolean }[],
  desiredEmails: string[],
  ownerEmail: string
) {
  const desired = new Set(desiredEmails.map((email) => email.toLowerCase()));
  desired.delete(ownerEmail.toLowerCase());
  const direct = current.filter((permission) => !permission.inherited);
  const has = new Set(current.map((permission) => permission.email));
  return {
    add: [...desired].filter((email) => !has.has(email)).sort(),
    remove: direct.filter((permission) => !desired.has(permission.email) && permission.email !== ownerEmail.toLowerCase()),
  };
}

/** Thành viên dự án và Admin (đang hoạt động) được xem thư mục dự án. */
export async function syncProjectSharing(projectId: string) {
  const folder = await prisma.driveFolder.findUnique({ where: { key: driveFolderKeys.project(projectId) } });
  if (!folder) return { added: 0, removed: 0, failed: [] as string[] };
  const [members, admins, connection] = await Promise.all([
    prisma.projectMember.findMany({
      where: { projectId, user: { isActive: true, deletedAt: null } },
      select: { user: { select: { email: true } } },
    }),
    prisma.user.findMany({ where: { role: "ADMIN", isActive: true, deletedAt: null }, select: { email: true } }),
    prisma.googleDriveConnection.findUnique({ where: { id: "default" }, select: { email: true } }),
  ]);
  const desired = [...members.map((row) => row.user.email), ...admins.map((row) => row.email)];
  const current = await listDirectPermissions(folder.folderId);
  const changes = sharingChanges(current, desired, connection?.email ?? "");
  const failed: string[] = [];
  for (const email of changes.add) {
    // Gmail cá nhân có thể bị chặn nếu Workspace không cho chia sẻ ra ngoài tên miền.
    await shareDriveItem(folder.folderId, email).catch(() => failed.push(email));
  }
  for (const permission of changes.remove) await unshareDriveItem(folder.folderId, permission.id);
  if (failed.length > 0) await recordDriveError(`Không share được thư mục dự án cho: ${failed.join(", ")}`);
  return { added: changes.add.length - failed.length, removed: changes.remove.length, failed };
}

/** Gọi sau khi thêm/gỡ thành viên; lỗi chỉ ghi log, nightly sync sẽ sửa lại. */
export async function syncProjectSharingSafe(projectId?: string) {
  if (!projectId) return;
  try {
    if (await driveConnected()) await syncProjectSharing(projectId);
  } catch (error) {
    if (!(error instanceof DriveNotConnectedError)) console.error("Drive sharing sync failed", error);
  }
}
export async function syncOwnerSharingSafe(owner: WorkOwner) {
  if (owner.kind === "PROJECT") return syncProjectSharingSafe(owner.id);
  try {
    if (!await driveConnected()) return;
    const resource = owner.kind === "CLIENT" ? await loadClientResource(prisma, owner.id) : await loadOpportunityResource(prisma, owner.id);
    if (!resource) return;
    const [folder, members, managers, connection] = await Promise.all([
      prisma.driveFolder.findUnique({ where: { key: ownerFolderKeys(owner).root } }),
      owner.kind === "OPPORTUNITY" ? prisma.opportunityMember.findMany({ where: { opportunityId: owner.id }, select: { userId: true } }) : [],
      resource.teamId ? prisma.crmTeamManager.findMany({ where: { teamId: resource.teamId }, select: { userId: true } }) : [],
      prisma.googleDriveConnection.findUnique({ where: { id: "default" }, select: { email: true } }),
    ]);
    if (!folder) return;
    const ids = [...members.map((m) => m.userId), ...managers.map((m) => m.userId), ...(resource.picUserId ? [resource.picUserId] : [])];
    const users = await prisma.user.findMany({ where: { id: { in: ids }, isActive: true, deletedAt: null }, select: { email: true } });
    const changes = sharingChanges(await listDirectPermissions(folder.folderId), users.map((u) => u.email), connection?.email ?? "");
    for (const email of changes.add) await shareDriveItem(folder.folderId, email);
    for (const permission of changes.remove) await unshareDriveItem(folder.folderId, permission.id);
  } catch (error) { if (!(error instanceof DriveNotConnectedError)) console.warn("CRM Drive sharing sync failed."); }
}

/** Đổi tên dự án/task thì đổi tên thư mục. */
export async function renameDriveFolderSafe(key: string, name: string) {
  try {
    const folder = await prisma.driveFolder.findUnique({ where: { key } });
    const next = driveFolderName(name);
    if (!folder || folder.name === next || !(await driveConnected())) return;
    await renameDriveItem(folder.folderId, next);
    await prisma.driveFolder.update({ where: { key }, data: { name: next } });
  } catch (error) {
    if (!(error instanceof DriveNotConnectedError)) console.error("Drive rename failed", error);
  }
}

/** Cron hằng đêm: đẩy file còn sót, sửa tên thư mục, đối chiếu quyền của mọi dự án đã có thư mục. */
export async function nightlyDriveSync(deadline: number) {
  if (!(await driveConnected())) return { skipped: true };
  const push = await pushPendingFiles({ limit: 200, deadline: deadline - 15_000 });
  const folders = await prisma.driveFolder.findMany({ where: { key: { startsWith: "project:" } } });
  const projectIds = folders.filter((folder) => folder.key.split(":").length === 2).map((folder) => folder.key.slice(8));
  const projects = await prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } });
  let synced = 0;
  for (const project of projects) {
    if (Date.now() > deadline) break;
    await renameDriveFolderSafe(driveFolderKeys.project(project.id), project.name);
    try {
      await syncProjectSharing(project.id);
      synced += 1;
    } catch (error) {
      if (error instanceof DriveNotConnectedError) break;
      console.error("Drive nightly sharing failed", project.id, error);
    }
  }
  const crmFolders = await prisma.driveFolder.findMany({ where: { OR: [{ key: { startsWith: "opportunity:" } }, { key: { startsWith: "client:" } }] }, select: { key: true } });
  for (const folder of crmFolders) {
    if (Date.now() > deadline) break;
    const [kind, id, suffix] = folder.key.split(":");
    if (suffix || !id) continue;
    await syncOwnerSharingSafe({ kind: kind === "opportunity" ? "OPPORTUNITY" : "CLIENT", id });
  }
  return { skipped: false, ...push, synced };
}

/** Gọi trong server action/route: chạy sau khi đã trả kết quả cho người dùng. */
export function queueDriveSharingSync(projectId: string) {
  after(() => syncProjectSharingSafe(projectId));
}

export function queueDrivePush(projectId: string) {
  after(async () => {
    await pushPendingFiles({ projectId });
  });
}
export function queueOwnerDrivePush(owner: WorkOwner) {
  after(async () => { await pushPendingFiles({ owner }); });
}
