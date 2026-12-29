import type { PagesFunction } from '@cloudflare/workers-types';
import { MCP_SCOPES } from '../../shared/schemas';
import type { Env } from '../_lib/env';
import { json, nowIso } from '../_lib/http';
import {
  hashSecretPbkdf2,
  isValidRedirectUri,
  parseValidScopes,
  randomToken,
} from '../_lib/mcpAuth';

const MAX_REGISTERED_CLIENTS = 50;
const DCR_RATE_LIMIT_MAX = 20;
const DCR_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour

function oauthError(error: string, description: string, status = 400): Response {
  return json({ error, error_description: description }, status);
}

interface RegisterBody {
  client_name?: unknown;
  redirect_uris?: unknown;
  grant_types?: unknown;
  response_types?: unknown;
  token_endpoint_auth_method?: unknown;
  scope?: unknown;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const clientIp =
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown';
  const rateKey = `dcr:${clientIp}`;
  const nowMs = Date.now();
  const now = nowIso();

  // Sliding-window rate limit in D1
  const rateRow = await env.DB.prepare(
    'SELECT count, window_start FROM oauth_rate_limits WHERE rate_key = ?'
  )
    .bind(rateKey)
    .first<{ count: number; window_start: string }>();

  if (rateRow) {
    const windowStartMs = Date.parse(rateRow.window_start);
    if (Number.isFinite(windowStartMs) && nowMs - windowStartMs < DCR_RATE_LIMIT_WINDOW_MS) {
      if (Number(rateRow.count) >= DCR_RATE_LIMIT_MAX) {
        return oauthError(
          'too_many_requests',
          'Dynamic client registration rate limit exceeded. Try again later.',
          429
        );
      }
      await env.DB.prepare('UPDATE oauth_rate_limits SET count = count + 1 WHERE rate_key = ?')
        .bind(rateKey)
        .run();
    } else {
      await env.DB.prepare(
        'UPDATE oauth_rate_limits SET count = 1, window_start = ? WHERE rate_key = ?'
      )
        .bind(now, rateKey)
        .run();
    }
  } else {
    await env.DB.prepare(
      'INSERT INTO oauth_rate_limits (rate_key, count, window_start) VALUES (?, 1, ?)'
    )
      .bind(rateKey, now)
      .run();
  }

  // Cap total registered clients
  const countRow = await env.DB.prepare('SELECT COUNT(*) as total FROM oauth_clients').first<{
    total: number;
  }>();
  if (Number(countRow?.total ?? 0) >= MAX_REGISTERED_CLIENTS) {
    return oauthError(
      'invalid_client_metadata',
      'Maximum number of registered OAuth clients reached',
      429
    );
  }

  let body: RegisterBody;
  try {
    body = (await request.json()) as RegisterBody;
  } catch {
    return oauthError('invalid_client_metadata', 'Invalid JSON body', 400);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return oauthError('invalid_client_metadata', 'Request body must be a JSON object', 400);
  }

  const rawRedirectUris = body.redirect_uris;
  if (!Array.isArray(rawRedirectUris) || rawRedirectUris.length === 0 || rawRedirectUris.length > 10) {
    return oauthError(
      'invalid_redirect_uri',
      'redirect_uris must be a non-empty array (max 10 URIs)',
      400
    );
  }

  const redirectUris: string[] = [];
  for (const uri of rawRedirectUris) {
    if (typeof uri !== 'string' || !isValidRedirectUri(uri.trim())) {
      return oauthError(
        'invalid_redirect_uri',
        'Every redirect_uri must be a valid https:// or http://localhost URI without fragment',
        400
      );
    }
    redirectUris.push(uri.trim());
  }

  const clientName =
    typeof body.client_name === 'string' && body.client_name.trim().length > 0
      ? body.client_name.trim().slice(0, 120)
      : 'MCP Client';

  const authMethodRaw =
    typeof body.token_endpoint_auth_method === 'string'
      ? body.token_endpoint_auth_method.trim()
      : 'none';
  if (
    authMethodRaw !== 'none' &&
    authMethodRaw !== 'client_secret_post' &&
    authMethodRaw !== 'client_secret_basic'
  ) {
    return oauthError(
      'invalid_client_metadata',
      'Unsupported token_endpoint_auth_method (allowed: none, client_secret_post, client_secret_basic)',
      400
    );
  }

  const scopes =
    typeof body.scope === 'string' && body.scope.trim().length > 0
      ? parseValidScopes(body.scope)
      : [...MCP_SCOPES];

  const clientId = `wt_client_${randomToken(16)}`;
  let clientSecret: string | undefined;
  let clientSecretHash: string | null = null;
  if (authMethodRaw !== 'none') {
    clientSecret = `wt_secret_${randomToken(24)}`;
    clientSecretHash = await hashSecretPbkdf2(clientSecret);
  }

  const grantTypes = ['authorization_code', 'refresh_token'];
  const responseTypes = ['code'];
  const scopeStr = scopes.join(' ');

  await env.DB.prepare(
    `INSERT INTO oauth_clients (
      client_id, client_name, redirect_uris_json, client_secret_hash,
      token_endpoint_auth_method, grant_types_json, response_types_json,
      scope, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      clientId,
      clientName,
      JSON.stringify(redirectUris),
      clientSecretHash,
      authMethodRaw,
      JSON.stringify(grantTypes),
      JSON.stringify(responseTypes),
      scopeStr,
      now
    )
    .run();

  const responsePayload: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: Math.floor(nowMs / 1000),
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: authMethodRaw,
    scope: scopeStr,
  };
  if (clientSecret) {
    responsePayload.client_secret = clientSecret;
    responsePayload.client_secret_expires_at = 0;
  }

  return json(responsePayload, 201);
};
