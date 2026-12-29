import { describe, expect, it } from 'vitest';
import { generateClaimPacket } from '../shared/claimPacket';
import { evaluateLayerReadiness } from '../shared/claimReadiness';
import type {
  AttachmentSummary,
  CoverageLayer,
  Item,
  PaymentCard,
} from '../shared/schemas';

const sampleItem: Item = {
  id: 'item-1',
  name: 'Noise-Cancelling Headphones',
  brand: 'Acme Audio',
  model: 'ANC-900',
  serialNumber: 'SN-EXAMPLE-9001',
  category: 'Audio',
  notes: 'Left earcup crackles intermittently.',
  channel: 'online',
  merchantName: 'Example Electronics',
  orderNumber: 'ORD-555-777',
  purchaseDate: '2026-01-10',
  deliveryDate: '2026-01-14',
  subtotalUsd: 299.99,
  taxUsd: 24.0,
  totalUsd: 323.99,
  currency: 'USD',
  paymentCardId: 'card-1',
  status: 'active',
  createdAt: '2026-01-10T00:00:00Z',
  updatedAt: '2026-01-10T00:00:00Z',
};

const sampleCard: PaymentCard = {
  id: 'card-1',
  nickname: 'Example Rewards Card',
  issuer: 'Example Bank',
  network: 'Visa',
  last4: '4321',
  extendedWarranty: {
    enabled: true,
    extraYears: 1,
    maxOriginalYears: 3,
    maxPerClaimUsd: 10000,
    stacksAfterThirdParty: false,
    portalUrl: 'https://example.test/benefits',
    phone: '1-800-555-0199',
    requiredDocs: ['receipt', 'card_statement', 'warranty_terms'],
    termsSummary: 'Extends manufacturer warranty by 1 year up to $10,000.',
  },
  returnProtection: { enabled: false, days: 90, maxPerItemUsd: 300, maxPerYearUsd: 1000 },
  purchaseProtection: { enabled: false, days: 90, maxPerItemUsd: 1000 },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const sampleAttachments: AttachmentSummary[] = [
  {
    id: 'att-1',
    itemId: 'item-1',
    kind: 'receipt',
    filename: 'order-555-777.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 12345,
    r2Key: 'items/item-1/order-555-777.pdf',
    uploadedAt: '2026-01-10T00:00:00Z',
  },
];

describe('evaluateLayerReadiness', () => {
  it('checks item fields and vault attachments accurately', () => {
    const layer: CoverageLayer = {
      id: 'layer-1',
      itemId: 'item-1',
      kind: 'manufacturer_warranty',
      providerName: 'Acme Audio',
      startDate: '2026-01-14',
      endDate: '2027-01-14',
      requiredDocs: ['receipt', 'serial_number', 'warranty_terms'],
      alertsMuted: false,
      createdAt: '2026-01-10T00:00:00Z',
      updatedAt: '2026-01-10T00:00:00Z',
    };

    const readiness = evaluateLayerReadiness(sampleItem, layer, sampleAttachments);
    expect(readiness.ready).toBe(false);
    expect(readiness.satisfiedCount).toBe(2);
    expect(readiness.totalCount).toBe(3);
    expect(readiness.checks.find((c) => c.key === 'receipt')?.satisfied).toBe(true);
    expect(readiness.checks.find((c) => c.key === 'serial_number')?.satisfied).toBe(true);
    expect(readiness.checks.find((c) => c.key === 'warranty_terms')?.satisfied).toBe(false);
  });
});

describe('generateClaimPacket', () => {
  it('produces tailored markdown for card extended warranty with card last4 and MISSING flags', () => {
    const layer: CoverageLayer = {
      id: 'layer-ew',
      itemId: 'item-1',
      kind: 'card_extended_warranty',
      providerName: 'Example Rewards Card (Extended Warranty)',
      startDate: '2027-01-15',
      endDate: '2028-01-15',
      coverageCapUsd: 10000,
      portalUrl: 'https://example.test/benefits',
      phone: '1-800-555-0199',
      termsSummary: 'Extends manufacturer warranty by 1 year.',
      requiredDocs: ['receipt', 'card_statement', 'warranty_terms'],
      alertsMuted: false,
      createdAt: '2026-01-10T00:00:00Z',
      updatedAt: '2026-01-10T00:00:00Z',
    };

    const packet = generateClaimPacket({
      item: sampleItem,
      layer,
      paymentCard: sampleCard,
      attachments: sampleAttachments,
      todayIso: '2027-06-01',
    });

    expect(packet).toContain('# LLM Claim Packet — Noise-Cancelling Headphones (Card Extended Warranty)');
    expect(packet).toContain('SN-EXAMPLE-9001');
    expect(packet).toContain('ending in 4321');
    expect(packet).toContain('$323.99');
    expect(packet).toContain('[x] **Receipt / Invoice**');
    expect(packet).toContain('[ ] **MISSING: Card Statement**');
    expect(packet).toContain('[ ] **MISSING: Warranty Terms PDF**');
    expect(packet).toContain('https://example.test/benefits');
  });

  it('produces tailored markdown for merchant return window', () => {
    const layer: CoverageLayer = {
      id: 'layer-ret',
      itemId: 'item-1',
      kind: 'merchant_return',
      providerName: 'Example Electronics',
      startDate: '2026-01-14',
      endDate: '2026-02-13',
      freeReturn: true,
      portalUrl: 'https://example.test/returns',
      requiredDocs: ['order_number'],
      alertsMuted: false,
      createdAt: '2026-01-10T00:00:00Z',
      updatedAt: '2026-01-10T00:00:00Z',
    };

    const packet = generateClaimPacket({
      item: sampleItem,
      layer,
      paymentCard: sampleCard,
      todayIso: '2026-02-10',
    });

    expect(packet).toContain('Return Window');
    expect(packet).toContain('3 days remaining');
    expect(packet).toContain('Free Return**: Yes');
    expect(packet).toContain('[x] **Order Number**');
  });
});
