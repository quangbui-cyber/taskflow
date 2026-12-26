"use client";

import ActionForm from "@/components/CostFlowActionForm";
import type { Finance } from "@/components/CostFlowPanel";
import { Select } from "@/components/ui/Field";
import { Drawer } from "@/components/costflow/ui/Drawer";

function PersonSelect({
  finance,
  name,
  label,
  defaultValue,
}: {
  finance: Finance;
  name: string;
  label: string;
  defaultValue?: string;
}) {
  return (
    <Select name={name} label={label} required defaultValue={defaultValue}>
      <option value="">Chọn người xử lý</option>
      {finance.users.map(person => (
        <option key={person.id} value={person.id}>
          {person.name}
        </option>
      ))}
    </Select>
  );
}

export function CostFlowSettingsForm({
  finance,
  onSuccess,
}: {
  finance: Finance;
  onSuccess?: () => void;
}) {
  return (
    <ActionForm
      finance={finance}
      command="CONFIGURE"
      label="Lưu phân công"
      onSuccess={onSuccess}
    >
      <PersonSelect
        finance={finance}
        label="Kế toán"
        name="accountantId"
        defaultValue={finance.data.config.accountantId}
      />
      <PersonSelect
        finance={finance}
        label="CEO"
        name="ceoId"
        defaultValue={finance.data.config.ceoId}
      />
      <PersonSelect
        finance={finance}
        label="Quản lý phụ trách project (đóng/mở tài chính)"
        name="managerId"
        defaultValue={finance.data.config.managerId}
      />
      <fieldset className="space-y-2 rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface-hover)] p-3.5">
        <legend className="px-1.5 text-sm font-semibold text-[var(--cf-ink)]">
          Operations theo dõi thanh toán NCC
        </legend>
        <p className="text-xs leading-relaxed text-[var(--cf-ink-secondary)]">
          Chỉ thành viên đang hoạt động của Project. Phân công này không cấp quyền DD, Kế toán, xác nhận tiền hoặc đóng tài chính.
        </p>
        <div className="divide-y divide-[var(--cf-border)]">
          {finance.project.members.map(member => {
            const person = finance.users.find(item => item.id === member.userId);
            if (!person) return null;
            return (
              <label
                key={person.id}
                className="flex min-h-11 cursor-pointer items-center gap-2.5 py-1.5 text-sm text-[var(--cf-ink)]"
              >
                <input
                  type="checkbox"
                  name="operationUserIds"
                  value={person.id}
                  defaultChecked={(finance.data.config.operationUserIds ?? []).includes(person.id)}
                  className="h-4 w-4 rounded border-[var(--cf-border-strong)]"
                />
                <span>{person.name}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <p className="text-xs leading-relaxed text-[var(--cf-ink-muted)]">
        Bước Quản lý khi trình IC/hồ sơ chi lấy theo quản lý trực tiếp của người lập.
      </p>
    </ActionForm>
  );
}

export default function CostFlowSettingsDrawer({
  open,
  onClose,
  finance,
}: {
  open: boolean;
  onClose: () => void;
  finance: Finance;
}) {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Phân công tài chính"
      description="Thiết lập Kế toán, CEO, Quản lý đóng/mở tài chính và Operations theo dõi thanh toán NCC."
      size="md"
    >
      <CostFlowSettingsForm finance={finance} onSuccess={onClose} />
    </Drawer>
  );
}
