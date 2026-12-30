import { DriveApiError, DriveNotConnectedError, driveAccessToken, expectedDriveAccount } from "@/lib/googleDrive";

/**
 * Đọc/ghi Google Sheets bằng kết nối Drive chung của app (scope drive dùng được cho Sheets API).
 * File cần được chia sẻ quyền Editor cho tài khoản kho lưu trữ.
 */

const API = "https://sheets.googleapis.com/v4/spreadsheets";

export type SheetTab = { gid: number; title: string; rowCount: number; columnCount: number };
export type SpreadsheetMeta = { spreadsheetId: string; title: string; tabs: SheetTab[] };
export type KeyWrite = { row: number; value: string };

/** Cổng tới Google, tách riêng để service test được không cần mạng. */
export type SheetGateway = {
  meta(spreadsheetId: string): Promise<SpreadsheetMeta>;
  /** Thời điểm sửa cuối của file theo Drive (chuỗi RFC 3339). Lệnh gọi nhẹ, dùng để bỏ qua khi file không đổi. */
  modifiedTime(spreadsheetId: string): Promise<string>;
  /** Giá trị đã định dạng (FORMATTED_VALUE) từ A1 tới cột lastColumn, dòng 1..rowCount. */
  readValues(spreadsheetId: string, tab: SheetTab, lastColumn: string): Promise<string[][]>;
  /** Ghi mã liên kết vào cột khóa, ẩn cột đó; chỉ ghi các ô được nêu. */
  writeKeys(spreadsheetId: string, tab: SheetTab, keyColumn: string, writes: KeyWrite[]): Promise<void>;
};

export class SheetAccessError extends Error {}

export function parseSpreadsheetUrl(input: string): { spreadsheetId: string; gid: number | null } | null {
  const value = input.trim();
  const id = value.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/)?.[1] ?? (/^[A-Za-z0-9_-]{30,}$/.test(value) ? value : null);
  if (!id) return null;
  const gid = value.match(/[#?&]gid=(\d{1,10})/)?.[1];
  return { spreadsheetId: id, gid: gid === undefined ? null : Number(gid) };
}

const quoteTitle = (title: string) => `'${title.replace(/'/g, "''")}'`;

async function sheetsFetch(url: string, init: RequestInit = {}) {
  let token: string;
  try {
    token = await driveAccessToken();
  } catch (error) {
    if (error instanceof DriveNotConnectedError) throw new SheetAccessError("App chưa kết nối Google Drive. Admin cần kết nối trước.");
    throw error;
  }
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (response.status === 403 || response.status === 404) {
    const detail = await response.text().catch(() => "");
    if (/SERVICE_DISABLED|has not been used|is disabled/i.test(detail)) {
      throw new SheetAccessError("Google Sheets API chưa được bật cho app. Admin cần bật trong Google Cloud Console.");
    }
    throw new SheetAccessError(`App chưa mở được file. Hãy chia sẻ quyền Editor cho ${expectedDriveAccount()}.`);
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new DriveApiError(`Sheets ${response.status}: ${detail.slice(0, 300)}`, response.status);
  }
  return response;
}

export const googleSheetGateway: SheetGateway = {
  async modifiedTime(spreadsheetId) {
    const response = await sheetsFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?fields=modifiedTime&supportsAllDrives=true`);
    const body = await response.json() as { modifiedTime?: string };
    if (!body.modifiedTime) throw new DriveApiError("Drive did not return modifiedTime", 502);
    return body.modifiedTime;
  },

  async meta(spreadsheetId) {
    const fields = "properties.title,sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))";
    const response = await sheetsFetch(`${API}/${encodeURIComponent(spreadsheetId)}?fields=${encodeURIComponent(fields)}`);
    const body = await response.json() as {
      properties?: { title?: string };
      sheets?: { properties?: { sheetId?: number; title?: string; gridProperties?: { rowCount?: number; columnCount?: number } } }[];
    };
    return {
      spreadsheetId,
      title: body.properties?.title ?? "",
      tabs: (body.sheets ?? []).map(({ properties: p }) => ({
        gid: p?.sheetId ?? 0, title: p?.title ?? "", rowCount: p?.gridProperties?.rowCount ?? 0, columnCount: p?.gridProperties?.columnCount ?? 0,
      })),
    };
  },

  async readValues(spreadsheetId, tab, lastColumn) {
    const rows = Math.min(Math.max(tab.rowCount, 1), 3000);
    const range = `${quoteTitle(tab.title)}!A1:${lastColumn}${rows}`;
    const response = await sheetsFetch(`${API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS`);
    const body = await response.json() as { values?: unknown[][] };
    return (body.values ?? []).map((row) => row.map((cell) => (cell == null ? "" : String(cell))));
  },

  async writeKeys(spreadsheetId, tab, keyColumn, writes) {
    if (writes.length) {
      await sheetsFetch(`${API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          valueInputOption: "RAW",
          data: writes.map(({ row, value }) => ({ range: `${quoteTitle(tab.title)}!${keyColumn}${row}`, values: [[value]] })),
        }),
      });
    }
    const column = keyColumn.toUpperCase().split("").reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
    await sheetsFetch(`${API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests: [{
        updateDimensionProperties: {
          range: { sheetId: tab.gid, dimension: "COLUMNS", startIndex: column, endIndex: column + 1 },
          properties: { hiddenByUser: true }, fields: "hiddenByUser",
        },
      }] }),
    });
  },
};
