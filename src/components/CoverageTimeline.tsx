import { COVERAGE_KIND_SHORT, diffDays } from '../../shared/coverageEngine';
import type { CoverageLayer, CoverageLayerKind } from '../../shared/schemas';

interface CoverageTimelineProps {
  layers: CoverageLayer[];
  todayIso: string;
  selectedLayerId?: string | null;
  onSelectLayer?: (layerId: string) => void;
}

const LAYER_ORDER: Record<CoverageLayerKind, number> = {
  merchant_return: 1,
  card_return_protection: 2,
  card_purchase_protection: 3,
  manufacturer_warranty: 4,
  third_party_warranty: 5,
  card_extended_warranty: 6,
};

function formatDaysBadge(days: number): string {
  if (days < 0) return `Ended ${Math.abs(days)}d ago`;
  if (days === 0) return 'Ends today';
  if (days <= 90) return `${days}d left`;
  const months = Math.round(days / 30);
  return `${months}mo left`;
}

export function CoverageTimeline({
  layers,
  todayIso,
  selectedLayerId,
  onSelectLayer,
}: CoverageTimelineProps) {
  if (layers.length === 0) {
    return (
      <div className="empty-state">
        No coverage layers yet. Edit this item to add a return window or warranty layer.
      </div>
    );
  }

  const sorted = [...layers].sort((a, b) => {
    const orderDiff = LAYER_ORDER[a.kind] - LAYER_ORDER[b.kind];
    if (orderDiff !== 0) return orderDiff;
    return a.startDate.localeCompare(b.startDate);
  });

  const minDate = sorted.reduce(
    (min, l) => (l.startDate < min ? l.startDate : min),
    sorted[0].startDate
  );
  const maxDate = sorted.reduce(
    (max, l) => (l.endDate > max ? l.endDate : max),
    sorted[0].endDate
  );
  const totalSpan = Math.max(1, diffDays(minDate, maxDate));

  const todayOffset = diffDays(minDate, todayIso);
  const todayPct = Math.max(0, Math.min(100, (todayOffset / totalSpan) * 100));
  const showTodayLine = todayOffset >= 0 && todayOffset <= totalSpan;
  const todayTagAlign =
    todayPct < 8
      ? 'timeline-today-tag-left'
      : todayPct > 92
        ? 'timeline-today-tag-right'
        : '';

  const presentKinds = Array.from(new Set(sorted.map((l) => l.kind)));

  return (
    <div className="timeline-card">
      <div className="timeline-header">
        <div>
          <strong>Coverage Timeline</strong>
          <span className="muted small tabular-nums">
            {' '}
            · {minDate} → {maxDate}
          </span>
        </div>
        <span className="pill pill-mono">Today: {todayIso}</span>
      </div>

      <div className="timeline-tracks">
        {showTodayLine && (
          <div
            className="timeline-today-line"
            style={{ left: `${todayPct}%` }}
            title={`Today (${todayIso})`}
          >
            <span className={`timeline-today-tag ${todayTagAlign}`}>Today</span>
          </div>
        )}

        {sorted.map((layer) => {
          const startOffset = Math.max(0, diffDays(minDate, layer.startDate));
          const duration = Math.max(1, diffDays(layer.startDate, layer.endDate));
          const leftPct = (startOffset / totalSpan) * 100;
          const widthPct = Math.max(4, Math.min(100 - leftPct, (duration / totalSpan) * 100));
          const daysRemaining = diffDays(todayIso, layer.endDate);
          const isExpired = daysRemaining < 0;
          const isSelected = selectedLayerId === layer.id;

          return (
            <button
              key={layer.id}
              type="button"
              className={`timeline-row ${isSelected ? 'selected' : ''} ${isExpired ? 'expired' : ''}`}
              onClick={() => onSelectLayer?.(layer.id)}
            >
              <div className="timeline-row-meta">
                <span className="timeline-row-label">
                  {COVERAGE_KIND_SHORT[layer.kind]} · {layer.providerName}
                </span>
                <span
                  className={`pill small-pill ${
                    isExpired
                      ? 'pill-muted'
                      : daysRemaining <= 7
                        ? 'pill-urgent'
                        : daysRemaining <= 30
                          ? 'pill-warn'
                          : 'pill-accent'
                  }`}
                >
                  {formatDaysBadge(daysRemaining)}
                </span>
              </div>
              <div className="timeline-bar-track">
                <div
                  className={`timeline-bar timeline-kind-${layer.kind}`}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  title={`${layer.providerName}: ${layer.startDate} to ${layer.endDate}`}
                />
              </div>
              <div className="timeline-row-dates muted small">
                <span>{layer.startDate}</span>
                <span>{layer.endDate}</span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="timeline-legend" aria-label="Coverage layer legend">
        {presentKinds.map((kind) => (
          <span key={kind} className="timeline-legend-item">
            <span className={`timeline-swatch timeline-kind-${kind}`} />
            {COVERAGE_KIND_SHORT[kind]}
          </span>
        ))}
      </div>
    </div>
  );
}
