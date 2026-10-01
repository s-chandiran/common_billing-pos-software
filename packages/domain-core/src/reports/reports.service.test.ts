import { describe, expect, it, vi } from 'vitest';
import { DomainError } from '../errors/domain-error.js';
import { ReportsService } from './reports.service.js';
import type { ReportsRepository } from './reports.types.js';

function createRepo(overrides: Partial<ReportsRepository> = {}): ReportsRepository {
  return {
    getDailySales: vi.fn().mockResolvedValue({
      date: '2026-08-30',
      saleCount: 2,
      totalPaise: 5000,
      payments: [],
    }),
    getSalesSummary: vi.fn().mockResolvedValue({
      from: '2026-08-01',
      to: '2026-08-30',
      saleCount: 10,
      totalPaise: 25000,
      averageSalePaise: 2500,
      payments: [],
    }),
    getGstSummary: vi.fn().mockResolvedValue({
      from: '2026-08-01',
      to: '2026-08-30',
      slabs: [],
      totals: { billCount: 0, grossPaise: 0, taxableValuePaise: 0, cgstPaise: 0, sgstPaise: 0, totalTaxPaise: 0 },
    }),
    getInventoryReport: vi.fn().mockResolvedValue({
      itemCount: 1,
      totalValuePaise: 10000,
      items: [],
    }),
    getProductSales: vi.fn().mockResolvedValue({
      from: '2026-08-01',
      to: '2026-08-30',
      query: null,
      truncated: false,
      rows: [],
    }),
    getPurchaseLines: vi.fn().mockResolvedValue({
      from: '2026-08-01',
      to: '2026-08-30',
      query: null,
      truncated: false,
      rows: [],
    }),
    getStockReport: vi.fn().mockResolvedValue({
      query: null,
      truncated: false,
      rows: [],
    }),
    getDashboardAnalytics: vi.fn().mockResolvedValue({
      todaysSaleCount: 0,
      todaysRevenuePaise: 0,
      totalProducts: 0,
      lowStockCount: 0,
      criticalStockCount: 0,
      lowStockThreshold: 5,
      inventoryValuePaise: 0,
      trend: [],
      topProducts: [],
      paymentMethods: [],
      lowStockItems: [],
      expiry: { expiredCount: 0, within7Count: 0, within30Count: 0, items: [] },
      recentSales: [],
    }),
    ...overrides,
  };
}

describe('ReportsService', () => {
  it('delegates daily sales to repository', async () => {
    const repo = createRepo();
    const service = new ReportsService(repo);
    const report = await service.getDailySales('default', '2026-08-30');
    expect(report.saleCount).toBe(2);
    expect(repo.getDailySales).toHaveBeenCalledWith('default', '2026-08-30');
  });

  it('rejects inverted date range', () => {
    const service = new ReportsService(createRepo());
    expect(() => service.getSalesSummary('default', '2026-08-30', '2026-08-01')).toThrow(DomainError);
  });

  it('rejects an inverted GST summary range and never reaches the repository', () => {
    const repo = createRepo();
    const service = new ReportsService(repo);
    expect(() => service.getGstSummary('default', '2026-08-30', '2026-08-01')).toThrow(DomainError);
    expect(repo.getGstSummary).not.toHaveBeenCalled();
  });

  it('rejects an inverted product-sales range and never reaches the repository', () => {
    const repo = createRepo();
    const service = new ReportsService(repo);
    expect(() => service.getProductSales('default', '2026-08-30', '2026-08-01', 'amlo')).toThrow(DomainError);
    expect(repo.getProductSales).not.toHaveBeenCalled();
  });

  it('passes a blank medicine find through as no filter', async () => {
    const repo = createRepo();
    const service = new ReportsService(repo);
    await service.getStockReport('default', '   ');
    expect(repo.getStockReport).toHaveBeenCalledWith('default', null);
  });
});
