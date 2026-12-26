import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import { beVietnamPro } from "./fonts";
import "./globals.css";
import "./design-system.css";
import "./modules.css";
import "./costflow.css";
import "./costflow-next.css";
import "./seasonal.css";
import InteractionProvider from "@/components/InteractionProvider";
import { getActiveSeason } from "@/lib/seasonServer";

export const metadata: Metadata = {
  title: "myCreative — Quản lý công việc",
  description: "Không gian quản lý dự án và công việc của Creative Station",
  appleWebApp: { capable: true, title: "myCreative", statusBarStyle: "default" },
  icons: { apple: "/api/pwa-icon?size=180" },
};

export async function generateViewport(): Promise<Viewport> {
  return { themeColor: (await getActiveSeason()) === "christmas" ? "#c8302c" : "#a5d522" };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // CSP dùng nonce theo từng request; vì vậy mọi trang phải render động để
  // Next.js gắn nonce vào các script framework và RSC payload.
  await connection();
  const season = await getActiveSeason();

  return (
    <html lang="vi" className={`h-full antialiased ${beVietnamPro.variable}`} data-season={season ?? undefined}>
      <body>
        <InteractionProvider>{children}</InteractionProvider>
      </body>
    </html>
  );
}
