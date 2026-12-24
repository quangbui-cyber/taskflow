import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import seedArticles from "./creativeSeedData.json";

interface SeedArticle {
  slug: string;
  guid: string;
  originalUrl: string;
  originalTitle: string;
  originalPublishedAt?: string | null;
  originalLines: unknown[];
  wordCount: number;
  titleVi: string | null;
  linesVi: unknown[] | null;
  tags: string[];
  status: string;
  publishedDate?: string | null;
}

/** Chỉ chạy khi khởi tạo kho bài. Không ghi đè bản dịch, lịch hoặc trạng thái đã biên tập. */
export async function ensureInitialCreativeArticles(db: Pick<Prisma.TransactionClient, "creativeArticle"> = prisma) {
  const articles: SeedArticle[] = seedArticles;
  const data: Prisma.CreativeArticleCreateManyInput[] = articles.map((item, i) => ({
    slug: item.slug,
    guid: item.guid,
    originalUrl: item.originalUrl,
    originalTitle: item.originalTitle,
    originalPublishedAt: item.originalPublishedAt ? new Date(item.originalPublishedAt) : null,
    originalLines: item.originalLines as Prisma.InputJsonArray,
    wordCount: item.wordCount,
    titleVi: item.titleVi,
    linesVi: item.linesVi ? (item.linesVi as Prisma.InputJsonArray) : undefined,
    tags: item.tags,
    status: item.status,
    publishedDate: item.publishedDate
      ? new Date(item.publishedDate)
      : new Date(Date.now() - (articles.length - i) * 86_400_000),
  }));
  // Hai tiến trình khởi tạo đồng thời vẫn giữ nguyên bản ghi đã có cùng slug hoặc guid.
  return db.creativeArticle.createMany({ data, skipDuplicates: true });
}
