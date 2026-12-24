"use server";

import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { BIRTHDAY_TEST_EMAIL, buildBirthdayEmail } from "@/lib/birthdayEmail";
import { isEmailConfigured, sendEmail } from "@/lib/email";
import { passwordLengthError } from "@/lib/password";
import { prisma } from "@/lib/prisma";
import {
  FIELD_LIMITS,
  GENDERS,
  birthdayFromDateOfBirth,
  canManageHr,
  newEmployeeRole,
  normalizeIdNumber,
  normalizePersonName,
  normalizePhone,
  parseHrDate,
} from "@/lib/employeeRecords";

export type EmployeeRecordState = { error?: string; success?: string; userId?: string };

const genderKeys = new Set<string>(GENDERS.map((gender) => gender.key));

type RecordFields = {
  fullName: string;
  gender: string | null;
  idNumber: string | null;
  phone: string | null;
  address: string | null;
  dateOfBirth: Date | null;
  startDate: Date | null;
};

/** Đọc và kiểm tra các ô hồ sơ nhân sự trong form (dùng cho cả sửa và tạo mới). */
function parseRecordFields(formData: FormData): RecordFields | { error: string } {
  const fullName = normalizePersonName(formData.get("fullName"));
  const gender = String(formData.get("gender") ?? "");
  const idNumber = normalizeIdNumber(formData.get("idNumber"));
  const phone = normalizePhone(formData.get("phone"));
  const address = String(formData.get("address") ?? "").normalize("NFC").trim();
  const dobText = String(formData.get("dateOfBirth") ?? "");
  const startText = String(formData.get("startDate") ?? "");
  const dateOfBirth = dobText ? parseHrDate(dobText) : null;
  const startDate = startText ? parseHrDate(startText) : null;

  if (!fullName) return { error: "Hãy nhập họ tên." };
  if (fullName.length > FIELD_LIMITS.fullName) return { error: "Họ tên quá dài." };
  if (gender && !genderKeys.has(gender)) return { error: "Giới tính không hợp lệ." };
  if (dobText && !dateOfBirth) return { error: "Ngày sinh không hợp lệ." };
  if (startText && !startDate) return { error: "Ngày bắt đầu làm việc không hợp lệ." };
  if (idNumber.length > FIELD_LIMITS.idNumber) return { error: "Số CCCD quá dài." };
  if (phone.length > FIELD_LIMITS.phone) return { error: "Số điện thoại quá dài." };
  if (address.length > FIELD_LIMITS.address) return { error: "Địa chỉ quá dài." };

  return {
    fullName,
    gender: gender || null,
    idNumber: idNumber || null,
    phone: phone || null,
    address: address || null,
    dateOfBirth,
    startDate,
  };
}

/** HR/Admin lưu hồ sơ nhân sự, kể cả của người đã bị khoá tài khoản. */
export async function saveEmployeeRecord(
  _previous: EmployeeRecordState,
  formData: FormData
): Promise<EmployeeRecordState> {
  const user = await requireUser();
  if (!canManageHr(user)) return { error: "Bạn không có quyền sửa hồ sơ nhân sự." };

  const userId = String(formData.get("userId") ?? "");
  const fields = parseRecordFields(formData);
  if ("error" in fields) return fields;
  const { dateOfBirth } = fields;

  const target = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: { id: true },
  });
  if (!target) return { error: "Không tìm thấy nhân sự." };

  const data = { ...fields, updatedById: user.id };
  await prisma.$transaction([
    prisma.employeeRecord.upsert({
      where: { userId: target.id },
      create: { userId: target.id, ...data },
      update: data,
    }),
    // Hồ sơ nhân sự là nguồn chính của ngày sinh.
    ...(dateOfBirth
      ? [
          prisma.user.update({
            where: { id: target.id },
            data: { birthday: birthdayFromDateOfBirth(dateOfBirth) },
          }),
        ]
      : []),
  ]);

  revalidatePath("/hr");
  revalidatePath("/");
  return { success: "Đã lưu hồ sơ nhân sự." };
}

/** HR/Admin tạo nhân sự mới: một tài khoản đăng nhập kèm hồ sơ. */
export async function createEmployee(
  _previous: EmployeeRecordState,
  formData: FormData
): Promise<EmployeeRecordState> {
  const user = await requireUser();
  if (!canManageHr(user)) return { error: "Bạn không có quyền tạo nhân sự." };

  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase();
  const password = String(formData.get("password") ?? "");
  const fields = parseRecordFields(formData);
  if ("error" in fields) return fields;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) {
    return { error: "Hãy nhập email hợp lệ." };
  }
  const passwordError = passwordLengthError(password);
  if (passwordError) return { error: passwordError };

  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    return { error: "Email này đã tồn tại." };
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const created = await prisma.user.create({
    data: {
      name: fields.fullName,
      email,
      passwordHash,
      role: newEmployeeRole(user, formData.get("role")),
      birthday: fields.dateOfBirth ? birthdayFromDateOfBirth(fields.dateOfBirth) : null,
      employeeRecord: { create: { ...fields, updatedById: user.id } },
    },
    select: { id: true },
  });

  revalidatePath("/hr");
  revalidatePath("/");
  return { success: `Đã tạo nhân sự ${fields.fullName}.`, userId: created.id };
}

/** Gửi thử thư sinh nhật về chính hộp thư của người bấm; chỉ một tài khoản được phép. */
export async function sendBirthdayTestEmail(): Promise<EmployeeRecordState> {
  const user = await requireUser();
  if (user.email.toLowerCase() !== BIRTHDAY_TEST_EMAIL) {
    return { error: "Bạn không có quyền gửi thử." };
  }
  if (!isEmailConfigured()) return { error: "Chưa cấu hình SMTP trên máy chủ." };
  const result = await sendEmail(buildBirthdayEmail(user.name, user.email));
  return result.ok ? { success: `Đã gửi thử về ${user.email}.` } : { error: result.error };
}
