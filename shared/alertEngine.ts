import { generateClaimPacket } from './claimPacket';
import { COVERAGE_KIND_LABELS, diffDays, isLayerActionable } from './coverageEngine';
import type {
  AlertTriggerType,
  CoverageLayer,
  ItemWithDetails,
  PaymentCard,
  RetailerPreset,
} from './schemas';

export interface DueAlert {
  item: ItemWithDetails;
  layer: CoverageLayer | null;
  triggerType: AlertTriggerType;
  dedupeKey: string;
  daysRemaining: number | null;
  daysWaiting: number | null;
  subject: string;
  headline: string;
  claimPacketMarkdown: string;
}

export interface EvaluateAlertsInput {
  items: ItemWithDetails[];
  cards: PaymentCard[];
  retailers: RetailerPreset[];
  todayIso: string;
  sentDedupeKeys?: ReadonlySet<string>;
}

export function getChicagoHour(now: Date = new Date()): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hour: '2-digit',
    hour12: false,
  });
  const parsed = Number(formatter.format(now));
  return parsed === 24 ? 0 : parsed;
}

export function buildDedupeKey(params: {
  triggerType: AlertTriggerType;
  itemId: string;
  layerId?: string | null;
  anchorDate: string;
}): string {
  const target = params.layerId ?? 'refund';
  return `${params.triggerType}:${params.itemId}:${target}:${params.anchorDate}`;
}

export function generateRefundWatchdogPacket(params: {
  item: ItemWithDetails;
  paymentCard?: PaymentCard | null;
  retailer?: RetailerPreset | null;
  todayIso: string;
  openedDate: string;
  daysWaiting: number;
}): string {
  const { item, paymentCard, retailer, todayIso, openedDate, daysWaiting } = params;
  const expected =
    item.refundExpectedUsd !== undefined
      ? `$${item.refundExpectedUsd.toFixed(2)} ${item.currency}`
      : item.totalUsd !== undefined
        ? `$${item.totalUsd.toFixed(2)} ${item.currency}`
        : 'Not recorded';

  const lines: string[] = [
    `# LLM Refund Follow-Up Packet — ${item.name}`,
    `Generated: ${todayIso}`,
    '',
    '## 1. Goal & Instructions',
    `- Draft a firm, polite follow-up message to ${item.merchantName} support requesting an immediate refund status update (return has been pending for ${daysWaiting} days since ${openedDate}).`,
    '- Reference the order number, RMA number, and carrier tracking below, and ask for either refund confirmation with transaction reference or escalation.',
    '- Also summarize the next step if the merchant does not respond within 48 hours (credit card dispute / chargeback preparation).',
    '',
    '## 2. Return & Refund Details',
    `- **Item**: ${item.name}`,
    `- **Merchant**: ${item.merchantName}`,
    `- **Order Number**: ${item.orderNumber ?? 'Not recorded'}`,
    `- **Purchase Date**: ${item.purchaseDate}`,
    `- **Return Opened Date**: ${openedDate} (${daysWaiting} days waiting)`,
    `- **Expected Refund**: ${expected}`,
    `- **RMA #**: ${item.activeClaim?.rmaNumber ?? 'Not recorded'}`,
    `- **Carrier Tracking**: ${item.activeClaim?.carrierTracking ?? 'Not recorded'}`,
  ];

  if (item.activeClaim?.notes) {
    lines.push(`- **Return Notes**: ${item.activeClaim.notes}`);
  }
  if (paymentCard) {
    lines.push(
      `- **Payment Card**: ${paymentCard.nickname} (${paymentCard.issuer} ${paymentCard.network}, ending in ${paymentCard.last4})`
    );
  }
  if (retailer?.returnPortalUrl) {
    lines.push(`- **Return Portal**: ${retailer.returnPortalUrl}`);
  }
  if (retailer?.supportPhone) {
    lines.push(`- **Support Phone**: ${retailer.supportPhone}`);
  }

  return lines.join('\n');
}

export function evaluateDueAlerts(input: EvaluateAlertsInput): DueAlert[] {
  const { items, cards, retailers, todayIso, sentDedupeKeys } = input;
  const cardMap = new Map(cards.map((c) => [c.id, c]));
  const retailerMap = new Map(retailers.map((r) => [r.id, r]));
  const due: DueAlert[] = [];

  for (const item of items) {
    const paymentCard = item.paymentCardId ? cardMap.get(item.paymentCardId) ?? null : null;
    const retailer = item.retailerPresetId ? retailerMap.get(item.retailerPresetId) ?? null : null;

    // 1. Refund Watchdog (10+ days in return_pending_refund)
    if (item.status === 'return_pending_refund') {
      const openedDate = item.activeClaim?.openedDate ?? item.updatedAt.slice(0, 10);
      const daysWaiting = diffDays(openedDate, todayIso);
      if (daysWaiting >= 10) {
        const triggerType: AlertTriggerType = 'refund_watchdog_10d';
        const dedupeKey = buildDedupeKey({
          triggerType,
          itemId: item.id,
          layerId: null,
          anchorDate: openedDate,
        });
        if (!sentDedupeKeys?.has(dedupeKey)) {
          due.push({
            item,
            layer: null,
            triggerType,
            dedupeKey,
            daysRemaining: null,
            daysWaiting,
            subject: `[Warranty Tracker] Refund Watchdog: ${item.name} (${daysWaiting}d pending)`,
            headline: `Refund for "${item.name}" (${item.merchantName}) has been pending for ${daysWaiting} days.`,
            claimPacketMarkdown: generateRefundWatchdogPacket({
              item,
              paymentCard,
              retailer,
              todayIso,
              openedDate,
              daysWaiting,
            }),
          });
        }
      }
    }

    // 2. Coverage Layer Deadlines
    for (const layer of item.coverageLayers) {
      if (!isLayerActionable(item, layer, todayIso)) continue;
      const daysRemaining = diffDays(todayIso, layer.endDate);

      let triggerType: AlertTriggerType | null = null;
      if (layer.kind === 'merchant_return') {
        if (daysRemaining === 7) triggerType = 'return_7d';
        else if (daysRemaining === 2) triggerType = 'return_2d';
        else if (daysRemaining === 0) triggerType = 'return_0d';
      } else {
        if (daysRemaining === 30) triggerType = 'warranty_30d';
        else if (daysRemaining === 7) triggerType = 'warranty_7d';
      }

      if (!triggerType) continue;

      const dedupeKey = buildDedupeKey({
        triggerType,
        itemId: item.id,
        layerId: layer.id,
        anchorDate: layer.endDate,
      });
      if (sentDedupeKeys?.has(dedupeKey)) continue;

      const layerLabel = COVERAGE_KIND_LABELS[layer.kind];
      const whenText =
        daysRemaining === 0
          ? 'expires TODAY'
          : `expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}`;

      due.push({
        item,
        layer,
        triggerType,
        dedupeKey,
        daysRemaining,
        daysWaiting: null,
        subject: `[Warranty Tracker] ${layerLabel} ${whenText}: ${item.name}`,
        headline: `${layerLabel} (${layer.providerName}) for "${item.name}" ${whenText} on ${layer.endDate}.`,
        claimPacketMarkdown: generateClaimPacket({
          item,
          layer,
          paymentCard,
          retailer,
          attachments: item.attachments,
          todayIso,
        }),
      });
    }
  }

  return due;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface RenderedAlertEmail {
  subject: string;
  text: string;
  html: string;
}

export function renderAlertEmail(alert: DueAlert, appBaseUrl?: string): RenderedAlertEmail {
  const base = appBaseUrl ? appBaseUrl.replace(/\/+$/, '') : '';
  const openUrl = base ? `${base}/?item=${encodeURIComponent(alert.item.id)}` : null;
  const keepUrl =
    base && alert.layer?.kind === 'merchant_return'
      ? `${base}/?item=${encodeURIComponent(alert.item.id)}&action=dismiss_return`
      : null;
  const snoozeUrl =
    base && alert.layer
      ? `${base}/?item=${encodeURIComponent(alert.item.id)}&action=snooze_layer&layer=${encodeURIComponent(alert.layer.id)}`
      : null;

  const textLines: string[] = [alert.headline, ''];
  if (openUrl) {
    textLines.push('Quick Actions:');
    textLines.push(`- Open Item: ${openUrl}`);
    if (keepUrl) textLines.push(`- Keep It (Dismiss Return): ${keepUrl}`);
    if (snoozeUrl) textLines.push(`- Snooze 7 Days: ${snoozeUrl}`);
    textLines.push('');
  }
  textLines.push('--- READY-TO-PASTE LLM CLAIM PACKET ---');
  textLines.push('');
  textLines.push(alert.claimPacketMarkdown);

  const actionLinksHtml: string[] = [];
  if (openUrl) {
    actionLinksHtml.push(
      `<a href="${escapeHtml(openUrl)}" style="display:inline-block;padding:8px 14px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;margin-right:8px;">Open Item</a>`
    );
  }
  if (keepUrl) {
    actionLinksHtml.push(
      `<a href="${escapeHtml(keepUrl)}" style="display:inline-block;padding:8px 14px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;margin-right:8px;">Keep It (Dismiss Return)</a>`
    );
  }
  if (snoozeUrl) {
    actionLinksHtml.push(
      `<a href="${escapeHtml(snoozeUrl)}" style="display:inline-block;padding:8px 14px;background:#475569;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Snooze 7 Days</a>`
    );
  }

  const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;line-height:1.5;max-width:720px;margin:0 auto;padding:16px;">
  <h2 style="margin:0 0 8px 0;">Warranty Tracker Alert</h2>
  <p style="margin:0 0 16px 0;font-size:15px;">${escapeHtml(alert.headline)}</p>
  ${
    actionLinksHtml.length > 0
      ? `<p style="margin:0 0 20px 0;">${actionLinksHtml.join('')}</p>`
      : ''
  }
  <h3 style="margin:0 0 8px 0;font-size:14px;text-transform:uppercase;letter-spacing:0.04em;color:#475569;">Ready-to-Paste LLM Claim Packet</h3>
  <pre style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:14px;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.45;">${escapeHtml(alert.claimPacketMarkdown)}</pre>
</body>
</html>`;

  return {
    subject: alert.subject,
    text: textLines.join('\n'),
    html,
  };
}
