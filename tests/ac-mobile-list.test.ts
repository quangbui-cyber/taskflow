import assert from "node:assert/strict";
import test from "node:test";
import { worksheetTargetCell } from "../lib/ui/worksheetNavigation";
import { validateLiquidationAmounts } from "../lib/costflow/customerAccounting";
test("worksheet movement clamps to visible rows and columns without consuming editing keys", () => {
  assert.deepEqual(worksheetTargetCell([4, 2, 4], 0, 3, "ArrowDown"), { row: 1, column: 1 });
  assert.deepEqual(worksheetTargetCell([4], 0, 0, "ArrowLeft"), { row: 0, column: 0 });
  assert.equal(worksheetTargetCell([4], 0, 0, "a"), null);
  assert.equal(worksheetTargetCell([], 0, 0, "ArrowRight"), null);
});
test("liquidation uses exact net plus explicit VAT without inventing a tax rate", () => {
  assert.deepEqual(validateLiquidationAmounts({ netAmount: "9007199254740993", vatAmount: "1", grossAmount: "9007199254740994" }), { netAmount: "9007199254740993", vatAmount: "1", grossAmount: "9007199254740994" });
  assert.throws(() => validateLiquidationAmounts({ netAmount: "100", vatAmount: "8", grossAmount: "107" }));
});
