import { readFileSync } from 'node:fs';
import { config } from 'dotenv';
import { CatalogService } from '@retail-pos/domain-core';
import { validateBatchExpiryDate } from '@retail-pos/domain-pharmacy';
import { pharmacyImportSchema } from '@retail-pos/shared-validation';
import { toPaise } from '@retail-pos/shared-utils';
import { createDatabaseConnection } from '../src/infrastructure/database/connection.js';
import { SqliteCatalogRepository } from '../src/infrastructure/database/repositories/catalog.repository.js';

config();

const DEFAULT_SHOP_ID = process.env.SHOP_ID ?? 'default';

async function main() {
  const jsonPath = process.argv[2];
  if (!jsonPath) {
    console.error('Usage: pnpm --filter @retail-pos/local-server run import:invoice <path-to-invoice.json>');
    process.exit(1);
  }

  const raw = JSON.parse(readFileSync(jsonPath, 'utf-8'));
  const lines = pharmacyImportSchema.parse(raw);

  const { db, pool, close } = createDatabaseConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'pos',
  });
  const catalogRepo = new SqliteCatalogRepository(db, pool);
  const catalogService = new CatalogService({
    catalogRepo,
    validateExpiryDate: validateBatchExpiryDate,
  });

  try {
    const summary = await catalogService.importPharmacyLines(
      DEFAULT_SHOP_ID,
      lines.map((line) => ({
        name: line.name,
        batchNumber: line.batchNumber,
        expiryDate: line.expiryDate,
        mrpPaise: toPaise(line.mrp),
        purchasePricePaise: toPaise(line.saleRate),
        sellingPricePaise: toPaise(line.mrp),
        quantity: line.quantity,
      })),
    );

    for (const result of summary.results) {
      if (result.action === 'failed') {
        console.error(`! FAILED  ${result.name} [${result.batchNumber}]: ${result.error}`);
        continue;
      }

      const label =
        result.action === 'product_created'
          ? '* product created'
          : result.action === 'batch_added'
            ? '+ batch added'
            : '~ topped up';
      console.log(`${label}  ${result.name} [${result.batchNumber}]`);
    }

    console.log('\n--- Import summary ---');
    console.log(`Lines processed: ${summary.linesProcessed}`);
    console.log(`Products created: ${summary.productsCreated}`);
    console.log(`Batches added: ${summary.batchesAdded}`);
    console.log(`Batches topped up (re-run): ${summary.batchesToppedUp}`);
    console.log(`Failed: ${summary.failed}`);

    if (summary.failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await close();
  }
}

main().catch((err) => {
  console.error('Import failed:', err);
  process.exit(1);
});
