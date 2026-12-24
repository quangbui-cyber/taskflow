import ExcelJS from "exceljs";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import {
  DossierImportError,
  matchClient,
  matchOwner,
  parseDossierWorkbook,
  samePurchaseOrder,
  type ImportedDossier,
} from "@/lib/dossierImport";
import { DOSSIER_LIMITS, canManageDossiers, dateFromKey, summarizeDossier, todayKey } from "@/lib/dossiers";
import { FinanceImportError } from "@/lib/financeImport";
import { readXlsxUpload } from "@/lib/financeImportSave";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const maxDuration = 60;

export type DossierImportPreview = {
  fileName: string;
  clients: { id: string; name: string }[];
  sheets: {
    name: string;
    /** Khách trong app khớp với tên tab; null = chưa khớp, sẽ tạo khách mới hoặc chọn tay. */
    clientId: string | null;
    receivable: number;
    rows: {
      key: string;
      name: string;
      code: string;
      amount: number | null;
      next: string;
      group: string;
      ownerName: string | null;
      ownerMatched: boolean;
      exists: boolean;
    }[];
  }[];
};

const NEW_CLIENT = "new";
const clip = (value: string | null, max: number) => (value ? value.slice(0, max) : null);

/**
 * Nhập hồ sơ từ file Excel theo dõi. Không có `confirm`: chỉ đọc và trả bản xem trước.
 * `confirm=1` + `clients` (tab → khách): thêm các hồ sơ chưa có. Hồ sơ đã có trong app giữ nguyên,
 * vì app là nơi cập nhật chính sau lần nhập đầu.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Phiên đăng nhập đã hết hạn." }, { status: 401 });
  if (!canManageDossiers(user.role)) {
    return Response.json({ error: "Chỉ Admin và Kế toán được nhập hồ sơ từ Excel." }, { status: 403 });
  }

  try {
    const formData = await request.formData();
    const upload = await readXlsxUpload(formData.get("file"));
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(
        upload.data.buffer.slice(upload.data.byteOffset, upload.data.byteOffset + upload.data.byteLength) as ArrayBuffer
      );
    } catch {
      throw new DossierImportError("Không mở được file. File có thể bị hỏng hoặc đặt mật khẩu.");
    }
    const today = todayKey();
    const sheets = parseDossierWorkbook(workbook, today);
    const all = sheets.flatMap((sheet) => sheet.dossiers);
    const poNumbers = all.flatMap((dossier) => (dossier.poNumber ? [dossier.poNumber] : []));

    const [clients, users, existing, projects] = await Promise.all([
      prisma.client.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.user.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true, name: true } }),
      prisma.dossier.findMany({
        where: { OR: [{ importKey: { in: all.map((dossier) => dossier.key) } }, { poNumber: { in: poNumbers } }] },
        select: { importKey: true, poNumber: true },
      }),
      prisma.project.findMany({ where: { purchaseOrderNumber: { not: null } }, select: { id: true, purchaseOrderNumber: true } }),
    ]);
    const existingKeys = new Set(existing.map((dossier) => dossier.importKey));
    const existingPos = new Set(existing.map((dossier) => dossier.poNumber));
    const exists = (dossier: ImportedDossier) =>
      existingKeys.has(dossier.key) || Boolean(dossier.poNumber && existingPos.has(dossier.poNumber));

    if (formData.get("confirm") !== "1") {
      const preview: DossierImportPreview = {
        fileName: upload.name,
        clients,
        sheets: sheets.map((sheet) => {
          const rows = sheet.dossiers.map((dossier) => ({ dossier, summary: summarizeDossier(dossier, today) }));
          return {
            name: sheet.name,
            clientId: matchClient(sheet.name, clients)?.id ?? null,
            receivable: rows.reduce((total, row) => total + row.summary.receivable, 0),
            rows: rows.map(({ dossier, summary }) => ({
              key: dossier.key,
              name: dossier.name,
              code: dossier.poNumber ?? dossier.invoices[0]?.number ?? "",
              amount: summary.expected,
              next: summary.group === "cancelled" ? "Đã huỷ" : summary.next,
              group: summary.group,
              ownerName: matchOwner(dossier.ownerName, users)?.name ?? dossier.ownerName,
              ownerMatched: matchOwner(dossier.ownerName, users) !== null,
              exists: exists(dossier),
            })),
          };
        }),
      };
      return Response.json(preview);
    }

    let choices: Record<string, unknown>;
    try {
      choices = JSON.parse(String(formData.get("clients") ?? "{}")) as Record<string, unknown>;
    } catch {
      throw new DossierImportError("Chưa chọn khách hàng cho từng tab.");
    }
    const clientIds = new Set(clients.map((client) => client.id));
    for (const sheet of sheets) {
      const choice = choices[sheet.name];
      if (choice !== NEW_CLIENT && !(typeof choice === "string" && clientIds.has(choice))) {
        throw new DossierImportError(`Hãy chọn khách hàng cho tab ${sheet.name}.`);
      }
    }

    const created = await prisma.$transaction(
      async (tx) => {
        let count = 0;
        for (const sheet of sheets) {
          const fresh = sheet.dossiers.filter((dossier) => !exists(dossier));
          if (fresh.length === 0) continue;
          const choice = String(choices[sheet.name]);
          const clientId =
            choice === NEW_CLIENT
              ? (await tx.client.upsert({ where: { name: sheet.name }, create: { name: sheet.name }, update: {} })).id
              : choice;
          for (const dossier of fresh) {
            const date = dateFromKey;
            const project = dossier.poNumber
              ? projects.find((item) => samePurchaseOrder(item.purchaseOrderNumber ?? "", dossier.poNumber ?? ""))
              : null;
            const ownerNote =
              dossier.ownerName && !matchOwner(dossier.ownerName, users) ? `Phụ trách trong file: ${dossier.ownerName}` : null;
            await tx.dossier.create({
              data: {
                importKey: dossier.key,
                name: dossier.name.slice(0, DOSSIER_LIMITS.name),
                process: dossier.process,
                clientId,
                projectId: project?.id ?? null,
                ownerId: matchOwner(dossier.ownerName, users)?.id ?? null,
                clientContact: clip(dossier.clientContact, DOSSIER_LIMITS.contact),
                eventName: clip(dossier.eventName, DOSSIER_LIMITS.event),
                eventStart: date(dossier.eventStart),
                eventEnd: date(dossier.eventEnd),
                poNumber: clip(dossier.poNumber, DOSSIER_LIMITS.po),
                netAmount: dossier.netAmount,
                vatAmount: dossier.vatAmount,
                amount: dossier.amount,
                driveFolderUrl: dossier.driveFolderUrl,
                note: clip([dossier.note, ownerNote].filter(Boolean).join("\n"), DOSSIER_LIMITS.note),
                cancelledAt: dossier.cancelled ? new Date() : null,
                createdById: user.id,
                milestones: { create: dossier.milestones.map((item) => ({ step: item.step, doneOn: date(item.doneOn) })) },
                invoices: {
                  create: dossier.invoices.map((item) => ({
                    number: clip(item.number, DOSSIER_LIMITS.invoiceNumber),
                    issuedOn: date(item.issuedOn),
                    amount: item.amount,
                  })),
                },
                receipts: { create: dossier.receipts.map((item) => ({ receivedOn: date(item.receivedOn), amount: item.amount })) },
                files: {
                  create: dossier.links.map((link) => ({
                    step: link.step,
                    name: link.name.slice(0, 180),
                    mimeType: "text/uri-list",
                    size: 0,
                    url: link.url,
                    uploaderId: user.id,
                  })),
                },
              },
            });
            count += 1;
          }
        }
        return count;
      },
      { timeout: 50_000, maxWait: 10_000 }
    );

    revalidatePath("/dossiers");
    return Response.json({ saved: created });
  } catch (error) {
    if (error instanceof DossierImportError || error instanceof FinanceImportError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    // Không ghi nội dung file ra log vì có số tiền của khách.
    console.error("Dossier import failed", error instanceof Error ? error.name : "unknown");
    return Response.json({ error: "Không nhập được file. Vui lòng thử lại." }, { status: 500 });
  }
}
