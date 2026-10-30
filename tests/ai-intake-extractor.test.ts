import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const pythonRoot = new URL("../python/excel_intake/", import.meta.url);

test("extractor boundary pins dependencies and does not import application authority", async () => {
  const [requirements, extractor, formulas, masking] = await Promise.all([
    readFile(new URL("requirements.txt", pythonRoot), "utf8"),
    readFile(new URL("extractor.py", pythonRoot), "utf8"),
    readFile(new URL("formulas.py", pythonRoot), "utf8"),
    readFile(new URL("masking.py", pythonRoot), "utf8"),
  ]);
  assert.match(requirements, /^openpyxl==3\.1\.5$/m);
  assert.match(requirements, /^fastapi==0\.115\.6$/m);
  assert.match(requirements, /^uvicorn==0\.34\.0$/m);
  const imports = `${extractor}\n${formulas}\n${masking}`
    .split("\n")
    .filter((line) => /^(?:from|import)\s/.test(line))
    .join("\n");
  assert.doesNotMatch(imports, /prisma|database|approval|payment|signing|financial.?close|provider/i);
  assert.match(extractor, /MAX_SOURCE_BYTES = 4 \* 1024 \* 1024/);
  assert.match(extractor, /MAX_VISIBLE_CELLS = 200_000/);
  assert.match(extractor, /MAX_SECONDS = 60/);
});
