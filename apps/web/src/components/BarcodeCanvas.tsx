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
      // margin 4 = the QR standard's quiet zone. With 1 module, a QR shown on a dark screen or
      // printed near other ink has its finder squares merge into the surroundings and phone
      // cameras can't decode it (barcodes kept working because JsBarcode adds its own margin).
      void QRCode.toCanvas(canvas, value, { width: 240, margin: 4, color: { dark: '#000000', light: '#ffffff' } });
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
