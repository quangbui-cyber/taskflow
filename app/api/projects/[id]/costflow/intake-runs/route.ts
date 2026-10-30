import { getCurrentUser } from "@/lib/auth";
import {
  createIntakeRun,
  IntakeRunInputError,
  IntakeRunNotFoundError,
  listIntakeRuns,
} from "@/lib/ai/intake/runService";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentUser();
  if (!actor) return json({ code: "UNAUTHENTICATED" }, 401);
  const { id } = await params;
  let body: unknown;
  try { body = await request.json(); }
  catch { return json({ code: "INVALID_INPUT" }, 422); }
  try {
    const result = await createIntakeRun(actor.id, id, body);
    return json(result, result.disposition === "CREATED" ? 201 : 200);
  } catch (error) {
    if (error instanceof IntakeRunInputError) return json({ code: error.code }, 422);
    if (error instanceof IntakeRunNotFoundError) return json({ code: error.code }, 404);
    throw error;
  }
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentUser();
  if (!actor) return json({ code: "UNAUTHENTICATED" }, 401);
  const { id } = await params;
  try { return json({ runs: await listIntakeRuns(actor.id, id) }); }
  catch (error) {
    if (error instanceof IntakeRunNotFoundError) return json({ code: error.code }, 404);
    throw error;
  }
}
