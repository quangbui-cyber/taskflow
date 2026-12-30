import { timingSafeEqual } from "node:crypto";
import { workloadEnabled } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import { runWorkloadWorker } from "@/lib/workload/revisionWorker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function hasBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      if (chunk.value.byteLength) return true;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + secret);
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (new URL(request.url).search || await hasBody(request)) {
    return Response.json({ ok: false, error: "No input is accepted" }, { status: 400 });
  }
  if (!workloadEnabled()) return Response.json({ ok: true, skipped: "WORKLOAD_DISABLED" });

  try {
    return Response.json({ ok: true, ...await runWorkloadWorker(prisma, { now: new Date() }) });
  } catch (error) {
    console.error("Workload cron failed", error instanceof Error ? error.name : "UnknownError");
    return Response.json({ ok: false, error: "Workload worker failed" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  return GET(request);
}
