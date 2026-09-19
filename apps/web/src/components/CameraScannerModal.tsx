import { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { DecodeHintType } from '@zxing/library';

interface CameraScannerModalProps {
  onScan: (code: string) => void;
  onClose: () => void;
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

export function CameraScannerModal({ onScan, onClose }: CameraScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const [status, setStatus] = useState<ScannerStatus>('starting');
  const [message, setMessage] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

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
    const reader = new BrowserMultiFormatReader(hints);

    async function start(constraints: MediaStreamConstraints) {
      const video = videoRef.current;
      if (!video) return;
      const controls = await reader.decodeFromConstraints(constraints, video, (result, err) => {
        if (cancelled) return;
        if (result) {
          controlsRef.current?.stop();
          onScan(result.getText());
          return;
        }
        if (err && err.name !== 'NotFoundException') {
          // Per-frame decode misses are expected; only surface unexpected errors.
        }
      });
      if (cancelled) {
        controls.stop();
        return;
      }
      controlsRef.current = controls;
      setStatus('scanning');
    }

    setStatus('starting');
    setMessage(null);
    start({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } }).catch(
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
  }, [onScan, retryNonce]);

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Scan with camera">
      <div className="modal">
        <div className="modal-header-row">
          <h3>Scan with camera</h3>
          <button type="button" className="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="camera-scanner-viewport">
          <video ref={videoRef} muted playsInline />
        </div>
        {status === 'starting' ? <p className="muted">Starting camera…</p> : null}
        {status === 'error' && message ? (
          <>
            <p className="error">{message}</p>
            <div className="receipt-actions">
              <button type="button" className="ghost" onClick={() => setRetryNonce((n) => n + 1)}>
                Try again
              </button>
              <button type="button" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : (
          <p className="muted">Point the camera at a barcode or QR code.</p>
        )}
      </div>
    </div>
  );
}
