import { describe, expect, it } from 'vitest';
import { parseImportText } from './product-import.js';

describe('parseImportText', () => {
  it('parses a JSON array of pharmacy lines', () => {
    const lines = parseImportText(`[
      {"name":"Paracetamol 500mg","batchNumber":"PCM-001","expiryDate":"2028-06-30","mrp":25,"saleRate":18.5,"quantity":100}
    ]`);
    expect(lines).toEqual([
      {
        name: 'Paracetamol 500mg',
        batchNumber: 'PCM-001',
        expiryDate: '2028-06-30',
        mrp: 25,
        saleRate: 18.5,
        quantity: 100,
      },
    ]);
  });

  it('parses CSV with a header row', () => {
    const lines = parseImportText(
      'name,batchNumber,expiryDate,mrp,saleRate,quantity\nCetirizine 10mg,CET-1,2027-12-30,17.66,2.77,50',
    );
    expect(lines[0]?.name).toBe('Cetirizine 10mg');
    expect(lines[0]?.quantity).toBe(50);
  });

  it('keeps units per pack and ignores it when omitted', () => {
    const withPack = parseImportText(`[
      {"name":"SWASACE","batchNumber":"B1","expiryDate":"2028-08-30","mrp":53,"saleRate":12,"sellingPrice":30,"quantity":200,"unitsPerPack":20}
    ]`);
    expect(withPack[0]?.unitsPerPack).toBe(20);
    const without = parseImportText(`[
      {"name":"SWASACE","batchNumber":"B1","expiryDate":"2028-08-30","mrp":53,"saleRate":12,"quantity":200}
    ]`);
    expect(without[0]?.unitsPerPack).toBeUndefined();
  });

  it('keeps HSN, pack and GST from JSON', () => {
    const lines = parseImportText(`[
      {"name":"Amlodipine 5mg","batchNumber":"A1","expiryDate":"2028-05-31","mrp":53.65,"saleRate":5.9,"quantity":30,"hsnCode":"300490","packSize":"10x10","gstRatePercent":12}
    ]`);
    expect(lines[0]).toMatchObject({
      hsnCode: '300490',
      packSize: '10x10',
      gstRatePercent: 12,
    });
  });

  it('parses a purchase-invoice table pasted as text', () => {
    const lines = parseImportText(`
S.No Particulars HSN Pack Batch Exp Qty MRP Rate GST Amount
1 Amlodipine 5 mg Tabs 300490 10x10 169AM13 05/28 30 53.65 5.90 12 177.00
`);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      name: 'Amlodipine 5 mg Tabs',
      hsnCode: '300490',
      packSize: '10x10',
      batchNumber: '169AM13',
      quantity: 30,
      gstRatePercent: 12,
    });
  });

  it('rejects a raw PDF pasted as text', () => {
    expect(() => parseImportText('%PDF-1.4\n1 0 obj')).toThrow(/raw PDF/);
  });

  it('rejects a bad expiry date', () => {
    expect(() =>
      parseImportText(
        '[{"name":"X","batchNumber":"B1","expiryDate":"30-06-2028","mrp":10,"saleRate":8,"quantity":1}]',
      ),
    ).toThrow(/expiryDate/);
  });
});
