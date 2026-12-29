import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../_lib/env';
import { json, newId, nowIso } from '../_lib/http';
import {
  ACCESS_TOKEN_EXPIRES_IN,
  REFRESH_TOKEN_TTL_MS,
  getMcpResourceUrl,
  getPublicBaseUrl,
  randomToken,
  sha256Hex,
  signJwtHs256,
  verifyPkceS256,
  verifySecretPbkdf2,
} from '../_lib/mcpAuth';

interface OAuthClientRow {
  client_id: string;
  client_secret_hash: string | null;
  token_endpoint_auth_method: 'none' | 'client_secret_post' | 'client_secret_basic';
}

interface OAuthCodeRow {
  code_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  scope: string;
  resource: string;
  expires_at: string;
  used_at: string | null;
}

interface OAuthRefreshRow {
  token_hash: string;
  family_id: string;
  client_id: string;
  scope: string;
  resource: string;
  expires_at: string;
  rotated_at: string | null;
  revoked_at: string | null;
}

function tokenError(error: string, description: string, status = 400): Response {
  return json({ error, error_description: description }, status);
}

function parseBasicAuth(request: Request): { clientId?: string; clientSecret?: string } {
  const header = request.headers.get('authorization') ?? '';
  const match = header.match(/^Basic\s+(.+)$/i);
  if (!match) return {};
  try {
    const decoded = atob(match[1].trim());
    const idx = decoded.indexOf(':');
    if (idx < 0) return {};
    return {
      clientId: decodeURIComponent(decoded.slice(0, idx)),
      clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return {};
  }
}

async function parseTokenParams(request: Request): Promise<Record<string, string> | null> {
  const ct = (request.headers.get('content-type') ?? '').toLowerCase();
  try {
    if (ct.includes('application/json')) {
      const raw = (await request.json()) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    }
    const text = await request.text();
    const params = new URLSearchParams(text);
    const out: Record<string, string> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  } catch {
    return null;
  }
}

async function verifyClientCredentials(
  env: Env,
  clientId: string,
  clientSecret: string | undefined
): Promise<boolean> {
  const staticId = env.OAUTH_STATIC_CLIENT_ID?.trim();
  if (staticId && clientId === staticId) {
    const staticSecretHash = env.OAUTH_STATIC_CLIENT_SECRET_HASH?.trim();
    if (!staticSecretHash) return true;
    if (!clientSecret) return false;
    return verifySecretPbkdf2(clientSecret, staticSecretHash);
  }

  const row = await env.DB.prepare(
    'SELECT client_id, client_secret_hash, token_endpoint_auth_method FROM oauth_clients WHERE client_id = ?'
  )
    .bind(clientId)
    .first<OAuthClientRow>();

  if (!row) return false;
  if (row.token_endpoint_auth_method === 'none') return true;
  if (!row.client_secret_hash || !clientSecret) return false;
  return verifySecretPbkdf2(clientSecret, row.client_secret_hash);
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const signingSecret = env.OAUTH_SIGNING_SECRET?.trim();
  if (!signingSecret) {
    return tokenError('server_error', 'OAUTH_SIGNING_SECRET is not configured', 503);
  }

  const params = await parseTokenParams(request);
  if (!params) {
    return tokenError('invalid_request', 'Malformed token request body', 400);
  }

  const basic = parseBasicAuth(request);
  const clientId = (params.client_id ?? basic.clientId ?? '').trim();
  const clientSecret = params.client_secret ?? basic.clientSecret;
  const grantType = (params.grant_type ?? '').trim();

  if (!clientId) {
    return tokenError('invalid_client', 'Missing client_id', 401);
  }

  const clientOk = await verifyClientCredentials(env, clientId, clientSecret);
  if (!clientOk) {
    return tokenError('invalid_client', 'Client authentication failed', 401);
  }

  const now = nowIso();
  const nowSec = Math.floor(Date.now() / 1000);
  const baseUrl = getPublicBaseUrl(env, request);
  const expectedAud = getMcpResourceUrl(env, request);

  if (grantType === 'authorization_code') {
    const code = (params.code ?? '').trim();
    const redirectUri = (params.redirect_uri ?? '').trim();
    const codeVerifier = (params.code_verifier ?? '').trim();

    if (!code || !redirectUri || !codeVerifier) {
      return tokenError(
        'invalid_request',
        'code, redirect_uri, and code_verifier are required',
        400
      );
    }

    const codeHash = await sha256Hex(code);
    const codeRow = await env.DB.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?')
      .bind(codeHash)
      .first<OAuthCodeRow>();

    if (!codeRow) {
      return tokenError('invalid_grant', 'Authorization code not found', 400);
    }
    if (codeRow.used_at) {
      return tokenError('invalid_grant', 'Authorization code has already been used', 400);
    }
    if (Date.parse(codeRow.expires_at) <= Date.now()) {
      return tokenError('invalid_grant', 'Authorization code has expired', 400);
    }
    if (codeRow.client_id !== clientId || codeRow.redirect_uri !== redirectUri) {
      return tokenError('invalid_grant', 'Authorization code does not match client or redirect_uri', 400);
    }
    if (codeRow.code_challenge_method !== 'S256') {
      return tokenError('invalid_grant', 'Unsupported PKCE method', 400);
    }
    const pkceOk = await verifyPkceS256(codeVerifier, codeRow.code_challenge);
    if (!pkceOk) {
      return tokenError('invalid_grant', 'PKCE code_verifier verification failed', 400);
    }

    // Mark code as consumed (single-use)
    await env.DB.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?')
      .bind(now, codeHash)
      .run();

    const familyId = newId();
    const refreshToken = `wt_rt_${randomToken(32)}`;
    const refreshHash = await sha256Hex(refreshToken);
    const refreshExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString();

    await env.DB.prepare(
      `INSERT INTO oauth_refresh_tokens (
        token_hash, family_id, client_id, scope, resource, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(refreshHash, familyId, clientId, codeRow.scope, expectedAud, refreshExpiresAt, now)
      .run();

    await env.DB.prepare('UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?')
      .bind(now, clientId)
      .run();

    const accessToken = await signJwtHs256(
      {
        iss: baseUrl,
        aud: expectedAud,
        sub: 'owner',
        client_id: clientId,
        scope: codeRow.scope,
        family_id: familyId,
        jti: newId(),
        iat: nowSec,
        exp: nowSec + ACCESS_TOKEN_EXPIRES_IN,
      },
      signingSecret
    );

    return json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_EXPIRES_IN,
      refresh_token: refreshToken,
      scope: codeRow.scope,
    });
  }

  if (grantType === 'refresh_token') {
    const refreshToken = (params.refresh_token ?? '').trim();
    if (!refreshToken) {
      return tokenError('invalid_request', 'Missing refresh_token', 400);
    }

    const tokenHash = await sha256Hex(refreshToken);
    const row = await env.DB.prepare('SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?')
      .bind(tokenHash)
      .first<OAuthRefreshRow>();

    if (!row || row.client_id !== clientId) {
      return tokenError('invalid_grant', 'Invalid refresh token', 400);
    }

    // Reuse detection: if already rotated or revoked, revoke the ENTIRE token family immediately!
    if (row.rotated_at || row.revoked_at) {
      await env.DB.prepare(
        'UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?'
      )
        .bind(now, row.family_id)
        .run();
      return tokenError(
        'invalid_grant',
        'Refresh token reuse detected; token family has been revoked',
        400
      );
    }

    if (Date.parse(row.expires_at) <= Date.now()) {
      return tokenError('invalid_grant', 'Refresh token has expired', 400);
    }

    // Rotate refresh token
    const nextRefresh = `wt_rt_${randomToken(32)}`;
    const nextHash = await sha256Hex(nextRefresh);
    const nextExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString();

    await env.DB.prepare('UPDATE oauth_refresh_tokens SET rotated_at = ? WHERE token_hash = ?')
      .bind(now, tokenHash)
      .run();

    await env.DB.prepare(
      `INSERT INTO oauth_refresh_tokens (
        token_hash, family_id, client_id, scope, resource, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(nextHash, row.family_id, clientId, row.scope, expectedAud, nextExpiresAt, now)
      .run();

    const accessToken = await signJwtHs256(
      {
        iss: baseUrl,
        aud: expectedAud,
        sub: 'owner',
        client_id: clientId,
        scope: row.scope,
        family_id: row.family_id,
        jti: newId(),
        iat: nowSec,
        exp: nowSec + ACCESS_TOKEN_EXPIRES_IN,
      },
      signingSecret
    );

    return json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_EXPIRES_IN,
      refresh_token: nextRefresh,
      scope: row.scope,
    });
  }

  return tokenError(
    'unsupported_grant_type',
    'Supported grant_types: authorization_code, refresh_token',
    400
  );
};
