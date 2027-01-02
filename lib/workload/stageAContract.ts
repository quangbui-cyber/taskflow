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
  /**
   * W-64: chỉ có ở việc có bước, null với việc không có bước và với chính bước.
   * AUTO: ngày cha trải theo các bước có lịch (mặc định khi việc có bước đầu tiên).
   * MANUAL: ngày cha do người sửa tay (lưu lịch thẳng lên việc cha hoặc kéo thanh cha).
   */
  parentDatesMode: ParentDatesMode | null;
  /** W-64: khoảng từ ngày bắt đầu sớm nhất đến ngày kết thúc muộn nhất của các bước có lịch, bỏ bước huỷ. null khi chưa bước nào có lịch. */
  rollupStartOn: ISODate | null;
  rollupEndOn: ISODate | null;
};

export type ParentDatesMode = "AUTO" | "MANUAL";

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
  /** W-63: tóm tắt việc cha và các bước. Gantt xếp việc con ngay dưới việc cha. */
  taskSteps: TaskStepSummaryDTO[];
  /** Thêm, đổi tên, chuyển giai đoạn. Không đổi lịch nên mở cả khi kế hoạch phải qua duyệt. */
  canEditGroups: boolean;
  /** Xoá giai đoạn, sửa mốc, phụ thuộc, template. */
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
  /**
   * W-64, chỉ dùng khi lưu lịch một bước mà việc cha đang MANUAL và lịch bước nằm ngoài khoảng ngày cha.
   * undefined: từ chối với PARENT_RANGE để UI hỏi "Nới khoảng ngày việc cha?".
   * true: lưu bước và nới ngày cha phủ lịch bước. false: lưu bước, giữ ngày cha.
   */
  extendParent?: boolean;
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

export type ActionErrorCode =
  | "STALE"
  | "FORBIDDEN"
  | "INVALID"
  | "NOT_FOUND"
  | "CYCLE"
  | "UNAVAILABLE"
  /** W-64: lịch bước nằm ngoài khoảng ngày của việc cha đang MANUAL. Kèm `data`. */
  | "PARENT_RANGE"
  /** W-64: việc còn phụ thuộc hoặc ràng buộc mốc nên không thêm hoặc gắn bước được. Kèm `blockers`. */
   | "HAS_DEPENDENCIES"
  | "PERIOD_LOCKED"
  | "PLAN_APPROVAL_REQUIRED";

/** W-64: kèm lỗi PARENT_RANGE. Khoảng rollup tính như sau khi lưu bước. */
export type ParentRangeDTO = {
  parentTaskId: string;
  rollupStartOn: ISODate | null;
  rollupEndOn: ISODate | null;
};

export type ActionResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code: ActionErrorCode;
      message: string;
      conflicts?: TimelineConflictDTO[];
      /** Chỉ có khi code = PARENT_RANGE. */
      data?: ParentRangeDTO;
      /** Tên phụ thuộc và mốc cần gỡ trước, khi code = HAS_DEPENDENCIES. */
      blockers?: string[];
    };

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

// ---------- W-63: template việc và các bước của một việc ----------

/**
 * `dueOffset` là số ngày lịch so với ngày neo của việc cha (kết thúc kế hoạch, không có thì hạn cam kết).
 * 0 = H, -5 = H-5. null = bước không có hạn. Ngày rơi vào ngày nghỉ thì lùi về ngày làm việc trước đó.
 */
export type TaskTemplateStepDTO = {
  key: string;
  title: string;
  dueOffset: number | null;
  /** W-64: vai trò phụ trách trong danh mục vai trò công ty. null khi bước không gắn vai trò. */
  roleId: string | null;
  /** Tên để hiện, server điền: tên vai trò trong danh mục, hoặc nhãn chữ cũ (W-63) khi chưa map được vào danh mục. */
  roleLabel: string | null;
};

/** Bước khi lưu template việc. */
export type TaskTemplateStepInput = {
  title: string;
  dueOffset: number | null;
  roleId: string | null;
  /** Tương thích W-63, chỉ mock đọc: roleId null thì map theo tên vào danh mục, không khớp thì giữ làm nhãn cũ. */
  roleLabel?: string | null;
};

/** Quyền như W-55: ai cũng tạo, mặc định riêng tư, người tạo hoặc Admin sửa/xoá. */
export type TaskTemplateSummaryDTO = {
  id: string;
  name: string;
  ownerName: string;
  isMine: boolean;
  shared: boolean;
  canEdit: boolean;
  stepCount: number;
  version: number;
};

export type TaskTemplateDTO = TaskTemplateSummaryDTO & { steps: TaskTemplateStepDTO[] };

export type SubtaskDTO = {
  taskId: string;
  title: string;
  status: string;
  assigneeId: string | null;
  plannedEndOn: ISODate | null;
  dueOn?: ISODate | null;
};

/** Các bước của một việc. Chỉ một cấp: việc đang là bước thì không thêm bước được. */
export type TaskStepsDTO = {
  taskId: string;
  parentTaskId: string | null;
  subtasks: SubtaskDTO[];
  /** Ngày neo tính hạn bước: kết thúc kế hoạch, không có thì hạn cam kết. */
  anchorDate: ISODate | null;
  canEdit: boolean;
};

export type TaskStepSummaryDTO = {
  taskId: string;
  parentTaskId: string | null;
  stepDone: number;
  stepTotal: number;
};

export type ApplyTaskTemplateInput = {
  taskId: string;
  templateId: string;
  templateVersion: number;
  /** Bước được chọn; thêm nối tiếp sau các bước đã có, không xoá bước cũ. */
  stepKeys: string[];
  /** PIC chọn lúc áp theo stepKey. Thiếu hoặc null thì lấy PIC việc cha. */
  assignees: Record<string, string | null>;
};

export type SaveTaskTemplateInput = {
  id?: string;
  expectedVersion?: number;
  name: string;
  shared: boolean;
  steps: TaskTemplateStepInput[];
};

// ---------- W-64: hệ bước trên Gantt và vai trò dự án ----------

export type StepShiftConflictKind = "LOCKED_PERIOD" | "FIXED_MILESTONE";

export type StepShiftConflictDTO = {
  kind: StepShiftConflictKind;
  milestoneId?: string;
  /** Câu ngắn tiếng Việt. */
  message: string;
};

/** Một bước sẽ dời (hoặc đã dời) khi đổi hạn cam kết việc cha. Giữ khoảng cách tương đối so với hạn cũ của cha. */
export type StepShiftDTO = {
  taskId: string;
  title: string;
  assigneeId: string | null;
  from: { plannedStartOn: ISODate | null; plannedEndOn: ISODate | null; dueDate: string | null };
  to: { plannedStartOn: ISODate | null; plannedEndOn: ISODate | null; dueDate: string | null };
  conflicts: StepShiftConflictDTO[];
};

export type StepShiftPreviewDTO = {
  parentTaskId: string;
  /** Timestamp ISO hạn cam kết cũ và mới của việc cha. */
  fromDueDate: string;
  toDueDate: string;
  /** Số ngày lịch dời, âm là kéo sớm. */
  deltaDays: number;
  /** Chỉ bước đang mở và có lịch hoặc hạn. */
  moves: StepShiftDTO[];
  /** Lần dời đổi lịch kế hoạch trong lúc lịch phải qua duyệt: chỉ xem, không xác nhận được. */
  requiresApproval?: boolean;
};

export type ShiftStepsInput = {
  parentTaskId: string;
  /** Hạn cam kết mới của việc cha: timestamp ISO, hoặc YYYY-MM-DD (giữ giờ của hạn cũ). */
  newDueDate: string;
};

/** Danh mục vai trò cố định toàn công ty, Admin quản lý trong Cài đặt. Khác vai trò cân tải (WorkloadSizingRole). */
export type RoleDTO = {
  id: string;
  name: string;
  sortOrder: number;
  active: boolean;
};

export type RoleInput = {
  /** Có id: đổi tên, thứ tự hoặc bật tắt. Không id: thêm vai trò mới cuối danh sách. */
  id?: string;
  name: string;
  /** Vị trí mới (1 là đầu). undefined: giữ vị trí. */
  sortOrder?: number;
  active?: boolean;
};

/** Người giữ một vai trò trong một dự án. userId null: dự án chưa gán người cho vai trò này. */
export type ProjectRoleDTO = {
  roleId: string;
  userId: string | null;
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
  /** W-63: template việc người xem thấy được. */
  listTaskTemplates(): Promise<ActionResult<TaskTemplateSummaryDTO[]>>;
  getTaskTemplate(input: { id: string }): Promise<ActionResult<TaskTemplateDTO>>;
  saveTaskTemplate(input: SaveTaskTemplateInput): Promise<ActionResult<TaskTemplateSummaryDTO>>;
  deleteTaskTemplate(input: { id: string; expectedVersion: number }): Promise<ActionResult<null>>;
  getTaskSteps(input: { taskId: string }): Promise<ActionResult<TaskStepsDTO>>;
  /** Tạo các bước (Task thật, cùng dự án, nhóm của việc cha, chỉ có hạn, chưa có lịch) trong một transaction. */
  applyTaskTemplate(input: ApplyTaskTemplateInput): Promise<ActionResult<TaskStepsDTO>>;
  addSubtask(input: { parentTaskId: string; title: string }): Promise<ActionResult<SubtaskDTO>>;
  /** W-64: bật lại ngày cha tự trải theo bước (AUTO). */
  resetParentDates(input: { taskId: string }): Promise<ActionResult<TaskPlanDTO>>;
  /** W-64: xem trước dời các bước theo hạn cam kết mới của việc cha, chưa ghi gì. */
  previewShiftSteps(input: ShiftStepsInput): Promise<ActionResult<StepShiftPreviewDTO>>;
  /** W-64: đổi hạn cam kết việc cha và dời lịch, hạn các bước đang mở. Mỗi bước dời có revision mới. */
  shiftSteps(input: ShiftStepsInput): Promise<ActionResult<StepShiftPreviewDTO>>;
  /**
   * W-64: gắn việc làm bước của parentTaskId, hoặc gỡ bước ra thành việc thường khi parentTaskId null.
   * Từ chối INVALID khi việc đích là bước, việc đang gắn đã có bước, khác dự án.
   * Từ chối HAS_DEPENDENCIES kèm blockers khi một trong hai bên có phụ thuộc hoặc ràng buộc mốc.
   * Khi gỡ, groupId là giai đoạn mới (null là chưa xếp nhóm), bỏ trống thì giữ giai đoạn cũ.
   * Trả các bước của taskId sau khi đổi.
   */
  setStepParent(input: { taskId: string; parentTaskId: string | null; groupId?: string | null }): Promise<ActionResult<TaskStepsDTO>>;
  /** W-64: danh mục vai trò, gồm cả vai trò đã tắt, theo sortOrder. */
  listRoles(): Promise<ActionResult<RoleDTO[]>>;
  /** W-64: chỉ Admin. */
  saveRole(input: RoleInput): Promise<ActionResult<RoleDTO>>;
  /** W-64: một dòng cho mỗi vai trò đang bật, theo sortOrder. */
  getProjectRoles(input: { projectId: string }): Promise<ActionResult<ProjectRoleDTO[]>>;
  /** W-64: người sửa được dự án. userId phải là thành viên dự án, null để bỏ gán. */
  saveProjectRole(input: { projectId: string; roleId: string; userId: string | null }): Promise<ActionResult<ProjectRoleDTO>>;
}

/** W-64: các hàm mới, nguồn DB trả UNAVAILABLE cho tới wl-51. */
export const W64_API_KEYS = [
  "resetParentDates",
  "previewShiftSteps",
  "shiftSteps",
  "setStepParent",
  "listRoles",
  "saveRole",
  "getProjectRoles",
  "saveProjectRole",
] as const satisfies readonly (keyof WorkloadStageAApi)[];

export type W64ApiKey = (typeof W64_API_KEYS)[number];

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
