import type { D1Database, EventContext, R2Bucket } from '@cloudflare/workers-types';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../functions/_lib/env';
import * as extractRoute from '../functions/api/extract';
import * as healthRoute from '../functions/api/health';
import * as itemsId from '../functions/api/items/[id]';
import * as attachmentIdRoute from '../functions/api/items/[id]/attachments/[attachmentId]';
import * as attachmentsIndex from '../functions/api/items/[id]/attachments/index';
import * as bundleRoute from '../functions/api/items/[id]/bundle';
import * as itemsIndex from '../functions/api/items/index';
import {
  extractedPurchaseSchema,
  extractedSerialSchema,
} from '../shared/schemas';

type Row = Record<string, unknown>;

function createMockR2() {
  const store = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const bucket = {
    async put(key: string, value: ArrayBuffer | Uint8Array | string, opts?: { httpMetadata?: { contentType?: string } }) {
      const bytes =
        value instanceof Uint8Array
          ? value
          : typeof value === 'string'
            ? new TextEncoder().encode(value)
            : new Uint8Array(value);
      store.set(key, { bytes: new Uint8Array(bytes), contentType: opts?.httpMetadata?.contentType });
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
        if (normalized === 'SELECT 1 AS ok') return { ok: 1 } as T;
        const selectById = normalized.match(/^SELECT \* FROM (\w+) WHERE id = \?$/);
        if (selectById) {
          return (tables[selectById[1]].get(String(bindings[0])) as T) ?? null;
        }
        const selectIdOnly = normalized.match(/^SELECT id FROM (\w+) WHERE id = \?$/);
        if (selectIdOnly) {
          const row = tables[selectIdOnly[1]].get(String(bindings[0]));
          return row ? ({ id: row.id } as T) : null;
        }
        if (normalized === 'SELECT * FROM attachments WHERE id = ? AND item_id = ?') {
          const row = tables.attachments.get(String(bindings[0]));
          if (row && row.item_id === String(bindings[1])) return row as T;
          return null;
        }
        throw new Error(`Unhandled first() SQL: ${normalized}`);
      },
      async all<T = Row>(): Promise<{ results: T[] }> {
        const selectByItem = normalized.match(/^SELECT \* FROM (\w+) WHERE item_id = \? ORDER BY/);
        if (selectByItem) {
          const results = Array.from(tables[selectByItem[1]].values()).filter(
            (r) => String(r.item_id) === String(bindings[0])
          );
          return { results: results as T[] };
        }
        throw new Error(`Unhandled all() SQL: ${normalized}`);
      },
      async run(): Promise<{ success: boolean }> {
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
        if (normalized.startsWith('INSERT INTO attachments')) {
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
        if (normalized === 'DELETE FROM attachments WHERE id = ? AND item_id = ?') {
          const row = tables.attachments.get(String(bindings[0]));
          if (row && row.item_id === String(bindings[1])) {
            tables.attachments.delete(String(bindings[0]));
          }
          return { success: true };
        }
        if (normalized === 'DELETE FROM attachments WHERE item_id = ?') {
          for (const [key, row] of tables.attachments.entries()) {
            if (row.item_id === String(bindings[0])) tables.attachments.delete(key);
          }
          return { success: true };
        }
        if (normalized === 'DELETE FROM coverage_layers WHERE item_id = ?') {
          for (const [key, row] of tables.coverage_layers.entries()) {
            if (row.item_id === String(bindings[0])) tables.coverage_layers.delete(key);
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

function makeCtx(
  request: Request,
  env: Env,
  params: Record<string, string> = {}
): EventContext<Env, any, any> {
  return { request, env, params } as unknown as EventContext<Env, any, any>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 2 extraction schemas', () => {
  it('validates multi-item purchase extraction and rejects full PANs', () => {
    const valid = extractedPurchaseSchema.safeParse({
      channel: 'online',
      merchantName: 'Example Store',
      orderNumber: 'ORD-555',
      purchaseDate: '2026-12-20',
      cardLast4: '4321',
      totalUsd: 350,
      lineItems: [
        { name: 'Noise Canceling Headphones', brand: 'Acme', quantity: 1, unitPriceUsd: 250 },
        { name: 'USB-C Dock', brand: 'Acme', quantity: 1, unitPriceUsd: 100 },
      ],
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.lineItems).toHaveLength(2);
      expect(valid.data.cardLast4).toBe('4321');
    }

    const withPan = extractedPurchaseSchema.safeParse({
      channel: 'online',
      cardLast4: '4111111111114321',
      lineItems: [],
    });
    expect(withPan.success).toBe(false);
  });

  it('validates serial OCR extraction output', () => {
    const res = extractedSerialSchema.safeParse({
      brand: 'Acme',
      model: 'ACM-900',
      serialNumber: 'SN-2026-XYZ',
      notes: 'Rev B',
    });
    expect(res.success).toBe(true);
  });
});

describe('Phase 2 R2 attachments & Claim Bundle (.zip) API', () => {
  it('uploads, serves, bundles into a .zip, deletes attachments, and cleans R2 on item delete', async () => {
    const db = createMockD1();
    const { bucket, store } = createMockR2();
    const env: Env = { DB: db, VAULT: bucket, CF_PAGES_COMMIT_SHA: '1234567' };

    // Create item with one coverage layer
    const createRes = await itemsIndex.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/items', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Example Monitor',
            brand: 'Acme',
            model: 'M27-4K',
            serialNumber: 'SN-MON-99',
            channel: 'online',
            merchantName: 'Example Mart',
            orderNumber: 'ORD-99',
            purchaseDate: '2026-12-10',
            totalUsd: 399.99,
            coverageLayers: [
              {
                kind: 'manufacturer_warranty',
                providerName: 'Acme',
                startDate: '2026-12-10',
                endDate: '2027-12-10',
                requiredDocs: ['receipt', 'serial_number'],
              },
            ],
          }),
        }),
        env
      )
    );
    expect(createRes.status).toBe(201);
    const { item } = (await createRes.json()) as {
      item: { id: string; coverageLayers: Array<{ id: string }> };
    };
    const layerId = item.coverageLayers[0].id;

    // Reject unsupported MIME type
    const badForm = new FormData();
    badForm.append('kind', 'receipt');
    badForm.append('file', new File(['bad'], 'malware.exe', { type: 'application/x-msdownload' }));
    const badRes = await attachmentsIndex.onRequestPost(
      makeCtx(
        new Request(`https://example.test/api/items/${item.id}/attachments`, {
          method: 'POST',
          body: badForm,
        }),
        env,
        { id: item.id }
      )
    );
    expect(badRes.status).toBe(415);

    // Upload valid PDF receipt
    const pdfBytes = new TextEncoder().encode('%PDF-1.4 mock receipt content');
    const okForm = new FormData();
    okForm.append('kind', 'receipt');
    okForm.append('file', new File([pdfBytes], 'order-receipt.pdf', { type: 'application/pdf' }));
    const uploadRes = await attachmentsIndex.onRequestPost(
      makeCtx(
        new Request(`https://example.test/api/items/${item.id}/attachments`, {
          method: 'POST',
          body: okForm,
        }),
        env,
        { id: item.id }
      )
    );
    expect(uploadRes.status).toBe(201);
    const { attachment } = (await uploadRes.json()) as {
      attachment: { id: string; r2Key: string; filename: string };
    };
    expect(store.has(attachment.r2Key)).toBe(true);

    // Fetch attachment inline & download
    const getRes = await attachmentIdRoute.onRequestGet(
      makeCtx(
        new Request(
          `https://example.test/api/items/${item.id}/attachments/${attachment.id}?download=1`
        ),
        env,
        { id: item.id, attachmentId: attachment.id }
      )
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('content-type')).toBe('application/pdf');
    expect(getRes.headers.get('content-disposition')).toContain('attachment;');
    expect(new TextDecoder().decode(await getRes.arrayBuffer())).toBe('%PDF-1.4 mock receipt content');

    // Download Claim Bundle (.zip)
    const bundleRes = await bundleRoute.onRequestGet(
      makeCtx(
        new Request(`https://example.test/api/items/${item.id}/bundle?layerId=${layerId}`),
        env,
        { id: item.id }
      )
    );
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get('content-type')).toBe('application/zip');
    const zipBytes = new Uint8Array(await bundleRes.arrayBuffer());
    const entries = unzipSync(zipBytes);
    expect(entries['claim-packet.md']).toBeDefined();
    expect(strFromU8(entries['claim-packet.md'])).toContain('Example Monitor');
    expect(strFromU8(entries['claim-packet.md'])).toContain('SN-MON-99');
    expect(entries['attachments/receipt-order-receipt.pdf']).toBeDefined();
    expect(strFromU8(entries['attachments/receipt-order-receipt.pdf'])).toBe(
      '%PDF-1.4 mock receipt content'
    );

    // Delete item cleans up R2 object
    const delItemRes = await itemsId.onRequestDelete(
      makeCtx(
        new Request(`https://example.test/api/items/${item.id}`, { method: 'DELETE' }),
        env,
        { id: item.id }
      )
    );
    expect(delItemRes.status).toBe(200);
    expect(store.size).toBe(0);
  });
});

describe('Phase 2 Gemini AI extraction API & health AI status', () => {
  it('returns 503 when GEMINI_API_KEY is not configured and reports ai: unconfigured in health', async () => {
    const db = createMockD1();
    const { bucket } = createMockR2();
    const env: Env = { DB: db, VAULT: bucket };

    const healthRes = await healthRoute.onRequestGet(
      makeCtx(new Request('https://example.test/api/health'), env)
    );
    const healthBody = (await healthRes.json()) as { ok: boolean; ai: string };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.ai).toBe('unconfigured');

    const res = await extractRoute.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/extract', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'purchase', text: 'Order #123 from Example Store' }),
        }),
        env
      )
    );
    expect(res.status).toBe(503);
  });

  it('extracts multi-item purchase from email text via Gemini and strips full PANs', async () => {
    const db = createMockD1();
    const { bucket } = createMockR2();
    const env: Env = { DB: db, VAULT: bucket, GEMINI_API_KEY: 'test-key-not-real' };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      channel: 'online',
                      merchantName: 'Example Electronics',
                      orderNumber: 'EX-7788',
                      purchaseDate: '2026-12-22',
                      cardLast4: '4111111111119999', // Accidental PAN from model must be dropped
                      totalUsd: 649.98,
                      lineItems: [
                        { name: 'Mechanical Keyboard', brand: 'KeyCo', quantity: 1, unitPriceUsd: 149.99 },
                        { name: '27in Monitor', brand: 'ViewCo', quantity: 1, unitPriceUsd: 499.99 },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    const res = await extractRoute.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/extract', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            mode: 'purchase',
            text: 'Thanks for your order EX-7788 at Example Electronics',
          }),
        }),
        env
      )
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      mode: string;
      purchase: { merchantName: string; cardLast4?: string; lineItems: unknown[] };
    };
    expect(body.mode).toBe('purchase');
    expect(body.purchase.merchantName).toBe('Example Electronics');
    expect(body.purchase.cardLast4).toBeUndefined();
    expect(body.purchase.lineItems).toHaveLength(2);
  });

  it('extracts serial number from uploaded sticker photo via Gemini', async () => {
    const db = createMockD1();
    const { bucket } = createMockR2();
    const env: Env = { DB: db, VAULT: bucket, GEMINI_API_KEY: 'test-key-not-real' };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      brand: 'Acme',
                      model: 'PRO-500',
                      serialNumber: 'SN-ABC-12345',
                      notes: 'Mfg 2026-11',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    const form = new FormData();
    form.append('mode', 'serial');
    form.append('file', new File([new Uint8Array([1, 2, 3, 4])], 'sticker.jpg', { type: 'image/jpeg' }));

    const res = await extractRoute.onRequestPost(
      makeCtx(
        new Request('https://example.test/api/extract', {
          method: 'POST',
          body: form,
        }),
        env
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      mode: string;
      serial: { brand: string; model: string; serialNumber: string };
    };
    expect(body.mode).toBe('serial');
    expect(body.serial.serialNumber).toBe('SN-ABC-12345');
  });
});
