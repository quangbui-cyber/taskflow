import { Prisma, type PrismaClient } from "@prisma/client";
import { assertWorkloadDatabaseIdentity } from "../../tests/helpers/workloadTestDb";

export function fingerprintWorkloadDatabase(db: PrismaClient) {
  return db.$transaction(async (tx) => {
    await assertWorkloadDatabaseIdentity(tx);
    const names = await tx.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
    `;
    const entries = [];
    for (const { tablename } of names) {
      const identifier = Prisma.raw('"' + tablename.replaceAll('"', '""') + '"');
      const [stats] = await tx.$queryRaw<{ rows: string; digest: string }[]>`
        SELECT count(*)::text AS rows, md5(coalesce(string_agg(js, '' ORDER BY js), '')) AS digest
        FROM (SELECT to_jsonb(t)::text AS js FROM public.${identifier} AS t) AS contents
      `;
      entries.push([tablename, stats]);
    }
    return Object.fromEntries(entries);
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}
