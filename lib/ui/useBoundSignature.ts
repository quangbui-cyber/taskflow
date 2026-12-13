"use client";
import { useState } from "react";
import { signatureBindingMatches } from "./signatureBinding";

export function useBoundSignature(contentKey: string) {
  const [capture, setCapture] = useState<{ key: string; data: string; pin: string } | null>(null);
  const [invalidated, setInvalidated] = useState(false);
  if (capture && !signatureBindingMatches(capture.key, contentKey)) {
    setCapture(null);
    setInvalidated(true);
  }
  const valid = capture && signatureBindingMatches(capture.key, contentKey) ? capture : null;
  return {
    signatureData: valid?.data ?? null, signaturePin: valid?.pin ?? null, invalidated,
    sign: (data: string, pin: string) => { setCapture({ key: contentKey, data, pin }); setInvalidated(false); },
    clear: () => setCapture(null),
  };
}
