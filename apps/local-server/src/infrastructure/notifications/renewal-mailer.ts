import type { FastifyBaseLogger } from 'fastify';
import type { DbClient } from '../database/connection.js';
import { resolveGate } from '../../application/platform-notification-settings.service.js';
import type { PlatformPlatform } from '../../application/platform-notification-settings.service.js';
import { resolveProviders } from '../../application/platform-notification-credentials.service.js';
import { classifySmtpError, sendSmtpMail } from '../email/smtp.js';

export interface RenewalMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface RenewalMailer {
  /** True when the provider accepted the message. False when the platform email gate is closed
   *  or delivery failed — never throws, because a mail problem must not fail a renewal. */
  send(mail: RenewalMail): Promise<boolean>;
  /** Cheap pre-check so a batch job can skip work (and not record "sent") while the gate is closed. */
  canSend(): Promise<{ send: boolean; reason?: string }>;
}

/**
 * Subscription mail (request alerts, decisions, expiry reminders) rides the SAME platform email
 * gate as signup mail: NOTIFY_MODE=live, email channel enabled and live, credentials resolved.
 * Only the per-event toggle is skipped (`event: null`) — these are transactional messages about
 * the pharmacy's own account, and the signup-specific toggles name other events. A closed gate
 * means log, don't send.
 */
export function createRenewalMailer(db: DbClient, platform: PlatformPlatform, log: FastifyBaseLogger): RenewalMailer {
  return {
    canSend: () => resolveGate(db, platform, 'email', null),

    async send(mail) {
      const decision = await resolveGate(db, platform, 'email', null);
      if (!decision.send) {
        log.info({ subject: mail.subject, reason: decision.reason }, 'Subscription email not sent — gate closed');
        return false;
      }
      const providers = await resolveProviders(db, platform);
      if (!providers.mail) return false;
      try {
        await sendSmtpMail(providers.mail, mail);
        return true;
      } catch (error) {
        log.error(
          { subject: mail.subject, detail: classifySmtpError(error, providers.mail.password).message },
          'Subscription email delivery failed',
        );
        return false;
      }
    },
  };
}
