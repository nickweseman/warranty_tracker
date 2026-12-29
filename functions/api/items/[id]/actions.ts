import type { PagesFunction } from '@cloudflare/workers-types';
import { itemActionSchema, type ItemWithDetails } from '../../../../shared/schemas';
import {
  mapAttachmentRow,
  mapCoverageLayerRow,
  mapItemRow,
  type AttachmentRow,
  type CoverageLayerRow,
  type ItemRow,
} from '../../../_lib/dbMappers';
import type { Env } from '../../../_lib/env';
import { errorJson, json, nowIso, parseBody } from '../../../_lib/http';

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

export const onRequestPost: PagesFunction<Env> = async ({ request, env, params }) => {
  const id = String(params.id ?? '');
  const parsed = await parseBody(request, itemActionSchema);
  if (!parsed.ok) return parsed.response;

  const payload = parsed.data;
  const now = nowIso();

  try {
    const existingRow = await env.DB.prepare('SELECT * FROM items WHERE id = ?')
      .bind(id)
      .first<ItemRow>();
    if (!existingRow) return errorJson('Item not found', 404);
    const existingItem = mapItemRow(existingRow);

    switch (payload.action) {
      case 'dismiss_return': {
        await env.DB.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?')
          .bind('return_dismissed', now, id)
          .run();
        break;
      }

      case 'restore_return': {
        await env.DB.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?')
          .bind('active', now, id)
          .run();
        break;
      }

      case 'snooze_layer': {
        const layerRow = await env.DB.prepare(
          'SELECT id FROM coverage_layers WHERE id = ? AND item_id = ?'
        )
          .bind(payload.layerId, id)
          .first<{ id: string }>();
        if (!layerRow) return errorJson('Coverage layer not found', 404);

        await env.DB.prepare(
          'UPDATE coverage_layers SET snoozed_until = ?, updated_at = ? WHERE id = ? AND item_id = ?'
        )
          .bind(payload.snoozedUntil, now, payload.layerId, id)
          .run();
        break;
      }

      case 'mute_layer': {
        const layerRow = await env.DB.prepare(
          'SELECT id FROM coverage_layers WHERE id = ? AND item_id = ?'
        )
          .bind(payload.layerId, id)
          .first<{ id: string }>();
        if (!layerRow) return errorJson('Coverage layer not found', 404);

        await env.DB.prepare(
          'UPDATE coverage_layers SET alerts_muted = ?, updated_at = ? WHERE id = ? AND item_id = ?'
        )
          .bind(payload.alertsMuted ? 1 : 0, now, payload.layerId, id)
          .run();
        break;
      }

      case 'start_return': {
        const activeClaim = {
          ...(existingItem.activeClaim ?? {}),
          rmaNumber: payload.rmaNumber ?? existingItem.activeClaim?.rmaNumber,
          carrierTracking: payload.carrierTracking ?? existingItem.activeClaim?.carrierTracking,
          openedDate: existingItem.activeClaim?.openedDate ?? now.slice(0, 10),
          notes: payload.notes ?? existingItem.activeClaim?.notes,
        };
        const expected = payload.refundExpectedUsd ?? existingItem.totalUsd ?? null;
        await env.DB.prepare(
          `UPDATE items
           SET status = ?, refund_expected_usd = ?, active_claim_json = ?, updated_at = ?
           WHERE id = ?`
        )
          .bind('return_pending_refund', expected, JSON.stringify(activeClaim), now, id)
          .run();
        break;
      }

      case 'confirm_refund': {
        await env.DB.prepare(
          `UPDATE items
           SET status = ?, refund_confirmed_date = ?, updated_at = ?
           WHERE id = ?`
        )
          .bind('returned', payload.refundConfirmedDate, now, id)
          .run();
        break;
      }

      case 'open_claim': {
        const activeClaim = {
          layerId: payload.layerId,
          claimNumber: payload.claimNumber,
          rmaNumber: payload.rmaNumber,
          carrierTracking: payload.carrierTracking,
          openedDate: payload.openedDate ?? now.slice(0, 10),
          notes: payload.notes,
        };
        await env.DB.prepare(
          `UPDATE items
           SET status = ?, active_claim_json = ?, updated_at = ?
           WHERE id = ?`
        )
          .bind('claim_open', JSON.stringify(activeClaim), now, id)
          .run();
        break;
      }

      case 'update_claim': {
        const activeClaim = {
          layerId: payload.layerId,
          claimNumber: payload.claimNumber,
          rmaNumber: payload.rmaNumber,
          carrierTracking: payload.carrierTracking,
          openedDate: payload.openedDate ?? existingItem.activeClaim?.openedDate ?? now.slice(0, 10),
          notes: payload.notes,
        };
        const expected =
          payload.refundExpectedUsd !== undefined
            ? payload.refundExpectedUsd
            : existingItem.refundExpectedUsd ?? null;
        await env.DB.prepare(
          `UPDATE items
           SET refund_expected_usd = ?, active_claim_json = ?, updated_at = ?
           WHERE id = ?`
        )
          .bind(expected, JSON.stringify(activeClaim), now, id)
          .run();
        break;
      }

      case 'set_status': {
        await env.DB.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?')
          .bind(payload.status, now, id)
          .run();
        break;
      }
    }

    const updated = await loadItemWithDetails(env, id);
    return json({ item: updated });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to perform item action', 500);
  }
};
