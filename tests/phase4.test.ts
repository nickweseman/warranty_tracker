import type { D1Database, EventContext, R2Bucket } from '@cloudflare/workers-types';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../functions/_lib/env';
import {
  hashSecretPbkdf2,
  sha256Base64Url,
  signJwtHs256,
  verifySecretPbkdf2,
} from '../functions/_lib/mcpAuth';
import * as wellKnownAuthServer from '../functions/.well-known/oauth-authorization-server';
import * as wellKnownProtected from '../functions/.well-known/oauth-protected-resource';
import * as wellKnownProtectedMcp from '../functions/.well-known/oauth-protected-resource/mcp';
import * as inboxApproveRoute from '../functions/api/inbox/[id]/approve';
import * as inboxDeleteRoute from '../functions/api/inbox/[id]';
import * as inboxListRoute from '../functions/api/inbox/index';
import * as mcpRoute from '../functions/mcp';
import * as oauthAuthorizeRoute from '../functions/oauth/authorize';
import * as oauthRegisterRoute from '../functions/oauth/register';
import * as oauthTokenRoute from '../functions/oauth/token';
import { parseMimeEmail } from '../shared/mimeParser';
import { isSenderAllowed, processInboundEmail } from '../workers/inbox/src/index';

type Row = Record<string, unknown>;

const CUSTOM_BASE_URL = 'https://warranty.example.test';
const SIGNING_SECRET = 'test-oauth-signing-secret-at-least-32-chars-long';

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
        body: entry.bytes,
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

function createPhase4MockD1() {
  const tables: Record<string, Map<string, Row>> = {
    payment_cards: new Map(),
    retailer_presets: new Map(),
    plan_templates: new Map(),
    items: new Map(),
    coverage_layers: new Map(),
    attachments: new Map(),
    alert_log: new Map(),
    oauth_clients: new Map(),
    oauth_codes: new Map(),
    oauth_refresh_tokens: new Map(),
    oauth_rate_limits: new Map(),
    inbox_drafts: new Map(),
  };

  function makeStatement(sql: string, bindings: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    return {
      bind(...args: unknown[]) {
        return makeStatement(sql, args);
      },
      async first<T = Row>(): Promise<T | null> {
        if (normalized === 'SELECT count, window_start FROM oauth_rate_limits WHERE rate_key = ?') {
          return (tables.oauth_rate_limits.get(String(bindings[0])) as T) ?? null;
        }
        if (normalized === 'SELECT COUNT(*) as total FROM oauth_clients') {
          return { total: tables.oauth_clients.size } as T;
        }
        if (
          normalized.startsWith('SELECT client_id,') &&
          normalized.includes('FROM oauth_clients WHERE client_id = ?')
        ) {
          return (tables.oauth_clients.get(String(bindings[0])) as T) ?? null;
        }
        if (normalized === 'SELECT * FROM oauth_codes WHERE code_hash = ?') {
          return (tables.oauth_codes.get(String(bindings[0])) as T) ?? null;
        }
        if (normalized === 'SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?') {
          return (tables.oauth_refresh_tokens.get(String(bindings[0])) as T) ?? null;
        }
        if (
          normalized ===
          'SELECT COUNT(*) as active_count FROM oauth_refresh_tokens WHERE family_id = ? AND revoked_at IS NULL'
        ) {
          const familyId = String(bindings[0]);
          let count = 0;
          for (const row of tables.oauth_refresh_tokens.values()) {
            if (row.family_id === familyId && row.revoked_at === null) count++;
          }
          return { active_count: count } as T;
        }
        if (normalized === "SELECT COUNT(*) as total FROM inbox_drafts WHERE status = 'needs_review'") {
          let total = 0;
          for (const row of tables.inbox_drafts.values()) {
            if (row.status === 'needs_review') total++;
          }
          return { total } as T;
        }
        if (
          normalized.startsWith(
            'SELECT id, status, subject, extracted_json, attachments_json, extraction_error, reply_sent_at FROM inbox_drafts WHERE message_dedupe_key = ?'
          )
        ) {
          const dedupeKey = String(bindings[0]);
          const messageId = bindings[1] === null ? null : String(bindings[1]);
          const matches = Array.from(tables.inbox_drafts.values()).filter(
            (row) =>
              row.message_dedupe_key === dedupeKey ||
              (messageId !== null && row.message_id === messageId)
          );
          matches.sort((a, b) => {
            const aSent = a.reply_sent_at ? 1 : 0;
            const bSent = b.reply_sent_at ? 1 : 0;
            if (bSent !== aSent) return bSent - aSent;
            return String(b.created_at).localeCompare(String(a.created_at));
          });
          return (matches[0] as T) ?? null;
        }
        const selectById = normalized.match(/^SELECT \* FROM (\w+) WHERE id = \?$/);
        if (selectById) {
          return (tables[selectById[1]].get(String(bindings[0])) as T) ?? null;
        }
        throw new Error(`Unhandled first() SQL: ${normalized}`);
      },
      async all<T = Row>(): Promise<{ results: T[] }> {
        if (normalized.startsWith('SELECT * FROM items ORDER BY')) {
          return { results: Array.from(tables.items.values()) as T[] };
        }
        if (normalized.startsWith('SELECT * FROM coverage_layers WHERE item_id = ?')) {
          const itemId = String(bindings[0]);
          return {
            results: Array.from(tables.coverage_layers.values()).filter(
              (r) => r.item_id === itemId
            ) as T[],
          };
        }
        if (normalized.startsWith('SELECT * FROM coverage_layers ORDER BY')) {
          return { results: Array.from(tables.coverage_layers.values()) as T[] };
        }
        if (normalized.startsWith('SELECT * FROM attachments WHERE item_id = ?')) {
          const itemId = String(bindings[0]);
          return {
            results: Array.from(tables.attachments.values()).filter(
              (r) => r.item_id === itemId
            ) as T[],
          };
        }
        if (normalized.startsWith('SELECT * FROM attachments ORDER BY')) {
          return { results: Array.from(tables.attachments.values()) as T[] };
        }
        if (normalized.startsWith('SELECT * FROM payment_cards')) {
          return { results: Array.from(tables.payment_cards.values()) as T[] };
        }
        if (normalized.startsWith('SELECT * FROM retailer_presets')) {
          return { results: Array.from(tables.retailer_presets.values()) as T[] };
        }
        if (normalized.startsWith('SELECT * FROM plan_templates')) {
          return { results: Array.from(tables.plan_templates.values()) as T[] };
        }
        if (normalized.startsWith('SELECT * FROM inbox_drafts WHERE status = ?')) {
          const status = String(bindings[0]);
          return {
            results: Array.from(tables.inbox_drafts.values()).filter(
              (r) => r.status === status
            ) as T[],
          };
        }
        if (normalized.startsWith('SELECT * FROM inbox_drafts ORDER BY')) {
          return { results: Array.from(tables.inbox_drafts.values()) as T[] };
        }
        throw new Error(`Unhandled all() SQL: ${normalized}`);
      },
      async run() {
        if (normalized.startsWith('INSERT INTO oauth_rate_limits')) {
          tables.oauth_rate_limits.set(String(bindings[0]), {
            rate_key: bindings[0],
            count: 1,
            window_start: bindings[1],
          });
          return { success: true };
        }
        if (normalized === 'UPDATE oauth_rate_limits SET count = count + 1 WHERE rate_key = ?') {
          const row = tables.oauth_rate_limits.get(String(bindings[0]));
          if (row) row.count = Number(row.count) + 1;
          return { success: true };
        }
        if (normalized === 'UPDATE oauth_rate_limits SET count = 1, window_start = ? WHERE rate_key = ?') {
          const row = tables.oauth_rate_limits.get(String(bindings[1]));
          if (row) {
            row.count = 1;
            row.window_start = bindings[0];
          }
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO oauth_clients')) {
          tables.oauth_clients.set(String(bindings[0]), {
            client_id: bindings[0],
            client_name: bindings[1],
            redirect_uris_json: bindings[2],
            client_secret_hash: bindings[3],
            token_endpoint_auth_method: bindings[4],
            grant_types_json: bindings[5],
            response_types_json: bindings[6],
            scope: bindings[7],
            created_at: bindings[8],
            last_used_at: null,
          });
          return { success: true };
        }
        if (normalized === 'UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?') {
          const row = tables.oauth_clients.get(String(bindings[1]));
          if (row) row.last_used_at = bindings[0];
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO oauth_codes')) {
          tables.oauth_codes.set(String(bindings[0]), {
            code_hash: bindings[0],
            client_id: bindings[1],
            redirect_uri: bindings[2],
            code_challenge: bindings[3],
            code_challenge_method: bindings[4],
            scope: bindings[5],
            resource: bindings[6],
            expires_at: bindings[7],
            used_at: null,
            created_at: bindings[8],
          });
          return { success: true };
        }
        if (normalized === 'UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?') {
          const row = tables.oauth_codes.get(String(bindings[1]));
          if (row) row.used_at = bindings[0];
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO oauth_refresh_tokens')) {
          tables.oauth_refresh_tokens.set(String(bindings[0]), {
            token_hash: bindings[0],
            family_id: bindings[1],
            client_id: bindings[2],
            scope: bindings[3],
            resource: bindings[4],
            expires_at: bindings[5],
            rotated_at: null,
            revoked_at: null,
            created_at: bindings[6],
          });
          return { success: true };
        }
        if (normalized === 'UPDATE oauth_refresh_tokens SET rotated_at = ? WHERE token_hash = ?') {
          const row = tables.oauth_refresh_tokens.get(String(bindings[1]));
          if (row) row.rotated_at = bindings[0];
          return { success: true };
        }
        if (
          normalized ===
          'UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?'
        ) {
          for (const row of tables.oauth_refresh_tokens.values()) {
            if (row.family_id === bindings[1] && !row.revoked_at) {
              row.revoked_at = bindings[0];
            }
          }
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO items')) {
          tables.items.set(String(bindings[0]), {
            id: bindings[0],
            name: bindings[1],
            brand: bindings[2],
            model: bindings[3],
            serial_number: bindings[4],
            category: bindings[5],
            notes: bindings[6],
            channel: bindings[7],
            merchant_name: bindings[8],
            retailer_preset_id: bindings[9],
            order_number: bindings[10],
            purchase_date: bindings[11],
            delivery_date: bindings[12],
            subtotal_usd: bindings[13],
            tax_usd: bindings[14],
            total_usd: bindings[15],
            currency: bindings[16],
            payment_card_id: bindings[17],
            order_url: bindings[18],
            status: bindings[19],
            refund_expected_usd: bindings[20],
            refund_confirmed_date: bindings[21],
            active_claim_json: bindings[22],
            created_at: bindings[23],
            updated_at: bindings[24],
          });
          return { success: true };
        }
        if (normalized === 'UPDATE items SET status = ?, updated_at = ? WHERE id = ?') {
          const row = tables.items.get(String(bindings[2]));
          if (row) {
            row.status = bindings[0];
            row.updated_at = bindings[1];
          }
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO coverage_layers')) {
          tables.coverage_layers.set(String(bindings[0]), {
            id: bindings[0],
            item_id: bindings[1],
            kind: bindings[2],
            provider_name: bindings[3],
            policy_number: bindings[4],
            start_date: bindings[5],
            end_date: bindings[6],
            free_return: bindings[7],
            deductible_usd: bindings[8],
            coverage_cap_usd: bindings[9],
            portal_url: bindings[10],
            phone: bindings[11],
            terms_summary: bindings[12],
            required_docs_json: bindings[13],
            alerts_muted: bindings[14],
            snoozed_until: bindings[15],
            created_at: bindings[16],
            updated_at: bindings[17],
          });
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO attachments')) {
          tables.attachments.set(String(bindings[0]), {
            id: bindings[0],
            item_id: bindings[1],
            kind: bindings[2],
            filename: bindings[3],
            mime_type: bindings[4],
            size_bytes: bindings[5],
            r2_key: bindings[6],
            uploaded_at: bindings[7],
          });
          return { success: true };
        }
        if (normalized.startsWith('INSERT INTO inbox_drafts')) {
          tables.inbox_drafts.set(String(bindings[0]), {
            id: bindings[0],
            status: 'needs_review',
            from_address: bindings[1],
            subject: bindings[2],
            received_at: bindings[3],
            message_id: bindings[4],
            raw_text_excerpt: bindings[5],
            extracted_json: bindings[6],
            attachments_json: bindings[7],
            extraction_error: bindings[8],
            created_item_ids_json: '[]',
            created_at: bindings[9],
            updated_at: bindings[10],
            message_dedupe_key: bindings[11] ?? null,
            reply_sent_at: null,
            reply_message_id: null,
            reply_error: null,
          });
          return { success: true };
        }
        if (
          normalized ===
          "UPDATE inbox_drafts SET status = 'approved', created_item_ids_json = ?, updated_at = ? WHERE id = ?"
        ) {
          const row = tables.inbox_drafts.get(String(bindings[2]));
          if (row) {
            row.status = 'approved';
            row.created_item_ids_json = bindings[0];
            row.updated_at = bindings[1];
          }
          return { success: true };
        }
        if (
          normalized ===
          "UPDATE inbox_drafts SET status = 'discarded', attachments_json = '[]', updated_at = ? WHERE id = ?"
        ) {
          const row = tables.inbox_drafts.get(String(bindings[1]));
          if (row) {
            row.status = 'discarded';
            row.attachments_json = '[]';
            row.updated_at = bindings[0];
          }
          return { success: true };
        }
        throw new Error(`Unhandled run() SQL: ${normalized}`);
      },
    };
  }

  return {
    db: {
      prepare(sql: string) {
        return makeStatement(sql);
      },
    } as unknown as D1Database,
    tables,
  };
}

function ctx(request: Request, env: Env, params: Record<string, string> = {}) {
  return { request, env, params } as unknown as EventContext<Env, any, any>;
}

describe('Phase 4 — Dual-Auth MCP (Bearer + OAuth 2.1) & Email Capture Inbox', () => {
  it('verifies static bearer token PBKDF2 hash and rejects unauthenticated /mcp with resource_metadata', async () => {
    const rawToken = 'wt_mcp_test_static_bearer_token_1234567890';
    const hash = await hashSecretPbkdf2(rawToken, 20_000);
    expect(await verifySecretPbkdf2(rawToken, hash)).toBe(true);
    expect(await verifySecretPbkdf2('wrong-token', hash)).toBe(false);

    const { db } = createPhase4MockD1();
    const { bucket } = createMockR2();
    const env: Env = {
      DB: db,
      VAULT: bucket,
      APP_BASE_URL: CUSTOM_BASE_URL,
      MCP_BEARER_TOKEN_HASH: hash,
      OAUTH_SIGNING_SECRET: SIGNING_SECRET,
    };

    // Unauthenticated -> 401 + WWW-Authenticate resource_metadata
    const unauthRes = await mcpRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        }),
        env
      )
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${CUSTOM_BASE_URL}/.well-known/oauth-protected-resource"`
    );

    // Valid static bearer token -> initialize + create_item + get_claim_packet
    const initRes = await mcpRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${rawToken}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
        }),
        env
      )
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
    expect(initJson.result.serverInfo.name).toBe('warranty-tracker-mcp');

    const createRes = await mcpRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${rawToken}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'create_item',
              arguments: {
                name: 'Studio Monitor',
                brand: 'Acme',
                merchantName: 'Best Buy',
                purchaseDate: '2026-12-01',
                totalUsd: 399.99,
                manufacturerWarrantyMonths: 12,
              },
            },
          }),
        }),
        env
      )
    );
    expect(createRes.status).toBe(200);
    const createJson = (await createRes.json()) as { result: { content: Array<{ text: string }> } };
    const createdItem = JSON.parse(createJson.result.content[0].text).item;
    expect(createdItem.name).toBe('Studio Monitor');
    expect(createdItem.coverageLayers.length).toBeGreaterThan(0);

    const packetRes = await mcpRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${rawToken}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: {
              name: 'get_claim_packet',
              arguments: { itemId: createdItem.id },
            },
          }),
        }),
        env
      )
    );
    const packetJson = (await packetRes.json()) as { result: { content: Array<{ text: string }> } };
    expect(packetJson.result.content[0].text).toContain('# LLM Claim Packet — Studio Monitor');
  });

  it('serves RFC 9728 and RFC 8414 discovery metadata using the custom domain', async () => {
    const { db } = createPhase4MockD1();
    const { bucket } = createMockR2();
    const env: Env = { DB: db, VAULT: bucket, APP_BASE_URL: CUSTOM_BASE_URL };

    const prRes = await wellKnownProtected.onRequestGet(
      ctx(new Request('https://internal-preview.pages.dev/.well-known/oauth-protected-resource'), env)
    );
    expect(prRes.status).toBe(200);
    const prBody = (await prRes.json()) as Record<string, unknown>;
    expect(prBody.resource).toBe(`${CUSTOM_BASE_URL}/mcp`);
    expect(prBody.authorization_servers).toEqual([CUSTOM_BASE_URL]);

    const prMcpRes = await wellKnownProtectedMcp.onRequestGet(
      ctx(new Request(`${CUSTOM_BASE_URL}/.well-known/oauth-protected-resource/mcp`), env)
    );
    expect(prMcpRes.status).toBe(200);

    const asRes = await wellKnownAuthServer.onRequestGet(
      ctx(new Request('https://internal-preview.pages.dev/.well-known/oauth-authorization-server'), env)
    );
    expect(asRes.status).toBe(200);
    const asBody = (await asRes.json()) as Record<string, unknown>;
    expect(asBody.issuer).toBe(CUSTOM_BASE_URL);
    expect(asBody.authorization_endpoint).toBe(`${CUSTOM_BASE_URL}/oauth/authorize`);
    expect(asBody.token_endpoint).toBe(`${CUSTOM_BASE_URL}/oauth/token`);
    expect(asBody.registration_endpoint).toBe(`${CUSTOM_BASE_URL}/oauth/register`);
    expect(asBody.code_challenge_methods_supported).toEqual(['S256']);
  });

  it('runs full OAuth 2.1 flow with PKCE S256, scope enforcement, refresh rotation, and reuse family revocation', async () => {
    const { db } = createPhase4MockD1();
    const { bucket } = createMockR2();
    const env: Env = {
      DB: db,
      VAULT: bucket,
      APP_BASE_URL: CUSTOM_BASE_URL,
      OAUTH_SIGNING_SECRET: SIGNING_SECRET,
    };

    // 1. Dynamic Client Registration
    const regRes = await oauthRegisterRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/oauth/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
          body: JSON.stringify({
            client_name: 'Test LLM Client',
            redirect_uris: ['https://client.example.test/callback'],
            token_endpoint_auth_method: 'none',
          }),
        }),
        env
      )
    );
    expect(regRes.status).toBe(201);
    const regBody = (await regRes.json()) as { client_id: string };
    expect(regBody.client_id).toMatch(/^wt_client_/);

    // 2. Reject plain PKCE
    const codeVerifier = 'a'.repeat(48);
    const codeChallenge = await sha256Base64Url(codeVerifier);
    const badPkceRes = await oauthAuthorizeRoute.onRequestGet(
      ctx(
        new Request(
          `${CUSTOM_BASE_URL}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(
            regBody.client_id
          )}&redirect_uri=${encodeURIComponent(
            'https://client.example.test/callback'
          )}&code_challenge=${codeChallenge}&code_challenge_method=plain`
        ),
        env
      )
    );
    expect(badPkceRes.status).toBe(400);

    // 3. GET consent screen (read checked, write unchecked by default)
    const authGetRes = await oauthAuthorizeRoute.onRequestGet(
      ctx(
        new Request(
          `${CUSTOM_BASE_URL}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(
            regBody.client_id
          )}&redirect_uri=${encodeURIComponent(
            'https://client.example.test/callback'
          )}&code_challenge=${codeChallenge}&code_challenge_method=S256&state=xyz123&scope=warranty:read%20warranty:write`
        ),
        env
      )
    );
    expect(authGetRes.status).toBe(200);
    const html = await authGetRes.text();
    const csrfMatch = html.match(/name="csrf_token" value="([^"]+)"/);
    expect(csrfMatch).not.toBeNull();
    const csrfToken = csrfMatch![1];
    const setCookie = authGetRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('wt_oauth_csrf=');
    // Ensure warranty:write checkbox is NOT checked by default
    expect(html).toContain('value="warranty:read" checked');
    expect(html).toContain('value="warranty:write" />');

    // 4. POST consent approving ONLY warranty:read
    const form = new FormData();
    form.append('csrf_token', csrfToken);
    form.append('response_type', 'code');
    form.append('client_id', regBody.client_id);
    form.append('redirect_uri', 'https://client.example.test/callback');
    form.append('state', 'xyz123');
    form.append('code_challenge', codeChallenge);
    form.append('code_challenge_method', 'S256');
    form.append('resource', `${CUSTOM_BASE_URL}/mcp`);
    form.append('scope', 'warranty:read');
    form.append('decision', 'approve');

    const authPostRes = await oauthAuthorizeRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/oauth/authorize`, {
          method: 'POST',
          headers: { cookie: `wt_oauth_csrf=${encodeURIComponent(csrfToken)}` },
          body: form,
        }),
        env
      )
    );
    expect(authPostRes.status).toBe(302);
    const redirectLocation = new URL(authPostRes.headers.get('location')!);
    expect(redirectLocation.searchParams.get('state')).toBe('xyz123');
    const authCode = redirectLocation.searchParams.get('code')!;
    expect(authCode).toMatch(/^wt_code_/);

    // 5. Exchange code for tokens
    const tokenRes = await oauthTokenRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: regBody.client_id,
            redirect_uri: 'https://client.example.test/callback',
            code: authCode,
            code_verifier: codeVerifier,
          }),
        }),
        env
      )
    );
    expect(tokenRes.status).toBe(200);
    const tokens1 = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      scope: string;
    };
    expect(tokens1.scope).toBe('warranty:read');

    // 6. Read tool succeeds, write tool rejected with insufficient scope (-32003)
    const listRes = await mcpRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokens1.access_token}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'list_items', arguments: {} },
          }),
        }),
        env
      )
    );
    expect(listRes.status).toBe(200);

    const writeDeniedRes = await mcpRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokens1.access_token}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'create_item',
              arguments: { name: 'Blocked', merchantName: 'X', purchaseDate: '2026-12-01' },
            },
          }),
        }),
        env
      )
    );
    const writeDeniedJson = (await writeDeniedRes.json()) as { error?: { code: number } };
    expect(writeDeniedJson.error?.code).toBe(-32003);

    // 7. Wrong-audience token rejected
    const nowSec = Math.floor(Date.now() / 1000);
    const wrongAudJwt = await signJwtHs256(
      {
        iss: CUSTOM_BASE_URL,
        aud: 'https://other-service.example.test/mcp',
        sub: 'owner',
        client_id: regBody.client_id,
        scope: 'warranty:read',
        family_id: 'any',
        jti: 'j1',
        iat: nowSec,
        exp: nowSec + 3600,
      },
      SIGNING_SECRET
    );
    const wrongAudRes = await mcpRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${wrongAudJwt}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
        }),
        env
      )
    );
    expect(wrongAudRes.status).toBe(401);

    // 8. Refresh rotation works, then reusing old refresh token revokes the ENTIRE family!
    const refresh1Res = await oauthTokenRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: regBody.client_id,
            refresh_token: tokens1.refresh_token,
          }),
        }),
        env
      )
    );
    expect(refresh1Res.status).toBe(200);
    const tokens2 = (await refresh1Res.json()) as { access_token: string; refresh_token: string };
    expect(tokens2.refresh_token).not.toBe(tokens1.refresh_token);

    // Reuse old refresh_token -> revokes whole family
    const reuseRes = await oauthTokenRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: regBody.client_id,
            refresh_token: tokens1.refresh_token,
          }),
        }),
        env
      )
    );
    expect(reuseRes.status).toBe(400);

    // Even the newly rotated access_token from that family is now rejected!
    const revokedAccessRes = await mcpRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokens2.access_token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }),
        }),
        env
      )
    );
    expect(revokedAccessRes.status).toBe(401);
  });

  it('parses forwarded multipart MIME emails, saves inbox drafts, and approves/discards them', async () => {
    expect(isSenderAllowed('owner@example.test', 'owner@example.test')).toBe(true);
    expect(isSenderAllowed('stranger@bad.test', 'owner@example.test')).toBe(false);
    expect(isSenderAllowed('receipts@example.test', '@example.test')).toBe(true);

    const pdfBytes = new TextEncoder().encode('%PDF-1.4 fake invoice');
    const pdfB64 = btoa(String.fromCharCode(...pdfBytes));
    const rawEmail = [
      'From: orders@merchant.example',
      'Subject: Your Order #ORD-4242',
      'Message-ID: <msg-4242@merchant.example>',
      'Content-Type: multipart/mixed; boundary="BOUND123"',
      '',
      '--BOUND123',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Thanks for ordering Wireless Headphones ($199.00) on 2026-12-20.',
      '--BOUND123',
      'Content-Type: application/pdf; name="invoice.pdf"',
      'Content-Disposition: attachment; filename="invoice.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      pdfB64,
      '--BOUND123--',
    ].join('\r\n');

    const parsed = parseMimeEmail(rawEmail);
    expect(parsed.subject).toBe('Your Order #ORD-4242');
    expect(parsed.textBody).toContain('Wireless Headphones');
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0].filename).toBe('invoice.pdf');
    expect(parsed.attachments[0].mimeType).toBe('application/pdf');

    const { db } = createPhase4MockD1();
    const { bucket, store } = createMockR2();

    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      channel: 'online',
                      merchantName: 'Merchant Example',
                      orderNumber: 'ORD-4242',
                      purchaseDate: '2026-12-20',
                      totalUsd: 199,
                      lineItems: [
                        {
                          name: 'Wireless Headphones',
                          brand: 'AudioCo',
                          quantity: 1,
                          unitPriceUsd: 199,
                        },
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

    const processed = await processInboundEmail(
      {
        from: 'owner@example.test',
        rawBytes: new TextEncoder().encode(rawEmail),
      },
      { DB: db, VAULT: bucket, GEMINI_API_KEY: 'fake-key' },
      mockFetch as unknown as typeof fetch
    );

    expect(processed.error).toBeUndefined();
    expect(processed.extracted?.merchantName).toBe('Merchant Example');
    expect(store.size).toBe(1);

    const env: Env = { DB: db, VAULT: bucket };

    // List inbox drafts
    const listRes = await inboxListRoute.onRequestGet(
      ctx(new Request(`${CUSTOM_BASE_URL}/api/inbox`), env)
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      drafts: Array<{ id: string }>;
      needsReviewCount: number;
    };
    expect(listJson.needsReviewCount).toBe(1);
    expect(listJson.drafts[0].id).toBe(processed.draftId);

    // Approve draft -> creates item + copies attachment
    const approveRes = await inboxApproveRoute.onRequestPost(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/api/inbox/${processed.draftId}/approve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            attachInboxFiles: true,
            items: [
              {
                name: 'Wireless Headphones',
                brand: 'AudioCo',
                channel: 'online',
                merchantName: 'Merchant Example',
                orderNumber: 'ORD-4242',
                purchaseDate: '2026-12-20',
                totalUsd: 199,
                coverageLayers: [],
              },
            ],
          }),
        }),
        env,
        { id: processed.draftId }
      )
    );
    expect(approveRes.status).toBe(201);
    const approveJson = (await approveRes.json()) as {
      items: Array<{ id: string; attachments: Array<{ filename: string }> }>;
    };
    expect(approveJson.items).toHaveLength(1);
    expect(approveJson.items[0].attachments).toHaveLength(1);
    expect(approveJson.items[0].attachments[0].filename).toBe('invoice.pdf');

    // Discard test on a second draft
    const processed2 = await processInboundEmail(
      { from: 'owner@example.test', rawBytes: new TextEncoder().encode(rawEmail) },
      { DB: db, VAULT: bucket }, // no GEMINI_API_KEY -> records extractionError gracefully
      mockFetch as unknown as typeof fetch
    );
    expect(processed2.error).toContain('GEMINI_API_KEY');
    const delRes = await inboxDeleteRoute.onRequestDelete(
      ctx(
        new Request(`${CUSTOM_BASE_URL}/api/inbox/${processed2.draftId}`, { method: 'DELETE' }),
        env,
        { id: processed2.draftId }
      )
    );
    expect(delRes.status).toBe(200);
  });
});
