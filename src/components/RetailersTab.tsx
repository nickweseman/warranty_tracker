import { useState, type FormEvent } from 'react';
import {
  retailerPresetInputSchema,
  type RetailerPreset,
  type RetailerPresetInput,
} from '../../shared/schemas';
import { STARTER_RETAILERS } from '../../shared/starterPresets';

interface Props {
  retailers: RetailerPreset[];
  onCreate: (input: RetailerPresetInput) => Promise<void>;
  onUpdate: (id: string, input: RetailerPresetInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

function emptyRetailer(): RetailerPresetInput {
  return {
    name: '',
    defaultReturnDays: 30,
    returnAnchor: 'delivery',
    freeReturn: true,
    restockingFeeNote: undefined,
    returnPortalUrl: undefined,
    supportPhone: undefined,
    holidayWindow: null,
  };
}

export function RetailersTab({ retailers, onCreate, onUpdate, onDelete }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<RetailerPresetInput>(emptyRetailer());
  const [hasHoliday, setHasHoliday] = useState(false);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function openNew() {
    setEditingId(null);
    setForm(emptyRetailer());
    setHasHoliday(false);
    setError(null);
    setShowForm(true);
  }

  function openEdit(r: RetailerPreset) {
    setEditingId(r.id);
    setForm({
      name: r.name,
      defaultReturnDays: r.defaultReturnDays,
      returnAnchor: r.returnAnchor,
      freeReturn: r.freeReturn,
      restockingFeeNote: r.restockingFeeNote,
      returnPortalUrl: r.returnPortalUrl,
      supportPhone: r.supportPhone,
      holidayWindow: r.holidayWindow ?? null,
    });
    setHasHoliday(Boolean(r.holidayWindow));
    setError(null);
    setShowForm(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const payload: RetailerPresetInput = {
      ...form,
      holidayWindow: hasHoliday
        ? form.holidayWindow ?? {
            startMonthDay: '11-01',
            endMonthDay: '12-31',
            extendedUntilMonthDay: '01-31',
          }
        : null,
    };

    const parsed = retailerPresetInputSchema.safeParse(payload);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      setError(firstIssue ? `${firstIssue.path.join('.') || 'Form'}: ${firstIssue.message}` : 'Invalid retailer input');
      return;
    }

    setSaving(true);
    try {
      if (editingId) {
        await onUpdate(editingId, parsed.data);
      } else {
        await onCreate(parsed.data);
      }
      setShowForm(false);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save retailer preset');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(r: RetailerPreset) {
    if (!window.confirm(`Delete retailer preset "${r.name}"?`)) return;
    setError(null);
    try {
      await onDelete(r.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete retailer preset');
    }
  }

  async function loadStarterRetailers() {
    setSeeding(true);
    setError(null);
    try {
      const existingNames = new Set(retailers.map((r) => r.name.toLowerCase()));
      for (const preset of STARTER_RETAILERS) {
        if (!existingNames.has(preset.name.toLowerCase())) {
          await onCreate(preset);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load starter retailers');
    } finally {
      setSeeding(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>Retailer Presets</h2>
          <p className="muted">
            Default return windows, return anchors, holiday extensions, and return portal links.
          </p>
        </div>
        {!showForm && (
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={seeding}
              onClick={loadStarterRetailers}
            >
              {seeding ? 'Loading...' : 'Load Common Retailers'}
            </button>
            <button type="button" className="btn btn-primary" onClick={openNew}>
              + Add Retailer
            </button>
          </div>
        )}
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {showForm && (
        <form className="form-card" onSubmit={handleSubmit}>
          <h3>{editingId ? 'Edit Retailer Preset' : 'New Retailer Preset'}</h3>
          <div className="form-grid">
            <label>
              <span>Retailer Name *</span>
              <input
                type="text"
                required
                placeholder="e.g. Amazon, Costco"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label>
              <span>Default Return Window (Days) *</span>
              <input
                type="number"
                required
                min={0}
                max={3650}
                value={form.defaultReturnDays}
                onChange={(e) =>
                  setForm({ ...form, defaultReturnDays: Number(e.target.value) || 0 })
                }
              />
            </label>
            <label>
              <span>Return Anchor</span>
              <select
                value={form.returnAnchor}
                onChange={(e) =>
                  setForm({
                    ...form,
                    returnAnchor: e.target.value as 'delivery' | 'purchase',
                  })
                }
              >
                <option value="delivery">Delivery Date</option>
                <option value="purchase">Purchase Date</option>
              </select>
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={form.freeReturn}
                onChange={(e) => setForm({ ...form, freeReturn: e.target.checked })}
              />
              <span>Free returns by default</span>
            </label>
            <label>
              <span>Return Portal URL</span>
              <input
                type="url"
                placeholder="https://..."
                value={form.returnPortalUrl ?? ''}
                onChange={(e) =>
                  setForm({ ...form, returnPortalUrl: e.target.value || undefined })
                }
              />
            </label>
            <label>
              <span>Support Phone</span>
              <input
                type="tel"
                placeholder="1-800-..."
                value={form.supportPhone ?? ''}
                onChange={(e) => setForm({ ...form, supportPhone: e.target.value || undefined })}
              />
            </label>
            <label className="span-2">
              <span>Restocking Fee / Policy Note</span>
              <input
                type="text"
                placeholder="e.g. 15% restocking fee on opened cameras"
                value={form.restockingFeeNote ?? ''}
                onChange={(e) =>
                  setForm({ ...form, restockingFeeNote: e.target.value || undefined })
                }
              />
            </label>
          </div>

          <fieldset className="benefit-box">
            <legend>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={hasHoliday}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setHasHoliday(checked);
                    if (checked && !form.holidayWindow) {
                      setForm({
                        ...form,
                        holidayWindow: {
                          startMonthDay: '11-01',
                          endMonthDay: '12-31',
                          extendedUntilMonthDay: '01-31',
                        },
                      });
                    }
                  }}
                />
                <span>Holiday Return Extension</span>
              </label>
            </legend>
            {hasHoliday && form.holidayWindow && (
              <div className="form-grid">
                <label>
                  <span>Purchases From (MM-DD)</span>
                  <input
                    type="text"
                    placeholder="11-01"
                    value={form.holidayWindow.startMonthDay}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        holidayWindow: {
                          ...form.holidayWindow!,
                          startMonthDay: e.target.value,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Purchases Through (MM-DD)</span>
                  <input
                    type="text"
                    placeholder="12-31"
                    value={form.holidayWindow.endMonthDay}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        holidayWindow: {
                          ...form.holidayWindow!,
                          endMonthDay: e.target.value,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Returnable Until (MM-DD)</span>
                  <input
                    type="text"
                    placeholder="01-31"
                    value={form.holidayWindow.extendedUntilMonthDay}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        holidayWindow: {
                          ...form.holidayWindow!,
                          extendedUntilMonthDay: e.target.value,
                        },
                      })
                    }
                  />
                </label>
              </div>
            )}
          </fieldset>

          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Retailer'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={saving}
              onClick={() => setShowForm(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {retailers.length === 0 ? (
        <div className="empty-state">
          No retailer presets yet. Click <strong>Load Common Retailers</strong> to add Amazon, Best
          Buy, Costco, Target, Apple, and Home Depot, or add your own.
        </div>
      ) : (
        <div className="card-list">
          {retailers.map((r) => (
            <article key={r.id} className="preset-card">
              <div className="preset-card-head">
                <div>
                  <h3>{r.name}</h3>
                  <p className="muted small">
                    {r.defaultReturnDays} days from {r.returnAnchor} ·{' '}
                    {r.freeReturn ? 'Free returns' : 'Return shipping/fees may apply'}
                    {r.holidayWindow
                      ? ` · Holiday (${r.holidayWindow.startMonthDay}–${r.holidayWindow.endMonthDay} → ${r.holidayWindow.extendedUntilMonthDay})`
                      : ''}
                  </p>
                </div>
                <div className="row-actions">
                  <button type="button" className="btn btn-small" onClick={() => openEdit(r)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-small btn-danger"
                    onClick={() => handleDelete(r)}
                  >
                    Delete
                  </button>
                </div>
              </div>
              {r.restockingFeeNote && <p className="small">{r.restockingFeeNote}</p>}
              <div className="badge-row">
                {r.returnPortalUrl && (
                  <a
                    href={r.returnPortalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="pill pill-link"
                  >
                    Return Portal ↗
                  </a>
                )}
                {r.supportPhone && <span className="pill">{r.supportPhone}</span>}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
