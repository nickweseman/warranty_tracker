import type { PagesFunction } from '@cloudflare/workers-types';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  extractModeSchema,
  type ExtractMode,
} from '../../shared/schemas';
import {
  callGeminiExtraction,
  type GeminiInlineFile,
} from '../../shared/purchaseExtraction';
import type { Env } from '../_lib/env';
import { errorJson, json } from '../_lib/http';
import { resolveAttachmentMime, sanitizeFilename } from './items/[id]/attachments/index';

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

  let combinedText = text;
  const inlineFiles: GeminiInlineFile[] = [];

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
      combinedText = [combinedText, `Uploaded document (${safeName}):\n${fileText.slice(0, 60000)}`]
        .filter(Boolean)
        .join('\n\n');
    } else {
      const bytes = new Uint8Array(await file.arrayBuffer());
      inlineFiles.push({ mimeType, data: bytes });
    }
  }

  const result = await callGeminiExtraction({
    apiKey,
    model: env.GEMINI_MODEL,
    mode,
    text: combinedText,
    inlineFiles,
  });

  if (!result.ok) {
    return errorJson(result.error, result.status, result.details);
  }

  if (mode === 'serial') {
    return json({ mode: 'serial', serial: result.data, model: result.model });
  }
  return json({ mode: 'purchase', purchase: result.data, model: result.model });
};
