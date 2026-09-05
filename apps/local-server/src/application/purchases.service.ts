import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DomainError } from '@retail-pos/domain-core';
import type { UpdatePurchaseInvoiceItemsInput } from '@retail-pos/shared-validation';
import { PurchaseInvoicePdfParser } from '../infrastructure/pdf/pdf-to-text-parser.js';
import { extractPdfText } from '../infrastructure/pdf/extract-pdf-text.js';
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
} from './purchases.types.js';

const PLACEHOLDER_BATCH = /^unknown$/i;
const PLACEHOLDER_EXPIRY = new Set(['1970-01-01', '0000-00-00']);
const MAX_PDF_BYTES = 10 * 1024 * 1024;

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

export interface UploadResult {
  importId: string;
  billNo: string;
  billDate: string;
  supplierName: string;
  itemCount: number;
  validationWarnings: string[];
  matchSummary: PurchaseInvoiceView['matchSummary'];
}

function safeFileName(original: string): string {
  const base = basename(original.replace(/\\/g, '/')) || 'invoice.pdf';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180);
}

function isPdf(fileName: string, mimeType: string): boolean {
  return mimeType === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf');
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
    userId: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<UploadResult> {
    if (!isPdf(input.fileName, input.mimeType)) {
      throw new DomainError('VALIDATION_ERROR', 'Only PDF invoices can be imported');
    }
    if (input.buffer.length === 0) {
      throw new DomainError('VALIDATION_ERROR', 'PDF file is empty');
    }
    if (input.buffer.length > MAX_PDF_BYTES) {
      throw new DomainError('VALIDATION_ERROR', 'PDF must be 10MB or smaller');
    }

    let text: string;
    try {
      text = await extractPdfText(input.buffer);
    } catch {
      throw new DomainError('VALIDATION_ERROR', 'Could not read PDF text. Use a text-based invoice, not a scanned image.');
    }

    const parsed = PurchaseInvoicePdfParser.parse(text);
    const now = new Date().toISOString();
    const invoiceId = crypto.randomUUID();
    const storedName = `${Date.now()}_${safeFileName(input.fileName)}`;
    const filePath = resolve(join(this.uploadDir, storedName));
    if (!filePath.startsWith(resolve(this.uploadDir))) {
      throw new DomainError('VALIDATION_ERROR', 'Invalid file name');
    }

    const supplierName = parsed.supplierName || 'Credence Pharma';
    const billNo = parsed.billNo;

    if (billNo) {
      const existing = await this.repo.findBySupplierAndBill(input.shopId, supplierName, billNo);
      if (existing) {
        throw new DomainError(
          'CONFLICT',
          `Invoice ${billNo} was already imported on ${formatImportedOn(existing.createdAt)}.`,
        );
      }
    }

    const failed =
      !billNo || !parsed.billDate || parsed.items.length === 0
        ? parsed.validationWarnings.join(' ') || 'Invoice could not be parsed'
        : null;

    const catalog = groupProductsByNormalizedName(await this.repo.listProductNames(input.shopId));
    const itemInputs: InsertInvoiceItemInput[] = parsed.items.map((item) => {
      const matches = catalog.get(normalizeProductName(item.productName)) ?? [];
      const uniqueMatch = matches.length === 1 ? matches[0] : null;
      return {
        id: crypto.randomUUID(),
        invoiceId,
        sNo: item.sNo,
        hsnCode: item.hsnCode,
        productName: item.productName,
        batchNo: item.batchNo.trim(),
        expDate: item.expDate.trim(),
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
        totalPaise: item.totalPaise,
        productId: uniqueMatch?.id ?? null,
        matchStatus: uniqueMatch ? 'MATCHED' : 'UNMATCHED',
        parseStatus:
          item.parseStatus === 'OK' && isUsableBatchNo(item.batchNo) && isUsableExpiryDate(item.expDate)
            ? 'OK'
            : 'REVIEW_REQUIRED',
      };
    });

    writeFileSync(filePath, input.buffer);
    try {
      await this.repo.insertDraft(
        {
          id: invoiceId,
          shopId: input.shopId,
          billNo: billNo || `UNKNOWN-${invoiceId.slice(0, 8)}`,
          billDate: parsed.billDate || now.slice(0, 10),
          supplierName,
          supplierGst: parsed.supplierGst,
          buyerGst: parsed.buyerGst,
          fileName: input.fileName,
          filePath,
          status: failed ? 'FAILED' : 'REVIEW',
          totalItems: itemInputs.length,
          subtotalPaise: itemInputs.reduce((sum, item) => sum + item.amountPaise, 0),
          cgstPaise: itemInputs.reduce((sum, item) => sum + item.cgstPaise, 0),
          sgstPaise: itemInputs.reduce((sum, item) => sum + item.sgstPaise, 0),
          grandTotalPaise: parsed.grandTotalPaise,
          validationWarnings: parsed.validationWarnings,
          createdAt: now,
          createdBy: input.userId,
          failedReason: failed,
        },
        itemInputs,
      );
    } catch (err) {
      unlinkQuietly(filePath);
      throw err;
    }

    if (failed) {
      throw new DomainError('VALIDATION_ERROR', failed);
    }

    return {
      importId: invoiceId,
      billNo,
      billDate: parsed.billDate,
      supplierName,
      itemCount: itemInputs.length,
      validationWarnings: parsed.validationWarnings,
      matchSummary: matchSummary(itemInputs),
    };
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
    const patches: ItemPatch[] = body.items.map((item) => {
      if (!existingIds.has(item.id)) {
        throw new DomainError('VALIDATION_ERROR', `Unknown item ${item.id}`);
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

      return {
        id: item.id,
        productId: item.matchStatus === 'MATCHED' ? (item.productId ?? null) : null,
        matchStatus: item.matchStatus,
        productName: item.productName.trim(),
        hsnCode: item.hsnCode?.trim() || null,
        batchNo: item.batchNo.trim(),
        expDate: item.expDate,
        mrpPaise: item.mrpPaise,
        saleRatePaise: item.saleRatePaise,
        cgstPercent: item.cgstPercent,
        sgstPercent: item.sgstPercent,
        purchaseCostPaise: item.purchaseCostPaise ?? null,
        quantity,
        purchaseUnit: item.purchaseUnit ?? null,
        packSize,
        baseUnit: item.baseUnit ?? null,
        baseQuantity: packSize != null ? quantity * packSize : null,
        sellingPricePaise: item.sellingPricePaise ?? null,
        parseStatus,
      };
    });

    await this.repo.updateItems(invoice.id, patches);
    return this.getInvoice(shopId, id);
  }

  async confirm(shopId: string, id: string, userId: string): Promise<ConfirmSummary> {
    const view = await this.getInvoice(shopId, id);
    if (view.invoice.status !== 'REVIEW') {
      throw new DomainError('VALIDATION_ERROR', 'Only invoices in REVIEW can be confirmed');
    }

    const confirmItems: ConfirmItemInput[] = [];
    for (const item of view.items) {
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

      const mrpPerBase = Math.round(item.mrpPaise / item.packSize);
      if (item.sellingPricePaise > mrpPerBase) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Item ${item.sNo}: selling price cannot exceed MRP per ${item.baseUnit.toLowerCase()}`,
        );
      }

      confirmItems.push({
        id: item.id,
        productId: matchStatus === 'MATCHED' ? item.productId : null,
        matchStatus,
        productName: item.productName,
        hsnCode: item.hsnCode,
        batchNo: item.batchNo,
        expDate: item.expDate,
        mrpPaise: item.mrpPaise,
        purchaseCostPaise: item.purchaseCostPaise,
        sellingPricePaise: item.sellingPricePaise,
        quantity: item.quantity,
        purchaseUnit: item.purchaseUnit,
        packSize: item.packSize,
        baseUnit: item.baseUnit,
        cgstPercent: item.cgstPercent,
        sgstPercent: item.sgstPercent,
      });
    }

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
