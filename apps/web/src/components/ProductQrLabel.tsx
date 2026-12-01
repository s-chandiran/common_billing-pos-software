import { useEffect, useId, useState } from 'react';
import QRCode from 'qrcode';

interface ProductQrLabelProps {
  value: string;
  name: string;
}

export function ProductQrLabel({ value, name }: ProductQrLabelProps) {
  const canvasId = useId();
  const [imageType, setImageType] = useState<'png' | 'jpg'>('png');

  useEffect(() => {
    const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
    if (!canvas || !value) return;
    // margin 4 = the QR standard's quiet zone; see BarcodeCanvas.tsx for why 1 failed to scan.
    void QRCode.toCanvas(canvas, value, { width: 200, margin: 4, color: { dark: '#000000', light: '#ffffff' } });
  }, [canvasId, value]);

  function download() {
    const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
    if (!canvas) return;
    const link = document.createElement('a');
    const safeName = name.replace(/[^\w.-]+/g, '-').slice(0, 40);
    if (imageType === 'jpg') {
      const flat = document.createElement('canvas');
      flat.width = canvas.width;
      flat.height = canvas.height;
      const ctx = flat.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, flat.width, flat.height);
      ctx.drawImage(canvas, 0, 0);
      link.download = `${safeName}-${value}.jpg`;
      link.href = flat.toDataURL('image/jpeg', 0.95);
    } else {
      link.download = `${safeName}-${value}.png`;
      link.href = canvas.toDataURL('image/png');
    }
    link.click();
  }

  return (
    <article className="qr-label">
      <p className="qr-label-name">{name}</p>
      <div className="qr-label-canvas">
        <canvas id={canvasId} />
      </div>
      <p className="qr-label-code">{value}</p>
      <div className="qr-label-actions">
        <label>
          <input
            type="radio"
            name={`${canvasId}-type`}
            checked={imageType === 'png'}
            onChange={() => setImageType('png')}
          />
          PNG
        </label>
        <label>
          <input
            type="radio"
            name={`${canvasId}-type`}
            checked={imageType === 'jpg'}
            onChange={() => setImageType('jpg')}
          />
          JPG
        </label>
        <button type="button" className="ghost" onClick={download}>
          Download
        </button>
      </div>
    </article>
  );
}
