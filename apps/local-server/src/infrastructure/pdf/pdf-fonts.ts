import { createRequire } from 'node:module';

/**
 * Fonts for the invoice PDF.
 *
 * The 14 built-in PDF fonts (Helvetica & co.) are WinAnsi-encoded, and WinAnsi
 * has no Indian Rupee Sign. pdfkit encodes an unmapped character by its low
 * byte, so `₹` (U+20B9) printed as WinAnsi 0xB9 — a superscript one — and every
 * amount on the bill came out as `¹934.13`. The fix is an embedded TrueType
 * font that actually carries the glyph.
 *
 * Roboto ships inside pdfmake's own virtual file system (`build/vfs_fonts.js`,
 * a CJS map of filename → base64 TTF) and covers U+20B9, so no new dependency
 * and no font file in the repo is needed. The map is loaded once, lazily, so
 * the ~2 MB of base64 is only paid for by a process that actually prints.
 */

const require = createRequire(import.meta.url);

type Vfs = Record<string, string>;

/**
 * pdfmake's `TFontDictionary` types each face as a `string` (a file path),
 * because that is all the browser build supports. The Node printer hands the
 * value straight to pdfkit's `registerFont`, which takes a Buffer just as
 * happily — and a Buffer is what we have, since the TTFs live inside a base64
 * map rather than on disk. `FontDictionary` is that runtime contract; the cast
 * at the call site is the one place the two disagree.
 */
type FontDictionary = Record<string, { normal: Buffer; bold: Buffer; italics: Buffer; bolditalics: Buffer }>;

let cached: FontDictionary | null = null;

function ttf(vfs: Vfs, file: string): Buffer {
  const base64 = vfs[file];
  if (!base64) throw new Error(`pdfmake vfs is missing ${file}`);
  return Buffer.from(base64, 'base64');
}

/**
 * pdfmake font descriptor. Buffers (not file paths) are handed straight to
 * pdfkit, which embeds and subsets them.
 */
export function invoiceFonts(): FontDictionary {
  if (cached) return cached;
  const vfs = require('pdfmake/build/vfs_fonts.js') as Vfs;
  cached = {
    Roboto: {
      normal: ttf(vfs, 'Roboto-Regular.ttf'),
      bold: ttf(vfs, 'Roboto-Medium.ttf'),
      italics: ttf(vfs, 'Roboto-Italic.ttf'),
      bolditalics: ttf(vfs, 'Roboto-MediumItalic.ttf'),
    },
  };
  return cached;
}

export const INVOICE_FONT = 'Roboto';
