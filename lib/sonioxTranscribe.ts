import type { TranscriptSegment } from "@/lib/meetingRecap";

/**
 * Chép lời bằng Soniox (có phân biệt người nói). Chạy khi có SONIOX_API_KEY; lỗi thì nơi gọi chuyển sang Groq.
 * Soniox tự tải file qua link ký có hạn. Bản chép lời trên Soniox được xoá ngay sau khi lấy về.
 */

const BASE_URL = "https://api.soniox.com/v1";
const SENTENCE_MAX_CHARS = 220;
const PAUSE_MS = 1500;
const CONTEXT_TERMS_MAX_CHARS = 4000;
// Các trạng thái lỗi/đang chạy theo tài liệu; chấp nhận cả hai cách gọi tên.
const FAILED = new Set(["error", "failed"]);

export class SonioxError extends Error {}

export type SonioxToken = {
  text: string;
  start_ms: number;
  end_ms: number;
  speaker?: string | null;
  is_audio_event?: boolean;
};

export function sonioxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.SONIOX_API_KEY?.trim());
}

/** Gộp các mảnh chữ thành từng câu theo người nói. */
export function sonioxSegments(tokens: readonly SonioxToken[]): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let open: { start: number; end: number; text: string; speaker?: string } | null = null;
  const flush = () => {
    const text = open?.text.replace(/\s+/g, " ").trim();
    if (open && text) {
      segments.push({
        start: open.start / 1000,
        end: open.end / 1000,
        text,
        ...(open.speaker ? { speaker: open.speaker } : {}),
      });
    }
    open = null;
  };
  for (const token of tokens) {
    if (token.is_audio_event || typeof token.text !== "string") continue;
    const speaker = token.speaker || undefined;
    const current = open as { start: number; end: number; text: string; speaker?: string } | null;
    // Chỉ ngắt ở đầu một chữ (mảnh chữ giữa từ không có dấu cách phía trước).
    const wordStart = /^\s/.test(token.text);
    if (
      current &&
      (current.speaker !== speaker ||
        (wordStart &&
          (token.start_ms - current.end > PAUSE_MS ||
            (current.text.length > SENTENCE_MAX_CHARS && /[.?!…]\s*$/.test(current.text)))))
    ) {
      flush();
    }
    if (open) {
      const active = open as { start: number; end: number; text: string };
      active.text += token.text;
      active.end = token.end_ms;
    } else {
      open = { start: token.start_ms, end: token.end_ms, text: token.text, speaker };
    }
  }
  flush();
  return segments;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function transcribeWithSoniox({
  audioUrl,
  terms,
  env = process.env,
  timeoutMs,
  pollMs = 2500,
}: {
  audioUrl: string;
  /** Tên người, tên riêng, thuật ngữ để nghe đúng chính tả. */
  terms: string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  pollMs?: number;
}): Promise<{ segments: TranscriptSegment[]; duration: number }> {
  const apiKey = env.SONIOX_API_KEY?.trim();
  if (!apiKey) throw new SonioxError("SONIOX_API_KEY is not set.");
  const deadline = Date.now() + timeoutMs;

  async function call(path: string, init: { method?: string; body?: string } = {}): Promise<Response> {
    const timeLeft = deadline - Date.now();
    if (timeLeft <= 0) throw new SonioxError("Soniox took too long.");
    const res = await fetch(`${BASE_URL}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      signal: AbortSignal.timeout(Math.min(timeLeft, 30_000)),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error_type?: unknown };
      // Chỉ ghi mã lỗi, không ghi nguyên văn (có thể chứa link ký).
      throw new SonioxError(`Soniox ${res.status} ${String(body.error_type ?? "").slice(0, 60)}`.trim());
    }
    return res;
  }

  let usedChars = 0;
  const contextTerms = [...new Set(terms.map((term) => term.trim()).filter(Boolean))].filter((term) => {
    usedChars += term.length + 2;
    return usedChars <= CONTEXT_TERMS_MAX_CHARS;
  });
  const created = (await (
    await call("/transcriptions", {
      method: "POST",
      body: JSON.stringify({
        model: env.SONIOX_MODEL?.trim() || "stt-async-v6",
        audio_url: audioUrl,
        language_hints: ["vi", "en"],
        enable_speaker_diarization: true,
        ...(contextTerms.length ? { context: { terms: contextTerms } } : {}),
      }),
    })
  ).json()) as { id?: string };
  if (!created.id) throw new SonioxError("Soniox returned no transcription id.");
  const path = `/transcriptions/${encodeURIComponent(created.id)}`;

  try {
    let durationMs = 0;
    for (;;) {
      const job = (await (await call(path)).json()) as {
        status?: string;
        error_type?: string | null;
        audio_duration_ms?: number | null;
      };
      durationMs = Number(job.audio_duration_ms) || durationMs;
      if (job.status === "completed") break;
      if (FAILED.has(job.status ?? "")) throw new SonioxError(`Soniox job failed: ${job.error_type ?? "unknown"}`);
      if (Date.now() + pollMs >= deadline) throw new SonioxError("Soniox took too long.");
      await wait(pollMs);
    }
    const transcript = (await (await call(`${path}/transcript`)).json()) as { tokens?: SonioxToken[] };
    const segments = sonioxSegments(transcript.tokens ?? []);
    return { segments, duration: durationMs / 1000 || segments.at(-1)?.end || 0 };
  } finally {
    // Không để nội dung họp lại trên Soniox. Đang xử lý dở thì chưa xoá được; Soniox tự xoá sau 30 ngày.
    await fetch(`${BASE_URL}${path}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5_000),
    }).then(
      (res) => {
        if (!res.ok) console.warn(`A Soniox transcription could not be deleted (${res.status}).`);
      },
      () => console.warn("A Soniox transcription could not be deleted.")
    );
  }
}
