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
export const MAX_SLEEP_MS = 6 * 60 * 60 * 1000;
const REDIS_TIMEOUT_MS = 2_000;

type Env = Record<string, string | undefined>;

const keyOf = (job: CronJob) => `cron:wake:${job}`;

// Ghi mốc mới nếu sớm hơn mốc đang có (hoặc mốc đang có hỏng/không có).
const WAKE_EARLIER = `
local current = redis.call('GET', KEYS[1])
local n = current and tonumber(current)
if not n or tonumber(ARGV[1]) < n then
  redis.call('SET', KEYS[1], ARGV[1])
  return 1
end
return 0`;

// Sau một lượt chạy: ghi mốc kế tiếp, trừ khi trong lúc chạy đã có nơi khác ghi một mốc sớm hơn.
const SLEEP_UNTIL = `
local current = redis.call('GET', KEYS[1])
local seen = ARGV[2]
if seen == '' then seen = false end
local n = current and tonumber(current)
if current == seen or not n or tonumber(ARGV[1]) < n then
  redis.call('SET', KEYS[1], ARGV[1])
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

export type WakeCheck = {
  /** Có cần vào database lượt này không. */
  due: boolean;
  /** Giá trị mốc đã đọc, đưa lại cho sleepUntil để không ghi đè mốc mới hơn. */
  seen: string | null;
};

export async function readWake(job: CronJob, now = new Date(), env: Env = process.env): Promise<WakeCheck> {
  if (!redisConfig(env)) return { due: true, seen: null };
  try {
    const value = await redis(env, ["GET", keyOf(job)]);
    const seen = typeof value === "string" ? value : null;
    const at = seen === null ? NaN : Number(seen);
    return { due: !Number.isFinite(at) || at <= now.getTime(), seen };
  } catch (error) {
    console.warn(`Cron wake check failed for ${job}; running anyway.`, error);
    return { due: true, seen: null };
  }
}

/** Báo cron cần chạy không muộn hơn `at`. Không bao giờ ném lỗi: cron vẫn tự kiểm tra sau MAX_SLEEP_MS. */
export async function wakeAt(job: CronJob, at: Date, env: Env = process.env): Promise<void> {
  if (!redisConfig(env)) return;
  try {
    await redis(env, ["EVAL", WAKE_EARLIER, 1, keyOf(job), Math.floor(at.getTime())]);
  } catch (error) {
    console.warn(`Could not record cron wake for ${job}.`, error);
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
  seen: string | null,
  now = new Date(),
  env: Env = process.env
): Promise<void> {
  if (!redisConfig(env)) return;
  try {
    await redis(env, ["EVAL", SLEEP_UNTIL, 1, keyOf(job), Math.floor(nextWakeTime(next, now)), seen ?? ""]);
  } catch (error) {
    console.warn(`Could not record next cron wake for ${job}.`, error);
  }
}
