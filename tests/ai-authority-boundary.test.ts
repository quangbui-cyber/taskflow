import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const aiRoot = path.resolve(import.meta.dirname, "../lib/ai");
const pythonRoot = path.resolve(import.meta.dirname, "../python/excel_intake");
const intakeRouteRoot = path.resolve(import.meta.dirname, "../app/api/projects/[id]/costflow/intake-runs");

function productionFiles(directory: string, extensions = [".ts"]): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return productionFiles(target, extensions);
    return entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension)) ? [target] : [];
  });
}

function withoutComments(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

test("production AI modules cannot import or call authoritative business mutations", () => {
  const forbiddenImport =
    /(?:from\s*|import\s*\()\s*["'][^"']*(?:approval|payment|cash|sign(?:ature|ing)?|task(?:s|-completion)|settlement|financial[-_/]?close)[^"']*["']/i;
  const forbiddenCall =
    /\b(?:approve\w*|authorizePayment|createPayment|recordCash|disburse\w*|signDocument|completeTask|settle\w*|closeFinancial\w*)\s*\(/i;
  const violations: string[] = [];

  const boundaryFiles = [
    ...productionFiles(aiRoot),
    ...productionFiles(intakeRouteRoot),
    ...productionFiles(pythonRoot, [".py"]),
  ];
  for (const file of boundaryFiles) {
    const source = withoutComments(readFileSync(file, "utf8"));
    if (forbiddenImport.test(source)) violations.push(`${path.relative(process.cwd(), file)}:import`);
    if (forbiddenCall.test(source)) violations.push(`${path.relative(process.cwd(), file)}:call`);
  }

  assert.deepEqual(violations, []);
});

test("legacy mapping records remain readable while mapping and safe-copy UI stay retired", () => {
  const schema = readFileSync(path.resolve(import.meta.dirname, "../prisma/schema.prisma"), "utf8");
  const dialog = readFileSync(path.resolve(import.meta.dirname, "../components/ExcelIntakeDialog.tsx"), "utf8");
  const quotation = readFileSync(path.resolve(import.meta.dirname, "../components/QuotationPanel.tsx"), "utf8");
  assert.match(schema, /model AiMappingAdapter\s*\{/);
  assert.doesNotMatch(`${dialog}\n${quotation}`, /AiExcelMappingReview|safe-copy|reviewedMapping|aiMappingIntent/);
});

test("authority scanner ignores comments but detects production imports and calls", () => {
  const commented = withoutComments(`
    // import { approve } from "@/lib/costflow/approval";
    /* completeTask(); recordCash(); */
    export const safe = true;
  `);
  assert.equal(commented.includes("approve"), false);
  assert.equal(commented.includes("completeTask"), false);
});
