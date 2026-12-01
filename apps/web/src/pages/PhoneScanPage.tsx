import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { getPhoneScanInfo, submitPhoneScan, type PhoneScanInfo } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { CameraScannerModal } from '../components/CameraScannerModal.js';

interface PhoneScanPageProps {
  sessionId: string;
  scanToken: string;
}

const SOUND_KEY = 'pos.phoneScanSound';

function noop() {}

function loadSoundPref(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

function saveSoundPref(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {
    // Private/blocked storage — the toggle still works for this page load.
  }
}

function beep(ok: boolean) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = ok ? 880 : 320;
    osc.connect(gain);
    gain.connect(ctx.destination);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    osc.onended = () => void ctx.close();
  } catch {
    // Audio isn't essential — the on-screen feedback banner already carries the result.
  }
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/**
 * Phone-facing page opened by scanning the Phone Scanner QR (PhoneScannerModal.tsx).
 * No login here — the session id + `t` token in the URL are the credential (same trust
 * model as the product qr-view page). Every decoded/typed code is POSTed to the desktop's
 * session; the desktop resolves and adds it to the cart itself.
 */
export function PhoneScanPage({ sessionId, scanToken }: PhoneScanPageProps) {
  const [info, setInfo] = useState<PhoneScanInfo | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);
  const [scansSent, setScansSent] = useState(0);
  const [expired, setExpired] = useState(false);
  const [soundOn, setSoundOn] = useState(loadSoundPref);
  const [manualCode, setManualCode] = useState('');
  const [finished, setFinished] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const inFlightCodes = useRef(new Set<string>());

  useEffect(() => {
    getPhoneScanInfo(sessionId, scanToken)
      .then(setInfo)
      .catch((err) => {
        setFatalError(
          err instanceof ApiError
            ? err.message
            : 'This scan link is invalid. Open Phone Scanner again on the till and rescan the QR.',
        );
      });
  }, [sessionId, scanToken]);

  // A single timeout for the exact expiry moment, not a 1s poll — polling forced this whole
  // page (including the live camera feed and the manual-entry input below) to re-render every
  // second, which on some Android/Chrome combinations was enough to drop focus/keystrokes from
  // the manual barcode field while a mobile keyboard was open. The countdown text itself is
  // rendered by SessionCountdown, a leaf component that owns its own 1s tick so only it
  // re-renders — this component no longer needs "now" at all.
  useEffect(() => {
    if (!info) return;
    const msRemaining = new Date(info.expiresAt).getTime() - Date.now();
    if (msRemaining <= 0) {
      setExpired(true);
      return;
    }
    const timer = setTimeout(() => setExpired(true), msRemaining);
    return () => clearTimeout(timer);
  }, [info]);

  const sendCode = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code || inFlightCodes.current.has(code)) return;
      inFlightCodes.current.add(code);
      setScansSent((n) => n + 1);
      try {
        const result = await submitPhoneScan(sessionId, scanToken, code);
        if (result.matched) {
          // The till still runs its own stock check before adding, so this is "sent", not "added".
          setFeedback({ text: `Camera read ${code} — sent ${result.productName} to the till`, ok: true });
        } else {
          setFeedback({
            text: `Camera read ${code} — read fine, but no product in your list has this barcode`,
            ok: false,
          });
        }
        if (soundOn) beep(result.matched);
      } catch (err) {
        setFeedback({
          text: err instanceof ApiError ? err.message : `Could not send ${code} — check your connection`,
          ok: false,
        });
      } finally {
        setTimeout(() => inFlightCodes.current.delete(code), 800);
      }
    },
    [sessionId, scanToken, soundOn],
  );

  // Stable identity so CameraScannerModal's start effect (deps: [onScan, retryNonce, continuous])
  // doesn't tear down and restart the camera stream on every render — it previously did on every
  // 1s countdown tick, which kept the camera permanently stuck restarting ("Starting camera…").
  const handleCameraScan = useCallback((code: string) => void sendCode(code), [sendCode]);

  function handleManualSubmit(event: FormEvent) {
    event.preventDefault();
    if (!manualCode.trim()) return;
    void sendCode(manualCode);
    setManualCode('');
  }

  if (fatalError) {
    return (
      <div className="phone-scan-page phone-scan-page-error">
        <p className="error">{fatalError}</p>
      </div>
    );
  }

  if (finished) {
    return (
      <div className="phone-scan-page phone-scan-page-error">
        <p>Session closed. You can close this tab and continue on the till.</p>
      </div>
    );
  }

  return (
    <div className="phone-scan-page">
      <div className="phone-scan-header">
        <div className="phone-scan-brand">
          <span className="phone-scan-brand-icon" aria-hidden="true">
            📷
          </span>
          <strong>SRP Web Solutions POS Scanner</strong>
        </div>
        {info ? <div className="phone-scan-shop">{info.shopName}</div> : null}
        <div className={`phone-scanner-status${info ? ' live' : ''}`}>
          <span className="dot" aria-hidden="true" />
          {info ? 'Connected to your billing screen' : 'Connecting…'}
        </div>
      </div>

      {expired ? (
        <div className="phone-scan-page-error">
          <p className="error">
            This scan session has ended. Open Phone Scanner again on the till and rescan the QR.
          </p>
        </div>
      ) : info ? (
        cameraEnabled ? (
          <CameraScannerModal
            variant="embedded"
            continuous
            onScan={handleCameraScan}
            onClose={noop}
          />
        ) : (
          <div className="phone-scan-ready">
            <div className="phone-scan-ready-icon" aria-hidden="true">
              <svg viewBox="0 0 48 48" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                <path d="M6 16V10a4 4 0 0 1 4-4h6" />
                <path d="M42 16V10a4 4 0 0 0-4-4h-6" />
                <path d="M6 32v6a4 4 0 0 0 4 4h6" />
                <path d="M42 32v6a4 4 0 0 1-4 4h-6" />
              </svg>
            </div>
            <h2 className="phone-scan-ready-title">Ready to scan</h2>
            <p className="phone-scan-ready-text">
              Tap below and choose <strong>Allow</strong> when the browser asks for camera
              access.
            </p>
            <button
              type="button"
              className="phone-scan-enable-btn"
              onClick={() => setCameraEnabled(true)}
            >
              Enable Camera &amp; Scan
            </button>
          </div>
        )
      ) : (
        <div className="phone-scan-viewport" />
      )}

      {feedback ? (
        <div className={`phone-scan-feedback${feedback.ok ? ' ok' : ''}`}>{feedback.text}</div>
      ) : null}

      <div className="phone-scan-manual-section">
        <div className="phone-scan-manual-label">Or enter a barcode manually</div>
        <form className="phone-scan-manual" onSubmit={handleManualSubmit}>
          <input
            type="text"
            inputMode="numeric"
            placeholder="Barcode number"
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            aria-label="Type a barcode manually"
          />
          <button type="submit">Send</button>
        </form>
      </div>

      <div className="phone-scan-footer">
        <div className="phone-scan-stat">
          <div className="phone-scan-stat-label">Scans sent</div>
          <div className="phone-scan-stat-value">{scansSent}</div>
        </div>
        <div className="phone-scan-stat">
          <div className="phone-scan-stat-label">Session time</div>
          <div className="phone-scan-stat-value">
            {info ? <SessionCountdown expiresAt={info.expiresAt} /> : '--:--'}
          </div>
        </div>
        <button
          type="button"
          className="ghost phone-scan-sound-btn"
          onClick={() => {
            const next = !soundOn;
            setSoundOn(next);
            saveSoundPref(next);
          }}
        >
          Sound {soundOn ? 'On' : 'Off'}
        </button>
      </div>

      <button
        type="button"
        className="ghost phone-scan-finish"
        onClick={() => setFinished(true)}
      >
        Finish session
      </button>
    </div>
  );
}

/** Owns its own 1s tick in isolation so the mm:ss text updates without re-rendering
 *  PhoneScanPage's camera feed or manual-entry input — see the comment on the expiry
 *  effect above for why that separation matters on mobile. */
function SessionCountdown({ expiresAt }: { expiresAt: string }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return <>{formatCountdown(new Date(expiresAt).getTime() - now)}</>;
}
