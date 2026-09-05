import { DomainError } from '../errors/domain-error.js';
import type { ReportsRepository } from './reports.types.js';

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

  getInventoryReport(shopId: string) {
    return this.reportsRepo.getInventoryReport(shopId);
  }

  getDashboardAnalytics(shopId: string, days = 14, lowStockThreshold = 5) {
    const safeDays = Math.min(Math.max(days, 1), 90);
    const safeThreshold = Math.max(lowStockThreshold, 0);
    return this.reportsRepo.getDashboardAnalytics(shopId, safeDays, safeThreshold);
  }
}
