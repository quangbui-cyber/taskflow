import type { CreativeArticle, Prisma } from "@prisma/client";
import type { ArticleLine } from "./creative";
import { prisma } from "./prisma";

type ArchiveRow = Pick<CreativeArticle,
  "id" | "slug" | "originalTitle" | "titleVi" | "publishedDate" | "wordCount" | "tags" | "status"
> & {
  lines: ArticleLine[];
  likeCount: number;
  isLiked: boolean;
  isRead: boolean;
  isSaved: boolean;
};

/** Giữ mục lục để tìm kiếm tại chỗ. Chỉ bài nổi bật cần toàn văn để chọn câu trích dẫn. */
export function creativeArchiveRows(
  userId: string | null,
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma
) {
  return db.$queryRaw<ArchiveRow[]>`
    WITH published AS (
      SELECT id, slug, "originalTitle", "titleVi", "publishedDate", "wordCount", tags, status,
        row_number() OVER (ORDER BY "publishedDate" DESC, "createdAt" DESC, id) AS position,
        CASE WHEN jsonb_typeof("linesVi") = 'array' AND "linesVi" <> '[]'::jsonb THEN "linesVi"
             WHEN jsonb_typeof("originalLines") = 'array' THEN "originalLines"
             ELSE '[]'::jsonb END AS body
      FROM "CreativeArticle" WHERE status = 'PUBLISHED'
    )
    SELECT a.id, a.slug, a."originalTitle", a."titleVi", a."publishedDate", a."wordCount", a.tags, a.status,
      CASE WHEN a.position = 1 THEN a.body ELSE (
        SELECT coalesce(jsonb_agg(preview.line ORDER BY preview.ord), '[]'::jsonb)
        FROM (
          SELECT line, ord FROM jsonb_array_elements(a.body) WITH ORDINALITY AS item(line, ord)
          WHERE jsonb_typeof(line->'t') = 'string' ORDER BY ord LIMIT 4
        ) AS preview
      ) END AS lines,
      (SELECT count(*)::int FROM "ArticleReader" r
        WHERE r."articleId" = a.id AND r."likedAt" IS NOT NULL) AS "likeCount",
      me."likedAt" IS NOT NULL AS "isLiked", me."savedAt" IS NOT NULL AS "isSaved",
      me."readAt" IS NOT NULL AS "isRead"
    FROM published a
    LEFT JOIN "ArticleReader" me ON me."articleId" = a.id AND me."userId" = ${userId}
    ORDER BY a.position
  `;
}
