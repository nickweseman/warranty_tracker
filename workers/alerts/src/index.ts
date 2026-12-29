import type { D1Database, ExecutionContext, ScheduledController } from '@cloudflare/workers-types';
import {
  mapAttachmentRow,
  mapCoverageLayerRow,
  mapItemRow,
  mapPaymentCardRow,
  mapRetailerPresetRow,
  type AttachmentRow,
  type CoverageLayerRow,
  type ItemRow,
  type PaymentCardRow,
  type RetailerPresetRow,
} from '../../../functions/_lib/dbMappers';
import {
  evaluateDueAlerts,
  getChicagoHour,
  renderAlertEmail,
  type DueAlert,
} from '../../../shared/alertEngine';
import { getTodayChicagoIso } from '../../../shared/coverageEngine';
import type { ItemWithDetails } from '../../../shared/schemas';

export interface EmailSendMessage {
  to: string | string[];
  from: string | { email: string; name?: string };
  subject: string;
  html?: string;
  text?: string;
}

export interface EmailSendResult {
  messageId?: string;
}

export interface EmailSendingBinding {
  send(message: EmailSendMessage): Promise<EmailSendResult>;
}

export interface AlertWorkerEnv {
  DB: D1Database;
  EMAIL: EmailSendingBinding;
  ALERT_TO_EMAIL?: string;
  ALERT_FROM_EMAIL?: string;
  APP_BASE_URL?: string;
  /** Optional override ("true") for manual/test triggers outside 8:00 AM America/Chicago */
  BYPASS_HOUR_GUARD?: string;
}

export interface AlertRunSummary {
  skipped: boolean;
  reason?: string;
  todayIso: string;
  chicagoHour: number;
  dueCount: number;
  sentCount: number;
  failedCount: number;
  sentDedupeKeys: string[];
  errors: Array<{ dedupeKey: string; error: string }>;
}

async function loadAlertEvaluationContext(db: D1Database): Promise<{
  items: ItemWithDetails[];
  cards: ReturnType<typeof mapPaymentCardRow>[];
  retailers: ReturnType<typeof mapRetailerPresetRow>[];
  sentDedupeKeys: Set<string>;
}> {
  const [itemsRes, layersRes, attachmentsRes, cardsRes, retailersRes, logRes] = await Promise.all([
    db.prepare('SELECT * FROM items').all<ItemRow>(),
    db
      .prepare('SELECT * FROM coverage_layers ORDER BY start_date ASC, end_date ASC')
      .all<CoverageLayerRow>(),
    db.prepare('SELECT * FROM attachments ORDER BY uploaded_at DESC').all<AttachmentRow>(),
    db.prepare('SELECT * FROM payment_cards').all<PaymentCardRow>(),
    db.prepare('SELECT * FROM retailer_presets').all<RetailerPresetRow>(),
    db.prepare('SELECT dedupe_key FROM alert_log').all<{ dedupe_key: string }>(),
  ]);

  const layersByItem = new Map<string, ReturnType<typeof mapCoverageLayerRow>[]>();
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

  const items: ItemWithDetails[] = (itemsRes.results ?? []).map((row) => {
    const item = mapItemRow(row);
    return {
      ...item,
      coverageLayers: layersByItem.get(item.id) ?? [],
      attachments: attachmentsByItem.get(item.id) ?? [],
    };
  });

  const cards = (cardsRes.results ?? []).map(mapPaymentCardRow);
  const retailers = (retailersRes.results ?? []).map(mapRetailerPresetRow);
  const sentDedupeKeys = new Set((logRes.results ?? []).map((r) => r.dedupe_key));

  return { items, cards, retailers, sentDedupeKeys };
}

async function recordAlertSent(db: D1Database, alert: DueAlert, sentAt: string): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO alert_log (id, item_id, layer_id, trigger_type, channel, sent_at, dedupe_key)
       VALUES (?, ?, ?, ?, 'email', ?, ?)`
    )
    .bind(
      crypto.randomUUID(),
      alert.item.id,
      alert.layer?.id ?? null,
      alert.triggerType,
      sentAt,
      alert.dedupeKey
    )
    .run();
}

export async function runAlertSweep(
  env: AlertWorkerEnv,
  options: { now?: Date; force?: boolean; dryRun?: boolean } = {}
): Promise<AlertRunSummary> {
  const now = options.now ?? new Date();
  const todayIso = getTodayChicagoIso(now);
  const chicagoHour = getChicagoHour(now);
  const bypassHour = options.force || env.BYPASS_HOUR_GUARD === 'true';

  if (!bypassHour && chicagoHour !== 8) {
    return {
      skipped: true,
      reason: `Outside 08:00 America/Chicago window (current hour: ${chicagoHour})`,
      todayIso,
      chicagoHour,
      dueCount: 0,
      sentCount: 0,
      failedCount: 0,
      sentDedupeKeys: [],
      errors: [],
    };
  }

  const toEmail = env.ALERT_TO_EMAIL?.trim();
  const fromEmail = env.ALERT_FROM_EMAIL?.trim();

  if (!options.dryRun && (!toEmail || !fromEmail)) {
    throw new Error('ALERT_TO_EMAIL and ALERT_FROM_EMAIL secrets must be configured');
  }

  const { items, cards, retailers, sentDedupeKeys } = await loadAlertEvaluationContext(env.DB);
  const dueAlerts = evaluateDueAlerts({
    items,
    cards,
    retailers,
    todayIso,
    sentDedupeKeys,
  });

  const sentKeys: string[] = [];
  const errors: Array<{ dedupeKey: string; error: string }> = [];

  for (const alert of dueAlerts) {
    if (options.dryRun) {
      sentKeys.push(alert.dedupeKey);
      continue;
    }

    const email = renderAlertEmail(alert, env.APP_BASE_URL);
    try {
      await env.EMAIL.send({
        to: toEmail!,
        from: fromEmail!,
        subject: email.subject,
        html: email.html,
        text: email.text,
      });
      await recordAlertSent(env.DB, alert, new Date().toISOString());
      sentKeys.push(alert.dedupeKey);
    } catch (err) {
      errors.push({
        dedupeKey: alert.dedupeKey,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    skipped: false,
    todayIso,
    chicagoHour,
    dueCount: dueAlerts.length,
    sentCount: sentKeys.length,
    failedCount: errors.length,
    sentDedupeKeys: sentKeys,
    errors,
  };
}

export default {
  async scheduled(
    controller: ScheduledController,
    env: AlertWorkerEnv,
    _ctx: ExecutionContext
  ): Promise<void> {
    const now = controller.scheduledTime ? new Date(controller.scheduledTime) : new Date();
    const summary = await runAlertSweep(env, { now });
    console.log(JSON.stringify({ event: 'warranty_alert_sweep', ...summary }));
  },
};
