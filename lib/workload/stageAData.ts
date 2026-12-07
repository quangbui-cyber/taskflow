import "server-only";
import type { WorkloadStageAApi } from "./stageAContract";
import { stageAMockApi } from "./stageAMock";

/**
 * Điểm nối duy nhất giữa UI và nguồn dữ liệu Stage A (W-54).
 * WORKLOAD_DATA_SOURCE=mock (mặc định khi chưa có backend): dữ liệu giả trong bộ nhớ để duyệt UI.
 * Codex: implement WorkloadStageAApi bằng Prisma/quyền native, gán vào `dbApi` và đổi mặc định sang "db".
 */
const dbApi: WorkloadStageAApi | null = null;

export function stageAApi(): WorkloadStageAApi {
  const source = process.env.WORKLOAD_DATA_SOURCE?.trim().toLowerCase() ?? "mock";
  if (source === "db") {
    if (!dbApi) throw new Error("WORKLOAD_DATA_SOURCE=db nhưng backend Stage A chưa được nối");
    return dbApi;
  }
  return stageAMockApi;
}

export function stageAUsesMock(): boolean {
  return (process.env.WORKLOAD_DATA_SOURCE?.trim().toLowerCase() ?? "mock") !== "db";
}
