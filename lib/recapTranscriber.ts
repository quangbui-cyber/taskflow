import { readFile } from "node:fs/promises";
import type { TranscriptSegment } from "@/lib/meetingRecap";
import { recapAudioExtension } from "@/lib/meetingRecap";
import { GroqRejectedError, RecapServiceError, transcribeAudioFile, transcribeAudioUrl } from "@/lib/meetingRecapAi";
import { GROQ_SAFE_BYTES, splitAudio, type AudioPart, type SplitMode } from "@/lib/recapAudioParts";

type Transcription = { segments: TranscriptSegment[]; duration: number };

export type AudioSource = {
  pathname: string;
  sizeBytes: number;
  audioSeconds: number;
  /** Link ký có hạn để Groq tự tải (file nhỏ). */
  signedUrl: () => Promise<string>;
  /** Luồng dữ liệu để server cắt file (file lớn). */
  openStream: () => Promise<ReadableStream<Uint8Array>>;
};

const defaults = {
  transcribeUrl: transcribeAudioUrl,
  transcribeFile: transcribeAudioFile,
  split: splitAudio,
  readPart: async (part: AudioPart) => new Blob([new Uint8Array(await readFile(part.path))]),
};

const PART_CONCURRENCY = 3;

/** Ghép các phần theo mốc bắt đầu, để mốc thời gian khớp với bản ghi gốc. */
export function joinTranscriptions(results: { start: number; result: Transcription }[]): Transcription {
  const ordered = [...results].sort((a, b) => a.start - b.start);
  return {
    segments: ordered.flatMap(({ start, result }) =>
      result.segments.map((segment) => ({
        ...segment,
        start: segment.start + start,
        ...(segment.end === undefined ? {} : { end: segment.end + start }),
      }))
    ),
    duration: ordered.reduce((max, { start, result }) => Math.max(max, start + result.duration), 0),
  };
}

/**
 * Chép lời một bản ghi dài ngắn bất kỳ: file nhỏ gửi thẳng link cho Groq; file lớn (hoặc bị Groq từ chối)
 * thì cắt thành nhiều phần rồi ghép lại. Nhớ cách đã dùng để lần chép lại không phải cắt lần nữa.
 */
export function createTranscriber(source: AudioSource, deps = defaults) {
  let prepared: { parts: AudioPart[]; cleanup: () => Promise<void> } | null = null;
  let mode: SplitMode = "copy";

  async function transcribeParts(prompt: string, deadline: number): Promise<Transcription> {
    if (!prepared) {
      try {
        prepared = await deps.split({
          stream: await source.openStream(),
          extension: recapAudioExtension(source.pathname) ?? "",
          sizeBytes: source.sizeBytes,
          audioSeconds: source.audioSeconds,
          mode,
          timeoutMs: Math.max(1_000, deadline - Date.now()),
        });
      } catch (error) {
        console.error("Meeting recap audio could not be split.", error);
        throw new RecapServiceError("Không đọc được file ghi âm này.", { billed: false });
      }
    }
    const { parts } = prepared;
    const results: { start: number; result: Transcription }[] = [];
    let next = 0;
    let failed = false;
    async function worker() {
      while (!failed && next < parts.length) {
        const part = parts[next++];
        try {
          const result = await deps.transcribeFile({
            file: await deps.readPart(part),
            fileName: part.name,
            prompt,
            timeoutMs: Math.max(0, deadline - Date.now()),
          });
          results.push({ start: part.start, result });
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }
    // Đợi mọi phần đang chạy dừng hẳn rồi mới báo lỗi, vì file tạm sẽ bị xoá ngay sau đó.
    const outcomes = await Promise.allSettled(Array.from({ length: Math.min(PART_CONCURRENCY, parts.length) }, worker));
    const failure = outcomes.find((outcome) => outcome.status === "rejected");
    if (failure) {
      const error = failure.reason as unknown;
      // Có phần đã chép xong thì Groq đã tính tiền phần đó.
      if (error instanceof RecapServiceError && results.length > 0) error.billed = true;
      throw error;
    }
    return joinTranscriptions(results);
  }

  async function resetParts() {
    await prepared?.cleanup();
    prepared = null;
  }

  return {
    async transcribe({ prompt, timeoutMs = 180_000 }: { prompt: string; timeoutMs?: number }): Promise<Transcription> {
      const deadline = Date.now() + timeoutMs;
      if (!prepared && source.sizeBytes <= GROQ_SAFE_BYTES) {
        try {
          return await deps.transcribeUrl({ audioUrl: await source.signedUrl(), prompt, timeoutMs });
        } catch (error) {
          if (!(error instanceof GroqRejectedError)) throw error;
          // File nhỏ mà vẫn bị từ chối: nén lại thành file chuẩn rồi gửi lần nữa.
          mode = "reencode";
        }
      }
      try {
        return await transcribeParts(prompt, deadline);
      } catch (error) {
        if (mode === "reencode" || !(error instanceof GroqRejectedError) || error.billed) throw error;
        mode = "reencode";
        await resetParts();
        return await transcribeParts(prompt, deadline);
      }
    },
    cleanup: resetParts,
  };
}
