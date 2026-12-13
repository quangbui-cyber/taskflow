import "server-only";

import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod/v4";

import {
  claimExcelIntakeOperationReceipt,
  consumeExcelIntakePreviewSession,
  createExcelIntakePreviewSession,
} from "@/lib/costflow/excelIntakeService";
import { blankPairedRow, normalizePairedRows, validatePairedRowPrimitives } from "@/lib/costflow/pairedDraft";
import type { FinanceData, PairedDraft, PairedRow } from "@/lib/costflow/types";
import { prisma } from "@/lib/prisma";
import {
  IntakeCandidateSchema,
  IntakeConflictGroupSchema,
  IntakeMergeChoiceSchema,
  IntakeMergeDecisionSchema,
  type IntakeCandidate,
} from "./contracts";
import { createIntakeMaterialDiff, intakeHash } from "./diffService";

type IntakeDb = PrismaClient;
type ConflictGroup = z.infer<typeof IntakeConflictGroupSchema>;
type MergeChoice = z.infer<typeof IntakeMergeChoiceSchema>;

const RowResolutionSchema = z.object({
  candidateRowId: z.string().min(1).max(200),
  resolution: z.enum(["SAME", "NEW"]),
  currentRowId: z.string().min(1).max(100).nullable(),
}).strict().superRefine((value, context) => {
  if (value.resolution === "SAME" && !value.currentRowId) context.addIssue({ code: "custom", path: ["currentRowId"], message: "SAME requires currentRowId." });
  if (value.resolution === "NEW" && value.currentRowId) context.addIssue({ code: "custom", path: ["currentRowId"], message: "NEW cannot include currentRowId." });
});

const ApplyCommandSchema = IntakeMergeDecisionSchema.extend({
  expectedWorkspaceVersion: z.number().int().nonnegative(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  rowResolutions: z.array(RowResolutionSchema).max(10_000),
}).strict();

const RestoreCommandSchema = z.object({
  receiptId: z.string().min(1).max(200),
  expectedWorkspaceVersion: z.number().int().nonnegative(),
  expectedDraftVersion: z.number().int().positive(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
}).strict();

type ApplyCommand = z.infer<typeof ApplyCommandSchema>;
type RestoreCommand = z.infer<typeof RestoreCommandSchema>;

export class IntakeMergeNotFoundError extends Error {
  readonly code = "NOT_FOUND";
  constructor() { super("Not found"); }
}

export class IntakeMergeInputError extends Error {
  readonly code = "INVALID_INPUT";
}

export class IntakeMergeStaleError extends Error {
  readonly code = "STALE_DRAFT";
}

function json(value: unknown) {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function reviewVersion(summary: Prisma.JsonValue | null) {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return 0;
  const review = (summary as Record<string, Prisma.JsonValue>).review;
  if (!review || typeof review !== "object" || Array.isArray(review)) return 0;
  const version = (review as Record<string, Prisma.JsonValue>).version;
  return typeof version === "number" && Number.isSafeInteger(version) && version >= 0 ? version : 0;
}

async function loadAuthorizedRun(
  db: IntakeDb | Prisma.TransactionClient,
  actorId: string,
  projectId: string,
  runId: string,
  requireReviewable = true,
) {
  const [actor, project, run] = await Promise.all([
    db.user.findFirst({ where: { id: actorId, isActive: true }, select: { role: true } }),
    db.project.findUnique({ where: { id: projectId }, select: { ownerId: true, members: { where: { userId: actorId }, select: { userId: true } } } }),
    db.aiRun.findFirst({ where: { id: runId, projectId, runType: "EXCEL_INTAKE" }, select: {
      id: true, actorId: true, scopeKey: true, sourceBundleHash: true,
      intakePayload: { select: { sourceKind: true, stage: true, candidate: true, summary: true, redactedAt: true } },
    } }),
  ]);
  if (!actor || !project || !run || run.actorId !== actorId ||
      (actor.role !== "ADMIN" && project.ownerId !== actorId && project.members.length === 0)) {
    throw new IntakeMergeNotFoundError();
  }
  if (!run.intakePayload) throw new IntakeMergeNotFoundError();
  if (requireReviewable && (run.intakePayload.stage !== "READY_FOR_REVIEW" || run.intakePayload.redactedAt || !run.intakePayload.candidate)) {
    throw new IntakeMergeInputError("Review is not ready to apply.");
  }
  return { ...run, payload: run.intakePayload };
}

function financeData(value: Prisma.JsonValue): FinanceData {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new IntakeMergeInputError("CostFlow workspace is invalid.");
  return structuredClone(value) as unknown as FinanceData;
}

function requireDraft(data: FinanceData, draftId: string, actorId: string) {
  if (data.closed) throw new IntakeMergeInputError("CostFlow workspace is locked.");
  const draft = data.quotationDrafts?.find((item) => item.id === draftId && item.createdBy === actorId);
  if (!draft) throw new IntakeMergeNotFoundError();
  if (draft.latestQuotationId || draft.icRevisionId) throw new IntakeMergeInputError("Draft is locked or submitted.");
  return draft;
}

function normalizeName(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function fieldValue(row: IntakeCandidate["rows"][number], name: string, fallback = "") {
  return row.fields[name]?.value ?? fallback;
}

function durableKeys(row: IntakeCandidate["rows"][number]) {
  return new Set([row.durableIdentity?.lineageId, row.durableIdentity?.sourceRowId, row.durableIdentity?.itemCode].filter(Boolean));
}

function currentKeys(row: PairedRow) {
  return new Set([row.itemId, row.quotationLineId, row.icLineId].filter(Boolean));
}

function exactRow(candidate: IntakeCandidate["rows"][number], rows: readonly PairedRow[]) {
  const keys = durableKeys(candidate);
  if (keys.size === 0) return undefined;
  return rows.find((row) => [...currentKeys(row)].some((key) => keys.has(key)));
}

function fuzzyRow(candidate: IntakeCandidate["rows"][number], rows: readonly PairedRow[]) {
  const incoming = normalizeName(fieldValue(candidate, "name"));
  return incoming ? rows.find((row) => normalizeName(row.name) === incoming) : undefined;
}

function groupFor(field: string): ConflictGroup {
  if (field === "name" || field.includes("supplier")) return "IDENTITY";
  if (field === "description" || field.includes("note")) return "NOTES";
  if (field.includes("quantity") || field.includes("days")) return "QUANTITY_DAYS";
  if (field.includes("unitPrice") || field.includes("unit")) return "PRICE";
  if (field.includes("vat") || field.includes("basis")) return "VAT";
  return "STRUCTURE";
}

const rowFields = [
  "name", "description", "sell.unit", "sell.quantity", "sell.days", "sell.unitPrice", "sell.vatPercent", "sell.basis", "sell.note",
  "buy.unit", "buy.quantity", "buy.days", "buy.unitPrice", "buy.vatPercent", "buy.basis", "buy.note", "buy.supplier",
] as const;

function currentField(row: PairedRow, field: string) {
  if (field === "name" || field === "description") return row[field];
  const [side, key] = field.split(".") as ["sell" | "buy", string];
  if (side === "buy" && key === "supplier") return row.buy.vendorId;
  if (key === "note") return row[side].notes;
  return String((row[side] as unknown as Record<string, unknown>)[key] ?? "");
}

export type IntakeMergeConflict = {
  conflictId: string;
  candidateRowId: string;
  currentRowId: string;
  field: string;
  group: ConflictGroup;
  currentValue: string;
  incomingValue: string;
  defaultDecision: "KEEP_CURRENT";
};

function conflictsFor(candidate: IntakeCandidate["rows"][number], current: PairedRow) {
  const conflicts: IntakeMergeConflict[] = [];
  for (const field of rowFields) {
    const incomingValue = fieldValue(candidate, field);
    const currentValue = currentField(current, field);
    if (incomingValue !== currentValue) conflicts.push({
      conflictId: `${candidate.candidateRowId}:${current.itemId}:${field}`,
      candidateRowId: candidate.candidateRowId,
      currentRowId: current.itemId,
      field,
      group: groupFor(field),
      currentValue,
      incomingValue,
      defaultDecision: "KEEP_CURRENT",
    });
  }
  return conflicts;
}

function prepare(candidate: IntakeCandidate, draft: PairedDraft) {
  const conflicts: IntakeMergeConflict[] = [];
  const unresolvedRows: Array<{ candidateRowId: string; suggestedCurrentRowId: string }> = [];
  for (const incoming of candidate.rows) {
    const exact = exactRow(incoming, draft.rows);
    if (exact) conflicts.push(...conflictsFor(incoming, exact));
    else {
      const fuzzy = fuzzyRow(incoming, draft.rows);
      if (fuzzy) unresolvedRows.push({ candidateRowId: incoming.candidateRowId, suggestedCurrentRowId: fuzzy.itemId });
    }
  }
  return { conflicts, unresolvedRows, canApply: unresolvedRows.length === 0 };
}

export async function prepareIntakeMerge(actorId: string, projectId: string, runId: string, draftId: string, db: IntakeDb = prisma) {
  const run = await loadAuthorizedRun(db, actorId, projectId, runId);
  const candidate = IntakeCandidateSchema.parse(run.payload.candidate);
  const workspace = await db.costFlowWorkspace.findUnique({ where: { projectId } });
  if (!workspace) throw new IntakeMergeNotFoundError();
  const draft = requireDraft(financeData(workspace.data), draftId, actorId);
  return { workspaceVersion: workspace.version, draftVersion: draft.version, reviewVersion: reviewVersion(run.payload.summary), ...prepare(candidate, draft) };
}

function incomingRow(candidate: IntakeCandidate["rows"][number], itemId: string, parentItemId: string | null) {
  const row = blankPairedRow(itemId, parentItemId, candidate.rowType);
  row.name = fieldValue(candidate, "name");
  row.description = fieldValue(candidate, "description");
  for (const side of ["sell", "buy"] as const) {
    row[side].unit = fieldValue(candidate, `${side}.unit`);
    row[side].quantity = fieldValue(candidate, `${side}.quantity`);
    row[side].days = fieldValue(candidate, `${side}.days`);
    row[side].unitPrice = fieldValue(candidate, `${side}.unitPrice`);
    row[side].vatPercent = fieldValue(candidate, `${side}.vatPercent`);
    row[side].basis = fieldValue(candidate, `${side}.basis`, "NET") === "GROSS" ? "GROSS" : "NET";
    row[side].notes = fieldValue(candidate, `${side}.note`);
  }
  row.buy.vendorId = fieldValue(candidate, "buy.supplier");
  return row;
}

function decisionMap(command: ApplyCommand) {
  const groups = new Map<ConflictGroup, MergeChoice>();
  const conflicts = new Map<string, MergeChoice>();
  for (const group of command.groups) {
    groups.set(group.group, group.decision);
    for (const conflict of group.conflicts) conflicts.set(conflict.conflictId, conflict.decision);
  }
  return { groups, conflicts };
}

function applyConflict(row: PairedRow, conflict: IntakeMergeConflict) {
  if (conflict.field === "name" || conflict.field === "description") {
    row[conflict.field] = conflict.incomingValue;
    return;
  }
  const [side, key] = conflict.field.split(".") as ["sell" | "buy", string];
  if (side === "buy" && key === "supplier") row.buy.vendorId = conflict.incomingValue;
  else if (key === "note") row[side].notes = conflict.incomingValue;
  else if (key === "basis") row[side].basis = conflict.incomingValue === "GROSS" ? "GROSS" : "NET";
  else (row[side] as unknown as Record<string, unknown>)[key] = conflict.incomingValue;
}

function mergeRows(candidate: IntakeCandidate, draft: PairedDraft, command: ApplyCommand) {
  const resolutionByCandidate = new Map(command.rowResolutions.map((item) => [item.candidateRowId, item]));
  const prepared = prepare(candidate, draft);
  for (const unresolved of prepared.unresolvedRows) {
    const resolution = resolutionByCandidate.get(unresolved.candidateRowId);
    if (!resolution) throw new IntakeMergeInputError("Unresolved row must be explicitly selected as same or new.");
    if (resolution.resolution === "SAME" && resolution.currentRowId !== unresolved.suggestedCurrentRowId) {
      throw new IntakeMergeInputError("Selected current row does not match the server suggestion.");
    }
  }
  const next = structuredClone(draft);
  const mappedIds = new Map<string, string>();
  const exactByCandidate = new Map<string, PairedRow>();
  for (const incoming of candidate.rows) {
    const resolution = resolutionByCandidate.get(incoming.candidateRowId);
    const exact = resolution?.resolution === "SAME"
      ? next.rows.find((row) => row.itemId === resolution.currentRowId)
      : exactRow(incoming, next.rows);
    if (resolution?.resolution === "SAME" && !exact) throw new IntakeMergeInputError("Selected current row is unavailable.");
    if (exact && resolution?.resolution !== "NEW") {
      mappedIds.set(incoming.candidateRowId, exact.itemId);
      exactByCandidate.set(incoming.candidateRowId, exact);
    } else {
      const preferred = incoming.durableIdentity?.sourceRowId ?? incoming.durableIdentity?.itemCode ?? incoming.candidateRowId;
      const itemId = next.rows.some((row) => row.itemId === preferred) ? `ai-${intakeHash(`${incoming.candidateRowId}:${preferred}`).slice(0, 16)}` : preferred;
      mappedIds.set(incoming.candidateRowId, itemId);
    }
  }
  for (const incoming of candidate.rows) {
    if (exactByCandidate.has(incoming.candidateRowId)) continue;
    const parentId = incoming.parentCandidateRowId ? mappedIds.get(incoming.parentCandidateRowId) ?? null : null;
    next.rows.push(incomingRow(incoming, mappedIds.get(incoming.candidateRowId)!, parentId));
  }
  const { groups, conflicts } = decisionMap(command);
  for (const incoming of candidate.rows) {
    const current = exactByCandidate.get(incoming.candidateRowId);
    if (!current) continue;
    for (const conflict of conflictsFor(incoming, current)) {
      const decision = conflicts.get(conflict.conflictId) ?? groups.get(conflict.group) ?? "KEEP_CURRENT";
      if (decision === "USE_INCOMING") applyConflict(current, conflict);
    }
  }
  next.rows = validatePairedRowPrimitives(normalizePairedRows(next.rows));
  return { next, prepared };
}

function applicationResult(receipt: { id: string; targetVersionAfter: string }, idempotent: boolean) {
  return { receiptId: receipt.id, draftVersion: Number(receipt.targetVersionAfter), idempotent };
}

function replayFingerprint(input: {
  actorId: string;
  runId: string;
  draftId: string;
  operation: "APPLY" | "RESTORE";
  command: ApplyCommand | RestoreCommand;
}) {
  return intakeHash(input);
}

function assertReplayIdentity(
  receipt: {
    runId: string;
    targetId: string;
    actorId: string;
    operation: string | null;
    commandHash: string | null;
    sourceReceiptId: string | null;
  },
  expected: {
    runId: string;
    draftId: string;
    actorId: string;
    operation: "APPLY" | "RESTORE";
    commandHash: string;
    sourceReceiptId: string | null;
  },
) {
  if (receipt.runId !== expected.runId || receipt.targetId !== expected.draftId ||
      receipt.actorId !== expected.actorId || receipt.operation !== expected.operation ||
      receipt.commandHash !== expected.commandHash || receipt.sourceReceiptId !== expected.sourceReceiptId) {
    throw new IntakeMergeInputError("Idempotency key belongs to another application.");
  }
}

export async function applyIntakeMerge(actorId: string, projectId: string, runId: string, draftId: string, rawCommand: unknown, db: IntakeDb = prisma) {
  const parsed = ApplyCommandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new IntakeMergeInputError(parsed.error.issues[0]?.message ?? "Invalid merge request.");
  const command = parsed.data;
  const commandHash = replayFingerprint({ actorId, runId, draftId, operation: "APPLY", command });
  return db.$transaction(async (tx) => {
    const run = await loadAuthorizedRun(tx, actorId, projectId, runId, false);
    const previous = await tx.aiApplicationReceipt.findUnique({ where: { scopeKey_idempotencyKey: { scopeKey: run.scopeKey, idempotencyKey: command.idempotencyKey } } });
    if (previous) {
      assertReplayIdentity(previous, { runId, draftId, actorId, operation: "APPLY", commandHash, sourceReceiptId: null });
      return applicationResult(previous, true);
    }
    if (run.payload.stage !== "READY_FOR_REVIEW" || run.payload.redactedAt || !run.payload.candidate) throw new IntakeMergeInputError("Review is not ready to apply.");
    if (reviewVersion(run.payload.summary) !== command.expectedReviewVersion) throw new IntakeMergeStaleError("Review version changed.");
    const candidate = IntakeCandidateSchema.parse(run.payload.candidate);
    if (candidate.blockers.length || candidate.unclassified.length) throw new IntakeMergeInputError("Deterministic blockers must be resolved before apply.");
    const workspace = await tx.costFlowWorkspace.findUnique({ where: { projectId } });
    if (!workspace || workspace.version !== command.expectedWorkspaceVersion) throw new IntakeMergeStaleError("Workspace changed concurrently.");
    const data = financeData(workspace.data);
    const draft = requireDraft(data, draftId, actorId);
    if (draft.version !== command.expectedDraftVersion) throw new IntakeMergeStaleError("Draft changed concurrently.");
    const before = structuredClone(draft);
    const { next } = mergeRows(candidate, draft, command);
    next.version = before.version + 1;
    data.quotationDrafts = data.quotationDrafts!.map((item) => item.id === draftId ? next : item);
    const materialDiff = createIntakeMaterialDiff(before, next);
    const beforeHash = intakeHash(before);
    const afterHash = intakeHash(next);
    const canonicalFingerprint = intakeHash({ candidate, command, beforeHash });
    const preview = await createExcelIntakePreviewSession(tx, {
      projectId, actorId, operationKind: "ROUND_TRIP", draftId,
      sourceKind: run.payload.sourceKind === "TEXT" ? "PASTE" : "XLSX", sourceRevision: 1,
      sourceSha256: run.sourceBundleHash, canonicalFingerprint,
      canonicalPayload: { candidate, command, beforeHash }, displayPayload: { materialDiff },
    });
    const changed = await tx.costFlowWorkspace.updateMany({ where: { projectId, version: workspace.version }, data: { data: json(data), version: { increment: 1 } } });
    if (changed.count !== 1) throw new IntakeMergeStaleError("Workspace changed concurrently.");
    const workspaceVersion = workspace.version + 1;
    await tx.costFlowHistory.create({ data: { projectId, version: workspaceVersion, actorId, action: "APPLY_AI_INTAKE_SUCCESSOR", snapshot: json(data) } });
    const authorityReceipt = await claimExcelIntakeOperationReceipt(tx, {
      projectId, previewSessionId: preview.id, idempotencyKey: command.idempotencyKey, actorId,
      operationKind: "ROUND_TRIP", canonicalFingerprint,
      result: { output: { draftId, draftVersion: next.version, workspaceVersion }, review: { materialDiff } },
      linkedRecordKind: "PAIRED_DRAFT", linkedRecordId: draftId,
    });
    const receipt = await tx.aiApplicationReceipt.create({ data: {
      runId, scopeKey: run.scopeKey, targetKind: candidate.targetKind, targetId: draftId,
      targetVersionBefore: String(before.version), targetVersionAfter: String(next.version), beforeHash, afterHash,
      fieldDecisions: json({ kind: "APPLY", mergeDecision: command, targetBefore: before, targetAfter: next, materialDiff, authorityReceiptId: authorityReceipt.id }),
      operation: "APPLY", commandHash, sourceReceiptId: null,
      actorId, idempotencyKey: command.idempotencyKey,
    } });
    await consumeExcelIntakePreviewSession(tx, { sessionId: preview.id, receiptId: authorityReceipt.id, resultKind: "PAIRED_DRAFT", resultId: draftId });
    await tx.aiIntakePayload.update({ where: { runId_scopeKey: { runId, scopeKey: run.scopeKey } }, data: { stage: "APPLIED", summary: json({ ...(run.payload.summary as object ?? {}), lastMaterialDiff: materialDiff, lastReceiptId: receipt.id }) } });
    await tx.aiReviewEvent.create({ data: { runId, scopeKey: run.scopeKey, targetKind: "AI_INTAKE_DRAFT", targetId: draftId,
      action: "APPLY_SUCCESSOR", beforeValue: json({ hash: beforeHash, version: before.version }), afterValue: json({ hash: afterHash, version: next.version, materialDiff }),
      actorId, reason: "Explicit reviewed intake transfer." } });
    return applicationResult(receipt, false);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

function receiptPayload(value: Prisma.JsonValue) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new IntakeMergeInputError("Receipt history is invalid.");
  const payload = value as Record<string, Prisma.JsonValue>;
  if (payload.kind !== "APPLY" || !payload.targetBefore || typeof payload.targetBefore !== "object" || Array.isArray(payload.targetBefore)) {
    throw new IntakeMergeInputError("Receipt cannot be restored.");
  }
  return payload;
}

export async function restoreIntakeMerge(actorId: string, projectId: string, runId: string, draftId: string, rawCommand: unknown, db: IntakeDb = prisma) {
  const parsed = RestoreCommandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new IntakeMergeInputError(parsed.error.issues[0]?.message ?? "Invalid restore request.");
  const command = parsed.data;
  const commandHash = replayFingerprint({ actorId, runId, draftId, operation: "RESTORE", command });
  return db.$transaction(async (tx) => {
    const run = await loadAuthorizedRun(tx, actorId, projectId, runId, false);
    const replay = await tx.aiApplicationReceipt.findUnique({ where: { scopeKey_idempotencyKey: { scopeKey: run.scopeKey, idempotencyKey: command.idempotencyKey } } });
    if (replay) {
      assertReplayIdentity(replay, {
        runId, draftId, actorId, operation: "RESTORE", commandHash, sourceReceiptId: command.receiptId,
      });
      return applicationResult(replay, true);
    }
    const sourceReceipt = await tx.aiApplicationReceipt.findFirst({ where: { id: command.receiptId, runId, scopeKey: run.scopeKey, targetId: draftId, actorId } });
    if (!sourceReceipt) throw new IntakeMergeNotFoundError();
    const payload = receiptPayload(sourceReceipt.fieldDecisions);
    const workspace = await tx.costFlowWorkspace.findUnique({ where: { projectId } });
    if (!workspace || workspace.version !== command.expectedWorkspaceVersion) throw new IntakeMergeStaleError("Workspace changed concurrently.");
    const data = financeData(workspace.data);
    const current = requireDraft(data, draftId, actorId);
    if (current.version !== command.expectedDraftVersion) throw new IntakeMergeStaleError("Draft changed concurrently.");
    const restored = structuredClone(payload.targetBefore) as unknown as PairedDraft;
    restored.version = current.version + 1;
    restored.rows = validatePairedRowPrimitives(normalizePairedRows(restored.rows));
    data.quotationDrafts = data.quotationDrafts!.map((item) => item.id === draftId ? restored : item);
    const materialDiff = createIntakeMaterialDiff(current, restored);
    const beforeHash = intakeHash(current);
    const afterHash = intakeHash(restored);
    const canonicalFingerprint = intakeHash({ sourceReceiptId: sourceReceipt.id, beforeHash, afterHash });
    const preview = await createExcelIntakePreviewSession(tx, {
      projectId, actorId, operationKind: "ROUND_TRIP", draftId,
      sourceKind: run.payload.sourceKind === "TEXT" ? "PASTE" : "XLSX", sourceRevision: 1,
      sourceSha256: run.sourceBundleHash, canonicalFingerprint,
      canonicalPayload: { sourceReceiptId: sourceReceipt.id, beforeHash }, displayPayload: { materialDiff },
    });
    const changed = await tx.costFlowWorkspace.updateMany({ where: { projectId, version: workspace.version }, data: { data: json(data), version: { increment: 1 } } });
    if (changed.count !== 1) throw new IntakeMergeStaleError("Workspace changed concurrently.");
    await tx.costFlowHistory.create({ data: { projectId, version: workspace.version + 1, actorId, action: "RESTORE_AI_INTAKE_SUCCESSOR", snapshot: json(data) } });
    const authorityReceipt = await claimExcelIntakeOperationReceipt(tx, {
      projectId, previewSessionId: preview.id, idempotencyKey: command.idempotencyKey, actorId,
      operationKind: "ROUND_TRIP", canonicalFingerprint,
      result: { output: { draftId, draftVersion: restored.version, workspaceVersion: workspace.version + 1 }, review: { materialDiff } },
      linkedRecordKind: "PAIRED_DRAFT", linkedRecordId: draftId,
    });
    const receipt = await tx.aiApplicationReceipt.create({ data: {
      runId, scopeKey: run.scopeKey, targetKind: "PAIRED", targetId: draftId,
      targetVersionBefore: String(current.version), targetVersionAfter: String(restored.version), beforeHash, afterHash,
      fieldDecisions: json({ kind: "RESTORE", sourceReceiptId: sourceReceipt.id, targetBefore: current, targetAfter: restored, materialDiff, authorityReceiptId: authorityReceipt.id }),
      operation: "RESTORE", commandHash, sourceReceiptId: sourceReceipt.id,
      actorId, idempotencyKey: command.idempotencyKey,
    } });
    await consumeExcelIntakePreviewSession(tx, { sessionId: preview.id, receiptId: authorityReceipt.id, resultKind: "PAIRED_DRAFT", resultId: draftId });
    await tx.aiReviewEvent.create({ data: { runId, scopeKey: run.scopeKey, targetKind: "AI_INTAKE_DRAFT", targetId: draftId,
      action: "RESTORE_SUCCESSOR", beforeValue: json({ hash: beforeHash, version: current.version }), afterValue: json({ hash: afterHash, version: restored.version, materialDiff }),
      actorId, reason: `Restore successor from receipt ${sourceReceipt.id}.` } });
    return applicationResult(receipt, false);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

export async function readIntakeDiff(actorId: string, projectId: string, runId: string, draftId: string, db: IntakeDb = prisma) {
  const prepared = await prepareIntakeMerge(actorId, projectId, runId, draftId, db);
  const receipts = await db.aiApplicationReceipt.findMany({ where: { runId, targetId: draftId }, orderBy: { createdAt: "desc" }, take: 30,
    select: { id: true, targetVersionBefore: true, targetVersionAfter: true, beforeHash: true, afterHash: true, fieldDecisions: true, createdAt: true } });
  return { ...prepared, receipts };
}

export type IntakeApplyCommand = ApplyCommand;
export type IntakeRestoreCommand = RestoreCommand;
