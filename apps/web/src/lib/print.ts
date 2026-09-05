// Receipt output helpers shared by anything that can print a completed sale.
//
// Printing loads a server-rendered document (GET /v1/sales/:id/invoice.html for
// the A4 bill, or /receipt.html for the 80mm roll) into a hidden same-page
// iframe and prints that:
// the OS print dialog opens exactly as it would for a new tab (any printer, or
// "Save as PDF"), but the cashier's screen never navigates away and no finished
// tab is left behind to close.

let printFrame: HTMLIFrameElement | null = null;

function getPrintFrame(): HTMLIFrameElement {
  if (printFrame?.isConnected) return printFrame;

  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('title', 'Receipt print frame');
  // Positioned far off-screen rather than display:none or width:0 — a zero-width
  // frame lays the document out at 0px before printing, which clips the
  // right-aligned amount columns. A real box (A4 at 96dpi, wide enough for the
  // full invoice and harmless for the narrower 80mm slip) lets it lay out
  // normally; the large negative offset keeps it invisible.
  frame.style.position = 'fixed';
  frame.style.top = '-10000px';
  frame.style.left = '-10000px';
  frame.style.width = '794px';
  frame.style.height = '1123px';
  frame.style.border = 'none';
  document.body.appendChild(frame);
  printFrame = frame;
  return frame;
}

/**
 * Prints an already-fetched receipt document. `srcdoc` keeps the frame on our
 * own origin, so the parent can reach into it and call print() directly —
 * focus() first, because some engines print the host page otherwise.
 */
export function printReceiptHtml(html: string): void {
  const frame = getPrintFrame();
  frame.onload = () => {
    const win = frame.contentWindow;
    if (!win) return;
    win.focus();
    win.print();
  };
  frame.srcdoc = html;
}

/** Saves a fetched blob to disk under `filename` via a throwaway anchor. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoked on the next tick: revoking synchronously can cancel the download
  // in some browsers before it has read the blob.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
