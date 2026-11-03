import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";
import { COSTFLOW_TERMS, FORBIDDEN_VISIBLE_CODES, costFlowCodeLabel, costFlowRoleLabel } from "../lib/costflow/terminology";
import { publicCostFlowFailure } from "../lib/costflow/publicError";
import { publicPaymentErrorMessage } from "../lib/costflow/paymentPolicy";

function visibleLeaks(text: string): string[] {
  const tree = ts.createSourceFile("component.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const hits = new Map<string, string>();
  const check = (node: ts.Node, value: string, rendered: boolean) => {
    for (const code of FORBIDDEN_VISIBLE_CODES) {
      if (new RegExp(`\\b${code}\\b`).test(value) && (rendered || value.trim() !== code)) hits.set(`${node.pos}:${code}`, code);
    }
  };
  const renderedStrings = (node: ts.Expression) => {
    if (ts.isStringLiteralLike(node)) check(node, node.text, true);
    else if (ts.isConditionalExpression(node)) { renderedStrings(node.whenTrue); renderedStrings(node.whenFalse); }
    else if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) renderedStrings(node.left);
      if ([ts.SyntaxKind.PlusToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) renderedStrings(node.right);
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) check(node, node.text, true);
    if (ts.isJsxAttribute(node) && /^(?:label|title|description|hint|placeholder|aria-label)$/.test(node.name.getText(tree)) && node.initializer) {
      if (ts.isStringLiteral(node.initializer)) check(node.initializer, node.initializer.text, true);
      else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) renderedStrings(node.initializer.expression);
    }
    if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) renderedStrings(node.expression);
    if (ts.isStringLiteralLike(node)) check(node, node.text, false);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...hits.values()];
}

test("copy scanner catches planted rendered codes and accessible labels but permits transport and lookup keys", () => {
  const planted = '<><p>VENDOR_DIRECT</p><b>{"QUOTATION_GROSS"}</b><input aria-label="ACTUAL_COST_APPROVAL"/><p>{ok ? "MANAGER" : "Kế toán"}</p></>';
  assert.equal(visibleLeaks(planted).length, 4);
  assert.deepEqual(visibleLeaks('const a={VENDOR_DIRECT:"Chi NCC"}; const b="MANAGER"; const el=<input type="hidden" value="AC_DD" name="ACCOUNTANT"/>;'), []);
  assert.equal(visibleLeaks('const rows=[{desc:"Chi NCC (VENDOR_DIRECT)"}];').length, 1);
});

test("dictionary keeps financial facts distinct, resolves roles and never displays unknown raw codes", () => {
  assert.equal(COSTFLOW_TERMS.NET.label, "Trước VAT");
  assert.equal(COSTFLOW_TERMS.GROSS.label, "Gồm VAT");
  assert.notEqual(COSTFLOW_TERMS.AC.explanation, COSTFLOW_TERMS.CASH_OUT.explanation);
  assert.equal(costFlowRoleLabel("ACCOUNTANT"), "Kế toán");
  assert.equal(costFlowRoleLabel("PRIVATE_ROLE_123"), "Vai trò chưa xác định");
  assert.equal(costFlowCodeLabel("PRIVATE_SOURCE_123"), "Chưa xác định");
  for (const term of Object.values(COSTFLOW_TERMS)) assert.ok(term.label && term.explanation.endsWith("."));
});

test("public errors classify technical failures without echoing configuration, IDs or claiming the action was not saved", () => {
  const cases = [
    ["Thiếu DOCUMENT_ATTESTATION_KEY_V1", "CONFIGURATION"],
    ["Producer tuple AC đã stale hoặc không khớp snapshot.", "STALE_SOURCE"],
    ["Khóa idempotency đã được dùng cho một tập AC khác.", "REPEATED_ACTION"],
    ["Phiên bản quyết toán thiếu binding hash bất biến.", "SOURCE_INTEGRITY"],
    ["Prisma error at C:\\private\\schema: account=012345678901", "UNAVAILABLE"],
  ];
  for (const [raw, expected] of cases) {
    const result = publicCostFlowFailure(new Error(raw));
    assert.equal(result.code, expected);
    assert.doesNotMatch(result.message, /DOCUMENT_|Prisma|private|012345678901|tuple|idempotency|binding hash|chưa lưu/i);
  }
  assert.equal(publicPaymentErrorMessage(new Error("Cần nhập lý do trước khi gửi.")), "Cần nhập lý do trước khi gửi.");
  assert.equal(publicCostFlowFailure(new SyntaxError('Unexpected token in secret input payload')).code, "UNAVAILABLE");
  assert.doesNotMatch(publicPaymentErrorMessage(new TypeError('Cannot read private field')), /private field/);
  assert.doesNotMatch(publicPaymentErrorMessage(new Error("Số tài khoản: 012345678901 sai")), /012345678901/);
});

test("CostFlow components contain no literal rendered internal codes", () => {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".tsx") ? [join(dir, entry.name)] : []);
  const files = walk("components").filter(file => /costflow[\\/]|(?:CostFlow|InternalCost|ActualCost|ExpenseRequest|PaymentCash|PaymentRequest|Settlement|ApprovalRequests)/i.test(file));
  const hits = files.flatMap(file => visibleLeaks(readFileSync(file, "utf8")).map(value => `${file}: ${value}`));
  assert.deepEqual(hits, []);
});
