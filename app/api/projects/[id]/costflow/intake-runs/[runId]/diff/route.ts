import { getFeatureUser } from "@/lib/featureAccess";
import { IntakeMergeInputError, IntakeMergeNotFoundError, readIntakeDiff } from "@/lib/ai/intake/mergeService";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
  const actor = await getFeatureUser("COSTFLOW");
  if (!actor) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401, headers });
  const { id, runId } = await params;
  const draftId = new URL(request.url).searchParams.get("draftId") ?? "";
  try { return Response.json(await readIntakeDiff(actor.id, id, runId, draftId), { headers }); }
  catch (error) {
    if (error instanceof IntakeMergeNotFoundError) return Response.json({ code: error.code }, { status: 404, headers });
    if (error instanceof IntakeMergeInputError) return Response.json({ code: error.code }, { status: 422, headers });
    throw error;
  }
}
