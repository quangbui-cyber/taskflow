import {
  MAX_PROJECT_FILE_SIZE,
  validateUploadMeta,
  type ProjectUpload,
} from "@/lib/projectFiles";

export const EVIDENCE_GOOGLE_DOC_MIME_TYPE = "application/vnd.google-apps.document";
export const EVIDENCE_DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type ProjectFileEvidenceSource = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  data: Uint8Array | null;
  driveFileId: string | null;
};

export type DriveDownloader = (fileId: string, mimeType: string) => Promise<Response>;

function exportedGoogleDocName(rawName: string): string {
  const trimmed = rawName.trim() || "Tai-lieu";
  return trimmed.toLowerCase().endsWith(".docx") ? trimmed : `${trimmed}.docx`;
}

export async function loadProjectFileBytesForEvidence(
  file: ProjectFileEvidenceSource,
  downloadFromDrive?: DriveDownloader,
): Promise<ProjectUpload> {
  if (file.data && file.data.byteLength > 0) {
    const meta = validateUploadMeta(
      { name: file.name, type: file.mimeType, size: file.data.byteLength },
      MAX_PROJECT_FILE_SIZE,
    );
    const copy = new Uint8Array(new ArrayBuffer(file.data.byteLength));
    copy.set(file.data);
    return { ...meta, data: copy };
  }

  if (!file.driveFileId) {
    throw new Error("Tài liệu nguồn không có nội dung để đóng băng làm minh chứng.");
  }

  const isGoogleDoc = file.mimeType === EVIDENCE_GOOGLE_DOC_MIME_TYPE;
  if (!isGoogleDoc && file.size > MAX_PROJECT_FILE_SIZE) {
    throw new Error("Minh chứng lấy từ tài liệu dự án trên Google Drive tối đa 4 MiB.");
  }

  let response: Response;
  try {
    const downloader =
      downloadFromDrive ?? (await import("@/lib/googleDrive")).downloadDriveFile;
    response = await downloader(file.driveFileId, file.mimeType);
  } catch (error) {
    const errObj = error as { name?: string; status?: number; constructor?: { name?: string } };
    const typeName = errObj?.constructor?.name ?? errObj?.name ?? "";
    if (typeName === "DriveNotConnectedError") {
      throw new Error("Google Drive chưa được kết nối để tải bản sao minh chứng.");
    }
    if (typeName === "DriveApiError" || typeof errObj?.status === "number") {
      throw new Error(
        errObj.status === 404
          ? "Không tìm thấy file gốc trên Google Drive."
          : "Không tải được nội dung file từ Google Drive để đóng băng minh chứng.",
      );
    }
    throw error;
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error("File tải từ Google Drive đang rỗng.");
  }
  if (buffer.byteLength > MAX_PROJECT_FILE_SIZE) {
    throw new Error("Minh chứng lấy từ tài liệu dự án trên Google Drive tối đa 4 MiB.");
  }

  const resolvedName = isGoogleDoc ? exportedGoogleDocName(file.name) : file.name;
  const resolvedMime = isGoogleDoc ? EVIDENCE_DOCX_MIME_TYPE : file.mimeType;
  const meta = validateUploadMeta(
    { name: resolvedName, type: resolvedMime, size: buffer.byteLength },
    MAX_PROJECT_FILE_SIZE,
  );

  return {
    ...meta,
    data: new Uint8Array(buffer),
  };
}
