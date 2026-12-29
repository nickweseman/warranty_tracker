import type { D1Database, EventContext, R2Bucket } from '@cloudflare/workers-types';
import { describe, expect, it } from 'vitest';
import type { Env } from '../functions/_lib/env';
import * as cardsIndex from '../functions/api/cards/index';
import * as cardsId from '../functions/api/cards/[id]';
import * as healthRoute from '../functions/api/health';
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
        throw new Error(`Unhandled first() SQL: ${normalized}`);
      },
      async all<T = Row>(): Promise<{ results: T[] }> {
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
