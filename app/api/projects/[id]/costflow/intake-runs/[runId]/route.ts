import { getFeatureUser } from "@/lib/featureAccess";
import { IntakeRunNotFoundError, readIntakeRun } from "@/lib/ai/intake/runService";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  const actor = await getFeatureUser("COSTFLOW");
  if (!actor) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401, headers });
  const { id, runId } = await params;
  try { return Response.json(await readIntakeRun(actor.id, id, runId), { headers }); }
  catch (error) {
    if (error instanceof IntakeRunNotFoundError) {
      return Response.json({ code: error.code }, { status: 404, headers });
    }
    throw error;
  }
}
