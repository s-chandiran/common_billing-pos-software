// Browser-local UI theme. Applied as `data-theme` on <html>; the token values
// for `indigo` and `slate` live in styles.css. `teal` is the base :root set.
export type ThemeId = 'teal' | 'indigo' | 'slate';

export const THEMES: Record<ThemeId, { label: string; description: string; swatch: string[] }> = {
  teal: {
    label: 'Classic Teal',
    description: 'The current look.',
    swatch: ['#0f766e', '#14b8a6', '#e6f4f2'],
  },
  indigo: {
    label: 'Vibrant Indigo',
    description: 'Bold indigo with a soft tinted background.',
    swatch: ['#4f46e5', '#818cf8', '#eef2ff'],
  },
  slate: {
    label: 'Neutral Slate',
    description: 'Plain grey with a calm blue accent.',
    swatch: ['#334155', '#64748b', '#f1f5f9'],
  },
};

const STORAGE_KEY = 'pos.theme';

function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(THEMES, value);
}

export function getStoredTheme(): ThemeId {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isThemeId(value) ? value : 'teal';
  } catch {
    return 'teal';
  }
}

export function applyTheme(id: ThemeId): void {
  document.documentElement.dataset.theme = id;
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // storage blocked; theme still applies for this page load
  }
}
