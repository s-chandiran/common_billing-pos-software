/**
 * Column layout for CSV / Excel purchase invoices. The parsers, the downloadable samples and the
 * documentation all read this one list, so a header can never drift between them.
 *
 * One row per medicine. The supplier/bill columns repeat on every row; the first non-blank value
 * in the column is used. A file may leave any of them out — the Review screen asks for what is
 * missing (see docs/screens/purchase-import-review.md).
 */

export type InvoiceColumnKey =
  | 'sNo'
  | 'supplierName'
  | 'supplierGst'
  | 'buyerGst'
  | 'billNo'
  | 'billDate'
  | 'productName'
  | 'hsnCode'
  | 'batchNo'
  | 'expDate'
  | 'quantity'
  | 'mrp'
  | 'purchaseRate'
  | 'cgstPercent'
  | 'sgstPercent'
  | 'igstPercent'
  | 'gstPercent'
  | 'cgstAmount'
  | 'sgstAmount'
  | 'igstAmount'
  | 'gstAmount';

export interface InvoiceColumn {
  key: InvoiceColumnKey;
  /** Header printed in the sample files. */
  header: string;
  /** Other headers accepted for the same column (compared after normaliseHeader()). */
  aliases: string[];
}

export const INVOICE_COLUMNS: InvoiceColumn[] = [
  { key: 'sNo', header: 'S No', aliases: ['sno', 'slno', 'srno', 'serialno', 'serial', '#'] },
  {
    key: 'supplierName',
    header: 'Supplier Name',
    aliases: ['supplier', 'vendor', 'vendorname', 'seller', 'sellername', 'party', 'partyname'],
  },
  { key: 'supplierGst', header: 'Supplier GSTIN', aliases: ['suppliergst', 'sellergstin', 'sellergst', 'gstin'] },
  { key: 'buyerGst', header: 'Buyer GSTIN', aliases: ['buyergst', 'buyergstno'] },
  { key: 'billNo', header: 'Bill No', aliases: ['billnumber', 'invoiceno', 'invoicenumber', 'invno', 'billno'] },
  { key: 'billDate', header: 'Bill Date', aliases: ['invoicedate', 'invdate', 'date'] },
  {
    key: 'productName',
    header: 'Medicine Name',
    aliases: ['productname', 'product', 'medicine', 'itemname', 'item', 'name', 'description', 'particulars'],
  },
  { key: 'hsnCode', header: 'HSN Code', aliases: ['hsn', 'hsnsac', 'hsnno'] },
  { key: 'batchNo', header: 'Batch No', aliases: ['batch', 'batchnumber', 'batchno'] },
  { key: 'expDate', header: 'Expiry Date', aliases: ['expiry', 'expdate', 'exp', 'expirydate'] },
  { key: 'quantity', header: 'Quantity', aliases: ['qty', 'quantity'] },
  { key: 'mrp', header: 'MRP', aliases: ['mrp', 'mrppack'] },
  {
    key: 'purchaseRate',
    header: 'Purchase Rate',
    aliases: ['rate', 'ptr', 'cost', 'purchaseprice', 'purchasecost', 'supplierrate'],
  },
  { key: 'cgstPercent', header: 'CGST %', aliases: ['cgst', 'cgstrate', 'cgstpercent'] },
  { key: 'sgstPercent', header: 'SGST %', aliases: ['sgst', 'sgstrate', 'sgstpercent'] },
  { key: 'igstPercent', header: 'IGST %', aliases: ['igst', 'igstrate', 'igstpercent'] },
  { key: 'gstPercent', header: 'GST %', aliases: ['gst', 'gstrate', 'gstpercent', 'taxpercent', 'tax'] },
  { key: 'cgstAmount', header: 'CGST Amt', aliases: ['cgstamt', 'cgstamount', 'cgstvalue'] },
  { key: 'sgstAmount', header: 'SGST Amt', aliases: ['sgstamt', 'sgstamount', 'sgstvalue'] },
  { key: 'igstAmount', header: 'IGST Amt', aliases: ['igstamt', 'igstamount', 'igstvalue'] },
  { key: 'gstAmount', header: 'GST Amt', aliases: ['gstamt', 'gstamount', 'gstvalue', 'taxamt', 'taxamount', 'taxvalue'] },
];

/** Columns that name a medicine row; a header row must contain productName plus one other. */
export const HEADER_ROW_MIN_MATCHES = 2;

export function normaliseHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9#]/g, '');
}

const HEADER_LOOKUP: Map<string, InvoiceColumnKey> = (() => {
  const map = new Map<string, InvoiceColumnKey>();
  for (const column of INVOICE_COLUMNS) {
    map.set(normaliseHeader(column.header), column.key);
    for (const alias of column.aliases) {
      if (!map.has(normaliseHeader(alias))) map.set(normaliseHeader(alias), column.key);
    }
  }
  return map;
})();

export function columnKeyForHeader(header: string): InvoiceColumnKey | null {
  return HEADER_LOOKUP.get(normaliseHeader(header)) ?? null;
}

export interface SampleInvoiceLine {
  productName: string;
  hsnCode: string;
  batchNo: string;
  /** MM/YY, the way it is printed on a strip. */
  expDate: string;
  quantity: number;
  mrp: number;
  purchaseRate: number;
  cgstPercent: number;
  sgstPercent: number;
}

export const SAMPLE_INVOICE = {
  supplierName: 'Sample Pharma Distributors',
  supplierGst: '33ABCDE1234F1Z5',
  billNo: 'SPD/25-26/001',
  billDate: '15-10-2025',
  lines: [
    {
      productName: 'PARACETAMOL 500MG TAB',
      hsnCode: '30049099',
      batchNo: 'PCM2501',
      expDate: '08/27',
      quantity: 20,
      mrp: 32.5,
      purchaseRate: 22,
      cgstPercent: 6,
      sgstPercent: 6,
    },
    {
      productName: 'AMOXICILLIN 500MG CAP',
      hsnCode: '30042019',
      batchNo: 'AMX2412',
      expDate: '12/26',
      quantity: 10,
      mrp: 118,
      purchaseRate: 82.5,
      cgstPercent: 6,
      sgstPercent: 6,
    },
    {
      productName: 'ORS POWDER 21GM',
      hsnCode: '30049099',
      batchNo: 'ORS2503',
      expDate: '03/27',
      quantity: 50,
      mrp: 21,
      purchaseRate: 14.2,
      cgstPercent: 2.5,
      sgstPercent: 2.5,
    },
  ] satisfies SampleInvoiceLine[],
};

/** Header + data grid for the CSV and Excel samples, in INVOICE_COLUMNS order (no GST % / Buyer). */
export function sampleGrid(): string[][] {
  const sampleSkipped: InvoiceColumnKey[] = [
    'gstPercent',
    'buyerGst',
    'cgstAmount',
    'sgstAmount',
    'igstAmount',
    'gstAmount',
  ];
  const columns = INVOICE_COLUMNS.filter((c) => !sampleSkipped.includes(c.key));
  const header = columns.map((c) => c.header);
  const rows = SAMPLE_INVOICE.lines.map((line, index) =>
    columns.map((column) => {
      switch (column.key) {
        case 'sNo':
          return String(index + 1);
        case 'supplierName':
          return SAMPLE_INVOICE.supplierName;
        case 'supplierGst':
          return SAMPLE_INVOICE.supplierGst;
        case 'billNo':
          return SAMPLE_INVOICE.billNo;
        case 'billDate':
          return SAMPLE_INVOICE.billDate;
        case 'productName':
          return line.productName;
        case 'hsnCode':
          return line.hsnCode;
        case 'batchNo':
          return line.batchNo;
        case 'expDate':
          return line.expDate;
        case 'quantity':
          return String(line.quantity);
        case 'mrp':
          return line.mrp.toFixed(2);
        case 'purchaseRate':
          return line.purchaseRate.toFixed(2);
        case 'cgstPercent':
          return String(line.cgstPercent);
        case 'sgstPercent':
          return String(line.sgstPercent);
        case 'igstPercent':
          return '0';
        default:
          return '';
      }
    }),
  );
  return [header, ...rows];
}
