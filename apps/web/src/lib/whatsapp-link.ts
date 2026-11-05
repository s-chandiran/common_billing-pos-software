/**
 * Click-to-chat helpers for the manual refill reminder. Nothing here sends anything: it only
 * builds a `https://wa.me/<digits>?text=<encoded>` link that opens WhatsApp with the message
 * pre-filled, and staff press Send themselves.
 */

/** Replaces `{name}`, `{medicines}` and `{shop}`; an unknown placeholder is left untouched. */
export function fillTemplate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
}

/**
 * `phone` must be E.164 (`+919876543210`, as the server returns it). Throws on anything else
 * rather than building a link that opens the wrong chat or nothing at all.
 */
export function waLink(phone: string, text: string): string {
  const trimmed = phone.trim();
  if (!/^\+[1-9]\d{7,14}$/.test(trimmed)) {
    throw new Error('Phone number is not a valid international number.');
  }
  return `https://wa.me/${trimmed.slice(1)}?text=${encodeURIComponent(text)}`;
}

/** True when `waLink()` would accept the number; used to disable a row instead of throwing. */
export function isWaPhone(phone: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(phone.trim());
}
