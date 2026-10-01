import { useEffect } from 'react';
import { createPortal } from 'react-dom';

interface ToastProps {
  tone: 'success' | 'error';
  message: string;
  onDismiss: () => void;
}

/** Top-right notice. Success leaves on its own. An error stays until dismissed so the
 *  operator can read it while the form underneath is still editable. */
export function Toast({ tone, message, onDismiss }: ToastProps) {
  useEffect(() => {
    if (tone !== 'success') return;
    const timer = setTimeout(onDismiss, 4000);
    return () => clearTimeout(timer);
  }, [tone, message, onDismiss]);

  return createPortal(
    <div className={`app-toast app-toast-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <span>{message}</span>
      <button type="button" className="app-toast-dismiss" onClick={onDismiss} aria-label="Dismiss">
        ✕
      </button>
    </div>,
    document.body,
  );
}
