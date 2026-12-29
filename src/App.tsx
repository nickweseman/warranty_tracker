import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays, getTodayChicagoIso } from '../shared/coverageEngine';
import type {
  InboxDraft,
  ItemWithDetails,
  PaymentCard,
  PlanTemplate,
  RetailerPreset,
} from '../shared/schemas';
import { api, type HealthResponse } from './api/client';
import { AiCaptureView, type AiPrefillDraft } from './components/AiCaptureView';
import { AlertsAndBackupTab } from './components/AlertsAndBackupTab';
import { BuildFooter } from './components/BuildFooter';
import { HomeActionQueue } from './components/HomeActionQueue';
import { InboxReviewView } from './components/InboxReviewView';
import { ItemDetail } from './components/ItemDetail';
import { ItemForm, type StagedAttachments } from './components/ItemForm';
import { PaymentCardsTab } from './components/PaymentCardsTab';
import { PlansTab } from './components/PlansTab';
import { RetailersTab } from './components/RetailersTab';
import { VaultView } from './components/VaultView';

type Section = 'home' | 'vault' | 'inbox' | 'presets';
type PresetTab = 'cards' | 'retailers' | 'plans' | 'alerts_backup';
type DeepLinkAction =
  | { kind: 'dismiss_return'; itemId: string }
  | { kind: 'snooze_layer'; itemId: string; layerId: string };
type ItemViewMode =
  | { kind: 'none' }
  | { kind: 'add'; draft?: AiPrefillDraft | null }
  | { kind: 'capture' }
  | { kind: 'detail'; itemId: string }
  | { kind: 'edit'; itemId: string };

export function App() {
  const [section, setSection] = useState<Section>('home');
  const [presetTab, setPresetTab] = useState<PresetTab>('cards');
  const [itemMode, setItemMode] = useState<ItemViewMode>({ kind: 'none' });

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [items, setItems] = useState<ItemWithDetails[]>([]);
  const [inboxDrafts, setInboxDrafts] = useState<InboxDraft[]>([]);
  const [cards, setCards] = useState<PaymentCard[]>([]);
  const [retailers, setRetailers] = useState<RetailerPreset[]>([]);
  const [plans, setPlans] = useState<PlanTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingDeepLink, setPendingDeepLink] = useState<DeepLinkAction | null>(null);
  const [deepLinkBusy, setDeepLinkBusy] = useState(false);
  const deepLinkHandledRef = useRef(false);

  const todayIso = getTodayChicagoIso();

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [h, it, c, r, p, inboxRes] = await Promise.all([
        api.health().catch((err) => {
          setHealthError(err instanceof Error ? err.message : 'Health check unavailable');
          return null;
        }),
        api.listItems(),
        api.listCards(),
        api.listRetailers(),
        api.listPlans(),
        api.listInboxDrafts('needs_review').catch(() => ({ drafts: [], needsReviewCount: 0 })),
      ]);
      if (h) {
        setHealth(h);
        setHealthError(null);
      }
      setItems(it);
      setCards(c);
      setRetailers(r);
      setPlans(p);
      setInboxDrafts(inboxRes.drafts);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load data from API');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (loading || deepLinkHandledRef.current) return;
    deepLinkHandledRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const itemId = params.get('item');
    if (!itemId) return;

    const exists = items.some((i) => i.id === itemId);
    if (exists) {
      setItemMode({ kind: 'detail', itemId });
      const action = params.get('action');
      const layerId = params.get('layer');
      if (action === 'dismiss_return') {
        setPendingDeepLink({ kind: 'dismiss_return', itemId });
      } else if (action === 'snooze_layer' && layerId) {
        setPendingDeepLink({ kind: 'snooze_layer', itemId, layerId });
      }
    }

    window.history.replaceState({}, '', window.location.pathname);
  }, [loading, items]);

  async function confirmDeepLinkAction() {
    if (!pendingDeepLink) return;
    setDeepLinkBusy(true);
    try {
      const updated =
        pendingDeepLink.kind === 'dismiss_return'
          ? await api.runItemAction(pendingDeepLink.itemId, { action: 'dismiss_return' })
          : await api.runItemAction(pendingDeepLink.itemId, {
              action: 'snooze_layer',
              layerId: pendingDeepLink.layerId,
              snoozedUntil: addDays(todayIso, 7),
            });
      setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
      setPendingDeepLink(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to apply email action');
    } finally {
      setDeepLinkBusy(false);
    }
  }

  function navigateSection(next: Section) {
    setSection(next);
    setItemMode({ kind: 'none' });
  }

  const activeItem =
    itemMode.kind === 'detail' || itemMode.kind === 'edit'
      ? items.find((i) => i.id === itemMode.itemId) ?? null
      : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              ✓
            </span>
            <div>
              <h1>Warranty Tracker</h1>
              <p className="muted small">Layered return &amp; warranty vault</p>
            </div>
          </div>
          <nav className="nav-tabs" aria-label="Main navigation">
            <button
              type="button"
              className={`nav-tab ${section === 'home' && itemMode.kind === 'none' ? 'active' : ''}`}
              onClick={() => navigateSection('home')}
            >
              Home
            </button>
            <button
              type="button"
              className={`nav-tab ${section === 'vault' || itemMode.kind !== 'none' ? 'active' : ''}`}
              onClick={() => navigateSection('vault')}
            >
              Vault ({items.length})
            </button>
            <button
              type="button"
              className={`nav-tab ${section === 'inbox' && itemMode.kind === 'none' ? 'active' : ''}`}
              onClick={() => navigateSection('inbox')}
            >
              Inbox{inboxDrafts.length > 0 ? ` (${inboxDrafts.length})` : ''}
            </button>
            <button
              type="button"
              className={`nav-tab ${section === 'presets' && itemMode.kind === 'none' ? 'active' : ''}`}
              onClick={() => navigateSection('presets')}
            >
              Presets &amp; Settings
            </button>
          </nav>
        </div>
      </header>

      <main className="container">
        {loadError && (
          <div className="alert alert-error">
            <strong>API unavailable:</strong> {loadError}{' '}
            <button type="button" className="btn btn-small" onClick={() => void loadAll()}>
              Retry
            </button>
          </div>
        )}

        {pendingDeepLink && (
          <div className="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <span>
              <strong>Alert email action:</strong>{' '}
              {pendingDeepLink.kind === 'dismiss_return'
                ? 'Mark this item as Kept (Dismiss Return Window)?'
                : 'Snooze alerts on this coverage layer for 7 days?'}
            </span>
            <span className="row-actions">
              <button
                type="button"
                className="btn btn-primary btn-small"
                disabled={deepLinkBusy}
                onClick={() => void confirmDeepLinkAction()}
              >
                {deepLinkBusy ? 'Applying...' : 'Confirm'}
              </button>
              <button
                type="button"
                className="btn btn-small"
                disabled={deepLinkBusy}
                onClick={() => setPendingDeepLink(null)}
              >
                Cancel
              </button>
            </span>
          </div>
        )}

        {loading ? (
          <div className="panel">
            <p className="muted">Loading vault from D1...</p>
          </div>
        ) : itemMode.kind === 'capture' ? (
          <AiCaptureView
            cards={cards}
            retailers={retailers}
            onItemsCreated={(createdList) => {
              setItems((prev) => [...createdList, ...prev]);
              if (createdList.length === 1) {
                setItemMode({ kind: 'detail', itemId: createdList[0].id });
              } else {
                setSection('vault');
                setItemMode({ kind: 'none' });
              }
            }}
            onOpenInFullForm={(draft) => setItemMode({ kind: 'add', draft })}
            onCancel={() => setItemMode({ kind: 'none' })}
          />
        ) : itemMode.kind === 'add' ? (
          <ItemForm
            prefillDraft={itemMode.draft}
            cards={cards}
            retailers={retailers}
            plans={plans}
            onSave={async (input, staged?: StagedAttachments) => {
              let created = await api.createItem(input);
              const addedAttachments = [];
              if (staged?.receipt) {
                addedAttachments.push(
                  await api.uploadAttachment(created.id, staged.receipt, 'receipt')
                );
              }
              if (staged?.serialPhoto) {
                addedAttachments.push(
                  await api.uploadAttachment(created.id, staged.serialPhoto, 'serial_photo')
                );
              }
              if (addedAttachments.length > 0) {
                created = {
                  ...created,
                  attachments: [...addedAttachments, ...created.attachments],
                };
              }
              setItems((prev) => [created, ...prev]);
              setItemMode({ kind: 'detail', itemId: created.id });
            }}
            onCancel={() => setItemMode({ kind: 'none' })}
          />
        ) : itemMode.kind === 'edit' && activeItem ? (
          <ItemForm
            initialItem={activeItem}
            cards={cards}
            retailers={retailers}
            plans={plans}
            onSave={async (input, staged?: StagedAttachments) => {
              let updated = await api.updateItem(activeItem.id, input);
              if (staged?.serialPhoto) {
                const att = await api.uploadAttachment(
                  activeItem.id,
                  staged.serialPhoto,
                  'serial_photo'
                );
                updated = { ...updated, attachments: [att, ...updated.attachments] };
              }
              setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
              setItemMode({ kind: 'detail', itemId: updated.id });
            }}
            onCancel={() => setItemMode({ kind: 'detail', itemId: activeItem.id })}
          />
        ) : itemMode.kind === 'detail' && activeItem ? (
          <ItemDetail
            item={activeItem}
            cards={cards}
            retailers={retailers}
            todayIso={todayIso}
            onBack={() => setItemMode({ kind: 'none' })}
            onEdit={() => setItemMode({ kind: 'edit', itemId: activeItem.id })}
            onDelete={async () => {
              await api.deleteItem(activeItem.id);
              setItems((prev) => prev.filter((i) => i.id !== activeItem.id));
              setItemMode({ kind: 'none' });
            }}
            onAction={async (action) => {
              const updated = await api.runItemAction(activeItem.id, action);
              setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
            }}
            onAttachmentAdded={(attachment) => {
              setItems((prev) =>
                prev.map((i) =>
                  i.id === activeItem.id
                    ? { ...i, attachments: [attachment, ...i.attachments] }
                    : i
                )
              );
            }}
            onAttachmentDeleted={(attachmentId) => {
              setItems((prev) =>
                prev.map((i) =>
                  i.id === activeItem.id
                    ? { ...i, attachments: i.attachments.filter((a) => a.id !== attachmentId) }
                    : i
                )
              );
            }}
            onSerialExtracted={async (serial) => {
              if (!serial.serialNumber && !serial.model && !serial.brand) return;
              const updated = await api.updateItem(activeItem.id, {
                name: activeItem.name,
                brand: activeItem.brand ?? serial.brand,
                model: activeItem.model ?? serial.model,
                serialNumber: serial.serialNumber ?? activeItem.serialNumber,
                category: activeItem.category,
                notes: activeItem.notes,
                channel: activeItem.channel,
                merchantName: activeItem.merchantName,
                retailerPresetId: activeItem.retailerPresetId,
                orderNumber: activeItem.orderNumber,
                purchaseDate: activeItem.purchaseDate,
                deliveryDate: activeItem.deliveryDate,
                subtotalUsd: activeItem.subtotalUsd,
                taxUsd: activeItem.taxUsd,
                totalUsd: activeItem.totalUsd,
                currency: activeItem.currency,
                paymentCardId: activeItem.paymentCardId,
                orderUrl: activeItem.orderUrl,
                status: activeItem.status,
                refundExpectedUsd: activeItem.refundExpectedUsd,
                refundConfirmedDate: activeItem.refundConfirmedDate,
                activeClaim: activeItem.activeClaim ?? null,
                coverageLayers: activeItem.coverageLayers.map((l) => ({
                  id: l.id,
                  kind: l.kind,
                  providerName: l.providerName,
                  policyNumber: l.policyNumber,
                  startDate: l.startDate,
                  endDate: l.endDate,
                  freeReturn: l.freeReturn,
                  deductibleUsd: l.deductibleUsd,
                  coverageCapUsd: l.coverageCapUsd,
                  portalUrl: l.portalUrl,
                  phone: l.phone,
                  termsSummary: l.termsSummary,
                  requiredDocs: l.requiredDocs,
                  alertsMuted: l.alertsMuted,
                  snoozedUntil: l.snoozedUntil,
                })),
              });
              setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
            }}
          />
        ) : section === 'home' ? (
          <HomeActionQueue
            items={items}
            cards={cards}
            retailers={retailers}
            todayIso={todayIso}
            onAddItem={() => setItemMode({ kind: 'add' })}
            onAiCapture={() => setItemMode({ kind: 'capture' })}
            onOpenItem={(itemId) => setItemMode({ kind: 'detail', itemId })}
            onItemAction={async (itemId, action) => {
              const updated = await api.runItemAction(itemId, action);
              setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
            }}
          />
        ) : section === 'vault' ? (
          <VaultView
            items={items}
            cards={cards}
            retailers={retailers}
            todayIso={todayIso}
            onAddItem={() => setItemMode({ kind: 'add' })}
            onAiCapture={() => setItemMode({ kind: 'capture' })}
            onOpenItem={(itemId) => setItemMode({ kind: 'detail', itemId })}
          />
        ) : section === 'inbox' ? (
          <InboxReviewView
            drafts={inboxDrafts}
            cards={cards}
            retailers={retailers}
            onRefresh={async () => {
              const res = await api.listInboxDrafts('needs_review');
              setInboxDrafts(res.drafts);
            }}
            onApproved={(createdList, draftId) => {
              setItems((prev) => [...createdList, ...prev]);
              setInboxDrafts((prev) => prev.filter((d) => d.id !== draftId));
              if (createdList.length === 1) {
                setItemMode({ kind: 'detail', itemId: createdList[0].id });
              }
            }}
            onDiscarded={(draftId) => {
              setInboxDrafts((prev) => prev.filter((d) => d.id !== draftId));
            }}
            onOpenInFullForm={(draft) => setItemMode({ kind: 'add', draft })}
          />
        ) : (
          <>
            <div className="panel" style={{ marginBottom: '1rem' }}>
              <div className="preset-card-head">
                <div>
                  <strong>Cloud Storage &amp; AI Status</strong>
                  <p className="muted small">
                    {health
                      ? `D1: ${health.db} · R2: ${health.r2} · Gemini AI: ${
                          health.ai ?? 'unknown'
                        } · Build ${health.buildSha}`
                      : healthError ?? 'Checking bindings...'}
                  </p>
                </div>
                <span className={`pill ${health?.ok ? 'pill-ready' : 'pill-warn'}`}>
                  {health ? (health.ok ? 'Online' : 'Degraded') : 'Unknown'}
                </span>
              </div>
            </div>

            <div className="subtabs" role="tablist" aria-label="Preset categories">
              <button
                type="button"
                role="tab"
                aria-selected={presetTab === 'cards'}
                className={`subtab ${presetTab === 'cards' ? 'active' : ''}`}
                onClick={() => setPresetTab('cards')}
              >
                Payment Cards ({cards.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={presetTab === 'retailers'}
                className={`subtab ${presetTab === 'retailers' ? 'active' : ''}`}
                onClick={() => setPresetTab('retailers')}
              >
                Retailers ({retailers.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={presetTab === 'plans'}
                className={`subtab ${presetTab === 'plans' ? 'active' : ''}`}
                onClick={() => setPresetTab('plans')}
              >
                3rd-Party Plans ({plans.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={presetTab === 'alerts_backup'}
                className={`subtab ${presetTab === 'alerts_backup' ? 'active' : ''}`}
                onClick={() => setPresetTab('alerts_backup')}
              >
                Alerts &amp; Backup
              </button>
            </div>

            {presetTab === 'cards' && (
              <PaymentCardsTab
                cards={cards}
                onCreate={async (input) => {
                  const created = await api.createCard(input);
                  setCards((prev) =>
                    [...prev, created].sort((a, b) => a.nickname.localeCompare(b.nickname))
                  );
                }}
                onUpdate={async (id, input) => {
                  const updated = await api.updateCard(id, input);
                  setCards((prev) =>
                    prev
                      .map((c) => (c.id === id ? updated : c))
                      .sort((a, b) => a.nickname.localeCompare(b.nickname))
                  );
                }}
                onDelete={async (id) => {
                  await api.deleteCard(id);
                  setCards((prev) => prev.filter((c) => c.id !== id));
                }}
              />
            )}

            {presetTab === 'retailers' && (
              <RetailersTab
                retailers={retailers}
                onCreate={async (input) => {
                  const created = await api.createRetailer(input);
                  setRetailers((prev) =>
                    [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
                  );
                }}
                onUpdate={async (id, input) => {
                  const updated = await api.updateRetailer(id, input);
                  setRetailers((prev) =>
                    prev
                      .map((r) => (r.id === id ? updated : r))
                      .sort((a, b) => a.name.localeCompare(b.name))
                  );
                }}
                onDelete={async (id) => {
                  await api.deleteRetailer(id);
                  setRetailers((prev) => prev.filter((r) => r.id !== id));
                }}
              />
            )}

            {presetTab === 'plans' && (
              <PlansTab
                plans={plans}
                onCreate={async (input) => {
                  const created = await api.createPlan(input);
                  setPlans((prev) =>
                    [...prev, created].sort((a, b) => a.provider.localeCompare(b.provider))
                  );
                }}
                onUpdate={async (id, input) => {
                  const updated = await api.updatePlan(id, input);
                  setPlans((prev) =>
                    prev
                      .map((p) => (p.id === id ? updated : p))
                      .sort((a, b) => a.provider.localeCompare(b.provider))
                  );
                }}
                onDelete={async (id) => {
                  await api.deletePlan(id);
                  setPlans((prev) => prev.filter((p) => p.id !== id));
                }}
              />
            )}

            {presetTab === 'alerts_backup' && (
              <AlertsAndBackupTab
                onOpenItem={(itemId) => setItemMode({ kind: 'detail', itemId })}
                onRestored={loadAll}
              />
            )}
          </>
        )}
      </main>

      <BuildFooter />
    </div>
  );
}
