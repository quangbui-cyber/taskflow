import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, chmod, constants, copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

/**
 * Cắt file ghi âm dài thành nhiều phần nhỏ (bằng ffmpeg) để mỗi phần vừa giới hạn 25 MB của Groq.
 * Mọi thứ nằm trong một thư mục tạm, gọi `cleanup()` khi xong.
 */

/** Trên mức này thì cắt trước khi gửi; Groq nhận tối đa 25 MB mỗi lần. */
export const GROQ_SAFE_BYTES = 24_000_000;
const PART_TARGET_BYTES = 18_000_000;
const PART_SECONDS = { min: 60, max: 1800 };

export type AudioPart = { path: string; name: string; start: number };
export type SplitMode = "copy" | "reencode";

/** Đuôi file của từng phần khi cắt mà không nén lại. */
const COPY_EXTENSIONS: Record<string, string> = {
  ".mp3": ".mp3",
  ".mpga": ".mp3",
  ".m4a": ".m4a",
  ".mp4": ".m4a",
  ".webm": ".webm",
  ".ogg": ".ogg",
};

/** Độ dài mỗi phần sao cho phần nào cũng dưới giới hạn (bitrate có thể dao động nên chừa rộng). */
export function partSeconds(sizeBytes: number, audioSeconds: number): number {
  if (!(sizeBytes > 0) || !(audioSeconds > 0)) return 600;
  const seconds = Math.floor((audioSeconds * PART_TARGET_BYTES) / sizeBytes);
  return Math.min(PART_SECONDS.max, Math.max(PART_SECONDS.min, seconds));
}

/** Danh sách phần do ffmpeg ghi ra: "part-000.webm,0.000000,600.020000". */
export function parsePartList(csv: string): { name: string; start: number }[] {
  return csv
    .split(/\r?\n/)
    .map((line) => line.trim().split(","))
    .filter((cells) => cells.length >= 3 && cells[0])
    .map(([name, start]) => ({ name, start: Math.max(0, Number(start) || 0) }));
}

let ffmpegPromise: Promise<string> | null = null;

async function findFfmpeg(): Promise<string> {
  const bundled = path.join(
    /* webpackIgnore: true */ process.cwd(),
    "node_modules",
    "@ffmpeg-installer",
    `${process.platform}-${process.arch}`,
    "ffmpeg"
  );
  await access(bundled, constants.R_OK);
  try {
    await access(bundled, constants.X_OK);
    return bundled;
  } catch {
    // Thư mục chạy trên Vercel chỉ đọc: chép ra thư mục tạm rồi cấp quyền chạy.
    const copy = path.join(tmpdir(), "recap-ffmpeg");
    await copyFile(bundled, copy);
    await chmod(copy, 0o755);
    return copy;
  }
}

function ffmpegPath(): Promise<string> {
  ffmpegPromise ??= findFfmpeg().catch((error) => {
    ffmpegPromise = null;
    throw error;
  });
  return ffmpegPromise;
}

function runFfmpeg(binary: string, args: string[], cwd: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, stdio: ["ignore", "ignore", "pipe"], timeout: timeoutMs, killSignal: "SIGKILL" });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-600);
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code ?? "killed"}: ${stderr.trim()}`))));
  });
}

export async function splitAudio({
  stream,
  extension,
  sizeBytes,
  audioSeconds,
  mode,
  timeoutMs,
}: {
  stream: ReadableStream<Uint8Array>;
  extension: string;
  sizeBytes: number;
  audioSeconds: number;
  mode: SplitMode;
  timeoutMs: number;
}): Promise<{ parts: AudioPart[]; cleanup: () => Promise<void> }> {
  const deadline = Date.now() + timeoutMs;
  const dir = await mkdtemp(path.join(tmpdir(), "recap-audio-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const input = `input${extension}`;
    await pipeline(
      Readable.fromWeb(stream as unknown as NodeReadableStream),
      createWriteStream(path.join(dir, input)),
      { signal: AbortSignal.timeout(timeoutMs) }
    );
    const binary = await ffmpegPath();

    async function split(how: SplitMode): Promise<AudioPart[]> {
      const copyExtension = COPY_EXTENSIONS[extension];
      const copying = how === "copy" && Boolean(copyExtension);
      const ext = copying ? copyExtension : ".ogg";
      const prefix = copying ? "copy" : "part";
      const codec = copying
        ? ["-c:a", "copy"]
        : ["-c:a", "libopus", "-b:a", "24k", "-ac", "1", "-ar", "16000", "-application", "voip"];
      const seconds = copying ? partSeconds(sizeBytes, audioSeconds) : PART_SECONDS.max;
      const list = `${prefix}.csv`;
      await runFfmpeg(
        binary,
        [
          "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", input,
          "-map", "0:a:0", "-vn", ...codec,
          "-f", "segment", "-segment_time", String(seconds), "-reset_timestamps", "1",
          "-segment_list", list, "-segment_list_type", "csv", `${prefix}-%03d${ext}`,
        ],
        dir,
        Math.max(1_000, deadline - Date.now())
      );
      const parts = parsePartList(await readFile(path.join(dir, list), "utf8")).map(({ name, start }) => ({
        path: path.join(dir, name),
        name,
        start,
      }));
      if (parts.length === 0) throw new Error("ffmpeg produced no audio parts.");
      for (const part of parts) {
        if ((await stat(part.path)).size > GROQ_SAFE_BYTES) throw new Error("An audio part is still too large.");
      }
      return parts;
    }

    let parts: AudioPart[];
    try {
      parts = await split(mode);
    } catch (error) {
      if (mode === "reencode") throw error;
      console.warn("Audio could not be split as is; re-encoding it.", error instanceof Error ? error.message : error);
      parts = await split("reencode");
    }
    return { parts, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
