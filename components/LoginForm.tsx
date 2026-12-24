"use client";

import { useActionState } from "react";
import { LogIn } from "lucide-react";
import { login, type AuthState } from "@/app/actions/auth";
import Brand from "@/components/Brand";
import { ChristmasTree, HangingOrnaments, HollySprig, SeasonalSnow, Snowman } from "@/components/Seasonal";
import type { Season } from "@/lib/season";

const GOOGLE_ERRORS: Record<string, string> = {
  failed: "Không đăng nhập được bằng Google. Vui lòng thử lại.",
  "no-account": "Tài khoản Google này chưa được liên kết với tài khoản đang hoạt động trong ứng dụng. Hãy liên hệ quản trị viên.",
  "link-required": "Hãy đăng nhập bằng mật khẩu một lần để liên kết tài khoản Google này. Những lần sau bạn có thể dùng nút Google.",
  unavailable: "Đăng nhập Google chưa được cấu hình.",
};

export default function LoginForm({
  googleEnabled,
  googleResult,
  season = null,
}: {
  googleEnabled: boolean;
  googleResult?: string;
  season?: Season | null;
}) {
  const [state, formAction, pending] = useActionState<AuthState, FormData>(login, {});

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#f6f7f9] p-5">
      {season === "christmas" && (
        <>
          <SeasonalSnow count={34} fullScreen />
          <HangingOrnaments
            items={[
              { left: "8%", string: 70, size: 26 },
              { left: "16%", string: 130, size: 20 },
              { left: "24%", string: 40, size: 16, desktopOnly: true },
              { left: "76%", string: 50, size: 18, desktopOnly: true },
              { left: "84%", string: 120, size: 28 },
              { left: "92%", string: 80, size: 20 },
            ]}
          />
          <Snowman className="tf-login-snowman pointer-events-none absolute bottom-3 left-3 h-auto w-[96px] sm:bottom-2 sm:left-4 sm:w-[160px] md:bottom-2 md:left-[clamp(16px,4vw,64px)] md:w-[clamp(170px,19vw,240px)] lg:bottom-3 lg:left-[clamp(28px,6vw,96px)] lg:w-[clamp(200px,21vw,290px)]" />
          <ChristmasTree className="tf-login-tree pointer-events-none absolute bottom-3 right-3 h-auto w-[132px] sm:-bottom-3 sm:-right-8 sm:w-[260px] md:-bottom-4 md:-right-6 md:w-[clamp(300px,34vw,480px)] lg:-bottom-5 lg:right-[clamp(-16px,2vw,32px)] lg:w-[clamp(380px,37vw,560px)]" />
        </>
      )}
      <div className="relative w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="tf-login-brand inline-flex"><Brand large festive={season === "christmas"} /></div>
          <p className="text-zinc-500 mt-2">
            {season === "christmas" ? "Giáng sinh an lành! Đăng nhập để tiếp tục" : "Đăng nhập để tiếp tục"}
          </p>
        </div>

        <div className="tf-panel relative space-y-5 p-6">
          {season === "christmas" && (
            <HollySprig className="absolute -right-3 -top-5 w-[68px] rotate-12 sm:-right-5 sm:-top-6 sm:w-[84px]" />
          )}
          {googleEnabled && (
            <>
              <a
                href="/api/auth/google"
                className="flex w-full items-center justify-center gap-3 rounded-lg border border-zinc-300 bg-white px-4 py-3 font-medium text-zinc-800 transition-colors hover:bg-zinc-50"
              >
                <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.28 5.48-4.8 7.18l7.73 6C44.38 38.03 46.98 31.88 46.98 24.55z" />
                  <path fill="#FBBC05" d="M10.53 28.59A14.41 14.41 0 0 1 9.75 24c0-1.59.27-3.13.76-4.59l-7.98-6.2A23.94 23.94 0 0 0 0 24c0 3.87.93 7.51 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.92-2.13 15.9-5.8l-7.73-6c-2.14 1.44-4.88 2.3-8.17 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.97 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                Đăng nhập bằng Google
              </a>
              <div className="flex items-center gap-3 text-xs text-zinc-400">
                <span className="h-px flex-1 bg-zinc-200" />
                hoặc dùng mật khẩu
                <span className="h-px flex-1 bg-zinc-200" />
              </div>
            </>
          )}

          {googleResult && GOOGLE_ERRORS[googleResult] && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600" role="alert">
              {GOOGLE_ERRORS[googleResult]}
            </p>
          )}

          <form action={formAction} className="space-y-5">
            <div>
              <label className="tf-label" htmlFor="email">Email</label>
              <input id="email" name="email" type="email" required autoComplete="email" className="tf-field" placeholder="ban@example.com" />
            </div>
            <div>
              <label className="tf-label" htmlFor="password">Mật khẩu</label>
              <input id="password" name="password" type="password" required autoComplete="current-password" className="tf-field" placeholder="••••••••" />
            </div>

            {state.error && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600" role="alert">{state.error}</p>
            )}

            <button type="submit" disabled={pending} className="tf-button-primary w-full">
              <LogIn size={16} aria-hidden="true" />
              {pending ? "Đang đăng nhập..." : "Đăng nhập"}
            </button>
          </form>
        </div>

      </div>
    </main>
  );
}
