import { useState } from 'react';
import { computeCoverageLayers, getTodayChicagoIso } from '../../shared/coverageEngine';
import type {
  InboxDraft,
  ItemInput,
  ItemWithDetails,
  PaymentCard,
  RetailerPreset,
} from '../../shared/schemas';
import { api } from '../api/client';
import type { AiPrefillDraft } from './AiCaptureView';

interface InboxReviewViewProps {
  drafts: InboxDraft[];
  cards: PaymentCard[];
  retailers: RetailerPreset[];
  onRefresh: () => Promise<void>;
  onApproved: (created: ItemWithDetails[], draftId: string) => void;
  onDiscarded: (draftId: string) => void;
  onOpenInFullForm: (prefill: AiPrefillDraft) => void;
}

export function InboxReviewView({
  drafts,
  cards,
  retailers,
  onRefresh,
  onApproved,
  onDiscarded,
  onOpenInFullForm,
}: InboxReviewViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedByDraft, setSelectedByDraft] = useState<Record<string, Record<number, boolean>>>({});

  const pendingDrafts = drafts.filter((d) => d.status === 'needs_review');

  function isLineSelected(draftId: string, idx: number): boolean {
    const map = selectedByDraft[draftId];
    if (!map || map[idx] === undefined) return true;
    return map[idx];
  }

  function toggleLine(draftId: string, idx: number) {
    setSelectedByDraft((prev) => ({
      ...prev,
      [draftId]: {
        ...(prev[draftId] ?? {}),
        [idx]: !isLineSelected(draftId, idx),
      },
    }));
  }

  function matchRetailer(merchantName?: string): RetailerPreset | null {
    if (!merchantName) return null;
    const norm = merchantName.toLowerCase();
    return (
      retailers.find((r) => norm.includes(r.name.toLowerCase())) ??
      retailers.find((r) => r.name.toLowerCase().includes(norm)) ??
      null
    );
  }

  function matchCard(last4?: string): PaymentCard | null {
    if (!last4) return null;
    return cards.find((c) => c.last4 === last4) ?? null;
  }

  async function handleApprove(draft: InboxDraft) {
    setError(null);
    const extracted = draft.extracted;
    if (!extracted || extracted.lineItems.length === 0) {
      setError('No extracted line items found — click "Open in Form" to enter manually.');
      return;
    }

    const chosen = extracted.lineItems.filter((_, idx) => isLineSelected(draft.id, idx));
    if (chosen.length === 0) {
      setError('Select at least one line item to approve.');
      return;
    }

    const todayIso = getTodayChicagoIso();
    const merchantName = extracted.merchantName || draft.fromAddress;
    const purchaseDate = extracted.purchaseDate || todayIso;
    const retailer = matchRetailer(merchantName);
    const paymentCard = matchCard(extracted.cardLast4);

    const itemsToCreate: ItemInput[] = chosen.map((line) => {
      const layers = computeCoverageLayers({
        purchaseDate,
        deliveryDate: extracted.deliveryDate,
        merchantName,
        brand: line.brand,
        retailer,
        paymentCard,
        manufacturerWarranty: { enabled: true, durationMonths: 12 },
      });

      const unitPrice = line.unitPriceUsd ?? (chosen.length === 1 ? extracted.totalUsd : undefined);

      return {
        name: line.name,
        brand: line.brand,
        model: line.model,
        serialNumber: line.serialNumber,
        category: line.category,
        notes: line.notes,
        channel: extracted.channel ?? 'online',
        merchantName,
        retailerPresetId: retailer?.id,
        orderNumber: extracted.orderNumber,
        purchaseDate,
        deliveryDate: extracted.deliveryDate,
        subtotalUsd: chosen.length === 1 ? extracted.subtotalUsd : unitPrice,
        taxUsd: chosen.length === 1 ? extracted.taxUsd : undefined,
        totalUsd: unitPrice ?? (chosen.length === 1 ? extracted.totalUsd : undefined),
        currency: extracted.currency ?? 'USD',
        paymentCardId: paymentCard?.id,
        orderUrl: extracted.orderUrl,
        status: 'active',
        coverageLayers: layers,
      };
    });

    setBusyId(draft.id);
    try {
      const res = await api.approveInboxDraft(draft.id, {
        items: itemsToCreate,
        attachInboxFiles: true,
      });
      onApproved(res.items, draft.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve draft');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDiscard(draftId: string) {
    setError(null);
    setBusyId(draftId);
    try {
      await api.discardInboxDraft(draftId);
      onDiscarded(draftId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to discard draft');
    } finally {
      setBusyId(null);
    }
  }

  function openDraftInForm(draft: InboxDraft) {
    const ex = draft.extracted;
    const first = ex?.lineItems[0];
    const merchantName = ex?.merchantName ?? draft.fromAddress;
    const retailer = matchRetailer(merchantName);
    const paymentCard = matchCard(ex?.cardLast4);
    onOpenInFullForm({
      input: {
        channel: ex?.channel ?? 'online',
        merchantName,
        retailerPresetId: retailer?.id,
        paymentCardId: paymentCard?.id,
        orderNumber: ex?.orderNumber,
        orderUrl: ex?.orderUrl,
        purchaseDate: ex?.purchaseDate ?? getTodayChicagoIso(),
        deliveryDate: ex?.deliveryDate,
        currency: ex?.currency ?? 'USD',
        subtotalUsd: ex?.subtotalUsd,
        taxUsd: ex?.taxUsd,
        totalUsd: first?.unitPriceUsd ?? ex?.totalUsd,
        name: first?.name ?? draft.subject,
        brand: first?.brand,
        model: first?.model,
        serialNumber: first?.serialNumber,
        category: first?.category,
        notes: first?.notes ?? (draft.rawTextExcerpt ? draft.rawTextExcerpt.slice(0, 400) : undefined),
      },
    });
  }

  return (
    <section className="panel">
      <div className="section-head">
        <div>
          <h2>Email Capture Inbox (Needs Review)</h2>
          <p className="muted small">
            Order confirmation emails forwarded to your private capture address appear here for
            1-click review before entering your Vault.
          </p>
        </div>
        <button type="button" className="btn btn-small" onClick={() => void onRefresh()}>
          Refresh
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {pendingDrafts.length === 0 ? (
        <div className="empty-state">
          <p>
            <strong>Inbox is clear.</strong> Forward any order confirmation email to your private
            Cloudflare Email Routing address to queue it here automatically.
          </p>
        </div>
      ) : (
        <div className="card-list">
          {pendingDrafts.map((draft) => {
            const ex = draft.extracted;
            const isBusy = busyId === draft.id;
            return (
              <article key={draft.id} className="preset-card">
                <div className="preset-card-head">
                  <div>
                    <strong>{draft.subject}</strong>
                    <p className="muted small">
                      From: {draft.fromAddress} · Received:{' '}
                      {new Date(draft.receivedAt).toLocaleString()}
                    </p>
                  </div>
                  <span className="pill pill-warn">Needs Review</span>
                </div>

                {draft.extractionError && (
                  <p className="small" style={{ color: 'var(--danger, #f87171)', marginTop: '0.5rem' }}>
                    Extraction note: {draft.extractionError}
                  </p>
                )}

                {ex && (
                  <div style={{ marginTop: '0.75rem' }}>
                    <p className="small">
                      <strong>Merchant:</strong> {ex.merchantName ?? 'Unknown'}
                      {ex.orderNumber ? ` · Order #${ex.orderNumber}` : ''}
                      {ex.purchaseDate ? ` · Date: ${ex.purchaseDate}` : ''}
                      {ex.totalUsd !== undefined ? ` · Total: $${ex.totalUsd.toFixed(2)}` : ''}
                      {ex.cardLast4 ? ` · Card •••• ${ex.cardLast4}` : ''}
                    </p>

                    {ex.lineItems.length > 0 && (
                      <div style={{ marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                        {ex.lineItems.map((line, idx) => (
                          <label
                            key={idx}
                            style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontSize: '0.9rem' }}
                          >
                            <input
                              type="checkbox"
                              checked={isLineSelected(draft.id, idx)}
                              onChange={() => toggleLine(draft.id, idx)}
                            />
                            <span>
                              <strong>{line.name}</strong>
                              {line.brand ? ` (${line.brand})` : ''}
                              {line.unitPriceUsd !== undefined
                                ? ` — $${line.unitPriceUsd.toFixed(2)}`
                                : ''}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {draft.attachments.length > 0 && (
                  <div style={{ marginTop: '0.6rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {draft.attachments.map((att, idx) => (
                      <a
                        key={att.r2Key}
                        href={api.inboxAttachmentUrl(draft.id, idx)}
                        target="_blank"
                        rel="noreferrer"
                        className="pill"
                      >
                        📎 {att.filename}
                      </a>
                    ))}
                  </div>
                )}

                <div className="row-actions" style={{ marginTop: '0.85rem' }}>
                  {ex && ex.lineItems.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-small"
                      disabled={isBusy}
                      onClick={() => void handleApprove(draft)}
                    >
                      {isBusy ? 'Approving...' : 'Approve & Add to Vault'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={isBusy}
                    onClick={() => openDraftInForm(draft)}
                  >
                    Open in Form
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-small"
                    disabled={isBusy}
                    onClick={() => void handleDiscard(draft.id)}
                  >
                    Discard
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
