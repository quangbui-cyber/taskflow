import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MEETING_START_PROMPT_WINDOW_MS } from "../lib/meetingStartPromptText";
import { MAX_SLEEP_MS, nextWakeTime, readWake, sleepUntil, wakeAt } from "../lib/cronWake";

const env = { KV_REST_API_URL: "https://redis.example/", KV_REST_API_TOKEN: "token" };
const now = new Date("2026-12-02T15:00:00Z");
const realFetch = globalThis.fetch;
const realWarn = console.warn;

afterEach(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

/** Thay fetch bằng một Redis giả trả `result` (hoặc lỗi), ghi lại các lệnh đã gửi. */
function fakeRedis(reply: { result?: unknown; status?: number; error?: string } | Error) {
  const calls: { url: string; command: string[]; auth: string | null }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      command: JSON.parse(String(init?.body)),
      auth: new Headers(init?.headers).get("authorization"),
    });
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.error ? { error: reply.error } : { result: reply.result ?? null }), {
      status: reply.status ?? 200,
    });
  }) as typeof fetch;
  console.warn = () => {};
  return calls;
}

test("without Redis configured the cron always runs, as before", async () => {
  const calls = fakeRedis({ result: String(now.getTime() + 60_000) });
  assert.deepEqual(await readWake("customer-mail", now, {}), { due: true });
  await wakeAt("customer-mail", now, {});
  await sleepUntil("customer-mail", null, now, {});
  assert.equal(calls.length, 0);
});

test("skips the database while the next wake time is still ahead", async () => {
  const seen = String(now.getTime() + 60_000);
  const calls = fakeRedis({ result: seen });
  assert.equal((await readWake("meeting-starts", now, env)).due, false);
  assert.equal(calls[0].url, "https://redis.example");
  assert.equal(calls[0].auth, "Bearer token");
  assert.equal(calls[0].command[0], "EVAL");
  assert.match(calls[0].command[1], /redis.call\('DEL'/);
  assert.deepEqual(calls[0].command.slice(2), ["1", "cron:wake:meeting-starts", String(+now), String(+now + MAX_SLEEP_MS)]);
});

test("runs once the wake time has come", async () => {
  const seen = String(now.getTime());
  fakeRedis({ result: seen });
  assert.equal((await readWake("meeting-starts", now, env)).due, true);
});

test("runs when no wake time is stored yet or it is unreadable", async () => {
  fakeRedis({ result: null });
  assert.equal((await readWake("customer-mail", now, env)).due, true);
  fakeRedis({ result: "garbage" });
  assert.equal((await readWake("customer-mail", now, env)).due, true);
});

test("runs when Redis fails, so no reminder or email is lost", async () => {
  fakeRedis(new Error("network down"));
  assert.equal((await readWake("customer-mail", now, env)).due, true);
  fakeRedis({ status: 500, error: "boom" });
  assert.equal((await readWake("customer-mail", now, env)).due, true);
});

test("wakeAt and sleepUntil never throw when Redis fails", async () => {
  fakeRedis(new Error("network down"));
  await wakeAt("customer-mail", now, env);
  await sleepUntil("customer-mail", now, now, env);
});

test("wakeAt asks Redis to keep the earlier of the two wake times", async () => {
  const calls = fakeRedis({ result: 1 });
  await wakeAt("customer-mail", new Date(now.getTime() + 5_000), env);
  const [cmd, script, keys, key, at] = calls[0].command;
  assert.equal(cmd, "EVAL");
  assert.match(script, /tonumber\(ARGV\[1\]\) < n/);
  assert.deepEqual([keys, key, at], ["1", "cron:wake:customer-mail", String(now.getTime() + 5_000)]);
});

test("cron completion and a concurrent reservation both keep the earliest wake with a bounded TTL", async () => {
  const calls = fakeRedis({ result: 1 });
  const soon = new Date(+now + 60_000);
  await wakeAt("meeting-starts", soon, env);
  await sleepUntil("meeting-starts", null, now, env);
  assert.equal(calls[0].command[1], calls[1].command[1]);
  assert.match(calls[1].command[1], /'PX'/);
  assert.deepEqual(calls[1].command.slice(4), [String(+now + MAX_SLEEP_MS), String(MAX_SLEEP_MS)]);
  assert.equal(nextWakeTime(soon, now), +soon);
  assert.equal(nextWakeTime(new Date(+now + 86_400_000), now), +now + MAX_SLEEP_MS);
});

test("a lost wake retries immediately, and even a legacy six-hour sleep cannot hide a meeting", async () => {
  let attempts = 0;
  globalThis.fetch = async () => {
    if (++attempts === 1) throw new Error("interrupted");
    return Response.json({ result: 1 });
  };
  await wakeAt("meeting-starts", new Date(+now + 300_000), env);
  assert.equal(attempts, 2);
  fakeRedis({ result: String(+now + 6 * 3600_000) });
  assert.equal((await readWake("meeting-starts", now, env)).due, true);
  assert.ok(MAX_SLEEP_MS + 60_000 < MEETING_START_PROMPT_WINDOW_MS);
});
