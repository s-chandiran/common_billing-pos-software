import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { buildApp } from './app.js';

// createBackup() shells out to mysqldump, which a bare dev host may not have (the API image does).
const hasMysqldump = spawnSync('mysqldump', ['--version']).status === 0;
// buildApp() needs a real database; CI has mysqldump but no DB_* settings, so skip there too.
const hasDatabase = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!hasMysqldump || !hasDatabase)('backup vertical slice', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let tempDir: string;
  let accessToken: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-backup-test-'));
    process.env.DATABASE_PATH = join(tempDir, 'test.db');
    process.env.BACKUP_DIR = join(tempDir, 'backups');
    process.env.JWT_SECRET = 'test-jwt-secret-min-16-chars';
    process.env.SEED_ADMIN_PASSWORD = 'admin123';

    const built = await buildApp();
    app = built.app;
    await app.ready();

    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'admin123' },
    });
    accessToken = login.json().data.accessToken;
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const authHeaders = () => ({ authorization: `Bearer ${accessToken}` });

  it('creates backup, lists it, and verifies integrity', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/backups',
      headers: authHeaders(),
    });
    expect(createRes.statusCode).toBe(201);
    const backup = createRes.json().data;
    expect(backup.filename).toMatch(/^pos-backup-/);
    expect(backup.checksumSha256).toHaveLength(64);

    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/backups',
      headers: authHeaders(),
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data.some((b: { id: string }) => b.id === backup.id)).toBe(true);

    const verifyRes = await app.inject({
      method: 'POST',
      url: `/v1/backups/${backup.id}/verify`,
      headers: authHeaders(),
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().data.valid).toBe(true);
    expect(verifyRes.json().data.checksumMatches).toBe(true);
    expect(verifyRes.json().data.dumpReadable).toBe(true);
  });

  it('detects corrupted backup file on verify', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/backups',
      headers: authHeaders(),
    });
    const backup = createRes.json().data;

    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/backups',
      headers: authHeaders(),
    });
    const full = listRes.json().data.find((b: { id: string }) => b.id === backup.id);
    const backupPath = join(process.env.BACKUP_DIR!, full.filename);

    const bytes = readFileSync(backupPath);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    writeFileSync(backupPath, bytes);

    const verifyRes = await app.inject({
      method: 'POST',
      url: `/v1/backups/${backup.id}/verify`,
      headers: authHeaders(),
    });

    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().data.valid).toBe(false);
    expect(verifyRes.json().data.checksumMatches).toBe(false);
  });
});
