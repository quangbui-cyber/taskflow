"use client";

import { useRouter } from "next/navigation";
import type { PairedFinance } from "@/lib/costflow/pairedReadModel";
import PairedQuotationIcEditor from "./PairedQuotationIcEditor";

export type CostFlowWorksheetMode = "quote" | "paired" | "ic";

export type CostFlowWorksheetProps = {
  mode?: CostFlowWorksheetMode;
  finance: PairedFinance;
  userId: string;
  quotationId?: string;
  draftId?: string;
  revisionId?: string;
};

export default function CostFlowWorksheet({
  finance,
  userId,
  quotationId,
  draftId,
  revisionId,
  mode = "paired"
}: CostFlowWorksheetProps) {
  const router = useRouter();
  const revision = finance.data.revisions.find(value => value.id === revisionId);
  const resolvedQuotationId = quotationId ?? revision?.quotationId;
  const source = finance.data.quotations?.find(quotation => quotation.id === resolvedQuotationId);
  const eligibleDrafts = (finance.data.quotationDrafts ?? []).filter(draft =>
    draft.createdBy === userId &&
    (draft.workspaceMode ?? "paired") === mode &&
    (!resolvedQuotationId || draft.sourceQuotationId === resolvedQuotationId || draft.latestQuotationId === resolvedQuotationId)
  );
  const initial = draftId
    ? eligibleDrafts.find(draft => draft.id === draftId)
    : revision?.pairedDraftId
      ? eligibleDrafts.find(draft => draft.id === revision.pairedDraftId)
      : resolvedQuotationId
        ? eligibleDrafts.at(-1)
        : mode === "paired"
          ? (finance.data.workingRevisionId
              ? eligibleDrafts.find(draft => draft.icRevisionId === finance.data.workingRevisionId)
              : undefined) ?? eligibleDrafts.at(-1)
          : undefined;

  const closeHref =
    mode === "ic" || (mode !== "quote" && revisionId)
      ? `/projects/${finance.project.id}/costflow?tab=ic${revisionId ? `&revisionId=${encodeURIComponent(revisionId)}` : ""}`
      : `/projects/${finance.project.id}/costflow?tab=scope`;

  return (
    <PairedQuotationIcEditor
      finance={finance}
      mode={mode}
      initial={initial}
      source={source}
      revisionId={revisionId}
      userId={userId}
      onClose={() => router.push(closeHref)}
    />
  );
}
