import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  createCustomer,
  createSale,
  updateCustomer,
  fetchInvoicePdfBlob,
  fetchInvoiceHtml,
  getSettings,
  listCustomers,
  listSales,
  searchByBarcode,
  searchProducts,
  type Customer,
  type LoyaltySettings,
  type ProductMatchMode,
  type ProductSearchResult,
  type SaleListItem,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { CameraScannerModal } from '../components/CameraScannerModal.js';
import { PhoneScannerModal } from '../components/PhoneScannerModal.js';
import { SaleDetailModal } from '../components/SaleDetailModal.js';
import { IconEye } from '../components/ActionIcons.js';
import { TooltipButton } from '../components/TooltipButton.js';
import { TerminalSetupPanel } from '../components/TerminalSetupPanel.js';
import {
  addProduct,
  lineStripRatePaise,
  searchSuggestionPrices,
  canAddUnit,
  cartLineKey,
  canSelectStripMode,
  canSwitchToStrip,
  cartItemCount,
  cartNetDiscountPaise,
  cartNetGstTotals,
  cartNetTotalPaise,
  cartTotalPaise,
  clearCart,
  createCart,
  distributeBillDiscount,
  lineDiscountPaise,
  lineGst,
  lineMrpUnitPaise,
  lineTotalPaise,
  pendingAddQuantity,
  sellableQuantity,
  setLineDiscountPaise,
  setLineDiscountPercent,
  setUnitMode,
  unitStep,
  updateQuantity,
  type CartState,
} from '../lib/cart.js';
import { cashStatus, loyaltyPointsPreview, loyaltyRedemption, parseRupeesToPaise } from '../lib/checkout.js';
import {
  addParked,
  findParked,
  loadParkedBills,
  nextParkedNumber,
  removeParked,
  saveParkedBills,
  type ParkedBill,
} from '../lib/parked-bills.js';
import type { AddOnParent, AddOnTarget } from '../lib/add-on-bill.js';
import { addReorderLine, type ReorderSource, type ReorderTarget } from '../lib/reorder.js';
import { downloadBlob, printReceiptHtml } from '../lib/print.js';
import { getAccessToken, getStoredUser } from '../lib/session.js';

type PaymentMethod = 'CASH' | 'CARD' | 'UPI';

const PAYMENT_METHODS: ReadonlyArray<{ method: PaymentMethod; label: string }> = [
  { method: 'CASH', label: 'Cash' },
  { method: 'UPI', label: 'UPI' },
  { method: 'CARD', label: 'Card' },
];

const MAX_CUSTOMER_AGE = 150;
const MAX_CUSTOMER_ADDRESS = 500;

/** Blank is null. Anything else must be a whole number 0–150, matching createCustomerSchema. */
function parseCheckoutAge(raw: string): number | null | 'invalid' {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d{1,3}$/.test(trimmed)) return 'invalid';
  const age = Number(trimmed);
  if (!Number.isInteger(age) || age > MAX_CUSTOMER_AGE) return 'invalid';
  return age;
}

function parseCheckoutAddress(raw: string): string | null | 'invalid' {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_CUSTOMER_ADDRESS) return 'invalid';
  return trimmed;
}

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

function SearchSuggestionPrice({ product }: { product: ProductSearchResult }) {
  const prices = searchSuggestionPrices(product);
  return (
    <span className="suggestion-prices">
      <span className="suggestion-price">
        {formatPaise(prices.primaryPaise)}
        {prices.unitsPerPack != null ? ' / strip' : ''}
      </span>
      {prices.tabletPaise != null ? (
        <span className="suggestion-tablet">{formatPaise(prices.tabletPaise)} / tab</span>
      ) : null}
    </span>
  );
}

interface PosPageProps {
  onOpenShift: () => void;
  /** Set when a bill-detail "+ Add items" asked for an add-on bill; cleared via onAddOnStarted. */
  addOnFor?: AddOnTarget | null;
  onAddOnStarted?: () => void;
  /** Set when the reorder modal loaded an earlier bill; cleared via onReorderStarted. */
  reorderFrom?: ReorderTarget | null;
  onReorderStarted?: () => void;
}

export function PosPage({
  onOpenShift,
  addOnFor = null,
  onAddOnStarted,
  reorderFrom = null,
  onReorderStarted,
}: PosPageProps) {
  const token = getAccessToken();
  const userId = getStoredUser()?.id ?? 'anonymous';
  const barcodeRef = useRef<HTMLInputElement>(null);
  const cashRef = useRef<HTMLInputElement>(null);
  // True until the cashier types their own tender. While true, Cash Received shows the
  // amount due as a real value (not a placeholder) and follows the bill as items change.
  const cashFollowsBill = useRef(true);
  const customerNameRef = useRef<HTMLInputElement>(null);
  const customerPhoneRef = useRef<HTMLInputElement>(null);
  const customerAgeRef = useRef<HTMLInputElement>(null);
  const customerAddressRef = useRef<HTMLInputElement>(null);
  const doctorNameRef = useRef<HTMLInputElement>(null);
  const shortcutsRef = useRef<{
    blocked: boolean;
    newSale: () => void;
    park: () => void;
    charge: () => void;
    cash: () => void;
    customerCycle: () => void;
  } | null>(null);

  const [cart, setCart] = useState<CartState>(createCart);
  const [barcode, setBarcode] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAge, setCustomerAge] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  // Consent to the monthly WhatsApp refill reminder. Ticked = opt in; unticking an attached
  // customer who was opted in opts them out. A typed-in repeat customer who is not attached
  // is never opted out by leaving the box blank.
  const [refillOptIn, setRefillOptIn] = useState(false);
  // Set only when the cashier picks an existing customer from the name-match dropdown — never
  // guessed from typed text, since the balance shown must be a real server read. Cleared the
  // moment the name/phone is edited away from that customer so a stale balance is never relied on.
  const [attachedCustomer, setAttachedCustomer] = useState<Customer | null>(null);
  const [storeCreditInput, setStoreCreditInput] = useState('');
  const [loyaltyPointsInput, setLoyaltyPointsInput] = useState('');
  const [loyalty, setLoyalty] = useState<LoyaltySettings | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsTerminal, setNeedsTerminal] = useState(false);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [lastInvoice, setLastInvoice] = useState<string | null>(null);
  const [lastSaleId, setLastSaleId] = useState<string | null>(null);
  const [lastTotalPaise, setLastTotalPaise] = useState<number | null>(null);
  const [lastLoyaltyPointsEarned, setLastLoyaltyPointsEarned] = useState<number>(0);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [receiptBusy, setReceiptBusy] = useState<'print' | 'pdf' | null>(null);
  const [suggestions, setSuggestions] = useState<ProductSearchResult[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [suggestionMode, setSuggestionMode] = useState<ProductMatchMode>('PREFIX');
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [phoneScannerOpen, setPhoneScannerOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [cashReceived, setCashReceived] = useState('');
  const [paymentChooserOpen, setPaymentChooserOpen] = useState(false);
  const [parkedBills, setParkedBills] = useState<ParkedBill[]>(() => loadParkedBills(userId));
  const [parkedListOpen, setParkedListOpen] = useState(false);
  const [cartGuard, setCartGuard] = useState<CartGuardPrompt | null>(null);
  const [billDiscountInput, setBillDiscountInput] = useState('');
  const [remark, setRemark] = useState('');
  // The earlier bill this checkout is an add-on to (docs/domain/sale-add-on-bill.md).
  const [addOnParent, setAddOnParent] = useState<AddOnParent | null>(null);
  // The earlier bill this checkout is a reorder of — audit link only (docs/domain/sale-reorder.md).
  const [reorderSource, setReorderSource] = useState<ReorderSource | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const [findInvoiceOpen, setFindInvoiceOpen] = useState(false);
  const [findInvoiceQuery, setFindInvoiceQuery] = useState('');
  const [findInvoiceResults, setFindInvoiceResults] = useState<SaleListItem[]>([]);
  const [findInvoiceLoading, setFindInvoiceLoading] = useState(false);
  const [findInvoiceError, setFindInvoiceError] = useState<string | null>(null);
  const [detailSaleId, setDetailSaleId] = useState<string | null>(null);
  const checkoutInFlight = useRef(false);
  const pendingSale = useRef<{ key: string; id: string } | null>(null);
  const [customerMatches, setCustomerMatches] = useState<Customer[]>([]);
  const [showCustomerMatches, setShowCustomerMatches] = useState(false);
  const [activeCustomerIndex, setActiveCustomerIndex] = useState(-1);
  const searchRequestId = useRef(0);
  const customerSearchRequestId = useRef(0);
  /** Set when a suggestion is chosen, so filling the name does not immediately reopen the list. */
  const customerSuggestHold = useRef(false);
  const customerPhoneSearchRequestId = useRef(0);
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (!token) {
    return null;
  }
  const accessToken = token;

  // "+ Add items" on a bill: start an add-on checkout. An open cart belongs to another
  // customer, so it is held (parked), never overwritten. Customer details come from the
  // original bill; the server re-checks parent, day and customer at Charge.
  useEffect(() => {
    if (!addOnFor) return;
    let heldNote = '';
    if (cart.lines.length > 0) {
      const next = parkCurrentOnto(parkedBills);
      commitParked(next);
      heldNote = ` Your open bill was held as #${next[next.length - 1]?.number ?? ''}.`;
    }
    resetActiveBill();
    if (addOnFor.customerName) customerSuggestHold.current = true;
    setCustomerName(addOnFor.customerName);
    setCustomerPhone(addOnFor.customerPhone);
    setCustomerAge(addOnFor.customerAge);
    setCustomerAddress(addOnFor.customerAddress);
    setDoctorName(addOnFor.doctorName);
    setAttachedCustomer(null);
    setAddOnParent({ saleId: addOnFor.saleId, invoiceNumber: addOnFor.invoiceNumber });
    setStatus(`Add-on to ${addOnFor.invoiceNumber} — scan the extra items and Charge.${heldNote}`);
    onAddOnStarted?.();
    barcodeRef.current?.focus();
    // Runs once per request; the handlers it calls read current state at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addOnFor]);

  // Reorder (docs/domain/sale-reorder.md): load an earlier bill's medicines into a fresh cart
  // at today's prices. Same holding rule as an add-on — an open cart is parked, never lost.
  // Quantities are capped by sellable stock (RO-1); the server re-checks everything at Charge.
  useEffect(() => {
    if (!reorderFrom) return;
    let heldNote = '';
    if (cart.lines.length > 0) {
      const next = parkCurrentOnto(parkedBills);
      commitParked(next);
      heldNote = ` Your open bill was held as #${next[next.length - 1]?.number ?? ''}.`;
    }
    resetActiveBill();
    let nextCart = clearCart();
    const short: string[] = [];
    for (const line of reorderFrom.lines) {
      const result = addReorderLine(nextCart, line.product, line.quantity);
      nextCart = result.cart;
      if (result.added < line.quantity) short.push(line.product.name);
    }
    setCart(nextCart);
    if (reorderFrom.customerName) customerSuggestHold.current = true;
    setCustomerName(reorderFrom.customerName);
    setCustomerPhone(reorderFrom.customerPhone);
    setCustomerAge(reorderFrom.customerAge);
    setCustomerAddress(reorderFrom.customerAddress);
    setDoctorName(reorderFrom.doctorName);
    setAttachedCustomer(null);
    setReorderSource({ saleId: reorderFrom.saleId, invoiceNumber: reorderFrom.invoiceNumber });
    setStatus(`Reorder of ${reorderFrom.invoiceNumber} — review the items and Charge.${heldNote}`);
    setError(short.length > 0 ? `Not enough stock for the full quantity: ${short.join(', ')}` : null);
    onReorderStarted?.();
    barcodeRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reorderFrom]);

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
    const value = customerName.trim();
    if (customerSuggestHold.current) {
      customerSuggestHold.current = false;
      return;
    }
    if (value.length < 2) {
      setCustomerMatches([]);
      setShowCustomerMatches(false);
      setActiveCustomerIndex(-1);
      return;
    }

    const requestId = ++customerSearchRequestId.current;
    const timer = setTimeout(() => {
      listCustomers(accessToken, { q: value, limit: 8 })
        .then((rows) => {
          if (customerSearchRequestId.current !== requestId) return;
          const query = value.toLowerCase();
          const named = rows.filter((row) => row.name.toLowerCase().includes(query));
          setCustomerMatches(named);
          setActiveCustomerIndex(-1);
          setShowCustomerMatches(named.length > 0 && document.activeElement === customerNameRef.current);
        })
        .catch(() => {
          if (customerSearchRequestId.current !== requestId) return;
          setCustomerMatches([]);
          setShowCustomerMatches(false);
        });
    }, 250);

    return () => clearTimeout(timer);
  }, [customerName, accessToken]);

  // Typing a phone that exactly matches an existing customer auto-fills their name/age/address
  // and attaches them, the same as picking a row from the name-match dropdown — so a cashier who
  // starts from the phone number (not the name) still gets the customer's details without having
  // to find them a second time. Normalized the same way as ensureCustomerRecord()/the server's
  // normalizePhone() (digits and + only), so "98765 43210" still matches a stored "9876543210".
  useEffect(() => {
    const normalized = customerPhone.replace(/[^\d+]/g, '');
    if (normalized.length < 7) return;
    if (attachedCustomer && attachedCustomer.phone === normalized) return;

    const requestId = ++customerPhoneSearchRequestId.current;
    const timer = setTimeout(() => {
      listCustomers(accessToken, { q: normalized, limit: 5 })
        .then((rows) => {
          if (customerPhoneSearchRequestId.current !== requestId) return;
          const match = rows.find((row) => row.phone === normalized);
          if (match) selectCustomerMatch(match);
        })
        .catch(() => {
          // A failed lookup just leaves the fields as typed — nothing to auto-fill from.
        });
    }, 250);

    return () => clearTimeout(timer);
    // selectCustomerMatch is a plain setter-closing function declaration, not a dependency — no
    // real linter is wired up in this repo (see CLAUDE.md), and including it here would redefine
    // the effect's identity, and therefore this debounce, on every render.
  }, [customerPhone, accessToken, attachedCustomer]);

  // The attached customer (and whatever store credit was about to be applied) is only valid
  // while the typed name/phone still match the row the balance came from — editing either
  // away detaches it, so the server is never asked to spend a balance against the wrong id.
  useEffect(() => {
    if (!attachedCustomer) return;
    if (customerName !== attachedCustomer.name || customerPhone !== (attachedCustomer.phone ?? '')) {
      setAttachedCustomer(null);
      setStoreCreditInput('');
      setLoyaltyPointsInput('');
    }
  }, [attachedCustomer, customerName, customerPhone]);

  // Loyalty rates are shop settings; a failed load just leaves the programme hidden at the till
  // (the server still enforces everything), so it is never an error the cashier has to handle.
  useEffect(() => {
    if (!accessToken) return;
    let cancelled = false;
    getSettings(accessToken)
      .then((settings) => {
        if (!cancelled) setLoyalty(settings.loyalty);
      })
      .catch(() => {
        if (!cancelled) setLoyalty(null);
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken]);

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      const actions = shortcutsRef.current;
      if (!actions || actions.blocked || event.ctrlKey || event.altKey || event.metaKey) return;
      const handlers: Record<string, () => void> = {
        F1: () => barcodeRef.current?.focus(),
        F2: actions.newSale,
        F3: actions.customerCycle,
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

    const lineKey = cartLineKey({ productId: product.id, pinnedBatchId: product.pinnedBatchId });
    const increment = pendingAddQuantity(cart, product);
    if (!canAddUnit(cart, lineKey, available, increment)) {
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
        setError(`No product found for code ${value}`);
        return;
      }
      const product = products[0]!;
      tryAddProduct(product);
    } catch (err) {
      // A scanned code that fails the barcode search's own validation (e.g. too long) is
      // still "this code doesn't match a product" from the operator's chair — never leak the
      // server's generic "Invalid request" for that; it reads as broken, not as no-match.
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
        setError(`No product found for code ${value}`);
        return;
      }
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
   * Quick-add at bill time. Looks up the phone first so repeat customers don't
   * create duplicate rows; a 409 from a concurrent create is treated the same
   * as "already exists". Age and address, when typed, are stored on create and
   * patched onto an existing row. A blank box is omitted from that patch so it
   * does not wipe a value already on the customer. Gender stays unset here.
   */
  async function ensureCustomerRecord(
    name: string,
    phone: string,
    age: number | null,
    address: string | null,
    optIn: boolean | null,
  ): Promise<string> {
    // Same normalisation as the server's normalizePhone(), so "98765 43210" finds "9876543210".
    const key = phone.replace(/[^\d+]/g, '');
    const findExisting = async () => {
      const matches = await listCustomers(accessToken, { q: key, limit: 5 });
      return matches.find((c) => c.phone === key);
    };
    const writeDetails = async (id: string) => {
      const patch: { age?: number; address?: string; refillOptIn?: boolean } = {};
      if (age !== null) patch.age = age;
      if (address !== null) patch.address = address;
      if (optIn !== null) patch.refillOptIn = optIn;
      if (
        patch.age !== undefined ||
        patch.address !== undefined ||
        patch.refillOptIn !== undefined
      ) {
        await updateCustomer(accessToken, id, patch);
      }
      return id;
    };
    const existing = await findExisting();
    if (existing) return writeDetails(existing.id);
    try {
      return (
        await createCustomer(accessToken, { name, phone, age, address, refillOptIn: optIn === true })
      ).id;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFLICT') {
        const raced = await findExisting();
        if (raced) return writeDetails(raced.id);
      }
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
    setCustomerAge('');
    setCustomerAddress('');
    setRefillOptIn(false);
    cashFollowsBill.current = true;
    setCashReceived('');
    setBillDiscountInput('');
    setRemark('');
    setAddOnParent(null);
    setReorderSource(null);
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
      customerAge,
      customerAddress,
      billDiscountPaise: parseRupeesToPaise(billDiscountInput) ?? 0,
      remark,
      addOnParent,
      reorderSource,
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
    setCustomerAge(bill.customerAge);
    setCustomerAddress(bill.customerAddress);
    cashFollowsBill.current = true;
    setCashReceived('');
    setBillDiscountInput(bill.billDiscountPaise ? (bill.billDiscountPaise / 100).toFixed(2) : '');
    setRemark(bill.remark);
    setAddOnParent(bill.addOnParent);
    setReorderSource(bill.reorderSource);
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

  function selectCustomerMatch(customer: Customer) {
    // Same text does not re-run the search effect, so the hold flag would swallow the next keystroke.
    if (customer.name !== customerName) customerSuggestHold.current = true;
    setCustomerName(customer.name);
    setCustomerPhone(customer.phone ?? '');
    setCustomerAge(customer.age != null ? String(customer.age) : '');
    setCustomerAddress(customer.address ?? '');
    setRefillOptIn(customer.refillOptIn === true);
    setCustomerMatches([]);
    setShowCustomerMatches(false);
    setActiveCustomerIndex(-1);
    setAttachedCustomer(customer);
    customerPhoneRef.current?.focus();
  }

  function handleCustomerNameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!showCustomerMatches || customerMatches.length === 0) {
      if (event.key === 'Escape') setShowCustomerMatches(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveCustomerIndex((i) => (i + 1) % customerMatches.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveCustomerIndex((i) => (i <= 0 ? customerMatches.length - 1 : i - 1));
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setShowCustomerMatches(false);
      return;
    }
    if (event.key === 'Enter' && activeCustomerIndex >= 0) {
      event.preventDefault();
      const picked = customerMatches[activeCustomerIndex];
      if (picked) selectCustomerMatch(picked);
    }
  }

  /** F3: steps focus through Phone → Customer → Age → Address → Doctor, wrapping back to Phone.
   *  Starts the cycle at Phone whenever focus is somewhere else entirely. */
  function cycleCustomerFields() {
    const order = [customerPhoneRef, customerNameRef, customerAgeRef, customerAddressRef, doctorNameRef];
    const active = document.activeElement;
    const currentIndex = order.findIndex((ref) => ref.current === active);
    const next = order[(currentIndex + 1) % order.length];
    next?.current?.focus();
  }

  /** Enter in a cart row's Qty field moves to that row's Dis% field; Enter in Dis% returns focus
   *  to the search box, ready for the next medicine — the same place a completed Add leaves it. */
  function focusSiblingInRow(source: HTMLElement, selector: string) {
    const row = source.closest('tr');
    const target = row?.querySelector<HTMLInputElement>(selector);
    target?.focus();
    target?.select();
  }

  function handleCartRowKeyDown(event: KeyboardEvent<HTMLInputElement>, productId: string, next: 'dis' | 'search') {
    if (event.ctrlKey && event.key === 'Delete') {
      event.preventDefault();
      setCart((current) => updateQuantity(current, productId, 0));
      barcodeRef.current?.focus();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (next === 'dis') {
        focusSiblingInRow(event.currentTarget, 'input.dis-input');
      } else {
        barcodeRef.current?.focus();
      }
    }
  }

  async function handleCheckout() {
    if (cart.lines.length === 0 || checkoutInFlight.current) return;

    // Re-fetch loyalty settings right before computing the redemption: the screen may have been
    // open since before loyalty was enabled (or its rates changed), and the component-level
    // `loyalty` state would otherwise be stale for this whole function — see the "stale settings"
    // gotcha. Best-effort: on failure fall back to whatever was already loaded.
    let currentLoyalty = loyalty;
    if (accessToken) {
      try {
        currentLoyalty = (await getSettings(accessToken)).loyalty;
        setLoyalty(currentLoyalty);
      } catch {
        // keep currentLoyalty as-is; the server still re-validates everything at commit time
      }
    }

    const billDiscountPaise = parseRupeesToPaise(billDiscountInput) ?? 0;
    const totalPaise = cartNetTotalPaise(cart, billDiscountPaise);
    const storeCreditAvailablePaise = attachedCustomer?.creditBalancePaise ?? 0;
    const storeCreditAppliedPaise = Math.max(
      0,
      Math.min(parseRupeesToPaise(storeCreditInput) ?? 0, storeCreditAvailablePaise, totalPaise),
    );
    const redemption = loyaltyRedemption({
      typed: loyaltyPointsInput,
      availablePoints: currentLoyalty?.enabled ? (attachedCustomer?.loyaltyPoints ?? 0) : 0,
      pointValuePaise: currentLoyalty?.enabled ? currentLoyalty.pointValuePaise : 0,
      remainingPaise: totalPaise - storeCreditAppliedPaise,
    });
    const amountDuePaise = totalPaise - storeCreditAppliedPaise - redemption.discountPaise;
    // Re-check the cash rule here, not only through the disabled button: a keyboard path or a
    // later UI change must not be able to bill a customer who hasn't handed over enough cash.
    if (paymentMethod === 'CASH') {
      // A blank field means "exact amount" (auto); a typed value must still cover the bill.
      const cash = cashStatus(
        amountDuePaise,
        cashReceived.trim() === '' ? amountDuePaise : parseRupeesToPaise(cashReceived),
      );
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
    const age = parseCheckoutAge(customerAge);
    const address = parseCheckoutAddress(customerAddress);
    if (age === 'invalid') {
      setError('Age must be a whole number from 0 to 150');
      setCheckoutLoading(false);
      checkoutInFlight.current = false;
      return;
    }
    if (address === 'invalid') {
      setError('Address must be 500 characters or fewer');
      setCheckoutLoading(false);
      checkoutInFlight.current = false;
      return;
    }
    if ((name && !phone) || (!name && phone)) {
      setError('Enter both customer name and phone, or leave both blank');
      setCheckoutLoading(false);
      checkoutInFlight.current = false;
      return;
    }
    let customerId: string | undefined;
    if (name && phone) {
      try {
        customerId = await ensureCustomerRecord(
          name,
          phone,
          age,
          address,
          refillOptIn ? true : attachedCustomer?.refillOptIn ? false : null,
        );
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not save the customer');
        setCheckoutLoading(false);
        checkoutInFlight.current = false;
        return;
      }
    }

    try {
      const discountShares = distributeBillDiscount(cart, billDiscountPaise);
      const items = cart.lines.map((line, index) => ({
        productId: line.productId,
        quantity: line.quantity,
        ...(line.pinnedBatchId ? { batchId: line.pinnedBatchId } : {}),
        // Only sent for products with strip pricing — omitted otherwise so every other
        // product keeps today's default (server resolves batch/product sellingPricePaise).
        // quantity always stays the base tablet count; unitPricePaise is always the
        // per-tablet price for whichever mode (strip or loose) is selected — see
        // docs/BUSINESS_RULES.md § strip/tablet pricing.
        ...(line.unitsPerPack != null ? { unitPricePaise: line.unitPricePaise } : {}),
        // Combines this line's own Dis% with its share of the Bill Discount ₹ field — see
        // distributeBillDiscount() in cart.ts. Omitted when zero, same convention as above.
        ...(discountShares[index]!.totalDiscountPaise > 0
          ? { discountPaise: discountShares[index]!.totalDiscountPaise }
          : {}),
      }));
      const doctor = doctorName.trim();
      const note = remark.trim();
      // Reuse the same clientTransactionId when retrying an identical bill after a failure, so a
      // request that actually committed is replayed by the server instead of creating a second
      // sale. Any change to the bill produces a new key and therefore a new id.
      const key = JSON.stringify({
        items,
        paymentMethod,
        totalPaise,
        storeCreditAppliedPaise,
        loyaltyPoints: redemption.points,
        doctor,
        note,
        customerId,
        name,
        phone,
        age,
        address,
        parentSaleId: addOnParent?.saleId ?? null,
        reorderSourceSaleId: reorderSource?.saleId ?? null,
      });
      if (pendingSale.current?.key !== key) {
        pendingSale.current = { key, id: crypto.randomUUID() };
      }
      const sale = await createSale(accessToken, {
        clientTransactionId: pendingSale.current.id,
        items,
        payments: [{ method: paymentMethod, amountPaise: amountDuePaise }],
        ...(storeCreditAppliedPaise > 0 ? { storeCreditAppliedPaise } : {}),
        ...(redemption.points > 0 ? { loyaltyPointsRedeemed: redemption.points } : {}),
        ...(doctor ? { doctorName: doctor } : {}),
        ...(note ? { notes: note } : {}),
        ...(age !== null ? { patientAge: age } : {}),
        ...(address !== null ? { patientAddress: address } : {}),
        ...(customerId ? { customerId, patientName: name, patientPhone: phone } : {}),
        ...(addOnParent ? { parentSaleId: addOnParent.saleId } : {}),
        ...(reorderSource ? { reorderSourceSaleId: reorderSource.saleId } : {}),
      });
      pendingSale.current = null;
      setAddOnParent(null);
      setReorderSource(null);
      setCart(clearCart());
      setDoctorName('');
      setCustomerName('');
      setCustomerPhone('');
      setCustomerAge('');
      setCustomerAddress('');
      setRefillOptIn(false);
      setAttachedCustomer(null);
      setStoreCreditInput('');
      setLoyaltyPointsInput('');
      cashFollowsBill.current = true;
      setCashReceived('');
      setBillDiscountInput('');
      setRemark('');
      setLastInvoice(sale.invoiceNumber);
      setLastSaleId(sale.id);
      setLastTotalPaise(totalPaise);
      setLastLoyaltyPointsEarned(sale.loyaltyPointsEarned);
      setPaymentChooserOpen(false);
      setPaymentModalOpen(true);
      setStatus(null);
      barcodeRef.current?.focus();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TERMINAL_NOT_REGISTERED') {
        setNeedsTerminal(true);
      }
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

  function openFindInvoice() {
    setFindInvoiceOpen(true);
    setFindInvoiceQuery('');
    setFindInvoiceResults([]);
    setFindInvoiceError(null);
  }

  async function handleFindInvoiceSearch(event?: FormEvent) {
    event?.preventDefault();
    const q = findInvoiceQuery.trim();
    if (!q) {
      setFindInvoiceResults([]);
      return;
    }
    setFindInvoiceLoading(true);
    setFindInvoiceError(null);
    try {
      const result = await listSales(accessToken, { q, pageSize: 20 });
      setFindInvoiceResults(result.items);
    } catch (err) {
      setFindInvoiceError(err instanceof ApiError ? err.message : 'Search failed');
    } finally {
      setFindInvoiceLoading(false);
    }
  }

  const billDiscountPaise = parseRupeesToPaise(billDiscountInput) ?? 0;
  const totalPaise = cartNetTotalPaise(cart, billDiscountPaise);
  // Line + bill discounts actually applied (pharmacy: ex-GST, before GST — pricing-engine.md R3).
  const totalDiscountPaise = cartNetDiscountPaise(cart, billDiscountPaise);
  // Capped at both the customer's balance and what's left of the bill — never more than either,
  // regardless of what was typed. The server re-checks the balance independently at commit time.
  const storeCreditAvailablePaise = attachedCustomer?.creditBalancePaise ?? 0;
  const storeCreditAppliedPaise = Math.max(
    0,
    Math.min(parseRupeesToPaise(storeCreditInput) ?? 0, storeCreditAvailablePaise, totalPaise),
  );
  // Same cap order as handleCheckout: store credit first, then points against what is left.
  const loyaltyActive = loyalty?.enabled === true && attachedCustomer !== null;
  const redemption = loyaltyRedemption({
    typed: loyaltyPointsInput,
    availablePoints: loyaltyActive ? (attachedCustomer?.loyaltyPoints ?? 0) : 0,
    pointValuePaise: loyalty?.enabled ? loyalty.pointValuePaise : 0,
    remainingPaise: totalPaise - storeCreditAppliedPaise,
  });
  const amountDuePaise = totalPaise - storeCreditAppliedPaise - redemption.discountPaise;
  const loyaltyEarnPreview = loyaltyActive
    ? loyaltyPointsPreview(totalPaise - redemption.discountPaise, loyalty?.pointsPer100 ?? 0)
    : 0;
  // Blank = exact amount due (so F9 charges straight away); typing overrides it.
  const cash = cashStatus(
    amountDuePaise,
    cashReceived.trim() === '' ? amountDuePaise : parseRupeesToPaise(cashReceived),
  );
  const cashSatisfied = paymentMethod !== 'CASH' || cash.kind === 'ok';
  // GST per line after both discounts — the same figures the server stores on sale_items.
  const { cgstPaise: cartCgstPaise, sgstPaise: cartSgstPaise } = cartNetGstTotals(cart, billDiscountPaise);
  const gstPaise = cartCgstPaise + cartSgstPaise;
  // Bill-bar "Subtotal" is the value before discount, excl. GST (after any MRP cap), derived so the
  // row always reads Subtotal - Discount + GST = Total. totalPaise is the amount actually charged.
  const subtotalPaise = totalPaise - gstPaise + totalDiscountPaise;
  const dueRupees = amountDuePaise > 0 ? (amountDuePaise / 100).toFixed(2) : '';

  // Show the amount due in the box. Stop updating it once the cashier types a different tender.
  useEffect(() => {
    if (paymentMethod !== 'CASH' || !cashFollowsBill.current) return;
    setCashReceived(dueRupees);
  }, [dueRupees, paymentMethod]);

  /** Go & Print Bill / F9 opens the payment popup instead of charging straight away. */
  function openPaymentChooser() {
    if (cart.lines.length === 0 || checkoutLoading) return;
    setError(null);
    cashFollowsBill.current = true;
    setCashReceived(paymentMethod === 'CASH' ? dueRupees : '');
    setPaymentChooserOpen(true);
  }

  function closePaymentChooser() {
    if (checkoutLoading) return;
    setPaymentChooserOpen(false);
    setError(null);
    barcodeRef.current?.focus();
  }

  function handleChooserKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePaymentChooser();
    } else if (
      event.key === 'F9' ||
      (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT')
    ) {
      event.preventDefault();
      if (cart.lines.length > 0 && !checkoutLoading && cashSatisfied) void handleCheckout();
    }
  }

  // Cash is the default tender: put the cursor straight in the Cash received box.
  useEffect(() => {
    if (paymentChooserOpen && paymentMethod === 'CASH') {
      const id = window.setTimeout(() => cashRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [paymentChooserOpen, paymentMethod]);

  // Handlers close over render-time state, so the single key listener reads the latest through a ref.
  shortcutsRef.current = {
    blocked:
      paymentChooserOpen ||
      paymentModalOpen ||
      parkedListOpen ||
      cartGuard !== null ||
      scannerOpen ||
      phoneScannerOpen ||
      findInvoiceOpen ||
      keysOpen ||
      detailSaleId !== null,
    newSale: handleClearCart,
    park: handleParkBill,
    charge: openPaymentChooser,
    cash: () => {
      // F6: open the payment popup on Cash.
      if (cart.lines.length === 0 || checkoutLoading) return;
      setPaymentMethod('CASH');
      cashFollowsBill.current = true;
      setCashReceived(dueRupees);
      setError(null);
      setPaymentChooserOpen(true);
    },
    customerCycle: cycleCustomerFields,
  };

  return (
    <div className="pos-content">
      {paymentChooserOpen ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Payment"
          onKeyDown={handleChooserKeyDown}
        >
          <div className="modal pos-pay-modal">
            <div className="modal-header-row">
              <h3>Payment</h3>
            </div>
            <p className="pos-pay-total">
              <span>Bill total</span>
              <strong>{formatPaise(amountDuePaise)}</strong>
            </p>
            {amountDuePaise !== totalPaise ? (
              <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.85rem' }}>
                Bill {formatPaise(totalPaise)} — store credit / points applied.
              </p>
            ) : null}

          {attachedCustomer && attachedCustomer.creditBalancePaise > 0 ? (
            <div className="store-credit-block" style={{ margin: '8px 0' }}>
              <label>
                Use store credit (balance: {formatPaise(attachedCustomer.creditBalancePaise)})
                <input
                  inputMode="decimal"
                  value={storeCreditInput}
                  onChange={(e) => setStoreCreditInput(e.target.value)}
                  placeholder="0.00"
                  disabled={checkoutLoading}
                />
              </label>
              <button
                type="button"
                className="ghost"
                disabled={checkoutLoading}
                onClick={() =>
                  setStoreCreditInput(
                    (Math.min(attachedCustomer.creditBalancePaise, totalPaise) / 100).toFixed(2),
                  )
                }
              >
                Use all
              </button>
              {storeCreditAppliedPaise > 0 ? (
                <p className="muted" style={{ fontSize: '0.85rem', margin: '4px 0 0' }}>
                  {formatPaise(storeCreditAppliedPaise)} applied — {formatPaise(amountDuePaise)} still due.
                </p>
              ) : null}
            </div>
          ) : null}

          {loyaltyActive && attachedCustomer ? (
            <div className="loyalty-block" style={{ margin: '8px 0' }}>
              <p style={{ margin: '0 0 4px' }}>
                Loyalty points: <strong>{attachedCustomer.loyaltyPoints}</strong>
                {loyalty && loyalty.pointValuePaise > 0
                  ? ` (1 point = ${formatPaise(loyalty.pointValuePaise)}) — worth ${formatPaise(
                      attachedCustomer.loyaltyPoints * loyalty.pointValuePaise,
                    )}`
                  : ''}
              </p>
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
                <label style={{ flex: 1, margin: 0 }}>
                  Redeem points
                  <input
                    inputMode="numeric"
                    value={loyaltyPointsInput}
                    onChange={(e) => setLoyaltyPointsInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="0"
                    disabled={checkoutLoading || attachedCustomer.loyaltyPoints === 0}
                  />
                </label>
                <button
                  type="button"
                  className="ghost"
                  disabled={checkoutLoading || attachedCustomer.loyaltyPoints === 0}
                  onClick={() => setLoyaltyPointsInput(String(attachedCustomer.loyaltyPoints))}
                >
                  Use all
                </button>
              </div>
              {redemption.points > 0 ? (
                <p className="muted" style={{ fontSize: '0.85rem', margin: '4px 0 0' }}>
                  {redemption.points} points = {formatPaise(redemption.discountPaise)} off —{' '}
                  {formatPaise(amountDuePaise)} still due.
                </p>
              ) : null}
              {loyaltyEarnPreview > 0 ? (
                <p className="muted" style={{ fontSize: '0.85rem', margin: '4px 0 0' }}>
                  This bill earns {loyaltyEarnPreview} points.
                </p>
              ) : null}
            </div>
          ) : null}


            <h3 className="pos-section-title">Select payment mode</h3>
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
                    cashFollowsBill.current = true;
                    setCashReceived(method === 'CASH' ? dueRupees : '');
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {paymentMethod === 'CASH' ? (
              <div className="cash-block">
                <label className="cash-input">
                  Cash received
                  <input
                    ref={cashRef}
                    inputMode="decimal"
                    value={cashReceived}
                    onChange={(e) => {
                      cashFollowsBill.current = false;
                      setCashReceived(e.target.value);
                    }}
                    onFocus={(e) => e.currentTarget.select()}
                    placeholder="0.00"
                    disabled={checkoutLoading}
                  />
                </label>
                {cash.kind === 'short' ? (
                  <p className="cash-short">Short by {formatPaise(cash.shortPaise)}</p>
                ) : null}
                {cash.kind === 'ok' ? (
                  <p className="cash-change">
                    <span>Remaining balance</span>
                    <strong>{formatPaise(cash.changePaise)}</strong>
                  </p>
                ) : null}
                {cash.kind === 'empty' && cashReceived.trim() !== '' ? (
                  <p className="cash-short">Enter a valid amount</p>
                ) : null}
              </div>
            ) : (
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Confirm that {formatPaise(amountDuePaise)} has been received by{' '}
                {paymentMethod === 'UPI' ? 'UPI' : 'card'}.
              </p>
            )}

            {error ? <p className="error">{error}</p> : null}

            <div className="pos-pay-actions">
              <button type="button" className="ghost" onClick={closePaymentChooser} disabled={checkoutLoading}>
                Cancel
              </button>
              <button
                type="button"
                className="checkout"
                onClick={() => void handleCheckout()}
                disabled={cart.lines.length === 0 || checkoutLoading || !cashSatisfied}
              >
                {checkoutLoading ? 'Processing…' : 'Confirm & Print Bill'}
              </button>
            </div>
          </div>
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
            {lastLoyaltyPointsEarned > 0 ? (
              <p className="muted" style={{ margin: '0 0 8px' }}>
                Earned {lastLoyaltyPointsEarned} loyalty points.
              </p>
            ) : null}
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

      {phoneScannerOpen ? (
        <PhoneScannerModal
          token={accessToken}
          onScan={(code) => void handleScannedCode(code)}
          onClose={() => setPhoneScannerOpen(false)}
        />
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

      {keysOpen ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
          <div className="modal keys-modal">
            <div className="modal-header-row">
              <h3>Keyboard shortcuts</h3>
            </div>
            <div className="keys-groups">
              <div className="keys-group">
                <h4>The Bill</h4>
                <ul className="keys-list">
                  <li><kbd>F1</kbd> Search medicine</li>
                  <li><kbd>F2</kbd> New sale</li>
                  <li><kbd>F3</kbd> Phone → customer name → age → address → doctor</li>
                  <li><kbd>F5</kbd> Hold bill</li>
                  <li><kbd>F6</kbd> Payment popup on Cash</li>
                  <li><kbd>F9</kbd> Go &amp; print bill (opens payment; F9 again confirms)</li>
                </ul>
              </div>
              <div className="keys-group">
                <h4>Lines</h4>
                <ul className="keys-list">
                  <li><kbd>Enter</kbd> Qty → Dis% → next medicine</li>
                  <li><kbd>Ctrl</kbd> <kbd>Del</kbd> Remove the line</li>
                </ul>
              </div>
            </div>
            <div className="receipt-actions">
              <button type="button" onClick={() => setKeysOpen(false)} autoFocus>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {findInvoiceOpen ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Find invoice">
          <div className="modal">
            <div className="modal-header-row">
              <h3>Find Invoice</h3>
            </div>
            <form onSubmit={handleFindInvoiceSearch} autoComplete="off">
              <input
                value={findInvoiceQuery}
                onChange={(e) => setFindInvoiceQuery(e.target.value)}
                placeholder="Invoice number or patient name"
                aria-label="Search invoices"
                autoFocus
              />
            </form>
            {findInvoiceError ? <p className="error">{findInvoiceError}</p> : null}
            {findInvoiceLoading ? <p className="muted">Searching…</p> : null}
            {!findInvoiceLoading && findInvoiceQuery.trim() && findInvoiceResults.length === 0 ? (
              <p className="muted">No invoices found.</p>
            ) : null}
            {findInvoiceResults.length > 0 ? (
              <ul className="parked-list">
                {findInvoiceResults.map((sale) => (
                  <li key={sale.id} className="parked-row">
                    <div className="parked-info">
                      <strong>{sale.invoiceNumber}</strong>
                      <div className="line-meta">
                        {sale.itemCount} item(s) · {formatPaise(sale.totalPaise)} · {sale.status}
                      </div>
                      {sale.patientName ? <div className="line-meta">{sale.patientName}</div> : null}
                    </div>
                    <div className="row-actions">
                      <TooltipButton
                        type="button"
                        className="ghost icon-btn view"
                        tooltip={`View ${sale.invoiceNumber}`}
                        onClick={() => setDetailSaleId(sale.id)}
                      >
                        <IconEye />
                      </TooltipButton>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="receipt-actions">
              <button type="button" className="ghost" onClick={() => setFindInvoiceOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {detailSaleId ? <SaleDetailModal saleId={detailSaleId} onClose={() => setDetailSaleId(null)} /> : null}

      <section className="panel pos-customerbar" aria-label="Customer details">
        <div className="pos-fields">
          <input
            ref={customerPhoneRef}
            value={customerPhone}
            onChange={(e) => setCustomerPhone(e.target.value)}
            placeholder="📱 Phone number"
            aria-label="Customer phone"
          />
          <div className="customer-suggest">
            <input
              ref={customerNameRef}
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              onFocus={() => {
                if (customerMatches.length > 0) setShowCustomerMatches(true);
              }}
              onBlur={() => {
                window.setTimeout(() => setShowCustomerMatches(false), 150);
              }}
              onKeyDown={handleCustomerNameKeyDown}
              placeholder="Walk-in customer name"
              aria-label="Customer name"
              aria-autocomplete="list"
              aria-expanded={showCustomerMatches}
              aria-controls="customer-matches"
            />
            {showCustomerMatches && customerMatches.length > 0 ? (
              <ul className="suggestions-list" id="customer-matches" role="listbox">
                {customerMatches.map((customer, index) => {
                  const detail = [
                    customer.phone,
                    customer.age != null ? `${customer.age} yrs` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <li key={customer.id} role="presentation">
                      <button
                        type="button"
                        role="option"
                        aria-selected={index === activeCustomerIndex}
                        className={index === activeCustomerIndex ? 'active' : undefined}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectCustomerMatch(customer)}
                      >
                        <span className="suggestion-name">{customer.name}</span>
                        {detail ? <span className="suggestion-price">{detail}</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
          <input
            ref={customerAgeRef}
            type="number"
            min={0}
            max={150}
            step={1}
            value={customerAge}
            onChange={(e) => setCustomerAge(e.target.value)}
            placeholder="Age"
            aria-label="Customer age"
          />
          <input
            ref={customerAddressRef}
            value={customerAddress}
            onChange={(e) => setCustomerAddress(e.target.value)}
            className="pos-field-wide"
            placeholder="Address"
            aria-label="Customer address"
            maxLength={500}
          />
          <input
            ref={doctorNameRef}
            value={doctorName}
            onChange={(e) => setDoctorName(e.target.value)}
            className="pos-field-wide"
            placeholder="Prescribing doctor — Dr. Name"
            aria-label="Prescribing doctor"
          />
          <label className="settings-toggle">
            <input
              type="checkbox"
              checked={refillOptIn}
              onChange={(e) => setRefillOptIn(e.target.checked)}
              aria-label="Customer agrees to monthly refill reminders on WhatsApp"
            />
            Refill reminders on WhatsApp (customer agrees)
          </label>
        </div>
      </section>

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
                  placeholder="🔍 Type batch no or medicine name, or scan barcode"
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
                            {outOfStock ? (
                              <span className="suggestion-stock">Stock not found</span>
                            ) : (
                              <SearchSuggestionPrice product={product} />
                            )}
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
            <button type="button" className="ghost" onClick={() => setPhoneScannerOpen(true)}>
              📷 Phone Scanner
            </button>
            {/* Hidden until the drawer flow is ready to show cashiers. onOpenShift still
                opens the Shift screen — remove `hidden` to put this button back. */}
            <button type="button" className="ghost" onClick={onOpenShift} hidden>
              💰 Shift
            </button>
            <TooltipButton
              type="button"
              className="ghost icon-btn"
              tooltip="Scan with this device's camera"
              onClick={() => setScannerOpen(true)}
            >
              🎥
            </TooltipButton>
            <button type="button" className="ghost" onClick={openFindInvoice}>
              Find Invoice
            </button>
            <button type="button" className="ghost" onClick={handleClearCart}>
              New Bill
            </button>
            <button
              type="button"
              className="ghost"
              onClick={cart.lines.length > 0 ? handleParkBill : () => setParkedListOpen(true)}
              disabled={cart.lines.length === 0 && parkedBills.length === 0}
            >
              Hold
            </button>
            <button type="button" className="ghost" onClick={() => setKeysOpen(true)}>
              ⌨ Keys
            </button>
          </div>
          {addOnParent ? (
            <div className="status pos-addon-banner" role="status">
              <span>
                Add-on to bill <strong>{addOnParent.invoiceNumber}</strong> — this charges only the
                items below; the original bill is not changed.
              </span>
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setAddOnParent(null);
                  pendingSale.current = null;
                  setStatus('Add-on cancelled — this is now an ordinary bill');
                }}
              >
                ✕ Not an add-on
              </button>
            </div>
          ) : null}
          {reorderSource ? (
            <div className="status pos-addon-banner" role="status">
              <span>
                Reorder of bill <strong>{reorderSource.invoiceNumber}</strong> — today&apos;s prices and
                stock; a new bill number is issued at Charge.
              </span>
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setReorderSource(null);
                  pendingSale.current = null;
                  setStatus('Reorder link removed — this is now an ordinary bill');
                }}
              >
                ✕ Not a reorder
              </button>
            </div>
          ) : null}
          {cart.lines.length > 0 ? (
            <p className="muted pos-invoice-hint" style={{ margin: 0, fontSize: '0.8rem' }}>
              Invoice no. assigned on Charge — keep adding items until then; they all go on one bill.
            </p>
          ) : null}
          {status ? <p className="status">{status}</p> : null}
          {error ? <p className="error">{error}</p> : null}
          {needsTerminal ? (
            <TerminalSetupPanel
              onRegistered={() => {
                setNeedsTerminal(false);
                setError(null);
                setStatus('This computer is now a POS terminal — press Charge again.');
              }}
            />
          ) : null}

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
                <table className="cart-table table-card-mobile label-stack">
                  <thead>
                    <tr>
                      <th className="col-center">#</th>
                      <th>Product</th>
                      <th>Batch</th>
                      <th className="col-center">Expiry</th>
                      <th className="col-center">Unit</th>
                      <th className="col-center">Qty</th>
                      <th className="num">Amount</th>
                      <th className="num">Strip Rate (excl. GST)</th>
                      <th className="num">Tablet Rate (excl. GST)</th>
                      <th className="num">MRP</th>
                      <th className="num col-num">Dis%</th>
                      <th className="num col-num">Dis ₹</th>
                      <th className="num">GST %</th>
                      <th className="num">GST Amt</th>
                      <th className="col-center" />
                    </tr>
                  </thead>
                  <tbody>
                    {cart.lines.map((line, index) => {
                      const gst = lineGst(line);
                      const step = unitStep(line);
                      const displayQuantity =
                        line.unitMode === 'STRIP' && line.unitsPerPack
                          ? line.quantity / line.unitsPerPack
                          : line.quantity;
                      return (
                        <tr
                          key={cartLineKey(line)}
                          title={`CGST ${gst.cgstRatePercent.toFixed(1)}% ${formatPaise(gst.cgstPaise)} · SGST ${gst.sgstRatePercent.toFixed(1)}% ${formatPaise(gst.sgstPaise)}`}
                        >
                          <td className="col-center" data-label="#">{index + 1}</td>
                          <td data-label="Product" title={line.name}>
                            <strong className="cart-name">{line.name}</strong>
                          </td>
                          <td data-label="Batch">{line.batchNumber ?? '-'}</td>
                          <td className="col-center" data-label="Expiry">{line.expiryDate ?? '-'}</td>
                          <td className="col-center" data-label="Unit">
                            {line.unitsPerPack != null ? (
                              <div className="unit-toggle" role="group" aria-label={`${line.name} unit`}>
                                <button
                                  type="button"
                                  className={line.unitMode === 'TABLET' ? 'active' : undefined}
                                  aria-pressed={line.unitMode === 'TABLET'}
                                  onClick={() => setCart((current) => setUnitMode(current, cartLineKey(line), 'TABLET'))}
                                >
                                  Tablet
                                </button>
                                <button
                                  type="button"
                                  className={line.unitMode === 'STRIP' ? 'active' : undefined}
                                  aria-pressed={line.unitMode === 'STRIP'}
                                  disabled={!canSwitchToStrip(line)}
                                  title={
                                    !canSwitchToStrip(line)
                                      ? `Not enough stock for a full strip of ${line.unitsPerPack} tablets`
                                      : !canSelectStripMode(line)
                                        ? `Quantity will round up to 1 full strip (${line.unitsPerPack} tablets)`
                                        : undefined
                                  }
                                  onClick={() => setCart((current) => setUnitMode(current, cartLineKey(line), 'STRIP'))}
                                >
                                  Strip
                                </button>
                              </div>
                            ) : (
                              'TABLET'
                            )}
                          </td>
                          <td className="col-center" data-label="Qty">
                            <div className="qty-controls">
                              <TooltipButton
                                type="button"
                                tooltip="Decrease quantity"
                                aria-label={`Decrease ${line.name}`}
                                onClick={() => {
                                  setCart((current) =>
                                    updateQuantity(current, cartLineKey(line), line.quantity - step),
                                  );
                                  setError(null);
                                  setStatus(null);
                                }}
                              >
                                −
                              </TooltipButton>
                              <input
                                type="number"
                                className="qty-input"
                                min={0}
                                value={displayQuantity}
                                aria-label={`${line.name} quantity`}
                                onChange={(e) => {
                                  const typed = e.target.valueAsNumber;
                                  if (!Number.isFinite(typed) || typed < 0) return;
                                  const baseQuantity =
                                    line.unitMode === 'STRIP' && line.unitsPerPack
                                      ? typed * line.unitsPerPack
                                      : typed;
                                  const increment = baseQuantity - line.quantity;
                                  if (increment > 0 && !canAddUnit(cart, cartLineKey(line), line.availableQuantity, increment)) {
                                    return;
                                  }
                                  setCart((current) => updateQuantity(current, cartLineKey(line), baseQuantity));
                                  setError(null);
                                  setStatus(null);
                                }}
                                onKeyDown={(e) => handleCartRowKeyDown(e, cartLineKey(line), 'dis')}
                              />
                              <TooltipButton
                                type="button"
                                tooltip="Increase quantity"
                                aria-label={`Increase ${line.name}`}
                                disabled={!canAddUnit(cart, cartLineKey(line), line.availableQuantity, step)}
                                onClick={() => {
                                  setCart((current) => {
                                    if (!canAddUnit(current, cartLineKey(line), line.availableQuantity, step)) {
                                      return current;
                                    }
                                    return updateQuantity(current, cartLineKey(line), line.quantity + step);
                                  });
                                  setError(null);
                                  setStatus(null);
                                }}
                              >
                                +
                              </TooltipButton>
                            </div>
                          </td>
                          <td className="num line-amount" data-label="Amount">{formatPaise(lineTotalPaise(line))}</td>
                          <td className="num" data-label="Strip Rate">
                            {formatPaise(lineStripRatePaise(line))}
                          </td>
                          <td className="num" data-label="Tablet Rate">
                            {line.tabletPricePaise != null ? formatPaise(line.tabletPricePaise) : '—'}
                          </td>
                          <td className="num" data-label="MRP">{formatPaise(lineMrpUnitPaise(line))}</td>
                          <td className="num" data-label="Dis%">
                            <input
                              type="number"
                              className="dis-input"
                              min={0}
                              max={100}
                              step={0.1}
                              value={Number(line.discountPercent.toFixed(2))}
                              aria-label={`${line.name} discount percent`}
                              onChange={(e) => {
                                const percent = e.target.valueAsNumber;
                                setCart((current) =>
                                  setLineDiscountPercent(current, cartLineKey(line), Number.isFinite(percent) ? percent : 0),
                                );
                              }}
                              onKeyDown={(e) => handleCartRowKeyDown(e, cartLineKey(line), 'search')}
                            />
                          </td>
                          <td className="num" data-label="Dis ₹">
                            <input
                              type="number"
                              className="dis-input"
                              min={0}
                              step={0.01}
                              value={(lineDiscountPaise(line) / 100).toFixed(2)}
                              aria-label={`${line.name} discount amount`}
                              onChange={(e) => {
                                const rupees = e.target.valueAsNumber;
                                const paise = Number.isFinite(rupees) ? Math.round(rupees * 100) : 0;
                                setCart((current) => setLineDiscountPaise(current, cartLineKey(line), paise));
                              }}
                            />
                          </td>
                          <td className="num" data-label="GST %">{gst.cgstRatePercent + gst.sgstRatePercent}%</td>
                          <td className="num" data-label="GST Amt">{formatPaise(gst.cgstPaise + gst.sgstPaise)}</td>
                          <td className="col-center" data-label="Remove">
                            <TooltipButton
                              type="button"
                              className="cart-remove"
                              tooltip="Remove item"
                              aria-label={`Remove ${line.name}`}
                              onClick={() => {
                                setCart((current) => updateQuantity(current, cartLineKey(line), 0));
                                barcodeRef.current?.focus();
                              }}
                            >
                              ✕
                            </TooltipButton>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </section>

      </div>

      <div className="panel pos-billbar">
        <div className="pos-billbar-totals">
          <div className="pos-billbar-count">
            <span className="pos-billbar-label">Items</span>
            <strong>{cart.lines.length}</strong>
          </div>
          <div className="pos-billbar-count">
            <span className="pos-billbar-label">Qty</span>
            <strong>{cartItemCount(cart)}</strong>
          </div>
          <div className="pos-billbar-amt">
            <span className="pos-billbar-label">Subtotal</span>
            <strong>{formatPaise(subtotalPaise)}</strong>
          </div>
          <div className="pos-billbar-amt">
            <span className="pos-billbar-label">Discount</span>
            <strong>-{formatPaise(totalDiscountPaise)}</strong>
          </div>
          <div className="pos-billbar-amt">
            <label className="pos-billbar-label" htmlFor="bill-discount-input">
              Bill Discount ₹
            </label>
            <input
              id="bill-discount-input"
              inputMode="decimal"
              className="bill-discount-input"
              value={billDiscountInput}
              onChange={(e) => setBillDiscountInput(e.target.value)}
              placeholder="0"
              disabled={checkoutLoading}
            />
          </div>
          <div className="pos-billbar-amt">
            <span className="pos-billbar-label">GST</span>
            <strong>{formatPaise(cartCgstPaise + cartSgstPaise)}</strong>
          </div>
        </div>
        <label className="pos-billbar-remark">
          Remark
          <input
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            placeholder="Note for this bill"
            disabled={checkoutLoading}
          />
        </label>
        <div className="pos-billbar-end">
          <div className="pos-billbar-total">
            <span className="pos-billbar-label">Total</span>
            <strong>{formatPaise(totalPaise)}</strong>
          </div>
          <div className="pos-billbar-actions">
            <button
              type="button"
              className="checkout"
              onClick={openPaymentChooser}
              disabled={cart.lines.length === 0 || checkoutLoading}
            >
              {checkoutLoading ? 'Processing…' : 'Go & Print Bill (F9)'}
            </button>
            <TooltipButton
              type="button"
              className="pos-billbar-help"
              tooltip="Keyboard shortcuts"
              aria-label="Keyboard shortcuts"
              onClick={() => setKeysOpen(true)}
            >
              ?
            </TooltipButton>
          </div>
        </div>
      </div>
    </div>
  );
}
