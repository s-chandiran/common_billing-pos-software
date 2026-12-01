import { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { TooltipButton } from './TooltipButton.js';

interface CameraScannerModalProps {
  onScan: (code: string) => void;
  onClose: () => void;
  /** Keep decoding after a hit instead of stopping the camera — used by the phone-facing
   *  scan page, which relays every code rather than capturing just one. A short per-code
   *  debounce avoids re-firing the same barcode held in frame across several decodes. */
  continuous?: boolean;
  /** 'modal' (default): the usual overlay+card dialog. 'embedded': just the viewport and
   *  status text, no overlay/card/header — for PhoneScanPage.tsx, which supplies its own
   *  full-screen chrome around the same camera logic rather than duplicating it. */
  variant?: 'modal' | 'embedded';
}

const REPEAT_DEBOUNCE_MS = 1500;
const NATIVE_SCAN_INTERVAL_MS = 120;

/** Only the formats this app prints or meets on packs. Listing them keeps zxing from running
 *  every 1D reader (with TRY_HARDER rotations) on every frame before it tries QR. */
const ZXING_FORMATS = [
  BarcodeFormat.QR_CODE,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.DATA_MATRIX,
];
const NATIVE_FORMATS = ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'data_matrix'];

interface NativeDetector {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}
interface NativeDetectorCtor {
  new (options: { formats: string[] }): NativeDetector;
  getSupportedFormats(): Promise<string[]>;
}

/** The browser's built-in BarcodeDetector (Chrome on Android, among others). It reads QR codes
 *  from a phone camera far more reliably than zxing-js — QR codes filmed off a screen in
 *  particular — so it is preferred whenever it supports QR. Null means "use zxing". */
async function createNativeDetector(): Promise<NativeDetector | null> {
  const Ctor = (window as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const supported = await Ctor.getSupportedFormats();
    const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
    if (!formats.includes('qr_code')) return null;
    return new Ctor({ formats });
  } catch {
    return null;
  }
}

type ScannerStatus = 'starting' | 'scanning' | 'error';

function describeCameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera access was denied. Allow camera permission in the browser and try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera was found on this device.';
  }
  return 'Could not start the camera. Try again or use the barcode input instead.';
}

export function CameraScannerModal({
  onScan,
  onClose,
  continuous = false,
  variant = 'modal',
}: CameraScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const [status, setStatus] = useState<ScannerStatus>('starting');
  const [message, setMessage] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const lastScanRef = useRef<{ code: string; at: number } | null>(null);

  useEffect(() => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setStatus('error');
      setMessage(
        'Camera scanning needs a secure connection (HTTPS or localhost). Use the barcode input instead.',
      );
      return;
    }

    let cancelled = false;
    const hints = new Map();
    hints.set(DecodeHintType.TRY_HARDER, true);
    hints.set(DecodeHintType.POSSIBLE_FORMATS, ZXING_FORMATS);
    const reader = new BrowserMultiFormatReader(hints);

    function handleText(text: string) {
      if (cancelled) return;
      if (!continuous) {
        controlsRef.current?.stop();
        onScan(text);
        return;
      }
      const last = lastScanRef.current;
      const now = Date.now();
      if (last && last.code === text && now - last.at < REPEAT_DEBOUNCE_MS) {
        return;
      }
      lastScanRef.current = { code: text, at: now };
      onScan(text);
    }

    /** Own stream + a detect() loop on the browser's BarcodeDetector. */
    async function startNative(detector: NativeDetector, constraints: MediaStreamConstraints) {
      const video = videoRef.current;
      if (!video) return;
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const controls = {
        stop: () => {
          stopped = true;
          if (timer) clearTimeout(timer);
          stream.getTracks().forEach((track) => track.stop());
          if (video.srcObject === stream) video.srcObject = null;
        },
      };
      if (cancelled) {
        controls.stop();
        return;
      }
      controlsRef.current = controls;
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      if (cancelled) return;
      setStatus('scanning');

      const tick = async () => {
        if (stopped) return;
        if (video.readyState >= 2) {
          try {
            const codes = await detector.detect(video);
            const text = codes.find((c) => c.rawValue)?.rawValue;
            if (text && !stopped) handleText(text);
          } catch {
            // A frame the detector can't read is expected; keep looping.
          }
        }
        if (!stopped) timer = setTimeout(() => void tick(), NATIVE_SCAN_INTERVAL_MS);
      };
      void tick();
    }

    async function startZxing(constraints: MediaStreamConstraints) {
      const video = videoRef.current;
      if (!video) return;
      const controls = await reader.decodeFromConstraints(constraints, video, (result) => {
        if (cancelled) return;
        // A frame reaching this callback (hit or miss) proves the camera is live — flip out of
        // 'starting' here rather than waiting on the outer await below, which can resolve after
        // the first few frames (or a successful decode) have already gone through.
        setStatus((current) => (current === 'starting' ? 'scanning' : current));
        // Per-frame decode misses arrive as an error with no result; they're expected.
        if (result) handleText(result.getText());
      });
      if (cancelled) {
        controls.stop();
        return;
      }
      controlsRef.current = controls;
      setStatus('scanning');
    }

    let nativeDetector: NativeDetector | null = null;
    async function start(constraints: MediaStreamConstraints) {
      if (nativeDetector) return startNative(nativeDetector, constraints);
      return startZxing(constraints);
    }

    setStatus('starting');
    setMessage(null);
    createNativeDetector()
      .then((detector) => {
        nativeDetector = detector;
        return start({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
      })
      .catch(
      (err) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === 'OverconstrainedError') {
          start({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } } }).catch((fallbackErr) => {
            if (cancelled) return;
            setStatus('error');
            setMessage(describeCameraError(fallbackErr));
          });
          return;
        }
        setStatus('error');
        setMessage(describeCameraError(err));
      },
    );

    return () => {
      cancelled = true;
      controlsRef.current?.stop();
      controlsRef.current = null;
    };
  }, [onScan, retryNonce, continuous]);

  const body = (
    <>
      <div className={variant === 'embedded' ? 'phone-scan-viewport' : 'camera-scanner-viewport'}>
        <video ref={videoRef} muted playsInline />
        {variant === 'embedded' && status === 'scanning' ? (
          <div className="phone-scan-frame" aria-hidden="true">
            <span className="corner tl" />
            <span className="corner tr" />
            <span className="corner bl" />
            <span className="corner br" />
            <span className="scan-line" />
          </div>
        ) : null}
      </div>
      {status === 'starting' ? <p className="muted">Starting camera…</p> : null}
      {status === 'error' && message ? (
        <>
          <p className="error">{message}</p>
          <div className="receipt-actions">
            <button type="button" className="ghost" onClick={() => setRetryNonce((n) => n + 1)}>
              Try again
            </button>
            {variant === 'modal' ? (
              <button type="button" onClick={onClose}>
                Close
              </button>
            ) : null}
          </div>
        </>
      ) : variant === 'modal' ? (
        <p className="muted">Point the camera at a barcode or QR code.</p>
      ) : null}
    </>
  );

  if (variant === 'embedded') {
    return body;
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Scan with camera">
      <div className="modal">
        <div className="modal-header-row">
          <h3>Scan with camera</h3>
          <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={onClose}>
            ✕
          </TooltipButton>
        </div>
        {body}
      </div>
    </div>
  );
}
