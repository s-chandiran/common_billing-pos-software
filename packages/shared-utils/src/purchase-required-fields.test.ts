import { describe, expect, it } from 'vitest';
import { missingRequiredFields, missingRequiredFieldsRaw } from './purchase-required-fields.js';

const complete = {
  productName: 'PARACETAMOL',
  hsnCode: '30049099',
  batchNo: 'B1',
  expDate: '2027-08-31',
  quantity: '10',
  mrp: '32.50',
  purchaseRate: '22',
  cgstPercent: '6',
  sgstPercent: '6',
};

describe('missingRequiredFieldsRaw', () => {
  it('reports nothing for a complete row', () => {
    expect(missingRequiredFieldsRaw(complete)).toEqual([]);
  });

  it('treats an explicit 0% GST as provided but a blank one as missing', () => {
    expect(missingRequiredFieldsRaw({ ...complete, cgstPercent: '0', sgstPercent: '0' })).toEqual([]);
    expect(missingRequiredFieldsRaw({ ...complete, cgstPercent: '', sgstPercent: '' })).toEqual(['gstRate']);
    expect(missingRequiredFieldsRaw({ ...complete, cgstPercent: '', sgstPercent: '', igstPercent: '12' })).toEqual([]);
    expect(missingRequiredFieldsRaw({ ...complete, cgstPercent: '', sgstPercent: '', gstPercent: '5' })).toEqual([]);
  });

  it('reports every missing field, including placeholders', () => {
    expect(
      missingRequiredFieldsRaw({ ...complete, productName: ' ', hsnCode: '', batchNo: 'Unknown', expDate: '', mrp: '0' }),
    ).toEqual(['productName', 'hsnCode', 'batchNo', 'expDate', 'mrp']);
  });
});

describe('missingRequiredFields', () => {
  it('flags a blank HSN on a reviewed line', () => {
    expect(
      missingRequiredFields({
        productName: 'X',
        hsnCode: null,
        batchNo: 'B1',
        expDate: '2027-08-31',
        quantity: 1,
        mrpPaise: 100,
        purchaseCostPaise: 50,
      }),
    ).toEqual(['hsnCode']);
  });
});
