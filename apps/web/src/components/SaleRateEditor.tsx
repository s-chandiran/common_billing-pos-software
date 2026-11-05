import { useState } from 'react';
import { editSaleRate, priceLine, saleRateAboveMrp, unitFromPack, type SaleRate } from '@retail-pos/shared-utils';
import { paiseToRupeeInput, rupeeInputToPaise, sanitizeRupeeTyping } from '../lib/rupee-input.js';

/**
 * The one sale-rate editor, shared by Purchase Import Review (each invoice row) and Inventory →
 * Edit product (each batch), so setting a sale price works and reads the same on both screens and
 * agrees with what POS Checkout charges. All maths is the shared pricing engine
 * (packages/shared-utils/src/pricing.ts, docs/domain/pricing-engine.md):
 *  - the STRIP price is the stored, exact figure; the tablet price is derived from it
 *    (`unitFromPack`) for display and loose tablets;
 *  - typing per strip keeps the strip exact; typing per tablet sets strip = tablet × tablets
 *    (`editSaleRate`), so switching the unit never changes the stored price;
 *  - "Customer pays" is one strip priced like the till: GST added once, capped at the strip MRP.
 * Prices typed here are EXCLUDING GST.
 */

export type SaleRateUnit = 'STRIP' | 'TABLET';

function rupees(paise: number): string {
  return paiseToRupeeInput(paise);
}

/** Rupee box. Reads the typed text exactly (no float maths), selects on focus so typing replaces
 *  the value, and stores 0 for an empty box on blur. */
export function MoneyInput({
  paise,
  disabled,
  ariaLabel,
  onPaise,
  className,
}: {
  paise: number;
  disabled?: boolean;
  ariaLabel: string;
  onPaise: (paise: number) => void;
  className?: string;
}) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState('');

  function commit(raw: string) {
    const parsed = rupeeInputToPaise(raw);
    onPaise(Number.isFinite(parsed) ? parsed : 0);
  }

  return (
    <input
      inputMode="decimal"
      className={className}
      value={focused ? draft : rupees(Math.max(0, paise))}
      disabled={disabled}
      aria-label={ariaLabel}
      onFocus={(event) => {
        setFocused(true);
        setDraft(paise === 0 ? '' : rupees(paise));
        const input = event.currentTarget;
        window.setTimeout(() => input.select(), 0);
      }}
      onChange={(event) => {
        const typed = sanitizeRupeeTyping(event.target.value);
        setDraft(typed);
        const parsed = rupeeInputToPaise(typed);
        if (Number.isFinite(parsed)) onPaise(parsed);
      }}
      onBlur={() => {
        commit(draft);
        setFocused(false);
      }}
    />
  );
}

export function SaleRateEditor({
  stripPricePaise,
  unitsPerPack,
  unit,
  onUnitChange,
  onChange,
  gstRatePercent,
  mrpStripPaise,
  editing = true,
  disabled = false,
  idPrefix,
}: {
  /** Exact whole-strip (or whole-unit) sale price, ex-GST — the stored figure. */
  stripPricePaise: number;
  /** Tablets per strip. Null/1 = sold as one unit: no strip/tablet switch is shown. */
  unitsPerPack: number | null;
  unit: SaleRateUnit;
  onUnitChange: (unit: SaleRateUnit) => void;
  /** Called with both prices; `packExGstPaise` is the strip price to store. */
  onChange: (rate: SaleRate) => void;
  gstRatePercent?: number | null;
  /** Whole-strip MRP for the "Customer pays" preview; null/0 = no cap shown. */
  mrpStripPaise?: number | null;
  editing?: boolean;
  disabled?: boolean;
  idPrefix: string;
}) {
  const units = unitsPerPack != null && unitsPerPack > 1 ? unitsPerPack : null;
  const strip = Math.max(0, stripPricePaise || 0);
  const tablet = units ? unitFromPack(strip, units) : strip;
  const activeUnit: SaleRateUnit = units ? unit : 'STRIP';
  const shown = activeUnit === 'STRIP' ? strip : tablet;

  let customer: { totalPaise: number; capped: boolean } | null = null;
  if (gstRatePercent != null && strip > 0) {
    try {
      const priced = priceLine({
        basePaise: strip,
        gstRatePercent: Math.max(0, gstRatePercent),
        mrpCapPaise: mrpStripPaise && mrpStripPaise > 0 ? mrpStripPaise : null,
      });
      customer = { totalPaise: priced.totalPaise, capped: priced.cappedAtMrp };
    } catch {
      customer = null;
    }
  }

  function handlePaise(paise: number) {
    try {
      onChange(editSaleRate({ unit: activeUnit, valuePaise: Math.max(0, paise), unitsPerPack: units }));
    } catch {
      /* a half-typed value never throws into render */
    }
  }

  return (
    <div className="sale-rate-editor">
      {editing ? (
        <div className="sale-rate-editor-input">
          <span className="sale-rate-editor-currency" aria-hidden="true">
            ₹
          </span>
          <MoneyInput
            paise={shown}
            disabled={disabled}
            ariaLabel={units ? `Sale rate per ${activeUnit === 'STRIP' ? 'strip' : 'tablet'}, excluding GST` : 'Sale rate, excluding GST'}
            onPaise={handlePaise}
          />
        </div>
      ) : (
        <strong className="sale-rate-editor-value">₹{rupees(shown)}</strong>
      )}
      {units ? (
        editing ? (
          <div className="unit-toggle" role="group" aria-label="Sale rate is per">
            {(['STRIP', 'TABLET'] as const).map((option) => (
              <button
                key={option}
                id={`${idPrefix}-${option.toLowerCase()}`}
                type="button"
                className={activeUnit === option ? 'active' : undefined}
                aria-pressed={activeUnit === option}
                disabled={disabled}
                onClick={() => onUnitChange(option)}
              >
                per {option === 'STRIP' ? 'strip' : 'tablet'}
              </button>
            ))}
          </div>
        ) : (
          <div className="muted">per {activeUnit === 'STRIP' ? 'strip' : 'tablet'}</div>
        )
      ) : (
        <div className="muted">per unit</div>
      )}
      {units ? (
        <div className="muted">
          {activeUnit === 'STRIP'
            ? `₹${rupees(tablet)} / tablet (${units} per strip)`
            : `₹${rupees(strip)} / strip of ${units}`}
        </div>
      ) : null}
      {saleRateAboveMrp(strip, mrpStripPaise) ? (
        <div className="field-error" role="alert">
          Sale rate is above MRP (₹{rupees(mrpStripPaise ?? 0)} per {units ? 'strip' : 'unit'}). Lower it to save.
        </div>
      ) : customer ? (
        <div className={customer.capped ? 'sale-rate-editor-customer capped' : 'sale-rate-editor-customer'}>
          Customer pays ₹{rupees(customer.totalPaise)} / {units ? 'strip' : 'unit'} incl. GST
          {customer.capped ? ' — capped at MRP' : ''}
        </div>
      ) : null}
    </div>
  );
}
