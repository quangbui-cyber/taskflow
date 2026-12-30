import { parseArgs } from "node:util";
import type { RevisionBootstrapRun } from "@prisma/client";
import { bootstrapTaskPlanRevisionsTx } from "../../lib/workload/revisionBootstrap";
import {
  assertWorkloadDatabaseIdentity, createWorkloadTestDb, redactWorkloadDatabaseCredentials,
  WORKLOAD_TEST_DATABASE,
} from "../../tests/helpers/workloadTestDb";

try {
  const { values } = parseArgs({ options: {
    cutover: { type: "string" }, "source-commit": { type: "string" },
    "audit-cursor": { type: "string" }, "dry-run": { type: "boolean" },
  } });
  const cutoverAt = new Date(values.cutover ?? "");
  const sourceCommit = values["source-commit"];
  if (!sourceCommit?.trim() || !Number.isFinite(cutoverAt.getTime()) || values.cutover !== cutoverAt.toISOString()) {
    throw new Error("Supply --cutover as an ISO UTC timestamp and --source-commit");
  }

  const db = await createWorkloadTestDb();
  try {
    const rollBackDryRun = new Error("Rollback requested");
    let report: RevisionBootstrapRun | undefined;
    try {
      await db.$transaction(async (tx) => {
        await assertWorkloadDatabaseIdentity(tx);
        report = await bootstrapTaskPlanRevisionsTx(tx, { cutoverAt, sourceCommit, auditCursor: values["audit-cursor"] });
        if (values["dry-run"]) throw rollBackDryRun;
      }, { timeout: 180_000 });
    } catch (error) {
      if (error !== rollBackDryRun) throw error;
    }
    if (!report) throw new Error("Workload bootstrap did not produce a report");
    const { id, status, counts, checksum, auditCursor } = report;
    console.log(JSON.stringify({
      database: WORKLOAD_TEST_DATABASE, cutoverAt, sourceCommit, auditCursor,
      dryRun: !!values["dry-run"], id, status, counts, checksum,
    }));
  } finally {
    await db.$disconnect();
  }
} catch (error) {
  const message = error instanceof Error ? error.message : "Workload bootstrap failed";
  // createWorkloadTestDb avoids echoing connection strings, and the report contains only bootstrap metadata.
  console.error(redactWorkloadDatabaseCredentials(message));
  process.exitCode = 1;
}
