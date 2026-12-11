"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { SEASON_OFF_COOKIE } from "@/lib/season";

export async function setSeasonalTheme(enabled: boolean) {
  await requireUser();
  const cookieStore = await cookies();
  if (enabled) {
    cookieStore.delete(SEASON_OFF_COOKIE);
  } else {
    cookieStore.set(SEASON_OFF_COOKIE, "1", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 60,
    });
  }
  revalidatePath("/", "layout");
}
