import "server-only";

import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod/v4";
import { IntakeSourceSnapshotSchema, type IntakeSourceSnapshot } from "./contracts";

const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;

export type IntakeExtractorInput =
  | { sourceKind: "TEXT"; text: string }
  | { sourceKind: "XLSX"; source: Uint8Array; filename: string };

type ExtractorOptions = {
  transport?: "http" | "cli";
  url?: string;
  secret?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  pythonExecutable?: string;
  timeoutMs?: number;
  now?: () => number;
  nonce?: () => string;
};

const ExtractorResponseSchema = z.object({
  snapshot: IntakeSourceSnapshotSchema,
  snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

function sortCanonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortCanonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sortCanonical(item)]),
    );
  }
  return value;
}

export function canonicalIntakeJson(value: unknown) {
  return JSON.stringify(sortCanonical(value));
}

function failure(code: "EXTRACTOR_UNAVAILABLE" | "PROVIDER_TIMEOUT" | "PROVIDER_SCHEMA" | "SOURCE_INVALID" | "SOURCE_LIMIT_EXCEEDED") {
  return new Error(code);
}

function requestPayload(input: IntakeExtractorInput) {
  if (input.sourceKind === "TEXT") {
    if (Buffer.byteLength(input.text, "utf8") > MAX_SOURCE_BYTES) throw failure("SOURCE_LIMIT_EXCEEDED");
    return { sourceKind: "TEXT" as const, text: input.text };
  }
  if (input.source.byteLength > MAX_SOURCE_BYTES) throw failure("SOURCE_LIMIT_EXCEEDED");
  return {
    sourceKind: "XLSX" as const,
    filename: input.filename,
    sourceBase64: Buffer.from(input.source).toString("base64"),
  };
}

function expectedSourceHash(input: IntakeExtractorInput) {
  return createHash("sha256")
    .update(input.sourceKind === "TEXT" ? Buffer.from(input.text, "utf8") : input.source)
    .digest("hex");
}

function validateSnapshot(input: IntakeExtractorInput, value: unknown): IntakeSourceSnapshot {
  const parsed = IntakeSourceSnapshotSchema.safeParse(value);
  if (!parsed.success || parsed.data.sourceKind !== input.sourceKind || parsed.data.sourceHash !== expectedSourceHash(input)) {
    throw failure("PROVIDER_SCHEMA");
  }
  return parsed.data;
}

async function extractHttp(input: IntakeExtractorInput, options: ExtractorOptions) {
  const env = options.env ?? process.env;
  const url = options.url ?? env.EXCEL_INTAKE_EXTRACTOR_URL;
  const secret = options.secret ?? env.EXCEL_INTAKE_EXTRACTOR_SECRET;
  if (!url || !secret) throw failure("EXTRACTOR_UNAVAILABLE");
  const body = JSON.stringify(requestPayload(input));
  const bodyHash = createHash("sha256").update(body).digest("hex");
  const timestamp = String(Math.floor((options.now?.() ?? Date.now()) / 1000));
  const nonce = options.nonce?.() ?? randomBytes(18).toString("hex");
  const signature = createHmac("sha256", secret).update(`${timestamp}.${nonce}.${bodyHash}`).digest("hex");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await (options.fetchImpl ?? fetch)(`${url.replace(/\/$/, "")}/v1/extract`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-intake-timestamp": timestamp,
        "x-intake-nonce": nonce,
        "x-intake-body-sha256": bodyHash,
        "x-intake-signature": signature,
      },
      body,
      signal: controller.signal,
    });
    if (!response.ok) {
      if (response.status === 413) throw failure("SOURCE_LIMIT_EXCEEDED");
      if (response.status === 422) throw failure("SOURCE_INVALID");
      throw failure("EXTRACTOR_UNAVAILABLE");
    }
    const parsed = ExtractorResponseSchema.safeParse(await response.json());
    if (!parsed.success) throw failure("PROVIDER_SCHEMA");
    const snapshot = validateSnapshot(input, parsed.data.snapshot);
    const actualHash = createHash("sha256").update(canonicalIntakeJson(parsed.data.snapshot)).digest("hex");
    if (actualHash !== parsed.data.snapshotHash) throw failure("PROVIDER_SCHEMA");
    return snapshot;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw failure("PROVIDER_TIMEOUT");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function extractCli(input: IntakeExtractorInput, options: ExtractorOptions) {
  const python = options.pythonExecutable;
  if (!python) throw failure("EXTRACTOR_UNAVAILABLE");
  const script = fileURLToPath(new URL("../../../python/excel_intake/extractor.py", import.meta.url));
  const body = JSON.stringify(requestPayload(input));
  const result = await new Promise<string>((resolve, reject) => {
    const child = spawn(python, [script], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const chunks: Buffer[] = [];
    let length = 0;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      length += chunk.byteLength;
      if (length > MAX_RESPONSE_BYTES) child.kill();
      else chunks.push(chunk);
    });
    child.on("error", () => {
      clearTimeout(timeout);
      reject(failure("EXTRACTOR_UNAVAILABLE"));
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (timedOut) reject(failure("PROVIDER_TIMEOUT"));
      else if (code !== 0 || length > MAX_RESPONSE_BYTES) reject(failure("SOURCE_INVALID"));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
    child.stdin.end(body);
  });
  try {
    return validateSnapshot(input, JSON.parse(result));
  } catch (error) {
    if (error instanceof SyntaxError) throw failure("PROVIDER_SCHEMA");
    throw error;
  }
}

export async function extractIntakeSource(input: IntakeExtractorInput, options: ExtractorOptions = {}) {
  return options.transport === "cli" ? extractCli(input, options) : extractHttp(input, options);
}
