import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod/v4";

import { prisma } from "@/lib/prisma";

const INTAKE_RUN_TYPE = "EXCEL_INTAKE";
const INTAKE_CONFIG_VERSION = "phase15-intake-v2";
const RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

type IntakeDb = PrismaClient;

const IntakeRunCommandSchema = z.object({
  sourceKind: z.enum(["TEXT", "XLSX"]),
  targetKind: z.enum(["QUOTATION", "IC", "PAIRED"]),
  text: z.string().min(1).max(4 * 1024 * 1024).optional(),
  sourceRevisionId: z.string().min(1).max(200).optional(),
  reuseRunId: z.string().min(1).max(200).optional(),
  reanalyze: z.boolean().optional(),
  rerunReason: z.string().trim().min(3).max(2_000).optional(),
}).strict().superRefine((input, context) => {
  if (input.sourceKind === "TEXT" && !input.text) {
    context.addIssue({ code: "custom", path: ["text"], message: "Text source is required." });
  }
  if (input.sourceKind === "XLSX" && !input.sourceRevisionId) {
    context.addIssue({ code: "custom", path: ["sourceRevisionId"], message: "XLSX source revision is required." });
  }
  if (input.reanalyze && !input.rerunReason) {
    context.addIssue({ code: "custom", path: ["rerunReason"], message: "A rerun reason is required." });
  }
  if (input.reanalyze && input.reuseRunId) {
    context.addIssue({ code: "custom", message: "Choose reuse or reanalysis, not both." });
  }
});

export class IntakeRunInputError extends Error {
  readonly code = "INVALID_INPUT";
}

export class IntakeRunNotFoundError extends Error {
  readonly code = "NOT_FOUND";
  constructor() { super("Not found"); }
}

const digest = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");

async function requireProjectAccess(db: IntakeDb, actorId: string, projectId: string) {
  const [actor, project] = await Promise.all([
    db.user.findFirst({ where: { id: actorId, isActive: true }, select: { id: true, role: true } }),
    db.project.findUnique({ where: { id: projectId }, select: {
      id: true,
      ownerId: true,
      members: { where: { userId: actorId }, select: { userId: true } },
    } }),
  ]);
  if (!actor || !project || (actor.role !== "ADMIN" && project.ownerId !== actorId && project.members.length === 0)) {
    throw new IntakeRunNotFoundError();
  }
  return { scopeKey: `PROJECT:${projectId}` };
}

export async function snapshotProjectFileForIntake(
  actorId: string,
  projectId: string,
  projectFileId: string,
  db: IntakeDb = prisma,
) {
  const { scopeKey } = await requireProjectAccess(db, actorId, projectId);
  const file = await db.projectFile.findFirst({ where: { id: projectFileId, projectId }, select: {
    id: true, name: true, mimeType: true, data: true, size: true, createdAt: true,
  } });
  if (!file || !file.name.toLowerCase().endsWith(".xlsx") || !file.data?.byteLength || file.data.byteLength > 4 * 1024 * 1024) {
    throw new IntakeRunNotFoundError();
  }
  const sha256 = digest(file.data);
  const originVersion = file.createdAt.toISOString();
  const existing = await db.aiSourceRevision.findUnique({ where: { originKind_originId_originVersion_sha256: {
    originKind: "PROJECT_FILE", originId: file.id, originVersion, sha256,
  } }, select: { id: true, projectId: true, scopeKey: true } });
  if (existing) {
    if (existing.projectId !== projectId || existing.scopeKey !== scopeKey) throw new IntakeRunNotFoundError();
    return existing.id;
  }
  const revision = await db.aiSourceRevision.create({ data: {
    projectId, scopeKey, originKind: "PROJECT_FILE", originId: file.id, originVersion, sha256,
    filename: file.name, mimeType: file.mimeType, byteLength: file.size,
    authorityStatus: "IMMUTABLE_SNAPSHOT", snapshotBytes: file.data, createdById: actorId,
  }, select: { id: true } });
  return revision.id;
}

function parseCommand(raw: unknown) {
  const parsed = IntakeRunCommandSchema.safeParse(raw);
  if (!parsed.success) {
    const reason = parsed.error.issues[0]?.message ?? "Invalid intake request.";
    throw new IntakeRunInputError(reason);
  }
  return parsed.data;
}

async function resolveSource(
  db: IntakeDb,
  actorId: string,
  projectId: string,
  scopeKey: string,
  command: z.infer<typeof IntakeRunCommandSchema>,
) {
  if (command.sourceKind === "TEXT") {
    const bytes = Buffer.from(command.text!, "utf8");
    if (bytes.byteLength > 4 * 1024 * 1024) throw new IntakeRunInputError("Source exceeds 4 MiB.");
    const sha256 = digest(bytes);
    const originId = `text-${sha256}`;
    const existing = await db.aiSourceRevision.findUnique({
      where: { originKind_originId_originVersion_sha256: {
        originKind: "EXCEL_INTAKE_TEXT",
        originId,
        originVersion: sha256,
        sha256,
      } },
    });
    if (existing) {
      if (existing.projectId !== projectId || existing.scopeKey !== scopeKey) throw new IntakeRunNotFoundError();
      if (!existing.snapshotBytes) {
        return db.aiSourceRevision.update({ where: { id: existing.id }, data: { snapshotBytes: bytes } });
      }
      return existing;
    }
    return db.aiSourceRevision.create({ data: {
      projectId,
      scopeKey,
      originKind: "EXCEL_INTAKE_TEXT",
      originId,
      originVersion: sha256,
      sha256,
      filename: "Dữ liệu đã dán",
      mimeType: "text/plain; charset=utf-8",
      byteLength: bytes.byteLength,
      authorityStatus: "IMMUTABLE_SNAPSHOT",
      snapshotBytes: bytes,
      createdById: actorId,
    } });
  }

  const source = await db.aiSourceRevision.findFirst({ where: {
    id: command.sourceRevisionId,
    projectId,
    scopeKey,
    originKind: { in: ["PROJECT_FILE", "EXCEL_INTAKE_SOURCE"] },
    authorityStatus: { not: "REVOKED" },
  } });
  if (!source) throw new IntakeRunNotFoundError();
  return source;
}

export async function createIntakeRun(
  actorId: string,
  projectId: string,
  rawCommand: unknown,
  db: IntakeDb = prisma,
) {
  const command = parseCommand(rawCommand);
  const { scopeKey } = await requireProjectAccess(db, actorId, projectId);
  const source = await resolveSource(db, actorId, projectId, scopeKey, command);
  const existing = await db.aiRun.findFirst({ where: {
    projectId,
    scopeKey,
    runType: INTAKE_RUN_TYPE,
    sourceBundleHash: source.sha256,
    configVersion: INTAKE_CONFIG_VERSION,
    intakePayload: { targetKind: command.targetKind },
    status: { not: "FAILED" },
  }, orderBy: { createdAt: "desc" }, select: { id: true, status: true } });

  if (existing && command.reuseRunId) {
    if (command.reuseRunId !== existing.id) throw new IntakeRunNotFoundError();
    return { disposition: "REUSED" as const, runId: existing.id, status: existing.status };
  }
  if (existing && !command.reanalyze) {
    return { disposition: "REUSE_AVAILABLE" as const, runId: existing.id, status: existing.status };
  }

  const now = new Date();
  const scopeHash = digest(JSON.stringify({ actorId, projectId, scopeKey, targetKind: command.targetKind, sourceHash: source.sha256 }));
  return db.$transaction(async (tx) => {
    const run = await tx.aiRun.create({ data: {
      projectId,
      actorId,
      scopeKey,
      runType: INTAKE_RUN_TYPE,
      status: "READY",
      sourceBundleHash: source.sha256,
      parserVersion: INTAKE_CONFIG_VERSION,
      pipelineVersion: INTAKE_CONFIG_VERSION,
      promptVersion: INTAKE_CONFIG_VERSION,
      configVersion: INTAKE_CONFIG_VERSION,
      provider: "provider-neutral",
      model: "configured-at-worker",
      scopeVersion: "1",
      scopeHash,
      idempotencyKey: digest(`${scopeHash}:${randomUUID()}`),
      predecessorRunId: command.reanalyze ? existing?.id : null,
      predecessorScopeKey: command.reanalyze ? scopeKey : null,
      rerunReason: command.reanalyze ? command.rerunReason : null,
      sources: { create: {
        sourceRevision: { connect: { id_scopeKey: { id: source.id, scopeKey } } },
        role: "PRIMARY",
      } },
      intakePayload: { create: {
        sourceKind: command.sourceKind,
        targetKind: command.targetKind,
        stage: "READING_SOURCE",
        progressCompleted: 0,
        progressTotal: 3,
        expiresAt: new Date(now.getTime() + RETENTION_MS),
      } },
    }, select: { id: true, status: true } });
    if (command.reanalyze && existing) {
      await tx.aiReviewEvent.create({ data: {
        runId: run.id,
        scopeKey,
        targetKind: "AI_INTAKE_RUN",
        targetId: run.id,
        action: "REANALYZE",
        actorId,
        reason: command.rerunReason!,
        afterValue: { predecessorRunId: existing.id },
      } });
    }
    return { disposition: "CREATED" as const, runId: run.id, status: run.status };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function readIntakeRun(
  actorId: string,
  projectId: string,
  runId: string,
  db: IntakeDb = prisma,
) {
  const { scopeKey } = await requireProjectAccess(db, actorId, projectId);
  const run = await db.aiRun.findFirst({ where: { id: runId, projectId, scopeKey, runType: INTAKE_RUN_TYPE }, select: {
    id: true,
    status: true,
    predecessorRunId: true,
    rerunReason: true,
    createdAt: true,
    intakePayload: { select: {
      sourceKind: true,
      targetKind: true,
      stage: true,
      progressCompleted: true,
      progressTotal: true,
      summary: true,
      redactedAt: true,
      lastErrorCode: true,
    } },
  } });
  if (!run?.intakePayload) throw new IntakeRunNotFoundError();
  const stage = run.intakePayload.stage;
  return {
    id: run.id,
    status: run.status,
    stage,
    sourceKind: run.intakePayload.sourceKind,
    targetKind: run.intakePayload.targetKind,
    progress: { completed: run.intakePayload.progressCompleted, total: run.intakePayload.progressTotal },
    summary: run.intakePayload.summary,
    predecessorRunId: run.predecessorRunId,
    rerunReason: run.rerunReason,
    redactedAt: run.intakePayload.redactedAt,
    errorCode: run.intakePayload.lastErrorCode,
    canCancel: !["APPLIED", "CANCELLED", "FAILED"].includes(stage),
    canReview: ["READY_FOR_REVIEW", "NEEDS_INPUT"].includes(stage),
    canApply: stage === "READY_FOR_REVIEW",
    createdAt: run.createdAt,
  };
}

export async function listIntakeRuns(actorId: string, projectId: string, db: IntakeDb = prisma) {
  const { scopeKey } = await requireProjectAccess(db, actorId, projectId);
  const ids = await db.aiRun.findMany({ where: { projectId, scopeKey, runType: INTAKE_RUN_TYPE }, orderBy: { createdAt: "desc" }, take: 30, select: { id: true } });
  return Promise.all(ids.map(({ id }) => readIntakeRun(actorId, projectId, id, db)));
}

export async function cancelIntakeRun(actorId: string, projectId: string, runId: string, db: IntakeDb = prisma) {
  const { scopeKey } = await requireProjectAccess(db, actorId, projectId);
  return db.$transaction(async (tx) => {
    const changed = await tx.aiIntakePayload.updateMany({ where: {
      runId,
      scopeKey,
      stage: { notIn: ["APPLIED", "CANCELLED", "FAILED"] },
      run: { projectId, runType: INTAKE_RUN_TYPE },
    }, data: { stage: "CANCELLED", leaseOwner: null, leaseExpiresAt: null, lastErrorCode: "CANCELLED" } });
    if (changed.count !== 1) throw new IntakeRunNotFoundError();
    const now = new Date();
    await tx.aiRun.update({ where: { id: runId }, data: { status: "CANCELLED", cancelledAt: now, completedAt: now, failureCode: "CANCELLED" } });
    await tx.aiReviewEvent.create({ data: {
      runId,
      scopeKey,
      targetKind: "AI_INTAKE_RUN",
      targetId: runId,
      action: "CANCEL",
      actorId,
      reason: "User explicitly cancelled the intake run.",
    } });
    return { id: runId, stage: "CANCELLED" as const };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function publishIntakeResult(
  runId: string,
  scopeKey: string,
  leaseOwner: string,
  result: { stage: "STRUCTURING_DATA" | "VALIDATING" | "READY_FOR_REVIEW" | "NEEDS_INPUT" | "FAILED"; snapshot?: unknown; candidate?: unknown; unclassified?: unknown; summary?: unknown; errorCode?: string },
  db: IntakeDb = prisma,
) {
  const changed = await db.aiIntakePayload.updateMany({ where: {
    runId,
    scopeKey,
    leaseOwner,
    stage: { notIn: ["APPLIED", "CANCELLED", "FAILED"] },
  }, data: {
    stage: result.stage,
    snapshot: result.snapshot === undefined ? undefined : result.snapshot as Prisma.InputJsonValue,
    candidate: result.candidate === undefined ? undefined : result.candidate as Prisma.InputJsonValue,
    unclassified: result.unclassified === undefined ? undefined : result.unclassified as Prisma.InputJsonValue,
    summary: result.summary === undefined ? undefined : result.summary as Prisma.InputJsonValue,
    lastErrorCode: result.errorCode ?? null,
    progressCompleted: result.stage === "READY_FOR_REVIEW" ? 3 : result.stage === "VALIDATING" ? 2 : 1,
    leaseOwner: null,
    leaseExpiresAt: null,
  } });
  if (changed.count !== 1) return false;
  if (["READY_FOR_REVIEW", "NEEDS_INPUT", "FAILED"].includes(result.stage)) {
    await db.aiRun.updateMany({ where: { id: runId, scopeKey, status: { not: "CANCELLED" } }, data: {
      status: result.stage === "FAILED" ? "FAILED" : result.stage,
      completedAt: result.stage === "READY_FOR_REVIEW" ? new Date() : undefined,
      failureCode: result.errorCode ?? null,
    } });
  }
  return true;
}
