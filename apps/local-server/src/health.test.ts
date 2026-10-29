import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('health endpoint', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let tempDir: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-test-'));
    process.env.DATABASE_PATH = join(tempDir, 'test.db');
    process.env.JWT_SECRET = 'test-jwt-secret-min-16-chars';
    const built = await buildApp();
    app = built.app;
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('GET /health returns healthy when DB is accessible', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.status).toBe('healthy');
    expect(body.database.readable).toBe(true);
    expect(body.database.writable).toBe(true);
  });

  it('GET /v1/health returns API envelope with requestId', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('healthy');
    expect(body.requestId).toBeDefined();
  });

  it('includes x-request-id header', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1' });
    expect(response.headers['x-request-id']).toBeDefined();
  });
});
