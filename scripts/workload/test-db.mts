import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  assertWorkloadTestDatabaseUrl,
  createWorkloadTestDb,
  redactWorkloadDatabaseCredentials,
  workloadTestEnvironment,
  WORKLOAD_TEST_DATABASE,
} from "../../tests/helpers/workloadTestDb";

const usage = "Usage: node --import tsx scripts/workload/test-db.mts [verify|validate|migrate|status]";

function runCommand(args: string[], url: string) {
  const child = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: workloadTestEnvironment(process.env, url),
    timeout: 180_000,
    windowsHide: true,
  });
  for (const output of [child.stdout, child.stderr]) {
    if (output?.trim()) console.log(redactWorkloadDatabaseCredentials(output.trimEnd(), url));
  }
  if (child.error || child.status !== 0) throw new Error("Workload database command failed");
}

try {
  const command = process.argv[2] ?? "verify";
  if (process.argv.length > 3 || !["verify", "validate", "migrate", "status"].includes(command)) throw new Error(usage);
  const url = assertWorkloadTestDatabaseUrl(process.env.WORKLOAD_TEST_DATABASE_URL);
  if (command === "verify") {
    const db = await createWorkloadTestDb(url);
    try {
      console.log(`Connected to verified Workload test database: ${WORKLOAD_TEST_DATABASE}`);
    } finally {
      await db.$disconnect();
    }
  } else {
    // Keep the Prisma engine in a separate process so generate can replace its DLL on Windows.
    runCommand(["--import", "tsx", fileURLToPath(import.meta.url), "verify"], url);
    const prisma = fileURLToPath(new URL("../../node_modules/prisma/build/index.js", import.meta.url));
    if (command === "validate") {
      runCommand([prisma, "validate"], url);
    } else {
      if (command === "migrate") runCommand([prisma, "migrate", "deploy"], url);
      runCommand([prisma, "migrate", "status"], url);
      if (command === "migrate") runCommand([prisma, "generate"], url);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Workload database verification failed");
  process.exitCode = 1;
}
