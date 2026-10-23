import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { addGstCapped, formatPaise, toPaise } from '@retail-pos/shared-utils';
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
  type UpdateBatchInput,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { parseImportText } from '../lib/product-import.js';
import { getAccessToken, userHasPermission } from '../lib/session.js';
import { ProductQrLabel } from '../components/ProductQrLabel.js';
import { BarcodeLabelModal } from '../components/BarcodeLabelModal.js';
import { IconPencil } from '../components/ActionIcons.js';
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

/** Like money(), but for figures that can legitimately go negative (e.g. Profit on a
 *  loss-making price) — formatPaise()/validatePaise() reject negative paise outright,
 *  which crashed this screen's live Profit preview the moment a batch's price dipped
 *  into a loss. */
function moneySigned(paise: number): string {
  const safe = Number(paise) || 0;
  return safe < 0 ? `-${formatPaise(-safe)}` : formatPaise(safe);
}

/** Per-tablet rupees shown in Edit Batch. Always strip selling price ÷ tablets per strip.
 *  Returns '' when the pack size isn't set, and never adjusts the strip price itself. */
function derivedUnitSellingPriceInput(sellingPriceRupees: string, unitsPerPack: string): string {
  const units = unitsPerPack.trim() ? Math.trunc(Number(unitsPerPack)) : NaN;
  const selling = Number(sellingPriceRupees);
  if (!Number.isInteger(units) || units < 1 || !Number.isFinite(selling)) return '';
  return (Math.round(toPaise(selling) / units) / 100).toString();
}

/** One batch's local, in-progress edit state inside the combined "Edit product" modal —
 *  every batch of the product gets its own row, all editable at once (no separate
 *  per-batch modal/icon any more). */
interface EditBatchRow {
  batchId: string;
  batchNumber: string;
  expiryDate: string;
  purchasePrice: string;
  /** Whole strip/pack MRP (₹) — product_batches.mrp_paise is stored per tablet, see openEdit. */
  mrp: string;
  /** Whole strip/pack selling price (₹). */
  sellingPrice: string;
  unitsPerPack: string;
  /** Derived, read-only — strip selling price ÷ units per pack. */
  unitSellingPrice: string;
  quantity: string;
}

function toEditBatchRow(batch: ProductBatch): EditBatchRow {
  const sellingPriceRupees = (batch.sellingPricePaise / 100).toString();
  const unitsPerPack = batch.unitsPerPack != null ? String(batch.unitsPerPack) : '';
  return {
    batchId: batch.id,
    batchNumber: batch.batchNumber,
    expiryDate: batch.expiryDate,
    purchasePrice: (batch.purchasePricePaise / 100).toString(),
    mrp: ((batch.mrpPaise * (batch.unitsPerPack ?? 1)) / 100).toString(),
    sellingPrice: sellingPriceRupees,
    unitsPerPack,
    unitSellingPrice: derivedUnitSellingPriceInput(sellingPriceRupees, unitsPerPack),
    quantity: String(batch.quantity),
  };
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

function batchInvoiceLine(
  batch: { purchasePricePaise: number; quantity: number },
  gstRatePercent: number,
) {
  const amountPaise = batch.purchasePricePaise * batch.quantity;
  const taxablePaise = amountPaise;
  const cgstPercent = gstRatePercent / 2;
  const sgstPercent = gstRatePercent / 2;
  const cgstPaise = Math.round((taxablePaise * cgstPercent) / 100);
  const sgstPaise = Math.round((taxablePaise * sgstPercent) / 100);
  const totalPaise = taxablePaise + cgstPaise + sgstPaise;
  return { amountPaise, taxablePaise, cgstPercent, cgstPaise, sgstPercent, sgstPaise, totalPaise };
}

/** Sales total / Profit / Margin for the live batch preview, under the ex-GST pricing model
 *  (docs/domain/gst-on-top-pricing.md): `row.sellingPricePaise` is now the ex-GST whole-strip
 *  price the pharmacist typed, not a GST-inclusive one — GST is added on top via addGstCapped(),
 *  capped at the batch's own whole-strip MRP, mirroring both the purchase side's own
 *  Amount-plus-GST shape (batchInvoiceLine()) and Purchase Import Review's
 *  deriveStripPricing()/lineProfitPaise() (purchase-line.ts). purchaseAmountPaise
 *  (batchInvoiceLine's ex-GST amountPaise) is compared directly against the ex-GST sales figure —
 *  no back-division needed any more, since neither side is GST-inclusive. */
function batchProfitLine(
  row: { sellingPricePaise: number; unitsPerPack: number | null; quantity: number; mrpPaise: number },
  purchaseAmountPaise: number,
  gstRatePercent: number,
) {
  const unitsPerPack = row.unitsPerPack && row.unitsPerPack >= 1 ? row.unitsPerPack : 1;
  const unitSellingExGstPaise = Math.round(row.sellingPricePaise / unitsPerPack);
  const unitMrpPaise = Math.round(row.mrpPaise / unitsPerPack);
  const unitCharge = addGstCapped(unitSellingExGstPaise, gstRatePercent, unitMrpPaise);
  const salesTotalPaise = unitCharge.chargedPaise * row.quantity;
  const salesExGstPaise = unitCharge.taxableAmountPaise * row.quantity;
  const profitPaise = salesExGstPaise - purchaseAmountPaise;
  const marginPercent = salesExGstPaise > 0 ? (profitPaise / salesExGstPaise) * 100 : null;
  return { salesTotalPaise, salesExGstPaise, profitPaise, marginPercent, cappedAtMrp: unitCharge.cappedAtMrp };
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
  const [sellingPrice, setSellingPrice] = useState('');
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
  // Every batch of the product being edited gets its own row here — one combined
  // "Edit product" modal edits the product fields and all of its batches at once, so
  // there is no separate per-batch edit icon/modal any more.
  const [editBatchRows, setEditBatchRows] = useState<EditBatchRow[]>([]);

  function updateEditBatchRow(batchId: string, patch: Partial<EditBatchRow>) {
    setEditBatchRows((rows) => rows.map((row) => (row.batchId === batchId ? { ...row, ...patch } : row)));
  }

  async function refetchBatches(productId: string) {
    if (!token) return;
    const batches = await listProductBatches(token, productId);
    setBatchesByProduct((current) => ({ ...current, [productId]: batches }));
    return batches;
  }

  function batchRowChanged(row: EditBatchRow, original: ProductBatch): boolean {
    const unitsPerPack = row.unitsPerPack.trim() ? Math.trunc(Number(row.unitsPerPack)) : null;
    const wholePackMrpPaise = toPaise(Number(row.mrp));
    const mrpPaise = unitsPerPack ? Math.round(wholePackMrpPaise / unitsPerPack) : wholePackMrpPaise;
    return (
      row.batchNumber.trim() !== original.batchNumber ||
      row.expiryDate !== original.expiryDate ||
      toPaise(Number(row.purchasePrice)) !== original.purchasePricePaise ||
      mrpPaise !== original.mrpPaise ||
      toPaise(Number(row.sellingPrice)) !== original.sellingPricePaise ||
      unitsPerPack !== (original.unitsPerPack ?? null) ||
      Math.trunc(Number(row.quantity)) !== original.quantity
    );
  }

  async function handleEditSubmit(event: FormEvent) {
    event.preventDefault();
    if (!token || !editTarget) return;
    setEditSaving(true);
    setEditError(null);
    try {
      const originalBatches = batchesByProduct[editTarget.id] ?? [];
      // Validate every changed batch row up front so a bad row blocks the whole save
      // instead of partially applying — nothing below throws once we start writing.
      const batchUpdates: Array<{ batch: ProductBatch; quantityDelta: number; payload: UpdateBatchInput }> = [];
      for (const row of editBatchRows) {
        const original = originalBatches.find((b) => b.id === row.batchId);
        if (!original || !batchRowChanged(row, original)) continue;
        const unitsPerPack = row.unitsPerPack.trim() ? Math.trunc(Number(row.unitsPerPack)) : null;
        const sellingPricePaise = toPaise(Number(row.sellingPrice));
        // row.mrp is entered/displayed as whole-strip MRP (see toEditBatchRow); convert to the
        // per-tablet value product_batches.mrp_paise actually stores. sellingPricePaise is now the
        // ex-GST price (docs/domain/gst-on-top-pricing.md) — GST is added and capped at this MRP
        // at sale time, so there is nothing to reject here even when selling price exceeds MRP.
        const wholePackMrpPaise = toPaise(Number(row.mrp));
        const mrpPaise = unitsPerPack ? Math.round(wholePackMrpPaise / unitsPerPack) : wholePackMrpPaise;
        const newQuantity = Math.trunc(Number(row.quantity));
        const quantityDelta = newQuantity - original.quantity;
        if (quantityDelta !== 0 && !canAdjustStock) {
          throw new Error('You do not have permission to change stock quantity');
        }
        // Per-tablet price is always the current strip price ÷ tablets per strip. A prefilled
        // value left over from an older pack size (÷10 after the strip was changed to 12) must
        // not be saved, and this must not rewrite sellingPricePaise.
        const unitSellingPricePaise =
          unitsPerPack != null && unitsPerPack >= 1 ? Math.round(sellingPricePaise / unitsPerPack) : null;
        batchUpdates.push({
          batch: original,
          quantityDelta,
          payload: {
            batchNumber: row.batchNumber.trim(),
            expiryDate: row.expiryDate,
            purchasePricePaise: toPaise(Number(row.purchasePrice)),
            mrpPaise,
            sellingPricePaise,
            unitsPerPack,
            unitSellingPricePaise,
          },
        });
      }

      await updateProduct(token, editTarget.id, {
        name: editName.trim(),
        sku: editSku.trim() || null,
        hsnCode: editHsnCode.trim() || null,
        packSize: editPackSize.trim() || null,
        sellingPricePaise: toPaise(Number(editSellingPrice)),
      });

      for (const { batch, quantityDelta, payload } of batchUpdates) {
        if (quantityDelta !== 0) {
          await adjustStock(token, {
            productId: editTarget.id,
            batchId: batch.id,
            direction: quantityDelta > 0 ? 'IN' : 'OUT',
            quantity: Math.abs(quantityDelta),
            notes: 'Batch edited from Products screen',
          });
        }
        await updateBatch(token, editTarget.id, batch.id, payload);
      }

      const productId = editTarget.id;
      setEditTarget(null);
      setEditBatchRows([]);
      await Promise.all([refetchBatches(productId), refresh()]);
    } catch (err) {
      setEditError(err instanceof ApiError || err instanceof Error ? err.message : 'Update failed');
    } finally {
      setEditSaving(false);
    }
  }

  async function openEdit(product: CatalogProduct) {
    setEditTarget(product);
    setEditName(product.name);
    setEditSku(product.sku ?? '');
    setEditHsnCode(product.hsnCode ?? '');
    setEditPackSize(product.packSize ?? '');
    setEditSellingPrice((product.sellingPricePaise / 100).toString());
    setEditError(null);
    const cached = batchesByProduct[product.id];
    const batches = cached ?? (await refetchBatches(product.id)) ?? [];
    setEditBatchRows(batches.map(toEditBatchRow));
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
    setSellingPrice('');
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
        sellingPrice: Number(sellingPrice),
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
          <div className="modal modal-wide">
            <div className="modal-header-row">
              <h3>Add one product</h3>
              <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={() => setAddFormOpen(false)}>
                ✕
              </TooltipButton>
            </div>
            <form className="product-form" onSubmit={handleSingleSubmit}>
              <div className="form-row-2">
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
              </div>
              <div className="form-row-2">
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
              </div>
              <div className="form-row-2">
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
                  Sale rate (₹)
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={sellingPrice}
                    onChange={(e) => setSellingPrice(e.target.value)}
                    required
                    disabled={importing}
                  />
                </label>
              </div>
              <div className="form-row-2">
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
              </div>
              <div className="form-row-2">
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
              </div>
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
                                className="ghost icon-btn edit"
                                tooltip="Edit product"
                                aria-label={`Edit ${product.name}`}
                                onClick={() => void openEdit(product)}
                              >
                                <IconPencil />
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
          <div className="modal modal-wide product-edit-modal">
            <div className="modal-header-row">
              <h3>Edit product — {editTarget.name}</h3>
              <TooltipButton
                type="button"
                className="ghost icon-btn"
                tooltip="Close"
                onClick={() => {
                  setEditTarget(null);
                  setEditBatchRows([]);
                }}
              >
                ✕
              </TooltipButton>
            </div>
            <form className="product-form" onSubmit={handleEditSubmit}>
              <div className="edit-modal-scroll">
                <h4>Product details</h4>
                <div className="form-row-2">
                  <label>
                    Name
                    <input value={editName} onChange={(e) => setEditName(e.target.value)} required disabled={editSaving} />
                  </label>
                  <label>
                    SKU
                    <input value={editSku} onChange={(e) => setEditSku(e.target.value)} disabled={editSaving} />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    HSN
                    <input value={editHsnCode} onChange={(e) => setEditHsnCode(e.target.value)} disabled={editSaving} />
                  </label>
                  <label>
                    Pack label
                    <input value={editPackSize} onChange={(e) => setEditPackSize(e.target.value)} disabled={editSaving} />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Default selling price (₹{editTarget.isPharmacy ? ', excl. GST' : ', incl. GST'})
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
                </div>
                <p className="muted">
                  This is the product's catalog default — used when a batch has no price of its own.
                  Each batch below has its own selling price, which is what's actually charged at the
                  counter whenever a batch has one set.
                  {editTarget.isPharmacy
                    ? ' Pharmacy products: GST is added and capped at MRP when charged, same as the batch Selling price fields below.'
                    : ' Retail products have no batches and no MRP cap — this price is charged exactly as entered, GST-inclusive, unchanged.'}
                </p>

                {editBatchRows.length > 0 ? (
                  <div className="edit-batches-section">
                    <h4>Batches</h4>
                    {editBatchRows.map((row, index) => {
                      const purchasePricePaise = toPaise(Number(row.purchasePrice) || 0);
                      const quantity = Math.trunc(Number(row.quantity) || 0);
                      const line = batchInvoiceLine({ purchasePricePaise, quantity }, editTarget.gstRatePercent ?? 0);
                      const unitsPerPackNum = row.unitsPerPack.trim() ? Math.trunc(Number(row.unitsPerPack)) : null;
                      const profit = batchProfitLine(
                        {
                          sellingPricePaise: toPaise(Number(row.sellingPrice) || 0),
                          unitsPerPack: unitsPerPackNum,
                          quantity,
                          mrpPaise: toPaise(Number(row.mrp) || 0),
                        },
                        line.amountPaise,
                        editTarget.gstRatePercent ?? 0,
                      );
                      return (
                        <div className="edit-batch-row" key={row.batchId}>
                          <div className="edit-batch-row-header">
                            <span className="edit-batch-row-index">Batch {index + 1}</span>
                            {row.batchNumber ? <span className="edit-batch-row-number">{row.batchNumber}</span> : null}
                          </div>
                          <div className="form-row-2">
                            <label>
                              Batch number
                              <input
                                value={row.batchNumber}
                                onChange={(e) => updateEditBatchRow(row.batchId, { batchNumber: e.target.value })}
                                required
                                disabled={editSaving}
                              />
                            </label>
                            <label>
                              Expiry date
                              <input
                                type="date"
                                value={row.expiryDate}
                                onChange={(e) => updateEditBatchRow(row.batchId, { expiryDate: e.target.value })}
                                required
                                disabled={editSaving}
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
                                value={row.purchasePrice}
                                onChange={(e) => updateEditBatchRow(row.batchId, { purchasePrice: e.target.value })}
                                required
                                disabled={editSaving}
                              />
                            </label>
                            <label>
                              MRP (₹) — whole strip/pack
                              <input
                                type="number"
                                min="0.01"
                                step="0.01"
                                value={row.mrp}
                                onChange={(e) => updateEditBatchRow(row.batchId, { mrp: e.target.value })}
                                required
                                disabled={editSaving}
                              />
                            </label>
                          </div>
                          <div className="form-row-2">
                            <label>
                              Selling price (₹, excl. GST) — this batch, whole strip/pack
                              <input
                                type="number"
                                min="0.01"
                                step="0.01"
                                value={row.sellingPrice}
                                onChange={(e) => {
                                  const next = e.target.value;
                                  updateEditBatchRow(row.batchId, {
                                    sellingPrice: next,
                                    unitSellingPrice: derivedUnitSellingPriceInput(next, row.unitsPerPack),
                                  });
                                }}
                                required
                                disabled={editSaving}
                              />
                            </label>
                            <label>
                              Units per pack (tablets / strip)
                              <input
                                type="number"
                                min="1"
                                step="1"
                                placeholder="Leave blank if not strip-priced"
                                value={row.unitsPerPack}
                                onChange={(e) => {
                                  const next = e.target.value;
                                  updateEditBatchRow(row.batchId, {
                                    unitsPerPack: next,
                                    unitSellingPrice: derivedUnitSellingPriceInput(row.sellingPrice, next),
                                  });
                                }}
                                disabled={editSaving}
                              />
                            </label>
                          </div>
                          <div className="form-row-2">
                            <label>
                              Unit selling price (₹, excl. GST) — per tablet
                              <input
                                type="number"
                                min="0.01"
                                step="0.01"
                                placeholder="Set tablets per strip to calculate"
                                value={row.unitSellingPrice}
                                disabled
                                title="Calculated automatically from Selling price ÷ Units per pack — not editable"
                              />
                            </label>
                            <label>
                              Quantity
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={row.quantity}
                                onChange={(e) => updateEditBatchRow(row.batchId, { quantity: e.target.value })}
                                required
                                disabled={editSaving || !canAdjustStock}
                              />
                            </label>
                          </div>
                          {row.unitsPerPack.trim() ? (
                            <p className="muted">
                              Per tablet is the strip selling price ÷ tablets per strip. Changing tablets per
                              strip does not change the strip price. Both are entered excluding GST — GST is
                              added and capped at MRP when the customer is charged (see Sale Taxable Amount /
                              Sales total below).
                            </p>
                          ) : null}
                          {!canAdjustStock ? (
                            <p className="muted">
                              You don't have permission to change stock quantity — this field is read-only.
                            </p>
                          ) : null}
                          <dl className="batch-live-totals">
                            <div>
                              <dt>Amount</dt>
                              <dd>{money(line.amountPaise)}</dd>
                            </div>
                            <div>
                              <dt>Taxable Amount</dt>
                              <dd>{money(line.taxablePaise)}</dd>
                            </div>
                            <div>
                              <dt>CGST %</dt>
                              <dd>{line.cgstPercent}</dd>
                            </div>
                            <div>
                              <dt>CGST Amount</dt>
                              <dd>{money(line.cgstPaise)}</dd>
                            </div>
                            <div>
                              <dt>SGST %</dt>
                              <dd>{line.sgstPercent}</dd>
                            </div>
                            <div>
                              <dt>SGST Amount</dt>
                              <dd>{money(line.sgstPaise)}</dd>
                            </div>
                            <div>
                              <dt>Total</dt>
                              <dd>{money(line.totalPaise)}</dd>
                            </div>
                            <div>
                              <dt>Sale Taxable Amount</dt>
                              <dd>{money(profit.salesExGstPaise)}</dd>
                            </div>
                            <div>
                              <dt>Sales total (incl. GST){profit.cappedAtMrp ? ' — capped at MRP' : ''}</dt>
                              <dd>{money(profit.salesTotalPaise)}</dd>
                            </div>
                            <div>
                              <dt>Profit</dt>
                              <dd>{moneySigned(profit.profitPaise)}</dd>
                            </div>
                            <div>
                              <dt>Margin</dt>
                              <dd>{profit.marginPercent == null ? '—' : `${profit.marginPercent.toFixed(1)}%`}</dd>
                            </div>
                          </dl>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>

              <div className="edit-modal-footer">
                {editError ? <p className="error">{editError}</p> : null}
                <button type="submit" disabled={editSaving}>
                  {editSaving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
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
    <table className="dashboard-table batch-table table-card-mobile">
      <thead>
        <tr>
          <th>S No</th>
          <th>HSN Code</th>
          <th>Batch No.</th>
          <th>Exp. Date</th>
          <th>MRP (Pack)</th>
          <th>Purchase price</th>
          <th>Quantity</th>
          <th>Strip Qty</th>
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
              <td data-label="S No">{index + 1}</td>
              <td data-label="HSN Code">{hsnCode ?? '—'}</td>
              <td data-label="Batch No.">{batch.batchNumber}</td>
              <td data-label="Exp. Date">{batch.expiryDate}</td>
              <td data-label="MRP (Pack)">{money(batch.mrpPaise * (batch.unitsPerPack ?? 1))}</td>
              <td data-label="Purchase price">{money(batch.purchasePricePaise)}</td>
              <td data-label="Quantity">{batch.quantity}</td>
              <td data-label="Strip Qty">{stripQuantityLabel(batch)}</td>
              <td data-label="Amount">{money(line.amountPaise)}</td>
              <td data-label="Taxable Amount">{money(line.taxablePaise)}</td>
              <td data-label="CGST %">{line.cgstPercent}</td>
              <td data-label="CGST Amount">{money(line.cgstPaise)}</td>
              <td data-label="SGST %">{line.sgstPercent}</td>
              <td data-label="SGST Amount">{money(line.sgstPaise)}</td>
              <td data-label="Total">{money(line.totalPaise)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
