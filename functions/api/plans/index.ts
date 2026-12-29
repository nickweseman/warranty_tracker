import { planTemplateInputSchema } from '../../../shared/schemas';
import { mapPlanTemplateRow, type PlanTemplateRow } from '../../_lib/dbMappers';
import type { AppPagesFunction } from '../../_lib/env';
import { errorJson, json, newId, nowIso, parseBody } from '../../_lib/http';

export const onRequestGet: AppPagesFunction = async ({ env }) => {
  try {
    const { results } = await env.DB.prepare(
      'SELECT * FROM plan_templates ORDER BY provider COLLATE NOCASE ASC'
    ).all<PlanTemplateRow>();
    return json({ plans: results.map(mapPlanTemplateRow) });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to load plan templates', 500);
  }
};

export const onRequestPost: AppPagesFunction = async ({ request, env }) => {
  const parsed = await parseBody(request, planTemplateInputSchema);
  if (!parsed.ok) return parsed.response;

  const id = newId();
  const now = nowIso();
  const d = parsed.data;

  try {
    await env.DB.prepare(
      `INSERT INTO plan_templates (
        id, provider, default_duration_months, stack_mode, default_deductible_usd,
        claim_portal_url, support_phone, required_docs_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        d.provider,
        d.defaultDurationMonths,
        d.stackMode,
        d.defaultDeductibleUsd,
        d.claimPortalUrl ?? null,
        d.supportPhone ?? null,
        JSON.stringify(d.requiredDocs),
        now,
        now
      )
      .run();

    const row = await env.DB.prepare('SELECT * FROM plan_templates WHERE id = ?')
      .bind(id)
      .first<PlanTemplateRow>();

    if (!row) return errorJson('Created plan template could not be loaded', 500);
    return json({ plan: mapPlanTemplateRow(row) }, 201);
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to create plan template', 500);
  }
};
