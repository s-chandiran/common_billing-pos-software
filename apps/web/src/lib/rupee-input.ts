/** "82.35" → 8235. Reads the typed text, so a float never turns 82.35 into another amount.
 *  "82.4" is 8240. Empty or extra junk is NaN. */
export function rupeeInputToPaise(raw: string): number {
  const match = raw.trim().match(/^(\d+)(?:\.(\d{0,2}))?$/);
  if (!match) return NaN;
  const whole = Number(match[1]);
  const frac = (match[2] ?? '').padEnd(2, '0');
  return whole * 100 + Number(frac);
}

/** 8235 → "82.35", 8240 → "82.40". Always two decimal places. */
export function paiseToRupeeInput(paise: number): string {
  const rounded = Math.round(paise);
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  return `${sign}${Math.floor(abs / 100)}.${(abs % 100).toString().padStart(2, '0')}`;
}

/** Digits and one dot, at most two decimal places, while the field is being typed. */
export function sanitizeRupeeTyping(raw: string): string {
  const cleaned = raw.replace(/[^\d.]/g, '');
  const dot = cleaned.indexOf('.');
  if (dot === -1) return cleaned;
  const whole = cleaned.slice(0, dot);
  const frac = cleaned.slice(dot + 1).replace(/\./g, '').slice(0, 2);
  return `${whole}.${frac}`;
}

/** "82.4" → "82.40". "82.35" stays "82.35". Empty stays empty. */
export function formatRupeeInput(raw: string): string {
  if (!raw.trim()) return '';
  const paise = rupeeInputToPaise(raw);
  return Number.isFinite(paise) ? paiseToRupeeInput(paise) : raw.trim();
}

export function rupeePaiseOrZero(raw: string): number {
  const paise = rupeeInputToPaise(raw);
  return Number.isFinite(paise) ? paise : 0;
}
