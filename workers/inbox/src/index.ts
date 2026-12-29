import type { D1Database, ExecutionContext, ForwardableEmailMessage, R2Bucket } from '@cloudflare/workers-types';
import { parseMimeEmail } from '../../../shared/mimeParser';
import { callGeminiExtraction, type GeminiInlineFile } from '../../../shared/purchaseExtraction';
import type { ExtractedPurchase, InboxDraftAttachment } from '../../../shared/schemas';

export interface InboxWorkerEnv {
  DB: D1Database;
  VAULT: R2Bucket;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  INBOX_ALLOWED_SENDERS?: string;
}

export function isSenderAllowed(fromAddress: string, allowlistRaw?: string): boolean {
  const trimmed = allowlistRaw?.trim();
  if (!trimmed) return true;
  const sender = fromAddress.trim().toLowerCase();
  const entries = trimmed
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return true;

  return entries.some((rule) => {
    if (rule.startsWith('@')) {
      return sender.endsWith(rule);
    }
    return sender === rule;
  });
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
): Promise<{ draftId: string; extracted: ExtractedPurchase | null; error?: string }> {
  const parsed = parseMimeEmail(params.rawBytes);
  const draftId = crypto.randomUUID();
  const now = new Date().toISOString();

  const subject = (params.headerSubject?.trim() || parsed.subject || '(No Subject)').slice(0, 300);
  const messageId = params.headerMessageId?.trim() || parsed.messageId || null;
  const rawTextExcerpt = parsed.textBody.slice(0, 4000);

  // Save qualifying attachments (PDF / images) to R2 under inbox/<draftId>/...
  const savedAttachments: InboxDraftAttachment[] = [];
  const inlineFiles: GeminiInlineFile[] = [];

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

  let extracted: ExtractedPurchase | null = null;
  let extractionError: string | null = null;

  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    extractionError = 'GEMINI_API_KEY is not configured on the inbox Worker.';
  } else {
    const combinedText = `From: ${params.from}\nSubject: ${subject}\n\n${parsed.textBody}`;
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
    } else {
      extractionError = result.error;
    }
  }

  await env.DB.prepare(
    `INSERT INTO inbox_drafts (
      id, status, from_address, subject, received_at, message_id,
      raw_text_excerpt, extracted_json, attachments_json, extraction_error,
      created_item_ids_json, created_at, updated_at
    ) VALUES (?, 'needs_review', ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`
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
      now
    )
    .run();

  return {
    draftId,
    extracted,
    ...(extractionError ? { error: extractionError } : {}),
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
