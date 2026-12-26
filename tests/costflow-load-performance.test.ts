import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { blankPairedRow } from "../lib/costflow/pairedDraft";
import { selectPairedWorkspace } from "../lib/costflow/pairedReadModel";
import { serializeForClient } from "../lib/costflow/serializeForClient";
import { emptyFinance, type FinanceData } from "../lib/costflow/types";

function source(file: string) {
  return readFileSync(path.join(process.cwd(), file), "utf8");
}

test("actual cost read model queries byte size via octet_length without transferring binary data", () => {
  const readModel = source("lib/costflow/actualCostReadModel.ts");
  assert.match(readModel, /octet_length\("data"\)/);
  assert.doesNotMatch(readModel, /evidence:\s*\{\s*select:\s*\{[^}]*\bdata:\s*true/);
  assert.doesNotMatch(readModel, /link\.evidence\.data/);
});

test("costflow routes parallelize sidebar loading, avoid JSON round-trips, and use focused worksheet loaders", () => {
  const mainPage = source("app/projects/[id]/costflow/page.tsx");
  const pairedPage = source("app/projects/[id]/costflow/paired/page.tsx");
  const icPage = source("app/projects/[id]/costflow/quotations/[quotationId]/ic/page.tsx");
  const quotePage = source("app/projects/[id]/costflow/quotations/new/page.tsx");
  const quoteExport = source("lib/costflow/quotationExport.ts");

  assert.ok(existsSync(path.join(process.cwd(), "app/projects/[id]/costflow/loading.tsx")));
  assert.match(mainPage, /serializeForClient/);
  assert.match(mainPage, /loadSidebarProjects/);

  for (const page of [mainPage, pairedPage, icPage, quotePage]) {
    assert.doesNotMatch(page, /JSON\.(?:parse|stringify)/);
    assert.match(page, /loadSidebarProjects/);
  }
  for (const worksheetRoute of [icPage, quotePage, quoteExport]) {
    assert.doesNotMatch(worksheetRoute, /loadFinance\s*\(/);
  }
  assert.match(icPage, /loadPairedFinance/);
  assert.match(quotePage, /loadPairedFinance/);
});

test("CostFlowWorkspace dynamically splits inactive tab views and unmounted modals", () => {
  const workspace = source("components/costflow-next/CostFlowWorkspace.tsx");
  assert.match(workspace, /import dynamic from "next\/dynamic"/);
  assert.match(workspace, /dynamic\(\(\) => import\("\.\/PlanView"\)/);
  assert.match(workspace, /dynamic\(\(\) => import\("\.\/SpendingView"\)/);
  assert.match(workspace, /dynamic\(\(\) => import\("\.\/CloseView"\)/);
  assert.match(workspace, /createRequestOpen && \(\s*<ExpenseRequestModal/);
  assert.match(workspace, /settingsOpen && \(\s*<CostFlowSettingsDrawer/);
});

test("serializeForClient converts Date values to ISO strings while reusing unchanged subtrees", () => {
  const unchangedSubtree = { id: "q-1", lines: [{ id: "l-1", amount: "1000" }] };
  const timestamp = new Date("2026-12-13T08:00:00.000Z");
  const input = {
    data: unchangedSubtree,
    requests: [{ id: "req-1", createdAt: timestamp, nested: { label: "ok" } }],
  };

  const output = serializeForClient(input);
  assert.equal(output.requests[0].createdAt, "2026-12-13T08:00:00.000Z");
  assert.strictEqual(output.data, unchangedSubtree, "subtrees without Dates should keep reference identity");
  assert.strictEqual(output.requests[0].nested, input.requests[0].nested);
});

test("selectPairedWorkspace supports quote and ic worksheet modes without leaking unrelated drafts", () => {
  const data: FinanceData = emptyFinance();
  const row = blankPairedRow("row-1");
  data.quotations = [
    { id: "quote-1", number: 1, parentId: null, title: "Q1", customer: "Client", notes: "", lines: [], salesRows: [row], poIds: [], evidenceIds: [], createdBy: "account", createdAt: "2026-10-01" },
  ];
  data.quotationDrafts = [
    { id: "draft-paired", version: 1, createdBy: "account", workspaceMode: "paired", title: "Paired", clientId: "c1", customer: "Client", notes: "", rows: [row], sourceQuotationId: "quote-1", globalEvidenceIds: [] },
    { id: "draft-ic", version: 1, createdBy: "account", workspaceMode: "ic", title: "IC", clientId: "c1", customer: "Client", notes: "", rows: [row], sourceQuotationId: "quote-1", globalEvidenceIds: [] },
    { id: "draft-quote", version: 1, createdBy: "account", workspaceMode: "quote", title: "Quote", clientId: "c1", customer: "Client", notes: "", rows: [row], globalEvidenceIds: [] },
  ];

  const blankQuote = selectPairedWorkspace(data, "account", { mode: "quote" });
  assert.ok(blankQuote);
  assert.equal(blankQuote.resolvedQuotationId, undefined, "blank quote mode must not auto-bind latest quotation");
  assert.deepEqual(blankQuote.data.quotationDrafts, []);

  const draftQuote = selectPairedWorkspace(data, "account", { mode: "quote", draftId: "draft-quote" });
  assert.ok(draftQuote);
  assert.deepEqual(draftQuote.data.quotationDrafts?.map(d => d.id), ["draft-quote"]);

  const wrongModeDraft = selectPairedWorkspace(data, "account", { mode: "ic", quotationId: "quote-1", draftId: "draft-paired" });
  assert.equal(wrongModeDraft, null);

  const icMode = selectPairedWorkspace(data, "account", { mode: "ic", quotationId: "quote-1", draftId: "draft-ic" });
  assert.ok(icMode);
  assert.deepEqual(icMode.data.quotationDrafts?.map(d => d.id), ["draft-ic"]);
});
