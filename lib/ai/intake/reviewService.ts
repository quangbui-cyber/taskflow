import "server-only";

import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  CanonicalIntakeDecimalSchema,
  IntakeCandidateSchema,
  IntakeReviewCommandSchema,
  IntakeSourceLocatorSchema,
  type IntakeCandidate,
  type IntakeReviewCommand,
} from "./contracts";

type IntakeDb = PrismaClient;

type PersistedEdit = {
  candidateRowId: string;
  field: string;
  candidateBefore: string | null;
  userAfter: string | null;
  actorId: string;
  at: string;
  reason: string;
};

type PersistedWarningDecision = {
  warningId: string;
  decision: "ACCEPT" | "REJECT";
  actorId: string;
  at: string;
  reason: string;
};

type ReviewState = {
  version: number;
  edits: PersistedEdit[];
  warningDecisions: PersistedWarningDecision[];
};

export class IntakeReviewNotFoundError extends Error {
  readonly code = "NOT_FOUND";
  constructor() { super("Not found"); }
}

export class IntakeReviewInputError extends Error {
  readonly code = "INVALID_INPUT";
}

export class IntakeReviewStaleError extends Error {
  readonly code = "STALE_REVIEW";
  constructor() { super("Review version changed; reload before saving."); }
}

function json(value: unknown) {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function objectValue(value: Prisma.JsonValue | null): Record<string, Prisma.JsonValue> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, Prisma.JsonValue>
    : {};
}

function reviewState(summary: Prisma.JsonValue | null): ReviewState {
  const raw = objectValue(summary).review;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: 0, edits: [], warningDecisions: [] };
  }
  const value = raw as Record<string, unknown>;
  return {
    version: Number.isSafeInteger(value.version) && Number(value.version) >= 0 ? Number(value.version) : 0,
    edits: Array.isArray(value.edits) ? value.edits as PersistedEdit[] : [],
    warningDecisions: Array.isArray(value.warningDecisions)
      ? value.warningDecisions as PersistedWarningDecision[]
      : [],
  };
}

async function loadReviewableRun(db: IntakeDb | Prisma.TransactionClient, actorId: string, projectId: string, runId: string) {
  const [actor, project, run] = await Promise.all([
    db.user.findFirst({ where: { id: actorId, isActive: true }, select: { role: true } }),
    db.project.findUnique({ where: { id: projectId }, select: {
      ownerId: true,
      members: { where: { userId: actorId }, select: { userId: true } },
    } }),
    db.aiRun.findFirst({ where: { id: runId, projectId, runType: "EXCEL_INTAKE" }, select: {
      id: true, actorId: true, scopeKey: true, status: true,
      intakePayload: { select: {
        stage: true, candidate: true, summary: true, redactedAt: true, snapshot: true,
      } },
    } }),
  ]);
  const authorized = actor && project && run && run.actorId === actorId &&
    (actor.role === "ADMIN" || project.ownerId === actorId || project.members.length > 0);
  if (!authorized || !run?.intakePayload) throw new IntakeReviewNotFoundError();
  if (run.intakePayload.redactedAt || !run.intakePayload.candidate) {
    throw new IntakeReviewInputError("Review payload is redacted or not available.");
  }
  if (!["READY_FOR_REVIEW", "NEEDS_INPUT"].includes(run.intakePayload.stage)) {
    throw new IntakeReviewInputError(`Run is not reviewable (${run.intakePayload.stage.toLowerCase()}).`);
  }
  return { ...run, payload: run.intakePayload };
}

function financialField(field: string) {
  return /(?:^|\.)(?:quantity|days|unitPrice|vatPercent|amount|net|vat|gross)$/i.test(field);
}

function firstSnapshotLocator(snapshot: Prisma.JsonValue | null) {
  const value = objectValue(snapshot);
  const chunks = Array.isArray(value.chunks) ? value.chunks : [];
  for (const rawChunk of chunks) {
    const chunk = rawChunk && typeof rawChunk === "object" && !Array.isArray(rawChunk)
      ? rawChunk as Record<string, unknown>
      : {};
    const locators = Array.isArray(chunk.primaryLocators) ? chunk.primaryLocators : [];
    for (const locator of locators) {
      const parsed = IntakeSourceLocatorSchema.safeParse(locator);
      if (parsed.success) return parsed.data;
    }
  }
  return null;
}

function reviewCandidate(raw: Prisma.JsonValue, snapshot: Prisma.JsonValue | null): IntakeCandidate {
  const current = IntakeCandidateSchema.safeParse(raw);
  if (current.success) return current.data;
  const fallbackLocator = firstSnapshotLocator(snapshot);
  if (!fallbackLocator || !raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new IntakeReviewInputError("Review candidate has no authorized source locator.");
  }
  const candidate = structuredClone(raw) as Record<string, unknown>;
  if (!Array.isArray(candidate.rows)) throw new IntakeReviewInputError("Review candidate is invalid.");
  candidate.rows = candidate.rows.map((rawRow) => {
    if (!rawRow || typeof rawRow !== "object" || Array.isArray(rawRow)) return rawRow;
    const row = rawRow as Record<string, unknown>;
    const fields = row.fields && typeof row.fields === "object" && !Array.isArray(row.fields)
      ? row.fields as Record<string, unknown>
      : {};
    if (Object.keys(fields).length > 0) return row;
    return {
      ...row,
      fields: {
        name: { value: null, locators: [fallbackLocator], confidence: 0, origin: "FALLBACK" },
      },
    };
  });
  const parsed = IntakeCandidateSchema.safeParse(candidate);
  if (!parsed.success) throw new IntakeReviewInputError("Review candidate is invalid.");
  return parsed.data;
}

function revalidate(candidate: IntakeCandidate, fallbackLocator?: IntakeCandidate["rows"][number]["fields"][string]["locators"][number] | null) {
  const blockers = candidate.blockers.filter((blocker) => {
    if (!blocker.candidateRowId && blocker.code === "MISSING_REQUIRED" && blocker.field === "rows") {
      return candidate.rows.length === 0;
    }
    if (!blocker.candidateRowId || !blocker.field) return true;
    const row = candidate.rows.find((item) => item.candidateRowId === blocker.candidateRowId);
    const value = row?.fields[blocker.field]?.value ?? null;
    if (blocker.code === "MISSING_REQUIRED") return value === null || value.trim() === "";
    if (blocker.code === "INVALID_DECIMAL") return value === null || !CanonicalIntakeDecimalSchema.safeParse(value).success;
    if (blocker.code === "INVALID_TYPE") return value === null;
    return true;
  });
  const known = new Set(blockers.map((blocker) => `${blocker.candidateRowId}:${blocker.field}:${blocker.code}`));
  for (const row of candidate.rows) {
    const name = row.fields.name;
    if (!name?.value?.trim() && !known.has(`${row.candidateRowId}:name:MISSING_REQUIRED`)) {
      blockers.push({
        blockerId: `required-name-${row.candidateRowId}`,
        code: "MISSING_REQUIRED",
        candidateRowId: row.candidateRowId,
        field: "name",
        message: "Tên hạng mục là bắt buộc.",
        locators: name?.locators ?? Object.values(row.fields)[0]?.locators ?? (fallbackLocator ? [fallbackLocator] : []),
      });
    }
  }
  return IntakeCandidateSchema.parse({ ...candidate, blockers });
}

function projectReview(candidate: IntakeCandidate, state: ReviewState) {
  const warningDecision = new Map(state.warningDecisions.map((item) => [item.warningId, item]));
  const formulaWarnings = candidate.warnings.filter((warning) => warning.group === "FORMULA");
  const regularWarnings = candidate.warnings.filter((warning) => warning.group !== "FORMULA");
  return {
    reviewVersion: state.version,
    summary: {
      rowCount: candidate.rows.length,
      blockerCount: candidate.blockers.length,
      warningCount: candidate.warnings.length,
      unclassifiedCount: candidate.unclassified.length,
    },
    blockers: candidate.blockers,
    warnings: regularWarnings.map((warning) => ({ ...warning, decision: warningDecision.get(warning.warningId)?.decision ?? null })),
    formulaWarnings: formulaWarnings.map((warning) => ({ ...warning, decision: warningDecision.get(warning.warningId)?.decision ?? null })),
    unclassified: candidate.unclassified,
    rows: candidate.rows,
    validRowsCollapsed: true as const,
    canApply: candidate.blockers.length === 0 && candidate.unclassified.length === 0,
  };
}

export async function readIntakeReview(
  actorId: string,
  projectId: string,
  runId: string,
  db: IntakeDb = prisma,
) {
  const run = await loadReviewableRun(db, actorId, projectId, runId);
  const fallbackLocator = firstSnapshotLocator(run.payload.snapshot);
  const candidate = revalidate(reviewCandidate(run.payload.candidate, run.payload.snapshot), fallbackLocator);
  return projectReview(candidate, reviewState(run.payload.summary));
}

export async function updateIntakeReview(
  actorId: string,
  projectId: string,
  runId: string,
  rawCommand: IntakeReviewCommand | unknown,
  db: IntakeDb = prisma,
) {
  const parsed = IntakeReviewCommandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new IntakeReviewInputError(parsed.error.issues[0]?.message ?? "Invalid review input.");
  return db.$transaction(async (tx) => {
    const run = await loadReviewableRun(tx, actorId, projectId, runId);
    const state = reviewState(run.payload.summary);
    if (state.version !== parsed.data.expectedReviewVersion) throw new IntakeReviewStaleError();
    const fallbackLocator = firstSnapshotLocator(run.payload.snapshot);
    const candidate = reviewCandidate(run.payload.candidate, run.payload.snapshot);
    const now = new Date().toISOString();
    const edits = [...state.edits];
    const warningDecisions = [...state.warningDecisions];
    const events: Array<Prisma.AiReviewEventCreateManyInput> = [];

    if ("type" in parsed.data) {
      const resolutionCommand = parsed.data;
      const blockIndex = candidate.unclassified.findIndex((item) => item.unclassifiedId === resolutionCommand.unclassifiedId);
      if (blockIndex < 0) throw new IntakeReviewInputError("Unclassified block is not part of this candidate.");
      const block = candidate.unclassified[blockIndex]!;
      const contentHash = createHash("sha256").update(JSON.stringify({
        locators: block.locators,
        maskedContent: block.maskedContent,
      })).digest("hex");
      if (resolutionCommand.type === "CLASSIFY_AS_ROW") {
        const parentId = resolutionCommand.row.parentCandidateRowId ?? null;
        if (parentId && !candidate.rows.some((row) => row.candidateRowId === parentId)) {
          throw new IntakeReviewInputError("Parent row is not part of this candidate.");
        }
        const candidateRowId = `user-${contentHash.slice(0, 24)}-${state.version + 1}`;
        const values = { ...resolutionCommand.row.fields, name: resolutionCommand.row.name };
        candidate.rows.push({
          candidateRowId,
          parentCandidateRowId: parentId,
          rowType: resolutionCommand.row.rowType,
          level: resolutionCommand.row.level,
          durableIdentity: { lineageId: null, sourceRowId: null, itemCode: null },
          fields: Object.fromEntries(Object.entries(values).map(([field, value]) => [field, {
            value,
            locators: block.locators,
            confidence: 1,
            origin: "USER" as const,
          }])),
        });
        events.push({
          runId, scopeKey: run.scopeKey, targetKind: "AI_INTAKE_UNCLASSIFIED",
          targetId: block.unclassifiedId, action: "CLASSIFY_AS_ROW",
          beforeValue: json({ unclassifiedId: block.unclassifiedId, reason: block.reason, locators: block.locators, contentHash }),
          afterValue: json({ candidateRowId, reviewVersion: state.version + 1 }), actorId,
          reason: "Người dùng phân loại nội dung thành dòng dữ liệu.",
        });
      } else {
        events.push({
          runId, scopeKey: run.scopeKey, targetKind: "AI_INTAKE_UNCLASSIFIED",
          targetId: block.unclassifiedId, action: "MARK_NOT_DATA",
          beforeValue: json({ unclassifiedId: block.unclassifiedId, reason: block.reason, locators: block.locators, contentHash }),
          afterValue: json({ disposition: "NOT_DATA", reviewVersion: state.version + 1 }), actorId,
          reason: resolutionCommand.reason,
        });
      }
      candidate.unclassified.splice(blockIndex, 1);
      const validated = revalidate(candidate, fallbackLocator);
      const nextState = { version: state.version + 1, edits, warningDecisions } satisfies ReviewState;
      const baseSummary = objectValue(run.payload.summary);
      const changed = await tx.aiIntakePayload.updateMany({
        where: { runId, scopeKey: run.scopeKey, stage: run.payload.stage, redactedAt: null },
        data: {
          candidate: json(validated),
          summary: json({ ...baseSummary, review: nextState }),
          stage: validated.blockers.length || validated.unclassified.length ? "NEEDS_INPUT" : "READY_FOR_REVIEW",
        },
      });
      if (changed.count !== 1) throw new IntakeReviewStaleError();
      await tx.aiReviewEvent.createMany({ data: events });
      return projectReview(validated, nextState);
    }

    for (const edit of parsed.data.edits) {
      const row = candidate.rows.find((item) => item.candidateRowId === edit.candidateRowId);
      const field = row?.fields[edit.field];
      if (!row || !field || JSON.stringify(field.locators) !== JSON.stringify(edit.locators)) {
        throw new IntakeReviewInputError("Field or source locator is not part of this candidate.");
      }
      if (financialField(edit.field) && edit.value !== null && !CanonicalIntakeDecimalSchema.safeParse(edit.value).success) {
        throw new IntakeReviewInputError("Financial fields require canonical decimal strings.");
      }
      const before = { value: field.value, origin: field.origin, locators: field.locators };
      field.value = edit.value;
      field.origin = "USER";
      edits.push({ candidateRowId: edit.candidateRowId, field: edit.field, candidateBefore: before.value,
        userAfter: edit.value, actorId, at: now, reason: edit.reason });
      events.push({ runId, scopeKey: run.scopeKey, targetKind: "AI_INTAKE_FIELD",
        targetId: `${edit.candidateRowId}:${edit.field}`, action: "EDIT", beforeValue: json(before),
        afterValue: json({ value: edit.value, origin: "USER", locators: field.locators, reviewVersion: state.version + 1 }),
        actorId, reason: edit.reason });
    }

    for (const decision of parsed.data.warningDecisions) {
      const warning = candidate.warnings.find((item) => item.warningId === decision.warningId);
      if (!warning) throw new IntakeReviewInputError("Warning is not part of this candidate.");
      warningDecisions.push({ ...decision, actorId, at: now });
      events.push({ runId, scopeKey: run.scopeKey, targetKind: "AI_INTAKE_WARNING",
        targetId: decision.warningId, action: decision.decision, beforeValue: json({ decision: null }),
        afterValue: json({ decision: decision.decision, reviewVersion: state.version + 1 }), actorId, reason: decision.reason });
    }

    const validated = revalidate(candidate, fallbackLocator);
    const nextState = { version: state.version + 1, edits, warningDecisions } satisfies ReviewState;
    const baseSummary = objectValue(run.payload.summary);
    const changed = await tx.aiIntakePayload.updateMany({
      where: { runId, scopeKey: run.scopeKey, stage: run.payload.stage, redactedAt: null },
      data: {
        candidate: json(validated),
        summary: json({ ...baseSummary, review: nextState }),
        stage: validated.blockers.length || validated.unclassified.length ? "NEEDS_INPUT" : "READY_FOR_REVIEW",
      },
    });
    if (changed.count !== 1) throw new IntakeReviewStaleError();
    if (events.length) await tx.aiReviewEvent.createMany({ data: events });
    return projectReview(validated, nextState);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
