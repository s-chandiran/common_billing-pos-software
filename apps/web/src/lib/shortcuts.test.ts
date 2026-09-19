import { describe, expect, it } from 'vitest';
import { isTypingTarget, POS_SHORTCUTS, shortcutFor } from './shortcuts.js';

/** Minimal stand-ins for DOM nodes — these tests run in the Node environment, where
 *  HTMLElement doesn't exist, so only the two fields `isTypingTarget` reads are provided. */
function element(tagName: string, isContentEditable = false): EventTarget {
  return { tagName, isContentEditable } as unknown as EventTarget;
}

describe('isTypingTarget', () => {
  it('is true for fields the cashier types into', () => {
    expect(isTypingTarget(element('INPUT'))).toBe(true);
    expect(isTypingTarget(element('TEXTAREA'))).toBe(true);
    expect(isTypingTarget(element('SELECT'))).toBe(true);
    expect(isTypingTarget(element('input'))).toBe(true);
    expect(isTypingTarget(element('DIV', true))).toBe(true);
  });

  it('is false for everything else', () => {
    expect(isTypingTarget(element('DIV'))).toBe(false);
    expect(isTypingTarget(element('BUTTON'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({} as EventTarget)).toBe(false);
  });
});

describe('POS_SHORTCUTS', () => {
  it('binds only browser-safe function keys', () => {
    const reserved = ['F1', 'F3', 'F5', 'F6', 'F10', 'F11', 'F12'];
    for (const shortcut of POS_SHORTCUTS) {
      expect(reserved).not.toContain(shortcut.key);
    }
  });

  it('maps each key exactly once', () => {
    const keys = POS_SHORTCUTS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(shortcutFor('F2')?.action).toBe('charge');
    expect(shortcutFor('F1')).toBeUndefined();
  });
});
