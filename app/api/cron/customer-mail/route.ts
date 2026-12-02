import { NextResponse } from "next/server";
import { readWake, sleepUntil } from "@/lib/cronWake";
import { nextCustomerMailAt, processCustomerMail } from "@/lib/customerMailSend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Chạy mỗi phút: mở chiến dịch đã đến giờ hẹn và gửi tiếp tối đa 20 thư mỗi lượt.
// Không có chiến dịch đang gửi hay sắp đến giờ thì dừng trước khi chạm database, để Neon được tắt.
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const wake = await readWake("customer-mail");
  if (!wake.due) return NextResponse.json({ ok: true, skipped: true });
  const result = await processCustomerMail();
  await sleepUntil("customer-mail", await nextCustomerMailAt(), wake.seen);
  return NextResponse.json({ ok: true, ...result });
}
