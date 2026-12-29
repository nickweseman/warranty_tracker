import type { AttachmentSummary, CoverageLayer, Item } from './schemas';

export interface ReadinessCheck {
  key: string;
  label: string;
  satisfied: boolean;
  detail: string;
}

export interface LayerReadiness {
  ready: boolean;
  satisfiedCount: number;
  totalCount: number;
  checks: ReadinessCheck[];
}

const DOC_LABELS: Record<string, string> = {
  receipt: 'Receipt / Invoice',
  serial_number: 'Serial Number',
  order_number: 'Order Number',
  warranty_terms: 'Warranty Terms PDF',
  card_statement: 'Card Statement',
  serial_photo: 'Serial Sticker Photo',
  item_photo: 'Item Photo',
  claim_doc: 'Claim Document',
};

export function formatDocLabel(key: string): string {
  return (
    DOC_LABELS[key] ??
    key
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (ch) => ch.toUpperCase())
  );
}

export function evaluateLayerReadiness(
  item: Pick<Item, 'serialNumber' | 'orderNumber'>,
  layer: Pick<CoverageLayer, 'requiredDocs'>,
  attachments: AttachmentSummary[] = []
): LayerReadiness {
  const checks: ReadinessCheck[] = layer.requiredDocs.map((rawKey) => {
    const key = rawKey.trim().toLowerCase();
    const label = formatDocLabel(key);

    if (key === 'serial_number' || key === 'serial') {
      const hasSerialText = Boolean(item.serialNumber && item.serialNumber.trim().length > 0);
      const hasSerialPhoto = attachments.some((a) => a.kind === 'serial_photo');
      const satisfied = hasSerialText || hasSerialPhoto;
      return {
        key,
        label,
        satisfied,
        detail: hasSerialText
          ? `Recorded: ${item.serialNumber}`
          : hasSerialPhoto
            ? 'Serial photo in vault'
            : 'Add serial number in item details',
      };
    }

    if (key === 'order_number' || key === 'order') {
      const hasOrder = Boolean(item.orderNumber && item.orderNumber.trim().length > 0);
      return {
        key,
        label,
        satisfied: hasOrder,
        detail: hasOrder ? `Recorded: ${item.orderNumber}` : 'Add order number in item details',
      };
    }

    const matchingAttachment = attachments.find(
      (a) => a.kind === key || a.filename.toLowerCase().includes(key)
    );
    if (matchingAttachment) {
      return {
        key,
        label,
        satisfied: true,
        detail: `In vault: ${matchingAttachment.filename}`,
      };
    }

    return {
      key,
      label,
      satisfied: false,
      detail: 'Missing file in vault (uploads arrive in Phase 2)',
    };
  });

  const satisfiedCount = checks.filter((c) => c.satisfied).length;
  return {
    ready: checks.length === 0 || satisfiedCount === checks.length,
    satisfiedCount,
    totalCount: checks.length,
    checks,
  };
}

export function evaluateItemReadiness(
  item: Pick<Item, 'status' | 'serialNumber' | 'orderNumber'>,
  layers: CoverageLayer[],
  attachments: AttachmentSummary[],
  todayIso: string
): { ready: boolean; missingLabels: string[] } {
  const missingSet = new Set<string>();

  for (const layer of layers) {
    if (layer.endDate < todayIso) continue;
    if (layer.alertsMuted) continue;
    if (item.status === 'return_dismissed' && layer.kind === 'merchant_return') continue;
    if (item.status === 'return_pending_refund' && layer.kind === 'merchant_return') continue;

    const readiness = evaluateLayerReadiness(item, layer, attachments);
    for (const check of readiness.checks) {
      if (!check.satisfied) {
        missingSet.add(check.label);
      }
    }
  }

  const missingLabels = Array.from(missingSet);
  return {
    ready: missingLabels.length === 0,
    missingLabels,
  };
}
