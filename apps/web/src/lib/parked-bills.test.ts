import { beforeEach, describe, expect, it } from 'vitest';
import {
  addParked,
  findParked,
  loadParkedBills,
  nextParkedNumber,
  removeParked,
  saveParkedBills,
  type ParkedBill,
} from './parked-bills.js';

/** Vitest runs these in the Node environment (no jsdom configured), so provide the smallest
 *  sessionStorage that `parked-bills.ts` uses rather than pulling in a DOM dependency. */
function installSessionStorage(): void {
  const data = new Map<string, string>();
  const stub: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'> = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, String(value)),
    removeItem: (key) => void data.delete(key),
    clear: () => data.clear(),
  };
  Object.defineProperty(globalThis, 'sessionStorage', { value: stub, configurable: true });
}

function bill(id: string, number: number, overrides: Partial<ParkedBill> = {}): ParkedBill {
  return {
    id,
    number,
    parkedAt: '2026-09-18T10:42:00.000Z',
    lines: [
      {
        productId: 'p1',
        name: 'Amlodipine 5 mg',
        unitPricePaise: 1850,
        quantity: 2,
        gstRatePercent: 5,
        batchNumber: 'T2604092',
        expiryDate: '2028-03-30',
        mrpPaise: 1850,
        availableQuantity: 10,
        unitsPerPack: null,
        unitMode: 'TABLET',
        stripPricePaise: null,
        tabletPricePaise: null,
        discountPercent: 0,
      },
    ],
    paymentMethod: 'CASH',
    doctorName: '',
    customerName: '',
    customerPhone: '',
    customerAge: '',
    customerAddress: '',
    billDiscountPaise: 0,
    remark: '',
    addOnParent: null,
    reorderSource: null,
    ...overrides,
  };
}

describe('parked bill helpers', () => {

  it('adds and removes without touching the other bills', () => {
    let bills = addParked([], bill('a', 101));
    bills = addParked(bills, bill('b', 102));
    bills = addParked(bills, bill('c', 103));
    expect(bills).toHaveLength(3);

    bills = removeParked(bills, 'b');
    expect(bills.map((b) => b.id)).toEqual(['a', 'c']);
    expect(findParked(bills, 'b')).toBeUndefined();
    expect(findParked(bills, 'c')?.number).toBe(103);
  });

  it('numbers bills sequentially for display, starting at 101', () => {
    expect(nextParkedNumber([])).toBe(101);
    const bills = [bill('a', 101), bill('b', 102)];
    expect(nextParkedNumber(bills)).toBe(103);
    // Display-only: the number may be reused after the highest bill is removed.
    expect(nextParkedNumber(removeParked(bills, 'b'))).toBe(102);
  });
});

describe('parked bill storage', () => {
  beforeEach(() => {
    installSessionStorage();
  });

  it('round-trips an add-on link and drops a malformed one', () => {
    const linked = bill('a', 101, { addOnParent: { saleId: 's-1', invoiceNumber: 'INV-20261111-001', customerId: 'c-1' } });
    saveParkedBills('user-addon', [linked]);
    expect(loadParkedBills('user-addon')[0]?.addOnParent).toEqual({ saleId: 's-1', invoiceNumber: 'INV-20261111-001', customerId: 'c-1' });

    sessionStorage.setItem('pos.parkedBills.user-addon', JSON.stringify([{ ...linked, addOnParent: { saleId: 5 } }]));
    expect(loadParkedBills('user-addon')[0]?.addOnParent).toBeNull();
  });

  it('round-trips a reorder source and treats a missing one as null', () => {
    const linked = bill('a', 101, { reorderSource: { saleId: 's-2', invoiceNumber: 'INV-20261012-004' } });
    saveParkedBills('user-reorder', [linked]);
    expect(loadParkedBills('user-reorder')[0]?.reorderSource).toEqual({ saleId: 's-2', invoiceNumber: 'INV-20261012-004' });

    const { reorderSource: _dropped, ...legacy } = linked;
    sessionStorage.setItem('pos.parkedBills.user-reorder', JSON.stringify([legacy]));
    expect(loadParkedBills('user-reorder')[0]?.reorderSource).toBeNull();
  });

  it('round-trips cart lines, payment method and customer fields', () => {
    const original = bill('a', 101, {
      paymentMethod: 'UPI',
      doctorName: 'Dr. Rao',
      customerName: 'John',
      customerPhone: '9876543210',
      customerAge: '42',
      customerAddress: '12 Main Street',
    });
    saveParkedBills('user-1', [original]);
    expect(loadParkedBills('user-1')).toEqual([original]);
  });

  it('keeps each user’s bills separate', () => {
    saveParkedBills('user-1', [bill('a', 101)]);
    expect(loadParkedBills('user-2')).toEqual([]);
  });

  it('returns an empty list for corrupt or unexpected stored data', () => {
    sessionStorage.setItem('pos.parkedBills.user-1', '{not json');
    expect(loadParkedBills('user-1')).toEqual([]);

    sessionStorage.setItem('pos.parkedBills.user-1', '{"bills":[]}');
    expect(loadParkedBills('user-1')).toEqual([]);
  });

  it('drops records of the wrong shape instead of throwing', () => {
    sessionStorage.setItem(
      'pos.parkedBills.user-1',
      JSON.stringify([bill('a', 101), { id: 'b' }, null, { ...bill('c', 103), paymentMethod: 'CHEQUE' }]),
    );
    const loaded = loadParkedBills('user-1');
    expect(loaded.map((b) => b.id)).toEqual(['a']);
  });

  it('fills in missing optional text fields', () => {
    const {
      doctorName: _d,
      customerName: _n,
      customerPhone: _p,
      customerAge: _a,
      customerAddress: _addr,
      ...partial
    } = bill('a', 101);
    sessionStorage.setItem('pos.parkedBills.user-1', JSON.stringify([partial]));
    const [loaded] = loadParkedBills('user-1');
    expect(loaded?.doctorName).toBe('');
    expect(loaded?.customerName).toBe('');
    expect(loaded?.customerPhone).toBe('');
    expect(loaded?.customerAge).toBe('');
    expect(loaded?.customerAddress).toBe('');
  });
});
