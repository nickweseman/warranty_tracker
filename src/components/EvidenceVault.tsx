import { useEffect, useRef, useState } from 'react';
import {
  ATTACHMENT_KIND_LABELS,
  type AttachmentKind,
  type AttachmentSummary,
  type ExtractedSerial,
} from '../../shared/schemas';
import { api } from '../api/client';
import { ConfirmModal } from './ConfirmModal';
import { CameraIcon, DownloadIcon, FileIcon, TrashIcon, UploadIcon, XIcon } from './Icons';
import { useModalBehavior } from './uiHelpers';

interface EvidenceVaultProps {
  itemId: string;
  attachments: AttachmentSummary[];
  preferredKind?: AttachmentKind | null;
  onAttachmentAdded: (attachment: AttachmentSummary) => void;
  onAttachmentDeleted: (attachmentId: string) => void;
  onSerialExtracted?: (serial: ExtractedSerial) => Promise<void>;
}

const ATTACHMENT_KINDS: AttachmentKind[] = [
  'receipt',
  'serial_photo',
  'item_photo',
  'warranty_terms',
  'card_statement',
  'claim_doc',
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function EvidenceVault({
  itemId,
  attachments,
  preferredKind,
  onAttachmentAdded,
  onAttachmentDeleted,
  onSerialExtracted,
}: EvidenceVaultProps) {
  const [kind, setKind] = useState<AttachmentKind>(preferredKind ?? 'receipt');
  const [uploading, setUploading] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteAtt, setConfirmDeleteAtt] = useState<AttachmentSummary | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<AttachmentSummary | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const serialInputRef = useRef<HTMLInputElement | null>(null);

  useModalBehavior(Boolean(preview), () => setPreview(null));

  useEffect(() => {
    if (preferredKind) {
      setKind(preferredKind);
    }
  }, [preferredKind]);

  async function handleFileUpload(file: File | undefined, uploadKind: AttachmentKind) {
    if (!file) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const added = await api.uploadAttachment(itemId, file, uploadKind);
      onAttachmentAdded(added);
      setNotice(`Saved "${added.filename}" to Evidence Vault.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleSerialSnap(file: File | undefined) {
    if (!file) return;
    setOcrBusy(true);
    setError(null);
    setNotice(null);
    try {
      const added = await api.uploadAttachment(itemId, file, 'serial_photo');
      onAttachmentAdded(added);

      try {
        const res = await api.extractSerial(file);
        if (onSerialExtracted) {
          await onSerialExtracted(res.serial);
        }
        const found = [
          res.serial.brand ? `Brand: ${res.serial.brand}` : null,
          res.serial.model ? `Model: ${res.serial.model}` : null,
          res.serial.serialNumber ? `Serial: ${res.serial.serialNumber}` : null,
        ].filter(Boolean);
        setNotice(
          found.length > 0
            ? `Saved serial photo & extracted ${found.join(' · ')}`
            : 'Saved serial photo, but no readable serial number was detected.'
        );
      } catch (ocrErr) {
        setNotice('Saved serial photo to Evidence Vault.');
        setError(
          ocrErr instanceof Error
            ? `Serial OCR skipped: ${ocrErr.message}`
            : 'Serial OCR could not run'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload serial photo');
    } finally {
      setOcrBusy(false);
      if (serialInputRef.current) serialInputRef.current.value = '';
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDeleteAtt) return;
    const att = confirmDeleteAtt;
    setDeletingId(att.id);
    setError(null);
    setNotice(null);
    try {
      await api.deleteAttachment(itemId, att.id);
      onAttachmentDeleted(att.id);
      if (preview?.id === att.id) setPreview(null);
      setConfirmDeleteAtt(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete attachment');
    } finally {
      setDeletingId(null);
    }
  }

  const isPreviewable = (mime: string) =>
    mime.startsWith('image/') || mime === 'application/pdf' || mime === 'text/plain';

  return (
    <section className="panel" id="evidence-vault">
      <div className="panel-header">
        <div>
          <h2>Evidence Vault ({attachments.length})</h2>
          <p className="muted small">
            Files are stored privately in Cloudflare R2 and packaged automatically into Claim
            Bundles (.zip).
          </p>
        </div>
        <div className="row-actions">
          <input
            ref={serialInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => void handleSerialSnap(e.target.files?.[0])}
          />
          <button
            type="button"
            className="btn btn-secondary btn-small"
            disabled={uploading || ocrBusy}
            onClick={() => serialInputRef.current?.click()}
          >
            <CameraIcon size={14} />
            {ocrBusy ? 'Reading Serial Sticker...' : 'Snap Serial Sticker (OCR)'}
          </button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <div
        className={`dropzone ${dragActive ? 'dropzone-active' : ''}`}
        style={{ marginBottom: '1rem' }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) void handleFileUpload(dropped, kind);
        }}
      >
        <div className="row-actions" style={{ justifyContent: 'center', marginBottom: '0.45rem' }}>
          <label className="inline-mini">
            Document Type
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as AttachmentKind)}
              disabled={uploading || ocrBusy}
            >
              {ATTACHMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ATTACHMENT_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </label>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.pdf,.txt,.html"
            style={{ display: 'none' }}
            onChange={(e) => void handleFileUpload(e.target.files?.[0], kind)}
          />
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={uploading || ocrBusy}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon size={14} />
            {uploading ? 'Uploading to R2...' : `Upload ${ATTACHMENT_KIND_LABELS[kind]}`}
          </button>
        </div>
        <p className="muted small">
          {dragActive
            ? 'Drop file here to upload to Evidence Vault'
            : 'Drag & drop a receipt, PDF, or photo here, or click Upload.'}
        </p>
      </div>

      {attachments.length === 0 ? (
        <div className="empty-state">
          No files attached yet. Drop a receipt, serial sticker photo, warranty terms PDF, or card
          statement above.
        </div>
      ) : (
        <div className="card-list">
          {attachments.map((att) => {
            const isImage = att.mimeType.startsWith('image/');
            return (
              <article key={att.id} className="preset-card">
                <div className="preset-card-head">
                  <div className="attachment-row">
                    {isImage ? (
                      <img
                        src={api.attachmentUrl(itemId, att.id)}
                        alt={att.filename}
                        className="attachment-thumb"
                        loading="lazy"
                        onClick={() => setPreview(att)}
                      />
                    ) : (
                      <div className="attachment-icon-box" aria-hidden="true">
                        <FileIcon size={20} />
                      </div>
                    )}
                    <div>
                      <h3>
                        <span className="pill pill-accent">{ATTACHMENT_KIND_LABELS[att.kind]}</span>
                        <span>{att.filename}</span>
                      </h3>
                      <p className="muted small tabular-nums">
                        {att.mimeType} · {formatBytes(att.sizeBytes)} · Uploaded{' '}
                        {att.uploadedAt.slice(0, 10)}
                      </p>
                    </div>
                  </div>
                  <div className="row-actions">
                    {isPreviewable(att.mimeType) && (
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => setPreview(att)}
                      >
                        Preview
                      </button>
                    )}
                    <a
                      className="btn btn-small"
                      href={api.attachmentUrl(itemId, att.id, true)}
                      download={att.filename}
                    >
                      <DownloadIcon size={14} />
                      Download
                    </a>
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      disabled={deletingId === att.id}
                      onClick={() => setConfirmDeleteAtt(att)}
                    >
                      <TrashIcon size={14} />
                      {deletingId === att.id ? 'Deleting...' : 'Delete'}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {preview && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${preview.filename}`}
          onClick={() => setPreview(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <div>
                <h2>{preview.filename}</h2>
                <p className="muted small">
                  {ATTACHMENT_KIND_LABELS[preview.kind]} · {preview.mimeType} ·{' '}
                  {formatBytes(preview.sizeBytes)}
                </p>
              </div>
              <div className="row-actions">
                <a
                  className="btn btn-primary btn-small"
                  href={api.attachmentUrl(itemId, preview.id, true)}
                  download={preview.filename}
                >
                  <DownloadIcon size={14} />
                  Download
                </a>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => setPreview(null)}
                >
                  <XIcon size={14} />
                  Close
                </button>
              </div>
            </div>

            <div className="attachment-preview-body">
              {preview.mimeType.startsWith('image/') ? (
                <img
                  src={api.attachmentUrl(itemId, preview.id)}
                  alt={preview.filename}
                  className="attachment-preview-img"
                />
              ) : (
                <iframe
                  src={api.attachmentUrl(itemId, preview.id)}
                  title={preview.filename}
                  className="attachment-preview-frame"
                />
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDeleteAtt)}
        title="Delete Attachment"
        message={
          confirmDeleteAtt
            ? `Delete "${confirmDeleteAtt.filename}" from the R2 Evidence Vault?`
            : ''
        }
        confirmLabel="Delete File"
        danger
        busy={Boolean(deletingId)}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setConfirmDeleteAtt(null)}
      />
    </section>
  );
}
