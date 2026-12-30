"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { requireFeatureUser } from "@/lib/featureAccess";
import { prisma } from "@/lib/prisma";
import { readProjectUpload } from "@/lib/projectFiles";
import { executeWorkflow } from "@/lib/workflow/service";
import { assertCostFlowMutationAllowed, executeFinance } from "@/lib/costflow/service";
import { executeSettlementCommand } from "@/lib/costflow/settlementService";
import { dispatchWorkflowNotifications } from "@/lib/workflow/notifications";

export type WorkflowActionState = { error?: string; success?: string; requestId?: string; templateId?: string };
export async function workflowAction(_previous: WorkflowActionState, form: FormData): Promise<WorkflowActionState> {
  const user = await requireFeatureUser("COSTFLOW");
  try {
    const physicalValues = form.getAll("signedDocuments");
    if (physicalValues.length > 10) throw new Error("Mỗi batch tối đa 10 file scan.");
    const physicalBytes = physicalValues.reduce((sum, value) => sum + (value instanceof File ? value.size : 0), 0);
    if (physicalBytes > 20 * 1024 * 1024) throw new Error("Tổng dung lượng batch scan không được vượt 20 MiB.");
    const physicalUploads = (await Promise.all(physicalValues.map(value => readProjectUpload(value)))).filter((value): value is NonNullable<typeof value> => value !== null);
    const result = await executeWorkflow(user, form, await readProjectUpload(form.get("document")), physicalUploads);
    await dispatchWorkflowNotifications(result.requestId).catch(() => undefined);
    revalidatePath("/workflow");
    if (result.requestId) revalidatePath(`/workflow/${result.requestId}`);
    return result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (["P2002", "P2034"].includes(error.code)) return { error: "Có thao tác đồng thời hoặc phiên bản đã lưu. Tải lại trang rồi thử lại." };
      return { error: "Chưa lưu được hồ sơ. Kiểm tra kết nối dữ liệu." };
    }
    return { error: error instanceof Error ? error.message : "Không thể lưu hồ sơ." };
  }
}
export async function workflowQueueAction(_previous: WorkflowActionState, form: FormData): Promise<WorkflowActionState> {
  const user = await requireFeatureUser("COSTFLOW");
  try {
    const requestModule = String(form.get("module") ?? "");
    let result: WorkflowActionState;
    if (requestModule === "WORKFLOW") {
      form.set("command", "DECIDE_DOCUMENT");
      result = await executeWorkflow(user, form, null);
    } else if (requestModule === "COSTFLOW") {
      const projectId = String(form.get("projectId") ?? "").trim();
      const requestId = String(form.get("requestId") ?? "").trim();
      if (!projectId || !requestId) throw new Error("Thiếu thông tin hồ sơ tài chính.");
      const target = await prisma.workflowRequest.findFirst({
        where: { id: requestId, projectId, module: "COSTFLOW" },
        select: { kind: true },
      });
      if (!target) throw new Error("Không tìm thấy hồ sơ tài chính trong Project.");
      if (target.kind === "ACTUAL_COST_APPROVAL") {
        throw new Error("Bảng AC phải được Phó Giám đốc duyệt trực tiếp tại tab Thực chi (AC).");
      }
      if (target.kind === "SETTLEMENT") {
        await assertCostFlowMutationAllowed(projectId, "DECIDE_SETTLEMENT_DOSSIER");
        form.set("command", "DECIDE_SETTLEMENT_DOSSIER");
        result = await executeSettlementCommand(user, form, null);
      } else {
        await assertCostFlowMutationAllowed(projectId, "DECIDE");
        form.set("command", "DECIDE");
        const expectedVersion = Number(form.get("version"));
        if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new Error("Hồ sơ tài chính không còn đúng phiên bản. Tải lại trang.");
        result = await executeFinance(projectId, expectedVersion, user, form, null);
      }
    } else throw new Error("Module hồ sơ không hợp lệ.");
    await dispatchWorkflowNotifications(result.requestId).catch(() => undefined);
    revalidatePath("/workflow");
    if (requestModule === "WORKFLOW" && result.requestId) revalidatePath(`/workflow/${result.requestId}`);
    if (requestModule === "COSTFLOW") revalidatePath(`/projects/${String(form.get("projectId"))}/costflow`);
    return result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (["P2002", "P2034"].includes(error.code)) return { error: "Có thao tác đồng thời hoặc phiên bản đã lưu. Tải lại trang rồi thử lại." };
      return { error: "Chưa lưu được quyết định. Kiểm tra kết nối dữ liệu." };
    }
    return { error: error instanceof Error ? error.message : "Không thể lưu quyết định." };
  }
}
