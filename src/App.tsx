import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays, getTodayChicagoIso } from '../shared/coverageEngine';
import type {
  InboxDraft,
  ItemAction,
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
import {
  BrandShieldIcon,
  HomeIcon,
  InboxIcon,
  MoonIcon,
  SlidersIcon,
  SparklesIcon,
  SunIcon,
  VaultIcon,
} from './components/Icons';
import { InboxReviewView } from './components/InboxReviewView';
import { ItemDetail } from './components/ItemDetail';
import { ItemForm, type StagedAttachments } from './components/ItemForm';
import { PaymentCardsTab } from './components/PaymentCardsTab';
import { PlansTab } from './components/PlansTab';
import { RetailersTab } from './components/RetailersTab';
import { ToastContainer, useToasts } from './components/ToastContainer';
import { useTheme } from './components/uiHelpers';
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

function parseRouteHash(hash: string): { section?: Section; itemMode?: ItemViewMode } {
  const clean = hash.replace(/^#\/?/, '').trim();
  if (!clean || clean === 'home') return { section: 'home', itemMode: { kind: 'none' } };
  if (clean === 'vault') return { section: 'vault', itemMode: { kind: 'none' } };
  if (clean === 'inbox') return { section: 'inbox', itemMode: { kind: 'none' } };
  if (clean === 'presets') return { section: 'presets', itemMode: { kind: 'none' } };
  if (clean === 'capture') return { itemMode: { kind: 'capture' } };
  if (clean === 'add') return { itemMode: { kind: 'add' } };
  if (clean.startsWith('item/')) {
    const id = decodeURIComponent(clean.slice(5));
    if (id) return { itemMode: { kind: 'detail', itemId: id } };
  }
  if (clean.startsWith('edit/')) {
    const id = decodeURIComponent(clean.slice(5));
    if (id) return { itemMode: { kind: 'edit', itemId: id } };
  }
  return {};
}

function buildRouteHash(section: Section, itemMode: ItemViewMode): string {
  if (itemMode.kind === 'detail') return `#item/${encodeURIComponent(itemMode.itemId)}`;
  if (itemMode.kind === 'edit') return `#edit/${encodeURIComponent(itemMode.itemId)}`;
  if (itemMode.kind === 'capture') return '#capture';
  if (itemMode.kind === 'add') return '#add';
  return `#${section}`;
}

function describeActionToast(action: ItemAction): string {
  switch (action.action) {
    case 'dismiss_return':
      return 'Marked as Kept (return window dismissed)';
    case 'restore_return':
      return 'Return window restored';
    case 'start_return':
      return 'Return marked pending refund';
    case 'confirm_refund':
      return 'Refund confirmed';
    case 'open_claim':
      return 'Warranty claim opened';
    case 'update_claim':
      return 'Claim / return tracking updated';
    case 'snooze_layer':
      return action.snoozedUntil ? `Alerts snoozed until ${action.snoozedUntil}` : 'Alerts unsnoozed';
    case 'mute_layer':
      return action.alertsMuted ? 'Layer alerts muted' : 'Layer alerts unmuted';
    case 'set_status':
      return `Item status updated to ${action.status.replace(/_/g, ' ')}`;
  }
}

export function App() {
  const initialRoute =
    typeof window !== 'undefined' ? parseRouteHash(window.location.hash) : {};
  const [section, setSection] = useState<Section>(initialRoute.section ?? 'home');
  const [presetTab, setPresetTab] = useState<PresetTab>('cards');
  const [itemMode, setItemMode] = useState<ItemViewMode>(
    initialRoute.itemMode ?? { kind: 'none' }
  );

  const [theme, toggleTheme] = useTheme();
  const { toasts, pushToast, dismiss } = useToasts();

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
  const syncingHashRef = useRef(false);

  const todayIso = getTodayChicagoIso();

  const syncHash = useCallback((nextSection: Section, nextMode: ItemViewMode) => {
    const target = buildRouteHash(nextSection, nextMode);
    if (window.location.hash !== target) {
      syncingHashRef.current = true;
      window.history.pushState(null, '', target);
      syncingHashRef.current = false;
    }
  }, []);

  const navigateSection = useCallback(
    (next: Section) => {
      setSection(next);
      setItemMode({ kind: 'none' });
      syncHash(next, { kind: 'none' });
    },
    [syncHash]
  );

  const navigateMode = useCallback(
    (nextMode: ItemViewMode, nextSection?: Section) => {
      const resolvedSection = nextSection ?? section;
      if (nextSection) setSection(nextSection);
      setItemMode(nextMode);
      syncHash(resolvedSection, nextMode);
    },
    [section, syncHash]
  );

  useEffect(() => {
    const onHashChange = () => {
      if (syncingHashRef.current) return;
      const parsed = parseRouteHash(window.location.hash);
      if (parsed.section) setSection(parsed.section);
      if (parsed.itemMode) setItemMode(parsed.itemMode);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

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
      window.history.replaceState({}, '', `${window.location.pathname}#item/${encodeURIComponent(itemId)}`);
    } else {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [loading, items]);

  async function confirmDeepLinkAction() {
    if (!pendingDeepLink) return;
    setDeepLinkBusy(true);
    try {
      const action: ItemAction =
        pendingDeepLink.kind === 'dismiss_return'
          ? { action: 'dismiss_return' }
          : {
              action: 'snooze_layer',
              layerId: pendingDeepLink.layerId,
              snoozedUntil: addDays(todayIso, 7),
            };
      const updated = await api.runItemAction(pendingDeepLink.itemId, action);
      setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
      setPendingDeepLink(null);
      pushToast(describeActionToast(action));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to apply email action');
    } finally {
      setDeepLinkBusy(false);
    }
  }

  const activeItem =
    itemMode.kind === 'detail' || itemMode.kind === 'edit'
      ? items.find((i) => i.id === itemMode.itemId) ?? null
      : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <button
            type="button"
            className="brand"
            onClick={() => navigateSection('home')}
            title="Go to Home Action Queue"
          >
            <span className="brand-mark" aria-hidden="true">
              <BrandShieldIcon size={22} />
            </span>
            <div>
              <h1>Warranty Tracker</h1>
              <p className="muted small">Layered return &amp; warranty vault</p>
            </div>
          </button>

          <div className="topbar-right">
            <nav className="nav-tabs" aria-label="Main navigation">
              <button
                type="button"
                className={`nav-tab ${section === 'home' && itemMode.kind === 'none' ? 'active' : ''}`}
                onClick={() => navigateSection('home')}
              >
                <HomeIcon size={15} />
                Home
              </button>
              <button
                type="button"
                className={`nav-tab ${
                  (section === 'vault' && itemMode.kind === 'none') ||
                  itemMode.kind === 'detail' ||
                  itemMode.kind === 'edit'
                    ? 'active'
                    : ''
                }`}
                onClick={() => navigateSection('vault')}
              >
                <VaultIcon size={15} />
                Vault
                <span className="nav-badge">{items.length}</span>
              </button>
              <button
                type="button"
                className={`nav-tab ${section === 'inbox' && itemMode.kind === 'none' ? 'active' : ''}`}
                onClick={() => navigateSection('inbox')}
              >
                <InboxIcon size={15} />
                Inbox
                {inboxDrafts.length > 0 && (
                  <span className="nav-badge nav-badge-alert">{inboxDrafts.length}</span>
                )}
              </button>
              <button
                type="button"
                className={`nav-tab ${section === 'presets' && itemMode.kind === 'none' ? 'active' : ''}`}
                onClick={() => navigateSection('presets')}
              >
                <SlidersIcon size={15} />
                Settings
              </button>
            </nav>

            <div className="topbar-actions">
              <button
                type="button"
                className="btn btn-primary btn-small"
                onClick={() => navigateMode({ kind: 'capture' })}
                title="AI Capture from email, PDF, or receipt photo"
              >
                <SparklesIcon size={14} />
                Capture
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {theme === 'dark' ? <SunIcon size={17} /> : <MoonIcon size={17} />}
              </button>
            </div>
          </div>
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
          <div
            className="alert"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
              flexWrap: 'wrap',
            }}
          >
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
          <div className="detail-stack" aria-busy="true" aria-label="Loading vault">
            <section className="panel">
              <div className="skeleton-line" style={{ width: '180px', height: '20px', marginBottom: '0.5rem' }} />
              <div className="skeleton-line" style={{ width: '320px', maxWidth: '80%', marginBottom: '1rem' }} />
              <div className="stat-grid">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="skeleton-card">
                    <div className="skeleton-line" style={{ width: '60%', height: '11px' }} />
                    <div className="skeleton-line" style={{ width: '35%', height: '26px' }} />
                    <div className="skeleton-line" style={{ width: '75%', height: '11px' }} />
                  </div>
                ))}
              </div>
            </section>
            <section className="panel">
              <div className="skeleton-line" style={{ width: '210px', height: '18px', marginBottom: '0.85rem' }} />
              <div className="card-list">
                {[0, 1].map((idx) => (
                  <div key={idx} className="skeleton-card">
                    <div className="skeleton-line" style={{ width: '50%', height: '16px' }} />
                    <div className="skeleton-line" style={{ width: '70%', height: '12px' }} />
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : itemMode.kind === 'capture' ? (
          <AiCaptureView
            cards={cards}
            retailers={retailers}
            onItemsCreated={(createdList) => {
              setItems((prev) => [...createdList, ...prev]);
              pushToast(
                createdList.length === 1
                  ? `Added "${createdList[0].name}" to vault`
                  : `Added ${createdList.length} items to vault`
              );
              if (createdList.length === 1) {
                navigateMode({ kind: 'detail', itemId: createdList[0].id });
              } else {
                navigateSection('vault');
              }
            }}
            onOpenInFullForm={(draft) => navigateMode({ kind: 'add', draft })}
            onCancel={() => navigateMode({ kind: 'none' })}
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
              pushToast(`Saved "${created.name}" to vault`);
              navigateMode({ kind: 'detail', itemId: created.id });
            }}
            onCancel={() => navigateMode({ kind: 'none' })}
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
              pushToast(`Updated "${updated.name}"`);
              navigateMode({ kind: 'detail', itemId: updated.id });
            }}
            onCancel={() => navigateMode({ kind: 'detail', itemId: activeItem.id })}
          />
        ) : itemMode.kind === 'detail' && activeItem ? (
          <ItemDetail
            item={activeItem}
            cards={cards}
            retailers={retailers}
            todayIso={todayIso}
            onBack={() => navigateMode({ kind: 'none' })}
            onEdit={() => navigateMode({ kind: 'edit', itemId: activeItem.id })}
            onDelete={async () => {
              const name = activeItem.name;
              await api.deleteItem(activeItem.id);
              setItems((prev) => prev.filter((i) => i.id !== activeItem.id));
              pushToast(`Deleted "${name}"`, 'info');
              navigateMode({ kind: 'none' });
            }}
            onAction={async (action) => {
              const updated = await api.runItemAction(activeItem.id, action);
              setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
              pushToast(describeActionToast(action));
            }}
            onAttachmentAdded={(attachment) => {
              setItems((prev) =>
                prev.map((i) =>
                  i.id === activeItem.id
                    ? { ...i, attachments: [attachment, ...i.attachments] }
                    : i
                )
              );
              pushToast(`Uploaded "${attachment.filename}"`);
            }}
            onAttachmentDeleted={(attachmentId) => {
              setItems((prev) =>
                prev.map((i) =>
                  i.id === activeItem.id
                    ? { ...i, attachments: i.attachments.filter((a) => a.id !== attachmentId) }
                    : i
                )
              );
              pushToast('Attachment deleted', 'info');
            }}
            onNotify={(msg, tone) => pushToast(msg, tone)}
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
              pushToast('Serial metadata updated from photo');
            }}
          />
        ) : section === 'home' ? (
          <HomeActionQueue
            items={items}
            cards={cards}
            retailers={retailers}
            todayIso={todayIso}
            onAddItem={() => navigateMode({ kind: 'add' })}
            onAiCapture={() => navigateMode({ kind: 'capture' })}
            onOpenItem={(itemId) => navigateMode({ kind: 'detail', itemId })}
            onItemAction={async (itemId, action) => {
              const updated = await api.runItemAction(itemId, action);
              setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
              pushToast(describeActionToast(action));
            }}
            onNotify={(msg, tone) => pushToast(msg, tone)}
          />
        ) : section === 'vault' ? (
          <VaultView
            items={items}
            cards={cards}
            retailers={retailers}
            todayIso={todayIso}
            onAddItem={() => navigateMode({ kind: 'add' })}
            onAiCapture={() => navigateMode({ kind: 'capture' })}
            onOpenItem={(itemId) => navigateMode({ kind: 'detail', itemId })}
          />
        ) : section === 'inbox' ? (
          <InboxReviewView
            drafts={inboxDrafts}
            cards={cards}
            retailers={retailers}
            onRefresh={async () => {
              const res = await api.listInboxDrafts('needs_review');
              setInboxDrafts(res.drafts);
              pushToast('Inbox refreshed', 'info');
            }}
            onApproved={(createdList, draftId) => {
              setItems((prev) => [...createdList, ...prev]);
              setInboxDrafts((prev) => prev.filter((d) => d.id !== draftId));
              pushToast(
                createdList.length === 1
                  ? `Approved "${createdList[0].name}" into vault`
                  : `Approved ${createdList.length} items into vault`
              );
              if (createdList.length === 1) {
                navigateMode({ kind: 'detail', itemId: createdList[0].id });
              }
            }}
            onDiscarded={(draftId) => {
              setInboxDrafts((prev) => prev.filter((d) => d.id !== draftId));
              pushToast('Draft discarded', 'info');
            }}
            onOpenInFullForm={(draft) => navigateMode({ kind: 'add', draft })}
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
                  pushToast(`Added card "${created.nickname}"`);
                }}
                onUpdate={async (id, input) => {
                  const updated = await api.updateCard(id, input);
                  setCards((prev) =>
                    prev
                      .map((c) => (c.id === id ? updated : c))
                      .sort((a, b) => a.nickname.localeCompare(b.nickname))
                  );
                  pushToast(`Updated card "${updated.nickname}"`);
                }}
                onDelete={async (id) => {
                  await api.deleteCard(id);
                  setCards((prev) => prev.filter((c) => c.id !== id));
                  pushToast('Payment card deleted', 'info');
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
                  pushToast(`Added retailer "${created.name}"`);
                }}
                onUpdate={async (id, input) => {
                  const updated = await api.updateRetailer(id, input);
                  setRetailers((prev) =>
                    prev
                      .map((r) => (r.id === id ? updated : r))
                      .sort((a, b) => a.name.localeCompare(b.name))
                  );
                  pushToast(`Updated retailer "${updated.name}"`);
                }}
                onDelete={async (id) => {
                  await api.deleteRetailer(id);
                  setRetailers((prev) => prev.filter((r) => r.id !== id));
                  pushToast('Retailer preset deleted', 'info');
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
                  pushToast(`Added plan "${created.provider}"`);
                }}
                onUpdate={async (id, input) => {
                  const updated = await api.updatePlan(id, input);
                  setPlans((prev) =>
                    prev
                      .map((p) => (p.id === id ? updated : p))
                      .sort((a, b) => a.provider.localeCompare(b.provider))
                  );
                  pushToast(`Updated plan "${updated.provider}"`);
                }}
                onDelete={async (id) => {
                  await api.deletePlan(id);
                  setPlans((prev) => prev.filter((p) => p.id !== id));
                  pushToast('Plan template deleted', 'info');
                }}
              />
            )}

            {presetTab === 'alerts_backup' && (
              <AlertsAndBackupTab
                onOpenItem={(itemId) => navigateMode({ kind: 'detail', itemId })}
                onRestored={async () => {
                  await loadAll();
                  pushToast('Backup restored successfully');
                }}
              />
            )}
          </>
        )}
      </main>

      <ToastContainer toasts={toasts} onDismiss={dismiss} />
      <BuildFooter />
    </div>
  );
}
