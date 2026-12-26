import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildExportSourceSeal, persistExportSourceSeal, type ExportSourceSealInput } from "../lib/costflow/exportSourceProjection";
import { isSameOriginRequest, readBoundedBodyBytes, readBoundedFormData } from "../lib/costflow/httpBoundary";
import { deliverWorkflowNotifications, type WorkflowNotificationDeliveryStore } from "../lib/workflow/notificationDelivery";

const projectId = "project-1";

test("HTTP boundary enforces strict same-origin and rejects malformed Origin: null without throwing", () => {
  const makeReq = (headers: Record<string, string>) =>
    new Request(`https://taskflow.example/api/projects/${projectId}/costflow/paired-save`, {
      method: "POST",
      headers,
    });

  assert.equal(isSameOriginRequest(makeReq({ host: "taskflow.example" })), false);
  assert.equal(isSameOriginRequest(makeReq({ origin: "https://taskflow.example" })), false);
  assert.equal(isSameOriginRequest(makeReq({ host: "taskflow.example", origin: "null" })), false);
  assert.equal(isSameOriginRequest(makeReq({ host: "taskflow.example", origin: ":::bad-url" })), false);
  assert.equal(isSameOriginRequest(makeReq({ host: "taskflow.example", origin: "https://attacker.example" })), false);
  assert.equal(isSameOriginRequest(makeReq({ host: "taskflow.example", origin: "https://taskflow.example" })), true);
  assert.equal(isSameOriginRequest(makeReq({ host: "localhost:3000", origin: "http://localhost:3000" })), true);
});

test("stream-bounded body reader rejects chunked streams exceeding maxBytes even without Content-Length", async () => {
  let chunksPulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksPulled += 1;
      if (chunksPulled > 5) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(1024));
    },
  });

  const oversizedChunkedRequest = new Request("https://taskflow.example/upload", {
    method: "POST",
    body: stream,
    // @ts-expect-error Node fetch requires duplex: "half" for stream bodies
    duplex: "half",
  });

  const result = await readBoundedBodyBytes(oversizedChunkedRequest, 2500);
  assert.deepEqual(result, { ok: false, reason: "PAYLOAD_TOO_LARGE" });
  assert.equal(chunksPulled, 3, "reader stops pulling chunks immediately after passing maxBytes");

  const form = new FormData();
  form.set("command", "SAVE_PAIRED_DRAFT");
  form.set("version", "4");
  const validReq = new Request("https://taskflow.example/upload", {
    method: "POST",
    body: form,
  });
  const parsed = await readBoundedFormData(validReq, 10_000);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.formData.get("command"), "SAVE_PAIRED_DRAFT");
    assert.equal(parsed.formData.get("version"), "4");
  }
});

const sealInput: ExportSourceSealInput = {
  projectId,
  family: "QUOTATION",
  sourceKind: "QUOTATION",
  sourceId: "quotation-1",
  sourceVersion: 1,
  approvalAttemptId: "FINALIZE:quotation-1",
  approvedSnapshotId: null,
  signingState: "UNSIGNED",
  payload: { title: "Quote", privateIc: "MUST_NOT_LEAK", rows: [{ id: "line-1", name: "Line", vendorId: "PRIVATE" }] },
  lines: [{ id: "line-1", rawNet: "100.4", rawVat: "10.4", rawGross: "110.8", vatPercent: "10" }],
};

test("runtime-neutral export authority preserves allowlist, exact rounding, VAT assignment, SHA-256 and idempotent conflict checks", async () => {
  const first = await buildExportSourceSeal(sealInput);
  const second = await buildExportSourceSeal(sealInput);
  assert.equal(first.projectionHash, second.projectionHash);
  assert.match(first.projectionHash, /^[0-9a-f]{64}$/);
  assert.equal(first.roundingAdjustment, 1);
  assert.deepEqual(first.vatLineAssignment, { lineId: "line-1", adjustment: 1 });
  assert.equal(JSON.stringify(first.canonicalPayload).includes("MUST_NOT_LEAK"), false);
  assert.equal(JSON.stringify(first.canonicalPayload).includes("vendorId"), false);

  const exactRow = {
    dossierVersionId: null,
    authoritativeNet: first.totals.net,
    authoritativeVat: first.totals.vat,
    authoritativeGross: first.totals.gross,
    roundingAdjustment: first.roundingAdjustment,
    vatLineAssignment: first.vatLineAssignment,
    projectionHash: first.projectionHash,
    approvalAttemptId: sealInput.approvalAttemptId,
    approvedSnapshotId: null,
    signingState: sealInput.signingState,
    canonicalPayload: first.canonicalPayload,
  };
  await persistExportSourceSeal({ upsertExact: async () => exactRow }, sealInput);
  await assert.rejects(
    persistExportSourceSeal({ upsertExact: async () => ({ ...exactRow, projectionHash: "0".repeat(64) }) }, sealInput),
    /xung đột/,
  );
});

test("notification delivery remains idempotent and retryable behind a runtime-neutral post-commit boundary", async () => {
  const calls: string[] = [];
  const delivery = { id: "delivery-1", userId: "user-1", event: { id: "event-1", action: "SUBMIT", reason: null, request: { id: "request-1", projectId, title: "IC" } } };
  const store: WorkflowNotificationDeliveryStore = {
    pending: async requestId => { calls.push(`pending:${requestId}`); return [delivery]; },
    upsertNotification: async input => { calls.push(`upsert:${input.dedupeKey}`); },
    markDelivered: async id => { calls.push(`delivered:${id}`); },
    markRetry: async id => { calls.push(`retry:${id}`); },
  };
  await deliverWorkflowNotifications(store, "request-1");
  assert.deepEqual(calls, ["pending:request-1", "upsert:workflow:event-1:user-1", "delivered:delivery-1"]);

  calls.length = 0;
  store.upsertNotification = async () => { throw new Error("temporary"); };
  await deliverWorkflowNotifications(store, "request-1");
  assert.deepEqual(calls, ["pending:request-1", "retry:delivery-1"]);
});

test("Next.js paired-save route is the sole production handler and Cloudflare worker files are retired", async () => {
  const editor = await readFile(new URL("../components/PairedQuotationIcEditor.tsx", import.meta.url), "utf8");
  const nextRoute = await readFile(new URL("../app/api/projects/[id]/costflow/paired-save/route.ts", import.meta.url), "utf8");
  assert.match(editor, /costflow\/paired-save/);
  assert.match(editor, /credentials: "same-origin"/);
  assert.match(nextRoute, /isSameOriginRequest\(request\)/);
  assert.match(nextRoute, /readBoundedFormData\(request, MAX_PAIRED_BODY\)/);
  assert.match(nextRoute, /costFlowAction\(\{\}, form\)/);
  assert.match(nextRoute, /4\.2 \* 1024 \* 1024/);
  assert.equal(existsSync(new URL("../cloudflare/evidence-object.ts", import.meta.url)), false);
  assert.equal(existsSync(new URL("../cloudflare/free-router.ts", import.meta.url)), false);
});
