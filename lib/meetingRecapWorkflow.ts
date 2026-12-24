import { head } from "@vercel/blob";
import { after } from "next/server";
import type { User } from "@prisma/client";
import { MEETING_RECAPS_DISABLED_MESSAGE, meetingRecapsEnabled } from "@/lib/features";
import {
  RECAP_MAX_AUDIO_BYTES,
  canManageMeetingRecap,
  hasUsableTranscript,
  isRecapAudioPathname,
  recapStartBlockReason,
} from "@/lib/meetingRecap";
import { findRecapMeeting, loadRecapUsage } from "@/lib/meetingRecapData";
import { estimateAudioSeconds, recapLimits, transcriptionLimitReason } from "@/lib/meetingRecapLimits";
import { deleteRecapAudio, runMeetingRecap } from "@/lib/meetingRecapJob";
import { prisma } from "@/lib/prisma";

export type StartRecapResult =
  | { success: true; recapId: string }
  | { success: false; error: string; status: number };

/**
 * Khởi chạy tiến trình chép lời và tóm tắt biên bản cuộc họp.
 * Dùng chung cho API trên web và API gọi từ Chrome Extension.
 */
export async function startMeetingRecapWorkflow({
  meetingId,
  user,
  pathname,
  fileName,
  durationSeconds,
}: {
  meetingId: string;
  user: Pick<User, "id" | "role">;
  pathname: string;
  fileName?: string | null;
  durationSeconds?: unknown;
}): Promise<StartRecapResult> {
  if (!meetingRecapsEnabled()) {
    return { success: false, error: MEETING_RECAPS_DISABLED_MESSAGE, status: 503 };
  }

  const cleanPathname = (pathname ?? "").trim();
  const cleanFileName = (fileName ?? "").trim().slice(0, 200);

  if (!isRecapAudioPathname(meetingId, cleanPathname)) {
    return { success: false, error: "File ghi âm không hợp lệ.", status: 400 };
  }

  const meeting = await findRecapMeeting(meetingId);
  const blocked = recapStartBlockReason(meeting, user);
  if (blocked || !meeting) {
    if (meeting && canManageMeetingRecap(meeting, user)) {
      await deleteRecapAudio(cleanPathname);
    }
    return { success: false, error: blocked ?? "Không tìm thấy cuộc họp.", status: 409 };
  }

  let audioSeconds: number;
  try {
    const blob = await head(cleanPathname);
    if (blob.size > RECAP_MAX_AUDIO_BYTES) {
      await deleteRecapAudio(cleanPathname);
      return { success: false, error: "File ghi âm vượt quá 100 MB.", status: 400 };
    }
    audioSeconds = estimateAudioSeconds(blob.size, durationSeconds);
  } catch {
    return { success: false, error: "Không tìm thấy file vừa tải lên. Thử tải lại.", status: 400 };
  }

  const limited = transcriptionLimitReason(
    recapLimits(),
    await loadRecapUsage(meetingId),
    audioSeconds
  );
  if (limited) {
    await deleteRecapAudio(cleanPathname);
    return { success: false, error: limited, status: 429 };
  }

  const startedAt = new Date();
  const fresh = {
    status: "PROCESSING",
    stage: "TRANSCRIBING",
    error: null,
    audioName: cleanFileName || null,
    audioPathname: cleanPathname,
    audioSeconds,
    transcript: null,
    content: null,
    createdById: user.id,
    processingStartedAt: startedAt,
  };

  const recap = await prisma.meetingRecap.upsert({
    where: { meetingId },
    create: { meetingId, ...fresh },
    update: fresh,
    select: { id: true },
  });

  // Dọn file cũ sau khi biên bản đã trỏ sang file mới
  const previousAudio = meeting.recap?.audioPathname;
  if (previousAudio && previousAudio !== cleanPathname) {
    await deleteRecapAudio(previousAudio);
  }

  await prisma.meetingRecapRun.create({
    data: { meetingId, userId: user.id, kind: "TRANSCRIBE", audioSeconds },
  });

  after(async () => {
    try {
      await runMeetingRecap(recap.id, startedAt);
    } catch (error) {
      console.error("Meeting recap background task failed", error);
    }
  });

  return { success: true, recapId: recap.id };
}

/** Chép lời lại từ file ghi âm đã giữ sau lần lỗi (không phải tải lên lại). */
export async function retryMeetingRecapTranscription(
  meetingId: string,
  user: { id: string; role: string }
): Promise<{ success: true } | { success: false; error: string; status: number }> {
  if (!meetingRecapsEnabled()) return { success: false, error: MEETING_RECAPS_DISABLED_MESSAGE, status: 503 };
  const meeting = await findRecapMeeting(meetingId);
  const blocked = recapStartBlockReason(meeting, user);
  if (blocked || !meeting) return { success: false, error: blocked ?? "Không tìm thấy cuộc họp.", status: 409 };
  const recap = meeting.recap;
  if (!recap?.audioPathname || hasUsableTranscript(recap.transcript)) {
    return { success: false, error: "File ghi âm không còn. Hãy tải file lên lại.", status: 409 };
  }

  let audioSeconds: number;
  try {
    audioSeconds = estimateAudioSeconds((await head(recap.audioPathname)).size, recap.audioSeconds);
  } catch {
    return { success: false, error: "Không mở được file ghi âm. Thử lại sau ít phút.", status: 502 };
  }
  const limited = transcriptionLimitReason(recapLimits(), await loadRecapUsage(meetingId), audioSeconds);
  if (limited) return { success: false, error: limited, status: 429 };

  const startedAt = new Date();
  const claimed = await prisma.meetingRecap.updateMany({
    where: {
      id: recap.id,
      status: recap.status,
      processingStartedAt: recap.processingStartedAt,
      audioPathname: recap.audioPathname,
      transcript: recap.transcript,
    },
    data: {
      transcript: null,
      status: "PROCESSING",
      stage: "TRANSCRIBING",
      error: null,
      processingStartedAt: startedAt,
      createdById: user.id,
    },
  });
  if (claimed.count === 0) return { success: false, error: "Biên bản vừa được cập nhật. Hãy tải lại trang.", status: 409 };
  await prisma.meetingRecapRun.create({
    data: { meetingId, userId: user.id, kind: "TRANSCRIBE", audioSeconds },
  });

  after(async () => {
    try {
      await runMeetingRecap(recap.id, startedAt);
    } catch (error) {
      console.error("Meeting recap retry failed", error);
    }
  });
  return { success: true };
}
