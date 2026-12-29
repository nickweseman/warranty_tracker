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
