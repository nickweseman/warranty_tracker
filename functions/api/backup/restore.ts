import type { PagesFunction } from '@cloudflare/workers-types';
import { strFromU8, unzipSync } from 'fflate';
import { backupPayloadSchema } from '../../../shared/schemas';
import type { Env } from '../../_lib/env';
import { errorJson, json } from '../../_lib/http';

const MAX_BACKUP_BYTES = 50 * 1024 * 1024; // 50 MB

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const contentType = request.headers.get('content-type') ?? '';
    let rawJsonText = '';
    let extractedFiles: Record<string, Uint8Array> = {};
    let mode: 'merge' | 'replace' = 'merge';

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const modeVal = form.get('mode');
      if (modeVal === 'replace' || modeVal === 'merge') {
        mode = modeVal;
      }

      const rawFile = form.get('file');
      if (!rawFile || typeof rawFile === 'string') {
        return errorJson('Backup file (.zip or .json) is required', 400);
      }
      const file = rawFile as unknown as {
        name?: string;
        type?: string;
        size: number;
        arrayBuffer(): Promise<ArrayBuffer>;
      };
      if (file.size > MAX_BACKUP_BYTES) {
        return errorJson('Backup file exceeds 50 MB limit', 413);
      }

      const bytes = new Uint8Array(await file.arrayBuffer());
      const lowerName = (file.name ?? '').toLowerCase();
      if (lowerName.endsWith('.json') || file.type === 'application/json') {
        rawJsonText = strFromU8(bytes);
      } else {
        try {
          extractedFiles = unzipSync(bytes);
        } catch {
          return errorJson('Invalid .zip backup archive', 400);
        }
        const jsonEntry = extractedFiles['backup.json'];
        if (!jsonEntry) {
          return errorJson('Backup archive is missing backup.json', 400);
        }
        rawJsonText = strFromU8(jsonEntry);
      }
    } else if (contentType.includes('application/json')) {
      const url = new URL(request.url);
      if (url.searchParams.get('mode') === 'replace') mode = 'replace';
      rawJsonText = await request.text();
    } else {
      return errorJson('Expected multipart/form-data (.zip/.json) or application/json', 400);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJsonText);
    } catch {
      return errorJson('backup.json is not valid JSON', 400);
    }

    const validated = backupPayloadSchema.safeParse(parsedJson);
    if (!validated.success) {
      return errorJson('Invalid backup payload', 400, validated.error.flatten());
    }

    const data = validated.data;

    if (mode === 'replace') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM alert_log'),
        env.DB.prepare('DELETE FROM attachments'),
        env.DB.prepare('DELETE FROM coverage_layers'),
        env.DB.prepare('DELETE FROM items'),
        env.DB.prepare('DELETE FROM payment_cards'),
        env.DB.prepare('DELETE FROM retailer_presets'),
        env.DB.prepare('DELETE FROM plan_templates'),
      ]);
    }

    for (const card of data.paymentCards) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO payment_cards (
          id, nickname, issuer, network, last4,
          extended_warranty_json, return_protection_json, purchase_protection_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          card.id,
          card.nickname,
          card.issuer,
          card.network,
          card.last4,
          JSON.stringify(card.extendedWarranty),
          JSON.stringify(card.returnProtection),
          JSON.stringify(card.purchaseProtection),
          card.createdAt,
          card.updatedAt
        )
        .run();
    }

    for (const retailer of data.retailerPresets) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO retailer_presets (
          id, name, default_return_days, return_anchor, free_return,
          restocking_fee_note, return_portal_url, support_phone, holiday_window_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          retailer.id,
          retailer.name,
          retailer.defaultReturnDays,
          retailer.returnAnchor,
          retailer.freeReturn ? 1 : 0,
          retailer.restockingFeeNote ?? null,
          retailer.returnPortalUrl ?? null,
          retailer.supportPhone ?? null,
          retailer.holidayWindow ? JSON.stringify(retailer.holidayWindow) : null,
          retailer.createdAt,
          retailer.updatedAt
        )
        .run();
    }

    for (const plan of data.planTemplates) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO plan_templates (
          id, provider, default_duration_months, stack_mode, default_deductible_usd,
          claim_portal_url, support_phone, required_docs_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          plan.id,
          plan.provider,
          plan.defaultDurationMonths,
          plan.stackMode,
          plan.defaultDeductibleUsd,
          plan.claimPortalUrl ?? null,
          plan.supportPhone ?? null,
          JSON.stringify(plan.requiredDocs),
          plan.createdAt,
          plan.updatedAt
        )
        .run();
    }

    for (const item of data.items) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO items (
          id, name, brand, model, serial_number, category, notes, channel,
          merchant_name, retailer_preset_id, order_number, purchase_date, delivery_date,
          subtotal_usd, tax_usd, total_usd, currency, payment_card_id, order_url,
          status, refund_expected_usd, refund_confirmed_date, active_claim_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          item.id,
          item.name,
          item.brand ?? null,
          item.model ?? null,
          item.serialNumber ?? null,
          item.category ?? null,
          item.notes ?? null,
          item.channel,
          item.merchantName,
          item.retailerPresetId ?? null,
          item.orderNumber ?? null,
          item.purchaseDate,
          item.deliveryDate ?? null,
          item.subtotalUsd ?? null,
          item.taxUsd ?? null,
          item.totalUsd ?? null,
          item.currency,
          item.paymentCardId ?? null,
          item.orderUrl ?? null,
          item.status,
          item.refundExpectedUsd ?? null,
          item.refundConfirmedDate ?? null,
          item.activeClaim ? JSON.stringify(item.activeClaim) : null,
          item.createdAt,
          item.updatedAt
        )
        .run();
    }

    for (const layer of data.coverageLayers) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO coverage_layers (
          id, item_id, kind, provider_name, policy_number, start_date, end_date,
          free_return, deductible_usd, coverage_cap_usd, portal_url, phone,
          terms_summary, required_docs_json, alerts_muted, snoozed_until,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          layer.id,
          layer.itemId,
          layer.kind,
          layer.providerName,
          layer.policyNumber ?? null,
          layer.startDate,
          layer.endDate,
          layer.freeReturn === undefined ? null : layer.freeReturn ? 1 : 0,
          layer.deductibleUsd ?? null,
          layer.coverageCapUsd ?? null,
          layer.portalUrl ?? null,
          layer.phone ?? null,
          layer.termsSummary ?? null,
          JSON.stringify(layer.requiredDocs),
          layer.alertsMuted ? 1 : 0,
          layer.snoozedUntil ?? null,
          layer.createdAt,
          layer.updatedAt
        )
        .run();
    }

    let r2FilesRestored = 0;
    for (const att of data.attachments) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO attachments (
          id, item_id, kind, filename, mime_type, size_bytes, r2_key, uploaded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          att.id,
          att.itemId,
          att.kind,
          att.filename,
          att.mimeType,
          att.sizeBytes,
          att.r2Key,
          att.uploadedAt
        )
        .run();

      const fileBytes = extractedFiles[`files/${att.r2Key}`];
      if (fileBytes && env.VAULT) {
        await env.VAULT.put(att.r2Key, fileBytes, {
          httpMetadata: { contentType: att.mimeType },
        });
        r2FilesRestored += 1;
      }
    }

    for (const entry of data.alertLog) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO alert_log (
          id, item_id, layer_id, trigger_type, channel, sent_at, dedupe_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          entry.id,
          entry.itemId,
          entry.layerId ?? null,
          entry.triggerType,
          entry.channel,
          entry.sentAt,
          entry.dedupeKey
        )
        .run();
    }

    return json({
      restored: true,
      mode,
      counts: {
        paymentCards: data.paymentCards.length,
        retailerPresets: data.retailerPresets.length,
        planTemplates: data.planTemplates.length,
        items: data.items.length,
        coverageLayers: data.coverageLayers.length,
        attachments: data.attachments.length,
        alertLog: data.alertLog.length,
        r2FilesRestored,
      },
    });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to restore backup', 500);
  }
};
