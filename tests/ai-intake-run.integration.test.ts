import assert from "node:assert/strict";
import test from "node:test";

import { Prisma } from "@prisma/client";

import {
  PHASE15_TEST_DATABASE_URL,
  assertPhase15SchemaDatabaseUrl,
  inspectPhase15Schema,
  withPhase15TestSchema,
} from "./phase15/fixture";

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
