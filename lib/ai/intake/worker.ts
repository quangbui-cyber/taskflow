import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";

import { extractIntakeSource } from "./extractorClient";
import {
  runIntakeCandidatePipeline,
  type IntakeCandidatePipelineOptions,
  type IntakeCandidateProvider,
} from "./candidatePipeline";
import { IntakeSourceSnapshotSchema, type IntakeSourceSnapshot } from "./contracts";
import { publishIntakeResult } from "./runService";
import { prisma } from "@/lib/prisma";

type IntakeDb = PrismaClient;
const ACTIVE_STAGES = ["READING_SOURCE", "STRUCTURING_DATA", "VALIDATING"] as const;

export async function claimIntakeJobs(
  db: IntakeDb = prisma,
  options: { owner?: string; now?: Date; batchSize?: number } = {},
) {
  const owner = options.owner ?? randomUUID();
  const now = options.now ?? new Date();
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 5, 5));
  const leaseExpiresAt = new Date(now.getTime() + 120_000);
  return db.$transaction(async (tx) => {
    const candidates = await tx.aiIntakePayload.findMany({ where: {
      stage: { in: [...ACTIVE_STAGES] },
      AND: [
        { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
      ],
    }, orderBy: { createdAt: "asc" }, take: batchSize, select: { runId: true, scopeKey: true } });
    const claimed: Array<{ runId: string; scopeKey: string; owner: string }> = [];
    for (const candidate of candidates) {
      const changed = await tx.aiIntakePayload.updateMany({ where: {
        runId: candidate.runId,
        scopeKey: candidate.scopeKey,
        stage: { in: [...ACTIVE_STAGES] },
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
      }, data: { leaseOwner: owner, leaseExpiresAt, attemptCount: { increment: 1 } } });
      if (changed.count === 1) claimed.push({ ...candidate, owner });
    }
    return claimed;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function redactExpiredIntakePayloads(db: IntakeDb = prisma, now = new Date()) {
  const expired = await db.aiIntakePayload.findMany({ where: {
    expiresAt: { lte: now },
    redactedAt: null,
  }, select: { runId: true, scopeKey: true } });
  if (expired.length === 0) return 0;
  await db.$transaction(async (tx) => {
    for (const item of expired) {
      await tx.aiIntakePayload.updateMany({ where: { ...item, redactedAt: null, expiresAt: { lte: now } }, data: {
        snapshot: Prisma.DbNull,
        candidate: Prisma.DbNull,
        unclassified: Prisma.DbNull,
        redactedAt: now,
      } });
    }
    const textSources = await tx.aiSourceRevision.findMany({ where: {
      originKind: "EXCEL_INTAKE_TEXT",
      runSources: { some: { runId: { in: expired.map((item) => item.runId) } } },
    }, select: {
      id: true,
      runSources: { select: { run: { select: { intakePayload: { select: { redactedAt: true } } } } } },
    } });
    for (const source of textSources) {
      if (source.runSources.every(({ run }) => run.intakePayload?.redactedAt !== null)) {
        await tx.aiSourceRevision.update({ where: { id: source.id }, data: { snapshotBytes: null } });
      }
    }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return expired.length;
}

export async function processIntakeJobs(options: {
  db?: IntakeDb;
  owner?: string;
  now?: Date;
  processor?: (job: { runId: string; scopeKey: string; owner: string }, db: IntakeDb) => Promise<void>;
  candidateProcessor?: (
    snapshot: IntakeSourceSnapshot,
    options: Pick<IntakeCandidatePipelineOptions, "targetKind">,
  ) => ReturnType<typeof runIntakeCandidatePipeline>;
  provider?: IntakeCandidateProvider;
} = {}) {
  const db = options.db ?? prisma;
  const jobs = await claimIntakeJobs(db, { owner: options.owner, now: options.now, batchSize: 5 });
  for (const job of jobs) {
    try {
      if (options.processor) {
        await options.processor(job, db);
        continue;
      }
      const payload = await db.aiIntakePayload.findUniqueOrThrow({
        where: { runId_scopeKey: { runId: job.runId, scopeKey: job.scopeKey } },
        select: { stage: true, snapshot: true, targetKind: true },
      });
      if (payload.stage === "READING_SOURCE") {
        const source = await db.aiRunSource.findFirstOrThrow({ where: { runId: job.runId, scopeKey: job.scopeKey }, select: {
          sourceRevision: { select: { originKind: true, filename: true, snapshotBytes: true } },
        } });
        if (!source.sourceRevision.snapshotBytes) throw new Error("EXTRACTOR_UNAVAILABLE");
        const input = source.sourceRevision.originKind === "EXCEL_INTAKE_TEXT"
          ? { sourceKind: "TEXT" as const, text: Buffer.from(source.sourceRevision.snapshotBytes).toString("utf8") }
          : { sourceKind: "XLSX" as const, source: new Uint8Array(source.sourceRevision.snapshotBytes), filename: source.sourceRevision.filename };
        const snapshot = await extractIntakeSource(input);
        await publishIntakeResult(job.runId, job.scopeKey, job.owner, { stage: "STRUCTURING_DATA", snapshot }, db);
        continue;
      }
      const snapshot = IntakeSourceSnapshotSchema.parse(payload.snapshot);
      await db.aiIntakePayload.updateMany({
        where: { runId: job.runId, scopeKey: job.scopeKey, leaseOwner: job.owner },
        data: { stage: "VALIDATING", progressCompleted: 2 },
      });
      const targetKind = payload.targetKind as IntakeCandidatePipelineOptions["targetKind"];
      const processCandidate = options.candidateProcessor ?? runIntakeCandidatePipeline;
      const result = await processCandidate(snapshot, {
        targetKind,
        ...(options.provider ? { provider: options.provider } : {}),
      });
      await publishIntakeResult(job.runId, job.scopeKey, job.owner, {
        stage: result.stage,
        snapshot,
        candidate: result.candidate,
        unclassified: result.candidate.unclassified,
        summary: {
          rows: result.candidate.rows.length,
          blockers: result.candidate.blockers.length,
          warnings: result.candidate.warnings.length,
          unclassified: result.candidate.unclassified.length,
        },
        ...(result.stage === "NEEDS_INPUT" ? { errorCode: "VALIDATION_BLOCKED" } : {}),
      }, db);
    } catch (error) {
      const code = error instanceof Error ? error.message : "EXTRACTOR_UNAVAILABLE";
      const payload = await db.aiIntakePayload.findUnique({ where: { runId_scopeKey: { runId: job.runId, scopeKey: job.scopeKey } }, select: { attemptCount: true } });
      const retry = code === "PROVIDER_SCHEMA" && (payload?.attemptCount ?? 0) <= 1;
      if (retry) {
        await db.aiIntakePayload.updateMany({ where: { runId: job.runId, scopeKey: job.scopeKey, leaseOwner: job.owner }, data: {
          leaseOwner: null,
          leaseExpiresAt: null,
          nextAttemptAt: new Date((options.now ?? new Date()).getTime() + 30_000),
          lastErrorCode: code,
        } });
      } else {
        await publishIntakeResult(job.runId, job.scopeKey, job.owner, { stage: "FAILED", errorCode: code }, db);
      }
    }
  }
  const redacted = await redactExpiredIntakePayloads(db, options.now ?? new Date());
  return { processed: jobs.length, redacted };
}
