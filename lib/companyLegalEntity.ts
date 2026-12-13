export type CompanyLegalEntity = { version: number; legalName: string; taxCode: string; address: string; sourceRecord: string };
// Official issuer information was explicitly deferred by the user on2026-11-03.
// Populate only from a confirmed company record, never branding/supplier data.
export const COMPANY_LEGAL_ENTITY_STATUS = { version: 1, state: "DEFERRED", confirmedAt: "2026-11-03" } as const;
export function getCompanyLegalEntity(): CompanyLegalEntity | null { return null; }
