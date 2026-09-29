import { DomainError } from '../errors/domain-error.js';
import type { DashboardRange, ReportsRepository } from './reports.types.js';

const MAX_DASHBOARD_DAYS = 90;

export class ReportsService {
  constructor(private readonly reportsRepo: ReportsRepository) {}

  getDailySales(shopId: string, date: string) {
    return this.reportsRepo.getDailySales(shopId, date);
  }

  getSalesSummary(shopId: string, from: string, to: string) {
    if (from > to) {
      throw new DomainError('VALIDATION_ERROR', 'from date must be on or before to date');
    }
    return this.reportsRepo.getSalesSummary(shopId, from, to);
  }

  getGstSummary(shopId: string, from: string, to: string) {
    if (from > to) {
      throw new DomainError('VALIDATION_ERROR', 'from date must be on or before to date');
    }
    return this.reportsRepo.getGstSummary(shopId, from, to);
  }

  getInventoryReport(shopId: string) {
    return this.reportsRepo.getInventoryReport(shopId);
  }

  getDashboardAnalytics(shopId: string, days = 14, lowStockThreshold = 5, range?: DashboardRange) {
    const safeDays = Math.min(Math.max(days, 1), 90);
    const safeThreshold = Math.max(lowStockThreshold, 0);
    if (range) {
      if (range.from > range.to) {
        throw new DomainError('VALIDATION_ERROR', 'from date must be on or before to date');
      }
      const span = (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86_400_000 + 1;
      if (span > MAX_DASHBOARD_DAYS) {
        throw new DomainError('VALIDATION_ERROR', `Custom range cannot exceed ${MAX_DASHBOARD_DAYS} days`);
      }
    }
    return this.reportsRepo.getDashboardAnalytics(shopId, safeDays, safeThreshold, range);
  }
}
