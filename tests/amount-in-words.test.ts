import assert from "node:assert/strict";
import test from "node:test";
import { documentMoneyInWords } from "../lib/costflow/money";

test("document amounts carry exactly one currency suffix", () => {
  for (const [amount, expected] of Object.entries({ "0": "Không đồng", "1": "Một đồng", "10": "Mười đồng", "15": "Mười lăm đồng", "21": "Hai mươi mốt đồng", "105": "Một trăm lẻ năm đồng", "1000000": "Một triệu đồng", "1000005": "Một triệu không trăm lẻ năm đồng" })) {
    assert.equal(documentMoneyInWords(amount), expected);
    assert.equal(documentMoneyInWords(amount).match(/đồng/g)?.length, 1);
  }
  assert.equal(documentMoneyInWords("9007199254740993").endsWith("đồng"), true);
  assert.throws(() => documentMoneyInWords("-1"), /không được âm/);
});
