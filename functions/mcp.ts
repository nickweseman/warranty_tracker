import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from './_lib/env';
import { json } from './_lib/http';
import { authenticateMcpRequest } from './_lib/mcpAuth';
import { handleMcpJsonRpc, type JsonRpcRequest } from './_lib/mcpServer';

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const authResult = await authenticateMcpRequest(request, env);
  if (!authResult.ok) {
    return authResult.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON' },
      },
      400
    );
  }

  if (Array.isArray(body)) {
    const responses = [];
    for (const entry of body) {
      if (!entry || typeof entry !== 'object' || typeof (entry as JsonRpcRequest).method !== 'string') {
        responses.push({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request' },
        });
        continue;
      }
      const res = await handleMcpJsonRpc(entry as JsonRpcRequest, env, authResult.auth);
      if (res !== null) responses.push(res);
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } });
    }
    return json(responses);
  }

  if (!body || typeof body !== 'object' || typeof (body as JsonRpcRequest).method !== 'string') {
    return json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request: method is required' },
      },
      400
    );
  }

  const response = await handleMcpJsonRpc(body as JsonRpcRequest, env, authResult.auth);
  if (response === null) {
    return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } });
  }
  return json(response);
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const authResult = await authenticateMcpRequest(request, env);
  if (!authResult.ok) {
    return authResult.response;
  }
  return new Response(JSON.stringify({ error: 'Use POST /mcp for JSON-RPC requests' }), {
    status: 405,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      allow: 'POST',
      'cache-control': 'no-store',
    },
  });
};
