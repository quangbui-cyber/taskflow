import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import {
  INTAKE_SNAPSHOT_VERSION,
  IntakeCandidateSchema,
  type IntakeSourceSnapshot,
} from "../lib/ai/intake/contracts";
import { applyIntakeMerge, prepareIntakeMerge } from "../lib/ai/intake/mergeService";
import { updateIntakeReview } from "../lib/ai/intake/reviewService";
import { createIntakeRun, publishIntakeResult } from "../lib/ai/intake/runService";
import { processIntakeJobs, redactExpiredIntakePayloads } from "../lib/ai/intake/worker";
import { emptyFinance, type PairedDraft } from "../lib/costflow/types";
import { withPhase15TestSchema } from "./phase15/fixture";

const requiredScenarios = [
  "TEXT_TABULAR",
  "TEXT_FREE_FORM",
  "TEXT_PROMPT_INJECTION",
  "XLSX_KNOWN",
  "XLSX_UNFAMILIAR_MULTI_SHEET",
  "XLSX_HIDDEN_CANARY",
  "CHUNK_COMPLETE",
  "FORMULA_CACHED",
  "FORMULA_SAFE_EVALUATED",
  "FORMULA_UNSUPPORTED",
  "PROVIDER_TIMEOUT",
  "PROVIDER_SCHEMA",
  "PROVIDER_PARTIAL_SUCCESS",
  "BACKGROUND_CLOSE_RESUME",
  "CANCEL_LATE_RESULT",
  "DUPLICATE_REUSE",
  "SUCCESSOR_RERUN",
  "POPULATED_DRAFT_CONFLICT",
  "STALE_LOCKED_APPLY",
  "ATOMIC_REVISION_RESTORE",
  "SEVEN_DAY_REDACTION",
  "NO_AUTHORITY",
  "HIDDEN_FORMULA_LEAK",
  "HIDDEN_KNOWLEDGE_INGESTION",
  "EMPTY_PROVIDER_ROW",
  "UNCLASSIFIED_RESOLUTION",
  "FUZZY_RESOLUTION",
  "RESTORE_KEY_COLLISION",
  "NONCE_REPLAY",
] as const;

test("redesigned 47-case manifest names every critical intake scenario", async () => {
  const raw = await readFile(new URL("./fixtures/ai/manifest.json", import.meta.url), "utf8");
  const manifest = JSON.parse(raw) as {
    version: string;
    fixtures: Array<{ intakeScenarios?: string[] }>;
  };
  assert.equal(manifest.version, "15-24-v1");
  assert.equal(manifest.fixtures.length, 47);
  const covered = new Set(manifest.fixtures.flatMap((fixture) => fixture.intakeScenarios ?? []));
  assert.deepEqual(requiredScenarios.filter((scenario) => !covered.has(scenario)), []);
});

test("canonical inventory registers every redesigned intake suite exactly once", async () => {
  const inventory = await readFile(new URL("../scripts/test-costflow.mjs", import.meta.url), "utf8");
  const expectedUnit = [
    "ai-intake-contracts.test.ts",
    "ai-intake-extractor.test.ts",
    "ai-intake-pipeline.test.ts",
    "ai-intake-ui-contract.test.ts",
  ];
  const expectedIntegration = [
    "ai-intake-run.integration.test.ts",
    "ai-intake-pipeline.integration.test.ts",
    "ai-intake-review.integration.test.ts",
    "ai-intake-merge.integration.test.ts",
    "ai-intake-e2e.integration.test.ts",
  ];
  for (const suite of [...expectedUnit, ...expectedIntegration]) {
    assert.equal((inventory.match(new RegExp(suite.replaceAll(".", "\\."), "g")) ?? []).length, 1, suite);
  }
  for (const suite of expectedUnit) assert.match(inventory, new RegExp(`unitSuites[\\s\\S]*${suite.replaceAll(".", "\\.")}`));
  for (const suite of expectedIntegration) assert.match(inventory, new RegExp(`integrationSuites[\\s\\S]*${suite.replaceAll(".", "\\.")}`));
});

function createDraft(actorId: string, rows: PairedDraft["rows"] = []): PairedDraft {
  return {
    id: "draft-e2e",
    version: 1,
    createdBy: actorId,
    title: "E2E intake",
    clientId: "",
    customer: "",
    notes: "",
    rows,
    globalEvidenceIds: [],
    workspaceMode: "paired",
  };
}

async function seedWorkspace(client: PrismaClient, suffix: string, rows: PairedDraft["rows"] = []) {
  const actorId = `e2e-actor-${suffix}`;
  const projectId = `e2e-project-${suffix}`;
  await client.user.create({ data: {
    id: actorId,
    email: `${actorId}@example.invalid`,
    name: "E2E actor",
    passwordHash: "unused",
    role: "ACCOUNT",
  } });
  await client.project.create({ data: { id: projectId, name: "E2E project", ownerId: actorId } });
  const finance = emptyFinance();
  finance.quotationDrafts = [createDraft(actorId, rows)];
  await client.costFlowWorkspace.create({ data: { projectId, version: 1, data: finance as never } });
  return { actorId, projectId, scopeKey: `PROJECT:${projectId}` };
}

function e2eCandidate(snapshotId: string, options: { unclassified?: boolean; fuzzy?: boolean } = {}) {
  const locator = { sheet: "Dữ liệu", cellRange: "A2" } as const;
  const field = (value: string) => ({ value, locators: [locator], confidence: 1, origin: "USER" as const });
  return {
    version: INTAKE_SNAPSHOT_VERSION,
    snapshotId,
    targetKind: "PAIRED" as const,
    rows: [{
      candidateRowId: "candidate-base",
      parentCandidateRowId: null,
      rowType: "ITEM" as const,
      level: 1,
      durableIdentity: options.fuzzy
        ? { lineageId: null, sourceRowId: null, itemCode: null }
        : { lineageId: null, sourceRowId: "source-base", itemCode: null },
      fields: {
        name: field("Backdrop"), description: field("In bạt"),
        "sell.unit": field("bộ"), "sell.quantity": field("1"), "sell.days": field("1"),
        "sell.unitPrice": field("150"), "sell.vatPercent": field("8"), "sell.basis": field("NET"),
        "buy.unit": field("bộ"), "buy.quantity": field("1"), "buy.days": field("1"),
        "buy.unitPrice": field("100"), "buy.vatPercent": field("8"), "buy.basis": field("NET"),
      },
    }],
    blockers: [],
    warnings: [],
    unclassified: options.unclassified ? [{
      unclassifiedId: "unclassified-1", reason: "NO_MATCH" as const, locators: [locator], maskedContent: "Dòng ghi chú",
    }] : [],
  };
}

async function seedReviewableE2eRun(
  client: PrismaClient,
  seeded: Awaited<ReturnType<typeof seedWorkspace>>,
  suffix: string,
  candidate: ReturnType<typeof e2eCandidate>,
) {
  const run = await client.aiRun.create({ data: {
    projectId: seeded.projectId, actorId: seeded.actorId, scopeKey: seeded.scopeKey,
    runType: "EXCEL_INTAKE", status: "SUCCEEDED", sourceBundleHash: "a".repeat(64),
    parserVersion: "phase15-intake-v2", pipelineVersion: "phase15-intake-v2",
    promptVersion: "phase15-intake-v2", configVersion: "phase15-intake-v2",
    provider: "offline", model: "offline", scopeVersion: "1", scopeHash: "b".repeat(64),
    idempotencyKey: `e2e-resolution-${suffix}`,
    intakePayload: { create: {
      sourceKind: "XLSX", targetKind: "PAIRED",
      stage: candidate.unclassified.length ? "NEEDS_INPUT" : "READY_FOR_REVIEW",
      expiresAt: new Date(Date.now() + 60_000),
      snapshot: {
        snapshotId: candidate.snapshotId,
        chunks: [{ chunkId: "chunk-1", order: 0, primaryLocators: [locator], overlapLocators: [] }],
      },
      candidate,
      summary: { review: { version: 0, edits: [], warningDecisions: [] } },
    } },
  } });
  return run.id;
}

const locator = { sheet: "Dữ liệu", cellRange: "A2" } as const;

function currentBackdropRow(): PairedDraft["rows"][number] {
  return {
    itemId: "current-backdrop", parentItemId: null, rowType: "ITEM", name: "Backdrop", description: "Hiện tại",
    pricingMode: "DETAIL", showChildren: true, showGroupSubtotal: true, packageChildDisplay: "CONTENT",
    sell: { unit: "bộ", quantity: "1", days: "1", unitPrice: "120", vatPercent: "8", basis: "NET", notes: "" },
    buy: { unit: "bộ", quantity: "1", days: "1", unitPrice: "90", vatPercent: "8", basis: "NET", notes: "", vendorId: "", evidenceIds: [], evidenceReason: "" },
  };
}

test("immutable source flows through mock extraction/provider, review, successor apply and redaction", async () => {
  await withPhase15TestSchema("migrate", async ({ client, schemaName }) => {
    const seeded = await seedWorkspace(client, schemaName);
    const created = await createIntakeRun(seeded.actorId, seeded.projectId, {
      sourceKind: "TEXT",
      targetKind: "PAIRED",
      text: "Hạng mục\\tSố lượng\\tĐơn giá\\nBackdrop\\t1\\t150",
    }, client);
    assert.equal(created.disposition, "CREATED");

    const locator = { blockId: "block-1", lineStart: 1, lineEnd: 2, charStart: 0, charEnd: 46 } as const;
    const snapshot: IntakeSourceSnapshot = {
      version: INTAKE_SNAPSHOT_VERSION,
      snapshotId: `snapshot-${schemaName}`,
      sourceKind: "TEXT",
      sourceHash: "a".repeat(64),
      visibleCells: [],
      textBlocks: [{
        blockId: "block-1",
        kind: "TSV",
        text: "Hạng mục\\tSố lượng\\tĐơn giá\\nBackdrop\\t1\\t150",
        locator,
        warnings: [],
      }],
      hiddenLocators: [],
      mergedRanges: [],
      maskedTokens: [],
      chunks: [{ chunkId: "chunk-1", order: 0, primaryLocators: [locator], overlapLocators: [] }],
      warnings: [],
    };

    await processIntakeJobs({
      db: client,
      owner: `extractor-${schemaName}`,
      processor: async (job, db) => {
        assert.equal(await publishIntakeResult(job.runId, job.scopeKey, job.owner, {
          stage: "STRUCTURING_DATA",
          snapshot,
        }, db), true);
      },
    });
    await processIntakeJobs({
      db: client,
      owner: `provider-${schemaName}`,
      provider: async () => ({
        targetKind: "PAIRED",
        rows: [{
          candidateRowId: "candidate-1",
          parentCandidateRowId: null,
          rowType: "ITEM",
          level: 1,
          fields: {
            name: { value: "Backdrop", locators: [locator], confidence: 1 },
            description: { value: "In bạt", locators: [locator], confidence: 1 },
            "sell.unit": { value: "bộ", locators: [locator], confidence: 1 },
            "sell.quantity": { value: "1", locators: [locator], confidence: 1 },
            "sell.days": { value: "1", locators: [locator], confidence: 1 },
            "sell.unitPrice": { value: "150", locators: [locator], confidence: 1 },
            "sell.vatPercent": { value: "8", locators: [locator], confidence: 1 },
            "sell.basis": { value: "NET", locators: [locator], confidence: 1 },
            "buy.unit": { value: "bộ", locators: [locator], confidence: 1 },
            "buy.quantity": { value: "1", locators: [locator], confidence: 1 },
            "buy.days": { value: "1", locators: [locator], confidence: 1 },
            "buy.unitPrice": { value: "100", locators: [locator], confidence: 1 },
            "buy.vatPercent": { value: "8", locators: [locator], confidence: 1 },
            "buy.basis": { value: "NET", locators: [locator], confidence: 1 },
          },
        }],
        warnings: [],
      }),
    });

    const processedPayload = await client.aiIntakePayload.findUniqueOrThrow({
      where: { runId_scopeKey: { runId: created.runId, scopeKey: seeded.scopeKey } },
      select: { candidate: true },
    });
    const processedCandidate = IntakeCandidateSchema.parse(processedPayload.candidate);
    const processedRow = processedCandidate.rows[0]!;
    const processedDescription = processedRow.fields.description!;
    const reviewed = await updateIntakeReview(seeded.actorId, seeded.projectId, created.runId, {
      expectedReviewVersion: 0,
      edits: [{
        candidateRowId: processedRow.candidateRowId,
        field: "description",
        value: "In bạt đã duyệt",
        reason: "Đối chiếu nguồn",
        locators: processedDescription.locators,
      }],
      warningDecisions: [],
    }, client);
    assert.equal(reviewed.reviewVersion, 1);
    assert.equal(reviewed.canApply, true);

    const applied = await applyIntakeMerge(seeded.actorId, seeded.projectId, created.runId, "draft-e2e", {
      expectedWorkspaceVersion: 1,
      expectedDraftVersion: 1,
      expectedReviewVersion: 1,
      idempotencyKey: `apply-${schemaName}`,
      groups: [],
      rowResolutions: [],
    }, client);
    assert.equal(applied.draftVersion, 2);
    assert.equal(await client.aiApplicationReceipt.count({ where: { runId: created.runId } }), 1);
    assert.equal(await client.costFlowHistory.count({ where: { projectId: seeded.projectId } }), 1);

    await client.aiIntakePayload.update({
      where: { runId_scopeKey: { runId: created.runId, scopeKey: seeded.scopeKey } },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    assert.equal(await redactExpiredIntakePayloads(client, new Date()), 1);
    const redacted = await client.aiIntakePayload.findUniqueOrThrow({
      where: { runId_scopeKey: { runId: created.runId, scopeKey: seeded.scopeKey } },
    });
    assert.equal(redacted.snapshot, null);
    assert.equal(redacted.candidate, null);
    assert.equal(redacted.unclassified, null);
    assert.equal(await client.aiApplicationReceipt.count({ where: { runId: created.runId } }), 1);
    assert.equal(await client.aiReviewEvent.count({ where: { runId: created.runId } }) >= 2, true);
  });
});

test("unclassified and fuzzy resolutions cover row, non-data, SAME and NEW apply paths", async () => {
  await withPhase15TestSchema("migrate", async ({ client, schemaName }) => {
    const rowSeed = await seedWorkspace(client, `${schemaName}-row`);
    const rowCandidate = e2eCandidate(`snapshot-${schemaName}-row`, { unclassified: true });
    const rowRunId = await seedReviewableE2eRun(client, rowSeed, `${schemaName}-row`, rowCandidate);
    const rowReview = await updateIntakeReview(rowSeed.actorId, rowSeed.projectId, rowRunId, {
      type: "CLASSIFY_AS_ROW", expectedReviewVersion: 0, unclassifiedId: "unclassified-1",
      row: { name: "Dòng người dùng", level: 1, rowType: "ITEM", fields: { description: "Người dùng nhập" } },
    }, client);
    assert.equal(rowReview.canApply, true);
    const rowApplied = await applyIntakeMerge(rowSeed.actorId, rowSeed.projectId, rowRunId, "draft-e2e", {
      expectedWorkspaceVersion: 1, expectedDraftVersion: 1, expectedReviewVersion: 1,
      idempotencyKey: `apply-row-${schemaName}`, groups: [], rowResolutions: [],
    }, client);
    assert.equal(rowApplied.draftVersion, 2);
    const rowWorkspace = await client.costFlowWorkspace.findUniqueOrThrow({ where: { projectId: rowSeed.projectId } });
    assert.equal((rowWorkspace.data as { quotationDrafts: PairedDraft[] }).quotationDrafts[0]?.rows.length, 2);

    const dismissSeed = await seedWorkspace(client, `${schemaName}-dismiss`);
    const dismissCandidate = e2eCandidate(`snapshot-${schemaName}-dismiss`, { unclassified: true });
    const dismissRunId = await seedReviewableE2eRun(client, dismissSeed, `${schemaName}-dismiss`, dismissCandidate);
    const dismissReview = await updateIntakeReview(dismissSeed.actorId, dismissSeed.projectId, dismissRunId, {
      type: "MARK_NOT_DATA", expectedReviewVersion: 0, unclassifiedId: "unclassified-1",
      reason: "Đây là ghi chú, không phải dòng dữ liệu.",
    }, client);
    assert.equal(dismissReview.canApply, true);
    await applyIntakeMerge(dismissSeed.actorId, dismissSeed.projectId, dismissRunId, "draft-e2e", {
      expectedWorkspaceVersion: 1, expectedDraftVersion: 1, expectedReviewVersion: 1,
      idempotencyKey: `apply-dismiss-${schemaName}`, groups: [], rowResolutions: [],
    }, client);
    const dismissEvents = await client.aiReviewEvent.findMany({ where: { runId: dismissRunId, action: "MARK_NOT_DATA" } });
    assert.equal(dismissEvents.length, 1);

    for (const resolution of ["SAME", "NEW"] as const) {
      const fuzzySeed = await seedWorkspace(client, `${schemaName}-${resolution.toLowerCase()}`, [currentBackdropRow()]);
      const fuzzyCandidate = e2eCandidate(`snapshot-${schemaName}-${resolution}`, { fuzzy: true });
      const fuzzyRunId = await seedReviewableE2eRun(client, fuzzySeed, `${schemaName}-${resolution}`, fuzzyCandidate);
      const prepared = await prepareIntakeMerge(fuzzySeed.actorId, fuzzySeed.projectId, fuzzyRunId, "draft-e2e", client);
      assert.equal(prepared.unresolvedRows[0]?.suggestedCurrentRowId, "current-backdrop");
      assert.equal(prepared.canApply, false);
      await applyIntakeMerge(fuzzySeed.actorId, fuzzySeed.projectId, fuzzyRunId, "draft-e2e", {
        expectedWorkspaceVersion: 1, expectedDraftVersion: 1, expectedReviewVersion: 0,
        idempotencyKey: `apply-${resolution.toLowerCase()}-${schemaName}`, groups: [],
        rowResolutions: [{
          candidateRowId: "candidate-base", resolution,
          currentRowId: resolution === "SAME" ? "current-backdrop" : null,
        }],
      }, client);
      const fuzzyWorkspace = await client.costFlowWorkspace.findUniqueOrThrow({ where: { projectId: fuzzySeed.projectId } });
      const fuzzyRows = (fuzzyWorkspace.data as { quotationDrafts: PairedDraft[] }).quotationDrafts[0]?.rows ?? [];
      assert.equal(fuzzyRows.length, resolution === "SAME" ? 1 : 2);
      const receipt = await client.aiApplicationReceipt.findFirstOrThrow({ where: { runId: fuzzyRunId } });
      const fieldDecisions = receipt.fieldDecisions as { mergeDecision: { rowResolutions: Array<{ resolution: string }> } };
      assert.equal(fieldDecisions.mergeDecision.rowResolutions[0]?.resolution, resolution);
    }
  });
});
