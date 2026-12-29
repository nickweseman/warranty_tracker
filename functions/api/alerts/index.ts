import type { PagesFunction } from '@cloudflare/workers-types';
import { evaluateDueAlerts } from '../../../shared/alertEngine';
import { getTodayChicagoIso } from '../../../shared/coverageEngine';
import type { ItemWithDetails } from '../../../shared/schemas';
import {
  mapAlertLogRow,
  mapAttachmentRow,
  mapCoverageLayerRow,
  mapItemRow,
  mapPaymentCardRow,
  mapRetailerPresetRow,
  type AlertLogRow,
  type AttachmentRow,
  type CoverageLayerRow,
  type ItemRow,
  type PaymentCardRow,
  type RetailerPresetRow,
} from '../../_lib/dbMappers';
import type { Env } from '../../_lib/env';
import { errorJson, json } from '../../_lib/http';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const [itemsRes, layersRes, attachmentsRes, cardsRes, retailersRes, logRes] = await Promise.all([
      env.DB.prepare('SELECT * FROM items').all<ItemRow>(),
      env.DB.prepare('SELECT * FROM coverage_layers ORDER BY start_date ASC, end_date ASC').all<CoverageLayerRow>(),
      env.DB.prepare('SELECT * FROM attachments ORDER BY uploaded_at DESC').all<AttachmentRow>(),
      env.DB.prepare('SELECT * FROM payment_cards').all<PaymentCardRow>(),
      env.DB.prepare('SELECT * FROM retailer_presets').all<RetailerPresetRow>(),
      env.DB.prepare('SELECT * FROM alert_log ORDER BY sent_at DESC LIMIT 100').all<AlertLogRow>(),
    ]);

    const itemNameById = new Map<string, string>();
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
      itemNameById.set(item.id, item.name);
      return {
        ...item,
        coverageLayers: layersByItem.get(item.id) ?? [],
        attachments: attachmentsByItem.get(item.id) ?? [],
      };
    });

    const cards = (cardsRes.results ?? []).map(mapPaymentCardRow);
    const retailers = (retailersRes.results ?? []).map(mapRetailerPresetRow);
    const recentLogs = (logRes.results ?? []).map(mapAlertLogRow);
    const sentDedupeKeys = new Set(recentLogs.map((l) => l.dedupeKey));

    const todayIso = getTodayChicagoIso();
    const dueAlerts = evaluateDueAlerts({
      items,
      cards,
      retailers,
      todayIso,
      sentDedupeKeys,
    });

    return json({
      todayIso,
      dueNow: dueAlerts.map((a) => ({
        itemId: a.item.id,
        itemName: a.item.name,
        layerId: a.layer?.id ?? null,
        triggerType: a.triggerType,
        dedupeKey: a.dedupeKey,
        subject: a.subject,
        headline: a.headline,
      })),
      recentLogs: recentLogs.map((entry) => ({
        ...entry,
        itemName: itemNameById.get(entry.itemId) ?? entry.itemId,
      })),
    });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to load alerts', 500);
  }
};
