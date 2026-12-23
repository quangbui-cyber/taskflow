"use client";

import {
  startTransition,
  useActionState,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarRange, ChevronDown, LayoutTemplate, ListChecks, Plus, X } from "lucide-react";
import { createTask, type ActionState } from "@/app/actions/tasks";
import {
  addSubtaskAction,
  applyTaskTemplateAction,
  getTaskTemplateAction,
  listTaskTemplatesAction,
  saveTaskPlanAction,
} from "@/app/actions/workloadTimeline";
import { PRIORITIES, STATUSES, type MemberDTO } from "@/lib/types";
import DeadlineField from "@/components/DeadlineField";
import { DateField } from "@/components/TemporalFields";
import UserPicker from "@/components/UserPicker";
import TaskAttributeSelect from "@/components/TaskAttributeSelect";
import { useInteraction } from "@/components/InteractionProvider";
import TaskAttachmentPicker from "@/components/TaskAttachmentPicker";
import DetectedLinks from "@/components/DetectedLinks";
import GroupedProjectPicker from "@/components/GroupedProjectPicker";
import type { PickerProject, PickerCrmTargets } from "@/lib/projectPickerGroups";
import type { WorkOwner } from "@/lib/workOwner";
import type { TaskTemplateDTO, TaskTemplateSummaryDTO, TimelineGroupDTO } from "@/lib/workload/stageAContract";
import { formatDayMonth, isoToDateVN, stepOffsetLabel } from "@/lib/workload/timelineDates";
import { MAX_TASK_CREATION_FILE_SIZE } from "@/lib/taskCreationFiles";
import { formatProjectFileSize } from "@/lib/projectFiles";

// Same breakpoint where the board switches to three columns side by side.
const DESKTOP_QUERY = "(min-width: 768px)";
const STATUS_DOTS: Record<string, string> = {
  TODO: "bg-amber-500",
  IN_PROGRESS: "bg-blue-500",
  DONE: "bg-emerald-500",
};
const PRIORITY_DOTS: Record<string, string> = {
  LOW: "bg-emerald-500",
  MEDIUM: "bg-orange-500",
  HIGH: "bg-red-500",
};

function subscribeToDesktop(onChange: () => void) {
  const media = window.matchMedia(DESKTOP_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function useIsDesktop() {
  return useSyncExternalStore(
    subscribeToDesktop,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => false
  );
}

export default function NewTaskInline({
  projectId,
  owner,
  projects = [],
  crmTargets = {},
  projectMembers,
  groups,
  workloadEnabled = false,
  triggerLabel = "Thêm task",
  status,
  members,
  defaultOpen = false,
}: {
  projectId?: string;
  owner?: WorkOwner;
  projects?: PickerProject[];
  crmTargets?: PickerCrmTargets;
  projectMembers?: Record<string, MemberDTO[]>;
  /** Phase 18: danh sách giai đoạn/mảng Gantt của dự án (khi bật Điều phối). */
  groups?: TimelineGroupDTO[];
  /** Phase 18: hiển thị thêm khối Kế hoạch (Gantt) và Các bước (W-63) khi tạo task cho dự án. */
  workloadEnabled?: boolean;
  triggerLabel?: string;
  status: string;
  members: MemberDTO[];
  defaultOpen?: boolean;
}) {
  const router = useRouter();
  const { notify } = useInteraction();
  const isDesktop = useIsDesktop();
  const headingId = useId();
  const ownerLabelId = useId();
  const fixedKind = owner?.kind ?? "PROJECT";
  const fixedId = owner?.id ?? projectId;
  const [selectedOwner, setSelectedOwner] = useState<WorkOwner | null>(() => fixedId ? { kind: fixedKind, id: fixedId } : null);
  const [editing, setEditing] = useState(defaultOpen);
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [briefFiles, setBriefFiles] = useState<File[]>([]);
  const [resultFiles, setResultFiles] = useState<File[]>([]);
  // The draft lives here rather than in the inputs, because crossing the
  // desktop breakpoint swaps the dialog and inline form and remounts them.
  const [title, setTitle] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [taskStatus, setTaskStatus] = useState(status);
  const [priority, setPriority] = useState("MEDIUM");
  const [startDate, setStartDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [plannedStart, setPlannedStart] = useState("");
  const [plannedEnd, setPlannedEnd] = useState("");
  const [groupId, setGroupId] = useState("");
  const [manualSteps, setManualSteps] = useState<string[]>([]);
  const [stepDraft, setStepDraft] = useState("");
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [taskTemplates, setTaskTemplates] = useState<TaskTemplateSummaryDTO[] | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<TaskTemplateDTO | null>(null);
  const [selectedStepKeys, setSelectedStepKeys] = useState<Set<string>>(() => new Set());
  const [description, setDescription] = useState("");
  const [result, setResult] = useState("");
  const [deliverableOpen, setDeliverableOpen] = useState(false);
  const showWorkloadFields = Boolean(workloadEnabled && selectedOwner?.kind === "PROJECT");
  const resetDraft = useCallback(() => {
    setSelectedOwner(fixedId ? { kind: fixedKind, id: fixedId } : null);
    setTitle("");
    setAssigneeId("");
    setTaskStatus(status);
    setPriority("MEDIUM");
    setStartDate("");
    setDueDate("");
    setPlannedStart("");
    setPlannedEnd("");
    setGroupId("");
    setManualSteps([]);
    setStepDraft("");
    setTemplatePickerOpen(false);
    setSelectedTemplate(null);
    setSelectedStepKeys(new Set());
    setDescription("");
    setResult("");
    setDeliverableOpen(false);
    setBriefFiles([]);
    setResultFiles([]);
  }, [status, fixedKind, fixedId]);
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    async (prev, formData) => {
      if ((plannedStart === "") !== (plannedEnd === "")) {
        const error = "Kế hoạch cần cả ngày bắt đầu và ngày kết thúc.";
        notify({ message: error, tone: "error" });
        return { error };
      }
      if (plannedStart && plannedEnd && plannedStart > plannedEnd) {
        const error = "Ngày kết thúc kế hoạch phải từ ngày bắt đầu trở đi.";
        notify({ message: error, tone: "error" });
        return { error };
      }
      const startDate = String(formData.get("startDate") ?? "");
      const dueDate = String(formData.get("dueDate") ?? "");
      if (startDate) formData.set("startDate", new Date(startDate).toISOString());
      if (dueDate) formData.set("dueDate", new Date(dueDate).toISOString());
      for (const file of briefFiles) formData.append("briefFiles", file);
      for (const file of resultFiles) formData.append("resultFiles", file);

      let result: ActionState;
      try {
        result = await createTask(prev, formData);
      } catch {
        result = { error: "Không thể tạo task. Vui lòng thử lại." };
      }
      if (result.error) {
        notify({ message: result.error, tone: "error" });
      } else {
        const warnings: string[] = [];
        if (result.taskId && showWorkloadFields && selectedOwner?.kind === "PROJECT") {
          const pid = selectedOwner.id;
          if (plannedStart || plannedEnd || groupId) {
            const planRes = await saveTaskPlanAction(pid, {
              taskId: result.taskId,
              expectedPlanningVersion: 0,
              plannedStartOn: plannedStart || null,
              plannedEndOn: plannedEnd || null,
              groupId: groupId || null,
            });
            if (!planRes.ok) warnings.push(`lịch kế hoạch (${planRes.message})`);
          }
          if (selectedTemplate && selectedStepKeys.size > 0) {
            const tplRes = await applyTaskTemplateAction(pid, {
              taskId: result.taskId,
              templateId: selectedTemplate.id,
              templateVersion: selectedTemplate.version,
              stepKeys: [...selectedStepKeys],
              assignees: {},
            });
            if (!tplRes.ok) warnings.push(`template bước (${tplRes.message})`);
          }
          const extraSteps = stepDraft.trim() ? [...manualSteps, stepDraft.trim()] : manualSteps;
          for (const stepTitle of extraSteps) {
            const stepRes = await addSubtaskAction(pid, result.taskId, stepTitle);
            if (!stepRes.ok) {
              warnings.push(`bước "${stepTitle}"`);
              break;
            }
          }
          router.refresh();
        }
        resetDraft();
        setEditing(false);
        if (warnings.length) {
          notify({ message: `Đã tạo task, nhưng chưa lưu được: ${warnings.join(", ")}.`, tone: "error" });
        } else {
          notify({ message: "Đã tạo task.", tone: "success" });
        }
      }
      return result;
    },
    {}
  );
  const totalFileSize = [...briefFiles, ...resultFiles].reduce((size, file) => size + file.size, 0);

  const closeEditor = useCallback(() => {
    if (pending) return;
    resetDraft();
    setEditing(false);
  }, [pending, resetDraft]);

  // In the dialog, a stray Escape or backdrop click should not throw away
  // anything already filled in or picked, so those only close an empty draft.
  const hasDraft =
    Boolean(!fixedId && selectedOwner) ||
    [title, description, result].some((value) => value.trim()) ||
    Boolean(assigneeId) ||
    taskStatus !== status ||
    priority !== "MEDIUM" ||
    Boolean(startDate) ||
    Boolean(dueDate) ||
    Boolean(plannedStart) ||
    Boolean(plannedEnd) ||
    Boolean(groupId) ||
    manualSteps.length > 0 ||
    Boolean(stepDraft.trim()) ||
    Boolean(selectedTemplate) ||
    briefFiles.length > 0 ||
    resultFiles.length > 0;

  const requestClose = useCallback(() => {
    if (isDesktop && hasDraft) return;
    closeEditor();
  }, [isDesktop, hasDraft, closeEditor]);

  function selectFiles(kind: "BRIEF" | "RESULT", files: File[]) {
    const empty = files.find((file) => file.size === 0);
    if (empty) {
      notify({ message: `Tệp “${empty.name}” không có nội dung.`, tone: "error" });
      return;
    }
    const otherFiles = kind === "BRIEF" ? resultFiles : briefFiles;
    const total = [...files, ...otherFiles].reduce((size, file) => size + file.size, 0);
    if (total > MAX_TASK_CREATION_FILE_SIZE) {
      notify({ message: "Tổng dung lượng tệp đính kèm khi tạo task tối đa 4 MB.", tone: "error" });
      return;
    }
    if (kind === "BRIEF") setBriefFiles(files);
    else setResultFiles(files);
  }
  const selectableMembers = selectedOwner?.kind === "PROJECT" && projectMembers ? projectMembers[selectedOwner.id] ?? [] : members;
  const memberOptions = selectableMembers.map((member) => ({
    id: member.userId,
    name: member.user.name,
    email: member.user.email,
    avatarUrl: member.user.avatarUrl,
  }));

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing, isDesktop]);

  useEffect(() => {
    if (!editing || pending) return;

    function closeOnOutsideClick(event: PointerEvent) {
      const target = event.target as Node;
      const targetElement =
        target instanceof Element ? target : target.parentElement;

      if (
        formRef.current?.contains(target) ||
        targetElement?.closest("[data-floating-layer]")
      ) {
        return;
      }
      requestClose();
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !document.querySelector('[data-floating-layer][data-open="true"]')
      ) {
        requestClose();
      }
    }

    document.addEventListener("pointerdown", closeOnOutsideClick, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [editing, pending, requestClose]);

  if (!editing) {
    return (
      <button
        onClick={() => setEditing(true)}
        className="flex w-full items-center gap-2 rounded-[7px] px-2 py-2 text-left text-sm text-zinc-500 transition-colors hover:bg-white hover:text-brand-700"
      >
        <Plus size={16} strokeWidth={1.8} aria-hidden="true" />
        {triggerLabel}
      </button>
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!selectedOwner) {
      notify({ message: "Chọn dự án, Cơ hội hoặc khách hàng.", tone: "error" });
      return;
    }
    // Dispatch manually so validation errors do not reset the draft.
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  }

  const hiddenFields = (
    <>
      {selectedOwner?.kind === "PROJECT" && <input type="hidden" name="projectId" value={selectedOwner.id} />}
      <input type="hidden" name="ownerKind" value={selectedOwner?.kind ?? ""} />
      <input type="hidden" name="ownerId" value={selectedOwner?.id ?? ""} />
      <input type="hidden" name="status" value={taskStatus} />
    </>
  );

  const ownerField = !fixedId && <div>
    <span id={ownerLabelId} className="text-xs font-semibold text-zinc-500">Nơi sở hữu công việc</span>
    <div className="mt-1"><GroupedProjectPicker ownerMode projects={projects} opportunities={crmTargets.opportunities} clients={crmTargets.clients} value={selectedOwner} onChange={(next) => { setSelectedOwner(next); setAssigneeId(""); }} disabled={pending} labelId={ownerLabelId} /></div>
  </div>;

  const titleField = (
    <label className="block">
      <span className="text-xs font-medium text-zinc-500">Tên task</span>
      <input
        ref={inputRef}
        name="title"
        type="text"
        required
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Nhập tên task..."
        className={`tf-field mt-1 bg-white ${isDesktop ? "!text-base font-medium" : ""}`}
      />
    </label>
  );

  const assigneeField = (
    <label className="block">
      <span className="text-xs font-medium text-zinc-500">Người làm</span>
      <UserPicker
        name="assigneeId"
        value={assigneeId}
        onChange={setAssigneeId}
        options={memberOptions}
        placeholder="Chưa gán"
        emptyLabel="Chưa gán"
        ariaLabel="Người làm"
        className="mt-1"
        menuPlacement={isDesktop ? "bottom" : "top"}
      />
    </label>
  );

  const priorityField = (
    <TaskAttributeSelect
      name="priority"
      label="Ưu tiên"
      value={priority}
      onChange={setPriority}
      options={PRIORITIES}
      dotClasses={PRIORITY_DOTS}
    />
  );

  const statusField = (
    <TaskAttributeSelect
      label="Trạng thái"
      value={taskStatus}
      onChange={setTaskStatus}
      options={STATUSES}
      dotClasses={STATUS_DOTS}
    />
  );

  const deadlineField = (
    <DeadlineField
      name="dueDate"
      startName="startDate"
      defaultValue={dueDate}
      defaultStartValue={startDate}
      onChange={setDueDate}
      onStartChange={setStartDate}
      compact
    />
  );

  const descriptionField = (
    <label className="block">
      <span className="text-xs font-medium text-zinc-500">Mô tả</span>
      <textarea
        name="description"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        rows={isDesktop ? 9 : 3}
        placeholder="Mô tả công việc..."
        className="tf-field mt-1 resize-y"
      />
    </label>
  );

  const briefPicker = (
    <TaskAttachmentPicker
      label="Đính kèm tệp giao việc"
      files={briefFiles}
      onChange={(files) => selectFiles("BRIEF", files)}
      disabled={pending || !selectedOwner}
    />
  );

  const resultField = (
    <div>
      <label className="block">
        <span className="text-xs font-medium text-zinc-500">
          Kết quả công việc
        </span>
        <textarea
          name="result"
          value={result}
          onChange={(event) => setResult(event.target.value)}
          rows={isDesktop ? 5 : 3}
          placeholder="Nội dung đã hoàn thành hoặc bàn giao..."
          className="tf-field mt-1 resize-y"
        />
      </label>
      <DetectedLinks text={result} />
    </div>
  );

  const resultPicker = (
    <TaskAttachmentPicker
      label="Đính kèm tệp kết quả"
      files={resultFiles}
      onChange={(files) => selectFiles("RESULT", files)}
      disabled={pending}
    />
  );

  const dueIso = dueDate ? isoToDateVN(new Date(dueDate).toISOString()) : null;
  const planOverDue = Boolean(dueIso && plannedEnd && plannedEnd > dueIso);
  const totalDraftSteps = selectedStepKeys.size + manualSteps.length;

  function openTemplatePicker() {
    setTemplatePickerOpen((open) => {
      const next = !open;
      if (next && taskTemplates === null) {
        listTaskTemplatesAction().then((res) => {
          if (res.ok) setTaskTemplates(res.data);
          else setTaskTemplates([]);
        });
      }
      return next;
    });
  }

  function pickTaskTemplate(id: string) {
    if (selectedTemplate?.id === id) {
      setSelectedTemplate(null);
      setSelectedStepKeys(new Set());
      return;
    }
    getTaskTemplateAction(id).then((res) => {
      if (!res.ok) {
        notify({ message: res.message, tone: "error" });
        return;
      }
      setSelectedTemplate(res.data);
      setSelectedStepKeys(new Set(res.data.steps.map((step) => step.key)));
    });
  }

  function addManualStep() {
    const text = stepDraft.trim();
    if (!text) return;
    setManualSteps((current) => [...current, text]);
    setStepDraft("");
  }

  const planFields = showWorkloadFields && (
    <section className="space-y-2.5 border-t border-zinc-200 pt-3.5" aria-label="Kế hoạch Gantt">
      <div className="flex items-center gap-1.5">
        <CalendarRange size={14} className="text-zinc-400" aria-hidden="true" />
        <span className="text-xs font-medium text-zinc-500">Kế hoạch (Gantt)</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <DateField
          hideLabel
          compact
          ariaLabel="Bắt đầu kế hoạch"
          placeholder="Bắt đầu"
          value={plannedStart}
          disabled={pending}
          onChange={(nextStart) => {
            setPlannedStart(nextStart);
            if (!plannedEnd || (nextStart && nextStart > plannedEnd)) setPlannedEnd(nextStart);
          }}
        />
        <DateField
          hideLabel
          compact
          ariaLabel="Kết thúc kế hoạch"
          placeholder="Kết thúc"
          value={plannedEnd}
          minDate={plannedStart || undefined}
          disabled={pending}
          invalid={planOverDue}
          onChange={setPlannedEnd}
        />
      </div>
      {groups && groups.length > 0 && (
        <select
          value={groupId}
          disabled={pending}
          onChange={(event) => setGroupId(event.target.value)}
          className="tf-field !min-h-9 bg-white !px-2 text-sm"
          aria-label="Giai đoạn hoặc mảng"
        >
          <option value="">Chưa xếp nhóm</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.parentId ? "— " : ""}
              {group.name}
            </option>
          ))}
        </select>
      )}
      {planOverDue && dueIso && (
        <p className="flex items-start gap-1.5 text-xs font-medium text-red-600">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          Kế hoạch kết thúc sau hạn cam kết {formatDayMonth(dueIso)}
        </p>
      )}
    </section>
  );

  const stepsSection = showWorkloadFields && (
    <section className="rounded-[8px] border border-zinc-200 bg-white p-3.5" aria-label="Các bước">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ListChecks size={15} className="text-zinc-400" aria-hidden="true" />
          <span className="text-xs font-semibold text-zinc-700">Các bước</span>
          {totalDraftSteps > 0 && <span className="text-xs tabular-nums text-zinc-400">{totalDraftSteps}</span>}
        </div>
        <button
          type="button"
          onClick={openTemplatePicker}
          className={`inline-flex items-center gap-1.5 rounded-[7px] border px-2 py-1 text-xs font-medium transition-colors ${
            templatePickerOpen || selectedTemplate
              ? "border-brand-300 bg-brand-50/70 text-brand-700"
              : "border-zinc-200 text-zinc-600 hover:border-brand-300 hover:text-brand-700"
          }`}
        >
          <LayoutTemplate size={13} aria-hidden="true" />
          {selectedTemplate ? selectedTemplate.name : "Template việc"}
        </button>
      </div>

      {templatePickerOpen && (
        <div className="mb-2.5 space-y-2 rounded-[8px] bg-zinc-50 p-2.5">
          {taskTemplates === null ? (
            <p className="py-1 text-xs text-zinc-400">Đang tải template…</p>
          ) : taskTemplates.length === 0 ? (
            <p className="py-1 text-xs text-zinc-400">Chưa có template việc nào.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {taskTemplates.map((tpl) => {
                const active = selectedTemplate?.id === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => pickTaskTemplate(tpl.id)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? "border-brand-400 bg-white text-brand-800 shadow-sm"
                        : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300"
                    }`}
                  >
                    {tpl.name}
                    <span className="tabular-nums text-zinc-400">{tpl.stepCount}</span>
                  </button>
                );
              })}
            </div>
          )}
          {selectedTemplate && (
            <ul className="space-y-0.5 rounded-[8px] bg-white p-1.5 ring-1 ring-zinc-200">
              {selectedTemplate.steps.map((step) => (
                <li key={step.key}>
                  <label className="flex min-h-7 cursor-pointer items-center gap-2 rounded-[6px] px-1.5 text-xs hover:bg-zinc-50">
                    <input
                      type="checkbox"
                      checked={selectedStepKeys.has(step.key)}
                      onChange={(event) =>
                        setSelectedStepKeys((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(step.key);
                          else next.delete(step.key);
                          return next;
                        })
                      }
                      className="h-3.5 w-3.5 shrink-0 accent-brand-500"
                    />
                    <span className="min-w-0 flex-1 truncate text-zinc-800">{step.title}</span>
                    {step.roleLabel && <span className="shrink-0 text-[11px] text-zinc-400">{step.roleLabel}</span>}
                    {step.dueOffset !== null && (
                      <span className="w-9 shrink-0 text-right tabular-nums text-[11px] text-zinc-400">
                        {stepOffsetLabel(step.dueOffset)}
                      </span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {manualSteps.length > 0 && (
        <ul className="mb-1.5 space-y-1">
          {manualSteps.map((step, index) => (
            <li key={`${step}-${index}`} className="flex items-center gap-2 rounded-[6px] px-1.5 py-1 text-sm text-zinc-800 hover:bg-zinc-50">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-300" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{step}</span>
              <button
                type="button"
                onClick={() => setManualSteps((current) => current.filter((_, i) => i !== index))}
                className="rounded p-0.5 text-zinc-400 hover:text-red-600"
                aria-label={`Bỏ bước ${step}`}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-2 px-1">
        <Plus size={15} className="shrink-0 text-zinc-300" aria-hidden="true" />
        <input
          type="text"
          value={stepDraft}
          onChange={(event) => setStepDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addManualStep();
            }
          }}
          placeholder="Thêm bước (Enter để thêm tiếp)..."
          aria-label="Thêm bước"
          className="min-h-8 min-w-0 flex-1 bg-transparent text-sm text-zinc-800 outline-none placeholder:text-zinc-400"
        />
        {stepDraft.trim() && (
          <button
            type="button"
            onClick={addManualStep}
            className="rounded-[6px] px-2 py-1 text-xs font-medium text-brand-700 hover:bg-brand-50"
          >
            Thêm
          </button>
        )}
      </div>
    </section>
  );

  const deliverableFields = (
    <details
      className="group rounded-[8px] border border-zinc-200 bg-zinc-50/60"
      open={deliverableOpen}
      onToggle={(event) => setDeliverableOpen(event.currentTarget.open)}
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 text-sm font-medium text-zinc-700 marker:content-none">
        <span>Kết quả ban đầu</span>
        <span className="text-xs font-normal text-zinc-400 group-open:hidden">
          Không bắt buộc
        </span>
        <ChevronDown
          size={15}
          className="hidden text-zinc-400 transition-transform group-open:block group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t border-zinc-200 px-3 pb-3 pt-3">
        {resultField}
        {resultPicker}
      </div>
    </details>
  );

  const fileNote =
    totalFileSize > 0 ? (
      <p className="text-xs text-zinc-500">Đã chọn {formatProjectFileSize(totalFileSize)} / 4 MB</p>
    ) : null;

  const errorMessage = state.error && (
    <p role="alert" className="text-xs text-red-600">{state.error}</p>
  );

  const submitButton = (
    <button
      type="submit"
      disabled={pending || !selectedOwner}
      className={`tf-button-primary ${isDesktop ? "" : "!min-h-8 !px-3 !py-1 text-xs"}`}
      aria-busy={pending}
    >
      {pending && <span className="tf-spinner" aria-hidden="true" />}
      {pending ? "Đang thêm..." : "Tạo task"}
    </button>
  );

  const cancelButton = (
    <button
      type="button"
      onClick={closeEditor}
      className={`tf-button-secondary ${isDesktop ? "" : "!min-h-8 !px-3 !py-1 text-xs"}`}
    >
      Huỷ
    </button>
  );

  if (isDesktop) {
    return createPortal(
      <div className="tf-overlay-enter fixed inset-0 z-40 flex items-center justify-center bg-zinc-950/35 p-6 backdrop-blur-[2px]">
        <form
          ref={formRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={headingId}
          onSubmit={submit}
          className="tf-modal-enter max-h-full w-full max-w-4xl overflow-y-auto rounded-[10px] border border-zinc-200 bg-white shadow-xl"
        >
          {/* A fieldset can't shrink as a flex box, so the whole dialog
              scrolls and the header and buttons stay pinned with sticky. */}
          <fieldset disabled={pending} className="min-w-0 border-0 p-0">
            {hiddenFields}
            <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-zinc-200 bg-white px-6 py-4">
              <div>
                <h2 id={headingId} className="text-base font-semibold text-zinc-900">
                  Tạo task mới
                </h2>
              </div>
              <button
                type="button"
                onClick={closeEditor}
                className="tf-icon-button shrink-0"
                aria-label="Đóng"
                title="Đóng"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_17rem] gap-6 px-6 py-5">
              <div className="min-w-0 space-y-4">
                {ownerField}
                {titleField}
                <div>
                  {descriptionField}
                  {briefPicker}
                </div>
                {stepsSection}
                {deliverableFields}
              </div>

              <aside className="h-fit space-y-4 rounded-[8px] border border-zinc-200 bg-zinc-50/70 p-4">
                {assigneeField}
                {statusField}
                {priorityField}
                {deadlineField}
                {planFields}
              </aside>
            </div>

            <div className="sticky bottom-0 z-10 flex items-center justify-between gap-4 border-t border-zinc-200 bg-white px-6 py-3">
              <div className="min-w-0 space-y-1">
                {errorMessage}
                {fileNote}
              </div>
              <div className="flex shrink-0 gap-2">
                {cancelButton}
                {submitButton}
              </div>
            </div>
          </fieldset>
        </form>
      </div>,
      document.body
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      className="space-y-3 rounded-[8px] border border-zinc-200 bg-white p-3 shadow-sm"
    >
      <fieldset disabled={pending} className="min-w-0 space-y-3 border-0 p-0">
        {hiddenFields}
        {ownerField}
        {titleField}

        {assigneeField}
        <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
          {statusField}
          {priorityField}
        </div>

        <div>{deadlineField}</div>
        {planFields}

        {descriptionField}
        {briefPicker}
        {stepsSection}
        {deliverableFields}
        {fileNote}

        {errorMessage}
        <div className="flex gap-2">
          {submitButton}
          {cancelButton}
        </div>
      </fieldset>
    </form>
  );
}
