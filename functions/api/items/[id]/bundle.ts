import type { PagesFunction } from '@cloudflare/workers-types';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { generateClaimPacket } from '../../../../shared/claimPacket';
import { getTodayChicagoIso } from '../../../../shared/coverageEngine';
import {
  mapAttachmentRow,
  mapCoverageLayerRow,
  mapItemRow,
  mapPaymentCardRow,
  mapRetailerPresetRow,
  type AttachmentRow,
  type CoverageLayerRow,
  type ItemRow,
  type PaymentCardRow,
  type RetailerPresetRow,
} from '../../../_lib/dbMappers';
import type { Env } from '../../../_lib/env';
import { errorJson } from '../../../_lib/http';

function slugify(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'item';
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env, params }) => {
  const itemId = String(params.id ?? '');
  const url = new URL(request.url);
  const requestedLayerId = url.searchParams.get('layerId');

  try {
    const itemRow = await env.DB.prepare('SELECT * FROM items WHERE id = ?')
      .bind(itemId)
      .first<ItemRow>();
    if (!itemRow) return errorJson('Item not found', 404);

    const item = mapItemRow(itemRow);

    const [layersRes, attachmentsRes, cardRow, retailerRow] = await Promise.all([
      env.DB.prepare(
        'SELECT * FROM coverage_layers WHERE item_id = ? ORDER BY start_date ASC, end_date ASC'
      )
        .bind(itemId)
        .all<CoverageLayerRow>(),
      env.DB.prepare('SELECT * FROM attachments WHERE item_id = ? ORDER BY uploaded_at DESC')
        .bind(itemId)
        .all<AttachmentRow>(),
      item.paymentCardId
        ? env.DB.prepare('SELECT * FROM payment_cards WHERE id = ?')
            .bind(item.paymentCardId)
            .first<PaymentCardRow>()
        : Promise.resolve(null),
      item.retailerPresetId
        ? env.DB.prepare('SELECT * FROM retailer_presets WHERE id = ?')
            .bind(item.retailerPresetId)
            .first<RetailerPresetRow>()
        : Promise.resolve(null),
    ]);

    const layers = (layersRes.results ?? []).map(mapCoverageLayerRow);
    const attachments = (attachmentsRes.results ?? []).map(mapAttachmentRow);

    const layer = requestedLayerId
      ? layers.find((l) => l.id === requestedLayerId)
      : layers[0];

    if (!layer) {
      return errorJson(
        requestedLayerId
          ? 'Requested coverage layer not found on this item'
          : 'Item has no coverage layers to bundle',
        404
      );
    }

    const todayIso = getTodayChicagoIso();
    const packetMarkdown = generateClaimPacket({
      item,
      layer,
      paymentCard: cardRow ? mapPaymentCardRow(cardRow) : null,
      retailer: retailerRow ? mapRetailerPresetRow(retailerRow) : null,
      attachments,
      todayIso,
    });

    const files: Zippable = {
      'claim-packet.md': [strToU8(packetMarkdown), { level: 6 }],
    };

    const usedNames = new Set<string>();
    if (env.VAULT && attachments.length > 0) {
      for (const att of attachments) {
        const obj = await env.VAULT.get(att.r2Key);
        if (!obj) continue;
        const rawBytes = new Uint8Array(await obj.arrayBuffer());
        let entryName = `attachments/${att.kind}-${att.filename}`;
        let counter = 2;
        while (usedNames.has(entryName)) {
          entryName = `attachments/${att.kind}-${counter}-${att.filename}`;
          counter += 1;
        }
        usedNames.add(entryName);
        // Store level 0 for already-compressed images/PDFs to keep Worker CPU usage minimal.
        files[entryName] = [rawBytes, { level: 0 }];
      }
    }

    const zipped = zipSync(files);
    const filename = `claim-bundle-${slugify(item.name)}-${slugify(layer.kind)}.zip`;

    return new Response(zipped as unknown as BodyInit, {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${filename}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to build claim bundle', 500);
  }
};
