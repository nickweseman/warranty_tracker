import type { AppPagesFunction } from '../_lib/env';
import { json } from '../_lib/http';

export const onRequestGet: AppPagesFunction = async ({ env }) => {
  let dbStatus: 'ok' | 'error' = 'error';
  let dbError: string | undefined;

  try {
    if (!env.DB) {
      dbError = 'DB binding missing';
    } else {
      const result = await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
      dbStatus = result?.ok === 1 ? 'ok' : 'error';
    }
  } catch (err) {
    dbError = err instanceof Error ? err.message : 'Database check failed';
  }

  const r2Status: 'ok' | 'missing' = env.VAULT ? 'ok' : 'missing';
  const ok = dbStatus === 'ok' && r2Status === 'ok';

  return json(
    {
      ok,
      db: dbStatus,
      ...(dbError ? { dbError } : {}),
      r2: r2Status,
      buildSha: env.CF_PAGES_COMMIT_SHA?.slice(0, 7) ?? 'local',
      timestamp: new Date().toISOString(),
    },
    ok ? 200 : 503
  );
};
