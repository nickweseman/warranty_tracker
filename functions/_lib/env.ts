import type { D1Database, PagesFunction, R2Bucket } from '@cloudflare/workers-types';

export interface Env {
  DB: D1Database;
  VAULT: R2Bucket;
  CF_PAGES_COMMIT_SHA?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export type AppPagesFunction<Params extends string = any> = PagesFunction<Env, Params>;
