import { describe, expect, it, vi } from 'vitest';
import { CatalogService } from './catalog.service.js';
import type {
  CatalogRepository,
  Product,
  ProductBatch,
} from './catalog.types.js';

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod-1',
    shopId: 'shop-1',
    categoryId: null,
    name: 'Paracetamol 500mg',
    sku: null,
    sellingPricePaise: 2500,
    isActive: true,
    isPharmacy: true,
    gstRatePercent: 5,
    hsnCode: null,
    packSize: null,
    unitsPerPack: null,
    unitSellingPricePaise: null,
    barcodes: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeBatch(overrides: Partial<ProductBatch> = {}): ProductBatch {
  return {
    id: 'batch-1',
    productId: 'prod-1',
    batchNumber: 'BATCH-A',
    expiryDate: '2027-12-31',
    purchasePricePaise: 1500,
    sellingPricePaise: 2500,
    mrpPaise: 3000,
    quantity: 10,
    unitsPerPack: null,
    unitSellingPricePaise: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRepo(overrides: Partial<CatalogRepository> = {}): CatalogRepository {
  return {
    createCategory: vi.fn(),
    listCategories: vi.fn(async () => []),
    findCategory: vi.fn(),
    createProduct: vi.fn(async (input) =>
      makeProduct({ id: input.id, name: input.name, barcodes: input.barcodes ?? [] }),
    ),
    updateProduct: vi.fn(),
    findProduct: vi.fn(),
    findProductByName: vi.fn(async () => null),
    listProducts: vi.fn(async () => ({ products: [], total: 0 })),
    searchProducts: vi.fn(async () => []),
    listBarcodes: vi.fn(async () => []),
    addProductBarcode: vi.fn(async () => undefined),
    createBatch: vi.fn(async (input) =>
      makeBatch({
        id: input.id,
        productId: input.productId,
        batchNumber: input.batchNumber,
        quantity: input.quantity,
      }),
    ),
    listBatches: vi.fn(async () => []),
    findBatch: vi.fn(),
    incrementBatchQuantity: vi.fn(async (id, delta) =>
      makeBatch({ id, quantity: 10 + delta }),
    ),
    ...overrides,
  };
}

describe('CatalogService.importPharmacyLines', () => {
  it('creates pharmacy product and batch for a new line', async () => {
    const catalogRepo = makeRepo();
    const service = new CatalogService({
      catalogRepo,
      validateExpiryDate: () => undefined,
      generateId: () => 'new-prod-id',
      generateBarcode: () => '2000000000008',
      now: () => new Date('2026-08-31T00:00:00.000Z'),
    });

    const summary = await service.importPharmacyLines('shop-1', [
      {
        name: 'Paracetamol 500mg',
        batchNumber: 'BATCH-A',
        expiryDate: '2027-12-31',
        mrpPaise: 3000,
        purchasePricePaise: 1500,
        quantity: 20,
      },
    ]);

    expect(summary.productsCreated).toBe(1);
    expect(summary.batchesAdded).toBe(1);
    expect(summary.failed).toBe(0);
    expect(summary.results[0]?.action).toBe('product_created');
    expect(summary.results[0]?.barcode).toBe('2000000000008');
    expect(catalogRepo.createProduct).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: 'shop-1',
        name: 'Paracetamol 500mg',
        isPharmacy: true,
        sellingPricePaise: 3000,
        barcodes: ['2000000000008'],
      }),
    );
  });

  it('stores HSN, pack, GST and free quantity from a purchase line', async () => {
    const catalogRepo = makeRepo();
    const service = new CatalogService({
      catalogRepo,
      validateExpiryDate: () => undefined,
      generateId: () => 'new-prod-id',
      generateBarcode: () => '2000000000008',
      now: () => new Date('2026-08-31T00:00:00.000Z'),
    });

    await service.importPharmacyLines('shop-1', [
      {
        name: 'Amlodipine 5 mg Tabs',
        batchNumber: '169AM13',
        expiryDate: '2028-05-31',
        mrpPaise: 5365,
        purchasePricePaise: 590,
        quantity: 30,
        freeQuantity: 2,
        hsnCode: '300490',
        packSize: '10x10',
        gstRatePercent: 12,
      },
    ]);

    expect(catalogRepo.createProduct).toHaveBeenCalledWith(
      expect.objectContaining({
        hsnCode: '300490',
        packSize: '10x10',
        gstRatePercent: 12,
      }),
    );
    expect(catalogRepo.createBatch).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 32 }),
    );
  });

  it('stores a strip as whole-strip ex-GST sale price and per-tablet MRP', async () => {
    const catalogRepo = makeRepo();
    const service = new CatalogService({
      catalogRepo,
      validateExpiryDate: () => undefined,
      generateId: () => 'new-prod-id',
      generateBarcode: () => '2000000000008',
      now: () => new Date('2026-08-31T00:00:00.000Z'),
    });

    await service.importPharmacyLines('shop-1', [
      {
        name: 'SWASACE P',
        batchNumber: 'B1',
        expiryDate: '2028-08-30',
        mrpPaise: 5300,
        purchasePricePaise: 1200,
        sellingPricePaise: 3000,
        quantity: 200,
        unitsPerPack: 20,
      },
    ]);

    expect(catalogRepo.createProduct).toHaveBeenCalledWith(
      expect.objectContaining({
        sellingPricePaise: 3000,
        unitsPerPack: 20,
        unitSellingPricePaise: 150,
        packSize: '20 TABLET',
      }),
    );
    expect(catalogRepo.createBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        sellingPricePaise: 3000,
        mrpPaise: 265,
        unitsPerPack: 20,
        unitSellingPricePaise: 150,
        quantity: 200,
      }),
    );
  });

  it('tops up quantity when the same product and batch already exist', async () => {
    const existing = makeProduct();
    const existingBatch = makeBatch();
    const catalogRepo = makeRepo({
      findProductByName: vi.fn(async () => existing),
      listBatches: vi.fn(async () => [existingBatch]),
    });
    const service = new CatalogService({
      catalogRepo,
      validateExpiryDate: () => undefined,
      now: () => new Date('2026-08-31T00:00:00.000Z'),
    });

    const summary = await service.importPharmacyLines('shop-1', [
      {
        name: 'Paracetamol 500mg',
        batchNumber: 'BATCH-A',
        expiryDate: '2027-12-31',
        mrpPaise: 3000,
        purchasePricePaise: 1500,
        quantity: 5,
      },
    ]);

    expect(summary.productsCreated).toBe(0);
    expect(summary.batchesToppedUp).toBe(1);
    expect(summary.results[0]?.action).toBe('batch_topped_up');
    expect(catalogRepo.incrementBatchQuantity).toHaveBeenCalledWith(
      'batch-1',
      5,
      '2026-08-31T00:00:00.000Z',
    );
  });

  it('records failed lines without aborting the rest of the import', async () => {
    let batchCreates = 0;
    const catalogRepo = makeRepo({
      createBatch: vi.fn(async (input) => {
        batchCreates++;
        if (batchCreates === 1) {
          throw new Error('batch insert failed');
        }
        return makeBatch({
          id: input.id,
          productId: input.productId,
          batchNumber: input.batchNumber,
          quantity: input.quantity,
        });
      }),
    });
    const service = new CatalogService({
      catalogRepo,
      validateExpiryDate: () => undefined,
      generateId: () => 'new-prod-id',
      now: () => new Date('2026-08-31T00:00:00.000Z'),
    });

    const summary = await service.importPharmacyLines('shop-1', [
      {
        name: 'Broken Med',
        batchNumber: 'B1',
        expiryDate: '2027-12-31',
        mrpPaise: 1000,
        purchasePricePaise: 500,
        quantity: 1,
      },
      {
        name: 'Good Med',
        batchNumber: 'B2',
        expiryDate: '2027-12-31',
        mrpPaise: 1000,
        purchasePricePaise: 500,
        quantity: 1,
      },
    ]);

    expect(summary.failed).toBe(1);
    expect(summary.productsCreated).toBe(2);
    expect(summary.batchesAdded).toBe(1);
    expect(summary.results[0]?.action).toBe('failed');
    expect(summary.results[1]?.action).toBe('product_created');
  });
});
