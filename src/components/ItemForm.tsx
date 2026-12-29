import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  COVERAGE_KIND_LABELS,
  computeCoverageLayers,
  getTodayChicagoIso,
} from '../../shared/coverageEngine';
import type {
  CoverageLayerInput,
  CoverageLayerKind,
  ItemChannel,
  ItemInput,
  ItemStatus,
  ItemWithDetails,
  PaymentCard,
  PlanTemplate,
  RetailerPreset,
} from '../../shared/schemas';
import { api } from '../api/client';
import type { AiPrefillDraft } from './AiCaptureView';

export interface StagedAttachments {
  receipt?: File | null;
  serialPhoto?: File | null;
}

interface ItemFormProps {
  initialItem?: ItemWithDetails | null;
  prefillDraft?: AiPrefillDraft | null;
  cards: PaymentCard[];
  retailers: RetailerPreset[];
  plans: PlanTemplate[];
  onSave: (input: ItemInput, stagedFiles?: StagedAttachments) => Promise<void>;
  onCancel: () => void;
}

const LAYER_KINDS: CoverageLayerKind[] = [
  'merchant_return',
  'card_return_protection',
  'card_purchase_protection',
  'manufacturer_warranty',
  'third_party_warranty',
  'card_extended_warranty',
];

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isNaN(num) ? undefined : num;
}

export function ItemForm({
  initialItem,
  prefillDraft,
  cards,
  retailers,
  plans,
  onSave,
  onCancel,
}: ItemFormProps) {
  const today = getTodayChicagoIso();
  const isEditing = Boolean(initialItem);
  const seed = initialItem ?? prefillDraft?.input;

  const [name, setName] = useState(seed?.name ?? '');
  const [brand, setBrand] = useState(seed?.brand ?? '');
  const [model, setModel] = useState(seed?.model ?? '');
  const [serialNumber, setSerialNumber] = useState(seed?.serialNumber ?? '');
  const [category, setCategory] = useState(seed?.category ?? '');
  const [notes, setNotes] = useState(seed?.notes ?? '');

  const [channel, setChannel] = useState<ItemChannel>(seed?.channel ?? 'online');
  const [retailerPresetId, setRetailerPresetId] = useState(seed?.retailerPresetId ?? '');
  const [merchantName, setMerchantName] = useState(seed?.merchantName ?? '');
  const [orderNumber, setOrderNumber] = useState(seed?.orderNumber ?? '');
  const [orderUrl, setOrderUrl] = useState(seed?.orderUrl ?? '');
  const [purchaseDate, setPurchaseDate] = useState(seed?.purchaseDate ?? today);
  const [deliveryDate, setDeliveryDate] = useState(seed?.deliveryDate ?? '');

  const [subtotalStr, setSubtotalStr] = useState(
    seed?.subtotalUsd !== undefined ? String(seed.subtotalUsd) : ''
  );
  const [taxStr, setTaxStr] = useState(
    seed?.taxUsd !== undefined ? String(seed.taxUsd) : ''
  );
  const [totalStr, setTotalStr] = useState(
    seed?.totalUsd !== undefined ? String(seed.totalUsd) : ''
  );
  const [paymentCardId, setPaymentCardId] = useState(seed?.paymentCardId ?? '');
  const [status, setStatus] = useState<ItemStatus>(initialItem?.status ?? 'active');

  const [stagedReceipt] = useState<File | null>(prefillDraft?.receiptFile ?? null);
  const [stagedSerialPhoto, setStagedSerialPhoto] = useState<File | null>(null);
  const [serialOcrBusy, setSerialOcrBusy] = useState(false);
  const [serialNotice, setSerialNotice] = useState<string | null>(null);
  const serialInputRef = useRef<HTMLInputElement | null>(null);

  // Auto-coverage builder controls (used for new items or when user clicks Recalculate)
  const [enableReturn, setEnableReturn] = useState(!isEditing);
  const [returnDays, setReturnDays] = useState(30);
  const [returnAnchor, setReturnAnchor] = useState<'delivery' | 'purchase'>('purchase');
  const [freeReturn, setFreeReturn] = useState(true);

  const [enableMfg, setEnableMfg] = useState(!isEditing);
  const [mfgMonths, setMfgMonths] = useState(12);
  const [mfgProvider, setMfgProvider] = useState('');

  const [enableThirdParty, setEnableThirdParty] = useState(false);
  const [planTemplateId, setPlanTemplateId] = useState('');
  const [tpPolicyNumber, setTpPolicyNumber] = useState('');

  const [layers, setLayers] = useState<CoverageLayerInput[]>(() =>
    initialItem
      ? initialItem.coverageLayers.map((l) => ({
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
        }))
      : []
  );

  // When creating a new item, auto-compute layers until the user manually edits layers
  const [manualLayerOverride, setManualLayerOverride] = useState(isEditing);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedRetailer = retailers.find((r) => r.id === retailerPresetId) ?? null;
  const selectedCard = cards.find((c) => c.id === paymentCardId) ?? null;
  const selectedPlan = plans.find((p) => p.id === planTemplateId) ?? null;

  function handleRetailerChange(nextId: string) {
    setRetailerPresetId(nextId);
    const preset = retailers.find((r) => r.id === nextId);
    if (preset) {
      setMerchantName(preset.name);
      setEnableReturn(true);
      setReturnDays(preset.defaultReturnDays);
      setReturnAnchor(preset.returnAnchor);
      setFreeReturn(preset.freeReturn);
    }
  }

  function buildAutoLayers(): CoverageLayerInput[] {
    if (!purchaseDate || !/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) return [];
    return computeCoverageLayers({
      purchaseDate,
      deliveryDate: deliveryDate || undefined,
      merchantName: merchantName.trim() || selectedRetailer?.name || 'Merchant',
      brand: brand.trim() || undefined,
      retailer: selectedRetailer,
      paymentCard: selectedCard,
      merchantReturn: enableReturn
        ? {
            enabled: true,
            returnDays,
            returnAnchor,
            freeReturn,
          }
        : { enabled: false },
      manufacturerWarranty: enableMfg
        ? {
            enabled: true,
            durationMonths: mfgMonths,
            providerName: mfgProvider.trim() || undefined,
          }
        : { enabled: false, durationMonths: 0 },
      thirdPartyPlan: enableThirdParty
        ? {
            enabled: true,
            template: selectedPlan,
            policyNumber: tpPolicyNumber.trim() || undefined,
          }
        : { enabled: false },
    });
  }

  useEffect(() => {
    if (manualLayerOverride) return;
    setLayers(buildAutoLayers());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    manualLayerOverride,
    purchaseDate,
    deliveryDate,
    merchantName,
    brand,
    retailerPresetId,
    paymentCardId,
    enableReturn,
    returnDays,
    returnAnchor,
    freeReturn,
    enableMfg,
    mfgMonths,
    mfgProvider,
    enableThirdParty,
    planTemplateId,
    tpPolicyNumber,
  ]);

  function updateLayer(index: number, patch: Partial<CoverageLayerInput>) {
    setManualLayerOverride(true);
    setLayers((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  function removeLayer(index: number) {
    setManualLayerOverride(true);
    setLayers((prev) => prev.filter((_, i) => i !== index));
  }

  function addCustomLayer() {
    setManualLayerOverride(true);
    setLayers((prev) => [
      ...prev,
      {
        kind: 'manufacturer_warranty',
        providerName: brand.trim() || 'Warranty Provider',
        startDate: purchaseDate || today,
        endDate: purchaseDate || today,
        requiredDocs: ['receipt', 'serial_number'],
        alertsMuted: false,
      },
    ]);
  }

  function handleRecalculate() {
    setManualLayerOverride(false);
    setLayers(buildAutoLayers());
  }

  async function handleSerialStickerUpload(file: File | undefined) {
    if (!file) return;
    setStagedSerialPhoto(file);
    setSerialOcrBusy(true);
    setSerialNotice(null);
    setError(null);
    try {
      const res = await api.extractSerial(file);
      if (res.serial.serialNumber) setSerialNumber(res.serial.serialNumber);
      if (res.serial.model && !model.trim()) setModel(res.serial.model);
      if (res.serial.brand && !brand.trim()) setBrand(res.serial.brand);
      setSerialNotice(
        res.serial.serialNumber
          ? `Detected serial ${res.serial.serialNumber} (photo will be saved to R2 on save).`
          : 'Serial photo staged for R2 upload (no serial text detected).'
      );
    } catch (err) {
      setSerialNotice(
        `Serial photo staged for R2 upload (OCR skipped: ${
          err instanceof Error ? err.message : 'unavailable'
        }).`
      );
    } finally {
      setSerialOcrBusy(false);
      if (serialInputRef.current) serialInputRef.current.value = '';
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const subtotal = parseOptionalNumber(subtotalStr);
      const tax = parseOptionalNumber(taxStr);
      const total =
        parseOptionalNumber(totalStr) ??
        (subtotal !== undefined && tax !== undefined
          ? Number((subtotal + tax).toFixed(2))
          : subtotal);

      await onSave(
        {
          name: name.trim(),
          brand: brand.trim() || undefined,
          model: model.trim() || undefined,
          serialNumber: serialNumber.trim() || undefined,
          category: category.trim() || undefined,
          notes: notes.trim() || undefined,
          channel,
          merchantName: merchantName.trim(),
          retailerPresetId: retailerPresetId || undefined,
          orderNumber: orderNumber.trim() || undefined,
          purchaseDate,
          deliveryDate: deliveryDate || undefined,
          subtotalUsd: subtotal,
          taxUsd: tax,
          totalUsd: total,
          currency: 'USD',
          paymentCardId: paymentCardId || undefined,
          orderUrl: orderUrl.trim() || undefined,
          status,
          refundExpectedUsd: initialItem?.refundExpectedUsd,
          refundConfirmedDate: initialItem?.refundConfirmedDate,
          activeClaim: initialItem?.activeClaim ?? null,
          coverageLayers: layers,
        },
        stagedReceipt || stagedSerialPhoto
          ? { receipt: stagedReceipt, serialPhoto: stagedSerialPhoto }
          : undefined
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save item');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="panel" onSubmit={handleSubmit}>
      <div className="panel-header">
        <div>
          <h2>{isEditing ? `Edit Item: ${initialItem?.name}` : 'Add Tracked Item'}</h2>
          <p className="muted small">
            Pick a retailer preset and payment card to auto-calculate stacked return and warranty
            layers.
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {stagedReceipt && (
        <div className="alert alert-success">
          Receipt file <strong>{stagedReceipt.name}</strong> will be attached to R2 Evidence Vault
          when you save.
        </div>
      )}
      {serialNotice && <div className="alert alert-success">{serialNotice}</div>}

      <fieldset className="benefit-box">
        <legend>
          <strong>1. Item Identity</strong>
        </legend>
        <div className="form-grid">
          <label className="span-2">
            Item Name *
            <input
              type="text"
              required
              placeholder="e.g. 27-inch 4K Monitor"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Brand
            <input
              type="text"
              placeholder="e.g. Dell, Sony, Apple"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
            />
          </label>
          <label>
            Model #
            <input
              type="text"
              placeholder="e.g. U2723QE"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
          <label>
            Serial Number
            <div className="inline-input-action">
              <input
                type="text"
                placeholder="From box or device sticker"
                value={serialNumber}
                onChange={(e) => setSerialNumber(e.target.value)}
              />
              <input
                ref={serialInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                style={{ display: 'none' }}
                onChange={(e) => void handleSerialStickerUpload(e.target.files?.[0])}
              />
              <button
                type="button"
                className="btn btn-small btn-secondary"
                disabled={serialOcrBusy}
                onClick={() => serialInputRef.current?.click()}
              >
                {serialOcrBusy ? 'OCR...' : 'Snap Sticker'}
              </button>
            </div>
          </label>
          <label>
            Category
            <input
              type="text"
              placeholder="e.g. Electronics, Appliance, Tools"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          </label>
          <label className="span-2">
            Notes
            <textarea
              rows={2}
              placeholder="Purchase notes, promo details, gift recipient, etc."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
        </div>
      </fieldset>

      <fieldset className="benefit-box">
        <legend>
          <strong>2. Purchase &amp; Payment</strong>
        </legend>
        <div className="form-grid">
          <label>
            Purchase Channel
            <select value={channel} onChange={(e) => setChannel(e.target.value as ItemChannel)}>
              <option value="online">Online</option>
              <option value="in_person">In-Person</option>
            </select>
          </label>
          <label>
            Retailer Preset
            <select value={retailerPresetId} onChange={(e) => handleRetailerChange(e.target.value)}>
              <option value="">— Custom / None —</option>
              {retailers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.defaultReturnDays}d {r.returnAnchor})
                </option>
              ))}
            </select>
          </label>
          <label>
            Merchant Name *
            <input
              type="text"
              required
              placeholder="e.g. Amazon, Best Buy"
              value={merchantName}
              onChange={(e) => setMerchantName(e.target.value)}
            />
          </label>
          <label>
            Payment Card
            <select value={paymentCardId} onChange={(e) => setPaymentCardId(e.target.value)}>
              <option value="">— None / Cash / Debit —</option>
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nickname} (•••• {c.last4})
                </option>
              ))}
            </select>
          </label>
          <label>
            Purchase Date *
            <input
              type="date"
              required
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
            />
          </label>
          <label>
            Delivery Date {channel === 'online' ? '(anchors delivery returns)' : '(optional)'}
            <input
              type="date"
              value={deliveryDate}
              onChange={(e) => setDeliveryDate(e.target.value)}
            />
          </label>
          <label>
            Order / Receipt #
            <input
              type="text"
              placeholder="e.g. 114-1234567-8901234"
              value={orderNumber}
              onChange={(e) => setOrderNumber(e.target.value)}
            />
          </label>
          <label>
            Order URL
            <input
              type="url"
              placeholder="https://..."
              value={orderUrl}
              onChange={(e) => setOrderUrl(e.target.value)}
            />
          </label>
          <label>
            Subtotal (USD)
            <input
              type="number"
              min={0}
              step="0.01"
              placeholder="0.00"
              value={subtotalStr}
              onChange={(e) => setSubtotalStr(e.target.value)}
            />
          </label>
          <label>
            Tax (USD)
            <input
              type="number"
              min={0}
              step="0.01"
              placeholder="0.00"
              value={taxStr}
              onChange={(e) => setTaxStr(e.target.value)}
            />
          </label>
          <label>
            Total (USD)
            <input
              type="number"
              min={0}
              step="0.01"
              placeholder="Auto-sums if blank"
              value={totalStr}
              onChange={(e) => setTotalStr(e.target.value)}
            />
          </label>
          {isEditing && (
            <label>
              Status
              <select value={status} onChange={(e) => setStatus(e.target.value as ItemStatus)}>
                <option value="active">Active</option>
                <option value="return_dismissed">Return Dismissed (Kept)</option>
                <option value="return_pending_refund">Return Pending Refund</option>
                <option value="claim_open">Claim Open</option>
                <option value="returned">Returned</option>
                <option value="replaced">Replaced</option>
                <option value="archived">Archived</option>
              </select>
            </label>
          )}
        </div>
      </fieldset>

      <fieldset className="benefit-box">
        <legend>
          <strong>3. Coverage Layer Builder</strong>
        </legend>
        <div className="builder-controls">
          <div className="builder-row">
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={enableReturn}
                onChange={(e) => setEnableReturn(e.target.checked)}
              />
              Merchant Return Window
            </label>
            {enableReturn && (
              <div className="builder-inline-inputs">
                <label className="inline-mini">
                  Days
                  <input
                    type="number"
                    min={0}
                    max={3650}
                    value={returnDays}
                    onChange={(e) => setReturnDays(Number(e.target.value))}
                  />
                </label>
                <label className="inline-mini">
                  Anchor
                  <select
                    value={returnAnchor}
                    onChange={(e) => setReturnAnchor(e.target.value as 'delivery' | 'purchase')}
                  >
                    <option value="delivery">Delivery</option>
                    <option value="purchase">Purchase</option>
                  </select>
                </label>
                <label className="checkbox-inline">
                  <input
                    type="checkbox"
                    checked={freeReturn}
                    onChange={(e) => setFreeReturn(e.target.checked)}
                  />
                  Free return
                </label>
              </div>
            )}
          </div>

          <div className="builder-row">
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={enableMfg}
                onChange={(e) => setEnableMfg(e.target.checked)}
              />
              Manufacturer Warranty
            </label>
            {enableMfg && (
              <div className="builder-inline-inputs">
                <label className="inline-mini">
                  Months
                  <input
                    type="number"
                    min={1}
                    max={240}
                    value={mfgMonths}
                    onChange={(e) => setMfgMonths(Number(e.target.value))}
                  />
                </label>
                <label className="inline-mini">
                  Provider (optional)
                  <input
                    type="text"
                    placeholder="Defaults to Brand"
                    value={mfgProvider}
                    onChange={(e) => setMfgProvider(e.target.value)}
                  />
                </label>
              </div>
            )}
          </div>

          <div className="builder-row">
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={enableThirdParty}
                onChange={(e) => setEnableThirdParty(e.target.checked)}
              />
              3rd-Party Protection Plan
            </label>
            {enableThirdParty && (
              <div className="builder-inline-inputs">
                <label className="inline-mini">
                  Template
                  <select
                    value={planTemplateId}
                    onChange={(e) => setPlanTemplateId(e.target.value)}
                  >
                    <option value="">— Custom 24m stacked —</option>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.provider} ({p.defaultDurationMonths}m,{' '}
                        {p.stackMode === 'stacked_after_mfg' ? 'stacked' : 'concurrent'})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="inline-mini">
                  Policy #
                  <input
                    type="text"
                    placeholder="Optional"
                    value={tpPolicyNumber}
                    onChange={(e) => setTpPolicyNumber(e.target.value)}
                  />
                </label>
              </div>
            )}
          </div>
        </div>

        <div className="row-actions" style={{ marginTop: '0.75rem', marginBottom: '0.75rem' }}>
          <button type="button" className="btn btn-small" onClick={handleRecalculate}>
            Recalculate Auto Layers
          </button>
          <button type="button" className="btn btn-small" onClick={addCustomLayer}>
            + Add Custom Layer
          </button>
          {manualLayerOverride && (
            <span className="muted small">
              Manual layer edits active — click Recalculate to regenerate from presets.
            </span>
          )}
        </div>

        {layers.length === 0 ? (
          <div className="empty-state">
            No coverage layers configured. Enable a builder option above or click "+ Add Custom
            Layer".
          </div>
        ) : (
          <div className="card-list">
            {layers.map((layer, idx) => (
              <div key={layer.id ?? `${layer.kind}-${idx}`} className="layer-edit-card">
                <div className="preset-card-head">
                  <strong>
                    {COVERAGE_KIND_LABELS[layer.kind]} — {layer.providerName}
                  </strong>
                  <button
                    type="button"
                    className="btn btn-small btn-danger"
                    onClick={() => removeLayer(idx)}
                  >
                    Remove
                  </button>
                </div>
                <div className="form-grid" style={{ marginTop: '0.5rem' }}>
                  <label>
                    Type
                    <select
                      value={layer.kind}
                      onChange={(e) =>
                        updateLayer(idx, { kind: e.target.value as CoverageLayerKind })
                      }
                    >
                      {LAYER_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {COVERAGE_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Provider *
                    <input
                      type="text"
                      required
                      value={layer.providerName}
                      onChange={(e) => updateLayer(idx, { providerName: e.target.value })}
                    />
                  </label>
                  <label>
                    Start Date *
                    <input
                      type="date"
                      required
                      value={layer.startDate}
                      onChange={(e) => updateLayer(idx, { startDate: e.target.value })}
                    />
                  </label>
                  <label>
                    End Date *
                    <input
                      type="date"
                      required
                      value={layer.endDate}
                      onChange={(e) => updateLayer(idx, { endDate: e.target.value })}
                    />
                  </label>
                  <label>
                    Policy #
                    <input
                      type="text"
                      value={layer.policyNumber ?? ''}
                      onChange={(e) =>
                        updateLayer(idx, { policyNumber: e.target.value || undefined })
                      }
                    />
                  </label>
                  <label>
                    Portal URL
                    <input
                      type="url"
                      value={layer.portalUrl ?? ''}
                      onChange={(e) =>
                        updateLayer(idx, { portalUrl: e.target.value || undefined })
                      }
                    />
                  </label>
                  <label>
                    Support Phone
                    <input
                      type="tel"
                      value={layer.phone ?? ''}
                      onChange={(e) => updateLayer(idx, { phone: e.target.value || undefined })}
                    />
                  </label>
                  <label>
                    Required Docs (comma-separated)
                    <input
                      type="text"
                      value={layer.requiredDocs.join(', ')}
                      onChange={(e) =>
                        updateLayer(idx, {
                          requiredDocs: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </fieldset>

      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? 'Saving...' : isEditing ? 'Save Changes' : 'Create Tracked Item'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
