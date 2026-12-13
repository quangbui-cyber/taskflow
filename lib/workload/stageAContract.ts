import type { TaskExecutionParty } from "../types";
/**
 * Phase 18 Stage A — hợp đồng dữ liệu giữa UI (Claude) và backend (Codex), quyết định W-54.
 *
 * UI chỉ phụ thuộc vào các kiểu và interface trong file này. Backend implement
 * `WorkloadStageAApi` bằng Prisma/quyền native (wl-03..06, wl-09) rồi đăng ký ở
 * `lib/workload/stageAData.ts`. Mock ở `stageAMock.ts` chỉ để duyệt giao diện.
 *
 * Quy ước:
 * - `ISODate` là ngày lịch Việt Nam dạng YYYY-MM-DD, không giờ. Khoảng [start, end] tính cả hai đầu.
 * - `dueDate` giữ nguyên timestamp ISO của Task (hạn cam kết), tách khỏi lịch kế hoạch.
 * - Mọi DTO đã lọc theo quyền của người đang xem ở server. UI không tự suy quyền.
 * - Thiếu dữ liệu trả `null` hoặc nằm trong danh sách "chưa có lịch", không bao giờ thay bằng 0.
 * - Đổi contract: sửa file này, ghi vào PHASE18-CONTINUATION.md và báo phía còn lại.
 */

export type ISODate = string;

export type DependencyType = "FS" | "SS" | "FF" | "SF";
export type TimelineGroupKind = "PHASE" | "SCOPE";

/** Lịch kế hoạch của một Task. Task không có bản ghi plan vẫn có DTO với hai ngày null. */
export type TaskPlanDTO = {
  executionParty?: TaskExecutionParty;
  taskId: string;
  plannedStartOn: ISODate | null;
  plannedEndOn: ISODate | null;
  /** Hạn cam kết, timestamp ISO; không bị sửa khi đổi lịch kế hoạch. */
  dueDate: string | null;
  /** 0 khi task chưa có bản ghi kế hoạch (vd. task vừa tạo); lần lưu đầu gửi expectedPlanningVersion 0. */
  planningVersion: number;
  taskUpdatedAt: string;
  groupId: string | null;
  /** Người xem có quyền sửa lịch/dependency của task này (Stage A: quyền EDIT Task native). */
  canEditPlan: boolean;
};

export type TimelineGroupDTO = {
  id: string;
  projectId: string;
  parentId: string | null;
  kind: TimelineGroupKind;
  name: string;
  sortOrder: number;
  version: number;
};

export type MilestoneDTO = {
  id: string;
  projectId: string;
  title: string;
  onDate: ISODate;
  isFixed: boolean;
  /** W-56: mốc là ngày sự kiện, UI hiện đếm ngược D-n. Không tự là mốc cố định. */
  isEventDay: boolean;
  version: number;
};

export type DependencyDTO = {
  id: string;
  predecessorId: string;
  successorId: string;
  type: DependencyType;
  /** Số ngày làm việc, âm là làm sớm (lead), dương là chờ (lag). */
  lagWorkingDays: number;
  version: number;
};

export type MilestoneConstraintDTO = {
  id: string;
  milestoneId: string;
  taskId: string;
  boundary: "START" | "FINISH";
  relation: "ON_OR_BEFORE" | "ON_OR_AFTER";
  calendarVersionId: string | null;
  version: number;
};

export type MilestoneConstraintInput = {
  id?: string;
  expectedVersion?: number;
  milestoneId: string;
  taskId: string;
  boundary: MilestoneConstraintDTO["boundary"];
  relation: MilestoneConstraintDTO["relation"];
  calendarVersionId?: string | null;
};

export type WorkCalendarDTO = {
  versionId: string;
  effectiveFrom: ISODate;
  /** ISO weekday 1 = Thứ Hai … 7 = Chủ nhật. */
  weekdays: number[];
  exceptions: { date: ISODate; working: boolean; label: string | null }[];
};

export type TimelineConflictKind =
  | "DEADLINE"
  | "FIXED_MILESTONE"
  | "DEPENDENCY"
  | "MISSING_CALENDAR";

export type TimelineConflictDTO = {
  kind: TimelineConflictKind;
  taskId: string | null;
  dependencyId?: string;
  milestoneId?: string;
  /** Câu ngắn tiếng Việt, đã che thông tin nguồn bị giới hạn. */
  message: string;
};

/** Số task đang mở (không DONE/CANCELLED) của một người trong một ngày. Không phải tải chính thức. */
export type OpenTaskCountDTO = {
  userId: string;
  date: ISODate;
  count: number;
};

export type ProjectTimelineDTO = {
  projectId: string;
  asOf: ISODate;
  calendar: WorkCalendarDTO | null;
  groups: TimelineGroupDTO[];
  milestones: MilestoneDTO[];
  milestoneConstraints: MilestoneConstraintDTO[];
  plans: TaskPlanDTO[];
  dependencies: DependencyDTO[];
  conflicts: TimelineConflictDTO[];
  canEditStructure: boolean;
  canEditCalendar: boolean;
};

export type PlanPatch = {
  taskId: string;
  expectedPlanningVersion: number;
  expectedTaskUpdatedAt: string;
  plannedStartOn: ISODate | null;
  plannedEndOn: ISODate | null;
  /** undefined: giữ nhóm hiện tại. */
  groupId?: string | null;
};

export type DependencyInput = {
  id?: string;
  expectedVersion?: number;
  predecessorId: string;
  successorId: string;
  type: DependencyType;
  lagWorkingDays: number;
};

export type GroupInput = {
  id?: string;
  expectedVersion?: number;
  projectId: string;
  parentId: string | null;
  kind: TimelineGroupKind;
  name: string;
};

export type MilestoneInput = {
  id?: string;
  expectedVersion?: number;
  projectId: string;
  title: string;
  onDate: ISODate;
  isFixed: boolean;
  /** W-56: đánh dấu ngày sự kiện. */
  isEventDay: boolean;
  /** Bắt buộc khi đổi ngày của mốc cố định đã có. */
  reason?: string;
};

export type CalendarInput = {
  projectId: string;
  effectiveFrom: ISODate;
  weekdays: number[];
  exceptions: { date: ISODate; working: boolean; label: string | null }[];
};

export type ActionErrorCode = "STALE" | "FORBIDDEN" | "INVALID" | "NOT_FOUND" | "CYCLE" | "UNAVAILABLE" | "PLAN_APPROVAL_REQUIRED";

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ActionErrorCode; message: string; conflicts?: TimelineConflictDTO[] };

export type PlanPreviewDTO = {
  plan: TaskPlanDTO;
  /** Xung đột sau thay đổi, chỉ trong phạm vi người xem được phép thấy. */
  conflicts: TimelineConflictDTO[];
};

// ---------- Tổng quan và Lịch dự án ----------

export type PortfolioStatusFilter = "ON_PROCESS" | "PENDING" | "ALL";
export type PortfolioFocus = "running" | "overdue" | "launch7" | "unassigned";

export type PortfolioFilters = {
  /** Mặc định hôm nay theo giờ VN. */
  asOf?: ISODate;
  from: ISODate;
  to: ISODate;
  team?: string;
  status?: PortfolioStatusFilter;
  q?: string;
  includeForecast?: boolean;
  focus?: PortfolioFocus;
  cursor?: string;
};

export type SourceKind = "PROJECT" | "BIDDING" | "FORECAST";

export type DecisionReasonKind =
  | "MISSING_PLAN"
  | "MISSING_ASSIGNEE"
  | "DEADLINE_CONFLICT"
  | "FIXED_MILESTONE"
  | "NO_ROLE"
  | "UNRECONCILED";

export type DecisionReasonDTO = {
  kind: DecisionReasonKind;
  count: number;
};

export type PortfolioPersonDTO = {
  userId: string;
  name: string;
  avatarUrl: string | null;
  /** Nhãn vai trò hiện có; null hiển thị "Chưa phân công vai trò". */
  roleLabel: string | null;
};

export type PortfolioProgramDTO = {
  /** Khóa ổn định, không lộ id nguồn bị giới hạn. */
  key: string;
  name: string;
  teamLabel: string | null;
  status: string;
  sourceKind: SourceKind;
  workInterval: { start: ISODate; end: ISODate } | null;
  /**
   * W-56: ngày sự kiện dùng cho D-n. Lấy mốc isEventDay sắp tới gần nhất (>= asOf), hết thì mốc
   * isEventDay đã qua gần nhất. Dự án chưa có mốc isEventDay thì dùng ngày thực hiện của Project.
   */
  eventDate: ISODate | null;
  milestones: { onDate: ISODate; title: string; isFixed: boolean; isEventDay: boolean }[];
  people: PortfolioPersonDTO[];
  openTasks: number;
  overdueTasks: number;
  unplannedTasks: number;
  /** Chỉ có khi người xem có quyền VIEW nguồn; dạng /projects/:id?view=gantt. */
  sourceHref: string | null;
  reasons: DecisionReasonDTO[];
};

export type PortfolioOverviewDTO = {
  asOf: ISODate;
  kpis: {
    running: number;
    overdueTasks: number;
    launchingIn7Days: number;
    missingAssignment: number;
  };
  /** Danh sách theo focus đang chọn; mặc định = cần quyết định. */
  focusList: PortfolioProgramDTO[];
  needsDecision: PortfolioProgramDTO[];
  upcoming: PortfolioProgramDTO[];
  teams: { id: string; label: string }[];
  nextCursor?: string | null;
};

export type SchedulePersonDTO = {
  userId: string;
  name: string;
  avatarUrl: string | null;
  counts: { date: ISODate; count: number }[];
  unplanned: number;
};

export type CompanyScheduleDTO = {
  asOf: ISODate;
  range: { from: ISODate; to: ISODate };
  rows: PortfolioProgramDTO[];
  noDate: PortfolioProgramDTO[];
  people: SchedulePersonDTO[];
  teams: { id: string; label: string }[];
  nextCursor?: string | null;
};

/** Backend implement interface này; actor lấy từ session phía server, không nhận từ client. */
// ---------- W-55: template timeline sự kiện, lập lịch ngược ----------

export type EventTemplateKind = "CONFERENCE" | "LAUNCH" | "ROADSHOW" | "GALA" | "ACTIVATION" | "OTHER";

/**
 * Offset là số ngày lịch so với ngày sự kiện (0 = D-day, -45 = T-45, 7 = D+7).
 * Khi áp dụng, ngày rơi vào ngày nghỉ theo lịch làm việc thì lùi về ngày làm việc gần nhất trước đó.
 * Riêng offset 0 giữ đúng ngày sự kiện.
 */
export type TemplateGroupDTO = { key: string; name: string; parentKey: string | null };
export type TemplateTaskDTO = { key: string; title: string; groupKey: string | null; startOffset: number; endOffset: number };
export type TemplateMilestoneDTO = { key: string; title: string; offset: number; isFixed: boolean; isEventDay: boolean };
export type TemplateDependencyDTO = { predecessorKey: string; successorKey: string; type: DependencyType; lagWorkingDays: number };

/** Ai cũng tạo được template. Mặc định riêng người tạo, người tạo chọn chia sẻ cho công ty. */
export type TimelineTemplateSummaryDTO = {
  id: string;
  name: string;
  kind: EventTemplateKind;
  ownerName: string;
  isMine: boolean;
  shared: boolean;
  taskCount: number;
  /** Offset nhỏ nhất và lớn nhất của task, vd. [-45, 7]. */
  span: [number, number] | null;
  /** Người tạo hoặc Admin. */
  canEdit: boolean;
  version: number;
};

export type TimelineTemplateDTO = TimelineTemplateSummaryDTO & {
  groups: TemplateGroupDTO[];
  tasks: TemplateTaskDTO[];
  milestones: TemplateMilestoneDTO[];
  dependencies: TemplateDependencyDTO[];
};

/** Bản nháp tính ngày từ template, chưa tạo gì. */
export type TemplateDraftDTO = {
  templateVersion: number;
  calendarFingerprint: string;
  templateId: string;
  eventDate: ISODate;
  groups: TemplateGroupDTO[];
  tasks: (TemplateTaskDTO & {
    plannedStartOn: ISODate;
    plannedEndOn: ISODate;
    /** Ngày đã bị lùi khỏi ngày nghỉ. */
    shifted: boolean;
    /** Kết thúc trước asOf. UI mặc định bỏ chọn. */
    inPast: boolean;
  })[];
  milestones: (TemplateMilestoneDTO & { onDate: ISODate })[];
  dependencyCount: number;
  /** Tên giai đoạn trùng với nhóm đã có trong dự án thì dùng lại nhóm đó. */
  reusedGroupNames: string[];
};

export type ApplyTemplateInput = {
  projectId: string;
  templateId: string;
  templateVersion: number;
  calendarFingerprint: string;
  requestId: string;
  eventDate: ISODate;
  /** Task được chọn. Mốc và giai đoạn luôn tạo (trừ nhóm trùng tên), phụ thuộc chỉ tạo khi cả hai đầu được chọn. */
  taskKeys: string[];
};

export type SaveTemplateInput = {
  /** Có id: sửa tên, loại, chia sẻ. Không id: lưu dự án projectId thành template mới. */
  id?: string;
  expectedVersion?: number;
  projectId?: string;
  name: string;
  kind: EventTemplateKind;
  shared: boolean;
};

export const EVENT_TEMPLATE_KIND_LABELS: Record<EventTemplateKind, string> = {
  CONFERENCE: "Hội nghị",
  LAUNCH: "Ra mắt sản phẩm",
  ROADSHOW: "Roadshow",
  GALA: "Gala",
  ACTIVATION: "Activation",
  OTHER: "Khác",
};

export interface WorkloadStageAApi {
  getProjectTimeline(input: { projectId: string; from: ISODate; to: ISODate }): Promise<ActionResult<ProjectTimelineDTO>>;
  previewTaskPlan(patch: PlanPatch): Promise<ActionResult<PlanPreviewDTO>>;
  saveTaskPlan(patch: PlanPatch): Promise<ActionResult<PlanPreviewDTO>>;
  saveDependency(input: DependencyInput): Promise<ActionResult<DependencyDTO>>;
  deleteDependency(input: { id: string; expectedVersion: number }): Promise<ActionResult<null>>;
  saveGroup(input: GroupInput): Promise<ActionResult<TimelineGroupDTO>>;
  deleteGroup(input: { id: string; expectedVersion: number }): Promise<ActionResult<null>>;
  saveMilestone(input: MilestoneInput): Promise<ActionResult<MilestoneDTO>>;
  deleteMilestone(input: { id: string; expectedVersion: number; reason?: string }): Promise<ActionResult<null>>;
  saveMilestoneConstraint(input: MilestoneConstraintInput): Promise<ActionResult<MilestoneConstraintDTO>>;
  deleteMilestoneConstraint(input: { id: string; expectedVersion: number }): Promise<ActionResult<null>>;
  saveCalendar(input: CalendarInput): Promise<ActionResult<WorkCalendarDTO>>;
  getPortfolioOverview(filters: PortfolioFilters): Promise<ActionResult<PortfolioOverviewDTO>>;
  getCompanySchedule(filters: PortfolioFilters): Promise<ActionResult<CompanyScheduleDTO>>;
  /** W-55: template người xem thấy được (của mình và đã chia sẻ). */
  listTemplates(): Promise<ActionResult<TimelineTemplateSummaryDTO[]>>;
  previewTemplate(input: { projectId: string; templateId: string; eventDate: ISODate }): Promise<ActionResult<TemplateDraftDTO>>;
  /** Tạo task thật, kế hoạch, nhóm, mốc, phụ thuộc trong một transaction. Quyền tạo task và sửa cấu trúc dự án. */
  applyTemplate(input: ApplyTemplateInput): Promise<ActionResult<{ createdTaskIds: string[] }>>;
  /** Không có id: chụp nhóm, task có lịch, mốc, phụ thuộc của dự án, offset tính từ ngày sự kiện hiện tại. */
  saveTemplate(input: SaveTemplateInput): Promise<ActionResult<TimelineTemplateSummaryDTO>>;
  deleteTemplate(input: { id: string; expectedVersion: number }): Promise<ActionResult<null>>;
}

export const DEPENDENCY_LABELS: Record<DependencyType, { short: string; label: string }> = {
  FS: { short: "Xong → bắt đầu", label: "Việc trước xong thì việc sau mới bắt đầu" },
  SS: { short: "Bắt đầu → bắt đầu", label: "Việc sau bắt đầu sau khi việc trước bắt đầu" },
  FF: { short: "Xong → xong", label: "Việc sau xong sau khi việc trước xong" },
  SF: { short: "Bắt đầu → xong", label: "Việc sau xong sau khi việc trước bắt đầu" },
};

export const DECISION_REASON_LABELS: Record<DecisionReasonKind, string> = {
  MISSING_PLAN: "task chưa có lịch",
  MISSING_ASSIGNEE: "task chưa có người",
  DEADLINE_CONFLICT: "kế hoạch vượt hạn",
  FIXED_MILESTONE: "vướng mốc cố định",
  NO_ROLE: "Chưa phân công vai trò",
  UNRECONCILED: "Chưa đối chiếu nguồn",
};
