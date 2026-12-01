import { useEffect, useRef, useState } from 'react';
import {
  closeScannerSession,
  createScannerSession,
  pollScannerEvents,
  type ScannerSession,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { TooltipButton } from './TooltipButton.js';

export interface ScanOutcome {
  ok: boolean;
  message: string;
}

interface PhoneScannerModalProps {
  token: string;
  /** Same entry point every other scan path uses (keyboard-wedge, local camera) — the
   *  desktop resolves and adds the product itself; the phone only relays raw codes.
   *  The outcome is shown in this modal, because the POS page's own error line is hidden
   *  behind it. */
  onScan: (code: string) => Promise<ScanOutcome>;
  onClose: () => void;
}

const POLL_INTERVAL_MS = 1500;

/**
 * Desktop side of the Phone Scanner: shows a QR the operator's phone scans, then polls
 * for codes the phone relays and feeds each one into `onScan`. There is no websocket/SSE
 * in this codebase, so "live" is short-interval polling — same pattern as the dashboard's
 * 60s visibilitychange refresh, just faster because this is meant to feel live mid-bill.
 */
export function PhoneScannerModal({ token, onScan, onClose }: PhoneScannerModalProps) {
  const [session, setSession] = useState<ScannerSession | null>(null);
  const [paired, setPaired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const afterIdRef = useRef(0);
  const sessionIdRef = useRef<string | null>(null);
  const closingRef = useRef(false);
  const [lastScan, setLastScan] = useState<ScanOutcome | null>(null);
  // The poll loop lives for the whole session; reading onScan through a ref keeps it calling
  // the current render's handler (whose stock check sees the current cart), not the first one.
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    let cancelled = false;
    createScannerSession(token)
      .then((s) => {
        if (cancelled) return;
        sessionIdRef.current = s.id;
        setSession(s);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'Could not start the phone scanner session');
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      try {
        const result = await pollScannerEvents(token, session!.id, afterIdRef.current);
        if (cancelled) return;
        if (result.paired) setPaired(true);
        for (const event of result.events) {
          afterIdRef.current = Math.max(afterIdRef.current, event.id);
          // Sequential, so each add's stock check sees the previous add's cart.
          const outcome = await onScanRef.current(event.code);
          if (cancelled) return;
          setLastScan(outcome);
        }
        if (result.status === 'EXPIRED') {
          setError('This scan session expired. Close and open Phone Scanner again.');
          return;
        }
      } catch {
        // A transient poll failure isn't worth surfacing mid-bill — just retry next tick.
      }
      if (!cancelled) {
        timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, token]);

  function handleClose() {
    if (!closingRef.current && sessionIdRef.current) {
      closingRef.current = true;
      void closeScannerSession(token, sessionIdRef.current).catch(() => {
        // Best-effort: the row also self-expires via its TTL either way.
      });
    }
    onClose();
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Phone Scanner">
      <div className="modal">
        <div className="modal-header-row">
          <h3>Phone Scanner</h3>
          <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={handleClose}>
            ✕
          </TooltipButton>
        </div>

        {error ? <p className="error">{error}</p> : null}

        {session && !error ? (
          <>
            <div className="phone-scanner-qr">
              <img src={session.qrDataUrl} alt="Scan this QR with your phone" width={220} height={220} />
            </div>
            <div className={`phone-scanner-status${paired ? ' live' : ''}`}>
              <span className="dot" aria-hidden="true" />
              {paired ? 'LIVE — connected to your phone' : 'Waiting for scan…'}
            </div>
            {lastScan ? (
              <p className={lastScan.ok ? 'status' : 'error'} role="status">
                {lastScan.message}
              </p>
            ) : null}
            <p className="muted">
              Scan this QR with your phone camera. Every barcode scanned on the phone is added to
              this bill.
            </p>
          </>
        ) : !error ? (
          <p className="muted">Starting…</p>
        ) : null}
      </div>
    </div>
  );
}
