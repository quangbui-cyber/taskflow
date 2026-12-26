import { del, get, head, issueSignedToken, presignUrl } from "@vercel/blob";
import { randomUUID } from "node:crypto";
import { archivePublishedRecap } from "@/lib/recapProject";
import { pushPendingFiles } from "@/lib/driveStorage";
import { completeRecapDraft } from "@/lib/recapWorkflow";
import type { MeetingNotice } from "@/lib/meetingNotices";
import { notifyMeeting } from "@/lib/meetingNotify";
import { formatMeetingWhen } from "@/lib/meetings";
import {
  buildRecapPrompt,
  badTranscriptWindows,
  buildTranscriptionPrompt,
  cleanStoredTranscript,
  cleanTranscriptSegments,
  formatTranscript,
  mergeRecoveredSegments,
  totalWindowSeconds,
  transcriptionHintWords,
  type TranscriptSegment,
  limitTranscriptForSummary,
  hasUsableTranscript,
  shouldRemoveRecapAudio,
  RECAP_STALE_MS,
  recapActionItemRows,
  renderRecapContent,
} from "@/lib/meetingRecap";
import {
  RECAP_SUMMARY_TIMEOUT_MS,
  RecapServiceError,
  summarizeTranscript,
} from "@/lib/meetingRecapAi";
import { loadRecapUsage } from "@/lib/meetingRecapData";
import { recapLimits, retranscribeAllowed, summaryLimitReason } from "@/lib/meetingRecapLimits";
import { loadRecapGlossary } from "@/lib/recapGlossaryData";
import { prisma } from "@/lib/prisma";
import { createTranscriber } from "@/lib/recapTranscriber";
import { sonioxEnabled, transcribeWithSoniox } from "@/lib/sonioxTranscribe";

const SIGNED_URL_TTL_MS = 30 * 60 * 1000;
// Lượt chạy nền có 300 giây (maxDuration); chừa lại một chút để kịp ghi lỗi nếu hết giờ.
const RUN_BUDGET_MS = 280_000;
const MIN_SUMMARY_TIMEOUT_MS = 45_000;
// Chừa cho phần viết biên bản khi quyết định có chép lại lần hai hay không.
const SUMMARY_RESERVE_MS = 90_000;
const MIN_RETRY_MS = 30_000;
// Soniox quá thời gian này thì chuyển sang Groq, vẫn còn đủ giờ để chép.
const SONIOX_TIMEOUT_MS = 150_000;
const GROQ_TIMEOUT_MS = 180_000;

/** Xoá file ghi âm tạm; lỗi xoá không làm hỏng biên bản (cron dọn lại sau). */
export async function deleteRecapAudio(pathname: string | null | undefined): Promise<boolean> {
  if (!pathname) return true;
  try {
    await del(pathname);
    return true;
  } catch {
    console.warn("Could not delete a meeting recap audio file; the daily cron will retry.");
    return false;
  }
}

/** Xoá file và bỏ liên kết, trừ khi biên bản đã chuyển sang file khác. */
async function dropRecapAudio(recapId: string, pathname: string): Promise<boolean> {
  if (!(await deleteRecapAudio(pathname))) return false;
  await prisma.meetingRecap.updateMany({
    where: { id: recapId, audioPathname: pathname },
    data: { audioPathname: null },
  });
  return true;
}

/** Mở file ghi âm để đọc; null nếu file không còn. */
export async function openRecapAudio(pathname: string) {
  const result = await get(pathname, { access: "private", useCache: false });
  return result?.statusCode === 200 ? result : null;
}

async function recapTranscriber(pathname: string, audioSeconds: number) {
  const size = await head(pathname).then(
    (blob) => blob.size,
    () => {
      throw new RecapServiceError("Không mở được file ghi âm. Thử lại sau ít phút.", { billed: false });
    }
  );
  return createTranscriber({
    pathname,
    sizeBytes: size,
    audioSeconds,
    signedUrl: () => signedAudioUrl(pathname),
    openStream: async () => {
      const audio = await openRecapAudio(pathname);
      if (!audio) throw new Error("Meeting recap audio is missing.");
      return audio.stream;
    },
  });
}

/** Chép lời bằng Soniox; null nếu chưa bật hoặc lỗi (khi đó dùng Groq). */
async function trySoniox(pathname: string, terms: string[]) {
  if (!sonioxEnabled()) return null;
  try {
    const result = await transcribeWithSoniox({
      audioUrl: await signedAudioUrl(pathname),
      terms,
      timeoutMs: SONIOX_TIMEOUT_MS,
    });
    return result.segments.length ? result : null;
  } catch (error) {
    console.warn("Soniox transcription failed; using Groq.", error instanceof Error ? error.message : "");
    return null;
  }
}

async function signedAudioUrl(pathname: string): Promise<string> {
  const token = await issueSignedToken({
    pathname,
    operations: ["get"],
    validUntil: Date.now() + SIGNED_URL_TTL_MS,
  });
  const { presignedUrl } = await presignUrl(token, { operation: "get", pathname, access: "private" });
  return presignedUrl;
}

/**
 * Lần chép đầu có đoạn hỏng (Whisper chép lại gợi ý hoặc bị kẹt rơi dấu, thường mất cả khung 30 giây
 * lời nói thật): chép lại cả file một lần nữa, không kèm gợi ý, để lấy lại lời nói ở các đoạn đó.
 * Chỉ làm khi đủ hạn mức phút trong ngày và đủ thời gian; lỗi ở bước này không làm hỏng biên bản.
 */
async function retranscribeBadParts({
  transcriber,
  meetingId,
  userId,
  primary,
  hintWords,
  billedSeconds,
  timeoutMs,
}: {
  transcriber: ReturnType<typeof createTranscriber>;
  meetingId: string;
  userId: string | null;
  primary: TranscriptSegment[];
  hintWords: Set<string>;
  billedSeconds: number;
  /** Thời gian dành cho lần chép lại; hết giờ thì bỏ, giữ lần đầu. */
  timeoutMs: number;
}): Promise<TranscriptSegment[]> {
  const badSeconds = totalWindowSeconds(badTranscriptWindows(primary, hintWords));
  if (timeoutMs < MIN_RETRY_MS) return [];
  if (!retranscribeAllowed(recapLimits(), await loadRecapUsage(meetingId), { badSeconds, audioSeconds: billedSeconds })) {
    return [];
  }
  try {
    await prisma.meetingRecapRun.create({
      data: { meetingId, userId, kind: "RETRANSCRIBE", audioSeconds: billedSeconds },
    });
    const retry = await transcriber.transcribe({ prompt: "", timeoutMs });
    console.info(`Meeting recap: re-transcribed ${Math.round(badSeconds)}s of unclear audio without the hint.`);
    return cleanTranscriptSegments(retry.segments);
  } catch (error) {
    console.warn("Meeting recap re-transcription failed; keeping the first pass.", error);
    return [];
  }
}

/**
 * Chạy (lại) biên bản cho một lần xử lý. `startedAt` là dấu của lần chạy:
 * mọi lần ghi đều kèm điều kiện này, nên nếu người tổ chức tải file mới
 * giữa chừng thì kết quả của lần cũ bị bỏ qua thay vì ghi đè.
 */
export async function runMeetingRecap(recapId: string, startedAt: Date): Promise<void> {
  const runStartedAt = Date.now();
  const current = { id: recapId, status: "PROCESSING", processingStartedAt: startedAt };
  const recap = await prisma.meetingRecap.findFirst({
    where: current,
    include: {
      meeting: {
        include: {
          room: { select: { name: true } },
          organizer: { select: { id: true, name: true } },
          attendees: { select: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: "asc" } },
        },
      },
    },
  });
  if (!recap) return;
  const { meeting } = recap;
  const attendeeNames = meeting.attendees.map((attendee) => attendee.user.name);
  const managerIds = [meeting.organizerId, meeting.recorderId, recap.createdById].filter((id) => id !== null);
  const notifyManagers = (notice: Omit<MeetingNotice, "userId">) =>
    notifyMeeting(meeting.id, managerIds.map((userId) => ({ userId, ...notice })));
  const personNames = [meeting.organizer.name, ...attendeeNames];
  const hintWords = transcriptionHintWords(meeting.title, personNames);
  // Từ điển lỗi thì vẫn chạy bình thường, chỉ thiếu phần gợi ý thêm.
  const glossary = await loadRecapGlossary().catch(() => ({ terms: [], rules: [] }));

  const currentRun = { meetingId: meeting.id, kind: "TRANSCRIBE", createdAt: { gte: startedAt } };
  let transcriber: ReturnType<typeof createTranscriber> | null = null;
  let summaryRunId: string | null = null;

  try {
    let transcript = recap.transcript ?? "";

    if (recap.audioPathname && !recap.transcript) {
      await prisma.meetingRecap.updateMany({ where: current, data: { stage: "TRANSCRIBING" } });
      const run = await prisma.meetingRecapRun.findFirst({ where: currentRun, select: { audioSeconds: true } });
      transcriber = await recapTranscriber(recap.audioPathname, run?.audioSeconds ?? 0);
      const firstStartedAt = Date.now();
      const soniox = await trySoniox(recap.audioPathname, [
        ...personNames,
        ...glossary.terms.map((term) => term.text),
      ]);
      const result = soniox ?? await transcriber.transcribe({
        timeoutMs: Math.min(GROQ_TIMEOUT_MS, RUN_BUDGET_MS - (Date.now() - runStartedAt) - 10_000),
        prompt: buildTranscriptionPrompt(
          meeting.title,
          personNames,
          glossary.terms.map((term) => term.text)
        ),
      });
      const firstPassMs = Date.now() - firstStartedAt;
      const billedSeconds = Math.max(1, Math.ceil(result.duration));
      // Thay số phút ước tính bằng số phút Groq thật sự tính tiền.
      await prisma.meetingRecapRun.updateMany({
        where: currentRun,
        data: { audioSeconds: billedSeconds },
      });
      const primary = soniox ? soniox.segments : cleanTranscriptSegments(result.segments);
      transcript = formatTranscript(soniox ? primary : mergeRecoveredSegments(primary, hintWords));
      // Lỗi chép lại gợi ý / rơi dấu chỉ có ở Whisper (Groq).
      if (!soniox && badTranscriptWindows(primary, hintWords).length > 0) {
        // Lưu lần đầu trước khi chép lại: lượt chạy có bị cắt giữa chừng thì vẫn còn bản chép lời để viết lại.
        const firstSaved = await prisma.meetingRecap.updateMany({
          where: current,
          data: { transcript: hasUsableTranscript(transcript) ? transcript : null, audioSeconds: Math.round(result.duration) },
        });
        if (firstSaved.count === 0) return;
        // Lần hai chỉ dùng thời gian còn lại sau khi chừa phần viết biên bản, và cần ít nhất bằng lần đầu.
        const retryBudget = RUN_BUDGET_MS - (Date.now() - runStartedAt) - SUMMARY_RESERVE_MS;
        const recovered = await retranscribeBadParts({
          transcriber,
          meetingId: meeting.id,
          userId: recap.createdById,
          primary,
          hintWords,
          billedSeconds,
          timeoutMs: retryBudget >= firstPassMs ? retryBudget : 0,
        });
        if (recovered.length) transcript = formatTranscript(mergeRecoveredSegments(primary, hintWords, recovered));
      }
      // Không có lời nói nào thì giữ lại file để người ghi biên bản nghe lại.
      if (hasUsableTranscript(transcript)) {
        const saved = await prisma.meetingRecap.updateMany({
          where: current,
          data: { transcript, audioSeconds: Math.round(result.duration), stage: "SUMMARIZING" },
        });
        if (saved.count === 0) return;
        // Chỉ xoá file sau khi bản chép lời đã nằm trong database.
        await dropRecapAudio(recap.id, recap.audioPathname);
      }
    } else if (transcript) {
      // Viết lại từ bản chép lời cũ: đổi các dòng chép lại gợi ý / rơi dấu thành "(không nghe rõ)".
      const cleaned = cleanStoredTranscript(transcript, hintWords);
      if (cleaned !== transcript) {
        transcript = cleaned;
        await prisma.meetingRecap.updateMany({ where: current, data: { transcript: hasUsableTranscript(transcript) ? transcript : null } });
      }
    }

    if (!hasUsableTranscript(transcript)) {
      throw new RecapServiceError("Không nghe được lời nói nào trong file ghi âm.");
    }

    // Không đủ thời gian thì dừng trước khi tính lượt; bản chép lời đã lưu để viết lại ở lượt mới.
    const timeLeft = RUN_BUDGET_MS - (Date.now() - runStartedAt);
    if (timeLeft < MIN_SUMMARY_TIMEOUT_MS) {
      throw new RecapServiceError("Chép lời mất nhiều thời gian nên chưa kịp viết biên bản. Bấm Thử viết lại.");
    }
    // Hạn mức cả công ty: kiểm tra và ghi nhận ngay trước khi gọi Gemini.
    const limited = summaryLimitReason(recapLimits(), await loadRecapUsage(meeting.id), { perMeeting: false });
    if (limited) throw new RecapServiceError(limited);
    const summaryRun = await prisma.meetingRecapRun.create({
      data: { meetingId: meeting.id, userId: recap.createdById, kind: "SUMMARIZE" },
      select: { id: true },
    });
    summaryRunId = summaryRun.id;

    await prisma.meetingRecap.updateMany({ where: current, data: { stage: "SUMMARIZING" } });
    const prompt = buildRecapPrompt(
      {
        title: meeting.title,
        when: `${formatMeetingWhen(meeting.startAt, meeting.endAt)} (giờ Việt Nam)`,
        room: meeting.room?.name ?? null,
        organizer: meeting.organizer.name,
        attendees: attendeeNames,
        description: meeting.description,
      },
      limitTranscriptForSummary(transcript),
      glossary
    );
    // Chép lời lâu thì phần viết biên bản chỉ còn thời gian còn lại; không kịp thì báo lỗi
    // (bản chép lời đã lưu) để người tổ chức bấm "Thử viết lại" ở một lượt mới.
    const summary = await summarizeTranscript({
      ...prompt,
      timeoutMs: Math.min(RECAP_SUMMARY_TIMEOUT_MS, RUN_BUDGET_MS - (Date.now() - runStartedAt)),
    });
    const people = [meeting.organizer, ...meeting.attendees.map((attendee) => attendee.user)];
    const actionRows = recapActionItemRows(summary.actionItems, people, meeting.startAt);
    const done = await completeRecapDraft(prisma, recapId, startedAt, renderRecapContent(summary), actionRows, randomUUID);
    if (!done) return;

    await notifyManagers({
      type: "MEETING_RECAP_READY",
      message: `Biên bản họp “${meeting.title}” đã xong. Hãy đọc lại rồi gửi cho người tham dự.`,
    });
  } catch (error) {
    const message =
      error instanceof RecapServiceError ? error.message : "Không tạo được biên bản. Thử lại sau ít phút.";
    if (!(error instanceof RecapServiceError)) console.error("Meeting recap failed", error);
    // File ghi âm được giữ lại khi chưa có bản chép lời (cron dọn sau RECAP_AUDIO_KEEP_MS).
    const failed = await prisma.meetingRecap.updateMany({
      where: current,
      data: { status: "FAILED", stage: null, error: message },
    });
    if (failed.count > 0) {
      // Dịch vụ từ chối (không tốn tiền) thì không tính lượt đó vào hạn mức, để còn lượt thử lại.
      // Đã sang bước viết thì chỉ bỏ lượt viết: phần chép lời trước đó vẫn tốn tiền.
      if (error instanceof RecapServiceError && !error.billed) {
        await prisma.meetingRecapRun.deleteMany({ where: summaryRunId ? { id: summaryRunId } : currentRun });
      }
      await notifyManagers({
        type: "MEETING_RECAP_FAILED",
        message: `Chưa tạo được biên bản họp “${meeting.title}”: ${message}`,
      });
    }
  } finally {
    await transcriber?.cleanup().catch(() => undefined);
  }
}

/**
 * Chạy trong cron hằng ngày: lần xử lý bị treo (quá 15 phút) chuyển sang lỗi, và xoá file ghi âm
 * không còn cần: đã có bản chép lời, hoặc chép lỗi mà để quá hạn giữ.
 */
export async function cleanupMeetingRecaps(now = new Date()) {
  const staleBefore = new Date(now.getTime() - RECAP_STALE_MS);
  const stuck = await prisma.meetingRecap.updateMany({
    where: {
      status: "PROCESSING",
      OR: [{ processingStartedAt: null }, { processingStartedAt: { lt: staleBefore } }],
    },
    data: { status: "FAILED", stage: null, error: "Xử lý bị gián đoạn." },
  });

  const leftovers = await prisma.meetingRecap.findMany({
    where: {
      status: { not: "PROCESSING" },
      audioPathname: { not: null },
    },
    select: { id: true, audioPathname: true, transcript: true, processingStartedAt: true, createdAt: true },
  });
  let cleaned = 0;
  for (const recap of leftovers) {
    if (recap.audioPathname && shouldRemoveRecapAudio(recap, now) && (await dropRecapAudio(recap.id, recap.audioPathname))) cleaned += 1;
  }
  // Nhật ký lượt dùng chỉ cần cho hạn mức ngày và đối chiếu chi phí gần đây.
  await prisma.meetingRecapRun.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000) } },
  });
  return { stuck: stuck.count, cleaned };
}

/**
 * Họp thuộc dự án: lưu (hoặc thay) biên bản dạng Word vào tài liệu dự án.
 * Trả về true nếu đã lưu; lỗi lưu không làm hỏng việc gửi biên bản.
 */
export async function saveRecapToProject(
  meetingId: string,
  uploader: { id: string; role: string },
  sentAt: Date,
  publication?: import("@/lib/recapPublication").PublishedRecap
): Promise<boolean> {
  try {
    const archived = await archivePublishedRecap(prisma, meetingId, uploader, publication, sentAt);
    if (archived) {
      // Lên Google Drive thành Google Doc trong thư mục Tài liệu của dự án (Drive chưa kết nối thì bỏ qua).
      const meeting = await prisma.meeting.findUnique({ where: { id: meetingId }, select: { projectId: true } });
      if (meeting?.projectId) await pushPendingFiles({ projectId: meeting.projectId }).catch(() => undefined);
    }
    return archived;
  } catch (error) {
    console.error("Could not save the meeting recap to project documents", error);
    return false;
  }
}
