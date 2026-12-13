-- Speed up AC evidence vault deduplication lookup by (projectId, kind, sha256)
CREATE INDEX IF NOT EXISTS "CostFlowEvidence_projectId_kind_sha256_idx"
ON "CostFlowEvidence"("projectId", "kind", "sha256");
