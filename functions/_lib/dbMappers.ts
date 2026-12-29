import {
  activeClaimSchema,
  extendedWarrantyBenefitSchema,
  extractedPurchaseSchema,
  holidayWindowSchema,
  inboxDraftAttachmentSchema,
  purchaseProtectionBenefitSchema,
  requiredDocsSchema,
  returnProtectionBenefitSchema,
  type AlertChannel,
  type AlertLogEntry,
  type AlertTriggerType,
  type AttachmentKind,
  type AttachmentSummary,
  type CoverageLayer,
  type CoverageLayerKind,
  type InboxDraft,
  type InboxDraftStatus,
  type Item,
  type ItemChannel,
  type ItemStatus,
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

export interface ItemRow {
  id: string;
  name: string;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  category: string | null;
  notes: string | null;
  channel: ItemChannel;
  merchant_name: string;
  retailer_preset_id: string | null;
  order_number: string | null;
  purchase_date: string;
  delivery_date: string | null;
  subtotal_usd: number | null;
  tax_usd: number | null;
  total_usd: number | null;
  currency: string;
  payment_card_id: string | null;
  order_url: string | null;
  status: ItemStatus;
  refund_expected_usd: number | null;
  refund_confirmed_date: string | null;
  active_claim_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface CoverageLayerRow {
  id: string;
  item_id: string;
  kind: CoverageLayerKind;
  provider_name: string;
  policy_number: string | null;
  start_date: string;
  end_date: string;
  free_return: number | null;
  deductible_usd: number | null;
  coverage_cap_usd: number | null;
  portal_url: string | null;
  phone: string | null;
  terms_summary: string | null;
  required_docs_json: string;
  alerts_muted: number;
  snoozed_until: string | null;
  created_at: string;
  updated_at: string;
}

export interface AttachmentRow {
  id: string;
  item_id: string;
  kind: AttachmentKind;
  filename: string;
  mime_type: string;
  size_bytes: number;
  r2_key: string;
  uploaded_at: string;
}

export function mapItemRow(row: ItemRow): Item {
  const rawClaim = safeJsonParse(row.active_claim_json, null);
  const activeClaim = rawClaim ? activeClaimSchema.parse(rawClaim) : null;

  return {
    id: row.id,
    name: row.name,
    brand: row.brand ?? undefined,
    model: row.model ?? undefined,
    serialNumber: row.serial_number ?? undefined,
    category: row.category ?? undefined,
    notes: row.notes ?? undefined,
    channel: row.channel,
    merchantName: row.merchant_name,
    retailerPresetId: row.retailer_preset_id ?? undefined,
    orderNumber: row.order_number ?? undefined,
    purchaseDate: row.purchase_date,
    deliveryDate: row.delivery_date ?? undefined,
    subtotalUsd: row.subtotal_usd === null ? undefined : Number(row.subtotal_usd),
    taxUsd: row.tax_usd === null ? undefined : Number(row.tax_usd),
    totalUsd: row.total_usd === null ? undefined : Number(row.total_usd),
    currency: row.currency,
    paymentCardId: row.payment_card_id ?? undefined,
    orderUrl: row.order_url ?? undefined,
    status: row.status,
    refundExpectedUsd:
      row.refund_expected_usd === null ? undefined : Number(row.refund_expected_usd),
    refundConfirmedDate: row.refund_confirmed_date ?? undefined,
    activeClaim,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapCoverageLayerRow(row: CoverageLayerRow): CoverageLayer {
  return {
    id: row.id,
    itemId: row.item_id,
    kind: row.kind,
    providerName: row.provider_name,
    policyNumber: row.policy_number ?? undefined,
    startDate: row.start_date,
    endDate: row.end_date,
    freeReturn: row.free_return === null ? undefined : Boolean(row.free_return),
    deductibleUsd: row.deductible_usd === null ? undefined : Number(row.deductible_usd),
    coverageCapUsd: row.coverage_cap_usd === null ? undefined : Number(row.coverage_cap_usd),
    portalUrl: row.portal_url ?? undefined,
    phone: row.phone ?? undefined,
    termsSummary: row.terms_summary ?? undefined,
    requiredDocs: requiredDocsSchema.parse(safeJsonParse(row.required_docs_json, [])),
    alertsMuted: Boolean(row.alerts_muted),
    snoozedUntil: row.snoozed_until ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapAttachmentRow(row: AttachmentRow): AttachmentSummary {
  return {
    id: row.id,
    itemId: row.item_id,
    kind: row.kind,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    r2Key: row.r2_key,
    uploadedAt: row.uploaded_at,
  };
}

export interface AlertLogRow {
  id: string;
  item_id: string;
  layer_id: string | null;
  trigger_type: AlertTriggerType;
  channel: AlertChannel;
  sent_at: string;
  dedupe_key: string;
}

export function mapAlertLogRow(row: AlertLogRow): AlertLogEntry {
  return {
    id: row.id,
    itemId: row.item_id,
    layerId: row.layer_id ?? null,
    triggerType: row.trigger_type,
    channel: row.channel,
    sentAt: row.sent_at,
    dedupeKey: row.dedupe_key,
  };
}

export interface InboxDraftRow {
  id: string;
  status: InboxDraftStatus;
  from_address: string;
  subject: string;
  received_at: string;
  message_id: string | null;
  raw_text_excerpt: string | null;
  extracted_json: string | null;
  attachments_json: string;
  extraction_error: string | null;
  created_item_ids_json: string;
  created_at: string;
  updated_at: string;
}

export function mapInboxDraftRow(row: InboxDraftRow): InboxDraft {
  const rawExtracted = safeJsonParse(row.extracted_json, null);
  const extractedParsed = rawExtracted ? extractedPurchaseSchema.safeParse(rawExtracted) : null;
  const rawAttachments = safeJsonParse(row.attachments_json, []);
  const attachments = Array.isArray(rawAttachments)
    ? rawAttachments
        .map((a) => inboxDraftAttachmentSchema.safeParse(a))
        .filter((r) => r.success)
        .map((r) => r.data)
    : [];
  const rawCreated = safeJsonParse(row.created_item_ids_json, []);
  const createdItemIds = Array.isArray(rawCreated)
    ? rawCreated.filter((id): id is string => typeof id === 'string')
    : [];

  return {
    id: row.id,
    status: row.status,
    fromAddress: row.from_address,
    subject: row.subject,
    receivedAt: row.received_at,
    messageId: row.message_id ?? undefined,
    rawTextExcerpt: row.raw_text_excerpt ?? undefined,
    extracted: extractedParsed?.success ? extractedParsed.data : null,
    attachments,
    extractionError: row.extraction_error ?? undefined,
    createdItemIds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
