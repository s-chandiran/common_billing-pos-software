import { randomUUID } from 'node:crypto';
import type { DbClient } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { SqliteReportsRepository, shopLocalClock } from '../infrastructure/database/repositories/reports.repository.js';
import { dailyReportMail, testEmailMail } from '../infrastructure/email/daily-report-mail.js';
import {
  classifySmtpError,
  sendSmtpMail,
  verifySmtp,
  type SmtpAccount,
} from '../infrastructure/email/smtp.js';
import { notifyMode } from '../infrastructure/notifications/channels/index.js';
import { AppError } from '../shared/errors/app-error.js';
import { getShopSettings } from './settings.service.js';
import { getEmailConfig, setGroup, type EmailConfig } from './integration-settings.service.js';

const MAX_ATTEMPTS = 5;
const STALE_SENDING_MINUTES = 10;
const BACKOFF_SECONDS = [60, 300, 900, 3600];
const TICK_MS = 60_000;

export interface EmailReportStatus {
  reportDate: string;
  status: string;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
}

interface ReportLogger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

function previousDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() - 1);
  return parsed.toISOString().slice(0, 10);
}

/** Yesterday is always due (overnight catch-up). Today is due once the shop-local hour
 *  has reached the configured send hour. Nothing older than yesterday is sent. */
export function dueReportDates(date: string, hour: number, reportHour: number): string[] {
  const dates = [previousDate(date)];
  if (hour >= reportHour) dates.push(date);
  return dates;
}

export function missingSmtpFields(config: EmailConfig): string[] {
  const missing: string[] = [];
  if (!config.smtpHost) missing.push('SMTP host');
  if (!config.smtpUser) missing.push('SMTP username');
  if (!config.smtpPassword) missing.push('SMTP password');
  if (!config.fromAddress) missing.push('From email');
  return missing;
}

function toAccount(config: EmailConfig): SmtpAccount {
  const missing = missingSmtpFields(config);
  if (missing.length > 0) {
    throw new AppError(
      'INCOMPLETE_CONFIG',
      `Email is not fully configured: ${missing.join(', ')}.`,
      422,
    );
  }
  return {
    host: config.smtpHost!,
    port: config.smtpPort,
    secure: config.smtpSecure,
    user: config.smtpUser!,
    password: config.smtpPassword!,
    fromAddress: config.fromAddress!,
    fromName: config.fromName,
  };
}

function asIso(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export async function getLatestEmailReport(
  db: DbClient,
  shopId: string,
): Promise<EmailReportStatus | null> {
  const row = await db.get<{
    report_date: string;
    status: string;
    attempts: number;
    last_error: string | null;
    sent_at: Date | string | null;
  }>(
    `SELECT report_date, status, attempts, last_error, sent_at
       FROM email_report_runs
      WHERE shop_id = ?
      ORDER BY report_date DESC
      LIMIT 1`,
    shopId,
  );
  if (!row) return null;
  return {
    reportDate: row.report_date,
    status: row.status,
    attempts: Number(row.attempts),
    lastError: row.last_error,
    sentAt: asIso(row.sent_at),
  };
}

async function auditConnectionTest(
  db: DbClient,
  shopId: string,
  actorUserId: string | null,
  fromAddress: string | null,
  toAddress: string | null,
  ok: boolean,
  error: string | null,
): Promise<void> {
  try {
    await writeAuditLog(db, {
      shopId,
      userId: actorUserId,
      action: 'EMAIL_CONNECTION_TESTED',
      entityType: 'app_setting',
      entityId: 'email',
      metadata: { ok, fromAddress, toAddress, error },
    });
  } catch {
    // The test result is what the operator is waiting on. A failed audit row must not hide it.
  }
}

/**
 * Logs in, then sends one message from the saved From address to the saved MD address.
 * The request body never names a recipient — that would turn the pharmacy SMTP into an open relay.
 */
export async function testEmailConnection(
  db: DbClient,
  shopId: string,
  actorUserId: string | null,
): Promise<{ ok: true; detail: string }> {
  const config = await getEmailConfig(db, shopId);
  const fromAddress = config.fromAddress;
  const toAddress = config.mdRecipient;
  try {
    if (!toAddress) {
      throw new AppError('INCOMPLETE_CONFIG', 'Set the MD email address and save it first.', 422);
    }
    const account = toAccount(config);
    const shop = await getShopSettings(db, shopId);
    const mail = testEmailMail(shop?.name ?? 'Pharmacy', account.fromAddress);
    await verifySmtp(account);
    await sendSmtpMail(account, { to: toAddress, ...mail });
    await setGroup(db, shopId, 'email', { smtp_verified: true, md_verified: true }, actorUserId);
    await auditConnectionTest(db, shopId, actorUserId, fromAddress, toAddress, true, null);
    return {
      ok: true,
      detail: `Test email sent from ${account.fromAddress} to ${toAddress}.`,
    };
  } catch (err) {
    const failure =
      err instanceof AppError
        ? { message: err.message, retryable: false }
        : classifySmtpError(err, config.smtpPassword ?? '');
    await auditConnectionTest(db, shopId, actorUserId, fromAddress, toAddress, false, failure.message);
    if (err instanceof AppError) throw err;
    throw new AppError('INCOMPLETE_CONFIG', failure.message, 422);
  }
}

async function claimRun(db: DbClient, shopId: string, reportDate: string, token: string): Promise<boolean> {
  await db.run(
    `INSERT INTO email_report_runs (shop_id, report_date, status, next_attempt_at)
     VALUES (?, ?, 'pending', UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE shop_id = shop_id`,
    shopId,
    reportDate,
  );
  const { changes } = await db.run(
    `UPDATE email_report_runs
        SET status = 'sending',
            attempts = attempts + 1,
            locked_by = ?,
            locked_at = UTC_TIMESTAMP()
      WHERE shop_id = ? AND report_date = ?
        AND attempts < ?
        AND next_attempt_at <= UTC_TIMESTAMP()
        AND (
          status IN ('pending', 'failed')
          OR (status = 'sending' AND locked_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE))
        )`,
    token,
    shopId,
    reportDate,
    MAX_ATTEMPTS,
    STALE_SENDING_MINUTES,
  );
  return changes > 0;
}

async function markRunSent(db: DbClient, shopId: string, reportDate: string, token: string): Promise<void> {
  await db.run(
    `UPDATE email_report_runs
        SET status = 'sent', sent_at = UTC_TIMESTAMP(), last_error = NULL,
            locked_by = NULL, locked_at = NULL
      WHERE shop_id = ? AND report_date = ? AND locked_by = ?`,
    shopId,
    reportDate,
    token,
  );
}

async function markRunFailed(
  db: DbClient,
  shopId: string,
  reportDate: string,
  token: string,
  error: string,
  attempts: number,
  retryable: boolean,
): Promise<void> {
  const delay = retryable
    ? (BACKOFF_SECONDS[Math.min(Math.max(attempts - 1, 0), BACKOFF_SECONDS.length - 1)] ?? 3600)
    : 0;
  const attemptsLeft = retryable ? attempts : MAX_ATTEMPTS;
  await db.run(
    `UPDATE email_report_runs
        SET status = 'failed', last_error = ?, attempts = ?, locked_by = NULL, locked_at = NULL,
            next_attempt_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND)
      WHERE shop_id = ? AND report_date = ? AND locked_by = ?`,
    error,
    attemptsLeft,
    delay,
    shopId,
    reportDate,
    token,
  );
}

async function deliverOne(
  db: DbClient,
  reports: SqliteReportsRepository,
  shopId: string,
  reportDate: string,
  config: EmailConfig,
  log: ReportLogger,
): Promise<void> {
  const token = randomUUID();
  const claimed = await claimRun(db, shopId, reportDate, token);
  if (!claimed) return;

  const attemptRow = await db.get<{ attempts: number }>(
    `SELECT attempts FROM email_report_runs WHERE shop_id = ? AND report_date = ? AND locked_by = ?`,
    shopId,
    reportDate,
    token,
  );
  const attempts = Number(attemptRow?.attempts ?? 1);
  const account = toAccount(config);

  try {
    const report = await reports.getDailySales(shopId, reportDate);
    const shop = await getShopSettings(db, shopId);
    const mail = dailyReportMail(shop?.name ?? 'Pharmacy', report);
    await sendSmtpMail(account, { to: config.mdRecipient!, ...mail });
    await markRunSent(db, shopId, reportDate, token);
    try {
      await writeAuditLog(db, {
        shopId,
        userId: null,
        action: 'DAILY_REPORT_SENT',
        entityType: 'email_report_run',
        entityId: reportDate,
        metadata: { recipient: config.mdRecipient, saleCount: report.saleCount },
      });
    } catch (auditErr) {
      log.error({ err: auditErr, shopId, reportDate }, 'daily report audit write failed after send');
    }
  } catch (err) {
    const failure =
      err instanceof AppError
        ? { message: err.message, retryable: false }
        : classifySmtpError(err, account.password);
    await markRunFailed(db, shopId, reportDate, token, failure.message, attempts, failure.retryable);
    log.error({ shopId, reportDate, attempts, retryable: failure.retryable }, 'daily report send failed');
  }
}

async function tick(db: DbClient, log: ReportLogger): Promise<void> {
  if (notifyMode() !== 'live') return;

  const shops = await db.all<{ shop_id: string }>(
    `SELECT DISTINCT shop_id
       FROM app_settings
      WHERE setting_key = 'email.report_enabled' AND value_text = 'true'`,
  );
  const clock = shopLocalClock();
  const reports = new SqliteReportsRepository(db);

  for (const shop of shops) {
    const config = await getEmailConfig(db, shop.shop_id);
    if (!config.reportEnabled || !config.smtpVerified || !config.mdVerified) continue;
    if (!config.mdRecipient || missingSmtpFields(config).length > 0) continue;

    for (const reportDate of dueReportDates(clock.date, clock.hour, config.reportHour)) {
      await deliverOne(db, reports, shop.shop_id, reportDate, config, log);
    }
  }
}

/**
 * Polls once a minute for pharmacies whose daily MD report is due.
 * Started only from the server entrypoint, same reason as the WhatsApp drain:
 * tests build the app directly and must not spawn this timer.
 */
export function startDailyReportSchedule(db: DbClient, log: ReportLogger): NodeJS.Timeout {
  log.info(
    { mode: notifyMode() },
    `Daily email reports: ${notifyMode() === 'live' ? 'LIVE' : 'SANDBOX'}`,
  );
  const timer = setInterval(() => {
    void tick(db, log).catch((err) => log.error({ err }, 'daily report tick failed'));
  }, TICK_MS);
  timer.unref();
  return timer;
}
