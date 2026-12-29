import { useState } from 'react';
import { generateClaimPacket } from '../../shared/claimPacket';
import {
  COVERAGE_KIND_LABELS,
  addDays,
  buildActionQueue,
  diffDays,
  type ActionQueueEntry,
} from '../../shared/coverageEngine';
import type {
  ItemAction,
  ItemWithDetails,
  PaymentCard,
  RetailerPreset,
} from '../../shared/schemas';
import { copyTextToClipboard } from './ClaimPacketModal';

interface HomeActionQueueProps {
  items: ItemWithDetails[];
  cards: PaymentCard[];
  retailers: RetailerPreset[];
  todayIso: string;
  onAddItem: () => void;
  onAiCapture: () => void;
  onOpenItem: (itemId: string) => void;
  onItemAction: (itemId: string, action: ItemAction) => Promise<void>;
}

export function HomeActionQueue({
  items,
  cards,
  retailers,
  todayIso,
  onAddItem,
  onAiCapture,
  onOpenItem,
  onItemAction,
}: HomeActionQueueProps) {
  const queue = buildActionQueue(items, todayIso);
  const openClaims = items.filter((i) => i.status === 'claim_open');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleCopy(entry: ActionQueueEntry) {
    const paymentCard = cards.find((c) => c.id === entry.item.paymentCardId) ?? null;
    const retailer = retailers.find((r) => r.id === entry.item.retailerPresetId) ?? null;
    const md = generateClaimPacket({
      item: entry.item,
      layer: entry.layer,
      paymentCard,
      retailer,
      attachments: entry.item.attachments,
      todayIso,
    });
    const ok = await copyTextToClipboard(md);
    if (ok) {
      setCopiedKey(entry.layer.id);
      setTimeout(() => setCopiedKey((cur) => (cur === entry.layer.id ? null : cur)), 2000);
    }
  }

  async function handleAction(itemId: string, action: ItemAction) {
    setBusyId(itemId);
    setError(null);
    try {
      await onItemAction(itemId, action);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyId(null);
    }
  }

  function renderDeadlineRow(entry: ActionQueueEntry, urgent: boolean) {
    const { item, layer, daysRemaining } = entry;
    const isBusy = busyId === item.id;
    return (
      <article key={layer.id} className={`preset-card ${urgent ? 'card-urgent' : ''}`}>
        <div className="preset-card-head">
          <div>
            <h3>
              <button
                type="button"
                className="link-heading"
                onClick={() => onOpenItem(item.id)}
              >
                {item.name}
              </button>
              <span className={`pill ${urgent ? 'pill-urgent' : 'pill-warn'}`}>
                {daysRemaining === 0 ? 'Expires today' : `${daysRemaining}d left`}
              </span>
              <span className="pill">{COVERAGE_KIND_LABELS[layer.kind]}</span>
            </h3>
            <p className="muted small">
              {item.merchantName} · {layer.providerName} · Ends <strong>{layer.endDate}</strong>
            </p>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              onClick={() => void handleCopy(entry)}
            >
              {copiedKey === layer.id ? '✓ Copied Packet' : 'Copy Claim Packet'}
            </button>
            {layer.kind === 'merchant_return' && (
              <button
                type="button"
                className="btn btn-small"
                disabled={isBusy}
                onClick={() => void handleAction(item.id, { action: 'dismiss_return' })}
              >
                Keep It
              </button>
            )}
            <button
              type="button"
              className="btn btn-small"
              disabled={isBusy}
              onClick={() =>
                void handleAction(item.id, {
                  action: 'snooze_layer',
                  layerId: layer.id,
                  snoozedUntil: addDays(todayIso, 7),
                })
              }
            >
              Snooze 7d
            </button>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => onOpenItem(item.id)}
            >
              Open
            </button>
          </div>
        </div>
      </article>
    );
  }

  return (
    <div className="detail-stack">
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Action Queue</h2>
            <p className="muted small">
              Upcoming return windows, warranty deadlines, pending refunds, and missing claim
              evidence ({todayIso}).
            </p>
          </div>
          <div className="row-actions">
            <button type="button" className="btn btn-primary" onClick={onAiCapture}>
              AI Capture (Email / Receipt)
            </button>
            <button type="button" className="btn btn-secondary" onClick={onAddItem}>
              + Manual Add
            </button>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <div className="stat-grid">
          <div className="stat-card">
            <span className="stat-label">Expiring ≤ 7d</span>
            <strong className="stat-value">{queue.expiringSoon.length}</strong>
            <span className="muted small">Act or dismiss now</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Next 30 Days</span>
            <strong className="stat-value">{queue.next30Days.length}</strong>
            <span className="muted small">Upcoming deadlines</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Awaiting Refund</span>
            <strong className="stat-value">{queue.awaitingRefund.length}</strong>
            <span className="muted small">Returns in progress</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Missing Info</span>
            <strong className="stat-value">{queue.missingInfo.length}</strong>
            <span className="muted small">Incomplete claim readiness</span>
          </div>
        </div>
      </section>

      {items.length === 0 ? (
        <section className="panel">
          <div className="empty-state">
            <p style={{ marginTop: 0 }}>
              <strong>Your vault is empty.</strong>
            </p>
            <p className="muted small" style={{ marginBottom: '1rem' }}>
              Add your first online or in-person purchase to auto-calculate stacked return windows,
              manufacturer warranties, 3rd-party plans, and credit card extended warranties.
            </p>
            <button type="button" className="btn btn-primary" onClick={onAddItem}>
              + Add Your First Item
            </button>
          </div>
        </section>
      ) : (
        <>
          <section className="panel">
            <div className="panel-header">
              <h2>Expiring ≤ 7 Days ({queue.expiringSoon.length})</h2>
            </div>
            {queue.expiringSoon.length === 0 ? (
              <p className="muted small">Nothing expiring in the next 7 days.</p>
            ) : (
              <div className="card-list">
                {queue.expiringSoon.map((e) => renderDeadlineRow(e, true))}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>Next 30 Days ({queue.next30Days.length})</h2>
            </div>
            {queue.next30Days.length === 0 ? (
              <p className="muted small">No coverage windows expiring in 8–30 days.</p>
            ) : (
              <div className="card-list">
                {queue.next30Days.map((e) => renderDeadlineRow(e, false))}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>Awaiting Refund ({queue.awaitingRefund.length})</h2>
            </div>
            {queue.awaitingRefund.length === 0 ? (
              <p className="muted small">No returns currently awaiting refund.</p>
            ) : (
              <div className="card-list">
                {queue.awaitingRefund.map((item) => {
                  const opened = item.activeClaim?.openedDate ?? item.updatedAt.slice(0, 10);
                  const daysWaiting = Math.max(0, diffDays(opened, todayIso));
                  const overdue = daysWaiting >= 10;
                  return (
                    <article key={item.id} className={`preset-card ${overdue ? 'card-urgent' : ''}`}>
                      <div className="preset-card-head">
                        <div>
                          <h3>
                            <button
                              type="button"
                              className="link-heading"
                              onClick={() => onOpenItem(item.id)}
                            >
                              {item.name}
                            </button>
                            {item.refundExpectedUsd !== undefined && (
                              <span className="pill pill-accent">
                                Expected ${item.refundExpectedUsd.toFixed(2)}
                              </span>
                            )}
                            <span className={`pill ${overdue ? 'pill-urgent' : 'pill-warn'}`}>
                              {overdue ? `Watchdog: ${daysWaiting}d pending` : `${daysWaiting}d pending`}
                            </span>
                          </h3>
                          <p className="muted small">
                            {item.merchantName}
                            {item.activeClaim?.rmaNumber ? ` · RMA ${item.activeClaim.rmaNumber}` : ''}
                            {item.activeClaim?.carrierTracking
                              ? ` · Tracking ${item.activeClaim.carrierTracking}`
                              : ''}
                          </p>
                        </div>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-small"
                            disabled={busyId === item.id}
                            onClick={() =>
                              void handleAction(item.id, {
                                action: 'confirm_refund',
                                refundConfirmedDate: todayIso,
                              })
                            }
                          >
                            Confirm Refund
                          </button>
                          <button
                            type="button"
                            className="btn btn-small"
                            onClick={() => onOpenItem(item.id)}
                          >
                            Open
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {openClaims.length > 0 && (
            <section className="panel">
              <div className="panel-header">
                <h2>Open Claims ({openClaims.length})</h2>
              </div>
              <div className="card-list">
                {openClaims.map((item) => (
                  <article key={item.id} className="preset-card">
                    <div className="preset-card-head">
                      <div>
                        <h3>
                          <button
                            type="button"
                            className="link-heading"
                            onClick={() => onOpenItem(item.id)}
                          >
                            {item.name}
                          </button>
                          {item.activeClaim?.claimNumber && (
                            <span className="pill pill-accent">
                              Claim #{item.activeClaim.claimNumber}
                            </span>
                          )}
                        </h3>
                        <p className="muted small">
                          {item.merchantName}
                          {item.activeClaim?.rmaNumber ? ` · RMA ${item.activeClaim.rmaNumber}` : ''}
                          {item.activeClaim?.carrierTracking
                            ? ` · Tracking ${item.activeClaim.carrierTracking}`
                            : ''}
                          {item.activeClaim?.openedDate
                            ? ` · Opened ${item.activeClaim.openedDate}`
                            : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => onOpenItem(item.id)}
                      >
                        Manage Claim
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-header">
              <h2>Missing Info ({queue.missingInfo.length})</h2>
            </div>
            {queue.missingInfo.length === 0 ? (
              <p className="muted small">All active items have complete claim readiness.</p>
            ) : (
              <div className="card-list">
                {queue.missingInfo.map(({ item, missingLabels }) => (
                  <article key={item.id} className="preset-card">
                    <div className="preset-card-head">
                      <div>
                        <h3>
                          <button
                            type="button"
                            className="link-heading"
                            onClick={() => onOpenItem(item.id)}
                          >
                            {item.name}
                          </button>
                          <span className="pill pill-warn">
                            {missingLabels.length} missing
                          </span>
                        </h3>
                        <div className="badge-row">
                          {missingLabels.map((label) => (
                            <span key={label} className="pill pill-missing">
                              ! {label}
                            </span>
                          ))}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => onOpenItem(item.id)}
                      >
                        Fix / Open
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
