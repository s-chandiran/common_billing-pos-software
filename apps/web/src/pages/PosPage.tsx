import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  createCustomer,
  createSale,
  fetchInvoicePdfBlob,
  fetchInvoiceHtml,
  listCustomers,
  searchByBarcode,
  searchProducts,
  type ProductSearchResult,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import {
  addProduct,
  canAddUnit,
  cartItemCount,
  cartTotalPaise,
  clearCart,
  createCart,
  lineGst,
  lineMrpTotalPaise,
  lineTotalPaise,
  sellableQuantity,
  updateQuantity,
  type CartState,
} from '../lib/cart.js';
import { downloadBlob, printReceiptHtml } from '../lib/print.js';
import { getAccessToken } from '../lib/session.js';

export function PosPage() {
  const token = getAccessToken();
  const barcodeRef = useRef<HTMLInputElement>(null);

  const [cart, setCart] = useState<CartState>(createCart);
  const [barcode, setBarcode] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [lastInvoice, setLastInvoice] = useState<string | null>(null);
  const [lastSaleId, setLastSaleId] = useState<string | null>(null);
  const [lastTotalPaise, setLastTotalPaise] = useState<number | null>(null);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [receiptBusy, setReceiptBusy] = useState<'print' | 'pdf' | null>(null);
  const [suggestions, setSuggestions] = useState<ProductSearchResult[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const searchRequestId = useRef(0);
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (!token) {
    return null;
  }
  const accessToken = token;

  useEffect(() => {
    const value = barcode.trim();
    if (value.length < 2) {
      setSuggestions([]);
      setActiveSuggestionIndex(-1);
      return;
    }

    const requestId = ++searchRequestId.current;
    const timer = setTimeout(() => {
      searchProducts(accessToken, { q: value, limit: 10 })
        .then((results) => {
          if (searchRequestId.current !== requestId) return;
          setSuggestions(results);
          setShowSuggestions(true);
          setActiveSuggestionIndex(-1);
        })
        .catch(() => {
          if (searchRequestId.current !== requestId) return;
          setSuggestions([]);
        });
    }, 250);

    return () => clearTimeout(timer);
  }, [barcode, accessToken]);

  function tryAddProduct(product: ProductSearchResult) {
    const available = sellableQuantity(product.availableQuantity);
    if (available <= 0) {
      setError(`"${product.name}" is out of stock — it cannot be added to this bill.`);
      setStatus(null);
      setBarcode('');
      setSuggestions([]);
      setShowSuggestions(false);
      setActiveSuggestionIndex(-1);
      barcodeRef.current?.focus();
      return;
    }

    let added = false;
    setCart((current) => {
      if (!canAddUnit(current, product.id, available)) {
        return current;
      }
      added = true;
      return addProduct(current, product);
    });

    if (!added) {
      setError(`Only ${available} unit(s) of "${product.name}" in stock — already in the cart.`);
      setStatus(null);
      barcodeRef.current?.focus();
      return;
    }

    setBarcode('');
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveSuggestionIndex(-1);
    setError(null);
    setStatus(`Added ${product.name}`);
    barcodeRef.current?.focus();
  }

  function selectProduct(product: ProductSearchResult) {
    tryAddProduct(product);
  }

  async function handleBarcodeSubmit(event?: FormEvent) {
    event?.preventDefault();

    if (showSuggestions && activeSuggestionIndex >= 0 && suggestions[activeSuggestionIndex]) {
      selectProduct(suggestions[activeSuggestionIndex]!);
      return;
    }

    const value = barcode.trim();
    if (!value) return;

    setError(null);
    setStatus(null);
    try {
      const products = await searchByBarcode(accessToken, value);
      if (products.length === 0) {
        setError(`No product found for barcode ${value}`);
        return;
      }
      const product = products[0]!;
      tryAddProduct(product);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Search failed');
    }
  }

  function handleBarcodeKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && showSuggestions && suggestions.length > 0) {
      event.preventDefault();
      setActiveSuggestionIndex((i) => (i + 1) % suggestions.length);
      return;
    }
    if (event.key === 'ArrowUp' && showSuggestions && suggestions.length > 0) {
      event.preventDefault();
      setActiveSuggestionIndex((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
      return;
    }
    if (event.key === 'Escape' && showSuggestions) {
      setShowSuggestions(false);
      setActiveSuggestionIndex(-1);
      return;
    }
    if (event.key === 'Enter') {
      void handleBarcodeSubmit();
    }
  }

  function handleBarcodeBlur() {
    blurTimeoutRef.current = setTimeout(() => setShowSuggestions(false), 150);
  }

  function handleBarcodeFocus() {
    if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    if (suggestions.length > 0) setShowSuggestions(true);
  }

  /**
   * Quick-add at bill time: name + phone only. Looks up the phone first so
   * repeat customers don't create duplicate rows; a 409 from a concurrent
   * create is treated the same as "already exists". Full details (email,
   * age, address, gender) are filled in later from the Customers screen.
   */
  async function ensureCustomerRecord(name: string, phone: string) {
    const matches = await listCustomers(accessToken, { q: phone, limit: 5 });
    if (matches.some((c) => c.phone === phone)) return;
    try {
      await createCustomer(accessToken, { name, phone });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFLICT') return;
      throw err;
    }
  }

  async function handleCheckout() {
    if (cart.lines.length === 0) return;

    const totalPaise = cartTotalPaise(cart);
    setCheckoutLoading(true);
    setError(null);
    setStatus(null);

    const name = customerName.trim();
    const phone = customerPhone.trim();
    if ((name && !phone) || (!name && phone)) {
      setError('Enter both customer name and phone, or leave both blank');
      setCheckoutLoading(false);
      return;
    }
    if (name && phone) {
      try {
        await ensureCustomerRecord(name, phone);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not save the customer');
        setCheckoutLoading(false);
        return;
      }
    }

    try {
      const sale = await createSale(accessToken, {
        clientTransactionId: crypto.randomUUID(),
        items: cart.lines.map((line) => ({
          productId: line.productId,
          quantity: line.quantity,
        })),
        payments: [{ method: 'CASH', amountPaise: totalPaise }],
        ...(doctorName.trim() ? { doctorName: doctorName.trim() } : {}),
      });
      setCart(clearCart());
      setDoctorName('');
      setCustomerName('');
      setCustomerPhone('');
      setLastInvoice(sale.invoiceNumber);
      setLastSaleId(sale.id);
      setLastTotalPaise(totalPaise);
      setPaymentModalOpen(true);
      setStatus(`Sale complete — ${sale.invoiceNumber}`);
      barcodeRef.current?.focus();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Checkout failed');
    } finally {
      setCheckoutLoading(false);
    }
  }

  async function handlePrintReceipt() {
    if (!lastSaleId) return;
    setReceiptBusy('print');
    setError(null);
    try {
      const html = await fetchInvoiceHtml(accessToken, lastSaleId);
      printReceiptHtml(html);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the receipt for printing');
    } finally {
      setReceiptBusy(null);
    }
  }

  async function handleDownloadPdf() {
    if (!lastSaleId) return;
    setReceiptBusy('pdf');
    setError(null);
    try {
      const blob = await fetchInvoicePdfBlob(accessToken, lastSaleId);
      downloadBlob(blob, `${lastInvoice ?? lastSaleId}.pdf`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not download the invoice PDF');
    } finally {
      setReceiptBusy(null);
    }
  }

  function handleClosePaymentModal() {
    setPaymentModalOpen(false);
    barcodeRef.current?.focus();
  }

  const totalPaise = cartTotalPaise(cart);

  return (
    <div className="pos-content">
      {lastInvoice && !paymentModalOpen ? (
        <div className="pos-toolbar">
          <span className="pill">Last: {lastInvoice}</span>
          {lastSaleId ? (
            <div className="receipt-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => void handlePrintReceipt()}
                disabled={receiptBusy !== null}
              >
                {receiptBusy === 'print' ? 'Preparing…' : 'Print'}
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => void handleDownloadPdf()}
                disabled={receiptBusy !== null}
              >
                {receiptBusy === 'pdf' ? 'Preparing…' : 'Download PDF'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {paymentModalOpen && lastInvoice ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Payment received">
          <div className="modal">
            <div className="modal-header-row">
              <h3>Payment received</h3>
            </div>
            <p className="pos-modal-invoice">
              Invoice <strong>{lastInvoice}</strong>
              {lastTotalPaise != null ? <> · {formatPaise(lastTotalPaise)}</> : null}
            </p>
            {error ? <p className="error">{error}</p> : null}
            <div className="receipt-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => void handlePrintReceipt()}
                disabled={receiptBusy !== null}
              >
                {receiptBusy === 'print' ? 'Preparing…' : 'Print'}
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => void handleDownloadPdf()}
                disabled={receiptBusy !== null}
              >
                {receiptBusy === 'pdf' ? 'Preparing…' : 'Download PDF'}
              </button>
              <button type="button" onClick={handleClosePaymentModal} disabled={receiptBusy !== null} autoFocus>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="pos-grid">
        <section className="panel scan-panel">
          <h2>Scan / Search</h2>
          <form onSubmit={handleBarcodeSubmit} autoComplete="off">
            <div className="scan-input-wrap">
              <input
                ref={barcodeRef}
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                onKeyDown={handleBarcodeKeyDown}
                onFocus={handleBarcodeFocus}
                onBlur={handleBarcodeBlur}
                placeholder="Scan barcode or type product name"
                autoFocus
              />
              {showSuggestions && suggestions.length > 0 ? (
                <ul className="suggestions-list">
                  {suggestions.map((product, index) => {
                    const outOfStock = sellableQuantity(product.availableQuantity) <= 0;
                    return (
                    <li key={product.id}>
                      <button
                        type="button"
                        className={index === activeSuggestionIndex ? 'active' : ''}
                        disabled={outOfStock}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectProduct(product)}
                      >
                        <span className="suggestion-name">{product.name}</span>
                        <span className={outOfStock ? 'suggestion-stock' : 'suggestion-price'}>
                          {outOfStock ? 'Stock not found' : formatPaise(product.sellingPricePaise)}
                        </span>
                      </button>
                    </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
            <button type="submit">Add</button>
          </form>
          <label>
            Prescribing Doctor (optional)
            <input
              value={doctorName}
              onChange={(e) => setDoctorName(e.target.value)}
              placeholder="Dr. Name"
            />
          </label>
          <label>
            Customer name (optional)
            <input
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Walk-in customer name"
            />
          </label>
          <label>
            Customer phone (optional)
            <input
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="Phone number"
            />
          </label>
          {status ? <p className="status">{status}</p> : null}
          {error ? <p className="error">{error}</p> : null}
        </section>

        <section className="panel cart-panel">
          <div className="cart-header">
            <h2>Cart ({cartItemCount(cart)})</h2>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setCart(clearCart());
                setError(null);
                setStatus(null);
              }}
              disabled={cart.lines.length === 0}
            >
              Clear
            </button>
          </div>

          <div className="cart-lines">
            {cart.lines.length === 0 ? (
              <p className="muted">Scan a product to begin</p>
            ) : (
              <div className="cart-line-list">
                {cart.lines.map((line, index) => {
                  const gst = lineGst(line);
                  return (
                    <article className="cart-line-card" key={line.productId}>
                      <div className="field field-index">
                        <span className="field-label">#</span>
                        {index + 1}
                      </div>
                      <div className="field field-name">
                        <strong>{line.name}</strong>
                        {line.batchNumber || line.expiryDate ? (
                          <div className="line-meta">
                            Batch: {line.batchNumber ?? '-'} · Exp: {line.expiryDate ?? '-'}
                          </div>
                        ) : null}
                      </div>
                      <div className="field">
                        <span className="field-label">MRP</span>
                        {formatPaise(lineMrpTotalPaise(line))}
                      </div>
                      <div className="field">
                        <span className="field-label">Qty</span>
                        <div className="qty-controls">
                          <button
                            type="button"
                            onClick={() => {
                              setCart((current) =>
                                updateQuantity(current, line.productId, line.quantity - 1),
                              );
                              setError(null);
                              setStatus(null);
                            }}
                          >
                            −
                          </button>
                          <span>{line.quantity}</span>
                          <button
                            type="button"
                            disabled={!canAddUnit(cart, line.productId, line.availableQuantity)}
                            onClick={() => {
                              setCart((current) => {
                                if (!canAddUnit(current, line.productId, line.availableQuantity)) {
                                  return current;
                                }
                                return updateQuantity(current, line.productId, line.quantity + 1);
                              });
                              setError(null);
                              setStatus(null);
                            }}
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="field">
                        <span className="field-label">Price/Strip</span>
                        {formatPaise(line.unitPricePaise)}
                      </div>
                      <div className="field">
                        <span className="field-label">CGST %</span>
                        {gst.cgstRatePercent.toFixed(1)}
                      </div>
                      <div className="field">
                        <span className="field-label">CGST Amt</span>
                        {formatPaise(gst.cgstPaise)}
                      </div>
                      <div className="field">
                        <span className="field-label">SGST %</span>
                        {gst.sgstRatePercent.toFixed(1)}
                      </div>
                      <div className="field">
                        <span className="field-label">SGST Amt</span>
                        {formatPaise(gst.sgstPaise)}
                      </div>
                      <div className="field field-total">
                        <span className="field-label">Sub Total</span>
                        <strong>{formatPaise(lineTotalPaise(line))}</strong>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          <footer className="cart-footer">
            <div className="total-row">
              <span>Total</span>
              <strong>{formatPaise(totalPaise)}</strong>
            </div>
            <button
              type="button"
              className="checkout"
              onClick={() => void handleCheckout()}
              disabled={cart.lines.length === 0 || checkoutLoading}
            >
              {checkoutLoading ? 'Processing…' : `Charge ${formatPaise(totalPaise)} (Cash)`}
            </button>
          </footer>
        </section>
      </div>
    </div>
  );
}
