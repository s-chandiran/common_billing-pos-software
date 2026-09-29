import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { DomainError } from '@retail-pos/domain-core';
import type { DbClient, MysqlConnectionConfig } from '../infrastructure/database/connection.js';

const execFileAsync = promisify(execFile);

export interface BackupRecord {
  id: string;
  shopId: string;
  filename: string;
  filePath: string;
  fileSizeBytes: number;
  checksumSha256: string;
  status: 'COMPLETED' | 'FAILED';
  verifiedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface CreateBackupInput {
  shopId: string;
  db: MysqlConnectionConfig;
  backupDir: string;
  createdBy: string | null;
}

export interface BackupVerifyResult {
  id: string;
  valid: boolean;
  checksumMatches: boolean;
  dumpReadable: boolean;
  verifiedAt: string;
}

export class BackupService {
  constructor(private readonly db: DbClient) {}

  async listBackups(shopId: string): Promise<BackupRecord[]> {
    const rows = await this.db.all<{
      id: string;
      shop_id: string;
      filename: string;
      file_path: string;
      file_size_bytes: number;
      checksum_sha256: string;
      status: string;
      verified_at: string | null;
      created_by: string | null;
      created_at: string;
    }>(
      `SELECT id, shop_id, filename, file_path, file_size_bytes, checksum_sha256,
              status, verified_at, created_by, created_at
       FROM backups WHERE shop_id = ? ORDER BY created_at DESC`,
      shopId,
    );

    return rows.map(mapBackupRow);
  }

  async findBackup(shopId: string, backupId: string): Promise<BackupRecord | null> {
    const row = await this.db.get<{
      id: string;
      shop_id: string;
      filename: string;
      file_path: string;
      file_size_bytes: number;
      checksum_sha256: string;
      status: string;
      verified_at: string | null;
      created_by: string | null;
      created_at: string;
    }>(
      `SELECT id, shop_id, filename, file_path, file_size_bytes, checksum_sha256,
              status, verified_at, created_by, created_at
       FROM backups WHERE shop_id = ? AND id = ?`,
      shopId,
      backupId,
    );

    return row ? mapBackupRow(row) : null;
  }

  /** Logical backup via mysqldump — InnoDB-safe (no downtime) thanks to --single-transaction.
   *  Intended to also run on an OS-level cron on the VPS, independent of this API process. */
  async createBackup(input: CreateBackupInput): Promise<BackupRecord> {
    mkdirSync(input.backupDir, { recursive: true });

    const createdAt = new Date().toISOString();
    const backupId = crypto.randomUUID();
    const filename = `pos-backup-${createdAt.replace(/[:.]/g, '-')}-${input.shopId}.sql`;
    const filePath = join(input.backupDir, filename);

    try {
      await execFileAsync(
        'mysqldump',
        [
          '--single-transaction',
          `--host=${input.db.host}`,
          `--port=${input.db.port}`,
          `--user=${input.db.user}`,
          input.db.database,
          `--result-file=${filePath}`,
        ],
        { env: { ...process.env, MYSQL_PWD: input.db.password } },
      );
    } catch (err) {
      // The real error goes to the server log; the client gets a bare message. mysqldump's
      // stderr echoes the command line it was given — host, port and DB user — and this
      // response crosses the network to a browser.
      console.error('mysqldump failed', err);
      throw new DomainError(
        'INTERNAL_ERROR',
        'Backup failed while running mysqldump. Check the server logs.',
      );
    }

    const fileSizeBytes = statSync(filePath).size;
    const checksumSha256 = sha256File(filePath);

    await this.db.run(
      `INSERT INTO backups (
        id, shop_id, filename, file_path, file_size_bytes, checksum_sha256,
        status, verified_at, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'COMPLETED', NULL, ?, ?)`,
      backupId,
      input.shopId,
      filename,
      filePath,
      fileSizeBytes,
      checksumSha256,
      input.createdBy,
      createdAt,
    );

    const created = await this.findBackup(input.shopId, backupId);
    if (!created) {
      throw new DomainError('INTERNAL_ERROR', 'Failed to record backup metadata');
    }
    return created;
  }

  /** Checksum + smoke-check that the dump file still contains SQL — does not
   *  spin up a scratch database to fully restore-and-verify (see docs/14). */
  async verifyBackup(shopId: string, backupId: string): Promise<BackupVerifyResult> {
    const backup = await this.findBackup(shopId, backupId);
    if (!backup) {
      throw new DomainError('NOT_FOUND', 'Backup not found');
    }

    if (!existsSync(backup.filePath)) {
      throw new DomainError('NOT_FOUND', 'Backup file missing on disk');
    }

    const verifiedAt = new Date().toISOString();
    const checksumMatches = sha256File(backup.filePath) === backup.checksumSha256;

    let dumpReadable = false;
    if (checksumMatches) {
      try {
        const head = readFileSync(backup.filePath, { encoding: 'utf8', flag: 'r' }).slice(0, 4096);
        dumpReadable = head.includes('CREATE TABLE');
      } catch {
        dumpReadable = false;
      }
    }

    const valid = checksumMatches && dumpReadable;

    await this.db.run('UPDATE backups SET verified_at = ? WHERE id = ?', verifiedAt, backupId);

    return {
      id: backupId,
      valid,
      checksumMatches,
      dumpReadable,
      verifiedAt,
    };
  }
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function mapBackupRow(row: {
  id: string;
  shop_id: string;
  filename: string;
  file_path: string;
  file_size_bytes: number;
  checksum_sha256: string;
  status: string;
  verified_at: string | null;
  created_by: string | null;
  created_at: string;
}): BackupRecord {
  return {
    id: row.id,
    shopId: row.shop_id,
    filename: basename(row.filename),
    filePath: row.file_path,
    fileSizeBytes: row.file_size_bytes,
    checksumSha256: row.checksum_sha256,
    status: row.status as BackupRecord['status'],
    verifiedAt: row.verified_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}
