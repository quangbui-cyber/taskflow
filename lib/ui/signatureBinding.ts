/** Local-only comparison key. Never persist or log signature/PIN material. */
export function signatureBindingMatches(signedContent: string | null, currentContent: string) {
  return signedContent !== null && signedContent === currentContent;
}
import { formFingerprint } from "./formValues";

export function signatureContentKey(form: FormData) {
  const content = JSON.parse(formFingerprint(form)) as { values: unknown; files: unknown };
  return JSON.stringify({ values: content.values, files: content.files });
}

