import { COVERAGE_KIND_LABELS, diffDays } from './coverageEngine';
import { evaluateLayerReadiness } from './claimReadiness';
import type {
  AttachmentSummary,
  CoverageLayer,
  CoverageLayerKind,
  Item,
  PaymentCard,
  RetailerPreset,
} from './schemas';

export interface ClaimPacketInput {
  item: Item;
  layer: CoverageLayer;
  paymentCard?: PaymentCard | null;
  retailer?: RetailerPreset | null;
  attachments?: AttachmentSummary[];
  todayIso: string;
}

function formatMoney(amount?: number, currency = 'USD'): string {
  if (amount === undefined || amount === null || Number.isNaN(amount)) return 'Not recorded';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
  } catch {
    return `$${amount.toFixed(2)} ${currency}`;
  }
}

function getLayerGoalInstructions(kind: CoverageLayerKind): string[] {
  switch (kind) {
    case 'merchant_return':
      return [
        'Draft a concise, polite return / refund request for the merchant support team or return portal.',
        'Confirm whether the return is within the eligible window (noting any holiday extension) and flag any restocking fee caveats.',
        'List the exact fields I need to paste into the return portal and highlight any missing info below.',
      ];
    case 'card_return_protection':
      return [
        'Draft a credit card Return Protection claim because the merchant will not accept the return.',
        'Map the purchase details below to the card benefit portal fields and verify the item amount against the per-item coverage cap.',
        'Call out any missing required documents I should gather before submitting.',
      ];
    case 'card_purchase_protection':
      return [
        'Draft a credit card Purchase Protection claim for damage or theft within the coverage window.',
        'Ask me 2–3 quick questions to describe the incident date and what happened, then produce the ready-to-submit claim statement.',
        'Verify the claim amount against the per-item cap and list any missing required documents.',
      ];
    case 'manufacturer_warranty':
      return [
        'Draft a manufacturer warranty claim / RMA request (both a concise portal submission and an email/chat version).',
        'Ask me briefly to describe the defect/symptom if not already in Notes, then incorporate it clearly.',
        'Verify proof-of-purchase and serial number readiness and flag any missing items below.',
      ];
    case 'third_party_warranty':
      return [
        'Draft a 3rd-party protection plan claim ready to submit to the plan administrator.',
        'Note the policy number, deductible, and whether this plan is concurrent or stacked after the manufacturer warranty.',
        'Map all item/purchase details to standard claim portal fields and flag any missing required documents.',
      ];
    case 'card_extended_warranty':
      return [
        'Draft a credit card Extended Warranty claim covering a failure after the original warranty expired.',
        'Clearly summarize the original manufacturer warranty dates, how the card extended warranty stacks after it, and the coverage cap.',
        'List every required document (receipt, card statement, original warranty terms, repair estimate if needed) and flag any MISSING items below.',
      ];
  }
}

export function generateClaimPacket(input: ClaimPacketInput): string {
  const { item, layer, paymentCard, retailer, attachments = [], todayIso } = input;
  const layerLabel = COVERAGE_KIND_LABELS[layer.kind];
  const daysRemaining = diffDays(todayIso, layer.endDate);
  const readiness = evaluateLayerReadiness(item, layer, attachments);

  const daysText =
    daysRemaining > 0
      ? `${daysRemaining} day${daysRemaining === 1 ? '' : 's'} remaining`
      : daysRemaining === 0
        ? 'Expires TODAY'
        : `Expired ${Math.abs(daysRemaining)} day${Math.abs(daysRemaining) === 1 ? '' : 's'} ago`;

  const lines: string[] = [];

  lines.push(`# LLM Claim Packet — ${item.name} (${layerLabel})`);
  lines.push(`Generated: ${todayIso}`);
  lines.push('');

  lines.push('## 1. Goal & Instructions');
  for (const step of getLayerGoalInstructions(layer.kind)) {
    lines.push(`- ${step}`);
  }
  lines.push('');

  lines.push('## 2. Item & Proof of Purchase');
  lines.push(`- **Item**: ${item.name}`);
  lines.push(`- **Brand / Model**: ${item.brand ?? 'Not recorded'} / ${item.model ?? 'Not recorded'}`);
  lines.push(`- **Serial Number**: ${item.serialNumber ?? 'MISSING'}`);
  if (item.category) lines.push(`- **Category**: ${item.category}`);
  lines.push(`- **Purchase Channel**: ${item.channel === 'online' ? 'Online' : 'In-Person'}`);
  lines.push(`- **Merchant**: ${item.merchantName}`);
  lines.push(`- **Order Number**: ${item.orderNumber ?? 'Not recorded'}`);
  if (item.orderUrl) lines.push(`- **Order URL**: ${item.orderUrl}`);
  lines.push(`- **Purchase Date**: ${item.purchaseDate}`);
  if (item.deliveryDate) lines.push(`- **Delivery Date**: ${item.deliveryDate}`);
  lines.push(
    `- **Amount**: Total ${formatMoney(item.totalUsd, item.currency)} (Subtotal: ${formatMoney(
      item.subtotalUsd,
      item.currency
    )}, Tax: ${formatMoney(item.taxUsd, item.currency)})`
  );
  if (paymentCard) {
    lines.push(
      `- **Payment Card**: ${paymentCard.nickname} (${paymentCard.issuer} ${paymentCard.network}, ending in ${paymentCard.last4})`
    );
  } else {
    lines.push('- **Payment Card**: Not linked');
  }
  if (retailer?.restockingFeeNote && layer.kind === 'merchant_return') {
    lines.push(`- **Retailer Policy Note**: ${retailer.restockingFeeNote}`);
  }
  if (item.notes) {
    lines.push(`- **Item Notes**: ${item.notes}`);
  }
  lines.push('');

  lines.push('## 3. Active Coverage Layer Details');
  lines.push(`- **Coverage Type**: ${layerLabel}`);
  lines.push(`- **Provider**: ${layer.providerName}`);
  if (layer.policyNumber) lines.push(`- **Policy / Plan #**: ${layer.policyNumber}`);
  lines.push(`- **Coverage Window**: ${layer.startDate} to ${layer.endDate} (${daysText})`);
  if (layer.kind === 'merchant_return' && layer.freeReturn !== undefined) {
    lines.push(`- **Free Return**: ${layer.freeReturn ? 'Yes' : 'No / Check fees'}`);
  }
  if (layer.deductibleUsd !== undefined) {
    lines.push(`- **Deductible**: ${formatMoney(layer.deductibleUsd, item.currency)}`);
  }
  if (layer.coverageCapUsd !== undefined) {
    lines.push(`- **Coverage Cap**: ${formatMoney(layer.coverageCapUsd, item.currency)}`);
  }
  lines.push(`- **Claim / Return Portal**: ${layer.portalUrl ?? 'Not recorded'}`);
  lines.push(`- **Support Phone**: ${layer.phone ?? 'Not recorded'}`);
  if (layer.termsSummary) {
    lines.push(`- **Terms Summary**: ${layer.termsSummary}`);
  }
  lines.push('');

  lines.push(
    `## 4. Supporting Document Inventory (${readiness.satisfiedCount}/${readiness.totalCount} Ready)`
  );
  if (readiness.checks.length === 0) {
    lines.push('- No specific required documents configured for this layer.');
  } else {
    for (const check of readiness.checks) {
      if (check.satisfied) {
        lines.push(`- [x] **${check.label}** — ${check.detail}`);
      } else {
        lines.push(`- [ ] **MISSING: ${check.label}** — ${check.detail}`);
      }
    }
  }
  if (attachments.length > 0) {
    lines.push('');
    lines.push('**Vault Files Attached:**');
    for (const att of attachments) {
      lines.push(`- \`${att.filename}\` (${att.kind}, ${att.mimeType})`);
    }
  }

  if (item.activeClaim) {
    lines.push('');
    lines.push('## 5. Active Claim / Return Tracking');
    if (item.activeClaim.claimNumber) lines.push(`- **Claim #**: ${item.activeClaim.claimNumber}`);
    if (item.activeClaim.rmaNumber) lines.push(`- **RMA #**: ${item.activeClaim.rmaNumber}`);
    if (item.activeClaim.carrierTracking) {
      lines.push(`- **Carrier Tracking**: ${item.activeClaim.carrierTracking}`);
    }
    if (item.activeClaim.openedDate) lines.push(`- **Opened Date**: ${item.activeClaim.openedDate}`);
    if (item.activeClaim.notes) lines.push(`- **Tracking Notes**: ${item.activeClaim.notes}`);
  }

  return lines.join('\n');
}
