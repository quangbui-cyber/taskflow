/**
 * Mốc "lần sớm nhất có việc" của các cron chạy mỗi phút, lưu trên Upstash Redis (ngoài Postgres).
 *
 * Neon chỉ tự tắt khi không có truy vấn nào trong 5 phút. Cron đọc mốc này trước: chưa đến giờ thì dừng
 * mà không chạm database, nên Neon được ngủ ban đêm và cuối tuần. Chỗ nào tạo việc hẹn giờ (đặt họp,
 * hẹn gửi thư…) thì gọi wakeAt; cron chạy xong tự tính mốc kế tiếp bằng sleepUntil.
 *
 * Chưa cấu hình Redis hoặc Redis lỗi thì coi như luôn có việc: cron chạy như trước, không mất việc nào.
 */

export type CronJob = "meeting-starts" | "customer-mail";

/** Dù không thấy việc gì, cron vẫn tự kiểm tra lại database sau tối đa chừng này. */
export const MAX_SLEEP_MS = 7 * 60 * 1000;
const REDIS_TIMEOUT_MS = 2_000;

type Env = Record<string, string | undefined>;

const keyOf = (job: CronJob) => `cron:wake:${job}`;

// Lấy và xoá mốc đến hạn trong cùng một thao tác. Nếu tiến trình dừng, lượt sau
// sẽ kiểm tra lại. Mốc cũ vượt giới hạn ngủ cũng không được phép chặn cron.
const TAKE_DUE = `
local current = redis.call('GET', KEYS[1])
local n = current and tonumber(current)
if n and n > tonumber(ARGV[1]) and n <= tonumber(ARGV[2]) then return current end
redis.call('DEL', KEYS[1])
return false`;

// Sau khi nhận việc, cả cron và người đặt lịch chỉ ghi mốc sớm hơn.
// Nhờ vậy cron không thể ghi đè lịch vừa đặt trong lúc nó truy vấn Postgres.
const WAKE_EARLIER = `
local current = redis.call('GET', KEYS[1])
local n = current and tonumber(current)
if not n or tonumber(ARGV[1]) < n then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
return 0`;

function redisConfig(env: Env) {
  const url = (env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

async function redis(env: Env, command: (string | number)[]): Promise<unknown> {
  const config = redisConfig(env);
  if (!config) throw new Error("Upstash Redis is not configured");
  const response = await fetch(config.url, {
    method: "POST",
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    body: JSON.stringify(command.map(String)),
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    cache: "no-store",
  });
  const body = (await response.json().catch(() => null)) as { result?: unknown; error?: string } | null;
  if (!response.ok || !body || body.error) {
    throw new Error(`Upstash Redis ${response.status}: ${body?.error ?? "no body"}`);
  }
  return body.result ?? null;
}

export async function readWake(job: CronJob, now = new Date(), env: Env = process.env) {
  if (!redisConfig(env)) return { due: true };
  try {
    const until = now.getTime() + MAX_SLEEP_MS;
    const value = await redis(env, ["EVAL", TAKE_DUE, 1, keyOf(job), now.getTime(), until]);
    const at = typeof value === "string" ? Number(value) : NaN;
    return { due: !(at > now.getTime() && at <= until) };
  } catch (error) {
    console.warn(`Cron wake check failed for ${job}; running anyway.`, error);
    return { due: true };
  }
}

/** Thử lại một lần. Nếu không thể ghi, TTL vẫn buộc đối soát trước khi hết cửa sổ nhắc họp. */
export async function wakeAt(job: CronJob, at: Date, env: Env = process.env): Promise<void> {
  if (!redisConfig(env)) return;
  const command = ["EVAL", WAKE_EARLIER, 1, keyOf(job), Math.floor(at.getTime()), MAX_SLEEP_MS];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await redis(env, command);
      if (result === 0 || result === 1) return;
      throw new Error("Missing Redis write acknowledgement");
    } catch (error) {
      if (attempt === 1) console.warn(`Could not record cron wake for ${job}.`, error);
    }
  }
}

/** Mốc kế tiếp sau một lượt chạy: việc sớm nhất còn lại, nhưng không quá MAX_SLEEP_MS. */
export function nextWakeTime(next: Date | null, now = new Date()) {
  const latest = now.getTime() + MAX_SLEEP_MS;
  return next ? Math.min(next.getTime(), latest) : latest;
}

export async function sleepUntil(
  job: CronJob,
  next: Date | null,
  now = new Date(),
  env: Env = process.env
): Promise<void> {
  await wakeAt(job, new Date(nextWakeTime(next, now)), env);
}
