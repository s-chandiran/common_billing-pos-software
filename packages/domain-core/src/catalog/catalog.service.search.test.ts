import { describe, expect, it, vi } from 'vitest';
import { CatalogService } from './catalog.service.js';
import { DomainError } from '../errors/domain-error.js';
import type { CatalogRepository, Product } from './catalog.types.js';

type SearchQuery = Parameters<CatalogRepository['searchProducts']>[1];
type SearchCall = { shopId: string; query: SearchQuery };

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod-1',
    shopId: 'shop-1',
    categoryId: null,
    name: 'Amlodipine Besylate 5 mg Tabs',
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

/**
 * A repository that records every search it is asked for, so the tests can assert not just
 * the result but how many queries produced it — the two-pass contract is as much about the
 * calls that must *not* happen as the ones that must.
 */
function makeService(results: Product[][]) {
  const calls: SearchCall[] = [];
  let index = 0;
  const searchProducts = vi.fn(async (shopId: string, query: SearchQuery) => {
    calls.push({ shopId, query });
    return results[index++] ?? [];
  });
  const service = new CatalogService({
    catalogRepo: { searchProducts } as unknown as CatalogRepository,
  });
  return { service, calls };
}

describe('CatalogService.searchProducts', () => {
  it('treats a barcode as an identity lookup — one query, no name passes', async () => {
    const { service, calls } = makeService([[makeProduct()]]);

    const result = await service.searchProducts('shop-1', { barcode: '8901234567890' });

    expect(result.matchMode).toBe('BARCODE');
    expect(result.products).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.query.match).toBeUndefined();
    expect(calls[0]?.query.barcode).toBe('8901234567890');
  });

  it('returns prefix matches without ever running the contains pass', async () => {
    const { service, calls } = makeService([[makeProduct()]]);

    const result = await service.searchProducts('shop-1', { q: 'amlo' });

    expect(result.matchMode).toBe('PREFIX');
    expect(result.products).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.query.match).toBe('PREFIX');
    expect(calls.some((c) => c.query.match === 'CONTAINS')).toBe(false);
  });

  it('falls back to contains only after the prefix pass comes back empty', async () => {
    const { service, calls } = makeService([[], [makeProduct()]]);

    const result = await service.searchProducts('shop-1', { q: 'ba' });

    expect(result.matchMode).toBe('CONTAINS');
    expect(result.products).toHaveLength(1);
    expect(calls.map((c) => c.query.match)).toEqual(['PREFIX', 'CONTAINS']);
  });

  it('reports an empty contains result as CONTAINS with no products', async () => {
    const { service, calls } = makeService([[], []]);

    const result = await service.searchProducts('shop-1', { q: 'zzzz' });

    expect(result.matchMode).toBe('CONTAINS');
    expect(result.products).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('rejects an empty query before touching the repository', async () => {
    const { service, calls } = makeService([]);

    await expect(service.searchProducts('shop-1', { q: '   ' })).rejects.toBeInstanceOf(
      DomainError,
    );
    expect(calls).toHaveLength(0);
  });

  it('gives both passes the same shop and the same limit', async () => {
    const { service, calls } = makeService([[], []]);

    await service.searchProducts('shop-1', { q: 'ba', limit: 10 });

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.shopId).toBe('shop-1');
      expect(call.query.limit).toBe(10);
      expect(call.query.q).toBe('ba');
    }
  });

  it('defaults both passes to the same limit when the caller gives none', async () => {
    const { service, calls } = makeService([[], []]);

    await service.searchProducts('shop-1', { q: 'ba' });

    expect(calls.map((c) => c.query.limit)).toEqual([50, 50]);
  });
});
