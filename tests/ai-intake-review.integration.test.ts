import assert from "node:assert/strict";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { readIntakeReview, updateIntakeReview } from "../lib/ai/intake/reviewService";
import { withPhase15TestSchema } from "./phase15/fixture";

const locator = { sheet: "Du lieu", cellRange: "B2" } as const;

async function seedReviewRun(client: PrismaClient, suffix: string) {
  const actorId = `review-actor-${suffix}`;
  const outsiderId = `review-outsider-${suffix}`;
  const projectId = `review-project-${suffix}`;
  const scopeKey = `PROJECT:${projectId}`;
  await client.user.createMany({ data: [
    { id: actorId, email: `${actorId}@example.invalid`, name: "Review actor", passwordHash: "unused", role: "ACCOUNT" },
    { id: outsiderId, email: `${outsiderId}@example.invalid`, name: "Outsider", passwordHash: "unused", role: "ACCOUNT" },
  ] });
  await client.project.create({ data: { id: projectId, name: "Review project", ownerId: actorId } });
  const run = await client.aiRun.create({ data: {
    projectId, actorId, scopeKey, runType: "EXCEL_INTAKE", status: "SUCCEEDED",
    sourceBundleHash: "a".repeat(64), parserVersion: "phase15-intake-v2",
    pipelineVersion: "phase15-intake-v2", promptVersion: "phase15-intake-v2",
    configVersion: "phase15-intake-v2", provider: "offline", model: "offline",
    scopeVersion: "1", scopeHash: "b".repeat(64), idempotencyKey: `review-${suffix}`,
    intakePayload: { create: {
      sourceKind: "XLSX", targetKind: "PAIRED", stage: "NEEDS_INPUT",
      expiresAt: new Date(Date.now() + 60_000),
      snapshot: { snapshotId: `snapshot-${suffix}` },
      candidate: {
        version: "phase15-intake-v2", snapshotId: `snapshot-${suffix}`, targetKind: "PAIRED",
        rows: [{
          candidateRowId: "row-1", parentCandidateRowId: null, rowType: "ITEM", level: 1,
          durableIdentity: { lineageId: null, sourceRowId: "source-row-1", itemCode: null },
          fields: {
            name: { value: "Backdrop", locators: [locator], confidence: 0.95, origin: "AI" },
            "sell.unitPrice": { value: "100", locators: [locator], confidence: 0.6, origin: "AI" },
          },
        }],
        blockers: [{
          blockerId: "missing-description", code: "MISSING_REQUIRED", candidateRowId: "row-1",
          field: "description", message: "Description is required", locators: [locator],
        }],
        warnings: [{
          warningId: "low-price", code: "LOW_CONFIDENCE", group: "PRICE",
          message: "Check price", locators: [locator],
        }],
        unclassified: [],
      },
      summary: { pipeline: { chunks: 1 } },
    } },
  } });
  return { actorId, outsiderId, projectId, scopeKey, runId: run.id };
}

test("review persists edits and warning decisions while deterministic blockers alone gate apply", async () => {
  await withPhase15TestSchema("migrate", async ({ client, schemaName }) => {
    const seeded = await seedReviewRun(client, schemaName);
    const initial = await readIntakeReview(seeded.actorId, seeded.projectId, seeded.runId, client);
    assert.equal(initial.reviewVersion, 0);
    assert.equal(initial.canApply, false);
    assert.deepEqual(initial.rows[0]?.fields.name.locators, [locator]);
    assert.equal(initial.formulaWarnings.length, 0);
    assert.equal(initial.validRowsCollapsed, true);

    const updated = await updateIntakeReview(seeded.actorId, seeded.projectId, seeded.runId, {
      expectedReviewVersion: 0,
      edits: [{ candidateRowId: "row-1", field: "sell.unitPrice", value: "125", reason: "Confirmed quote", locators: [locator] }],
      warningDecisions: [{ warningId: "low-price", decision: "ACCEPT", reason: "Matched supplier quote" }],
    }, client);
    assert.equal(updated.reviewVersion, 1);
    assert.equal(updated.rows[0]?.fields["sell.unitPrice"].value, "125");
    assert.equal(updated.rows[0]?.fields["sell.unitPrice"].origin, "USER");
    assert.equal(updated.canApply, false, "unresolved deterministic blocker remains authoritative");
    assert.equal(updated.warnings[0]?.decision, "ACCEPT");

    const events = await client.aiReviewEvent.findMany({ where: { runId: seeded.runId }, orderBy: { createdAt: "asc" } });
    assert.equal(events.length, 2);
    assert.deepEqual(events[0]?.beforeValue, { value: "100", origin: "AI", locators: [locator] });
    assert.deepEqual(events[0]?.afterValue, { value: "125", origin: "USER", locators: [locator], reviewVersion: 1 });
    assert.equal(events[0]?.actorId, seeded.actorId);

    await assert.rejects(() => updateIntakeReview(seeded.actorId, seeded.projectId, seeded.runId, {
      expectedReviewVersion: 0, edits: [], warningDecisions: [],
    }, client), /version|changed|stale/i);
    await assert.rejects(() => updateIntakeReview(seeded.actorId, seeded.projectId, seeded.runId, {
      expectedReviewVersion: 1, edits: [], warningDecisions: [], canApply: true,
    } as never, client), /invalid|unrecognized|input/i);
    await assert.rejects(() => readIntakeReview(seeded.outsiderId, seeded.projectId, seeded.runId, client), /not found/i);

    await client.aiIntakePayload.update({
      where: { runId_scopeKey: { runId: seeded.runId, scopeKey: seeded.scopeKey } },
      data: { stage: "CANCELLED" },
    });
    await assert.rejects(() => readIntakeReview(seeded.actorId, seeded.projectId, seeded.runId, client), /reviewable|cancelled/i);
    await client.aiIntakePayload.update({
      where: { runId_scopeKey: { runId: seeded.runId, scopeKey: seeded.scopeKey } },
      data: { stage: "NEEDS_INPUT", candidate: undefined, redactedAt: new Date() },
    });
    await assert.rejects(() => readIntakeReview(seeded.actorId, seeded.projectId, seeded.runId, client), /redacted|not available/i);
  });
});

test("legacy empty-field candidates open as blocked review instead of crashing", async () => {
  await withPhase15TestSchema("migrate", async ({ client, schemaName }) => {
    const seeded = await seedReviewRun(client, `${schemaName}-legacy`);
    await client.aiIntakePayload.update({
      where: { runId_scopeKey: { runId: seeded.runId, scopeKey: seeded.scopeKey } },
      data: {
        snapshot: {
          snapshotId: `snapshot-${schemaName}`,
          chunks: [{ chunkId: "chunk-1", order: 0, primaryLocators: [locator], overlapLocators: [] }],
        },
        candidate: {
          version: "phase15-intake-v2",
          snapshotId: `snapshot-${schemaName}`,
          targetKind: "PAIRED",
          rows: [{
            candidateRowId: "legacy-row",
            parentCandidateRowId: null,
            rowType: "ITEM",
            level: 1,
            fields: {},
          }],
          blockers: [],
          warnings: [],
          unclassified: [],
        },
      },
    });
    const review = await readIntakeReview(seeded.actorId, seeded.projectId, seeded.runId, client);
    assert.equal(review.canApply, false);
    assert.equal(review.blockers.some((blocker) => blocker.code === "MISSING_REQUIRED"), true);
    assert.deepEqual(review.blockers[0]?.locators, [locator]);
  });
});
