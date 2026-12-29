import { retailerPresetInputSchema } from '../../../shared/schemas';
import { mapRetailerPresetRow, type RetailerPresetRow } from '../../_lib/dbMappers';
import type { AppPagesFunction } from '../../_lib/env';
import { errorJson, json, nowIso, parseBody } from '../../_lib/http';

export const onRequestGet: AppPagesFunction<'id'> = async ({ env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing retailer id', 400);

  const row = await env.DB.prepare('SELECT * FROM retailer_presets WHERE id = ?')
    .bind(id)
    .first<RetailerPresetRow>();
  if (!row) return errorJson('Retailer preset not found', 404);
  return json({ retailer: mapRetailerPresetRow(row) });
};

export const onRequestPut: AppPagesFunction<'id'> = async ({ request, env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing retailer id', 400);

  const parsed = await parseBody(request, retailerPresetInputSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await env.DB.prepare('SELECT id FROM retailer_presets WHERE id = ?')
    .bind(id)
    .first<{ id: string }>();
  if (!existing) return errorJson('Retailer preset not found', 404);

  const now = nowIso();
  const d = parsed.data;

  try {
    await env.DB.prepare(
      `UPDATE retailer_presets
       SET name = ?, default_return_days = ?, return_anchor = ?, free_return = ?,
           restocking_fee_note = ?, return_portal_url = ?, support_phone = ?,
           holiday_window_json = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        d.name,
        d.defaultReturnDays,
        d.returnAnchor,
        d.freeReturn ? 1 : 0,
        d.restockingFeeNote ?? null,
        d.returnPortalUrl ?? null,
        d.supportPhone ?? null,
        d.holidayWindow ? JSON.stringify(d.holidayWindow) : null,
        now,
        id
      )
      .run();

    const row = await env.DB.prepare('SELECT * FROM retailer_presets WHERE id = ?')
      .bind(id)
      .first<RetailerPresetRow>();
    if (!row) return errorJson('Updated retailer preset could not be loaded', 500);
    return json({ retailer: mapRetailerPresetRow(row) });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to update retailer preset', 500);
  }
};

export const onRequestDelete: AppPagesFunction<'id'> = async ({ env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing retailer id', 400);

  const existing = await env.DB.prepare('SELECT id FROM retailer_presets WHERE id = ?')
    .bind(id)
    .first<{ id: string }>();
  if (!existing) return errorJson('Retailer preset not found', 404);

  await env.DB.prepare('DELETE FROM retailer_presets WHERE id = ?').bind(id).run();
  return json({ deleted: true, id });
};
