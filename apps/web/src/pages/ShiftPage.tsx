import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  closeShift,
  forceCloseShift,
  getCurrentShift,
  listShiftHistory,
  listTerminals,
  openShift,
  recordShiftMovement,
  type ShiftHistoryPage,
  type ShiftSummaryView,
  type TerminalView,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken, userHasPermission } from '../lib/session.js';

const PAGE_SIZE = 20;

interface ShiftPageProps {
  onBack: () => void;
}

function money(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}₹${rupees}.${frac}`;
}

/** Whole rupees and up to two decimal places, as integer paise. Rejects anything else. */
function rupeesToPaise(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ''] = trimmed.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

function nextDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year!, (month ?? 1) - 1, day ?? 1));
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function HistoryTable({
  page,
  onPage,
  showForceClose,
  onForceClose,
}: {
  page: ShiftHistoryPage | null;
  onPage: (page: number) => void;
  showForceClose: boolean;
  onForceClose?: (shiftId: string) => void;
}) {
  if (!page) return <p className="muted">Loading shifts…</p>;
  const pageCount = Math.max(1, Math.ceil(page.total / PAGE_SIZE));
  return (
    <>
      <table className="dashboard-table table-card-mobile">
        <thead>
          <tr>
            <th className="col-center">Opened</th>
            <th className="col-center">Status</th>
            <th className="col-num">Float</th>
            <th className="col-num">Counted</th>
            {showForceClose ? <th className="col-center" /> : null}
          </tr>
        </thead>
        <tbody>
          {page.items.length === 0 ? (
            <tr>
              <td colSpan={showForceClose ? 5 : 4}>No shifts yet.</td>
            </tr>
          ) : (
            page.items.map((shift) => (
              <tr key={shift.id}>
                <td className="col-center" data-label="Opened">{new Date(shift.openedAt).toLocaleString()}</td>
                <td className="col-center" data-label="Status">{shift.status}</td>
                <td className="col-num" data-label="Float">{money(shift.openingFloatPaise)}</td>
                <td className="col-num" data-label="Counted">
                  {shift.countedCashPaise == null ? '—' : money(shift.countedCashPaise)}
                </td>
                {showForceClose ? (
                  <td className="col-center" data-label="Action">
                    {shift.status === 'OPEN' && onForceClose ? (
                      <button type="button" className="ghost" onClick={() => onForceClose(shift.id)}>
                        Force-close
                      </button>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))
          )}
        </tbody>
      </table>
      <div className="header-actions">
        <button type="button" className="ghost" disabled={page.page <= 1} onClick={() => onPage(page.page - 1)}>
          Previous
        </button>
        <span className="muted">
          Page {page.page} of {pageCount}
        </span>
        <button
          type="button"
          className="ghost"
          disabled={page.page * PAGE_SIZE >= page.total}
          onClick={() => onPage(page.page + 1)}
        >
          Next
        </button>
      </div>
    </>
  );
}

export function ShiftPage({ onBack }: ShiftPageProps) {
  const token = getAccessToken();
  const canViewAll = userHasPermission('shifts.view');

  const [current, setCurrent] = useState<ShiftSummaryView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [floatRupees, setFloatRupees] = useState('');
  const [movementType, setMovementType] = useState<'CASH_IN' | 'CASH_OUT'>('CASH_OUT');
  const [movementRupees, setMovementRupees] = useState('');
  const [movementReason, setMovementReason] = useState('');
  const [countedRupees, setCountedRupees] = useState('');
  const [closingNote, setClosingNote] = useState('');

  const [ownPage, setOwnPage] = useState(1);
  const [ownHistory, setOwnHistory] = useState<ShiftHistoryPage | null>(null);

  const [terminals, setTerminals] = useState<TerminalView[]>([]);
  const [adminTerminalId, setAdminTerminalId] = useState('');
  const [adminFrom, setAdminFrom] = useState('');
  const [adminTo, setAdminTo] = useState('');
  const [adminPage, setAdminPage] = useState(1);
  const [adminHistory, setAdminHistory] = useState<ShiftHistoryPage | null>(null);

  const refreshCurrent = useCallback(async () => {
    if (!token) return;
    const summary = await getCurrentShift(token);
    setCurrent(summary);
  }, [token]);

  const refreshOwn = useCallback(async () => {
    if (!token) return;
    const page = await listShiftHistory(token, { mine: true, page: ownPage, pageSize: PAGE_SIZE });
    setOwnHistory(page);
  }, [token, ownPage]);

  const refreshAdmin = useCallback(async () => {
    if (!token || !canViewAll) return;
    const page = await listShiftHistory(token, {
      ...(adminTerminalId ? { terminalId: adminTerminalId } : {}),
      ...(adminFrom ? { from: adminFrom } : {}),
      ...(adminTo ? { to: nextDate(adminTo) } : {}),
      page: adminPage,
      pageSize: PAGE_SIZE,
    });
    setAdminHistory(page);
  }, [token, canViewAll, adminTerminalId, adminFrom, adminTo, adminPage]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setLoading(true);
    refreshCurrent()
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, 'Could not load the current shift'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, refreshCurrent]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    refreshOwn().catch((err) => {
      if (!cancelled) setError(errorMessage(err, 'Could not load shift history'));
    });
    return () => {
      cancelled = true;
    };
  }, [token, refreshOwn]);

  useEffect(() => {
    if (!token || !canViewAll) return;
    let cancelled = false;
    listTerminals(token)
      .then((overview) => {
        if (!cancelled) setTerminals(overview.terminals.filter((terminal) => terminal.status !== 'REVOKED'));
      })
      .catch(() => {
        if (!cancelled) setTerminals([]);
      });
    return () => {
      cancelled = true;
    };
  }, [token, canViewAll]);

  useEffect(() => {
    if (!token || !canViewAll) return;
    let cancelled = false;
    refreshAdmin().catch((err) => {
      if (!cancelled) setError(errorMessage(err, 'Could not load shop shift history'));
    });
    return () => {
      cancelled = true;
    };
  }, [token, canViewAll, refreshAdmin]);

  async function run(action: () => Promise<void>, ok: string) {
    if (!token) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await action();
      setStatus(ok);
      await refreshCurrent();
      await refreshOwn();
      if (canViewAll) await refreshAdmin();
    } catch (err) {
      setError(errorMessage(err, 'Shift update failed'));
    } finally {
      setBusy(false);
    }
  }

  function onOpen(event: FormEvent) {
    event.preventDefault();
    const paise = rupeesToPaise(floatRupees);
    if (paise == null) {
      setError('Enter the opening float in rupees, with up to two decimal places.');
      return;
    }
    void run(async () => {
      await openShift(token!, paise);
      setFloatRupees('');
    }, 'Shift opened.');
  }

  function onMovement(event: FormEvent) {
    event.preventDefault();
    const paise = rupeesToPaise(movementRupees);
    const reason = movementReason.trim();
    if (paise == null || paise <= 0) {
      setError('Enter a movement amount greater than zero.');
      return;
    }
    if (!reason) {
      setError('Enter a reason for the cash movement.');
      return;
    }
    void run(async () => {
      await recordShiftMovement(token!, { type: movementType, amountPaise: paise, reason });
      setMovementRupees('');
      setMovementReason('');
    }, 'Cash movement recorded.');
  }

  function onClose(event: FormEvent) {
    event.preventDefault();
    const paise = rupeesToPaise(countedRupees);
    if (paise == null) {
      setError('Enter the counted cash in rupees.');
      return;
    }
    void run(async () => {
      await closeShift(token!, paise, ...(closingNote.trim() ? [closingNote.trim()] : []));
      setCountedRupees('');
      setClosingNote('');
    }, 'Shift closed. The variance is recorded either way.');
  }

  function onForceClose(shiftId: string) {
    const counted = window.prompt('Counted cash in rupees, or leave blank if the drawer was not counted.');
    if (counted == null) return;
    const trimmed = counted.trim();
    let paise: number | undefined;
    if (trimmed) {
      const parsed = rupeesToPaise(trimmed);
      if (parsed == null) {
        setError('Counted cash must be rupees with up to two decimal places.');
        return;
      }
      paise = parsed;
    }
    void run(async () => {
      if (paise == null) await forceCloseShift(token!, shiftId);
      else await forceCloseShift(token!, shiftId, paise);
    }, 'Shift force-closed.');
  }

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Shift</h2>
          <p className="muted">Opening float, cash in and out, and the counted drawer. A sale does not need a shift.</p>
        </div>
        <div className="header-actions">
          <button type="button" className="ghost" onClick={onBack}>
            Back to checkout
          </button>
        </div>
      </div>

      {error ? <p className="error import-feedback">{error}</p> : null}
      {status ? <p className="status import-feedback">{status}</p> : null}

      <section className="panel">
        <h3>This terminal</h3>
        {loading ? <p className="muted">Loading…</p> : null}
        {!loading && !current ? (
          <form onSubmit={onOpen}>
            <label>
              Opening float (₹)
              <input
                inputMode="decimal"
                value={floatRupees}
                onChange={(event) => setFloatRupees(event.target.value)}
                placeholder="0.00"
                autoComplete="off"
              />
            </label>
            <button type="submit" disabled={busy}>
              Open shift
            </button>
          </form>
        ) : null}
        {current ? (
          <>
            <p>
              Float {money(current.openingFloatPaise)} · Expected cash {money(current.expectedCashPaise)} · Cash sales{' '}
              {money(current.cashSalesPaise)}
              {current.cashRefundsPaise ? ` · Cash refunds ${money(current.cashRefundsPaise)}` : ''}
            </p>
            <table className="dashboard-table table-card-mobile">
              <thead>
                <tr>
                  <th>Method</th>
                  <th className="col-num">Bills</th>
                  <th className="col-num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {current.payments.length === 0 ? (
                  <tr>
                    <td colSpan={3}>No sales on this terminal during the shift.</td>
                  </tr>
                ) : (
                  current.payments.map((row) => (
                    <tr key={row.method}>
                      <td data-label="Method">{row.method}</td>
                      <td className="col-num" data-label="Bills">{row.txCount}</td>
                      <td className="col-num" data-label="Amount">{money(row.totalPaise)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            <h3>Movements</h3>
            <table className="dashboard-table table-card-mobile">
              <thead>
                <tr>
                  <th className="col-center">When</th>
                  <th>Type</th>
                  <th className="col-num">Amount</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {current.movements.length === 0 ? (
                  <tr>
                    <td colSpan={4}>No cash in or out yet.</td>
                  </tr>
                ) : (
                  current.movements.map((movement) => (
                    <tr key={movement.id}>
                      <td className="col-center" data-label="When">{new Date(movement.createdAt).toLocaleString()}</td>
                      <td data-label="Type">{movement.type}</td>
                      <td className="col-num" data-label="Amount">{money(movement.amountPaise)}</td>
                      <td data-label="Reason">{movement.reason}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            <form onSubmit={onMovement}>
              <table className="dashboard-table table-card-mobile label-stack">
                <tbody>
                  <tr>
                    <td data-label="Type">
                      <select
                        value={movementType}
                        onChange={(event) => setMovementType(event.target.value as 'CASH_IN' | 'CASH_OUT')}
                        aria-label="Movement type"
                      >
                        <option value="CASH_IN">Cash in</option>
                        <option value="CASH_OUT">Cash out</option>
                      </select>
                    </td>
                    <td className="col-num" data-label="Amount">
                      <input
                        inputMode="decimal"
                        value={movementRupees}
                        onChange={(event) => setMovementRupees(event.target.value)}
                        aria-label="Amount in rupees"
                        autoComplete="off"
                      />
                    </td>
                    <td data-label="Reason">
                      <input
                        value={movementReason}
                        onChange={(event) => setMovementReason(event.target.value)}
                        maxLength={200}
                        aria-label="Reason"
                        autoComplete="off"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
              <button type="submit" className="ghost" disabled={busy}>
                Record movement
              </button>
            </form>
            <h3>Close shift</h3>
            <p className="muted">
              Expected {money(current.expectedCashPaise)}. Count the drawer and enter it. A short or over count still closes.
            </p>
            <form onSubmit={onClose}>
              <label>
                Counted cash (₹)
                <input
                  inputMode="decimal"
                  value={countedRupees}
                  onChange={(event) => setCountedRupees(event.target.value)}
                  autoComplete="off"
                />
              </label>
              <label>
                Note
                <input
                  value={closingNote}
                  onChange={(event) => setClosingNote(event.target.value)}
                  maxLength={500}
                  autoComplete="off"
                />
              </label>
              <button type="submit" disabled={busy}>
                Close shift
              </button>
            </form>
          </>
        ) : null}
      </section>

      <section className="panel">
        <h3>My shifts</h3>
        <HistoryTable page={ownHistory} onPage={setOwnPage} showForceClose={false} />
      </section>

      {canViewAll ? (
        <section className="panel">
          <h3>All terminals</h3>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setAdminPage(1);
            }}
          >
            <label>
              Terminal
              <select
                value={adminTerminalId}
                onChange={(event) => {
                  setAdminTerminalId(event.target.value);
                  setAdminPage(1);
                }}
              >
                <option value="">Every terminal</option>
                {terminals.map((terminal) => (
                  <option key={terminal.id} value={terminal.id}>
                    {terminal.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              From
              <input
                type="date"
                value={adminFrom}
                onChange={(event) => {
                  setAdminFrom(event.target.value);
                  setAdminPage(1);
                }}
              />
            </label>
            <label>
              To
              <input
                type="date"
                value={adminTo}
                onChange={(event) => {
                  setAdminTo(event.target.value);
                  setAdminPage(1);
                }}
              />
            </label>
          </form>
          <HistoryTable page={adminHistory} onPage={setAdminPage} showForceClose onForceClose={onForceClose} />
        </section>
      ) : null}
    </div>
  );
}
