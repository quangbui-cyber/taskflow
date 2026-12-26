import { readFileSync, statSync, writeFileSync } from "node:fs";
import type { SheetGateway, SheetTab } from "../googleSheets";

/**
 * Chỉ để chạy thử cục bộ khi chưa có kết nối Google: đọc/ghi một file JSON `{ title, tabs: [{ gid, title, values }] }`.
 * Bật bằng SHEETS_DEV_FIXTURE=<đường dẫn>, bị bỏ qua ở production.
 */
type Fixture = { title: string; tabs: { gid: number; title: string; values: string[][] }[] };

export function devFixtureGateway(): SheetGateway | null {
  const path = process.env.SHEETS_DEV_FIXTURE?.trim();
  if (!path || process.env.NODE_ENV === "production") return null;
  const read = () => JSON.parse(readFileSync(path, "utf8")) as Fixture;
  const tabOf = (fixture: Fixture, tab: SheetTab) => fixture.tabs.find((item) => item.gid === tab.gid)!;
  return {
    modifiedTime: async () => statSync(path).mtime.toISOString(),
    meta: async (spreadsheetId) => {
      const fixture = read();
      return { spreadsheetId, title: fixture.title, tabs: fixture.tabs.map(({ gid, title, values }) => ({ gid, title, rowCount: values.length, columnCount: 60 })) };
    },
    readValues: async (_id, tab) => tabOf(read(), tab).values,
    writeKeys: async (_id, tab, column, writes) => {
      const fixture = read();
      const values = tabOf(fixture, tab).values;
      const index = column.charCodeAt(0) - 65;
      for (const { row, value } of writes) {
        const cells = values[row - 1] ?? (values[row - 1] = []);
        while (cells.length <= index) cells.push("");
        cells[index] = value;
      }
      writeFileSync(path, JSON.stringify(fixture, null, 1));
    },
  };
}
