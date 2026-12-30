import { getFeatureUser } from "@/lib/featureAccess";
import {
  IntakeReviewInputError,
  IntakeReviewNotFoundError,
  IntakeReviewStaleError,
  readIntakeReview,
  updateIntakeReview,
} from "@/lib/ai/intake/reviewService";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

function statusFor(error: unknown) {
  if (error instanceof IntakeReviewNotFoundError) return 404;
  if (error instanceof IntakeReviewStaleError) return 409;
  if (error instanceof IntakeReviewInputError) return 422;
  return null;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  const actor = await getFeatureUser("COSTFLOW");
  if (!actor) return json({ code: "UNAUTHENTICATED" }, 401);
  const { id, runId } = await params;
  try { return json(await readIntakeReview(actor.id, id, runId)); }
  catch (error) {
    const status = statusFor(error);
    if (status) return json({ code: (error as { code: string }).code }, status);
    throw error;
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  const actor = await getFeatureUser("COSTFLOW");
  if (!actor) return json({ code: "UNAUTHENTICATED" }, 401);
  let body: unknown;
  try { body = await request.json(); }
  catch { return json({ code: "INVALID_INPUT" }, 422); }
  const { id, runId } = await params;
  try { return json(await updateIntakeReview(actor.id, id, runId, body)); }
  catch (error) {
    const status = statusFor(error);
    if (status) return json({ code: (error as { code: string }).code }, status);
    throw error;
  }
}
