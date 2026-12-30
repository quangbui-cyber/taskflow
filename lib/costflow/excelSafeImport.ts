import ExcelJS from "exceljs";
import { createHash } from "node:crypto";
import { ExcelIntakeSourceIssueError, previewWorkbookIntake, type ExcelIntakeMapping } from "./excelIntakeParser";
import { EXCEL_INTAKE_LIMITS, preflightExcelWorkbook, type ExcelWorkbookUpload } from "./excelIntakeSecurity";

export type SafeExcelImportReceipt = {
  bytes: Uint8Array;
  filename: string;
  originalSha256: string;
  transformedSha256: string;
  replacements: { sheet: string; cell: string; formula: string; value: string | number | boolean }[];
};

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const safeFilename = (filename: string) => {
  const base = filename.replace(/\.xlsx$/i, "").replace(/[\r\n"\\/]/g, "_").slice(0, 140) || "workbook";
  return `${base}-safe-import.xlsx`;
};

export async function createSafeExcelImportCopy(
  bytes: Uint8Array,
  mapping: ExcelIntakeMapping,
  upload: ExcelWorkbookUpload,
): Promise<SafeExcelImportReceipt> {
  await preflightExcelWorkbook(bytes, upload);
  let issue: ExcelIntakeSourceIssueError;
  try {
    await previewWorkbookIntake(bytes, mapping, upload);
    throw new Error("File không có ô công thức đầu vào cần tạo bản an toàn.");
  } catch (error) {
    if (!(error instanceof ExcelIntakeSourceIssueError)) throw error;
    issue = error;
  }
  if (issue.issue.formulas.some(item => !item.safeCopyAvailable || item.cachedValue === null)) {
    throw new Error("Có ô công thức không có giá trị Excel đã lưu hợp lệ. Hãy mở file và dán dưới dạng Giá trị.");
  }

  const workbook = new ExcelJS.Workbook();
  const source = Buffer.from(bytes);
  await workbook.xlsx.load(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as ArrayBuffer);
  const replacements = issue.issue.formulas.map(item => {
    const sheet = workbook.getWorksheet(item.sheet);
    const cell = sheet?.getCell(item.cell);
    if (!sheet || !cell || cell.type !== ExcelJS.ValueType.Formula || cell.formula !== item.formula || item.cachedValue === null) {
      throw new Error("File đã thay đổi trong lúc tạo bản an toàn. Hãy kiểm tra lại nguồn.");
    }
    const value = item.cachedValue;
    cell.value = value;
    return { sheet: item.sheet, cell: item.cell, formula: item.formula, value };
  });

  const originalSha256 = sha256(bytes);
  const provenance = JSON.stringify({
    version: 1,
    kind: "TASKFLOW_SAFE_EXCEL_IMPORT",
    originalFilename: upload.filename.slice(0, 180),
    originalSha256,
    replacements,
  });
  workbook.description = [workbook.description, provenance].filter(Boolean).join("\n");
  workbook.lastModifiedBy = "Creative Station TaskFlow — Safe Excel Import";
  workbook.modified = new Date();
  const output = new Uint8Array(await workbook.xlsx.writeBuffer());
  if (output.byteLength > EXCEL_INTAKE_LIMITS.compressedBytes) throw new Error("Bản nhập an toàn vượt giới hạn 4 MiB.");
  await preflightExcelWorkbook(output, { filename: safeFilename(upload.filename), mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  return {
    bytes: output,
    filename: safeFilename(upload.filename),
    originalSha256,
    transformedSha256: sha256(output),
    replacements,
  };
}
