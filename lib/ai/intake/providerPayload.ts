import "server-only";

import { z } from "zod/v4";

import {
  IntakeSourceLocatorSchema,
  IntakeTargetKindSchema,
  type IntakeSourceLocator,
  type IntakeSourceSnapshot,
} from "./contracts";
import { intakeLocatorKey, type IntakeProviderChunk } from "./chunking";

const ProviderFieldSchema = z.object({
  value: z.string().nullable(),
  locators: z.array(IntakeSourceLocatorSchema).min(1),
  confidence: z.number().min(0).max(1),
}).strict();

export const IntakeProviderOutputSchema = z.object({
  targetKind: IntakeTargetKindSchema,
  rows: z.array(z.object({
    candidateRowId: z.string().min(1).max(200),
    parentCandidateRowId: z.string().min(1).max(200).nullable(),
    rowType: z.enum(["GROUP", "ITEM"]),
    level: z.number().int().min(1).max(3),
    fields: z.record(z.string().min(1).max(200), ProviderFieldSchema),
  }).strict()).max(10_000),
  warnings: z.array(z.object({
    code: z.enum(["AI_SUSPICION", "LOW_CONFIDENCE", "PROMPT_INJECTION_SUSPECTED"]),
    message: z.string().min(1).max(2_000),
    locators: z.array(IntakeSourceLocatorSchema).min(1),
  }).strict()).max(10_000),
}).strict();

export type IntakeProviderOutput = z.infer<typeof IntakeProviderOutputSchema>;

export type IntakeProviderPayload = {
  snapshotId: string;
  chunkId: string;
  targetKind: "QUOTATION" | "IC" | "PAIRED";
  delimiterStart: "<<<SOURCE_DATA_UNTRUSTED>>>";
  delimiterEnd: "<<<END_SOURCE_DATA_UNTRUSTED>>>";
  primary: IntakeProviderChunk["primary"];
  overlap: IntakeProviderChunk["overlap"];
  securityWarnings: Array<"PROMPT_INJECTION_SUSPECTED">;
};

export function buildIntakeProviderPayload(
  snapshot: IntakeSourceSnapshot,
  chunk: IntakeProviderChunk,
  targetKind: IntakeProviderPayload["targetKind"],
): IntakeProviderPayload {
  if (snapshot.snapshotId !== chunk.snapshotId) throw new Error("Chunk does not belong to the snapshot.");
  return {
    snapshotId: snapshot.snapshotId,
    chunkId: chunk.chunkId,
    targetKind,
    delimiterStart: "<<<SOURCE_DATA_UNTRUSTED>>>",
    delimiterEnd: "<<<END_SOURCE_DATA_UNTRUSTED>>>",
    primary: chunk.primary,
    overlap: chunk.overlap,
    securityWarnings: snapshot.warnings.filter(
      (warning): warning is "PROMPT_INJECTION_SUSPECTED" => warning === "PROMPT_INJECTION_SUSPECTED",
    ),
  };
}

const DERIVED_TOTAL_FIELD = /(?:amount|net|vat|gross|total)$/i;

export function validateIntakeProviderOutput(payload: IntakeProviderPayload, output: unknown) {
  const parsed = IntakeProviderOutputSchema.safeParse(output);
  if (!parsed.success) throw new Error(`Invalid provider output: ${parsed.error.message}`);
  if (parsed.data.targetKind !== payload.targetKind) throw new Error("Provider target kind changed.");
  const allowed = new Set([...payload.primary, ...payload.overlap].map((entry) => intakeLocatorKey(entry.locator)));
  for (const row of parsed.data.rows) {
    for (const [field, candidate] of Object.entries(row.fields)) {
      if (DERIVED_TOTAL_FIELD.test(field)) throw new Error(`Provider output contains derived total field: ${field}`);
      for (const locator of candidate.locators) {
        if (!allowed.has(intakeLocatorKey(locator))) throw new Error("Provider locator is outside the authorized chunk.");
      }
    }
  }
  for (const warning of parsed.data.warnings) {
    for (const locator of warning.locators) {
      if (!allowed.has(intakeLocatorKey(locator))) throw new Error("Provider warning locator is outside the authorized chunk.");
    }
  }
  return parsed.data;
}

export async function rehydrateIntakeToken(
  snapshot: IntakeSourceSnapshot,
  token: string,
  locator: IntakeSourceLocator,
  rereadAuthorizedSource: (locator: IntakeSourceLocator) => Promise<string>,
) {
  const expected = snapshot.maskedTokens.find(
    (item) => item.token === token && intakeLocatorKey(item.locator) === intakeLocatorKey(locator),
  );
  if (!expected) throw new Error("Masked token or coordinate is not authorized.");
  return rereadAuthorizedSource(locator);
}
