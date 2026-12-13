import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { GroqRejectedError, RecapServiceError, groqErrorDetail } from "../lib/meetingRecapAi";
import { GROQ_SAFE_BYTES, parsePartList, partSeconds, splitAudio } from "../lib/recapAudioParts";
import { createTranscriber, joinTranscriptions } from "../lib/recapTranscriber";

const rejected = () => new GroqRejectedError("Groq không chép lời được file ghi âm này.", { billed: false });

function setup({
  size,
  parts = 2,
  url,
  file,
}: {
  size: number;
  parts?: number;
  url?: () => Promise<{ segments: { start: number; end: number; text: string }[]; duration: number }>;
  file?: (name: string, call: number) => Promise<{ segments: { start: number; end: number; text: string }[]; duration: number }>;
}) {
  const log: string[] = [];
  let fileCalls = 0;
  const transcriber = createTranscriber(
    {
      pathname: "meeting-recaps/m1/audio.webm",
      sizeBytes: size,
      audioSeconds: 6000,
      signedUrl: async () => "https://signed",
      openStream: async () => new ReadableStream<Uint8Array>(),
    },
    {
      transcribeUrl: async () => {
        log.push("url");
        return url ? url() : { segments: [], duration: 1 };
      },
      transcribeFile: async ({ fileName }) => {
        log.push(`file:${fileName}`);
        fileCalls += 1;
        if (file) return file(fileName, fileCalls);
        return { segments: [{ start: 1, end: 2, text: fileName }], duration: 100 };
      },
      split: async ({ mode }) => {
        log.push(`split:${mode}`);
        return {
          parts: Array.from({ length: parts }, (_, i) => ({ path: "", name: `p${i}`, start: i * 100 })),
          cleanup: async () => void log.push("cleanup"),
        };
      },
      readPart: async () => new Blob(["x"]),
    }
  );
  return { transcriber, log };
}

test("a small recording goes to Groq by link, without splitting", async () => {
  const { transcriber, log } = setup({ size: GROQ_SAFE_BYTES });
  await transcriber.transcribe({ prompt: "" });
  assert.deepEqual(log, ["url"]);
});

test("a 36 MB recording is split, joined on the original timeline, and split only once", async () => {
  const { transcriber, log } = setup({ size: 36_000_000, parts: 3 });
  const result = await transcriber.transcribe({ prompt: "" });
  assert.deepEqual(result.segments.map((s) => [s.start, s.end]), [[1, 2], [101, 102], [201, 202]]);
  assert.equal(result.duration, 300);
  await transcriber.transcribe({ prompt: "" });
  assert.equal(log.filter((entry) => entry.startsWith("split")).length, 1);
  assert.ok(!log.includes("url"));
  await transcriber.cleanup();
  assert.equal(log.at(-1), "cleanup");
});

test("a small file Groq rejects is re-encoded and tried again", async () => {
  const { transcriber, log } = setup({ size: 1000, parts: 1, url: async () => { throw rejected(); } });
  await transcriber.transcribe({ prompt: "" });
  assert.deepEqual(log, ["url", "split:reencode", "file:p0"]);
});

test("rejected parts are re-encoded once, then the failure is reported as unbilled", async () => {
  const { transcriber, log } = setup({ size: 36_000_000, parts: 1, file: async () => { throw rejected(); } });
  await assert.rejects(
    transcriber.transcribe({ prompt: "" }),
    (error) => error instanceof RecapServiceError && error.billed === false
  );
  assert.deepEqual(log, ["split:copy", "file:p0", "cleanup", "split:reencode", "file:p0"]);
});

test("once a part has been transcribed the run counts as billed and is not redone", async () => {
  const { transcriber, log } = setup({
    size: 36_000_000,
    parts: 8,
    file: async (name) => {
      if (name === "p7") throw rejected();
      return { segments: [], duration: 100 };
    },
  });
  await assert.rejects(
    transcriber.transcribe({ prompt: "" }),
    (error) => error instanceof RecapServiceError && error.billed === true
  );
  assert.ok(!log.includes("split:reencode"));
});

test("part helpers stay within limits", () => {
  assert.equal(partSeconds(36_000_000, 6000), 1800);
  assert.equal(partSeconds(100_000_000, 2500), 450);
  assert.equal(partSeconds(1, 0), 600);
  assert.deepEqual(parsePartList("p-000.webm,0.000000,600.02\r\np-001.webm,600.02,700\n"), [
    { name: "p-000.webm", start: 0 },
    { name: "p-001.webm", start: 600.02 },
  ]);
  assert.equal(joinTranscriptions([{ start: 10, result: { segments: [{ start: 1, text: "b" }], duration: 5 } }]).segments[0].start, 11);
});

test("the logged Groq reason never contains the signed audio link", () => {
  const body = JSON.stringify({ error: { message: "could not fetch https://store/audio.webm?sig=secret now" } });
  assert.equal(groqErrorDetail(body), "could not fetch [link] now");
});

const ffmpeg = path.join("node_modules", "@ffmpeg-installer", `${process.platform}-${process.arch}`, "ffmpeg");

for (const mode of ["copy", "reencode"] as const) {
  test(`a real WebM recording is split into parts with continuous times (${mode})`, { skip: !existsSync(ffmpeg) }, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "recap-test-"));
    try {
      // Giống MediaRecorder của trình duyệt: WebM/Opus ghi dạng luồng nên phần đầu file không có độ dài.
      const input = path.join(dir, "in.webm");
      const made = spawnSync(ffmpeg, [
        "-loglevel", "error", "-f", "lavfi", "-i", "anoisesrc=d=2000:r=48000:a=0.2", "-c:a", "libopus",
        "-b:a", "16k", "-live", "1", "-f", "webm", "-y", input,
      ]);
      assert.equal(made.status, 0, String(made.stderr));
      const { parts, cleanup } = await splitAudio({
        stream: new Blob([readFileSync(input)]).stream() as ReadableStream<Uint8Array>,
        extension: ".webm",
        // Khai lớn gấp nhiều lần để buộc cắt nhỏ.
        sizeBytes: 100_000_000,
        audioSeconds: 2000,
        mode,
        timeoutMs: 60_000,
      });
      assert.equal(parts.length, mode === "copy" ? 6 : 2);
      const expected = mode === "copy" ? 360 : 1800;
      parts.forEach((part, index) => assert.ok(Math.abs(part.start - index * expected) < 1, `${part.start}`));
      for (const part of parts) assert.ok(statSync(part.path).size > 1000);
      await cleanup();
      assert.ok(!existsSync(parts[0].path));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
