import type {
  D1Database,
  ExecutionContext,
  ForwardableEmailMessage,
  R2Bucket,
} from '@cloudflare/workers-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as mimeParser from '../shared/mimeParser';
import inboxWorker, {
  isPlanRestrictedEmailError,
  isSenderInAllowlist,
  normalizeEmailAddress,
  processInboundEmail,
  type InboxEmailSendMessage,
  type InboxEmailSendingBinding,
  type InboxWorkerEnv,
} from '../workers/inbox/src/index';

type Row = Record<string, unknown>;

const APP_BASE_URL = 'https://warranty.example.test';
const ALLOWED_SENDER = 'owner@example.test';
const ALERT_FROM = 'alerts@example.test';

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

function createInboxMockD1() {
  const tables: Record<string, Map<string, Row>> = {
    inbox_drafts: new Map(),
    retailer_presets: new Map(),
    payment_cards: new Map(),
  };

  function makeStatement(sql: string, bindings: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    return {
      bind(...args: unknown[]) {
        return makeStatement(sql, args);
      },
      async first<T = Row>(): Promise<T | null> {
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
        throw new Error(`Unhandled first() SQL: ${normalized}`);
      },
      async all<T = Row>(): Promise<{ results: T[] }> {
        if (normalized === 'SELECT * FROM retailer_presets') {
          return { results: Array.from(tables.retailer_presets.values()) as T[] };
        }
        if (normalized === 'SELECT * FROM payment_cards') {
          return { results: Array.from(tables.payment_cards.values()) as T[] };
        }
        throw new Error(`Unhandled all() SQL: ${normalized}`);
      },
      async run() {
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
          normalized.startsWith(
            'UPDATE inbox_drafts SET reply_sent_at = ?, reply_message_id = ?, reply_error = NULL, updated_at = ? WHERE id = ?'
          )
        ) {
          const row = tables.inbox_drafts.get(String(bindings[3]));
          if (row) {
            row.reply_sent_at = bindings[0];
            row.reply_message_id = bindings[1];
            row.reply_error = null;
            row.updated_at = bindings[2];
          }
          return { success: true };
        }
        if (
          normalized.startsWith(
            'UPDATE inbox_drafts SET reply_error = ?, updated_at = ? WHERE id = ?'
          )
        ) {
          const row = tables.inbox_drafts.get(String(bindings[2]));
          if (row) {
            row.reply_error = bindings[0];
            row.updated_at = bindings[1];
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

function buildSampleOrderEmail(messageId?: string): Uint8Array {
  const headers = [
    'From: orders@merchant.example',
    'Subject: Your Order #ORD-9001',
    ...(messageId ? [`Message-ID: ${messageId}`] : []),
    'Content-Type: text/plain; charset="utf-8"',
    '',
    'Thanks for ordering Studio Headphones ($249.99) on 2026-12-20.',
  ];
  return new TextEncoder().encode(headers.join('\r\n'));
}

function makeGeminiSuccessFetch(payload: Record<string, unknown>) {
  return vi.fn(async () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(payload) }],
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  ) as unknown as typeof fetch;
}

function makeReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Capture Inbox — Confirmation Reply Emails', () => {
  it('sends exactly one success reply naming the item, warranty/coverage end date, and dashboard link', async () => {
    const { db, tables } = createInboxMockD1();
    const { bucket } = createMockR2();

    // Seed matching retailer preset and payment card so stacked coverage is reflected
    tables.retailer_presets.set('ret-1', {
      id: 'ret-1',
      name: 'Merchant Example',
      default_return_days: 30,
      return_anchor: 'purchase',
      free_return: 1,
      restocking_fee_note: null,
      return_portal_url: null,
      support_phone: null,
      holiday_window_json: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    });
    tables.payment_cards.set('card-1', {
      id: 'card-1',
      nickname: 'Rewards Card',
      issuer: 'Example Bank',
      network: 'Amex',
      last4: '4242',
      extended_warranty_json: JSON.stringify({
        enabled: true,
        extraYears: 1,
        maxOriginalYears: 5,
        maxPerClaimUsd: 10000,
        stacksAfterThirdParty: false,
        requiredDocs: ['receipt'],
      }),
      return_protection_json: JSON.stringify({ enabled: false }),
      purchase_protection_json: JSON.stringify({ enabled: false }),
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    });

    const sent: InboxEmailSendMessage[] = [];
    const mockEmail: InboxEmailSendingBinding = {
      send: vi.fn(async (msg: InboxEmailSendMessage) => {
        sent.push(msg);
        return { messageId: 'reply-msg-1' };
      }),
    };

    const env: InboxWorkerEnv = {
      DB: db,
      VAULT: bucket,
      EMAIL: mockEmail,
      GEMINI_API_KEY: 'fake-key',
      INBOX_ALLOWED_SENDERS: ALLOWED_SENDER,
      ALERT_FROM_EMAIL: ALERT_FROM,
      ALERT_TO_EMAIL: ALLOWED_SENDER,
      APP_BASE_URL,
    };

    const mockFetch = makeGeminiSuccessFetch({
      channel: 'online',
      merchantName: 'Merchant Example',
      orderNumber: 'ORD-9001',
      purchaseDate: '2026-12-20',
      totalUsd: 249.99,
      cardLast4: '4242',
      lineItems: [
        {
          name: 'Studio Headphones <Pro>',
          brand: 'AudioCo',
          quantity: 1,
          unitPriceUsd: 249.99,
        },
      ],
    });

    const result = await processInboundEmail(
      {
        from: `Owner <${ALLOWED_SENDER}>`,
        rawBytes: buildSampleOrderEmail('<msg-success-1@merchant.example>'),
      },
      env,
      mockFetch
    );

    expect(result.error).toBeUndefined();
    expect(result.replySent).toBe(true);
    expect(sent).toHaveLength(1);

    const msg = sent[0];
    expect(msg.to).toBe(ALLOWED_SENDER);
    expect(msg.from).toBe(ALERT_FROM);
    expect(msg.subject).toContain('Studio Headphones <Pro>');
    expect(msg.text).toContain('Studio Headphones <Pro>');
    // 2026-12-20 + 12mo mfg (2027-12-20) + 1yr card extended (2028-12-21)
    expect(msg.text).toContain('2028-12-21');
    // 2026-12-20 + 30d return window (2027-01-19)
    expect(msg.text).toContain('2027-01-19');
    expect(msg.text).toContain(`${APP_BASE_URL}/#inbox`);
    expect(msg.html).toContain('Studio Headphones &lt;Pro&gt;');
    expect(msg.html).not.toContain('Studio Headphones <Pro>');
    expect(msg.html).toContain(`${APP_BASE_URL}/#inbox`);

    const savedRow = tables.inbox_drafts.get(result.draftId);
    expect(savedRow).toBeDefined();
    expect(savedRow?.reply_sent_at).toBeTruthy();
    expect(savedRow?.reply_message_id).toBe('reply-msg-1');
    expect(savedRow?.reply_error).toBeNull();
  });

  it('sends a Needs Review reply on Gemini extraction failure and parse failure (no silent failure)', async () => {
    const { db, tables } = createInboxMockD1();
    const { bucket } = createMockR2();
    const sent: InboxEmailSendMessage[] = [];
    const mockEmail: InboxEmailSendingBinding = {
      send: vi.fn(async (msg: InboxEmailSendMessage) => {
        sent.push(msg);
        return { messageId: `reply-${sent.length}` };
      }),
    };

    const env: InboxWorkerEnv = {
      DB: db,
      VAULT: bucket,
      EMAIL: mockEmail,
      GEMINI_API_KEY: 'fake-key',
      INBOX_ALLOWED_SENDERS: ALLOWED_SENDER,
      ALERT_FROM_EMAIL: ALERT_FROM,
      APP_BASE_URL,
    };

    // 1. Gemini HTTP 500 extraction failure
    const failingFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'Upstream model unavailable' } }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })
    ) as unknown as typeof fetch;

    const failedExtract = await processInboundEmail(
      {
        from: ALLOWED_SENDER,
        rawBytes: buildSampleOrderEmail('<msg-fail-gemini@merchant.example>'),
      },
      env,
      failingFetch
    );

    expect(failedExtract.error).toContain('Upstream model unavailable');
    expect(failedExtract.replySent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('Needs Review');
    expect(sent[0].text).toContain('needs review');
    expect(sent[0].text).toContain('Upstream model unavailable');
    expect(sent[0].text).toContain(`${APP_BASE_URL}/#inbox`);
    expect(tables.inbox_drafts.get(failedExtract.draftId)?.reply_sent_at).toBeTruthy();

    // 2. Gemini returns empty lineItems -> still sends Needs Review reply
    const emptyItemsFetch = makeGeminiSuccessFetch({
      channel: 'online',
      merchantName: 'Unknown Store',
      lineItems: [],
    });
    const emptyResult = await processInboundEmail(
      {
        from: ALLOWED_SENDER,
        rawBytes: buildSampleOrderEmail('<msg-fail-empty@merchant.example>'),
      },
      env,
      emptyItemsFetch
    );
    expect(emptyResult.error).toContain('No purchased items');
    expect(emptyResult.replySent).toBe(true);
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toContain('Needs Review');

    // 3. MIME parse failure -> still saves draft and sends Needs Review reply
    vi.spyOn(mimeParser, 'parseMimeEmail').mockImplementationOnce(() => {
      throw new Error('Corrupt MIME structure');
    });
    const parseFailResult = await processInboundEmail(
      {
        from: ALLOWED_SENDER,
        rawBytes: new TextEncoder().encode('garbage-bytes'),
        headerSubject: 'Corrupt Forwarded Receipt',
        headerMessageId: '<msg-fail-parse@merchant.example>',
      },
      env,
      failingFetch
    );
    expect(parseFailResult.error).toContain('Corrupt MIME structure');
    expect(parseFailResult.replySent).toBe(true);
    expect(sent).toHaveLength(3);
    expect(sent[2].subject).toContain('Needs Review');
    expect(sent[2].text).toContain('Corrupt MIME structure');
    expect(tables.inbox_drafts.get(parseFailResult.draftId)?.status).toBe('needs_review');
  });

  it('never replies to non-allowlisted senders and logs E_RECIPIENT_PLAN_RESTRICTED without throwing', async () => {
    expect(normalizeEmailAddress('Owner <OWNER@Example.Test>')).toBe('owner@example.test');
    expect(isSenderInAllowlist(ALLOWED_SENDER, ALLOWED_SENDER)).toBe(true);
    expect(isSenderInAllowlist('stranger@bad.test', ALLOWED_SENDER)).toBe(false);
    expect(isSenderInAllowlist(ALLOWED_SENDER, undefined)).toBe(false);
    expect(isPlanRestrictedEmailError(new Error('E_RECIPIENT_PLAN_RESTRICTED: unverified'))).toBe(
      true
    );
    expect(isPlanRestrictedEmailError({ code: 'E_RECIPIENT_PLAN_RESTRICTED' })).toBe(true);

    const { db, tables } = createInboxMockD1();
    const { bucket } = createMockR2();
    const sendSpy = vi.fn(async () => ({ messageId: 'should-not-send' }));
    const mockEmail: InboxEmailSendingBinding = { send: sendSpy };

    const env: InboxWorkerEnv = {
      DB: db,
      VAULT: bucket,
      EMAIL: mockEmail,
      GEMINI_API_KEY: 'fake-key',
      INBOX_ALLOWED_SENDERS: ALLOWED_SENDER,
      ALERT_FROM_EMAIL: ALERT_FROM,
      APP_BASE_URL,
    };

    // 1. Worker email() rejects non-allowlisted sender with zero drafts and zero reply emails
    const setReject = vi.fn();
    const rejectedMessage = {
      from: 'stranger@bad.test',
      to: 'capture@example.test',
      raw: makeReadableStream(buildSampleOrderEmail('<msg-unauth@bad.test>')),
      headers: new Headers({ subject: 'Spam' }),
      rawSize: 100,
      setReject,
      forward: vi.fn(),
      reply: vi.fn(),
    } as unknown as ForwardableEmailMessage;

    await inboxWorker.email(rejectedMessage, env, {} as ExecutionContext);
    expect(setReject).toHaveBeenCalledWith('Unauthorized sender');
    expect(sendSpy).not.toHaveBeenCalled();
    expect(tables.inbox_drafts.size).toBe(0);

    // 2. Direct processInboundEmail with non-allowlisted sender does not send a reply
    const directNonAllowed = await processInboundEmail(
      {
        from: 'stranger@bad.test',
        rawBytes: buildSampleOrderEmail('<msg-direct-unauth@bad.test>'),
      },
      env,
      makeGeminiSuccessFetch({
        channel: 'online',
        merchantName: 'Store',
        purchaseDate: '2026-12-20',
        lineItems: [{ name: 'Widget', quantity: 1 }],
      })
    );
    expect(directNonAllowed.replySent).toBe(false);
    expect(directNonAllowed.replySkippedReason).toBe('not_allowlisted');
    expect(sendSpy).not.toHaveBeenCalled();

    // 2b. Direct processInboundEmail with empty/unset INBOX_ALLOWED_SENDERS also sends no reply
    const unsetAllowlistResult = await processInboundEmail(
      {
        from: ALLOWED_SENDER,
        rawBytes: buildSampleOrderEmail('<msg-unset-allowlist@merchant.example>'),
      },
      { ...env, INBOX_ALLOWED_SENDERS: undefined },
      makeGeminiSuccessFetch({
        channel: 'online',
        merchantName: 'Store',
        purchaseDate: '2026-12-20',
        lineItems: [{ name: 'USB Hub', quantity: 1 }],
      })
    );
    expect(unsetAllowlistResult.replySent).toBe(false);
    expect(unsetAllowlistResult.replySkippedReason).toBe('not_allowlisted');
    expect(sendSpy).not.toHaveBeenCalled();

    // 3. E_RECIPIENT_PLAN_RESTRICTED error from EMAIL.send is logged, never thrown, capture succeeds
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const restrictedEmail: InboxEmailSendingBinding = {
      send: vi.fn(async () => {
        throw new Error('E_RECIPIENT_PLAN_RESTRICTED: recipient address is not verified on Free plan');
      }),
    };
    const restrictedEnv: InboxWorkerEnv = {
      ...env,
      EMAIL: restrictedEmail,
      INBOX_ALLOWED_SENDERS: '@example.test',
    };

    const restrictedResult = await processInboundEmail(
      {
        from: 'unverified@example.test',
        rawBytes: buildSampleOrderEmail('<msg-restricted@merchant.example>'),
      },
      restrictedEnv,
      makeGeminiSuccessFetch({
        channel: 'online',
        merchantName: 'Store',
        purchaseDate: '2026-12-20',
        lineItems: [{ name: 'Coffee Grinder', quantity: 1 }],
      })
    );

    expect(restrictedResult.draftId).toBeTruthy();
    expect(restrictedResult.replySent).toBe(false);
    expect(restrictedResult.replyError).toContain('E_RECIPIENT_PLAN_RESTRICTED');
    expect(tables.inbox_drafts.get(restrictedResult.draftId)?.reply_sent_at).toBeNull();
    expect(String(tables.inbox_drafts.get(restrictedResult.draftId)?.reply_error)).toContain(
      'E_RECIPIENT_PLAN_RESTRICTED'
    );
    expect(
      warnSpy.mock.calls.some((args) => String(args[0]).includes('E_RECIPIENT_PLAN_RESTRICTED'))
    ).toBe(true);
  });

  it('preserves capture when EMAIL.send throws and prevents duplicate replies on redelivery', async () => {
    const { db, tables } = createInboxMockD1();
    const { bucket } = createMockR2();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    let shouldThrow = true;
    const sent: InboxEmailSendMessage[] = [];
    const flakyEmail: InboxEmailSendingBinding = {
      send: vi.fn(async (msg: InboxEmailSendMessage) => {
        if (shouldThrow) {
          throw new Error('Transient Email Sending outage');
        }
        sent.push(msg);
        return { messageId: 'reply-recovered-1' };
      }),
    };

    const env: InboxWorkerEnv = {
      DB: db,
      VAULT: bucket,
      EMAIL: flakyEmail,
      GEMINI_API_KEY: 'fake-key',
      INBOX_ALLOWED_SENDERS: ALLOWED_SENDER,
      ALERT_FROM_EMAIL: ALERT_FROM,
      APP_BASE_URL,
    };

    const mockFetch = makeGeminiSuccessFetch({
      channel: 'online',
      merchantName: 'Best Buy',
      orderNumber: 'BB-777',
      purchaseDate: '2026-12-20',
      lineItems: [{ name: '4K Monitor', brand: 'ViewCo', quantity: 1, unitPriceUsd: 399 }],
    });
    const rawBytes = buildSampleOrderEmail('<msg-retry-1@merchant.example>');

    // Attempt 1: EMAIL.send throws -> capture MUST still succeed and persist in D1
    const first = await processInboundEmail(
      { from: ALLOWED_SENDER, rawBytes },
      env,
      mockFetch
    );
    expect(first.draftId).toBeTruthy();
    expect(first.extracted?.lineItems[0].name).toBe('4K Monitor');
    expect(first.replySent).toBe(false);
    expect(first.replyError).toContain('Transient Email Sending outage');
    expect(tables.inbox_drafts.size).toBe(1);
    expect(tables.inbox_drafts.get(first.draftId)?.reply_sent_at).toBeNull();
    expect(
      errorSpy.mock.calls.some((args) => String(args[0]).includes('inbox_reply_send_failed'))
    ).toBe(true);

    // Attempt 2: Redelivered after transient error resolves -> reuses draft, sends 1 reply, records reply_sent_at
    shouldThrow = false;
    const second = await processInboundEmail(
      { from: ALLOWED_SENDER, rawBytes },
      env,
      mockFetch
    );
    expect(second.draftId).toBe(first.draftId);
    expect(second.duplicate).toBe(true);
    expect(second.replySent).toBe(true);
    expect(tables.inbox_drafts.size).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('4K Monitor');
    expect(sent[0].text).toContain('2027-12-20'); // default 12-month manufacturer warranty
    expect(tables.inbox_drafts.get(first.draftId)?.reply_sent_at).toBeTruthy();

    // Attempt 3: Redelivered again after reply was sent -> ZERO duplicate replies
    const third = await processInboundEmail(
      { from: ALLOWED_SENDER, rawBytes },
      env,
      mockFetch
    );
    expect(third.draftId).toBe(first.draftId);
    expect(third.duplicate).toBe(true);
    expect(third.replySent).toBe(false);
    expect(third.replySkippedReason).toBe('already_sent');
    expect(sent).toHaveLength(1);
    expect(tables.inbox_drafts.size).toBe(1);

    // Attempt 4: Redelivered email WITHOUT Message-ID header dedupes via raw SHA-256 hash
    const noMsgIdBytes = buildSampleOrderEmail(undefined);
    const noIdFirst = await processInboundEmail(
      { from: ALLOWED_SENDER, rawBytes: noMsgIdBytes },
      env,
      mockFetch
    );
    expect(noIdFirst.replySent).toBe(true);
    expect(sent).toHaveLength(2);

    const noIdSecond = await processInboundEmail(
      { from: ALLOWED_SENDER, rawBytes: noMsgIdBytes },
      env,
      mockFetch
    );
    expect(noIdSecond.draftId).toBe(noIdFirst.draftId);
    expect(noIdSecond.replySent).toBe(false);
    expect(noIdSecond.replySkippedReason).toBe('already_sent');
    expect(sent).toHaveLength(2);
  });

  it('formats multi-item captures and omits coverage end dates when no purchase date is extracted', async () => {
    const { db } = createInboxMockD1();
    const { bucket } = createMockR2();
    const sent: InboxEmailSendMessage[] = [];
    const mockEmail: InboxEmailSendingBinding = {
      send: vi.fn(async (msg: InboxEmailSendMessage) => {
        sent.push(msg);
        return { messageId: 'multi-msg-1' };
      }),
    };

    const env: InboxWorkerEnv = {
      DB: db,
      VAULT: bucket,
      EMAIL: mockEmail,
      GEMINI_API_KEY: 'fake-key',
      INBOX_ALLOWED_SENDERS: ALLOWED_SENDER,
      ALERT_FROM_EMAIL: ALERT_FROM,
      APP_BASE_URL,
    };

    const result = await processInboundEmail(
      {
        from: ALLOWED_SENDER,
        rawBytes: buildSampleOrderEmail('<msg-multi-nodate@merchant.example>'),
      },
      env,
      makeGeminiSuccessFetch({
        channel: 'online',
        merchantName: 'Office Supply',
        lineItems: [
          { name: 'Mechanical Keyboard', quantity: 1, unitPriceUsd: 129 },
          { name: 'Ergonomic Mouse', quantity: 1, unitPriceUsd: 79 },
        ],
      })
    );

    expect(result.replySent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('Mechanical Keyboard (+1 more)');
    expect(sent[0].text).toContain('Mechanical Keyboard');
    expect(sent[0].text).toContain('Ergonomic Mouse');
    expect(sent[0].text).not.toContain('Warranty / Coverage End:');
    expect(sent[0].text).toContain(`${APP_BASE_URL}/#inbox`);
  });

  it('runs end-to-end through worker email() handler for an allowlisted sender', async () => {
    const { db, tables } = createInboxMockD1();
    const { bucket } = createMockR2();
    const sent: InboxEmailSendMessage[] = [];
    const mockEmail: InboxEmailSendingBinding = {
      send: vi.fn(async (msg: InboxEmailSendMessage) => {
        sent.push(msg);
        return { messageId: 'e2e-msg-1' };
      }),
    };

    vi.stubGlobal(
      'fetch',
      makeGeminiSuccessFetch({
        channel: 'online',
        merchantName: 'Acme Shop',
        purchaseDate: '2026-12-25',
        lineItems: [{ name: 'Desk Lamp', quantity: 1, unitPriceUsd: 59 }],
      })
    );

    const env: InboxWorkerEnv = {
      DB: db,
      VAULT: bucket,
      EMAIL: mockEmail,
      GEMINI_API_KEY: 'fake-key',
      INBOX_ALLOWED_SENDERS: ALLOWED_SENDER,
      ALERT_FROM_EMAIL: ALERT_FROM,
      APP_BASE_URL,
    };

    const rawBytes = buildSampleOrderEmail('<msg-e2e-1@acme.example>');
    const message = {
      from: ALLOWED_SENDER,
      to: 'capture@example.test',
      raw: makeReadableStream(rawBytes),
      headers: new Headers({
        subject: 'Your Acme Order',
        'message-id': '<msg-e2e-1@acme.example>',
      }),
      rawSize: rawBytes.byteLength,
      setReject: vi.fn(),
      forward: vi.fn(),
      reply: vi.fn(),
    } as unknown as ForwardableEmailMessage;

    await inboxWorker.email(message, env, {} as ExecutionContext);

    expect(tables.inbox_drafts.size).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(ALLOWED_SENDER);
    expect(sent[0].text).toContain('Desk Lamp');
    expect(sent[0].text).toContain('2027-12-25');
    expect(sent[0].text).toContain(`${APP_BASE_URL}/#inbox`);
  });
});
