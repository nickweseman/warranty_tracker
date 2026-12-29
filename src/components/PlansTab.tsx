import { useState, type FormEvent } from 'react';
import {
  planTemplateInputSchema,
  type PlanTemplate,
  type PlanTemplateInput,
} from '../../shared/schemas';
import { STARTER_PLANS } from '../../shared/starterPresets';

interface Props {
  plans: PlanTemplate[];
  onCreate: (input: PlanTemplateInput) => Promise<void>;
  onUpdate: (id: string, input: PlanTemplateInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

function emptyPlan(): PlanTemplateInput {
  return {
    provider: '',
    defaultDurationMonths: 24,
    stackMode: 'stacked_after_mfg',
    defaultDeductibleUsd: 0,
    claimPortalUrl: undefined,
    supportPhone: undefined,
    requiredDocs: ['receipt', 'serial_number', 'warranty_terms'],
  };
}

export function PlansTab({ plans, onCreate, onUpdate, onDelete }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<PlanTemplateInput>(emptyPlan());
  const [docsText, setDocsText] = useState('receipt, serial_number, warranty_terms');
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function openNew() {
    setEditingId(null);
    const fresh = emptyPlan();
    setForm(fresh);
    setDocsText(fresh.requiredDocs.join(', '));
    setError(null);
    setShowForm(true);
  }

  function openEdit(p: PlanTemplate) {
    setEditingId(p.id);
    setForm({
      provider: p.provider,
      defaultDurationMonths: p.defaultDurationMonths,
      stackMode: p.stackMode,
      defaultDeductibleUsd: p.defaultDeductibleUsd,
      claimPortalUrl: p.claimPortalUrl,
      supportPhone: p.supportPhone,
      requiredDocs: [...p.requiredDocs],
    });
    setDocsText(p.requiredDocs.join(', '));
    setError(null);
    setShowForm(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const payload: PlanTemplateInput = {
      ...form,
      requiredDocs: docsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };

    const parsed = planTemplateInputSchema.safeParse(payload);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      setError(firstIssue ? `${firstIssue.path.join('.') || 'Form'}: ${firstIssue.message}` : 'Invalid plan input');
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
      setError(err instanceof Error ? err.message : 'Could not save plan template');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(p: PlanTemplate) {
    if (!window.confirm(`Delete 3rd-party plan template "${p.provider}"?`)) return;
    setError(null);
    try {
      await onDelete(p.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete plan template');
    }
  }

  async function loadStarterPlans() {
    setSeeding(true);
    setError(null);
    try {
      const existingNames = new Set(plans.map((p) => p.provider.toLowerCase()));
      for (const preset of STARTER_PLANS) {
        if (!existingNames.has(preset.provider.toLowerCase())) {
          await onCreate(preset);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load starter plans');
    } finally {
      setSeeding(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>3rd-Party Plan Templates</h2>
          <p className="muted">
            Reusable protection plans (AppleCare+, Asurion, SquareTrade, Geek Squad) with stacking
            behavior and required claim documents.
          </p>
        </div>
        {!showForm && (
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={seeding}
              onClick={loadStarterPlans}
            >
              {seeding ? 'Loading...' : 'Load Common Plans'}
            </button>
            <button type="button" className="btn btn-primary" onClick={openNew}>
              + Add Plan
            </button>
          </div>
        )}
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {showForm && (
        <form className="form-card" onSubmit={handleSubmit}>
          <h3>{editingId ? 'Edit Plan Template' : 'New Plan Template'}</h3>
          <div className="form-grid">
            <label>
              <span>Provider Name *</span>
              <input
                type="text"
                required
                placeholder="e.g. AppleCare+, Asurion"
                value={form.provider}
                onChange={(e) => setForm({ ...form, provider: e.target.value })}
              />
            </label>
            <label>
              <span>Default Duration (Months) *</span>
              <input
                type="number"
                required
                min={1}
                max={240}
                value={form.defaultDurationMonths}
                onChange={(e) =>
                  setForm({ ...form, defaultDurationMonths: Number(e.target.value) || 1 })
                }
              />
            </label>
            <label>
              <span>Stack Mode</span>
              <select
                value={form.stackMode}
                onChange={(e) =>
                  setForm({
                    ...form,
                    stackMode: e.target.value as 'concurrent' | 'stacked_after_mfg',
                  })
                }
              >
                <option value="stacked_after_mfg">Stacked after Manufacturer Warranty</option>
                <option value="concurrent">Concurrent from Purchase Date</option>
              </select>
            </label>
            <label>
              <span>Default Deductible (USD)</span>
              <input
                type="number"
                min={0}
                step={5}
                value={form.defaultDeductibleUsd}
                onChange={(e) =>
                  setForm({ ...form, defaultDeductibleUsd: Number(e.target.value) || 0 })
                }
              />
            </label>
            <label>
              <span>Claims Portal URL</span>
              <input
                type="url"
                placeholder="https://..."
                value={form.claimPortalUrl ?? ''}
                onChange={(e) =>
                  setForm({ ...form, claimPortalUrl: e.target.value || undefined })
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
              <span>Required Docs (comma-separated)</span>
              <input
                type="text"
                placeholder="receipt, serial_number, warranty_terms"
                value={docsText}
                onChange={(e) => setDocsText(e.target.value)}
              />
            </label>
          </div>

          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Plan'}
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

      {plans.length === 0 ? (
        <div className="empty-state">
          No 3rd-party plan templates yet. Click <strong>Load Common Plans</strong> or add a custom
          protection plan provider.
        </div>
      ) : (
        <div className="card-list">
          {plans.map((p) => (
            <article key={p.id} className="preset-card">
              <div className="preset-card-head">
                <div>
                  <h3>{p.provider}</h3>
                  <p className="muted small">
                    {p.defaultDurationMonths} months ·{' '}
                    {p.stackMode === 'stacked_after_mfg'
                      ? 'Stacks after manufacturer'
                      : 'Concurrent with manufacturer'}{' '}
                    · Deductible ${p.defaultDeductibleUsd}
                  </p>
                </div>
                <div className="row-actions">
                  <button type="button" className="btn btn-small" onClick={() => openEdit(p)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-small btn-danger"
                    onClick={() => handleDelete(p)}
                  >
                    Delete
                  </button>
                </div>
              </div>
              <div className="badge-row">
                {p.claimPortalUrl && (
                  <a
                    href={p.claimPortalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="pill pill-link"
                  >
                    Claims Portal ↗
                  </a>
                )}
                {p.supportPhone && <span className="pill">{p.supportPhone}</span>}
                {p.requiredDocs.map((doc) => (
                  <span key={doc} className="pill pill-muted">
                    doc: {doc}
                  </span>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
