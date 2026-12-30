import type { D1Database, ExecutionContext, ForwardableEmailMessage, R2Bucket } from '@cloudflare/workers-types';
import {
  mapPaymentCardRow,
  mapRetailerPresetRow,
  type PaymentCardRow,
  type RetailerPresetRow,
} from '../../../functions/_lib/dbMappers';
import { parseMimeEmail, type ParsedMimeEmail } from '../../../shared/mimeParser';
import { callGeminiExtraction, type GeminiInlineFile } from '../../../shared/purchaseExtraction';
import {
  extractedPurchaseSchema,
  type ExtractedPurchase,
  type InboxDraftAttachment,
  type PaymentCard,
  type RetailerPreset,
} from '../../../shared/schemas';
import {
  renderInboxFailureReplyEmail,
  renderInboxSuccessReplyEmail,
  summarizeExtractedCoverage,
} from './replyEmail';

export interface InboxEmailSendMessage {
  to: string | string[];
  from: string | { email: string; name?: string };
  subject: string;
  html?: string;
  text?: string;
}

export interface InboxEmailSendResult {
  messageId?: string;
}

export interface InboxEmailSendingBinding {
  send(message: InboxEmailSendMessage): Promise<InboxEmailSendResult>;
}

export interface InboxWorkerEnv {
  DB: D1Database;
  VAULT: R2Bucket;
  EMAIL?: InboxEmailSendingBinding;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  INBOX_ALLOWED_SENDERS?: string;
  ALERT_FROM_EMAIL?: string;
  /** Parity with warranty-tracker-alerts; replies are always sent only to the allowlisted sender. */
  ALERT_TO_EMAIL?: string;
  APP_BASE_URL?: string;
}

export interface ProcessInboundEmailResult {
  draftId: string;
  extracted: ExtractedPurchase | null;
  error?: string;
  replySent: boolean;
  replySkippedReason?:
    | 'not_allowlisted'
    | 'already_sent'
    | 'email_binding_missing'
    | 'from_address_missing';
  replyError?: string;
  duplicate?: boolean;
}

interface ExistingDraftLookupRow {
  id: string;
  status: string;
  subject: string;
  extracted_json: string | null;
  attachments_json: string;
  extraction_error: string | null;
  reply_sent_at: string | null;
}

export function normalizeEmailAddress(raw: string): string {
  const trimmed = raw.trim();
  const angleMatch = trimmed.match(/<([^>]+)>/);
  return (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();
}

export function isSenderInAllowlist(fromAddress: string, allowlistRaw?: string): boolean {
  const trimmed = allowlistRaw?.trim();
  if (!trimmed) return false;
  const sender = normalizeEmailAddress(fromAddress);
  if (!sender) return false;
  const entries = trimmed
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return false;

  return entries.some((rule) => {
    if (rule.startsWith('@')) {
      return sender.endsWith(rule);
    }
    return sender === rule;
  });
}

export function isSenderAllowed(fromAddress: string, allowlistRaw?: string): boolean {
  const trimmed = allowlistRaw?.trim();
  if (!trimmed) return true;
  return isSenderInAllowlist(fromAddress, trimmed);
}

export function isPlanRestrictedEmailError(err: unknown): boolean {
  if (
    err &&
    typeof err === 'object' &&
    'code' in err &&
    String((err as { code?: unknown }).code) === 'E_RECIPIENT_PLAN_RESTRICTED'
  ) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('E_RECIPIENT_PLAN_RESTRICTED');
}

async function computeMessageDedupeKey(
  messageId: string | null,
  rawBytes: Uint8Array
): Promise<string> {
  if (messageId) {
    return `msgid:${messageId}`;
  }
  const copy = new Uint8Array(rawBytes.byteLength);
  copy.set(rawBytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sha256:${hex}`;
}

async function findExistingDraftForMessage(
  db: D1Database,
  messageDedupeKey: string,
  messageId: string | null
): Promise<ExistingDraftLookupRow | null> {
  return db
    .prepare(
      `SELECT id, status, subject, extracted_json, attachments_json, extraction_error, reply_sent_at
       FROM inbox_drafts
       WHERE message_dedupe_key = ? OR (? IS NOT NULL AND message_id = ?)
       ORDER BY (reply_sent_at IS NOT NULL) DESC, created_at DESC
       LIMIT 1`
    )
    .bind(messageDedupeKey, messageId, messageId)
    .first<ExistingDraftLookupRow>();
}

function parseStoredExtracted(raw: string | null): ExtractedPurchase | null {
  if (!raw) return null;
  try {
    const parsed = extractedPurchaseSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseStoredAttachmentCount(raw: string | null): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

async function loadMatchingPresets(
  db: D1Database,
  merchantName?: string,
  cardLast4?: string
): Promise<{ retailer: RetailerPreset | null; paymentCard: PaymentCard | null }> {
  let retailer: RetailerPreset | null = null;
  let paymentCard: PaymentCard | null = null;

  if (merchantName) {
    try {
      const res = await db.prepare('SELECT * FROM retailer_presets').all<RetailerPresetRow>();
      const retailers = (res.results ?? []).map(mapRetailerPresetRow);
      const norm = merchantName.toLowerCase();
      retailer =
        retailers.find((r) => norm.includes(r.name.toLowerCase())) ??
        retailers.find((r) => r.name.toLowerCase().includes(norm)) ??
        null;
    } catch {
      retailer = null;
    }
  }

  if (cardLast4) {
    try {
      const res = await db.prepare('SELECT * FROM payment_cards').all<PaymentCardRow>();
      const cards = (res.results ?? []).map(mapPaymentCardRow);
      paymentCard = cards.find((c) => c.last4 === cardLast4) ?? null;
    } catch {
      paymentCard = null;
    }
  }

  return { retailer, paymentCard };
}

async function sendConfirmationReply(params: {
  draftId: string;
  senderAddress: string;
  originalSubject: string;
  extracted: ExtractedPurchase | null;
  extractionError: string | null;
  attachmentCount: number;
  env: InboxWorkerEnv;
}): Promise<{
  replySent: boolean;
  replySkippedReason?: ProcessInboundEmailResult['replySkippedReason'];
  replyError?: string;
}> {
  const {
    draftId,
    senderAddress,
    originalSubject,
    extracted,
    extractionError,
    attachmentCount,
    env,
  } = params;

  if (!isSenderInAllowlist(senderAddress, env.INBOX_ALLOWED_SENDERS)) {
    return { replySent: false, replySkippedReason: 'not_allowlisted' };
  }

  if (!env.EMAIL) {
    console.warn(
      JSON.stringify({
        event: 'inbox_reply_skipped_no_binding',
        draftId,
      })
    );
    return { replySent: false, replySkippedReason: 'email_binding_missing' };
  }

  const fromEmail = env.ALERT_FROM_EMAIL?.trim();
  if (!fromEmail) {
    console.warn(
      JSON.stringify({
        event: 'inbox_reply_skipped_missing_from',
        draftId,
      })
    );
    return { replySent: false, replySkippedReason: 'from_address_missing' };
  }

  const toEmail = normalizeEmailAddress(senderAddress);
  const isSuccess = Boolean(!extractionError && extracted && extracted.lineItems.length > 0);

  let rendered;
  if (isSuccess && extracted) {
    const { retailer, paymentCard } = await loadMatchingPresets(
      env.DB,
      extracted.merchantName,
      extracted.cardLast4
    );
    const itemSummaries = summarizeExtractedCoverage({
      extracted,
      retailer,
      paymentCard,
    });
    rendered = renderInboxSuccessReplyEmail({
      draftId,
      originalSubject,
      extracted,
      itemSummaries,
      attachmentCount,
      appBaseUrl: env.APP_BASE_URL,
    });
  } else {
    rendered = renderInboxFailureReplyEmail({
      draftId,
      originalSubject,
      reason: extractionError || 'No purchased items could be extracted from this email.',
      attachmentCount,
      appBaseUrl: env.APP_BASE_URL,
    });
  }

  try {
    const sendResult = await env.EMAIL.send({
      to: toEmail,
      from: fromEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });

    const sentAt = new Date().toISOString();
    try {
      await env.DB.prepare(
        `UPDATE inbox_drafts
         SET reply_sent_at = ?, reply_message_id = ?, reply_error = NULL, updated_at = ?
         WHERE id = ?`
      )
        .bind(sentAt, sendResult?.messageId ?? null, sentAt, draftId)
        .run();
    } catch (dbErr) {
      console.error(
        JSON.stringify({
          event: 'inbox_reply_state_update_failed',
          draftId,
          error: dbErr instanceof Error ? dbErr.message : String(dbErr),
        })
      );
    }

    return { replySent: true };
  } catch (sendErr) {
    const errorMsg = sendErr instanceof Error ? sendErr.message : String(sendErr);
    if (isPlanRestrictedEmailError(sendErr)) {
      console.warn(
        JSON.stringify({
          event: 'inbox_reply_plan_restricted',
          code: 'E_RECIPIENT_PLAN_RESTRICTED',
          draftId,
          error: errorMsg,
        })
      );
    } else {
      console.error(
        JSON.stringify({
          event: 'inbox_reply_send_failed',
          draftId,
          error: errorMsg,
        })
      );
    }

    const failedAt = new Date().toISOString();
    try {
      await env.DB.prepare(
        `UPDATE inbox_drafts
         SET reply_error = ?, updated_at = ?
         WHERE id = ?`
      )
        .bind(errorMsg.slice(0, 500), failedAt, draftId)
        .run();
    } catch {
      // Never lose capture due to reply error persistence failure
    }

    return { replySent: false, replyError: errorMsg };
  }
}

async function readStreamBytes(stream: ReadableStream<Uint8Array>, maxBytes = 20 * 1024 * 1024): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
    }
  }

  const combined = new Uint8Array(total > maxBytes ? maxBytes : total);
  let offset = 0;
  for (const chunk of chunks) {
    const remaining = combined.byteLength - offset;
    if (remaining <= 0) break;
    const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
    combined.set(slice, offset);
    offset += slice.byteLength;
  }
  return combined;
}

export async function processInboundEmail(
  params: {
    from: string;
    rawBytes: Uint8Array;
    headerSubject?: string;
    headerMessageId?: string;
  },
  env: InboxWorkerEnv,
  fetchImpl?: typeof fetch
): Promise<ProcessInboundEmailResult> {
  let parsed: ParsedMimeEmail | null = null;
  let parseError: string | null = null;

  try {
    parsed = parseMimeEmail(params.rawBytes);
  } catch (err) {
    parseError = err instanceof Error ? err.message : String(err);
  }

  const subject = (params.headerSubject?.trim() || parsed?.subject || '(No Subject)').slice(0, 300);
  const messageId = params.headerMessageId?.trim() || parsed?.messageId?.trim() || null;
  const messageDedupeKey = await computeMessageDedupeKey(messageId, params.rawBytes);

  const existing = await findExistingDraftForMessage(env.DB, messageDedupeKey, messageId);
  if (existing && existing.reply_sent_at) {
    console.log(
      JSON.stringify({
        event: 'inbox_duplicate_redelivery',
        draftId: existing.id,
        replyAlreadySent: true,
      })
    );
    return {
      draftId: existing.id,
      extracted: parseStoredExtracted(existing.extracted_json),
      ...(existing.extraction_error ? { error: existing.extraction_error } : {}),
      replySent: false,
      replySkippedReason: 'already_sent',
      duplicate: true,
    };
  }

  if (existing && existing.status === 'needs_review') {
    const storedExtracted = parseStoredExtracted(existing.extracted_json);
    const storedError = existing.extraction_error;
    const attachmentCount = parseStoredAttachmentCount(existing.attachments_json);
    const replyOutcome = await sendConfirmationReply({
      draftId: existing.id,
      senderAddress: params.from,
      originalSubject: existing.subject || subject,
      extracted: storedExtracted,
      extractionError: storedError,
      attachmentCount,
      env,
    });
    return {
      draftId: existing.id,
      extracted: storedExtracted,
      ...(storedError ? { error: storedError } : {}),
      ...replyOutcome,
      duplicate: true,
    };
  }

  const draftId = crypto.randomUUID();
  const now = new Date().toISOString();
  const rawTextExcerpt = parsed ? parsed.textBody.slice(0, 4000) : '';

  // Save qualifying attachments (PDF / images) to R2 under inbox/<draftId>/...
  const savedAttachments: InboxDraftAttachment[] = [];
  const inlineFiles: GeminiInlineFile[] = [];

  if (parsed) {
    for (let i = 0; i < parsed.attachments.length; i++) {
      const att = parsed.attachments[i];
      const r2Key = `inbox/${draftId}/${i}_${att.filename}`;
      await env.VAULT.put(r2Key, att.data, {
        httpMetadata: { contentType: att.mimeType },
        customMetadata: { draftId, filename: att.filename },
      });
      savedAttachments.push({
        filename: att.filename,
        mimeType: att.mimeType,
        sizeBytes: att.data.byteLength,
        r2Key,
        kind: 'receipt',
      });
      if (
        inlineFiles.length < 2 &&
        (att.mimeType === 'application/pdf' || att.mimeType.startsWith('image/'))
      ) {
        inlineFiles.push({ mimeType: att.mimeType, data: att.data });
      }
    }
  }

  let extracted: ExtractedPurchase | null = null;
  let extractionError: string | null = null;

  if (parseError) {
    extractionError = `Failed to parse email: ${parseError}`;
  } else {
    const apiKey = env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      extractionError = 'GEMINI_API_KEY is not configured on the inbox Worker.';
    } else if (!parsed?.textBody.trim() && inlineFiles.length === 0) {
      extractionError = 'Email contained no readable text or receipt attachments.';
    } else {
      const combinedText = `From: ${params.from}\nSubject: ${subject}\n\n${parsed?.textBody ?? ''}`;
      try {
        const result = await callGeminiExtraction({
          apiKey,
          model: env.GEMINI_MODEL,
          mode: 'purchase',
          text: combinedText,
          inlineFiles,
          fetchImpl,
        });
        if (result.ok) {
          extracted = result.data as ExtractedPurchase;
          if (extracted.lineItems.length === 0) {
            extractionError = 'No purchased items could be extracted from this email.';
          }
        } else {
          extractionError = result.error;
        }
      } catch (err) {
        extractionError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  await env.DB.prepare(
    `INSERT INTO inbox_drafts (
      id, status, from_address, subject, received_at, message_id,
      raw_text_excerpt, extracted_json, attachments_json, extraction_error,
      created_item_ids_json, created_at, updated_at, message_dedupe_key
    ) VALUES (?, 'needs_review', ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`
  )
    .bind(
      draftId,
      params.from,
      subject,
      now,
      messageId,
      rawTextExcerpt,
      extracted ? JSON.stringify(extracted) : null,
      JSON.stringify(savedAttachments),
      extractionError,
      now,
      now,
      messageDedupeKey
    )
    .run();

  const replyOutcome = await sendConfirmationReply({
    draftId,
    senderAddress: params.from,
    originalSubject: subject,
    extracted,
    extractionError,
    attachmentCount: savedAttachments.length,
    env,
  });

  return {
    draftId,
    extracted,
    ...(extractionError ? { error: extractionError } : {}),
    ...replyOutcome,
  };
}

export default {
  async email(
    message: ForwardableEmailMessage,
    env: InboxWorkerEnv,
    _ctx: ExecutionContext
  ): Promise<void> {
    if (!isSenderAllowed(message.from, env.INBOX_ALLOWED_SENDERS)) {
      console.warn(
        JSON.stringify({ event: 'inbox_rejected_sender', from: message.from })
      );
      message.setReject('Unauthorized sender');
      return;
    }

    try {
      const rawBytes = await readStreamBytes(message.raw);
      const result = await processInboundEmail(
        {
          from: message.from,
          rawBytes,
          headerSubject: message.headers.get('subject') ?? undefined,
          headerMessageId: message.headers.get('message-id') ?? undefined,
        },
        env
      );
      console.log(
        JSON.stringify({
          event: 'inbox_draft_created',
          draftId: result.draftId,
          extractedItems: result.extracted?.lineItems.length ?? 0,
          hasError: Boolean(result.error),
          replySent: result.replySent,
          replySkippedReason: result.replySkippedReason,
          hasReplyError: Boolean(result.replyError),
          duplicate: Boolean(result.duplicate),
        })
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'inbox_processing_error',
          error: err instanceof Error ? err.message : String(err),
        })
      );
      throw err;
    }
  },
};
