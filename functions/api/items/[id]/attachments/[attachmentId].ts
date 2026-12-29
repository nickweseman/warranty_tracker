import type { PagesFunction } from '@cloudflare/workers-types';
import type { AttachmentRow } from '../../../../_lib/dbMappers';
import type { Env } from '../../../../_lib/env';
import { errorJson, json } from '../../../../_lib/http';

export const onRequestGet: PagesFunction<Env> = async ({ request, env, params }) => {
  const itemId = String(params.id ?? '');
  const attachmentId = String(params.attachmentId ?? '');

  if (!env.VAULT) {
    return errorJson('R2 VAULT binding is not configured', 503);
  }

  try {
    const row = await env.DB.prepare(
      'SELECT * FROM attachments WHERE id = ? AND item_id = ?'
    )
      .bind(attachmentId, itemId)
      .first<AttachmentRow>();

    if (!row) return errorJson('Attachment not found', 404);

    const obj = await env.VAULT.get(row.r2_key);
    if (!obj) return errorJson('Attachment file not found in R2 storage', 404);

    const url = new URL(request.url);
    const asDownload = url.searchParams.get('download') === '1';
    const disposition = asDownload ? 'attachment' : 'inline';
    const safeHeaderName = row.filename.replace(/["\\\r\n]/g, '_');

    const headers = new Headers();
    headers.set('content-type', row.mime_type || 'application/octet-stream');
    headers.set('content-disposition', `${disposition}; filename="${safeHeaderName}"`);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('cache-control', 'private, no-store');

    const body = await obj.arrayBuffer();
    return new Response(body, { status: 200, headers });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to load attachment', 500);
  }
};

export const onRequestDelete: PagesFunction<Env> = async ({ env, params }) => {
  const itemId = String(params.id ?? '');
  const attachmentId = String(params.attachmentId ?? '');

  if (!env.VAULT) {
    return errorJson('R2 VAULT binding is not configured', 503);
  }

  try {
    const row = await env.DB.prepare(
      'SELECT * FROM attachments WHERE id = ? AND item_id = ?'
    )
      .bind(attachmentId, itemId)
      .first<AttachmentRow>();

    if (!row) return errorJson('Attachment not found', 404);

    await env.VAULT.delete(row.r2_key);
    await env.DB.prepare('DELETE FROM attachments WHERE id = ? AND item_id = ?')
      .bind(attachmentId, itemId)
      .run();

    return json({ deleted: true, id: attachmentId });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to delete attachment', 500);
  }
};
