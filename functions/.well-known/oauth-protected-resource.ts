import type { PagesFunction } from '@cloudflare/workers-types';
import { MCP_SCOPES } from '../../shared/schemas';
import type { Env } from '../_lib/env';
import { json } from '../_lib/http';
import { getMcpResourceUrl, getPublicBaseUrl } from '../_lib/mcpAuth';

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const baseUrl = getPublicBaseUrl(env, request);
  return json({
    resource: getMcpResourceUrl(env, request),
    authorization_servers: [baseUrl],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ['header'],
  });
};
