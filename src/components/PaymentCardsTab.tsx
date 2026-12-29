import { useState, type FormEvent } from 'react';
import { paymentCardInputSchema, type PaymentCard, type PaymentCardInput } from '../../shared/schemas';

interface Props {
  cards: PaymentCard[];
  onCreate: (input: PaymentCardInput) => Promise<void>;
  onUpdate: (id: string, input: PaymentCardInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

const DEFAULT_REQUIRED_DOCS = 'receipt, card_statement, warranty_terms';

function emptyForm(): PaymentCardInput {
  return {
    nickname: '',
    issuer: '',
    network: 'Visa',
    last4: '',
    extendedWarranty: {
      enabled: true,
      extraYears: 1,
      maxOriginalYears: 5,
      maxPerClaimUsd: 10000,
      stacksAfterThirdParty: false,
      portalUrl: undefined,
      phone: undefined,
      requiredDocs: ['receipt', 'card_statement', 'warranty_terms'],
      termsSummary: undefined,
      termsAssetId: undefined,
    },
    returnProtection: {
      enabled: false,
      days: 90,
      maxPerItemUsd: 300,
      maxPerYearUsd: 1000,
      portalUrl: undefined,
      phone: undefined,
      termsSummary: undefined,
    },
    purchaseProtection: {
      enabled: false,
      days: 90,
      maxPerItemUsd: 1000,
      portalUrl: undefined,
      phone: undefined,
      termsSummary: undefined,
    },
  };
}

function cardToInput(card: PaymentCard): PaymentCardInput {
  return {
    nickname: card.nickname,
    issuer: card.issuer,
    network: card.network,
    last4: card.last4,
    extendedWarranty: { ...card.extendedWarranty },
    returnProtection: { ...card.returnProtection },
    purchaseProtection: { ...card.purchaseProtection },
  };
}

export function PaymentCardsTab({ cards, onCreate, onUpdate, onDelete }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<PaymentCardInput>(emptyForm());
  const [extDocsText, setExtDocsText] = useState(DEFAULT_REQUIRED_DOCS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function openNew() {
    setEditingId(null);
    const fresh = emptyForm();
    setForm(fresh);
    setExtDocsText(fresh.extendedWarranty.requiredDocs.join(', '));
    setError(null);
    setShowForm(true);
  }

  function openEdit(card: PaymentCard) {
    setEditingId(card.id);
    const next = cardToInput(card);
    setForm(next);
    setExtDocsText(next.extendedWarranty.requiredDocs.join(', '));
    setError(null);
    setShowForm(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const payload: PaymentCardInput = {
      ...form,
      extendedWarranty: {
        ...form.extendedWarranty,
        requiredDocs: extDocsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      },
    };

    const parsed = paymentCardInputSchema.safeParse(payload);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      setError(firstIssue ? `${firstIssue.path.join('.') || 'Form'}: ${firstIssue.message}` : 'Invalid card input');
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
      setError(err instanceof Error ? err.message : 'Could not save card');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(card: PaymentCard) {
    if (!window.confirm(`Delete payment card "${card.nickname}" (•••• ${card.last4})?`)) return;
    setError(null);
    try {
      await onDelete(card.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete card');
    }
  }

  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>Payment Card Profiles</h2>
          <p className="muted">
            Store card warranty &amp; protection benefits once. Only nickname, issuer, network, and
            last 4 digits are ever stored.
          </p>
        </div>
        {!showForm && (
          <button type="button" className="btn btn-primary" onClick={openNew}>
            + Add Card
          </button>
        )}
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {showForm && (
        <form className="form-card" onSubmit={handleSubmit}>
          <h3>{editingId ? 'Edit Payment Card' : 'New Payment Card'}</h3>
          <div className="form-grid">
            <label>
              <span>Card Nickname *</span>
              <input
                type="text"
                required
                placeholder="e.g. Blue Cash Preferred"
                value={form.nickname}
                onChange={(e) => setForm({ ...form, nickname: e.target.value })}
              />
            </label>
            <label>
              <span>Issuer *</span>
              <input
                type="text"
                required
                placeholder="e.g. American Express, Chase"
                value={form.issuer}
                onChange={(e) => setForm({ ...form, issuer: e.target.value })}
              />
            </label>
            <label>
              <span>Network *</span>
              <select
                value={form.network}
                onChange={(e) => setForm({ ...form, network: e.target.value })}
              >
                <option value="Visa">Visa</option>
                <option value="Mastercard">Mastercard</option>
                <option value="American Express">American Express</option>
                <option value="Discover">Discover</option>
                <option value="Other">Other</option>
              </select>
            </label>
            <label>
              <span>Last 4 Digits *</span>
              <input
                type="text"
                required
                inputMode="numeric"
                maxLength={4}
                pattern="\d{4}"
                placeholder="1234"
                value={form.last4}
                onChange={(e) =>
                  setForm({ ...form, last4: e.target.value.replace(/\D/g, '').slice(0, 4) })
                }
              />
            </label>
          </div>

          <fieldset className="benefit-box">
            <legend>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={form.extendedWarranty.enabled}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      extendedWarranty: { ...form.extendedWarranty, enabled: e.target.checked },
                    })
                  }
                />
                <span>Extended Warranty</span>
              </label>
            </legend>
            {form.extendedWarranty.enabled && (
              <div className="form-grid">
                <label>
                  <span>Extra Years</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.5}
                    value={form.extendedWarranty.extraYears}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        extendedWarranty: {
                          ...form.extendedWarranty,
                          extraYears: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Max Original Warranty (Years)</span>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    step={0.5}
                    value={form.extendedWarranty.maxOriginalYears}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        extendedWarranty: {
                          ...form.extendedWarranty,
                          maxOriginalYears: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Max Per Claim (USD)</span>
                  <input
                    type="number"
                    min={0}
                    step={100}
                    value={form.extendedWarranty.maxPerClaimUsd}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        extendedWarranty: {
                          ...form.extendedWarranty,
                          maxPerClaimUsd: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    checked={form.extendedWarranty.stacksAfterThirdParty}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        extendedWarranty: {
                          ...form.extendedWarranty,
                          stacksAfterThirdParty: e.target.checked,
                        },
                      })
                    }
                  />
                  <span>Stacks after 3rd-party plan</span>
                </label>
                <label>
                  <span>Claims Portal URL</span>
                  <input
                    type="url"
                    placeholder="https://..."
                    value={form.extendedWarranty.portalUrl ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        extendedWarranty: {
                          ...form.extendedWarranty,
                          portalUrl: e.target.value || undefined,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Claims Phone</span>
                  <input
                    type="tel"
                    placeholder="1-800-..."
                    value={form.extendedWarranty.phone ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        extendedWarranty: {
                          ...form.extendedWarranty,
                          phone: e.target.value || undefined,
                        },
                      })
                    }
                  />
                </label>
                <label className="span-2">
                  <span>Required Docs (comma-separated)</span>
                  <input
                    type="text"
                    value={extDocsText}
                    onChange={(e) => setExtDocsText(e.target.value)}
                  />
                </label>
                <label className="span-2">
                  <span>Terms Summary</span>
                  <textarea
                    rows={2}
                    placeholder="Key exclusions, claim filing deadline, etc."
                    value={form.extendedWarranty.termsSummary ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        extendedWarranty: {
                          ...form.extendedWarranty,
                          termsSummary: e.target.value || undefined,
                        },
                      })
                    }
                  />
                </label>
              </div>
            )}
          </fieldset>

          <fieldset className="benefit-box">
            <legend>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={form.returnProtection.enabled}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      returnProtection: { ...form.returnProtection, enabled: e.target.checked },
                    })
                  }
                />
                <span>Return Protection</span>
              </label>
            </legend>
            {form.returnProtection.enabled && (
              <div className="form-grid">
                <label>
                  <span>Window (Days)</span>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    value={form.returnProtection.days}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        returnProtection: {
                          ...form.returnProtection,
                          days: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Max Per Item (USD)</span>
                  <input
                    type="number"
                    min={0}
                    step={50}
                    value={form.returnProtection.maxPerItemUsd}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        returnProtection: {
                          ...form.returnProtection,
                          maxPerItemUsd: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Max Per Year (USD)</span>
                  <input
                    type="number"
                    min={0}
                    step={100}
                    value={form.returnProtection.maxPerYearUsd}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        returnProtection: {
                          ...form.returnProtection,
                          maxPerYearUsd: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Claims Phone</span>
                  <input
                    type="tel"
                    value={form.returnProtection.phone ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        returnProtection: {
                          ...form.returnProtection,
                          phone: e.target.value || undefined,
                        },
                      })
                    }
                  />
                </label>
                <label className="span-2">
                  <span>Portal URL</span>
                  <input
                    type="url"
                    placeholder="https://..."
                    value={form.returnProtection.portalUrl ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        returnProtection: {
                          ...form.returnProtection,
                          portalUrl: e.target.value || undefined,
                        },
                      })
                    }
                  />
                </label>
                <label className="span-2">
                  <span>Terms Summary</span>
                  <textarea
                    rows={2}
                    value={form.returnProtection.termsSummary ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        returnProtection: {
                          ...form.returnProtection,
                          termsSummary: e.target.value || undefined,
                        },
                      })
                    }
                  />
                </label>
              </div>
            )}
          </fieldset>

          <fieldset className="benefit-box">
            <legend>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={form.purchaseProtection.enabled}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      purchaseProtection: { ...form.purchaseProtection, enabled: e.target.checked },
                    })
                  }
                />
                <span>Purchase Protection (Damage / Theft)</span>
              </label>
            </legend>
            {form.purchaseProtection.enabled && (
              <div className="form-grid">
                <label>
                  <span>Window (Days)</span>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    value={form.purchaseProtection.days}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        purchaseProtection: {
                          ...form.purchaseProtection,
                          days: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Max Per Item (USD)</span>
                  <input
                    type="number"
                    min={0}
                    step={100}
                    value={form.purchaseProtection.maxPerItemUsd}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        purchaseProtection: {
                          ...form.purchaseProtection,
                          maxPerItemUsd: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Claims Phone</span>
                  <input
                    type="tel"
                    value={form.purchaseProtection.phone ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        purchaseProtection: {
                          ...form.purchaseProtection,
                          phone: e.target.value || undefined,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>Portal URL</span>
                  <input
                    type="url"
                    placeholder="https://..."
                    value={form.purchaseProtection.portalUrl ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        purchaseProtection: {
                          ...form.purchaseProtection,
                          portalUrl: e.target.value || undefined,
                        },
                      })
                    }
                  />
                </label>
                <label className="span-2">
                  <span>Terms Summary</span>
                  <textarea
                    rows={2}
                    value={form.purchaseProtection.termsSummary ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        purchaseProtection: {
                          ...form.purchaseProtection,
                          termsSummary: e.target.value || undefined,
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
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Card'}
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

      {cards.length === 0 ? (
        <div className="empty-state">
          No payment cards configured yet. Add the cards you use for purchases so extended warranty
          and return protection can auto-stack in Phase 1.
        </div>
      ) : (
        <div className="card-list">
          {cards.map((card) => (
            <article key={card.id} className="preset-card">
              <div className="preset-card-head">
                <div>
                  <h3>
                    {card.nickname}{' '}
                    <span className="pill pill-mono">•••• {card.last4}</span>
                  </h3>
                  <p className="muted small">
                    {card.issuer} · {card.network}
                  </p>
                </div>
                <div className="row-actions">
                  <button type="button" className="btn btn-small" onClick={() => openEdit(card)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-small btn-danger"
                    onClick={() => handleDelete(card)}
                  >
                    Delete
                  </button>
                </div>
              </div>
              <div className="badge-row">
                {card.extendedWarranty.enabled && (
                  <span className="pill pill-accent">
                    Extended Warranty: +{card.extendedWarranty.extraYears}y (max orig{' '}
                    {card.extendedWarranty.maxOriginalYears}y, $
                    {card.extendedWarranty.maxPerClaimUsd.toLocaleString()}/claim)
                  </span>
                )}
                {card.returnProtection.enabled && (
                  <span className="pill">
                    Return Protection: {card.returnProtection.days}d ($
                    {card.returnProtection.maxPerItemUsd.toLocaleString()}/item)
                  </span>
                )}
                {card.purchaseProtection.enabled && (
                  <span className="pill">
                    Purchase Protection: {card.purchaseProtection.days}d ($
                    {card.purchaseProtection.maxPerItemUsd.toLocaleString()}/item)
                  </span>
                )}
                {!card.extendedWarranty.enabled &&
                  !card.returnProtection.enabled &&
                  !card.purchaseProtection.enabled && (
                    <span className="muted small">No card protections enabled</span>
                  )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
