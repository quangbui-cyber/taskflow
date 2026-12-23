import "server-only";
import { W64_API_KEYS, type W64ApiKey, type WorkloadStageAApi } from "./stageAContract";
import { stageAMockApi } from "./stageAMock";

/**
 * Điểm nối duy nhất giữa UI và nguồn dữ liệu Stage A (W-54).
 * WORKLOAD_DATA_SOURCE=mock (mặc định khi chưa có backend): dữ liệu giả trong bộ nhớ để duyệt UI.
 * Codex: implement WorkloadStageAApi bằng Prisma/quyền native, gán vào `dbApi` và đổi mặc định sang "db".
 * Các hàm W-64 (W64_API_KEYS) chưa có backend: nguồn DB trả UNAVAILABLE cho tới wl-51.
 */
const dbApi: Omit<WorkloadStageAApi, W64ApiKey> | null = null;

const unavailable = async () => ({ ok: false as const, code: "UNAVAILABLE" as const, message: "Chức năng này chưa có trên dữ liệu thật" });

const w64Unavailable = Object.fromEntries(W64_API_KEYS.map((key) => [key, unavailable])) as unknown as Pick<WorkloadStageAApi, W64ApiKey>;

export function stageAApi(): WorkloadStageAApi {
  const source = process.env.WORKLOAD_DATA_SOURCE?.trim().toLowerCase() ?? "mock";
  if (source === "db") {
    if (!dbApi) throw new Error("WORKLOAD_DATA_SOURCE=db nhưng backend Stage A chưa được nối");
    return { ...(dbApi as Omit<WorkloadStageAApi, W64ApiKey>), ...w64Unavailable };
  }
  return stageAMockApi;
}

export function stageAUsesMock(): boolean {
  return (process.env.WORKLOAD_DATA_SOURCE?.trim().toLowerCase() ?? "mock") !== "db";
}
