import { planTemplateInputSchema } from '../../../shared/schemas';
import { mapPlanTemplateRow, type PlanTemplateRow } from '../../_lib/dbMappers';
import type { AppPagesFunction } from '../../_lib/env';
import { errorJson, json, nowIso, parseBody } from '../../_lib/http';

export const onRequestGet: AppPagesFunction<'id'> = async ({ env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing plan id', 400);

  const row = await env.DB.prepare('SELECT * FROM plan_templates WHERE id = ?')
    .bind(id)
    .first<PlanTemplateRow>();
  if (!row) return errorJson('Plan template not found', 404);
  return json({ plan: mapPlanTemplateRow(row) });
};

export const onRequestPut: AppPagesFunction<'id'> = async ({ request, env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing plan id', 400);

  const parsed = await parseBody(request, planTemplateInputSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await env.DB.prepare('SELECT id FROM plan_templates WHERE id = ?')
    .bind(id)
    .first<{ id: string }>();
  if (!existing) return errorJson('Plan template not found', 404);

  const now = nowIso();
  const d = parsed.data;

  try {
    await env.DB.prepare(
      `UPDATE plan_templates
       SET provider = ?, default_duration_months = ?, stack_mode = ?,
           default_deductible_usd = ?, claim_portal_url = ?, support_phone = ?,
           required_docs_json = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        d.provider,
        d.defaultDurationMonths,
        d.stackMode,
        d.defaultDeductibleUsd,
        d.claimPortalUrl ?? null,
        d.supportPhone ?? null,
        JSON.stringify(d.requiredDocs),
        now,
        id
      )
      .run();

    const row = await env.DB.prepare('SELECT * FROM plan_templates WHERE id = ?')
      .bind(id)
      .first<PlanTemplateRow>();
    if (!row) return errorJson('Updated plan template could not be loaded', 500);
    return json({ plan: mapPlanTemplateRow(row) });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to update plan template', 500);
  }
};

export const onRequestDelete: AppPagesFunction<'id'> = async ({ env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing plan id', 400);

  const existing = await env.DB.prepare('SELECT id FROM plan_templates WHERE id = ?')
    .bind(id)
    .first<{ id: string }>();
  if (!existing) return errorJson('Plan template not found', 404);

  await env.DB.prepare('DELETE FROM plan_templates WHERE id = ?').bind(id).run();
  return json({ deleted: true, id });
};
