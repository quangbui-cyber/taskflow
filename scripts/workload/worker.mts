import { setTimeout as delay } from "node:timers/promises";
import { runWorkloadWorker } from "../../lib/workload/revisionWorker";
import { isISODate } from "../../lib/workload/timelineDates";
import { workloadWorkerInput } from "../../lib/workload/handoverWorker";
import { createWorkloadTestDb, redactWorkloadDatabaseCredentials } from "../../tests/helpers/workloadTestDb";

const usage = "Usage: node --import tsx scripts/workload/worker.mts [--batch-size 1..100] [--poll-ms 1000..60000] [--test-clock <ISO timestamp with offset>]";

function parse(args: string[]) {
  const allowed = new Set(["--batch-size", "--poll-ms", "--test-clock"]);
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    const value = args[i + 1];
    if (!allowed.has(name) || values.has(name) || !value) throw new Error(usage);
    values.set(name, value);
  }

  const stamp = values.get("--test-clock");
  if (stamp && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(stamp) ||
    !isISODate(stamp.slice(0, 10)))) throw new Error(usage);
  const now = stamp ? new Date(stamp) : undefined;
  const batchSize = values.has("--batch-size") ? Number(values.get("--batch-size")) : undefined;
  const pollMs = values.has("--poll-ms") ? Number(values.get("--poll-ms")) : undefined;
  if (pollMs !== undefined && (!Number.isInteger(pollMs) || pollMs < 1_000 || pollMs > 60_000)) throw new Error(usage);
  workloadWorkerInput({ now, batchSize });
  return { now, batchSize, pollMs };
}

try {
  const options = parse(process.argv.slice(2));
  const db = await createWorkloadTestDb();
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    while (!controller.signal.aborted) {
      const result = await runWorkloadWorker(db, options);
      console.log(JSON.stringify(result));
      if (!options.pollMs || controller.signal.aborted) break;
      await delay(options.pollMs, undefined, { signal: controller.signal }).catch((error: unknown) => {
        if (!controller.signal.aborted) throw error;
      });
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await db.$disconnect();
  }
} catch (error) {
  console.error(redactWorkloadDatabaseCredentials(error instanceof Error ? error.message : "Workload worker failed"));
  process.exitCode = 1;
}
