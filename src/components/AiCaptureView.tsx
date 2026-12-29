import { useEffect, useRef, useState } from 'react';
import { computeCoverageLayers, getTodayChicagoIso } from '../../shared/coverageEngine';
import type {
  ExtractedPurchase,
  ItemChannel,
  ItemInput,
  ItemWithDetails,
  PaymentCard,
  RetailerPreset,
} from '../../shared/schemas';
import { api } from '../api/client';
import { FileIcon, SparklesIcon, UploadIcon, XIcon } from './Icons';

export interface AiPrefillDraft {
  input: Partial<ItemInput>;
  receiptFile?: File | null;
}

interface AiCaptureViewProps {
  cards: PaymentCard[];
  retailers: RetailerPreset[];
  onItemsCreated: (created: ItemWithDetails[]) => void;
  onOpenInFullForm: (draft: AiPrefillDraft) => void;
  onCancel: () => void;
}

interface EditableLineItem {
  selected: boolean;
  name: string;
  brand: string;
  model: string;
  serialNumber: string;
  category: string;
  quantity: number;
  unitPriceStr: string;
  mfgMonths: number;
  notes: string;
}

function matchRetailerPreset(
  merchantName: string | undefined,
  retailers: RetailerPreset[]
): RetailerPreset | null {
  if (!merchantName) return null;
  const target = merchantName.trim().toLowerCase();
  return (
    retailers.find((r) => r.name.toLowerCase() === target) ??
    retailers.find(
      (r) => target.includes(r.name.toLowerCase()) || r.name.toLowerCase().includes(target)
    ) ??
    null
  );
}

function matchPaymentCard(
  last4: string | undefined,
  cards: PaymentCard[]
): PaymentCard | null {
  if (!last4) return null;
  return cards.find((c) => c.last4 === last4) ?? null;
}

export function AiCaptureView({
  cards,
  retailers,
  onItemsCreated,
  onOpenInFullForm,
  onCancel,
}: AiCaptureViewProps) {
  const today = getTodayChicagoIso();

  const [emailText, setEmailText] = useState('');
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extractedModel, setExtractedModel] = useState<string | null>(null);

  // Review state (populated after extraction)
  const [hasExtracted, setHasExtracted] = useState(false);
  const [channel, setChannel] = useState<ItemChannel>('online');
  const [retailerPresetId, setRetailerPresetId] = useState('');
  const [merchantName, setMerchantName] = useState('');
  const [paymentCardId, setPaymentCardId] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  const [orderUrl, setOrderUrl] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(today);
  const [deliveryDate, setDeliveryDate] = useState('');
  const [subtotalStr, setSubtotalStr] = useState('');
  const [taxStr, setTaxStr] = useState('');
  const [totalStr, setTotalStr] = useState('');
  const [attachReceiptToAll, setAttachReceiptToAll] = useState(true);
  const [lineItems, setLineItems] = useState<EditableLineItem[]>([]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            const ext = item.type.split('/')[1] || 'png';
            const pastedFile = new File([blob], `pasted-receipt-${Date.now()}.${ext}`, {
              type: item.type,
            });
            setSourceFile(pastedFile);
            setError(null);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  function applyExtraction(purchase: ExtractedPurchase, model: string) {
    const matchedRetailer = matchRetailerPreset(purchase.merchantName, retailers);
    const matchedCard = matchPaymentCard(purchase.cardLast4, cards);

    setChannel(purchase.channel);
    setRetailerPresetId(matchedRetailer?.id ?? '');
    setMerchantName(purchase.merchantName ?? matchedRetailer?.name ?? '');
    setPaymentCardId(matchedCard?.id ?? '');
    setOrderNumber(purchase.orderNumber ?? '');
    setOrderUrl(purchase.orderUrl ?? '');
    setPurchaseDate(purchase.purchaseDate ?? today);
    setDeliveryDate(purchase.deliveryDate ?? '');
    setSubtotalStr(purchase.subtotalUsd !== undefined ? String(purchase.subtotalUsd) : '');
    setTaxStr(purchase.taxUsd !== undefined ? String(purchase.taxUsd) : '');
    setTotalStr(purchase.totalUsd !== undefined ? String(purchase.totalUsd) : '');

    const rows: EditableLineItem[] =
      purchase.lineItems.length > 0
        ? purchase.lineItems.map((li) => ({
            selected: true,
            name: li.name,
            brand: li.brand ?? '',
            model: li.model ?? '',
            serialNumber: li.serialNumber ?? '',
            category: li.category ?? '',
            quantity: li.quantity,
            unitPriceStr: li.unitPriceUsd !== undefined ? String(li.unitPriceUsd) : '',
            mfgMonths: 12,
            notes: li.notes ?? '',
          }))
        : [
            {
              selected: true,
              name: purchase.merchantName ? `${purchase.merchantName} Purchase` : 'New Item',
              brand: '',
              model: '',
              serialNumber: '',
              category: '',
              quantity: 1,
              unitPriceStr: purchase.totalUsd !== undefined ? String(purchase.totalUsd) : '',
              mfgMonths: 12,
              notes: '',
            },
          ];

    setLineItems(rows);
    setExtractedModel(model);
    setHasExtracted(true);
  }

  async function handleExtract() {
    if (!emailText.trim() && !sourceFile) {
      setError('Paste an order confirmation email or choose a receipt / PDF file first.');
      return;
    }
    setExtracting(true);
    setError(null);
    try {
      const res = await api.extractPurchase({
        text: emailText.trim() || undefined,
        file: sourceFile,
      });
      applyExtraction(res.purchase, res.model);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI extraction failed');
    } finally {
      setExtracting(false);
    }
  }

  function updateLineItem(idx: number, patch: Partial<EditableLineItem>) {
    setLineItems((prev) => prev.map((li, i) => (i === idx ? { ...li, ...patch } : li)));
  }

  function addBlankLineItem() {
    setLineItems((prev) => [
      ...prev,
      {
        selected: true,
        name: '',
        brand: '',
        model: '',
        serialNumber: '',
        category: '',
        quantity: 1,
        unitPriceStr: '',
        mfgMonths: 12,
        notes: '',
      },
    ]);
  }

  function buildItemInputForLine(li: EditableLineItem, isSingle: boolean): ItemInput {
    const selectedRetailer = retailers.find((r) => r.id === retailerPresetId) ?? null;
    const selectedCard = cards.find((c) => c.id === paymentCardId) ?? null;
    const resolvedMerchant = merchantName.trim() || selectedRetailer?.name || 'Merchant';

    const unitPrice = li.unitPriceStr.trim() ? Number(li.unitPriceStr) : undefined;
    const orderSubtotal = subtotalStr.trim() ? Number(subtotalStr) : undefined;
    const orderTax = taxStr.trim() ? Number(taxStr) : undefined;
    const orderTotal = totalStr.trim() ? Number(totalStr) : undefined;

    const itemTotal = isSingle
      ? orderTotal ?? (unitPrice !== undefined ? unitPrice * li.quantity : undefined)
      : unitPrice !== undefined
        ? Number((unitPrice * li.quantity).toFixed(2))
        : undefined;

    const layers = computeCoverageLayers({
      purchaseDate,
      deliveryDate: deliveryDate || undefined,
      merchantName: resolvedMerchant,
      brand: li.brand.trim() || undefined,
      retailer: selectedRetailer,
      paymentCard: selectedCard,
      merchantReturn: {
        enabled: true,
        returnDays: selectedRetailer?.defaultReturnDays ?? 30,
        returnAnchor: selectedRetailer?.returnAnchor ?? (channel === 'online' ? 'delivery' : 'purchase'),
        freeReturn: selectedRetailer?.freeReturn ?? true,
      },
      manufacturerWarranty:
        li.mfgMonths > 0
          ? {
              enabled: true,
              durationMonths: li.mfgMonths,
              providerName: li.brand.trim() || undefined,
            }
          : { enabled: false, durationMonths: 0 },
      thirdPartyPlan: { enabled: false },
    });

    const noteParts = [
      li.quantity > 1 ? `Qty ${li.quantity}` : null,
      li.notes.trim() || null,
    ].filter(Boolean);

    return {
      name: li.name.trim(),
      brand: li.brand.trim() || undefined,
      model: li.model.trim() || undefined,
      serialNumber: li.serialNumber.trim() || undefined,
      category: li.category.trim() || undefined,
      notes: noteParts.length > 0 ? noteParts.join(' · ') : undefined,
      channel,
      merchantName: resolvedMerchant,
      retailerPresetId: retailerPresetId || undefined,
      orderNumber: orderNumber.trim() || undefined,
      purchaseDate,
      deliveryDate: deliveryDate || undefined,
      subtotalUsd: isSingle ? orderSubtotal : unitPrice,
      taxUsd: isSingle ? orderTax : undefined,
      totalUsd: itemTotal,
      currency: 'USD',
      paymentCardId: paymentCardId || undefined,
      orderUrl: orderUrl.trim() || undefined,
      status: 'active',
      coverageLayers: layers,
    };
  }

  const selectedLines = lineItems.filter((li) => li.selected && li.name.trim().length > 0);

  async function handleCreateSelected() {
    if (selectedLines.length === 0) {
      setError('Select at least one item with a name to create.');
      return;
    }
    if (!merchantName.trim()) {
      setError('Merchant name is required.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) {
      setError('Purchase date must be YYYY-MM-DD.');
      return;
    }

    setSaving(true);
    setError(null);
    const createdItems: ItemWithDetails[] = [];

    try {
      const isSingle = selectedLines.length === 1;
      for (const li of selectedLines) {
        const input = buildItemInputForLine(li, isSingle);
        let created = await api.createItem(input);

        if (sourceFile && attachReceiptToAll) {
          const att = await api.uploadAttachment(created.id, sourceFile, 'receipt');
          created = { ...created, attachments: [att, ...created.attachments] };
        }
        createdItems.push(created);
      }

      onItemsCreated(createdItems);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to create items from extracted order'
      );
      if (createdItems.length > 0) {
        onItemsCreated(createdItems);
      }
    } finally {
      setSaving(false);
    }
  }

  function handleOpenSingleInForm() {
    const first = selectedLines[0];
    if (!first) return;
    onOpenInFullForm({
      input: buildItemInputForLine(first, true),
      receiptFile: attachReceiptToAll ? sourceFile : null,
    });
  }

  return (
    <div className="detail-stack">
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>AI Capture (Email, PDF Invoice, or Receipt Photo)</h2>
            <p className="muted small">
              Paste an order confirmation email and/or upload a PDF invoice, screenshot, or paper
              receipt photo. Gemini extracts structured fields for 1-click confirmation and
              multi-item splitting.
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <div className="form-grid">
          <label className="span-2">
            Paste Order Confirmation Email / Receipt Text (optional if uploading a file)
            <textarea
              rows={5}
              placeholder="Paste order confirmation email text here..."
              value={emailText}
              onChange={(e) => setEmailText(e.target.value)}
              disabled={extracting || saving}
            />
          </label>

          <div
            className={`span-2 dropzone ${dragActive ? 'dropzone-active' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) {
                setSourceFile(dropped);
                setError(null);
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.pdf,.txt,.html"
              style={{ display: 'none' }}
              onChange={(e) => setSourceFile(e.target.files?.[0] ?? null)}
            />
            <div className="row-actions" style={{ justifyContent: 'center', marginBottom: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={extracting || saving}
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadIcon size={15} />
                {sourceFile ? 'Change File' : 'Choose PDF / Receipt Photo'}
              </button>
              {sourceFile && (
                <span className="pill pill-accent">
                  <FileIcon size={13} />
                  {sourceFile.name}
                </span>
              )}
              {sourceFile && (
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={extracting || saving}
                  onClick={() => {
                    setSourceFile(null);
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                >
                  <XIcon size={13} />
                  Clear
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={extracting || saving || (!emailText.trim() && !sourceFile)}
                onClick={() => void handleExtract()}
              >
                <SparklesIcon size={15} />
                {extracting ? 'Extracting with Gemini...' : 'Extract Purchase Details'}
              </button>
            </div>
            <p className="muted small">
              {dragActive
                ? 'Drop invoice PDF or receipt image here'
                : 'Drag & drop a PDF/photo here, or press Ctrl+V anywhere on this screen to paste a screenshot.'}
            </p>
          </div>
        </div>
      </section>

      {hasExtracted && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Review &amp; Split Order</h2>
              <p className="muted small">
                Verify extracted details{extractedModel ? ` (${extractedModel})` : ''}, pick which
                line items to track, and create them with auto-stacked coverage layers.
              </p>
            </div>
          </div>

          <fieldset className="benefit-box" style={{ marginTop: 0 }}>
            <legend>
              <strong>Shared Order / Receipt Details</strong>
            </legend>
            <div className="form-grid">
              <label>
                Channel
                <select
                  value={channel}
                  onChange={(e) => setChannel(e.target.value as ItemChannel)}
                >
                  <option value="online">Online</option>
                  <option value="in_person">In-Person</option>
                </select>
              </label>
              <label>
                Retailer Preset
                <select
                  value={retailerPresetId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setRetailerPresetId(id);
                    const preset = retailers.find((r) => r.id === id);
                    if (preset && !merchantName.trim()) setMerchantName(preset.name);
                  }}
                >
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
                  value={merchantName}
                  onChange={(e) => setMerchantName(e.target.value)}
                />
              </label>
              <label>
                Payment Card
                <select
                  value={paymentCardId}
                  onChange={(e) => setPaymentCardId(e.target.value)}
                >
                  <option value="">— None / Cash / Debit —</option>
                  {cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nickname} (•••• {c.last4})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Order / Receipt #
                <input
                  type="text"
                  value={orderNumber}
                  onChange={(e) => setOrderNumber(e.target.value)}
                />
              </label>
              <label>
                Purchase Date *
                <input
                  type="date"
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                />
              </label>
              <label>
                Delivery Date
                <input
                  type="date"
                  value={deliveryDate}
                  onChange={(e) => setDeliveryDate(e.target.value)}
                />
              </label>
              <label>
                Order Total (USD)
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={totalStr}
                  onChange={(e) => setTotalStr(e.target.value)}
                />
              </label>
            </div>

            {sourceFile && (
              <label className="checkbox-inline" style={{ marginTop: '0.75rem' }}>
                <input
                  type="checkbox"
                  checked={attachReceiptToAll}
                  onChange={(e) => setAttachReceiptToAll(e.target.checked)}
                />
                Attach "{sourceFile.name}" to every created item as Receipt in R2 Evidence Vault
              </label>
            )}
          </fieldset>

          <fieldset className="benefit-box">
            <legend>
              <strong>Line Items to Track ({selectedLines.length} selected)</strong>
            </legend>
            <div className="card-list">
              {lineItems.map((li, idx) => (
                <div key={idx} className="layer-edit-card">
                  <div className="preset-card-head">
                    <label className="checkbox-inline">
                      <input
                        type="checkbox"
                        checked={li.selected}
                        onChange={(e) => updateLineItem(idx, { selected: e.target.checked })}
                      />
                      Track Item #{idx + 1}
                    </label>
                  </div>
                  <div className="form-grid" style={{ marginTop: '0.5rem' }}>
                    <label className="span-2">
                      Item Name *
                      <input
                        type="text"
                        value={li.name}
                        onChange={(e) => updateLineItem(idx, { name: e.target.value })}
                      />
                    </label>
                    <label>
                      Brand
                      <input
                        type="text"
                        value={li.brand}
                        onChange={(e) => updateLineItem(idx, { brand: e.target.value })}
                      />
                    </label>
                    <label>
                      Model #
                      <input
                        type="text"
                        value={li.model}
                        onChange={(e) => updateLineItem(idx, { model: e.target.value })}
                      />
                    </label>
                    <label>
                      Serial #
                      <input
                        type="text"
                        value={li.serialNumber}
                        onChange={(e) => updateLineItem(idx, { serialNumber: e.target.value })}
                      />
                    </label>
                    <label>
                      Unit Price (USD)
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        value={li.unitPriceStr}
                        onChange={(e) => updateLineItem(idx, { unitPriceStr: e.target.value })}
                      />
                    </label>
                    <label>
                      Qty
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={li.quantity}
                        onChange={(e) =>
                          updateLineItem(idx, { quantity: Math.max(1, Number(e.target.value)) })
                        }
                      />
                    </label>
                    <label>
                      Mfg Warranty (months)
                      <input
                        type="number"
                        min={0}
                        max={240}
                        value={li.mfgMonths}
                        onChange={(e) =>
                          updateLineItem(idx, { mfgMonths: Math.max(0, Number(e.target.value)) })
                        }
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>

            <div className="row-actions" style={{ marginTop: '0.75rem' }}>
              <button type="button" className="btn btn-small" onClick={addBlankLineItem}>
                + Add Line Item
              </button>
            </div>
          </fieldset>

          <div className="form-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving || selectedLines.length === 0}
              onClick={() => void handleCreateSelected()}
            >
              {saving
                ? 'Creating Items & Uploading Receipt...'
                : selectedLines.length === 1
                  ? 'Create Tracked Item'
                  : `Create ${selectedLines.length} Tracked Items`}
            </button>
            {selectedLines.length === 1 && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saving}
                onClick={handleOpenSingleInForm}
              >
                Customize in Full Form
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
