import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DomainError } from '@retail-pos/domain-core';
import { missingRequiredFields, saleRateAboveMrp } from '@retail-pos/shared-utils';
import type { ConfirmPurchaseUploadInput, UpdatePurchaseInvoiceItemsInput } from '@retail-pos/shared-validation';
import { PurchaseInvoicePdfParser, type ParsedInvoice } from '../infrastructure/pdf/pdf-to-text-parser.js';
import { extractPdfText } from '../infrastructure/pdf/extract-pdf-text.js';
import { fillHeaderFromOcr } from '../infrastructure/pdf/ocr-header.js';
import {
  compareQrWithParsed,
  parseEInvoiceQr,
  type EInvoiceQr,
} from '../infrastructure/invoice-file/einvoice-qr.js';
import { detectInvoiceFormat } from '../infrastructure/invoice-file/detect-invoice-format.js';
import { parseCsvInvoice } from '../infrastructure/invoice-file/csv-invoice-parser.js';
import { parseXlsxInvoice } from '../infrastructure/invoice-file/xlsx-invoice-parser.js';
import { PurchasesRepository } from '../infrastructure/database/repositories/purchases.repository.js';
import { groupProductsByNormalizedName, normalizeProductName } from './purchases-matching.js';
import type {
  ConfirmItemInput,
  ConfirmSummary,
  InsertInvoiceItemInput,
  ItemPatch,
  PurchaseInvoiceItemRecord,
  PurchaseInvoiceRecord,
  PurchaseMatchStatus,
  PurchaseParseStatus,
} from './purchases.types.js';

const PLACEHOLDER_BATCH = /^unknown$/i;
const PLACEHOLDER_EXPIRY = new Set(['1970-01-01', '0000-00-00']);

function unlinkQuietly(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // Best-effort cleanup of an upload that never made it into the database.
  }
}

export function isUsableBatchNo(batchNo: string): boolean {
  const value = batchNo.trim();
  return value.length > 0 && !PLACEHOLDER_BATCH.test(value);
}

export function isUsableExpiryDate(expDate: string): boolean {
  const value = expDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return !PLACEHOLDER_EXPIRY.has(value);
}

export interface PurchaseItemView extends PurchaseInvoiceItemRecord {
  matchedProduct: { id: string; name: string; sku: string | null; barcode: string | null } | null;
  matchCandidates: Array<{ id: string; name: string }>;
}

export interface PurchaseInvoiceView {
  invoice: PurchaseInvoiceRecord;
  items: PurchaseItemView[];
  matchSummary: { matched: number; unmatched: number; created: number; skipped: number };
  /** Batches already in stock for the products this invoice matches (or could match), keyed by
   *  product id — lets Purchase Review flag "batch exists with another expiry" while the reviewer
   *  edits (docs/domain/batch-integrity.md §2.1). Advisory only: Confirm re-checks in its transaction. */
  existingBatches: Record<string, Array<{ batchNumber: string; expiryDate: string }>>;
  /** True when a GST e-invoice QR was read and merged. Unverified (signature not checked); mismatches
   *  are already in `invoice.validationWarnings`. Absent on saved drafts. */
  qrRead?: boolean;
}

export interface PurchaseInvoiceSummary {
  id: string;
  billNo: string;
  billDate: string;
  supplierName: string;
  fileName: string;
  status: PurchaseInvoiceRecord['status'];
  totalItems: number;
  grandTotalPaise: number;
  createdAt: string;
  confirmedAt: string | null;
  failedReason: string | null;
}

export interface PurchaseInvoiceListResult {
  items: PurchaseInvoiceSummary[];
  page: number;
  pageSize: number;
  total: number;
}

function safeFileName(original: string): string {
  const base = basename(original.replace(/\\/g, '/')) || 'invoice';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180);
}

/** A header value the PDF actually contained must match the review screen.
 *  A blank parse means the user typed it, so the typed value is accepted. */
function headerAgrees(parsedValue: string, submittedValue: string): boolean {
  const parsed = parsedValue.trim();
  if (!parsed) return true;
  return parsed.toUpperCase() === submittedValue.trim().toUpperCase();
}

function matchSummary(items: Array<{ matchStatus: PurchaseMatchStatus }>) {
  return {
    matched: items.filter((item) => item.matchStatus === 'MATCHED').length,
    unmatched: items.filter((item) => item.matchStatus === 'UNMATCHED').length,
    created: items.filter((item) => item.matchStatus === 'NEW').length,
    skipped: items.filter((item) => item.matchStatus === 'SKIPPED').length,
  };
}

function formatImportedOn(iso: string): string {
  const day = iso.slice(0, 10);
  return day || iso;
}

export class PurchasesService {
  constructor(
    private readonly repo: PurchasesRepository,
    private readonly uploadDir: string,
  ) {
    mkdirSync(this.uploadDir, { recursive: true });
  }

  async upload(input: {
    shopId: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
    /** Raw QR text the browser decoded from the PDF. Advisory only. */
    qrText?: string | null;
  }): Promise<PurchaseInvoiceView> {
    const fileParsed = await this.readInvoiceFile(input);
    if (fileParsed.items.length === 0) {
      throw new DomainError(
        'VALIDATION_ERROR',
        fileParsed.validationWarnings.join(' ') || 'Invoice could not be parsed',
      );
    }
    const { parsed, qr } = await this.applyInvoiceQr(input.shopId, fileParsed, input.qrText);
    const supplierName = parsed.supplierName.trim();
    const billNo = parsed.billNo.trim();

    if (billNo && supplierName) {
      const existing = await this.repo.findBySupplierAndBill(input.shopId, supplierName, billNo);
      if (existing) {
        throw new DomainError(
          'CONFLICT',
          `Invoice ${billNo} was already imported on ${formatImportedOn(existing.createdAt)}.`,
        );
      }
    }
    // The QR gives a trustworthy supplier GSTIN, so also catch a re-import whose printed
    // supplier name differs (docs/domain/purchase-qr-import.md rule 4 — supplements, never replaces).
    if (qr) {
      const byGst = await this.repo.findBySupplierGstAndBill(input.shopId, qr.sellerGstin, qr.billNo);
      if (byGst) {
        throw new DomainError(
          'CONFLICT',
          `Invoice ${qr.billNo} was already imported on ${formatImportedOn(byGst.createdAt)}.`,
        );
      }
    }

    const now = new Date().toISOString();
    const invoiceId = crypto.randomUUID();
    const catalogNames = await this.repo.listProductNames(input.shopId);
    const catalog = groupProductsByNormalizedName(catalogNames);
    const byId = new Map(catalogNames.map((product) => [product.id, product]));
    const items: PurchaseItemView[] = parsed.items.map((item) => {
      const matches = catalog.get(normalizeProductName(item.productName)) ?? [];
      const uniqueMatch = matches.length === 1 ? matches[0] : null;
      const productId = uniqueMatch?.id ?? null;
      const record: PurchaseInvoiceItemRecord = {
        id: crypto.randomUUID(),
        invoiceId,
        sNo: item.sNo,
        hsnCode: item.hsnCode || null,
        productName: item.productName,
        batchNo: item.batchNo.trim(),
        expDate: item.expDate.trim(),
        mrpPaise: item.mrpPaise,
        saleRatePaise: item.saleRatePaise,
        purchaseCostPaise: item.purchaseCostPaise,
        costPerBaseUnitPaise: null,
        sellingPricePaise: null,
        unitSellingPricePaise: null,
        quantity: item.quantity,
        purchaseUnit: null,
        packSize: null,
        baseUnit: null,
        baseQuantity: null,
        amountPaise: item.amountPaise,
        taxablePaise: item.taxablePaise,
        cgstPercent: item.cgstPercent,
        cgstPaise: item.cgstPaise,
        sgstPercent: item.sgstPercent,
        sgstPaise: item.sgstPaise,
        igstPercent: item.igstPercent,
        igstPaise: item.igstPaise,
        sourceCells: item.sourceCells,
        totalPaise: item.totalPaise,
        productId,
        matchStatus: uniqueMatch ? 'MATCHED' : 'UNMATCHED',
        parseStatus:
          item.parseStatus === 'OK' && isUsableBatchNo(item.batchNo) && isUsableExpiryDate(item.expDate)
            ? 'OK'
            : 'REVIEW_REQUIRED',
        freeQty: null,
        scheme: null,
        schemePercent: null,
        discountPercent: null,
        barcodeValue: null,
        isManual: false,
        ...EMPTY_PRODUCT_SNAPSHOT,
      };
      return {
        ...record,
        matchedProduct: productId ? (byId.get(productId) ?? null) : null,
        matchCandidates: uniqueMatch ? [] : matches,
      };
    });

    return {
      invoice: {
        id: invoiceId,
        shopId: input.shopId,
        billNo,
        billDate: parsed.billDate,
        supplierName,
        supplierGst: parsed.supplierGst || null,
        buyerGst: parsed.buyerGst || null,
        fileName: input.fileName,
        filePath: '',
        status: 'REVIEW',
        totalItems: items.length,
        subtotalPaise: items.reduce((sum, item) => sum + item.amountPaise, 0),
        cgstPaise: items.reduce((sum, item) => sum + item.cgstPaise, 0),
        sgstPaise: items.reduce((sum, item) => sum + item.sgstPaise, 0),
        grandTotalPaise: parsed.grandTotalPaise,
        billDiscountPaise: 0,
        netAmountPaise: parsed.grandTotalPaise,
        validationWarnings: parsed.validationWarnings,
        createdAt: now,
        createdBy: '',
        confirmedAt: null,
        confirmedBy: null,
        failedReason: null,
      },
      items,
      matchSummary: matchSummary(items),
      existingBatches: await this.existingBatchesFor(input.shopId, items),
      qrRead: qr !== null,
    };
  }

  /**
   * Merges the invoice QR into the parsed header: blanks only, mismatches become warnings.
   * Never throws — a bad or missing QR leaves the import exactly as it was.
   */
  private async applyInvoiceQr(
    shopId: string,
    parsed: ParsedInvoice,
    qrText: string | null | undefined,
  ): Promise<{ parsed: ParsedInvoice; qr: EInvoiceQr | null }> {
    const qr = parseEInvoiceQr(qrText);
    if (!qr) return { parsed, qr: null };
    let shopGstin: string | null = null;
    try {
      shopGstin = await this.repo.getShopGstin(shopId);
    } catch {
      shopGstin = null;
    }
    const { fill, warnings } = compareQrWithParsed(
      qr,
      {
        billNo: parsed.billNo,
        billDate: parsed.billDate,
        supplierGst: parsed.supplierGst,
        buyerGst: parsed.buyerGst,
        grandTotalPaise: parsed.grandTotalPaise,
        itemCount: parsed.items.length,
      },
      shopGstin,
    );
    const filledBill = fill.billNo !== undefined;
    const filledDate = fill.billDate !== undefined;
    return {
      qr,
      parsed: {
        ...parsed,
        billNo: fill.billNo ?? parsed.billNo,
        billDate: fill.billDate ?? parsed.billDate,
        supplierGst: fill.supplierGst ?? parsed.supplierGst,
        buyerGst: fill.buyerGst ?? parsed.buyerGst,
        grandTotalPaise: fill.grandTotalPaise ?? parsed.grandTotalPaise,
        validationWarnings: [
          ...parsed.validationWarnings.filter((warning) => {
            if (filledBill && warning.startsWith('Invoice bill number')) return false;
            if (filledDate && warning.startsWith('Invoice bill date')) return false;
            return true;
          }),
          ...warnings,
        ],
      },
    };
  }

  /** Existing batches (number + expiry) of every product an invoice row is matched to or could be
   *  matched to. Shop-scoped in the repository. */
  private async existingBatchesFor(
    shopId: string,
    items: PurchaseItemView[],
  ): Promise<PurchaseInvoiceView['existingBatches']> {
    const ids = new Set<string>();
    for (const item of items) {
      if (item.productId) ids.add(item.productId);
      for (const candidate of item.matchCandidates) ids.add(candidate.id);
    }
    const rows = await this.repo.listBatchesForProducts(shopId, [...ids]);
    const byProduct: PurchaseInvoiceView['existingBatches'] = {};
    for (const row of rows) {
      (byProduct[row.productId] ??= []).push({ batchNumber: row.batchNumber, expiryDate: row.expiryDate });
    }
    return byProduct;
  }

  /**
   * The only write for a newly uploaded bill. The PDF and every table row
   * (invoice, lines, products, batches, stock) land in one transaction.
   */
  async confirmUpload(input: {
    shopId: string;
    userId: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
    body: ConfirmPurchaseUploadInput;
  }): Promise<ConfirmSummary & { importId: string }> {
    const parsed = await this.readInvoiceFile(input);
    const parsedSupplier = parsed.supplierName.trim();
    const submitted = input.body.invoice;
    const supplierName = parsedSupplier || submitted.supplierName.trim();
    if (!headerAgrees(parsed.billNo, submitted.billNo)) {
      throw new DomainError('VALIDATION_ERROR', 'This file is not the invoice you reviewed.');
    }
    if (!headerAgrees(parsed.billDate, submitted.billDate)) {
      throw new DomainError('VALIDATION_ERROR', 'This file is not the invoice you reviewed.');
    }
    if (parsedSupplier && parsedSupplier !== submitted.supplierName.trim()) {
      throw new DomainError('VALIDATION_ERROR', 'This file is not the invoice you reviewed.');
    }
    if (parsed.grandTotalPaise > 0 && parsed.grandTotalPaise !== submitted.grandTotalPaise) {
      throw new DomainError('VALIDATION_ERROR', 'This file is not the invoice you reviewed.');
    }
    // Every parsed line must still be present (no silently dropped row), but extra sNo values
    // are allowed — those are manually-added lines with no PDF counterpart (migration 039).
    const parsedSnos = new Set(parsed.items.map((item) => item.sNo));
    const submittedSnos = input.body.items.map((item) => item.sNo);
    const submittedSnoSet = new Set(submittedSnos);
    if (
      submittedSnos.length !== submittedSnoSet.size ||
      !Array.from(parsedSnos).every((sNo) => submittedSnoSet.has(sNo))
    ) {
      throw new DomainError('VALIDATION_ERROR', 'Reviewed lines do not match the PDF.');
    }

    const existing = await this.repo.findBySupplierAndBill(input.shopId, supplierName, submitted.billNo);
    if (existing) {
      throw new DomainError(
        'CONFLICT',
        `Invoice ${submitted.billNo} was already imported on ${formatImportedOn(existing.createdAt)}.`,
      );
    }

    const now = new Date().toISOString();
    const invoiceId = crypto.randomUUID();

    // Re-check the catalog right before writing, instead of trusting the matchStatus decided
    // back at upload()'s parse time. That snapshot goes stale whenever a second invoice for the
    // same product is confirmed in between — e.g. invoice A creates "Paracetamol X" while invoice
    // B, parsed a minute earlier, still thinks it's NEW. Without this, B mints a duplicate product
    // (its own product/batch/inventory_balances row) instead of adding stock to the one A just
    // created, which is exactly the "only the newly imported quantity shows" symptom: two separate
    // products with the same name, each holding only its own import's quantity. This still can't
    // catch two invoices confirmed concurrently (the two DB writes aren't serialized against each
    // other), only the far more common back-to-back case.
    const currentCatalog = groupProductsByNormalizedName(await this.repo.listProductNames(input.shopId));
    // The client chooses which existing product an ambiguous name resolves to
    // (matchStatus 'MATCHED' + an explicit productId) — never trust that id
    // without checking it's actually one of this shop's products first. Every
    // write further down (product_batches, inventory_balances, the
    // `UPDATE products ... WHERE id = ?` in confirmWithin()) keys off this
    // productId, and some of those writes don't repeat the shop_id filter.
    const catalogIds = new Set(Array.from(currentCatalog.values()).flat().map((product) => product.id));

    const stamped = input.body.items.map((item) => {
      const id = crypto.randomUUID();
      const packSize = item.packSize ?? null;
      const requestedParse: PurchaseParseStatus = item.parseStatus ?? 'REVIEW_REQUIRED';
      const parseStatus: PurchaseParseStatus =
        requestedParse === 'OK' && isUsableBatchNo(item.batchNo) && isUsableExpiryDate(item.expDate)
          ? 'OK'
          : requestedParse === 'OK'
            ? 'REVIEW_REQUIRED'
            : requestedParse;

      let matchStatus = item.matchStatus;
      let productId = matchStatus === 'MATCHED' ? (item.productId ?? null) : null;
      if (matchStatus === 'MATCHED' && (!productId || !catalogIds.has(productId))) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Item ${item.sNo}: the matched product does not belong to this shop's catalog`,
        );
      }
      if (matchStatus === 'NEW') {
        const freshMatches = currentCatalog.get(normalizeProductName(item.productName)) ?? [];
        if (freshMatches.length === 1 && freshMatches[0]) {
          matchStatus = 'MATCHED';
          productId = freshMatches[0].id;
        }
      }

      const fromPdf = parsed.items.find((row) => row.sNo === item.sNo);
      return {
        id,
        invoiceId,
        sNo: item.sNo,
        hsnCode: item.hsnCode?.trim() || null,
        productName: item.productName.trim(),
        batchNo: item.batchNo.trim(),
        expDate: item.expDate,
        mrpPaise: item.mrpPaise,
        saleRatePaise: item.saleRatePaise,
        purchaseCostPaise: item.purchaseCostPaise ?? null,
        quantity: item.quantity,
        amountPaise: item.amountPaise,
        taxablePaise: item.taxablePaise,
        cgstPercent: item.cgstPercent,
        cgstPaise: item.cgstPaise,
        sgstPercent: item.sgstPercent,
        sgstPaise: item.sgstPaise,
        // Reviewer-submitted, same as cgst/sgst above — not the PDF-parsed value. The Review
        // screen's per-row Tax Type toggle lets a reviewer correct a parser misdetection, and
        // that correction must survive to Confirm the same way an edited CGST %/SGST % does.
        igstPercent: item.igstPercent,
        igstPaise: item.igstPaise,
        sourceCells: fromPdf?.sourceCells ?? null,
        totalPaise: item.totalPaise,
        productId,
        matchStatus,
        parseStatus,
        purchaseUnit: item.purchaseUnit ?? null,
        packSize,
        baseUnit: item.baseUnit ?? null,
        baseQuantity: packSize != null ? item.quantity * packSize : null,
        sellingPricePaise: item.sellingPricePaise ?? null,
        unitSellingPricePaise: item.unitSellingPricePaise ?? null,
        freeQty: item.freeQty ?? null,
        scheme: item.scheme ?? null,
        schemePercent: item.schemePercent ?? null,
        discountPercent: item.discountPercent ?? null,
        barcodeValue: item.barcodeValue?.trim() || null,
        isManual: !parsedSnos.has(item.sNo),
      };
    });

    const confirmItems = buildConfirmItems(stamped);
    const filePath = this.allocateFilePath(input.fileName);
    writeFileSync(filePath, input.buffer);
    try {
      const summary = await this.repo.insertAndConfirm(
        {
          id: invoiceId,
          shopId: input.shopId,
          billNo: submitted.billNo,
          billDate: submitted.billDate,
          supplierName,
          supplierGst: submitted.supplierGst ?? '',
          buyerGst: submitted.buyerGst ?? '',
          fileName: input.fileName,
          filePath,
          status: 'REVIEW',
          totalItems: stamped.length,
          subtotalPaise: stamped.reduce((sum, item) => sum + item.amountPaise, 0),
          cgstPaise: stamped.reduce((sum, item) => sum + item.cgstPaise, 0),
          sgstPaise: stamped.reduce((sum, item) => sum + item.sgstPaise, 0),
          grandTotalPaise: submitted.grandTotalPaise,
          billDiscountPaise: submitted.billDiscountPaise ?? 0,
          netAmountPaise: submitted.netAmountPaise ?? (submitted.grandTotalPaise - (submitted.billDiscountPaise ?? 0)),
          validationWarnings: submitted.validationWarnings ?? [],
          createdAt: now,
          createdBy: input.userId,
          failedReason: null,
        },
        stamped.map((item) => ({
          id: item.id,
          invoiceId,
          sNo: item.sNo,
          hsnCode: item.hsnCode ?? '',
          productName: item.productName,
          batchNo: item.batchNo,
          expDate: item.expDate,
          mrpPaise: item.mrpPaise,
          saleRatePaise: item.saleRatePaise,
          purchaseCostPaise: item.purchaseCostPaise,
          quantity: item.quantity,
          amountPaise: item.amountPaise,
          taxablePaise: item.taxablePaise,
          cgstPercent: item.cgstPercent,
          cgstPaise: item.cgstPaise,
          sgstPercent: item.sgstPercent,
          sgstPaise: item.sgstPaise,
          igstPercent: item.igstPercent,
          igstPaise: item.igstPaise,
          sourceCells: item.sourceCells,
          totalPaise: item.totalPaise,
          productId: item.productId,
          matchStatus: item.matchStatus,
          parseStatus: item.parseStatus,
          freeQty: item.freeQty,
          scheme: item.scheme,
          schemePercent: item.schemePercent,
          discountPercent: item.discountPercent,
          barcodeValue: item.barcodeValue,
          isManual: item.isManual,
        })),
        stamped.map((item) => ({
          id: item.id,
          productId: item.productId,
          matchStatus: item.matchStatus,
          productName: item.productName,
          hsnCode: item.hsnCode,
          batchNo: item.batchNo,
          expDate: item.expDate,
          mrpPaise: item.mrpPaise,
          saleRatePaise: item.saleRatePaise,
          cgstPercent: item.cgstPercent,
          sgstPercent: item.sgstPercent,
          igstPercent: item.igstPercent,
          purchaseCostPaise: item.purchaseCostPaise,
          quantity: item.quantity,
          purchaseUnit: item.purchaseUnit,
          packSize: item.packSize,
          baseUnit: item.baseUnit,
          baseQuantity: item.baseQuantity,
          sellingPricePaise: item.sellingPricePaise,
          unitSellingPricePaise: item.unitSellingPricePaise,
          parseStatus: item.parseStatus,
          freeQty: item.freeQty,
          scheme: item.scheme,
          schemePercent: item.schemePercent,
          discountPercent: item.discountPercent,
          barcodeValue: item.barcodeValue,
        })),
        input.userId,
        now,
        confirmItems,
      );
      return { ...summary, importId: invoiceId };
    } catch (err: unknown) {
      unlinkQuietly(filePath);
      const message = String(err);
      if (message.includes('CONFLICT:')) {
        throw new DomainError('CONFLICT', 'Invoice was already imported');
      }
      if (message.includes('VALIDATION_ERROR:')) {
        throw new DomainError('VALIDATION_ERROR', message.replace('VALIDATION_ERROR:', '').trim());
      }
      throw err;
    }
  }

  /** One entry point for every supported format. The bytes decide the parser, never the filename. */
  private async readInvoiceFile(input: {
    fileName: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<ParsedInvoice> {
    const format = detectInvoiceFormat(input.buffer);
    if (format === 'csv') return parseCsvInvoice(input.buffer);
    if (format === 'xlsx') return parseXlsxInvoice(input.buffer);

    let text: string;
    try {
      text = await extractPdfText(input.buffer);
    } catch {
      throw new DomainError('VALIDATION_ERROR', 'Could not read PDF text. Use a text-based invoice, not a scanned image.');
    }
    return fillHeaderFromOcr(input.buffer, PurchaseInvoicePdfParser.parse(text));
  }

  private allocateFilePath(fileName: string): string {
    const storedName = `${Date.now()}_${safeFileName(fileName)}`;
    const filePath = resolve(join(this.uploadDir, storedName));
    if (!filePath.startsWith(resolve(this.uploadDir))) {
      throw new DomainError('VALIDATION_ERROR', 'Invalid file name');
    }
    return filePath;
  }

  async listInvoices(shopId: string, page: number, pageSize: number): Promise<PurchaseInvoiceListResult> {
    const safePage = Math.max(1, page);
    const safePageSize = Math.min(100, Math.max(1, pageSize));
    const { rows, total } = await this.repo.listInvoices(
      shopId,
      safePageSize,
      (safePage - 1) * safePageSize,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        billNo: row.billNo,
        billDate: row.billDate,
        supplierName: row.supplierName,
        fileName: row.fileName,
        status: row.status,
        totalItems: row.totalItems,
        grandTotalPaise: row.grandTotalPaise,
        createdAt: row.createdAt,
        confirmedAt: row.confirmedAt,
        failedReason: row.failedReason,
      })),
      page: safePage,
      pageSize: safePageSize,
      total,
    };
  }

  async getInvoice(shopId: string, id: string): Promise<PurchaseInvoiceView> {
    const invoice = await this.repo.findInvoice(shopId, id);
    if (!invoice) throw new DomainError('NOT_FOUND', 'Purchase invoice not found');

    const items = await this.repo.listItems(invoice.id);
    const catalog = await this.repo.listProductNames(shopId);
    const byId = new Map(catalog.map((product) => [product.id, product]));
    const byName = groupProductsByNormalizedName(catalog);

    const views: PurchaseItemView[] = items.map((item) => {
      const matched = item.productId ? (byId.get(item.productId) ?? null) : null;
      const candidates =
        item.matchStatus === 'UNMATCHED' ? (byName.get(normalizeProductName(item.productName)) ?? []) : [];
      return {
        ...item,
        matchedProduct: matched,
        matchCandidates: candidates,
      };
    });

    return {
      invoice,
      items: views,
      matchSummary: matchSummary(items),
      existingBatches: await this.existingBatchesFor(shopId, views),
    };
  }

  async updateItems(
    shopId: string,
    id: string,
    body: UpdatePurchaseInvoiceItemsInput,
  ): Promise<PurchaseInvoiceView> {
    const invoice = await this.repo.findInvoice(shopId, id);
    if (!invoice) throw new DomainError('NOT_FOUND', 'Purchase invoice not found');
    if (invoice.status !== 'REVIEW') {
      throw new DomainError('VALIDATION_ERROR', 'Only invoices in REVIEW can be edited');
    }

    const existing = await this.repo.listItems(invoice.id);
    const existingIds = new Set(existing.map((item) => item.id));
    // Same reasoning as confirmUpload(): a client picking an existing product
    // for an ambiguous name sends matchStatus 'MATCHED' + productId, and
    // that id must actually belong to this shop before it's persisted.
    const catalogIds = new Set(
      Array.from(groupProductsByNormalizedName(await this.repo.listProductNames(shopId)).values())
        .flat()
        .map((product) => product.id),
    );
    // A submitted id not already on the invoice is a line the reviewer added by hand
    // (migration 039) — insert it (with a server-assigned sNo) instead of rejecting it.
    let nextSno = existing.reduce((max, row) => Math.max(max, row.sNo), 0);

    const patches: ItemPatch[] = [];
    const inserts: InsertInvoiceItemInput[] = [];

    for (const item of body.items) {
      const isNew = !existingIds.has(item.id);
      if (item.matchStatus === 'MATCHED' && (!item.productId || !catalogIds.has(item.productId))) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Item ${item.id}: the matched product does not belong to this shop's catalog`,
        );
      }
      const packSize = item.packSize ?? null;
      const quantity = item.quantity;
      const requestedParse =
        item.parseStatus ?? existing.find((row) => row.id === item.id)?.parseStatus ?? 'REVIEW_REQUIRED';
      const parseStatus =
        requestedParse === 'OK' &&
        isUsableBatchNo(item.batchNo) &&
        isUsableExpiryDate(item.expDate)
          ? 'OK'
          : requestedParse === 'OK'
            ? 'REVIEW_REQUIRED'
            : requestedParse;
      const productId = item.matchStatus === 'MATCHED' ? (item.productId ?? null) : null;
      const productName = item.productName.trim();
      const hsnCode = item.hsnCode?.trim() || null;
      const batchNo = item.batchNo.trim();
      const purchaseCostPaise = item.purchaseCostPaise ?? null;
      const baseUnit = item.baseUnit ?? null;
      const baseQuantity = packSize != null ? quantity * packSize : null;
      const sellingPricePaise = item.sellingPricePaise ?? null;
      const unitSellingPricePaise = item.unitSellingPricePaise ?? null;
      const freeQty = item.freeQty ?? null;
      const scheme = item.scheme ?? null;
      const schemePercent = item.schemePercent ?? null;
      const discountPercent = item.discountPercent ?? null;
      const barcodeValue = item.barcodeValue?.trim() || null;

      const patch: ItemPatch = {
        id: item.id,
        productId,
        matchStatus: item.matchStatus,
        productName,
        hsnCode,
        batchNo,
        expDate: item.expDate,
        mrpPaise: item.mrpPaise,
        saleRatePaise: item.saleRatePaise,
        cgstPercent: item.cgstPercent,
        sgstPercent: item.sgstPercent,
        igstPercent: item.igstPercent,
        purchaseCostPaise,
        quantity,
        purchaseUnit: item.purchaseUnit ?? null,
        packSize,
        baseUnit,
        baseQuantity,
        sellingPricePaise,
        unitSellingPricePaise,
        parseStatus,
        freeQty,
        scheme,
        schemePercent,
        discountPercent,
        barcodeValue,
      };
      patches.push(patch);

      if (isNew) {
        nextSno += 1;
        inserts.push({
          id: item.id,
          invoiceId: invoice.id,
          sNo: nextSno,
          hsnCode: hsnCode ?? '',
          productName,
          batchNo,
          expDate: item.expDate,
          mrpPaise: item.mrpPaise,
          saleRatePaise: item.saleRatePaise,
          purchaseCostPaise,
          quantity,
          amountPaise: 0,
          taxablePaise: 0,
          cgstPercent: item.cgstPercent,
          cgstPaise: 0,
          sgstPercent: item.sgstPercent,
          sgstPaise: 0,
          igstPercent: item.igstPercent,
          igstPaise: 0,
          sourceCells: null,
          totalPaise: 0,
          productId,
          matchStatus: item.matchStatus,
          parseStatus,
          freeQty,
          scheme,
          schemePercent,
          discountPercent,
          barcodeValue,
          isManual: true,
        });
      }
    }

    const totals =
      body.billDiscountPaise != null || body.netAmountPaise != null
        ? {
            billDiscountPaise: body.billDiscountPaise ?? invoice.billDiscountPaise,
            netAmountPaise: body.netAmountPaise ?? invoice.netAmountPaise,
          }
        : undefined;

    await this.repo.addAndUpdateItems(invoice.id, inserts, patches, totals);
    return this.getInvoice(shopId, id);
  }

  async confirm(shopId: string, id: string, userId: string): Promise<ConfirmSummary> {
    const view = await this.getInvoice(shopId, id);
    if (view.invoice.status !== 'REVIEW') {
      throw new DomainError('VALIDATION_ERROR', 'Only invoices in REVIEW can be confirmed');
    }

    // Same staleness guard as confirmUpload(): an item can sit in REVIEW marked NEW for a while,
    // during which another invoice may confirm and create that exact product. Re-check right
    // before writing so this invoice adds stock to it instead of minting a duplicate product.
    const currentCatalog = groupProductsByNormalizedName(await this.repo.listProductNames(shopId));
    const catalogIds = new Set(Array.from(currentCatalog.values()).flat().map((product) => product.id));
    const items = view.items.map((item) => {
      if (item.matchStatus !== 'NEW') return item;
      const freshMatches = currentCatalog.get(normalizeProductName(item.productName)) ?? [];
      const match = freshMatches.length === 1 ? freshMatches[0] : undefined;
      if (!match) return item;
      return { ...item, matchStatus: 'MATCHED' as const, productId: match.id };
    });
    // Belt-and-suspenders: updateItems() already rejects a foreign productId at
    // save time, but confirm() is also reachable for an older REVIEW draft
    // saved before that check existed — never write a product id this shop
    // doesn't own.
    for (const item of items) {
      if (item.matchStatus === 'MATCHED' && (!item.productId || !catalogIds.has(item.productId))) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Item ${item.sNo}: the matched product does not belong to this shop's catalog`,
        );
      }
    }

    const confirmItems = buildConfirmItems(items);

    try {
      return await this.repo.confirm(shopId, id, userId, new Date().toISOString(), confirmItems);
    } catch (err: unknown) {
      const message = String(err);
      if (message.includes('NOT_FOUND:')) throw new DomainError('NOT_FOUND', 'Purchase invoice not found');
      if (message.includes('CONFLICT:')) throw new DomainError('CONFLICT', 'Invoice was already confirmed');
      if (message.includes('VALIDATION_ERROR:')) {
        throw new DomainError('VALIDATION_ERROR', message.replace('VALIDATION_ERROR:', '').trim());
      }
      throw err;
    }
  }
}

const EMPTY_PRODUCT_SNAPSHOT = {
  productSku: null,
  productCategoryId: null,
  productSellingPricePaise: null,
  productIsActive: null,
  productIsPharmacy: null,
  productGstRatePercent: null,
  productHsnCode: null,
  productPackLabel: null,
  productCatalogName: null,
  barcodeId: null,
  qrcodeId: null,
} satisfies Pick<
  PurchaseInvoiceItemRecord,
  | 'productSku'
  | 'productCategoryId'
  | 'productSellingPricePaise'
  | 'productIsActive'
  | 'productIsPharmacy'
  | 'productGstRatePercent'
  | 'productHsnCode'
  | 'productPackLabel'
  | 'productCatalogName'
  | 'barcodeId'
  | 'qrcodeId'
>;

interface ConfirmSource {
  id: string;
  sNo: number;
  matchStatus: PurchaseMatchStatus;
  parseStatus: PurchaseParseStatus;
  purchaseUnit: string | null;
  baseUnit: string | null;
  packSize: number | null;
  batchNo: string;
  expDate: string;
  purchaseCostPaise: number | null;
  sellingPricePaise: number | null;
  unitSellingPricePaise: number | null;
  saleRatePaise: number;
  mrpPaise: number;
  quantity: number;
  productId: string | null;
  productName: string;
  hsnCode: string | null;
  amountPaise: number;
  cgstPercent: number;
  sgstPercent: number;
  igstPercent: number;
  barcodeValue: string | null;
}

function buildConfirmItems(items: ConfirmSource[]): ConfirmItemInput[] {
  const confirmItems: ConfirmItemInput[] = [];
  for (const item of items) {
    if (item.matchStatus === 'SKIPPED') continue;
    if (item.matchStatus === 'UNMATCHED') {
      throw new DomainError('VALIDATION_ERROR', `Item ${item.sNo} is still unmatched`);
    }
    const matchStatus = item.matchStatus;
    if (matchStatus !== 'MATCHED' && matchStatus !== 'NEW') continue;
    if (item.parseStatus === 'REVIEW_REQUIRED') {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Item ${item.sNo} still needs review. Mark it accepted after checking the values.`,
      );
    }

    if (missingRequiredFields(item).includes('hsnCode')) {
      throw new DomainError('VALIDATION_ERROR', `Item ${item.sNo}: enter the HSN code`);
    }

    const stripToTablet = item.purchaseUnit === 'STRIP' && item.baseUnit === 'TABLET';
    if (stripToTablet && (item.packSize == null || item.packSize <= 0)) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Item ${item.sNo}: enter how many tablets are in one strip`,
      );
    }

    if (
      !isUsableBatchNo(item.batchNo) ||
      !isUsableExpiryDate(item.expDate) ||
      !item.purchaseUnit ||
      !item.packSize ||
      item.packSize <= 0 ||
      !item.baseUnit ||
      item.purchaseCostPaise == null ||
      item.sellingPricePaise == null ||
      item.quantity <= 0
    ) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Item ${item.sNo} is missing a valid batch/expiry, pack size, units, purchase cost, or selling price`,
      );
    }

    // R4a (docs/domain/pricing-engine.md): a strip sale rate above the strip MRP is rejected.
    if (saleRateAboveMrp(item.sellingPricePaise, item.mrpPaise)) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Item ${item.sNo}: sale rate is above MRP. Lower the sale rate or correct the MRP.`,
      );
    }

    // Strip rows: the sale price that was set is the price of one tablet.
    // Whole-strip price is that tablet price times tablets per strip.
    const tabletPricePaise = stripToTablet ? (item.unitSellingPricePaise ?? item.saleRatePaise) : null;
    // Keep the strip price the reviewer saw (exact). Re-multiplying the rounded per-tablet price
    // turned a ₹13.09 strip into ₹13.10 and made stored/printed totals disagree with the review.
    const sellingPricePaise = item.sellingPricePaise;
    // sellingPricePaise/tabletPricePaise are ex-GST (docs/domain/gst-on-top-pricing.md) — GST is
    // added and capped at MRP at sale time (addGstCapped()), so there is no ceiling to enforce
    // here: a high ex-GST price simply charges at MRP with a thinner margin.

    confirmItems.push({
      id: item.id,
      sNo: item.sNo,
      productId: matchStatus === 'MATCHED' ? item.productId : null,
      matchStatus,
      productName: item.productName,
      hsnCode: item.hsnCode,
      batchNo: item.batchNo,
      expDate: item.expDate,
      mrpPaise: item.mrpPaise,
      purchaseCostPaise: item.purchaseCostPaise,
      sellingPricePaise,
      unitSellingPricePaise: stripToTablet ? tabletPricePaise : item.unitSellingPricePaise,
      quantity: item.quantity,
      purchaseUnit: item.purchaseUnit,
      packSize: item.packSize,
      baseUnit: item.baseUnit,
      amountPaise: item.amountPaise,
      cgstPercent: item.cgstPercent,
      sgstPercent: item.sgstPercent,
      igstPercent: item.igstPercent,
      barcodeValue: matchStatus === 'NEW' ? item.barcodeValue : null,
    });
  }
  assertOneExpiryPerBatch(confirmItems);
  return confirmItems;
}

/**
 * Batch identity within one invoice (docs/domain/batch-integrity.md §2.1): the same product +
 * batch number may appear on two lines only with the same expiry. Matched rows are keyed by
 * product id, new rows by their normalised name (they become one product). The cross-check against
 * stock already on the shelf runs inside the Confirm transaction (purchases.repository.ts).
 */
export function assertOneExpiryPerBatch(
  items: Array<Pick<ConfirmItemInput, 'sNo' | 'productId' | 'productName' | 'batchNo' | 'expDate'>>,
): void {
  const seen = new Map<string, { sNo: number; expDate: string }>();
  for (const item of items) {
    const product = item.productId ?? `new:${item.productName.trim().toLowerCase()}`;
    const key = `${product}|${item.batchNo.trim().toUpperCase()}`;
    const earlier = seen.get(key);
    if (earlier && earlier.expDate !== item.expDate) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Items ${earlier.sNo} and ${item.sNo} (${item.productName}): batch ${item.batchNo} has two expiry dates ` +
          `(${earlier.expDate} and ${item.expDate}). Correct the batch number or the expiry.`,
      );
    }
    if (!earlier) seen.set(key, { sNo: item.sNo, expDate: item.expDate });
  }
}
