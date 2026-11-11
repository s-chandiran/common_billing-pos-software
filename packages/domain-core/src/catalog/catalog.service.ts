import { generateEan13, validatePaise } from '@retail-pos/shared-utils';
import { DomainError } from '../errors/domain-error.js';
import { parseProductQrUrl } from './product-qr-url.js';
import type {
  CatalogRepository,
  Category,
  CreateBatchInput,
  CreateCategoryInput,
  CreateProductInput,
  PharmacyImportLineInput,
  PharmacyImportLineResult,
  PharmacyImportSummary,
  Product,
  ProductBatch,
  ProductSearchOutcome,
} from './catalog.types.js';

export interface CatalogServiceDeps {
  catalogRepo: CatalogRepository;
  validateExpiryDate?: (expiryDate: string, today: string) => void;
  now?: () => Date;
  generateId?: () => string;
  generateBarcode?: (existing: Iterable<string>) => string;
}

export class CatalogService {
  private readonly now: () => Date;
  private readonly generateId: () => string;
  private readonly generateBarcode: (existing: Iterable<string>) => string;

  constructor(private readonly deps: CatalogServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.generateId = deps.generateId ?? (() => crypto.randomUUID());
    this.generateBarcode = deps.generateBarcode ?? ((existing) => generateEan13(existing));
  }

  async createCategory(input: CreateCategoryInput): Promise<Category> {
    const name = input.name.trim();
    if (!name) throw new DomainError('VALIDATION_ERROR', 'Category name is required');

    const ts = this.now().toISOString();
    return this.deps.catalogRepo.createCategory({
      ...input,
      name,
      parentId: input.parentId ?? null,
      id: this.generateId(),
      createdAt: ts,
      updatedAt: ts,
    });
  }

  listCategories(shopId: string): Promise<Category[]> {
    return this.deps.catalogRepo.listCategories(shopId);
  }

  async createProduct(input: CreateProductInput): Promise<Product> {
    const name = input.name.trim();
    if (!name) throw new DomainError('VALIDATION_ERROR', 'Product name is required');

    validatePaise(input.sellingPricePaise);

    if (input.barcodes) {
      const unique = new Set(input.barcodes.map((b) => b.trim()).filter(Boolean));
      if (unique.size !== input.barcodes.filter((b) => b.trim()).length) {
        throw new DomainError('VALIDATION_ERROR', 'Duplicate barcodes in request');
      }
    }

    const isPharmacy = Boolean(input.isPharmacy || input.medicine);
    const ts = this.now().toISOString();

    return this.deps.catalogRepo.createProduct({
      ...input,
      name,
      sku: input.sku?.trim() || null,
      barcodes: input.barcodes?.map((b) => b.trim()).filter(Boolean) ?? [],
      isPharmacy,
      gstRatePercent: input.gstRatePercent ?? 5,
      hsnCode: input.hsnCode?.trim() || null,
      packSize: input.packSize?.trim() || null,
      id: this.generateId(),
      createdAt: ts,
      updatedAt: ts,
    });
  }

  async getProduct(shopId: string, id: string): Promise<Product> {
    const product = await this.deps.catalogRepo.findProduct(shopId, id);
    if (!product) throw new DomainError('NOT_FOUND', 'Product not found');
    return product;
  }

  listProducts(
    shopId: string,
    query: { limit: number; offset: number; q?: string } = { limit: 100, offset: 0 },
  ): Promise<{ products: Product[]; total: number }> {
    return this.deps.catalogRepo.listProducts(shopId, query);
  }

  /**
   * Name search is two-pass: `name LIKE 'term%'` first, and only when that returns nothing
   * does it retry with `name LIKE '%term%'` so a cashier typing a fragment of a long vendor
   * product name still gets suggestions. A non-empty prefix result is returned untouched —
   * the fallback never dilutes or reorders it, and never runs. A barcode is an identity
   * lookup and takes neither pass.
   */
  async searchProducts(
    shopId: string,
    query: { q?: string; barcode?: string; limit?: number },
  ): Promise<ProductSearchOutcome> {
    if (!query.q?.trim() && !query.barcode?.trim()) {
      throw new DomainError('VALIDATION_ERROR', 'Search requires q or barcode parameter');
    }

    const limit = query.limit ?? 50;

    if (query.barcode) {
      // Our own printed product QR encodes a URL; resolve it by product id (shop-scoped).
      const qrProductId = parseProductQrUrl(query.barcode);
      if (qrProductId) {
        const product = await this.deps.catalogRepo.findProduct(shopId, qrProductId);
        // findProduct also returns deactivated products; a barcode scan never does, so neither may a QR.
        return { products: product?.isActive ? [product] : [], matchMode: 'BARCODE' };
      }
      const products = await this.deps.catalogRepo.searchProducts(shopId, {
        barcode: query.barcode,
        limit,
      });
      return { products, matchMode: 'BARCODE' };
    }

    const q = query.q as string;
    const prefixMatches = await this.deps.catalogRepo.searchProducts(shopId, {
      q,
      limit,
      match: 'PREFIX',
    });
    if (prefixMatches.length > 0) {
      return { products: prefixMatches, matchMode: 'PREFIX' };
    }

    const containsMatches = await this.deps.catalogRepo.searchProducts(shopId, {
      q,
      limit,
      match: 'CONTAINS',
    });
    return { products: containsMatches, matchMode: 'CONTAINS' };
  }

  async createBatch(input: CreateBatchInput): Promise<ProductBatch> {
    validatePaise(input.purchasePricePaise);
    validatePaise(input.sellingPricePaise);
    validatePaise(input.mrpPaise);

    // sellingPricePaise is the ex-GST batch price (docs/domain/gst-on-top-pricing.md) — GST is
    // added and capped at mrpPaise at sale time (addGstCapped()), so there is nothing to reject
    // here: a high ex-GST price simply charges at MRP with a thinner margin, never above it.

    if (!input.batchNumber.trim()) {
      throw new DomainError('VALIDATION_ERROR', 'Batch number is required');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expiryDate)) {
      throw new DomainError('VALIDATION_ERROR', 'expiryDate must be YYYY-MM-DD');
    }
    if (!Number.isInteger(input.quantity) || input.quantity < 0) {
      throw new DomainError('VALIDATION_ERROR', 'quantity must be a non-negative integer');
    }

    const today = this.now().toISOString().slice(0, 10);
    this.deps.validateExpiryDate?.(input.expiryDate, today);

    const ts = this.now().toISOString();
    return this.deps.catalogRepo.createBatch({
      ...input,
      batchNumber: input.batchNumber.trim(),
      id: this.generateId(),
      createdAt: ts,
      updatedAt: ts,
    });
  }

  listBatches(productId: string): Promise<ProductBatch[]> {
    return this.deps.catalogRepo.listBatches(productId);
  }

  async importPharmacyLines(
    shopId: string,
    lines: PharmacyImportLineInput[],
  ): Promise<PharmacyImportSummary> {
    const results: PharmacyImportLineResult[] = [];
    let productsCreated = 0;
    let batchesAdded = 0;
    let batchesToppedUp = 0;
    let failed = 0;

    const usedBarcodes = new Set(await this.deps.catalogRepo.listBarcodes(shopId));

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const name = line.name.trim();
      const batchNumber = line.batchNumber.trim();
      const sellingPricePaise = line.sellingPricePaise ?? line.mrpPaise;
      const unitsPerPack =
        line.unitsPerPack != null && line.unitsPerPack >= 1 ? Math.trunc(line.unitsPerPack) : null;
      // MRP is entered as the whole strip when a strip size is set, and stored per tablet.
      const mrpPaise = unitsPerPack != null ? Math.round(line.mrpPaise / unitsPerPack) : line.mrpPaise;
      const unitSellingPricePaise =
        unitsPerPack != null ? Math.round(sellingPricePaise / unitsPerPack) : null;
      const packSize = line.packSize?.trim()
        ? line.packSize
        : unitsPerPack != null
          ? `${unitsPerPack} TABLET`
          : undefined;

      try {
        if (!name) {
          throw new DomainError('VALIDATION_ERROR', 'Product name is required');
        }

        const existingProduct = await this.deps.catalogRepo.findProductByName(shopId, name);
        let productId: string;
        let barcode: string;

        const quantity = line.quantity + (line.freeQuantity ?? 0);

        if (existingProduct) {
          productId = existingProduct.id;
          barcode = existingProduct.barcodes[0] ?? '';
          if (!barcode) {
            barcode = this.generateBarcode(usedBarcodes);
            usedBarcodes.add(barcode);
            await this.deps.catalogRepo.addProductBarcode(
              productId,
              barcode,
              this.now().toISOString(),
            );
          }
          const patch: Parameters<CatalogRepository['updateProduct']>[2] = {};
          if (line.gstRatePercent !== undefined) patch.gstRatePercent = line.gstRatePercent;
          if (line.hsnCode) patch.hsnCode = line.hsnCode;
          if (line.packSize) patch.packSize = line.packSize;
          if (Object.keys(patch).length > 0) {
            await this.deps.catalogRepo.updateProduct(
              shopId,
              productId,
              patch,
              this.now().toISOString(),
            );
          }
        } else {
          barcode = this.generateBarcode(usedBarcodes);
          usedBarcodes.add(barcode);
          const created = await this.createProduct({
            shopId,
            name,
            sellingPricePaise,
            isPharmacy: true,
            barcodes: [barcode],
            ...(line.gstRatePercent !== undefined ? { gstRatePercent: line.gstRatePercent } : {}),
            ...(line.hsnCode ? { hsnCode: line.hsnCode } : {}),
            ...(packSize ? { packSize } : {}),
            ...(unitsPerPack != null ? { unitsPerPack, unitSellingPricePaise } : {}),
          });
          productId = created.id;
          productsCreated++;
        }

        const batches = await this.deps.catalogRepo.listBatches(productId);
        const existingBatch = batches.find((batch) => batch.batchNumber === batchNumber);

        if (existingBatch) {
          await this.deps.catalogRepo.incrementBatchQuantity(
            existingBatch.id,
            quantity,
            this.now().toISOString(),
          );
          batchesToppedUp++;
          results.push({
            lineIndex: i,
            name,
            batchNumber,
            action: 'batch_topped_up',
            productId,
            barcode,
          });
        } else {
          await this.createBatch({
            productId,
            batchNumber,
            expiryDate: line.expiryDate,
            purchasePricePaise: line.purchasePricePaise,
            sellingPricePaise,
            mrpPaise,
            quantity,
            ...(unitsPerPack != null ? { unitsPerPack, unitSellingPricePaise } : {}),
          });
          batchesAdded++;
          results.push({
            lineIndex: i,
            name,
            batchNumber,
            action: existingProduct ? 'batch_added' : 'product_created',
            productId,
            barcode,
          });
        }
      } catch (err) {
        failed++;
        results.push({
          lineIndex: i,
          name,
          batchNumber,
          action: 'failed',
          error:
            err instanceof DomainError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err),
        });
      }
    }

    return {
      linesProcessed: lines.length,
      productsCreated,
      batchesAdded,
      batchesToppedUp,
      failed,
      results,
    };
  }
}
