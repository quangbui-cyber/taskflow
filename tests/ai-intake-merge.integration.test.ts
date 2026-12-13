import assert from "node:assert/strict";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { applyIntakeMerge, prepareIntakeMerge, restoreIntakeMerge } from "../lib/ai/intake/mergeService";
import { emptyFinance, type PairedDraft } from "../lib/costflow/types";
import { withPhase15TestSchema } from "./phase15/fixture";

const locator = { sheet: "Du lieu", cellRange: "A2" } as const;

function incomingCandidate(snapshotId: string, name = "Backdrop") {
  const field = (value: string) => ({ value, locators: [locator], confidence: 1, origin: "DETERMINISTIC" });
  return {
    version: "phase15-intake-v2", snapshotId, targetKind: "PAIRED",
    rows: [{
      candidateRowId: "incoming-1", parentCandidateRowId: null, rowType: "ITEM", level: 1,
      durableIdentity: { lineageId: null, sourceRowId: "source-item-1", itemCode: "ITEM-001" },
      fields: {
        name: field(name), description: field("In bạt"), "sell.unit": field("bộ"),
        "sell.quantity": field("1"), "sell.days": field("1"), "sell.unitPrice": field("150"),
        "sell.vatPercent": field("8"), "sell.basis": field("NET"), "sell.note": field(""),
        "buy.unit": field("bộ"), "buy.quantity": field("1"), "buy.days": field("1"),
        "buy.unitPrice": field("100"), "buy.vatPercent": field("8"), "buy.basis": field("NET"),
        "buy.note": field(""), "buy.supplier": field("NCC A"),
      },
    }], blockers: [], warnings: [], unclassified: [],
  };
}

function draft(actorId: string, rows: PairedDraft["rows"] = []): PairedDraft {
  return { id: "draft-1", version: 1, createdBy: actorId, title: "AI intake", clientId: "",
    customer: "", notes: "", rows, globalEvidenceIds: [], workspaceMode: "paired" };
}

async function seedMergeRun(client: PrismaClient, suffix: string, rows: PairedDraft["rows"] = []) {
  const actorId = `merge-actor-${suffix}`;
  const projectId = `merge-project-${suffix}`;
  const scopeKey = `PROJECT:${projectId}`;
  await client.user.create({ data: { id: actorId, email: `${actorId}@example.invalid`, name: "Merge actor", passwordHash: "unused", role: "ACCOUNT" } });
  await client.project.create({ data: { id: projectId, name: "Merge project", ownerId: actorId } });
  const finance = emptyFinance();
  finance.quotationDrafts = [draft(actorId, rows)];
  await client.costFlowWorkspace.create({ data: { projectId, version: 3, data: finance as never } });
  const snapshotId = `merge-snapshot-${suffix}`;
  const run = await client.aiRun.create({ data: {
    projectId, actorId, scopeKey, runType: "EXCEL_INTAKE", status: "SUCCEEDED",
    sourceBundleHash: "c".repeat(64), parserVersion: "phase15-intake-v2", pipelineVersion: "phase15-intake-v2",
    promptVersion: "phase15-intake-v2", configVersion: "phase15-intake-v2", provider: "offline", model: "offline",
    scopeVersion: "1", scopeHash: "d".repeat(64), idempotencyKey: `merge-${suffix}`,
    intakePayload: { create: {
      sourceKind: "XLSX", targetKind: "PAIRED", stage: "READY_FOR_REVIEW",
      expiresAt: new Date(Date.now() + 60_000), snapshot: { snapshotId }, candidate: incomingCandidate(snapshotId),
      summary: { review: { version: 0, edits: [], warningDecisions: [] } },
    } },
  } });
  return { actorId, projectId, scopeKey, runId: run.id };
}

test("merge applies and restores immutable successor revisions through the existing intake authority chain", async () => {
  await withPhase15TestSchema("migrate", async ({ client, schemaName }) => {
    const seeded = await seedMergeRun(client, schemaName);
    const prepared = await prepareIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", client);
    assert.equal(prepared.conflicts.length, 0);
    assert.equal(prepared.canApply, true);

    await assert.rejects(() => applyIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
      expectedWorkspaceVersion: 2, expectedDraftVersion: 1, expectedReviewVersion: 0,
      idempotencyKey: `apply-stale-${schemaName}`, groups: [], rowResolutions: [],
    }, client), /workspace|changed|stale/i);
    assert.equal(await client.aiApplicationReceipt.count({ where: { runId: seeded.runId } }), 0);

    const applied = await applyIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
      expectedWorkspaceVersion: 3, expectedDraftVersion: 1, expectedReviewVersion: 0,
      idempotencyKey: `apply-${schemaName}`, groups: [], rowResolutions: [],
    }, client);
    assert.equal(applied.idempotent, false);
    assert.equal(applied.draftVersion, 2);
    const workspace = await client.costFlowWorkspace.findUniqueOrThrow({ where: { projectId: seeded.projectId } });
    assert.equal(workspace.version, 4);
    const savedDraft = (workspace.data as { quotationDrafts: PairedDraft[] }).quotationDrafts[0]!;
    assert.equal(savedDraft.rows.length, 1);
    assert.equal(savedDraft.rows[0]?.sell.unitPrice, "150");
    assert.equal(await client.costFlowHistory.count({ where: { projectId: seeded.projectId } }), 1);
    assert.equal(await client.aiApplicationReceipt.count({ where: { runId: seeded.runId } }), 1);
    assert.equal(await client.excelIntakeOperationReceipt.count({ where: { projectId: seeded.projectId } }), 1);

    const replay = await applyIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
      expectedWorkspaceVersion: 3, expectedDraftVersion: 1, expectedReviewVersion: 0,
      idempotencyKey: `apply-${schemaName}`, groups: [], rowResolutions: [],
    }, client);
    assert.equal(replay.idempotent, true);
    assert.equal(replay.receiptId, applied.receiptId);

    const restored = await restoreIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
      receiptId: applied.receiptId, expectedWorkspaceVersion: 4, expectedDraftVersion: 2,
      idempotencyKey: `restore-${schemaName}`,
    }, client);
    assert.equal(restored.draftVersion, 3);
    assert.equal(await client.aiApplicationReceipt.count({ where: { runId: seeded.runId } }), 2);
    assert.equal(await client.costFlowHistory.count({ where: { projectId: seeded.projectId } }), 2);

    const restoreReplay = await restoreIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
      receiptId: applied.receiptId, expectedWorkspaceVersion: 4, expectedDraftVersion: 2,
      idempotencyKey: `restore-${schemaName}`,
    }, client);
    assert.equal(restoreReplay.idempotent, true);
    assert.equal(restoreReplay.receiptId, restored.receiptId);

    const receipts = await client.aiApplicationReceipt.findMany({ where: { scopeKey: seeded.scopeKey }, orderBy: { createdAt: "asc" } });
    assert.equal(receipts[0]?.operation, "APPLY");
    assert.match(receipts[0]?.commandHash ?? "", /^[a-f0-9]{64}$/);
    assert.equal(receipts[0]?.sourceReceiptId, null);
    assert.equal(receipts[1]?.operation, "RESTORE");
    assert.equal(receipts[1]?.sourceReceiptId, applied.receiptId);

    const createSiblingRun = async (actorId: string, suffix: string) => client.aiRun.create({ data: {
      projectId: seeded.projectId, actorId, scopeKey: seeded.scopeKey, runType: "EXCEL_INTAKE", status: "SUCCEEDED",
      sourceBundleHash: "e".repeat(64), parserVersion: "phase15-intake-v2", pipelineVersion: "phase15-intake-v2",
      promptVersion: "phase15-intake-v2", configVersion: "phase15-intake-v2", provider: "offline", model: "offline",
      scopeVersion: "1", scopeHash: "f".repeat(64), idempotencyKey: `sibling-${suffix}-${schemaName}`,
      intakePayload: { create: {
        sourceKind: "XLSX", targetKind: "PAIRED", stage: "READY_FOR_REVIEW",
        expiresAt: new Date(Date.now() + 60_000), snapshot: { snapshotId: `sibling-${suffix}` },
        candidate: incomingCandidate(`sibling-${suffix}`), summary: { review: { version: 0 } },
      } },
    } });
    const sameActorRun = await createSiblingRun(seeded.actorId, "run");
    const secondActorId = `merge-second-actor-${schemaName}`;
    await client.user.create({ data: {
      id: secondActorId, email: `${secondActorId}@example.invalid`, name: "Second actor",
      passwordHash: "unused", role: "ADMIN",
    } });
    const secondActorRun = await createSiblingRun(secondActorId, "actor");

    const collisions = [
      () => restoreIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
        receiptId: restored.receiptId, expectedWorkspaceVersion: 5, expectedDraftVersion: 3,
        idempotencyKey: `restore-${schemaName}`,
      }, client),
      () => restoreIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-2", {
        receiptId: applied.receiptId, expectedWorkspaceVersion: 5, expectedDraftVersion: 3,
        idempotencyKey: `restore-${schemaName}`,
      }, client),
      () => restoreIntakeMerge(seeded.actorId, seeded.projectId, sameActorRun.id, "draft-1", {
        receiptId: applied.receiptId, expectedWorkspaceVersion: 5, expectedDraftVersion: 3,
        idempotencyKey: `restore-${schemaName}`,
      }, client),
      () => restoreIntakeMerge(secondActorId, seeded.projectId, secondActorRun.id, "draft-1", {
        receiptId: applied.receiptId, expectedWorkspaceVersion: 5, expectedDraftVersion: 3,
        idempotencyKey: `restore-${schemaName}`,
      }, client),
      () => restoreIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
        receiptId: applied.receiptId, expectedWorkspaceVersion: 5, expectedDraftVersion: 3,
        idempotencyKey: `apply-${schemaName}`,
      }, client),
    ];
    for (const collision of collisions) {
      await assert.rejects(collision, /Idempotency key belongs to another application/i);
    }
    assert.equal(await client.aiApplicationReceipt.count({ where: { scopeKey: seeded.scopeKey } }), 2);
    assert.equal(await client.costFlowHistory.count({ where: { projectId: seeded.projectId } }), 2);
    assert.equal((await client.costFlowWorkspace.findUniqueOrThrow({ where: { projectId: seeded.projectId } })).version, 5);
  });
});

test("fuzzy names never auto-match and locked or stale drafts have no partial effects", async () => {
  await withPhase15TestSchema("migrate", async ({ client, schemaName }) => {
    const currentRow: PairedDraft["rows"][number] = {
      itemId: "current-1", parentItemId: null, rowType: "ITEM", name: "Back drop", description: "Old",
      pricingMode: "DETAIL", showChildren: true, showGroupSubtotal: true, packageChildDisplay: "CONTENT",
      sell: { unit: "bộ", quantity: "1", days: "1", unitPrice: "100", vatPercent: "8", basis: "NET", notes: "" },
      buy: { unit: "bộ", quantity: "1", days: "1", unitPrice: "80", vatPercent: "8", basis: "NET", notes: "", vendorId: "", evidenceIds: [], evidenceReason: "" },
    };
    const seeded = await seedMergeRun(client, schemaName, [currentRow]);
    const prepared = await prepareIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", client);
    assert.equal(prepared.canApply, false);
    assert.equal(prepared.unresolvedRows[0]?.candidateRowId, "incoming-1");
    assert.equal(prepared.unresolvedRows[0]?.suggestedCurrentRowId, "current-1");
    assert.ok(prepared.conflicts.every((conflict) => conflict.defaultDecision === "KEEP_CURRENT"));

    await assert.rejects(() => applyIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
      expectedWorkspaceVersion: 3, expectedDraftVersion: 1, expectedReviewVersion: 0,
      idempotencyKey: `unresolved-${schemaName}`, groups: [], rowResolutions: [],
    }, client), /same|new|unresolved/i);
    assert.equal(await client.aiApplicationReceipt.count({ where: { runId: seeded.runId } }), 0);

    const workspace = await client.costFlowWorkspace.findUniqueOrThrow({ where: { projectId: seeded.projectId } });
    const data = workspace.data as unknown as { quotationDrafts: PairedDraft[] };
    data.quotationDrafts[0]!.latestQuotationId = "submitted-quote";
    await client.costFlowWorkspace.update({ where: { projectId: seeded.projectId }, data: { data: data as never } });
    await assert.rejects(() => applyIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
      expectedWorkspaceVersion: 3, expectedDraftVersion: 1, expectedReviewVersion: 0,
      idempotencyKey: `locked-${schemaName}`, groups: [],
      rowResolutions: [{ candidateRowId: "incoming-1", resolution: "NEW", currentRowId: null }],
    }, client), /locked|submitted/i);
    assert.equal(await client.aiApplicationReceipt.count({ where: { runId: seeded.runId } }), 0);
    assert.equal(await client.costFlowHistory.count({ where: { projectId: seeded.projectId } }), 0);
  });
});

test("populated drafts keep current values by default and bulk choices stay within one conflict group", async () => {
  await withPhase15TestSchema("migrate", async ({ client, schemaName }) => {
    const currentRow: PairedDraft["rows"][number] = {
      itemId: "ITEM-001", parentItemId: null, rowType: "ITEM", name: "Current backdrop", description: "Keep this note",
      pricingMode: "DETAIL", showChildren: true, showGroupSubtotal: true, packageChildDisplay: "CONTENT",
      sell: { unit: "gói", quantity: "2", days: "1", unitPrice: "100", vatPercent: "8", basis: "NET", notes: "Current sell note" },
      buy: { unit: "gói", quantity: "2", days: "1", unitPrice: "80", vatPercent: "8", basis: "NET", notes: "Current buy note", vendorId: "NCC current", evidenceIds: [], evidenceReason: "" },
    };
    const seeded = await seedMergeRun(client, schemaName, [currentRow]);
    const prepared = await prepareIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", client);
    assert.equal(prepared.unresolvedRows.length, 0);
    assert.ok(prepared.conflicts.length > 0);
    assert.ok(prepared.conflicts.every((conflict) => conflict.defaultDecision === "KEEP_CURRENT"));

    await applyIntakeMerge(seeded.actorId, seeded.projectId, seeded.runId, "draft-1", {
      expectedWorkspaceVersion: 3, expectedDraftVersion: 1, expectedReviewVersion: 0,
      idempotencyKey: `group-${schemaName}`, rowResolutions: [],
      groups: [{ group: "PRICE", decision: "USE_INCOMING", conflicts: [] }],
    }, client);
    const workspace = await client.costFlowWorkspace.findUniqueOrThrow({ where: { projectId: seeded.projectId } });
    const saved = (workspace.data as { quotationDrafts: PairedDraft[] }).quotationDrafts[0]!.rows[0]!;
    assert.equal(saved.name, "Current backdrop", "identity remains current");
    assert.equal(saved.description, "Keep this note", "notes remain current");
    assert.equal(saved.sell.quantity, "2", "quantity group remains current");
    assert.equal(saved.sell.unitPrice, "150", "price group uses incoming");
    assert.equal(saved.sell.unit, "bộ", "unit is part of the selected price group");
    assert.equal(saved.buy.vendorId, "NCC current", "supplier identity remains current");
  });
});
