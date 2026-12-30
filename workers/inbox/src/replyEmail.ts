import { computeCoverageLayers } from '../../../shared/coverageEngine';
import type { ExtractedPurchase, PaymentCard, RetailerPreset } from '../../../shared/schemas';

export interface InboxItemCoverageSummary {
  name: string;
  brand?: string;
  unitPriceUsd?: number;
  quantity?: number;
  returnEndDate?: string;
  returnProvider?: string;
  warrantyEndDate?: string;
  warrantyProvider?: string;
}

export interface RenderedInboxReplyEmail {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(amount: number, currency = 'USD'): string {
  return currency === 'USD' ? `$${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`;
}

function buildInboxDashboardUrl(appBaseUrl?: string): string | null {
  const trimmed = appBaseUrl?.trim();
  if (!trimmed) return null;
  return `${trimmed.replace(/\/+$/, '')}/#inbox`;
}

export function summarizeExtractedCoverage(params: {
  extracted: ExtractedPurchase;
  retailer?: RetailerPreset | null;
  paymentCard?: PaymentCard | null;
}): InboxItemCoverageSummary[] {
  const { extracted, retailer, paymentCard } = params;
  const anchorDate = extracted.purchaseDate ?? extracted.deliveryDate;
  const merchantName = extracted.merchantName || 'Merchant';

  return extracted.lineItems.map((line) => {
    let returnEndDate: string | undefined;
    let returnProvider: string | undefined;
    let warrantyEndDate: string | undefined;
    let warrantyProvider: string | undefined;

    if (anchorDate) {
      const layers = computeCoverageLayers({
        purchaseDate: anchorDate,
        deliveryDate: extracted.deliveryDate,
        merchantName,
        brand: line.brand,
        retailer,
        paymentCard,
        manufacturerWarranty: { enabled: true, durationMonths: 12 },
      });

      const returnLayer = layers.find((layer) => layer.kind === 'merchant_return');
      if (returnLayer) {
        returnEndDate = returnLayer.endDate;
        returnProvider = returnLayer.providerName;
      }

      const warrantyLayers = layers.filter(
        (layer) =>
          layer.kind === 'manufacturer_warranty' ||
          layer.kind === 'third_party_warranty' ||
          layer.kind === 'card_extended_warranty'
      );
      if (warrantyLayers.length > 0) {
        const latest = warrantyLayers.reduce((best, curr) =>
          curr.endDate > best.endDate ? curr : best
        );
        warrantyEndDate = latest.endDate;
        warrantyProvider = latest.providerName;
      }
    }

    return {
      name: line.name,
      brand: line.brand,
      unitPriceUsd: line.unitPriceUsd,
      quantity: line.quantity,
      returnEndDate,
      returnProvider,
      warrantyEndDate,
      warrantyProvider,
    };
  });
}

export function renderInboxSuccessReplyEmail(params: {
  draftId: string;
  originalSubject: string;
  extracted: ExtractedPurchase;
  itemSummaries: InboxItemCoverageSummary[];
  attachmentCount: number;
  appBaseUrl?: string;
}): RenderedInboxReplyEmail {
  const { draftId, originalSubject, extracted, itemSummaries, attachmentCount, appBaseUrl } = params;
  const dashboardUrl = buildInboxDashboardUrl(appBaseUrl);
  const currency = extracted.currency || 'USD';

  const firstItem = itemSummaries[0]?.name ?? originalSubject;
  const extraCount = itemSummaries.length - 1;
  const subjectItemLabel =
    extraCount > 0 ? `${firstItem} (+${extraCount} more)` : firstItem;
  const subject = `[Warranty Tracker] Captured: ${subjectItemLabel}`.slice(0, 180);

  const textLines: string[] = [
    'Warranty Tracker captured your forwarded receipt and queued it in Inbox for 1-click review.',
    '',
    'Captured Items:',
  ];

  for (const item of itemSummaries) {
    const parts: string[] = [item.name];
    if (item.brand) parts.push(`(${item.brand})`);
    if (item.quantity && item.quantity > 1) parts.push(`x${item.quantity}`);
    if (item.unitPriceUsd !== undefined) {
      parts.push(`- ${formatMoney(item.unitPriceUsd, currency)}`);
    }
    textLines.push(`- ${parts.join(' ')}`);
    if (item.warrantyEndDate) {
      const label = item.warrantyProvider ? ` (${item.warrantyProvider}, estimate)` : ' (estimate)';
      textLines.push(`  Warranty / Coverage End: ${item.warrantyEndDate}${label}`);
    }
    if (item.returnEndDate) {
      const label = item.returnProvider ? ` (${item.returnProvider})` : '';
      textLines.push(`  Return Window End: ${item.returnEndDate}${label}`);
    }
  }

  const detailLines: string[] = [];
  if (extracted.merchantName) detailLines.push(`- Merchant: ${extracted.merchantName}`);
  if (extracted.orderNumber) detailLines.push(`- Order #: ${extracted.orderNumber}`);
  if (extracted.purchaseDate) detailLines.push(`- Purchase Date: ${extracted.purchaseDate}`);
  if (extracted.deliveryDate) detailLines.push(`- Delivery Date: ${extracted.deliveryDate}`);
  if (extracted.totalUsd !== undefined) {
    detailLines.push(`- Total: ${formatMoney(extracted.totalUsd, currency)}`);
  }
  if (attachmentCount > 0) {
    detailLines.push(`- Saved Attachments: ${attachmentCount}`);
  }

  if (detailLines.length > 0) {
    textLines.push('', 'Order Details:', ...detailLines);
  }

  textLines.push('');
  if (dashboardUrl) {
    textLines.push(`Review & Approve in Inbox: ${dashboardUrl}`);
  } else {
    textLines.push('Open your Warranty Tracker Inbox to review and approve this capture.');
  }
  textLines.push('', `Original Subject: ${originalSubject}`, `Draft ID: ${draftId}`);

  const itemsHtml = itemSummaries
    .map((item) => {
      const meta: string[] = [];
      if (item.brand) meta.push(escapeHtml(item.brand));
      if (item.quantity && item.quantity > 1) meta.push(`Qty ${item.quantity}`);
      if (item.unitPriceUsd !== undefined) {
        meta.push(escapeHtml(formatMoney(item.unitPriceUsd, currency)));
      }
      const coverageRows: string[] = [];
      if (item.warrantyEndDate) {
        const providerNote = item.warrantyProvider
          ? ` (${escapeHtml(item.warrantyProvider)}, estimate)`
          : ' (estimate)';
        coverageRows.push(
          `<div style="font-size:13px;color:#334155;margin-top:2px;">Warranty / Coverage End: <strong>${escapeHtml(item.warrantyEndDate)}</strong>${providerNote}</div>`
        );
      }
      if (item.returnEndDate) {
        const providerNote = item.returnProvider ? ` (${escapeHtml(item.returnProvider)})` : '';
        coverageRows.push(
          `<div style="font-size:13px;color:#334155;margin-top:2px;">Return Window End: <strong>${escapeHtml(item.returnEndDate)}</strong>${providerNote}</div>`
        );
      }
      return `<li style="margin:0 0 10px 0;">
        <strong>${escapeHtml(item.name)}</strong>${meta.length > 0 ? ` <span style="color:#475569;">(${meta.join(' · ')})</span>` : ''}
        ${coverageRows.join('')}
      </li>`;
    })
    .join('');

  const detailHtmlItems: string[] = [];
  if (extracted.merchantName) {
    detailHtmlItems.push(`<li><strong>Merchant:</strong> ${escapeHtml(extracted.merchantName)}</li>`);
  }
  if (extracted.orderNumber) {
    detailHtmlItems.push(`<li><strong>Order #:</strong> ${escapeHtml(extracted.orderNumber)}</li>`);
  }
  if (extracted.purchaseDate) {
    detailHtmlItems.push(
      `<li><strong>Purchase Date:</strong> ${escapeHtml(extracted.purchaseDate)}</li>`
    );
  }
  if (extracted.deliveryDate) {
    detailHtmlItems.push(
      `<li><strong>Delivery Date:</strong> ${escapeHtml(extracted.deliveryDate)}</li>`
    );
  }
  if (extracted.totalUsd !== undefined) {
    detailHtmlItems.push(
      `<li><strong>Total:</strong> ${escapeHtml(formatMoney(extracted.totalUsd, currency))}</li>`
    );
  }
  if (attachmentCount > 0) {
    detailHtmlItems.push(`<li><strong>Saved Attachments:</strong> ${attachmentCount}</li>`);
  }

  const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;line-height:1.5;max-width:680px;margin:0 auto;padding:16px;">
  <h2 style="margin:0 0 8px 0;">Receipt Captured — Ready for Review</h2>
  <p style="margin:0 0 16px 0;font-size:15px;">Warranty Tracker captured your forwarded receipt and queued it in Inbox for 1-click approval.</p>
  <h3 style="margin:0 0 8px 0;font-size:14px;text-transform:uppercase;letter-spacing:0.04em;color:#475569;">Captured Items</h3>
  <ul style="margin:0 0 16px 0;padding-left:20px;">${itemsHtml}</ul>
  ${
    detailHtmlItems.length > 0
      ? `<h3 style="margin:0 0 8px 0;font-size:14px;text-transform:uppercase;letter-spacing:0.04em;color:#475569;">Order Details</h3>
  <ul style="margin:0 0 16px 0;padding-left:20px;">${detailHtmlItems.join('')}</ul>`
      : ''
  }
  ${
    dashboardUrl
      ? `<p style="margin:0 0 20px 0;"><a href="${escapeHtml(dashboardUrl)}" style="display:inline-block;padding:9px 16px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Review in Inbox</a></p>`
      : `<p style="margin:0 0 16px 0;color:#475569;">Open your Warranty Tracker Inbox to review and approve this capture.</p>`
  }
  <p style="margin:0;font-size:12px;color:#64748b;">Original Subject: ${escapeHtml(originalSubject)} · Draft ID: ${escapeHtml(draftId)}</p>
</body>
</html>`;

  return {
    subject,
    text: textLines.join('\n'),
    html,
  };
}

export function renderInboxFailureReplyEmail(params: {
  draftId: string;
  originalSubject: string;
  reason: string;
  attachmentCount: number;
  appBaseUrl?: string;
}): RenderedInboxReplyEmail {
  const { draftId, originalSubject, reason, attachmentCount, appBaseUrl } = params;
  const dashboardUrl = buildInboxDashboardUrl(appBaseUrl);
  const subject = `[Warranty Tracker] Needs Review: ${originalSubject}`.slice(0, 180);

  const textLines: string[] = [
    'Warranty Tracker saved your forwarded email, but automatic extraction failed — this capture needs review.',
    '',
    `Reason: ${reason}`,
    `Original Subject: ${originalSubject}`,
  ];
  if (attachmentCount > 0) {
    textLines.push(`Saved Attachments: ${attachmentCount}`);
  }
  textLines.push('');
  if (dashboardUrl) {
    textLines.push(`Open Inbox to Review: ${dashboardUrl}`);
  } else {
    textLines.push('Open your Warranty Tracker Inbox to review and enter this capture manually.');
  }
  textLines.push('', `Draft ID: ${draftId}`);

  const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;line-height:1.5;max-width:680px;margin:0 auto;padding:16px;">
  <h2 style="margin:0 0 8px 0;color:#b45309;">Capture Needs Review</h2>
  <p style="margin:0 0 14px 0;font-size:15px;">Warranty Tracker saved your forwarded email, but automatic extraction did not complete — this capture needs manual review.</p>
  <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:12px 14px;margin:0 0 16px 0;font-size:14px;">
    <strong>Reason:</strong> ${escapeHtml(reason)}
  </div>
  <ul style="margin:0 0 16px 0;padding-left:20px;">
    <li><strong>Original Subject:</strong> ${escapeHtml(originalSubject)}</li>
    ${attachmentCount > 0 ? `<li><strong>Saved Attachments:</strong> ${attachmentCount}</li>` : ''}
  </ul>
  ${
    dashboardUrl
      ? `<p style="margin:0 0 20px 0;"><a href="${escapeHtml(dashboardUrl)}" style="display:inline-block;padding:9px 16px;background:#b45309;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Open Inbox to Review</a></p>`
      : `<p style="margin:0 0 16px 0;color:#475569;">Open your Warranty Tracker Inbox to review and enter this capture manually.</p>`
  }
  <p style="margin:0;font-size:12px;color:#64748b;">Draft ID: ${escapeHtml(draftId)}</p>
</body>
</html>`;

  return {
    subject,
    text: textLines.join('\n'),
    html,
  };
}
