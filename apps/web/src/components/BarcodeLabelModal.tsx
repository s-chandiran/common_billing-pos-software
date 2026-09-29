import { useId, useState } from 'react';
import { BarcodeCanvas, type BarcodeLabelFormat } from './BarcodeCanvas.js';
import { TooltipButton } from './TooltipButton.js';

interface BarcodeLabelModalProps {
  name: string;
  value: string;
  onClose: () => void;
}

export function BarcodeLabelModal({ name, value, onClose }: BarcodeLabelModalProps) {
  const canvasId = useId();
  const [format, setFormat] = useState<BarcodeLabelFormat>('BARCODE');
  const [imageType, setImageType] = useState<'png' | 'jpg'>('png');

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
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Barcode label">
      <div className="modal">
        <div className="modal-header-row">
          <h3>Barcode label</h3>
          <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={onClose}>
            ✕
          </TooltipButton>
        </div>
        <p className="muted">{name}</p>

        <div className="qr-label-actions">
          <button
            type="button"
            className={format === 'BARCODE' ? undefined : 'ghost'}
            onClick={() => setFormat('BARCODE')}
          >
            Barcode
          </button>
          <button type="button" className={format === 'QR' ? undefined : 'ghost'} onClick={() => setFormat('QR')}>
            QR code
          </button>
        </div>

        <div className="qr-label-canvas">
          <BarcodeCanvas canvasId={canvasId} value={value} format={format} />
        </div>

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
            Download {imageType.toUpperCase()}
          </button>
        </div>
      </div>
    </div>
  );
}
