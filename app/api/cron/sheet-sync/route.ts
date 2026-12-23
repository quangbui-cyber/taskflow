import { workloadEnabled } from "@/lib/features";
import { googleSheetGateway } from "@/lib/googleSheets";
import { prisma } from "@/lib/prisma";
import { syncAllSheetLinks } from "@/lib/sheets/masterfileSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** GS-08: 10 phút một lần trong giờ làm, đồng bộ Master File của các dự án đã liên kết. File không đổi thì chỉ tốn một lệnh hỏi Drive. */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!workloadEnabled()) return Response.json({ skipped: true });
  try {
    return Response.json(await syncAllSheetLinks(prisma, googleSheetGateway, Date.now() + 240_000));
  } catch (error) {
    console.error("Sheet sync cron failed", error);
    return Response.json({ error: "Sheet sync failed" }, { status: 500 });
  }
}
