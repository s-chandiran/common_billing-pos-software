import { describe, expect, it } from 'vitest';
import { dueReportDates, missingSmtpFields } from './application/email-report.service.js';
import {
  emailVerificationClears,
  type EmailConfig,
} from './application/integration-settings.service.js';
import { escapeHtml } from './infrastructure/email/daily-report-mail.js';
import { classifySmtpError } from './infrastructure/email/smtp.js';

const current: EmailConfig = {
  reportEnabled: true,
  reportHour: 21,
  smtpHost: 'smtp.example.com',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: 'bills@example.com',
  smtpPassword: 'secret',
  fromAddress: 'bills@example.com',
  fromName: 'Pharmacy',
  mdRecipient: 'md@example.com',
  smtpVerified: true,
  mdVerified: true,
};

describe('daily MD email', () => {
  it('sends yesterday as catch-up, and today only once the send hour has passed', () => {
    expect(dueReportDates('2026-09-26', 10, 21)).toEqual(['2026-09-25']);
    expect(dueReportDates('2026-09-26', 21, 21)).toEqual(['2026-09-25', '2026-09-26']);
    expect(dueReportDates('2026-09-26', 0, 0)).toEqual(['2026-09-25', '2026-09-26']);
  });

  it('names every SMTP field the test connection still needs', () => {
    expect(missingSmtpFields({ ...current, smtpHost: null, fromAddress: null })).toEqual([
      'SMTP host',
      'From email',
    ]);
  });

  it('drops verification when the mailbox or the MD address changes', () => {
    expect(emailVerificationClears(current, { report_hour: 22 })).toEqual({});
    expect(emailVerificationClears(current, { md_recipient: 'other@example.com' })).toEqual({
      md_verified: false,
    });
    expect(emailVerificationClears(current, { smtp_password: 'new' })).toEqual({
      smtp_verified: false,
      md_verified: false,
    });
    expect(emailVerificationClears(current, { from_address: 'other@example.com' })).toEqual({
      smtp_verified: false,
      md_verified: false,
    });
  });

  it('escapes a shop name before it is placed in the email HTML', () => {
    expect(escapeHtml(`A & B <MD>`)).toBe('A &amp; B &lt;MD&gt;');
  });

  it('retries a timeout and stops on a bad login or an unknown host', () => {
    expect(classifySmtpError(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), 'secret').retryable).toBe(
      true,
    );
    expect(classifySmtpError(Object.assign(new Error('busy'), { responseCode: 421 }), 'secret').retryable).toBe(true);
    expect(classifySmtpError(Object.assign(new Error('later'), { responseCode: 503 }), 'secret').retryable).toBe(true);
    expect(classifySmtpError(Object.assign(new Error('auth'), { code: 'EAUTH', responseCode: 535 }), 'pw').retryable).toBe(
      false,
    );
    expect(classifySmtpError(Object.assign(new Error('no host'), { code: 'ENOTFOUND' }), 'pw').retryable).toBe(false);
    expect(classifySmtpError(new Error('bad login s3cret-token'), 's3cret-token').message).toBe(
      'bad login ••••',
    );
  });
});
