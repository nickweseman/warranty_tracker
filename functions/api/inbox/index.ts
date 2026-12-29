import type { PagesFunction } from '@cloudflare/workers-types';
import { mapInboxDraftRow, type InboxDraftRow } from '../../_lib/dbMappers';
import type { Env } from '../../_lib/env';
import { errorJson, json } from '../../_lib/http';

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const url = new URL(request.url);
    const statusFilter = url.searchParams.get('status') ?? 'needs_review';

    const query =
      statusFilter === 'all'
        ? env.DB.prepare('SELECT * FROM inbox_drafts ORDER BY received_at DESC LIMIT 100')
        : env.DB.prepare(
            'SELECT * FROM inbox_drafts WHERE status = ? ORDER BY received_at DESC LIMIT 100'
          ).bind(statusFilter);

    const [draftsRes, countRow] = await Promise.all([
      query.all<InboxDraftRow>(),
      env.DB.prepare("SELECT COUNT(*) as total FROM inbox_drafts WHERE status = 'needs_review'")
        .first<{ total: number }>(),
    ]);

    return json({
      drafts: (draftsRes.results ?? []).map(mapInboxDraftRow),
      needsReviewCount: Number(countRow?.total ?? 0),
    });
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : 'Failed to list inbox drafts', 500);
  }
};
