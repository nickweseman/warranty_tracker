import { useState } from 'react';
import { CheckIcon, CopyIcon, XIcon } from './Icons';
import { useModalBehavior } from './uiHelpers';

interface ClaimPacketModalProps {
  title: string;
  markdown: string;
  onClose: () => void;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function ClaimPacketModal({ title, markdown, onClose }: ClaimPacketModalProps) {
  const [copied, setCopied] = useState(false);

  useModalBehavior(true, onClose);

  async function handleCopy() {
    const ok = await copyTextToClipboard(markdown);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div>
            <h2>{title}</h2>
            <p className="muted small">
              Paste this directly into an LLM to draft your claim or return with zero digging.
            </p>
          </div>
          <div className="row-actions">
            <button type="button" className="btn btn-primary" onClick={() => void handleCopy()}>
              {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              {copied ? 'Copied to Clipboard' : 'Copy LLM Claim Packet'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              <XIcon size={15} />
              Close
            </button>
          </div>
        </div>

        <pre className="packet-preview">{markdown}</pre>
      </div>
    </div>
  );
}
