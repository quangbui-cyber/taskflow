import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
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
  assert.deepEqual(await readWake("customer-mail", now, {}), { due: true, seen: null });
  await wakeAt("customer-mail", now, {});
  await sleepUntil("customer-mail", null, null, now, {});
  assert.equal(calls.length, 0);
});

test("skips the database while the next wake time is still ahead", async () => {
  const seen = String(now.getTime() + 60_000);
  const calls = fakeRedis({ result: seen });
  assert.deepEqual(await readWake("meeting-starts", now, env), { due: false, seen });
  assert.deepEqual(calls[0], { url: "https://redis.example", command: ["GET", "cron:wake:meeting-starts"], auth: "Bearer token" });
});

test("runs once the wake time has come", async () => {
  const seen = String(now.getTime());
  fakeRedis({ result: seen });
  assert.deepEqual(await readWake("meeting-starts", now, env), { due: true, seen });
});

test("runs when no wake time is stored yet or it is unreadable", async () => {
  fakeRedis({ result: null });
  assert.deepEqual(await readWake("customer-mail", now, env), { due: true, seen: null });
  fakeRedis({ result: "garbage" });
  assert.equal((await readWake("customer-mail", now, env)).due, true);
});

test("runs when Redis fails, so no reminder or email is lost", async () => {
  fakeRedis(new Error("network down"));
  assert.deepEqual(await readWake("customer-mail", now, env), { due: true, seen: null });
  fakeRedis({ status: 500, error: "boom" });
  assert.equal((await readWake("customer-mail", now, env)).due, true);
});

test("wakeAt and sleepUntil never throw when Redis fails", async () => {
  fakeRedis(new Error("network down"));
  await wakeAt("customer-mail", now, env);
  await sleepUntil("customer-mail", now, "1", now, env);
});

test("wakeAt asks Redis to keep the earlier of the two wake times", async () => {
  const calls = fakeRedis({ result: 1 });
  await wakeAt("customer-mail", new Date(now.getTime() + 5_000), env);
  const [cmd, script, keys, key, at] = calls[0].command;
  assert.equal(cmd, "EVAL");
  assert.match(script, /tonumber\(ARGV\[1\]\) < n/);
  assert.deepEqual([keys, key, at], ["1", "cron:wake:customer-mail", String(now.getTime() + 5_000)]);
});

test("sleepUntil passes the value it read so a newer, earlier wake is kept", async () => {
  const calls = fakeRedis({ result: 1 });
  const next = new Date(now.getTime() + 30 * 60_000);
  await sleepUntil("meeting-starts", next, "123", now, env);
  assert.deepEqual(calls[0].command.slice(2), ["1", "cron:wake:meeting-starts", String(next.getTime()), "123"]);
  await sleepUntil("meeting-starts", next, null, now, env);
  assert.equal(calls[1].command[5], "");
});

test("the cron re-checks the database at least every few hours even with nothing scheduled", () => {
  assert.equal(nextWakeTime(null, now), now.getTime() + MAX_SLEEP_MS);
  const far = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
  assert.equal(nextWakeTime(far, now), now.getTime() + MAX_SLEEP_MS);
  const soon = new Date(now.getTime() + 10 * 60_000);
  assert.equal(nextWakeTime(soon, now), soon.getTime());
});
