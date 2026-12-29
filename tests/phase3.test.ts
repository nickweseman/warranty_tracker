import type { D1Database, EventContext, R2Bucket } from '@cloudflare/workers-types';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../functions/_lib/env';
import * as alertsRoute from '../functions/api/alerts/index';
import * as backupExportRoute from '../functions/api/backup/export';
import * as backupRestoreRoute from '../functions/api/backup/restore';
import * as itemActionsRoute from '../functions/api/items/[id]/actions';
import {
  evaluateDueAlerts,
  getChicagoHour,
  renderAlertEmail,
} from '../shared/alertEngine';
import type { ItemWithDetails } from '../shared/schemas';
import {
  runAlertSweep,
  type EmailSendMessage,
  type EmailSendingBinding,
} from '../workers/alerts/src/index';

type Row = Record<string, unknown>;

function createMockR2() {
  const store = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const bucket = {
    async put(
      key: string,
      value: ArrayBuffer | Uint8Array | string,
      opts?: { httpMetadata?: { contentType?: string } }
    ) {
      const bytes =
        value instanceof Uint8Array
          ? value
          : typeof value === 'string'
            ? new TextEncoder().encode(value)
            : new Uint8Array(value);
      store.set(key, {
        bytes: new Uint8Array(bytes),
        contentType: opts?.httpMetadata?.contentType,
      });
      return { key };
    },
    async get(key: string) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        size: entry.bytes.byteLength,
        httpMetadata: { contentType: entry.contentType },
        async arrayBuffer() {
          return entry.bytes.buffer.slice(
            entry.bytes.byteOffset,
            entry.bytes.byteOffset + entry.bytes.byteLength
          );
        },
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as R2Bucket;

  return { bucket, store };
}

function createPhase3MockD1() {
  const tables: Record<string, Map<string, Row>> = {
    payment_cards: new Map(),
    retailer_presets: new Map(),
    plan_templates: new Map(),
    items: new Map(),
    coverage_layers: new Map(),
    attachments: new Map(),
    alert_log: new Map(),
  };

  function makeStatement(sql: string, bindings: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    return {
      bind(...args: unknown[]) {
        return makeStatement(sql, args);
      },
      async first<T = Row>(): Promise<T | null> {
        const selectById = normalized.match(/^SELECT \* FROM (\w+) WHERE id = \?$/);
        if (selectById) {
          return (tables[selectById[1]].get(String(bindings[0])) as T) ?? null;
        }
        throw new Error(`Unhandled first() SQL: ${normalized}`);
      },
      async all<T = Row>(): Promise<{ results: T[] }> {
        if (normalized === 'SELECT dedupe_key FROM alert_log') {
          return {
            results: Array.from(tables.alert_log.values()).map((r) => ({
              dedupe_key: r.dedupe_key,
            })) as T[],
          };
        }
        const selectByItem = normalized.match(/^SELECT \* FROM (\w+) WHERE item_id = \?/);
        if (selectByItem) {
          return {
            results: Array.from(tables[selectByItem[1]].values()).filter(
              (r) => String(r.item_id) === String(bindings[0])
            ) as T[],
          };
        }
        const selectAll = normalized.match(/^SELECT \* FROM (\w+)/);
        if (selectAll) {
          return { results: Array.from(tables[selectAll[1]].values()) as T[] };
        }
        throw new Error(`Unhandled all() SQL: ${normalized}`);
      },
      async run(): Promise<{ success: boolean }> {
        const deleteAll = normalized.match(/^DELETE FROM (\w+)$/);
        if (deleteAll) {
          tables[deleteAll[1]].clear();
          return { success: true };
        }
        if (normalized.startsWith('INSERT OR IGNORE INTO alert_log')) {
          const [id, item_id, layer_id, trigger_type, sent_at, dedupe_key] = bindings;
          const exists = Array.from(tables.alert_log.values()).some(
            (r) => r.dedupe_key === dedupe_key
          );
          if (!exists) {
            tables.alert_log.set(String(id), {
              id,
              item_id,
              layer_id,
              trigger_type,
              channel: 'email',
              sent_at,
              dedupe_key,
            });
          }
          return { success: true };
        }
        if (normalized.startsWith('INSERT OR REPLACE INTO alert_log')) {
          const [id, item_id, layer_id, trigger_type, channel, sent_at, dedupe_key] = bindings;
          tables.alert_log.set(String(id), {
            id,
            item_id,
            layer_id,
            trigger_type,
            channel,
            sent_at,
            dedupe_key,
          });
          return { success: true };
        }
        if (normalized.startsWith('INSERT OR REPLACE INTO payment_cards')) {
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
        if (normalized.startsWith('INSERT OR REPLACE INTO retailer_presets')) {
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
        if (normalized.startsWith('INSERT OR REPLACE INTO plan_templates')) {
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
        if (normalized.startsWith('INSERT OR REPLACE INTO items')) {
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
        if (normalized.startsWith('INSERT OR REPLACE INTO coverage_layers')) {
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
        if (normalized.startsWith('INSERT OR REPLACE INTO attachments')) {
          const [id, item_id, kind, filename, mime_type, size_bytes, r2_key, uploaded_at] =
            bindings;
          tables.attachments.set(String(id), {
            id,
            item_id,
            kind,
            filename,
            mime_type,
            size_bytes,
            r2_key,
            uploaded_at,
          });
          return { success: true };
        }
        if (
          normalized.startsWith(
            'UPDATE items SET refund_expected_usd = ?, active_claim_json = ?, updated_at = ? WHERE id = ?'
          )
        ) {
          const [refund_expected_usd, active_claim_json, updated_at, id] = bindings;
          const row = tables.items.get(String(id));
          if (row) {
            row.refund_expected_usd = refund_expected_usd;
            row.active_claim_json = active_claim_json;
            row.updated_at = updated_at;
          }
          return { success: true };
        }
        throw new Error(`Unhandled run() SQL: ${normalized}`);
      },
    };
  }

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      return results;
    },
  } as unknown as D1Database;

  return { db, tables };
}

function makeCtx(request: Request, env: Env, params: Record<string, string> = {}) {
  return {
    request,
    env,
    params,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response('not found', { status: 404 }),
    data: {},
    functionPath: '',
  } as unknown as EventContext<Env, string, Record<string, unknown>>;
}

function buildSampleItem(overrides: Partial<ItemWithDetails> = {}): ItemWithDetails {
  return {
    id: 'item-1',
    name: 'Test Espresso Machine',
    brand: 'Acme',
    model: 'EM-200',
    serialNumber: 'SN-12345',
    channel: 'online',
    merchantName: 'Example Store',
    orderNumber: 'ORD-999',
    purchaseDate: '2026-06-01',
    totalUsd: 499.99,
    currency: 'USD',
    status: 'active',
    createdAt: '2026-06-01T12:00:00Z',
    updatedAt: '2026-06-01T12:00:00Z',
    coverageLayers: [
      {
        id: 'layer-ret',
        itemId: 'item-1',
        kind: 'merchant_return',
        providerName: 'Example Store',
        startDate: '2026-06-01',
        endDate: '2026-06-22', // 7d from 2026-06-15
        freeReturn: true,
        requiredDocs: ['receipt'],
        alertsMuted: false,
        createdAt: '2026-06-01T12:00:00Z',
        updatedAt: '2026-06-01T12:00:00Z',
      },
      {
        id: 'layer-mfg',
        itemId: 'item-1',
        kind: 'manufacturer_warranty',
        providerName: 'Acme Warranty',
        startDate: '2026-06-01',
        endDate: '2026-07-15', // 30d from 2026-06-15
        requiredDocs: ['receipt', 'serial_number'],
        alertsMuted: false,
        createdAt: '2026-06-01T12:00:00Z',
        updatedAt: '2026-06-01T12:00:00Z',
      },
    ],
    attachments: [],
    ...overrides,
  };
}

describe('Phase 3 — Alert Engine, Cron Worker, Claim Tracking & Backup/Restore', () => {
  it('evaluates return, warranty, and refund watchdog alerts while respecting mute/snooze/dedupe', () => {
    const activeItem = buildSampleItem();
    const refundItem = buildSampleItem({
      id: 'item-refund',
      name: 'Returned Mixer',
      status: 'return_pending_refund',
      refundExpectedUsd: 249.5,
      activeClaim: {
        rmaNumber: 'RMA-77',
        carrierTracking: '1Z999AA1',
        openedDate: '2026-06-01',
      },
      coverageLayers: [
        {
          id: 'layer-ret-ignored',
          itemId: 'item-refund',
          kind: 'merchant_return',
          providerName: 'Example Store',
          startDate: '2026-06-01',
          endDate: '2026-06-15', // return_0d, but status is return_pending_refund so skipped
          requiredDocs: [],
          alertsMuted: false,
          createdAt: '2026-06-01T12:00:00Z',
          updatedAt: '2026-06-01T12:00:00Z',
        },
      ],
    });
    const mutedItem = buildSampleItem({
      id: 'item-muted',
      coverageLayers: [
        {
          id: 'layer-muted',
          itemId: 'item-muted',
          kind: 'merchant_return',
          providerName: 'Example Store',
          startDate: '2026-06-01',
          endDate: '2026-06-17', // 2d, muted
          requiredDocs: [],
          alertsMuted: true,
          createdAt: '2026-06-01T12:00:00Z',
          updatedAt: '2026-06-01T12:00:00Z',
        },
        {
          id: 'layer-snoozed',
          itemId: 'item-muted',
          kind: 'manufacturer_warranty',
          providerName: 'Acme',
          startDate: '2026-06-01',
          endDate: '2026-06-22', // 7d, snoozed until 2026-06-20
          requiredDocs: [],
          alertsMuted: false,
          snoozedUntil: '2026-06-20',
          createdAt: '2026-06-01T12:00:00Z',
          updatedAt: '2026-06-01T12:00:00Z',
        },
      ],
    });

    const due = evaluateDueAlerts({
      items: [activeItem, refundItem, mutedItem],
      cards: [],
      retailers: [],
      todayIso: '2026-06-15',
    });

    expect(due.map((d) => d.triggerType).sort()).toEqual([
      'refund_watchdog_10d',
      'return_7d',
      'warranty_30d',
    ]);

    const sentKeys = new Set(due.map((d) => d.dedupeKey));
    const secondRun = evaluateDueAlerts({
      items: [activeItem, refundItem, mutedItem],
      cards: [],
      retailers: [],
      todayIso: '2026-06-15',
      sentDedupeKeys: sentKeys,
    });
    expect(secondRun).toHaveLength(0);
  });

  it('computes DST-safe America/Chicago hour for 8:00 AM CST and CDT', () => {
    // Winter CST (UTC-6): 14:00Z is 8:00 AM CT; 13:00Z is 7:00 AM CT
    expect(getChicagoHour(new Date('2026-01-15T14:00:00Z'))).toBe(8);
    expect(getChicagoHour(new Date('2026-01-15T13:00:00Z'))).toBe(7);
    // Summer CDT (UTC-5): 13:00Z is 8:00 AM CT; 14:00Z is 9:00 AM CT
    expect(getChicagoHour(new Date('2026-07-15T13:00:00Z'))).toBe(8);
    expect(getChicagoHour(new Date('2026-07-15T14:00:00Z'))).toBe(9);
  });

  it('renders alert email with embedded LLM Claim Packet and safe deep links', () => {
    const due = evaluateDueAlerts({
      items: [buildSampleItem({ name: 'Toaster <Pro> & Co' })],
      cards: [],
      retailers: [],
      todayIso: '2026-06-15',
    });
    const returnAlert = due.find((d) => d.triggerType === 'return_7d')!;
    const rendered = renderAlertEmail(returnAlert, 'https://example.test/');

    expect(rendered.subject).toContain('Return Window expires in 7 days');
    expect(rendered.text).toContain('# LLM Claim Packet');
    expect(rendered.text).toContain('https://example.test/?item=item-1&action=dismiss_return');
    expect(rendered.text).toContain(
      'https://example.test/?item=item-1&action=snooze_layer&layer=layer-ret'
    );
    expect(rendered.html).toContain('Toaster &lt;Pro&gt; &amp; Co');
    expect(rendered.html).not.toContain('Toaster <Pro>');
  });

  it('runs Cron Alert Worker sweep with hour guard, email sending, and zero duplicate sends', async () => {
    const { db, tables } = createPhase3MockD1();
    tables.items.set('item-1', {
      id: 'item-1',
      name: 'Desk Lamp',
      brand: 'BrightCo',
      model: 'DL-1',
      serial_number: 'SN-1',
      category: 'Home',
      notes: null,
      channel: 'online',
      merchant_name: 'Example Store',
      retailer_preset_id: null,
      order_number: 'ORD-1',
      purchase_date: '2026-07-01',
      delivery_date: null,
      subtotal_usd: 80,
      tax_usd: 5,
      total_usd: 85,
      currency: 'USD',
      payment_card_id: null,
      order_url: null,
      status: 'active',
      refund_expected_usd: null,
      refund_confirmed_date: null,
      active_claim_json: null,
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-07-01T00:00:00Z',
    });
    tables.coverage_layers.set('layer-1', {
      id: 'layer-1',
      item_id: 'item-1',
      kind: 'merchant_return',
      provider_name: 'Example Store',
      policy_number: null,
      start_date: '2026-07-01',
      end_date: '2026-07-17', // 2 days from 2026-07-15
      free_return: 1,
      deductible_usd: null,
      coverage_cap_usd: null,
      portal_url: null,
      phone: null,
      terms_summary: null,
      required_docs_json: '["receipt"]',
      alerts_muted: 0,
      snoozed_until: null,
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-07-01T00:00:00Z',
    });

    const sentMessages: EmailSendMessage[] = [];
    const mockEmail: EmailSendingBinding = {
      send: vi.fn(async (msg: EmailSendMessage) => {
        sentMessages.push(msg);
        return { messageId: 'msg-1' };
      }),
    };

    const env = {
      DB: db,
      EMAIL: mockEmail,
      ALERT_TO_EMAIL: 'owner@example.test',
      ALERT_FROM_EMAIL: 'alerts@example.test',
      APP_BASE_URL: 'https://example.test',
    };

    // 14:00Z in July is 9:00 AM CDT -> skipped by DST hour guard
    const skipped = await runAlertSweep(env, { now: new Date('2026-07-15T14:00:00Z') });
    expect(skipped.skipped).toBe(true);
    expect(sentMessages).toHaveLength(0);

    // 13:00Z in July is 8:00 AM CDT -> sends 1 email and logs to alert_log
    const first = await runAlertSweep(env, { now: new Date('2026-07-15T13:00:00Z') });
    expect(first.skipped).toBe(false);
    expect(first.sentCount).toBe(1);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].to).toBe('owner@example.test');
    expect(sentMessages[0].text).toContain('# LLM Claim Packet');
    expect(tables.alert_log.size).toBe(1);

    // Re-running at 8:00 AM same day -> zero duplicate sends
    const second = await runAlertSweep(env, { now: new Date('2026-07-15T13:05:00Z') });
    expect(second.dueCount).toBe(0);
    expect(second.sentCount).toBe(0);
    expect(sentMessages).toHaveLength(1);
  });

  it('updates active claim details via update_claim action and surfaces alerts via GET /api/alerts', async () => {
    const { db, tables } = createPhase3MockD1();
    const { bucket } = createMockR2();
    const env: Env = { DB: db, VAULT: bucket };

    tables.items.set('item-c1', {
      id: 'item-c1',
      name: 'Cordless Drill',
      brand: 'ToolCo',
      model: 'CD-9',
      serial_number: null,
      category: 'Tools',
      notes: null,
      channel: 'in_person',
      merchant_name: 'Hardware Hub',
      retailer_preset_id: null,
      order_number: null,
      purchase_date: '2026-05-01',
      delivery_date: null,
      subtotal_usd: 150,
      tax_usd: 10,
      total_usd: 160,
      currency: 'USD',
      payment_card_id: null,
      order_url: null,
      status: 'claim_open',
      refund_expected_usd: null,
      refund_confirmed_date: null,
      active_claim_json: JSON.stringify({ claimNumber: 'CLM-1', openedDate: '2026-06-01' }),
      created_at: '2026-05-01T00:00:00Z',
      updated_at: '2026-06-01T00:00:00Z',
    });

    const req = new Request('https://example.test/api/items/item-c1/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'update_claim',
        claimNumber: 'CLM-100',
        rmaNumber: 'RMA-55',
        carrierTracking: '9400111899223',
        notes: 'Shipped via USPS',
      }),
    });
    const res = await itemActionsRoute.onRequestPost(makeCtx(req, env, { id: 'item-c1' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { item: ItemWithDetails };
    expect(body.item.activeClaim?.claimNumber).toBe('CLM-100');
    expect(body.item.activeClaim?.rmaNumber).toBe('RMA-55');
    expect(body.item.activeClaim?.carrierTracking).toBe('9400111899223');

    tables.alert_log.set('log-1', {
      id: 'log-1',
      item_id: 'item-c1',
      layer_id: null,
      trigger_type: 'warranty_7d',
      channel: 'email',
      sent_at: '2026-06-02T13:00:00Z',
      dedupe_key: 'warranty_7d:item-c1:layer-x:2026-06-09',
    });

    const alertsRes = await alertsRoute.onRequestGet(
      makeCtx(new Request('https://example.test/api/alerts'), env)
    );
    expect(alertsRes.status).toBe(200);
    const alertsBody = (await alertsRes.json()) as {
      recentLogs: Array<{ itemName: string; triggerType: string }>;
    };
    expect(alertsBody.recentLogs).toHaveLength(1);
    expect(alertsBody.recentLogs[0].itemName).toBe('Cordless Drill');
  });

  it('exports and restores a full .zip backup including D1 records and R2 vault files', async () => {
    const source = createPhase3MockD1();
    const sourceR2 = createMockR2();
    const sourceEnv: Env = { DB: source.db, VAULT: sourceR2.bucket };

    source.tables.payment_cards.set('card-1', {
      id: 'card-1',
      nickname: 'Rewards Card',
      issuer: 'Example Bank',
      network: 'Visa',
      last4: '4242',
      extended_warranty_json: JSON.stringify({ enabled: true, extraYears: 1 }),
      return_protection_json: JSON.stringify({ enabled: false }),
      purchase_protection_json: JSON.stringify({ enabled: false }),
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    });
    source.tables.items.set('item-b1', {
      id: 'item-b1',
      name: 'Backup Monitor',
      brand: 'DisplayCo',
      model: 'M27',
      serial_number: 'SN-MON-1',
      category: 'Electronics',
      notes: 'Pixel check passed',
      channel: 'online',
      merchant_name: 'Example Store',
      retailer_preset_id: null,
      order_number: 'ORD-B1',
      purchase_date: '2026-02-01',
      delivery_date: '2026-02-03',
      subtotal_usd: 300,
      tax_usd: 24,
      total_usd: 324,
      currency: 'USD',
      payment_card_id: 'card-1',
      order_url: null,
      status: 'active',
      refund_expected_usd: null,
      refund_confirmed_date: null,
      active_claim_json: null,
      created_at: '2026-02-01T00:00:00Z',
      updated_at: '2026-02-01T00:00:00Z',
    });
    source.tables.attachments.set('att-1', {
      id: 'att-1',
      item_id: 'item-b1',
      kind: 'receipt',
      filename: 'receipt.txt',
      mime_type: 'text/plain',
      size_bytes: 15,
      r2_key: 'items/item-b1/att-1-receipt.txt',
      uploaded_at: '2026-02-01T01:00:00Z',
    });
    await sourceR2.bucket.put('items/item-b1/att-1-receipt.txt', 'Receipt content', {
      httpMetadata: { contentType: 'text/plain' },
    });

    // Export .zip
    const exportRes = await backupExportRoute.onRequestGet(
      makeCtx(new Request('https://example.test/api/backup/export'), sourceEnv)
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toBe('application/zip');

    const zipBytes = new Uint8Array(await exportRes.arrayBuffer());
    const entries = unzipSync(zipBytes);
    expect(entries['backup.json']).toBeDefined();
    expect(strFromU8(entries['files/items/item-b1/att-1-receipt.txt'])).toBe('Receipt content');

    // Restore into a completely fresh D1 + R2
    const target = createPhase3MockD1();
    const targetR2 = createMockR2();
    const targetEnv: Env = { DB: target.db, VAULT: targetR2.bucket };

    const form = new FormData();
    form.append('mode', 'replace');
    form.append('file', new File([zipBytes], 'backup.zip', { type: 'application/zip' }));

    const restoreRes = await backupRestoreRoute.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/backup/restore', {
          method: 'POST',
          body: form,
        }),
        targetEnv
      )
    );
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as {
      restored: boolean;
      counts: { items: number; paymentCards: number; r2FilesRestored: number };
    };
    expect(restoreBody.restored).toBe(true);
    expect(restoreBody.counts.items).toBe(1);
    expect(restoreBody.counts.paymentCards).toBe(1);
    expect(restoreBody.counts.r2FilesRestored).toBe(1);

    expect(target.tables.items.get('item-b1')?.name).toBe('Backup Monitor');
    const restoredObj = await targetR2.bucket.get('items/item-b1/att-1-receipt.txt');
    expect(restoredObj).not.toBeNull();
    expect(new TextDecoder().decode(await restoredObj!.arrayBuffer())).toBe('Receipt content');
  });
});
