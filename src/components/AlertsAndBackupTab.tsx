import { useEffect, useState } from 'react';
import { api, type AlertsStatusResponse, type RestoreBackupResponse } from '../api/client';
import { ConfirmModal } from './ConfirmModal';

interface AlertsAndBackupTabProps {
  onOpenItem: (itemId: string) => void;
  onRestored: () => Promise<void>;
}

const TRIGGER_LABELS: Record<string, string> = {
  return_7d: 'Return (7d)',
  return_2d: 'Return (2d)',
  return_0d: 'Return (Today)',
  warranty_30d: 'Warranty (30d)',
  warranty_7d: 'Warranty (7d)',
  refund_watchdog_10d: 'Refund Watchdog (10d+)',
};

export function AlertsAndBackupTab({ onOpenItem, onRestored }: AlertsAndBackupTabProps) {
  const [alertsData, setAlertsData] = useState<AlertsStatusResponse | null>(null);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [loadingAlerts, setLoadingAlerts] = useState(true);

  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreBackupResponse | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  async function loadAlerts() {
    setLoadingAlerts(true);
    setAlertsError(null);
    try {
      const res = await api.getAlertsStatus();
      setAlertsData(res);
    } catch (err) {
      setAlertsError(err instanceof Error ? err.message : 'Failed to load alert status');
    } finally {
      setLoadingAlerts(false);
    }
  }

  useEffect(() => {
    void loadAlerts();
  }, []);

  async function executeRestore() {
    if (!restoreFile) return;
    setConfirmReplaceOpen(false);
    setRestoring(true);
    setRestoreError(null);
    setRestoreResult(null);
    try {
      const res = await api.restoreBackup(restoreFile, restoreMode);
      setRestoreResult(res);
      setRestoreFile(null);
      await onRestored();
      await loadAlerts();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Backup restore failed');
    } finally {
      setRestoring(false);
    }
  }

  function handleRestore() {
    if (!restoreFile) return;
    if (restoreMode === 'replace') {
      setConfirmReplaceOpen(true);
      return;
    }
    void executeRestore();
  }

  return (
    <div className="detail-stack">
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Scheduled Email Alerts</h2>
            <p className="muted small">
              Cron Worker runs daily at 8:00 AM America/Chicago via Cloudflare Email Sending and
              deduplicates via <code>alert_log</code>.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-small"
            disabled={loadingAlerts}
            onClick={() => void loadAlerts()}
          >
            Refresh
          </button>
        </div>

        {alertsError && <div className="alert alert-error">{alertsError}</div>}

        {loadingAlerts ? (
          <p className="muted small">Loading alert status...</p>
        ) : alertsData ? (
          <>
            <h3 style={{ marginTop: 0 }}>
              Queued for Next 8:00 AM Sweep ({alertsData.dueNow.length})
            </h3>
            {alertsData.dueNow.length === 0 ? (
              <p className="muted small">
                No unsent alerts due today ({alertsData.todayIso}).
              </p>
            ) : (
              <div className="card-list" style={{ marginBottom: '1rem' }}>
                {alertsData.dueNow.map((a) => (
                  <article key={a.dedupeKey} className="preset-card">
                    <div className="preset-card-head">
                      <div>
                        <strong>
                          <button
                            type="button"
                            className="link-heading"
                            onClick={() => onOpenItem(a.itemId)}
                          >
                            {a.itemName}
                          </button>
                        </strong>{' '}
                        <span className="pill pill-warn">
                          {TRIGGER_LABELS[a.triggerType] ?? a.triggerType}
                        </span>
                        <p className="muted small">{a.headline}</p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => onOpenItem(a.itemId)}
                      >
                        Open
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}

            <h3>Sent Alert History ({alertsData.recentLogs.length})</h3>
            {alertsData.recentLogs.length === 0 ? (
              <p className="muted small">No alerts have been sent yet.</p>
            ) : (
              <div className="card-list">
                {alertsData.recentLogs.map((log) => (
                  <article key={log.id} className="preset-card">
                    <div className="preset-card-head">
                      <div>
                        <strong>
                          <button
                            type="button"
                            className="link-heading"
                            onClick={() => onOpenItem(log.itemId)}
                          >
                            {log.itemName}
                          </button>
                        </strong>{' '}
                        <span className="pill">
                          {TRIGGER_LABELS[log.triggerType] ?? log.triggerType}
                        </span>{' '}
                        <span className="pill pill-ready">{log.channel}</span>
                        <p className="muted small">
                          Sent {log.sentAt.replace('T', ' ').slice(0, 19)} UTC · Key:{' '}
                          <code>{log.dedupeKey}</code>
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => onOpenItem(log.itemId)}
                      >
                        Open
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Full Vault Backup &amp; Restore</h2>
            <p className="muted small">
              Export a single <code>.zip</code> containing all D1 tables (presets, items, coverage
              layers, alert log) plus all R2 evidence files, or restore from a previous backup.
            </p>
          </div>
          <a className="btn btn-primary" href={api.backupExportUrl()} download>
            Download Full Backup (.zip)
          </a>
        </div>

        <div className="form-card" style={{ marginBottom: 0 }}>
          <h3>Restore from Backup (.zip or .json)</h3>
          <div className="form-grid">
            <label>
              Backup File
              <input
                type="file"
                accept=".zip,.json,application/zip,application/json"
                onChange={(e) => setRestoreFile(e.target.files?.[0] ?? null)}
              />
            </label>
            <label>
              Restore Mode
              <select
                value={restoreMode}
                onChange={(e) => setRestoreMode(e.target.value as 'merge' | 'replace')}
              >
                <option value="merge">Merge (keep existing records, upsert matching IDs)</option>
                <option value="replace">Replace All (wipe current DB tables before restore)</option>
              </select>
            </label>
          </div>

          {restoreError && (
            <div className="alert alert-error" style={{ marginTop: '0.75rem' }}>
              {restoreError}
            </div>
          )}

          {restoreResult && (
            <div className="alert" style={{ marginTop: '0.75rem' }}>
              <strong>Restore complete ({restoreResult.mode}):</strong>{' '}
              {restoreResult.counts.items} items, {restoreResult.counts.coverageLayers} coverage
              layers, {restoreResult.counts.paymentCards} cards,{' '}
              {restoreResult.counts.retailerPresets} retailers,{' '}
              {restoreResult.counts.planTemplates} plans, {restoreResult.counts.r2FilesRestored} R2
              files restored.
            </div>
          )}

          <div className="form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!restoreFile || restoring}
              onClick={handleRestore}
            >
              {restoring ? 'Restoring...' : 'Restore Backup'}
            </button>
          </div>
        </div>
      </section>

      <ConfirmModal
        open={confirmReplaceOpen}
        title="Replace All Data from Backup?"
        message="Replace mode will DELETE all current items, presets, and alert logs before restoring from this backup file. This cannot be undone."
        confirmLabel="Replace & Restore"
        danger
        busy={restoring}
        onConfirm={() => void executeRestore()}
        onCancel={() => setConfirmReplaceOpen(false)}
      />
    </div>
  );
}
