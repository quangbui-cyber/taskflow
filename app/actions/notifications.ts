"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { markInboxItemRead } from "@/lib/notificationInbox";
import { prisma } from "@/lib/prisma";

export async function markNotificationRead(notificationId: string) {
  const user = await requireUser();

  await markInboxItemRead(prisma, user.id, notificationId);

  revalidatePath("/notifications");
  revalidatePath("/");
}

export async function markAllNotificationsRead() {
  const user = await requireUser();

  await prisma.notification.updateMany({
    where: { userId: user.id, read: false },
    data: { read: true },
  });

  revalidatePath("/notifications");
  revalidatePath("/");
}
