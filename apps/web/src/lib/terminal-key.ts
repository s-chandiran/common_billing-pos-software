/** The device key that identifies this browser installation as a registered POS terminal.
 *  It is a licence credential for a browser/device installation, not hardware DRM, and it is
 *  deliberately in localStorage (survives logout — the terminal outlives any one user's session).
 *  Every access is wrapped: storage can throw (private window, blocked site data). */
const KEY = 'pos.terminalKey';

export function getTerminalKey(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveTerminalKey(key: string): void {
  try {
    localStorage.setItem(KEY, key);
  } catch {
    /* page still works for this tab; the terminal will need re-registering next visit */
  }
}

export function clearTerminalKey(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}
