import { retailerPresetInputSchema } from '../../../shared/schemas';
import { mapRetailerPresetRow, type RetailerPresetRow } from '../../_lib/dbMappers';
import type { AppPagesFunction } from '../../_lib/env';
import { errorJson, json, newId, nowIso, parseBody } from '../../_lib/http';

export const onRequestGet: AppPagesFunction = async ({ env }) => {
  try {
    const { results } = await env.DB.prepare(
      'SELECT * FROM retailer_presets ORDER BY name COLLATE NOCASE ASC'
    ).all<RetailerPresetRow>();
    return json({ retailers: results.map(mapRetailerPresetRow) });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to load retailer presets', 500);
  }
};

export const onRequestPost: AppPagesFunction = async ({ request, env }) => {
  const parsed = await parseBody(request, retailerPresetInputSchema);
  if (!parsed.ok) return parsed.response;

  const id = newId();
  const now = nowIso();
  const d = parsed.data;

  try {
    await env.DB.prepare(
      `INSERT INTO retailer_presets (
        id, name, default_return_days, return_anchor, free_return,
        restocking_fee_note, return_portal_url, support_phone, holiday_window_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        d.name,
        d.defaultReturnDays,
        d.returnAnchor,
        d.freeReturn ? 1 : 0,
        d.restockingFeeNote ?? null,
        d.returnPortalUrl ?? null,
        d.supportPhone ?? null,
        d.holidayWindow ? JSON.stringify(d.holidayWindow) : null,
        now,
        now
      )
      .run();

    const row = await env.DB.prepare('SELECT * FROM retailer_presets WHERE id = ?')
      .bind(id)
      .first<RetailerPresetRow>();

    if (!row) return errorJson('Created retailer preset could not be loaded', 500);
    return json({ retailer: mapRetailerPresetRow(row) }, 201);
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to create retailer preset', 500);
  }
};
