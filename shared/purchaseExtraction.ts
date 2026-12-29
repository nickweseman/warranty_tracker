import {
  extractedPurchaseSchema,
  extractedSerialSchema,
  type ExtractedPurchase,
  type ExtractedSerial,
} from './schemas';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

export const PURCHASE_PROMPT = `You are a structured data extractor for a personal warranty and receipt tracker.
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

export const SERIAL_PROMPT = `You are a structured OCR extractor for product box labels and device serial number stickers.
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

export function arrayBufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function sanitizeCardLast4(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined) return raw;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Never accept a raw string containing 5+ digits (guards against accidental PAN leakage).
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (digitsOnly.length === 4) return digitsOnly;
  return undefined;
}

export function coerceOptionalNumber(raw: unknown): number | null | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[$,\s]/g, '');
    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  return undefined;
}

export function normalizeExtractedPurchase(obj: Record<string, unknown>): unknown {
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

  return {
    channel: obj.channel === 'in_person' ? 'in_person' : 'online',
    merchantName: obj.merchantName ?? undefined,
    orderNumber: obj.orderNumber ?? undefined,
    orderUrl:
      typeof obj.orderUrl === 'string' && /^https?:\/\//i.test(obj.orderUrl.trim())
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
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

export interface GeminiInlineFile {
  mimeType: string;
  data: Uint8Array;
}

export type GeminiExtractResult<T> =
  | { ok: true; data: T; model: string }
  | { ok: false; status: number; error: string; details?: unknown };

export async function callGeminiExtraction(params: {
  apiKey: string;
  model?: string;
  mode: 'purchase' | 'serial';
  text?: string;
  inlineFiles?: GeminiInlineFile[];
  fetchImpl?: typeof fetch;
}): Promise<GeminiExtractResult<ExtractedPurchase | ExtractedSerial>> {
  const model = params.model?.trim() || DEFAULT_GEMINI_MODEL;
  const parts: Array<Record<string, unknown>> = [
    { text: params.mode === 'serial' ? SERIAL_PROMPT : PURCHASE_PROMPT },
  ];

  if (params.text?.trim()) {
    parts.push({ text: `User-provided text:\n${params.text.trim().slice(0, 60000)}` });
  }

  for (const file of params.inlineFiles ?? []) {
    parts.push({
      inline_data: {
        mime_type: file.mimeType,
        data: arrayBufferToBase64(file.data),
      },
    });
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;
  const doFetch = params.fetchImpl ?? fetch;

  let geminiRes: Response;
  try {
    geminiRes = await doFetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': params.apiKey,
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
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? `Gemini request failed: ${err.message}` : 'Gemini request failed',
    };
  }

  let geminiBody: GeminiResponse;
  try {
    geminiBody = (await geminiRes.json()) as GeminiResponse;
  } catch {
    return {
      ok: false,
      status: 502,
      error: `Gemini returned non-JSON response (${geminiRes.status})`,
    };
  }

  if (!geminiRes.ok) {
    const msg = geminiBody.error?.message ?? `Gemini API error (${geminiRes.status})`;
    return {
      ok: false,
      status: geminiRes.status >= 500 ? 502 : 400,
      error: msg,
    };
  }

  const rawText = geminiBody.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    return { ok: false, status: 502, error: 'Gemini returned an empty extraction response' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripJsonFences(rawText));
  } catch {
    return {
      ok: false,
      status: 502,
      error: 'Gemini returned malformed JSON; please retry or enter manually',
    };
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return { ok: false, status: 502, error: 'Gemini response was not a JSON object' };
  }

  const obj = parsedJson as Record<string, unknown>;
  if (params.mode === 'serial') {
    const validated = extractedSerialSchema.safeParse(obj);
    if (!validated.success) {
      return {
        ok: false,
        status: 422,
        error: 'Extracted serial data failed validation',
        details: validated.error.flatten(),
      };
    }
    return { ok: true, data: validated.data, model };
  }

  const validated = extractedPurchaseSchema.safeParse(normalizeExtractedPurchase(obj));
  if (!validated.success) {
    return {
      ok: false,
      status: 422,
      error: 'Extracted purchase data failed validation',
      details: validated.error.flatten(),
    };
  }
  return { ok: true, data: validated.data, model };
}
