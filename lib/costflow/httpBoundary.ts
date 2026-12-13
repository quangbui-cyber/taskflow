export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export type BoundedBodyResult =
  | { ok: true; bytes: Uint8Array<ArrayBuffer> }
  | { ok: false; reason: "PAYLOAD_TOO_LARGE" };

export async function readBoundedBodyBytes(request: Request, maxBytes: number): Promise<BoundedBodyResult> {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null && rawLength.trim() !== "") {
    const contentLength = Number(rawLength);
    if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > maxBytes) {
      return { ok: false, reason: "PAYLOAD_TOO_LARGE" };
    }
  }

  if (!request.body) {
    return { ok: true, bytes: new Uint8Array(new ArrayBuffer(0)) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Payload exceeds maximum allowed size").catch(() => undefined);
        return { ok: false, reason: "PAYLOAD_TOO_LARGE" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: combined };
}

export type BoundedFormDataResult =
  | { ok: true; formData: FormData }
  | { ok: false; reason: "PAYLOAD_TOO_LARGE" | "INVALID_FORM_DATA" };

export async function readBoundedFormData(request: Request, maxBytes: number): Promise<BoundedFormDataResult> {
  const contentType = request.headers.get("content-type");
  if (!contentType) return { ok: false, reason: "INVALID_FORM_DATA" };

  const body = await readBoundedBodyBytes(request, maxBytes);
  if (!body.ok) return body;

  try {
    const formData = await new Response(body.bytes, {
      headers: { "content-type": contentType },
    }).formData();
    return { ok: true, formData };
  } catch {
    return { ok: false, reason: "INVALID_FORM_DATA" };
  }
}
