import { useMemo, useState } from 'react';
import { evaluateItemReadiness } from '../../shared/claimReadiness';
import { COVERAGE_KIND_SHORT, diffDays } from '../../shared/coverageEngine';
import type {
  CoverageLayerKind,
  ItemChannel,
  ItemStatus,
  ItemWithDetails,
  PaymentCard,
  RetailerPreset,
} from '../../shared/schemas';
import { PlusIcon, SearchIcon, SlidersIcon, SparklesIcon, XIcon } from './Icons';
import { STATUS_LABELS, formatCurrency } from './uiHelpers';

interface VaultViewProps {
  items: ItemWithDetails[];
  cards: PaymentCard[];
  retailers: RetailerPreset[];
  todayIso: string;
  onAddItem: () => void;
  onAiCapture: () => void;
  onOpenItem: (itemId: string) => void;
}

type SortKey = 'expiring' | 'newest' | 'value_desc' | 'name_asc';

function soonestActiveDays(item: ItemWithDetails, todayIso: string): number {
  let best = Number.POSITIVE_INFINITY;
  for (const layer of item.coverageLayers) {
    const days = diffDays(todayIso, layer.endDate);
    if (days >= 0 && days < best) best = days;
  }
  return best;
}

export function VaultView({
  items,
  cards,
  retailers,
  todayIso,
  onAddItem,
  onAiCapture,
  onOpenItem,
}: VaultViewProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ItemStatus | 'all'>('all');
  const [channelFilter, setChannelFilter] = useState<ItemChannel | 'all'>('all');
  const [cardFilter, setCardFilter] = useState<string>('all');
  const [retailerFilter, setRetailerFilter] = useState<string>('all');
  const [coverageFilter, setCoverageFilter] = useState<CoverageLayerKind | 'all'>('all');
  const [sortBy, setSortBy] = useState<SortKey>('expiring');
  const [showFilters, setShowFilters] = useState(false);

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) +
    (channelFilter !== 'all' ? 1 : 0) +
    (cardFilter !== 'all' ? 1 : 0) +
    (retailerFilter !== 'all' ? 1 : 0) +
    (coverageFilter !== 'all' ? 1 : 0);

  function clearFilters() {
    setQuery('');
    setStatusFilter('all');
    setChannelFilter('all');
    setCardFilter('all');
    setRetailerFilter('all');
    setCoverageFilter('all');
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (channelFilter !== 'all' && item.channel !== channelFilter) return false;
      if (cardFilter !== 'all' && item.paymentCardId !== cardFilter) return false;
      if (retailerFilter !== 'all' && item.retailerPresetId !== retailerFilter) return false;
      if (
        coverageFilter !== 'all' &&
        !item.coverageLayers.some((l) => l.kind === coverageFilter && l.endDate >= todayIso)
      ) {
        return false;
      }
      if (q) {
        const haystack = [
          item.name,
          item.brand,
          item.model,
          item.serialNumber,
          item.merchantName,
          item.orderNumber,
          item.category,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'expiring') {
        const da = soonestActiveDays(a, todayIso);
        const db = soonestActiveDays(b, todayIso);
        if (da !== db) return da - db;
        return b.purchaseDate.localeCompare(a.purchaseDate);
      }
      if (sortBy === 'newest') {
        return b.purchaseDate.localeCompare(a.purchaseDate);
      }
      if (sortBy === 'value_desc') {
        return (b.totalUsd ?? -1) - (a.totalUsd ?? -1);
      }
      return a.name.localeCompare(b.name);
    });
  }, [
    items,
    query,
    statusFilter,
    channelFilter,
    cardFilter,
    retailerFilter,
    coverageFilter,
    sortBy,
    todayIso,
  ]);

  const totalTrackedUsd = useMemo(
    () => filtered.reduce((sum, item) => sum + (item.totalUsd ?? 0), 0),
    [filtered]
  );

  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>Item Vault ({filtered.length})</h2>
          <p className="muted small">
            Search, sort, and filter all tracked purchases across online and in-person orders.
          </p>
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={onAiCapture}>
            <SparklesIcon size={15} />
            AI Capture
          </button>
          <button type="button" className="btn btn-secondary" onClick={onAddItem}>
            <PlusIcon size={15} />
            Manual Add
          </button>
        </div>
      </div>

      <div className="vault-toolbar">
        <div className="search-field">
          <span className="search-field-icon">
            <SearchIcon size={15} />
          </span>
          <input
            type="text"
            placeholder="Search name, brand, model, serial #, merchant, order #..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <select
          aria-label="Sort items"
          style={{ width: 'auto', minWidth: '175px' }}
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as SortKey)}
        >
          <option value="expiring">Sort: Expiring Soonest</option>
          <option value="newest">Sort: Newest Purchase</option>
          <option value="value_desc">Sort: Highest Value</option>
          <option value="name_asc">Sort: Name (A–Z)</option>
        </select>

        <button
          type="button"
          className={`btn btn-secondary ${showFilters || activeFilterCount > 0 ? 'pill-accent' : ''}`}
          onClick={() => setShowFilters((v) => !v)}
          aria-expanded={showFilters}
        >
          <SlidersIcon size={15} />
          Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
        </button>

        {(activeFilterCount > 0 || query.trim()) && (
          <button type="button" className="btn btn-small" onClick={clearFilters}>
            <XIcon size={13} />
            Clear
          </button>
        )}
      </div>

      {showFilters && (
        <div className="filter-bar">
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ItemStatus | 'all')}
          >
            <option value="all">All Statuses</option>
            <option value="active">Active</option>
            <option value="return_dismissed">Kept (Return Dismissed)</option>
            <option value="return_pending_refund">Awaiting Refund</option>
            <option value="claim_open">Claim Open</option>
            <option value="returned">Returned</option>
            <option value="replaced">Replaced</option>
            <option value="archived">Archived</option>
          </select>
          <select
            aria-label="Filter by channel"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value as ItemChannel | 'all')}
          >
            <option value="all">Online &amp; In-Person</option>
            <option value="online">Online</option>
            <option value="in_person">In-Person</option>
          </select>
          <select
            aria-label="Filter by payment card"
            value={cardFilter}
            onChange={(e) => setCardFilter(e.target.value)}
          >
            <option value="all">All Cards</option>
            {cards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nickname} (•••• {c.last4})
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by retailer"
            value={retailerFilter}
            onChange={(e) => setRetailerFilter(e.target.value)}
          >
            <option value="all">All Retailers</option>
            {retailers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by active coverage"
            value={coverageFilter}
            onChange={(e) => setCoverageFilter(e.target.value as CoverageLayerKind | 'all')}
          >
            <option value="all">Any Active Coverage</option>
            <option value="merchant_return">Active Return Window</option>
            <option value="manufacturer_warranty">Active Manufacturer Warranty</option>
            <option value="third_party_warranty">Active 3rd-Party Plan</option>
            <option value="card_extended_warranty">Active Card Extended</option>
            <option value="card_return_protection">Active Card Return Prot.</option>
            <option value="card_purchase_protection">Active Card Purchase Prot.</option>
          </select>
        </div>
      )}

      {items.length > 0 && (
        <div className="vault-summary-bar">
          <span className="muted">
            Showing <strong className="tabular-nums">{filtered.length}</strong> of{' '}
            <strong className="tabular-nums">{items.length}</strong> tracked items
          </span>
          <span className="tabular-nums">
            <span className="muted">Tracked Value: </span>
            <strong>{formatCurrency(totalTrackedUsd)}</strong>
          </span>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="empty-state">
          {items.length === 0 ? (
            <>
              <p style={{ marginTop: 0 }}>No items tracked yet.</p>
              <button type="button" className="btn btn-primary" onClick={onAiCapture}>
                <SparklesIcon size={15} />
                Capture Your First Purchase
              </button>
            </>
          ) : (
            <>
              <p style={{ marginTop: 0 }}>No items match your current search and filters.</p>
              <button type="button" className="btn btn-secondary btn-small" onClick={clearFilters}>
                Clear Filters
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="card-list">
          {filtered.map((item) => {
            const card = cards.find((c) => c.id === item.paymentCardId);
            const readiness = evaluateItemReadiness(
              item,
              item.coverageLayers,
              item.attachments,
              todayIso
            );
            return (
              <article
                key={item.id}
                role="button"
                tabIndex={0}
                className="preset-card clickable-card"
                onClick={() => onOpenItem(item.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenItem(item.id);
                  }
                }}
              >
                <div className="preset-card-head">
                  <div>
                    <h3>
                      {item.name}
                      <span className={`pill status-pill status-${item.status}`}>
                        {STATUS_LABELS[item.status]}
                      </span>
                      {item.totalUsd !== undefined && (
                        <span className="pill pill-mono">
                          {formatCurrency(item.totalUsd, item.currency)}
                        </span>
                      )}
                    </h3>
                    <p className="muted small">
                      {[item.brand, item.model].filter(Boolean).join(' ') || 'No brand/model'} ·{' '}
                      {item.merchantName} ({item.channel === 'online' ? 'Online' : 'In-Person'}) ·{' '}
                      <span className="tabular-nums">{item.purchaseDate}</span>
                      {card ? ` · ${card.nickname} •••• ${card.last4}` : ''}
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className={`pill ${readiness.ready ? 'pill-ready' : 'pill-warn'}`}>
                      {readiness.ready ? 'Claim Ready' : `${readiness.missingLabels.length} missing`}
                    </span>
                  </div>
                </div>

                {item.coverageLayers.length > 0 && (
                  <div className="badge-row">
                    {item.coverageLayers.map((layer) => {
                      const days = diffDays(todayIso, layer.endDate);
                      return (
                        <span
                          key={layer.id}
                          className={`pill ${
                            days < 0
                              ? 'pill-muted'
                              : days <= 7
                                ? 'pill-urgent'
                                : days <= 30
                                  ? 'pill-warn'
                                  : 'pill-accent'
                          }`}
                        >
                          {COVERAGE_KIND_SHORT[layer.kind]}:{' '}
                          {days < 0 ? 'ended' : days === 0 ? 'today' : `${days}d`}
                        </span>
                      );
                    })}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
