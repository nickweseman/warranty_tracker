import { z } from 'zod';

const optionalTrimmedString = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined));

const optionalHttpUrl = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined))
  .refine(
    (v) => {
      if (!v) return true;
      try {
        const parsed = new URL(v);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid http:// or https:// URL' }
  );

const monthDayRegex = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!isoDateRegex.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export const isoDateSchema = z
  .string()
  .trim()
  .refine(isValidIsoDate, { message: 'Must be a valid YYYY-MM-DD date' });

export const optionalIsoDateSchema = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v) => (v && v.length > 0 ? v : undefined))
  .refine((v) => (v === undefined ? true : isValidIsoDate(v)), {
    message: 'Must be a valid YYYY-MM-DD date',
  });

export const requiredDocsSchema = z
  .array(z.string().trim().min(1))
  .default([])
  .transform((arr) => Array.from(new Set(arr)));

export const extendedWarrantyBenefitSchema = z.object({
  enabled: z.boolean().default(false),
  extraYears: z.number().min(0).max(10).default(1),
  maxOriginalYears: z.number().min(0).max(20).default(5),
  maxPerClaimUsd: z.number().min(0).max(1000000).default(10000),
  stacksAfterThirdParty: z.boolean().default(false),
  portalUrl: optionalHttpUrl,
  phone: optionalTrimmedString,
  requiredDocs: requiredDocsSchema,
  termsSummary: optionalTrimmedString,
  termsAssetId: optionalTrimmedString,
});

export const returnProtectionBenefitSchema = z.object({
  enabled: z.boolean().default(false),
  days: z.number().int().min(0).max(365).default(90),
  maxPerItemUsd: z.number().min(0).max(100000).default(300),
  maxPerYearUsd: z.number().min(0).max(1000000).default(1000),
  portalUrl: optionalHttpUrl,
  phone: optionalTrimmedString,
  termsSummary: optionalTrimmedString,
});

export const purchaseProtectionBenefitSchema = z.object({
  enabled: z.boolean().default(false),
  days: z.number().int().min(0).max(365).default(90),
  maxPerItemUsd: z.number().min(0).max(100000).default(1000),
  portalUrl: optionalHttpUrl,
  phone: optionalTrimmedString,
  termsSummary: optionalTrimmedString,
});

export const paymentCardInputSchema = z.object({
  nickname: z.string().trim().min(1, 'Card nickname is required').max(100),
  issuer: z.string().trim().min(1, 'Issuer is required').max(80),
  network: z.string().trim().min(1, 'Network is required').max(40),
  last4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, 'Enter exactly the last 4 digits (never a full card number)'),
  extendedWarranty: extendedWarrantyBenefitSchema.default({}),
  returnProtection: returnProtectionBenefitSchema.default({}),
  purchaseProtection: purchaseProtectionBenefitSchema.default({}),
});

export const paymentCardSchema = paymentCardInputSchema.extend({
  id: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const holidayWindowSchema = z.object({
  startMonthDay: z
    .string()
    .trim()
    .regex(monthDayRegex, 'Use MM-DD format (e.g. 11-01)'),
  endMonthDay: z
    .string()
    .trim()
    .regex(monthDayRegex, 'Use MM-DD format (e.g. 12-31)'),
  extendedUntilMonthDay: z
    .string()
    .trim()
    .regex(monthDayRegex, 'Use MM-DD format (e.g. 01-31)'),
});

export const retailerPresetInputSchema = z.object({
  name: z.string().trim().min(1, 'Retailer name is required').max(100),
  defaultReturnDays: z.number().int().min(0).max(3650),
  returnAnchor: z.enum(['delivery', 'purchase']),
  freeReturn: z.boolean().default(true),
  restockingFeeNote: optionalTrimmedString,
  returnPortalUrl: optionalHttpUrl,
  supportPhone: optionalTrimmedString,
  holidayWindow: holidayWindowSchema.nullable().optional(),
});

export const retailerPresetSchema = retailerPresetInputSchema.extend({
  id: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const planTemplateInputSchema = z.object({
  provider: z.string().trim().min(1, 'Provider name is required').max(100),
  defaultDurationMonths: z.number().int().min(1).max(240),
  stackMode: z.enum(['concurrent', 'stacked_after_mfg']),
  defaultDeductibleUsd: z.number().min(0).max(100000).default(0),
  claimPortalUrl: optionalHttpUrl,
  supportPhone: optionalTrimmedString,
  requiredDocs: requiredDocsSchema,
});

export const planTemplateSchema = planTemplateInputSchema.extend({
  id: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ExtendedWarrantyBenefit = z.infer<typeof extendedWarrantyBenefitSchema>;
export type ReturnProtectionBenefit = z.infer<typeof returnProtectionBenefitSchema>;
export type PurchaseProtectionBenefit = z.infer<typeof purchaseProtectionBenefitSchema>;
export type PaymentCardInput = z.infer<typeof paymentCardInputSchema>;
export type PaymentCard = z.infer<typeof paymentCardSchema>;

export type HolidayWindow = z.infer<typeof holidayWindowSchema>;
export type RetailerPresetInput = z.infer<typeof retailerPresetInputSchema>;
export type RetailerPreset = z.infer<typeof retailerPresetSchema>;

export type PlanTemplateInput = z.infer<typeof planTemplateInputSchema>;
export type PlanTemplate = z.infer<typeof planTemplateSchema>;

// --- Phase 1: Items, Coverage Layers, Attachments & Actions ---

export const itemChannelSchema = z.enum(['online', 'in_person']);

export const itemStatusSchema = z.enum([
  'active',
  'return_dismissed',
  'return_pending_refund',
  'claim_open',
  'returned',
  'replaced',
  'archived',
]);

export const coverageLayerKindSchema = z.enum([
  'merchant_return',
  'card_return_protection',
  'card_purchase_protection',
  'manufacturer_warranty',
  'third_party_warranty',
  'card_extended_warranty',
]);

export const attachmentKindSchema = z.enum([
  'receipt',
  'serial_photo',
  'item_photo',
  'warranty_terms',
  'card_statement',
  'claim_doc',
]);

export const attachmentSummarySchema = z.object({
  id: z.string().min(1),
  itemId: z.string().min(1),
  kind: attachmentKindSchema,
  filename: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  r2Key: z.string().min(1),
  uploadedAt: z.string(),
});

export const activeClaimSchema = z.object({
  layerId: optionalTrimmedString,
  claimNumber: optionalTrimmedString,
  rmaNumber: optionalTrimmedString,
  carrierTracking: optionalTrimmedString,
  openedDate: optionalIsoDateSchema,
  notes: optionalTrimmedString,
});

const optionalNonNegMoney = z
  .number()
  .min(0)
  .max(10000000)
  .optional()
  .nullable()
  .transform((v) => (v === null || v === undefined || Number.isNaN(v) ? undefined : v));

export const coverageLayerInputSchema = z
  .object({
    id: optionalTrimmedString,
    kind: coverageLayerKindSchema,
    providerName: z.string().trim().min(1, 'Provider name is required').max(120),
    policyNumber: optionalTrimmedString,
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    freeReturn: z.boolean().optional(),
    deductibleUsd: optionalNonNegMoney,
    coverageCapUsd: optionalNonNegMoney,
    portalUrl: optionalHttpUrl,
    phone: optionalTrimmedString,
    termsSummary: optionalTrimmedString,
    requiredDocs: requiredDocsSchema,
    alertsMuted: z.boolean().default(false),
    snoozedUntil: optionalIsoDateSchema,
  })
  .refine((layer) => layer.endDate >= layer.startDate, {
    message: 'Coverage end date must be on or after start date',
    path: ['endDate'],
  });

export const coverageLayerSchema = z.object({
  id: z.string().min(1),
  itemId: z.string().min(1),
  kind: coverageLayerKindSchema,
  providerName: z.string().min(1),
  policyNumber: z.string().optional(),
  startDate: isoDateSchema,
  endDate: isoDateSchema,
  freeReturn: z.boolean().optional(),
  deductibleUsd: z.number().optional(),
  coverageCapUsd: z.number().optional(),
  portalUrl: z.string().optional(),
  phone: z.string().optional(),
  termsSummary: z.string().optional(),
  requiredDocs: z.array(z.string()),
  alertsMuted: z.boolean(),
  snoozedUntil: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const itemInputSchema = z.object({
  name: z.string().trim().min(1, 'Item name is required').max(160),
  brand: optionalTrimmedString,
  model: optionalTrimmedString,
  serialNumber: optionalTrimmedString,
  category: optionalTrimmedString,
  notes: optionalTrimmedString,
  channel: itemChannelSchema.default('online'),
  merchantName: z.string().trim().min(1, 'Merchant name is required').max(120),
  retailerPresetId: optionalTrimmedString,
  orderNumber: optionalTrimmedString,
  purchaseDate: isoDateSchema,
  deliveryDate: optionalIsoDateSchema,
  subtotalUsd: optionalNonNegMoney,
  taxUsd: optionalNonNegMoney,
  totalUsd: optionalNonNegMoney,
  currency: z
    .string()
    .trim()
    .min(3)
    .max(3)
    .default('USD')
    .transform((v) => v.toUpperCase()),
  paymentCardId: optionalTrimmedString,
  orderUrl: optionalHttpUrl,
  status: itemStatusSchema.default('active'),
  refundExpectedUsd: optionalNonNegMoney,
  refundConfirmedDate: optionalIsoDateSchema,
  activeClaim: activeClaimSchema.nullable().optional(),
  coverageLayers: z.array(coverageLayerInputSchema).default([]),
});

export const itemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  brand: z.string().optional(),
  model: z.string().optional(),
  serialNumber: z.string().optional(),
  category: z.string().optional(),
  notes: z.string().optional(),
  channel: itemChannelSchema,
  merchantName: z.string().min(1),
  retailerPresetId: z.string().optional(),
  orderNumber: z.string().optional(),
  purchaseDate: isoDateSchema,
  deliveryDate: z.string().optional(),
  subtotalUsd: z.number().optional(),
  taxUsd: z.number().optional(),
  totalUsd: z.number().optional(),
  currency: z.string(),
  paymentCardId: z.string().optional(),
  orderUrl: z.string().optional(),
  status: itemStatusSchema,
  refundExpectedUsd: z.number().optional(),
  refundConfirmedDate: z.string().optional(),
  activeClaim: activeClaimSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const itemWithDetailsSchema = itemSchema.extend({
  coverageLayers: z.array(coverageLayerSchema),
  attachments: z.array(attachmentSummarySchema),
});

export const itemActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('dismiss_return') }),
  z.object({ action: z.literal('restore_return') }),
  z.object({
    action: z.literal('snooze_layer'),
    layerId: z.string().min(1),
    snoozedUntil: isoDateSchema.nullable(),
  }),
  z.object({
    action: z.literal('mute_layer'),
    layerId: z.string().min(1),
    alertsMuted: z.boolean(),
  }),
  z.object({
    action: z.literal('start_return'),
    refundExpectedUsd: optionalNonNegMoney,
    rmaNumber: optionalTrimmedString,
    carrierTracking: optionalTrimmedString,
    notes: optionalTrimmedString,
  }),
  z.object({
    action: z.literal('confirm_refund'),
    refundConfirmedDate: isoDateSchema,
  }),
  z.object({
    action: z.literal('open_claim'),
    layerId: optionalTrimmedString,
    claimNumber: optionalTrimmedString,
    rmaNumber: optionalTrimmedString,
    carrierTracking: optionalTrimmedString,
    openedDate: optionalIsoDateSchema,
    notes: optionalTrimmedString,
  }),
  z.object({
    action: z.literal('update_claim'),
    layerId: optionalTrimmedString,
    claimNumber: optionalTrimmedString,
    rmaNumber: optionalTrimmedString,
    carrierTracking: optionalTrimmedString,
    openedDate: optionalIsoDateSchema,
    notes: optionalTrimmedString,
    refundExpectedUsd: optionalNonNegMoney,
  }),
  z.object({
    action: z.literal('set_status'),
    status: itemStatusSchema,
  }),
]);

export type ItemChannel = z.infer<typeof itemChannelSchema>;
export type ItemStatus = z.infer<typeof itemStatusSchema>;
export type CoverageLayerKind = z.infer<typeof coverageLayerKindSchema>;
export type AttachmentKind = z.infer<typeof attachmentKindSchema>;
export type AttachmentSummary = z.infer<typeof attachmentSummarySchema>;
export type ActiveClaim = z.infer<typeof activeClaimSchema>;
export type CoverageLayerInput = z.infer<typeof coverageLayerInputSchema>;
export type CoverageLayer = z.infer<typeof coverageLayerSchema>;
export type ItemInput = z.infer<typeof itemInputSchema>;
export type Item = z.infer<typeof itemSchema>;
export type ItemWithDetails = z.infer<typeof itemWithDetailsSchema>;
export type ItemAction = z.infer<typeof itemActionSchema>;

// --- Phase 2: Attachments & AI Extraction ---

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB

export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
  'text/plain',
  'text/html',
] as const;

export const ATTACHMENT_KIND_LABELS: Record<AttachmentKind, string> = {
  receipt: 'Receipt / Invoice',
  serial_photo: 'Serial Sticker Photo',
  item_photo: 'Item Photo',
  warranty_terms: 'Warranty Terms PDF',
  card_statement: 'Card Statement',
  claim_doc: 'Claim Document',
};

const optionalLast4Schema = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined))
  .refine((v) => v === undefined || /^\d{4}$/.test(v), {
    message: 'cardLast4 must be exactly 4 digits (never a full card number)',
  });

const optionalTrimmedNullable = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined));

const optionalHttpUrlNullable = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined))
  .refine(
    (v) => {
      if (!v) return true;
      try {
        const parsed = new URL(v);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid http:// or https:// URL' }
  );

export const extractModeSchema = z.enum(['purchase', 'serial']);

export const extractedLineItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  brand: optionalTrimmedNullable,
  model: optionalTrimmedNullable,
  serialNumber: optionalTrimmedNullable,
  category: optionalTrimmedNullable,
  quantity: z.number().int().min(1).max(100).default(1),
  unitPriceUsd: optionalNonNegMoney,
  notes: optionalTrimmedNullable,
});

export const extractedPurchaseSchema = z.object({
  channel: itemChannelSchema.default('online'),
  merchantName: optionalTrimmedNullable,
  orderNumber: optionalTrimmedNullable,
  orderUrl: optionalHttpUrlNullable,
  purchaseDate: optionalIsoDateSchema,
  deliveryDate: optionalIsoDateSchema,
  currency: z
    .string()
    .trim()
    .nullable()
    .optional()
    .transform((v) => (v && v.length === 3 ? v.toUpperCase() : 'USD')),
  cardLast4: optionalLast4Schema,
  subtotalUsd: optionalNonNegMoney,
  taxUsd: optionalNonNegMoney,
  totalUsd: optionalNonNegMoney,
  lineItems: z.array(extractedLineItemSchema).default([]),
});

export const extractedSerialSchema = z.object({
  brand: optionalTrimmedNullable,
  model: optionalTrimmedNullable,
  serialNumber: optionalTrimmedNullable,
  notes: optionalTrimmedNullable,
});

export type ExtractMode = z.infer<typeof extractModeSchema>;
export type ExtractedLineItem = z.infer<typeof extractedLineItemSchema>;
export type ExtractedPurchase = z.infer<typeof extractedPurchaseSchema>;
export type ExtractedSerial = z.infer<typeof extractedSerialSchema>;

// --- Phase 3: Alerts & Full Backup/Restore ---

export const alertTriggerTypeSchema = z.enum([
  'return_7d',
  'return_2d',
  'return_0d',
  'warranty_30d',
  'warranty_7d',
  'refund_watchdog_10d',
]);

export const alertChannelSchema = z.enum(['email', 'push']);

export const alertLogSchema = z.object({
  id: z.string().min(1),
  itemId: z.string().min(1),
  layerId: z.string().nullable().optional(),
  triggerType: alertTriggerTypeSchema,
  channel: alertChannelSchema,
  sentAt: z.string(),
  dedupeKey: z.string().min(1),
});

export const backupPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  exportedAt: z.string(),
  paymentCards: z.array(paymentCardSchema),
  retailerPresets: z.array(retailerPresetSchema),
  planTemplates: z.array(planTemplateSchema),
  items: z.array(itemSchema),
  coverageLayers: z.array(coverageLayerSchema),
  attachments: z.array(attachmentSummarySchema),
  alertLog: z.array(alertLogSchema).default([]),
});

export type AlertTriggerType = z.infer<typeof alertTriggerTypeSchema>;
export type AlertChannel = z.infer<typeof alertChannelSchema>;
export type AlertLogEntry = z.infer<typeof alertLogSchema>;
export type BackupPayload = z.infer<typeof backupPayloadSchema>;

// --- Phase 4: Dual-Auth MCP & Email-Forwarding Capture Inbox ---

export const MCP_SCOPES = ['warranty:read', 'warranty:write'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const inboxDraftStatusSchema = z.enum(['needs_review', 'approved', 'discarded']);

export const inboxDraftAttachmentSchema = z.object({
  filename: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  r2Key: z.string().min(1),
  kind: attachmentKindSchema.default('receipt'),
});

export const inboxDraftSchema = z.object({
  id: z.string().min(1),
  status: inboxDraftStatusSchema,
  fromAddress: z.string(),
  subject: z.string(),
  receivedAt: z.string(),
  messageId: z.string().optional(),
  rawTextExcerpt: z.string().optional(),
  extracted: extractedPurchaseSchema.nullable().optional(),
  attachments: z.array(inboxDraftAttachmentSchema).default([]),
  extractionError: z.string().optional(),
  createdItemIds: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const inboxApproveSchema = z.object({
  items: z.array(itemInputSchema).min(1, 'Select at least one item to approve'),
  attachInboxFiles: z.boolean().default(true),
});

export type InboxDraftStatus = z.infer<typeof inboxDraftStatusSchema>;
export type InboxDraftAttachment = z.infer<typeof inboxDraftAttachmentSchema>;
export type InboxDraft = z.infer<typeof inboxDraftSchema>;
export type InboxApproveInput = z.infer<typeof inboxApproveSchema>;
