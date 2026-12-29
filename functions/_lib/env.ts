import type { D1Database, PagesFunction, R2Bucket } from '@cloudflare/workers-types';

export interface Env {
  DB: D1Database;
  VAULT: R2Bucket;
  CF_PAGES_COMMIT_SHA?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  APP_BASE_URL?: string;
  MCP_BEARER_TOKEN_HASH?: string;
  OAUTH_SIGNING_SECRET?: string;
  OAUTH_STATIC_CLIENT_ID?: string;
  OAUTH_STATIC_CLIENT_SECRET_HASH?: string;
}

export type AppPagesFunction<Params extends string = any> = PagesFunction<Env, Params>;
