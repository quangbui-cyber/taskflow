import { costFlowAction } from "@/app/actions/costflow";
import { isSameOriginRequest, readBoundedFormData } from "@/lib/costflow/httpBoundary";

const MAX_PAIRED_BODY = Math.floor(4.2 * 1024 * 1024);

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: "Nguồn yêu cầu không hợp lệ." }, { status: 403 });
  }
  const { id: projectId } = await params;
  const contentType = request.headers.get("content-type");
  if (!contentType) {
    return Response.json({ error: "Thiếu định dạng dữ liệu paired." }, { status: 422 });
  }
  const parsed = await readBoundedFormData(request, MAX_PAIRED_BODY);
  if (!parsed.ok) {
    return parsed.reason === "PAYLOAD_TOO_LARGE"
      ? Response.json({ error: "Dữ liệu paired vượt quá 4,2 MiB." }, { status: 413 })
      : Response.json({ error: "Định dạng dữ liệu paired không hợp lệ." }, { status: 422 });
  }
  const form = parsed.formData;
  const submittedProjectId = String(form.get("projectId") ?? "").trim();
  if (submittedProjectId && submittedProjectId !== projectId) {
    return Response.json({ error: "Project không hợp lệ." }, { status: 400 });
  }
  form.set("projectId", projectId);
  const result = await costFlowAction({}, form);
  return Response.json(result, {
    status: result.error ? 422 : 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}
