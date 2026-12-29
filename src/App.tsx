import { useCallback, useEffect, useState } from 'react';
import type { PaymentCard, PlanTemplate, RetailerPreset } from '../shared/schemas';
import { api, type HealthResponse } from './api/client';
import { BuildFooter } from './components/BuildFooter';
import { PaymentCardsTab } from './components/PaymentCardsTab';
import { PlansTab } from './components/PlansTab';
import { RetailersTab } from './components/RetailersTab';

type Section = 'overview' | 'presets';
type PresetTab = 'cards' | 'retailers' | 'plans';

export function App() {
  const [section, setSection] = useState<Section>('presets');
  const [presetTab, setPresetTab] = useState<PresetTab>('cards');

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [cards, setCards] = useState<PaymentCard[]>([]);
  const [retailers, setRetailers] = useState<RetailerPreset[]>([]);
  const [plans, setPlans] = useState<PlanTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [h, c, r, p] = await Promise.all([
        api.health().catch((err) => {
          setHealthError(err instanceof Error ? err.message : 'Health check unavailable');
          return null;
        }),
        api.listCards(),
        api.listRetailers(),
        api.listPlans(),
      ]);
      if (h) {
        setHealth(h);
        setHealthError(null);
      }
      setCards(c);
      setRetailers(r);
      setPlans(p);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load data from API');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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
              className={`nav-tab ${section === 'overview' ? 'active' : ''}`}
              onClick={() => setSection('overview')}
            >
              Overview
            </button>
            <button
              type="button"
              className={`nav-tab ${section === 'presets' ? 'active' : ''}`}
              onClick={() => setSection('presets')}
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

        {section === 'overview' && (
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Foundation Status (Phase 0)</h2>
                <p className="muted">
                  Configure your payment cards, retailer return rules, and 3rd-party plan templates
                  now. Item tracking, coverage timelines, and LLM Claim Packets arrive in Phase 1.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setSection('presets')}
              >
                Manage Presets
              </button>
            </div>

            <div className="stat-grid">
              <div className="stat-card">
                <span className="stat-label">Payment Cards</span>
                <strong className="stat-value">{loading ? '—' : cards.length}</strong>
                <span className="muted small">Extended warranty &amp; return protection</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Retailer Presets</span>
                <strong className="stat-value">{loading ? '—' : retailers.length}</strong>
                <span className="muted small">Return windows &amp; holiday rules</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">3rd-Party Plans</span>
                <strong className="stat-value">{loading ? '—' : plans.length}</strong>
                <span className="muted small">Protection plan templates</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Cloud Storage</span>
                <strong className="stat-value">
                  {health ? (health.ok ? 'Online' : 'Degraded') : healthError ? 'Error' : '—'}
                </strong>
                <span className="muted small">
                  {health
                    ? `D1: ${health.db} · R2: ${health.r2}`
                    : healthError ?? 'Checking bindings...'}
                </span>
              </div>
            </div>
          </section>
        )}

        {section === 'presets' && (
          <>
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
            </div>

            {loading ? (
              <div className="panel">
                <p className="muted">Loading presets from D1...</p>
              </div>
            ) : (
              <>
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
              </>
            )}
          </>
        )}
      </main>

      <BuildFooter />
    </div>
  );
}
