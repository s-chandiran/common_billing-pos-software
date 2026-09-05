import { generateEan13, validatePaise } from '@retail-pos/shared-utils';
import { DomainError } from '../errors/domain-error.js';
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

  listProducts(shopId: string, limit?: number): Promise<Product[]> {
    return this.deps.catalogRepo.listProducts(shopId, limit ?? 500);
  }

  searchProducts(
    shopId: string,
    query: { q?: string; barcode?: string; limit?: number },
  ): Promise<Product[]> {
    if (!query.q?.trim() && !query.barcode?.trim()) {
      throw new DomainError('VALIDATION_ERROR', 'Search requires q or barcode parameter');
    }
    return this.deps.catalogRepo.searchProducts(shopId, {
      ...(query.q ? { q: query.q } : {}),
      ...(query.barcode ? { barcode: query.barcode } : {}),
      limit: query.limit ?? 50,
    });
  }

  async createBatch(input: CreateBatchInput): Promise<ProductBatch> {
    validatePaise(input.purchasePricePaise);
    validatePaise(input.sellingPricePaise);
    validatePaise(input.mrpPaise);

    if (input.sellingPricePaise > input.mrpPaise) {
      throw new DomainError('VALIDATION_ERROR', 'sellingPricePaise cannot exceed mrpPaise');
    }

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
            ...(line.packSize ? { packSize: line.packSize } : {}),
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
            mrpPaise: line.mrpPaise,
            quantity,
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
