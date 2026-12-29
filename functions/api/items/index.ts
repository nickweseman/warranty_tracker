import type { PagesFunction } from '@cloudflare/workers-types';
import { itemInputSchema, type ItemWithDetails } from '../../../shared/schemas';
import {
  mapAttachmentRow,
  mapCoverageLayerRow,
  mapItemRow,
  type AttachmentRow,
  type CoverageLayerRow,
  type ItemRow,
} from '../../_lib/dbMappers';
import type { Env } from '../../_lib/env';
import { errorJson, json, newId, nowIso, parseBody } from '../../_lib/http';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const [itemsRes, layersRes, attachmentsRes] = await Promise.all([
      env.DB.prepare('SELECT * FROM items ORDER BY purchase_date DESC, created_at DESC').all<ItemRow>(),
      env.DB.prepare('SELECT * FROM coverage_layers ORDER BY start_date ASC, end_date ASC').all<CoverageLayerRow>(),
      env.DB.prepare('SELECT * FROM attachments ORDER BY uploaded_at DESC').all<AttachmentRow>(),
    ]);

    const layersByItem = new Map<string, ReturnType<typeof mapCoverageLayerRow>[]>();
    for (const row of layersRes.results ?? []) {
      const mapped = mapCoverageLayerRow(row);
      const list = layersByItem.get(mapped.itemId) ?? [];
      list.push(mapped);
      layersByItem.set(mapped.itemId, list);
    }

    const attachmentsByItem = new Map<string, ReturnType<typeof mapAttachmentRow>[]>();
    for (const row of attachmentsRes.results ?? []) {
      const mapped = mapAttachmentRow(row);
      const list = attachmentsByItem.get(mapped.itemId) ?? [];
      list.push(mapped);
      attachmentsByItem.set(mapped.itemId, list);
    }

    const items: ItemWithDetails[] = (itemsRes.results ?? []).map((row) => {
      const item = mapItemRow(row);
      return {
        ...item,
        coverageLayers: layersByItem.get(item.id) ?? [],
        attachments: attachmentsByItem.get(item.id) ?? [],
      };
    });

    return json({ items });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to list items', 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const parsed = await parseBody(request, itemInputSchema);
  if (!parsed.ok) return parsed.response;

  const data = parsed.data;
  const itemId = newId();
  const now = nowIso();

  try {
    await env.DB.prepare(
      `INSERT INTO items (
        id, name, brand, model, serial_number, category, notes,
        channel, merchant_name, retailer_preset_id, order_number,
        purchase_date, delivery_date, subtotal_usd, tax_usd, total_usd,
        currency, payment_card_id, order_url, status,
        refund_expected_usd, refund_confirmed_date, active_claim_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        itemId,
        data.name,
        data.brand ?? null,
        data.model ?? null,
        data.serialNumber ?? null,
        data.category ?? null,
        data.notes ?? null,
        data.channel,
        data.merchantName,
        data.retailerPresetId ?? null,
        data.orderNumber ?? null,
        data.purchaseDate,
        data.deliveryDate ?? null,
        data.subtotalUsd ?? null,
        data.taxUsd ?? null,
        data.totalUsd ?? null,
        data.currency,
        data.paymentCardId ?? null,
        data.orderUrl ?? null,
        data.status,
        data.refundExpectedUsd ?? null,
        data.refundConfirmedDate ?? null,
        data.activeClaim ? JSON.stringify(data.activeClaim) : null,
        now,
        now
      )
      .run();

    for (const layer of data.coverageLayers ?? []) {
      const layerId = layer.id ?? newId();
      await env.DB.prepare(
        `INSERT INTO coverage_layers (
          id, item_id, kind, provider_name, policy_number,
          start_date, end_date, free_return, deductible_usd, coverage_cap_usd,
          portal_url, phone, terms_summary, required_docs_json,
          alerts_muted, snoozed_until, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          layerId,
          itemId,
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
          now,
          now
        )
        .run();
    }

    const [itemRow, layersRes] = await Promise.all([
      env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first<ItemRow>(),
      env.DB.prepare(
        'SELECT * FROM coverage_layers WHERE item_id = ? ORDER BY start_date ASC, end_date ASC'
      )
        .bind(itemId)
        .all<CoverageLayerRow>(),
    ]);

    if (!itemRow) {
      return errorJson('Failed to retrieve created item', 500);
    }

    const item: ItemWithDetails = {
      ...mapItemRow(itemRow),
      coverageLayers: (layersRes.results ?? []).map(mapCoverageLayerRow),
      attachments: [],
    };

    return json({ item }, 201);
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to create item', 500);
  }
};
