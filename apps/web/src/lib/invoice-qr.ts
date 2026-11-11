/**
 * Best-effort QR read from a supplier invoice PDF (docs/domain/purchase-qr-import.md).
 *
 * Runs in the browser so the API needs no native PDF-rendering dependency. The result is only a
 * hint sent along with the upload: this function never throws, and any failure means "no QR".
 * pdfjs-dist is imported lazily so the POS bundle never pays for it.
 */

const MAX_PAGES = 2;
/** Render scales tried per page, most likely first. 3x = 288 dpi, enough for a dense e-invoice QR. */
const RENDER_SCALES = [3, 2, 4, 1.5, 3.5, 2.5, 5];
const MAX_CANVAS_SIDE = 5000;
const TIMEOUT_MS = 15000;

async function readFirstQr(file: File): Promise<string | null> {
  const [pdfjs, workerModule, zxing, zxingLib] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    import('@zxing/browser'),
    import('@zxing/library'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;

  const hints = new Map();
  hints.set(zxingLib.DecodeHintType.TRY_HARDER, true);
  hints.set(zxingLib.DecodeHintType.POSSIBLE_FORMATS, [zxingLib.BarcodeFormat.QR_CODE]);
  const reader = new zxing.BrowserQRCodeReader(hints);

  // The file is supplier-controlled, so keep PDF.js's font-eval path off (defence in depth).
  const document = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false,
  }).promise;
  try {
    const pages = Math.min(document.numPages, MAX_PAGES);
    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const maxScale = MAX_CANVAS_SIDE / Math.max(base.width, base.height);
      // The embedded QR is scaled without smoothing, so whether a given scale decodes depends on how
      // the module edges alias. A short sweep reads what a single scale misses.
      for (const wanted of RENDER_SCALES) {
        const viewport = page.getViewport({ scale: Math.min(wanted, maxScale) });
        const canvas = window.document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) continue;
        // PDF.js draws on a transparent canvas and the reader treats transparent pixels as black,
        // so without a white backing the whole page reads as solid black and no QR is ever found.
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: context, viewport }).promise;
        try {
          return reader.decodeFromCanvas(canvas).getText();
        } catch {
          // Not readable at this scale — try the next one.
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      }
    }
    return null;
  } finally {
    void document.destroy();
  }
}

/** Raw QR text from a PDF invoice, or null (non-PDF, no QR, unreadable, or too slow). */
export async function readInvoiceQr(file: File): Promise<string | null> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (!isPdf) return null;
  try {
    return await Promise.race([
      readFirstQr(file),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), TIMEOUT_MS)),
    ]);
  } catch (err) {
    // Never surfaced to the user (the import carries on without a QR) but visible when debugging.
    console.debug('Invoice QR could not be read', err);
    return null;
  }
}
