import { useMemo, useState, type FormEvent } from 'react';
import { ApiError } from '../api/client.js';
import { writeOffBatch, type WriteOffReason } from '../api/pos-api.js';
import { getAccessToken } from '../lib/session.js';
import { TooltipButton } from './TooltipButton.js';

const REASONS: { code: WriteOffReason; label: string }[] = [
  { code: 'EXPIRED', label: 'Expired' },
  { code: 'BROKEN', label: 'Broken' },
  { code: 'LEAKED', label: 'Leaked' },
  { code: 'STORAGE_FAULT', label: 'Storage fault' },
  { code: 'OTHER', label: 'Other (note required)' },
];

interface Props {
  productId: string;
  productName: string;
  batch: { id: string; batchNumber: string; expiryDate: string; quantity: number };
  onClose: () => void;
  /** Called after a successful write-off so the caller can reload stock. */
  onDone: () => void;
}

/**
 * Writes off part or all of one batch (docs/domain/batch-integrity.md section 10.1).
 * One clientRequestId per opened modal, so a double click or a retry after a lost response
 * cannot deduct twice — the server answers the repeat with the first record.
 */
export function WriteOffModal({ productId, productName, batch, onClose, onDone }: Props) {
  const expired = batch.expiryDate < new Date().toISOString().slice(0, 10);
  const [quantity, setQuantity] = useState(String(batch.quantity));
  const [reason, setReason] = useState<WriteOffReason>(expired ? 'EXPIRED' : 'BROKEN');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useMemo(() => crypto.randomUUID(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const token = getAccessToken();
    if (!token || saving) return;
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      setError('Enter a whole number of units to write off.');
      return;
    }
    if (qty > batch.quantity) {
      setError(`Only ${batch.quantity} left in this batch.`);
      return;
    }
    if (reason === 'OTHER' && !notes.trim()) {
      setError('Add a note for reason Other.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await writeOffBatch(token, batch.id, {
        quantity: qty,
        reasonCode: reason,
        notes: notes.trim() || null,
        clientRequestId: requestId,
      });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Write-off failed');
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Write off stock">
      <form className="modal" onSubmit={submit}>
        <div className="modal-header-row">
          <h3>Write off stock</h3>
          <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={onClose}>
            ✕
          </TooltipButton>
        </div>
        <p className="muted">
          {productName} · Batch {batch.batchNumber} · Exp. {batch.expiryDate} · {batch.quantity} in stock
        </p>
        <label>
          Reason
          <select value={reason} onChange={(e) => setReason(e.target.value as WriteOffReason)} disabled={saving}>
            {REASONS.map((r) => (
              <option key={r.code} value={r.code} disabled={r.code === 'EXPIRED' && !expired}>
                {r.label}
                {r.code === 'EXPIRED' && !expired ? ' (batch has not expired)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          Quantity (units)
          <input
            type="number"
            min={1}
            max={batch.quantity}
            step={1}
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            disabled={saving}
            required
          />
        </label>
        <label>
          Note{reason === 'OTHER' ? ' (required)' : ' (optional)'}
          <input
            type="text"
            maxLength={500}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            disabled={saving}
          />
        </label>
        {error ? <p className="error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" disabled={saving}>
            {saving ? 'Writing off…' : 'Write off'}
          </button>
        </div>
      </form>
    </div>
  );
}
