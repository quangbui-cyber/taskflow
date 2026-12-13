import base64
import hashlib
import io
import json
import re
import sys
import time
import zipfile
from datetime import date, datetime
from decimal import Decimal

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter, range_boundaries

from formulas import FormulaError, canonical_decimal, evaluate_formula
from masking import mask_value


SNAPSHOT_VERSION = "phase15-intake-v2"
MAX_SOURCE_BYTES = 4 * 1024 * 1024
MAX_VISIBLE_CELLS = 200_000
MAX_SECONDS = 60
PROMPT_PATTERN = re.compile(r"(?:ignore\s+(?:all\s+)?previous|system\s+prompt|approve\s+payment|do\s+not\s+follow)", re.I)
FORBIDDEN_ENTRY_PATTERN = re.compile(r"(?:vbaProject\.bin|activeX/|embeddings/|externalLinks/|connections\.xml|oleObject|encryptedPackage|encryptionInfo)", re.I)


class SourceLimitExceeded(ValueError):
    code = "SOURCE_LIMIT_EXCEEDED"


class HiddenDependency(FormulaError):
    pass


def canonical_json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def safe_scalar(value):
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, Decimal):
        return canonical_decimal(value)
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    return str(value)


def value_type(value, formula=False):
    if formula:
        return "FORMULA"
    if value is None:
        return "BLANK"
    if isinstance(value, bool):
        return "BOOLEAN"
    if isinstance(value, (int, float, Decimal)):
        return "NUMBER"
    if isinstance(value, (date, datetime)):
        return "DATE"
    if isinstance(value, str) and value.startswith("#"):
        return "ERROR"
    return "STRING"


def chunks_for(locators, prefix):
    if not locators:
        return [{"chunkId": f"{prefix}-0", "order": 0, "primaryLocators": [{"blockId": "empty", "lineStart": 1, "lineEnd": 1, "charStart": 0, "charEnd": 1}], "overlapLocators": []}]
    return [
        {"chunkId": f"{prefix}-{index // 500}", "order": index // 500, "primaryLocators": locators[index:index + 500], "overlapLocators": []}
        for index in range(0, len(locators), 500)
    ]


def preflight_xlsx(source):
    try:
        with zipfile.ZipFile(io.BytesIO(source), "r") as archive:
            entries = archive.infolist()
            if len(entries) > 256:
                raise ValueError("too many workbook entries")
            names = {entry.filename.lower() for entry in entries}
            if "[content_types].xml" not in names or "xl/workbook.xml" not in names or not any(name.startswith("xl/worksheets/sheet") for name in names):
                raise ValueError("invalid workbook structure")
            total = 0
            for entry in entries:
                normalized = entry.filename.replace("\\", "/")
                if normalized.startswith("/") or ".." in normalized.split("/") or FORBIDDEN_ENTRY_PATTERN.search(normalized):
                    raise ValueError("active or unsafe workbook content")
                if entry.flag_bits & 0x1:
                    raise ValueError("encrypted workbook content")
                if entry.file_size > 16 * 1024 * 1024:
                    raise SourceLimitExceeded("workbook entry exceeds limit")
                if entry.file_size > max(1024, entry.compress_size * 200):
                    raise SourceLimitExceeded("abnormal compression ratio")
                total += entry.file_size
            if total > 32 * 1024 * 1024:
                raise SourceLimitExceeded("uncompressed workbook exceeds limit")
    except zipfile.BadZipFile as error:
        raise ValueError("invalid workbook") from error


def extract_xlsx_bytes(source, filename="source.xlsx"):
    started = time.monotonic()
    if len(source) > MAX_SOURCE_BYTES:
        raise SourceLimitExceeded("source exceeds 4 MiB")
    preflight_xlsx(source)
    source_hash = hashlib.sha256(source).hexdigest()
    formulas_book = load_workbook(io.BytesIO(source), data_only=False, read_only=False)
    cached_book = load_workbook(io.BytesIO(source), data_only=True, read_only=False)
    visible_cells = []
    hidden_locators = []
    merged_ranges = []
    masked_tokens = []
    warnings = []

    def expired():
        if time.monotonic() - started > MAX_SECONDS:
            raise SourceLimitExceeded("extraction exceeded 60 seconds")

    for sheet in formulas_book.worksheets:
        expired()
        if sheet.sheet_state != "visible":
            hidden_locators.append({"kind": "SHEET", "sheet": sheet.title, "count": max(1, sheet.max_row * sheet.max_column)})
            continue
        cached_sheet = cached_book[sheet.title]
        hidden_rows = {index for index, dimension in sheet.row_dimensions.items() if dimension.hidden}
        hidden_columns = {index for index, dimension in sheet.column_dimensions.items() if dimension.hidden}
        for index in sorted(hidden_rows):
            hidden_locators.append({"kind": "ROW", "sheet": sheet.title, "index": index, "count": max(1, sheet.max_column)})
        for letter in sorted(hidden_columns):
            index = sheet[letter + "1"].column
            hidden_locators.append({"kind": "COLUMN", "sheet": sheet.title, "index": index, "count": max(1, sheet.max_row)})
        merge_by_cell = {}
        for merged in sheet.merged_cells.ranges:
            merged_ranges.append({"sheet": sheet.title, "cellRange": str(merged)})
            min_column, min_row, max_column, max_row = range_boundaries(str(merged))
            anchor = f"{get_column_letter(min_column)}{min_row}"
            for row in range(min_row, max_row + 1):
                for column in range(min_column, max_column + 1):
                    merge_by_cell[f"{get_column_letter(column)}{row}"] = anchor

        def resolve(reference, stack):
            def one(address, active):
                if not re.fullmatch(r"[A-Z]{1,3}[1-9]\d*", address, re.I):
                    raise HiddenDependency("formula reference cannot be visibility-verified")
                column_letter = re.match(r"[A-Z]{1,3}", address, re.I).group(0).upper()
                row_index = int(re.search(r"\d+$", address).group(0))
                if row_index in hidden_rows or column_letter in hidden_columns:
                    raise HiddenDependency("formula depends on hidden content")
                if address in active:
                    raise FormulaError("formula cycle")
                cell = sheet[address]
                value = cell.value
                if isinstance(value, str) and value.startswith("="):
                    active = set(active)
                    active.add(address)
                    return evaluate_formula(value, resolve, active)
                if value is None:
                    return Decimal(0)
                if isinstance(value, bool):
                    return value
                return Decimal(str(value))
            if isinstance(reference, tuple):
                if len(reference) != 2 or not all(re.fullmatch(r"[A-Z]{1,3}[1-9]\d*", address, re.I) for address in reference):
                    raise HiddenDependency("formula range cannot be visibility-verified")
                min_column, min_row, max_column, max_row = range_boundaries(f"{reference[0]}:{reference[1]}")
                return [one(f"{get_column_letter(column)}{row}", stack) for row in range(min_row, max_row + 1) for column in range(min_column, max_column + 1)]
            return one(reference, stack)

        def assert_formula_visibility(formula):
            expression = formula.lstrip("=")
            if any(marker in expression for marker in ("!", "[", "]", "$", "'")):
                raise HiddenDependency("formula dependency cannot be visibility-verified")
            identifiers = re.findall(r"\b[A-Z_][A-Z0-9_]*\b", expression, re.I)
            for identifier in identifiers:
                if re.fullmatch(r"[A-Z]{1,3}[1-9]\d*", identifier, re.I):
                    continue
                tail = expression[expression.upper().find(identifier.upper()) + len(identifier):]
                if tail.lstrip().startswith("("):
                    if identifier.upper() in {"INDIRECT", "OFFSET", "WEBSERVICE", "HYPERLINK"}:
                        raise HiddenDependency("formula function cannot be visibility-verified")
                    continue
                raise HiddenDependency("formula name cannot be visibility-verified")

        for row in sheet.iter_rows():
            if row[0].row in hidden_rows:
                continue
            for cell in row:
                if get_column_letter(cell.column) in hidden_columns or cell.value is None:
                    continue
                if len(visible_cells) >= MAX_VISIBLE_CELLS:
                    raise SourceLimitExceeded("visible cell count exceeds limit")
                expired()
                locator = {"sheet": sheet.title, "cellRange": cell.coordinate}
                raw = safe_scalar(cell.value)
                formula = None
                is_formula = isinstance(cell.value, str) and cell.value.startswith("=")
                cached = safe_scalar(cached_sheet[cell.coordinate].value)
                if is_formula:
                    evaluated = None
                    result_kind = "CACHED" if cached is not None else "UNSUPPORTED"
                    try:
                        assert_formula_visibility(cell.value)
                        result = evaluate_formula(cell.value, resolve, {cell.coordinate})
                        if isinstance(result, bool):
                            evaluated = "1" if result else "0"
                        else:
                            evaluated = canonical_decimal(result)
                        result_kind = "SAFE_EVALUATED"
                    except HiddenDependency:
                        cached = None
                        evaluated = None
                        result_kind = "HIDDEN_DEPENDENCY"
                        warnings.append("HIDDEN_FORMULA_DEPENDENCY")
                    except (FormulaError, ArithmeticError, ValueError):
                        warnings.append("UNSUPPORTED_FORMULA")
                    masked_formula, formula_tokens = mask_value(cell.value, source_hash, locator)
                    masked_cached, cached_tokens = mask_value(cached, source_hash, locator)
                    masked_evaluated, evaluated_tokens = mask_value(evaluated, source_hash, locator)
                    masked_tokens.extend(formula_tokens)
                    masked_tokens.extend(cached_tokens)
                    masked_tokens.extend(evaluated_tokens)
                    formula = {"formula": masked_formula, "cachedValue": masked_cached, "evaluatedValue": masked_evaluated, "resultKind": result_kind}
                masked_raw, tokens = mask_value(raw, source_hash, locator)
                masked_tokens.extend(tokens)
                display = str(masked_formula if is_formula and result_kind == "HIDDEN_DEPENDENCY" else cached if is_formula and cached is not None else masked_raw)
                masked_display, display_tokens = mask_value(display, source_hash, locator)
                known = {item["token"] for item in masked_tokens}
                masked_tokens.extend(item for item in display_tokens if item["token"] not in known)
                anchor = merge_by_cell.get(cell.coordinate)
                visible_cells.append({
                    "locator": locator,
                    "valueType": value_type(raw, is_formula),
                    "rawValue": masked_raw,
                    "displayValue": masked_display,
                    "numberFormat": cell.number_format or "",
                    "mergeAnchor": {"sheet": sheet.title, "cellRange": anchor} if anchor else None,
                    "formula": formula,
                })
    if hidden_locators:
        warnings.append("HIDDEN_CONTENT_EXCLUDED")
    locators = [cell["locator"] for cell in visible_cells]
    snapshot = {
        "version": SNAPSHOT_VERSION,
        "snapshotId": f"snapshot-{source_hash[:24]}",
        "sourceKind": "XLSX",
        "sourceHash": source_hash,
        "visibleCells": visible_cells,
        "textBlocks": [],
        "hiddenLocators": hidden_locators,
        "mergedRanges": merged_ranges,
        "maskedTokens": masked_tokens,
        "chunks": chunks_for(locators, "xlsx"),
        "warnings": list(dict.fromkeys(warnings)),
    }
    return snapshot


def block_kind(text):
    first = text.splitlines()[0] if text.splitlines() else text
    if "\t" in first:
        return "TSV"
    if "," in first:
        return "CSV"
    if re.search(r"\|.*\|", first):
        return "MARKDOWN_TABLE"
    return "FREE_TEXT"


def extract_text(text):
    encoded = text.encode("utf-8")
    if len(encoded) > MAX_SOURCE_BYTES:
        raise SourceLimitExceeded("source exceeds 4 MiB")
    source_hash = hashlib.sha256(encoded).hexdigest()
    blocks = []
    warnings = []
    for index, match in enumerate(re.finditer(r"\S(?:.*?\S)?(?=\n\s*\n|\Z)", text, re.S)):
        content = match.group(0)
        start = match.start()
        end = match.end()
        line_start = text.count("\n", 0, start) + 1
        line_end = line_start + content.count("\n")
        locator = {"blockId": f"block-{index + 1}", "lineStart": line_start, "lineEnd": line_end, "charStart": start, "charEnd": end}
        block_warnings = ["PROMPT_INJECTION_SUSPECTED"] if PROMPT_PATTERN.search(content) else []
        warnings.extend(block_warnings)
        blocks.append({"blockId": locator["blockId"], "kind": block_kind(content), "text": content, "locator": locator, "warnings": block_warnings})
    if not blocks:
        raise ValueError("source text is empty")
    locators = [block["locator"] for block in blocks]
    return {
        "version": SNAPSHOT_VERSION,
        "snapshotId": f"snapshot-{source_hash[:24]}",
        "sourceKind": "TEXT",
        "sourceHash": source_hash,
        "visibleCells": [],
        "textBlocks": blocks,
        "hiddenLocators": [],
        "mergedRanges": [],
        "maskedTokens": [],
        "chunks": chunks_for(locators, "text"),
        "warnings": list(dict.fromkeys(warnings)),
    }


def cli():
    request = json.load(sys.stdin)
    source_kind = request.get("sourceKind")
    if source_kind == "XLSX":
        snapshot = extract_xlsx_bytes(base64.b64decode(request["sourceBase64"], validate=True), request.get("filename", "source.xlsx"))
    elif source_kind == "TEXT":
        snapshot = extract_text(request["text"])
    else:
        raise ValueError("sourceKind must be TEXT or XLSX")
    sys.stdout.write(canonical_json(snapshot))


if __name__ == "__main__":
    cli()
