import { getFeatureUser } from "@/lib/featureAccess";
import {
  applyIntakeMerge,
  IntakeMergeInputError,
  IntakeMergeNotFoundError,
  IntakeMergeStaleError,
  restoreIntakeMerge,
} from "@/lib/ai/intake/mergeService";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

export async function POST(request: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
  const actor = await getFeatureUser("COSTFLOW");
  if (!actor) return json({ code: "UNAUTHENTICATED" }, 401);
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; }
  catch { return json({ code: "INVALID_INPUT" }, 422); }
  const { id, runId } = await params;
  const draftId = typeof body.draftId === "string" ? body.draftId : "";
  const action = body.action === "RESTORE" ? "RESTORE" : "APPLY";
  const command = { ...body };
  delete command.action;
  delete command.draftId;
  try {
    return json(action === "RESTORE"
      ? await restoreIntakeMerge(actor.id, id, runId, draftId, command)
      : await applyIntakeMerge(actor.id, id, runId, draftId, command));
  } catch (error) {
    if (error instanceof IntakeMergeNotFoundError) return json({ code: error.code }, 404);
    if (error instanceof IntakeMergeStaleError) return json({ code: error.code }, 409);
    if (error instanceof IntakeMergeInputError) return json({ code: error.code }, 422);
    throw error;
  }
}
