import { describe, expect, it } from 'vitest';
import {
  paymentCardInputSchema,
  planTemplateInputSchema,
  retailerPresetInputSchema,
} from '../shared/schemas';
import { STARTER_PLANS, STARTER_RETAILERS } from '../shared/starterPresets';

describe('Zod preset schemas', () => {
  it('accepts a valid payment card profile with last4 only', () => {
    const parsed = paymentCardInputSchema.parse({
      nickname: 'Everyday Rewards Card',
      issuer: 'Example Bank',
      network: 'Visa',
      last4: '4242',
      extendedWarranty: {
        enabled: true,
        extraYears: 1,
        maxOriginalYears: 5,
        maxPerClaimUsd: 10000,
        stacksAfterThirdParty: false,
        portalUrl: 'https://example.com/claims',
        requiredDocs: ['receipt', 'receipt', 'card_statement'],
      },
    });

    expect(parsed.last4).toBe('4242');
    expect(parsed.extendedWarranty.requiredDocs).toEqual(['receipt', 'card_statement']);
    expect(parsed.returnProtection.enabled).toBe(false);
    expect(parsed.purchaseProtection.enabled).toBe(false);
  });

  it('rejects full card numbers (PAN) or non-4-digit last4', () => {
    const panResult = paymentCardInputSchema.safeParse({
      nickname: 'Bad Card',
      issuer: 'Example Bank',
      network: 'Visa',
      last4: '4111111111114242',
    });
    expect(panResult.success).toBe(false);

    const shortResult = paymentCardInputSchema.safeParse({
      nickname: 'Short Card',
      issuer: 'Example Bank',
      network: 'Visa',
      last4: '42',
    });
    expect(shortResult.success).toBe(false);

    const alphaResult = paymentCardInputSchema.safeParse({
      nickname: 'Alpha Card',
      issuer: 'Example Bank',
      network: 'Visa',
      last4: '12ab',
    });
    expect(alphaResult.success).toBe(false);
  });

  it('rejects non-http(s) portal URLs', () => {
    const res = retailerPresetInputSchema.safeParse({
      name: 'Unsafe Store',
      defaultReturnDays: 30,
      returnAnchor: 'delivery',
      freeReturn: true,
      returnPortalUrl: 'javascript:alert(1)',
    });
    expect(res.success).toBe(false);
  });

  it('validates retailer holiday window MM-DD format', () => {
    const valid = retailerPresetInputSchema.safeParse({
      name: 'Holiday Store',
      defaultReturnDays: 30,
      returnAnchor: 'delivery',
      freeReturn: true,
      holidayWindow: {
        startMonthDay: '11-01',
        endMonthDay: '12-31',
        extendedUntilMonthDay: '01-31',
      },
    });
    expect(valid.success).toBe(true);

    const invalid = retailerPresetInputSchema.safeParse({
      name: 'Bad Holiday Store',
      defaultReturnDays: 30,
      returnAnchor: 'delivery',
      freeReturn: true,
      holidayWindow: {
        startMonthDay: '13-01',
        endMonthDay: '12-31',
        extendedUntilMonthDay: '01-31',
      },
    });
    expect(invalid.success).toBe(false);
  });

  it('validates 3rd-party plan templates', () => {
    const valid = planTemplateInputSchema.safeParse({
      provider: 'Generic Care',
      defaultDurationMonths: 24,
      stackMode: 'stacked_after_mfg',
      defaultDeductibleUsd: 49,
      requiredDocs: ['receipt', 'serial_number'],
    });
    expect(valid.success).toBe(true);

    const invalid = planTemplateInputSchema.safeParse({
      provider: 'Zero Month Care',
      defaultDurationMonths: 0,
      stackMode: 'concurrent',
      defaultDeductibleUsd: -5,
    });
    expect(invalid.success).toBe(false);
  });

  it('validates all built-in starter retailers and plans', () => {
    for (const r of STARTER_RETAILERS) {
      expect(retailerPresetInputSchema.safeParse(r).success).toBe(true);
    }
    for (const p of STARTER_PLANS) {
      expect(planTemplateInputSchema.safeParse(p).success).toBe(true);
    }
  });
});
