/** Counter keyboard shortcuts. One source of truth for both the window key handler and the
 *  hint row, so the printed hints can never drift from what the keys actually do.
 *
 *  Only browser-safe function keys are used. Chrome claims F1 (help), F3 (find), F5 (reload),
 *  F6 (address bar), F10 (menu), F11 (fullscreen) and F12 (devtools) before the page sees them,
 *  and preventDefault does not reliably reclaim them — so none of those are bound. */

export type ShortcutAction = 'charge' | 'park' | 'parkedList' | 'clear' | 'focusScan';

export interface PosShortcut {
  key: string;
  action: ShortcutAction;
  label: string;
}

export const POS_SHORTCUTS: readonly PosShortcut[] = [
  { key: 'F2', action: 'charge', label: 'Charge' },
  { key: 'F4', action: 'park', label: 'Park' },
  { key: 'F7', action: 'parkedList', label: 'Parked' },
  { key: 'F8', action: 'clear', label: 'Clear' },
  { key: 'F9', action: 'focusScan', label: 'Scan' },
];

export function shortcutFor(key: string): PosShortcut | undefined {
  return POS_SHORTCUTS.find((shortcut) => shortcut.key === key);
}

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** True when the event target is somewhere the cashier is typing. Used to leave Escape to the
 *  field that owns it — the function keys deliberately stay live while typing, which is the
 *  whole point of a counter shortcut. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false;
  const element = target as Partial<HTMLElement>;
  if (typeof element.tagName !== 'string') return false;
  if (TYPING_TAGS.has(element.tagName.toUpperCase())) return true;
  return element.isContentEditable === true;
}
