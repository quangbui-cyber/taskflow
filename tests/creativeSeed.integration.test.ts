import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { creativeArchiveRows } from "../lib/creativeArchiveData";
import { ensureInitialCreativeArticles } from "../lib/creativeSeed";
import seed from "../lib/creativeSeedData.json";

const url = process.env.TASKFLOW_TEST_DATABASE_URL;
test("repeated creative imports preserve unpublished articles, dates, tags and translations", { skip: !url }, async () => {
  assert.equal(new URL(url!).hostname, "127.0.0.1");
  assert.match(new URL(url!).pathname, /^\/taskflow_recap_test(?:_|$)/);
  const db = new PrismaClient({ datasourceUrl: url });
  const rollback = new Error("rollback test fixtures");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await ensureInitialCreativeArticles(tx);
      for (const [i, status] of ["HIDDEN", "SCHEDULED", "PUBLISHED"].entries()) {
        const where = { slug: seed[i].slug };
        const before = await tx.creativeArticle.update({
          where, data: { status, titleVi: "Biên tập", tags: ["edited"], linesVi: [{ t: "Giữ lại" }], publishedDate: new Date("2030-01-01") },
        });
        assert.equal((await ensureInitialCreativeArticles(tx)).count, 0);
        assert.deepEqual(await tx.creativeArticle.findUniqueOrThrow({ where }), before);
      }
      const rows = await creativeArchiveRows(null, tx);
      assert.ok(rows.length > 1);
      assert.ok(rows.slice(1).every((row) => row.lines.length <= 4));
      assert.ok(rows.every((row) => !row.isSaved && !row.isRead && !row.isLiked));
      assert.ok(!rows.some((row) => row.slug === seed[0].slug || row.slug === seed[1].slug));
      const user = await tx.user.create({
        data: { email: `${crypto.randomUUID()}@test.invalid`, name: "Reader", passwordHash: "unused" },
      });
      await tx.articleReader.create({
        data: { userId: user.id, articleId: rows[1].id, likedAt: new Date(), savedAt: new Date() },
      });
      const member = (await creativeArchiveRows(user.id, tx))[1];
      assert.ok(member.isSaved && member.isLiked && !member.isRead);
      assert.equal(member.likeCount, rows[1].likeCount + 1);
      assert.equal((await creativeArchiveRows(null, tx))[1].isSaved, false);
      throw rollback;
    }, { timeout: 30000 }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
