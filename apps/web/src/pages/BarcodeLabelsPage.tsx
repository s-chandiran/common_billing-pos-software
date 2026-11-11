import { useEffect, useMemo, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { formatPaise } from '@retail-pos/shared-utils';
import { assignLabelBarcodes, listLabelBatches, type LabelBatch } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';

interface LabelRow extends LabelBatch {
  /** How many stickers to print. 0 means the row is not selected. */
  labels: number;
}

/** Whole packs on hand. A partial pack still counts as one sticker. */
export function stockPackCount(quantity: number, unitsPerPack: number | null): number {
  if (unitsPerPack != null && unitsPerPack > 0) return Math.ceil(quantity / unitsPerPack);
  return quantity;
}

/** Pack MRP. Stored mrp is per tablet when a strip size is set. */
export function packMrpPaise(mrpPaise: number, unitsPerPack: number | null): number {
  return mrpPaise * (unitsPerPack != null && unitsPerPack > 0 ? unitsPerPack : 1);
}

/** `2027-09-01` and `2027-09` both print as `09/2027`. */
export function formatLabelExpiry(expiry: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(expiry);
  if (!match) return expiry;
  return `${match[2]}/${match[1]}`;
}

function drawBarcode(value: string): string | null {
  const canvas = document.createElement('canvas');
  try {
    JsBarcode(canvas, value, {
      format: 'CODE128',
      width: 1.4,
      height: 42,
      displayValue: false,
      margin: 0,
    });
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export function BarcodeLabelsPage() {
  const [rows, setRows] = useState<LabelRow[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<LabelRow[] | null>(null);
  const [barcodeSrc, setBarcodeSrc] = useState<Record<string, string>>({});

  useEffect(() => {
    const token = getAccessToken();
    if (!token) return;
    listLabelBatches(token)
      .then((batches) => {
        setRows(
          batches.map((batch) => ({
            ...batch,
            labels: stockPackCount(batch.quantity, batch.unitsPerPack),
          })),
        );
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load batches'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!sheet) return;
    const frame = requestAnimationFrame(() => window.print());
    return () => cancelAnimationFrame(frame);
  }, [sheet]);

  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      needle
        ? rows.filter(
            (row) =>
              row.productName.toLowerCase().includes(needle) ||
              row.batchNumber.toLowerCase().includes(needle),
          )
        : rows,
    [rows, needle],
  );

  const selected = rows.filter((row) => row.labels > 0);
  const labelTotal = selected.reduce((sum, row) => sum + row.labels, 0);

  function setLabels(batchId: string, labels: number) {
    setRows((current) =>
      current.map((row) => {
        if (row.batchId !== batchId) return row;
        const packs = stockPackCount(row.quantity, row.unitsPerPack);
        const next = Number.isFinite(labels) ? Math.max(0, Math.min(packs, Math.trunc(labels))) : 0;
        return { ...row, labels: next };
      }),
    );
  }

  function toggle(batchId: string, on: boolean) {
    setRows((current) =>
      current.map((row) => {
        if (row.batchId !== batchId) return row;
        const packs = stockPackCount(row.quantity, row.unitsPerPack);
        return { ...row, labels: on ? packs : 0 };
      }),
    );
  }

  async function handlePrint() {
    const token = getAccessToken();
    const chosen = rows.filter((row) => row.labels > 0);
    if (!token || chosen.length === 0 || printing) return;
    setPrinting(true);
    setError(null);
    try {
      const assigned = await assignLabelBarcodes(
        token,
        chosen.map((row) => row.batchId),
      );
      const byId = new Map(assigned.map((item) => [item.batchId, item.labelBarcode]));
      const nextRows = rows.map((row) => {
        const code = byId.get(row.batchId);
        return code ? { ...row, labelBarcode: code } : row;
      });
      const printed = nextRows.filter((row) => row.labels > 0 && row.labelBarcode);
      const srcs: Record<string, string> = {};
      for (const row of printed) {
        if (!row.labelBarcode || srcs[row.labelBarcode]) continue;
        const src = drawBarcode(row.labelBarcode);
        if (src) srcs[row.labelBarcode] = src;
      }
      setRows(nextRows);
      setBarcodeSrc(srcs);
      setSheet(printed);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not print labels');
    } finally {
      setPrinting(false);
    }
  }

  const stickers = (sheet ?? []).flatMap((row) =>
    Array.from({ length: row.labels }, (_, copy) => ({ row, copy })),
  );

  return (
    <div className="dashboard-page barcode-labels-page">
      <div className="dashboard-header barcode-labels-controls">
        <div>
          <h2>Barcode Labels</h2>
          <p className="muted">
            Each sticker is one batch: product name, batch number, expiry, MRP, and that batch’s own barcode.
            Scanning it at checkout adds that batch. Barcodes are created when you print.
          </p>
        </div>
      </div>

      {error ? <p className="error barcode-labels-controls">{error}</p> : null}

      <div className="barcode-labels-toolbar barcode-labels-controls">
        <input
          type="search"
          placeholder="Search product or batch..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search product or batch"
        />
        <div className="barcode-labels-toolbar-end">
          <span className="muted">
            Selected: {selected.length} {selected.length === 1 ? 'batch' : 'batches'} · {labelTotal}{' '}
            {labelTotal === 1 ? 'label' : 'labels'}
          </span>
          <button type="button" disabled={labelTotal === 0 || printing} onClick={() => void handlePrint()}>
            {printing ? 'Preparing…' : 'Print Labels'}
          </button>
        </div>
      </div>

      <div className="table-wrap barcode-labels-table barcode-labels-controls">
        {loading ? (
          <p className="muted">Loading batches…</p>
        ) : visible.length === 0 ? (
          <p className="muted list-empty">
            {rows.length === 0 ? 'No batches with stock.' : 'No batches match that search.'}
          </p>
        ) : (
          <table className="dashboard-table table-card-mobile">
            <thead>
              <tr>
                <th className="col-center" />
                <th>Product</th>
                <th>Batch</th>
                <th className="col-center">Expiry</th>
                <th className="col-num">MRP</th>
                <th className="col-num">Stock packs</th>
                <th className="col-num">Labels</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const packs = stockPackCount(row.quantity, row.unitsPerPack);
                return (
                  <tr key={row.batchId}>
                    <td className="col-center" data-label="Select">
                      <input
                        type="checkbox"
                        checked={row.labels > 0}
                        aria-label={`Select ${row.productName} ${row.batchNumber}`}
                        onChange={(e) => toggle(row.batchId, e.target.checked)}
                      />
                    </td>
                    <td data-label="Product">{row.productName}</td>
                    <td data-label="Batch">{row.batchNumber}</td>
                    <td className="col-center" data-label="Expiry">{formatLabelExpiry(row.expiryDate)}</td>
                    <td className="col-num" data-label="MRP">{formatPaise(packMrpPaise(row.mrpPaise, row.unitsPerPack))}</td>
                    <td className="col-num" data-label="Stock packs">{packs}</td>
                    <td className="col-num" data-label="Labels">
                      <input
                        className="label-count-input"
                        type="number"
                        min={0}
                        max={packs}
                        value={row.labels}
                        aria-label={`Labels for ${row.productName} ${row.batchNumber}`}
                        onChange={(e) => setLabels(row.batchId, Number(e.target.value))}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {stickers.length > 0 ? (
        <section className="barcode-label-sheet" aria-label="Label preview">
          {stickers.map(({ row, copy }) => (
            <table className="shelf-label-table" key={`${row.batchId}-${copy}`}>
              <tbody>
                <tr>
                  <th colSpan={2}>{row.productName}</th>
                </tr>
                <tr>
                  <td>B.No: {row.batchNumber}</td>
                  <td>Exp: {formatLabelExpiry(row.expiryDate)}</td>
                </tr>
                <tr>
                  <td colSpan={2} className="shelf-label-barcode">
                    {row.labelBarcode && barcodeSrc[row.labelBarcode] ? (
                      <img src={barcodeSrc[row.labelBarcode]} alt="" />
                    ) : (
                      <span className="shelf-label-code">{row.labelBarcode}</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td colSpan={2} className="shelf-label-mrp">
                    MRP {formatPaise(packMrpPaise(row.mrpPaise, row.unitsPerPack))}
                  </td>
                </tr>
              </tbody>
            </table>
          ))}
        </section>
      ) : null}
    </div>
  );
}
