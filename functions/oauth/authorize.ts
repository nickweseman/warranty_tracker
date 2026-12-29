import type { PagesFunction } from '@cloudflare/workers-types';
import type { McpScope } from '../../shared/schemas';
import type { Env } from '../_lib/env';
import { nowIso } from '../_lib/http';
import {
  AUTH_CODE_TTL_MS,
  createCsrfToken,
  getMcpResourceUrl,
  getPublicBaseUrl,
  isValidRedirectUri,
  parseValidScopes,
  randomToken,
  sha256Hex,
  verifyCsrfToken,
} from '../_lib/mcpAuth';

const CSRF_COOKIE_NAME = 'wt_oauth_csrf';

interface OAuthClientRow {
  client_id: string;
  client_name: string;
  redirect_uris_json: string;
  scope: string;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function htmlResponse(html: string, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*",
      ...extraHeaders,
    },
  });
}

function renderErrorPage(title: string, message: string, status = 400): Response {
  return htmlResponse(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Warranty Tracker MCP</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1rem; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; max-width: 480px; width: 100%; padding: 1.5rem; }
    h1 { margin: 0 0 0.75rem; font-size: 1.25rem; color: #f87171; }
    p { margin: 0; line-height: 1.5; color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`,
    status
  );
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

async function resolveClient(
  env: Env,
  clientId: string,
  redirectUri: string
): Promise<{ ok: true; clientName: string } | { ok: false; error: string }> {
  // 1. Check static fallback client
  const staticId = env.OAUTH_STATIC_CLIENT_ID?.trim();
  if (staticId && clientId === staticId) {
    if (!isValidRedirectUri(redirectUri)) {
      return { ok: false, error: 'Invalid redirect_uri for static client.' };
    }
    return { ok: true, clientName: 'Configured MCP Client' };
  }

  // 2. Check dynamically registered client in D1
  const row = await env.DB.prepare(
    'SELECT client_id, client_name, redirect_uris_json, scope FROM oauth_clients WHERE client_id = ?'
  )
    .bind(clientId)
    .first<OAuthClientRow>();

  if (!row) {
    return { ok: false, error: 'Unknown client_id.' };
  }

  let allowedUris: string[] = [];
  try {
    const parsed = JSON.parse(row.redirect_uris_json);
    if (Array.isArray(parsed)) {
      allowedUris = parsed.filter((u): u is string => typeof u === 'string');
    }
  } catch {
    allowedUris = [];
  }

  if (!allowedUris.includes(redirectUri)) {
    return { ok: false, error: 'redirect_uri does not match registered client redirect URIs.' };
  }

  return { ok: true, clientName: row.client_name };
}

function validateAuthorizeParams(params: {
  responseType: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}): string | null {
  if (params.responseType !== 'code') {
    return 'Unsupported response_type. Only "code" is supported.';
  }
  if (!params.clientId) {
    return 'Missing client_id parameter.';
  }
  if (!params.redirectUri || !isValidRedirectUri(params.redirectUri)) {
    return 'Missing or invalid redirect_uri parameter.';
  }
  if (!params.codeChallenge || params.codeChallenge.length < 43) {
    return 'PKCE code_challenge is required.';
  }
  if (params.codeChallengeMethod !== 'S256') {
    return 'PKCE code_challenge_method must be "S256" (plain/missing PKCE is rejected).';
  }
  return null;
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const signingSecret = env.OAUTH_SIGNING_SECRET?.trim();
  if (!signingSecret) {
    return renderErrorPage(
      'OAuth Not Configured',
      'OAUTH_SIGNING_SECRET is not set on the server.',
      503
    );
  }

  const url = new URL(request.url);
  const responseType = url.searchParams.get('response_type') ?? '';
  const clientId = (url.searchParams.get('client_id') ?? '').trim();
  const redirectUri = (url.searchParams.get('redirect_uri') ?? '').trim();
  const state = url.searchParams.get('state') ?? '';
  const codeChallenge = (url.searchParams.get('code_challenge') ?? '').trim();
  const codeChallengeMethod = (url.searchParams.get('code_challenge_method') ?? '').trim();
  const requestedScope = url.searchParams.get('scope') ?? 'warranty:read';
  const resource = (url.searchParams.get('resource') ?? getMcpResourceUrl(env, request)).trim();

  const paramErr = validateAuthorizeParams({
    responseType,
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
  });
  if (paramErr) {
    return renderErrorPage('Invalid Authorization Request', paramErr, 400);
  }

  const clientCheck = await resolveClient(env, clientId, redirectUri);
  if (!clientCheck.ok) {
    return renderErrorPage('Invalid Client', clientCheck.error, 400);
  }

  const requestedScopes = parseValidScopes(requestedScope);
  const writeRequested = requestedScopes.includes('warranty:write');
  const csrfToken = await createCsrfToken(signingSecret, {
    clientId,
    redirectUri,
    codeChallenge,
  });

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Approve Warranty Tracker MCP</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1rem; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; max-width: 520px; width: 100%; padding: 1.75rem; box-shadow: 0 20px 40px rgba(0,0,0,0.35); }
    h1 { margin: 0 0 0.5rem; font-size: 1.35rem; color: #f8fafc; }
    .sub { margin: 0 0 1.25rem; color: #94a3b8; font-size: 0.92rem; }
    .meta { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 0.75rem 1rem; margin-bottom: 1.25rem; font-size: 0.85rem; word-break: break-all; }
    .meta div { margin: 0.25rem 0; }
    .meta strong { color: #cbd5e1; }
    .scopes { margin: 1rem 0 1.5rem; display: flex; flex-direction: column; gap: 0.75rem; }
    label.scope { display: flex; gap: 0.75rem; align-items: flex-start; background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 0.85rem; cursor: pointer; }
    label.scope.write { border-color: #7c2d12; }
    input[type="checkbox"] { margin-top: 0.2rem; width: 1rem; height: 1rem; }
    .scope-title { font-weight: 600; color: #f8fafc; display: block; }
    .scope-desc { font-size: 0.85rem; color: #94a3b8; display: block; margin-top: 0.15rem; }
    .actions { display: flex; gap: 0.75rem; justify-content: flex-end; }
    button { padding: 0.65rem 1.2rem; border-radius: 8px; font-weight: 600; font-size: 0.95rem; cursor: pointer; border: 1px solid transparent; }
    .btn-deny { background: #334155; color: #e2e8f0; }
    .btn-approve { background: #2563eb; color: #ffffff; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Approve Warranty Tracker MCP</h1>
    <p class="sub"><strong>${escapeHtml(clientCheck.clientName)}</strong> wants to connect to your Warranty Tracker MCP server.</p>
    <div class="meta">
      <div><strong>Client ID:</strong> ${escapeHtml(clientId)}</div>
      <div><strong>Redirect URI:</strong> ${escapeHtml(redirectUri)}</div>
      <div><strong>Resource:</strong> ${escapeHtml(resource)}</div>
    </div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}" />
      <input type="hidden" name="response_type" value="${escapeHtml(responseType)}" />
      <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}" />
      <input type="hidden" name="resource" value="${escapeHtml(resource)}" />
      <div class="scopes">
        <label class="scope">
          <input type="checkbox" name="scope" value="warranty:read" checked />
          <span>
            <span class="scope-title">Read Vault &amp; Claim Packets (<code>warranty:read</code>)</span>
            <span class="scope-desc">List/search items, inspect coverage timelines &amp; readiness, view presets, and generate LLM Claim Packets.</span>
          </span>
        </label>
        <label class="scope write">
          <input type="checkbox" name="scope" value="warranty:write" />
          <span>
            <span class="scope-title">Create &amp; Update Items (<code>warranty:write</code>)${writeRequested ? ' — Requested' : ' — Optional'}</span>
            <span class="scope-desc">Allow creating items and running lifecycle actions (dismiss return, snooze, start return, open claim, confirm refund). Unchecked by default; check only if you want write access.</span>
          </span>
        </label>
      </div>
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="btn-deny">Deny</button>
        <button type="submit" name="decision" value="approve" class="btn-approve">Approve Access</button>
      </div>
    </form>
  </div>
</body>
</html>`;

  const cookieAttrs = [
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=600',
  ];
  if (url.protocol === 'https:') {
    cookieAttrs.push('Secure');
  }

  return htmlResponse(html, 200, {
    'set-cookie': cookieAttrs.join('; '),
  });
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const signingSecret = env.OAUTH_SIGNING_SECRET?.trim();
  if (!signingSecret) {
    return renderErrorPage(
      'OAuth Not Configured',
      'OAUTH_SIGNING_SECRET is not set on the server.',
      503
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return renderErrorPage('Invalid Submission', 'Could not parse form submission.', 400);
  }

  const responseType = String(form.get('response_type') ?? '');
  const clientId = String(form.get('client_id') ?? '').trim();
  const redirectUri = String(form.get('redirect_uri') ?? '').trim();
  const state = String(form.get('state') ?? '');
  const codeChallenge = String(form.get('code_challenge') ?? '').trim();
  const codeChallengeMethod = String(form.get('code_challenge_method') ?? '').trim();
  const resource = String(form.get('resource') ?? getMcpResourceUrl(env, request)).trim();
  const decision = String(form.get('decision') ?? 'deny');

  // Verify same-origin browser headers when present
  const originHeader = request.headers.get('origin')?.trim();
  const expectedOrigins = new Set([
    getPublicBaseUrl(env, request),
    new URL(request.url).origin.replace(/\/+$/, ''),
  ]);
  if (originHeader && !expectedOrigins.has(originHeader.replace(/\/+$/, ''))) {
    return renderErrorPage(
      'Invalid Origin',
      'Cross-origin form submission rejected. Please restart the authorization flow.',
      403
    );
  }
  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return renderErrorPage(
      'Invalid Request',
      'Cross-site form submission rejected. Please restart the authorization flow.',
      403
    );
  }

  // Verify signed, expiring, parameter-bound CSRF token (and match cookie if present)
  const formCsrf = String(form.get('csrf_token') ?? '');
  const cookieCsrf = readCookie(request, CSRF_COOKIE_NAME);
  const csrfValid =
    Boolean(formCsrf) &&
    (await verifyCsrfToken(formCsrf, signingSecret, {
      clientId,
      redirectUri,
      codeChallenge,
    }));
  if (!csrfValid || (cookieCsrf !== null && cookieCsrf !== formCsrf)) {
    return renderErrorPage(
      'Session Expired',
      'CSRF verification failed. Please restart the authorization flow.',
      403
    );
  }

  const paramErr = validateAuthorizeParams({
    responseType,
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
  });
  if (paramErr) {
    return renderErrorPage('Invalid Authorization Request', paramErr, 400);
  }

  const clientCheck = await resolveClient(env, clientId, redirectUri);
  if (!clientCheck.ok) {
    return renderErrorPage('Invalid Client', clientCheck.error, 400);
  }

  const target = new URL(redirectUri);
  if (decision !== 'approve') {
    target.searchParams.set('error', 'access_denied');
    target.searchParams.set('error_description', 'User denied access');
    if (state) target.searchParams.set('state', state);
    return Response.redirect(target.toString(), 302);
  }

  const rawSelected = form
    .getAll('scope')
    .map((v) => String(v).trim())
    .filter((s): s is McpScope => s === 'warranty:read' || s === 'warranty:write');
  const grantedScopes: McpScope[] =
    rawSelected.length > 0 ? Array.from(new Set(rawSelected)) : ['warranty:read'];

  const code = `wt_code_${randomToken(32)}`;
  const codeHash = await sha256Hex(code);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS).toISOString();

  await env.DB.prepare(
    `INSERT INTO oauth_codes (
      code_hash, client_id, redirect_uri, code_challenge,
      code_challenge_method, scope, resource, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      codeHash,
      clientId,
      redirectUri,
      codeChallenge,
      'S256',
      grantedScopes.join(' '),
      resource || getMcpResourceUrl(env, request),
      expiresAt,
      now
    )
    .run();

  target.searchParams.set('code', code);
  if (state) target.searchParams.set('state', state);

  return new Response(null, {
    status: 302,
    headers: {
      location: target.toString(),
      'cache-control': 'no-store',
      'set-cookie': `${CSRF_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    },
  });
};
