import type { PagesFunction } from '@cloudflare/workers-types';
import { inboxApproveSchema, type ItemWithDetails } from '../../../../shared/schemas';
import {
  mapAttachmentRow,
  mapCoverageLayerRow,
  mapInboxDraftRow,
  mapItemRow,
  type AttachmentRow,
  type CoverageLayerRow,
  type InboxDraftRow,
  type ItemRow,
} from '../../../_lib/dbMappers';
import type { Env } from '../../../_lib/env';
import { errorJson, json, newId, nowIso, parseBody } from '../../../_lib/http';

export const onRequestPost: PagesFunction<Env> = async ({ request, env, params }) => {
  const id = String(params.id ?? '');
  const parsed = await parseBody(request, inboxApproveSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const row = await env.DB.prepare('SELECT * FROM inbox_drafts WHERE id = ?')
      .bind(id)
      .first<InboxDraftRow>();
    if (!row) return errorJson('Inbox draft not found', 404);
    const draft = mapInboxDraftRow(row);

    const now = nowIso();
    const createdItems: ItemWithDetails[] = [];
    const createdIds: string[] = [];

    // Pre-read inbox attachment bytes from R2 if requested
    const attachmentBuffers: Array<{
      filename: string;
      mimeType: string;
      kind: string;
      bytes: ArrayBuffer;
    }> = [];

    if (parsed.data.attachInboxFiles && draft.attachments.length > 0) {
      for (const att of draft.attachments) {
        const obj = await env.VAULT.get(att.r2Key);
        if (obj) {
          attachmentBuffers.push({
            filename: att.filename,
            mimeType: att.mimeType,
            kind: att.kind,
            bytes: await obj.arrayBuffer(),
          });
        }
      }
    }

    for (const data of parsed.data.items) {
      const itemId = newId();
      createdIds.push(itemId);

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
        await env.DB.prepare(
          `INSERT INTO coverage_layers (
            id, item_id, kind, provider_name, policy_number,
            start_date, end_date, free_return, deductible_usd, coverage_cap_usd,
            portal_url, phone, terms_summary, required_docs_json,
            alerts_muted, snoozed_until, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            layer.id ?? newId(),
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

      for (const buf of attachmentBuffers) {
        const attId = newId();
        const r2Key = `items/${itemId}/${attId}-${buf.filename}`;
        await env.VAULT.put(r2Key, buf.bytes, {
          httpMetadata: { contentType: buf.mimeType },
          customMetadata: { itemId, attachmentId: attId, kind: buf.kind },
        });
        await env.DB.prepare(
          `INSERT INTO attachments (
            id, item_id, kind, filename, mime_type, size_bytes, r2_key, uploaded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            attId,
            itemId,
            buf.kind,
            buf.filename,
            buf.mimeType,
            buf.bytes.byteLength,
            r2Key,
            now
          )
          .run();
      }

      const [itemRow, layersRes, attRes] = await Promise.all([
        env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first<ItemRow>(),
        env.DB.prepare(
          'SELECT * FROM coverage_layers WHERE item_id = ? ORDER BY start_date ASC, end_date ASC'
        )
          .bind(itemId)
          .all<CoverageLayerRow>(),
        env.DB.prepare('SELECT * FROM attachments WHERE item_id = ? ORDER BY uploaded_at DESC')
          .bind(itemId)
          .all<AttachmentRow>(),
      ]);

      if (itemRow) {
        createdItems.push({
          ...mapItemRow(itemRow),
          coverageLayers: (layersRes.results ?? []).map(mapCoverageLayerRow),
          attachments: (attRes.results ?? []).map(mapAttachmentRow),
        });
      }
    }

    await env.DB.prepare(
      "UPDATE inbox_drafts SET status = 'approved', created_item_ids_json = ?, updated_at = ? WHERE id = ?"
    )
      .bind(JSON.stringify(createdIds), now, id)
      .run();

    return json({ items: createdItems, draftId: id }, 201);
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to approve inbox draft', 500);
  }
};
