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

async function loadItemWithDetails(env: Env, id: string): Promise<ItemWithDetails | null> {
  const row = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first<ItemRow>();
  if (!row) return null;

  const [layersRes, attachmentsRes] = await Promise.all([
    env.DB.prepare(
      'SELECT * FROM coverage_layers WHERE item_id = ? ORDER BY start_date ASC, end_date ASC'
    )
      .bind(id)
      .all<CoverageLayerRow>(),
    env.DB.prepare('SELECT * FROM attachments WHERE item_id = ? ORDER BY uploaded_at DESC')
      .bind(id)
      .all<AttachmentRow>(),
  ]);

  return {
    ...mapItemRow(row),
    coverageLayers: (layersRes.results ?? []).map(mapCoverageLayerRow),
    attachments: (attachmentsRes.results ?? []).map(mapAttachmentRow),
  };
}

export const onRequestGet: PagesFunction<Env> = async ({ env, params }) => {
  const id = String(params.id ?? '');
  try {
    const item = await loadItemWithDetails(env, id);
    if (!item) return errorJson('Item not found', 404);
    return json({ item });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to load item', 500);
  }
};

export const onRequestPut: PagesFunction<Env> = async ({ request, env, params }) => {
  const id = String(params.id ?? '');
  const parsed = await parseBody(request, itemInputSchema);
  if (!parsed.ok) return parsed.response;

  const data = parsed.data;
  const now = nowIso();

  try {
    const existing = await env.DB.prepare('SELECT id FROM items WHERE id = ?')
      .bind(id)
      .first<{ id: string }>();
    if (!existing) return errorJson('Item not found', 404);

    await env.DB.prepare(
      `UPDATE items SET
        name = ?, brand = ?, model = ?, serial_number = ?, category = ?, notes = ?,
        channel = ?, merchant_name = ?, retailer_preset_id = ?, order_number = ?,
        purchase_date = ?, delivery_date = ?, subtotal_usd = ?, tax_usd = ?, total_usd = ?,
        currency = ?, payment_card_id = ?, order_url = ?, status = ?,
        refund_expected_usd = ?, refund_confirmed_date = ?, active_claim_json = ?,
        updated_at = ?
      WHERE id = ?`
    )
      .bind(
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
        id
      )
      .run();

    await env.DB.prepare('DELETE FROM coverage_layers WHERE item_id = ?').bind(id).run();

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
          id,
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

    const updated = await loadItemWithDetails(env, id);
    return json({ item: updated });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to update item', 500);
  }
};

export const onRequestDelete: PagesFunction<Env> = async ({ env, params }) => {
  const id = String(params.id ?? '');
  try {
    const existing = await env.DB.prepare('SELECT id FROM items WHERE id = ?')
      .bind(id)
      .first<{ id: string }>();
    if (!existing) return errorJson('Item not found', 404);

    const attachmentsRes = await env.DB.prepare(
      'SELECT * FROM attachments WHERE item_id = ? ORDER BY uploaded_at DESC'
    )
      .bind(id)
      .all<AttachmentRow>();

    if (env.VAULT && typeof env.VAULT.delete === 'function') {
      for (const att of attachmentsRes.results ?? []) {
        await env.VAULT.delete(att.r2_key);
      }
    }

    await env.DB.prepare('DELETE FROM attachments WHERE item_id = ?').bind(id).run();
    await env.DB.prepare('DELETE FROM coverage_layers WHERE item_id = ?').bind(id).run();
    await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
    return json({ deleted: true, id });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to delete item', 500);
  }
};
