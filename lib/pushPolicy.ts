import { ECDH } from "node:crypto";
import { notificationLink } from "@/lib/notificationLink";
import { ownerHref } from "./workOwner";

export type PushRegistration = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

// Never let a submitted endpoint turn the sender into a general HTTP proxy.
export function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    const url = new URL(value);
    const host = url.hostname;
    return url.protocol === "https:" && !url.username && !url.password &&
      !url.port && !url.hash && url.pathname !== "/" &&
      (host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com" ||
        host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com"));
  } catch {
    return false;
  }
}

export function parsePushRegistration(value: unknown): PushRegistration | null {
  if (!value || typeof value !== "object") return null;
  const sub = value as Partial<PushRegistration>;
  if (!isPushEndpoint(sub.endpoint) || !sub.keys) return null;
  const { p256dh, auth } = sub.keys;
  if (typeof p256dh !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(p256dh) ||
      typeof auth !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return null;
  try {
    const point = Buffer.from(p256dh, "base64url");
    if (point.length !== 65 || point[0] !== 4 || Buffer.from(auth, "base64url").length !== 16) return null;
    ECDH.convertKey(point, "prime256v1");
    return { endpoint: sub.endpoint, keys: { p256dh, auth } };
  } catch {
    return null;
  }
}

export function notificationDestination(data: { type?: string; projectId?: string; taskId?: string; recognitionId?: string; meetingId?: string; clientId?: string; opportunityId?: string }) {
  // Thông báo CRM (cơ hội / khách) mở đúng trang của đối tượng đó; còn lại dùng bảng đường dẫn chung.
  const crmOwner = data.opportunityId
    ? { kind: "OPPORTUNITY" as const, id: data.opportunityId }
    : data.clientId
      ? { kind: "CLIENT" as const, id: data.clientId }
      : null;
  if (crmOwner && !data.projectId) return ownerHref(crmOwner, data.taskId);
  return notificationLink(data) ?? "/notifications";
}
