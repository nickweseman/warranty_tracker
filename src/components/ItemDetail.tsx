import { useState } from 'react';
import { generateClaimPacket } from '../../shared/claimPacket';
import { evaluateLayerReadiness } from '../../shared/claimReadiness';
import {
  COVERAGE_KIND_LABELS,
  addDays,
  diffDays,
} from '../../shared/coverageEngine';
import type {
  AttachmentKind,
  AttachmentSummary,
  CoverageLayer,
  ExtractedSerial,
  ItemAction,
  ItemStatus,
  ItemWithDetails,
  PaymentCard,
  RetailerPreset,
} from '../../shared/schemas';
import { api } from '../api/client';
import { ClaimPacketModal, copyTextToClipboard } from './ClaimPacketModal';
import { CoverageTimeline } from './CoverageTimeline';
import { EvidenceVault } from './EvidenceVault';

interface ItemDetailProps {
  item: ItemWithDetails;
  cards: PaymentCard[];
  retailers: RetailerPreset[];
  todayIso: string;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => Promise<void>;
  onAction: (action: ItemAction) => Promise<void>;
  onAttachmentAdded: (attachment: AttachmentSummary) => void;
  onAttachmentDeleted: (attachmentId: string) => void;
  onSerialExtracted: (serial: ExtractedSerial) => Promise<void>;
}

const STATUS_LABELS: Record<ItemStatus, string> = {
  active: 'Active',
  return_dismissed: 'Kept (Return Dismissed)',
  return_pending_refund: 'Awaiting Refund',
  claim_open: 'Claim Open',
  returned: 'Returned',
  replaced: 'Replaced',
  archived: 'Archived',
};

function formatCurrency(val?: number, currency = 'USD'): string {
  if (val === undefined) return '—';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(val);
  } catch {
    return `$${val.toFixed(2)}`;
  }
}

export function ItemDetail({
  item,
  cards,
  retailers,
  todayIso,
  onBack,
  onEdit,
  onDelete,
  onAction,
  onAttachmentAdded,
  onAttachmentDeleted,
  onSerialExtracted,
}: ItemDetailProps) {
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(
    item.coverageLayers[0]?.id ?? null
  );
  const [preferredUploadKind, setPreferredUploadKind] = useState<AttachmentKind | null>(null);
  const [copiedLayerId, setCopiedLayerId] = useState<string | null>(null);
  const [modalPacket, setModalPacket] = useState<{ title: string; markdown: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showReturnForm, setShowReturnForm] = useState(false);
  const [rmaNumber, setRmaNumber] = useState(item.activeClaim?.rmaNumber ?? '');
  const [carrierTracking, setCarrierTracking] = useState(item.activeClaim?.carrierTracking ?? '');
  const [refundExpected, setRefundExpected] = useState(
    item.refundExpectedUsd !== undefined
      ? String(item.refundExpectedUsd)
      : item.totalUsd !== undefined
        ? String(item.totalUsd)
        : ''
  );

  const paymentCard = cards.find((c) => c.id === item.paymentCardId) ?? null;
  const retailer = retailers.find((r) => r.id === item.retailerPresetId) ?? null;

  async function runAction(action: ItemAction) {
    setBusy(true);
    setError(null);
    try {
      await onAction(action);
      setShowReturnForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  }

  function buildPacketFor(layer: CoverageLayer): string {
    return generateClaimPacket({
      item,
      layer,
      paymentCard,
      retailer,
      attachments: item.attachments,
      todayIso,
    });
  }

  async function handleCopyPacket(layer: CoverageLayer) {
    const md = buildPacketFor(layer);
    const ok = await copyTextToClipboard(md);
    if (ok) {
      setCopiedLayerId(layer.id);
      setTimeout(() => setCopiedLayerId((cur) => (cur === layer.id ? null : cur)), 2000);
    }
  }

  async function handleDelete() {
    if (!window.confirm(`Delete "${item.name}" and all of its coverage layers?`)) return;
    setBusy(true);
    setError(null);
    try {
      await onDelete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete item');
      setBusy(false);
    }
  }

  return (
    <div className="detail-stack">
      <div className="panel">
        <div className="panel-header">
          <div>
            <button type="button" className="btn btn-small" onClick={onBack}>
              ← Back
            </button>
            <h2 style={{ marginTop: '0.6rem' }}>
              {item.name}{' '}
              <span className={`pill status-pill status-${item.status}`}>
                {STATUS_LABELS[item.status]}
              </span>
            </h2>
            <p className="muted small">
              {[item.brand, item.model].filter(Boolean).join(' ') || 'No brand/model'} ·{' '}
              {item.merchantName} ({item.channel === 'online' ? 'Online' : 'In-Person'}) · Purchased{' '}
              {item.purchaseDate}
            </p>
          </div>
          <div className="row-actions">
            <button type="button" className="btn btn-secondary" onClick={onEdit} disabled={busy}>
              Edit
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleDelete()}
              disabled={busy}
            >
              Delete
            </button>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <div className="action-bar">
          {item.status === 'active' && (
            <button
              type="button"
              className="btn btn-small"
              disabled={busy}
              onClick={() => void runAction({ action: 'dismiss_return' })}
            >
              Keep It (Dismiss Return)
            </button>
          )}
          {item.status === 'return_dismissed' && (
            <button
              type="button"
              className="btn btn-small"
              disabled={busy}
              onClick={() => void runAction({ action: 'restore_return' })}
            >
              Restore Return Window
            </button>
          )}
          {(item.status === 'active' || item.status === 'return_dismissed') && (
            <button
              type="button"
              className="btn btn-small"
              disabled={busy}
              onClick={() => setShowReturnForm((v) => !v)}
            >
              {showReturnForm ? 'Hide Return Form' : 'Start Return'}
            </button>
          )}
          {item.status === 'return_pending_refund' && (
            <button
              type="button"
              className="btn btn-small btn-primary"
              disabled={busy}
              onClick={() =>
                void runAction({ action: 'confirm_refund', refundConfirmedDate: todayIso })
              }
            >
              Confirm Refund Received
            </button>
          )}
          {item.status !== 'archived' ? (
            <button
              type="button"
              className="btn btn-small"
              disabled={busy}
              onClick={() => void runAction({ action: 'set_status', status: 'archived' })}
            >
              Archive
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-small"
              disabled={busy}
              onClick={() => void runAction({ action: 'set_status', status: 'active' })}
            >
              Unarchive
            </button>
          )}
        </div>

        {showReturnForm && (
          <div className="form-card" style={{ marginTop: '0.9rem', marginBottom: 0 }}>
            <h3>Mark Return Pending Refund</h3>
            <div className="form-grid">
              <label>
                Expected Refund (USD)
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={refundExpected}
                  onChange={(e) => setRefundExpected(e.target.value)}
                />
              </label>
              <label>
                RMA # (optional)
                <input
                  type="text"
                  value={rmaNumber}
                  onChange={(e) => setRmaNumber(e.target.value)}
                />
              </label>
              <label>
                Carrier Tracking (optional)
                <input
                  type="text"
                  value={carrierTracking}
                  onChange={(e) => setCarrierTracking(e.target.value)}
                />
              </label>
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-primary btn-small"
                disabled={busy}
                onClick={() =>
                  void runAction({
                    action: 'start_return',
                    refundExpectedUsd: refundExpected ? Number(refundExpected) : undefined,
                    rmaNumber: rmaNumber.trim() || undefined,
                    carrierTracking: carrierTracking.trim() || undefined,
                  })
                }
              >
                Save Return Status
              </button>
            </div>
          </div>
        )}

        <div className="meta-grid" style={{ marginTop: '1rem' }}>
          <div className="meta-cell">
            <span className="stat-label">Total Paid</span>
            <strong>{formatCurrency(item.totalUsd, item.currency)}</strong>
            <span className="muted small">
              Sub {formatCurrency(item.subtotalUsd, item.currency)} · Tax{' '}
              {formatCurrency(item.taxUsd, item.currency)}
            </span>
          </div>
          <div className="meta-cell">
            <span className="stat-label">Order &amp; Dates</span>
            <strong>{item.orderNumber ?? 'No order #'}</strong>
            <span className="muted small">
              Bought {item.purchaseDate}
              {item.deliveryDate ? ` · Delivered ${item.deliveryDate}` : ''}
            </span>
          </div>
          <div className="meta-cell">
            <span className="stat-label">Serial Number</span>
            <strong className={item.serialNumber ? 'pill-mono' : 'muted'}>
              {item.serialNumber ?? 'Missing'}
            </strong>
            <span className="muted small">{item.category ?? 'Uncategorized'}</span>
          </div>
          <div className="meta-cell">
            <span className="stat-label">Payment Card</span>
            <strong>
              {paymentCard ? `${paymentCard.nickname} (•••• ${paymentCard.last4})` : 'None linked'}
            </strong>
            <span className="muted small">
              {paymentCard ? `${paymentCard.issuer} ${paymentCard.network}` : '—'}
            </span>
          </div>
        </div>

        {item.notes && (
          <p className="muted small" style={{ marginTop: '0.8rem' }}>
            <strong>Notes:</strong> {item.notes}
          </p>
        )}
      </div>

      <CoverageTimeline
        layers={item.coverageLayers}
        todayIso={todayIso}
        selectedLayerId={selectedLayerId}
        onSelectLayer={setSelectedLayerId}
      />

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Coverage Layers &amp; LLM Claim Packets</h2>
            <p className="muted small">
              Copy a tailored Markdown Claim Packet for any layer, check Claim-Readiness, or snooze
              reminders.
            </p>
          </div>
        </div>

        {item.coverageLayers.length === 0 ? (
          <div className="empty-state">No coverage layers on this item yet.</div>
        ) : (
          <div className="card-list">
            {item.coverageLayers.map((layer) => {
              const daysRemaining = diffDays(todayIso, layer.endDate);
              const readiness = evaluateLayerReadiness(item, layer, item.attachments);
              const isSelected = selectedLayerId === layer.id;
              const isSnoozed = Boolean(layer.snoozedUntil && layer.snoozedUntil > todayIso);

              return (
                <article
                  key={layer.id}
                  className={`preset-card ${isSelected ? 'layer-selected' : ''}`}
                >
                  <div className="preset-card-head">
                    <div>
                      <h3>
                        {COVERAGE_KIND_LABELS[layer.kind]}{' '}
                        <span className="pill">{layer.providerName}</span>
                        <span
                          className={`pill ${
                            daysRemaining < 0
                              ? 'pill-muted'
                              : daysRemaining <= 7
                                ? 'pill-urgent'
                                : daysRemaining <= 30
                                  ? 'pill-warn'
                                  : 'pill-accent'
                          }`}
                        >
                          {daysRemaining < 0
                            ? `Expired ${Math.abs(daysRemaining)}d ago`
                            : daysRemaining === 0
                              ? 'Expires today'
                              : `${daysRemaining}d left`}
                        </span>
                        <span
                          className={`pill ${readiness.ready ? 'pill-ready' : 'pill-warn'}`}
                        >
                          {readiness.ready
                            ? 'Claim Ready'
                            : `Missing ${readiness.totalCount - readiness.satisfiedCount} of ${readiness.totalCount}`}
                        </span>
                      </h3>
                      <p className="muted small">
                        Window: <strong>{layer.startDate}</strong> → <strong>{layer.endDate}</strong>
                        {layer.policyNumber ? ` · Policy #${layer.policyNumber}` : ''}
                        {layer.deductibleUsd !== undefined
                          ? ` · Deductible ${formatCurrency(layer.deductibleUsd, item.currency)}`
                          : ''}
                        {layer.coverageCapUsd !== undefined
                          ? ` · Cap ${formatCurrency(layer.coverageCapUsd, item.currency)}`
                          : ''}
                        {layer.freeReturn !== undefined
                          ? ` · ${layer.freeReturn ? 'Free return' : 'Return fees may apply'}`
                          : ''}
                      </p>
                    </div>

                    <div className="row-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-small"
                        onClick={() => void handleCopyPacket(layer)}
                      >
                        {copiedLayerId === layer.id ? '✓ Copied Packet' : 'Copy LLM Claim Packet'}
                      </button>
                      <a
                        className="btn btn-secondary btn-small"
                        href={api.bundleUrl(item.id, layer.id)}
                        download
                      >
                        Download Bundle (.zip)
                      </a>
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() =>
                          setModalPacket({
                            title: `LLM Claim Packet — ${COVERAGE_KIND_LABELS[layer.kind]}`,
                            markdown: buildPacketFor(layer),
                          })
                        }
                      >
                        Preview
                      </button>
                    </div>
                  </div>

                  {layer.termsSummary && (
                    <p className="muted small" style={{ marginTop: '0.5rem' }}>
                      {layer.termsSummary}
                    </p>
                  )}

                  <div className="readiness-list">
                    {readiness.checks.map((check) => {
                      const uploadableKinds: AttachmentKind[] = [
                        'receipt',
                        'serial_photo',
                        'item_photo',
                        'warranty_terms',
                        'card_statement',
                        'claim_doc',
                      ];
                      const targetKind = uploadableKinds.includes(check.key as AttachmentKind)
                        ? (check.key as AttachmentKind)
                        : check.key === 'serial_number'
                          ? 'serial_photo'
                          : null;

                      if (!check.satisfied && targetKind) {
                        return (
                          <button
                            key={check.key}
                            type="button"
                            className="pill pill-missing pill-clickable"
                            title={`${check.detail} — click to upload`}
                            onClick={() => {
                              setPreferredUploadKind(targetKind);
                              document
                                .getElementById('evidence-vault')
                                ?.scrollIntoView({ behavior: 'smooth' });
                            }}
                          >
                            ! {check.label} (Upload)
                          </button>
                        );
                      }

                      return (
                        <span
                          key={check.key}
                          className={`pill ${check.satisfied ? 'pill-ready' : 'pill-missing'}`}
                          title={check.detail}
                        >
                          {check.satisfied ? '✓' : '!'} {check.label}
                        </span>
                      );
                    })}
                  </div>

                  <div className="badge-row">
                    {layer.portalUrl && (
                      <a
                        className="pill pill-link"
                        href={layer.portalUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Claim / Return Portal ↗
                      </a>
                    )}
                    {layer.phone && <span className="pill">{layer.phone}</span>}
                    {isSnoozed ? (
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={busy}
                        onClick={() =>
                          void runAction({
                            action: 'snooze_layer',
                            layerId: layer.id,
                            snoozedUntil: null,
                          })
                        }
                      >
                        Unsnooze (until {layer.snoozedUntil})
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={busy}
                        onClick={() =>
                          void runAction({
                            action: 'snooze_layer',
                            layerId: layer.id,
                            snoozedUntil: addDays(todayIso, 7),
                          })
                        }
                      >
                        Snooze 7d
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={busy}
                      onClick={() =>
                        void runAction({
                          action: 'mute_layer',
                          layerId: layer.id,
                          alertsMuted: !layer.alertsMuted,
                        })
                      }
                    >
                      {layer.alertsMuted ? 'Unmute Alerts' : 'Mute Alerts'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <EvidenceVault
        itemId={item.id}
        attachments={item.attachments}
        preferredKind={preferredUploadKind}
        onAttachmentAdded={onAttachmentAdded}
        onAttachmentDeleted={onAttachmentDeleted}
        onSerialExtracted={onSerialExtracted}
      />

      {modalPacket && (
        <ClaimPacketModal
          title={modalPacket.title}
          markdown={modalPacket.markdown}
          onClose={() => setModalPacket(null)}
        />
      )}
    </div>
  );
}
