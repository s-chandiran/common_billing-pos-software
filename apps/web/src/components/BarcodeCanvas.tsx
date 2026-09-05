import { useEffect } from 'react';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';

export type BarcodeLabelFormat = 'BARCODE' | 'QR';

interface BarcodeCanvasProps {
  value: string;
  format: BarcodeLabelFormat;
  canvasId: string;
}

const EAN13_PATTERN = /^\d{12,13}$/;

export function BarcodeCanvas({ value, format, canvasId }: BarcodeCanvasProps) {
  useEffect(() => {
    const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
    if (!canvas || !value) return;

    if (format === 'QR') {
      void QRCode.toCanvas(canvas, value, { width: 220, margin: 1, color: { dark: '#102a43', light: '#ffffff' } });
      return;
    }

    try {
      JsBarcode(canvas, value, {
        format: EAN13_PATTERN.test(value) ? 'EAN13' : 'CODE128',
        width: 2,
        height: 100,
        displayValue: true,
      });
    } catch {
      JsBarcode(canvas, value, { format: 'CODE128', width: 2, height: 100, displayValue: true });
    }
  }, [canvasId, value, format]);

  return <canvas id={canvasId} />;
}
