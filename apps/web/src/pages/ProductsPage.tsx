import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { formatPaise, toPaise } from '@retail-pos/shared-utils';
import {
  importProducts,
  importProductsFromPdf,
  listProductBatches,
  listProducts,
  updateProduct,
  type CatalogProduct,
  type ProductBatch,
  type ProductImportSummary,
  type ProductPdfImportSummary,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { parseImportText } from '../lib/product-import.js';
import { getAccessToken, userHasPermission } from '../lib/session.js';
import { ProductQrLabel } from '../components/ProductQrLabel.js';
import { BarcodeLabelModal } from '../components/BarcodeLabelModal.js';

const SAMPLE = `[
  {
    "name": "Paracetamol 500mg",
    "batchNumber": "PCM-001",
    "expiryDate": "2028-06-30",
    "mrp": 25,
    "saleRate": 18.5,
    "quantity": 100
  }
]`;

function money(paise: number): string {
  return formatPaise(Number(paise) || 0);
}

/** Same invoice-column shape as Purchases → Review import, computed live from the
 *  current batch quantity/prices rather than the original invoice snapshot, so it
 *  stays correct after sales reduce stock or a batch's price is edited. GST % is
 *  split evenly into CGST/SGST, matching how sale line items are taxed elsewhere. */
function batchInvoiceLine(batch: ProductBatch, gstRatePercent: number) {
  const amountPaise = batch.purchasePricePaise * batch.quantity;
  const taxablePaise = amountPaise;
  const cgstPercent = gstRatePercent / 2;
  const sgstPercent = gstRatePercent / 2;
  const cgstPaise = Math.round((taxablePaise * cgstPercent) / 100);
  const sgstPaise = Math.round((taxablePaise * sgstPercent) / 100);
  const totalPaise = taxablePaise + cgstPaise + sgstPaise;
  return { amountPaise, taxablePaise, cgstPercent, cgstPaise, sgstPercent, sgstPaise, totalPaise };
}

export function ProductsPage() {
  const token = getAccessToken();
  const canImport = userHasPermission('products.create');
  const canEdit = userHasPermission('products.update');

  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ProductImportSummary | null>(null);
  const [pdfWarnings, setPdfWarnings] = useState<string[]>([]);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [raw, setRaw] = useState(SAMPLE);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [mrp, setMrp] = useState('');
  const [saleRate, setSaleRate] = useState('');
  const [quantity, setQuantity] = useState('');
  const [hsnCode, setHsnCode] = useState('');
  const [packSize, setPackSize] = useState('');
  const [gstRatePercent, setGstRatePercent] = useState('12');

  const [addFormOpen, setAddFormOpen] = useState(false);
  const [addJsonOpen, setAddJsonOpen] = useState(false);

  const [expandedProductId, setExpandedProductId] = useState<string | null>(null);
  const [batchesByProduct, setBatchesByProduct] = useState<Record<string, ProductBatch[]>>({});
  const [batchesLoadingId, setBatchesLoadingId] = useState<string | null>(null);
  const [batchesError, setBatchesError] = useState<string | null>(null);

  const [labelTarget, setLabelTarget] = useState<CatalogProduct | null>(null);
  const [editTarget, setEditTarget] = useState<CatalogProduct | null>(null);
  const [editName, setEditName] = useState('');
  const [editSku, setEditSku] = useState('');
  const [editHsnCode, setEditHsnCode] = useState('');
  const [editPackSize, setEditPackSize] = useState('');
  const [editSellingPrice, setEditSellingPrice] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  function openEdit(product: CatalogProduct) {
    setEditTarget(product);
    setEditName(product.name);
    setEditSku(product.sku ?? '');
    setEditHsnCode(product.hsnCode ?? '');
    setEditPackSize(product.packSize ?? '');
    setEditSellingPrice((product.sellingPricePaise / 100).toString());
    setEditError(null);
  }

  async function handleEditSubmit(event: FormEvent) {
    event.preventDefault();
    if (!token || !editTarget) return;
    setEditSaving(true);
    setEditError(null);
    try {
      await updateProduct(token, editTarget.id, {
        name: editName.trim(),
        sku: editSku.trim() || null,
        hsnCode: editHsnCode.trim() || null,
        packSize: editPackSize.trim() || null,
        sellingPricePaise: toPaise(Number(editSellingPrice)),
      });
      setEditTarget(null);
      await refresh();
    } catch (err) {
      setEditError(err instanceof ApiError || err instanceof Error ? err.message : 'Update failed');
    } finally {
      setEditSaving(false);
    }
  }

  async function handleDelete(product: CatalogProduct) {
    if (!token) return;
    if (!window.confirm(`Delete "${product.name}"? It will be removed from the catalog.`)) return;
    try {
      await updateProduct(token, product.id, { isActive: false });
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function refresh() {
    if (!token) return;
    const list = await listProducts(token);
    setProducts(list);
  }

  async function toggleExpand(productId: string) {
    if (expandedProductId === productId) {
      setExpandedProductId(null);
      return;
    }
    setExpandedProductId(productId);
    if (batchesByProduct[productId] || !token) return;
    setBatchesError(null);
    setBatchesLoadingId(productId);
    try {
      const batches = await listProductBatches(token, productId);
      setBatchesByProduct((current) => ({ ...current, [productId]: batches }));
    } catch (err) {
      setBatchesError(err instanceof ApiError || err instanceof Error ? err.message : 'Failed to load batches');
    } finally {
      setBatchesLoadingId(null);
    }
  }

  useEffect(() => {
    if (!token) return;
    refresh()
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load products'))
      .finally(() => setLoading(false));
  }, [token]);

  async function runImport(text: string): Promise<boolean> {
    if (!token) return false;
    setError(null);
    setSummary(null);
    setPdfWarnings([]);
    setImporting(true);
    try {
      const lines = parseImportText(text);
      const result = await importProducts(token, lines);
      setSummary(result);
      await refresh();
      return true;
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Import failed');
      return false;
    } finally {
      setImporting(false);
    }
  }

  function resetSingleForm() {
    setName('');
    setBatchNumber('');
    setExpiryDate('');
    setMrp('');
    setSaleRate('');
    setQuantity('');
    setHsnCode('');
    setPackSize('');
    setGstRatePercent('12');
  }

  async function handleBulkSubmit(event: FormEvent) {
    event.preventDefault();
    const ok = await runImport(raw);
    if (ok) setAddJsonOpen(false);
  }

  async function handleSingleSubmit(event: FormEvent) {
    event.preventDefault();
    const line = JSON.stringify([
      {
        name,
        batchNumber,
        expiryDate,
        mrp: Number(mrp),
        saleRate: Number(saleRate),
        quantity: Number(quantity),
        ...(hsnCode.trim() ? { hsnCode: hsnCode.trim() } : {}),
        ...(packSize.trim() ? { packSize: packSize.trim() } : {}),
        ...(gstRatePercent.trim() ? { gstRatePercent: Number(gstRatePercent) } : {}),
      },
    ]);
    const ok = await runImport(line);
    if (ok) {
      resetSingleForm();
      setAddFormOpen(false);
    }
  }

  async function handleFile(file: File) {
    if (!token) return;
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    setSelectedFileName(file.name);
    setError(null);
    setSummary(null);
    setPdfWarnings([]);
    setImporting(true);

    if (isPdf) {
      try {
        const result = await importProductsFromPdf(token, file);
        setSummary(result);
        setPdfWarnings(result.parseWarnings);
        await refresh();
        setAddJsonOpen(false);
      } catch (err) {
        setError(err instanceof ApiError || err instanceof Error ? err.message : 'PDF import failed');
      } finally {
        setImporting(false);
      }
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      setRaw(text);
      void runImport(text).then((ok) => {
        if (ok) setAddJsonOpen(false);
      });
    };
    reader.onerror = () => {
      setError('Could not read the selected file');
      setImporting(false);
    };
    reader.readAsText(file);
  }

  const importedQrItems: Array<{ id: string; name: string; barcode: string }> = [];
  const seenQr = new Set<string>();
  for (const row of summary?.results ?? []) {
    if (!row.productId || !row.barcode || seenQr.has(row.productId)) continue;
    seenQr.add(row.productId);
    importedQrItems.push({ id: row.productId, name: row.name, barcode: row.barcode });
  }

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Products</h2>
          <p className="muted">Import pharmacy stock, then sell it from Counter.</p>
        </div>
        {canImport ? (
          <div className="header-actions">
            <button type="button" onClick={() => setAddFormOpen(true)} disabled={importing}>
              Add product
            </button>
            <button type="button" className="ghost" onClick={() => setAddJsonOpen(true)} disabled={importing}>
              Add product in JSON
            </button>
          </div>
        ) : null}
      </div>

      {canImport ? null : <p className="muted">Your role can view products but cannot import them.</p>}

      {canImport && addFormOpen ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Add one product">
          <div className="modal">
            <div className="modal-header-row">
              <h3>Add one product</h3>
              <button type="button" className="ghost" onClick={() => setAddFormOpen(false)} aria-label="Close">
                ✕
              </button>
            </div>
            <form className="product-form" onSubmit={handleSingleSubmit}>
              <label>
                Name
                <input value={name} onChange={(e) => setName(e.target.value)} required disabled={importing} />
              </label>
              <label>
                Batch number
                <input
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  required
                  disabled={importing}
                />
              </label>
              <label>
                Expiry (YYYY-MM-DD)
                <input
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  required
                  disabled={importing}
                />
              </label>
              <label>
                MRP (₹)
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={mrp}
                  onChange={(e) => setMrp(e.target.value)}
                  required
                  disabled={importing}
                />
              </label>
              <label>
                Purchase rate (₹)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={saleRate}
                  onChange={(e) => setSaleRate(e.target.value)}
                  required
                  disabled={importing}
                />
              </label>
              <label>
                Quantity
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  required
                  disabled={importing}
                />
              </label>
              <label>
                HSN
                <input value={hsnCode} onChange={(e) => setHsnCode(e.target.value)} disabled={importing} />
              </label>
              <label>
                Pack
                <input value={packSize} onChange={(e) => setPackSize(e.target.value)} disabled={importing} />
              </label>
              <label>
                GST %
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  value={gstRatePercent}
                  onChange={(e) => setGstRatePercent(e.target.value)}
                  disabled={importing}
                />
              </label>
              {error ? <p className="error">{error}</p> : null}
              <button type="submit" disabled={importing}>
                {importing ? 'Importing…' : 'Import product'}
              </button>
            </form>
          </div>
        </div>
      ) : null}

      {canImport && addJsonOpen ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Import purchase list">
          <div className="modal modal-wide">
            <div className="modal-header-row">
              <h3>Import purchase list</h3>
              <button type="button" className="ghost" onClick={() => setAddJsonOpen(false)} aria-label="Close">
                ✕
              </button>
            </div>
            <p className="muted">
              Choose a Credence Pharma PDF to import products directly into the catalog. JSON and CSV
              still work via paste below. Lines with unreadable batch/expiry are skipped — use Purchases →
              Import invoice to review those.
            </p>
            <form className="product-form" onSubmit={handleBulkSubmit}>
              <div
                className={`file-upload${dragging ? ' file-upload-active' : ''}${importing ? ' file-upload-busy' : ''}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  const file = event.dataTransfer.files[0];
                  if (file) void handleFile(file);
                }}
              >
                <span className="file-upload-label">File</span>
                <input
                  ref={fileInputRef}
                  className="file-upload-input"
                  type="file"
                  accept=".pdf,.json,.csv,application/pdf,text/csv,application/json"
                  disabled={importing}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleFile(file);
                    e.target.value = '';
                  }}
                />
                <div className="file-upload-row">
                  <button
                    type="button"
                    className="file-upload-btn"
                    disabled={importing}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {importing ? 'Importing…' : 'Browse files'}
                  </button>
                  <span className="file-upload-name">
                    {importing && selectedFileName
                      ? selectedFileName
                      : selectedFileName
                        ? selectedFileName
                        : 'Drop a PDF here, or browse — JSON and CSV also supported'}
                  </span>
                </div>
              </div>
              <label>
                Paste
                <textarea
                  className="import-textarea"
                  value={raw}
                  onChange={(e) => setRaw(e.target.value)}
                  spellCheck={false}
                  disabled={importing}
                />
              </label>
              {error ? <p className="error">{error}</p> : null}
              <button type="submit" disabled={importing}>
                {importing ? 'Importing…' : 'Import pasted data'}
              </button>
            </form>
          </div>
        </div>
      ) : null}

      {error && !addFormOpen && !addJsonOpen ? <p className="error import-feedback">{error}</p> : null}
      {pdfWarnings.length > 0 ? (
        <div className="banner-warning" role="status">
          {pdfWarnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}
      {summary ? (
        <p className="status import-feedback">
          Imported {summary.linesProcessed} line{summary.linesProcessed === 1 ? '' : 's'}:{' '}
          {summary.productsCreated} created, {summary.batchesAdded} batches added, {summary.batchesToppedUp} topped
          up, {summary.failed} failed.
          {'linesSkipped' in summary && (summary as ProductPdfImportSummary).linesSkipped > 0
            ? ` ${(summary as ProductPdfImportSummary).linesSkipped} line(s) skipped from the PDF.`
            : ''}
        </p>
      ) : null}

      {importedQrItems.length > 0 ? (
        <section className="panel">
          <h3>QR labels for imported items</h3>
          <p className="muted">Print these and stick them on the pack. Scan at Counter to add the item.</p>
          <div className="qr-label-grid">
            {importedQrItems.map((item) => (
              <ProductQrLabel key={item.id} name={item.name} value={item.barcode} />
            ))}
          </div>
        </section>
      ) : null}

      <section className="panel">
        <h3>Catalog ({products.length})</h3>
        {loading ? (
          <p className="muted">Loading products…</p>
        ) : products.length === 0 ? (
          <p className="muted list-empty">No products yet. Import above to add stock.</p>
        ) : (
          <div className="table-wrap">
            <table className="dashboard-table catalog-table">
              <thead>
                <tr>
                  <th aria-label="Expand" />
                  <th>S No</th>
                  <th>Name</th>
                  <th>HSN</th>
                  <th>Pack</th>
                  <th>GST</th>
                  <th>Barcode</th>
                  <th>Price</th>
                  <th>Quantity</th>
                  <th>Remaining</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {products.map((product, index) => {
                  const barcode = product.barcodes[0];
                  const expanded = expandedProductId === product.id;
                  return (
                    <Fragment key={product.id}>
                      <tr>
                        <td>
                          <button
                            type="button"
                            className="ghost icon-btn"
                            title={expanded ? 'Hide batches' : 'Show batches'}
                            aria-label={`${expanded ? 'Hide' : 'Show'} batches for ${product.name}`}
                            aria-expanded={expanded}
                            onClick={() => void toggleExpand(product.id)}
                          >
                            {expanded ? '▾' : '▸'}
                          </button>
                        </td>
                        <td>{index + 1}</td>
                        <td>{product.name}</td>
                        <td>{product.hsnCode ?? '—'}</td>
                        <td>{product.packSize ?? '—'}</td>
                        <td>{product.gstRatePercent != null ? `${product.gstRatePercent}%` : '—'}</td>
                        <td>{barcode ?? '—'}</td>
                        <td>{money(product.sellingPricePaise)}</td>
                        <td>{product.totalReceivedQuantity ?? '—'}</td>
                        <td>{product.availableQuantity ?? '—'}</td>
                        <td>
                          <div className="row-actions">
                            {barcode ? (
                              <button
                                type="button"
                                className="ghost icon-btn"
                                title="Barcode / QR label"
                                aria-label={`Barcode label for ${product.name}`}
                                onClick={() => setLabelTarget(product)}
                              >
                                ▤
                              </button>
                            ) : null}
                            {canEdit ? (
                              <button
                                type="button"
                                className="ghost icon-btn"
                                title="Edit product"
                                aria-label={`Edit ${product.name}`}
                                onClick={() => openEdit(product)}
                              >
                                ✎
                              </button>
                            ) : null}
                            {canEdit ? (
                              <button
                                type="button"
                                className="ghost icon-btn danger"
                                title="Delete product"
                                aria-label={`Delete ${product.name}`}
                                onClick={() => void handleDelete(product)}
                              >
                                🗑
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                      {expanded ? (
                        <tr className="batch-accordion-row">
                          <td colSpan={11}>
                            {batchesLoadingId === product.id ? (
                              <p className="muted">Loading batches…</p>
                            ) : batchesError ? (
                              <p className="error">{batchesError}</p>
                            ) : (
                              <BatchAccordion
                                batches={batchesByProduct[product.id] ?? []}
                                hsnCode={product.hsnCode ?? null}
                                gstRatePercent={product.gstRatePercent ?? 0}
                              />
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {labelTarget?.barcodes[0] ? (
        <BarcodeLabelModal
          name={labelTarget.name}
          value={labelTarget.barcodes[0]}
          onClose={() => setLabelTarget(null)}
        />
      ) : null}

      {editTarget ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Edit product">
          <div className="modal">
            <div className="modal-header-row">
              <h3>Edit product</h3>
              <button type="button" className="ghost" onClick={() => setEditTarget(null)} aria-label="Close">
                ✕
              </button>
            </div>
            <form className="product-form" onSubmit={handleEditSubmit}>
              <label>
                Name
                <input value={editName} onChange={(e) => setEditName(e.target.value)} required disabled={editSaving} />
              </label>
              <label>
                SKU
                <input value={editSku} onChange={(e) => setEditSku(e.target.value)} disabled={editSaving} />
              </label>
              <label>
                HSN
                <input value={editHsnCode} onChange={(e) => setEditHsnCode(e.target.value)} disabled={editSaving} />
              </label>
              <label>
                Pack
                <input value={editPackSize} onChange={(e) => setEditPackSize(e.target.value)} disabled={editSaving} />
              </label>
              <label>
                Selling price (₹)
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={editSellingPrice}
                  onChange={(e) => setEditSellingPrice(e.target.value)}
                  required
                  disabled={editSaving}
                />
              </label>
              {editError ? <p className="error">{editError}</p> : null}
              <button type="submit" disabled={editSaving}>
                {editSaving ? 'Saving…' : 'Save changes'}
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Batch-level table for one expanded product row, matching the vendor invoice's own
 *  columns (S No, HSN, Batch No., Exp. Date, MRP, Sale Rate, Quantity, Amount, Taxable
 *  Amount, CGST %, CGST Amount, SGST %, SGST Amount, Total). */
function BatchAccordion({
  batches,
  hsnCode,
  gstRatePercent,
}: {
  batches: ProductBatch[];
  hsnCode: string | null;
  gstRatePercent: number;
}) {
  if (batches.length === 0) {
    return <p className="muted">No batches recorded for this product yet.</p>;
  }
  return (
    <table className="dashboard-table batch-table">
      <thead>
        <tr>
          <th>S No</th>
          <th>HSN Code</th>
          <th>Batch No.</th>
          <th>Exp. Date</th>
          <th>MRP (Pack)</th>
          <th>Sale Rate</th>
          <th>Quantity</th>
          <th>Amount</th>
          <th>Taxable Amount</th>
          <th>CGST %</th>
          <th>CGST Amount</th>
          <th>SGST %</th>
          <th>SGST Amount</th>
          <th>Total</th>
        </tr>
      </thead>
      <tbody>
        {batches.map((batch, index) => {
          const line = batchInvoiceLine(batch, gstRatePercent);
          return (
            <tr key={batch.id}>
              <td>{index + 1}</td>
              <td>{hsnCode ?? '—'}</td>
              <td>{batch.batchNumber}</td>
              <td>{batch.expiryDate}</td>
              <td>{money(batch.mrpPaise)}</td>
              <td>{money(batch.purchasePricePaise)}</td>
              <td>{batch.quantity}</td>
              <td>{money(line.amountPaise)}</td>
              <td>{money(line.taxablePaise)}</td>
              <td>{line.cgstPercent}</td>
              <td>{money(line.cgstPaise)}</td>
              <td>{line.sgstPercent}</td>
              <td>{money(line.sgstPaise)}</td>
              <td>{money(line.totalPaise)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
