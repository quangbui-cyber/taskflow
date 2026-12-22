import { ensureInitialCreativeArticles } from "../lib/creativeSeed";
import { prisma } from "../lib/prisma";

ensureInitialCreativeArticles()
  .then(({ count }) => console.log(`Đã thêm ${count} bài mới vào Góc đọc.`))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
