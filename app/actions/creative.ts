"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { creativeEnabled } from "@/lib/features";

async function isPublished(id: string) {
  return creativeEnabled() && Boolean(await prisma.creativeArticle.findUnique({
    where: { id, status: "PUBLISHED" },
    select: { id: true },
  }));
}

export async function toggleLikeArticle(articleId: string) {
  const user = await getCurrentUser();
  if (!user) {
    return { liked: false, likeCount: 0, requireLogin: true };
  }
  if (!(await isPublished(articleId))) return { liked: false, likeCount: 0, requireLogin: false };

  const existing = await prisma.articleReader.findUnique({
    where: {
      userId_articleId: {
        userId: user.id,
        articleId,
      },
    },
  });

  const isLiked = Boolean(existing?.likedAt);
  const newLikedAt = isLiked ? null : new Date();

  await prisma.articleReader.upsert({
    where: {
      userId_articleId: {
        userId: user.id,
        articleId,
      },
    },
    update: {
      likedAt: newLikedAt,
    },
    create: {
      userId: user.id,
      articleId,
      likedAt: newLikedAt,
    },
  });

  const likeCount = await prisma.articleReader.count({
    where: {
      articleId,
      likedAt: { not: null },
    },
  });

  revalidatePath("/creative");
  return { liked: !isLiked, likeCount };
}

export async function toggleSaveArticle(articleId: string) {
  const user = await getCurrentUser();
  if (!user) {
    return { saved: false, requireLogin: true };
  }
  if (!(await isPublished(articleId))) return { saved: false, requireLogin: false };

  const existing = await prisma.articleReader.findUnique({
    where: {
      userId_articleId: {
        userId: user.id,
        articleId,
      },
    },
  });

  const isSaved = Boolean(existing?.savedAt);
  const newSavedAt = isSaved ? null : new Date();

  await prisma.articleReader.upsert({
    where: {
      userId_articleId: {
        userId: user.id,
        articleId,
      },
    },
    update: {
      savedAt: newSavedAt,
    },
    create: {
      userId: user.id,
      articleId,
      savedAt: newSavedAt,
    },
  });

  revalidatePath("/creative");
  return { saved: !isSaved };
}

export async function markArticleAsRead(articleId: string) {
  const user = await getCurrentUser();
  if (!user) {
    return { success: false, requireLogin: true };
  }
  if (!(await isPublished(articleId))) return { success: false, requireLogin: false };

  await prisma.articleReader.upsert({
    where: {
      userId_articleId: {
        userId: user.id,
        articleId,
      },
    },
    update: {
      readAt: new Date(),
    },
    create: {
      userId: user.id,
      articleId,
      readAt: new Date(),
    },
  });

  return { success: true };
}

