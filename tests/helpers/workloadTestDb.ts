import { createHash, randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";

export const WORKLOAD_TEST_DATABASE = "taskflow_crm_test_workload_isolated";
const databaseTargetError = "Workload tests require a loopback PostgreSQL URL for " + WORKLOAD_TEST_DATABASE;
const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function assertWorkloadTestDatabaseUrl(value: string | undefined): string {
  if (!value?.trim()) throw new Error("WORKLOAD_TEST_DATABASE_URL is required");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(databaseTargetError);
  }
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !localHosts.has(url.hostname) ||
    url.pathname !== `/${WORKLOAD_TEST_DATABASE}` ||
    (url.search !== "" && url.search !== "?schema=public") ||
    value.includes("#")
  ) {
    throw new Error(databaseTargetError);
  }
  return url.toString();
}

type DatabaseIdentityReader = Pick<Prisma.TransactionClient, "$queryRaw">;

export async function assertWorkloadDatabaseIdentity(db: DatabaseIdentityReader): Promise<void> {
  const rows = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (rows.length !== 1 || rows[0].name !== WORKLOAD_TEST_DATABASE) {
    throw new Error("Connected database is not the isolated Workload test database");
  }
}

export async function createWorkloadTestDb(value = process.env.WORKLOAD_TEST_DATABASE_URL): Promise<PrismaClient> {
  const url = assertWorkloadTestDatabaseUrl(value);
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    await assertWorkloadDatabaseIdentity(db);
    return db;
  } catch {
    await db.$disconnect();
    throw new Error("Could not verify the isolated Workload database connection");
  }
}

const inheritedSystemKeys = new Set([
  "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TMP", "TEMP", "TMPDIR",
  "COMSPEC", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "HOME",
]);

export function workloadTestEnvironment(parent: NodeJS.ProcessEnv, databaseUrl?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", TZ: "Asia/Ho_Chi_Minh" };
  for (const [key, value] of Object.entries(parent)) {
    if (value !== undefined && inheritedSystemKeys.has(key.toUpperCase())) env[key] = value;
  }
  if (databaseUrl !== undefined) {
    const url = assertWorkloadTestDatabaseUrl(databaseUrl);
    env.WORKLOAD_TEST_DATABASE_URL = url;
    env.DATABASE_URL = url;
  }
  return env;
}

export function redactWorkloadDatabaseCredentials(output: string, databaseUrl?: string): string {
  let safe = output.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[database URL redacted]");
  if (!databaseUrl) return safe;

  const { password } = new URL(databaseUrl);
  let decoded = password;
  try {
    decoded = decodeURIComponent(password);
  } catch {
    // Invalid percent escapes can be emitted as supplied by the driver.
  }
  for (const value of new Set([password, decoded])) {
    if (value) safe = safe.split(value).join("[database password redacted]");
  }
  return safe;
}

type FixtureDb = Pick<PrismaClient, "$transaction">;
type WorkloadUserFixture = { id: string; email: string };

export async function withWorkloadUserFixture<T>(
  db: FixtureDb,
  run: (user: WorkloadUserFixture) => Promise<T>,
): Promise<T> {
  const id = randomUUID();
  const email = `workload-${id}@test.invalid`;
  const user = await db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    return tx.user.create({
      data: { id, email, name: "Workload fixture", passwordHash: "unused" },
      select: { id: true, email: true },
    });
  });

  try {
    return await run(user);
  } finally {
    await db.$transaction(async (tx) => {
      await assertWorkloadDatabaseIdentity(tx);
      await tx.user.deleteMany({ where: { id, email } });
    });
  }
}

export function workloadFixtureFingerprint(rows: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
