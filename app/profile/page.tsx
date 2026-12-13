import { UserRound } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import Sidebar from "@/components/Sidebar";
import HubTabs from "@/components/HubTabs";
import { ProfileInfoForm, ProfilePasswordForm } from "@/components/ProfileForms";
import { ProfileSignatureForm } from "@/components/ProfileSignatureForm";
import { readOwnSignatureAsset } from "@/lib/workflow/signatureAssets";
import GoogleConnectionCard from "@/components/GoogleConnectionCard";
import ExtensionTokensCard from "@/components/ExtensionTokensCard";
import SeasonalThemeCard from "@/components/SeasonalThemeCard";
import { getActiveSeason, seasonAvailable } from "@/lib/seasonServer";
import { canManageChatSpaces, canSendGmail, googleWorkspaceConfigured } from "@/lib/googleWorkspace";
import { listUserExtensionTokens } from "@/lib/extensionAuth";

const PROFILE_BLUE_DARK = "#1d4ed8";
const PROFILE_BLUE_SOFT = "#eff6ff";

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ google?: string }>;
}) {
  const [user, params] = await Promise.all([requireUser(), searchParams]);
  const [profile, extensionTokens, signatureAsset, sidebarProjects] = await Promise.all([
    prisma.user.findUnique({
      where: { id: user.id },
      select: {
        googleToken: true,
        googleEmail: true,
        googleScopes: true,
        birthday: true,
        signaturePinHash: true,
      },
    }),
    listUserExtensionTokens(user.id),
    readOwnSignatureAsset(user.id),
    prisma.project.findMany({
    where: { members: { some: { userId: user.id } } },
    select: {
      id: true,
      name: true,
      color: true,
      status: true,
      category: true,
      responsibleTeam: { select: { id: true, name: true } },
      responsibleGroup: { select: { id: true, name: true } },
      account: { select: { team: { select: { id: true, name: true } } } },
    },
    orderBy: { createdAt: "desc" },
    }),
  ]);
  const scopes = profile?.googleToken ? profile.googleScopes : [];

  return (
    <div className="tf-shell">
      <Sidebar user={user} projects={sidebarProjects} activeSection="profile" />

      <main className="tf-main">
        <HubTabs section="profile" role={user.role} isHrManager={user.isHrManager} />
        <div className="tf-page-narrow space-y-6">
          <div>
            <div className="flex items-center gap-3">
              <span
                className="flex h-10 w-10 items-center justify-center rounded-[8px]"
                style={{
                  backgroundColor: PROFILE_BLUE_SOFT,
                  color: PROFILE_BLUE_DARK,
                }}
              >
                <UserRound size={20} aria-hidden="true" />
              </span>
              <h1
                className="tf-page-title"
                style={{ color: PROFILE_BLUE_DARK }}
              >
                Tài khoản của tôi
              </h1>
            </div>
            <p className="tf-page-subtitle">{user.email}</p>
          </div>

          {/* key theo dữ liệu đã lưu: sau khi lưu, form nhận lại giá trị mới từ server */}
          <ProfileInfoForm
            key={`${profile?.birthday?.toISOString() ?? ""}:${user.name}:${user.avatarUrl?.length ?? 0}:${user.avatarUrl?.slice(-24) ?? ""}`}
            userId={user.id}
            name={user.name}
            avatarUrl={user.avatarUrl ?? null}
            birthdayDay={profile?.birthday?.getUTCDate() ?? null}
            birthdayMonth={profile?.birthday ? profile.birthday.getUTCMonth() + 1 : null}
          />
          <GoogleConnectionCard
            configured={googleWorkspaceConfigured()}
            loginEmail={user.email}
            connectedEmail={profile?.googleToken ? profile.googleEmail : null}
            canSendGmail={canSendGmail(scopes)}
            canManageChat={canManageChatSpaces(scopes)}
            result={params.google ?? null}
          />
          <ExtensionTokensCard
            initialTokens={extensionTokens.map((t) => ({
              id: t.id,
              label: t.label,
              createdAt: t.createdAt.toISOString(),
              lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
              revokedAt: t.revokedAt?.toISOString() ?? null,
            }))}
          />
          {seasonAvailable() && <SeasonalThemeCard enabled={(await getActiveSeason()) !== null} />}
          <ProfileSignatureForm
            initialSignatureData={signatureAsset?.dataUrl ?? null}
            initialHasPin={Boolean(profile?.signaturePinHash)}
          />
          <ProfilePasswordForm />
        </div>
      </main>
    </div>
  );
}
