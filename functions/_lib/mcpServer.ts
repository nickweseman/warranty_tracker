import {
  itemActionSchema,
  itemInputSchema,
  type CoverageLayer,
  type ItemWithDetails,
  type McpScope,
  type PaymentCard,
  type PlanTemplate,
  type RetailerPreset,
} from '../../shared/schemas';
import { generateClaimPacket } from '../../shared/claimPacket';
import { evaluateItemReadiness } from '../../shared/claimReadiness';
import {
  COVERAGE_KIND_LABELS,
  buildActionQueue,
  computeCoverageLayers,
  diffDays,
  getTodayChicagoIso,
} from '../../shared/coverageEngine';
import {
  mapAttachmentRow,
  mapCoverageLayerRow,
  mapItemRow,
  mapPaymentCardRow,
  mapPlanTemplateRow,
  mapRetailerPresetRow,
  type AttachmentRow,
  type CoverageLayerRow,
  type ItemRow,
  type PaymentCardRow,
  type PlanTemplateRow,
  type RetailerPresetRow,
} from './dbMappers';
import type { Env } from './env';
import { newId, nowIso } from './http';
import { hasScope, type McpAuthContext } from './mcpAuth';

export const MCP_PROTOCOL_VERSION = '2025-03-26';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface McpToolDefinition {
  name: string;
  description: string;
  requiredScope: McpScope;
  inputSchema: Record<string, unknown>;
}

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_items',
    description:
      'List tracked purchases with active coverage layers and days remaining. Supports filtering by status, channel, search query, or expiringWithinDays.',
    requiredScope: 'warranty:read',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [
            'active',
            'return_dismissed',
            'return_pending_refund',
            'claim_open',
            'returned',
            'replaced',
            'archived',
          ],
        },
        channel: { type: 'string', enum: ['online', 'in_person'] },
        query: { type: 'string', description: 'Case-insensitive substring match on name, brand, model, merchant, order #, or serial #' },
        expiringWithinDays: { type: 'number', description: 'Only include items with an active layer expiring within this many days' },
        limit: { type: 'number', description: 'Max items to return (default 50, max 200)' },
      },
    },
  },
  {
    name: 'get_item',
    description:
      'Get full details for a single tracked item, including coverage layers, claim-readiness checks, attachments list, active claim/return tracking, and linked card/retailer summary.',
    requiredScope: 'warranty:read',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string', description: 'The item ID' },
      },
      required: ['itemId'],
    },
  },
  {
    name: 'get_claim_packet',
    description:
      'Generate a complete, ready-to-use Markdown LLM Claim Packet for a tracked item and coverage layer (defaults to the earliest active coverage layer if layerId is omitted).',
    requiredScope: 'warranty:read',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string', description: 'The item ID' },
        layerId: { type: 'string', description: 'Optional specific coverage layer ID' },
      },
      required: ['itemId'],
    },
  },
  {
    name: 'get_action_queue',
    description:
      'Get the current Warranty Tracker Action Queue: Expiring <= 7d, Next 30d, Awaiting Refund (with >= 10d Refund Watchdog flag), Open Claims, and Missing Info.',
    requiredScope: 'warranty:read',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_presets',
    description:
      'List reusable Payment Card profiles (nickname, issuer, network, last 4 digits, benefit rules — never PAN), Retailer presets, and 3rd-Party Plan templates.',
    requiredScope: 'warranty:read',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'create_item',
    description:
      'Create a new tracked item in the Warranty Tracker vault. Optionally auto-computes stacked coverage layers from linked retailerPresetId / paymentCardId and manufacturerWarrantyMonths. Requires warranty:write scope.',
    requiredScope: 'warranty:write',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        brand: { type: 'string' },
        model: { type: 'string' },
        serialNumber: { type: 'string' },
        category: { type: 'string' },
        notes: { type: 'string' },
        channel: { type: 'string', enum: ['online', 'in_person'] },
        merchantName: { type: 'string' },
        retailerPresetId: { type: 'string' },
        orderNumber: { type: 'string' },
        purchaseDate: { type: 'string', description: 'YYYY-MM-DD' },
        deliveryDate: { type: 'string', description: 'YYYY-MM-DD' },
        subtotalUsd: { type: 'number' },
        taxUsd: { type: 'number' },
        totalUsd: { type: 'number' },
        currency: { type: 'string' },
        paymentCardId: { type: 'string' },
        orderUrl: { type: 'string' },
        autoComputeLayers: {
          type: 'boolean',
          description: 'When true (default if coverageLayers omitted), auto-computes return/manufacturer/card layers from presets',
        },
        manufacturerWarrantyMonths: {
          type: 'number',
          description: 'Used when autoComputeLayers is true (default 12)',
        },
        coverageLayers: { type: 'array', items: { type: 'object' } },
      },
      required: ['name', 'merchantName', 'purchaseDate'],
    },
  },
  {
    name: 'perform_item_action',
    description:
      'Perform a lifecycle action on an item (dismiss_return, restore_return, snooze_layer, mute_layer, start_return, confirm_refund, open_claim, update_claim, set_status). Requires warranty:write scope.',
    requiredScope: 'warranty:write',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string' },
        action: {
          type: 'string',
          enum: [
            'dismiss_return',
            'restore_return',
            'snooze_layer',
            'mute_layer',
            'start_return',
            'confirm_refund',
            'open_claim',
            'update_claim',
            'set_status',
          ],
        },
        layerId: { type: 'string' },
        snoozedUntil: { type: ['string', 'null'] },
        alertsMuted: { type: 'boolean' },
        refundExpectedUsd: { type: 'number' },
        refundConfirmedDate: { type: 'string' },
        claimNumber: { type: 'string' },
        rmaNumber: { type: 'string' },
        carrierTracking: { type: 'string' },
        openedDate: { type: 'string' },
        notes: { type: 'string' },
        status: { type: 'string' },
      },
      required: ['itemId', 'action'],
    },
  },
];

async function loadAllItems(env: Env): Promise<ItemWithDetails[]> {
  const [itemsRes, layersRes, attachmentsRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM items ORDER BY purchase_date DESC, created_at DESC').all<ItemRow>(),
    env.DB.prepare('SELECT * FROM coverage_layers ORDER BY start_date ASC, end_date ASC').all<CoverageLayerRow>(),
    env.DB.prepare('SELECT * FROM attachments ORDER BY uploaded_at DESC').all<AttachmentRow>(),
  ]);

  const layersByItem = new Map<string, CoverageLayer[]>();
  for (const row of layersRes.results ?? []) {
    const mapped = mapCoverageLayerRow(row);
    const list = layersByItem.get(mapped.itemId) ?? [];
    list.push(mapped);
    layersByItem.set(mapped.itemId, list);
  }

  const attachmentsByItem = new Map<string, ReturnType<typeof mapAttachmentRow>[]>();
  for (const row of attachmentsRes.results ?? []) {
    const mapped = mapAttachmentRow(row);
    const list = attachmentsByItem.get(mapped.itemId) ?? [];
    list.push(mapped);
    attachmentsByItem.set(mapped.itemId, list);
  }

  return (itemsRes.results ?? []).map((row) => {
    const item = mapItemRow(row);
    return {
      ...item,
      coverageLayers: layersByItem.get(item.id) ?? [],
      attachments: attachmentsByItem.get(item.id) ?? [],
    };
  });
}

async function loadSingleItem(env: Env, itemId: string): Promise<ItemWithDetails | null> {
  const row = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first<ItemRow>();
  if (!row) return null;
  const [layersRes, attachmentsRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM coverage_layers WHERE item_id = ? ORDER BY start_date ASC, end_date ASC')
      .bind(itemId)
      .all<CoverageLayerRow>(),
    env.DB.prepare('SELECT * FROM attachments WHERE item_id = ? ORDER BY uploaded_at DESC')
      .bind(itemId)
      .all<AttachmentRow>(),
  ]);
  return {
    ...mapItemRow(row),
    coverageLayers: (layersRes.results ?? []).map(mapCoverageLayerRow),
    attachments: (attachmentsRes.results ?? []).map(mapAttachmentRow),
  };
}

async function loadPresets(env: Env): Promise<{
  cards: PaymentCard[];
  retailers: RetailerPreset[];
  plans: PlanTemplate[];
}> {
  const [cardsRes, retailersRes, plansRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM payment_cards ORDER BY nickname ASC').all<PaymentCardRow>(),
    env.DB.prepare('SELECT * FROM retailer_presets ORDER BY name ASC').all<RetailerPresetRow>(),
    env.DB.prepare('SELECT * FROM plan_templates ORDER BY provider ASC').all<PlanTemplateRow>(),
  ]);
  return {
    cards: (cardsRes.results ?? []).map(mapPaymentCardRow),
    retailers: (retailersRes.results ?? []).map(mapRetailerPresetRow),
    plans: (plansRes.results ?? []).map(mapPlanTemplateRow),
  };
}

function textResult(text: string, isError = false) {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

function jsonResult(data: unknown) {
  return textResult(JSON.stringify(data, null, 2));
}

export async function handleMcpJsonRpc(
  req: JsonRpcRequest,
  env: Env,
  auth: McpAuthContext
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;

  if (req.method === 'notifications/initialized') {
    return null;
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: 'warranty-tracker-mcp',
          version: '1.0.0',
        },
      },
    };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      },
    };
  }

  if (req.method === 'tools/call') {
    const params = req.params ?? {};
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    const toolDef = MCP_TOOLS.find((t) => t.name === toolName);
    if (!toolDef) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    }

    if (!hasScope(auth, toolDef.requiredScope)) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32003,
          message: `Insufficient scope: "${toolDef.requiredScope}" is required for tool "${toolName}".`,
        },
      };
    }

    const todayIso = getTodayChicagoIso();

    try {
      switch (toolName) {
        case 'list_items': {
          let items = await loadAllItems(env);
          if (typeof args.status === 'string') {
            items = items.filter((i) => i.status === args.status);
          }
          if (typeof args.channel === 'string') {
            items = items.filter((i) => i.channel === args.channel);
          }
          if (typeof args.query === 'string' && args.query.trim()) {
            const q = args.query.trim().toLowerCase();
            items = items.filter((i) =>
              [i.name, i.brand, i.model, i.merchantName, i.orderNumber, i.serialNumber, i.category]
                .filter(Boolean)
                .some((v) => String(v).toLowerCase().includes(q))
            );
          }
          if (typeof args.expiringWithinDays === 'number' && Number.isFinite(args.expiringWithinDays)) {
            const maxDays = args.expiringWithinDays;
            items = items.filter((i) =>
              i.coverageLayers.some((l) => {
                const d = diffDays(todayIso, l.endDate);
                return d >= 0 && d <= maxDays;
              })
            );
          }
          const limit =
            typeof args.limit === 'number' && args.limit > 0
              ? Math.min(200, Math.floor(args.limit))
              : 50;
          const sliced = items.slice(0, limit).map((i) => ({
            id: i.id,
            name: i.name,
            brand: i.brand,
            model: i.model,
            merchantName: i.merchantName,
            purchaseDate: i.purchaseDate,
            totalUsd: i.totalUsd,
            currency: i.currency,
            status: i.status,
            attachmentCount: i.attachments.length,
            coverageLayers: i.coverageLayers.map((l) => ({
              id: l.id,
              kind: l.kind,
              label: COVERAGE_KIND_LABELS[l.kind],
              providerName: l.providerName,
              startDate: l.startDate,
              endDate: l.endDate,
              daysRemaining: diffDays(todayIso, l.endDate),
            })),
          }));
          return {
            jsonrpc: '2.0',
            id,
            result: jsonResult({ todayIso, totalMatched: items.length, items: sliced }),
          };
        }

        case 'get_item': {
          const itemId = typeof args.itemId === 'string' ? args.itemId.trim() : '';
          if (!itemId) {
            return { jsonrpc: '2.0', id, result: textResult('itemId is required', true) };
          }
          const item = await loadSingleItem(env, itemId);
          if (!item) {
            return { jsonrpc: '2.0', id, result: textResult(`Item not found: ${itemId}`, true) };
          }
          const [cardRow, retailerRow] = await Promise.all([
            item.paymentCardId
              ? env.DB.prepare('SELECT * FROM payment_cards WHERE id = ?')
                  .bind(item.paymentCardId)
                  .first<PaymentCardRow>()
              : Promise.resolve(null),
            item.retailerPresetId
              ? env.DB.prepare('SELECT * FROM retailer_presets WHERE id = ?')
                  .bind(item.retailerPresetId)
                  .first<RetailerPresetRow>()
              : Promise.resolve(null),
          ]);
          const readiness = evaluateItemReadiness(item, item.coverageLayers, item.attachments, todayIso);
          return {
            jsonrpc: '2.0',
            id,
            result: jsonResult({
              todayIso,
              item,
              paymentCard: cardRow ? mapPaymentCardRow(cardRow) : null,
              retailer: retailerRow ? mapRetailerPresetRow(retailerRow) : null,
              readiness,
            }),
          };
        }

        case 'get_claim_packet': {
          const itemId = typeof args.itemId === 'string' ? args.itemId.trim() : '';
          if (!itemId) {
            return { jsonrpc: '2.0', id, result: textResult('itemId is required', true) };
          }
          const item = await loadSingleItem(env, itemId);
          if (!item) {
            return { jsonrpc: '2.0', id, result: textResult(`Item not found: ${itemId}`, true) };
          }
          if (item.coverageLayers.length === 0) {
            return {
              jsonrpc: '2.0',
              id,
              result: textResult(`Item "${item.name}" has no coverage layers.`, true),
            };
          }
          const layerId = typeof args.layerId === 'string' ? args.layerId.trim() : '';
          const layer =
            (layerId ? item.coverageLayers.find((l) => l.id === layerId) : undefined) ??
            item.coverageLayers.find((l) => diffDays(todayIso, l.endDate) >= 0) ??
            item.coverageLayers[0];
          if (!layer) {
            return { jsonrpc: '2.0', id, result: textResult(`Coverage layer not found: ${layerId}`, true) };
          }
          const [cardRow, retailerRow] = await Promise.all([
            item.paymentCardId
              ? env.DB.prepare('SELECT * FROM payment_cards WHERE id = ?')
                  .bind(item.paymentCardId)
                  .first<PaymentCardRow>()
              : Promise.resolve(null),
            item.retailerPresetId
              ? env.DB.prepare('SELECT * FROM retailer_presets WHERE id = ?')
                  .bind(item.retailerPresetId)
                  .first<RetailerPresetRow>()
              : Promise.resolve(null),
          ]);

          const markdown = generateClaimPacket({
            item,
            layer,
            paymentCard: cardRow ? mapPaymentCardRow(cardRow) : null,
            retailer: retailerRow ? mapRetailerPresetRow(retailerRow) : null,
            attachments: item.attachments,
            todayIso,
          });
          return { jsonrpc: '2.0', id, result: textResult(markdown) };
        }

        case 'get_action_queue': {
          const items = await loadAllItems(env);
          const queue = buildActionQueue(items, todayIso);
          const openClaims = items.filter((i) => i.status === 'claim_open');
          return {
            jsonrpc: '2.0',
            id,
            result: jsonResult({
              todayIso,
              expiringSoon: queue.expiringSoon.map((e) => ({
                itemId: e.item.id,
                itemName: e.item.name,
                layerId: e.layer.id,
                layerKind: e.layer.kind,
                providerName: e.layer.providerName,
                endDate: e.layer.endDate,
                daysRemaining: e.daysRemaining,
              })),
              next30Days: queue.next30Days.map((e) => ({
                itemId: e.item.id,
                itemName: e.item.name,
                layerId: e.layer.id,
                layerKind: e.layer.kind,
                providerName: e.layer.providerName,
                endDate: e.layer.endDate,
                daysRemaining: e.daysRemaining,
              })),
              awaitingRefund: queue.awaitingRefund.map((i) => {
                const openedDate = i.activeClaim?.openedDate ?? i.updatedAt.slice(0, 10);
                const daysWaiting = diffDays(openedDate, todayIso);
                return {
                  itemId: i.id,
                  itemName: i.name,
                  merchantName: i.merchantName,
                  refundExpectedUsd: i.refundExpectedUsd,
                  openedDate,
                  daysWaiting,
                  watchdogOverdue: daysWaiting >= 10,
                };
              }),
              openClaims: openClaims.map((i) => ({
                itemId: i.id,
                itemName: i.name,
                activeClaim: i.activeClaim,
              })),
              missingInfo: queue.missingInfo.map((m) => ({
                itemId: m.item.id,
                itemName: m.item.name,
                missingCount: m.missingCount,
                missingLabels: m.missingLabels,
              })),
            }),
          };
        }

        case 'list_presets': {
          const presets = await loadPresets(env);
          return { jsonrpc: '2.0', id, result: jsonResult(presets) };
        }

        case 'create_item': {
          const autoCompute =
            args.autoComputeLayers !== false &&
            (!Array.isArray(args.coverageLayers) || args.coverageLayers.length === 0);

          let computedLayers = Array.isArray(args.coverageLayers) ? args.coverageLayers : [];
          if (autoCompute && typeof args.purchaseDate === 'string' && typeof args.merchantName === 'string') {
            const [cardRow, retailerRow] = await Promise.all([
              typeof args.paymentCardId === 'string' && args.paymentCardId
                ? env.DB.prepare('SELECT * FROM payment_cards WHERE id = ?')
                    .bind(args.paymentCardId)
                    .first<PaymentCardRow>()
                : Promise.resolve(null),
              typeof args.retailerPresetId === 'string' && args.retailerPresetId
                ? env.DB.prepare('SELECT * FROM retailer_presets WHERE id = ?')
                    .bind(args.retailerPresetId)
                    .first<RetailerPresetRow>()
                : Promise.resolve(null),
            ]);
            const mfgMonths =
              typeof args.manufacturerWarrantyMonths === 'number' &&
              args.manufacturerWarrantyMonths >= 0
                ? Math.floor(args.manufacturerWarrantyMonths)
                : 12;
            computedLayers = computeCoverageLayers({
              purchaseDate: args.purchaseDate,
              deliveryDate: typeof args.deliveryDate === 'string' ? args.deliveryDate : undefined,
              merchantName: args.merchantName,
              brand: typeof args.brand === 'string' ? args.brand : undefined,
              retailer: retailerRow ? mapRetailerPresetRow(retailerRow) : null,
              paymentCard: cardRow ? mapPaymentCardRow(cardRow) : null,
              manufacturerWarranty: {
                enabled: mfgMonths > 0,
                durationMonths: mfgMonths,
              },
            });
          }

          const parsed = itemInputSchema.safeParse({
            ...args,
            coverageLayers: computedLayers,
          });
          if (!parsed.success) {
            return {
              jsonrpc: '2.0',
              id,
              result: textResult(`Validation failed: ${JSON.stringify(parsed.error.flatten())}`, true),
            };
          }

          const data = parsed.data;
          const itemId = newId();
          const now = nowIso();

          await env.DB.prepare(
            `INSERT INTO items (
              id, name, brand, model, serial_number, category, notes,
              channel, merchant_name, retailer_preset_id, order_number,
              purchase_date, delivery_date, subtotal_usd, tax_usd, total_usd,
              currency, payment_card_id, order_url, status,
              refund_expected_usd, refund_confirmed_date, active_claim_json,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
            .bind(
              itemId,
              data.name,
              data.brand ?? null,
              data.model ?? null,
              data.serialNumber ?? null,
              data.category ?? null,
              data.notes ?? null,
              data.channel,
              data.merchantName,
              data.retailerPresetId ?? null,
              data.orderNumber ?? null,
              data.purchaseDate,
              data.deliveryDate ?? null,
              data.subtotalUsd ?? null,
              data.taxUsd ?? null,
              data.totalUsd ?? null,
              data.currency,
              data.paymentCardId ?? null,
              data.orderUrl ?? null,
              data.status,
              data.refundExpectedUsd ?? null,
              data.refundConfirmedDate ?? null,
              data.activeClaim ? JSON.stringify(data.activeClaim) : null,
              now,
              now
            )
            .run();

          for (const layer of data.coverageLayers) {
            await env.DB.prepare(
              `INSERT INTO coverage_layers (
                id, item_id, kind, provider_name, policy_number,
                start_date, end_date, free_return, deductible_usd, coverage_cap_usd,
                portal_url, phone, terms_summary, required_docs_json,
                alerts_muted, snoozed_until, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
              .bind(
                layer.id ?? newId(),
                itemId,
                layer.kind,
                layer.providerName,
                layer.policyNumber ?? null,
                layer.startDate,
                layer.endDate,
                layer.freeReturn === undefined ? null : layer.freeReturn ? 1 : 0,
                layer.deductibleUsd ?? null,
                layer.coverageCapUsd ?? null,
                layer.portalUrl ?? null,
                layer.phone ?? null,
                layer.termsSummary ?? null,
                JSON.stringify(layer.requiredDocs),
                layer.alertsMuted ? 1 : 0,
                layer.snoozedUntil ?? null,
                now,
                now
              )
              .run();
          }

          const created = await loadSingleItem(env, itemId);
          return { jsonrpc: '2.0', id, result: jsonResult({ item: created }) };
        }

        case 'perform_item_action': {
          const itemId = typeof args.itemId === 'string' ? args.itemId.trim() : '';
          if (!itemId) {
            return { jsonrpc: '2.0', id, result: textResult('itemId is required', true) };
          }
          const parsedAction = itemActionSchema.safeParse(args);
          if (!parsedAction.success) {
            return {
              jsonrpc: '2.0',
              id,
              result: textResult(
                `Invalid action payload: ${JSON.stringify(parsedAction.error.flatten())}`,
                true
              ),
            };
          }

          const existingRow = await env.DB.prepare('SELECT * FROM items WHERE id = ?')
            .bind(itemId)
            .first<ItemRow>();
          if (!existingRow) {
            return { jsonrpc: '2.0', id, result: textResult(`Item not found: ${itemId}`, true) };
          }
          const existingItem = mapItemRow(existingRow);
          const payload = parsedAction.data;
          const now = nowIso();

          switch (payload.action) {
            case 'dismiss_return':
              await env.DB.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?')
                .bind('return_dismissed', now, itemId)
                .run();
              break;
            case 'restore_return':
              await env.DB.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?')
                .bind('active', now, itemId)
                .run();
              break;
            case 'snooze_layer':
              await env.DB.prepare(
                'UPDATE coverage_layers SET snoozed_until = ?, updated_at = ? WHERE id = ? AND item_id = ?'
              )
                .bind(payload.snoozedUntil, now, payload.layerId, itemId)
                .run();
              break;
            case 'mute_layer':
              await env.DB.prepare(
                'UPDATE coverage_layers SET alerts_muted = ?, updated_at = ? WHERE id = ? AND item_id = ?'
              )
                .bind(payload.alertsMuted ? 1 : 0, now, payload.layerId, itemId)
                .run();
              break;
            case 'start_return': {
              const activeClaim = {
                ...(existingItem.activeClaim ?? {}),
                rmaNumber: payload.rmaNumber ?? existingItem.activeClaim?.rmaNumber,
                carrierTracking:
                  payload.carrierTracking ?? existingItem.activeClaim?.carrierTracking,
                openedDate: existingItem.activeClaim?.openedDate ?? now.slice(0, 10),
                notes: payload.notes ?? existingItem.activeClaim?.notes,
              };
              const expected = payload.refundExpectedUsd ?? existingItem.totalUsd ?? null;
              await env.DB.prepare(
                'UPDATE items SET status = ?, refund_expected_usd = ?, active_claim_json = ?, updated_at = ? WHERE id = ?'
              )
                .bind('return_pending_refund', expected, JSON.stringify(activeClaim), now, itemId)
                .run();
              break;
            }
            case 'confirm_refund':
              await env.DB.prepare(
                'UPDATE items SET status = ?, refund_confirmed_date = ?, updated_at = ? WHERE id = ?'
              )
                .bind('returned', payload.refundConfirmedDate, now, itemId)
                .run();
              break;
            case 'open_claim': {
              const activeClaim = {
                layerId: payload.layerId,
                claimNumber: payload.claimNumber,
                rmaNumber: payload.rmaNumber,
                carrierTracking: payload.carrierTracking,
                openedDate: payload.openedDate ?? now.slice(0, 10),
                notes: payload.notes,
              };
              await env.DB.prepare(
                'UPDATE items SET status = ?, active_claim_json = ?, updated_at = ? WHERE id = ?'
              )
                .bind('claim_open', JSON.stringify(activeClaim), now, itemId)
                .run();
              break;
            }
            case 'update_claim': {
              const activeClaim = {
                layerId: payload.layerId,
                claimNumber: payload.claimNumber,
                rmaNumber: payload.rmaNumber,
                carrierTracking: payload.carrierTracking,
                openedDate:
                  payload.openedDate ?? existingItem.activeClaim?.openedDate ?? now.slice(0, 10),
                notes: payload.notes,
              };
              const expected =
                payload.refundExpectedUsd !== undefined
                  ? payload.refundExpectedUsd
                  : existingItem.refundExpectedUsd ?? null;
              await env.DB.prepare(
                'UPDATE items SET refund_expected_usd = ?, active_claim_json = ?, updated_at = ? WHERE id = ?'
              )
                .bind(expected, JSON.stringify(activeClaim), now, itemId)
                .run();
              break;
            }
            case 'set_status':
              await env.DB.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?')
                .bind(payload.status, now, itemId)
                .run();
              break;
          }

          const updated = await loadSingleItem(env, itemId);
          return { jsonrpc: '2.0', id, result: jsonResult({ item: updated }) };
        }

        default:
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown tool: ${toolName}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: textResult(
          err instanceof Error ? err.message : 'Tool execution failed',
          true
        ),
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}
