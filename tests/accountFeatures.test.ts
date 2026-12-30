import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ACCOUNT_FEATURES, featureAvailable, hasFeature, isAccountFeature } from "../lib/accountFeatures";
import { HUBS, visibleSections, type NavFlags } from "../lib/navigation";

const on = { WORKLOAD_ENABLED: "true", CRM_ENABLED: "true" } as unknown as NodeJS.ProcessEnv;
const off = {} as NodeJS.ProcessEnv;

test("features are off until the account has them", () => {
  assert.equal(hasFeature(null, "AI", on), false);
  assert.equal(hasFeature({ enabledFeatures: [] }, "COSTFLOW", on), false);
  assert.equal(hasFeature({ enabledFeatures: ["COSTFLOW"] }, "COSTFLOW", on), true);
  assert.equal(hasFeature({ enabledFeatures: ["COSTFLOW"] }, "AI", on), false);
});

test("the server switch wins over the account switch", () => {
  assert.equal(hasFeature({ enabledFeatures: ["WORKLOAD"] }, "WORKLOAD", off), false);
  assert.equal(hasFeature({ enabledFeatures: ["WORKLOAD"] }, "WORKLOAD", on), true);
  assert.equal(featureAvailable("CRM", off), false);
  assert.equal(isAccountFeature("ADMIN"), false);
  assert.equal(ACCOUNT_FEATURES.length, 4);
});

test("navigation hides switched-off features", () => {
  const flags: NavFlags = { showMeetings: true, showRevenue: false, showSuppliers: false, showHr: false };
  const keys = (extra: Partial<NavFlags>) =>
    HUBS.flatMap((hub) => visibleSections(hub, { ...flags, ...extra })).map((section) => section.key);
  for (const key of ["workflow", "ai", "workload", "suppliers"] as const) assert.equal(keys({}).includes(key), false, key);
  assert.ok(keys({ showCostflow: true }).includes("workflow"));
  assert.ok(keys({ showCostflow: true }).includes("suppliers"));
  assert.ok(keys({ showAi: true }).includes("ai"));
});

/** Mọi trang, action và API của tính năng phải kiểm tra công tắc, không dùng thẳng requireUser/getCurrentUser. */
const GUARDED: Record<string, string[]> = {
  AI: ["app/ai", "app/api/ai", "app/actions/ai", "app/projects/[id]/ai", "app/api/projects/[id]/ai"],
  COSTFLOW: [
    "app/workflow", "app/api/workflow", "app/api/suppliers", "app/projects/[id]/costflow", "app/api/projects/[id]/costflow",
    "app/actions/costflow.ts", "app/actions/costflowExcelIntake.ts", "app/actions/workflow.ts", "app/actions/quotationTemplates.ts",
  ],
  WORKLOAD: ["app/workload", "app/actions/workloadTimeline.ts", "app/actions/sheetImport.ts"],
};
// Trang tra cứu công khai theo mã trên bản in; paired-save gọi costFlowAction, nơi đã kiểm tra.
const EXEMPT = new Set(["app/workflow/verify/[token]/page.tsx", "app/api/projects/[id]/costflow/paired-save/route.ts"]);

function entryFiles(path: string): string[] {
  assert.ok(existsSync(path), path);
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((name) => {
    const child = join(path, name).replaceAll("\\", "/");
    if (statSync(child).isDirectory()) return entryFiles(child);
    return /^(page|route|layout|actions)\.tsx?$/.test(name) || (path.includes("actions") && /\.ts$/.test(name)) ? [child] : [];
  });
}

test("every feature entry point checks the account switch", () => {
  for (const [feature, paths] of Object.entries(GUARDED)) {
    for (const file of paths.flatMap(entryFiles)) {
      if (EXEMPT.has(file)) continue;
      const source = readFileSync(file, "utf8");
      assert.doesNotMatch(source, /\b(requireUser|getCurrentUser)\(\)/, file);
      assert.match(source, new RegExp(`(requireFeatureUser|getFeatureUser)\\("${feature}"\\)`), file);
    }
  }
});
