import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buildRecapPrompt, cleanStoredTranscript, formatTranscript, transcriptionHintWords } from "../lib/meetingRecap";
import { SonioxError, sonioxEnabled, sonioxSegments, transcribeWithSoniox } from "../lib/sonioxTranscribe";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const env = { SONIOX_API_KEY: "test-key" } as unknown as NodeJS.ProcessEnv;
const tokens = [
  { text: "Xin", start_ms: 0, end_ms: 200, speaker: "1" },
  { text: " ch", start_ms: 200, end_ms: 300, speaker: "1" },
  { text: "ào.", start_ms: 300, end_ms: 500, speaker: "1" },
  { text: "[cười]", start_ms: 500, end_ms: 600, speaker: "1", is_audio_event: true },
  { text: " Dạ", start_ms: 900, end_ms: 1100, speaker: "2" },
  { text: " vâng.", start_ms: 5000, end_ms: 5400, speaker: "2" },
];

function mock(statuses: { status: string; error_type?: string; audio_duration_ms?: number }[]) {
  const calls: { method: string; path: string; body?: Record<string, unknown>; auth?: string }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("https://api.soniox.com/v1", "");
    const method = init?.method ?? "GET";
    calls.push({
      method,
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init?.headers as Record<string, string>).Authorization,
    });
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (method === "POST") return Response.json({ id: "t1", status: "queued" }, { status: 201 });
    if (path.endsWith("/transcript")) return Response.json({ id: "t1", tokens });
    return Response.json(statuses.length > 1 ? statuses.shift() : statuses[0]);
  }) as typeof fetch;
  return calls;
}

test("Soniox pieces become lines per speaker, without splitting words or keeping sound events", () => {
  const segments = sonioxSegments(tokens);
  assert.deepEqual(segments.map((s) => [s.speaker, s.text]), [["1", "Xin chào."], ["2", "Dạ"], ["2", "vâng."]]);
  assert.equal(formatTranscript(segments).split("\n")[0], "[00:00] Người 1: Xin chào.");
});

test("Soniox is asked for Vietnamese with speakers and names, and the transcript is deleted afterwards", async () => {
  const calls = mock([{ status: "queued" }, { status: "transcribing" }, { status: "completed", audio_duration_ms: 6000 }]);
  const result = await transcribeWithSoniox({ audioUrl: "https://x/a", terms: ["Tuyết Lê", "Tuyết Lê", " "], env, timeoutMs: 5000, pollMs: 1 });
  assert.equal(result.duration, 6);
  assert.equal(calls[0].auth, "Bearer test-key");
  assert.deepEqual(calls[0].body, {
    model: "stt-async-v6",
    audio_url: "https://x/a",
    language_hints: ["vi", "en"],
    enable_speaker_diarization: true,
    context: { terms: ["Tuyết Lê"] },
  });
  assert.deepEqual([calls.at(-1)?.method, calls.at(-1)?.path], ["DELETE", "/transcriptions/t1"]);
});

for (const status of ["error", "failed"]) {
  test(`a Soniox job ending in "${status}" is reported and cleaned up`, async () => {
    const calls = mock([{ status, error_type: "invalid_audio_file" }]);
    await assert.rejects(
      transcribeWithSoniox({ audioUrl: "https://x", terms: [], env, timeoutMs: 5000, pollMs: 1 }),
      (error) => error instanceof SonioxError && /invalid_audio_file/.test(error.message)
    );
    assert.equal(calls.at(-1)?.method, "DELETE");
  });
}

test("a slow Soniox job stops at the time limit so Groq still has time", async () => {
  mock([{ status: "processing" }]);
  await assert.rejects(transcribeWithSoniox({ audioUrl: "https://x", terms: [], env, timeoutMs: 60, pollMs: 10 }), /too long/);
});

test("without a key Soniox stays off", () => {
  assert.equal(sonioxEnabled({} as NodeJS.ProcessEnv), false);
  assert.equal(sonioxEnabled(env), true);
});

test("speaker lines survive a rewrite, and the summary is told not to trust labels as names", () => {
  const hints = transcriptionHintWords("Họp", ["Duy Quang", "Tuyết Lê"]);
  const line = "[00:01] Người 2: Duy Quang, Tuyết Lê";
  assert.equal(cleanStoredTranscript(line, hints), line);
  const meeting = { title: "Họp", when: "", room: null, organizer: "A", attendees: [], description: null };
  assert.match(buildRecapPrompt(meeting, line).system, /Nhãn "Người 1"/);
  assert.doesNotMatch(buildRecapPrompt(meeting, "[00:01] Xin chào").system, /Nhãn "Người 1"/);
});
