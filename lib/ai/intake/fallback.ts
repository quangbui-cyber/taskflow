import "server-only";

import type { IntakeProviderChunk } from "./chunking";
import type { IntakeCandidate } from "./contracts";

export function fallbackForProviderChunk(
  chunk: IntakeProviderChunk,
  reason: IntakeCandidate["unclassified"][number]["reason"],
): IntakeCandidate["unclassified"][number] {
  return {
    unclassifiedId: `unclassified-${chunk.chunkId}`,
    reason,
    locators: chunk.primary.map((entry) => entry.locator),
    maskedContent: chunk.primary.map((entry) => entry.value).join("\n").slice(0, 500_000),
  };
}
