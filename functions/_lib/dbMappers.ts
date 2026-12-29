import {
  extendedWarrantyBenefitSchema,
  holidayWindowSchema,
  purchaseProtectionBenefitSchema,
  requiredDocsSchema,
  returnProtectionBenefitSchema,
  type PaymentCard,
  type PlanTemplate,
  type RetailerPreset,
} from '../../shared/schemas';

export interface PaymentCardRow {
  id: string;
  nickname: string;
  issuer: string;
  network: string;
  last4: string;
  extended_warranty_json: string;
  return_protection_json: string;
  purchase_protection_json: string;
  created_at: string;
  updated_at: string;
}

export interface RetailerPresetRow {
  id: string;
  name: string;
  default_return_days: number;
  return_anchor: 'delivery' | 'purchase';
  free_return: number;
  restocking_fee_note: string | null;
  return_portal_url: string | null;
  support_phone: string | null;
  holiday_window_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface PlanTemplateRow {
  id: string;
  provider: string;
  default_duration_months: number;
  stack_mode: 'concurrent' | 'stacked_after_mfg';
  default_deductible_usd: number;
  claim_portal_url: string | null;
  support_phone: string | null;
  required_docs_json: string;
  created_at: string;
  updated_at: string;
}

function safeJsonParse(raw: string | null, fallback: unknown): unknown {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function mapPaymentCardRow(row: PaymentCardRow): PaymentCard {
  return {
    id: row.id,
    nickname: row.nickname,
    issuer: row.issuer,
    network: row.network,
    last4: row.last4,
    extendedWarranty: extendedWarrantyBenefitSchema.parse(
      safeJsonParse(row.extended_warranty_json, {})
    ),
    returnProtection: returnProtectionBenefitSchema.parse(
      safeJsonParse(row.return_protection_json, {})
    ),
    purchaseProtection: purchaseProtectionBenefitSchema.parse(
      safeJsonParse(row.purchase_protection_json, {})
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRetailerPresetRow(row: RetailerPresetRow): RetailerPreset {
  const rawHoliday = safeJsonParse(row.holiday_window_json, null);
  const holidayWindow = rawHoliday ? holidayWindowSchema.parse(rawHoliday) : null;
  return {
    id: row.id,
    name: row.name,
    defaultReturnDays: Number(row.default_return_days),
    returnAnchor: row.return_anchor,
    freeReturn: Boolean(row.free_return),
    restockingFeeNote: row.restocking_fee_note ?? undefined,
    returnPortalUrl: row.return_portal_url ?? undefined,
    supportPhone: row.support_phone ?? undefined,
    holidayWindow,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapPlanTemplateRow(row: PlanTemplateRow): PlanTemplate {
  return {
    id: row.id,
    provider: row.provider,
    defaultDurationMonths: Number(row.default_duration_months),
    stackMode: row.stack_mode,
    defaultDeductibleUsd: Number(row.default_deductible_usd),
    claimPortalUrl: row.claim_portal_url ?? undefined,
    supportPhone: row.support_phone ?? undefined,
    requiredDocs: requiredDocsSchema.parse(safeJsonParse(row.required_docs_json, [])),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
