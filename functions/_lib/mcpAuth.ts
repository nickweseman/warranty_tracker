import { MCP_SCOPES, type McpScope } from '../../shared/schemas';
import type { Env } from './env';

const PBKDF2_PREFIX = 'pbkdf2_sha256';
const DEFAULT_PBKDF2_ITERATIONS = 100_000;
const ACCESS_TOKEN_TTL_SECONDS = 3600; // 1 hour
const REFRESH_TOKEN_TTL_DAYS = 30;
const AUTH_CODE_TTL_SECONDS = 300; // 5 minutes

export const ACCESS_TOKEN_EXPIRES_IN = ACCESS_TOKEN_TTL_SECONDS;
export const REFRESH_TOKEN_TTL_MS = REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
export const AUTH_CODE_TTL_MS = AUTH_CODE_TTL_SECONDS * 1000;

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(str: string): Uint8Array | null {
  try {
    const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const binary = atob(normalized + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function constantTimeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  return constantTimeEqual(enc.encode(a), enc.encode(b));
}

export async function sha256Bytes(input: string): Promise<Uint8Array> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256Bytes(input);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Base64Url(input: string): Promise<string> {
  return base64UrlEncode(await sha256Bytes(input));
}

export async function hashSecretPbkdf2(
  secret: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS
): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return `${PBKDF2_PREFIX}$${iterations}$${base64UrlEncode(salt)}$${base64UrlEncode(
    new Uint8Array(derived)
  )}`;
}

export async function verifySecretPbkdf2(secret: string, encodedHash: string): Promise<boolean> {
  const parts = encodedHash.trim().split('$');
  if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 100_000) {
    return false;
  }
  const salt = base64UrlDecode(parts[2]);
  const expected = base64UrlDecode(parts[3]);
  if (!salt || !expected || expected.length !== 32) return false;

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return constantTimeEqual(new Uint8Array(derived), expected);
}

export async function verifyPkceS256(codeVerifier: string, codeChallenge: string): Promise<boolean> {
  if (!codeVerifier || codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  const computed = await sha256Base64Url(codeVerifier);
  return constantTimeEqualString(computed, codeChallenge);
}

export interface AccessTokenClaims {
  iss: string;
  aud: string;
  sub: string;
  client_id: string;
  scope: string;
  family_id: string;
  jti: string;
  iat: number;
  exp: number;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function signJwtHs256(
  claims: AccessTokenClaims,
  signingSecret: string
): Promise<string> {
  const header = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  );
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)));
  const signingInput = `${header}.${payload}`;
  const key = await importHmacKey(signingSecret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function verifyJwtHs256(
  token: string,
  signingSecret: string,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<AccessTokenClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const sigBytes = base64UrlDecode(sigB64);
  if (!sigBytes) return null;

  const key = await importHmacKey(signingSecret);
  const signingInput = `${headerB64}.${payloadB64}`;
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    new TextEncoder().encode(signingInput)
  );
  if (!valid) return null;

  const headerBytes = base64UrlDecode(headerB64);
  const payloadBytes = base64UrlDecode(payloadB64);
  if (!headerBytes || !payloadBytes) return null;

  try {
    const header = JSON.parse(new TextDecoder().decode(headerBytes)) as { alg?: string };
    if (header.alg !== 'HS256') return null;
    const claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<AccessTokenClaims>;
    if (
      typeof claims.iss !== 'string' ||
      typeof claims.aud !== 'string' ||
      typeof claims.sub !== 'string' ||
      typeof claims.client_id !== 'string' ||
      typeof claims.scope !== 'string' ||
      typeof claims.family_id !== 'string' ||
      typeof claims.jti !== 'string' ||
      typeof claims.iat !== 'number' ||
      typeof claims.exp !== 'number'
    ) {
      return null;
    }
    if (claims.exp <= nowSec) return null;
    return claims as AccessTokenClaims;
  } catch {
    return null;
  }
}

export function getPublicBaseUrl(env: Env, request: Request): string {
  const configured = env.APP_BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  return new URL(request.url).origin.replace(/\/+$/, '');
}

export function getMcpResourceUrl(env: Env, request: Request): string {
  return `${getPublicBaseUrl(env, request)}/mcp`;
}

export function parseValidScopes(rawScope: string | undefined | null): McpScope[] {
  if (!rawScope) return ['warranty:read'];
  const tokens = rawScope
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid = tokens.filter((s): s is McpScope =>
    (MCP_SCOPES as readonly string[]).includes(s)
  );
  return valid.length > 0 ? Array.from(new Set(valid)) : ['warranty:read'];
}

export function isValidRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.hash) return false;
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface CsrfBinding {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
}

export async function createCsrfToken(
  signingSecret: string,
  binding: CsrfBinding,
  ttlSeconds = 600
): Promise<string> {
  const nonce = randomToken(16);
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const key = await importHmacKey(signingSecret);
  const msg = `csrf:${nonce}:${exp}:${binding.clientId}:${binding.redirectUri}:${binding.codeChallenge}`;
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return `${nonce}.${exp}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function verifyCsrfToken(
  token: string,
  signingSecret: string,
  binding: CsrfBinding,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [nonce, expStr, sigB64] = parts;
  const exp = Number(expStr);
  const sigBytes = base64UrlDecode(sigB64);
  if (!nonce || !Number.isInteger(exp) || exp <= nowSec || !sigBytes) return false;
  const key = await importHmacKey(signingSecret);
  const msg = `csrf:${nonce}:${exp}:${binding.clientId}:${binding.redirectUri}:${binding.codeChallenge}`;
  return crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(msg));
}

export interface McpAuthContext {
  authType: 'bearer' | 'oauth';
  subject: string;
  clientId?: string;
  scopes: McpScope[];
}

export type McpAuthResult =
  | { ok: true; auth: McpAuthContext }
  | { ok: false; response: Response };

export function unauthorizedMcpResponse(env: Env, request: Request, message = 'Unauthorized'): Response {
  const baseUrl = getPublicBaseUrl(env, request);
  return new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'www-authenticate': `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
    },
  });
}

export async function authenticateMcpRequest(
  request: Request,
  env: Env,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<McpAuthResult> {
  const authHeader = request.headers.get('authorization') ?? '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, response: unauthorizedMcpResponse(env, request, 'Missing bearer token') };
  }
  const token = match[1].trim();
  if (!token) {
    return { ok: false, response: unauthorizedMcpResponse(env, request, 'Empty bearer token') };
  }

  // 1. Static bearer token path (constant-time PBKDF2 verification)
  const bearerHash = env.MCP_BEARER_TOKEN_HASH?.trim();
  if (bearerHash && (await verifySecretPbkdf2(token, bearerHash))) {
    return {
      ok: true,
      auth: {
        authType: 'bearer',
        subject: 'owner',
        scopes: ['warranty:read', 'warranty:write'],
      },
    };
  }

  // 2. OAuth 2.1 JWT access token path
  const signingSecret = env.OAUTH_SIGNING_SECRET?.trim();
  if (signingSecret) {
    const claims = await verifyJwtHs256(token, signingSecret, nowSec);
    if (claims) {
      const baseUrl = getPublicBaseUrl(env, request);
      const expectedAud = `${baseUrl}/mcp`;
      if (claims.iss !== baseUrl || claims.aud !== expectedAud) {
        return {
          ok: false,
          response: unauthorizedMcpResponse(env, request, 'Invalid token issuer or audience'),
        };
      }

      // Check that the token's refresh family has not been revoked in D1
      const familyRow = await env.DB.prepare(
        'SELECT COUNT(*) as active_count FROM oauth_refresh_tokens WHERE family_id = ? AND revoked_at IS NULL'
      )
        .bind(claims.family_id)
        .first<{ active_count: number }>();

      if (!familyRow || Number(familyRow.active_count) === 0) {
        return {
          ok: false,
          response: unauthorizedMcpResponse(env, request, 'Token grant has been revoked'),
        };
      }

      const scopes = claims.scope
        .split(/\s+/)
        .filter((s): s is McpScope => (MCP_SCOPES as readonly string[]).includes(s));

      return {
        ok: true,
        auth: {
          authType: 'oauth',
          subject: claims.sub,
          clientId: claims.client_id,
          scopes,
        },
      };
    }
  }

  return { ok: false, response: unauthorizedMcpResponse(env, request, 'Invalid or expired token') };
}

export function hasScope(auth: McpAuthContext, required: McpScope): boolean {
  return auth.scopes.includes(required);
}
