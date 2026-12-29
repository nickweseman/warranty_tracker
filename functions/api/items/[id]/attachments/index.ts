import type { PagesFunction } from '@cloudflare/workers-types';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  attachmentKindSchema,
} from '../../../../../shared/schemas';
import { mapAttachmentRow, type AttachmentRow } from '../../../../_lib/dbMappers';
import type { Env } from '../../../../_lib/env';
import { errorJson, json, newId, nowIso } from '../../../../_lib/http';

const EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.html': 'text/html',
  '.htm': 'text/html',
};

export function sanitizeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'file';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  const trimmed = cleaned.slice(0, 100);
  return trimmed.length > 0 ? trimmed : 'attachment';
}

export function resolveAttachmentMime(rawType: string, filename: string): string {
  const normalized = rawType.split(';')[0].trim().toLowerCase();
  if (
    normalized &&
    (ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(normalized)
  ) {
    return normalized;
  }
  const lower = filename.toLowerCase();
  for (const [ext, mime] of Object.entries(EXT_TO_MIME)) {
    if (lower.endsWith(ext)) return mime;
  }
  return normalized || 'application/octet-stream';
}

export const onRequestGet: PagesFunction<Env> = async ({ env, params }) => {
  const itemId = String(params.id ?? '');
  try {
    const existing = await env.DB.prepare('SELECT id FROM items WHERE id = ?')
      .bind(itemId)
      .first<{ id: string }>();
    if (!existing) return errorJson('Item not found', 404);

    const res = await env.DB.prepare(
      'SELECT * FROM attachments WHERE item_id = ? ORDER BY uploaded_at DESC'
    )
      .bind(itemId)
      .all<AttachmentRow>();

    return json({ attachments: (res.results ?? []).map(mapAttachmentRow) });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to list attachments', 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env, params }) => {
  const itemId = String(params.id ?? '');

  if (!env.VAULT) {
    return errorJson('R2 VAULT binding is not configured', 503);
  }

  try {
    const existing = await env.DB.prepare('SELECT id FROM items WHERE id = ?')
      .bind(itemId)
      .first<{ id: string }>();
    if (!existing) return errorJson('Item not found', 404);

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return errorJson('Expected multipart/form-data body with file and kind', 400);
    }

    const kindParsed = attachmentKindSchema.safeParse(formData.get('kind'));
    if (!kindParsed.success) {
      return errorJson('Invalid attachment kind', 400, kindParsed.error.flatten());
    }

    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string') {
      return errorJson('Missing file field in form data', 400);
    }

    const file = fileEntry as File;
    if (file.size <= 0) {
      return errorJson('Uploaded file is empty', 400);
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      return errorJson(
        `File exceeds maximum allowed size of ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB`,
        413
      );
    }

    const safeName = sanitizeFilename(file.name || 'attachment');
    const mimeType = resolveAttachmentMime(file.type || '', safeName);
    if (!(ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(mimeType)) {
      return errorJson(
        `Unsupported file type "${mimeType}". Allowed: images (JPEG, PNG, WebP, HEIC), PDF, TXT, HTML.`,
        415
      );
    }

    const attachmentId = newId();
    const uploadedAt = nowIso();
    const r2Key = `items/${itemId}/${attachmentId}-${safeName}`;
    const bytes = await file.arrayBuffer();

    await env.VAULT.put(r2Key, bytes, {
      httpMetadata: { contentType: mimeType },
      customMetadata: {
        itemId,
        attachmentId,
        kind: kindParsed.data,
        filename: safeName,
      },
    });

    await env.DB.prepare(
      `INSERT INTO attachments (
        id, item_id, kind, filename, mime_type, size_bytes, r2_key, uploaded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        attachmentId,
        itemId,
        kindParsed.data,
        safeName,
        mimeType,
        bytes.byteLength,
        r2Key,
        uploadedAt
      )
      .run();

    return json(
      {
        attachment: {
          id: attachmentId,
          itemId,
          kind: kindParsed.data,
          filename: safeName,
          mimeType,
          sizeBytes: bytes.byteLength,
          r2Key,
          uploadedAt,
        },
      },
      201
    );
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to upload attachment', 500);
  }
};
