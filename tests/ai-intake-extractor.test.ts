import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { extractIntakeSource } from "@/lib/ai/intake/extractorClient";

const pythonRoot = new URL("../python/excel_intake/", import.meta.url);

test("extractor boundary pins dependencies and does not import application authority", async () => {
  const [requirements, extractor, formulas, masking] = await Promise.all([
    readFile(new URL("requirements.txt", pythonRoot), "utf8"),
    readFile(new URL("extractor.py", pythonRoot), "utf8"),
    readFile(new URL("formulas.py", pythonRoot), "utf8"),
    readFile(new URL("masking.py", pythonRoot), "utf8"),
  ]);
  assert.match(requirements, /^openpyxl==3\.1\.5$/m);
  assert.match(requirements, /^fastapi==0\.115\.6$/m);
  assert.match(requirements, /^uvicorn==0\.34\.0$/m);
  const imports = `${extractor}\n${formulas}\n${masking}`
    .split("\n")
    .filter((line) => /^(?:from|import)\s/.test(line))
    .join("\n");
  assert.doesNotMatch(imports, /prisma|database|approval|payment|signing|financial.?close|provider/i);
  assert.match(extractor, /MAX_SOURCE_BYTES = 4 \* 1024 \* 1024/);
  assert.match(extractor, /MAX_VISIBLE_CELLS = 200_000/);
  assert.match(extractor, /MAX_SECONDS = 60/);
});

function localPython() {
  if (process.env.PYTHON_EXECUTABLE) return process.env.PYTHON_EXECUTABLE;
  const windows = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "Python", "bin", "python.exe")
    : "";
  return windows && existsSync(windows) ? windows : "python";
}

test("CLI and signed HTTP transports return the same validated canonical snapshot", async () => {
  const input = { sourceKind: "TEXT" as const, text: "Ten\tSo luong\nSan khau\t2" };
  const cli = await extractIntakeSource(input, {
    transport: "cli",
    pythonExecutable: localPython(),
  });
  const http = await extractIntakeSource(input, {
    transport: "http",
    url: "https://extractor.invalid",
    secret: "test-secret",
    fetchImpl: async (_url, init) => {
      const body = String(init?.body ?? "");
      const snapshotHash = createHash("sha256").update(JSON.stringify(cli)).digest("hex");
      return new Response(JSON.stringify({ snapshot: cli, snapshotHash }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.deepEqual(http, cli);
});

test("adapter fails closed for missing production config and wrong snapshot versions", async () => {
  await assert.rejects(
    extractIntakeSource({ sourceKind: "TEXT", text: "hello" }, {
      transport: "http",
      env: {},
    }),
    /EXTRACTOR_UNAVAILABLE/,
  );
  await assert.rejects(
    extractIntakeSource({ sourceKind: "TEXT", text: "hello" }, {
      transport: "http",
      url: "https://extractor.invalid",
      secret: "test-secret",
      fetchImpl: async () => Response.json({
        snapshot: { version: "wrong-version" },
        snapshotHash: "0".repeat(64),
      }),
    }),
    /PROVIDER_SCHEMA/,
  );
});
