import "server-only";

import {
  EXCEL_INTAKE_SCHEMA_VERSION,
  normalizeExcelIntake,
  type ExcelIntakeInput,
  type ExcelIntakePrimitiveCell,
  type NormalizedExcelIntake,
} from "@/lib/costflow/excelIntake";
import { buildIntakeProviderChunks, type IntakeProviderChunk } from "./chunking";
import {
  INTAKE_SNAPSHOT_VERSION,
  IntakeCandidateRowSchema,
  IntakeCandidateSchema,
  type IntakeCandidate,
  type IntakeSourceLocator,
  type IntakeSourceSnapshot,
} from "./contracts";
import { fallbackForProviderChunk } from "./fallback";
import { reconcileFormulaEvidence } from "./formulaReconciliation";
import {
  buildIntakeProviderPayload,
  validateIntakeProviderOutput,
  type IntakeProviderOutput,
  type IntakeProviderPayload,
} from "./providerPayload";

type TargetKind = IntakeCandidate["targetKind"];
export type IntakeCandidateProvider = (payload: IntakeProviderPayload, repair: boolean) => Promise<unknown>;

export type IntakeCandidatePipelineOptions = {
  targetKind: TargetKind;
  provider?: IntakeCandidateProvider;
  deterministicInput?: ExcelIntakeInput;
  abort?: AbortSignal;
};

function locatorSource(locator: IntakeSourceLocator) {
  if ("sheet" in locator) {
    const match = /^([A-Z]+)(\d+)$/i.exec(locator.cellRange);
    const letters = match?.[1]?.toUpperCase() ?? "A";
    let column = 0;
    for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
    return { sheet: locator.sheet, row: Number(match?.[2] ?? 1), column: Math.max(column, 1), cell: locator.cellRange };
  }
  return { sheet: "TEXT", row: locator.lineStart, column: 1, cell: locator.blockId };
}

function inputCell(value: unknown, locator: IntakeSourceLocator): ExcelIntakePrimitiveCell {
  return { value: value ?? "", source: locatorSource(locator) };
}

function candidateToInput(candidate: IntakeCandidate): ExcelIntakeInput {
  const firstLocator = candidate.rows[0]
    ? Object.values(candidate.rows[0].fields)[0]?.locators[0]
    : undefined;
  if (!firstLocator) throw new Error("Candidate has no source locator.");
  const rows = candidate.rows.map((row) => {
    const locator = Object.values(row.fields)[0]?.locators[0] ?? firstLocator;
    const field = (name: string, fallback = "") => {
      const value = row.fields[name];
      return inputCell(value?.value ?? fallback, value?.locators[0] ?? locator);
    };
    return {
      level: inputCell(String(row.level), locator),
      rowType: inputCell(row.rowType, locator),
      parentRow: inputCell(row.parentCandidateRowId ?? "", locator),
      name: field("name"),
      description: field("description"),
      sell: {
        unit: field("sell.unit"), quantity: field("sell.quantity"), days: field("sell.days"),
        unitPrice: field("sell.unitPrice"), vatPercent: field("sell.vatPercent"),
        basis: field("sell.basis"), note: field("sell.note"),
      },
      buy: {
        unit: field("buy.unit"), quantity: field("buy.quantity"), days: field("buy.days"),
        unitPrice: field("buy.unitPrice"), vatPercent: field("buy.vatPercent"),
        basis: field("buy.basis"), note: field("buy.note"), supplier: field("buy.supplier"),
      },
    };
  });
  return {
    schemaVersion: EXCEL_INTAKE_SCHEMA_VERSION,
    source: { kind: candidate.snapshotId.startsWith("text-") ? "PASTE" : "XLSX", sheet: "INTAKE", range: "SOURCE" },
    metadata: { projectName: "", customer: "", preparedAt: "", location: "" },
    rows,
  };
}

function normalizedToCandidate(
  snapshot: IntakeSourceSnapshot,
  targetKind: TargetKind,
  normalized: NormalizedExcelIntake,
): IntakeCandidate {
  return {
    version: INTAKE_SNAPSHOT_VERSION,
    snapshotId: snapshot.snapshotId,
    targetKind,
    rows: normalized.rows.map((row) => {
      const fields: IntakeCandidate["rows"][number]["fields"] = {};
      const add = (name: string, value: string | null, coordinateKey: string) => {
        const coordinate = row.coordinates[coordinateKey] ?? Object.values(row.coordinates)[0];
        if (!coordinate) return;
        fields[name] = {
          value,
          locators: [{ sheet: coordinate.sheet, cellRange: coordinate.cell }],
          confidence: 1,
          origin: "DETERMINISTIC",
        };
      };
      add("name", row.name, "name");
      add("description", row.description, "description");
      for (const side of ["sell", "buy"] as const) {
        for (const field of ["unit", "quantity", "days", "unitPrice", "vatPercent", "basis", "note"] as const) {
          add(`${side}.${field}`, row[side][field], `${side}.${field}`);
        }
      }
      add("buy.supplier", row.buy.supplier, "buy.supplier");
      return {
        candidateRowId: row.candidateKey,
        parentCandidateRowId: row.parentCandidateKey,
        rowType: row.rowType,
        level: row.level,
        durableIdentity: { lineageId: null, sourceRowId: row.candidateKey, itemCode: null },
        fields,
      };
    }),
    blockers: normalized.errors.map((error, index) => ({
      blockerId: `deterministic-${index + 1}`,
      code: error.code === "INVALID_HIERARCHY" ? "IMPOSSIBLE_STRUCTURE" : error.code.includes("NUMBER") || error.code.includes("VAT") ? "INVALID_DECIMAL" : "INVALID_TYPE",
      candidateRowId: error.candidateKey,
      field: error.field,
      message: error.message,
      locators: [{ sheet: error.source.sheet, cellRange: error.source.cell }],
    })),
    warnings: [],
    unclassified: [],
  };
}

function providerRows(output: IntakeProviderOutput): IntakeCandidate["rows"] {
  return output.rows.map((row) => ({
    ...row,
    fields: Object.fromEntries(Object.entries(row.fields).map(([key, field]) => [key, { ...field, origin: "AI" as const }])),
  }));
}

function providerWarnings(output: IntakeProviderOutput, offset: number): IntakeCandidate["warnings"] {
  return output.warnings.map((warning, index) => ({
    warningId: `provider-${offset}-${index + 1}`,
    code: warning.code,
    group: warning.code === "PROMPT_INJECTION_SUSPECTED" ? "SECURITY" : "NOTES",
    message: warning.message,
    locators: warning.locators,
  }));
}

async function callProvider(
  snapshot: IntakeSourceSnapshot,
  chunk: IntakeProviderChunk,
  targetKind: TargetKind,
  provider: IntakeCandidateProvider,
) {
  const payload = buildIntakeProviderPayload(snapshot, chunk, targetKind);
  try {
    return validateIntakeProviderOutput(payload, await provider(payload, false));
  } catch {
    const repairPayload = {
      ...payload,
      primary: payload.primary.slice(0, Math.max(1, Math.ceil(payload.primary.length / 2))),
    };
    return validateIntakeProviderOutput(repairPayload, await provider(repairPayload, true));
  }
}

export async function runIntakeCandidatePipeline(
  snapshot: IntakeSourceSnapshot,
  options: IntakeCandidatePipelineOptions,
) {
  const chunks = buildIntakeProviderChunks(snapshot);
  const deterministic = options.deterministicInput ? normalizeExcelIntake(options.deterministicInput) : null;
  const base = deterministic
    ? normalizedToCandidate(snapshot, options.targetKind, deterministic)
    : {
      version: INTAKE_SNAPSHOT_VERSION,
      snapshotId: snapshot.snapshotId,
      targetKind: options.targetKind,
      rows: [],
      blockers: [],
      warnings: [],
      unclassified: [],
    } satisfies IntakeCandidate;
  const rows = [...base.rows];
  const warnings = [...base.warnings];
  const unclassified = [...base.unclassified];
  for (const [index, chunk] of chunks.entries()) {
    if (!options.provider) {
      unclassified.push(fallbackForProviderChunk(chunk, "PROVIDER_UNAVAILABLE"));
      continue;
    }
    try {
      if (options.abort?.aborted) throw new Error("CANCELLED");
      const output = await callProvider(snapshot, chunk, options.targetKind, options.provider);
      const chunkRows = providerRows(output);
      if (chunkRows.some((row) => !IntakeCandidateRowSchema.safeParse(row).success)) {
        throw new Error("INVALID_PROVIDER_OUTPUT");
      }
      warnings.push(...providerWarnings(output, index));
      if (!deterministic) rows.push(...chunkRows);
    } catch {
      unclassified.push(fallbackForProviderChunk(chunk, "INVALID_PROVIDER_OUTPUT"));
    }
  }
  const candidate: IntakeCandidate = {
    ...base,
    rows,
    warnings,
    unclassified,
  };
  if (candidate.rows.length === 0) {
    const locator = candidate.unclassified[0]?.locators[0] ?? chunks[0]?.primary[0]?.locator;
    if (locator) candidate.blockers.push({
      blockerId: "missing-required-source-rows",
      code: "MISSING_REQUIRED",
      candidateRowId: null,
      field: "rows",
      message: "Cần bổ sung hoặc phân loại dữ liệu trước khi chuyển vào hệ thống.",
      locators: [locator],
    });
  }
  let canonical: NormalizedExcelIntake | null = deterministic;
  if (!canonical && candidate.rows.length > 0) {
    try {
      canonical = normalizeExcelIntake(candidateToInput(candidate));
      candidate.blockers.push(...normalizedToCandidate(snapshot, options.targetKind, canonical).blockers);
    } catch {
      const locator = candidate.rows[0]
        ? Object.values(candidate.rows[0].fields)[0]?.locators[0]
        : undefined;
      const authorizedLocator = locator ?? chunks.flatMap((chunk) => chunk.primary)[0]?.locator;
      if (authorizedLocator) candidate.blockers.push({
        blockerId: "candidate-normalization",
        code: "INVALID_TYPE",
        candidateRowId: candidate.rows[0]?.candidateRowId ?? null,
        field: null,
        message: "Dữ liệu cần được chỉnh sửa trước khi kiểm tra tài chính.",
        locators: [authorizedLocator],
      });
    }
  }
  candidate.warnings.push(...reconcileFormulaEvidence(snapshot, canonical));
  const validated = IntakeCandidateSchema.parse(candidate);
  const stage = validated.blockers.length > 0 || validated.unclassified.length > 0
    ? "NEEDS_INPUT" as const
    : "READY_FOR_REVIEW" as const;
  return {
    stage,
    candidate: validated,
    canonical,
    deterministicParseCount: deterministic ? 1 : 0,
  };
}
