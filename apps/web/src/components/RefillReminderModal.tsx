import { useEffect, useMemo, useState } from 'react';
import {
  listRefillCandidates,
  logManualRefillOpened,
  type RefillCandidate,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';
import { fillTemplate, isWaPhone, waLink } from '../lib/whatsapp-link.js';
import { TooltipButton } from './TooltipButton.js';

/**
 * Manual refill reminders. Lists opted-in customers; each row opens WhatsApp (web/app) with the
 * message pre-filled and staff press Send themselves. Nothing is sent by the server and the
 * Cloud API is not used, so this works whether or not automatic reminders are switched on.
 *
 * The POS cannot know whether Send was pressed, so a row only ever becomes "Opened" - never
 * "Sent". window.open() is called synchronously from the click, before any await, or popup
 * blockers would swallow it.
 */

const DRAFT_KEY = 'pos.refillManualMessage';

const DEFAULT_MESSAGE =
  'Hello {name}, this is a friendly reminder from {shop} to refill your medicines: {medicines}. ' +
  'Please visit us when convenient. Reply here if you do not want these reminders.';

function loadDraft(): string {
  try {
    return window.localStorage.getItem(DRAFT_KEY) || DEFAULT_MESSAGE;
  } catch {
    return DEFAULT_MESSAGE;
  }
}

function saveDraft(text: string): void {
  try {
    window.localStorage.setItem(DRAFT_KEY, text);
  } catch {
    /* storage unavailable: the draft just isn't remembered */
  }
}

type RowState = 'opened' | 'opened-unlogged';

export function RefillReminderModal({ onClose }: { onClose: () => void }) {
  const token = getAccessToken();
  const [shopName, setShopName] = useState('');
  const [items, setItems] = useState<RefillCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState(loadDraft);
  const [search, setSearch] = useState('');
  const [rowState, setRowState] = useState<Record<string, RowState>>({});

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    listRefillCandidates(token)
      .then((data) => {
        if (cancelled) return;
        setShopName(data.shopName);
        setItems(data.items);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not load customers.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q));
  }, [items, search]);

  function handleOpen(customer: RefillCandidate): void {
    if (!token || !isWaPhone(customer.phone)) return;
    const text = fillTemplate(message, {
      name: customer.name,
      medicines: customer.medicines,
      shop: shopName,
    });
    // 1) Open synchronously from the click so popup blockers allow it.
    window.open(waLink(customer.phone, text), '_blank', 'noopener');
    // 2) Then record that it was opened.
    setError(null);
    logManualRefillOpened(token, customer.id)
      .then(() => setRowState((prev) => ({ ...prev, [customer.id]: 'opened' })))
      .catch(() => {
        setRowState((prev) => ({ ...prev, [customer.id]: 'opened-unlogged' }));
        setError('WhatsApp was opened, but the log entry could not be saved.');
      });
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Refill reminders">
      <div className="modal modal-wide">
        <div className="modal-header-row">
          <h3>Refill reminders</h3>
          <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={onClose}>
            ✕
          </TooltipButton>
        </div>

        <p className="muted">
          Customers who agreed to refill reminders. The WhatsApp button opens a chat with the message
          below pre-filled; you review it and press Send yourself, from the pharmacy&apos;s own
          WhatsApp. The POS cannot tell whether it was sent, so rows only show &ldquo;Opened&rdquo;.
          The medicine list comes from recent purchases and is a reminder, not medical advice.
        </p>

        <label>
          Message (use {'{name}'}, {'{medicines}'}, {'{shop}'})
          <textarea
            rows={4}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              saveDraft(e.target.value);
            }}
          />
        </label>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setMessage(DEFAULT_MESSAGE);
            saveDraft(DEFAULT_MESSAGE);
          }}
        >
          Reset message
        </button>

        <label>
          Search
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or phone"
          />
        </label>

        {error ? <p className="error">{error}</p> : null}

        {loading ? (
          <p className="status">Loading…</p>
        ) : visible.length === 0 ? (
          <p className="muted">
            {items.length === 0
              ? 'No opted-in customers with a valid phone yet. Tick the refill reminder box on a customer to add them.'
              : 'No customers match your search.'}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="table-card-mobile">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Phone</th>
                  <th>Medicines</th>
                  <th className="col-center">Status</th>
                  <th className="col-center" />
                </tr>
              </thead>
              <tbody>
                {visible.map((customer) => {
                  const state = rowState[customer.id];
                  return (
                    <tr key={customer.id}>
                      <td data-label="Name">{customer.name}</td>
                      <td data-label="Phone">{customer.phone}</td>
                      <td data-label="Medicines">{customer.medicines}</td>
                      <td className="col-center" data-label="Status">
                        {state === 'opened'
                          ? 'Opened'
                          : state === 'opened-unlogged'
                            ? 'Opened (not logged)'
                            : customer.autoSentThisMonth
                              ? 'Auto-sent this month'
                              : ''}
                      </td>
                      <td className="col-center" data-label="">
                        <button
                          type="button"
                          onClick={() => handleOpen(customer)}
                          disabled={!isWaPhone(customer.phone)}
                          title={isWaPhone(customer.phone) ? undefined : 'Invalid phone number'}
                        >
                          WhatsApp
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
