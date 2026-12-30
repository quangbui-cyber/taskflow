export type SafeSubmittedValues = Record<string, string[]>;
type SaveResult = { success?: string; error?: string; savedScopes?: string[] };

/** Transport errors can arrive after a commit. Keep the form and avoid claiming
 * the operation failed or echoing a framework/provider error into the UI. */
export async function invokeFormAction<T extends SaveResult>(action: () => Promise<T>): Promise<T | { error: string }> {
  try { return await action(); }
  catch { return { error: "Chưa xác nhận được kết quả gửi. Kiểm tra hồ sơ đã lưu trước khi gửi lại; nội dung đang nhập vẫn được giữ tại đây." }; }
}

const transport = new Set(["projectid", "requestid", "command", "module", "version", "attemptid", "stepindex", "submittedversion", "idempotencykey", "expectedversion", "expectedmutationversion", "sheetmutationversion", "parentrequestid", "sourceversion", "supplierversionid", "bankversionid"]);
export const isSensitiveField = (name: string) => /password|signature|token|secret|authorization|cookie|^pin(?:code)?$|pin$/i.test(name);
const eligible = (name: string) => /^[a-z][a-z0-9_.\[\]-]*$/i.test(name) && !["constructor", "prototype"].includes(name) && !transport.has(name.toLowerCase()) && !isSensitiveField(name);

/** Client-local only. Never echo this envelope from an action or persist it. */
export function safeSubmittedValues(entries: Iterable<[string, FormDataEntryValue]>): SafeSubmittedValues {
  const values: SafeSubmittedValues = {};
  for (const [name, value] of entries) {
    if (!eligible(name) || typeof value !== "string") continue;
    (values[name] ??= []).push(value);
  }
  return values;
}

/** File metadata detects selection changes without reading/storing its bytes. */
export function formFingerprint(form: FormData) {
  const values = safeSubmittedValues(form);
  const files = [...form].flatMap(([name, value]) => eligible(name) && typeof value !== "string" && value.size > 0
    ? [{ name, fileName: value.name, size: value.size, type: value.type, lastModified: value.lastModified }] : []);
  const sensitivePresent = [...form].some(([name, value]) => isSensitiveField(name) && typeof value === "string" && value.length > 0);
  return JSON.stringify({ values: Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b))), files, sensitivePresent });
}

export function submissionOutcome(result: SaveResult, requiredScopes: string[] = []) {
  const scopesComplete = !result.savedScopes || (requiredScopes.length > 0 && requiredScopes.every(scope => result.savedScopes?.includes(scope)));
  const complete = !!result.success && !result.error && scopesComplete;
  return { preserveValues: !complete, clearSecrets: true, clearDirty: complete };
}

export function clearSensitiveValues(form: HTMLFormElement) {
  for (const field of Array.from(form.elements)) {
    if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && isSensitiveField(field.name)) field.value = "";
  }
}
