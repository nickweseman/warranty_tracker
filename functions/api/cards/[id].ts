import { paymentCardInputSchema } from '../../../shared/schemas';
import { mapPaymentCardRow, type PaymentCardRow } from '../../_lib/dbMappers';
import type { AppPagesFunction } from '../../_lib/env';
import { errorJson, json, nowIso, parseBody } from '../../_lib/http';

export const onRequestGet: AppPagesFunction<'id'> = async ({ env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing card id', 400);

  const row = await env.DB.prepare('SELECT * FROM payment_cards WHERE id = ?')
    .bind(id)
    .first<PaymentCardRow>();
  if (!row) return errorJson('Payment card not found', 404);
  return json({ card: mapPaymentCardRow(row) });
};

export const onRequestPut: AppPagesFunction<'id'> = async ({ request, env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing card id', 400);

  const parsed = await parseBody(request, paymentCardInputSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await env.DB.prepare('SELECT id FROM payment_cards WHERE id = ?')
    .bind(id)
    .first<{ id: string }>();
  if (!existing) return errorJson('Payment card not found', 404);

  const now = nowIso();
  const d = parsed.data;

  try {
    await env.DB.prepare(
      `UPDATE payment_cards
       SET nickname = ?, issuer = ?, network = ?, last4 = ?,
           extended_warranty_json = ?, return_protection_json = ?, purchase_protection_json = ?,
           updated_at = ?
       WHERE id = ?`
    )
      .bind(
        d.nickname,
        d.issuer,
        d.network,
        d.last4,
        JSON.stringify(d.extendedWarranty),
        JSON.stringify(d.returnProtection),
        JSON.stringify(d.purchaseProtection),
        now,
        id
      )
      .run();

    const row = await env.DB.prepare('SELECT * FROM payment_cards WHERE id = ?')
      .bind(id)
      .first<PaymentCardRow>();
    if (!row) return errorJson('Updated payment card could not be loaded', 500);
    return json({ card: mapPaymentCardRow(row) });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to update payment card', 500);
  }
};

export const onRequestDelete: AppPagesFunction<'id'> = async ({ env, params }) => {
  const id = String(params.id ?? '').trim();
  if (!id) return errorJson('Missing card id', 400);

  const existing = await env.DB.prepare('SELECT id FROM payment_cards WHERE id = ?')
    .bind(id)
    .first<{ id: string }>();
  if (!existing) return errorJson('Payment card not found', 404);

  await env.DB.prepare('DELETE FROM payment_cards WHERE id = ?').bind(id).run();
  return json({ deleted: true, id });
};
