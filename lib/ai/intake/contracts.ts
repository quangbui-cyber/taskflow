import "server-only";

import type { ExcelIntakeInput } from "@/lib/costflow/excelIntake";
import { z } from "zod/v4";

export const INTAKE_SNAPSHOT_VERSION = "phase15-intake-v2" as const;

export const IntakeSourceKindSchema = z.enum(["TEXT", "XLSX"]);
export const IntakeTargetKindSchema = z.enum(["QUOTATION", "IC", "PAIRED"]);
export const CanonicalIntakeDecimalSchema = z
  .string()
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/, "Canonical decimal string required");

export const CellLocatorSchema = z.object({
  sheet: z.string().min(1).max(200),
  cellRange: z.string().min(1).max(100),
}).strict();

export const TextLocatorSchema = z.object({
  blockId: z.string().min(1).max(200),
  lineStart: z.number().int().positive(),
  lineEnd: z.number().int().positive(),
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().positive(),
}).strict().superRefine((locator, context) => {
  if (locator.lineEnd < locator.lineStart) {
    context.addIssue({ code: "custom", message: "lineEnd must not precede lineStart", path: ["lineEnd"] });
  }
  if (locator.charEnd <= locator.charStart) {
    context.addIssue({ code: "custom", message: "charEnd must follow charStart", path: ["charEnd"] });
  }
});

export const IntakeSourceLocatorSchema = z.union([CellLocatorSchema, TextLocatorSchema]);

export const IntakeFormulaObservationSchema = z.object({
  formula: z.string().min(1).max(10_000),
  cachedValue: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  evaluatedValue: CanonicalIntakeDecimalSchema.nullable(),
  resultKind: z.enum(["CACHED", "SAFE_EVALUATED", "UNSUPPORTED", "HIDDEN_DEPENDENCY"]),
}).strict();

export const IntakeVisibleCellSchema = z.object({
  locator: CellLocatorSchema,
  valueType: z.enum(["BLANK", "STRING", "NUMBER", "BOOLEAN", "DATE", "ERROR", "FORMULA"]),
  rawValue: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  displayValue: z.string().max(100_000),
  numberFormat: z.string().max(500),
  mergeAnchor: CellLocatorSchema.nullable(),
  formula: IntakeFormulaObservationSchema.nullable(),
}).strict();

export const IntakeHiddenLocatorSchema = z.object({
  kind: z.enum(["SHEET", "ROW", "COLUMN"]),
  sheet: z.string().min(1).max(200),
  index: z.number().int().positive().optional(),
  count: z.number().int().positive(),
}).strict().superRefine((locator, context) => {
  if (locator.kind !== "SHEET" && locator.index === undefined) {
    context.addIssue({ code: "custom", message: "Hidden rows and columns require an index", path: ["index"] });
  }
  if (locator.kind === "SHEET" && locator.index !== undefined) {
    context.addIssue({ code: "custom", message: "Hidden sheets do not carry an index", path: ["index"] });
  }
});

export const IntakeMaskedTokenSchema = z.object({
  token: z.string().regex(/^\[\[(?:BANK_ACCOUNT|PERSONAL_ID|PHONE|PERSONAL_EMAIL):[A-Fa-f0-9]{12,64}\]\]$/),
  type: z.enum(["BANK_ACCOUNT", "PERSONAL_ID", "PHONE", "PERSONAL_EMAIL"]),
  locator: IntakeSourceLocatorSchema,
}).strict();

export const IntakeTextBlockSchema = z.object({
  blockId: z.string().min(1).max(200),
  kind: z.enum(["TSV", "CSV", "MARKDOWN_TABLE", "FREE_TEXT"]),
  text: z.string().max(500_000),
  locator: TextLocatorSchema,
  warnings: z.array(z.enum(["PROMPT_INJECTION_SUSPECTED"])).max(10).default([]),
}).strict();

export const IntakeChunkSchema = z.object({
  chunkId: z.string().min(1).max(200),
  order: z.number().int().nonnegative(),
  primaryLocators: z.array(IntakeSourceLocatorSchema).min(1),
  overlapLocators: z.array(IntakeSourceLocatorSchema),
}).strict();

export const IntakeSourceSnapshotSchema = z.object({
  version: z.literal(INTAKE_SNAPSHOT_VERSION),
  snapshotId: z.string().min(1).max(200),
  sourceKind: IntakeSourceKindSchema,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  visibleCells: z.array(IntakeVisibleCellSchema).max(200_000),
  textBlocks: z.array(IntakeTextBlockSchema).max(10_000),
  hiddenLocators: z.array(IntakeHiddenLocatorSchema).max(200_000),
  mergedRanges: z.array(CellLocatorSchema).max(100_000),
  maskedTokens: z.array(IntakeMaskedTokenSchema).max(200_000),
  chunks: z.array(IntakeChunkSchema).min(1).max(10_000),
  warnings: z.array(z.enum([
    "HIDDEN_CONTENT_EXCLUDED",
    "HIDDEN_FORMULA_DEPENDENCY",
    "PROMPT_INJECTION_SUSPECTED",
    "UNSUPPORTED_FORMULA",
  ])).max(10_000),
}).strict().superRefine((snapshot, context) => {
  if (snapshot.sourceKind === "XLSX" && snapshot.visibleCells.length === 0) {
    context.addIssue({ code: "custom", message: "XLSX snapshots require visible cells", path: ["visibleCells"] });
  }
  if (snapshot.sourceKind === "TEXT" && snapshot.textBlocks.length === 0) {
    context.addIssue({ code: "custom", message: "TEXT snapshots require text blocks", path: ["textBlocks"] });
  }
});

export const IntakeCandidateFieldSchema = z.object({
  value: z.string().nullable(),
  locators: z.array(IntakeSourceLocatorSchema).min(1),
  confidence: z.number().min(0).max(1),
  origin: z.enum(["DETERMINISTIC", "AI", "FALLBACK", "USER"]).default("AI"),
  formula: IntakeFormulaObservationSchema.nullable().optional(),
}).strict();

const FINANCIAL_FIELD_PATTERN = /(?:^|\.)(?:quantity|days|unitPrice|vatPercent|amount|net|vat|gross)$/i;

export const IntakeCandidateRowSchema = z.object({
  candidateRowId: z.string().min(1).max(200),
  parentCandidateRowId: z.string().min(1).max(200).nullable(),
  rowType: z.enum(["GROUP", "ITEM"]),
  level: z.number().int().min(1).max(3),
  durableIdentity: z.object({
    lineageId: z.string().min(1).nullable(),
    sourceRowId: z.string().min(1).nullable(),
    itemCode: z.string().min(1).nullable(),
  }).strict().optional(),
  fields: z.record(z.string().min(1).max(200), IntakeCandidateFieldSchema)
    .refine((fields) => Object.keys(fields).length > 0, "Candidate rows require at least one source field"),
}).strict().superRefine((row, context) => {
  for (const [field, candidate] of Object.entries(row.fields)) {
    if (FINANCIAL_FIELD_PATTERN.test(field) && candidate.value !== null) {
      const parsed = CanonicalIntakeDecimalSchema.safeParse(candidate.value);
      if (!parsed.success) {
        context.addIssue({ code: "custom", message: "Financial primitives require canonical decimal strings", path: ["fields", field, "value"] });
      }
    }
  }
});

export const IntakeDeterministicBlockerSchema = z.object({
  blockerId: z.string().min(1).max(200),
  code: z.enum(["MISSING_REQUIRED", "INVALID_TYPE", "INVALID_DECIMAL", "IMPOSSIBLE_STRUCTURE", "UNRESOLVED_CONFLICT"]),
  candidateRowId: z.string().min(1).max(200).nullable(),
  field: z.string().min(1).max(200).nullable(),
  message: z.string().min(1).max(2_000),
  locators: z.array(IntakeSourceLocatorSchema).min(1),
}).strict();

export const IntakeAdvisoryWarningSchema = z.object({
  warningId: z.string().min(1).max(200),
  code: z.enum(["AI_SUSPICION", "LOW_CONFIDENCE", "FORMULA_MISMATCH", "PROMPT_INJECTION_SUSPECTED", "HIDDEN_CONTENT_EXCLUDED"]),
  group: z.enum(["IDENTITY", "STRUCTURE", "QUANTITY_DAYS", "PRICE", "VAT", "NOTES", "FORMULA", "SECURITY"]),
  message: z.string().min(1).max(2_000),
  locators: z.array(IntakeSourceLocatorSchema).min(1),
}).strict();

export const IntakeUnclassifiedBlockSchema = z.object({
  unclassifiedId: z.string().min(1).max(200),
  reason: z.enum(["NO_MATCH", "INVALID_PROVIDER_OUTPUT", "PROVIDER_UNAVAILABLE", "UNSUPPORTED_FORMULA", "SOURCE_FRAGMENT"]),
  locators: z.array(IntakeSourceLocatorSchema).min(1),
  maskedContent: z.string().max(500_000),
}).strict();

export const IntakeCandidateSchema = z.object({
  version: z.literal(INTAKE_SNAPSHOT_VERSION),
  snapshotId: z.string().min(1).max(200),
  targetKind: IntakeTargetKindSchema,
  rows: z.array(IntakeCandidateRowSchema).max(10_000),
  blockers: z.array(IntakeDeterministicBlockerSchema).max(10_000),
  warnings: z.array(IntakeAdvisoryWarningSchema).max(10_000),
  unclassified: z.array(IntakeUnclassifiedBlockSchema).max(10_000),
}).strict();

export const IntakeUserEditSchema = z.object({
  candidateRowId: z.string().min(1).max(200),
  field: z.string().min(1).max(200),
  value: z.string().nullable(),
  reason: z.string().min(1).max(2_000),
  locators: z.array(IntakeSourceLocatorSchema).min(1),
}).strict();

const IntakeReviewEditBatchSchema = z.object({
  expectedReviewVersion: z.number().int().nonnegative(),
  edits: z.array(IntakeUserEditSchema).max(10_000),
  warningDecisions: z.array(z.object({
    warningId: z.string().min(1).max(200),
    decision: z.enum(["ACCEPT", "REJECT"]),
    reason: z.string().min(1).max(2_000),
  }).strict()).max(10_000),
  targetKind: IntakeTargetKindSchema.optional(),
}).strict();

const IntakeClassifyAsRowCommandSchema = z.object({
  type: z.literal("CLASSIFY_AS_ROW"),
  expectedReviewVersion: z.number().int().nonnegative(),
  unclassifiedId: z.string().min(1).max(200),
  row: z.object({
    name: z.string().min(1).max(2_000),
    level: z.number().int().min(1).max(3),
    rowType: z.enum(["GROUP", "ITEM"]),
    parentCandidateRowId: z.string().min(1).max(200).nullable().optional(),
    fields: z.record(z.string().min(1).max(200), z.string().max(100_000).nullable()),
  }).strict(),
}).strict();

const IntakeMarkNotDataCommandSchema = z.object({
  type: z.literal("MARK_NOT_DATA"),
  expectedReviewVersion: z.number().int().nonnegative(),
  unclassifiedId: z.string().min(1).max(200),
  reason: z.string().trim().min(5).max(2_000),
}).strict();

export const IntakeReviewCommandSchema = z.union([
  IntakeReviewEditBatchSchema,
  IntakeClassifyAsRowCommandSchema,
  IntakeMarkNotDataCommandSchema,
]);

export const IntakeConflictGroupSchema = z.enum(["IDENTITY", "STRUCTURE", "QUANTITY_DAYS", "PRICE", "VAT", "NOTES"]);
export const IntakeMergeChoiceSchema = z.enum(["KEEP_CURRENT", "USE_INCOMING"]);

export const IntakeMergeDecisionSchema = z.object({
  expectedDraftVersion: z.number().int().nonnegative(),
  expectedReviewVersion: z.number().int().nonnegative(),
  groups: z.array(z.object({
    group: IntakeConflictGroupSchema,
    decision: IntakeMergeChoiceSchema,
    conflicts: z.array(z.object({
      conflictId: z.string().min(1).max(200),
      decision: IntakeMergeChoiceSchema,
    }).strict()).max(10_000),
  }).strict()).max(6),
}).strict();

export const IntakeMaterialDiffSchema = z.object({
  rowsAdded: z.number().int().nonnegative(),
  rowsRemoved: z.number().int().nonnegative(),
  rowsChanged: z.number().int().nonnegative(),
  moneyDelta: CanonicalIntakeDecimalSchema,
  vatDelta: CanonicalIntakeDecimalSchema,
  structureChanged: z.boolean(),
  warningsAdded: z.number().int().nonnegative(),
  warningsResolved: z.number().int().nonnegative(),
}).strict();

export const IntakeApplicationReceiptSchema = z.object({
  receiptId: z.string().min(1).max(200),
  runId: z.string().min(1).max(200),
  snapshotId: z.string().min(1).max(200),
  actorId: z.string().min(1).max(200),
  appliedAt: z.string().datetime({ offset: true }),
  beforeHash: z.string().regex(/^[a-f0-9]{64}$/),
  afterHash: z.string().regex(/^[a-f0-9]{64}$/),
  beforeDraftVersion: z.number().int().nonnegative(),
  afterDraftVersion: z.number().int().positive(),
  mergeDecision: IntakeMergeDecisionSchema,
  materialDiff: IntakeMaterialDiffSchema,
}).strict();

// This alias makes the downstream authority boundary explicit: a reviewed
// candidate must still be projected into and validated as ExcelIntakeInput.
export type IntakeCanonicalExcelInput = ExcelIntakeInput;
export type IntakeSourceLocator = z.infer<typeof IntakeSourceLocatorSchema>;
export type IntakeSourceSnapshot = z.infer<typeof IntakeSourceSnapshotSchema>;
export type IntakeCandidate = z.infer<typeof IntakeCandidateSchema>;
export type IntakeReviewCommand = z.infer<typeof IntakeReviewCommandSchema>;
export type IntakeMergeDecision = z.infer<typeof IntakeMergeDecisionSchema>;
export type IntakeApplicationReceipt = z.infer<typeof IntakeApplicationReceiptSchema>;
