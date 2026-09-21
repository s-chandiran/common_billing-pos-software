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
  type ProductMatchMode,
  type ProductSearchResult,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { CameraScannerModal } from '../components/CameraScannerModal.js';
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
import { cashStatus, parseRupeesToPaise } from '../lib/checkout.js';
import {
  addParked,
  findParked,
  loadParkedBills,
  nextParkedNumber,
  removeParked,
  saveParkedBills,
  type ParkedBill,
} from '../lib/parked-bills.js';
import { downloadBlob, printReceiptHtml } from '../lib/print.js';
import { getAccessToken, getStoredUser } from '../lib/session.js';

type PaymentMethod = 'CASH' | 'CARD' | 'UPI';

const PAYMENT_METHODS: ReadonlyArray<{ method: PaymentMethod; label: string }> = [
  { method: 'CASH', label: 'Cash' },
  { method: 'UPI', label: 'UPI' },
  { method: 'CARD', label: 'Card' },
];

/** Confirmation the cashier must answer before an active cart can be replaced or discarded. */
type CartGuardPrompt =
  | { kind: 'clear' }
  | { kind: 'resume'; bill: ParkedBill }
  | { kind: 'delete'; bill: ParkedBill };

function formatParkedTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

export function PosPage() {
  const token = getAccessToken();
  const userId = getStoredUser()?.id ?? 'anonymous';
  const barcodeRef = useRef<HTMLInputElement>(null);
  const cashRef = useRef<HTMLInputElement>(null);
  const shortcutsRef = useRef<{
    blocked: boolean;
    newSale: () => void;
    park: () => void;
    charge: () => void;
    cash: () => void;
  } | null>(null);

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
  const [suggestionMode, setSuggestionMode] = useState<ProductMatchMode>('PREFIX');
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [cashReceived, setCashReceived] = useState('');
  const [parkedBills, setParkedBills] = useState<ParkedBill[]>(() => loadParkedBills(userId));
  const [parkedListOpen, setParkedListOpen] = useState(false);
  const [cartGuard, setCartGuard] = useState<CartGuardPrompt | null>(null);
  const checkoutInFlight = useRef(false);
  const pendingSale = useRef<{ key: string; id: string } | null>(null);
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
      setSuggestionMode('PREFIX');
      setActiveSuggestionIndex(-1);
      return;
    }

    const requestId = ++searchRequestId.current;
    const timer = setTimeout(() => {
      searchProducts(accessToken, { q: value, limit: 10 })
        .then(({ products, matchMode }) => {
          if (searchRequestId.current !== requestId) return;
          setSuggestions(products);
          setSuggestionMode(matchMode);
          setShowSuggestions(true);
          setActiveSuggestionIndex(-1);
        })
        .catch(() => {
          if (searchRequestId.current !== requestId) return;
          setSuggestions([]);
          setSuggestionMode('PREFIX');
        });
    }, 250);

    return () => clearTimeout(timer);
  }, [barcode, accessToken]);

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      const actions = shortcutsRef.current;
      if (!actions || actions.blocked || event.ctrlKey || event.altKey || event.metaKey) return;
      const handlers: Record<string, () => void> = {
        F1: () => barcodeRef.current?.focus(),
        F2: actions.newSale,
        F5: actions.park,
        F6: actions.cash,
        F9: actions.charge,
      };
      const handler = Object.hasOwn(handlers, event.key) ? handlers[event.key] : undefined;
      if (!handler) return;
      event.preventDefault();
      handler();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function tryAddProduct(product: ProductSearchResult) {
    const available = sellableQuantity(product.availableQuantity);
    if (available <= 0) {
      setError(`"${product.name}" has no stock available.`);
      setStatus(null);
      setBarcode('');
      setSuggestions([]);
      setShowSuggestions(false);
      setActiveSuggestionIndex(-1);
      barcodeRef.current?.focus();
      return;
    }

    if (!canAddUnit(cart, product.id, available)) {
      setError(`"${product.name}" has no more stock available to add.`);
      setStatus(null);
      barcodeRef.current?.focus();
      return;
    }
    setCart((current) => addProduct(current, product));

    setBarcode('');
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveSuggestionIndex(-1);
    setError(null);
    setStatus(`Added ${product.name}`);
    barcodeRef.current?.focus();
  }

  function selectProduct(product: ProductSearchResult) {
    setBarcode('');
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveSuggestionIndex(-1);
    tryAddProduct(product);
  }

  async function handleScannedCode(value: string) {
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

  async function handleBarcodeSubmit(event?: FormEvent) {
    event?.preventDefault();

    if (showSuggestions && activeSuggestionIndex >= 0 && suggestions[activeSuggestionIndex]) {
      selectProduct(suggestions[activeSuggestionIndex]!);
      return;
    }

    const value = barcode.trim();
    if (!value) return;

    await handleScannedCode(value);
  }

  function handleCameraScan(code: string) {
    setScannerOpen(false);
    void handleScannedCode(code).finally(() => barcodeRef.current?.focus());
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
      event.preventDefault();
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

  /** Wipe the active checkout back to a fresh sale. Payment method deliberately survives —
   *  a counter usually takes the same tender all day. */
  function resetActiveBill() {
    setCart(clearCart());
    setDoctorName('');
    setCustomerName('');
    setCustomerPhone('');
    setCashReceived('');
    pendingSale.current = null;
    setError(null);
    setStatus(null);
  }

  /** Snapshot the active checkout onto the given list. Never calls the sales API and never
   *  touches stock — a parked bill is screen state only, so inventory moves at Charge alone. */
  function parkCurrentOnto(bills: ParkedBill[]): ParkedBill[] {
    return addParked(bills, {
      id: crypto.randomUUID(),
      number: nextParkedNumber(bills),
      parkedAt: new Date().toISOString(),
      lines: cart.lines,
      paymentMethod,
      doctorName,
      customerName,
      customerPhone,
    });
  }

  /** Persist from the list we just computed, never from `parkedBills` state — that value is a
   *  render-time closure and would be stale inside these handlers. */
  function commitParked(next: ParkedBill[]) {
    setParkedBills(next);
    saveParkedBills(userId, next);
  }

  function handleParkBill() {
    if (cart.lines.length === 0 || checkoutLoading) return;
    const next = parkCurrentOnto(parkedBills);
    commitParked(next);
    const parked = next[next.length - 1];
    resetActiveBill();
    setStatus(`Parked #${parked?.number ?? ''} — ${cartItemCount(cart)} item(s)`);
    barcodeRef.current?.focus();
  }

  function restoreParked(bill: ParkedBill, remainingBills: ParkedBill[]) {
    commitParked(removeParked(remainingBills, bill.id));
    setCart({ lines: bill.lines });
    setPaymentMethod(bill.paymentMethod);
    setDoctorName(bill.doctorName);
    setCustomerName(bill.customerName);
    setCustomerPhone(bill.customerPhone);
    setCashReceived('');
    pendingSale.current = null;
    setError(null);
    setStatus(`Resumed parked #${bill.number}`);
    setParkedListOpen(false);
    barcodeRef.current?.focus();
  }

  function handleResumeParked(bill: ParkedBill) {
    if (checkoutLoading) return;
    // An active cart is another customer's bill — never overwrite it without asking.
    if (cart.lines.length > 0) {
      setCartGuard({ kind: 'resume', bill });
      return;
    }
    restoreParked(bill, parkedBills);
  }

  /** "Park & Resume": park the active bill and restore the chosen one from the same list, so a
   *  single save holds both changes. */
  function handleParkAndResume(bill: ParkedBill) {
    setCartGuard(null);
    restoreParked(bill, parkCurrentOnto(parkedBills));
  }

  function handleDeleteParked(bill: ParkedBill) {
    commitParked(removeParked(parkedBills, bill.id));
    setCartGuard(null);
    setStatus(`Deleted parked #${bill.number}`);
  }

  function handleClearCart() {
    if (cart.lines.length === 0) {
      resetActiveBill();
      return;
    }
    setCartGuard({ kind: 'clear' });
  }

  async function handleCheckout() {
    if (cart.lines.length === 0 || checkoutInFlight.current) return;

    const totalPaise = cartTotalPaise(cart);
    // Re-check the cash rule here, not only through the disabled button: a keyboard path or a
    // later UI change must not be able to bill a customer who hasn't handed over enough cash.
    if (paymentMethod === 'CASH') {
      const cash = cashStatus(totalPaise, parseRupeesToPaise(cashReceived));
      if (cash.kind !== 'ok') {
        setError(
          cash.kind === 'empty'
            ? 'Enter the cash received before charging'
            : `Cash received is short by ${formatPaise(cash.shortPaise)}`,
        );
        setStatus(null);
        return;
      }
    }

    checkoutInFlight.current = true;
    setCheckoutLoading(true);
    setError(null);
    setStatus(null);

    const name = customerName.trim();
    const phone = customerPhone.trim();
    if ((name && !phone) || (!name && phone)) {
      setError('Enter both customer name and phone, or leave both blank');
      setCheckoutLoading(false);
      checkoutInFlight.current = false;
      return;
    }
    if (name && phone) {
      try {
        await ensureCustomerRecord(name, phone);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not save the customer');
        setCheckoutLoading(false);
        checkoutInFlight.current = false;
        return;
      }
    }

    try {
      const items = cart.lines.map((line) => ({
        productId: line.productId,
        quantity: line.quantity,
      }));
      const doctor = doctorName.trim();
      // Reuse the same clientTransactionId when retrying an identical bill after a failure, so a
      // request that actually committed is replayed by the server instead of creating a second
      // sale. Any change to the bill produces a new key and therefore a new id.
      const key = JSON.stringify({ items, paymentMethod, totalPaise, doctor });
      if (pendingSale.current?.key !== key) {
        pendingSale.current = { key, id: crypto.randomUUID() };
      }
      const sale = await createSale(accessToken, {
        clientTransactionId: pendingSale.current.id,
        items,
        payments: [{ method: paymentMethod, amountPaise: totalPaise }],
        ...(doctor ? { doctorName: doctor } : {}),
      });
      pendingSale.current = null;
      setCart(clearCart());
      setDoctorName('');
      setCustomerName('');
      setCustomerPhone('');
      setCashReceived('');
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
      checkoutInFlight.current = false;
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
  const cash = cashStatus(totalPaise, parseRupeesToPaise(cashReceived));
  const cashSatisfied = paymentMethod !== 'CASH' || cash.kind === 'ok';
  // Prices are GST-inclusive, so the summary splits the existing total rather than adding tax on top.
  const cartCgstPaise = cart.lines.reduce((sum, line) => sum + lineGst(line).cgstPaise, 0);
  const cartSgstPaise = cart.lines.reduce((sum, line) => sum + lineGst(line).sgstPaise, 0);

  // Handlers close over render-time state, so the single key listener reads the latest through a ref.
  shortcutsRef.current = {
    blocked: paymentModalOpen || parkedListOpen || cartGuard !== null || scannerOpen,
    newSale: handleClearCart,
    park: handleParkBill,
    charge: () => {
      if (cart.lines.length > 0 && !checkoutLoading && cashSatisfied) void handleCheckout();
    },
    cash: () => {
      if (paymentMethod === 'CASH') {
        cashRef.current?.focus();
      } else {
        setPaymentMethod('CASH');
        setCashReceived('');
        setTimeout(() => cashRef.current?.focus(), 0);
      }
    },
  };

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

      {scannerOpen ? (
        <CameraScannerModal onScan={handleCameraScan} onClose={() => setScannerOpen(false)} />
      ) : null}

      {parkedListOpen ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Parked bills">
          <div className="modal">
            <div className="modal-header-row">
              <h3>Parked Bills ({parkedBills.length})</h3>
            </div>
            {parkedBills.length === 0 ? (
              <p className="muted">No parked bills.</p>
            ) : (
              <ul className="parked-list">
                {parkedBills.map((bill) => {
                  const billCart = { lines: bill.lines };
                  const who = [bill.customerName, bill.customerPhone].filter(Boolean).join(' · ');
                  return (
                    <li key={bill.id} className="parked-row">
                      <div className="parked-info">
                        <strong>Parked #{bill.number}</strong>
                        <div className="line-meta">
                          {cartItemCount(billCart)} item(s) · {formatPaise(cartTotalPaise(billCart))}
                          {formatParkedTime(bill.parkedAt) ? ` · ${formatParkedTime(bill.parkedAt)}` : ''}
                          {' · '}
                          {bill.paymentMethod}
                        </div>
                        {who ? <div className="line-meta">{who}</div> : null}
                      </div>
                      <div className="row-actions">
                        <button type="button" onClick={() => handleResumeParked(bill)}>
                          Resume
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => setCartGuard({ kind: 'delete', bill })}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="receipt-actions">
              <button type="button" onClick={() => setParkedListOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {cartGuard ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Confirm">
          <div className="modal">
            <div className="modal-header-row">
              <h3>
                {cartGuard.kind === 'delete'
                  ? `Delete parked #${cartGuard.bill.number}?`
                  : 'Current bill is not empty'}
              </h3>
            </div>
            {cartGuard.kind === 'delete' ? (
              <p>
                This bill has {cartItemCount({ lines: cartGuard.bill.lines })} item(s) totalling{' '}
                {formatPaise(cartTotalPaise({ lines: cartGuard.bill.lines }))}.
              </p>
            ) : (
              <p>
                Current bill has {cartItemCount(cart)} item(s) · {formatPaise(totalPaise)}.
                {cartGuard.kind === 'resume'
                  ? ` Park it and resume #${cartGuard.bill.number}?`
                  : ' Park it before clearing?'}
              </p>
            )}
            <div className="receipt-actions">
              {cartGuard.kind === 'delete' ? (
                <button type="button" onClick={() => handleDeleteParked(cartGuard.bill)}>
                  Delete
                </button>
              ) : null}
              {cartGuard.kind === 'resume' ? (
                <button type="button" onClick={() => handleParkAndResume(cartGuard.bill)}>
                  Park &amp; Resume
                </button>
              ) : null}
              {cartGuard.kind === 'clear' ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setCartGuard(null);
                      handleParkBill();
                    }}
                  >
                    Park Bill
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setCartGuard(null);
                      resetActiveBill();
                    }}
                  >
                    Discard
                  </button>
                </>
              ) : null}
              <button type="button" className="ghost" onClick={() => setCartGuard(null)} autoFocus>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="pos-grid">
        <section className="pos-main">
          <div className="panel pos-searchbar">
            <form onSubmit={handleBarcodeSubmit} autoComplete="off">
              <div className="scan-input-wrap">
                <input
                  ref={barcodeRef}
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  onKeyDown={handleBarcodeKeyDown}
                  onFocus={handleBarcodeFocus}
                  onBlur={handleBarcodeBlur}
                  placeholder="🔍 Scan barcode or type medicine name"
                  aria-label="Scan barcode or search medicine"
                  autoFocus
                />
                {showSuggestions && suggestions.length > 0 ? (
                  <ul className="suggestions-list">
                    {/* Loose matches only: never render the hint without results under it. */}
                    {suggestionMode === 'CONTAINS' && suggestions.length > 0 ? (
                      <li className="suggestion-hint" aria-hidden="true">
                        No exact match — did you mean…
                      </li>
                    ) : null}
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
              {/* Enter in the input submits; this button stays only for assistive tech. */}
              <button type="submit" className="pos-add-hidden" tabIndex={-1}>
                Add
              </button>
            </form>
            <button type="button" className="ghost" onClick={() => setScannerOpen(true)}>
              📷 Camera
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => setParkedListOpen(true)}
              disabled={parkedBills.length === 0}
            >
              Parked ({parkedBills.length})
            </button>
          </div>
          {status ? <p className="status">{status}</p> : null}
          {error ? <p className="error">{error}</p> : null}

          <div className="panel pos-cart">
            <div className="pos-cart-title">
              <span>Cart ({cartItemCount(cart)})</span>
              <button
                type="button"
                className="ghost"
                onClick={handleClearCart}
                disabled={cart.lines.length === 0}
              >
                Clear
              </button>
            </div>
            <div className="pos-cart-scroll">
              {cart.lines.length === 0 ? (
                <div className="cart-empty">
                  <strong>No items yet</strong>
                  <span>Scan a barcode or search a medicine to begin</span>
                </div>
              ) : (
                <table className="cart-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Medicine</th>
                      <th>Qty</th>
                      <th className="num">MRP</th>
                      <th className="num">Rate</th>
                      <th className="num">Amount</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {cart.lines.map((line, index) => {
                      const gst = lineGst(line);
                      return (
                        <tr
                          key={line.productId}
                          title={`CGST ${gst.cgstRatePercent.toFixed(1)}% ${formatPaise(gst.cgstPaise)} · SGST ${gst.sgstRatePercent.toFixed(1)}% ${formatPaise(gst.sgstPaise)}`}
                        >
                          <td>{index + 1}</td>
                          {/* <td>
                            <strong>{line.name}</strong>
                            {line.batchNumber || line.expiryDate ? (
                              <div className="line-meta">
                                Batch: {line.batchNumber ?? '-'} · Exp: {line.expiryDate ?? '-'}
                              </div>
                            ) : null}
                          </td> */}
                          <td>
                            <div className="qty-controls">
                              <button
                                type="button"
                                aria-label={`Decrease ${line.name}`}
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
                                aria-label={`Increase ${line.name}`}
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
                          </td>
                          <td className="num">{formatPaise(lineMrpTotalPaise(line))}</td>
                          <td className="num">{formatPaise(line.unitPricePaise)}</td>
                          <td className="num line-amount">{formatPaise(lineTotalPaise(line))}</td>
                          <td>
                            <button
                              type="button"
                              className="cart-remove"
                              aria-label={`Remove ${line.name}`}
                              onClick={() => {
                                setCart((current) => updateQuantity(current, line.productId, 0));
                                barcodeRef.current?.focus();
                              }}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          <div className="pos-hints">
            <kbd>F1</kbd> Search · <kbd>F2</kbd> New sale · <kbd>F5</kbd> Park · <kbd>F6</kbd> Cash ·{' '}
            <kbd>F9</kbd> Charge
          </div>
        </section>

        <aside className="panel pos-checkout">
          <h3 className="pos-section-title">Customer</h3>
          <div className="pos-fields">
            <input
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Walk-in customer name"
              aria-label="Customer name"
            />
            <input
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="📱 Phone number"
              aria-label="Customer phone"
            />
            <input
              value={doctorName}
              onChange={(e) => setDoctorName(e.target.value)}
              placeholder="Prescribing doctor — Dr. Name"
              aria-label="Prescribing doctor"
            />
          </div>

          <h3 className="pos-section-title">Bill summary</h3>
          <div className="bill-summary">
            <div>
              <span>Taxable value</span>
              <span>{formatPaise(totalPaise - cartCgstPaise - cartSgstPaise)}</span>
            </div>
            <div>
              <span>CGST</span>
              <span>{formatPaise(cartCgstPaise)}</span>
            </div>
            <div>
              <span>SGST</span>
              <span>{formatPaise(cartSgstPaise)}</span>
            </div>
            <div className="total-row">
              <span>Total</span>
              <strong>{formatPaise(totalPaise)}</strong>
            </div>
          </div>

          <h3 className="pos-section-title">Payment</h3>
          <div className="pay-modes" role="group" aria-label="Payment method">
            {PAYMENT_METHODS.map(({ method, label }) => (
              <button
                key={method}
                type="button"
                className={`pay-mode${paymentMethod === method ? ' active' : ''}`}
                aria-pressed={paymentMethod === method}
                disabled={checkoutLoading}
                onClick={() => {
                  setPaymentMethod(method);
                  // A tendered amount belongs to one cash transaction only.
                  setCashReceived('');
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {paymentMethod === 'CASH' ? (
            <div className="cash-block">
              <label className="cash-input">
                Cash Received
                <input
                  ref={cashRef}
                  inputMode="decimal"
                  value={cashReceived}
                  onChange={(e) => setCashReceived(e.target.value)}
                  placeholder="0.00"
                  disabled={checkoutLoading}
                />
              </label>
              <div className="quick-cash">
                {[100, 200, 500, 1000].map((amount) => (
                  <button
                    key={amount}
                    type="button"
                    disabled={checkoutLoading}
                    onClick={() => setCashReceived(String(amount))}
                  >
                    ₹{amount}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={checkoutLoading || totalPaise <= 0}
                  onClick={() => setCashReceived((totalPaise / 100).toFixed(2))}
                >
                  Exact
                </button>
              </div>
              {cash.kind === 'short' ? (
                <p className="cash-short">Short by {formatPaise(cash.shortPaise)}</p>
              ) : null}
              {cash.kind === 'ok' ? (
                <p className="cash-change">
                  <span>Change Due</span>
                  <strong>{formatPaise(cash.changePaise)}</strong>
                </p>
              ) : null}
              {cash.kind === 'empty' && cashReceived.trim() !== '' ? (
                <p className="cash-short">Enter a valid amount</p>
              ) : null}
            </div>
          ) : null}

          <div className="checkout-actions">
            <button
              type="button"
              className="checkout"
              onClick={() => void handleCheckout()}
              disabled={cart.lines.length === 0 || checkoutLoading || !cashSatisfied}
            >
              {checkoutLoading
                ? 'Processing…'
                : `Charge ${formatPaise(totalPaise)} (${
                    PAYMENT_METHODS.find((p) => p.method === paymentMethod)?.label ?? 'Cash'
                  })`}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={handleParkBill}
              disabled={cart.lines.length === 0 || checkoutLoading}
            >
              Park Bill
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
