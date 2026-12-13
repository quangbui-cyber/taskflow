import { z } from "zod/v4";

export const INTAKE_STAGES = [
  "READING_SOURCE",
  "STRUCTURING_DATA",
  "VALIDATING",
  "READY_FOR_REVIEW",
  "NEEDS_INPUT",
  "APPLIED",
  "CANCELLED",
  "FAILED",
] as const;

export const IntakeStageSchema = z.enum(INTAKE_STAGES);
export type IntakeStage = z.infer<typeof IntakeStageSchema>;

export const INTAKE_STAGE_LABELS = {
  READING_SOURCE: "Đang đọc nguồn",
  STRUCTURING_DATA: "Đang sắp xếp dữ liệu",
  VALIDATING: "Đang kiểm tra",
  READY_FOR_REVIEW: "Sẵn sàng kiểm tra",
  NEEDS_INPUT: "Cần bổ sung",
  APPLIED: "Đã chuyển dữ liệu",
  CANCELLED: "Đã hủy",
  FAILED: "Không thể xử lý",
} as const satisfies Record<IntakeStage, string>;

export const INTAKE_FAILURE_CODES = [
  "EXTRACTOR_UNAVAILABLE",
  "PROVIDER_TIMEOUT",
  "PROVIDER_SCHEMA",
  "SOURCE_INVALID",
  "SOURCE_LIMIT_EXCEEDED",
  "CANCELLED",
  "VALIDATION_BLOCKED",
] as const;

export const IntakeFailureCodeSchema = z.enum(INTAKE_FAILURE_CODES);
export type IntakeFailureCode = z.infer<typeof IntakeFailureCodeSchema>;

const ALLOWED_TRANSITIONS = {
  READING_SOURCE: ["STRUCTURING_DATA", "CANCELLED", "FAILED"],
  STRUCTURING_DATA: ["VALIDATING", "NEEDS_INPUT", "CANCELLED", "FAILED"],
  VALIDATING: ["READY_FOR_REVIEW", "NEEDS_INPUT", "CANCELLED", "FAILED"],
  READY_FOR_REVIEW: ["APPLIED", "NEEDS_INPUT", "CANCELLED", "FAILED"],
  NEEDS_INPUT: ["READY_FOR_REVIEW", "CANCELLED", "FAILED"],
  APPLIED: [],
  CANCELLED: [],
  FAILED: [],
} as const satisfies Record<IntakeStage, readonly IntakeStage[]>;

export function canTransitionIntakeStage(from: unknown, to: unknown): boolean {
  const parsedFrom = IntakeStageSchema.safeParse(from);
  const parsedTo = IntakeStageSchema.safeParse(to);
  if (!parsedFrom.success || !parsedTo.success) return false;
  return (ALLOWED_TRANSITIONS[parsedFrom.data] as readonly IntakeStage[]).includes(parsedTo.data);
}

export function transitionIntakeStage(from: unknown, to: unknown): IntakeStage {
  const parsedFrom = IntakeStageSchema.safeParse(from);
  const parsedTo = IntakeStageSchema.safeParse(to);
  if (!parsedFrom.success || !parsedTo.success || !canTransitionIntakeStage(parsedFrom.data, parsedTo.data)) {
    throw new Error(`Invalid intake stage transition: ${String(from)} -> ${String(to)}`);
  }
  return parsedTo.data;
}

const RECOVERABLE_PROVIDER_FAILURES = new Set<IntakeFailureCode>([
  "PROVIDER_TIMEOUT",
  "PROVIDER_SCHEMA",
]);

export function intakeFailureStage(code: IntakeFailureCode, hasDeterministicCandidate: boolean): "NEEDS_INPUT" | "FAILED" {
  const parsedCode = IntakeFailureCodeSchema.parse(code);
  return hasDeterministicCandidate && RECOVERABLE_PROVIDER_FAILURES.has(parsedCode) ? "NEEDS_INPUT" : "FAILED";
}

export const IntakeStageEventSchema = z.object({
  eventId: z.string().uuid(),
  runId: z.string().min(1).max(200),
  from: IntakeStageSchema.nullable(),
  to: IntakeStageSchema,
  failureCode: IntakeFailureCodeSchema.nullable(),
  occurredAt: z.string().datetime({ offset: true }),
  actorKind: z.enum(["SYSTEM", "USER"]),
  actorId: z.string().min(1).max(200).nullable(),
}).strict().superRefine((event, context) => {
  if (event.from !== null && !canTransitionIntakeStage(event.from, event.to)) {
    context.addIssue({ code: "custom", message: "Stage event contains an invalid transition", path: ["to"] });
  }
  if (event.actorKind === "USER" && event.actorId === null) {
    context.addIssue({ code: "custom", message: "User events require actorId", path: ["actorId"] });
  }
});

export type IntakeStageEvent = z.infer<typeof IntakeStageEventSchema>;
