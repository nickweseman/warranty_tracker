import type { PagesFunction } from '@cloudflare/workers-types';
import { mapInboxDraftRow, type InboxDraftRow } from '../../../../_lib/dbMappers';
import type { Env } from '../../../../_lib/env';
import { errorJson } from '../../../../_lib/http';

export const onRequestGet: PagesFunction<Env> = async ({ env, params }) => {
  const id = String(params.id ?? '');
  const idx = Number(params.index ?? -1);
  if (!Number.isInteger(idx) || idx < 0) {
    return errorJson('Invalid attachment index', 400);
  }

  const row = await env.DB.prepare('SELECT * FROM inbox_drafts WHERE id = ?')
    .bind(id)
    .first<InboxDraftRow>();
  if (!row) return errorJson('Inbox draft not found', 404);

  const draft = mapInboxDraftRow(row);
  const att = draft.attachments[idx];
  if (!att) return errorJson('Attachment not found', 404);

  const obj = await env.VAULT.get(att.r2Key);
  if (!obj) return errorJson('Attachment file missing in R2', 404);

  return new Response(obj.body, {
    status: 200,
    headers: {
      'content-type': att.mimeType,
      'content-disposition': `inline; filename="${att.filename.replace(/"/g, '')}"`,
      'cache-control': 'no-store',
    },
  });
};
