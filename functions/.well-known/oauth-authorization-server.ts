import type { PagesFunction } from '@cloudflare/workers-types';
import { MCP_SCOPES } from '../../shared/schemas';
import type { Env } from '../_lib/env';
import { json } from '../_lib/http';
import { getPublicBaseUrl } from '../_lib/mcpAuth';

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const baseUrl = getPublicBaseUrl(env, request);
  return json({
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/oauth/authorize`,
    token_endpoint: `${baseUrl}/oauth/token`,
    registration_endpoint: `${baseUrl}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [...MCP_SCOPES],
  });
};
