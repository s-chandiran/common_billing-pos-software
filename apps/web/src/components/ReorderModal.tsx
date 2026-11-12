import { useEffect, useRef, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  getReorderPreview,
  listSales,
  type ReorderIssue,
  type ReorderPreview,
  type SaleListItem,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';
import { searchSuggestionPrices } from '../lib/cart.js';
import { requestReorder } from '../lib/reorder.js';
import { TooltipButton } from './TooltipButton.js';

const ISSUE_LABELS: Record<ReorderIssue, string> = {
  INACTIVE: 'No longer sold',
  OUT_OF_STOCK: 'Out of stock',
  PARTIAL_STOCK: 'Low stock',
};

interface ReorderModalProps {
  /** Open straight on this bill's preview (from a bill detail). Omitted = search first. */
  saleId?: string;
  onClose: () => void;
  /** Called after the lines were handed to POS, so a parent modal can close too. */
  onLoaded?: () => void;
}

interface DraftLine {
  include: boolean;
  quantity: string;
}

/**
 * Reorder / repeat purchase (docs/domain/sale-reorder.md): find an earlier bill by invoice
 * number, customer phone or name, review its medicines at today's price and stock, then load
 * them into POS Checkout. Nothing is written here — the sale is created by Charge as usual.
 */
export function ReorderModal({ saleId, onClose, onLoaded }: ReorderModalProps) {
  const token = getAccessToken();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SaleListItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(saleId ?? null);
  const [preview, setPreview] = useState<ReorderPreview | null>(null);
  const [draft, setDraft] = useState<DraftLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const searchRequestId = useRef(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Debounced bill search — the same GET /v1/sales the Sales screen uses (invoice no. /
  // patient name / patient phone).
  useEffect(() => {
    if (selectedId || !token) return;
    const term = query.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    const requestId = ++searchRequestId.current;
    setSearching(true);
    const timer = setTimeout(() => {
      listSales(token, { q: term, pageSize: 20 })
        .then((data) => {
          if (requestId === searchRequestId.current) setResults(data.items);
        })
        .catch((err: unknown) => {
          if (requestId === searchRequestId.current) {
            setError(err instanceof ApiError || err instanceof Error ? err.message : 'Search failed');
          }
        })
        .finally(() => {
          if (requestId === searchRequestId.current) setSearching(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [query, selectedId, token]);

  useEffect(() => {
    if (!selectedId || !token) return;
    let cancelled = false;
    setPreview(null);
    setError(null);
    getReorderPreview(token, selectedId)
      .then((data) => {
        if (cancelled) return;
        setPreview(data);
        setDraft(
          data.lines.map((line) => {
            const addable = line.product != null && line.issue !== 'INACTIVE' && line.issue !== 'OUT_OF_STOCK';
            const available = Math.max(0, line.product?.availableQuantity ?? 0);
            const qty = line.issue === 'PARTIAL_STOCK' ? available : line.suggestedQuantity;
            return { include: addable && qty > 0, quantity: String(addable ? qty : 0) };
          }),
        );
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not load bill');
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, token]);

  if (!token) return null;

  const chosen = preview
    ? preview.lines
        .map((line, index) => ({ line, draft: draft[index] }))
        .filter(
          (entry): entry is { line: typeof entry.line & { product: NonNullable<typeof entry.line.product> }; draft: DraftLine } =>
            entry.line.product != null && Boolean(entry.draft?.include) && Number(entry.draft?.quantity) > 0,
        )
    : [];

  function updateDraft(index: number, patch: Partial<DraftLine>) {
    setDraft((current) => current.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  }

  function handleLoad() {
    if (!preview || chosen.length === 0) return;
    const { source } = preview;
    requestReorder({
      saleId: source.id,
      invoiceNumber: source.invoiceNumber,
      customerName: source.patientName ?? '',
      customerPhone: source.patientPhone ?? '',
      customerAge: source.patientAge != null ? String(source.patientAge) : '',
      customerAddress: source.patientAddress ?? '',
      doctorName: source.doctorName ?? '',
      lines: chosen.map(({ line, draft: d }) => ({
        product: line.product,
        quantity: Math.floor(Number(d.quantity)),
      })),
    });
    onClose();
    onLoaded?.();
  }

  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Reorder"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header-row">
          <h3>{preview ? `Reorder from ${preview.source.invoiceNumber}` : 'Reorder — find a previous bill'}</h3>
          <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={onClose}>
            ✕
          </TooltipButton>
        </div>

        {error ? <p className="error">{error}</p> : null}

        {!selectedId ? (
          <>
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Invoice no., customer phone or name"
              aria-label="Find a previous bill"
            />
            {searching ? <p className="muted">Searching…</p> : null}
            {!searching && query.trim().length >= 2 && results.length === 0 ? (
              <p className="muted">No bills match.</p>
            ) : null}
            {results.length > 0 ? (
              <div className="table-wrap">
                <table className="dashboard-table">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th className="col-center">Date</th>
                      <th>Customer</th>
                      <th className="col-num">Items</th>
                      <th className="col-num">Total</th>
                      <th className="col-center" />
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((row) => (
                      <tr key={row.id}>
                        <td>{row.invoiceNumber}</td>
                        <td className="col-center">{new Date(row.createdAt).toLocaleDateString()}</td>
                        <td>{row.patientName ?? '—'}</td>
                        <td className="col-num">{row.itemCount}</td>
                        <td className="col-num">{formatPaise(row.totalPaise)}</td>
                        <td className="col-center">
                          <button type="button" className="ghost" onClick={() => setSelectedId(row.id)}>
                            Select
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        ) : null}

        {selectedId && !preview && !error ? <p className="muted">Loading…</p> : null}

        {preview ? (
          <>
            <p className="muted" style={{ margin: 0 }}>
              {new Date(preview.source.createdAt).toLocaleString()}
              {preview.source.patientName ? ` · ${preview.source.patientName}` : ''}
              {preview.source.patientPhone ? ` · ${preview.source.patientPhone}` : ''}
              {' · '}Prices and stock are today&apos;s. The old bill is not changed.
            </p>
            <div className="table-wrap">
              <table className="dashboard-table">
                <thead>
                  <tr>
                    <th className="col-center">Add</th>
                    <th>Medicine</th>
                    <th className="col-num">Last time</th>
                    <th className="col-num">Price today</th>
                    <th className="col-num">In stock</th>
                    <th className="col-num">Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.lines.map((line, index) => {
                    const d = draft[index];
                    const addable = line.product != null && line.issue !== 'INACTIVE' && line.issue !== 'OUT_OF_STOCK';
                    const prices = line.product ? searchSuggestionPrices(line.product) : null;
                    return (
                      <tr key={line.productId}>
                        <td className="col-center">
                          <input
                            type="checkbox"
                            aria-label={`Include ${line.productName}`}
                            checked={Boolean(d?.include)}
                            disabled={!addable}
                            onChange={(event) => updateDraft(index, { include: event.target.checked })}
                          />
                        </td>
                        <td>
                          {line.product?.name ?? line.productName}
                          {line.issue ? (
                            <div className={line.issue === 'PARTIAL_STOCK' ? 'muted' : 'error'} style={{ fontSize: '0.75rem', margin: 0 }}>
                              {ISSUE_LABELS[line.issue]}
                            </div>
                          ) : null}
                        </td>
                        <td className="col-num">
                          {line.previousQuantity}
                          {line.suggestedQuantity < line.previousQuantity ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              {line.previousQuantity - line.suggestedQuantity} returned
                            </div>
                          ) : null}
                        </td>
                        <td className="col-num">
                          {prices ? `${formatPaise(prices.primaryPaise)}${prices.unitsPerPack ? ` /${prices.unitsPerPack}` : ''}` : '—'}
                        </td>
                        <td className="col-num">{line.product ? Math.max(0, line.product.availableQuantity ?? 0) : '—'}</td>
                        <td className="col-num">
                          <input
                            type="number"
                            min={0}
                            step={1}
                            style={{ width: 80, textAlign: 'right' }}
                            aria-label={`Quantity of ${line.productName}`}
                            value={d?.quantity ?? '0'}
                            disabled={!addable}
                            onChange={(event) => updateDraft(index, { quantity: event.target.value, include: Number(event.target.value) > 0 })}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: '0.8rem' }}>
              Quantities are in tablets/units. Anything above today&apos;s stock is reduced when loaded.
            </p>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              {saleId ? (
                <span />
              ) : (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setSelectedId(null);
                    setPreview(null);
                  }}
                >
                  ← Back to search
                </button>
              )}
              <TooltipButton
                type="button"
                tooltip="Open POS Checkout with these medicines. A new bill number is issued when you Charge."
                disabled={chosen.length === 0}
                onClick={handleLoad}
              >
                Load {chosen.length} item{chosen.length === 1 ? '' : 's'} into POS
              </TooltipButton>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
