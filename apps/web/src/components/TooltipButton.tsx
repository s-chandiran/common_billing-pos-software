import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface TooltipButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Short label shown above the button on hover and keyboard focus. */
  tooltip: string;
  children: ReactNode;
}

interface Tip {
  top: number;
  left: number;
  placement: 'above' | 'below';
}

function placeTip(rect: DOMRect): Tip {
  const left = Math.min(window.innerWidth - 12, Math.max(12, rect.left + rect.width / 2));
  const above = rect.top >= 36;
  return {
    top: above ? rect.top - 8 : rect.bottom + 8,
    left,
    placement: above ? 'above' : 'below',
  };
}

/**
 * A button that shows its purpose immediately on hover or focus.
 * The tip is portaled to `document.body` so a scrolling table cannot clip it.
 */
export function TooltipButton({
  tooltip,
  children,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  'aria-label': ariaLabel,
  ...rest
}: TooltipButtonProps) {
  const [tip, setTip] = useState<Tip | null>(null);

  function show(target: HTMLButtonElement) {
    setTip(placeTip(target.getBoundingClientRect()));
  }

  return (
    <>
      <button
        {...rest}
        aria-label={ariaLabel ?? tooltip}
        onMouseEnter={(event) => {
          show(event.currentTarget);
          onMouseEnter?.(event);
        }}
        onMouseLeave={(event) => {
          setTip(null);
          onMouseLeave?.(event);
        }}
        onFocus={(event) => {
          show(event.currentTarget);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setTip(null);
          onBlur?.(event);
        }}
      >
        {children}
      </button>
      {tip
        ? createPortal(
            <span
              className={`icon-tooltip${tip.placement === 'below' ? ' below' : ''}`}
              style={{ top: tip.top, left: tip.left }}
              role="tooltip"
            >
              {tooltip}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}
