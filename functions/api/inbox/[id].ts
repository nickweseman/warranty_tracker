import type { PagesFunction } from '@cloudflare/workers-types';
import { mapInboxDraftRow, type InboxDraftRow } from '../../_lib/dbMappers';
import type { Env } from '../../_lib/env';
import { errorJson, json, nowIso } from '../../_lib/http';

export const onRequestDelete: PagesFunction<Env> = async ({ env, params }) => {
  const id = String(params.id ?? '');
  try {
    const row = await env.DB.prepare('SELECT * FROM inbox_drafts WHERE id = ?')
      .bind(id)
      .first<InboxDraftRow>();
    if (!row) return errorJson('Inbox draft not found', 404);

    const draft = mapInboxDraftRow(row);
    for (const att of draft.attachments) {
      await env.VAULT.delete(att.r2Key).catch(() => {});
    }

    const now = nowIso();
    await env.DB.prepare(
      "UPDATE inbox_drafts SET status = 'discarded', attachments_json = '[]', updated_at = ? WHERE id = ?"
    )
      .bind(now, id)
      .run();

    return json({ discarded: true, id });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to discard inbox draft', 500);
  }
};
