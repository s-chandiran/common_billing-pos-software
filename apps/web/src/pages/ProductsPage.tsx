import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { formatPaise, toPaise } from '@retail-pos/shared-utils';
import {
  adjustStock,
  importProducts,
  importProductsFromPdf,
  listProductBatches,
  listProducts,
  updateBatch,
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
import { TooltipButton } from '../components/TooltipButton.js';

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

/** Per-tablet rupees shown in Edit Batch. Always strip selling price ÷ tablets per strip.
 *  Returns '' when the pack size isn't set, and never adjusts the strip price itself. */
function derivedUnitSellingPriceInput(sellingPriceRupees: string, unitsPerPack: string): string {
  const units = unitsPerPack.trim() ? Math.trunc(Number(unitsPerPack)) : NaN;
  const selling = Number(sellingPriceRupees);
  if (!Number.isInteger(units) || units < 1 || !Number.isFinite(selling)) return '';
  return (Math.round(toPaise(selling) / units) / 100).toString();
}

/** Same invoice-column shape as Purchases → Review import, computed live from the
 *  current batch quantity/prices rather than the original invoice snapshot, so it
 *  stays correct after sales reduce stock or a batch's price is edited. GST % is
 *  split evenly into CGST/SGST, matching how sale line items are taxed elsewhere. */
/** Whole strips represented by a batch's tablet quantity, for purchasing decisions —
 *  loose tablets left over (not a full strip) are called out separately rather than
 *  silently dropped. `—` when the batch has no strip pricing set. */
function stripQuantityLabel(batch: ProductBatch): string {
  if (!batch.unitsPerPack) return '—';
  const strips = Math.floor(batch.quantity / batch.unitsPerPack);
  const remainder = batch.quantity % batch.unitsPerPack;
  return remainder > 0 ? `${strips} + ${remainder} tabs` : `${strips}`;
}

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

  const canAdjustStock = userHasPermission('inventory.adjust');
  const [editBatchTarget, setEditBatchTarget] = useState<{ product: CatalogProduct; batch: ProductBatch } | null>(
    null,
  );
  const [batchBatchNumber, setBatchBatchNumber] = useState('');
  const [batchExpiryDate, setBatchExpiryDate] = useState('');
  const [batchPurchasePrice, setBatchPurchasePrice] = useState('');
  const [batchMrp, setBatchMrp] = useState('');
  const [batchSellingPrice, setBatchSellingPrice] = useState('');
  const [batchUnitsPerPack, setBatchUnitsPerPack] = useState('');
  const [batchUnitSellingPrice, setBatchUnitSellingPrice] = useState('');
  const [batchQuantity, setBatchQuantity] = useState('');
  const [batchSaving, setBatchSaving] = useState(false);
  const [batchSaveError, setBatchSaveError] = useState<string | null>(null);

  function openEditBatch(product: CatalogProduct, batch: ProductBatch) {
    setEditBatchTarget({ product, batch });
    setBatchBatchNumber(batch.batchNumber);
    setBatchExpiryDate(batch.expiryDate);
    setBatchPurchasePrice((batch.purchasePricePaise / 100).toString());
    // product_batches.mrp_paise is stored per base unit (per tablet) — sale/return math depends
    // on that — but the pharmacist thinks in whole-strip MRP, same as Selling price below, so
    // display the whole-pack figure here and convert back on save.
    setBatchMrp(((batch.mrpPaise * (batch.unitsPerPack ?? 1)) / 100).toString());
    const sellingPriceRupees = (batch.sellingPricePaise / 100).toString();
    const unitsPerPack = batch.unitsPerPack != null ? String(batch.unitsPerPack) : '';
    setBatchSellingPrice(sellingPriceRupees);
    setBatchUnitsPerPack(unitsPerPack);
    setBatchUnitSellingPrice(derivedUnitSellingPriceInput(sellingPriceRupees, unitsPerPack));
    setBatchQuantity(String(batch.quantity));
    setBatchSaveError(null);
  }

  async function refetchBatches(productId: string) {
    if (!token) return;
    const batches = await listProductBatches(token, productId);
    setBatchesByProduct((current) => ({ ...current, [productId]: batches }));
  }

  async function handleEditBatchSubmit(event: FormEvent) {
    event.preventDefault();
    if (!token || !editBatchTarget) return;
    const { product, batch } = editBatchTarget;
    setBatchSaving(true);
    setBatchSaveError(null);
    try {
      const unitsPerPack = batchUnitsPerPack.trim() ? Math.trunc(Number(batchUnitsPerPack)) : null;
      const sellingPricePaise = toPaise(Number(batchSellingPrice));
      // batchMrp is entered/displayed as whole-strip MRP (see openEditBatch); convert to the
      // per-tablet value product_batches.mrp_paise actually stores after validating against the
      // whole-strip selling price, so both sides of the check are the same unit.
      const wholePackMrpPaise = toPaise(Number(batchMrp));
      if (sellingPricePaise > wholePackMrpPaise) {
        throw new Error('Selling price cannot exceed MRP');
      }
      const mrpPaise = unitsPerPack ? Math.round(wholePackMrpPaise / unitsPerPack) : wholePackMrpPaise;
      const newQuantity = Math.trunc(Number(batchQuantity));
      const delta = newQuantity - batch.quantity;
      if (delta !== 0) {
        if (!canAdjustStock) {
          throw new Error('You do not have permission to change stock quantity');
        }
        await adjustStock(token, {
          productId: product.id,
          batchId: batch.id,
          direction: delta > 0 ? 'IN' : 'OUT',
          quantity: Math.abs(delta),
          notes: 'Batch edited from Products screen',
        });
      }
      // Per-tablet price is always the current strip price ÷ tablets per strip. A prefilled
      // value left over from an older pack size (÷10 after the strip was changed to 12) must
      // not be saved, and this must not rewrite sellingPricePaise.
      const unitSellingPricePaise =
        unitsPerPack != null && unitsPerPack >= 1 ? Math.round(sellingPricePaise / unitsPerPack) : null;

      await updateBatch(token, product.id, batch.id, {
        batchNumber: batchBatchNumber.trim(),
        expiryDate: batchExpiryDate,
        purchasePricePaise: toPaise(Number(batchPurchasePrice)),
        mrpPaise,
        sellingPricePaise,
        unitsPerPack,
        unitSellingPricePaise,
      });
      setEditBatchTarget(null);
      await Promise.all([refetchBatches(product.id), refresh()]);
    } catch (err) {
      setBatchSaveError(err instanceof ApiError || err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBatchSaving(false);
    }
  }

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
              <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={() => setAddFormOpen(false)}>
                ✕
              </TooltipButton>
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
              <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={() => setAddJsonOpen(false)}>
                ✕
              </TooltipButton>
            </div>
            <p className="muted">
              Choose a Credence Pharma PDF to import products directly into the catalog. JSON and CSV
              still work via paste below. Lines with unreadable batch/expiry are skipped — use the
              Purchase screen to review those.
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
            <table className="dashboard-table catalog-table table-card-mobile">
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
                        <td data-label="Expand">
                          <TooltipButton
                            type="button"
                            className="ghost icon-btn"
                            tooltip={expanded ? 'Hide batches' : 'Show batches'}
                            aria-label={`${expanded ? 'Hide' : 'Show'} batches for ${product.name}`}
                            aria-expanded={expanded}
                            onClick={() => void toggleExpand(product.id)}
                          >
                            {expanded ? '▾' : '▸'}
                          </TooltipButton>
                        </td>
                        <td data-label="S No">{index + 1}</td>
                        <td data-label="Name">{product.name}</td>
                        <td data-label="HSN">{product.hsnCode ?? '—'}</td>
                        <td data-label="Pack">{product.packSize ?? '—'}</td>
                        <td data-label="GST">{product.gstRatePercent != null ? `${product.gstRatePercent}%` : '—'}</td>
                        <td data-label="Barcode">{barcode ?? '—'}</td>
                        <td data-label="Price">{money(product.sellingPricePaise)}</td>
                        <td data-label="Quantity">{product.totalReceivedQuantity ?? '—'}</td>
                        <td data-label="Remaining">{product.availableQuantity ?? '—'}</td>
                        <td data-label="Actions">
                          <div className="row-actions">
                            {barcode ? (
                              <TooltipButton
                                type="button"
                                className="ghost icon-btn"
                                tooltip="Barcode / QR label"
                                aria-label={`Barcode label for ${product.name}`}
                                onClick={() => setLabelTarget(product)}
                              >
                                ▤
                              </TooltipButton>
                            ) : null}
                            {canEdit ? (
                              <TooltipButton
                                type="button"
                                className="ghost icon-btn"
                                tooltip="Edit product"
                                aria-label={`Edit ${product.name}`}
                                onClick={() => openEdit(product)}
                              >
                                ✎
                              </TooltipButton>
                            ) : null}
                            {canEdit ? (
                              <TooltipButton
                                type="button"
                                className="ghost icon-btn danger"
                                tooltip="Delete product"
                                aria-label={`Delete ${product.name}`}
                                onClick={() => void handleDelete(product)}
                              >
                                🗑
                              </TooltipButton>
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
                                canEdit={canEdit}
                                onEdit={(batch) => openEditBatch(product, batch)}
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
              <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={() => setEditTarget(null)}>
                ✕
              </TooltipButton>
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

      {editBatchTarget ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Edit batch">
          <div className="modal modal-wide">
            <div className="modal-header-row">
              <h3>Edit batch — {editBatchTarget.product.name}</h3>
              <TooltipButton
                type="button"
                className="ghost icon-btn"
                tooltip="Close"
                onClick={() => setEditBatchTarget(null)}
              >
                ✕
              </TooltipButton>
            </div>
            <form className="product-form" onSubmit={handleEditBatchSubmit}>
              <div className="form-row-2">
                <label>
                  Batch number
                  <input
                    value={batchBatchNumber}
                    onChange={(e) => setBatchBatchNumber(e.target.value)}
                    required
                    disabled={batchSaving}
                  />
                </label>
                <label>
                  Expiry date
                  <input
                    type="date"
                    value={batchExpiryDate}
                    onChange={(e) => setBatchExpiryDate(e.target.value)}
                    required
                    disabled={batchSaving}
                  />
                </label>
              </div>
              <div className="form-row-2">
                <label>
                  Purchase price (₹)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={batchPurchasePrice}
                    onChange={(e) => setBatchPurchasePrice(e.target.value)}
                    required
                    disabled={batchSaving}
                  />
                </label>
                <label>
                  MRP (₹) — whole strip/pack
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={batchMrp}
                    onChange={(e) => setBatchMrp(e.target.value)}
                    required
                    disabled={batchSaving}
                  />
                </label>
              </div>
              <div className="form-row-2">
                <label>
                  Selling price (₹) — whole strip/pack
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={batchSellingPrice}
                    onChange={(e) => {
                      const next = e.target.value;
                      setBatchSellingPrice(next);
                      setBatchUnitSellingPrice(derivedUnitSellingPriceInput(next, batchUnitsPerPack));
                    }}
                    required
                    disabled={batchSaving}
                  />
                </label>
                <label>
                  Units per pack (tablets / strip)
                  <input
                    type="number"
                    min="1"
                    step="1"
                    placeholder="Leave blank if not strip-priced"
                    value={batchUnitsPerPack}
                    onChange={(e) => {
                      const next = e.target.value;
                      setBatchUnitsPerPack(next);
                      setBatchUnitSellingPrice(derivedUnitSellingPriceInput(batchSellingPrice, next));
                    }}
                    disabled={batchSaving}
                  />
                </label>
              </div>
              <div className="form-row-2">
                <label>
                  Unit selling price (₹) — per tablet
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder="Set tablets per strip to calculate"
                    value={batchUnitSellingPrice}
                    readOnly
                    disabled={batchSaving}
                  />
                </label>
                <label>
                  Quantity
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={batchQuantity}
                    onChange={(e) => setBatchQuantity(e.target.value)}
                    required
                    disabled={batchSaving || !canAdjustStock}
                  />
                </label>
              </div>
              {batchUnitsPerPack.trim() ? (
                <p className="muted">
                  Per tablet is the strip selling price ÷ tablets per strip. Changing tablets per
                  strip does not change the strip price.
                </p>
              ) : null}
              {!canAdjustStock ? (
                <p className="muted">
                  You don't have permission to change stock quantity — this field is read-only.
                </p>
              ) : null}
              {batchSaveError ? <p className="error">{batchSaveError}</p> : null}
              <button type="submit" disabled={batchSaving}>
                {batchSaving ? 'Saving…' : 'Save batch'}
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
  canEdit,
  onEdit,
}: {
  batches: ProductBatch[];
  hsnCode: string | null;
  gstRatePercent: number;
  canEdit: boolean;
  onEdit: (batch: ProductBatch) => void;
}) {
  if (batches.length === 0) {
    return <p className="muted">No batches recorded for this product yet.</p>;
  }
  return (
    <table className="dashboard-table batch-table table-card-mobile">
      <thead>
        <tr>
          <th>S No</th>
          <th>HSN Code</th>
          <th>Batch No.</th>
          <th>Exp. Date</th>
          <th>MRP (Pack)</th>
          <th>Sale Rate</th>
          <th>Quantity</th>
          <th>Strip Qty</th>
          <th>Amount</th>
          <th>Taxable Amount</th>
          <th>CGST %</th>
          <th>CGST Amount</th>
          <th>SGST %</th>
          <th>SGST Amount</th>
          <th>Total</th>
          {canEdit ? <th aria-label="Actions" /> : null}
        </tr>
      </thead>
      <tbody>
        {batches.map((batch, index) => {
          const line = batchInvoiceLine(batch, gstRatePercent);
          return (
            <tr key={batch.id}>
              <td data-label="S No">{index + 1}</td>
              <td data-label="HSN Code">{hsnCode ?? '—'}</td>
              <td data-label="Batch No.">{batch.batchNumber}</td>
              <td data-label="Exp. Date">{batch.expiryDate}</td>
              <td data-label="MRP (Pack)">{money(batch.mrpPaise * (batch.unitsPerPack ?? 1))}</td>
              <td data-label="Sale Rate">{money(batch.purchasePricePaise)}</td>
              <td data-label="Quantity">{batch.quantity}</td>
              <td data-label="Strip Qty">{stripQuantityLabel(batch)}</td>
              <td data-label="Amount">{money(line.amountPaise)}</td>
              <td data-label="Taxable Amount">{money(line.taxablePaise)}</td>
              <td data-label="CGST %">{line.cgstPercent}</td>
              <td data-label="CGST Amount">{money(line.cgstPaise)}</td>
              <td data-label="SGST %">{line.sgstPercent}</td>
              <td data-label="SGST Amount">{money(line.sgstPaise)}</td>
              <td data-label="Total">{money(line.totalPaise)}</td>
              {canEdit ? (
                <td data-label="Actions">
                  <TooltipButton
                    type="button"
                    className="ghost icon-btn"
                    tooltip="Edit batch"
                    aria-label={`Edit batch ${batch.batchNumber}`}
                    onClick={() => onEdit(batch)}
                  >
                    ✎
                  </TooltipButton>
                </td>
              ) : null}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
