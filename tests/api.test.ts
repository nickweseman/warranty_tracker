import type { D1Database, EventContext, R2Bucket } from '@cloudflare/workers-types';
import { describe, expect, it } from 'vitest';
import type { Env } from '../functions/_lib/env';
import * as cardsIndex from '../functions/api/cards/index';
import * as cardsId from '../functions/api/cards/[id]';
import * as healthRoute from '../functions/api/health';
import * as itemsId from '../functions/api/items/[id]';
import * as itemsActions from '../functions/api/items/[id]/actions';
import * as itemsIndex from '../functions/api/items/index';
import * as plansIndex from '../functions/api/plans/index';
import * as plansId from '../functions/api/plans/[id]';
import * as retailersIndex from '../functions/api/retailers/index';
import * as retailersId from '../functions/api/retailers/[id]';

type Row = Record<string, unknown>;

function createMockD1(): D1Database {
  const tables: Record<string, Map<string, Row>> = {
    payment_cards: new Map(),
    retailer_presets: new Map(),
    plan_templates: new Map(),
    items: new Map(),
    coverage_layers: new Map(),
    attachments: new Map(),
  };

  function makeStatement(sql: string, bindings: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    return {
      bind(...args: unknown[]) {
        return makeStatement(sql, args);
      },
      async first<T = Row>(): Promise<T | null> {
        if (normalized === 'SELECT 1 AS ok') {
          return { ok: 1 } as T;
        }
        const selectById = normalized.match(/^SELECT \* FROM (\w+) WHERE id = \?$/);
        if (selectById) {
          const table = tables[selectById[1]];
          return (table.get(String(bindings[0])) as T) ?? null;
        }
        const selectIdOnly = normalized.match(/^SELECT id FROM (\w+) WHERE id = \?$/);
        if (selectIdOnly) {
          const table = tables[selectIdOnly[1]];
          const row = table.get(String(bindings[0]));
          return row ? ({ id: row.id } as T) : null;
        }
        if (normalized === 'SELECT id FROM coverage_layers WHERE id = ? AND item_id = ?') {
          const row = tables.coverage_layers.get(String(bindings[0]));
          if (row && row.item_id === String(bindings[1])) return { id: row.id } as T;
          return null;
        }
        throw new Error(`Unhandled first() SQL: ${normalized}`);
      },
      async all<T = Row>(): Promise<{ results: T[] }> {
        const selectByItem = normalized.match(/^SELECT \* FROM (\w+) WHERE item_id = \? ORDER BY/);
        if (selectByItem) {
          const table = tables[selectByItem[1]];
          const results = Array.from(table.values()).filter(
            (r) => String(r.item_id) === String(bindings[0])
          );
          return { results: results as T[] };
        }
        const selectAll = normalized.match(/^SELECT \* FROM (\w+) ORDER BY (\w+)/);
        if (selectAll) {
          const table = tables[selectAll[1]];
          const sortCol = selectAll[2];
          const results = Array.from(table.values()).sort((a, b) =>
            String(a[sortCol] ?? '').localeCompare(String(b[sortCol] ?? ''))
          );
          return { results: results as T[] };
        }
        throw new Error(`Unhandled all() SQL: ${normalized}`);
      },
      async run(): Promise<{ success: boolean }> {
        if (normalized.startsWith('INSERT INTO payment_cards')) {
          const [
            id,
            nickname,
            issuer,
            network,
            last4,
            extended_warranty_json,
            return_protection_json,
            purchase_protection_json,
            created_at,
            updated_at,
          ] = bindings;
          tables.payment_cards.set(String(id), {
            id,
            nickname,
            issuer,
            network,
            last4,
            extended_warranty_json,
            return_protection_json,
            purchase_protection_json,
            created_at,
            updated_at,
          });
          return { success: true };
        }
        if (normalized.startsWith('UPDATE payment_cards')) {
          const [
            nickname,
            issuer,
            network,
            last4,
            extended_warranty_json,
            return_protection_json,
            purchase_protection_json,
            updated_at,
            id,
          ] = bindings;
          const prev = tables.payment_cards.get(String(id))!;
          tables.payment_cards.set(String(id), {
            ...prev,
            nickname,
            issuer,
            network,
            last4,
            extended_warranty_json,
            return_protection_json,
            purchase_protection_json,
            updated_at,
          });
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO retailer_presets')) {
          const [
            id,
            name,
            default_return_days,
            return_anchor,
            free_return,
            restocking_fee_note,
            return_portal_url,
            support_phone,
            holiday_window_json,
            created_at,
            updated_at,
          ] = bindings;
          tables.retailer_presets.set(String(id), {
            id,
            name,
            default_return_days,
            return_anchor,
            free_return,
            restocking_fee_note,
            return_portal_url,
            support_phone,
            holiday_window_json,
            created_at,
            updated_at,
          });
          return { success: true };
        }
        if (normalized.startsWith('UPDATE retailer_presets')) {
          const [
            name,
            default_return_days,
            return_anchor,
            free_return,
            restocking_fee_note,
            return_portal_url,
            support_phone,
            holiday_window_json,
            updated_at,
            id,
          ] = bindings;
          const prev = tables.retailer_presets.get(String(id))!;
          tables.retailer_presets.set(String(id), {
            ...prev,
            name,
            default_return_days,
            return_anchor,
            free_return,
            restocking_fee_note,
            return_portal_url,
            support_phone,
            holiday_window_json,
            updated_at,
          });
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO plan_templates')) {
          const [
            id,
            provider,
            default_duration_months,
            stack_mode,
            default_deductible_usd,
            claim_portal_url,
            support_phone,
            required_docs_json,
            created_at,
            updated_at,
          ] = bindings;
          tables.plan_templates.set(String(id), {
            id,
            provider,
            default_duration_months,
            stack_mode,
            default_deductible_usd,
            claim_portal_url,
            support_phone,
            required_docs_json,
            created_at,
            updated_at,
          });
          return { success: true };
        }
        if (normalized.startsWith('UPDATE plan_templates')) {
          const [
            provider,
            default_duration_months,
            stack_mode,
            default_deductible_usd,
            claim_portal_url,
            support_phone,
            required_docs_json,
            updated_at,
            id,
          ] = bindings;
          const prev = tables.plan_templates.get(String(id))!;
          tables.plan_templates.set(String(id), {
            ...prev,
            provider,
            default_duration_months,
            stack_mode,
            default_deductible_usd,
            claim_portal_url,
            support_phone,
            required_docs_json,
            updated_at,
          });
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO items')) {
          const [
            id,
            name,
            brand,
            model,
            serial_number,
            category,
            notes,
            channel,
            merchant_name,
            retailer_preset_id,
            order_number,
            purchase_date,
            delivery_date,
            subtotal_usd,
            tax_usd,
            total_usd,
            currency,
            payment_card_id,
            order_url,
            status,
            refund_expected_usd,
            refund_confirmed_date,
            active_claim_json,
            created_at,
            updated_at,
          ] = bindings;
          tables.items.set(String(id), {
            id,
            name,
            brand,
            model,
            serial_number,
            category,
            notes,
            channel,
            merchant_name,
            retailer_preset_id,
            order_number,
            purchase_date,
            delivery_date,
            subtotal_usd,
            tax_usd,
            total_usd,
            currency,
            payment_card_id,
            order_url,
            status,
            refund_expected_usd,
            refund_confirmed_date,
            active_claim_json,
            created_at,
            updated_at,
          });
          return { success: true };
        }
        if (normalized.startsWith('UPDATE items SET name = ?')) {
          const [
            name,
            brand,
            model,
            serial_number,
            category,
            notes,
            channel,
            merchant_name,
            retailer_preset_id,
            order_number,
            purchase_date,
            delivery_date,
            subtotal_usd,
            tax_usd,
            total_usd,
            currency,
            payment_card_id,
            order_url,
            status,
            refund_expected_usd,
            refund_confirmed_date,
            active_claim_json,
            updated_at,
            id,
          ] = bindings;
          const prev = tables.items.get(String(id))!;
          tables.items.set(String(id), {
            ...prev,
            name,
            brand,
            model,
            serial_number,
            category,
            notes,
            channel,
            merchant_name,
            retailer_preset_id,
            order_number,
            purchase_date,
            delivery_date,
            subtotal_usd,
            tax_usd,
            total_usd,
            currency,
            payment_card_id,
            order_url,
            status,
            refund_expected_usd,
            refund_confirmed_date,
            active_claim_json,
            updated_at,
          });
          return { success: true };
        }
        if (normalized === 'UPDATE items SET status = ?, updated_at = ? WHERE id = ?') {
          const [status, updated_at, id] = bindings;
          const prev = tables.items.get(String(id))!;
          tables.items.set(String(id), { ...prev, status, updated_at });
          return { success: true };
        }
        if (
          normalized ===
          'UPDATE items SET status = ?, refund_expected_usd = ?, active_claim_json = ?, updated_at = ? WHERE id = ?'
        ) {
          const [status, refund_expected_usd, active_claim_json, updated_at, id] = bindings;
          const prev = tables.items.get(String(id))!;
          tables.items.set(String(id), {
            ...prev,
            status,
            refund_expected_usd,
            active_claim_json,
            updated_at,
          });
          return { success: true };
        }
        if (
          normalized ===
          'UPDATE items SET status = ?, refund_confirmed_date = ?, updated_at = ? WHERE id = ?'
        ) {
          const [status, refund_confirmed_date, updated_at, id] = bindings;
          const prev = tables.items.get(String(id))!;
          tables.items.set(String(id), { ...prev, status, refund_confirmed_date, updated_at });
          return { success: true };
        }
        if (
          normalized ===
          'UPDATE items SET status = ?, active_claim_json = ?, updated_at = ? WHERE id = ?'
        ) {
          const [status, active_claim_json, updated_at, id] = bindings;
          const prev = tables.items.get(String(id))!;
          tables.items.set(String(id), { ...prev, status, active_claim_json, updated_at });
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO coverage_layers')) {
          const [
            id,
            item_id,
            kind,
            provider_name,
            policy_number,
            start_date,
            end_date,
            free_return,
            deductible_usd,
            coverage_cap_usd,
            portal_url,
            phone,
            terms_summary,
            required_docs_json,
            alerts_muted,
            snoozed_until,
            created_at,
            updated_at,
          ] = bindings;
          tables.coverage_layers.set(String(id), {
            id,
            item_id,
            kind,
            provider_name,
            policy_number,
            start_date,
            end_date,
            free_return,
            deductible_usd,
            coverage_cap_usd,
            portal_url,
            phone,
            terms_summary,
            required_docs_json,
            alerts_muted,
            snoozed_until,
            created_at,
            updated_at,
          });
          return { success: true };
        }
        if (
          normalized ===
          'UPDATE coverage_layers SET snoozed_until = ?, updated_at = ? WHERE id = ? AND item_id = ?'
        ) {
          const [snoozed_until, updated_at, id] = bindings;
          const prev = tables.coverage_layers.get(String(id))!;
          tables.coverage_layers.set(String(id), { ...prev, snoozed_until, updated_at });
          return { success: true };
        }
        if (
          normalized ===
          'UPDATE coverage_layers SET alerts_muted = ?, updated_at = ? WHERE id = ? AND item_id = ?'
        ) {
          const [alerts_muted, updated_at, id] = bindings;
          const prev = tables.coverage_layers.get(String(id))!;
          tables.coverage_layers.set(String(id), { ...prev, alerts_muted, updated_at });
          return { success: true };
        }
        if (normalized === 'DELETE FROM attachments WHERE item_id = ?') {
          for (const [key, row] of tables.attachments.entries()) {
            if (row.item_id === String(bindings[0])) {
              tables.attachments.delete(key);
            }
          }
          return { success: true };
        }
        if (normalized === 'DELETE FROM coverage_layers WHERE item_id = ?') {
          for (const [key, row] of tables.coverage_layers.entries()) {
            if (row.item_id === String(bindings[0])) {
              tables.coverage_layers.delete(key);
            }
          }
          return { success: true };
        }
        const del = normalized.match(/^DELETE FROM (\w+) WHERE id = \?$/);
        if (del) {
          tables[del[1]].delete(String(bindings[0]));
          return { success: true };
        }
        throw new Error(`Unhandled run() SQL: ${normalized}`);
      },
    };
  }

  return {
    prepare(sql: string) {
      return makeStatement(sql);
    },
  } as unknown as D1Database;
}

function makeEnv(overrides?: Partial<Env>): Env {
  return {
    DB: createMockD1(),
    VAULT: {} as R2Bucket,
    CF_PAGES_COMMIT_SHA: 'abcdef1234567890',
    ...overrides,
  };
}

function makeCtx(
  request: Request,
  env: Env,
  params: Record<string, string> = {}
): EventContext<Env, any, any> {
  return { request, env, params } as unknown as EventContext<Env, any, any>;
}

describe('API health endpoint', () => {
  it('returns 200 when D1 and R2 bindings are healthy', async () => {
    const env = makeEnv();
    const res = await healthRoute.onRequestGet(
      makeCtx(new Request('https://example.test/api/health'), env)
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.db).toBe('ok');
    expect(body.r2).toBe('ok');
    expect(body.buildSha).toBe('abcdef1');
  });

  it('returns 503 when R2 binding is missing', async () => {
    const env = makeEnv({ VAULT: undefined as unknown as R2Bucket });
    const res = await healthRoute.onRequestGet(
      makeCtx(new Request('https://example.test/api/health'), env)
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.r2).toBe('missing');
  });
});

describe('Payment cards CRUD API', () => {
  it('creates, lists, updates, and deletes a card, and rejects PANs', async () => {
    const env = makeEnv();

    // Reject PAN
    const badRes = await cardsIndex.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/cards', {
          method: 'POST',
          body: JSON.stringify({
            nickname: 'Bad PAN',
            issuer: 'Bank',
            network: 'Visa',
            last4: '4111111111111111',
          }),
        }),
        env
      )
    );
    expect(badRes.status).toBe(400);

    // Create
    const createRes = await cardsIndex.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/cards', {
          method: 'POST',
          body: JSON.stringify({
            nickname: 'Sapphire Example',
            issuer: 'Example Bank',
            network: 'Visa',
            last4: '9876',
            extendedWarranty: { enabled: true, extraYears: 1, maxOriginalYears: 3, maxPerClaimUsd: 10000 },
          }),
        }),
        env
      )
    );
    expect(createRes.status).toBe(201);
    const { card } = (await createRes.json()) as { card: { id: string; nickname: string; last4: string } };
    expect(card.nickname).toBe('Sapphire Example');
    expect(card.last4).toBe('9876');

    // List
    const listRes = await cardsIndex.onRequestGet(
      makeCtx(new Request('https://example.test/api/cards'), env)
    );
    const listBody = (await listRes.json()) as { cards: unknown[] };
    expect(listBody.cards).toHaveLength(1);

    // Update
    const updateRes = await cardsId.onRequestPut(
      makeCtx(
        new Request(`https://example.test/api/cards/${card.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            nickname: 'Sapphire Updated',
            issuer: 'Example Bank',
            network: 'Visa',
            last4: '5432',
          }),
        }),
        env,
        { id: card.id }
      )
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as { card: { nickname: string; last4: string } };
    expect(updated.card.nickname).toBe('Sapphire Updated');
    expect(updated.card.last4).toBe('5432');

    // Delete
    const delRes = await cardsId.onRequestDelete(
      makeCtx(
        new Request(`https://example.test/api/cards/${card.id}`, { method: 'DELETE' }),
        env,
        { id: card.id }
      )
    );
    expect(delRes.status).toBe(200);

    // 404 after delete
    const missingRes = await cardsId.onRequestGet(
      makeCtx(new Request(`https://example.test/api/cards/${card.id}`), env, { id: card.id })
    );
    expect(missingRes.status).toBe(404);
  });
});

describe('Retailer presets CRUD API', () => {
  it('creates, updates, and deletes a retailer preset', async () => {
    const env = makeEnv();
    const createRes = await retailersIndex.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/retailers', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Example Mart',
            defaultReturnDays: 30,
            returnAnchor: 'delivery',
            freeReturn: true,
            holidayWindow: {
              startMonthDay: '11-01',
              endMonthDay: '12-31',
              extendedUntilMonthDay: '01-31',
            },
          }),
        }),
        env
      )
    );
    expect(createRes.status).toBe(201);
    const { retailer } = (await createRes.json()) as {
      retailer: { id: string; name: string; holidayWindow: { extendedUntilMonthDay: string } };
    };
    expect(retailer.holidayWindow.extendedUntilMonthDay).toBe('01-31');

    const updateRes = await retailersId.onRequestPut(
      makeCtx(
        new Request(`https://example.test/api/retailers/${retailer.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: 'Example Mart Plus',
            defaultReturnDays: 60,
            returnAnchor: 'purchase',
            freeReturn: false,
            holidayWindow: null,
          }),
        }),
        env,
        { id: retailer.id }
      )
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      retailer: { defaultReturnDays: number; freeReturn: boolean; holidayWindow: null };
    };
    expect(updated.retailer.defaultReturnDays).toBe(60);
    expect(updated.retailer.freeReturn).toBe(false);
    expect(updated.retailer.holidayWindow).toBeNull();

    const delRes = await retailersId.onRequestDelete(
      makeCtx(
        new Request(`https://example.test/api/retailers/${retailer.id}`, { method: 'DELETE' }),
        env,
        { id: retailer.id }
      )
    );
    expect(delRes.status).toBe(200);
  });
});

describe('3rd-party plan templates CRUD API', () => {
  it('creates, updates, and deletes a plan template', async () => {
    const env = makeEnv();
    const createRes = await plansIndex.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/plans', {
          method: 'POST',
          body: JSON.stringify({
            provider: 'Example Protection',
            defaultDurationMonths: 24,
            stackMode: 'stacked_after_mfg',
            defaultDeductibleUsd: 25,
            requiredDocs: ['receipt', 'serial_number'],
          }),
        }),
        env
      )
    );
    expect(createRes.status).toBe(201);
    const { plan } = (await createRes.json()) as {
      plan: { id: string; provider: string; defaultDurationMonths: number };
    };
    expect(plan.provider).toBe('Example Protection');

    const updateRes = await plansId.onRequestPut(
      makeCtx(
        new Request(`https://example.test/api/plans/${plan.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            provider: 'Example Protection Pro',
            defaultDurationMonths: 36,
            stackMode: 'concurrent',
            defaultDeductibleUsd: 0,
            requiredDocs: ['receipt'],
          }),
        }),
        env,
        { id: plan.id }
      )
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as { plan: { defaultDurationMonths: number } };
    expect(updated.plan.defaultDurationMonths).toBe(36);

    const delRes = await plansId.onRequestDelete(
      makeCtx(
        new Request(`https://example.test/api/plans/${plan.id}`, { method: 'DELETE' }),
        env,
        { id: plan.id }
      )
    );
    expect(delRes.status).toBe(200);
  });
});

describe('Items & Actions API', () => {
  it('creates, updates, runs lifecycle actions, and deletes an item with coverage layers', async () => {
    const env = makeEnv();

    const createRes = await itemsIndex.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/items', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Example Espresso Machine',
            brand: 'Acme',
            model: 'ESP-100',
            serialNumber: 'SN-100',
            channel: 'online',
            merchantName: 'Example Store',
            orderNumber: 'ORD-100',
            purchaseDate: '2026-12-10',
            deliveryDate: '2026-12-14',
            totalUsd: 499.99,
            coverageLayers: [
              {
                kind: 'merchant_return',
                providerName: 'Example Store',
                startDate: '2026-12-14',
                endDate: '2027-01-13',
                freeReturn: true,
                requiredDocs: ['receipt', 'order_number'],
              },
              {
                kind: 'manufacturer_warranty',
                providerName: 'Acme',
                startDate: '2026-12-14',
                endDate: '2027-12-14',
                requiredDocs: ['receipt', 'serial_number'],
              },
            ],
          }),
        }),
        env
      )
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      item: {
        id: string;
        status: string;
        coverageLayers: Array<{ id: string; kind: string; snoozedUntil?: string }>;
      };
    };
    expect(created.item.coverageLayers).toHaveLength(2);
    const returnLayerId = created.item.coverageLayers.find(
      (l) => l.kind === 'merchant_return'
    )!.id;

    // Snooze layer
    const snoozeRes = await itemsActions.onRequestPost(
      makeCtx(
        new Request(`https://example.test/api/items/${created.item.id}/actions`, {
          method: 'POST',
          body: JSON.stringify({
            action: 'snooze_layer',
            layerId: returnLayerId,
            snoozedUntil: '2027-01-04',
          }),
        }),
        env,
        { id: created.item.id }
      )
    );
    expect(snoozeRes.status).toBe(200);
    const snoozed = (await snoozeRes.json()) as {
      item: { coverageLayers: Array<{ id: string; snoozedUntil?: string }> };
    };
    expect(
      snoozed.item.coverageLayers.find((l) => l.id === returnLayerId)?.snoozedUntil
    ).toBe('2027-01-04');

    // Keep It (dismiss return)
    const keepRes = await itemsActions.onRequestPost(
      makeCtx(
        new Request(`https://example.test/api/items/${created.item.id}/actions`, {
          method: 'POST',
          body: JSON.stringify({ action: 'dismiss_return' }),
        }),
        env,
        { id: created.item.id }
      )
    );
    expect(keepRes.status).toBe(200);
    const kept = (await keepRes.json()) as { item: { status: string } };
    expect(kept.item.status).toBe('return_dismissed');

    // Start return & confirm refund
    const startRetRes = await itemsActions.onRequestPost(
      makeCtx(
        new Request(`https://example.test/api/items/${created.item.id}/actions`, {
          method: 'POST',
          body: JSON.stringify({
            action: 'start_return',
            refundExpectedUsd: 499.99,
            rmaNumber: 'RMA-99',
          }),
        }),
        env,
        { id: created.item.id }
      )
    );
    expect(startRetRes.status).toBe(200);
    const pending = (await startRetRes.json()) as {
      item: { status: string; activeClaim?: { rmaNumber?: string } };
    };
    expect(pending.item.status).toBe('return_pending_refund');
    expect(pending.item.activeClaim?.rmaNumber).toBe('RMA-99');

    const confirmRes = await itemsActions.onRequestPost(
      makeCtx(
        new Request(`https://example.test/api/items/${created.item.id}/actions`, {
          method: 'POST',
          body: JSON.stringify({
            action: 'confirm_refund',
            refundConfirmedDate: '2026-12-28',
          }),
        }),
        env,
        { id: created.item.id }
      )
    );
    expect(confirmRes.status).toBe(200);
    const returned = (await confirmRes.json()) as {
      item: { status: string; refundConfirmedDate?: string };
    };
    expect(returned.item.status).toBe('returned');
    expect(returned.item.refundConfirmedDate).toBe('2026-12-28');

    // Delete item cascades layers
    const delRes = await itemsId.onRequestDelete(
      makeCtx(
        new Request(`https://example.test/api/items/${created.item.id}`, { method: 'DELETE' }),
        env,
        { id: created.item.id }
      )
    );
    expect(delRes.status).toBe(200);

    const missingRes = await itemsId.onRequestGet(
      makeCtx(new Request(`https://example.test/api/items/${created.item.id}`), env, {
        id: created.item.id,
      })
    );
    expect(missingRes.status).toBe(404);
  });
});
