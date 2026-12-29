import type { PagesFunction } from '@cloudflare/workers-types';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  extractModeSchema,
  extractedPurchaseSchema,
  extractedSerialSchema,
  type ExtractMode,
} from '../../shared/schemas';
import type { Env } from '../_lib/env';
import { errorJson, json } from '../_lib/http';
import { resolveAttachmentMime, sanitizeFilename } from './items/[id]/attachments/index';

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

const PURCHASE_PROMPT = `You are a structured data extractor for a personal warranty and receipt tracker.
Analyze the provided order confirmation email, invoice PDF, screenshot, or paper receipt photo.
Return ONLY a JSON object with this exact shape (omit or set null for unknown fields):
{
  "channel": "online" | "in_person",
  "merchantName": "string or null",
  "orderNumber": "string or null",
  "orderUrl": "https://... or null",
  "purchaseDate": "YYYY-MM-DD or null",
  "deliveryDate": "YYYY-MM-DD or null",
  "currency": "3-letter ISO currency code like USD",
  "cardLast4": "exactly 4 digits string or null (NEVER include full card numbers)",
  "subtotalUsd": number or null,
  "taxUsd": number or null,
  "totalUsd": number or null,
  "lineItems": [
    {
      "name": "concise item name",
      "brand": "string or null",
      "model": "model number/SKU or null",
      "serialNumber": "serial number if printed, else null",
      "category": "short category like Electronics, Appliance, Tools, Home, or null",
      "quantity": integer >= 1,
      "unitPriceUsd": number or null,
      "notes": "variant/color/size or warranty note, else null"
    }
  ]
}
Rules:
- Use "in_person" for paper store receipts and "online" for emailed/web orders.
- Dates MUST be YYYY-MM-DD (convert month names or MM/DD/YY accurately).
- NEVER output more than 4 digits for cardLast4. If a full card number appears, output null.
- Exclude shipping/tax/discount lines from lineItems; include only actual purchased products/plans.
- If the receipt has only one product or unclear line items, still return at least one item in lineItems when a product is identifiable.`;

const SERIAL_PROMPT = `You are a structured OCR extractor for product box labels and device serial number stickers.
Analyze the provided photo and extract product identification details.
Return ONLY a JSON object with this exact shape (set null for any field not clearly visible):
{
  "brand": "manufacturer or brand name or null",
  "model": "model number / M/N / P/N or null",
  "serialNumber": "exact serial number / S/N / IMEI / Service Tag or null",
  "notes": "any helpful extra label info (e.g. manufacture date, revision, FCC ID) or null"
}
Rules:
- Preserve exact uppercase/lowercase and hyphens in serial numbers and model numbers.
- Do not guess unreadable characters; omit or set null if not visible.`;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function sanitizeCardLast4(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined) return raw;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Never accept a raw string containing 5+ digits (guards against accidental PAN leakage).
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (digitsOnly.length === 4) return digitsOnly;
  return undefined;
}

function coerceOptionalNumber(raw: unknown): number | null | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[$,\s]/g, '');
    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  return undefined;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return errorJson(
      'Gemini AI extraction is not configured. Set the GEMINI_API_KEY secret in Cloudflare Pages to enable AI capture.',
      503
    );
  }

  let mode: ExtractMode = 'purchase';
  let text = '';
  let file: File | null = null;

  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();

  try {
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const rawMode = formData.get('mode');
      if (rawMode !== null && typeof rawMode === 'string' && rawMode.trim().length > 0) {
        const parsedMode = extractModeSchema.safeParse(rawMode.trim());
        if (!parsedMode.success) {
          return errorJson('Invalid extraction mode (expected "purchase" or "serial")', 400);
        }
        mode = parsedMode.data;
      }
      const rawText = formData.get('text');
      if (typeof rawText === 'string') {
        text = rawText.trim();
      }
      const rawFile = formData.get('file');
      if (rawFile && typeof rawFile !== 'string') {
        file = rawFile as File;
      }
    } else if (contentType.includes('application/json')) {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.mode !== undefined) {
        const parsedMode = extractModeSchema.safeParse(body.mode);
        if (!parsedMode.success) {
          return errorJson('Invalid extraction mode (expected "purchase" or "serial")', 400);
        }
        mode = parsedMode.data;
      }
      if (typeof body.text === 'string') {
        text = body.text.trim();
      }
    } else {
      return errorJson('Expected multipart/form-data or application/json request body', 400);
    }
  } catch {
    return errorJson('Invalid request payload', 400);
  }

  if (!text && !file) {
    return errorJson('Provide email/receipt text and/or an uploaded file to extract', 400);
  }

  const parts: Array<Record<string, unknown>> = [
    { text: mode === 'serial' ? SERIAL_PROMPT : PURCHASE_PROMPT },
  ];

  if (text) {
    parts.push({ text: `User-provided text:\n${text.slice(0, 60000)}` });
  }

  if (file) {
    if (file.size <= 0) {
      return errorJson('Uploaded file is empty', 400);
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      return errorJson(
        `File exceeds maximum allowed size of ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB`,
        413
      );
    }
    const safeName = sanitizeFilename(file.name || 'upload');
    const mimeType = resolveAttachmentMime(file.type || '', safeName);
    if (!(ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(mimeType)) {
      return errorJson(
        `Unsupported file type "${mimeType}". Allowed: images (JPEG, PNG, WebP, HEIC), PDF, TXT, HTML.`,
        415
      );
    }

    if (mimeType === 'text/plain' || mimeType === 'text/html') {
      const fileText = await file.text();
      parts.push({ text: `Uploaded document (${safeName}):\n${fileText.slice(0, 60000)}` });
    } else {
      const bytes = await file.arrayBuffer();
      parts.push({
        inline_data: {
          mime_type: mimeType,
          data: arrayBufferToBase64(bytes),
        },
      });
    }
  }

  const model = env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  let geminiRes: Response;
  try {
    geminiRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      }),
    });
  } catch (err) {
    return errorJson(
      err instanceof Error ? `Gemini request failed: ${err.message}` : 'Gemini request failed',
      502
    );
  }

  let geminiBody: GeminiResponse;
  try {
    geminiBody = (await geminiRes.json()) as GeminiResponse;
  } catch {
    return errorJson(`Gemini returned non-JSON response (${geminiRes.status})`, 502);
  }

  if (!geminiRes.ok) {
    const msg = geminiBody.error?.message ?? `Gemini API error (${geminiRes.status})`;
    return errorJson(msg, geminiRes.status >= 500 ? 502 : 400);
  }

  const rawText = geminiBody.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    return errorJson('Gemini returned an empty extraction response', 502);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripJsonFences(rawText));
  } catch {
    return errorJson('Gemini returned malformed JSON; please retry or enter manually', 502);
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return errorJson('Gemini response was not a JSON object', 502);
  }

  const obj = parsedJson as Record<string, unknown>;

  if (mode === 'serial') {
    const validated = extractedSerialSchema.safeParse(obj);
    if (!validated.success) {
      return errorJson(
        'Extracted serial data failed validation',
        422,
        validated.error.flatten()
      );
    }
    return json({ mode: 'serial', serial: validated.data, model });
  }

  // Normalize purchase fields defensively before strict Zod validation.
  const rawItems = Array.isArray(obj.lineItems) ? obj.lineItems : [];
  const normalizedLineItems = rawItems
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      name: typeof entry.name === 'string' ? entry.name.trim() : '',
      brand: entry.brand ?? undefined,
      model: entry.model ?? undefined,
      serialNumber: entry.serialNumber ?? undefined,
      category: entry.category ?? undefined,
      quantity:
        typeof entry.quantity === 'number' && Number.isInteger(entry.quantity) && entry.quantity >= 1
          ? entry.quantity
          : 1,
      unitPriceUsd: coerceOptionalNumber(entry.unitPriceUsd),
      notes: entry.notes ?? undefined,
    }))
    .filter((entry) => entry.name.length > 0);

  const normalizedPurchase = {
    channel: obj.channel === 'in_person' ? 'in_person' : 'online',
    merchantName: obj.merchantName ?? undefined,
    orderNumber: obj.orderNumber ?? undefined,
    orderUrl: typeof obj.orderUrl === 'string' && /^https?:\/\//i.test(obj.orderUrl.trim())
      ? obj.orderUrl.trim()
      : undefined,
    purchaseDate: obj.purchaseDate ?? undefined,
    deliveryDate: obj.deliveryDate ?? undefined,
    currency: obj.currency ?? 'USD',
    cardLast4: sanitizeCardLast4(obj.cardLast4),
    subtotalUsd: coerceOptionalNumber(obj.subtotalUsd),
    taxUsd: coerceOptionalNumber(obj.taxUsd),
    totalUsd: coerceOptionalNumber(obj.totalUsd),
    lineItems: normalizedLineItems,
  };

  const validated = extractedPurchaseSchema.safeParse(normalizedPurchase);
  if (!validated.success) {
    return errorJson(
      'Extracted purchase data failed validation',
      422,
      validated.error.flatten()
    );
  }

  return json({ mode: 'purchase', purchase: validated.data, model });
};
