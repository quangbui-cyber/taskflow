import assert from "node:assert/strict";
import test from "node:test";

import { Prisma } from "@prisma/client";

import {
  PHASE15_TEST_DATABASE_URL,
  assertPhase15SchemaDatabaseUrl,
  inspectPhase15Schema,
  withPhase15TestSchema,
} from "./phase15/fixture";
import {
  cancelIntakeRun,
  createIntakeRun,
  publishIntakeResult,
  readIntakeRun,
} from "../lib/ai/intake/runService";
import {
  claimIntakeJobs,
  redactExpiredIntakePayloads,
} from "../lib/ai/intake/worker";
import { GET as runIntakeCron } from "../app/api/cron/ai-intake/route";

test("intake persistence is additive, scope-bound and redacts content without deleting lineage", async () => {
  assert.throws(
    () => assertPhase15SchemaDatabaseUrl(PHASE15_TEST_DATABASE_URL),
    /phase15_\*/,
  );
  assert.throws(
    () => assertPhase15SchemaDatabaseUrl(`${PHASE15_TEST_DATABASE_URL}?schema=public`),
    /phase15_\*/,
  );

  await withPhase15TestSchema("migrate", async ({ client, schemaName, commandLog }) => {
    const schema = await inspectPhase15Schema(client);
    assert.deepEqual(schema.missingTables, []);
    assert.deepEqual(schema.missingUniqueIndexes, []);
    assert.deepEqual(schema.missingForeignKeys, []);
    assert.match(commandLog, new RegExp(`SCHEMA=${schemaName}`));
    const exactConstraints = await client.$queryRaw<Array<{ constraint_name: string }>>`
      SELECT constraint_name::text AS constraint_name
      FROM information_schema.table_constraints
      WHERE table_schema = current_schema()
        AND constraint_name IN (
          'AiIntakePayload_runId_scopeKey_fkey',
          'AiRun_predecessorRunId_predecessorScopeKey_fkey'
        )
      ORDER BY constraint_name
    `;
    assert.deepEqual(exactConstraints.map((row) => row.constraint_name), [
      "AiIntakePayload_runId_scopeKey_fkey",
      "AiRun_predecessorRunId_predecessorScopeKey_fkey",
    ]);
    const predecessorIndexes = await client.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname::text AS indexname
      FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname = 'AiRun_predecessorRunId_predecessorScopeKey_idx'
    `;
    assert.equal(predecessorIndexes.length, 1);

    const db = client as typeof client & {
      aiIntakePayload: {
        create(args: unknown): Promise<{ runId: string }>;
        update(args: unknown): Promise<unknown>;
        findUniqueOrThrow(args: unknown): Promise<Record<string, unknown>>;
      };
    };
    const actorId = `actor-${schemaName}`;
    const projectId = `project-${schemaName}`;
    const scopeKey = `PROJECT:${projectId}`;
    await client.user.create({ data: {
      id: actorId,
      email: `${schemaName}@example.invalid`,
      name: "Intake actor",
      passwordHash: "unused",
      role: "ACCOUNT",
    } });
    await client.project.create({ data: { id: projectId, name: "Intake project", ownerId: actorId } });

    const runBase = {
      projectId,
      actorId,
      scopeKey,
      runType: "EXCEL_INTAKE",
      status: "READY",
      sourceBundleHash: "a".repeat(64),
      parserVersion: "phase15-intake-v2",
      pipelineVersion: "phase15-intake-v2",
      promptVersion: "phase15-intake-v2",
      configVersion: "phase15-intake-v2",
      provider: "offline",
      model: "offline",
      scopeVersion: "1",
      scopeHash: "b".repeat(64),
    };
    const predecessor = await client.aiRun.create({ data: {
      ...runBase,
      idempotencyKey: `predecessor-${schemaName}`,
    } });
    const successorA = await client.aiRun.create({ data: {
      ...runBase,
      idempotencyKey: `successor-a-${schemaName}`,
      predecessorRunId: predecessor.id,
      predecessorScopeKey: scopeKey,
      rerunReason: "Updated workbook",
    } as never });
    const successorB = await client.aiRun.create({ data: {
      ...runBase,
      idempotencyKey: `successor-b-${schemaName}`,
      predecessorRunId: predecessor.id,
      predecessorScopeKey: scopeKey,
      rerunReason: "Different target",
    } as never });
    assert.notEqual(successorA.id, successorB.id);

    await db.aiIntakePayload.create({ data: {
      runId: successorA.id,
      scopeKey,
      sourceKind: "XLSX",
      targetKind: "PAIRED",
      stage: "READING_SOURCE",
      snapshot: { sourceHash: "c".repeat(64) },
      candidate: { rows: [] },
      unclassified: [{ locator: "Sheet1!A1" }],
      summary: { warnings: 1 },
      expiresAt: new Date(Date.now() - 1_000),
    } });
    await assert.rejects(
      () => db.aiIntakePayload.create({ data: {
        runId: successorA.id,
        scopeKey,
        sourceKind: "XLSX",
        targetKind: "PAIRED",
        stage: "READING_SOURCE",
        expiresAt: new Date(),
      } }),
      (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002",
    );
    await assert.rejects(
      () => client.aiRun.create({ data: {
        ...runBase,
        idempotencyKey: `cross-scope-${schemaName}`,
        predecessorRunId: predecessor.id,
        predecessorScopeKey: "PROJECT:foreign",
        rerunReason: "invalid",
      } as never }),
      (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003",
    );

    await db.aiIntakePayload.update({
      where: { runId_scopeKey: { runId: successorA.id, scopeKey } },
      data: { snapshot: Prisma.DbNull, candidate: Prisma.DbNull, unclassified: Prisma.DbNull, redactedAt: new Date() },
    });
    const redacted = await db.aiIntakePayload.findUniqueOrThrow({
      where: { runId_scopeKey: { runId: successorA.id, scopeKey } },
    });
    assert.equal(redacted.snapshot, null);
    assert.equal(redacted.candidate, null);
    assert.equal(redacted.unclassified, null);
    assert.deepEqual(redacted.summary, { warnings: 1 });
    assert.equal(redacted.runId, successorA.id);
  });
});

test("server-owned intake jobs require explicit reuse, lease once and reject late cancellation results", async () => {
  await withPhase15TestSchema("migrate", async ({ client, schemaName, databaseUrl }) => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    try {
      const actorId = `lifecycle-actor-${schemaName}`;
      const projectId = `lifecycle-project-${schemaName}`;
      await client.user.create({ data: {
        id: actorId,
        email: `${schemaName}-lifecycle@example.invalid`,
        name: "Lifecycle actor",
        passwordHash: "unused",
        role: "ACCOUNT",
      } });
      await client.project.create({ data: { id: projectId, name: "Lifecycle project", ownerId: actorId } });

      const command = { sourceKind: "TEXT", targetKind: "PAIRED", text: "Hạng mục\tSL\tĐơn giá\nÂm thanh\t1\t1000000" };
      const first = await createIntakeRun(actorId, projectId, command, client);
      assert.equal(first.disposition, "CREATED");
      const duplicate = await createIntakeRun(actorId, projectId, command, client);
      assert.equal(duplicate.disposition, "REUSE_AVAILABLE");
      assert.equal(duplicate.runId, first.runId);
      const reused = await createIntakeRun(actorId, projectId, { ...command, reuseRunId: first.runId }, client);
      assert.equal(reused.disposition, "REUSED");
      await assert.rejects(
        () => createIntakeRun(actorId, projectId, { ...command, reanalyze: true }, client),
        /reason/i,
      );
      const successor = await createIntakeRun(actorId, projectId, {
        ...command,
        reanalyze: true,
        rerunReason: "Source interpretation changed",
      }, client);
      assert.equal(successor.disposition, "CREATED");
      const successorRow = await client.aiRun.findUniqueOrThrow({ where: { id: successor.runId } });
      assert.equal(successorRow.predecessorRunId, first.runId);
      assert.equal(successorRow.rerunReason, "Source interpretation changed");

      const now = new Date();
      const firstClaim = await claimIntakeJobs(client, { owner: "worker-a", now, batchSize: 5 });
      const secondClaim = await claimIntakeJobs(client, { owner: "worker-b", now, batchSize: 5 });
      assert.equal(firstClaim.length, 2);
      assert.equal(secondClaim.length, 0);

      const cancelled = await cancelIntakeRun(actorId, projectId, first.runId, client);
      assert.equal(cancelled.stage, "CANCELLED");
      assert.equal(await publishIntakeResult(first.runId, `PROJECT:${projectId}`, "worker-a", {
        stage: "READY_FOR_REVIEW",
        snapshot: { shouldNotPublish: true },
      }, client), false);
      const display = await readIntakeRun(actorId, projectId, first.runId, client);
      assert.equal(display.stage, "CANCELLED");
      assert.equal(display.canReview, false);
      assert.equal(display.canApply, false);

      await client.aiIntakePayload.update({
        where: { runId_scopeKey: { runId: first.runId, scopeKey: `PROJECT:${projectId}` } },
        data: { expiresAt: new Date(now.getTime() - 1_000) },
      });
      await client.aiIntakePayload.update({
        where: { runId_scopeKey: { runId: successor.runId, scopeKey: `PROJECT:${projectId}` } },
        data: {
          snapshot: { secret: "temporary" },
          candidate: { rows: [] },
          unclassified: [{ value: "temporary" }],
          summary: { retained: true },
          expiresAt: new Date(now.getTime() - 1_000),
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      });
      assert.equal(await redactExpiredIntakePayloads(client, now), 2);
      const redacted = await client.aiIntakePayload.findUniqueOrThrow({
        where: { runId_scopeKey: { runId: successor.runId, scopeKey: `PROJECT:${projectId}` } },
      });
      assert.equal(redacted.snapshot, null);
      assert.equal(redacted.candidate, null);
      assert.equal(redacted.unclassified, null);
      assert.deepEqual(redacted.summary, { retained: true });
      const source = await client.aiRunSource.findFirstOrThrow({
        where: { runId: successor.runId },
        select: { sourceRevision: { select: { snapshotBytes: true, sha256: true } } },
      });
      assert.equal(source.sourceRevision.snapshotBytes, null);
      assert.match(source.sourceRevision.sha256, /^[a-f0-9]{64}$/);

      process.env.CRON_SECRET = "phase15-cron-secret";
      const unauthorized = await runIntakeCron(new Request("http://localhost/api/cron/ai-intake"));
      assert.equal(unauthorized.status, 401);
      const authorized = await runIntakeCron(new Request("http://localhost/api/cron/ai-intake", {
        headers: { authorization: "Bearer phase15-cron-secret" },
      }));
      assert.equal(authorized.status, 200);
      const cronResult = await authorized.json() as { processed: number; redacted: number };
      assert.ok(cronResult.processed <= 5);
    } finally {
      delete process.env.CRON_SECRET;
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
    }
  });
});
