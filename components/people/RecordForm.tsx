"use client";

import { useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Save } from "lucide-react";
import { saveEmployeeRecord } from "@/app/actions/employeeRecords";
import { useInteraction } from "@/components/InteractionProvider";
import { DateField } from "@/components/TemporalFields";
import { FIELD_LIMITS, GENDERS } from "@/lib/employeeRecords";

export type RecordValues = {
  fullName: string;
  gender: string;
  /** yyyy-mm-dd */
  dateOfBirth: string;
  idNumber: string;
  phone: string;
  address: string;
  /** yyyy-mm-dd */
  startDate: string;
};

/** Các ô hồ sơ dùng chung cho form tạo mới và form sửa (không gồm họ tên). */
export function RecordFields({ values }: { values?: RecordValues }) {
  return (
    <>
      <DateField label="Ngày sinh" name="dateOfBirth" defaultValue={values?.dateOfBirth} />
      <label className="block">
        <span className="tf-label">Giới tính</span>
        <select name="gender" defaultValue={values?.gender ?? ""} className="tf-field">
          <option value="">Chưa chọn</option>
          {GENDERS.map((gender) => (
            <option key={gender.key} value={gender.key}>
              {gender.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="tf-label">Số CCCD</span>
        <input
          name="idNumber"
          inputMode="numeric"
          maxLength={FIELD_LIMITS.idNumber}
          autoComplete="off"
          defaultValue={values?.idNumber}
          className="tf-field"
        />
      </label>
      <label className="block">
        <span className="tf-label">Số điện thoại</span>
        <input
          name="phone"
          type="tel"
          maxLength={FIELD_LIMITS.phone}
          autoComplete="off"
          defaultValue={values?.phone}
          className="tf-field"
        />
      </label>
      <label className="block sm:col-span-2">
        <span className="tf-label">Địa chỉ</span>
        <textarea
          name="address"
          maxLength={FIELD_LIMITS.address}
          rows={2}
          defaultValue={values?.address}
          className="tf-field resize-y leading-6"
        />
      </label>
      <DateField label="Ngày vào làm" name="startDate" defaultValue={values?.startDate} />
    </>
  );
}

export default function RecordForm({ userId, values }: { userId: string; values: RecordValues }) {
  const router = useRouter();
  const { notify } = useInteraction();
  const [pending, startTransition] = useTransition();

  // Gọi action trực tiếp thay vì qua <form action> để khi báo lỗi các ô đã nhập không bị xoá.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await saveEmployeeRecord({}, formData);
      notify({
        message: result.error ?? result.success ?? "Đã lưu.",
        tone: result.error ? "error" : "success",
      });
      if (!result.error) router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="tf-panel grid gap-4 p-5 sm:grid-cols-2 sm:p-6">
      <input type="hidden" name="userId" value={userId} />
      <label className="block sm:col-span-2">
        <span className="tf-label">Họ tên trên giấy tờ</span>
        <input
          name="fullName"
          required
          maxLength={FIELD_LIMITS.fullName}
          defaultValue={values.fullName}
          className="tf-field"
        />
      </label>
      <RecordFields values={values} />
      <div className="flex justify-end sm:col-span-2">
        <button type="submit" className="tf-button-primary" disabled={pending} aria-busy={pending}>
          {pending ? <span className="tf-spinner" aria-hidden="true" /> : <Save size={16} aria-hidden="true" />}
          {pending ? "Đang lưu…" : "Lưu hồ sơ"}
        </button>
      </div>
    </form>
  );
}
