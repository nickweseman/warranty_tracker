import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  applyHolidayWindow,
  buildActionQueue,
  computeCoverageLayers,
  diffDays,
} from '../shared/coverageEngine';
import type {
  ItemWithDetails,
  PaymentCard,
  PlanTemplate,
  RetailerPreset,
} from '../shared/schemas';

const sampleRetailer: RetailerPreset = {
  id: 'ret-1',
  name: 'Example Online',
  defaultReturnDays: 30,
  returnAnchor: 'delivery',
  freeReturn: true,
  restockingFeeNote: 'Free drop-off return.',
  returnPortalUrl: 'https://example.test/returns',
  supportPhone: '1-800-555-0100',
  holidayWindow: {
    startMonthDay: '11-01',
    endMonthDay: '12-31',
    extendedUntilMonthDay: '01-31',
  },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const sampleCard: PaymentCard = {
  id: 'card-1',
  nickname: 'Example Platinum',
  issuer: 'Example Bank',
  network: 'Amex',
  last4: '1234',
  extendedWarranty: {
    enabled: true,
    extraYears: 1,
    maxOriginalYears: 5,
    maxPerClaimUsd: 10000,
    stacksAfterThirdParty: false,
    portalUrl: 'https://example.test/ew',
    phone: '1-800-555-0199',
    requiredDocs: ['receipt', 'card_statement', 'warranty_terms'],
    termsSummary: 'Matches original warranty up to 1 additional year.',
  },
  returnProtection: {
    enabled: true,
    days: 90,
    maxPerItemUsd: 300,
    maxPerYearUsd: 1000,
    portalUrl: 'https://example.test/rp',
    phone: '1-800-555-0199',
    termsSummary: '90-day return protection.',
  },
  purchaseProtection: {
    enabled: true,
    days: 90,
    maxPerItemUsd: 1000,
    portalUrl: 'https://example.test/pp',
    phone: '1-800-555-0199',
    termsSummary: '90-day damage/theft protection.',
  },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const stackedPlan: PlanTemplate = {
  id: 'plan-1',
  provider: 'ExampleCare Stacked',
  defaultDurationMonths: 24,
  stackMode: 'stacked_after_mfg',
  defaultDeductibleUsd: 0,
  claimPortalUrl: 'https://example.test/plan',
  supportPhone: '1-800-555-0122',
  requiredDocs: ['receipt', 'serial_number', 'warranty_terms'],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('date arithmetic helpers', () => {
  it('handles addDays, diffDays, and month-end clamping in addMonths', () => {
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
    expect(diffDays('2026-12-28', '2027-01-04')).toBe(7);
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29'); // leap year
    expect(addMonths('2026-03-15', 12)).toBe('2027-03-15');
  });

  it('applies holiday return window across year boundary', () => {
    expect(applyHolidayWindow('2026-11-15', '2026-12-18', sampleRetailer.holidayWindow)).toBe(
      '2027-01-31'
    );
    expect(applyHolidayWindow('2026-06-10', '2026-07-10', sampleRetailer.holidayWindow)).toBe(
      '2026-07-10'
    );
  });
});

describe('computeCoverageLayers', () => {
  it('computes stacked return (holiday), card protections, mfg, 3rd-party, and card extended layers', () => {
    const layers = computeCoverageLayers({
      purchaseDate: '2026-11-20',
      deliveryDate: '2026-11-24',
      merchantName: 'Example Online',
      brand: 'Acme',
      retailer: sampleRetailer,
      paymentCard: sampleCard,
      manufacturerWarranty: { enabled: true, durationMonths: 12 },
      thirdPartyPlan: { enabled: true, template: stackedPlan, policyNumber: 'POL-42' },
    });

    const byKind = new Map(layers.map((l) => [l.kind, l]));
    expect(byKind.get('merchant_return')?.startDate).toBe('2026-11-24');
    expect(byKind.get('merchant_return')?.endDate).toBe('2027-01-31'); // holiday extended
    expect(byKind.get('card_return_protection')?.endDate).toBe('2027-02-18');
    expect(byKind.get('card_purchase_protection')?.endDate).toBe('2027-02-18');

    expect(byKind.get('manufacturer_warranty')?.startDate).toBe('2026-11-24');
    expect(byKind.get('manufacturer_warranty')?.endDate).toBe('2027-11-24');

    // Stacked after manufacturer warranty
    expect(byKind.get('third_party_warranty')?.startDate).toBe('2027-11-25');
    expect(byKind.get('third_party_warranty')?.endDate).toBe('2029-11-25');
    expect(byKind.get('third_party_warranty')?.policyNumber).toBe('POL-42');

    // Card extended stacks after mfg (stacksAfterThirdParty = false)
    expect(byKind.get('card_extended_warranty')?.startDate).toBe('2027-11-25');
    expect(byKind.get('card_extended_warranty')?.endDate).toBe('2028-11-25');
  });

  it('caps card extended warranty to original mfg duration and respects stacksAfterThirdParty', () => {
    const cardStacksAfterTp: PaymentCard = {
      ...sampleCard,
      extendedWarranty: {
        ...sampleCard.extendedWarranty,
        extraYears: 2,
        stacksAfterThirdParty: true,
      },
    };

    const layers = computeCoverageLayers({
      purchaseDate: '2026-05-01',
      merchantName: 'Local Shop',
      paymentCard: cardStacksAfterTp,
      merchantReturn: { enabled: false },
      manufacturerWarranty: { enabled: true, durationMonths: 6 },
      thirdPartyPlan: { enabled: true, template: stackedPlan },
    });

    const ew = layers.find((l) => l.kind === 'card_extended_warranty');
    const tp = layers.find((l) => l.kind === 'third_party_warranty');
    expect(tp?.startDate).toBe('2026-11-02');
    expect(tp?.endDate).toBe('2028-11-02');
    // Only +6 months because original mfg was 6 months (< 24m extraYears cap)
    expect(ew?.startDate).toBe('2028-11-03');
    expect(ew?.endDate).toBe('2029-05-03');
  });

  it('skips card extended warranty when manufacturer warranty exceeds maxOriginalYears', () => {
    const layers = computeCoverageLayers({
      purchaseDate: '2026-05-01',
      merchantName: 'Local Shop',
      paymentCard: sampleCard, // maxOriginalYears = 5 (60 months)
      merchantReturn: { enabled: false },
      manufacturerWarranty: { enabled: true, durationMonths: 72 },
    });

    expect(layers.some((l) => l.kind === 'card_extended_warranty')).toBe(false);
  });
});

describe('buildActionQueue', () => {
  it('buckets expiringSoon, next30Days, awaitingRefund, and missingInfo while respecting dismiss/snooze', () => {
    const baseItem = (overrides: Partial<ItemWithDetails>): ItemWithDetails => ({
      id: 'item-1',
      name: 'Sample Gadget',
      channel: 'online',
      merchantName: 'Example Online',
      purchaseDate: '2026-12-01',
      currency: 'USD',
      status: 'active',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      coverageLayers: [],
      attachments: [],
      ...overrides,
    });

    const items: ItemWithDetails[] = [
      baseItem({
        id: 'urgent-item',
        name: 'Urgent Monitor',
        coverageLayers: [
          {
            id: 'l-1',
            itemId: 'urgent-item',
            kind: 'merchant_return',
            providerName: 'Example Online',
            startDate: '2026-12-01',
            endDate: '2026-12-31', // 3d from 2026-12-28
            requiredDocs: ['receipt', 'order_number'],
            alertsMuted: false,
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
          },
          {
            id: 'l-2',
            itemId: 'urgent-item',
            kind: 'manufacturer_warranty',
            providerName: 'Acme',
            startDate: '2026-12-01',
            endDate: '2027-01-15', // 18d from 2026-12-28
            requiredDocs: ['serial_number'],
            alertsMuted: false,
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
          },
        ],
      }),
      baseItem({
        id: 'dismissed-item',
        name: 'Kept Keyboard',
        status: 'return_dismissed',
        coverageLayers: [
          {
            id: 'l-3',
            itemId: 'dismissed-item',
            kind: 'merchant_return',
            providerName: 'Example Online',
            startDate: '2026-12-01',
            endDate: '2026-12-30',
            requiredDocs: [],
            alertsMuted: false,
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
          },
        ],
      }),
      baseItem({
        id: 'refund-item',
        name: 'Returned Mouse',
        status: 'return_pending_refund',
        refundExpectedUsd: 79.99,
      }),
    ];

    const queue = buildActionQueue(items, '2026-12-28');
    expect(queue.expiringSoon.map((e) => e.layer.id)).toEqual(['l-1']);
    expect(queue.next30Days.map((e) => e.layer.id)).toEqual(['l-2']);
    expect(queue.awaitingRefund.map((i) => i.id)).toEqual(['refund-item']);
    expect(queue.missingInfo.map((m) => m.item.id)).toEqual(['urgent-item']);
  });
});
