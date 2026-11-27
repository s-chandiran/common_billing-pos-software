import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  createCustomer,
  deleteCustomer,
  listCustomers,
  updateCustomer,
  type Customer,
  type CustomerInput,
  type GenderCode,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken, userHasPermission } from '../lib/session.js';
import { CustomerHistoryModal, refillSinceText } from '../components/CustomerHistoryModal.js';
import { RefillReminderModal } from '../components/RefillReminderModal.js';
import { IconEye, IconPencil } from '../components/ActionIcons.js';
import { TooltipButton } from '../components/TooltipButton.js';

const SEARCH_DEBOUNCE_MS = 250;

const GENDER_LABELS: Record<GenderCode, string> = { M: 'Male', F: 'Female', O: 'Other' };

interface CustomerFormState {
  name: string;
  phone: string;
  email: string;
  age: string;
  address: string;
  gender: GenderCode | '';
  refillOptIn: boolean;
}

const EMPTY_FORM: CustomerFormState = {
  name: '',
  phone: '',
  email: '',
  age: '',
  address: '',
  gender: '',
  refillOptIn: false,
};

function toInput(form: CustomerFormState): CustomerInput {
  const age = form.age.trim();
  return {
    name: form.name.trim(),
    phone: form.phone.trim(),
    email: form.email.trim() || null,
    age: age ? Number(age) : null,
    address: form.address.trim() || null,
    gender: form.gender || null,
    refillOptIn: form.refillOptIn,
  };
}

function formFrom(customer: Customer): CustomerFormState {
  return {
    name: customer.name,
    phone: customer.phone ?? '',
    email: customer.email ?? '',
    age: customer.age != null ? String(customer.age) : '',
    address: customer.address ?? '',
    gender: customer.gender ?? '',
    refillOptIn: customer.refillOptIn === true,
  };
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

export function CustomersPage() {
  const token = getAccessToken();
  const canWrite = userHasPermission('customers.create');
  // History reads GET /v1/sales, which is gated on sales.view.
  const canViewHistory = userHasPermission('sales.view');
  const showActions = canWrite || canViewHistory;
  const [historyTarget, setHistoryTarget] = useState<Customer | null>(null);
  const [refillOpen, setRefillOpen] = useState(false);

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Customer | null>(null);
  const [form, setForm] = useState<CustomerFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Guards against a slow earlier search overwriting a newer one.
  const searchRequestId = useRef(0);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setError('Your session has expired. Reload the page and sign in again.');
      return;
    }

    const requestId = ++searchRequestId.current;
    const term = search.trim();
    const timer = setTimeout(() => {
      listCustomers(token, term ? { q: term } : {})
        .then((rows) => {
          if (searchRequestId.current !== requestId) return;
          setCustomers(rows);
          setError(null);
        })
        .catch((err) => {
          if (searchRequestId.current !== requestId) return;
          setError(errorMessage(err, 'Failed to load customers'));
        })
        .finally(() => {
          if (searchRequestId.current === requestId) setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [token, search]);

  async function refresh() {
    if (!token) return;
    const term = search.trim();
    // Bump the id so an in-flight debounced search can't clobber this result.
    const requestId = ++searchRequestId.current;
    const rows = await listCustomers(token, term ? { q: term } : {});
    if (searchRequestId.current === requestId) setCustomers(rows);
  }

  function openAdd() {
    setForm(EMPTY_FORM);
    setFormError(null);
    setAddOpen(true);
  }

  function openEdit(customer: Customer) {
    setForm(formFrom(customer));
    setFormError(null);
    setEditTarget(customer);
  }

  function closeForms() {
    setAddOpen(false);
    setEditTarget(null);
    setFormError(null);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!token) return;

    const input = toInput(form);
    if (!input.name) {
      setFormError('Customer name is required');
      return;
    }
    if (!input.phone) {
      setFormError('Customer phone is required');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editTarget) {
        await updateCustomer(token, editTarget.id, input);
        setStatus(`Updated ${input.name}`);
      } else {
        await createCustomer(token, input);
        setStatus(`Added ${input.name}`);
      }
      closeForms();
      await refresh();
    } catch (err) {
      setFormError(errorMessage(err, 'Could not save customer'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(customer: Customer) {
    if (!token) return;
    if (!window.confirm(`Remove "${customer.name}" from the directory?`)) return;
    setError(null);
    try {
      await deleteCustomer(token, customer.id);
      setStatus(`Removed ${customer.name}`);
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'Delete failed'));
    }
  }

  // Refill-reminder consent, toggled straight from the row. Sends only refillOptIn, so no other
  // field of the customer is touched; the server stamps refill_opt_in_at / refill_opt_out_at.
  const [refillSavingId, setRefillSavingId] = useState<string | null>(null);

  async function handleRefillToggle(customer: Customer, optIn: boolean) {
    if (!token) return;
    setError(null);
    setRefillSavingId(customer.id);
    try {
      await updateCustomer(token, customer.id, { refillOptIn: optIn });
      setStatus(
        optIn
          ? `Refill reminders turned on for ${customer.name}`
          : `Refill reminders turned off for ${customer.name}`,
      );
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'Could not change refill reminders'));
    } finally {
      setRefillSavingId(null);
    }
  }

  const formOpen = addOpen || editTarget !== null;
  // Optional columns stay out of the table when the current result has no
  // values for them, so a name-and-phone directory is not a row of dashes.
  const showGender = customers.some((customer) => customer.gender);
  const showEmail = customers.some((customer) => customer.email);
  const showAge = customers.some((customer) => customer.age != null);
  const showAddress = customers.some((customer) => customer.address);
  // Same convention as the other optional columns above — hidden for a shop that has never
  // earned a point, rather than showing two all-zero columns on every directory by default.
  const showLoyalty = customers.some((customer) => customer.loyaltyEarnedNet > 0 || customer.loyaltyPoints > 0);

  return (
    <div className="dashboard-page customers-page">
      <div className="dashboard-header">
        <div>
          <h2>Customers</h2>
          <p className="muted">Your customer directory — search, add and keep contact details current.</p>
        </div>
        <div className="header-actions">
          <button type="button" className="ghost" onClick={() => setRefillOpen(true)}>
            Refill reminders
          </button>
          {canWrite ? (
            <button type="button" onClick={openAdd} disabled={saving}>
              Add customer
            </button>
          ) : null}
        </div>
      </div>

      {canWrite ? null : <p className="muted">Your role can view customers but cannot add or edit them.</p>}

      <section className="panel">
        <label>
          Search
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, phone or email"
            autoComplete="off"
          />
        </label>
      </section>

      {error ? <p className="error import-feedback">{error}</p> : null}
      {status ? <p className="status import-feedback">{status}</p> : null}

      <section className="panel">
        <h3>Directory ({customers.length})</h3>
        {loading ? (
          <p className="muted">Loading customers…</p>
        ) : customers.length === 0 ? (
          <p className="muted list-empty">
            {search.trim() ? `No customers match “${search.trim()}”.` : 'No customers yet.'}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="dashboard-table customers-table table-card-mobile">
              <thead>
                <tr>
                  <th className="customer-name">Name</th>
                  <th className="customer-phone">Phone</th>
                  {showGender ? <th className="customer-gender">Gender</th> : null}
                  {showEmail ? <th className="customer-email">Email</th> : null}
                  {showAge ? <th className="customer-age col-num">Age</th> : null}
                  {showAddress ? <th className="customer-address">Address</th> : null}
                  {showLoyalty ? <th className="customer-loyalty-earned col-num">Earned points</th> : null}
                  {showLoyalty ? <th className="customer-loyalty-balance col-num">Balance points</th> : null}
                  <th className="customer-refill col-center">Refill reminder</th>
                  {showActions ? <th className="customer-actions col-center">Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {customers.map((customer) => (
                  <tr key={customer.id}>
                    <td className="customer-name" data-label="Name">
                      {customer.name}
                    </td>
                    <td
                      className={customer.phone ? 'customer-phone' : 'customer-phone customer-blank'}
                      data-label="Phone"
                    >
                      {customer.phone ?? '—'}
                    </td>
                    {showGender ? (
                      <td
                        className={customer.gender ? 'customer-gender' : 'customer-gender customer-blank'}
                        data-label="Gender"
                      >
                        {customer.gender ? GENDER_LABELS[customer.gender] : '—'}
                      </td>
                    ) : null}
                    {showEmail ? (
                      <td
                        className={customer.email ? 'customer-email' : 'customer-email customer-blank'}
                        data-label="Email"
                      >
                        {customer.email ?? '—'}
                      </td>
                    ) : null}
                    {showAge ? (
                      <td
                        className={customer.age != null ? 'customer-age col-num' : 'customer-age col-num customer-blank'}
                        data-label="Age"
                      >
                        {customer.age ?? '—'}
                      </td>
                    ) : null}
                    {showAddress ? (
                      <td
                        className={customer.address ? 'customer-address' : 'customer-address customer-blank'}
                        data-label="Address"
                      >
                        {customer.address ?? '—'}
                      </td>
                    ) : null}
                    {showLoyalty ? (
                      <td className="customer-loyalty-earned col-num" data-label="Earned points">
                        {customer.loyaltyEarnedNet}
                      </td>
                    ) : null}
                    {showLoyalty ? (
                      <td className="customer-loyalty-balance col-num" data-label="Balance points">
                        {customer.loyaltyPoints}
                      </td>
                    ) : null}
                    <td className="customer-refill col-center" data-label="Refill reminder">
                      {canWrite ? (
                        <label
                          className="refill-toggle"
                          title={
                            customer.refillOptIn
                              ? 'Customer agreed to monthly WhatsApp refill reminders. Untick to stop.'
                              : 'Tick only after the customer agrees to monthly WhatsApp refill reminders.'
                          }
                        >
                          <input
                            type="checkbox"
                            checked={customer.refillOptIn === true}
                            disabled={refillSavingId === customer.id}
                            onChange={(e) => void handleRefillToggle(customer, e.target.checked)}
                            aria-label={`Refill reminders for ${customer.name}`}
                          />
                          <span className={customer.refillOptIn ? 'refill-on' : 'refill-off'}>
                            {customer.refillOptIn ? 'On' : 'Off'}
                          </span>
                        </label>
                      ) : (
                        <span className={customer.refillOptIn ? 'refill-on' : 'refill-off'}>
                          {customer.refillOptIn ? 'On' : 'Off'}
                        </span>
                      )}
                    </td>
                    {showActions ? (
                      <td className="customer-actions col-center" data-label="Actions">
                        <div className="row-actions">
                          {canViewHistory ? (
                            <TooltipButton
                              type="button"
                              className="ghost icon-btn view"
                              tooltip="Purchase history"
                              aria-label={`Purchase history for ${customer.name}`}
                              onClick={() => setHistoryTarget(customer)}
                            >
                              <IconEye />
                            </TooltipButton>
                          ) : null}
                          {canWrite ? (
                            <>
                              <TooltipButton
                                type="button"
                                className="ghost icon-btn edit"
                                tooltip="Edit customer"
                                aria-label={`Edit ${customer.name}`}
                                onClick={() => openEdit(customer)}
                              >
                                <IconPencil />
                              </TooltipButton>
                              <TooltipButton
                                type="button"
                                className="ghost icon-btn danger"
                                tooltip="Remove customer"
                                aria-label={`Remove ${customer.name}`}
                                onClick={() => void handleDelete(customer)}
                              >
                                🗑
                              </TooltipButton>
                            </>
                          ) : null}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {formOpen ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={editTarget ? 'Edit customer' : 'Add customer'}
        >
          <div className="modal modal-wide">
            <div className="modal-header-row">
              <h3>{editTarget ? 'Edit customer' : 'Add customer'}</h3>
              <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={closeForms}>
                ✕
              </TooltipButton>
            </div>
            <form className="product-form" onSubmit={handleSubmit}>
              <label>
                Name
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                  disabled={saving}
                  autoFocus
                />
              </label>
              <label>
                Phone
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  required
                  disabled={saving}
                />
              </label>
              <div className="form-row-2">
                <label>
                  Gender
                  <select
                    value={form.gender}
                    onChange={(e) => setForm({ ...form, gender: e.target.value as GenderCode | '' })}
                    disabled={saving}
                  >
                    <option value="">—</option>
                    <option value="M">Male</option>
                    <option value="F">Female</option>
                    <option value="O">Other</option>
                  </select>
                </label>
                <label>
                  Age
                  <input
                    type="number"
                    min="0"
                    max="150"
                    step="1"
                    value={form.age}
                    onChange={(e) => setForm({ ...form, age: e.target.value })}
                    disabled={saving}
                  />
                </label>
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={form.refillOptIn}
                  onChange={(e) => setForm({ ...form, refillOptIn: e.target.checked })}
                  disabled={saving}
                />
                Send monthly refill reminders on WhatsApp (customer has agreed)
              </label>
              {editTarget && refillSinceText(editTarget) ? (
                <p className="muted" style={{ margin: '-4px 0 0' }}>
                  Currently {editTarget.refillOptIn ? 'On' : 'Off'} · {refillSinceText(editTarget)}. Untick or tick
                  above and Save to change it.
                </p>
              ) : null}
              <label>
                Email
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  disabled={saving}
                />
              </label>
              <label>
                Address
                <input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  disabled={saving}
                />
              </label>
              {formError ? <p className="error">{formError}</p> : null}
              <button type="submit" disabled={saving}>
                {saving ? 'Saving…' : editTarget ? 'Save changes' : 'Add customer'}
              </button>
            </form>
          </div>
        </div>
      ) : null}

      {historyTarget ? (
        <CustomerHistoryModal customer={historyTarget} onClose={() => setHistoryTarget(null)} />
      ) : null}

      {refillOpen ? <RefillReminderModal onClose={() => setRefillOpen(false)} /> : null}
    </div>
  );
}
