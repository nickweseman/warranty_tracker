import { paymentCardInputSchema } from '../../../shared/schemas';
import { mapPaymentCardRow, type PaymentCardRow } from '../../_lib/dbMappers';
import type { AppPagesFunction } from '../../_lib/env';
import { errorJson, json, newId, nowIso, parseBody } from '../../_lib/http';

export const onRequestGet: AppPagesFunction = async ({ env }) => {
  try {
    const { results } = await env.DB.prepare(
      'SELECT * FROM payment_cards ORDER BY nickname COLLATE NOCASE ASC'
    ).all<PaymentCardRow>();
    return json({ cards: results.map(mapPaymentCardRow) });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to load payment cards', 500);
  }
};

export const onRequestPost: AppPagesFunction = async ({ request, env }) => {
  const parsed = await parseBody(request, paymentCardInputSchema);
  if (!parsed.ok) return parsed.response;

  const id = newId();
  const now = nowIso();
  const d = parsed.data;

  try {
    await env.DB.prepare(
      `INSERT INTO payment_cards (
        id, nickname, issuer, network, last4,
        extended_warranty_json, return_protection_json, purchase_protection_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        d.nickname,
        d.issuer,
        d.network,
        d.last4,
        JSON.stringify(d.extendedWarranty),
        JSON.stringify(d.returnProtection),
        JSON.stringify(d.purchaseProtection),
        now,
        now
      )
      .run();

    const row = await env.DB.prepare('SELECT * FROM payment_cards WHERE id = ?')
      .bind(id)
      .first<PaymentCardRow>();

    if (!row) return errorJson('Created payment card could not be loaded', 500);
    return json({ card: mapPaymentCardRow(row) }, 201);
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to create payment card', 500);
  }
};
