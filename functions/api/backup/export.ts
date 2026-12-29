import type { PagesFunction } from '@cloudflare/workers-types';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { getTodayChicagoIso } from '../../../shared/coverageEngine';
import type { BackupPayload } from '../../../shared/schemas';
import {
  mapAlertLogRow,
  mapAttachmentRow,
  mapCoverageLayerRow,
  mapItemRow,
  mapPaymentCardRow,
  mapPlanTemplateRow,
  mapRetailerPresetRow,
  type AlertLogRow,
  type AttachmentRow,
  type CoverageLayerRow,
  type ItemRow,
  type PaymentCardRow,
  type PlanTemplateRow,
  type RetailerPresetRow,
} from '../../_lib/dbMappers';
import type { Env } from '../../_lib/env';
import { errorJson, nowIso } from '../../_lib/http';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const [cardsRes, retailersRes, plansRes, itemsRes, layersRes, attachmentsRes, alertLogRes] =
      await Promise.all([
        env.DB.prepare('SELECT * FROM payment_cards ORDER BY nickname ASC').all<PaymentCardRow>(),
        env.DB.prepare('SELECT * FROM retailer_presets ORDER BY name ASC').all<RetailerPresetRow>(),
        env.DB.prepare('SELECT * FROM plan_templates ORDER BY provider ASC').all<PlanTemplateRow>(),
        env.DB.prepare('SELECT * FROM items ORDER BY created_at DESC').all<ItemRow>(),
        env.DB.prepare('SELECT * FROM coverage_layers ORDER BY start_date ASC').all<CoverageLayerRow>(),
        env.DB.prepare('SELECT * FROM attachments ORDER BY uploaded_at DESC').all<AttachmentRow>(),
        env.DB.prepare('SELECT * FROM alert_log ORDER BY sent_at DESC').all<AlertLogRow>(),
      ]);

    const attachments = (attachmentsRes.results ?? []).map(mapAttachmentRow);

    const payload: BackupPayload = {
      schemaVersion: 1,
      exportedAt: nowIso(),
      paymentCards: (cardsRes.results ?? []).map(mapPaymentCardRow),
      retailerPresets: (retailersRes.results ?? []).map(mapRetailerPresetRow),
      planTemplates: (plansRes.results ?? []).map(mapPlanTemplateRow),
      items: (itemsRes.results ?? []).map(mapItemRow),
      coverageLayers: (layersRes.results ?? []).map(mapCoverageLayerRow),
      attachments,
      alertLog: (alertLogRes.results ?? []).map(mapAlertLogRow),
    };

    const entries: Zippable = {
      'backup.json': strToU8(JSON.stringify(payload, null, 2)),
    };

    const missingKeys: string[] = [];
    if (env.VAULT) {
      for (const att of attachments) {
        const obj = await env.VAULT.get(att.r2Key);
        if (!obj) {
          missingKeys.push(att.r2Key);
          continue;
        }
        const bytes = new Uint8Array(await obj.arrayBuffer());
        entries[`files/${att.r2Key}`] = [bytes, { level: 0 }];
      }
    }

    if (missingKeys.length > 0) {
      entries['MISSING_R2_FILES.txt'] = strToU8(
        `The following R2 attachment objects were not found during export:\n${missingKeys.join('\n')}\n`
      );
    }

    const zipBytes = zipSync(entries);
    const today = getTodayChicagoIso();
    const filename = `warranty-tracker-backup-${today}.zip`;

    return new Response(zipBytes, {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${filename}"`,
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to export backup', 500);
  }
};
